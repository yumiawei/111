(function () {
  'use strict';
  let worker = null, workerBlob = null, sequence = 0, queue = Promise.resolve();
  const results = new Map();
  const inflight = new Map(); // 同键并发渲染共用一次执行，不重复跑规则/净化
  let resultBytes = 0;
  // 结果缓存键以前把整条输入+每条规则的完整模板 JSON.stringify 进去，
  // 每条消息都要对几十条整页模板做大字符串拼接。改成短哈希：
  // 规则有 id 时用 id+关键字段（增删改走 clear() 失效），无 id 才算指纹。
  function hashText(text) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = (Math.imul(b, 33) ^ c) | 0;
    }
    return text.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
  }
  const templateHashCache = new Map();
  const literalCache = new WeakMap();
  function cachedHash(text) {
    let hashed = templateHashCache.get(text);
    if (hashed === undefined) {
      hashed = hashText(text);
      if (templateHashCache.size > 200) templateHashCache.clear();
      templateHashCache.set(text, hashed);
    }
    return hashed;
  }
  function ruleCacheKey(rule) {
    const tail = [rule.executionOrder, rule.isEnabled, rule.chatId, rule.doNotSend,
      rule.sourceChatName || rule.scopeChatName || ''].join('|');
    // find/template 内容哈希进键：同 id 规则改了模板不能吃旧结果；
    // 哈希按字符串缓存，重复渲染只查 Map 不重算整页模板。
    const content = cachedHash(String(rule.regex ?? rule.findRegex ?? ''))
      + '|' + cachedHash(String(rule.template ?? rule.replaceString ?? ''))
      + '|' + cachedHash(JSON.stringify(rule.options || null));
    if (rule.id !== undefined && rule.id !== null) return rule.id + '|' + tail + '|' + content;
    return content + '|' + tail;
  }
  const maxResultBytes = 2 * 1024 * 1024;
  const reported = new Set();
  const runtimeUrl = new URL(document.currentScript?.src || location.href);
  const workerSource = new URL('rendering-rule-worker.js', runtimeUrl);
  workerSource.search = runtimeUrl.search;
  const workerUrl = workerSource.href;
  const engine = window.RenderingRuleEngine;

  function stopWorker() {
    worker?.terminate(); worker = null;
    workerSentRuleKeys.clear();
    if (workerBlob) { URL.revokeObjectURL(workerBlob); workerBlob = null; }
  }

  let workerMode = location.protocol === 'file:' ? 'blob' : 'url';
  const workerSentRuleKeys = new Set();
  let workerReady = false; // Worker 是否曾经回过消息；没回过说明还在加载/被拦，不是规则卡死。
  function createWorker() {
    if (workerMode === 'blob') {
      workerBlob = URL.createObjectURL(new Blob([engine.workerSource], { type: 'text/javascript' }));
      return new Worker(workerBlob);
    }
    return new Worker(workerUrl);
  }

  function withoutCompiledFields(rule) {
    return Object.fromEntries(Object.entries(rule).filter(([key]) => !key.startsWith('_')));
  }

  function inWorker(input, rules, chatId, meta, stage, preview, rulesKey) {
    return new Promise(resolve => {
      let current = -1;
      const id = ++sequence;
      const fail = message => {
        clearTimeout(timer);
        stopWorker();
        resolve({ failed: current, message });
      };
      const timer = setTimeout(() => fail('规则执行超时，已停止并保留该规则处理前的内容'), 3000); // Via 首开 Worker 加载慢，1.2 秒会误杀状态栏规则
      try {
        if (!worker) worker = createWorker();
        worker.onmessage = event => {
          workerReady = true;
          if (event.data.id !== id) return;
          if (Number.isInteger(event.data.running)) { current = event.data.running; return; }
          clearTimeout(timer);
          if (event.data.error) fail(event.data.error); else resolve(event.data.result);
        };
        worker.onerror = () => fail('隔离执行不可用');
        // 规则整包只发一次：Worker 按 rulesKey 缓存，之后只发正文，
        // 不再每条消息序列化几十条整页模板。
        const sendRules = !rulesKey || !workerSentRuleKeys.has(rulesKey);
        if (rulesKey) workerSentRuleKeys.add(rulesKey);
        worker.postMessage({ id, input, rulesKey,
          ...(sendRules ? { rules: rules.map(withoutCompiledFields) } : {}),
          chatId, meta, stage, preview });
      } catch (_) { fail('隔离执行不可用'); }
    });
  }

  function directFallback(input, rules, chatId, meta, stage, preview) {
    // Worker 起不来时（如 Via WebView 拦 worker 脚本）直接执行用户自己的规则，
    // 不能整条跳过——那会让酒馆卡状态栏永远只显示纯文字。引擎自带匹配/输出上限。
    const result = engine.run(input, rules, chatId, meta, stage, preview);
    result.warnings.push('隔离执行不可用，已直接运行渲染规则');
    return result;
  }

  function sanitizeNewHtml(content, options = {}) {
    // 任意卡模板只要带脚本/事件/外链样式/整页结构，就走通用隔离渲染，
    // 不因调用方选了「严格净化」就把 script 剥掉落回粉卡。复制/导出取纯文本时除外。
    if (!options.forText && needsExecutableFrame(content)) return sanitizeCardHtml(content);
    if (typeof document.createElement !== 'function') return String(content || '');
    const generated = extractGeneratedFrames(content);
    if (generated.frames.length) {
      let html = sanitizeNewHtml(generated.text, options);
      generated.frames.forEach((frame, i) => { html = html.replace(generated.token(i), () => frame); });
      return html;
    }
    const template = document.createElement('template');
    template.innerHTML = content;
    const allowed = new Set(['DIV', 'SPAN', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'MARK', 'SMALL', 'BLOCKQUOTE', 'ASIDE', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TH', 'TD', 'UL', 'OL', 'LI', 'PRE', 'CODE', 'A', 'IMG', 'HR']);
    for (const element of [...template.content.querySelectorAll('*')]) {
      if (!allowed.has(element.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED'].includes(element.tagName)) element.remove();
        else element.replaceWith(...element.childNodes);
        continue;
      }
      for (const attribute of [...element.attributes]) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value;
        if (['class', 'title', 'open', 'alt', 'colspan', 'rowspan'].includes(name)) continue;
        if (name === 'style') {
          const declarations = value.split(';').filter(part => /^\s*(?:--rr-color|color|background-color|font-size|font-weight|border-radius|padding|margin|border-color|text-align)\s*:/i.test(part) && !/url\s*\(|expression|[<>\\]/i.test(part));
          if (declarations.length) element.setAttribute('style', declarations.join(';')); else element.removeAttribute(name);
          continue;
        }
        if ((name === 'href' || name === 'src') && /^(https?:\/\/|\/[^/]|#)/i.test(value.trim())) continue;
        element.removeAttribute(name);
      }
      if (element.tagName === 'A') element.setAttribute('rel', 'noopener noreferrer');
    }
    return template.innerHTML;
  }


  // 卡模板多是整页 HTML：靠 * / body / img 等全局规则排版。以前把这类规则整条删掉，
  // 图片尺寸、box-sizing 全丢，卡在气泡里散架、图片按原图撑满。现在不删，改写到
  // 本卡作用域类下（每卡唯一），既保留排版又不污染整个 EPhone；@media 内层同样处理，
  // @keyframes 原样保留（只剩动画名可能撞名，无布局影响）。
  function scopeCardCss(css, scopeClass) {
    const scope = '.' + scopeClass;
    // vw 收成百分比防撑宽气泡；vh 不能收成 %：展开区常用 max-height:100vh，
    // 换成 % 是按折叠态父高算，点了展开也看不见（卡里没字就是这个）。
    const cleanBody = body => body
      .replace(/position\s*:\s*fixed/gi, 'position:absolute')
      .replace(/(\d+(?:\.\d+)?)vw/gi, (m, n) => Math.min(Number(n), 100) + '%');
    const scopeSelector = selector => selector.split(',').map(part => {
      let s = part.trim();
      if (!s) return s;
      if (s === '*') return `${scope},${scope} *`;
      s = s.replace(/^(?:html|body|:root)(?=$|[\s>+~.:#\[])/i, scope)
           .replace(/^(\*|html|body|:root)\s+/i, scope + ' ');
      if (s.startsWith(scope)) return s;
      // 主题切换类卡把类加在 document.body 上（body.classList.toggle('dark-mode')），
      // 委托模拟里 body 就是作用域本身；CSS 写的是 .dark-mode .panel 这类
      // 祖先选择器，只作用域化成后代（scope .dark-mode .panel）永远匹配不到。
      // 首个类/id 复合段同时生成「类在作用域上」与「类在后代上」两种形态。
      const compound = /^([.#][\w-]+(?:[.#][\w-]+|\[[^\]]*\]|::?[a-z-]+(?:\([^)]*\))?)*)(?=$|[\s>+~])/.exec(s);
      if (compound) {
        const rest = s.slice(compound[1].length)
          .replace(/^(\s+)(?:html|body)(?=$|[\s>+~.:#\[])/i, '')
          .replace(/^(?:html|body)(?=$|[\s>+~.:#\[])/i, '');
        return `${scope}${compound[1]}${rest},${scope} ${s}`;
      }
      return `${scope} ${s}`;
    }).join(',');
    // @media (hover:hover)/(pointer:fine) 里的 hover 规则，复制出的
    // .rr-open 版若仍留在该 media 内，触屏不匹配、点了也不生效：
    // tapped 版要剥掉 hover/pointer 条件（其余条件如 max-width 保留）。
    const tappedPrelude = prelude => {
      if (!/^@media\b/i.test(prelude.trim())) return prelude;
      let cond = prelude.trim().replace(/^@media/i, '')
        .replace(/\(\s*(?:hover|pointer)\s*:[^)]*\)/gi, '')
        .replace(/\band\s+and\b/gi, 'and')
        .replace(/^\s*and\b/i, '').replace(/\band\s*$/i, '')
        .replace(/,\s*,/g, ',').replace(/^\s*,|,\s*$/g, '').trim();
      if (/^(?:only\s+)?(?:screen|all)$/i.test(cond)) cond = '';
      return cond ? `@media ${cond}` : '';
    };
    const tappedRules = [];
    const walk = (text, stack = []) => {
      let out = '', i = 0;
      while (i < text.length) {
        const open = text.indexOf('{', i);
        if (open < 0) { out += text.slice(i); break; }
        const prelude = text.slice(i, open);
        let depth = 1, j = open + 1;
        while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
        const inner = text.slice(open + 1, j - 1);
        const head = prelude.trim();
        if (/^@(media|supports|layer)\b/i.test(head)) out += `${prelude}{${walk(inner, [...stack, prelude])}}`;
        else if (/^@(-webkit-)?keyframes\b/i.test(head)) out += `${prelude}{${inner}}`;
        else if (head.startsWith('@')) { /* @font-face 等外部资源规则丢弃 */ }
        else if (head) {
          out += `${scopeSelector(head)}{${cleanBody(inner)}}`;
          // 展开靠 :hover/:active/:focus-within/:target 的卡，触屏点不开：
          // 复制一份 .rr-open/.rr-target 版选择器，点击委托切换类名等价展开。
          if (/:(?:hover|active|focus-within|target)\b/.test(head)) {
            const tapped = head
              .replace(/:(?:hover|active|focus-within)\b/g, '.rr-open')
              .replace(/:target\b/g, '.rr-target');
            let rule = `${scopeSelector(tapped)}{${cleanBody(inner)}}`;
            for (let k = stack.length - 1; k >= 0; k--) {
              const outer = tappedPrelude(stack[k]);
              if (outer) rule = `${outer}{${rule}}`;
            }
            tappedRules.push(rule);
          }
        }
        i = j;
      }
      return out;
    };
    const scoped = walk(String(css)
      .replace(/@import[^;]+;/gi, '')
      .replace(/expression\s*\([^)]*\)/gi, '')
      .replace(/url\s*\(\s*['"]?\s*javascript:[^)]*\)/gi, 'none'));
    return scoped + tappedRules.join('');
  }

  // 卡内 JS 永不执行，但「轻触弹开」这类展开全靠 onclick + <script> 函数
  // （toggleSubDials/openPwModal/closePwModal 之类），直接剥掉就点不开。
  // 通用委托模拟：净化时静态解析 onclick 与 script 函数体，只提取安全的
  // DOM 操作（classList 增删切换、style 显隐、hidden、open 属性、jQuery
  // toggle/show/hide），编码进 data-rr-actions，点击时在卡作用域内执行。
  // 解析不出的任意 JS 一律不跑，靠下面的启发式展开兜底。
  function extractCardFunctions(scriptText) {
    const functions = {};
    const text = String(scriptText || '');
    const patterns = [
      /function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/g,
      /(?:const|let|var|window\.)\s*([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\s*\(([^)]*)\)\s*\{/g,
      /(?:const|let|var|window\.)\s*([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>\s*\{/g,
      /(?:const|let|var|window\.)\s*([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>\s*\{/g
    ];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const open = match.index + match[0].length - 1;
        let depth = 1, i = open + 1, quote = '';
        while (i < text.length && depth) {
          const c = text[i];
          if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; }
          else if (c === '"' || c === "'" || c === '`') quote = c;
          else if (c === '{') depth++;
          else if (c === '}') depth--;
          i++;
        }
        if (!depth && !functions[match[1]]) {
          functions[match[1]] = {
            params: match[2].split(',').map(p => p.trim().split('=')[0].trim()).filter(Boolean),
            body: text.slice(open + 1, i - 1)
          };
        }
      }
    }
    return functions;
  }
  // 卡 script 顶层常先绑全局变量再在函数里用：
  // const widget = document.getElementById('status-widget'); const body = document.body;
  // const sunIcon = `<svg…>`; 函数体里只有 widget/body/sunIcon，
  // 不收集全局变量，toggleCollapse/toggleTheme 就解析不出任何操作、点不开。
  function extractCardGlobals(scriptText) {
    const globals = {};
    const text = String(scriptText || '');
    const pattern = /(?:^|[;\n])\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|document\.(?:body|documentElement|getElementById\(\s*['"][^'"]+['"]\s*\)|querySelector(?:All)?\(\s*['"][^'"]+['"]\s*\)))/g;
    for (const match of text.matchAll(pattern)) {
      if (globals[match[1]]) continue;
      const raw = match[2];
      if (raw.startsWith('`') || raw.startsWith("'") || raw.startsWith('"')) {
        const literal = raw.slice(1, -1);
        if (!literal.includes('${')) globals[match[1]] = { literal };
      } else {
        globals[match[1]] = { expr: raw };
      }
    }
    return globals;
  }
  function remapCardSelector(selector, idMap) {
    return String(selector).replace(/#([A-Za-z_][\w-]*)/g,
      (m, id) => '#' + (idMap.get(id) || id));
  }
  function resolveCardTargetExpr(expr, vars, idMap) {
    let e = String(expr || '').trim().replace(/;$/, '').trim();
    e = e.replace(/^(?:return|await|!+)\s*/, '').replace(/^\((.*)\)$/, '$1').trim();
    if (!e) return null;
    if (vars[e]) return vars[e].literal !== undefined ? null : vars[e].map(s => ({ ...s }));
    if (e === 'this' || e === 'event.currentTarget' || e === 'event.target' || e === 'currentTarget') return [{ t: 'self' }];
    if (e === 'document.body' || e === 'document.documentElement') return [{ t: 'scope' }];
    let m = /^document\.getElementById\(\s*(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))\s*\)$/.exec(e);
    if (m) {
      const id = m[1] || vars[m[2]]?.literal;
      return id ? [{ t: 'id', v: idMap.get(id) || id }] : null;
    }
    m = /^document\.querySelector(All)?\(\s*(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))\s*\)$/.exec(e);
    if (m) {
      const sel = m[2] || vars[m[3]]?.literal;
      return sel ? [{ t: 'sel', v: remapCardSelector(sel, idMap), all: !!m[1] }] : null;
    }
    m = /^(.+)\.(parentElement|parentNode|nextElementSibling|previousElementSibling|firstElementChild)$/.exec(e);
    if (m) {
      const base = resolveCardTargetExpr(m[1], vars, idMap);
      const step = { parentElement: 'parent', parentNode: 'parent', nextElementSibling: 'next', previousElementSibling: 'prev', firstElementChild: 'firstChild' }[m[2]];
      return base ? [...base, { t: step }] : null;
    }
    m = /^(.+)\.closest\(\s*['"]([^'"]+)['"]\s*\)$/.exec(e);
    if (m) {
      const base = resolveCardTargetExpr(m[1], vars, idMap);
      return base ? [...base, { t: 'closest', v: remapCardSelector(m[2], idMap) }] : null;
    }
    m = /^(.+)\.querySelector(All)?\(\s*['"]([^'"]+)['"]\s*\)$/.exec(e);
    if (m) {
      const base = resolveCardTargetExpr(m[1], vars, idMap);
      return base ? [...base, { t: 'query', v: remapCardSelector(m[3], idMap), all: !!m[2] }] : null;
    }
    m = /^(.+)\.children\[(\d+)\]$/.exec(e);
    if (m) {
      const base = resolveCardTargetExpr(m[1], vars, idMap);
      return base ? [...base, { t: 'child', v: Number(m[2]) }] : null;
    }
    return null;
  }
  function exprBefore(code, index) {
    let i = index, depth = 0, quote = '';
    while (i > 0) {
      const c = code[i - 1];
      if (quote) { if (c === quote && code[i - 2] !== '\\') quote = ''; }
      else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === ')' || c === ']') depth++;
      else if (c === '(' || c === '[') { if (!depth) break; depth--; }
      else if (!depth && /[;{}\n=]/.test(c)) break;
      i--;
    }
    return code.slice(i, index).trim()
      .replace(/^(?:else\s+)?(?:if|while)\s*\(?\s*/, '')
      .replace(/^(?:return|await)\s+/, '');
  }
  function parseCardClickOps(code, functions, idMap, depth = 0, boundVars = {}, globalVars = {}) {
    const text = String(code || '');
    if (!text.trim() || depth > 4) return [];
    const vars = { ...globalVars, ...boundVars };
    for (const m of text.matchAll(/(?:^|[;{\n])\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+)/g)) {
      const chain = resolveCardTargetExpr(m[2], vars, idMap);
      if (chain) vars[m[1]] = chain;
      else {
        const lit = /^\s*['"]([^'"]*)['"]\s*$/.exec(m[2]);
        if (lit) vars[m[1]] = { literal: lit[1] };
      }
    }
    // querySelectorAll(...).forEach(el => el.classList...)：把回调参数绑到集合。
    for (const m of text.matchAll(/document\.querySelectorAll\(\s*['"]([^'"]+)['"]\s*\)\s*\.forEach\(\s*(?:function\s*)?\(?\s*([A-Za-z_$][\w$]*)/g)) {
      vars[m[2]] = [{ t: 'sel', v: remapCardSelector(m[1], idMap), all: true }];
    }
    const ops = [];
    const push = op => { if (op && op.target) ops.push(op); };
    for (const m of text.matchAll(/\.classList\.(toggle|add|remove)\(\s*['"]([^'"]+)['"]/g)) {
      push({ target: resolveCardTargetExpr(exprBefore(text, m.index), vars, idMap),
        op: m[1] + 'Class', v: m[2] });
    }
    for (const m of text.matchAll(/\.style\.([A-Za-z]+)\s*=(?!=)\s*([^;]+)/g)) {
      const target = resolveCardTargetExpr(exprBefore(text, m.index), vars, idMap);
      const value = m[2].trim();
      const ternary = /\?\s*['"]([^'"]*)['"]\s*:\s*['"]([^'"]*)['"]/.exec(value);
      const literal = /^['"]([^'"]*)['"]$/.exec(value);
      if (ternary && /style\.|classList\.contains|hidden/.test(value)) {
        push({ target, op: 'toggleStyle', prop: m[1], v: ternary[1], v2: ternary[2] });
      } else if (literal && !/url\s*\(|javascript:|expression/i.test(literal[1])) {
        push({ target, op: 'setStyle', prop: m[1], v: literal[1] });
      }
    }
    for (const m of text.matchAll(/\.style\.setProperty\(\s*['"](--[\w-]+|[a-z-]+)['"]\s*,\s*['"]([^'"]*)['"]/g)) {
      push({ target: resolveCardTargetExpr(exprBefore(text, m.index), vars, idMap),
        op: 'setStyle', prop: m[1], v: m[2] });
    }
    for (const m of text.matchAll(/\.hidden\s*=(?!=)\s*([^;]+)/g)) {
      const target = resolveCardTargetExpr(exprBefore(text, m.index), vars, idMap);
      const value = m[1].trim();
      if (/^!/.test(value)) push({ target, op: 'toggleHidden' });
      else if (/^(?:true|false)$/.test(value)) push({ target, op: 'setHidden', v: value === 'true' });
    }
    for (const m of text.matchAll(/\.(setAttribute|removeAttribute)\(\s*['"](open|hidden|aria-expanded|class)['"](?:\s*,\s*['"]([^'"]*)['"])?/g)) {
      push({ target: resolveCardTargetExpr(exprBefore(text, m.index), vars, idMap),
        op: m[1] === 'setAttribute' ? 'setAttr' : 'removeAttr', prop: m[2], v: m[3] || '' });
    }
    for (const m of text.matchAll(/\.className\s*(\+?=)(?!=)\s*['"]([^'"]*)['"]/g)) {
      push({ target: resolveCardTargetExpr(exprBefore(text, m.index), vars, idMap),
        op: m[1] === '+=' ? 'addClass' : 'setClass', v: m[2].trim() });
    }
    // 主题图标/提示文字切换：el.innerHTML = isDark ? sunIcon : moonIcon、
    // hint.innerText = open ? '收起' : '展开'。只认字面量/字面量变量，
    // HTML 里带脚本/事件属性的一律不编码，委托执行时不跑任意 JS。
    const literalOf = expr => {
      const e = String(expr || '').trim();
      const quoted = /^['"`]([\s\S]*)['"`]$/.exec(e);
      if (quoted && !quoted[1].includes('${')) return quoted[1];
      return vars[e]?.literal;
    };
    const safeHtmlLiteral = value => typeof value === 'string' && value.length <= 20000
      && !/<\s*(?:script|iframe|object|embed|form)\b|\son\w+\s*=|javascript:/i.test(value);
    for (const m of text.matchAll(/\.(innerHTML|textContent|innerText)\s*=(?!=)\s*([^;]+)/g)) {
      const target = resolveCardTargetExpr(exprBefore(text, m.index), vars, idMap);
      const value = m[2].trim();
      const ternary = /^[\s\S]*?\?\s*([^:;]+?)\s*:\s*([^;]+)$/.exec(value);
      const isHtml = m[1] === 'innerHTML';
      if (ternary) {
        const v = literalOf(ternary[1]);
        const v2 = literalOf(ternary[2]);
        if (v !== undefined && v2 !== undefined && (!isHtml || (safeHtmlLiteral(v) && safeHtmlLiteral(v2)))) {
          push({ target, op: isHtml ? 'toggleHtml' : 'toggleText', v, v2 });
        }
      } else {
        const v = literalOf(value);
        if (v !== undefined && (!isHtml || safeHtmlLiteral(v))) {
          push({ target, op: isHtml ? 'setHtml' : 'setText', v });
        }
      }
    }
    for (const m of text.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)\s*\.\s*(toggle|slideToggle|fadeToggle|show|hide|fadeIn|fadeOut|slideDown|slideUp|toggleClass|addClass|removeClass)\s*\(\s*(?:['"]([^'"]+)['"])?/g)) {
      const target = [{ t: 'sel', v: remapCardSelector(m[1], idMap), all: true }];
      if (/Class$/.test(m[2])) push({ target, op: m[2], v: m[3] || '' });
      else if (/^(?:show|fadeIn|slideDown)$/.test(m[2])) push({ target, op: 'setStyle', prop: 'display', v: 'block' });
      else if (/^(?:hide|fadeOut|slideUp)$/.test(m[2])) push({ target, op: 'setStyle', prop: 'display', v: 'none' });
      else push({ target, op: 'toggleStyle', prop: 'display', v: 'block', v2: 'none' });
    }
    // onclick 直接调用 script 里定义的函数：展开函数体，参数绑 this/字面量。
    for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(([^()]*)\)/g)) {
      const fn = functions[m[1]];
      if (!fn || /^(?:if|while|for|switch|return|function)$/.test(m[1])) continue;
      const args = m[2].split(',').map(a => a.trim()).filter(Boolean);
      const innerVars = {};
      fn.params.forEach((param, i) => {
        const arg = args[i] || '';
        const chain = resolveCardTargetExpr(arg, vars, idMap);
        const lit = /^['"]([^'"]*)['"]$/.exec(arg);
        if (chain) innerVars[param] = chain;
        else if (lit) innerVars[param] = { literal: lit[1] };
      });
      ops.push(...parseCardClickOps(fn.body, functions, idMap, depth + 1, innerVars, globalVars));
    }
    const seen = new Set();
    return ops.filter(op => {
      const key = JSON.stringify(op);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 40);
  }
  function isCounterClick(code) {
    return /\+\+|\+=\s*1|parseInt|Number\s*\([^)]*textContent/.test(String(code || ''));
  }

  // 通用卡模板入口：整页/围栏/带脚本片段先抽成隔离 iframe 占位，
  // 其余文字与纯样式卡再走作用域净化，最后把 iframe 原样放回。
  // 这样任意卡的初始化脚本、onclick、外链字体/样式都能跑，不逐卡适配。
  function sanitizeCardHtml(content) {
    if (typeof document.createElement !== 'function') {
      const extracted = extractExecutableSegments(content);
      if (!extracted.frames.length) return String(content || '');
      let html = extracted.text;
      extracted.frames.forEach((frame, i) => { html = html.replace(extracted.token(i), () => frame); });
      return html;
    }
    const generated = extractGeneratedFrames(content);
    if (generated.frames.length) {
      let html = sanitizeCardHtml(generated.text);
      generated.frames.forEach((frame, i) => { html = html.replace(generated.token(i), () => frame); });
      return html;
    }
    const extracted = extractExecutableSegments(content);
    if (!extracted.frames.length) return sanitizeCardHtmlFragment(content);
    let html = extracted.text.trim()
      ? sanitizeCardHtmlFragment(extracted.text)
      : extracted.text;
    extracted.frames.forEach((frame, i) => { html = html.replace(extracted.token(i), () => frame); });
    return html;
  }

  // 酒馆卡状态栏专用净化：保留 <style> 与 style 属性（卡片靠它排版），
  // 仍剥脚本/框架/表单、on* 事件属性与 javascript: 链接，卡内 JS 永不执行。
  function sanitizeCardHtmlFragment(content) {
    const template = document.createElement('template');
    template.innerHTML = content;
    const allowed = new Set(['DIV', 'SPAN', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'MARK', 'SMALL', 'BLOCKQUOTE', 'ASIDE', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TH', 'TD', 'UL', 'OL', 'LI', 'PRE', 'CODE', 'A', 'IMG', 'HR', 'STYLE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'NAV', 'FIGURE', 'FIGCAPTION', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BUTTON', 'LABEL', 'PROGRESS', 'METER', 'INPUT',
      // 主题/折叠按钮常用内联 SVG 图标，整块剥掉按钮就剩空壳点不准；
      // 只放行静态图形元素，use/animate/script 等仍剥（见下面移除名单）。
      'SVG', 'PATH', 'CIRCLE', 'ELLIPSE', 'RECT', 'LINE', 'POLYLINE', 'POLYGON', 'G']);
    // 状态卡常用 checkbox hack 展开（#toggle:checked ~ .main）：保留 checkbox/radio 与 label，
    // 但每张卡 id 加唯一后缀，免得同屏多张卡 label 点到第一张；onclick 不执行，点赞/评论/转发
    // 这类计数点击转成 data 标记，由下面的委托处理安全地 +1。
    const uid = 'rr' + Math.random().toString(36).slice(2, 9);
    const scopeClass = 'rr-card-' + uid;
    // script 先收集再剥：onclick 调的展开函数定义都在里面，静态解析成委托操作。
    const cardScript = [...template.content.querySelectorAll('script')].map(s => s.textContent).join('\n');
    const cardFunctions = extractCardFunctions(cardScript);
    const cardGlobalsRaw = extractCardGlobals(cardScript);
    const hasHoverExpand = [...template.content.querySelectorAll('style')]
      .some(s => /:(?:hover|active|focus-within|target)\b/.test(s.textContent));
    const idMap = new Map();
    for (const element of template.content.querySelectorAll('[id]')) {
      const oldId = element.getAttribute('id');
      if (oldId && !idMap.has(oldId)) idMap.set(oldId, oldId + '-' + uid);
    }
    const cardGlobals = {};
    for (const [name, entry] of Object.entries(cardGlobalsRaw)) {
      if (entry.literal !== undefined) cardGlobals[name] = { literal: entry.literal };
      else {
        const chain = resolveCardTargetExpr(entry.expr, {}, idMap);
        if (chain) cardGlobals[name] = chain;
      }
    }
    for (const element of [...template.content.querySelectorAll('*')]) {
      // SVG 元素 tagName 是小写（svg/path），统一大写再比白名单。
      const tag = element.tagName.toUpperCase();
      if (tag === 'INPUT' && !['checkbox', 'radio'].includes((element.getAttribute('type') || '').toLowerCase())) {
        element.remove();
        continue;
      }
      if (!allowed.has(tag)) {
        if (['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'LINK', 'META', 'TITLE', 'BASE', 'TEXTAREA', 'SELECT', 'VIDEO', 'AUDIO', 'SOURCE', 'CANVAS', 'MATH', 'USE', 'ANIMATE', 'ANIMATETRANSFORM', 'SET', 'FOREIGNOBJECT'].includes(tag)) element.remove();
        else element.replaceWith(...element.childNodes);
        continue;
      }
      if (tag === 'STYLE') {
        for (const [oldId, newId] of idMap) {
          element.textContent = element.textContent.replace(new RegExp('#' + oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])', 'g'), '#' + newId);
        }
        element.textContent = scopeCardCss(element.textContent, scopeClass);
      }
      for (const attribute of [...element.attributes]) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value;
        if (name === 'onclick' || name === 'ondblclick') {
          const ops = parseCardClickOps(value, cardFunctions, idMap, 0, {}, cardGlobals);
          const calledBodies = [...value.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)]
            .map(m => cardFunctions[m[1]]?.body || '').join('\n');
          if (ops.length) element.setAttribute('data-rr-actions', JSON.stringify(ops));
          else if (isCounterClick(value + '\n' + calledBodies)) element.setAttribute('data-rr-counter', '1');
          else element.setAttribute('data-rr-onclick-unknown', '1');
          element.removeAttribute(name);
          continue;
        }
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'xlink:href') { element.removeAttribute(name); continue; }
        if (name === 'id' && idMap.has(value)) { element.setAttribute('id', idMap.get(value)); continue; }
        if (name === 'for' && idMap.has(value)) { element.setAttribute('for', idMap.get(value)); continue; }
        if ((name === 'href' || name === 'data-target' || name === 'data-bs-target')
          && value.startsWith('#') && idMap.has(value.slice(1))) {
          element.setAttribute(name, '#' + idMap.get(value.slice(1)));
          continue;
        }
        if (name === 'aria-controls' && idMap.has(value)) { element.setAttribute(name, idMap.get(value)); continue; }
        if (name === 'name' && element.tagName === 'INPUT') { element.setAttribute('name', value + '-' + uid); continue; }
        if (name === 'disabled' && element.tagName === 'INPUT') { element.removeAttribute(name); continue; }
        if (name === 'style') {
          if (/expression|javascript:|[<>]/i.test(value)) element.removeAttribute(name);
          else element.setAttribute('style', value
            .replace(/position\s*:\s*fixed/gi, 'position:absolute')
            .replace(/(\d+(?:\.\d+)?)vw/gi, (m, n) => Math.min(Number(n), 100) + '%'));
          continue;
        }
        if ((name === 'href' || name === 'src') && !/^(https?:\/\/|data:image\/|\/[^/]|#)/i.test(value.trim())) { element.removeAttribute(name); continue; }
        // SVG fill/stroke 只许纯色/currentColor/内部渐变引用，不许外部 url。
        if (['fill', 'stroke'].includes(name) && /url\s*\(\s*['"]?(?!#)/i.test(value)) { element.removeAttribute(name); continue; }
        if (!['class', 'id', 'title', 'open', 'alt', 'colspan', 'rowspan', 'href', 'src', 'style', 'type', 'value', 'max', 'min', 'for', 'name', 'checked', 'hidden', 'role', 'tabindex', 'aria-expanded', 'aria-controls', 'aria-label',
          'viewbox', 'xmlns', 'preserveaspectratio', 'd', 'fill', 'fill-rule', 'clip-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'points', 'transform', 'opacity'].includes(name) && !name.startsWith('data-')) element.removeAttribute(name);
      }
      if (element.tagName === 'A') element.setAttribute('rel', 'noopener noreferrer');
      if (element.tagName === 'BUTTON') element.setAttribute('type', 'button');
    }
    // 包一层本卡作用域：卡样式只管自己；约束样式放最前，卡自带 img 尺寸规则后写覆盖。
    // 没写尺寸的外部图片不再按原图撑爆气泡，整页卡宽度收进气泡。
    return `<div class="rr-card-scope ${scopeClass}"${hasHoverExpand ? ' data-rr-hover="1"' : ''} style="width:100%;max-width:100%;overflow:hidden;position:relative;box-sizing:border-box">`
      + `<style>.${scopeClass}{width:100%;max-width:100%;box-sizing:border-box}`
      + `.${scopeClass} *, .${scopeClass} *::before, .${scopeClass} *::after{box-sizing:border-box;min-width:0}`
      + `.${scopeClass} img{max-width:100%;height:auto}</style>`
      + template.innerHTML + '</div>';
  }


  // 通用卡模板隔离渲染（照 LEPhone 的机制、但不照它的不净化）：
  // LEPhone 把正则替换结果直接 innerHTML / document.write 进 iframe，
  // 所以整页、片段、初始化脚本、onclick、外链样式都能跑。EPhone 以前
  // 只认 <!DOCTYPE html>…</html> 一种形态，其余 script 全被净化剥掉，
  // 每来一张新卡就要专门改。现在统一识别：
  //   ```html 围栏 / 整页（有无 doctype）/ head+body / 带 script 的片段 /
  //   link 外链样式 / style @import / on* 事件 / form/canvas 等交互元素，
  // 全部放进 sandbox="allow-scripts"（不给 allow-same-origin）的 iframe
  // 原样跑，卡脚本够不到 EPhone 的 DOM/localStorage/钥匙；纯样式卡仍走
  // 上面的作用域净化，不为它多开一个 iframe。
  let cardFrameSeq = 0;
  // 长聊天里每条线下消息都可能带 1–2 张整页状态卡。以前 50 条窗口的
  // iframe 全部 eager 执行：脚本、字体、图片、动画、观察器一起跑，
  // 打开和滚动都卡。现在先只留占位（源码存 data 属性、不建文档），
  // 进到视口上下 1500px 才挂载；活着的上限 14 个，滚远的卸载回占位
  // 并保留实测高度，滚回来再原样挂载。可见卡仍 eager，不靠 loading=lazy。
  const cardFramesById = new Map();
  const activeCardFrames = new Set();
  const MAX_ACTIVE_CARD_FRAMES = 14;
  function mountCardFrame(frame) {
    if (!frame || !frame.isConnected || frame.hasAttribute('srcdoc')) return;
    const source = frame.getAttribute('data-rr-srcdoc');
    if (source === null) return;
    frame.removeAttribute('data-rr-srcdoc');
    frame.removeAttribute('data-rr-deferred');
    frame.setAttribute('srcdoc', source);
    activeCardFrames.add(frame);
    pruneCardFrames(frame);
  }
  function unmountCardFrame(frame) {
    if (!frame || !frame.hasAttribute('srcdoc')) return;
    const height = parseInt(frame.style.height) || frame.getBoundingClientRect().height;
    if (height > 0) frame.style.height = Math.round(height) + 'px';
    frame.setAttribute('data-rr-srcdoc', frame.getAttribute('srcdoc') || '');
    frame.removeAttribute('srcdoc');
    frame.setAttribute('data-rr-deferred', '1');
    activeCardFrames.delete(frame);
  }
  function pruneCardFrames(keep) {
    for (const frame of [...activeCardFrames]) {
      if (!frame.isConnected) activeCardFrames.delete(frame);
    }
    if (activeCardFrames.size <= MAX_ACTIVE_CARD_FRAMES) return;
    const center = (window.innerHeight || 800) / 2;
    const farthest = [...activeCardFrames]
      .filter(frame => frame !== keep && frame.dataset.rrNear !== '1')
      .map(frame => {
        const rect = frame.getBoundingClientRect();
        return { frame, distance: Math.abs(rect.top + rect.height / 2 - center) };
      })
      .filter(entry => entry.distance > 3000)
      .sort((a, b) => b.distance - a.distance);
    for (const entry of farthest) {
      if (activeCardFrames.size <= MAX_ACTIVE_CARD_FRAMES) break;
      unmountCardFrame(entry.frame);
    }
  }
  let cardFrameObserver = null;
  function watchCardFrame(frame) {
    if (!frame || frame.dataset.rrWatched) return;
    frame.dataset.rrWatched = '1';
    if (frame.dataset.rrCardFrame) cardFramesById.set(frame.dataset.rrCardFrame, frame);
    if (frame.hasAttribute('srcdoc')) activeCardFrames.add(frame);
    if (cardFrameObserver) cardFrameObserver.observe(frame);
    else mountCardFrame(frame); // 无 IntersectionObserver 的旧 WebView 退回全挂
  }
  function watchCardFramesIn(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches?.('iframe[data-rr-card-frame]')) watchCardFrame(node);
    node.querySelectorAll?.('iframe[data-rr-card-frame]').forEach(watchCardFrame);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__rrCardFrameListener) {
    window.__rrCardFrameListener = true;
    window.addEventListener('message', event => {
      const data = event.data;
      if (!data || data.type !== 'rr-card-height' || !data.id) return;
      const frame = cardFramesById.get(data.id)
        || document.querySelector(`iframe[data-rr-card-frame="${data.id}"]`);
      if (frame && event.source === frame.contentWindow) {
        const height = Math.max(40, Math.min(6000, Number(data.height) || 0));
        if (height && Math.abs(height - (parseInt(frame.style.height) || 0)) >= 2) {
          frame.style.height = height + 'px';
        }
      }
    });
    const startCardFrameObserver = () => {
      if (typeof IntersectionObserver !== 'undefined') {
        cardFrameObserver = new IntersectionObserver(entries => {
          for (const entry of entries) {
            entry.target.dataset.rrNear = entry.isIntersecting ? '1' : '0';
            if (entry.isIntersecting) mountCardFrame(entry.target);
          }
          pruneCardFrames(null);
        }, { rootMargin: '1500px 0px' });
      }
      watchCardFramesIn(document.body);
      new MutationObserver(mutations => {
        for (const mutation of mutations) {
          mutation.addedNodes.forEach(watchCardFramesIn);
          mutation.removedNodes.forEach(node => {
            if (!node || node.nodeType !== 1) return;
            const gone = node.matches?.('iframe[data-rr-card-frame]') ? [node]
              : [...(node.querySelectorAll?.('iframe[data-rr-card-frame]') || [])];
            for (const frame of gone) {
              activeCardFrames.delete(frame);
              if (cardFramesById.get(frame.dataset.rrCardFrame) === frame) {
                cardFramesById.delete(frame.dataset.rrCardFrame);
              }
            }
          });
        }
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) startCardFrameObserver();
    else document.addEventListener('DOMContentLoaded', startCardFrameObserver, { once: true });
  }
  const EXECUTABLE_CARD_PATTERN = /<script[\s>]|<link[^>]+rel\s*=\s*["']?(?:stylesheet|preload|modulepreload)|<[^>]*\bon\w+\s*=|<form[\s>]|<canvas[\s>]|<iframe[\s>]|<object[\s>]|<embed[\s>]|<select[\s>]|<textarea[\s>]|<video[\s>]|<audio[\s>]|@import\s+(?:url\s*\(|["'])/i;
  const FULL_HTML_PATTERN = /<!DOCTYPE\s+html|<html[\s>]|<head[\s>][\s\S]*?<body[\s>]/i;
  const HTML_FENCE_PATTERN = /```(?:html|htm)?[ \t]*\r?\n?([\s\S]*?)```/gi;
  function needsExecutableFrame(content) {
    const text = String(content || '');
    if (EXECUTABLE_CARD_PATTERN.test(text) || FULL_HTML_PATTERN.test(text)) return true;
    for (const match of text.matchAll(HTML_FENCE_PATTERN)) {
      if (/^\s*</.test(match[1]) && /<\/?[a-z][^>]*>/i.test(match[1])) return true;
    }
    return false;
  }
  // 已生成的隔离 iframe 在二次净化（预览/视图层）时原样保留，
  // 否则 sanitizeNewHtml 会把 iframe 整块剥掉，正式聊天与预览不一致。
  function extractGeneratedFrames(content) {
    const frames = [];
    const token = i => `<!--rr-generated-frame-${i}-->`;
    const text = String(content || '').replace(
      /<iframe\b[^>]*\bdata-rr-card-frame="[^"]*"[^>]*\bsandbox="allow-scripts"[^>]*>[\s\S]*?<\/iframe>/gi,
      whole => { frames.push(whole); return token(frames.length - 1); });
    return { text, frames, token };
  }
  function cardFrameDocument(source) {
    const text = String(source || '').trim();
    const id = 'rrcf' + (++cardFrameSeq) + Math.random().toString(36).slice(2, 8);
    // 注入顺序：兼容垫片必须在卡脚本之前，高度回报在最后。
    // 沙箱 iframe 里 localStorage/parent 访问会抛错，卡脚本一碰就整段死；
    // 给内存版 storage 与自引用 parent/top，酒馆常见 API 给空实现不报错。
    const shim = `<script>(function(){try{void window.localStorage}catch(e){var mem=function(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};try{Object.defineProperty(window,'localStorage',{value:mem()})}catch(_){}try{Object.defineProperty(window,'sessionStorage',{value:mem()})}catch(_){}}var realParent=window.parent;window.__rrParent=realParent;var parentProxy=new Proxy({postMessage:function(){return realParent.postMessage.apply(realParent,arguments)},document:document,window:window,location:location},{get:function(t,k){return k in t?t[k]:window[k]},set:function(t,k,v){window[k]=v;return true}});try{Object.defineProperty(window,'parent',{get:function(){return parentProxy}})}catch(e){}try{Object.defineProperty(window,'top',{get:function(){return parentProxy}})}catch(e){}var noop=function(){};if(!window.toastr)window.toastr={info:noop,success:noop,warning:noop,error:noop};if(!window.eventSource)window.eventSource={on:noop,once:noop,emit:noop,removeListener:noop};if(!window.getVariables)window.getVariables=function(){return{}};if(!window.getAllVariables)window.getAllVariables=function(){return{}};if(!window.updateVariablesWith)window.updateVariablesWith=function(fn){return Promise.resolve(fn({})||{})};if(!window.getChatMessages)window.getChatMessages=function(){return Promise.resolve([])};if(!window.SillyTavern)window.SillyTavern={getContext:function(){return{chat:[],characters:[],name1:'',name2:'',eventSource:window.eventSource,eventTypes:{},extensionSettings:{},chatMetadata:{},variables:{global:{},local:{}}}}};})();<\/script>`;
    const base = `<style>*,*::before,*::after{box-sizing:border-box;min-width:0}html,body{margin:0;padding:0;background:transparent;min-height:0}body{font-family:inherit;color:inherit;overflow-x:hidden}body>*{max-width:100%}img,video,canvas,svg,table{max-width:100%}img,video{height:auto}</style>`;
    // 触屏没有 hover：整页/带脚本卡在隔离 iframe 里，:hover 模糊揭示
    // （HOVER TO REVEAL）点不开。扫描样式表把 :hover/:active/:focus-within
    // 克隆成 .rr-touch-open 版（剥掉 hover media 条件），点一下按 hover
    // 基底选择器切换类、再点收起；onmouseenter/onmouseover 转点击触发。
    const touch = `<script>(function(){var bases=[];var seen={};var styleEl=null;var collect=function(rules){if(!rules)return;for(var i=0;i<rules.length;i++){var r=rules[i];try{if(r.cssRules&&r.cssRules.length)collect(r.cssRules);if(!r.selectorText||!/:hover|:active|:focus-within/.test(r.selectorText))continue;var tapped=r.selectorText.replace(/:(?:hover|active|focus-within)\\b/g,'.rr-touch-open');var css=tapped+'{'+r.style.cssText+'}';if(seen[css])continue;seen[css]=1;if(!styleEl){styleEl=document.createElement('style');styleEl.id='rr-touch-open-style';(document.head||document.documentElement).appendChild(styleEl);}styleEl.appendChild(document.createTextNode(css));r.selectorText.split(',').forEach(function(sel){var m=/^([\\s\\S]*?):(?:hover|active|focus-within)\\b/.exec(sel.trim());var base=m?m[1].trim():'';if(base&&bases.indexOf(base)<0)bases.push(base);});}catch(e){}}};var scan=function(){try{for(var i=0;i<document.styleSheets.length;i++){var sh=document.styleSheets[i];if(styleEl&&sh.ownerNode===styleEl)continue;try{collect(sh.cssRules);}catch(e){}}}catch(e){}};var related=function(baseEl,target){if(!baseEl||!target)return false;if(baseEl===target||baseEl.contains(target))return true;var n=baseEl.nextElementSibling;if(n&&(n===target||n.contains(target)))return true;var p=baseEl.parentElement;return !!(p&&p.contains(target)&&target.closest&&false);};document.addEventListener('click',function(ev){scan();var target=ev.target;var toggled=false;bases.forEach(function(base){var els;try{els=document.querySelectorAll(base);}catch(e){return;}els.forEach(function(el){if(related(el,target)){el.classList.toggle('rr-touch-open');toggled=true;}});});if(!toggled&&target&&target.closest){var host=target.closest('[onmouseenter],[onmouseover]');if(host){try{host.dispatchEvent(new MouseEvent('mouseenter',{bubbles:true}));host.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));}catch(e){}}}},true);if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',scan);window.addEventListener('load',scan);setTimeout(scan,400);setTimeout(scan,1500);})();<\/script>`;
    const resize = `<script>(function(){var last=0,timer=0;var reflow=function(){try{var sq=function(el){var t=(el.textContent||'').trim();if(t.length<6)return false;var r=el.getBoundingClientRect();if(!r.width||r.width>104)return false;var f=parseFloat(getComputedStyle(el).fontSize)||14;return r.height>=f*3.2&&r.width<=f*7;};document.querySelectorAll('*').forEach(function(box){if(box.dataset.rrReflow||box.children.length<3)return;var st=getComputedStyle(box);var kids=[].filter.call(box.children,function(el){return el.tagName!=='STYLE'});if(kids.length<3)return;if(st.display==='grid'){var cols=(st.gridTemplateColumns||'').split(/\\s+/).filter(Boolean).length;if(cols<2)return;var bad=kids.some(sq)||[].some.call(box.querySelectorAll('*'),sq);if(!bad)return;if(cols===2){box.style.gridTemplateColumns='minmax(0,1fr)';kids.forEach(function(k){k.style.minWidth='0'});box.dataset.rrReflow='1';return;}var lv=kids.length>=4&&kids.length%2===0&&kids.every(function(el,i){return i%2===1||(el.textContent||'').trim().length<=14});box.style.gridTemplateColumns=lv?'max-content minmax(0,1fr)':'repeat(2,minmax(0,1fr))';kids.forEach(function(k){k.style.minWidth='0'});box.dataset.rrReflow='1';}else if(st.display==='flex'&&st.flexDirection.indexOf('row')===0&&st.flexWrap==='nowrap'){if(kids.filter(sq).length<2)return;box.style.flexWrap='wrap';kids.forEach(function(k){k.style.flex='1 1 42%';k.style.minWidth='0'});box.dataset.rrReflow='1';}});}catch(e){}};var measure=function(){try{reflow();var body=document.body;if(!body)return;var w=window.innerWidth||document.documentElement.clientWidth||0;var sw=Math.max(body.scrollWidth||0,document.documentElement.scrollWidth||0);if(w&&sw>w+2){var z=Math.max(.5,w/sw);if(Math.abs((parseFloat(document.documentElement.style.zoom)||1)-z)>.01)document.documentElement.style.zoom=z;}var h=0;for(var i=0;i<body.children.length;i++){var c=body.children[i];if(/^(SCRIPT|STYLE|LINK|META|TEMPLATE|NOSCRIPT)$/.test(c.tagName))continue;var cs=getComputedStyle(c);if(cs.display==='none'||cs.position==='fixed')continue;var r=c.getBoundingClientRect();h=Math.max(h,r.bottom+(parseFloat(cs.marginBottom)||0));}if(h<=0)h=Math.max(body.scrollHeight||0,document.documentElement.scrollHeight||0);h=Math.ceil(h);if(h&&Math.abs(h-last)>=2){last=h;(window.__rrParent||parent).postMessage({type:'rr-card-height',id:'${id}',height:h},'*');}}catch(e){}};var send=function(){clearTimeout(timer);timer=setTimeout(measure,80)};window.addEventListener('load',send);window.addEventListener('resize',send);document.addEventListener('click',send);document.addEventListener('input',send);document.addEventListener('transitionend',send);document.addEventListener('animationend',send);[0,300,1200].forEach(function(t){setTimeout(measure,t)});try{if(window.ResizeObserver&&document.body)new ResizeObserver(send).observe(document.body)}catch(e){}try{if(window.MutationObserver&&document.body)new MutationObserver(send).observe(document.body,{childList:true,subtree:true,characterData:true})}catch(e){}})();<\/script>`;
    let doc;
    if (FULL_HTML_PATTERN.test(text)) {
      doc = text;
      if (!/^<!DOCTYPE/i.test(doc)) doc = '<!DOCTYPE html>\n' + doc;
      // 垫片+基础样式插到 head 最前，赶在卡自己的 style/script 前面。
      if (/<head[^>]*>/i.test(doc)) doc = doc.replace(/<head[^>]*>/i, m => m + shim + base);
      else if (/<html[^>]*>/i.test(doc)) doc = doc.replace(/<html[^>]*>/i, m => m + '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + shim + base + '</head>');
      else doc = doc.replace(/<!DOCTYPE[^>]*>/i, m => m + '<html><head><meta charset="utf-8">' + shim + base + '</head>');
      doc = /<\/body>/i.test(doc) ? doc.replace(/<\/body>/i, () => touch + resize + '</body>') : doc + touch + resize;
    } else {
      // 片段模板：原样进 body，style/script/link 浏览器自行归位执行。
      doc = '<!DOCTYPE html><html><head><meta charset="utf-8">'
        + '<meta name="viewport" content="width=device-width,initial-scale=1">'
        + shim + base + '</head><body>' + text + touch + resize + '</body></html>';
    }
    const srcdoc = doc.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    // 占位高度尽量贴近卡的 min-height，挂载/卸载时聊天不跳。
    const minHeights = [...text.matchAll(/min-height\s*:\s*(\d+(?:\.\d+)?)px/gi)]
      .map(match => Number(match[1])).filter(value => value >= 80 && value <= 2000);
    const placeholderHeight = minHeights.length ? Math.round(Math.max(...minHeights)) : 240;
    return `<iframe data-rr-card-frame="${id}" data-rr-deferred="1" sandbox="allow-scripts" loading="eager" title="角色卡模板" style="display:block;width:100%;max-width:100%;height:${placeholderHeight}px;border:0;background:transparent;pointer-events:auto;touch-action:manipulation;position:relative;z-index:1" data-rr-srcdoc="${srcdoc}"></iframe>`;
  }
  function extractExecutableSegments(content) {
    const text = String(content || '');
    const frames = [];
    const token = i => `<!--rr-executable-frame-${i}-->`;
    const push = source => { frames.push(cardFrameDocument(source)); return token(frames.length - 1); };
    // 先看围栏/整页之外的部分有没有可执行内容：有就整条一起进一个
    // iframe（脚本可能引用围栏外的 DOM），围栏只解开不单独成框。
    const outside = text
      .replace(HTML_FENCE_PATTERN, '')
      .replace(/(?:<!DOCTYPE[^>]*>\s*)?<html[\s\S]*?(?:<\/html>|$)/gi, '')
      .replace(/<head[\s\S]*?<\/body>/gi, '');
    if (EXECUTABLE_CARD_PATTERN.test(outside)) {
      const unwrapped = text.replace(HTML_FENCE_PATTERN,
        (whole, inner) => /^\s*</.test(inner) ? inner : whole);
      return { text: push(unwrapped), frames, token };
    }
    let out = text.replace(HTML_FENCE_PATTERN, (whole, inner) => {
      const trimmed = inner.trim();
      return /^\s*</.test(trimmed) && /<\/?[a-z][^>]*>/i.test(trimmed)
        ? push(trimmed) : whole;
    });
    out = out.replace(/(?:<!DOCTYPE[^>]*>\s*)?<html[\s\S]*?(?:<\/html>|$)/gi,
      whole => push(whole));
    out = out.replace(/<head[\s\S]*?<\/body>/gi, whole => push(whole));
    return { text: out, frames, token };
  }
  function fullHtmlDocumentsToFrames(content) {
    if (!needsExecutableFrame(content)) return null;
    return sanitizeCardHtml(content);
  }

  async function run(input, rules, chatId, meta = {}, stage = 'display', preview = false) {
    // 参考 lingsha：显示阶段直接对整条原文跑脚本。编辑器测试走 preview 会绕过
    // 「暂时停用」，正式聊天却被它挡住只剩粉卡、测试却能匹配——状态栏兜底
    // 同样不吃这个开关，免得两边结果不一致还查不出原因。
    if (window.areRenderingRulesPaused?.() && !preview && !meta.rrStatusFallback) return { content: input, isHtml: false, trace: [], warnings: [], excluded: false };
    // 酒馆规则绑导入时的聊天 ID，同一张卡的聊天副本 ID 不同；把绑定聊天的角色名
    // 与当前聊天名一并带上，引擎按角色名认对应聊天（旧规则没有 sourceChatName 时靠这里补）。
    if (typeof state !== 'undefined' && state.chats) {
      const current = state.chats[meta.rrChatId || chatId] || state.chats[chatId];
      if (current && !meta.chatName) meta = { ...meta, chatName: current.name || '', originalName: current.originalName || current.name || '' };
      rules = rules.map(rule => {
        if (!engine.isTavernRule(rule) || rule.sourceChatName || rule.scopeChatName) return rule;
        const scope = Array.isArray(rule.chatId) ? rule.chatId : [rule.chatId];
        const bound = scope.map(id => state.chats[id]).find(Boolean);
        return bound ? { ...rule, scopeChatName: bound.originalName || bound.name || '' } : rule;
      });
    }
    // 普通聊天恢复直接返回；不把无关规则、空规则送进 Worker 队列。
    if (!preview) rules = rules.filter(rule => !engine.applicable(rule, chatId, meta, stage));
    // 必含字面预筛：所有酒馆规则显示时都放行逐条试，是长聊天卡的大头。
    // find 里必出现的标记（如 <bottom_status>）正文里没有就必然不匹配，
    // 整条跳过，不进 Worker 也不序列化模板。提取保守，拿不准的不筛。
    if (!preview && engine.requiredLiteral) {
      let lowerInput = null;
      rules = rules.filter(rule => {
        let literal = literalCache.get(rule);
        if (literal === undefined) {
          literal = engine.requiredLiteral(rule);
          literalCache.set(rule, literal);
        }
        if (!literal) return true;
        if (!literal.insensitive) return input.includes(literal.text);
        if (lowerInput === null) lowerInput = input.toLowerCase();
        return lowerInput.includes(literal.text.toLowerCase());
      });
    }
    if (!rules.length) return { content: input, isHtml: false, inlineOnly: false, trace: [], warnings: [], excluded: false };
    // 用内容所属聊天的快照，不读取当前打开的另一个角色；快照同时进入缓存键和 Worker。
    const usesAppearanceVariables = rules.some(rule => [rule.template ?? rule.replaceString, rule.options?.elseTemplate, rule.options?.candidates, rule.options?.suffix, rule.regex ?? rule.findRegex].some(source => typeof source === 'string' && /\{\{\s*(?:char|user|char_name|char_remark|user_name|user_nickname|char_avatar|user_avatar)\s*\}\}/.test(source)));
    if (usesAppearanceVariables && typeof window.getAppearanceVariables === 'function') {
      const chat = typeof state !== 'undefined' ? state.chats?.[meta.rrChatId || chatId] : null;
      meta = { ...meta, appearanceVariables: window.getAppearanceVariables(chat || null) };
    }
    const volatile = rules.some(rule => rule.options?.randomMode === 'reroll');
    // 照 lingsha 的 data-regex-processed：处理过的消息不重跑。EPhone 靠结果
    // 缓存，但键里带 depth/timestamp/messageId 时，每来一条新消息全部旧
    // 消息深度+1、缓存全失效重跑。规则没用深度/时间/随机种子时，
    // 把这些易变字段剔出键，旧消息重渲染直接命中。
    const usesVolatileMeta = rules.some(rule => {
      const o = rule.options || {};
      return Number.isFinite(o.minDepth) || Number.isFinite(o.maxDepth) || o.after
        || o.randomMode || /\{\{\s*(?:random|pick)\b/.test(String(rule.template ?? rule.replaceString ?? ''));
    });
    const keyMeta = usesVolatileMeta ? meta
      : { ...meta, depth: undefined, timestamp: undefined, messageId: undefined };
    const key = !preview && !volatile && input.length <= 50000
      ? hashText(input) + '|' + rules.map(ruleCacheKey).join(',') + '|' + chatId
        + '|' + JSON.stringify(keyMeta) + '|' + stage
      : null;
    if (key && results.has(key)) return results.get(key).result;
    if (key && inflight.has(key)) return inflight.get(key);
    const execute = async () => {
      let active = rules;
      let result;
      const warnings = [];
      // 状态栏兜底照 lingsha 在主线程直接跑：正式聊天每条消息都要排 Worker 队列，
      // Via 上队列慢/超时会把状态规则跳过落粉卡，编辑器单条测试却正常。
      const needsIsolation = !meta.rrStatusFallback && rules.some(rule => rule.options && (rule.options.matchMode || 'regex') === 'regex' && !['map', 'format'].includes(rule.options.action));
      // 旧版规则继续同步执行；新增正则规则仍隔离，普通文字规则无需异步往返。
      if (!needsIsolation) result = engine.run(input, active, chatId, meta, stage, preview);
      else if (typeof Worker === 'undefined') result = directFallback(input, active, chatId, meta, stage, preview);
      else {
        // Only retry after an identified timeout, omitting that offending rule.
        for (let attempts = 0; attempts <= rules.length; attempts++) {
          result = await inWorker(input, active, chatId, meta, stage, preview,
            hashText(active.map(ruleCacheKey).join(',')));
          if (!('failed' in result)) break;
          if (result.failed < 0 && workerMode === 'url') { workerMode = 'blob'; stopWorker(); continue; }
          if (result.failed < 0) { result = directFallback(input, active, chatId, meta, stage, preview); break; }
          // Worker 从没回过消息就超时是 Via 首开加载慢/被拦，不是这条规则卡死：
          // 直接跑全部规则，别把状态栏规则误杀后只剩粉色兜底。
          if (!workerReady) { result = directFallback(input, active, chatId, meta, stage, preview); break; }
          warnings.push(`${active[result.failed].name}：${result.message}`);
          active = active.filter((_, index) => index !== result.failed);
        }
      }
      result.warnings.push(...warnings);
      if (stage === 'display' && result.isHtml) {
        // 按产出内容判断，不按规则长相：任意卡模板（整页/片段/脚本/外链样式/
        // 事件/旧版规则）都走通用卡渲染，纯文字高亮类才走严格净化。
        const cardHtml = meta.rrStatusFallback
          || needsExecutableFrame(result.content)
          || /<style[\s>]|type=["']?(?:checkbox|radio)|<label[\s>]/i.test(result.content)
          || rules.some(rule => rule.options?.allowStyleHtml || engine.isTavernRule(rule));
        result.content = cardHtml ? sanitizeCardHtml(result.content) : sanitizeNewHtml(result.content);
      }
      if (stage === 'copy' || stage === 'export') {
        const template = document.createElement('template');
        template.innerHTML = sanitizeNewHtml(result.content, { forText: true });
        if (result.isHtml) result.content = template.content.textContent || '';
        result.isHtml = false;
      }
      if (!preview) for (const warning of result.warnings) {
        if (!reported.has(warning)) { reported.add(warning); console.warn('[渲染规则]', warning); }
        if (reported.size > 100) reported.delete(reported.values().next().value);
      }
      // 带警告的结果（Worker 超时跳过规则等）不进缓存，重渲染时重试，别把粉色兜底钉死。
      if (key && !result.warnings.length) {
        const bytes = 2 * (key.length + result.content.length);
        if (bytes <= maxResultBytes) {
          if (results.has(key)) resultBytes -= results.get(key).bytes;
          results.set(key, { result, bytes }); resultBytes += bytes;
          while (results.size > 300 || resultBytes > maxResultBytes) {
            const oldest = results.keys().next().value;
            resultBytes -= results.get(oldest).bytes; results.delete(oldest);
          }
        }
      }
      return result;
    };
    // 同步路径不排在其他聊天的正则 Worker 后面。
    let pending;
    if (meta.rrStatusFallback || !rules.some(rule => rule.options && (rule.options.matchMode || 'regex') === 'regex' && !['map', 'format'].includes(rule.options.action))) {
      pending = execute();
    } else {
      pending = queue.then(execute, execute);
      queue = pending.then(() => {}, () => {});
    }
    if (key) {
      const tracked = Promise.resolve(pending).finally(() => {
        if (inflight.get(key) === tracked) inflight.delete(key);
      });
      inflight.set(key, tracked);
      return tracked;
    }
    return pending;
  }

  // 卡模板常按固定宽度（如 360/380px）或 width:100%+padding 设计，进了气泡
  // （还要给头像留位）就比可用宽还宽；作用域容器 overflow:hidden 只会把右边
  // 裁掉，卡显示不全。量出卡的实际内容宽，超宽就整卡等比缩小，完整显示不截边。
  // all6 只靠 zoom 且量宽跳过绝对定位，用户实机右边仍缺一截：可能是 Via 里
  // zoom 没生效、也可能是右边框/角标是绝对定位没量进去。现在量宽把绝对定位
  // 一并算（超大背景层除外）、留内边距给边框阴影，zoom 后立刻复量，没缩到位
  // 就再叠 transform scale 兜底（负 margin 补回占高，免得下面留一大块空白）。
  const positionCache = new WeakMap();
  function measureCardSpan(scope, useScrollWidth = true) {
    const scopeRect = scope.getBoundingClientRect();
    const entries = [];
    const descendants = scope.querySelectorAll('*');
    const limit = Math.min(descendants.length, 1500);
    for (let i = 0; i < limit; i++) {
      const el = descendants[i];
      if (el.tagName === 'STYLE') continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width) continue;
      // 比气泡宽一倍半以上的多半是背景层/全屏装饰，拿它量会把卡缩没。
      if (rect.width > scope.clientWidth * 1.5) continue;
      // getComputedStyle 每元素都贵且会逼布局；定位方式基本不变，缓存住。
      let absolute = positionCache.get(el);
      if (absolute === undefined) {
        absolute = ['absolute', 'fixed'].includes(getComputedStyle(el).position);
        positionCache.set(el, absolute);
      }
      entries.push({
        left: rect.left - scopeRect.left,
        right: rect.right - scopeRect.left,
        absolute
      });
    }
    let left = 0, right = 0;
    for (const entry of entries) {
      if (entry.absolute) continue;
      left = Math.min(left, entry.left);
      right = Math.max(right, entry.right);
    }
    // 绝对定位的角标/贴纸只许把量宽撑出卡身 16px：all7 全算进去，右边探出
    // 的装饰贴纸会把整卡连字一起缩太小（用户说 HTML 太小眼睛花）。
    const hasBase = right > left;
    for (const entry of entries) {
      if (!entry.absolute) continue;
      left = Math.min(left, hasBase ? Math.max(entry.left, left - 16) : entry.left);
      right = Math.max(right, hasBase ? Math.min(entry.right, right + 16) : entry.right);
    }
    // scrollWidth 能量到被 overflow 裁掉的溢出部分，和 rect 取大者。
    // zoom 后 scrollWidth 可能仍报缩小前的值，复量时不能用它，会二次缩小。
    if (useScrollWidth) {
      right = Math.max(right, hasBase
        ? Math.min(scope.scrollWidth, right + 16)
        : scope.scrollWidth);
    }
    return { left, right, span: right - left };
  }
  // 卡按宽屏设计的多列信息格（DATE 值 LOC 值 / TIME 值 WEAR 值）进了窄气泡
  // 不溢出、只是把值格挤成一字一行的竖排，量宽缩放救不了。检测到格子又窄
  // 又高（明显被挤）就重排：标签/值成对的四列改两列逐对堆，其余多列改两列，
  // flex 一行挤的改换行。只动被挤的容器，正常卡不碰；每容器只重排一次。
  function reflowSqueezedCard(root) {
    if (!root || !root.querySelectorAll) return false;
    let changed = false;
    const squeezed = el => {
      const text = (el.textContent || '').trim();
      if (text.length < 6) return false;
      const rect = el.getBoundingClientRect();
      if (!rect.width || rect.width > 104) return false;
      const font = parseFloat(getComputedStyle(el).fontSize) || 14;
      return rect.height >= font * 3.2 && rect.width <= font * 7;
    };
    for (const box of root.querySelectorAll('*')) {
      if (box.dataset?.rrReflow || box.children.length < 3) continue;
      const style = getComputedStyle(box);
      const kids = [...box.children].filter(el => el.tagName !== 'STYLE');
      if (kids.length < 3) continue;
      if (style.display === 'grid') {
        const cols = (style.gridTemplateColumns || '').split(/\s+/).filter(Boolean).length;
        if (cols < 2) continue;
        // 两列信息格每格内部还是 label/value flex（顾言 gy-info-box）：
        // 被挤的是孙子 value，只看直接子元素会漏，整格竖排。
        const bad = kids.filter(squeezed);
        const badDeep = bad.length ? bad
          : [...box.querySelectorAll('*')].filter(squeezed);
        if (!badDeep.length) continue;
        if (cols === 2) {
          box.style.gridTemplateColumns = 'minmax(0,1fr)';
          for (const kid of kids) kid.style.minWidth = '0';
          box.dataset.rrReflow = '1';
          changed = true;
          continue;
        }
        const labelValue = kids.length >= 4 && kids.length % 2 === 0
          && kids.every((el, i) => i % 2 === 1
            || (el.textContent || '').trim().length <= 14);
        box.style.gridTemplateColumns = labelValue
          ? 'max-content minmax(0,1fr)' : 'repeat(2,minmax(0,1fr))';
        for (const kid of kids) kid.style.minWidth = '0';
        box.dataset.rrReflow = '1';
        changed = true;
      } else if (style.display === 'flex' && style.flexDirection.startsWith('row')
        && style.flexWrap === 'nowrap') {
        if (kids.filter(squeezed).length < 2) continue;
        box.style.flexWrap = 'wrap';
        for (const kid of kids) {
          kid.style.flex = '1 1 42%';
          kid.style.minWidth = '0';
        }
        box.dataset.rrReflow = '1';
        changed = true;
      }
    }
    return changed;
  }
  function fitCardScope(scope, force = false) {
    if (!scope || !scope.isConnected) return;
    const avail = scope.clientWidth - 2; // 作用域左右各 2px 内边距给边框阴影
    if (avail <= 0) return;
    // 先重排被挤的多列格再量宽：重排后卡高变了、宽也可能不再溢出。
    const reflowed = reflowSqueezedCard(scope);
    // 同一宽度适配过就别重复量：滚动进视口、延迟重试、resize 都会反复触发，
    // 每次量宽遍历上千元素读 rect，是聊天滚动卡顿的大头。点击展开/图片
    // 加载会改变卡宽，那两处传 force 强制重测；宽度变了自然重测。
    if (!force && !reflowed && scope.dataset.rrFitWidth === String(scope.clientWidth)) return;
    scope.dataset.rrFitWidth = String(scope.clientWidth);
    const kids = [...scope.children].filter(el => el.tagName !== 'STYLE');
    if (!kids.length) return;
    for (const kid of kids) {
      kid.style.zoom = '';
      if (kid.dataset.rrFitTransform) {
        kid.style.transform = kid.dataset.rrOrigTransform || '';
        kid.style.marginBottom = kid.dataset.rrOrigMarginBottom || '';
        delete kid.dataset.rrFitTransform;
      }
    }
    const { left, span } = measureCardSpan(scope);
    scope.classList.remove('rr-fit-floor');
    if (span <= avail + 1 && left >= -1) { delete scope.dataset.rrFit; return; }
    // 缩放下限 0.85：再小字就看不清（用户说 HTML 太小眼睛花）。宁可气泡
    // 占满整行（CSS 已放宽），到下限还溢出就横向可滑，不截字也不缩没。
    const MIN_FIT_RATIO = 0.85;
    const ratio = Math.max(MIN_FIT_RATIO, avail / span);
    for (const kid of kids) kid.style.zoom = String(ratio);
    // 复量：zoom 在 Via 里若被忽略，右边还是溢出，叠 transform scale 兜底。
    // 容差放宽到 2%：zoom 后 rect 有亚像素误差，卡着 1px 会误叠 transform 二次缩小。
    const after = measureCardSpan(scope, false);
    if (after.span > avail + Math.max(2, avail * 0.02)) {
      // zoom 实际生效比例：被忽略时约 1、生效时约 ratio。总视觉缩放不低于下限。
      const zoomEffect = span > 0 ? Math.min(1, after.span / span) : 1;
      const extra = Math.min(1, Math.max(MIN_FIT_RATIO / Math.max(zoomEffect, 0.01),
        avail / after.span));
      for (const kid of kids) {
        if (kid.dataset.rrOrigTransform === undefined) {
          kid.dataset.rrOrigTransform = kid.style.transform || '';
          kid.dataset.rrOrigMarginBottom = kid.style.marginBottom || '';
        }
        const shift = after.left < 0 ? -after.left * extra : 0;
        kid.style.transformOrigin = 'top left';
        kid.style.transform = `translateX(${shift}px) scale(${extra})`
          + (kid.dataset.rrOrigTransform ? ' ' + kid.dataset.rrOrigTransform : '');
        const height = kid.getBoundingClientRect().height;
        const origMb = parseFloat(getComputedStyle(kid).marginBottom) || 0;
        kid.style.marginBottom = `${origMb - height * (1 - extra)}px`;
        kid.dataset.rrFitTransform = '1';
      }
      scope.dataset.rrFit = (zoomEffect * extra).toFixed(3) + 't';
      // 到缩放下限还溢出：作用域改横向可滑，右边滑得到，不截字。
      // 用已量到的 after.span 推算，不再整卡重测一遍。
      if (after.span * extra > avail + 2) scope.classList.add('rr-fit-floor');
    } else {
      scope.dataset.rrFit = ratio.toFixed(3);
      if (after.span > avail + 2) scope.classList.add('rr-fit-floor');
    }
  }
  const pendingFitScopes = new Set();
  const pendingForceScopes = new Set();
  let fitScheduled = false;
  function scheduleFitCardScopes(scopes, force = false) {
    if (scopes) for (const scope of scopes) {
      pendingFitScopes.add(scope);
      if (force) pendingForceScopes.add(scope);
    }
    if (fitScheduled) return;
    fitScheduled = true;
    requestAnimationFrame(() => {
      fitScheduled = false;
      const list = pendingFitScopes.size
        ? [...pendingFitScopes]
        : [...document.querySelectorAll('.rr-card-scope')];
      const forced = new Set(pendingForceScopes);
      pendingFitScopes.clear();
      pendingForceScopes.clear();
      for (const scope of list) fitCardScope(scope, forced.has(scope));
    });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !window.__rrFitBound) {
    window.__rrFitBound = true;
    const collectScopes = node => {
      if (!node || node.nodeType !== 1) return [];
      const found = node.classList?.contains('rr-card-scope') ? [node] : [];
      // getElementsByClassName 比 querySelectorAll 便宜；body 子树观察
      // 每次 DOM 变动都跑，流式输出时别在选择器上烧时间。
      return found.concat([...node.getElementsByClassName?.('rr-card-scope') || []]);
    };
    const startFitObserver = () => {
      scheduleFitCardScopes();
      // 卡插入时聊天页可能还藏着（量宽为 0 直接跳过）或字体/图片没到位，
      // 之后没人再量、右边就一直缺。进视口时和插入后延迟各补量一次。
      const seen = typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(entries => {
            const scopes = entries.filter(e => e.isIntersecting).map(e => e.target);
            if (scopes.length) scheduleFitCardScopes(scopes);
          })
        : null;
      const watch = scopes => {
        for (const scope of scopes) {
          seen?.observe(scope);
          if (!scope.dataset.rrFitRetry) {
            scope.dataset.rrFitRetry = '1';
            setTimeout(() => scheduleFitCardScopes([scope]), 350);
            // 已缩放的卡对字体晚到更敏感，1200ms 那次强制复量；没缩放的跳过。
            setTimeout(() => scheduleFitCardScopes([scope], !!scope.dataset.rrFit), 1200);
          }
        }
      };
      watch([...document.querySelectorAll('.rr-card-scope')]);
      new MutationObserver(mutations => {
        const scopes = mutations.flatMap(mutation => [...mutation.addedNodes].flatMap(collectScopes));
        if (scopes.length) { watch(scopes); scheduleFitCardScopes(scopes); }
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) startFitObserver();
    else document.addEventListener('DOMContentLoaded', startFitObserver, { once: true });
    // 图片后加载、展开动画结束都会改变卡宽，重新量一次。
    document.addEventListener('load', event => {
      const scope = event.target.closest?.('.rr-card-scope');
      if (scope) scheduleFitCardScopes([scope], true);
    }, true);
    document.addEventListener('click', event => {
      const scope = event.target.closest?.('.rr-card-scope');
      if (scope) setTimeout(() => scheduleFitCardScopes([scope], true), 380);
    });
    // resize 连续触发（旋转/键盘弹起）防抖后再量，同宽的卡会被宽度记忆跳过。
    let resizeTimer = null;
    window.addEventListener?.('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => scheduleFitCardScopes(), 150);
    });
  }

  // 版本标记：截图里能确认 Via 加载的是不是新版渲染代码。
  window.__EPHONE_RENDER_VERSION = '2026-12-31-generic-card-template';
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.dataset.ephoneRenderVersion = window.__EPHONE_RENDER_VERSION;
  // 卡内 onclick/script 已被净化剥掉，点击展开靠委托模拟：解析出的安全操作
  // （data-rr-actions）、checkbox hack、details、aria/data-toggle、锚点
  // :target、:hover 展开、计数，解析不出的靠「展开提示 + 隐藏区」启发式。
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !window.__rrCounterBound) {
    window.__rrCounterBound = true;
    const resolveChain = (chain, trigger, scope) => {
      let els = [trigger];
      for (const step of chain || []) {
        const next = [];
        for (const el of els) {
          if (!el) continue;
          try {
            if (step.t === 'self') next.push(trigger);
            else if (step.t === 'scope') next.push(scope);
            else if (step.t === 'id') next.push(scope.querySelector('#' + CSS.escape(step.v)) || document.getElementById(step.v));
            else if (step.t === 'sel') next.push(...(step.all ? scope.querySelectorAll(step.v) : [scope.querySelector(step.v)]));
            else if (step.t === 'closest') next.push(el.closest(step.v));
            else if (step.t === 'parent') next.push(el.parentElement);
            else if (step.t === 'next') next.push(el.nextElementSibling);
            else if (step.t === 'prev') next.push(el.previousElementSibling);
            else if (step.t === 'firstChild') next.push(el.firstElementChild);
            else if (step.t === 'child') next.push(el.children[step.v]);
            else if (step.t === 'query') next.push(...(step.all ? el.querySelectorAll(step.v) : [el.querySelector(step.v)]));
          } catch (_) { /* 选择器不合法就跳过这步 */ }
        }
        els = [...new Set(next.filter(Boolean))].filter(el => el === scope || scope.contains(el));
        if (!els.length) break;
      }
      return els;
    };
    const syncModalScope = scope => {
      const open = [...scope.querySelectorAll('[class*="modal"],[class*="popup"],[class*="dialog"],[class*="overlay"],[class*="drawer"]')]
        .some(el => getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden'
          && (el.classList.contains('rr-open') || el.dataset.rrHeuristicOpen
            || [...el.classList].some(c => /open|show|active|visible/i.test(c))
            || (el.style.display && el.style.display !== 'none')));
      scope.classList.toggle('rr-modal-open', open);
      // fixed 弹窗已被改成 absolute，作用域 overflow:hidden 会把弹窗裁掉。
      scope.style.overflow = open ? 'visible' : '';
    };
    const applyOps = (ops, trigger, scope) => {
      for (const op of ops) {
        for (const el of resolveChain(op.target, trigger, scope)) {
          if (op.op === 'toggleClass') el.classList.toggle(op.v);
          else if (op.op === 'addClass') el.classList.add(...String(op.v).split(/\\s+/).filter(Boolean));
          else if (op.op === 'removeClass') el.classList.remove(op.v);
          else if (op.op === 'setClass') el.className = op.v;
          else if (op.op === 'setStyle' && /^--[\w-]+$|^[a-zA-Z]+$/.test(op.prop)) el.style[op.prop] = op.v;
          else if (op.op === 'toggleStyle' && /^[a-zA-Z]+$/.test(op.prop)) {
            const current = el.style[op.prop] || getComputedStyle(el)[op.prop];
            el.style[op.prop] = current === op.v ? op.v2 : op.v;
          }
          else if (op.op === 'toggleHidden') el.hidden = !el.hidden;
          else if (op.op === 'setHidden') el.hidden = !!op.v;
          else if (op.op === 'setAttr' && ['open', 'hidden', 'aria-expanded', 'class'].includes(op.prop)) el.setAttribute(op.prop, op.v);
          else if (op.op === 'removeAttr' && ['open', 'hidden', 'aria-expanded', 'class'].includes(op.prop)) el.removeAttribute(op.prop);
          // 图标/提示文字切换：值是净化时编码的字面量（已拦脚本/事件属性），
          // toggle 用标记交替，免得和浏览器序列化后的 innerHTML 比对不上。
          else if (op.op === 'setHtml') el.innerHTML = op.v;
          else if (op.op === 'toggleHtml') {
            el.innerHTML = el.dataset.rrHtmlAlt ? op.v2 : op.v;
            if (el.dataset.rrHtmlAlt) delete el.dataset.rrHtmlAlt; else el.dataset.rrHtmlAlt = '1';
          }
          else if (op.op === 'setText') el.textContent = op.v;
          else if (op.op === 'toggleText') {
            el.textContent = el.dataset.rrTextAlt ? op.v2 : op.v;
            if (el.dataset.rrTextAlt) delete el.dataset.rrTextAlt; else el.dataset.rrTextAlt = '1';
          }
        }
      }
      syncModalScope(scope);
    };
    const isHiddenCandidate = el => {
      if (!el || ['STYLE', 'INPUT', 'SCRIPT'].includes(el.tagName)) return false;
      if (!el.textContent.trim() && !el.querySelector('img')) return false;
      if (el.dataset.rrHeuristicOpen) return true;
      if (el.hidden) return true;
      const style = getComputedStyle(el);
      return style.display === 'none' || style.visibility === 'hidden'
        || (style.opacity === '0' && /modal|popup|dialog|overlay|drawer|panel|more|detail|extra|expand|sub/i.test(el.className || ''));
    };
    const toggleHeuristic = (hint, scope) => {
      // 关闭提示：先关最近的弹窗祖先。
      if (/关闭|收起|close|×|✕/i.test(hint.textContent || '') || /close/i.test(hint.className || '')) {
        const box = hint.closest('[class*="modal"],[class*="popup"],[class*="dialog"],[class*="overlay"],[class*="drawer"],[data-rr-heuristic-open]');
        if (box && scope.contains(box)) {
          box.style.display = 'none';
          delete box.dataset.rrHeuristicOpen;
          box.classList.remove('rr-open');
          syncModalScope(scope);
          return true;
        }
      }
      let candidate = null;
      for (let root = hint.parentElement; root && !candidate; root = root === scope ? null : root.parentElement) {
        candidate = [...root.querySelectorAll('*')].find(el =>
          el !== hint && !el.contains(hint) && isHiddenCandidate(el));
        if (root === scope) break;
      }
      if (!candidate) return false;
      if (candidate.dataset.rrHeuristicOpen) {
        candidate.style.display = candidate.dataset.rrPrevDisplay || 'none';
        candidate.style.visibility = candidate.dataset.rrPrevVisibility || '';
        candidate.style.opacity = candidate.dataset.rrPrevOpacity || '';
        candidate.style.maxHeight = candidate.dataset.rrPrevMaxHeight || '';
        delete candidate.dataset.rrHeuristicOpen;
        candidate.classList.remove('rr-open');
      } else {
        candidate.dataset.rrPrevDisplay = candidate.style.display || '';
        candidate.dataset.rrPrevVisibility = candidate.style.visibility || '';
        candidate.dataset.rrPrevOpacity = candidate.style.opacity || '';
        candidate.dataset.rrPrevMaxHeight = candidate.style.maxHeight || '';
        candidate.hidden = false;
        candidate.style.display = 'block';
        candidate.style.visibility = 'visible';
        candidate.style.opacity = '1';
        candidate.style.maxHeight = 'none';
        candidate.dataset.rrHeuristicOpen = '1';
        candidate.classList.add('rr-open');
      }
      syncModalScope(scope);
      return true;
    };
    const hintOf = (target, scope) => {
      for (let el = target; el && el !== scope; el = el.parentElement) {
        const text = (el.textContent || '').trim();
        if (text.length <= 40 && /轻触|点击|点开|展开|弹开|打开|查看|详情|更多|收起|关闭|▾|▼|⌄|›/.test(text)) return el;
        if (/toggle|expand|open-btn|modal|popup|close/i.test(el.className || '')
          || el.style?.cursor === 'pointer' || el.hasAttribute?.('data-rr-onclick-unknown')) return el;
      }
      return null;
    };
    document.addEventListener('click', event => {
      const scope = event.target.closest?.('.rr-card-scope');
      if (!scope) return;
      const triggerSelector = '[data-rr-actions],[data-rr-counter],[data-rr-onclick-unknown],label,summary,a[href^="#"],[aria-expanded],[data-toggle],[data-bs-toggle]';
      let trigger = event.target.closest?.(triggerSelector);
      if (trigger && !scope.contains(trigger)) trigger = null;
      if (!trigger && event.clientX !== undefined) {
        // 装饰层/图片盖在触发元素上面时，点到的不是触发元素本身：
        // 从点击点往下找被盖住的触发/提示元素。
        for (const el of document.elementsFromPoint(event.clientX, event.clientY)) {
          if (!scope.contains(el)) continue;
          trigger = el.closest?.(triggerSelector) || hintOf(el, scope);
          if (trigger && scope.contains(trigger)) break;
          trigger = null;
        }
      }
      if (trigger?.tagName === 'LABEL') {
        // checkbox hack：Via 里 label 点 display:none 的 checkbox 有时不切换，
        // 手动切换并拦默认行为，避免和原生切换抵消。label 包 input 同样处理。
        const input = (trigger.getAttribute('for') && document.getElementById(trigger.getAttribute('for')))
          || trigger.querySelector('input[type="checkbox"],input[type="radio"]');
        if (input && ['checkbox', 'radio'].includes(input.type)) {
          event.preventDefault();
          input.checked = input.type === 'radio' ? true : !input.checked;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          return;
        }
      }
      if (trigger?.tagName === 'SUMMARY') return; // details 原生展开
      if (trigger?.dataset.rrActions) {
        event.preventDefault();
        try { applyOps(JSON.parse(trigger.dataset.rrActions), trigger, scope); } catch (_) { /* 编码损坏就走启发式 */ }
        return;
      }
      const toggleTargetId = trigger?.getAttribute('aria-controls')
        || (trigger?.dataset.target || trigger?.dataset.bsTarget || '').replace(/^#/, '');
      if (trigger && (trigger.hasAttribute('aria-expanded') || trigger.dataset.toggle || trigger.dataset.bsToggle)) {
        const box = toggleTargetId && document.getElementById(toggleTargetId);
        if (box && scope.contains(box)) {
          event.preventDefault();
          const open = getComputedStyle(box).display === 'none';
          box.hidden = !open;
          box.style.display = open ? 'block' : 'none';
          box.classList.toggle('rr-open', open);
          trigger.setAttribute('aria-expanded', String(open));
          syncModalScope(scope);
          return;
        }
      }
      if (trigger?.tagName === 'A' && trigger.getAttribute('href')?.startsWith('#')) {
        const box = document.getElementById(trigger.getAttribute('href').slice(1));
        if (box && scope.contains(box)) {
          event.preventDefault();
          const was = box.classList.contains('rr-target');
          scope.querySelectorAll('.rr-target').forEach(el => el.classList.remove('rr-target'));
          box.classList.toggle('rr-target', !was);
          syncModalScope(scope);
          return;
        }
      }
      if (trigger?.dataset.rrCounter) {
        const walker = document.createTreeWalker(trigger, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const match = /\d[\d,]*/.exec(node.textContent);
          if (!match) continue;
          const current = Number(match[0].replace(/,/g, ''));
          const next = trigger.dataset.rrCounted ? current - 1 : current + 1;
          node.textContent = node.textContent.slice(0, match.index) + next + node.textContent.slice(match.index + match[0].length);
          if (trigger.dataset.rrCounted) delete trigger.dataset.rrCounted; else trigger.dataset.rrCounted = '1';
          trigger.classList.toggle('rr-counted', !!trigger.dataset.rrCounted);
          break;
        }
        return;
      }
      // :hover 展开优先于启发式：模糊区常带 cursor:pointer，启发式先截走
      // 就轮不到 hover 切换（顾言 HOVER TO REVEAL 点不了就是这个）。
      if (scope.dataset.rrHover) {
        // 点一下给祖先链加 .rr-open（复制的选择器生效），再点收起；
        // .a:hover + .b 这类兄弟选择器点 .b 时，.a 不在祖先链里，
        // 把每层的前置兄弟也带上。
        const chain = [];
        for (let el = event.target; el && el !== scope; el = el.parentElement) {
          chain.push(el);
          for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) chain.push(sib);
        }
        const opening = !chain.some(el => el.classList?.contains('rr-open'));
        chain.forEach(el => el.classList?.toggle('rr-open', opening));
        syncModalScope(scope);
        event.preventDefault();
        return;
      }
      const hint = (trigger?.hasAttribute('data-rr-onclick-unknown') ? trigger : null)
        || hintOf(event.target, scope);
      if (hint && toggleHeuristic(hint, scope)) { event.preventDefault(); return; }
    });
  }

  window.RenderingRuleRuntime = { run, sanitizeNewHtml, sanitizeCardHtml, fullHtmlDocumentsToFrames, needsExecutableFrame, fitCardScope, reflowSqueezedCard, scheduleFitCardScopes, mountCardFrame, unmountCardFrame, activeCardFrameCount: () => activeCardFrames.size, clear() { results.clear(); inflight.clear(); templateHashCache.clear(); resultBytes = 0; reported.clear(); } };
  window.applyRenderingRulesForStage = async (content, chatId, meta = {}, stage = 'copy') => {
    const rules = await db.renderingRules.toArray();
    return run(content, rules, chatId, meta, stage);
  };
})();
