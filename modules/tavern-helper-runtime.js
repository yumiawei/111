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
  var realParent = window.parent;
  function post(type, payload){ try{ realParent.postMessage(Object.assign({__ephoneTH:true, id:DATA.id, type:type}, payload||{}), '*'); }catch(e){} }
  window.__thPost = post;
  // 内层日记 iframe 的回报先到这里，再转发给 EPhone 页面。
  window.addEventListener('message', function(e){
    if (e.data && e.data.__ephoneTH && e.source !== window) post(e.data.type, e.data);
  });
  window.addEventListener('error', function(e){ post('error', { message: String(e.message || e.error || '').slice(0,300) }); });
  window.addEventListener('unhandledrejection', function(e){ post('error', { message: 'promise: ' + String(e.reason && e.reason.message || e.reason || '').slice(0,300) }); });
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
  window.getLastMessageId = function(){ return messages.length ? messages[messages.length-1].message_id : DATA.messageId; };
  window.getChatMessages = function(range){
    var list = messages.slice();
    if (typeof range === 'number') {
      // range 是 message_id（酒馆语义），不是数组下标：长聊天只带
      // 最近 50 条时两者差一个偏移，按下标取会读空（小天鹅日记
      // 「这一页还没写」就是这么来的）。负数从最后一条倒数。
      if (range < 0) { var m = list[list.length + range]; return m ? [m] : []; }
      var byId = list.find(function(x){ return x.message_id === range; });
      if (byId) return [byId];
      return list[range] ? [list[range]] : [];
    }
    if (typeof range === 'string' && range.indexOf('-') > 0) {
      var p = range.split('-').map(Number);
      var byIds = list.filter(function(x){ return x.message_id >= p[0] && x.message_id <= (p[1]||p[0]); });
      return byIds.length ? byIds : list.slice(p[0], (p[1]||p[0]) + 1);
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
    chat: (function(){ var arr=[]; messages.forEach(function(m){ arr[m.message_id]={ mes:m.message, name:m.name, is_user:m.role==='user', is_system:false, send_date:'', extra:{} }; }); return arr; })(),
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

  // 卡脚本常把 window.parent 当酒馆宿主（parent.document / #chat /
  // host.SillyTavern / host.localStorage）。隔离 iframe 的真 parent
  // 跨源够不到，这里给一个假宿主：document 就是本 iframe 的，
  // localStorage 是内存垫片，脚本画什么都只在本 iframe 里。
  var memStore = {};
  var storageShim = {
    getItem:function(k){ return Object.prototype.hasOwnProperty.call(memStore,k) ? memStore[k] : null; },
    setItem:function(k,v){ memStore[k] = String(v); },
    removeItem:function(k){ delete memStore[k]; },
    clear:function(){ memStore = {}; },
    key:function(i){ return Object.keys(memStore)[i] || null; },
    get length(){ return Object.keys(memStore).length; }
  };
  try { Object.defineProperty(window, 'localStorage', { value: storageShim, configurable:true }); } catch(e) {}
  try { Object.defineProperty(window, 'sessionStorage', { value: storageShim, configurable:true }); } catch(e) {}
  // 点歌类脚本只放行审过的音乐接口：GET、参数白名单、歌名限长，
  // 其余 fetch（远程代码/偷数据）一律拒绝，CSP connect-src 同步只开这两家。
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  // 音乐接口实测：网易云能搜能取链接但慢、酷我常 503，脚本自带
  // 5.5/9 秒超时一到就整首失败且不降试听。这里重试+缓存，并记住
  // 搜到的歌名，取链接失败时自动降 iTunes 试听，至少能听。
  var musicCache = {}, musicTracks = {};
  function musicJson(u, attempt){
    return nativeFetch(u.toString(), { method:'GET', credentials:'omit', referrerPolicy:'no-referrer' })
      .then(function(r){
        if (!r.ok) throw new Error(String(r.status));
        return r.clone().json().then(function(j){ return { response:r, json:j }; });
      })
      .catch(function(e){
        if (attempt >= 2) throw e;
        return new Promise(function(res){ setTimeout(res, 700 * attempt); })
          .then(function(){ return musicJson(u, attempt + 1); });
      });
  }
  function musicFetch(url, opts){
    var u;
    try { u = new URL(String(url)); } catch(e) { return Promise.reject(new Error('ephone: 脚本网络已禁用')); }
    var ok = false, types = '', source = '';
    if (u.protocol === 'https:' && u.hostname === 'music-api.gdstudio.xyz' && u.pathname === '/api.php') {
      types = u.searchParams.get('types'); source = u.searchParams.get('source');
      ok = ['search','url','lyric'].indexOf(types) >= 0
        && ['netease','kuwo'].indexOf(source) >= 0
        && (u.searchParams.get('name') || '').length <= 80
        && /^[0-9A-Za-z_-]{0,40}$/.test(u.searchParams.get('id') || '');
    } else if (u.protocol === 'https:' && u.hostname === 'itunes.apple.com' && u.pathname === '/search') {
      ok = (u.searchParams.get('term') || '').length <= 80;
    }
    if (!ok || !nativeFetch) return Promise.reject(new Error('ephone: 脚本网络已禁用'));
    var key = u.toString();
    if (musicCache[key]) return Promise.resolve(musicCache[key].clone());
    // 不透传脚本的超时 signal：接口慢时让重试跑完，而不是整首作废。
    return musicJson(u, 1).then(function(out){
      if (types === 'search' && Array.isArray(out.json)) {
        out.json.forEach(function(t){
          if (t && t.id) musicTracks[source + ':' + (t.url_id || t.id)] =
            { name:t.name || '', artist:[t.artist || ''].flat().join(' ') };
        });
      }
      if (types === 'url' && !(out.json && /^https?:\\/\\//i.test(out.json.url || ''))) {
        throw new Error('empty music url');
      }
      musicCache[key] = out.response;
      return out.response.clone();
    }).catch(function(e){
      var track = types === 'url' && musicTracks[source + ':' + (u.searchParams.get('id') || '')];
      if (!track || !track.name) throw e;
      var iu = new URL('https://itunes.apple.com/search');
      iu.searchParams.set('media', 'music'); iu.searchParams.set('entity', 'song');
      iu.searchParams.set('limit', '5');
      iu.searchParams.set('term', (track.name + ' ' + track.artist).slice(0, 80));
      return musicJson(iu, 1).then(function(out){
        var hit = (out.json.results || []).find(function(t){ return t.previewUrl; });
        if (!hit) throw e;
        return new Response(JSON.stringify({ url:hit.previewUrl, br:0, preview:true }),
          { status:200, headers:{ 'Content-Type':'application/json' } });
      });
    });
  }
  try { Object.defineProperty(window, 'fetch', { value: musicFetch, configurable:true }); } catch(e) {}
  // 音频链接若是 http 会被混合内容拦死，统一升 https 再播。
  try {
    var srcDesc = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, 'src');
    if (srcDesc && srcDesc.set) Object.defineProperty(window.HTMLMediaElement.prototype, 'src', {
      configurable:true, enumerable:srcDesc.enumerable, get:srcDesc.get,
      set:function(v){ srcDesc.set.call(this, String(v).replace(/^http:\\/\\//i, 'https://')); }
    });
  } catch(e) {}
  var fakeHost = {
    document: document, window: window, self: window,
    SillyTavern: window.SillyTavern, localStorage: storageShim, sessionStorage: storageShim,
    navigator: navigator, location: { href:'about:srcdoc', origin:'null' },
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    isSecureContext: true, orientation: 0,
    AbortController: window.AbortController, MutationObserver: window.MutationObserver,
    IntersectionObserver: window.IntersectionObserver, ResizeObserver: window.ResizeObserver,
    CustomEvent: window.CustomEvent, Event: window.Event, KeyboardEvent: window.KeyboardEvent,
    Image: window.Image, Audio: window.Audio, performance: window.performance,
    DeviceMotionEvent: window.DeviceMotionEvent, DeviceOrientationEvent: window.DeviceOrientationEvent,
    fetch: musicFetch,
    matchMedia: window.matchMedia ? window.matchMedia.bind(window) : function(){ return { matches:false, addEventListener:function(){}, removeEventListener:function(){} }; },
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window),
    setInterval: window.setInterval.bind(window), clearInterval: window.clearInterval.bind(window),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    getComputedStyle: window.getComputedStyle.bind(window),
    toastr: window.toastr, $: window.$, jQuery: window.jQuery, _: window._
  };
  fakeHost.parent = fakeHost; fakeHost.top = fakeHost;
  window.__thFakeHost = fakeHost;
  try { Object.defineProperty(window, 'parent', { value: fakeHost, configurable:true }); } catch(e) {}
  try { Object.defineProperty(window, 'top', { value: fakeHost, configurable:true }); } catch(e) {}
  window.getCharWorldbookNames = function(){ return { primary: null, additional: [] }; };
  window.updateWorldbookWith = function(){ return Promise.resolve([]); };
  window.getWorldbookNames = function(){ return Promise.resolve([]); };

  // 卡脚本常再套一层 iframe 画日记（srcdoc 模板），里面也要
  // getChatMessages 等 API。监听新 iframe，把兼容层注入它的 srcdoc。
  if (window.MutationObserver && DATA.compatSource) {
    var injectNested = function(node){
      if (!node || node.nodeType !== 1) return;
      var frames = node.tagName === 'IFRAME' ? [node] : [].slice.call(node.querySelectorAll ? node.querySelectorAll('iframe') : []);
      frames.forEach(function(f){
        try {
          if (f.dataset.thInjected || !f.srcdoc) return;
          f.dataset.thInjected = '1';
          // 点歌播放靠内层日记触发外层 audio，autoplay 权限要一路放行，
          // 否则异步取到链接后 play() 被浏览器策略拒（NotAllowedError）。
          try { f.setAttribute('allow', 'autoplay'); } catch(e) {}
          var dataTag = '<script>window.__EPHONE_TH_DATA__ = ' + JSON.stringify(DATA).replace(/</g, '\\\\u003c') + ';<\/script>';
          var compatTag = '<script>' + DATA.compatSource.replace(/<\/script/gi, '<\\\\/script') + '<\/script>';
          var html = f.srcdoc;
          f.srcdoc = /<head[^>]*>/i.test(html)
            ? html.replace(/<head[^>]*>/i, function(m){ return m + dataTag + compatTag; })
            : dataTag + compatTag + html;
        } catch(e) {}
      });
    };
    new MutationObserver(function(records){
      records.forEach(function(r){ [].forEach.call(r.addedNodes, injectNested); });
    }).observe(document.documentElement, { childList:true, subtree:true });
  }
  // 高度回报 + 是否画出来了
  // 兼容层在卡脚本之前跑，这时占位还是原样，同步记下作对照。
  var initialHtml = (function(){ var s = document.querySelector('.mes_text'); return s ? s.innerHTML : null; })();
  function report(){
    var h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    try { var mt = document.querySelector('.mes_text');
      if (mt) h = Math.max(h, mt.offsetTop + mt.scrollHeight);
      document.querySelectorAll('#chat *').forEach(function(el){
        var r = el.getBoundingClientRect();
        if (r.height && r.bottom > 0) h = Math.max(h, r.bottom + window.scrollY);
      });
    } catch(e) {}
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
  document.addEventListener('click', function(){ setTimeout(report, 60); setTimeout(report, 350); setTimeout(report, 900); setTimeout(report, 2000); }, true);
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
      compatSource: compatSource(),
      messages: job.messages,
      slotText: job.slotText
    };
    const scripts = job.scripts.map(s =>
      `<script>try{\n${String(s.content).replace(/<\/script/gi, '<\\/script')}\n}catch(e){console.warn('[tavern_helper]', e); if(window.__thPost)window.__thPost('error',{message:'${String(s.name || '').replace(/'/g, '')}: '+String(e&&e.message||e).slice(0,260)});}<\/script>`
    ).join('\n');
    // 仿酒馆消息 DOM：脚本常找 .mes / .mes_text / 占位 class。
    return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https:; img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; connect-src https://music-api.gdstudio.xyz https://itunes.apple.com; form-action 'none'; base-uri 'none'">
<style>html,body{margin:0;padding:0;width:100%;background:transparent}body{overflow-wrap:anywhere;${job.fontCss || ''}}*{box-sizing:border-box}img,iframe,video{max-width:100%}#chat,.mes,.mes_block,.mes_text{width:100%;min-width:0}body>*{max-width:100vw}</style>
</head><body>
<div id="chat"><div class="mes" mesid="${job.messageId}"><div class="mes_block"><div class="mes_text">${job.slotHtml}</div></div></div></div>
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
    if (!job) return;
    // 内层日记 iframe 的错误也收（诊断用），size/变量只认外层。
    if (data.type !== 'error' && event.source !== job.frame?.contentWindow) return;
    if (data.type === 'size') {
      if (data.drawn) job.drawn = true;
      const height = Math.min(Math.max(Number(data.height) || 0, 24), 4000);
      if (height) job.frame.style.height = height + 'px';
      if (job.drawn) { job.frame.style.visibility = 'visible'; clearTimeout(job.timer); }
    } else if (data.type === 'error') {
      job.errors = job.errors || [];
      if (data.message && job.errors.length < 8) job.errors.push(data.message);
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
    frame.setAttribute('allow', 'autoplay');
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
    let slots = [...bubble.querySelectorAll('[class*="-slot"]')];
    if (!slots.length) return 0;
    // 模型这轮没写状态块却留了手记占位（流式半截/正则误命中）时，
    // 别让脚本画一本空日记误导人：换成一句「本轮未写」。
    const rawText = typeof rawContent === 'string' ? rawContent : '';
    const hasStatusData = /<[a-zA-Z_][\w-]*_status\b[^>]*>[\s\S]*?[一-鿿A-Za-z]{1,10}\s*[:：]/i.test(rawText)
      || /(?:日期|日记|表面|内心)\s*[:：]\s*\S/.test(rawText);
    if (!hasStatusData) {
      for (const slot of slots) {
        if (/notebook|diary|journal/i.test(slot.className)) {
          const hint = document.createElement('div');
          hint.className = 'tavern-notebook-empty';
          hint.textContent = '🦢 本轮未写日记';
          hint.style.cssText = 'opacity:.65;font-size:13px;padding:6px 2px';
          slot.replaceWith(hint);
        }
      }
      slots = [...bubble.querySelectorAll('[class*="-slot"]')];
      if (!slots.length) return 0;
    }
    const history = Array.isArray(chat.history) ? chat.history : [];
    const index = history.indexOf(msg);
    const messageId = index >= 0 ? index : history.length;
    const messages = history.slice(-50).map((m, i) => ({
      message_id: history.length - Math.min(50, history.length) + i,
      name: m.role === 'user' ? (chat.settings?.myNickname || 'user') : (m.senderName || chat.originalName || chat.name || ''),
      role: m.role === 'user' ? 'user' : 'assistant',
      is_hidden: !!m.isHidden,
      message: typeof m.content === 'string' ? m.content : '',
      swipes: [typeof m.content === 'string' ? m.content : ''], swipe_id: 0,
      data: {}, extra: {}
    }));
    // 当前消息原文保证在列表里且是完整原文（流式/未入库时 history
    // 可能还没有，或存的是归一拆分后的半截，tan_status 不在里面）。
    const current = messages.find(m => m.message_id === messageId);
    if (!current) {
      messages.push({
        message_id: messageId, name: msg.senderName || chat.originalName || '',
        role: msg.role === 'user' ? 'user' : 'assistant', is_hidden: false,
        message: rawText, swipes: [rawText], swipe_id: 0, data: {}, extra: {}
      });
      messages.sort((a, b) => a.message_id - b.message_id);
    } else if (rawText && rawText.length > String(current.message || '').length) {
      current.message = rawText;
      current.swipes = [rawText];
    }
    // 一条消息一个 iframe：全部脚本在同一个假酒馆 DOM 里跑，
    // 封面和日记各画各的，不会每个占位重复画一遍。
    const contentEl = bubble.querySelector('.content') || bubble;
    const originalHtml = contentEl.innerHTML;
    const holder = document.createElement('div');
    holder.className = 'tavern-helper-holder';
    holder.style.cssText = 'width:100%;max-width:100%';
    contentEl.replaceChildren(holder);
    const computed = window.getComputedStyle ? getComputedStyle(bubble) : null;
    const job = {
      id: 'th_' + (++seq) + '_' + Date.now().toString(36),
      chat, scripts, holder, slotHtml: originalHtml,
      slotText: slots.map(slot => slot.textContent.trim()).join(' '),
      messageId, messages,
      fontCss: computed ? `font-size:${computed.fontSize};line-height:${computed.lineHeight};color:${computed.color};font-family:${computed.fontFamily}` : '',
      fallbackHtml: typeof fallbackFor === 'function' ? fallbackFor(originalHtml) : '',
      frame: null, drawn: false, failed: false, height: 120
    };
    holder.__thJob = job;
    jobs.set(job.id, job);
    const obs = ensureObserver();
    if (obs) obs.observe(holder);
    const rect = holder.getBoundingClientRect();
    if (!holder.isConnected || (rect.bottom > -1500 && rect.top < (window.innerHeight || 800) + 1500)) {
      mount(job);
    }
    return 1;
  }

  window.TavernHelperRuntime = { attach, hasScripts, enabledScripts, _jobs: jobs, _liveCount: () => live.size };
})();
