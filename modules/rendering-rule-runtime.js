(function () {
  'use strict';
  let worker = null, workerBlob = null, sequence = 0, queue = Promise.resolve();
  const results = new Map();
  let resultBytes = 0;
  const maxResultBytes = 2 * 1024 * 1024;
  const reported = new Set();
  const runtimeUrl = new URL(document.currentScript?.src || location.href);
  const workerSource = new URL('rendering-rule-worker.js', runtimeUrl);
  workerSource.search = runtimeUrl.search;
  const workerUrl = workerSource.href;
  const engine = window.RenderingRuleEngine;

  function stopWorker() {
    worker?.terminate(); worker = null;
    if (workerBlob) { URL.revokeObjectURL(workerBlob); workerBlob = null; }
  }

  let workerMode = location.protocol === 'file:' ? 'blob' : 'url';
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

  function inWorker(input, rules, chatId, meta, stage, preview) {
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
        worker.postMessage({ id, input, rules: rules.map(withoutCompiledFields), chatId, meta, stage, preview });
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

  function sanitizeNewHtml(content) {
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
      return s.startsWith(scope) ? s : `${scope} ${s}`;
    }).join(',');
    const walk = text => {
      let out = '', i = 0;
      while (i < text.length) {
        const open = text.indexOf('{', i);
        if (open < 0) { out += text.slice(i); break; }
        const prelude = text.slice(i, open);
        let depth = 1, j = open + 1;
        while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
        const inner = text.slice(open + 1, j - 1);
        const head = prelude.trim();
        if (/^@(media|supports|layer)\b/i.test(head)) out += `${prelude}{${walk(inner)}}`;
        else if (/^@(-webkit-)?keyframes\b/i.test(head)) out += `${prelude}{${inner}}`;
        else if (head.startsWith('@')) { /* @font-face 等外部资源规则丢弃 */ }
        else if (head) out += `${scopeSelector(head)}{${cleanBody(inner)}}`;
        i = j;
      }
      return out;
    };
    return walk(String(css)
      .replace(/@import[^;]+;/gi, '')
      .replace(/expression\s*\([^)]*\)/gi, '')
      .replace(/url\s*\(\s*['"]?\s*javascript:[^)]*\)/gi, 'none'));
  }

  // 酒馆卡状态栏专用净化：保留 <style> 与 style 属性（卡片靠它排版），
  // 仍剥脚本/框架/表单、on* 事件属性与 javascript: 链接，卡内 JS 永不执行。
  function sanitizeCardHtml(content) {
    const template = document.createElement('template');
    template.innerHTML = content;
    const allowed = new Set(['DIV', 'SPAN', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'MARK', 'SMALL', 'BLOCKQUOTE', 'ASIDE', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TH', 'TD', 'UL', 'OL', 'LI', 'PRE', 'CODE', 'A', 'IMG', 'HR', 'STYLE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'NAV', 'FIGURE', 'FIGCAPTION', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BUTTON', 'LABEL', 'PROGRESS', 'METER', 'INPUT']);
    // 状态卡常用 checkbox hack 展开（#toggle:checked ~ .main）：保留 checkbox/radio 与 label，
    // 但每张卡 id 加唯一后缀，免得同屏多张卡 label 点到第一张；onclick 不执行，点赞/评论/转发
    // 这类计数点击转成 data 标记，由下面的委托处理安全地 +1。
    const uid = 'rr' + Math.random().toString(36).slice(2, 9);
    const scopeClass = 'rr-card-' + uid;
    const idMap = new Map();
    for (const element of template.content.querySelectorAll('[id]')) {
      const oldId = element.getAttribute('id');
      if (oldId && !idMap.has(oldId)) idMap.set(oldId, oldId + '-' + uid);
    }
    for (const element of [...template.content.querySelectorAll('*')]) {
      if (element.tagName === 'INPUT' && !['checkbox', 'radio'].includes((element.getAttribute('type') || '').toLowerCase())) {
        element.remove();
        continue;
      }
      if (!allowed.has(element.tagName)) {
        if (['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'LINK', 'META', 'TITLE', 'BASE', 'TEXTAREA', 'SELECT', 'VIDEO', 'AUDIO', 'SOURCE', 'CANVAS', 'SVG', 'MATH'].includes(element.tagName)) element.remove();
        else element.replaceWith(...element.childNodes);
        continue;
      }
      if (element.tagName === 'STYLE') {
        for (const [oldId, newId] of idMap) {
          element.textContent = element.textContent.replace(new RegExp('#' + oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])', 'g'), '#' + newId);
        }
        element.textContent = scopeCardCss(element.textContent, scopeClass);
      }
      for (const attribute of [...element.attributes]) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value;
        if (name === 'onclick') { element.setAttribute('data-rr-counter', '1'); element.removeAttribute(name); continue; }
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'xlink:href') { element.removeAttribute(name); continue; }
        if (name === 'id' && idMap.has(value)) { element.setAttribute('id', idMap.get(value)); continue; }
        if (name === 'for' && idMap.has(value)) { element.setAttribute('for', idMap.get(value)); continue; }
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
        if (!['class', 'id', 'title', 'open', 'alt', 'colspan', 'rowspan', 'href', 'src', 'style', 'type', 'value', 'max', 'min', 'for', 'name', 'checked'].includes(name) && !name.startsWith('data-')) element.removeAttribute(name);
      }
      if (element.tagName === 'A') element.setAttribute('rel', 'noopener noreferrer');
      if (element.tagName === 'BUTTON') element.setAttribute('type', 'button');
    }
    // 包一层本卡作用域：卡样式只管自己；约束样式放最前，卡自带 img 尺寸规则后写覆盖。
    // 没写尺寸的外部图片不再按原图撑爆气泡，整页卡宽度收进气泡。
    return `<div class="rr-card-scope ${scopeClass}" style="width:100%;max-width:100%;overflow:hidden;position:relative;box-sizing:border-box">`
      + `<style>.${scopeClass}{width:100%;max-width:100%;box-sizing:border-box}`
      + `.${scopeClass} *, .${scopeClass} *::before, .${scopeClass} *::after{box-sizing:border-box}`
      + `.${scopeClass} img{max-width:100%;height:auto}</style>`
      + template.innerHTML + '</div>';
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
    if (!rules.length) return { content: input, isHtml: false, inlineOnly: false, trace: [], warnings: [], excluded: false };
    // 用内容所属聊天的快照，不读取当前打开的另一个角色；快照同时进入缓存键和 Worker。
    const usesAppearanceVariables = rules.some(rule => [rule.template ?? rule.replaceString, rule.options?.elseTemplate, rule.options?.candidates, rule.options?.suffix, rule.regex ?? rule.findRegex].some(source => typeof source === 'string' && /\{\{\s*(?:char|user|char_name|char_remark|user_name|user_nickname|char_avatar|user_avatar)\s*\}\}/.test(source)));
    if (usesAppearanceVariables && typeof window.getAppearanceVariables === 'function') {
      const chat = typeof state !== 'undefined' ? state.chats?.[meta.rrChatId || chatId] : null;
      meta = { ...meta, appearanceVariables: window.getAppearanceVariables(chat || null) };
    }
    const volatile = rules.some(rule => rule.options?.randomMode === 'reroll');
    const key = !preview && !volatile && input.length <= 50000 ? JSON.stringify([input, rules.map(rule => [engine.fingerprint(rule), rule.executionOrder, rule.isEnabled, rule.chatId, rule.doNotSend, rule.sourceChatName || rule.scopeChatName || '']), chatId, meta, stage]) : null;
    if (key && results.has(key)) return results.get(key).result;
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
          result = await inWorker(input, active, chatId, meta, stage, preview);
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
      const hasLegacyHtml = rules.some(rule => !rule.options && /<\/?[a-z][^>]*>/i.test(rule.template ?? rule.replaceString ?? ''));
      if (stage === 'display' && result.isHtml && !hasLegacyHtml) {
        // 状态栏兜底产出、或模板自带 <style> 的卡（编辑保存可能丢 allowStyleHtml），
        // 走卡片净化保留样式/展开结构；其余仍走严格净化。
        const cardHtml = meta.rrStatusFallback
          || rules.some(rule => rule.options?.allowStyleHtml || /<style[\s>]/i.test(String(rule.template ?? rule.replaceString ?? '')));
        result.content = cardHtml ? sanitizeCardHtml(result.content) : sanitizeNewHtml(result.content);
      }
      if (stage === 'copy' || stage === 'export') {
        const template = document.createElement('template');
        template.innerHTML = sanitizeNewHtml(result.content);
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
    if (meta.rrStatusFallback || !rules.some(rule => rule.options && (rule.options.matchMode || 'regex') === 'regex' && !['map', 'format'].includes(rule.options.action))) return execute();
    const pending = queue.then(execute, execute);
    queue = pending.then(() => {}, () => {});
    return pending;
  }

  // 卡模板常按固定宽度（如 360/380px）或 width:100%+padding 设计，进了气泡
  // （还要给头像留位）就比可用宽还宽；作用域容器 overflow:hidden 只会把右边
  // 裁掉，卡显示不全。量出卡的实际内容宽，超宽就整卡等比缩小，完整显示不截边。
  // all6 只靠 zoom 且量宽跳过绝对定位，用户实机右边仍缺一截：可能是 Via 里
  // zoom 没生效、也可能是右边框/角标是绝对定位没量进去。现在量宽把绝对定位
  // 一并算（超大背景层除外）、留内边距给边框阴影，zoom 后立刻复量，没缩到位
  // 就再叠 transform scale 兜底（负 margin 补回占高，免得下面留一大块空白）。
  function measureCardSpan(scope, useScrollWidth = true) {
    const scopeRect = scope.getBoundingClientRect();
    const entries = [];
    const descendants = scope.querySelectorAll('*');
    const limit = Math.min(descendants.length, 3000);
    for (let i = 0; i < limit; i++) {
      const el = descendants[i];
      if (el.tagName === 'STYLE') continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width) continue;
      // 比气泡宽一倍半以上的多半是背景层/全屏装饰，拿它量会把卡缩没。
      if (rect.width > scope.clientWidth * 1.5) continue;
      entries.push({
        left: rect.left - scopeRect.left,
        right: rect.right - scopeRect.left,
        absolute: ['absolute', 'fixed'].includes(getComputedStyle(el).position)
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
  function fitCardScope(scope) {
    if (!scope || !scope.isConnected) return;
    const avail = scope.clientWidth - 2; // 作用域左右各 2px 内边距给边框阴影
    if (avail <= 0) return;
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
    } else {
      scope.dataset.rrFit = ratio.toFixed(3);
    }
    // 到缩放下限还溢出：作用域改横向可滑，右边滑得到，不截字。
    if (measureCardSpan(scope, false).span > avail + 2) {
      scope.classList.add('rr-fit-floor');
    }
  }
  const pendingFitScopes = new Set();
  let fitScheduled = false;
  function scheduleFitCardScopes(scopes) {
    if (scopes) for (const scope of scopes) pendingFitScopes.add(scope);
    if (fitScheduled) return;
    fitScheduled = true;
    requestAnimationFrame(() => {
      fitScheduled = false;
      const list = pendingFitScopes.size
        ? [...pendingFitScopes]
        : [...document.querySelectorAll('.rr-card-scope')];
      pendingFitScopes.clear();
      for (const scope of list) fitCardScope(scope);
    });
  }
  if (typeof document !== 'undefined' && !window.__rrFitBound) {
    window.__rrFitBound = true;
    const collectScopes = node => {
      if (!node || node.nodeType !== 1) return [];
      const found = node.classList?.contains('rr-card-scope') ? [node] : [];
      return found.concat([...node.querySelectorAll?.('.rr-card-scope') || []]);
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
            setTimeout(() => scheduleFitCardScopes([scope]), 1200);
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
      if (scope) scheduleFitCardScopes([scope]);
    }, true);
    document.addEventListener('click', event => {
      const scope = event.target.closest?.('.rr-card-scope');
      if (scope) setTimeout(() => scheduleFitCardScopes([scope]), 380);
    });
    window.addEventListener('resize', () => scheduleFitCardScopes());
  }

  // 版本标记：截图里能确认 Via 加载的是不是新版渲染代码。
  window.__EPHONE_RENDER_VERSION = '2026-12-30-tavern-all8';
  if (typeof document !== 'undefined') document.documentElement.dataset.ephoneRenderVersion = window.__EPHONE_RENDER_VERSION;
  // 卡内 onclick 已被净化剥掉；点赞/评论/转发计数用委托安全等价：点一下数字 +1，再点 -1。
  if (typeof document !== 'undefined' && !window.__rrCounterBound) {
    window.__rrCounterBound = true;
    // checkbox hack 展开兜底：Via WebView 里 label[for] 点 display:none 的
    // checkbox 有时不切换，展开区（字段都在里面）就永远打不开、卡里没字。
    // 在卡作用域内手动切换并拦掉默认行为，避免和原生切换抵消成没点。
    document.addEventListener('click', event => {
      const label = event.target.closest?.('.rr-card-scope label[for]');
      if (!label) return;
      const input = document.getElementById(label.getAttribute('for'));
      if (!input || !['checkbox', 'radio'].includes(input.type)) return;
      event.preventDefault();
      input.checked = input.type === 'radio' ? true : !input.checked;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.addEventListener('click', event => {
      const target = event.target.closest?.('[data-rr-counter]');
      if (!target) return;
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const match = /\d[\d,]*/.exec(node.textContent);
        if (!match) continue;
        const current = Number(match[0].replace(/,/g, ''));
        const next = target.dataset.rrCounted ? current - 1 : current + 1;
        node.textContent = node.textContent.slice(0, match.index) + next + node.textContent.slice(match.index + match[0].length);
        if (target.dataset.rrCounted) delete target.dataset.rrCounted; else target.dataset.rrCounted = '1';
        target.classList.toggle('rr-counted', !!target.dataset.rrCounted);
        break;
      }
    });
  }

  window.RenderingRuleRuntime = { run, sanitizeNewHtml, sanitizeCardHtml, fitCardScope, scheduleFitCardScopes, clear() { results.clear(); resultBytes = 0; reported.clear(); } };
  window.applyRenderingRulesForStage = async (content, chatId, meta = {}, stage = 'copy') => {
    const rules = await db.renderingRules.toArray();
    return run(content, rules, chatId, meta, stage);
  };
})();
