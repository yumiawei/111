  // 规则使用记录本身的来源。角色手机里的镜像会交换发言方向，不能据此推断作者。
  function chatMessageRuleConfig(chat, msg, view, text = msg.content) {
    const item = msg.rrItem || msg;
    const ownerId = chat.isGroup && item.role === 'assistant'
      ? window.CharacterIdentity?.member?.(chat, item)?.id : undefined;
    return {
      phone: chat.rrPhone || 'ephone', view,
      chatId: chat.rrChatId || chat.id, ownerId, item, text,
      role: item.role, type: item.type || 'text', isGroup: !!chat.isGroup, field: 'content',
      save: chat.rrSave || (() => db.chats.put(chat)),
      refresh: chat.rrRefresh || (async () => {
        if (state.activeChatId === chat.id) await renderChatInterface(chat.id, { preserveScroll: true });
        await renderChatList();
      })
    };
  }

  // 酒馆卡状态栏：AI 常直接在消息里发 HTML 块 / ```html 围栏 / <status>…</status>，
  // 没有正则规则时以前会被整体转义成纯文字。这里把块级 HTML 净化后渲染成卡片，
  // 正文仍走转义富文本；脚本/框架/on* 事件一律由 sanitizeCardHtml 剥掉。
  const CARD_BLOCK_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'NAV', 'FIGURE', 'ASIDE', 'DETAILS', 'TABLE', 'UL', 'OL', 'BLOCKQUOTE', 'STYLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE']);
  function hasCardHtml(text) {
    return window.RenderingRuleRuntime?.needsExecutableFrame?.(text)
      || /```html[\s\S]*?```/i.test(text)
      || /<(style|script|link|html|head|body|form|canvas|div|section|article|details|table|aside|header|footer|main|figure|blockquote|ul|ol|h[1-6])[\s>]/i.test(text)
      || /<[^>]*\bon\w+\s*=/i.test(text)
      || /<([a-z][a-z0-9_-]*)>[\s\S]*?<\/\1>/i.test(text.replace(/<\/?(b|i|em|strong|u|s|span|br|p|a|code|mark|small)\b[^>]*>/gi, ''));
  }

  // 纯文本状态栏兜底：卡的正则没匹配上（标签被 AI 漏发等）时，
  // 「关注: 128 粉丝: … 心声: …」这种键值串渲染成粉色状态卡。
  // 只在规则没产出 HTML 时用，不盖卡自带样式；至少 3 个状态键才成卡，普通聊天不误伤。
  // 复合键排前面：当前时间/内心想法 这类写法里基础键前面不是分隔符，
  // 只认基础键会整段解析不到、其他卡的状态栏就进不了重组兜底。
  const STATUS_KEYS = ['当前时间', '当前地点', '当前状态', '当前服装', '当前想法', '当前场景', '当前情绪', '当前心情', '内心想法', '身体状态', '时刻', '天候', '好感等级', '关系阶段', '服装穿着', '关注', '粉丝', '好感度', '好感', '亲密度', '羁绊', '时间', '日期', '星期', '季节', '天气', '温度', '地点', '位置', '场景', '心声', '心情', '状态', '想法', '内心', '独白', '动作', '表情', '服装', '穿着', '身份', '称号', '关系', '阶段', '健康', '体力', '精力', '金钱', '余额', '人气', '热度', '等级', '经验', '任务', '目标', '剧情', '章节', '在场', '备注', '提示', '欲望', '饥饿', '疲劳', '昵称', '年龄', '职业', '身高', '体重', '血量', '蓝量', '金币', '积分', '声望', '魅力', '智力', '力量', '敏捷', '幸运', '心情值', '黑化值', '病娇值', '占有欲', '安全感', '信任度', '依赖度'];
  const STATUS_LONG_KEYS = new Set(['心声', '想法', '内心', '独白', '备注', '提示', '动作', '剧情', '内心想法', '当前想法', '当前场景', '当前服装', '当前情绪', '服装', '地点', '当前地点']);
  function parsePlainStatus(text) {
    const source = String(text || '');
    // 两种写法都认：键: 值，以及 【键】值 / [键] 值（其他卡常用后者）。
    const keyPattern = new RegExp('(?:^|[\\s\\n|｜/\\-—·\\[【])(?:【(' + STATUS_KEYS.join('|') + ')】|\\[(' + STATUS_KEYS.join('|') + ')\\]|(' + STATUS_KEYS.join('|') + ')\\s*[:：])\\s*', 'g');
    const hits = [];
    for (const match of source.matchAll(keyPattern)) {
      const key = match[1] || match[2] || match[3];
      const keyStart = match.index + match[0].indexOf(key);
      hits.push({ key, keyStart, valueStart: match.index + match[0].length });
    }
    const distinct = new Set(hits.map(hit => hit.key));
    if (hits.length < 3 || distinct.size < 3) return null;
    // 键要连续出现：相邻键间隔太远更像正文里偶然带冒号，不成卡（长文本键后放宽）。
    for (let i = 1; i < hits.length; i++) {
      const gap = hits[i].keyStart - hits[i - 1].valueStart;
      if (gap > (STATUS_LONG_KEYS.has(hits[i - 1].key) ? 400 : 80)) return null;
    }
    const items = hits.map((hit, i) => {
      const end = i + 1 < hits.length ? hits[i + 1].keyStart : source.length;
      const value = source.slice(hit.valueStart, end).replace(/[\s|｜/\-—·】\]]+$/, '').trim();
      return { key: hit.key, value };
    });
    if (items.some(item => !item.value)) return null;
    if (items.some(item => item.value.length > (STATUS_LONG_KEYS.has(item.key) ? 400 : 60))) return null;
    return { prefix: source.slice(0, hits[0].keyStart).replace(/[【[]\s*$/, '').trim(), items };
  }
  // 管道段状态栏（京明远这类卡）：[Basic|日期|时间|地点|天气|服装]
  // [Love|78|+1|内心…][Activities|…|…]，没有「键: 值」键值对，
  // parsePlainStatus 解析不到、重组兜底进不去，只能落原始管道文字粉卡。
  // 通用解析：至少 2 个 [段名|字段|字段] 段、字段总数够多才算状态，
  // 普通聊天偶然带方括号管道不会误伤。段名认英文/中文短名，管道认半角/全角。
  function parsePipeStatus(text) {
    const source = String(text || '');
    const sections = [];
    let firstIndex = -1, lastEnd = -1;
    for (const match of source.matchAll(/\[\s*([A-Za-z][\w-]{0,23}|[一-鿿]{1,12})\s*[|｜]([^\]]*)\]/g)) {
      const fields = match[2].split(/[|｜]/).map(field => field.replace(/\s*\n\s*/g, ' ').trim());
      while (fields.length && !fields[fields.length - 1]) fields.pop();
      if (!fields.length || fields.some(field => !field)) continue;
      if (firstIndex < 0) firstIndex = match.index;
      lastEnd = match.index + match[0].length;
      sections.push({ name: match[1], fields });
    }
    if (sections.length < 2) return null;
    if (sections.reduce((sum, section) => sum + section.fields.length, 0) < 4) return null;
    return {
      prefix: source.slice(0, firstIndex).trim(),
      suffix: source.slice(lastEnd).trim(),
      sections
    };
  }
  window.__parsePipeStatus = parsePipeStatus;
  // 连续标签状态栏：<位置>客厅<服装>睡衣<精神状态>… AI 常只写开标签、
  // 不写闭标签，卡的 find（<位置>(.*?)</位置>…）整条匹配不到；带闭标签时
  // 字段间多空格/换行也常对不上。通用解析成段，重组补齐闭标签再跑卡规则。
  // 标准 HTML 标签不算状态段，免得正文里的 <b>/<span> 被误拆。
  const TAGGED_STATUS_HTML_TAGS = new Set(['html', 'head', 'body', 'div', 'span', 'p', 'br', 'b', 'i', 'em', 'strong', 'u', 's', 'a', 'img', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'style', 'script', 'details', 'summary', 'section', 'article', 'header', 'footer', 'main', 'nav', 'figure', 'figcaption', 'blockquote', 'pre', 'code', 'hr', 'button', 'label', 'input', 'select', 'option', 'textarea', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'font', 'small', 'mark', 'sub', 'sup', 'svg', 'path']);
  function parseTaggedStatus(text) {
    const source = String(text || '');
    const opens = [...source.matchAll(/<([A-Za-z_][\w-]{0,31}|[一-鿿][一-鿿A-Za-z0-9_]{0,15})>/g)]
      .filter(match => !TAGGED_STATUS_HTML_TAGS.has(match[1].toLowerCase()));
    if (opens.length < 3) return null;
    const items = [];
    let suffix = '';
    for (let i = 0; i < opens.length; i++) {
      const tag = opens[i][1];
      const valueStart = opens[i].index + opens[i][0].length;
      const valueEnd = i + 1 < opens.length ? opens[i + 1].index : source.length;
      let value = source.slice(valueStart, valueEnd);
      const close = new RegExp('</' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '>', 'i').exec(value);
      if (close) {
        const after = value.slice(close.index + close[0].length);
        // 闭标签后还有正文：中间段说明标签不连续（正文夹在中间），不重组免得吞正文；
        // 最后一段的尾随文字作 suffix 保留。
        if (after.trim() && i + 1 < opens.length) return null;
        if (i + 1 === opens.length) suffix = after.trim();
        value = value.slice(0, close.index);
      }
      value = value.trim();
      // 空段多半是包裹标签（如 <状态栏><位置>…），跳过不算字段。
      if (!value) continue;
      if (value.length > 3000) return null;
      items.push({ key: tag, value });
    }
    if (items.length < 3 || new Set(items.map(item => item.key)).size < 3) return null;
    const prefix = source.slice(0, opens[0].index).trim()
      .replace(/<[^>]+>\s*$/, '').trim();
    suffix = suffix.replace(/^\s*<\/[^>]+>/, '').trim();
    return { prefix, suffix, items };
  }
  window.__parseTaggedStatus = parseTaggedStatus;
  function rebuildTaggedStatusBlock(text) {
    const parsed = parseTaggedStatus(text);
    if (!parsed) return null;
    return {
      ...parsed,
      block: parsed.items.map(item => `<${item.key}>${item.value}</${item.key}>`).join('\n')
    };
  }
  window.__rebuildTaggedStatusBlock = rebuildTaggedStatusBlock;
  function renderPipeStatusCard(parsed, rich) {
    const sectionHtml = section => {
      const cells = section.fields.map(field =>
        `<div style="${field.length > 18 ? 'grid-column:1/-1;' : ''}background:rgba(255,255,255,.65);border:1px solid #ffd0e0;border-radius:10px;padding:6px 9px;word-break:break-word">${escapeHTML(field)}</div>`).join('');
      return `<div style="margin-top:7px"><span style="color:#d14d7e;font-weight:700;font-size:13px">${escapeHTML(section.name)}</span>`
        + `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:4px">${cells}</div></div>`;
    };
    const card = `<div class="rr-status-card" style="background:linear-gradient(135deg,#ffe3ef,#fff7fa);border:1.5px solid #ffb3cd;border-radius:14px;padding:10px 12px;margin:6px 0;color:#7a2b4d"><b style="display:block">🎀 状态栏</b>${parsed.sections.map(sectionHtml).join('')}</div>`;
    return (parsed.prefix && rich ? rich(parsed.prefix) : '') + card
      + (parsed.suffix && rich ? rich(parsed.suffix) : '');
  }
  // 私人手记类状态块（谈天序 <tan_status> 这类）：纯文本逐行「字段：值」、
  // 列表字段重复出现、日记带【划掉|心声】、风声/X/淘宝竖线分栏。旧解析
  // 只认 STATUS_KEYS 里的短键且限值长，长字段整块解析不到落原始文字粉卡；
  // 卡正则又常只把整块替换成一个标题占位（如 swan-notebook-slot），数据
  // 被吃掉、占位没人填。通用解析 *_status 字段块渲染成手记卡，占位则
  // 用原文解析结果回填，不逐卡打补丁。
  const NOTEBOOK_KEYS = ['日期', '时间', '表面', '内心', '日记', '锐评', '建议', '好感', '好感度', '好感阶段', '缘由', '阳具状态', '身体状态', '吐槽', '幻想', '风声', '歌曲', '歌手', '推荐理由', '乐评', 'X', '淘宝', '心声', '想法', '地点', '天气', '状态', '备注'];
  function parseNotebookFields(inner, complete) {
    let lines = String(inner || '').replace(/\r\n?/g, '\n').split('\n');
    // 流式未闭合：最后一行可能是半截字段名/半截值/半截闭标签，整行不显示，
    // 免得露出「阳具状」这类残字；完整后自然成卡。
    if (!complete && lines.length) lines = lines.slice(0, -1);
    const fields = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || /^<\/?[a-z_][\w-]*>?$/i.test(line)) continue;
      const match = /^([一-鿿A-Za-z]{1,10})\s*[:：]\s*(.*)$/.exec(line);
      const known = match && NOTEBOOK_KEYS.includes(match[1]);
      if (match && (known || (fields.length >= 3 && match[1].length <= 8))) {
        fields.push({ key: match[1], value: match[2].trim() });
      } else if (fields.length) {
        // 无字段名的续行并回上一字段（日记/内心常被模型折行）。
        fields[fields.length - 1].value += (fields[fields.length - 1].value ? '\n' : '') + line;
      }
    }
    const knownCount = fields.filter(field => NOTEBOOK_KEYS.includes(field.key)).length;
    if (fields.length < (complete ? 4 : 2) || knownCount < 3) return null;
    return fields.filter(field => field.value);
  }
  function parseNotebookStatus(text) {
    const raw = String(text || '');
    const open = /<([a-zA-Z_][\w-]*_status|tan_status|notebook|diary)>/i.exec(raw);
    if (!open) return null;
    const tag = open[1];
    const rest = raw.slice(open.index + open[0].length);
    const close = new RegExp('</' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '>', 'i').exec(rest);
    const inner = close ? rest.slice(0, close.index) : rest;
    const fields = parseNotebookFields(inner, !!close);
    if (!fields) return null;
    return {
      tag, fields, complete: !!close,
      prefix: raw.slice(0, open.index).trim(),
      suffix: close ? rest.slice(close.index + close[0].length).trim() : ''
    };
  }
  window.__parseNotebookStatus = parseNotebookStatus;
  function notebookDiaryHtml(value) {
    // 【划掉的话|真实心声】：划掉部分删除线、心声粉字，两边都读得通。
    return escapeHTML(value).replace(/【([^【】|]+)\|([^【】]+)】/g,
      '<s style="opacity:.55">$1</s><span style="color:#d14d7e;font-weight:700">$2</span>')
      .replace(/\n/g, '<br>');
  }
  function renderNotebookCard(parsed, title) {
    const byKey = key => parsed.fields.filter(field => field.key === key).map(field => field.value);
    const used = new Set();
    const take = (...keys) => keys.flatMap(key => { used.add(key); return byKey(key).map(value => ({ key, value })); });
    const esc = value => escapeHTML(value).replace(/\n/g, '<br>');
    const row = (label, value, extra = '') => `<div style="display:flex;gap:8px;padding:5px 0;border-bottom:1px dashed #ffd0e0;min-width:0"><span style="flex:none;color:#d14d7e;font-weight:700;font-size:13px">${escapeHTML(label)}</span><span style="flex:1;min-width:0;overflow-wrap:anywhere;${extra}">${esc(value)}</span></div>`;
    const section = (label, body) => body
      ? `<div style="margin-top:9px"><div style="color:#d14d7e;font-weight:800;font-size:13px;margin-bottom:3px">${escapeHTML(label)}</div>${body}</div>` : '';
    const list = items => items.map(item => `<div style="padding:4px 0 4px 14px;position:relative;overflow-wrap:anywhere"><span style="position:absolute;left:0;color:#f28bb4">•</span>${esc(item.value)}</div>`).join('');
    const pipeRows = (items, render) => items.map(item => render(item.value.split(/[|｜]/).map(part => part.trim()))).join('');
    const meta = take('日期', '时间');
    const surface = take('表面', '内心');
    const diary = take('日记');
    const review = take('锐评');
    const advice = take('建议');
    const favor = take('好感', '好感度', '好感阶段', '缘由');
    const body = take('阳具状态', '身体状态', '吐槽');
    const fantasy = take('幻想');
    const gossip = take('风声');
    const song = take('歌曲', '歌手', '推荐理由', '乐评');
    const social = take('X');
    const cart = take('淘宝');
    const rest = parsed.fields.filter(field => !used.has(field.key));
    const favorLabel = { '-1': '反感', '0': '无兴趣', '+1': '私人兴趣', '+2': '认真喜欢', '+3': '深爱归属' };
    const bodyHtml = [
      meta.length ? `<div style="display:flex;flex-wrap:wrap;gap:6px">${meta.map(item => `<span style="background:rgba(255,255,255,.75);border:1px solid #ffd0e0;border-radius:999px;padding:2px 10px;font-size:13px">${escapeHTML(item.key)}：${esc(item.value)}</span>`).join('')}</div>` : '',
      surface.map(item => row(item.key, item.value)).join(''),
      section('🐶 傅贵日记', diary.map(item => `<div style="background:rgba(255,255,255,.65);border:1px solid #ffd0e0;border-radius:10px;padding:8px 10px;line-height:1.75;overflow-wrap:anywhere">${notebookDiaryHtml(item.value)}</div>`).join('')),
      review.map(item => row('锐评', item.value)).join(''),
      section('💡 建议', list(advice)),
      favor.map(item => row(item.key, favorLabel[item.value] ? `${item.value} · ${favorLabel[item.value]}` : item.value)).join(''),
      body.map(item => row(item.key, item.value)).join(''),
      section('💭 幻想', list(fantasy)),
      section('🍃 律所风声', pipeRows(gossip, parts => `<div style="background:rgba(255,255,255,.65);border:1px solid #ffd0e0;border-radius:10px;padding:7px 10px;margin:5px 0;overflow-wrap:anywhere"><b>${esc(parts[0] || '')}</b>${parts.slice(1).map(part => `<div style="margin-top:2px">${esc(part)}</div>`).join('')}</div>`)),
      section('🎵 今日歌曲', song.map(item => row(item.key, item.value)).join('')),
      section('𝕏 动态', pipeRows(social, parts => `<div style="padding:4px 0;border-bottom:1px dashed #ffd0e0;overflow-wrap:anywhere"><b style="color:#d14d7e">${esc(parts[0] || '')}</b><span style="margin-left:6px">${esc(parts.slice(1).join(' | '))}</span></div>`)),
      section('🛒 模拟购物车（未下单）', pipeRows(cart, parts => `<div style="display:flex;flex-wrap:wrap;gap:4px 8px;padding:5px 0;border-bottom:1px dashed #ffd0e0;min-width:0"><span style="flex:none;background:#ffe3ef;border-radius:6px;padding:0 6px;font-size:12px">${esc(parts[0] || '')}</span><b style="overflow-wrap:anywhere">${esc(parts[1] || '')}</b>${parts[2] ? `<span style="color:#d14d7e;font-weight:700">¥${esc(parts[2])}</span>` : ''}${parts[3] ? `<span style="flex-basis:100%;opacity:.85;overflow-wrap:anywhere">${esc(parts.slice(3).join(' | '))}</span>` : ''}</div>`)),
      rest.map(item => row(item.key, item.value)).join(''),
      parsed.complete ? '' : '<div style="margin-top:8px;opacity:.7;font-size:13px">✍️ 手记记录中…</div>'
    ].join('');
    const heading = title || '🦢 小天鹅日记';
    return `<details class="rr-notebook-card" open style="background:linear-gradient(135deg,#fff0f6,#fffafc);border:1.5px solid #ffb3cd;border-radius:14px;padding:10px 12px;margin:6px 0;color:#7a2b4d;box-sizing:border-box;max-width:100%;overflow-wrap:anywhere"><summary style="cursor:pointer;font-weight:800;color:#c73a74;list-style:none">${escapeHTML(heading)}<span style="float:right;font-size:12px;opacity:.65">点我收起/展开</span></summary><div style="margin-top:7px;line-height:1.65">${bodyHtml}</div></details>`;
  }
  function renderNotebookStatus(text, rich) {
    const parsed = parseNotebookStatus(text);
    if (!parsed) return null;
    return (parsed.prefix && rich ? rich(parsed.prefix) : '')
      + renderNotebookCard(parsed)
      + (parsed.suffix && rich ? rich(parsed.suffix) : '');
  }
  window.__renderNotebookStatus = renderNotebookStatus;
  // 卡正则把整块手记替换成标题占位（*-slot）时，用原文解析结果回填占位；
  // 原文还没写完就先给「记录中」卡，不露原始标签和半截字段。
  function fillNotebookSlot(html, rawText) {
    const source = String(html || '');
    if (!/class="[^"]*-slot[\s"]/.test(source)) return source;
    const parsed = parseNotebookStatus(rawText)
      || (() => {
        const fields = parseNotebookFields(String(rawText || '').replace(/<[^>]+>/g, '\n'), true);
        return fields ? { fields, complete: true } : null;
      })();
    return source.replace(/<span[^>]*class="[^"]*-slot[^"]*"[^>]*>([\s\S]*?)<\/span>/gi,
      (whole, inner) => {
        const title = inner.replace(/<[^>]+>/g, '').trim();
        if (parsed) return renderNotebookCard(parsed, title || undefined);
        return `<div class="rr-notebook-card" style="background:linear-gradient(135deg,#fff0f6,#fffafc);border:1.5px solid #ffb3cd;border-radius:14px;padding:10px 12px;margin:6px 0;color:#7a2b4d"><b>${escapeHTML(title || '🦢 小天鹅日记')}</b><div style="margin-top:4px;opacity:.7;font-size:13px">✍️ 手记记录中…</div></div>`;
      });
  }
  window.__fillNotebookSlot = fillNotebookSlot;
  function renderPlainStatusCard(text, rich) {
    const notebook = renderNotebookStatus(text, rich);
    if (notebook) return notebook;
    const pipe = parsePipeStatus(text);
    if (pipe) return renderPipeStatusCard(pipe, rich);
    // 连续标签（只开不闭）没规则命中时也结构化成粉卡，不落原始标签文字。
    const parsed = parsePlainStatus(text) || parseTaggedStatus(text);
    if (!parsed) return null;
    const cell = item => {
      const wide = STATUS_LONG_KEYS.has(item.key) || item.value.length > 18;
      return `<div style="${wide ? 'grid-column:1/-1;' : ''}background:rgba(255,255,255,.65);border:1px solid #ffd0e0;border-radius:10px;padding:6px 9px;word-break:break-word"><span style="color:#d14d7e;font-weight:700">${escapeHTML(item.key)}</span><span style="margin-left:6px">${escapeHTML(item.value)}</span></div>`;
    };
    const card = `<div class="rr-status-card" style="background:linear-gradient(135deg,#ffe3ef,#fff7fa);border:1.5px solid #ffb3cd;border-radius:14px;padding:10px 12px;margin:6px 0;color:#7a2b4d"><b style="display:block;margin-bottom:7px">🎀 状态栏</b><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">${parsed.items.map(cell).join('')}</div></div>`;
    return (parsed.prefix && rich ? rich(parsed.prefix) : '') + card
      + (parsed.suffix && rich ? rich(parsed.suffix) : '');
  }
  window.__parsePlainStatus = parsePlainStatus;
  // 脚本卡消息整段进隔离 iframe，绕过了线下分支的括号状态解析，
  // [时间: … | 地点: … | 当前想法: …] 会原样露在日记下面。
  // 进 iframe 前先把这种管道括号段换成状态卡 HTML（通用，不逐卡）。
  function renderBracketStatusInHtml(html) {
    return String(html || '').replace(/\[[^\[\]]*(?:[|｜][^\[\]]*){2,}\]/g, segment => {
      if (/<[a-z]/i.test(segment)) return segment;
      const text = segment.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
      const parsed = parsePlainStatus(text);
      if (!parsed || parsed.items.length < 3) return segment;
      return renderPlainStatusCard(text, null) || segment;
    });
  }
  window.__renderBracketStatusInHtml = renderBracketStatusInHtml;

  // 旧消息存下来时 <STATUS> 标签可能已丢，只剩纯文字键值串，卡的正则
  // （find 里带 <STATUS>…</STATUS>）匹配不到，就会落到粉色兜底卡。
  // 兜底前先把键值重组回 <STATUS>…</STATUS> 再跑一遍卡规则：
  // 规则产出 HTML 就用卡原样样式（如微博卡），没有对应规则才粉色兜底。
  function rebuildPlainStatusBlock(text) {
    const parsed = parsePlainStatus(text);
    if (!parsed) return null;
    const lines = parsed.items.map((item, i) => {
      // 非最后一项压成一行：卡的 find 多是「键:\s*([^\n]*?)」逐项捕获。
      const value = i + 1 < parsed.items.length
        ? item.value.replace(/\s*\n\s*/g, ' ')
        : item.value;
      return `${item.key}: ${value}`;
    });
    return { prefix: parsed.prefix, block: `<STATUS>\n${lines.join('\n')}\n</STATUS>` };
  }
  window.__rebuildPlainStatusBlock = rebuildPlainStatusBlock;
  // 分节状态块（【天气预报】时间：…【OOTD】当前：a|b|c【吃瓜群众】名：话…）：
  // 键值解析认不出（地点值后面拖着整段分节），卡的 find 又常因模型把
  // 「港媒辣评：」的值写到下一行、或漏掉结尾标签（世界书甚至拿开标签
  // <status> 当结尾）而整条匹配不上。通用候选：原样重包一遍，再把
  // 「标签：\n值」拼回同一行、补齐闭标签，逐个试卡规则；哪种产出
  // HTML 用哪种，普通消息没有状态标签不会走到这里。
  function statusBlockCandidates(text) {
    const raw = String(text || '');
    const open = /<((?:[a-zA-Z_][\w-]*)?(?:status|状态栏)[\w-]*)>/i.exec(raw);
    if (!open) return null;
    const tag = open[1];
    const innerStart = open.index + open[0].length;
    const rest = raw.slice(innerStart);
    const close = new RegExp('</?' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '>', 'i').exec(rest);
    const inner = (close ? rest.slice(0, close.index) : rest).trim();
    const suffix = close ? rest.slice(close.index + close[0].length).trim() : '';
    // 至少像状态块：有【分节】，或三行以上「标签：值」。
    const labelLines = (inner.match(/^[^\n：:]{1,24}[：:]/gm) || []).length;
    if (!/【[^】\n]+】/.test(inner) && labelLines < 3) return null;
    const joined = inner.replace(/^([^\n：:]{1,24}[：:])[ \t]*\n[ \t]*(?![【\[])([^\n]+)$/gm, '$1$2');
    const candidates = [];
    for (const body of [inner, joined]) {
      candidates.push(`<${tag}>\n${body}\n</${tag}>`);
      if (!/^status$/i.test(tag)) candidates.push(`<status>\n${body}\n</status>`);
    }
    return { prefix: raw.slice(0, open.index).trim(), suffix, candidates: [...new Set(candidates)] };
  }
  window.__statusBlockCandidates = statusBlockCandidates;
  async function tryRebuiltStatusRules(text, chatId, ruleMeta) {
    const raw = String(text || '');
    // 带标签的新消息也要走这里：AI 常写全角冒号/小写标签/字段间多空格，
    // 卡的 find 匹配不到时先剥标签、按解析出的键值重组成规范 <STATUS> 再跑一遍。
    // 状态段常跟在正文末尾（世界书要求每条回复末尾输出）：只解析标签内的键值，
    // 标签外的正文作 prefix/suffix 保留，别让尾随文字污染最后一个字段（如心声）。
    // 不只 <STATUS>：其他卡用 <status>/<状态栏>/<char_status> 等自定义标签包状态，
    // 找第一个内里能解析出状态键值的标签段，同样重组规范块跑卡规则。
    let tagged = /<STATUS>([\s\S]*?)<\/STATUS>/i.exec(raw);
    if (!tagged) {
      for (const candidate of raw.matchAll(/<([a-zA-Z_][\w-]*)>([\s\S]*?)<\/\1>/g)) {
        if (parsePlainStatus(candidate[2]) || parsePipeStatus(candidate[2])) { tagged = candidate; break; }
      }
    }
    const inner = tagged ? tagged[tagged.length - 1] : raw.replace(/<\/?STATUS>/gi, '\n');
    const rebuilt = rebuildPlainStatusBlock(inner);
    const pipe = parsePipeStatus(inner);
    // 连续标签状态段（<位置>…<服装>…，AI 常只写开标签不写闭标签）：
    // 对整条原文解析，重组补齐闭标签——卡的 find 带闭标签时只有这样才匹配得上。
    const taggedStatus = rebuildTaggedStatusBlock(raw);
    const statusBlock = statusBlockCandidates(raw);
    if (!rebuilt && !pipe && !taggedStatus && !statusBlock) return null;
    const prefix = taggedStatus
      ? taggedStatus.prefix
      : [tagged ? raw.slice(0, tagged.index).trim() : '',
        rebuilt?.prefix || pipe?.prefix || ''].filter(Boolean).join('\n');
    const suffix = taggedStatus
      ? taggedStatus.suffix
      : [tagged ? raw.slice(tagged.index + tagged[0].length).trim() : '',
        pipe?.suffix || ''].filter(Boolean).join('\n');
    // 候选重组形态：键值块照旧；管道段把 AI 写散的空格/换行/全角管道规范化后，
    // 依次试裸管道段、<STATUS> 包裹、原标签包裹、段名键值化——卡的 find 究竟
    // 期望哪种包裹未知，哪种能匹配产出 HTML 就用哪种，不只认一种写法。
    const candidates = [];
    // 分节状态块原样/拼接候选最忠实原文，先试；正文前后缀用它自己的。
    if (statusBlock) {
      for (const block of statusBlock.candidates) {
        candidates.push({ block, prefix: statusBlock.prefix, suffix: statusBlock.suffix });
      }
    }
    if (taggedStatus) {
      candidates.push({ block: taggedStatus.block, prefix, suffix });
      candidates.push({ block: '<STATUS>\n' + taggedStatus.items
        .map(item => `${item.key}: ${item.value.replace(/\s*\n\s*/g, ' ')}`).join('\n') + '\n</STATUS>', prefix, suffix });
    }
    if (rebuilt) candidates.push({ block: rebuilt.block, prefix, suffix });
    if (pipe) {
      const pipeBlock = pipe.sections
        .map(section => `[${section.name}|${section.fields.join('|')}]`).join('\n');
      candidates.push({ block: pipeBlock, prefix, suffix }, { block: `<STATUS>\n${pipeBlock}\n</STATUS>`, prefix, suffix });
      const tagName = tagged && tagged.length > 2 ? tagged[1] : '';
      if (tagName && !/^status$/i.test(tagName)) {
        candidates.push({ block: `<${tagName}>\n${pipeBlock}\n</${tagName}>`, prefix, suffix });
      }
      candidates.push({ block: '<STATUS>\n' + pipe.sections
        .map(section => `${section.name}: ${section.fields.join(' | ')}`).join('\n') + '\n</STATUS>', prefix, suffix });
    }
    const seenBlocks = new Set();
    for (const { block, prefix: blockPrefix, suffix: blockSuffix } of candidates) {
      if (seenBlocks.has(block)) continue;
      seenBlocks.add(block);
      const ruled = await applyRenderingRulesDetailed(block, chatId, ruleMeta);
      if (ruled?.isHtml && ruled.content !== block) {
        return { prefix: blockPrefix, suffix: blockSuffix, html: ruled.content, excluded: ruled.excluded };
      }
      // 正常筛选没命中（规则绑别的聊天/角色、targets 没勾普通聊天、来源缺标记等）时，
      // 粉色兜底前再放宽试一遍所有启用的酒馆导入规则：状态格式够 specific，
      // 哪条 find 能匹配且产出 HTML 就用哪条，普通规则不参与放宽。
      const fallback = await applyRenderingRulesDetailed(block, chatId,
        { ...(ruleMeta || {}), rrStatusFallback: true });
      if (fallback?.isHtml && fallback.content !== block) {
        return { prefix: blockPrefix, suffix: blockSuffix, html: fallback.content, excluded: fallback.excluded };
      }
    }
    return null;
  }

  // 普通路径（缓存+Worker）没产出 HTML 时，现读直跑本角色酒馆规则再试一次：
  // 其他卡的状态格式不一定是 <STATUS> 键值串，进不了重组兜底，只能靠这条
  // 通用路。只接受产出 HTML 且内容变了的结果，普通消息不受影响。
  async function tryDirectTavernRules(text, chatId, ruleMeta) {
    const direct = await applyRenderingRulesDetailed(text, chatId,
      { ...(ruleMeta || {}), rrDirectTavern: true });
    return direct?.isHtml && direct.content !== text ? direct : null;
  }

  function renderMixedCardHtml(text) {
    const sanitize = window.RenderingRuleRuntime?.sanitizeCardHtml;
    if (!sanitize) return null;
    // 带脚本/事件/整页结构的任意卡模板整段交通用隔离渲染，
    // 不在这里拆节点——拆了 script 与它引用的 DOM 就分家了。
    if (window.RenderingRuleRuntime?.needsExecutableFrame?.(text)) return sanitize(text);
    const richBase = value => typeof window.renderSafeRichText === 'function'
      ? window.renderSafeRichText(value)
      : escapeHTML(value).replace(/\n/g, '<br>');
    const rich = value => renderPlainStatusCard(value, richBase) ?? richBase(value);
    const renderChunk = chunk => {
      const template = document.createElement('template');
      template.innerHTML = chunk;
      let html = '';
      for (const node of [...template.content.childNodes]) {
        if (node.nodeType === 3) { if (node.textContent.trim()) html += rich(node.textContent); continue; }
        if (node.nodeType !== 1) continue;
        if (CARD_BLOCK_TAGS.has(node.tagName)) { html += sanitize(node.outerHTML); continue; }
        if (node.tagName.includes('-') || !['B', 'I', 'EM', 'STRONG', 'U', 'S', 'SPAN', 'BR', 'P', 'A', 'CODE', 'MARK', 'SMALL', 'IMG', 'HR'].includes(node.tagName)) {
          // <status>/<状态栏> 等自定义状态标签：包成粉色状态卡，内容只作文字。
          const label = /status/i.test(node.tagName) ? '状态栏' : node.tagName.toLowerCase();
          const notebookTag = node.tagName.toLowerCase();
          const notebookClosed = new RegExp('</' + notebookTag + '>', 'i').test(chunk);
          html += renderNotebookStatus(`<${notebookTag}>\n${node.textContent.trim()}${notebookClosed ? `\n</${notebookTag}>` : ''}`, richBase)
            ?? renderPlainStatusCard(node.textContent.trim(), richBase)
            ?? `<div class="rr-status-card" style="background:linear-gradient(135deg,#ffe3ef,#fff7fa);border:1.5px solid #ffb3cd;border-radius:14px;padding:10px 12px;margin:6px 0;color:#7a2b4d;white-space:pre-wrap;word-break:break-word"><b style="display:block;margin-bottom:4px">🎀 ${escapeHTML(label)}</b>${escapeHTML(node.textContent.trim())}</div>`;
          continue;
        }
        html += sanitize(node.outerHTML);
      }
      return html;
    };
    let html = '', last = 0;
    for (const match of text.matchAll(/```html\s*\n?([\s\S]*?)```/gi)) {
      html += renderChunk(text.slice(last, match.index));
      html += sanitize(match[1]);
      last = match.index + match[0].length;
    }
    html += renderChunk(text.slice(last));
    return html || null;
  }

  async function confirmPendingGroupReply(msg, chat) {
    const pending = msg.pendingGroupReply;
    const speaker = await window.CharacterIdentity.chooseGroupReplySpeaker(chat, pending.name);
    if (!speaker || state.chats[chat.id] !== chat) return;
    if (window.GenerationAdjustments?.isBusy(chat.id)) {
      showToast('请等本轮回复结束后再确认。');
      return;
    }

    const index = chat.history.indexOf(msg);
    const member = window.CharacterIdentity.resolve(speaker.id, null, chat.members || []);
    if (index === -1 || !member) return;

    const retryMessage = chat.history.findLast(item =>
      item.pendingGroupReply?.canRetry && item.pendingGroupReply.round === pending.round
    );
    const resolved = {
      role: 'assistant',
      rrOrigin: 'ai',
      type: 'text',
      senderName: member.originalName || member.name,
      senderId: member.id,
      timestamp: msg.timestamp,
      content: pending.text,
      recoveredGroupText: true,
      ...(pending.taskId ? { groupReplyTaskId: pending.taskId } : {})
    };
    chat.history[index] = resolved;
    if (retryMessage) retryMessage.pendingGroupReply.canRetry = false;
    try {
      await db.chats.put(chat);
    } catch (error) {
      const resolvedIndex = chat.history.indexOf(resolved);
      if (resolvedIndex !== -1) chat.history[resolvedIndex] = msg;
      if (retryMessage) retryMessage.pendingGroupReply.canRetry = true;
      console.warn('保存群聊发言失败:', error);
      showToast('这段发言暂时无法保存，请重试。', 'error');
      return;
    }

    if (pending.taskId && window.ReplyTaskStore) {
      try {
        const task = await window.ReplyTaskStore.get(pending.taskId);
        if (task?.chatId === chat.id && !task.dismissedAt) {
          const messageCount = chat.history.filter(item => item.groupReplyTaskId === task.id).length;
          await window.ReplyTaskStore.complete(task.id, { messageCount });
        }
      } catch (error) {
        console.warn('更新群聊回复状态失败:', error);
      }
    }
    if (state.activeChatId === chat.id && document.getElementById('chat-interface-screen')?.classList.contains('active')) {
      await renderChatInterface(chat.id, { preserveScroll: true });
    }
  }

  function createPendingGroupReplyElement(msg, chat) {
    const pending = msg.pendingGroupReply;
    const wrapper = document.createElement('div');
    wrapper.className = 'message-wrapper system-pat';
    wrapper.dataset.timestamp = msg.timestamp;
    const card = document.createElement('div');
    card.className = 'message-bubble system-bubble pending-group-reply';
    card.dataset.timestamp = msg.timestamp;
    const title = document.createElement('strong');
    title.textContent = '待确认发言';
    const preview = document.createElement('div');
    preview.className = 'pending-group-reply-text';
    preview.textContent = pending.name ? `${pending.name}：${pending.text}` : pending.text;
    const actions = document.createElement('div');
    actions.className = 'pending-group-reply-actions';
    const canInteract = () => state.activeChatId === chat.id && state.chats[chat.id] === chat && chat.history.includes(msg);
    const isLatest = () => chat.history.findLast(item => !item.isHidden) === msg;
    function addAction(label, action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.onclick = async event => {
        event.stopPropagation();
        if (isSelectionMode || !canInteract()) return;
        if (window.GenerationAdjustments?.isBusy(chat.id)) {
          showToast('请等本轮回复结束后再操作。');
          return;
        }
        for (const control of actions.children) control.disabled = true;
        try {
          await action(button);
        } catch (error) {
          console.warn('处理群聊待确认发言失败:', error);
          showToast('暂时无法处理这段发言，请重试。', 'error');
        } finally {
          for (const control of actions.children) control.disabled = false;
        }
      };
      actions.appendChild(button);
    }
    addAction('选择发言者', () => confirmPendingGroupReply(msg, chat));
    if (pending.canRetry && isLatest()) {
      addAction('重新生成', async button => {
        if (pending.canRetry && isLatest()) await triggerAiResponse({ chatId: chat.id, manual: true,
          apiAction: '重新生成待确认的群聊发言', apiTrigger: '点待确认发言上的重新生成', apiMessage: msg,
          apiRelatedTo: pending.taskId ? `原回复任务 ${pending.taskId}` : undefined });
        if (!pending.canRetry || !isLatest()) button.remove();
      });
    }
    card.append(title, preview, actions);
    wrapper.appendChild(card);
    addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));
    wrapper.addEventListener('click', () => {
      if (isSelectionMode) toggleMessageSelection(msg.timestamp);
    });
    return wrapper;
  }

  async function createMessageElement(msg, chat) {
    // 酒馆正则深度：最后一条为 0，越旧越大（供 minDepth/maxDepth 判断）。
    const historyList = Array.isArray(chat?.history) ? chat.history : [];
    let historyIndex = historyList.indexOf(msg);
    if (historyIndex < 0) historyIndex = historyList.findIndex(item => item && item.timestamp === msg.timestamp && item.role === msg.role);
    const messageDepth = historyIndex >= 0 ? historyList.length - 1 - historyIndex : undefined;

    // 【主屏幕QQ undefined过滤】如果是AI消息且内容为空或undefined，直接返回null不显示
    if (msg.role === 'assistant' && msg.type !== 'recalled_message' && msg.type !== 'post_deleted_notice' &&
      msg.type !== 'narration' && msg.type !== 'pat_message' && !msg.type?.startsWith('waimai_') &&
      msg.type !== 'red_packet' && msg.type !== 'transfer' && msg.type !== 'poll' && msg.type !== 'gift' &&
      msg.type !== 'kinship_request' && msg.type !== 'synth_music' && msg.type !== 'naiimag' && msg.type !== 'realimag' && msg.type !== 'googleimag' && msg.type !== 'openaiimag' && msg.type !== 'modelscopeimag' &&
      msg.type !== 'ai_image' && msg.type !== 'user_photo' && msg.type !== 'couple_invite' && msg.type !== 'couple_invite_response' &&
      msg.type !== 'thought_chain_block' && msg.type !== 'mcp_activity' && msg.type !== 'file_message') {
      const displayContent = msg.type === 'offline_text'
        ? (msg.content || `${msg.dialogue || ''} ${msg.description || ''}`)
        : msg.content;
      const contentStr = String(displayContent || '').trim().toLowerCase();
      if (contentStr === '' || contentStr === 'undefined') {
        console.log('[QQ Undefined过滤] 已过滤空消息或undefined消息:', msg);
        return null;
      }
    }

    if (msg.type === 'recalled_message') {
      const wrapper = document.createElement('div');
      wrapper.className = 'message-wrapper system-pat';
      wrapper.dataset.timestamp = msg.timestamp;
      const bubble = document.createElement('div');
      bubble.className = 'message-bubble recalled-message-placeholder';
      bubble.dataset.timestamp = msg.timestamp;
      const name = msg.role === 'user' ? window.RemarkNames.participantNames(chat).user
        : window.RemarkNames.eventName(chat, msg.senderName, msg.senderId);
      bubble.textContent = `${name}撤回了一条消息`;
      wrapper.appendChild(bubble);
      addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));
      wrapper.addEventListener('click', () => {
        if (isSelectionMode) {
          toggleMessageSelection(msg.timestamp);
        }
      });
      return wrapper;
    } else if (msg.type === 'post_deleted_notice') {
      const wrapper = document.createElement('div');
      wrapper.className = 'message-wrapper system-pat';
      wrapper.dataset.timestamp = msg.timestamp;
      const bubble = document.createElement('div');
      bubble.className = 'message-bubble post-deleted-placeholder';
      bubble.dataset.postId = msg.postId;
      bubble.textContent = window.RemarkNames.expandMacros(chat, msg.content);
      wrapper.appendChild(bubble);
      addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));
      wrapper.addEventListener('click', () => {
        if (isSelectionMode) {
          toggleMessageSelection(msg.timestamp);
        }
      });
      return wrapper;
    }

    if (msg.isHidden && msg.type !== 'mcp_activity' && !chat.settings.showHiddenMessages) {
      return null;
    }
    if (msg.isFoldHidden) {
      const wrapper = document.createElement('div');
      wrapper.className = 'message-wrapper system-pat fold-hidden-wrapper';
      wrapper.dataset.timestamp = msg.timestamp;
      const bubble = document.createElement('div');
      bubble.className = 'message-bubble system-bubble fold-hidden-placeholder';
      bubble.dataset.timestamp = msg.timestamp;
      bubble.textContent = '已隐藏的消息（AI 不读）· 点击恢复';
      bubble.style.cssText = 'cursor:pointer; opacity:.75; font-size:12px;';
      wrapper.appendChild(bubble);
      addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));
      wrapper.addEventListener('click', () => {
        if (isSelectionMode) { toggleMessageSelection(msg.timestamp); return; }
        window.toggleFoldHiddenMessage?.(msg.timestamp);
      });
      return wrapper;
    }
    if (msg.isHidden && msg.role === 'system') {
      msg = { ...msg, content: window.formatLegacyTransferNotice(chat, msg.content) };
    }
    if (chat.isGroup && msg.type === 'pending_group_reply' && msg.pendingGroupReply) {
      return createPendingGroupReplyElement(msg, chat);
    }
    if (msg.type === 'narration') {
      const wrapper = document.createElement('div');
      wrapper.className = 'message-wrapper system-pat'; // 复用系统消息样式(居中灰色)
      wrapper.dataset.timestamp = msg.timestamp; // 关键：必须有时间戳才能编辑/删除

      const bubble = document.createElement('div');
      bubble.className = 'message-bubble system-bubble';
      // 可以加个图标让它和普通拍一拍区分开，也可以不加
      const narration = String(window.RemarkNames.displayNarration(msg, chat, escapeHTML) ?? '');
      const narrationHtml = chat.isGroup ? narration
        : (window.RenderingRuleRuntime?.sanitizeNewHtml(narration) ?? escapeHTML(narration));
      bubble.innerHTML = `<span style="font-style:italic; opacity: 0.9;">${narrationHtml}</span>`;
      bubble.dataset.timestamp = msg.timestamp;

      wrapper.appendChild(bubble);

      // 【关键】添加长按监听，实现删除/编辑功能
      addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));

      // 支持多选
      wrapper.addEventListener('click', () => {
        if (isSelectionMode) toggleMessageSelection(msg.timestamp);
      });

      return wrapper;
    }
    if (msg.type === 'pat_message') {
      const wrapper = document.createElement('div');
      wrapper.className = 'message-wrapper system-pat';
      const bubble = document.createElement('div');
      bubble.className = 'message-bubble system-bubble';
      bubble.dataset.timestamp = msg.timestamp;
      bubble.textContent = window.RemarkNames.displayNotice(msg, chat);
      wrapper.appendChild(bubble);
      addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));
      wrapper.addEventListener('click', () => {
        if (isSelectionMode) toggleMessageSelection(msg.timestamp);
      });
      return wrapper;
    }


    const isUser = msg.role === 'user';
    const myNickname = chat.settings.myNickname || '我';
    // 线下版式可切换：默认酒馆全宽版（头像名字在上、长文铺满、状态栏整行），
    // 设置里选原气泡版（offlineLayout='bubble'）就完全回到之前的样子。
    // 一轮线下会被拆成好几条存：首部 status(text) → 正文(offline_text)
    // → 附加卡(text) → 尾部 status(text) → 图片(extras)，只有正文标了
    // offline_text。但不能按「连续角色块」整块套全宽：切换模式后点推进/
    // 继续时没有用户消息隔开，切换前的线上气泡和线下正文会落在同一块里，
    // 整块判定就把线上也弄成全宽（谈天序截图）。所以按轮次判定：
    // ①模式切换的隐藏系统指令是硬边界，不再当透明条跳过；
    // ②新消息落库带 offlineTurn 模式戳，戳了线上的永不全宽；
    // ③旧历史以 offline_text 为锚，只带它前面紧邻的 status 和后面
    //   附加卡/尾栏/图片/语音，普通短气泡、引用、表情包是线上轮，停。
    // offline-tavern-classifier:start
    const isOfflineTavernMessage = (history, index, settings) => {
      if (!settings || settings.offlineLayout === 'bubble') return false;
      const current = history[index];
      if (!current || current.actorType === 'pet') return current?.type === 'offline_text';
      if (['narration', 'pat_message', 'recalled_message', 'post_deleted_notice',
        'thought_chain_block', 'mcp_activity', 'pending_group_reply'].includes(current.type)) return false;
      const isModeSwitch = m => !!m && (m.modeSwitch === 'online' || m.modeSwitch === 'offline'
        || (m.role === 'system' && typeof m.content === 'string'
          && /系统指令/.test(m.content) && /(模式已切换|场景已切换)/.test(m.content)));
      const transparent = m => !!m && !isModeSwitch(m) && (m.role === 'system' || m.isHidden
        || ['narration', 'pat_message', 'recalled_message', 'post_deleted_notice',
          'thought_chain_block', 'mcp_activity', 'pending_group_reply'].includes(m.type));
      const isAnchor = m => !!m && (m.type === 'offline_text' || m.offlineTurn === true);
      const onlineOnly = m => ['quote_reply', 'sticker'].includes(m?.type);
      const textOf = m => typeof m?.content === 'string' ? m.content.trim() : '';
      // 正文前的首部 status：状态标签/管道字段/时间地点括号栏，普通气泡不算。
      const statusLike = m => {
        if (!m || (m.type && m.type !== 'text')) return false;
        const t = textOf(m);
        return /status|状态栏/i.test(t)
          || /^\s*[\[【][^\]】]*(\||时间|地点|当前|Time|Location|Stage)/i.test(t);
      };
      // 正文后的附加件：卡片/尾栏/图片/语音/长文本，普通短气泡不算。
      const extraLike = m => {
        if (!m || onlineOnly(m) || m.offlineTurn === false) return false;
        if (m.type && m.type !== 'text') return true;
        const t = textOf(m);
        return t.length >= 120 || /<div|<span|class\s*=|status|状态栏/i.test(t)
          || /^\s*[\[【<]/.test(t);
      };
      // index 所在角色段的可见角色条下标：以用户消息/模式切换为界。
      const assistantSegment = start => {
        let lo = start;
        while (lo > 0 && (transparent(history[lo - 1]) || history[lo - 1]?.role === 'assistant')) lo--;
        let hi = start;
        while (hi < history.length - 1
          && (transparent(history[hi + 1]) || history[hi + 1]?.role === 'assistant')) hi++;
        const rows = [];
        for (let i = lo; i <= hi; i++) {
          if (history[i]?.role === 'assistant' && !transparent(history[i])) rows.push(i);
        }
        return rows;
      };
      if (current.role === 'assistant') {
        if (isAnchor(current)) return true;
        if (current.offlineTurn === false || onlineOnly(current)) return false;
        const rows = assistantSegment(index);
        const pos = rows.indexOf(index);
        const anchors = rows.filter(i => isAnchor(history[i]));
        if (pos < 0 || !anchors.length) return false;
        const before = anchors.filter(i => i < index).pop();
        const after = anchors.find(i => i > index);
        if (after != null && (before == null || after - index <= index - before)) {
          const pieces = rows.slice(pos, rows.indexOf(after)).map(i => history[i]);
          if (pieces.length <= 2 && pieces.every(statusLike)) return true;
        }
        if (before != null) {
          const pieces = rows.slice(rows.indexOf(before) + 1, pos + 1).map(i => history[i]);
          if (pieces.length <= 8 && pieces.every(extraLike)) return true;
        }
        return false;
      }
      if (current.role === 'user') {
        if (current.offlineTurn === true) return true;
        if (current.offlineTurn === false || onlineOnly(current)) return false;
        // 跳过连发的用户条与系统条，看紧随的角色段是不是线下轮；
        // 中间隔了模式切换，说明这条是切换前发的，不跟下一轮走。
        let i = index + 1;
        while (i < history.length && (transparent(history[i]) || history[i].role === 'user')) i++;
        if (i < history.length && history[i].role === 'assistant') {
          return assistantSegment(i).some(j => isAnchor(history[j]));
        }
        if (i < history.length) return false;
        // 还没等到回复：正处线下模式的尾部用户条也全宽。
        return settings.isOfflineMode === true;
      }
      return false;
    };
    // offline-tavern-classifier:end
    const offlineTavernLayout = historyIndex >= 0
      ? isOfflineTavernMessage(historyList, historyIndex, chat.settings)
      : chat.settings.offlineLayout !== 'bubble' && msg.type === 'offline_text';
    // 同一轮拆分条只在第一条出头像名字头，后面的状态/卡片/图片直接接上，
    // 不每条重复一遍头。群聊换发言人仍出头。
    const offlineTavernContinuation = offlineTavernLayout && historyIndex > 0 && (() => {
      for (let i = historyIndex - 1; i >= 0; i--) {
        const m = historyList[i];
        if (m && (m.modeSwitch === 'online' || m.modeSwitch === 'offline'
          || (m.role === 'system' && typeof m.content === 'string'
            && /系统指令/.test(m.content) && /(模式已切换|场景已切换)/.test(m.content)))) return false;
        if (!m || m.role === 'system' || m.isHidden
          || ['narration', 'pat_message', 'thought_chain_block', 'mcp_activity'].includes(m.type)) continue;
        return m.role === msg.role
          && (isUser || (m.senderId || m.senderName || '') === (msg.senderId || msg.senderName || ''))
          && isOfflineTavernMessage(historyList, i, chat.settings);
      }
      return false;
    })();
    const wrapper = document.createElement('div');
    wrapper.className = `message-wrapper ${isUser ? 'user' : 'ai'}${offlineTavernLayout ? ' offline-tavern' : ''}${offlineTavernContinuation ? ' offline-tavern-continuation' : ''}`;
    if (msg.actorType === 'pet') wrapper.classList.add('pet-message');
    if (msg.isHidden) {
      wrapper.classList.add('hidden-revealed');
    }
    if (msg.isExcluded) {
      wrapper.classList.add('msg-excluded');
    }
    if ((chat.isGroup && !isUser) || (!isUser && msg.actorType === 'pet')) {
      const member = chat.isGroup
        ? window.CharacterIdentity.member(chat, msg)
        : null;
      const senderNameDiv = document.createElement('div');
      senderNameDiv.className = 'sender-name';
      senderNameDiv.textContent = msg.actorType === 'pet'
        ? (msg.senderName || chat.sharedPet?.name || '小精灵')
        : (member ? window.CharacterIdentity.display(msg.senderName, member.id, chat) : (msg.senderName || '未知成员'));
      wrapper.appendChild(senderNameDiv);
    }

    const bubble = document.createElement('div');
    bubble.className = `message-bubble ${isUser ? 'user' : 'ai'}`;
    bubble.dataset.timestamp = msg.timestamp;

    const timestampEl = document.createElement('span');
    timestampEl.className = 'timestamp';
    timestampEl.textContent = formatTimestamp(window.StoryTime?.message(msg) ?? msg.timestamp, chat.id);

    let avatarSrc, avatarFrameSrc = '';
    if (isUser) {
      avatarSrc = chat.settings.myAvatar || (chat.isGroup ? defaultMyGroupAvatar : defaultAvatar);
      avatarFrameSrc = chat.settings.myAvatarFrame || '';
    } else {
      if (msg.actorType === 'pet') {
        avatarSrc = msg.avatarSnapshot || chat.sharedPet?.avatar || defaultAvatar;
        avatarFrameSrc = '';
      } else if (chat.isGroup) {
        const member = window.CharacterIdentity.member(chat, msg);
        if (member) {
          const characterProfile = state.chats[member.id];
          avatarSrc = member.avatar || (characterProfile ? characterProfile.settings.aiAvatar : defaultGroupMemberAvatar);
          avatarFrameSrc = member.avatarFrame || (characterProfile ? characterProfile.settings.aiAvatarFrame : '');
        } else {
          avatarSrc = defaultGroupMemberAvatar;
          avatarFrameSrc = '';
        }
      } else {
        avatarSrc = chat.settings.aiAvatar || defaultAvatar;
        avatarFrameSrc = chat.settings.aiAvatarFrame || '';
      }
    }

    let avatarHtml;
    if (avatarFrameSrc) {
      avatarHtml = `<div class="avatar-with-frame"><img src="${avatarSrc}" class="avatar-img"><img src="${avatarFrameSrc}" class="avatar-frame"></div>`;
    } else {
      avatarHtml = `<img src="${avatarSrc}" class="avatar">`;
    }
    const hasFrameClass = avatarFrameSrc ? 'has-frame' : '';
    const avatarGroupHtml = `<div class="avatar-group ${hasFrameClass}">${avatarHtml}</div>`;

    let contentHtml;
    let quoteHtml = '';
    if (msg.quote) {
      const quotedSenderDisplayName = window.RemarkNames.expandMacros(chat,
        getDisplayNameInGroup(chat, msg.quote.senderName, msg.quote.senderId));
      const fullQuotedContent = window.RemarkNames.expandMacros(chat, String(msg.quote.content || ''));
      quoteHtml = `
                    <div class="quoted-message" data-original-timestamp="${msg.quote.timestamp}" style="cursor: pointer;">
                        <div class="quoted-sender">回复 ${quotedSenderDisplayName}:</div>
                        <div class="quoted-content">${fullQuotedContent}</div>
                    </div>
                `;
    }






    // 显示前先把 {{user}}/{{char}} 换成当前人设名/角色名，存档原文不动。
    let rawContent = typeof msg.content === 'string'
      ? window.RemarkNames.expandMacros(chat, msg.content) : msg.content;
    // 世界书自带思维链注释不显示（含旧消息开头被吃掉只剩尾巴+--> 的）；
    // 整页卡模板里可能有脚本字符串，不在这里动，交给隔离 iframe 原样跑。
    if (!isUser && typeof rawContent === 'string'
      && typeof window.stripHiddenThoughtText === 'function'
      && !window.RenderingRuleRuntime?.needsExecutableFrame?.(rawContent)) {
      rawContent = window.stripHiddenThoughtText(rawContent);
    }
    const ruleConfig = chatMessageRuleConfig(chat, msg, !chat.rrPhone && msg.type === 'offline_text' ? 'offline' : 'chat');
    const ruleMeta = {
      messageId: msg.id ?? msg.timestamp, timestamp: msg.timestamp,
      role: msg.role, type: msg.type, field: 'content', isGroup: !!chat.isGroup, depth: messageDepth,
      chatName: chat.name || '', originalName: chat.originalName || chat.name || '',
      ...window.RuleViews?.meta(ruleConfig)
    };

    if (msg.type === 'file_message' && window.ChatFiles) {
      bubble.classList.add('is-card-like', 'is-file-message');
      contentHtml = '';
    } else if (msg.type === 'mcp_activity' && window.mcpManager && typeof window.mcpManager.renderMessageCard === 'function') {
      bubble.classList.add('is-card-like', 'is-mcp-activity');
      contentHtml = window.mcpManager.renderMessageCard(msg);
    } else if (msg.type === 'ai_video' && window.VideoGeneration) {
      bubble.classList.add('is-card-like', 'is-generated-video');
      contentHtml = window.VideoGeneration.card(msg.videoJob);
    } else if (msg.type === 'video_message' && window.ChatVideo) {
      bubble.classList.add('is-card-like', 'is-video-message');
      contentHtml = window.ChatVideo.renderCard(msg);
    } else if (msg.recoveredGroupText) {
      contentHtml = escapeHTML(String(rawContent)).replace(/\n/g, '<br>');
    } else if (typeof rawContent === 'string' && rawContent.trim().startsWith('<') && rawContent.trim().endsWith('>')) {
      // 整条是 <STATUS>…</STATUS> 这类标签块时必须先跑卡的正则：
      // 以前直接净化会把标签剥掉只剩纯文字，状态栏正则永远匹配不到。
      const ruled = !isUser ? await applyRenderingRulesDetailed(rawContent, chat.id, ruleMeta) : null;
      if (ruled?.excluded) wrapper.hidden = true;
      const directWhole = !isUser && !(ruled?.isHtml && ruled.content !== rawContent)
        ? await tryDirectTavernRules(rawContent, chat.id, ruleMeta) : null;
      if (directWhole) {
        contentHtml = directWhole.content;
      } else if (ruled?.isHtml && ruled.content !== rawContent) {
        contentHtml = ruled.content;
      } else if (ruled && ruled.content !== rawContent) {
        const richBase = value => typeof window.renderSafeRichText === 'function'
          ? window.renderSafeRichText(value) : escapeHTML(value).replace(/\n/g, '<br>');
        // 规则把标签剥掉只剩纯文字串时，重组 <STATUS> 再跑一遍卡规则。
        const rebuiltStatus = !isUser
          ? await tryRebuiltStatusRules(ruled.content, chat.id, ruleMeta) : null;
        contentHtml = rebuiltStatus
          ? (rebuiltStatus.prefix ? richBase(rebuiltStatus.prefix) : '') + rebuiltStatus.html
            + (rebuiltStatus.suffix ? richBase(rebuiltStatus.suffix) : '')
          : renderPlainStatusCard(ruled.content, richBase) ?? richBase(ruled.content);
      } else {
        // 规则没产出（全角冒号/小写标签等匹配不到）时先重组规范块再跑一遍卡规则，
        // 还不行才落混合渲染的粉色兜底，别直接把卡自带样式盖掉。
        const rebuiltStatus = !isUser
          ? await tryRebuiltStatusRules(rawContent, chat.id, ruleMeta) : null;
        if (rebuiltStatus?.excluded) wrapper.hidden = true;
        contentHtml = rebuiltStatus
          ? rebuiltStatus.html
          : (hasCardHtml(rawContent) ? renderMixedCardHtml(rawContent) : null)
            ?? window.RenderingRuleRuntime?.sanitizeCardHtml(rawContent) ?? escapeHTML(rawContent);
      }
      bubble.classList.add('is-raw-html', 'is-card-like');
    } else if (msg.type === 'offline_text' || msg.type === 'share_link' || msg.type === 'share_card' || msg.type === 'location_share' || msg.type === 'ai_image' || msg.type === 'user_photo' || msg.type === 'voice_message' || msg.type === 'user_file' || msg.type === 'transfer' || msg.type === 'waimai_request' || msg.type === 'waimai_order' || msg.type === 'red_packet' || msg.type === 'poll' || msg.type === 'gift' || msg.type === 'realimag' || msg.type === 'naiimag' || msg.type === 'googleimag' || msg.type === 'openaiimag' || msg.type === 'modelscopeimag' || msg.type === 'kinship_request' || msg.type === 'forwarded_email' || msg.type === 'reddit_share' || msg.type === 'playlist_share' || msg.type === 'couple_invite' || msg.type === 'couple_invite_response') {

      if (msg.type === 'offline_text') {

        const originalText = rawContent || window.RemarkNames.expandMacros(chat,
          `${msg.dialogue || ''} ${msg.description || ''}`.trim());
        const renderedOfflineText = await applyRenderingRulesDetailed(originalText, chat.id, ruleMeta);
        const combinedText = renderedOfflineText.content;
        if (renderedOfflineText.excluded) wrapper.hidden = true;

        const useContinuousLayout = chat && chat.settings && chat.settings.offlineContinuousLayout;

        // 线下文本里带状态段时同样先重组跑卡规则，别只剩纯文字/粉卡。
        const rebuiltOfflineStatus = !isUser && !(renderedOfflineText.isHtml && combinedText !== originalText)
          ? await tryRebuiltStatusRules(combinedText, chat.id, ruleMeta) : null;
        if (rebuiltOfflineStatus?.excluded) wrapper.hidden = true;

        const directOffline = !isUser && !(renderedOfflineText.isHtml && combinedText !== originalText)
          ? await tryDirectTavernRules(originalText, chat.id, ruleMeta) : null;
        if (directOffline) {
          contentHtml = directOffline.content;
          bubble.classList.add('is-card-like');
        } else if (renderedOfflineText.isHtml && !renderedOfflineText.inlineOnly && combinedText !== originalText) {
          contentHtml = combinedText;
          if (!renderedOfflineText.inlineOnly) bubble.classList.add('is-card-like');
        } else if (rebuiltOfflineStatus) {
          const richBase = value => typeof window.renderSafeRichText === 'function'
            ? window.renderSafeRichText(value) : parseMarkdown(value).replace(/\n/g, '<br>');
          contentHtml = (rebuiltOfflineStatus.prefix ? richBase(rebuiltOfflineStatus.prefix) : '')
            + rebuiltOfflineStatus.html
            + (rebuiltOfflineStatus.suffix ? richBase(rebuiltOfflineStatus.suffix) : '');
          bubble.classList.add('is-card-like');
        } else if (!isUser && window.RenderingRuleRuntime?.needsExecutableFrame?.(combinedText)) {
          // 线下正文里直接带任意卡模板（无正则命中）也通用隔离渲染，不转义成文字。
          contentHtml = window.RenderingRuleRuntime.sanitizeCardHtml(combinedText);
          bubble.classList.add('is-card-like');
        } else if (!isUser && renderPlainStatusCard(combinedText, value => typeof window.renderSafeRichText === 'function'
            ? window.renderSafeRichText(value) : parseMarkdown(value).replace(/\n/g, '<br>'))) {
          // 括号状态段（[时间: …|当前想法: …]）卡规则没命中时也结构化成
          // 状态卡，别把原始括号文字整段甩出来（线下不渲染就是这个）。
          contentHtml = renderPlainStatusCard(combinedText, value => typeof window.renderSafeRichText === 'function'
            ? window.renderSafeRichText(value) : parseMarkdown(value).replace(/\n/g, '<br>'));
          bubble.classList.add('is-card-like');
        } else if (useContinuousLayout) {
          // 连续排版模式：整体渲染，对话部分只加样式不拆段
          const dialogueRegex = /(「.*?」|".*?")/gs;
          let lastIndex = 0;
          let htmlParts = [];
          let match;
          while ((match = dialogueRegex.exec(combinedText)) !== null) {
            // 对话前的描写部分
            if (match.index > lastIndex) {
              const desc = combinedText.slice(lastIndex, match.index);
              if (desc.trim()) {
                htmlParts.push(parseMarkdown(desc).replace(/\n/g, '<br>'));
              }
            }
            // 对话部分
            htmlParts.push('<span class="offline-dialogue">' + parseMarkdown(match[0]) + '</span>');
            lastIndex = dialogueRegex.lastIndex;
          }
          // 剩余的描写部分
          if (lastIndex < combinedText.length) {
            const remaining = combinedText.slice(lastIndex);
            if (remaining.trim()) {
              htmlParts.push(parseMarkdown(remaining).replace(/\n/g, '<br>'));
            }
          }
          contentHtml = '<div class="offline-continuous">' + htmlParts.join('') + '</div>';
        } else {
          // 原有逻辑：对话和描写分块显示
          const regex = /(「.*?」|".*?")/g;
          const parts = combinedText.split(regex).filter(part => part);

          contentHtml = parts.map(part => {
            if (part.startsWith('「') || part.startsWith('"')) {
              return '<span class="offline-dialogue">' + parseMarkdown(part) + '</span>';
            } else {
              return '<span class="offline-description">' + parseMarkdown(part.trim()).replace(/\n/g, '<br>') + '</span>';
            }
          }).join('');
        }
      } else if (msg.type === 'share_link') {
        bubble.classList.add('is-link-share', 'is-card-like');
        contentHtml = `<div class="link-share-card" data-timestamp="${msg.timestamp}"><div class="title">${msg.title || '无标题'}</div><div class="description">${msg.description || '点击查看详情...'}</div><div class="footer"><svg class="footer-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg><span>${msg.source_name || '链接分享'}</span></div></div>`;
      } else if (msg.type === 'forwarded_email') {
        bubble.classList.add('is-card-like'); // 去除气泡默认背景
        const data = msg.emailData || {};

        // 将完整数据存入 dataset，以便点击时读取
        const fullDataJson = encodeURIComponent(JSON.stringify(data));

        contentHtml = `
            <div class="email-share-card" data-email-json="${fullDataJson}">
                <div class="email-card-top">
                    <div class="email-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>
                    </div>
                    <div class="email-card-header-text">
                        <div class="email-card-subject">${escapeHTML(data.subject)}</div>
                        <div class="email-card-sender">${escapeHTML(data.sender)}</div>
                    </div>
                </div>
                <div class="email-card-preview">${escapeHTML(data.preview)}...</div>
                <div class="email-card-footer">
                    <span>Mail 邮件快照</span>
                    <span>查看详情 ›</span>
                </div>
            </div>
        `;
      } else if (msg.type === 'reddit_share') {
        bubble.classList.add('is-card-like', 'is-reddit-card'); // 确保添加这些类名
        const data = msg.redditData;

        // 处理分数的显示 (12.5k)
        const scoreDisplay = data.score > 1000 ? (data.score / 1000).toFixed(1) + 'k' : data.score;

        contentHtml = `
    <div class="reddit-share-card">
        <div class="reddit-card-header">
                    <img src="https://www.redditinc.com/assets/images/site/reddit-logo.png" class="reddit-card-logo">
                    <span class="reddit-card-sub">${data.subreddit}</span>
                    <span class="reddit-card-user">• u/${data.author}</span>
                </div>
                <div class="reddit-card-body">
                    <div class="reddit-card-title">${escapeHTML(data.title)}</div>
                    ${data.image ? `<img src="${data.image}" class="reddit-card-img" loading="lazy">` : ''}
                    ${data.selftext ? `<div style="font-size:12px;color:#555;max-height:60px;overflow:hidden;">${escapeHTML(data.selftext)}</div>` : ''}
                </div>
                <div class="reddit-card-footer">
                    <span>⬆ ${scoreDisplay} 赞</span>
                    <span>💬 ${data.num_comments} 评论</span>
                </div>
            </div>
        `;
      } else if (msg.type === 'share_card') {
        bubble.classList.add('is-link-share', 'is-card-like');
        contentHtml = `<div class="link-share-card" style="cursor: pointer;" data-timestamp="${msg.timestamp}"><div class="title">${msg.payload.title}</div><div class="description">共 ${msg.payload.sharedHistory.length} 条消息</div><div class="footer"><svg class="footer-icon" ...>...</svg><span>聊天记录</span></div></div>`;
      } else if (msg.type === 'location_share') {
        bubble.classList.add('is-location-share', 'is-card-like');
        let finalImageUrl;


        if (msg.imageUrl) {
          finalImageUrl = msg.imageUrl;
        } else if (state.globalSettings.enableAiDrawing && msg.image_prompt) {
          finalImageUrl = getPollinationsImageUrl(msg.image_prompt);
        } else {
          finalImageUrl = 'https://s3plus.meituan.net/opapisdk/op_ticket_885190757_1756262526935_qdqqd_4uque3.jpeg';
        }

        const mapAreaStyle = `style="background-image: url('${finalImageUrl}');"`;
        contentHtml = `<div class="location-share-card"><div class="card-text-area"><div class="card-text-primary">${rawContent}</div><div class="card-text-secondary">位置分享</div></div><div class="card-map-area" ${mapAreaStyle}><div class="card-pin-icon"><svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M12 11.5C11.1716 11.5 10.5 10.8284 10.5 10C10.5 9.17157 11.1716 8.5 12 8.5C12.8284 8.5 13.5 9.17157 13.5 10C13.5 10.8284 12.8284 11.5 12 11.5Z"></path><path d="M12 2C7.92134 2 4.5 5.42134 4.5 9.5C4.5 14.5312 11.2188 21.4375 11.5938 21.8125C11.7954 22.014 12.2046 22.014 12.4062 21.8125C12.7812 21.4375 19.5 14.5312 19.5 9.5C19.5 5.42134 16.0787 2 12 2ZM12 12.5C10.6193 12.5 9.5 11.3807 9.5 10C9.5 8.61929 10.6193 7.5 12 7.5C13.3807 7.5 14.5 8.61929 14.5 10C14.5 11.3807 13.3807 12.5 12 12.5Z"></path></svg></div></div></div>`;
      } else if (msg.type === 'user_photo' || msg.type === 'ai_image') {
        bubble.classList.add('is-ai-image', 'is-card-like');
        const altText = msg.type === 'user_photo' ? "用户描述的照片" : "AI生成的图片";


        const imageUrl = state.globalSettings.enableAiDrawing && msg.image_prompt ?
          getPollinationsImageUrl(msg.image_prompt) :
          'https://i.postimg.cc/KYr2qRCK/1.jpg';


        contentHtml = `<img src="${imageUrl}" class="ai-generated-image" loading="lazy" decoding="async" alt="${altText}" data-description="${rawContent}">`;
      } else if (msg.type === 'user_file') {
        bubble.classList.add('is-user-file', 'is-card-like');
        const fileBytes = msg.fileSize || 0;
        const fileSizeText = fileBytes < 1024 ? fileBytes + ' B' : (fileBytes < 1024 * 1024 ? (fileBytes / 1024).toFixed(1) + ' KB' : (fileBytes / (1024 * 1024)).toFixed(2) + ' MB');
        const snippetText = String(msg.fileText || '').replace(/\s+/g, ' ').trim().substring(0, 120);
        contentHtml = `<div class="user-file-card"><div class="user-file-icon"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg></div><div class="user-file-info"><div class="user-file-name">${escapeHTML(msg.fileName || msg.content || '未命名文件')}</div><div class="user-file-meta">${fileSizeText}${msg.fileTruncated ? ' · 内容已截断' : ''}</div>${snippetText ? `<div class="user-file-snippet">${escapeHTML(snippetText)}…</div>` : ''}</div></div>`;
      } else if (msg.type === 'naiimag') {

        bubble.classList.add('is-realimag', 'is-card-like');
        contentHtml = `
                        <div class="nai-image-wrapper">
                            <img src="${escapeHTML(msg.imageUrl || '')}" class="realimag-image" alt="NovelAI图片分享" loading="lazy" onerror="this.src='https://i.postimg.cc/KYr2qRCK/1.jpg'; this.alt='图片加载失败';" title="${escapeHTML(msg.fullPrompt || msg.prompt || 'NovelAI生成')}">
                            
                            <div class="bubble-image-controls"> 
                                <button class="nai-save-local-btn" title="下载图片">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                                <polyline points="7 10 12 15 17 10"></polyline>
                                <line x1="12" y1="15" x2="12" y2="3"></line>
                            </svg>
                        </button>
                                <button class="nai-upload-imgbb-btn" title="上传图床" style="display: none;">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <polyline points="17 8 12 3 7 8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
                                        <line x1="12" y1="3" x2="12" y2="15" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></line>
                                    </svg>
                                </button>
                                <button class="nai-regenerate-btn" title="重新生成">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                    </svg>
                                </button>
                                
                                
                            </div>
                        </div>
                    `;
      } else if (msg.type === 'googleimag') {
        bubble.classList.add('is-realimag', 'is-card-like');
        contentHtml = `
                        <div class="nai-image-wrapper">
                            <img src="${escapeHTML(msg.imageUrl || '')}" class="realimag-image" alt="Google Imagen图片分享" loading="lazy" onerror="this.src='https://i.postimg.cc/KYr2qRCK/1.jpg'; this.alt='图片加载失败';" title="${escapeHTML(msg.fullPrompt || msg.prompt || 'Google Imagen生成')}">
                            
                            <div class="bubble-image-controls"> 
                                <button class="nai-save-local-btn" title="下载图片">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                                <polyline points="7 10 12 15 17 10"></polyline>
                                <line x1="12" y1="15" x2="12" y2="3"></line>
                            </svg>
                        </button>
                                <button class="nai-upload-imgbb-btn" title="上传图床" style="display: none;">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <polyline points="17 8 12 3 7 8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
                                        <line x1="12" y1="3" x2="12" y2="15" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></line>
                                    </svg>
                                </button>
                                <button class="nai-regenerate-btn" title="重新生成">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                    </svg>
                                </button>
                            </div>
                        </div>
                    `;
      } else if (msg.type === 'openaiimag') {
        bubble.classList.add('is-realimag', 'is-card-like');
        contentHtml = `
                        <div class="nai-image-wrapper">
                            <img src="${escapeHTML(msg.imageUrl || '')}" class="realimag-image" alt="GPT 图片分享" loading="lazy" onerror="this.src='https://i.postimg.cc/KYr2qRCK/1.jpg'; this.alt='图片加载失败';" title="${escapeHTML(msg.fullPrompt || msg.prompt || 'GPT 图片生成')}">
                            <div class="bubble-image-controls">
                                <button class="nai-save-local-btn" title="下载图片">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                                        <polyline points="7 10 12 15 17 10"></polyline>
                                        <line x1="12" y1="15" x2="12" y2="3"></line>
                                    </svg>
                                </button>
                                <button class="nai-upload-imgbb-btn" title="上传图床" style="display:none;">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <polyline points="17 8 12 3 7 8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
                                        <line x1="12" y1="3" x2="12" y2="15" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></line>
                                    </svg>
                                </button>
                                <button class="nai-regenerate-btn" title="重新生成">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                    </svg>
                                </button>
                            </div>
                        </div>
                    `;
      } else if (msg.type === 'modelscopeimag') {
        bubble.classList.add('is-realimag', 'is-card-like');
        contentHtml = `
                        <div class="nai-image-wrapper">
                            <img src="${escapeHTML(msg.imageUrl || '')}" class="realimag-image" alt="魔搭生图图片分享" loading="lazy" onerror="this.src='https://i.postimg.cc/KYr2qRCK/1.jpg'; this.alt='图片加载失败';" title="${escapeHTML(msg.fullPrompt || msg.prompt || '魔搭生图生成')}">
                            <div class="bubble-image-controls">
                                <button class="nai-save-local-btn" title="下载图片">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <polyline points="7 10 12 15 17 10"></polyline>
                                        <line x1="12" y1="15" x2="12" y2="3"></line>
                                    </svg>
                                </button>
                                <button class="nai-upload-imgbb-btn" title="上传图床" style="display:none;">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <polyline points="17 8 12 3 7 8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
                                        <line x1="12" y1="3" x2="12" y2="15" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></line>
                                    </svg>
                                </button>
                                <button class="nai-regenerate-btn" title="重新生成">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                        <path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                        <path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                                    </svg>
                                </button>
                            </div>
                        </div>
                    `;
      } else if (msg.type === 'voice_message') {
        bubble.classList.add('is-voice-message', 'is-card-like');

        // 【双语模式语音处理】如果启用了双语模式且是AI消息
        let voiceContent = rawContent;
        let voicePlayContent = voiceContent;  // 用于播放的内容
        
        if (!isUser && chat.settings.enableBilingualMode) {
          // 预处理：清理和规范化
          voiceContent = voiceContent
            .replace(/[\u200B-\u200D\uFEFF]/g, '')  // 清理零宽字符
            .replace(/【/g, '〖').replace(/】/g, '〗');  // 统一符号
          
          // 默认保持旧行为；用户也可以选择朗读译文或依次朗读两者。
          voicePlayContent = window.languagePolicy
            ? window.languagePolicy.getTtsText(voiceContent, chat)
            : voiceContent.replace(/[〖【][^〗】]*[〗】]/g, '');
        }

        // 优先使用真实音频时长，否则根据文字内容估算
        let duration;
        if (msg.audioDuration) {
          duration = msg.audioDuration;
        } else {
          duration = Math.max(1, Math.round((voicePlayContent || '').length / 5));
        }
        const durationFormatted = `0:${String(duration).padStart(2, '0')}''`;
        const waveformHTML = '<div></div><div></div><div></div><div></div><div></div>';

        if (isUser) {
          // 用户的语音消息
          const audioDataAttr = msg.audioData ? `data-audio="${encodeURIComponent(msg.audioData)}"` : '';
          const audioMimeAttr = msg.audioMimeType ? `data-audio-mime="${msg.audioMimeType}"` : '';

          contentHtml = `
            <div class="voice-message-body" data-text="${encodeURIComponent(rawContent)}" ${audioDataAttr} ${audioMimeAttr}>
                <div class="voice-waveform">${waveformHTML}</div>
                <span class="voice-duration">${durationFormatted}</span>
            </div>
            <div class="voice-transcript"></div>
        `;
        } else {
          // AI的语音消息（通常使用TTS）
          const canPlayTTS = !chat.isGroup && chat.settings.enableTts !== false;
          const voiceId = window.ttsProvider.provider(chat) !== 'minimax'
            ? window.ttsProvider.voiceId(chat) : chat.settings.minimaxVoiceId || 'female-shaonv-jingpin';
          const voiceIdAttribute = canPlayTTS ? `data-tts-provider="${window.ttsProvider.provider(chat)}" data-voice-id="${String(voiceId).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char])}"` : '';
          
          // 【双语模式】保存原始内容和播放内容
          const originalContentAttr = chat.settings.enableBilingualMode ? 
            `data-original-content="${encodeURIComponent(voiceContent)}" data-showing-translation="false"` : '';

          contentHtml = `
            <div class="voice-message-body" 
                 data-text="${encodeURIComponent(voicePlayContent)}" 
                 ${voiceIdAttribute}
                 ${originalContentAttr}>
                <div class="voice-waveform">${waveformHTML}</div>
                <div class="loading-spinner"></div>
                <span class="voice-duration">${durationFormatted}</span>
            </div>
            <div class="voice-transcript"></div>
        `;
        }
      } else if (msg.type === 'transfer') {
        bubble.classList.add('is-transfer', 'is-card-like');
        let titleText, noteText;
        const myNickname = chat.isGroup ? (chat.settings.myNickname || '我') : '我';
        const { sender, recipient } = window.getChatTransferParties(chat, msg);
        if (isUser) {
          if (msg.isRefund) {
            titleText = recipient ? `退款给 ${recipient}` : '退款';
            noteText = window.formatTransferResult(sender, recipient, 'refunded');
          } else if (msg.isReceived) {
            titleText = `已收款`;
            noteText = window.formatTransferResult(sender, recipient, 'accepted');
          } else {
            titleText = recipient ? `转账给 ${recipient}` : '转账';
            if (msg.status === 'accepted' || msg.status === 'declined') {
              noteText = window.formatTransferResult(recipient === '群聊' ? '' : recipient, sender, msg.status);
            }
            else noteText = msg.note || '待处理';
          }
        } else {
          if (msg.isReceived) {
            titleText = `已收款`;
            noteText = window.formatTransferResult(sender, recipient, 'accepted');
          }
          // ★★★ 新增结束 ★★★
          else if (msg.isRefund) {
            titleText = sender ? `退款来自 ${sender}` : '退款';
            noteText = window.formatTransferResult(sender, recipient, 'refunded');
          } else if (msg.receiverName === myNickname) {
            titleText = recipient ? `转账给 ${recipient}` : '转账';
            if (msg.status === 'accepted' || msg.status === 'declined') noteText = window.formatTransferResult(recipient, sender, msg.status);
            else {
              bubble.style.cursor = 'pointer';
              bubble.dataset.status = 'pending';
              noteText = msg.note || '点击处理';
            }
          } else {
            titleText = sender && recipient ? `转账：${sender} → ${recipient}` : '转账';
            noteText = msg.note || '群聊内转账';
          }
        }
        const heartIcon = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" style="vertical-align: middle;"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"></path></svg>`;

        // 根据发送方决定货币显示
        let currencySymbol = '¥'; // 默认人民币
        if (!isUser) {
          // 角色发送的转账，显示角色的货币
          const currency = getCurrencyForChat(chat);
          currencySymbol = currency.symbol;
        }
        // 用户发送的转账始终显示人民币

        contentHtml = `<div class="transfer-card"><div class="transfer-title">${heartIcon} ${escapeHTML(titleText)}</div><div class="transfer-amount">${currencySymbol} ${Number(msg.amount).toFixed(2)}</div><div class="transfer-note">${escapeHTML(noteText)}</div></div>`;
      } else if (msg.type === 'waimai_request') {
        bubble.classList.add('is-waimai-request', 'is-card-like');
        if (msg.status === 'paid' || msg.status === 'rejected') bubble.classList.add(`status-${msg.status}`);
        const sender = isUser ? window.RemarkNames.participantNames(chat).user
          : window.RemarkNames.eventName(chat, msg.senderName, msg.senderId);
        const requestTitle = sender ? `${sender}的代付请求` : '代付请求';
        let actionButtonsHtml = '';
        if (msg.status === 'pending' && !isUser) {
          actionButtonsHtml = `<div class="waimai-user-actions"><button class="waimai-decline-btn" data-choice="rejected">残忍拒绝</button><button class="waimai-pay-btn" data-choice="paid">为Ta买单</button></div>`;
        }
        contentHtml = `<div class="waimai-card"><div class="waimai-header"><img src="https://files.catbox.moe/mq179k.png" class="icon" alt="Meituan Icon"><div class="title-group"><span class="brand">美团外卖</span><span class="separator">|</span><span>外卖美食</span></div></div><div class="waimai-catchphrase">Hi，你和我的距离只差一顿外卖～</div><div class="waimai-main"><div class="request-title">${escapeHTML(requestTitle)}</div><div class="payment-box"><div class="payment-label">需付款</div><div class="amount">¥${Number(msg.amount).toFixed(2)}</div><div class="countdown-label">剩余支付时间<div class="countdown-timer" id="waimai-timer-${msg.timestamp}"></div></div></div><button class="waimai-details-btn">查看详情</button></div>${actionButtonsHtml}</div>`;
        setTimeout(() => {
          if (msg.status === 'pending') {
            const timerElement = document.getElementById(`waimai-timer-${msg.timestamp}`);
            if (timerElement) {
              const timerId = startWaimaiCountdown(timerElement, msg.countdownEndTime);

              waimaiTimers[msg.timestamp] = timerId;
            }
          }
        }, 0);
      } else if (msg.type === 'waimai_order') {
        bubble.classList.add('is-waimai-request', 'is-card-like');
        const { user, character } = window.RemarkNames.participantNames(chat);
        const sender = isUser ? user : window.RemarkNames.eventName(chat, msg.senderName, msg.senderId);
        const recipient = chat.isGroup ? window.RemarkNames.eventName(chat, msg.recipientName, msg.recipientId)
          : (isUser ? character : user);
        const orderTitle = `${sender}${recipient ? `为${recipient}` : ''}已下单`;
        const greeting = typeof msg.greeting === 'string' ? msg.greeting.trim() : '';

        contentHtml = `
        <div class="waimai-card">
            <div class="waimai-header">
                <img src="https://files.catbox.moe/mq179k.png" class="icon" alt="Meituan Icon">
                <div class="title-group"><span class="brand">美团外卖</span><span class="separator">|</span><span>外卖美食</span></div>
            </div>
            <div class="waimai-main">
                <div class="request-title" style="margin-bottom: 12px;">${escapeHTML(orderTitle)}</div>
                <div class="payment-box">
                    <div class="payment-label" style="font-size: 18px; font-weight: 600;">${msg.productInfo}</div>
                    <div class="amount" style="margin-top: 8px;">¥${Number(msg.amount).toFixed(2)}</div>
                    ${greeting ? `<div class="waimai-greeting">${escapeHTML(greeting)}</div>` : ''}
                </div>
                <button class="waimai-details-btn">查看订单详情</button>
            </div>
        </div>
    `;
      } else if (msg.type === 'red_packet') {
        bubble.classList.add('is-red-packet', 'is-card-like');
        const myOriginalName = state.qzoneSettings.nickname || '{{user}}';
        const isFinished = msg.isFullyClaimed;
        const hasClaimed = msg.claimedBy && msg.claimedBy[myOriginalName];
        let cardClass = '',
          claimedInfoHtml = '',
          typeText = '拼手气红包';
        if (isFinished) {
          cardClass = 'opened';
        }
        if (msg.packetType === 'direct') {
          const receiverDisplayName = getDisplayNameInGroup(chat, msg.receiverName);
          typeText = `专属红包: 给 ${receiverDisplayName}`;
          if (Object.keys(msg.claimedBy || {}).length > 0) cardClass = 'opened';
        }
        if (hasClaimed) {
          const myClaimedAmount = msg.claimedBy[myOriginalName] || 0;
          claimedInfoHtml = `<div class="rp-claimed-info">你领取了红包，金额 ${myClaimedAmount.toFixed(2)} 元</div>`;
        } else if (isFinished) {
          claimedInfoHtml = `<div class="rp-claimed-info">红包已被领完</div>`;
        } else if (msg.packetType === 'direct' && Object.keys(msg.claimedBy || {}).length > 0) {
          const receiverDisplayName = getDisplayNameInGroup(chat, msg.receiverName);
          claimedInfoHtml = `<div class="rp-claimed-info">已被 ${receiverDisplayName} 领取</div>`;
        }
        contentHtml = `<div class="red-packet-card ${cardClass}"><div class="rp-header"><img src="https://files.catbox.moe/lo9xhc.png" class="rp-icon"><span class="rp-greeting">${msg.greeting || '恭喜发财，大吉大利！'}</span></div><div class="rp-type">${typeText}</div>${claimedInfoHtml}</div>`;
      } else if (msg.type === 'poll') {
        bubble.classList.add('is-poll', 'is-card-like');
        const pollQuestionText = msg.question || rawContent || '(无标题投票)';
        let totalVotes = 0;
        const voteCounts = {};
        for (const option in msg.votes) {
          const count = msg.votes[option].length;
          voteCounts[option] = count;
          totalVotes += count;
        }
        const myOriginalName = state.qzoneSettings.nickname || '{{user}}';
        let myVote = null;
        for (const option in msg.votes) {
          if (msg.votes[option].includes(myOriginalName)) {
            myVote = option;
            break;
          }
        }
        let optionsHtml = '<div class="poll-options-list">';
        msg.options.forEach(optionText => {
          const count = voteCounts[optionText] || 0;
          const percentage = totalVotes > 0 ? (count / totalVotes) * 100 : 0;
          const isVotedByMe = myVote === optionText;
          optionsHtml += `<div class="poll-option-item ${isVotedByMe ? 'voted' : ''}" data-option="${optionText}"><div class="poll-option-bar" style="width: ${percentage}%;"></div><div class="poll-option-content"><span class="poll-option-text">${optionText}</span><span class="poll-option-votes">${count} 票</span></div></div>`;
        });
        optionsHtml += '</div>';
        let footerHtml = msg.isClosed ? `<div class="poll-footer"><span class="poll-total-votes">共 ${totalVotes} 人投票</span><button class="poll-action-btn">查看结果</button></div>` : `<div class="poll-footer"><span class="poll-total-votes">共 ${totalVotes} 人投票</span><button class="poll-action-btn">结束投票</button></div>`;
        contentHtml = `<div class="poll-card ${msg.isClosed ? 'closed' : ''}" data-poll-timestamp="${msg.timestamp}"><div class="poll-question">${pollQuestionText}</div>${optionsHtml}${footerHtml}</div>`;
      } else if (msg.type === 'gift') {
        bubble.classList.add('is-gift', 'is-card-like');
        let headerText;
        const myNicknameForGift = chat.settings.myNickname || '我';
        if (chat.isGroup) {
          if (msg.recipients && msg.recipients.length > 0) {
            const recipientDisplayNames = msg.recipients.map(originalName => getDisplayNameInGroup(chat, originalName));
            if (recipientDisplayNames.length === 1) {
              headerText = `送给 ${recipientDisplayNames[0]} 的礼物`;
            } else {
              headerText = `送给 ${recipientDisplayNames.slice(0, 2).join('、')}等人的礼物`;
            }
          } else {
            headerText = `送给大家的礼物`;
          }
        } else {
          if (isUser) {
            headerText = `送给 ${chat.name} 的礼物`;
          } else {
            const recipientDisplayName = chat.settings.myNickname || '你';
            headerText = `送给 ${recipientDisplayName} 的礼物`;
          }
        }
        const previewItems = msg.items.slice(0, 3);
        let previewHtml = '';
        previewItems.forEach(item => {
          previewHtml += `<div class="gift-preview-item"><img src="${item.imageUrl}" class="gift-preview-img"><span class="gift-preview-name">${item.name}</span><span class="gift-preview-quantity">x${item.quantity}</span></div>`;
        });
        let moreItemsText = '';
        if (msg.items.length > 3) {
          moreItemsText = ` 等${msg.items.length}件商品`;
        }
        contentHtml = `<div class="gift-card"><div class="gift-header"><svg class="gift-header-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M20 6h-2.18a4 4 0 0 0-7.64 0H8a4 4 0 0 0-4 4v2h20V10a4 4 0 0 0-4-4zM8 4a2 2 0 1 1-2 2a2 2 0 0 1 2-2zm12 0a2 2 0 1 1-2 2a2 2 0 0 1 2-2zM4 14v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6H4z"></path></svg><span class="gift-header-text">${headerText}</span></div><div class="gift-items-preview">${previewHtml}</div><div class="gift-footer">共${msg.items.length}件商品${moreItemsText}，点击查看</div></div>`;
      } else if (msg.type === 'kinship_request') {
        bubble.classList.add('is-kinship-request', 'is-card-like');
        const { user, character } = window.RemarkNames.participantNames(chat);
        const provider = isUser ? user : character;
        const holder = isUser ? character : user;
        const subtitle = provider && holder ? `${provider}为${holder}开通亲属卡` : '亲属卡消费额度';

        let statusText = '';
        let statusKey = '';

        if (msg.status === 'pending') {
          statusText = holder ? `等待${holder}确认` : '待确认';
          statusKey = 'pending';
        } else if (msg.status === 'accepted') {
          statusText = '已开通';
          statusKey = 'accepted';
        } else {
          statusText = '已失效';
          statusKey = 'rejected';
        }

        contentHtml = `
            <div class="kinship-invite-card">
                <div class="kinship-invite-header">
                    <div class="kinship-title">亲属卡邀请</div>
                    <div class="kinship-subtitle">${escapeHTML(subtitle)}</div>
                </div>
                <div class="kinship-invite-body">
                    <div class="kinship-limit-label">每月消费额度</div>
                    <div class="kinship-limit-amount">¥${msg.limit}</div>
                </div>
                <div class="kinship-status" data-status="${statusKey}">
                    ${escapeHTML(statusText)}
                </div>
            </div>
        `;
      } else if (msg.type === 'playlist_share') {
        bubble.classList.add('is-playlist-share', 'is-card-like');
        const songsData = msg.songs || [];
        const songCount = songsData.length;
        const previewSongs = songsData.slice(0, 3);
        let songListHtml = previewSongs.map((s, i) => 
          `<div class="playlist-song-item"><span class="playlist-song-index">${i + 1}</span><div class="playlist-song-info"><span class="playlist-song-name">${s.name}</span><span class="playlist-song-artist">${s.artist}</span></div></div>`
        ).join('');
        if (songCount > 3) {
          songListHtml += `<div class="playlist-song-more">等共${songCount}首歌曲</div>`;
        }
        contentHtml = `
          <div class="playlist-share-card">
            <div class="playlist-share-header">
              <svg class="playlist-share-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
              <span class="playlist-share-title">${msg.playlistName || '歌单'}</span>
            </div>
            <div class="playlist-share-songs">${songListHtml}</div>
            <div class="playlist-share-footer">
              <span>歌单分享 · ${songCount}首</span>
            </div>
          </div>
        `;
      } else if (msg.type === 'couple_invite' || msg.type === 'couple_invite_response') {
        bubble.classList.add('is-couple-invite', 'is-card-like');
        const isResponse = msg.type === 'couple_invite_response';
        const { user, character } = window.RemarkNames.participantNames(chat);
        const sender = isUser ? user : character;
        const recipient = isUser ? character : user;
        const invitation = `${sender}${recipient ? `向${recipient}` : ''}发送了情侣空间邀请`;
        const decision = `${sender}${msg.decision === 'accept' ? '接受' : '拒绝'}了${recipient ? `${recipient}的` : ''}情侣空间邀请`;
        let statusText = '';
        let statusKey = '';
        if (isResponse) {
          if (msg.decision === 'accept') {
            statusText = '已接受邀请';
            statusKey = 'accepted';
          } else {
            statusText = '已拒绝邀请';
            statusKey = 'rejected';
          }
        } else {
          if (msg.status === 'pending') {
            statusText = recipient ? `等待${recipient}确认` : '待确认';
            statusKey = 'pending';
          } else if (msg.status === 'accepted') {
            statusText = '已开启情侣空间';
            statusKey = 'accepted';
          } else {
            statusText = '邀请已被拒绝';
            statusKey = 'rejected';
          }
        }
        const isPendingAiInvite = (!isResponse && msg.status === 'pending' && !isUser);
        const actionAttrs = isPendingAiInvite ? ` data-pending-invite="true" data-timestamp="${msg.timestamp}" style="cursor: pointer;"` : '';
        const tapHint = isPendingAiInvite ? '<div class="couple-invite-hint" style="font-size: 11px; color: var(--theme-color, #ff4d4f); text-align: center; margin-top: 8px; font-weight: 500;">点击处理邀请</div>' : '';

        contentHtml = `
          <div class="couple-invite-card" data-status="${statusKey}"${actionAttrs}>
            <div class="couple-invite-header">
              <div class="couple-invite-title">情侣空间邀请</div>
            </div>
            <div class="couple-invite-body">
              <div class="couple-invite-desc">${escapeHTML(isResponse ? decision : invitation)}</div>
            </div>
            <div class="couple-invite-status" data-status="${statusKey}">
              ${escapeHTML(statusText)}
            </div>
            ${tapHint}
          </div>
        `;
      }
    } else if (msg.type === 'synth_music') {
      bubble.classList.add('is-card-like', 'is-music-synth');

      // 获取乐器类型，默认为 piano
      const instrumentType = msg.instrument || 'piano';

      contentHtml = `
        <div class="synth-music-card">
            <div class="synth-icon">🎹</div>
            <div class="synth-info">
                <div class="synth-title">♪ ${msg.title}</div>
                <div class="synth-reason" style="font-size:11px; opacity:0.8;">
                    ${msg.reason} (${instrumentType})
                </div>
            </div>
            <button class="synth-play-btn">
                ▶
            </button>
        </div>
    `;
    } else if (msg.type === 'thought_chain_block') {
      // 根据全局设置决定是否在聊天界面直接显示
      if (state.globalSettings.showThoughtChainInChat === false) {
          return null; // 隐藏，直接返回 null
      }
      
      const wrapper = document.createElement('div');
      wrapper.className = 'message-wrapper thought-chain-wrapper'; // 使用新的专门居中排版
      wrapper.dataset.timestamp = msg.timestamp;

      const bubble = document.createElement('div');
      bubble.className = 'message-bubble is-thought-chain-block'; // 移除 system-bubble 以消除灰色背景
      bubble.dataset.timestamp = msg.timestamp;
      
      // 注意这里使用了较弱的颜色，去掉了系统消息原有的灰色背景等
      bubble.innerHTML = `
        <details class="thought-chain-details">
            <summary class="thought-chain-summary" title="点击展开/折叠思考过程">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -2px; opacity: 0.6;"><circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4"></path><path d="M12 8h.01"></path></svg>
                <span style="opacity: 0.6; font-size: 11px;">深度思考</span>
            </summary>
            <div class="thought-chain-content">
                ${parseMarkdown(processMentions(
                  typeof ThoughtChainManager !== 'undefined'
                    ? ThoughtChainManager.escapeHtml(String(rawContent))
                    : String(rawContent).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
                  chat
                )).replace(/\n/g, '<br>')}
            </div>
        </details>
      `;

      wrapper.appendChild(bubble);

      addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));
      wrapper.addEventListener('click', () => {
        if (isSelectionMode) toggleMessageSelection(msg.timestamp);
      });
      return wrapper;
    } else {
      const processedContent = String(rawContent);
      const renderedText = await applyRenderingRulesDetailed(processedContent, chat.id, ruleMeta);
      const processedByRule = renderedText.content;
      if (renderedText.excluded) wrapper.hidden = true;
      // 普通路径没产出 HTML 时直跑本角色酒馆规则（其他卡格式通用兜底）。
      const directTavern = !isUser && !(renderedText.isHtml && processedByRule !== processedContent)
        ? await tryDirectTavernRules(processedContent, chat.id, ruleMeta) : null;
      if (directTavern) {
        contentHtml = directTavern.content;
        bubble.classList.add('is-card-like');
      } else if (renderedText.isHtml && processedByRule !== processedContent) {
        contentHtml = processedByRule;
        if (!renderedText.inlineOnly) bubble.classList.add('is-card-like');
      } else {


        if (Array.isArray(msg.content) && msg.content[0]?.type === 'image_url') {
          const imageUrl = msg.content[0].image_url.url;

          contentHtml = `
      <div class="bubble-image-wrapper user-image-wrapper">
          <img src="${imageUrl}" class="chat-image" loading="lazy" decoding="async">
          <div class="bubble-image-controls user-controls">
              <button class="user-upload-imgbb-btn" title="上传图床" style="display: none;">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>
                      <polyline points="17 8 12 3 7 8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
                      <line x1="12" y1="3" x2="12" y2="15" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></line>
                  </svg>
              </button>
          </div>
      </div>
    `;
        } else if (STICKER_REGEX.test(processedByRule)) {
          bubble.classList.add('is-sticker', 'is-card-like');
          contentHtml = `<img src="${processedByRule}" alt="${msg.meaning || 'Sticker'}" class="sticker-image" loading="lazy" decoding="async">`;
        } else {
          let plainText = processMentions(processedByRule, chat);
          // 【主屏幕QQ undefined过滤】应用undefined过滤器（仅对非用户消息）
          if (!isUser && typeof qqUndefinedFilter !== 'undefined') {
            plainText = qqUndefinedFilter(plainText);
          }
          
          // 【双语模式处理】如果启用了双语模式且是AI消息
          if (!isUser && chat.settings.enableBilingualMode && msg.type !== 'voice_message') {
            // 预处理：清理和规范化
            let cleanedContent = plainText
              .replace(/[\u200B-\u200D\uFEFF]/g, '')  // 清理零宽字符
              .replace(/【/g, '〖').replace(/】/g, '〗');  // 统一符号
            
            // 保存原始内容（包含〖〗）
            bubble.dataset.originalContent = cleanedContent;
            bubble.dataset.showingTranslation = 'false';
            
            // 默认隐藏〖〗部分，只显示外语
            plainText = cleanedContent.replace(/[〖【][^〗】]*[〗】]/g, '');
          }
          
          const richBase = value => typeof window.renderSafeRichText === 'function'
            ? window.renderSafeRichText(value)
            : parseMarkdown(value).replace(/\n/g, '<br>');
          // 状态段跟在正文末尾时整条不是标签块、走不到上面的整条分支；
          // 而 <STATUS>…</STATUS> 本身会被 hasCardHtml 当自定义标签命中混合渲染，
          // 直接做成粉色兜底卡，卡规则（含放宽兜底）根本没机会跑——编辑器测试
          // 能匹配、正式聊天却一直粉卡就是这个顺序问题。所以带状态标签、或
          // 纯文字状态串时，先重组 <STATUS> 跑卡规则（如微博卡），没产出才混合渲染/粉卡。
          // 不能因正文带 HTML 卡（互动选项等）就跳过：状态段标签可能已被前面的
          // 规则剥掉只剩纯文字串，此时 hasCardHtml 为真、又没有 STATUS 标签，
          // 跳过重组就会落混合渲染粉卡。tryRebuiltStatusRules 内部先解析，
          // 没有 3 个以上状态键直接返回 null，普通消息不会误触发规则。
          const rebuiltStatus = !isUser
            ? await tryRebuiltStatusRules(plainText, chat.id, ruleMeta) : null;
          if (rebuiltStatus?.excluded) wrapper.hidden = true;
          const mixedCard = !isUser && !rebuiltStatus && hasCardHtml(plainText)
            ? renderMixedCardHtml(plainText) : null;
          if (mixedCard) bubble.classList.add('is-card-like');
          const statusCard = !isUser && !mixedCard && !rebuiltStatus
            ? renderPlainStatusCard(plainText, richBase) : null;
          if (rebuiltStatus || statusCard) bubble.classList.add('is-card-like');
          const richPart = value => !value ? ''
            : hasCardHtml(value) ? (renderMixedCardHtml(value) ?? richBase(value)) : richBase(value);
          contentHtml = mixedCard
            ?? (rebuiltStatus
              ? richPart(rebuiltStatus.prefix) + rebuiltStatus.html + richPart(rebuiltStatus.suffix)
              : null)
            ?? statusCard ?? richBase(plainText);
        }
      }
    }


    // 卡正则产出标题占位（*-slot）时用原文回填手记卡，数据不被占位吃掉。
    // 角色带酒馆助手脚本时脚本优先画原样，占位先留着给脚本，
    // 自拼卡只作脚本失败时的兜底（见下面 attach 的 fallback）。
    const hasTavernScripts = !isUser && window.TavernHelperRuntime?.hasScripts(chat);
    if (!hasTavernScripts && typeof contentHtml === 'string' && typeof rawContent === 'string') {
      contentHtml = fillNotebookSlot(contentHtml, rawContent);
    }
    if (hasTavernScripts && typeof contentHtml === 'string') {
      contentHtml = renderBracketStatusInHtml(contentHtml);
    }
    if (offlineTavernLayout) {
      const headerName = isUser
        ? (window.RemarkNames?.participantNames(chat).user || myNickname)
        : (msg.senderName || chat.name || chat.originalName || '角色');
      const floor = historyIndex >= 0 ? `#${historyIndex + 1} · ` : '';
      bubble.innerHTML = `
                ${offlineTavernContinuation ? '' : `<div class="offline-tavern-header">
                    ${avatarGroupHtml}
                    <div class="offline-tavern-head-text">
                        <div class="offline-tavern-name">${escapeHTML(headerName)}</div>
                        <div class="offline-tavern-meta">${escapeHTML(floor + timestampEl.textContent)}</div>
                    </div>
                </div>`}
                <div class="content">
                    ${quoteHtml}
                    ${contentHtml}
                </div>
            `;
    } else {
      bubble.innerHTML = `
                ${avatarGroupHtml}
                <div class="content">
                    ${quoteHtml}
                    ${contentHtml}
                </div>
            `;
    }
    if (hasTavernScripts) {
      try {
        window.TavernHelperRuntime.attach(bubble, chat, msg, rawContent,
          slotHtml => fillNotebookSlot(slotHtml, rawContent));
      } catch (e) { console.warn('[酒馆助手脚本] 挂载失败，回退兜底卡:', e); }
    }
    if (window.RuleViews && !chat.rrPhone && msg.quote?.content) {
      // 引用显示的仍是当时的快照，来源和生效选择则跟随原消息。
      const quoted = chat.history?.find(entry => entry.timestamp === msg.quote.timestamp);
      const config = chatMessageRuleConfig(chat, quoted || msg.quote, 'quote', String(msg.quote.content));
      if (!quoted) config.settings = true;
      const target = bubble.querySelector('.quoted-content');
      if (target) {
        target.addEventListener('click', event => {
          if (event.target.closest('summary, a, button')) event.stopPropagation();
        });
        window.RuleViews.attach(target, config);
      }
    }
    if (window.RuleViews && msg.recoveredGroupText) {
      const target = bubble.querySelector('.content');
      if (target) window.RuleViews.attach(target, ruleConfig);
    }
    if (msg.type === 'video_message' && window.ChatVideo) window.ChatVideo.bindCard(bubble, chat, msg);
    if (msg.type === 'file_message') window.ChatFiles?.card(bubble, msg);
    if (msg.type === 'synth_music') {
      const playButton = bubble.querySelector('.synth-play-btn');
      if (playButton) {
        playButton.addEventListener('click', () =>
          window.playSynthScore(playButton, msg.notes, msg.instrument || 'piano'));
      }
    }
    if ((msg.type === 'naiimag' || msg.type === 'googleimag' || msg.type === 'openaiimag' || msg.type === 'modelscopeimag') && msg.imageUrl && msg.imageUrl.startsWith('data:image')) {
      if (state.apiConfig.imgbbEnable && state.apiConfig.imgbbApiKey) {

        const uploadBtn = bubble.querySelector('.nai-upload-imgbb-btn');
        if (uploadBtn) {
          uploadBtn.style.display = 'flex';
        }
      }
    }
    if (msg.role === 'user' && Array.isArray(msg.content) && msg.content[0]?.type === 'image_url') {
      const imageUrl = msg.content[0].image_url.url;
      if (imageUrl && imageUrl.startsWith('data:image')) {
        if (state.apiConfig.imgbbEnable && state.apiConfig.imgbbApiKey) {
          const uploadBtn = bubble.querySelector('.user-upload-imgbb-btn');
          if (uploadBtn) {
            // uploadBtn.style.display = 'flex'; // 显示上传按钮
          }
        }
      }
    }
    
    // 创建消息内容行容器（包含bubble和timestamp）
    const contentRow = document.createElement('div');
    contentRow.className = 'message-content-row';
    contentRow.appendChild(bubble);
    contentRow.appendChild(timestampEl);
    if (chat.rrPhone && chat.rrSave && (!msg.type || ['text', 'offline_text', 'quote_reply'].includes(msg.type)) &&
        (msg.type === 'offline_text' || typeof msg.content === 'string') && !STICKER_REGEX.test(msg.content || '')) {
      window.RuleViews?.button(contentRow, ruleConfig);
    }
    
    wrapper.appendChild(contentRow);

    addLongPressListener(wrapper, () => showMessageActions(msg.timestamp));
    wrapper.addEventListener('click', () => {
      if (isSelectionMode) toggleMessageSelection(msg.timestamp);
    });

    if (!isUser) {
      const avatarGroupEl = wrapper.querySelector('.avatar-group');
      if (avatarGroupEl) {
        avatarGroupEl.style.cursor = 'pointer';
        if (!chat.isGroup) {
          avatarGroupEl.addEventListener('click', (e) => {
            e.stopPropagation();
            showCharacterProfileModal(chat.id);
          });
        } else {
          avatarGroupEl.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            handleUserPat(chat.id, msg.senderName);
          });
        }
      }
    } else {
      // USER头像点击事件 - 修改在线状态
      const avatarGroupEl = wrapper.querySelector('.avatar-group');
      if (avatarGroupEl) {
        avatarGroupEl.style.cursor = 'pointer';
        avatarGroupEl.addEventListener('click', (e) => {
          e.stopPropagation();
          showUserStatusModal(chat.id);
        });
      }
    }
    return wrapper;
  }


