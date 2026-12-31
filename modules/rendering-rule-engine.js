/* Shared by the renderer, preview and isolated worker. No chat data is modified. */
(function installRenderingRuleEngine(root) {
  'use strict';
  const MAX_OUTPUT = 1000000;
  const MAX_MATCHES = 10000;
  const compiled = new Map();
  let compiledBytes = 0;
  const MAX_COMPILED_BYTES = 8 * 1024 * 1024;
  const escapeRegex = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const htmlPattern = /<\/?[a-z][^>]*>/i;
  const ACTIONS = ['replace', 'delete', 'random', 'map', 'format', 'prefix', 'suffix', 'wrap', 'highlight', 'badge', 'note', 'fold', 'quote', 'card', 'table', 'mask', 'extract', 'html', 'exclude'];

  // 指纹/酒馆判定以前每条消息对每条规则把整页模板（几十 KB）JSON 化+
  // 多条正则全扫，几十条规则×50 条消息就是秒级卡顿。按规则对象缓存，
  // 关键字段换了自动重算。
  const fingerprintCache = new WeakMap();
  function fingerprint(rule) {
    if (rule && typeof rule === 'object') {
      const cached = fingerprintCache.get(rule);
      if (cached && cached.regex === (rule.regex ?? rule.findRegex)
        && cached.template === (rule.template ?? rule.replaceString)
        && cached.options === (rule.options || null)
        && cached.sourceKind === (rule.sourceKind || '')) return cached.value;
    }
    const value = JSON.stringify([rule.regex ?? rule.findRegex, rule.template ?? rule.replaceString, rule.options || null, rule.sourceKind || '']);
    if (rule && typeof rule === 'object') {
      fingerprintCache.set(rule, {
        regex: rule.regex ?? rule.findRegex,
        template: rule.template ?? rule.replaceString,
        options: rule.options || null,
        sourceKind: rule.sourceKind || '',
        value
      });
    }
    return value;
  }

  function hash(text) {
    let value = 2166136261;
    for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
    value ^= value >>> 16;
    value = Math.imul(value, 0x7feb352d);
    value ^= value >>> 15;
    value = Math.imul(value, 0x846ca68b);
    return (value ^ (value >>> 16)) >>> 0;
  }

  // Parse only authored templates. Inserted captures never re-enter this parser.
  function parseTemplate(source, depth = 0, warnings = []) {
    if (depth > 12) throw new Error('随机表达式嵌套超过 12 层');
    // 整页模板几十 KB 且多半没有随机表达式：逐字扫描拼 literal 是编译大头，
    // 没有 {{ 就整段一个节点，结果一致。
    if (depth === 0 && !source.includes('{{')) {
      return source ? [{ text: source }] : [];
    }
    const nodes = [];
    let literal = '';
    const flush = () => { if (literal) nodes.push({ text: literal }); literal = ''; };
    for (let i = 0; i < source.length;) {
      if (depth > 0 && source[i] === '\\' && /[\\{},:]/.test(source[i + 1] || '')) {
        literal += source[i + 1]; i += 2; continue;
      }
      const opener = /^\{\{\s*(random|pick)\s*(::|:)/i.exec(source.slice(i));
      if (!opener) {
        if (/^\{\{\s*(random|pick)\s*\}\}/i.test(source.slice(i))) throw new Error('随机表达式缺少候选项');
        if (source.startsWith('{{', i)) {
          const end = source.indexOf('}}', i + 2);
          if (end >= 0) {
            if (!/^\{\{\s*(?:match|char|user|char_name|char_remark|user_name|user_nickname|char_avatar|user_avatar)\s*\}\}$/.test(source.slice(i, end + 2))) warnings.push('包含未支持的宏，已按原文保留');
            literal += source.slice(i, end + 2); i = end + 2; continue;
          }
          if (/^\{\{\s*(random|pick)\b/i.test(source.slice(i))) throw new Error('随机表达式缺少候选项或结束标记');
        }
        literal += source[i++]; continue;
      }
      flush();
      const start = i + opener[0].length;
      const separator = opener[2] === '::' ? '::' : ',';
      let level = 0, cursor = start, partStart = start, closed = false;
      const choices = [];
      while (cursor < source.length) {
        if (source[cursor] === '\\') { cursor += 2; continue; }
        if (source.startsWith('{{', cursor)) { level++; cursor += 2; continue; }
        if (source.startsWith('}}', cursor)) {
          if (level) { level--; cursor += 2; continue; }
          choices.push(source.slice(partStart, cursor).trim());
          cursor += 2; closed = true; break;
        }
        if (!level && source.startsWith(separator, cursor)) {
          choices.push(source.slice(partStart, cursor).trim());
          cursor += separator.length; partStart = cursor; continue;
        }
        cursor++;
      }
      if (!closed) throw new Error('随机表达式缺少结束标记 }}');
      if (choices.length > 200) throw new Error('一个随机表达式最多包含 200 个候选项');
      if (choices.some(choice => !choice)) warnings.push('包含空候选项，选中时会删除匹配内容');
      nodes.push({ choices: choices.map(choice => parseTemplate(choice, depth + 1, warnings)), stable: opener[1].toLowerCase() === 'pick' });
      i = cursor;
    }
    flush();
    return nodes;
  }

  // ECMAScript replacement-string semantics, including two-digit fallback.
  function substitute(template, match, variables = {}, asHtml = false, escapeCaptures = asHtml) {
    const { whole, captures, index, input, groups } = match;
    // 酒馆 trimStrings：从每个代入值（捕获组/{{match}}）里剔除这些子串。
    const trim = value => {
      let out = String(value ?? '');
      for (const piece of match.trimStrings || []) if (piece) out = out.split(piece).join('');
      return out;
    };
    const capture = (token, key) => {
      // 酒馆卡模板是字面代码：脚本里的 $$（如 const $$ = 选择器助手）、
      // $`、$' 必须原样保留，照 ECMAScript 替换语义吃成单个 $ 会让
      // 整段脚本语法错误、数值停在默认值、点击全死（崔谨私家册实测）。
      // 卡模板只代入真捕获引用 $0-$99/$&/$<name>。
      if (match.rawCaptures && /<script[\s>]|<html[\s>]|```(?:html|htm)\b|<[^>]*\bon\w+\s*=/i.test(template)
        && (key === '$' || key === '`' || key === "'")) return token;
      if (key === '$') return '$';
      if (key === '&') return trim(whole);
      if (key === '`') return input.slice(0, index);
      if (key === "'") return input.slice(index + whole.length);
      if (key.startsWith('<')) return groups ? trim(groups[key.slice(1, -1)] ?? '') : token;
      const number = Number(key);
      if (number === 0) return match.wholeRef ? trim(whole) : token; // 酒馆 $0 = 整段匹配，普通规则保持 ECMAScript 语义
      if (number > 0 && number <= captures.length) return trim(captures[number - 1] ?? '');
      const first = Number(key[0]);
      if (key.length === 2 && first > 0 && first <= captures.length) return trim(captures[first - 1] ?? '') + key[1];
      return token;
    };
    // 一次处理模板中的变量和捕获引用，插入的值不再作为 $1 或随机表达式执行。
    return template.replace(/\{\{\s*(match|char|user|char_name|char_remark|user_name|user_nickname|char_avatar|user_avatar)\s*\}\}|\$(\$|&|`|'|<[^>]*>|\d{1,2})/g, (token, variable, key, offset) => {
      if (variable) {
        // 酒馆宏：{{match}} 整段匹配，{{char}}/{{user}} 是角色名/用户名。
        const alias = variable === 'char' ? 'char_name' : variable === 'user' ? 'user_name' : variable;
        if (variable !== 'match' && !Object.prototype.hasOwnProperty.call(variables, alias)) return token;
        const value = variable === 'match' ? trim(whole) : String(variables[alias] ?? '');
        if (!asHtml) return value;
        // HTML 模板内的样式使用 CSS 转义，其余文字和属性使用 HTML 转义。
        const prefix = template.slice(0, offset);
        const inStyle = prefix.toLowerCase().lastIndexOf('<style') > prefix.toLowerCase().lastIndexOf('</style');
        const tagStart = prefix.lastIndexOf('<');
        const tagEnd = template.indexOf('>', offset);
        const tag = tagStart > prefix.lastIndexOf('>') && tagEnd >= 0 ? template.slice(tagStart, tagEnd + 1) : '';
        const attribute = [...tag.matchAll(/\s([^\s=<>]+)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/g)].find(attr => offset - tagStart >= attr.index && offset - tagStart < attr.index + attr[0].length);
        const inScript = prefix.toLowerCase().lastIndexOf('<script') > prefix.toLowerCase().lastIndexOf('</script');
        if (inScript || attribute && /^(?:on|srcdoc$)/i.test(attribute[1])) return token;
        const inStyleAttribute = [...tag.matchAll(/\bstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi)].some(attr => offset - tagStart >= attr.index && offset - tagStart < attr.index + attr[0].length);
        if (inStyle || inStyleAttribute) {
          const css = value.replace(/[^a-zA-Z0-9_\-\u0080-\uffff]/gu, char => `\\${char.codePointAt(0).toString(16)} `);
          return inStyleAttribute ? escapeHtml(css) : css;
        }
        return attribute ? escapeHtml(value).replace(/[\s=`]/g, char => `&#${char.codePointAt(0)};`) : escapeHtml(value);
      }
      const value = capture(token, key);
      const prefix = template.slice(0, offset);
      const lowerPrefix = prefix.toLowerCase();
      const inScript = lowerPrefix.lastIndexOf('<script') > lowerPrefix.lastIndexOf('</script');
      const inStyle = lowerPrefix.lastIndexOf('<style') > lowerPrefix.lastIndexOf('</style');
      if (!escapeCaptures || key === '$') return value;
      // 酒馆卡模板的 $1 是原始数据（私家册靠它解析字段、别的卡靠它带 HTML），
      // 转义成 &lt;br&gt; 模板就读不出。照酒馆原样代入，只防捕获提前闭合
      // script/style；产出随后进隔离 iframe 或作用域净化，不进主页面 DOM。
      if (match.rawCaptures) {
        if (inScript) return value.replace(/<\/(script)/gi, '<\\/$1');
        if (inStyle) return value.replace(/<\/(style)/gi, '<\\/$1');
        return value;
      }
      const inTag = prefix.lastIndexOf('<') > prefix.lastIndexOf('>');
      // 状态栏捕获多行文字：正文里换行成 <br>，属性/样式里保持转义原文。
      return inTag || inStyle ? escapeHtml(value) : escapeHtml(value).replace(/\r\n?|\n/g, '<br>');
    });
  }

  function parseCandidates(text) {
    return String(text ?? '').split('\n').map(line => {
      const weighted = /^\s*\[(\d+(?:\.\d+)?)\]\s?(.*)$/.exec(line);
      return { text: weighted ? weighted[2] : line, weight: weighted ? Number(weighted[1]) : 1 };
    });
  }

  function parseMappings(text) {
    const entries = String(text ?? '').split('\n').filter(line => line.trim()).map((line, i) => {
      const separator = line.includes('→') ? '→' : '=>';
      const at = line.indexOf(separator);
      if (at < 0 || !line.slice(0, at).trim()) throw new Error(`对照表第 ${i + 1} 行需要“来源 → 目标”`);
      return [line.slice(0, at).trim(), line.slice(at + separator.length).trim()];
    });
    if (!entries.length) throw new Error('请填写至少一条对照替换');
    if (new Set(entries.map(entry => entry[0])).size !== entries.length) throw new Error('对照表包含重复的来源词');
    return entries.sort((a, b) => b[0].length - a[0].length);
  }

  // 酒馆导入规则识别：sourceKind 是新导入才有的标记，早期导入/编辑保存后可能丢掉；
  // 查找里带 <STATUS> 状态标签、或导入时打的 allowStyleHtml，也认作酒馆卡规则。
  const tavernRuleCache = new WeakMap();
  function isTavernRule(rule) {
    if (rule && typeof rule === 'object') {
      const cached = tavernRuleCache.get(rule);
      if (cached && cached.template === (rule.template ?? rule.replaceString)
        && cached.regex === (rule.regex ?? rule.findRegex)
        && cached.sourceKind === rule.sourceKind
        && cached.options === rule.options
        && cached.trimStrings === rule.trimStrings
        && cached.sourceScriptId === rule.sourceScriptId) return cached.value;
    }
    const value = computeIsTavernRule(rule);
    if (rule && typeof rule === 'object') {
      tavernRuleCache.set(rule, {
        template: rule.template ?? rule.replaceString,
        regex: rule.regex ?? rule.findRegex,
        sourceKind: rule.sourceKind, options: rule.options,
        trimStrings: rule.trimStrings, sourceScriptId: rule.sourceScriptId,
        value
      });
    }
    return value;
  }
  function computeIsTavernRule(rule) {
    return rule.sourceKind === 'tavern-card-regex'
      || !!rule.options?.allowStyleHtml
      || !!rule.sourceScriptId
      || (Array.isArray(rule.trimStrings) && rule.trimStrings.length > 0)
      || /<style[\s>]/i.test(String(rule.template ?? rule.replaceString ?? ''))
      || /<html[\s>]/i.test(String(rule.template ?? rule.replaceString ?? ''))
      // 任意卡模板形态都认：带脚本/外链样式/事件/围栏整页的替换模板，
      // 不靠导入标记，编辑保存丢了 sourceKind 也照样走卡渲染与原样捕获。
      || /<script[\s>]|<link[^>]+rel\s*=\s*["']?(?:stylesheet|preload)|<[^>]*\bon\w+\s*=|```(?:html|htm)\b/i.test(String(rule.template ?? rule.replaceString ?? ''))
      || /<\\?\/?STATUS>/i.test(String(rule.regex ?? rule.findRegex ?? ''))
      // 连续中文标签状态栏（<位置>…<服装>…）也是酒馆卡格式，别因没写
      // sourceKind/allowStyleHtml 就被当普通规则挡在通用放行之外。
      || /<[一-鿿]{1,12}>/.test(String(rule.regex ?? rule.findRegex ?? ''));
  }

  function compileRule(rule) {
    // 缓存键用短哈希：以前键是整页模板 JSON，容量按双倍模板算，
    // 几十条大模板规则互相把对方挤出缓存，每条消息全量重编译。
    const print = fingerprint(rule);
    const key = print.length + ':' + hash(print).toString(36);
    if (compiled.has(key)) return compiled.get(key).result;
    const options = rule.options || {};
    const mode = options.matchMode || 'regex';
    const action = options.action || 'replace';
    if (!ACTIONS.includes(action)) throw new Error('不支持的处理动作');
    if (options.maxMatches !== undefined && options.maxMatches !== '' && (!Number.isInteger(Number(options.maxMatches)) || Number(options.maxMatches) < 1)) throw new Error('最多处理次数必须是正整数');
    if (options.order !== undefined && !Number.isFinite(Number(options.order))) throw new Error('执行顺序必须是有限数字');
    let source = String(rule.regex ?? rule.findRegex ?? '');
    const warnings = [];
    let flags = options.flags ?? 'g';
    let mapping;
    if (action === 'map') {
      mapping = parseMappings(options.mapping);
      source = mapping.map(entry => escapeRegex(entry[0])).join('|');
    } else if (action === 'format') {
      source = '[\\s\\S]+';
    } else if (mode === 'text') {
      source = escapeRegex(source);
    } else if (mode === 'keywords' || mode === 'word') {
      const words = source.split('\n').map(word => word.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
      if (!words.length) throw new Error('请填写查找内容');
      source = `(?:${words.map(escapeRegex).join('|')})`;
      if (mode === 'word') { source = `(?<![\\p{L}\\p{N}_])${source}(?![\\p{L}\\p{N}_])`; flags += 'u'; }
    } else if (mode === 'line') {
      source = `^.*${escapeRegex(source)}.*(?:\\r?\\n|$)`;
      flags += 'm';
    } else if (mode === 'markers') {
      if (!options.startMarker || !options.endMarker) throw new Error('请填写起始标记和结束标记');
      source = `${escapeRegex(options.startMarker)}([\\s\\S]*?)${escapeRegex(options.endMarker)}`;
    } else if (mode === 'regex') {
      if (isTavernRule(rule)) {
        // AI 输出常把状态栏写成全角冒号/小写标签，卡的 find 多是半角冒号大写 STATUS，
        // 不容忍就整条匹配不到、只剩粉色兜底。只放宽中文键后的冒号与 STATUS 标签本身。
        source = source
          .replace(/<(\/?)STATUS>/g, '<$1[Ss][Tt][Aa][Tt][Uu][Ss]>')
          .replace(/([\u3400-\u9fff])\s*[:：]/g, '$1\\s*[:：]');
      }
      // 酒馆卡正则常带其它引擎的内联标志 (?s)/(?i:…)/(?P<name>…)，JS 不认会整条编译失败被跳过。
      source = source.replace(/\(\?P</g, '(?<');
      source = source.replace(/\(\?([ims]+)(?:-[ims]+)?([:)])/g, (whole, inline, tail) => {
        for (const flag of inline) if (!flags.includes(flag)) flags += flag;
        return tail === ':' ? '(?:' : '';
      });
      if (source.startsWith('/') && source.lastIndexOf('/') > 0) {
        const slash = source.lastIndexOf('/');
        flags = source.slice(slash + 1).split('').filter(flag => 'dgimsuvy'.includes(flag)).join('');
        try { new RegExp(source.slice(1, slash), flags); source = source.slice(1, slash); }
        catch (error) {
          if (rule.options && !options.legacySlashFallback) throw error;
          flags = 'g'; // Preserve legacy slash-pattern fallback.
        }
      }
    } else throw new Error('不支持的匹配方式');
    if (!source) throw new Error('查找内容不能为空');
    // 酒馆卡偶带 JS 不认的标志（如 x），剔掉而不是整条规则编译失败被跳过。
    flags = [...new Set(String(flags).split('').filter(flag => 'dgimsuvy'.includes(flag)))].join('');
    // 参考实现（lingsha lephone）给酒馆正则默认加 s：find 里的 .* 要跨行
    // 才能吃下整段状态/卡片内容，没有 s 时多行内容整条匹配不上。
    if (isTavernRule(rule) && !flags.includes('s') && !flags.includes('m')) flags += 's';
    // 酒馆 find 常写成 /…/s（只有 s 没 g）：状态段一条消息可能出现多次，
    // 酒馆里也是全局替换，补 g 免得只换第一处（firstOnly 下面会再去掉）。
    if (isTavernRule(rule) && !flags.includes('g')) flags += 'g';
    if (options.firstOnly) flags = flags.replace(/g/g, '');
    const regex = new RegExp(source, flags);
    const template = String(rule.template ?? rule.replaceString ?? '');
    const nodes = parseTemplate(template, 0, warnings);
    const alternative = parseTemplate(String(options.elseTemplate ?? ''), 0, warnings);
    const candidates = action === 'random' ? parseCandidates(options.candidates ?? template) : null;
    if (candidates && (candidates.length > 200 || candidates.some(item => !Number.isFinite(item.weight) || item.weight < 0) || candidates.every(item => item.weight <= 0))) throw new Error('候选项最多 200 条，权重须为非负有限数，且至少一项大于零');
    const candidateNodes = candidates?.map(item => parseTemplate(item.text, 0, warnings));
    const usesRandom = !!candidates || /\{\{\s*(random|pick)\s*:/i.test(template + (options.elseTemplate || ''));
    const result = { regex, nodes, alternative, options, action, mapping, candidates, candidateNodes, usesRandom, warnings: [...new Set(warnings)], source };
    // 新编译缓存同时限制配置键与表达式/模板字符容量，避免大型规则仅按条数累积。
    const bytes = 2 * (source.length + template.length + String(options.elseTemplate || '').length);
    if (bytes <= MAX_COMPILED_BYTES) {
      compiled.set(key, { result, bytes }); compiledBytes += bytes;
      while (compiled.size > 300 || compiledBytes > MAX_COMPILED_BYTES) {
        const oldest = compiled.keys().next().value;
        compiledBytes -= compiled.get(oldest).bytes;
        compiled.delete(oldest);
      }
    }
    return result;
  }

  function randomValue(seed) { return hash(seed) / 4294967296; }

  function choose(count, weights, context, token, forceStable = false) {
    const strategy = context.options.selection || 'independent';
    const matchNumber = strategy === 'message' ? 0 : context.matchNumber;
    const key = `${context.seed}\u0000${matchNumber}\u0000${token}`;
    const random = forceStable || context.options.randomMode !== 'reroll' ? randomValue(key) : Math.random();
    let choice;
    if (strategy === 'cycle') choice = (hash(context.seed + token) % count + matchNumber) % count;
    else {
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      let cursor = random * total;
      choice = weights.findIndex(weight => { cursor -= weight; return cursor < 0; });
      if (choice < 0) choice = count - 1;
      if (strategy === 'no-repeat' && count > 1 && context.previous.get(token) === choice) {
        const remaining = weights.map((weight, index) => index === choice ? 0 : weight);
        const remainingTotal = remaining.reduce((sum, weight) => sum + weight, 0);
        if (remainingTotal > 0) {
          let remainingCursor = randomValue(key + ':alternate') * remainingTotal;
          choice = remaining.findIndex(weight => { remainingCursor -= weight; return remainingCursor < 0; });
        }
      }
    }
    context.previous.set(token, choice);
    if (context.choices) context.choices.push(choice + 1);
    return choice;
  }

  function renderNodes(nodes, match, context, path = 't', asHtml = false) {
    const expand = (items, prefix) => items.map((node, index) => {
      if (!node.choices) return node.text;
      const token = `${prefix}.${index}`;
      const selected = choose(node.choices.length, node.choices.map(() => 1), context, token, node.stable);
      return expand(node.choices[selected], `${token}.${selected}`);
    }).join('');
    const authored = expand(nodes, path);
    const hasHtml = htmlPattern.test(authored);
    context.authoredHtml = context.authoredHtml || hasHtml;
    return substitute(authored, match, context.variables, asHtml || hasHtml);
  }

  function protectedRanges(text, options) {
    const ranges = [];
    const add = regex => { for (const match of text.matchAll(regex)) ranges.push([match.index, match.index + match[0].length]); };
    if (options.protectCode) add(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g);
    if (options.protectLinks) add(/https?:\/\/[^\s<>"']+/g);
    if (options.protectHtml) add(/<[^>]+>/g);
    if (options.protectStart && options.protectEnd) add(new RegExp(`${escapeRegex(options.protectStart)}[\\s\\S]*?${escapeRegex(options.protectEnd)}`, 'g'));
    return ranges;
  }

  function allowedRanges(text, region = 'all') {
    if (region === 'all') return [[0, text.length]];
    const dialogue = [...text.matchAll(/「[^」]*」|“[^”]*”|"[^"\n]*"/g)].map(match => [match.index, match.index + match[0].length]);
    if (region === 'dialogue') return dialogue;
    const description = [];
    let cursor = 0;
    for (const [start, end] of dialogue) { if (cursor < start) description.push([cursor, start]); cursor = end; }
    if (cursor < text.length) description.push([cursor, text.length]);
    return description;
  }

  function normalize(text, options) {
    const config = options.format || {};
    let output = text;
    if (config.newlines) output = output.replace(/\r\n?|\u2028|\u2029/g, '\n');
    if (config.trailingSpace) output = output.replace(/[\t ]+$/gm, '');
    if (config.spaces) output = output.replace(/[\t ]{2,}/g, ' ');
    if (config.blankLines) output = output.replace(/\n(?:[\t ]*\n){2,}/g, '\n\n');
    if (config.duplicateLines) {
      const seen = new Set();
      output = output.split('\n').filter(line => !line.trim() || !seen.has(line) && seen.add(line)).join('\n');
    }
    if (config.invisible) output = output.replace(/[\u200B-\u200D\uFEFF]/g, '');
    if (config.trim) output = output.trim();
    if (config.punctuation === 'full') output = output.replace(/[,;:!?]/g, char => ({ ',': '，', ';': '；', ':': '：', '!': '！', '?': '？' }[char]));
    if (config.punctuation === 'half') output = output.replace(/[，；：！？]/g, char => ({ '，': ',', '；': ';', '：': ':', '！': '!', '？': '?' }[char]));
    if (config.indent || config.listPrefix) output = output.split('\n').map(line => line.trim() ? `${config.indent || ''}${config.listPrefix || ''}${line}` : line).join('\n');
    return output;
  }

  function normalizeProtected(text, options) {
    const ranges = protectedRanges(text, options).sort((a, b) => a[0] - b[0]);
    let cursor = 0, output = '';
    const segmentOptions = { ...options, format: { ...options.format, trim: false } };
    for (const [start, end] of ranges) {
      if (start < cursor) continue;
      output += normalize(text.slice(cursor, start), segmentOptions) + text.slice(start, end); cursor = end;
    }
    output += normalize(text.slice(cursor), segmentOptions);
    return options.format?.trim ? output.trim() : output;
  }

  // 角色名归一：去掉「（影后线）」这类线别后缀与空白，同一张卡的多个聊天副本认作同一角色。
  function baseCharacterName(name) {
    return String(name || '').replace(/[（(][^）)]*[）)]\s*$/, '').replace(/\s+/g, '').trim();
  }

  function applicable(rule, chatId, meta, stage) {
    // 启用字段两种写法都认：isEnabled / enabled 任一明确为 false 才算关，
    // 没写字段的旧规则按开启算，别在缓存层就被滤掉。
    if (rule.isEnabled === false || rule.enabled === false) return '规则已关闭';
    // 编辑器里测「当前规则」就是验这条正则本身能不能匹配：范围绑的聊天、
    // 来源/界面/阶段/深度等筛选不该把测试挡成 0 处匹配（真实聊天另有筛选与兜底）。
    if (meta.rrTestCurrent) return '';
    // 状态栏兜底尝试：粉色兜底前拿重组 <STATUS> 块试所有启用的酒馆规则，
    // 不管绑定角色/聊天/来源/界面——状态格式本身够 specific，find 匹配上才产出，
    // 普通规则不参与这条放宽。只在显示阶段，上下文阶段不放宽。
    if (meta.rrStatusFallback && stage === 'display') {
      return isTavernRule(rule) ? '' : '状态兜底只试酒馆规则';
    }
    // 通用放行：所有酒馆卡正则在正式聊天显示阶段都要能匹配，不只 STATUS。
    // 导入时绑的聊天 ID、placement 映射出的 roles、targets 界面/来源、深度、
    // EPhone 附加条件，任一对不上都会让其他卡的规则在正式聊天静默不匹配
    // （编辑器测试却能匹配）。酒馆 find 多是卡专属标签/格式，匹配上才产出；
    // 只保留：规则关闭、用户手动停用此条、外部内容、promptOnly（只进上下文
    // 不显示）这四种真正该挡的情况。上下文阶段不放宽，避免跨卡污染提示词。
    if (stage === 'display' && isTavernRule(rule)) {
      if (meta.rrOrigin === 'external') return '外部内容不处理';
      if (meta.rrMode === 'off') return '此条内容已停用';
      const stages = rule.options?.stages;
      if (Array.isArray(stages) && stages.length && !stages.includes('display')) return '处理阶段不符';
      return '';
    }
    const scope = (Array.isArray(rule.chatId) ? rule.chatId : [rule.chatId]).map(id => String(id));
    const options = rule.options || {};
    const targets = options.targets;
    if (meta.rrOrigin === 'external') return '外部内容不处理';
    if (!targets && meta.rrAdditional) return '旧规则未选择此界面';
    const inScope = scope.includes('global') || scope.includes(String(chatId)) ||
      (targets && meta.rrChatId && scope.includes(String(meta.rrChatId)));
    if (!inScope) {
      // 酒馆卡正则绑的是导入时的聊天 ID；同一张卡重导/复制出新聊天后 ID 变了，
      // 按角色名认对应聊天放宽，否则状态栏在新聊天里永远匹配不到。
      const ruleName = baseCharacterName(rule.sourceChatName || rule.scopeChatName);
      const chatName = baseCharacterName(meta.originalName || meta.chatName);
      const sameCharacter = isTavernRule(rule) && ruleName && chatName && ruleName === chatName;
      if (!sameCharacter) return '聊天范围不符';
    }
    if (stage === 'display' && meta.rrMode === 'off') return '此条内容已停用';
    if (targets) {
      // 酒馆卡规则在普通聊天界面默认放行：编辑页保存出的 targets 往往没勾普通聊天/
      // 来源留空，状态栏本就该在普通聊天里渲染，别被界面筛选挡掉。
      const tavernChat = isTavernRule(rule) && meta.rrView === 'ephone.chat' && stage === 'display';
      if (!tavernChat && (!Array.isArray(targets.origins) || !targets.origins.length)) return '请先选择内容来源';
      // 旧消息/开场白没有 rrOrigin 标记时按发言角色推断，免得酒馆状态栏被来源筛选挡掉。
      const origin = ['ai', 'user'].includes(meta.rrOrigin) ? meta.rrOrigin
        : meta.role === 'assistant' ? 'ai' : meta.role === 'user' ? 'user' : '';
      if (!tavernChat && !origin) return '内容来源尚未指定';
      if (!tavernChat && Array.isArray(targets.origins) && targets.origins.length && !targets.origins.includes(origin)) return '内容来源不符';
      if (!tavernChat && (!Array.isArray(targets.views) || !targets.views.includes(meta.rrView))) return '生效界面不符';
      if (meta.rrEdited && targets.afterEdit === false && meta.rrMode !== 'on') return '手动修改后不处理';
    }
    const stages = options.stages || ['display'];
    if (stage === 'context' ? !(rule.doNotSend || stages.includes('context')) : !stages.includes(stage)) return '处理阶段不符';
    if (options.roles?.length && !options.roles.includes(meta.role || 'assistant')) return '消息来源不符';
    if (options.types?.length && !options.types.includes(meta.type || 'text')) return '内容类型不符';
    if (options.fields?.length && !options.fields.includes(meta.field || 'content')) return '文本字段不符';
    if (options.chatKind && (meta.isGroup ? 'group' : 'single') !== options.chatKind) return '聊天类型不符';
    if (options.after && (!meta.timestamp || !Number.isFinite(Number(meta.timestamp)) || Number(meta.timestamp) < Number(options.after))) return '消息时间不符';
    // 酒馆正则深度：最后一条消息 depth=0，越旧越大。未知深度时不拦截。
    if (Number.isFinite(meta.depth)) {
      if (Number.isFinite(options.minDepth) && meta.depth < options.minDepth) return '消息深度不符';
      if (Number.isFinite(options.maxDepth) && meta.depth > options.maxDepth) return '消息深度不符';
    }
    return '';
  }


  // 规则必含字面：find 里顶层必出现的纯文字段（如 <bottom_status>、
  // 【开场白】）。正文里没有这段就必然匹配不上，调用方可以整条跳过，
  // 不用把几十条整页模板规则逐条试/序列化进 Worker。保守提取：
  // 有顶层交替、模式不是正则、动作是 format/map 时返回 null 不预筛。
  function requiredLiteral(rule) {
    const options = rule.options || {};
    if ((options.matchMode || 'regex') !== 'regex') return null;
    if (['format', 'map'].includes(options.action)) return null;
    let source = String(rule.regex ?? rule.findRegex ?? '');
    if (!source || source.includes('{{')) return null;
    let flags = String(options.flags ?? 'g');
    if (source.startsWith('/') && source.lastIndexOf('/') > 0) {
      const slash = source.lastIndexOf('/');
      const tail = source.slice(slash + 1);
      if (/^[dgimsuvy]*$/.test(tail)) { flags = tail; source = source.slice(1, slash); }
    }
    let depth = 0, inClass = false, run = '', best = '';
    const flush = () => { if (run.length > best.length) best = run; run = ''; };
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (ch === '\\') {
        const next = source[i + 1] || '';
        if (/[dDwWsSbB]/.test(next) || /[1-9]/.test(next)) { flush(); i++; continue; }
        if (next === 'n') { if (depth === 0 && !inClass) run += '\n'; i++; continue; }
        if (next === 'r' || next === 't') { flush(); i++; continue; }
        if (depth === 0 && !inClass && next) run += next;
        i++; continue;
      }
      if (inClass) { if (ch === ']') inClass = false; continue; }
      if (ch === '[') { flush(); inClass = true; continue; }
      if (ch === '(') { flush(); depth++; continue; }
      if (ch === ')') { flush(); depth = Math.max(0, depth - 1); continue; }
      if (depth > 0) continue;
      if (ch === '|') return null; // 顶层交替：任一分支的字面都不是必含
      if ('.*+?^${}'.includes(ch)) {
        // 量词作用在 run 最后一字上：?/*/{0,..} 时最后一字可有可无
        if (ch === '?' || ch === '*') run = run.slice(0, -1);
        if (ch === '{' && /^\{0[,}]/.test(source.slice(i))) run = run.slice(0, -1);
        flush(); continue;
      }
      run += ch;
    }
    flush();
    if (best.length < 3) return null;
    // compileRule 会把 <STATUS> 放宽成大小写不敏感，正文小写也要认
    const insensitive = flags.includes('i') || /status/i.test(best) || /\(\?[a-z]*i/.test(source);
    return { text: best, insensitive };
  }

  function colorStyle(options) {
    const color = /^#[\da-f]{3,8}$/i.test(options.color || '') ? options.color : 'var(--accent-color, #007aff)';
    const size = Math.max(10, Math.min(20, Number(options.fontSize) || 14));
    const radius = Math.max(0, Math.min(20, Number(options.radius) || 6));
    return `--rr-color:${color};font-size:${size}px;border-radius:${radius}px`;
  }

  function executeRule(input, rule, chatId, meta = {}, stage = 'display', preview = false) {
    const reason = applicable(rule, chatId, meta, stage);
    if (reason) return { content: input, isHtml: false, matched: 0, reason, warnings: [] };
    // 酒馆 substituteRegex：1 原样、2 转义后，把 {{char}}/{{user}} 宏展开进查找正则。
    if (rule.options?.substituteRegex && /\{\{\s*(?:char|user)\s*\}\}/.test(String(rule.regex ?? rule.findRegex ?? ''))) {
      const vars = meta.appearanceVariables || {};
      const expand = name => rule.options.substituteRegex === 2 ? escapeRegex(name) : name;
      rule = { ...rule, regex: String(rule.regex ?? rule.findRegex)
        .replace(/\{\{\s*char\s*\}\}/g, expand(String(vars.char_name ?? '')))
        .replace(/\{\{\s*user\s*\}\}/g, expand(String(vars.user_name ?? ''))) };
    }
    const spec = compileRule(rule);
    const options = spec.options;
    if (!rule.options && !spec.usesRandom) {
      spec.regex.lastIndex = 0;
      const matched = spec.regex.test(input) ? 1 : 0;
      spec.regex.lastIndex = 0;
      const template = String(rule.template ?? rule.replaceString ?? '');
      const hasVariables = /\{\{\s*(?:char_name|char_remark|user_name|user_nickname|char_avatar|user_avatar)\s*\}\}/.test(template);
      const replacement = stage === 'context' && rule.doNotSend ? '' : template;
      const content = hasVariables && replacement ? input.replace(spec.regex, (...args) => {
        const groups = typeof args[args.length - 1] === 'object' ? args.pop() : undefined;
        return substitute(replacement, { whole: args[0], captures: args.slice(1, -2), index: args[args.length - 2], input, groups, trimStrings: rule.trimStrings, wholeRef: rule.sourceKind === 'tavern-card-regex' || Array.isArray(rule.trimStrings), rawCaptures: isTavernRule(rule) }, meta.appearanceVariables, htmlPattern.test(template), false);
      }) : input.replace(spec.regex, replacement);
      return { content, matched, isHtml: stage === 'display' && content !== input && htmlPattern.test(String(rule.template ?? rule.replaceString ?? '')), warnings: [] };
    }
    const condition = options.condition || {};
    const conditionPassed = !!meta.rrTestCurrent || (stage === 'display' && isTavernRule(rule)) || (!condition.contains || input.includes(condition.contains)) && (!condition.excludes || !input.includes(condition.excludes)) && (!condition.minLength || input.length >= Number(condition.minLength));
    if (!conditionPassed && !condition.useElse) return { content: input, isHtml: false, matched: 0, reason: '条件不满足', warnings: spec.warnings };
    let count = 0, matched = 0, isHtml = false, excluded = false;
    const selections = [];
    // 酒馆状态栏 find 本身就含 <STATUS> 标签，保护 HTML 标签会把整段匹配挡掉。
    const protect = spec.action === 'format' ? []
      : protectedRanges(input, isTavernRule(rule) ? { ...options, protectHtml: false } : options);
    const allowed = allowedRanges(input, options.region);
    const seedOptions = { matchMode: options.matchMode || 'regex', flags: options.flags ?? 'g', action: options.action || 'replace', selection: options.selection || 'independent', randomMode: options.randomMode || 'stable', ...(spec.action === 'random' ? { candidates: options.candidates ?? rule.template } : {}), ...(options.matchMode === 'markers' ? { startMarker: options.startMarker, endMarker: options.endMarker } : {}) };
    // seed 只需稳定区分，不用把正文+整页模板 JSON 化（每条规则每条消息
    // 拼几十 KB 是卡顿大头）；用哈希代替，稳定性不变。
    const seed = JSON.stringify([chatId, meta.messageId ?? meta.timestamp ?? hash(input), meta.field || 'content', meta.fieldKey || '', hash(input), hash(fingerprint(rule)), seedOptions, meta.previewNonce || 0]);
    const context = { seed, options, previous: new Map(), matchNumber: 0, choices: preview ? selections : null, variables: meta.appearanceVariables };
    let changedParts = 0;
    const pieces = [];
    const replaceSegment = (segment, baseOffset = 0) => {
      spec.regex.lastIndex = 0;
      return segment.replace(spec.regex, (...args) => {
        const groups = typeof args[args.length - 1] === 'object' ? args.pop() : undefined;
        const localIndex = args[args.length - 2];
        const whole = args[0];
        const index = localIndex + baseOffset;
        const end = index + whole.length;
        if (protect.some(([start, stop]) => whole.length ? index < stop && end > start : index >= start && index < stop)) return whole;
        if (!allowed.some(([start, stop]) => index >= start && end <= stop)) return whole;
        if (matched >= (options.maxMatches ? Math.min(MAX_MATCHES, Number(options.maxMatches)) : MAX_MATCHES)) return whole;
        if (++count > MAX_MATCHES) throw new Error('匹配次数超过限制');
        const match = { whole, captures: args.slice(1, -2), index, input, groups, trimStrings: rule.trimStrings, wholeRef: rule.sourceKind === 'tavern-card-regex' || Array.isArray(rule.trimStrings), rawCaptures: isTavernRule(rule) };
        context.matchNumber = matched++;
        context.authoredHtml = false;
        const nodes = conditionPassed ? spec.nodes : spec.alternative;
        const render = (html = false) => renderNodes(nodes, match, context, 't', html);
        const action = stage === 'context' && rule.doNotSend ? 'delete' : !conditionPassed ? 'replace' : spec.action;
        let output;
        if (action === 'delete') output = '';
        else if (action === 'exclude') { excluded = true; output = whole; }
        else if (action === 'map') {
          const mapped = spec.mapping.find(entry => options.flags?.includes('i') ? entry[0].toLowerCase() === whole.toLowerCase() : entry[0] === whole);
          output = mapped ? mapped[1] : whole;
          context.authoredHtml = !!mapped && htmlPattern.test(mapped[1]);
        } else if (action === 'format') output = normalizeProtected(whole, options);
        else if (action === 'random') {
          const selected = choose(spec.candidates.length, spec.candidates.map(item => item.weight), context, 'c');
          output = renderNodes(spec.candidateNodes[selected], match, context, `c.${selected}`);
        } else if (action === 'prefix') { const prefix = render(); output = prefix + (context.authoredHtml ? escapeHtml(whole) : whole); }
        else if (action === 'suffix') { const suffix = render(); output = (context.authoredHtml ? escapeHtml(whole) : whole) + suffix; }
        else if (action === 'wrap') {
          const prefix = render(), suffix = String(options.suffix || '');
          context.authoredHtml = context.authoredHtml || htmlPattern.test(suffix);
          output = prefix + (context.authoredHtml ? escapeHtml(whole) : whole) + substitute(suffix, match, context.variables, context.authoredHtml);
        }
        else if (action === 'extract') output = render() || String(match.captures[0] ?? whole);
        else if (action === 'mask') {
          const masked = String(options.maskText || '•••');
          output = stage === 'display' && options.reveal ? `<details class="rr-mask"><summary>${escapeHtml(masked)}</summary>${escapeHtml(whole)}</details>` : masked;
        } else if (['highlight', 'badge', 'note', 'fold', 'quote', 'card', 'table'].includes(action)) {
          const content = render() || (options.matchMode === 'markers' ? String(match.captures[0] ?? whole) : whole);
          const safe = escapeHtml(content).replace(/\n/g, '<br>');
          const title = escapeHtml(options.title || '查看内容');
          if (stage !== 'display') output = content;
          else if (action === 'highlight') output = `<mark class="rr-highlight" style="${colorStyle(options)}">${safe}</mark>`;
          else if (action === 'badge') output = `<span class="rr-badge" style="${colorStyle(options)}">${safe}</span>`;
          else if (action === 'fold') output = `<details class="rr-fold"><summary>${title}</summary><div>${safe}</div></details>`;
          else if (action === 'quote') output = `<blockquote class="rr-quote">${safe}</blockquote>`;
          else if (action === 'card' || action === 'table') {
            const rows = content.split('\n').map(line => {
              const parts = /^([^：:]+)[：:](.*)$/.exec(line);
              return parts ? [parts[1], parts[2]] : ['', line];
            });
            output = action === 'table' ? `<div class="rr-table-wrap"><table class="rr-table"><tbody>${rows.map(row => `<tr><th>${escapeHtml(row[0])}</th><td>${escapeHtml(row[1])}</td></tr>`).join('')}</tbody></table></div>` : `<dl class="rr-card">${rows.map(row => `<dt>${escapeHtml(row[0])}</dt><dd>${escapeHtml(row[1])}</dd>`).join('')}</dl>`;
          } else output = `<aside class="rr-note" style="${colorStyle(options)}">${safe}</aside>`;
        } else if (action === 'html') output = render(true);
        else output = render();
        const outputIsHtml = stage === 'display' && (context.authoredHtml || ['highlight', 'badge', 'note', 'fold', 'quote', 'card', 'table'].includes(action) || action === 'mask' && options.reveal) && htmlPattern.test(output);
        if (output !== whole) {
          changedParts += output.length;
          if (changedParts > MAX_OUTPUT) throw new Error('替换结果超过长度限制');
          if (outputIsHtml) isHtml = true;
        }
        pieces.push({ index, end, output, html: outputIsHtml });
        return output;
      });
    };
    let content;
    if (spec.action === 'format' && options.region && options.region !== 'all') {
      let cursor = 0; content = '';
      for (const [start, end] of allowed) { content += input.slice(cursor, start) + replaceSegment(input.slice(start, end), start); cursor = end; }
      content += input.slice(cursor);
    } else content = replaceSegment(input);
    if (content.length > MAX_OUTPUT) throw new Error('替换结果超过长度限制');
    if (isHtml && !meta._htmlInput) {
      let cursor = 0; content = '';
      for (const part of pieces) {
        content += escapeHtml(input.slice(cursor, part.index)) + (part.html ? part.output : escapeHtml(part.output));
        cursor = part.end;
      }
      content += escapeHtml(input.slice(cursor));
    }
    if (excluded) content = '';
    return { content, isHtml, matched, excluded, warnings: spec.warnings, selections };
  }

  function run(input, rules, chatId, meta = {}, stage = 'display', preview = false, beforeRule) {
    let content = input, isHtml = false, excluded = false, inlineOnly = true;
    const trace = [], warnings = [], stoppedGroups = new Set();
    const sorted = rules.map((rule, index) => ({ rule, index })).sort((a, b) => (a.rule.executionOrder ?? a.rule.options?.order ?? a.index) - (b.rule.executionOrder ?? b.rule.options?.order ?? b.index));
    for (const { rule, index } of sorted) {
      if (stoppedGroups.has(rule.options?.group || '')) { if (preview) trace.push({ name: rule.name, matched: 0, reason: '规则组已停止' }); continue; }
      if (beforeRule) beforeRule(index);
      try {
        const before = content;
        const result = executeRule(content, rule, chatId, { ...meta, _htmlInput: isHtml }, stage, preview);
        content = result.content;
        isHtml = isHtml || result.isHtml;
        if (result.isHtml && !['highlight', 'badge'].includes(rule.options?.action)) inlineOnly = false;
        excluded = excluded || !!result.excluded;
        warnings.push(...result.warnings.map(warning => `${rule.name || '规则'}：${warning}`));
        if (preview) trace.push({ name: rule.name, matched: result.matched, reason: result.reason || (result.matched ? '已匹配' : '未匹配'), before, after: content, selections: result.selections || [] });
        if (result.matched && rule.options?.stop === 'group') stoppedGroups.add(rule.options.group || '');
        if (excluded || result.matched && rule.options?.stop === 'stage') break;
      } catch (error) {
        warnings.push(`${rule.name || '规则'}：${error.message}`);
        if (preview) trace.push({ name: rule.name, matched: 0, reason: error.message, error: true });
      }
    }
    return { content, isHtml, excluded, inlineOnly: isHtml && inlineOnly, trace, warnings: [...new Set(warnings)] };
  }

  const api = { compileRule, parseTemplate, parseCandidates, parseMappings, fingerprint, substitute, executeRule, run, escapeHtml, applicable, baseCharacterName, isTavernRule, requiredLiteral };
  // A self-contained trusted worker bootstrap also supports pages opened via file://.
  api.workerSource = `(${installRenderingRuleEngine.toString()})(self);
  const rulesCache = new Map();
  self.onmessage = event => {
    const { id, input, rulesKey, chatId, meta, stage, preview } = event.data;
    let { rules } = event.data;
    try {
      if (rules && rulesKey) {
        rulesCache.set(rulesKey, rules);
        while (rulesCache.size > 4) rulesCache.delete(rulesCache.keys().next().value);
      } else if (!rules && rulesKey) rules = rulesCache.get(rulesKey);
      if (!rules) throw new Error('规则缓存未命中');
      const result = self.RenderingRuleEngine.run(input, rules, chatId, meta, stage, preview, index => self.postMessage({ id, running: index }));
      self.postMessage({ id, result });
    } catch (error) { self.postMessage({ id, error: error.message }); }
  };`;
  root.RenderingRuleEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
