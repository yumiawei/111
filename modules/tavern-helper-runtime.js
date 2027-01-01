// 酒馆助手（tavern_helper / JS-Slash-Runner）脚本支持。
// 有些卡（如谈天序）正则只留占位 <span class="swan-notebook-slot">，
// 真正画状态栏/封面的是卡内脚本。脚本在隔离 iframe 里跑
// （sandbox=allow-scripts、不给 allow-same-origin、CSP 禁网络），
// 够不到 EPhone DOM / localStorage / 钥匙，也改不了聊天记录；
// 画好的内容就留在 iframe 里（点开/展开等交互都在里面），
// 高度回报父页面。脚本报错/超时没画出来，父页面回退自拼兜底卡，
// 不让整条消息空白。长聊天只挂视口附近的，滚远卸载。
(function () {
  'use strict';

  const MAX_LIVE = 14;
  const DRAW_TIMEOUT_MS = 10000;
  const live = new Set();
  let observer = null;

  function enabledScripts(chat) {
    const list = chat?.settings?.tavernHelperScripts;
    if (!Array.isArray(list)) return [];
    return list.filter(s => s && s.enabled !== false && typeof s.content === 'string' && s.content.trim());
  }
  function hasScripts(chat) { return enabledScripts(chat).length > 0; }

  // ---- iframe 内兼容层（JS-Slash-Runner 常用 API + 极简 $ / _）----
  // 这段以字符串形式注入 srcdoc；__EPHONE_TH_DATA__ 由父页面替换成 JSON。
  function compatSource() {
    return `
(function(){
  var DATA = window.__EPHONE_TH_DATA__ || {};
  var handlers = {};
  var variables = DATA.variables || {};
  function post(type, payload){ try{ parent.postMessage(Object.assign({__ephoneTH:true, id:DATA.id, type:type}, payload||{}), '*'); }catch(e){} }
  window.__thPost = post;
  // 事件
  window.tavern_events = {
    MESSAGE_RECEIVED:'message_received', MESSAGE_SENT:'message_sent',
    MESSAGE_UPDATED:'message_updated', MESSAGE_DELETED:'message_deleted',
    MESSAGE_SWIPED:'message_swiped', CHARACTER_MESSAGE_RENDERED:'character_message_rendered',
    USER_MESSAGE_RENDERED:'user_message_rendered', CHAT_CHANGED:'chat_changed',
    GENERATION_STARTED:'generation_started', GENERATION_ENDED:'generation_ended',
    STREAM_TOKEN_RECEIVED:'stream_token_received', APP_READY:'app_ready'
  };
  window.iframe_events = { GENERATION_STARTED:'generation_started', GENERATION_ENDED:'generation_ended' };
  window.eventOn = function(ev, cb){ (handlers[ev] = handlers[ev] || []).push(cb); return { stop:function(){ var a=handlers[ev]||[]; var i=a.indexOf(cb); if(i>=0)a.splice(i,1); } }; };
  window.eventOnce = function(ev, cb){ var h = window.eventOn(ev, function(){ h.stop(); return cb.apply(null, arguments); }); return h; };
  window.eventEmit = function(ev){ var args=[].slice.call(arguments,1); (handlers[ev]||[]).slice().forEach(function(cb){ try{ cb.apply(null,args); }catch(e){ console.warn(e); } }); return Promise.resolve(); };
  window.__thFire = function(ev){ var args=[].slice.call(arguments,1); (handlers[ev]||[]).slice().forEach(function(cb){ try{ var r=cb.apply(null,args); if(r&&r.catch)r.catch(function(e){console.warn(e);}); }catch(e){ console.warn(e); } }); };
  // 消息
  var messages = DATA.messages || [];
  window.getCurrentMessageId = function(){ return DATA.messageId; };
  window.getMessageId = function(){ return DATA.messageId; };
  window.getChatMessages = function(range){
    var list = messages.slice();
    if (typeof range === 'number') {
      var idx = range < 0 ? list.length + range : range;
      return list[idx] ? [list[idx]] : [];
    }
    if (typeof range === 'string' && range.indexOf('-') > 0) {
      var p = range.split('-').map(Number);
      return list.slice(p[0], (p[1]||p[0]) + 1);
    }
    return list;
  };
  window.getChatMessage = function(id){ return messages.find(function(m){ return m.message_id === id; }) || messages[messages.length-1] || null; };
  window.setChatMessage = function(){ return Promise.resolve(); }; // 只读：不许脚本改聊天记录
  window.setChatMessages = function(){ return Promise.resolve(); };
  window.createChatMessages = function(){ return Promise.resolve(); };
  window.deleteChatMessages = function(){ return Promise.resolve(); };
  window.rotateChatMessages = function(){ return Promise.resolve(); };
  // 变量
  window.getVariables = function(){ return JSON.parse(JSON.stringify(variables)); };
  function saveVariables(){ post('variables', { variables: variables }); }
  window.insertOrAssignVariables = function(vars){ Object.assign(variables, vars||{}); saveVariables(); return Promise.resolve(variables); };
  window.insertVariables = window.insertOrAssignVariables;
  window.replaceVariables = function(vars){ variables = vars || {}; saveVariables(); return Promise.resolve(variables); };
  window.updateVariablesWith = function(fn){ try{ var next = fn(JSON.parse(JSON.stringify(variables))); if(next) variables = next; }catch(e){} saveVariables(); return Promise.resolve(variables); };
  window.deleteVariable = function(path){ delete variables[path]; saveVariables(); return Promise.resolve(); };
  // 角色 / 宏 / 杂项
  window.getCharData = function(){ return DATA.charData || null; };
  window.getCharacterData = window.getCharData;
  window.getCurrentCharacterName = function(){ return (DATA.charData||{}).name || ''; };
  window.getCharAvatarPath = function(){ return ''; };
  window.getPersonaAvatarPath = function(){ return ''; };
  window.substitudeMacros = function(text){ return String(text||'')
    .replace(/\\{\\{\\s*char\\s*\\}\\}/gi, (DATA.charData||{}).name || '')
    .replace(/\\{\\{\\s*user\\s*\\}\\}/gi, DATA.userName || ''); };
  window.substituteMacros = window.substitudeMacros;
  window.triggerSlash = function(){ return Promise.resolve(''); };
  window.getLorebooks = function(){ return Promise.resolve([]); };
  window.getWorldbook = function(){ return Promise.resolve([]); };
  window.getRegexes = function(){ return []; };
  window.getTavernHelperVersion = function(){ return 'ephone-compat'; };
  window.getTavernVersion = function(){ return 'ephone'; };
  window.toastr = { info:function(){}, success:function(){}, warning:function(){}, error:function(){} };
  window.SillyTavern = { getContext: function(){ return {
    chat: messages.map(function(m){ return { mes:m.message, name:m.name, is_user:m.role==='user' }; }),
    name1: DATA.userName || '', name2: (DATA.charData||{}).name || '',
    characterId: 0, chatId: DATA.chatId || '', eventSource:{ on:function(){}, emit:function(){} },
    event_types: window.tavern_events
  }; } };
  // 极简 lodash
  window._ = {
    get:function(o,p,d){ try{ var v=String(p).split('.').reduce(function(a,k){return a==null?a:a[k];},o); return v===undefined?d:v; }catch(e){ return d; } },
    cloneDeep:function(o){ return o==null?o:JSON.parse(JSON.stringify(o)); },
    debounce:function(fn,ms){ var t; return function(){ var a=arguments,c=this; clearTimeout(t); t=setTimeout(function(){fn.apply(c,a);},ms||200); }; },
    throttle:function(fn){ return fn; },
    isEqual:function(a,b){ return JSON.stringify(a)===JSON.stringify(b); },
    merge:function(t){ for(var i=1;i<arguments.length;i++) Object.assign(t, arguments[i]); return t; }
  };
  // 极简 jQuery（脚本常用子集）
  function JQ(els){ this.els = els; this.length = els.length; els.forEach(function(el,i){ this[i]=el; }, this); }
  JQ.prototype.each = function(fn){ this.els.forEach(function(el,i){ fn.call(el,i,el); }); return this; };
  JQ.prototype.on = function(ev, sel, fn){ if(typeof sel==='function'){ fn=sel; sel=null; }
    return this.each(function(){ this.addEventListener(ev, function(e){ if(!sel || e.target.closest(sel)) fn.call(sel?e.target.closest(sel):this, e); }); }); };
  JQ.prototype.click = function(fn){ return fn ? this.on('click', fn) : this.each(function(){ this.click(); }); };
  JQ.prototype.find = function(sel){ var out=[]; this.els.forEach(function(el){ out.push.apply(out, el.querySelectorAll(sel)); }); return new JQ(out); };
  JQ.prototype.closest = function(sel){ var out=[]; this.els.forEach(function(el){ var c=el.closest(sel); if(c)out.push(c); }); return new JQ(out); };
  JQ.prototype.parent = function(){ var out=[]; this.els.forEach(function(el){ if(el.parentElement)out.push(el.parentElement); }); return new JQ(out); };
  JQ.prototype.html = function(v){ if(v===undefined) return this.els[0] ? this.els[0].innerHTML : undefined;
    return this.each(function(){ this.innerHTML = v; }); };
  JQ.prototype.text = function(v){ if(v===undefined) return this.els[0] ? this.els[0].textContent : '';
    return this.each(function(){ this.textContent = v; }); };
  JQ.prototype.append = function(v){ return this.each(function(){ if(typeof v==='string') this.insertAdjacentHTML('beforeend', v);
    else if(v instanceof JQ) v.els.forEach(function(el){ this.appendChild(el); }, this);
    else if(v && v.nodeType) this.appendChild(v); }); };
  JQ.prototype.prepend = function(v){ return this.each(function(){ if(typeof v==='string') this.insertAdjacentHTML('afterbegin', v); }); };
  JQ.prototype.empty = function(){ return this.each(function(){ this.innerHTML=''; }); };
  JQ.prototype.remove = function(){ return this.each(function(){ this.remove(); }); };
  JQ.prototype.addClass = function(c){ return this.each(function(){ this.classList.add.apply(this.classList, String(c).split(/\\s+/)); }); };
  JQ.prototype.removeClass = function(c){ return this.each(function(){ this.classList.remove.apply(this.classList, String(c).split(/\\s+/)); }); };
  JQ.prototype.toggleClass = function(c){ return this.each(function(){ this.classList.toggle(c); }); };
  JQ.prototype.hasClass = function(c){ return !!(this.els[0] && this.els[0].classList.contains(c)); };
  JQ.prototype.css = function(k,v){ if(typeof k==='object'){ var o=k; return this.each(function(){ Object.assign(this.style,o); }); }
    if(v===undefined) return this.els[0] ? getComputedStyle(this.els[0])[k] : '';
    return this.each(function(){ this.style[k]=v; }); };
  JQ.prototype.attr = function(k,v){ if(v===undefined) return this.els[0] ? this.els[0].getAttribute(k) : null;
    return this.each(function(){ this.setAttribute(k,v); }); };
  JQ.prototype.prop = function(k,v){ if(v===undefined) return this.els[0] ? this.els[0][k] : undefined;
    return this.each(function(){ this[k]=v; }); };
  JQ.prototype.val = function(v){ if(v===undefined) return this.els[0] ? this.els[0].value : '';
    return this.each(function(){ this.value=v; }); };
  JQ.prototype.show = function(){ return this.each(function(){ this.style.display=''; }); };
  JQ.prototype.hide = function(){ return this.each(function(){ this.style.display='none'; }); };
  JQ.prototype.toggle = function(){ return this.each(function(){ this.style.display = this.style.display==='none' ? '' : 'none'; }); };
  JQ.prototype.first = function(){ return new JQ(this.els.slice(0,1)); };
  JQ.prototype.eq = function(i){ return new JQ(this.els.slice(i,i+1)); };
  function $(arg){
    if (typeof arg === 'function') { if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', arg); else arg(); return new JQ([]); }
    if (typeof arg === 'string') {
      if (arg.trim().charAt(0) === '<') { var t=document.createElement('template'); t.innerHTML=arg.trim(); return new JQ([].slice.call(t.content.children)); }
      return new JQ([].slice.call(document.querySelectorAll(arg)));
    }
    if (arg && arg.nodeType) return new JQ([arg]);
    if (arg === document || arg === window) return new JQ([document.documentElement]);
    return new JQ([]);
  }
  $.each = function(o, fn){ if(Array.isArray(o)) o.forEach(function(v,i){ fn(i,v); }); else Object.keys(o||{}).forEach(function(k){ fn(k,o[k]); }); };
  $.extend = function(t){ for(var i=1;i<arguments.length;i++) Object.assign(t, arguments[i]); return t; };
  window.$ = $; window.jQuery = $;
  // 高度回报 + 是否画出来了
  // 兼容层在卡脚本之前跑，这时占位还是原样，同步记下作对照。
  var initialHtml = (function(){ var s = document.querySelector('.mes_text'); return s ? s.innerHTML : null; })();
  function report(){
    var h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var slot = document.querySelector('.mes_text');
    // 脚本动过占位内容才算画出来；坏脚本没动，父页面超时回退兜底卡。
    var drawn = !!(slot && initialHtml !== null && slot.innerHTML !== initialHtml);
    post('size', { height: h, drawn: drawn });
  }
  window.__thReport = report;
  if (window.ResizeObserver) new ResizeObserver(report).observe(document.documentElement);
  if (window.MutationObserver && document.body) {
    new MutationObserver(function(){ report(); }).observe(document.body, { childList:true, subtree:true, attributes:true, characterData:true });
  }
  document.addEventListener('click', function(){ setTimeout(report, 60); setTimeout(report, 350); }, true);
  window.addEventListener('load', function(){ report(); setTimeout(report, 300); setTimeout(report, 1200); });
})();
`;
  }

  function escapeAttr(value) {
    return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  }

  function buildSrcdoc(job) {
    const data = {
      id: job.id,
      chatId: job.chat.id,
      messageId: job.messageId,
      userName: job.chat.settings?.myNickname || '',
      charData: {
        name: job.chat.originalName || job.chat.name || '',
        description: job.chat.settings?.aiPersona || '',
        avatar: ''
      },
      variables: job.chat.settings?.tavernHelperVariables || {},
      messages: job.messages,
      slotText: job.slotText
    };
    const scripts = job.scripts.map(s =>
      `<script>try{\n${String(s.content).replace(/<\/script/gi, '<\\/script')}\n}catch(e){console.warn('[tavern_helper] ${String(s.name || '').replace(/'/g, '')}', e);}<\/script>`
    ).join('\n');
    // 仿酒馆消息 DOM：脚本常找 .mes / .mes_text / 占位 class。
    return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<style>html,body{margin:0;padding:0;background:transparent}body{font-family:inherit;overflow-wrap:anywhere}*{box-sizing:border-box;max-width:100%}img{max-width:100%}</style>
</head><body>
<div class="mes" mesid="${job.messageId}"><div class="mes_block"><div class="mes_text">${job.slotHtml}</div></div></div>
<script>window.__EPHONE_TH_DATA__ = ${JSON.stringify(data).replace(/</g, '\\u003c')};<\/script>
<script>${compatSource().replace(/<\/script/gi, '<\\/script')}<\/script>
${scripts}
<script>
(function(){
  function fire(){
    try{ window.__thFire('character_message_rendered', ${job.messageId}); }catch(e){}
    try{ window.__thFire('message_received', ${job.messageId}); }catch(e){}
    try{ window.__thFire('app_ready'); }catch(e){}
    if (window.__thReport) window.__thReport();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function(){ setTimeout(fire, 30); });
  else setTimeout(fire, 30);
})();
<\/script>
</body></html>`;
  }

  let seq = 0;
  const jobs = new Map(); // id -> job

  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || data.__ephoneTH !== true) return;
    const job = jobs.get(data.id);
    if (!job || event.source !== job.frame?.contentWindow) return;
    if (data.type === 'size') {
      if (data.drawn) job.drawn = true;
      const height = Math.min(Math.max(Number(data.height) || 0, 24), 4000);
      if (height) job.frame.style.height = height + 'px';
      if (job.drawn) { job.frame.style.visibility = 'visible'; clearTimeout(job.timer); }
    } else if (data.type === 'variables' && data.variables && typeof data.variables === 'object') {
      // 脚本变量存回角色设置（只存变量，不许改聊天记录）。
      try {
        job.chat.settings.tavernHelperVariables = data.variables;
        clearTimeout(job.saveTimer);
        job.saveTimer = setTimeout(() => { try { db.chats.put(job.chat); } catch (_) {} }, 800);
      } catch (_) {}
    }
  });

  function mount(job) {
    if (job.frame || job.failed) return;
    if (live.size >= MAX_LIVE) {
      // 超上限先卸最旧的（滚远的），新近视口的优先。
      const oldest = [...live].find(j => j !== job);
      if (oldest) unmount(oldest);
    }
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', '酒馆助手脚本');
    frame.dataset.tavernHelperFrame = job.id;
    frame.style.cssText = 'display:block;width:100%;max-width:100%;border:0;background:transparent;visibility:hidden;'
      + `height:${job.height || 120}px;pointer-events:auto;touch-action:manipulation`;
    job.frame = frame;
    job.drawn = false;
    frame.srcdoc = buildSrcdoc(job);
    job.holder.replaceChildren(frame);
    live.add(job);
    // 超时从 iframe 加载完开始算，慢手机/长聊天时不误判回退。
    const armTimer = () => {
      clearTimeout(job.timer);
      job.timer = setTimeout(() => { if (!job.drawn) fail(job); }, DRAW_TIMEOUT_MS);
    };
    frame.addEventListener('load', armTimer);
    clearTimeout(job.timer);
    job.timer = setTimeout(() => { if (!job.drawn) fail(job); }, DRAW_TIMEOUT_MS * 3);
  }

  function unmount(job) {
    if (!job.frame) return;
    job.height = job.frame.getBoundingClientRect().height || job.height;
    clearTimeout(job.timer);
    job.frame.remove();
    job.frame = null;
    live.delete(job);
    job.holder.style.minHeight = (job.height || 60) + 'px';
  }

  function fail(job) {
    // 脚本没画出来：回退自拼兜底卡，不留空白。
    job.failed = true;
    unmount(job);
    observer?.unobserve(job.holder);
    if (job.fallbackHtml) job.holder.innerHTML = job.fallbackHtml;
    else job.holder.textContent = job.slotText || '';
    job.holder.style.minHeight = '';
  }

  function ensureObserver() {
    if (observer || typeof IntersectionObserver === 'undefined') return observer;
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const job = entry.target.__thJob;
        if (!job || job.failed) continue;
        if (entry.isIntersecting) mount(job);
        else unmount(job);
      }
    }, { rootMargin: '1500px 0px' });
    return observer;
  }

  // 把气泡里的 *-slot 占位 / 【…封面】标记换成脚本 iframe。
  // fallbackFor(slotHtml) 给自拼兜底 HTML，脚本失败时用。
  function attach(bubble, chat, msg, rawContent, fallbackFor) {
    const scripts = enabledScripts(chat);
    if (!scripts.length || !bubble) return 0;
    // 封面标记先变成占位 span（脚本靠它定位画封面）。
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    const coverNodes = [];
    while (walker.nextNode()) {
      if (/【[^】]{0,24}封面】/.test(walker.currentNode.textContent)) coverNodes.push(walker.currentNode);
    }
    for (const node of coverNodes) {
      const span = document.createElement('span');
      span.className = 'tavern-cover-slot';
      span.textContent = node.textContent.match(/【[^】]{0,24}封面】/)[0];
      const [before, after] = node.textContent.split(span.textContent);
      const frag = document.createDocumentFragment();
      if (before) frag.appendChild(document.createTextNode(before));
      frag.appendChild(span);
      if (after) frag.appendChild(document.createTextNode(after));
      node.replaceWith(frag);
    }
    const slots = [...bubble.querySelectorAll('[class*="-slot"]')];
    if (!slots.length) return 0;
    const history = Array.isArray(chat.history) ? chat.history : [];
    const index = history.indexOf(msg);
    const messageId = index >= 0 ? index : history.length;
    const messages = history.slice(-50).map((m, i) => ({
      message_id: history.length - Math.min(50, history.length) + i,
      name: m.role === 'user' ? (chat.settings?.myNickname || 'user') : (m.senderName || chat.originalName || chat.name || ''),
      role: m.role === 'user' ? 'user' : 'assistant',
      is_hidden: !!m.isHidden,
      message: typeof m.content === 'string' ? m.content : '',
      data: {}, extra: {}
    }));
    // 当前消息原文保证在列表里（流式/未入库时 history 可能还没有）。
    if (!messages.some(m => m.message_id === messageId)) {
      messages.push({
        message_id: messageId, name: msg.senderName || chat.originalName || '',
        role: msg.role === 'user' ? 'user' : 'assistant', is_hidden: false,
        message: typeof rawContent === 'string' ? rawContent : '', data: {}, extra: {}
      });
    }
    let count = 0;
    for (const slot of slots) {
      const holder = document.createElement('div');
      holder.className = 'tavern-helper-holder';
      holder.style.cssText = 'width:100%;max-width:100%';
      const slotHtml = slot.outerHTML;
      slot.replaceWith(holder);
      const job = {
        id: 'th_' + (++seq) + '_' + Date.now().toString(36),
        chat, scripts, holder, slotHtml,
        slotText: slot.textContent.trim(),
        messageId, messages,
        fallbackHtml: typeof fallbackFor === 'function' ? fallbackFor(slotHtml) : '',
        frame: null, drawn: false, failed: false, height: 120
      };
      holder.__thJob = job;
      jobs.set(job.id, job);
      const obs = ensureObserver();
      if (obs) obs.observe(holder);
      // 气泡常还没挂进页面就 attach，观察器要等进 DOM 才回调；
      // 位置在视口附近（含还没布局的 0）直接挂，滚远了观察器再卸。
      const rect = holder.getBoundingClientRect();
      if (!holder.isConnected || (rect.bottom > -1500 && rect.top < (window.innerHeight || 800) + 1500)) {
        mount(job);
      }
      count++;
    }
    return count;
  }

  window.TavernHelperRuntime = { attach, hasScripts, enabledScripts, _jobs: jobs, _liveCount: () => live.size };
})();
