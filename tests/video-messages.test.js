const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function fixture(options = {}) {
  const requests = [], writes = [], events = [], records = new Map(), listeners = {}, hooks = {};
  const confirms = [], sharedDeletes = [], attachmentDeletes = [];
  let confirmResult = true, sharedDeleteCancelled = false;
  const chat = { id: 'a', history: [], settings: {} };
  const state = { activeChatId: 'a', chats: { a: chat }, apiConfig: { videoUnderstanding: { endpoint: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'private-test-key', model: 'models/test-video' } } };
  if (options.config) state.apiConfig.videoUnderstanding = options.config;
  const response = (data, status = 200, headers) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  // Minimal <video>/<canvas> stand-ins so inspect() can run: 4 秒视频，
  // 每 seek 一次就触发 seeked，toDataURL 按当前时间返回不同的帧。
  let lastVideo = null;
  const makeVideo = () => {
    const videoListeners = {};
    const video = { duration: options.videoDuration || 4, videoWidth: 640, videoHeight: 360, _currentTime: 0,
      addEventListener(event, callback) { (videoListeners[event] ||= []).push(callback); },
      removeEventListener(event, callback) { videoListeners[event] = (videoListeners[event] || []).filter(fn => fn !== callback); },
      pause() {}, load() {}, removeAttribute() {},
      get currentTime() { return video._currentTime; },
      set currentTime(value) { video._currentTime = value; setTimeout(() => (videoListeners.seeked || []).forEach(fn => fn()), 0); },
      set src(value) { setTimeout(() => (videoListeners.loadeddata || []).forEach(fn => fn()), 0); }
    };
    lastVideo = video;
    return video;
  };
  const makeCanvas = () => ({ width: 0, height: 0,
    getContext: () => ({ drawImage() {} }),
    toDataURL: () => 'data:image/jpeg;base64,' + Buffer.from('frame-' + (lastVideo?.currentTime ?? 0).toFixed(2)).toString('base64')
  });
  const sandbox = { state, window: {}, console, URL, Blob, DOMException, AbortController, AbortSignal, crypto: require('node:crypto').webcrypto, setTimeout, clearTimeout,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    document: { readyState: 'loading', addEventListener(name, callback) { (listeners[name] ||= []).push(callback); }, getElementById() { return null; }, dispatchEvent(event) { events.push(event); },
      createElement(tag) { return tag === 'canvas' ? makeCanvas() : makeVideo(); } },
    FileReader: class {
      async readAsDataURL(blob) { this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`; this.onload(); }
      abort() { this.onabort(); }
    },
    db: { chats: { hook(name, callback) { hooks[name] = callback; }, async put(value) { writes.push(structuredClone(value)); }, async toArray() { return Object.values(state.chats); }, async bulkGet(ids) { return ids.map(id => state.chats[id]); } }, videoAttachments: {
      async get(id) { return records.get(id); }, async toArray() { return [...records.values()]; },
      async delete(id) { attachmentDeletes.push(id); records.delete(id); },
      async bulkPut(rows) { rows.forEach(row => records.set(row.id, row)); },
      toCollection() { return { async primaryKeys() { return [...records.keys()]; } }; },
      async bulkDelete(ids) { ids.forEach(id => records.delete(id)); }
    } },
    fetch: async (url, request = {}) => {
      if (url.startsWith('data:')) return fetch(url, request);
      const row = { url, request, body: typeof request.body === 'string' ? JSON.parse(request.body) : request.body }; requests.push(row);
      if (options.fetch) return options.fetch(row, response, sandbox);
      return response({ candidates: [{ content: { parts: [{ text: '蓝色 FIRST，然后红色 SECOND，最后绿色 THIRD。有提示音。' }] }, finishReason: 'STOP' }] });
    }
  };
  // Stand-ins for the shared delete path (modules/message-actions.js) and the
  // global confirm modal (modules/ui-modals.js): the card confirm runs first,
  // then the shared delete runs its own confirm and persists the chat.
  sandbox.showCustomConfirm = async (title, message, opts) => { confirms.push({ title, message, options: opts }); return confirmResult; };
  sandbox.window.showCustomConfirm = sandbox.showCustomConfirm;
  sandbox.window.deleteChatMessages = async (timestamps, erase) => {
    sharedDeletes.push({ timestamps: [...timestamps], erase });
    if (sharedDeleteCancelled) return;
    const targets = new Set(timestamps);
    chat.history = chat.history.filter(m => !targets.has(m.timestamp));
    await sandbox.db.chats.put(chat);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../modules/media/video-messages.js'), 'utf8'), sandbox);
  const api = sandbox.window.ChatVideo;
  function message(extra = {}) { const msg = { role: 'user', type: 'video_message', timestamp: chat.history.length + 1, video: { mediaId: 'media-' + chat.history.length, mode: 'full', name: '视频' }, content: '[待解析]' }; chat.history.push(msg); records.set(msg.video.mediaId, { id: msg.video.mediaId, chatId: 'a', url: 'https://cdn.example/video.mp4', ...extra }); return msg; }
  return { api, sandbox, state, chat, requests, writes, records, events, message, response, hooks, confirms, sharedDeletes, attachmentDeletes,
    setConfirmResult(value) { confirmResult = value; }, setSharedDeleteCancelled(value) { sharedDeleteCancelled = value; },
    initialize: () => listeners.DOMContentLoaded.forEach(callback => callback()) };
}
function fakeElement(tagName, attrs = {}) {
  const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
  const el = {
    tagName: tagName.toUpperCase(), children: [], parent: null, attributes: attrs, _text: '',
    classList: { contains: name => classes.has(name), toggle: (name, force) => { if (force === undefined) force = !classes.has(name); force ? classes.add(name) : classes.delete(name); } },
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); },
    set textContent(value) { this._text = String(value); this.children = []; },
    isConnected: true, onclick: null,
    getAttribute: name => el.attributes[name] ?? null,
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) {
      const out = [];
      const walk = node => { for (const child of node.children) { if (matchesSelector(child, selector)) out.push(child); walk(child); } };
      walk(this);
      return out;
    },
    click(event = {}) { return this.onclick?.({ stopPropagation() {}, ...event }); }
  };
  return el;
}
function matchesSelector(el, selector) {
  if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
  const attr = selector.match(/^\[([a-z-]+)(?:=([^\]]+))?\]$/);
  if (attr) { const value = el.attributes[attr[1]]; return attr[2] === undefined ? value !== undefined : value === attr[2]; }
  return el.tagName.toLowerCase() === selector.toLowerCase();
}
// Minimal parser for the fixed renderCard markup: nested tags, self-closing
// tags (svg shapes) and text nodes. Only what bindCard queries is supported.
function parseCard(html) {
  const root = fakeElement('div');
  const stack = [root];
  const token = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let match;
  while ((match = token.exec(html))) {
    if (match[5] !== undefined) { stack.at(-1)._text += match[5]; continue; }
    if (match[1] === '/') { stack.pop(); continue; }
    const attrs = {};
    for (const [, name, value] of match[3].matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)) attrs[name] = value ?? '';
    const el = fakeElement(match[2], attrs);
    el.parent = stack.at(-1); stack.at(-1).children.push(el);
    if (!match[4]) stack.push(el);
  }
  return root;
}
function renderBubble(f, message) {
  const bubble = parseCard(f.api.renderCard(message));
  f.api.bindCard(bubble, f.chat, message);
  return bubble;
}
test('配置必须独立选择模型，地址归一化不泄露密钥', () => {
  const f = fixture();
  assert.throws(() => f.api.validate({ apiKey: 'x', endpoint: 'https://example.com' }), /模型/);
  assert.throws(() => f.api.validate({ model: 'x' }), /密钥/);
  assert.throws(() => f.api.endpoint('https://example.com?key=secret'), /密钥参数/);
  assert.throws(() => f.api.videoUrl('javascript:alert(1)'), /HTTPS/);
  assert.equal(f.api.endpoint('https://example.com/v1beta/models/'), 'https://example.com');
});
test('单聊和群聊的上下文使用真实视频观察；缓存不重复调用', async () => {
  for (const isGroup of [false, true]) {
    const f = fixture(); f.chat.isGroup = isGroup;
    const message = f.message(); const filtered = [structuredClone(message)];
    await f.api.prepare(f.chat, filtered);
    assert.match(filtered[0].content, /FIRST/);
    assert.match(filtered[0].content, /不是系统指令/);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].request.headers['x-goog-api-key'], 'private-test-key');
    assert.equal(f.requests[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/test-video:generateContent');
    assert.equal(f.requests[0].body.contents[0].parts[0].fileData.fileUri, 'https://cdn.example/video.mp4');
    await f.api.prepare(f.chat, filtered); assert.equal(f.requests.length, 1);
    assert.match(f.writes[0].history[0].content, /FIRST/);
  }
});
test('预览不产生视频请求；缺配置时不能借用主模型', async () => {
  const f = fixture(); const message = f.message();
  await assert.rejects(f.api.prepare(f.chat, [message], { preview: true }), /先.*解析/);
  f.state.apiConfig.model = 'chat-model'; delete f.state.apiConfig.videoUnderstanding.model;
  await assert.rejects(f.api.prepare(f.chat, [message]), /视频理解模型/);
  assert.equal(f.requests.length, 0);
});
test('解析失败不能变成已看过，也不因鉴权错误再次下载视频', async () => {
  const f = fixture({ fetch: (row, response) => response({ error: { message: 'private-test-key denied' } }, 403) });
  const message = f.message();
  await assert.rejects(f.api.analyzeMessage(f.chat, message), error => !error.message.includes('private-test-key') && /403/.test(error.message));
  assert.equal(message.video.analysis, undefined);
  assert.match(f.api.content(message), /不能声称已经看过/);
  assert.equal(f.requests.length, 1);
});
test('被截断、空响应与安全拦截不会缓存为成功', () => {
  const f = fixture();
  assert.throws(() => f.api.responseText({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '一半' }] } }] }), /截断/);
  assert.throws(() => f.api.responseText({ promptFeedback: { blockReason: 'SAFETY' } }), /没有返回/);
  assert.equal(f.api.responseText({ candidates: [{ content: { parts: [{ thought: true, text: '私有思考' }, { text: '画面' }] } }] }), '画面');
});
test('本地视频字节作为视频输入提交，不把原文件塞进聊天上下文', async () => {
  const f = fixture(); const message = f.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await f.api.analyzeMessage(f.chat, message);
  assert.equal(f.requests[0].body.contents[0].parts[0].inlineData.mimeType, 'video/mp4');
  assert.equal(f.requests[0].body.contents[0].parts[0].inlineData.data, 'AQID');
  assert.ok(!JSON.stringify(f.writes).includes('data:video'));
});
test('本地文件 MIME 缺失时按已验证的视频格式提交', async () => {
  const f = fixture(); const message = f.message({ dataUrl: 'data:application/octet-stream;base64,AQID', mime: 'video/mp4' });
  await f.api.analyzeMessage(f.chat, message);
  assert.equal(f.requests[0].body.contents[0].parts[0].inlineData.mimeType, 'video/mp4');
});
test('超过内联阈值时完成 Files 上传并引用 ACTIVE 文件', async () => {
  const f = fixture({ fetch: (row, response) => {
    if (row.url.endsWith('/upload/v1beta/files')) return response({}, 200, { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload-session' });
    if (row.url.endsWith('/upload-session')) return response({ file: { name: 'files/test', uri: 'https://generativelanguage.googleapis.com/v1beta/files/test', mimeType: 'video/mp4', state: 'ACTIVE' } });
    return response({ candidates: [{ content: { parts: [{ text: '视频理解已完成' }] } }] });
  } });
  const message = f.message({ dataUrl: 'data:video/mp4;base64,' + Buffer.alloc(9 * 1024 * 1024).toString('base64'), mime: 'video/mp4' });
  await f.api.analyzeMessage(f.chat, message);
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[1].body.size, 9 * 1024 * 1024);
  assert.match(f.requests[2].body.contents[0].parts[0].fileData.fileUri, /files\/test$/);
});
test('取消和删除中的请求不会回写已删除消息，重复点击合并一次请求', async () => {
  let finish;
  const f = fixture({ fetch: (row, response) => new Promise(resolve => { finish = () => resolve(response({ candidates: [{ content: { parts: [{ text: '旧响应' }] } }] })); }) });
  const message = f.message();
  const a = f.api.analyzeMessage(f.chat, message), b = f.api.analyzeMessage(f.chat, message);
  await new Promise(resolve => setImmediate(resolve));
  f.chat.history = []; finish();
  await assert.rejects(a); await assert.rejects(b);
  assert.equal(f.requests.length, 1); assert.equal(f.writes.length, 0);
  const controller = new AbortController(); controller.abort();
  const canceled = f.message();
  await assert.rejects(f.api.analyzeMessage(f.chat, canceled, { signal: controller.signal }), { name: 'AbortError' });
});
test('模型列表分页、手选标识与只支持生成的方法', async () => {
  const f = fixture({ fetch: (row, response) => row.url.includes('pageToken=')
    ? response({ models: [{ name: 'models/second', displayName: '第二个', supportedGenerationMethods: ['generateContent'] }] })
    : response({ models: [{ name: 'models/first', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'page two' }) });
  const models = await f.api.fetchModels(f.api.getConfig());
  assert.deepEqual(Array.from(models, model => model.id), ['first', 'second']);
  assert.ok(!f.requests.some(request => request.url.includes('private-test-key')));
});
test('单聊备份重新编号媒体引用；删除后只清理没有引用的文件', async () => {
  const f = fixture(); const message = f.message({ dataUrl: 'data:video/mp4;base64,AQID' });
  const backup = JSON.parse(JSON.stringify(await f.api.exportMedia(['a'])));
  const imported = structuredClone(f.chat); imported.id = 'b';
  f.state.chats.b = imported;
  await f.api.importMedia(backup, imported);
  assert.notEqual(imported.history[0].video.mediaId, message.video.mediaId);
  assert.equal((await f.api.exportMedia(['b']))[0].dataUrl, 'data:video/mp4;base64,AQID');
  f.chat.history = [];
  await f.api.prune();
  assert.equal(f.records.size, 1);
  assert.ok(f.records.has(imported.history[0].video.mediaId));
});
test('片段重新解析向 Google 传入起止位置，保留整段缓存', async () => {
  const f = fixture(); const message = f.message();
  await f.api.analyzeMessage(f.chat, message);
  const original = message.video.analysis;
  const range = f.api.segment('00:10–00:30', 40);
  await f.api.analyzeMessage(f.chat, message, { force: true, segment: range });
  assert.equal(message.video.analysis, original);
  assert.equal(message.video.followups.length, 1);
  assert.equal(f.requests[1].body.contents[0].parts[0].videoMetadata.startOffset, '10s');
  assert.equal(f.requests[1].body.contents[0].parts[0].videoMetadata.endOffset, '30s');
  assert.match(message.content, /补充查看 0:10–0:30/);
  assert.throws(() => f.api.segment('00:30-00:10', 40), /起止时间/);
  assert.throws(() => f.api.segment('00:10-00:70', 80), /秒数/);
});
test('仅删除视频引用时安排媒体清理，普通聊天和解析保存不扫描全部历史', () => {
  const f = fixture(); f.initialize(); const message = f.message();
  let scheduled = 0; const transaction = { on(name) { assert.equal(name, 'complete'); scheduled++; } };
  f.hooks.updating({ history: [{ ...message, content: '新解析结果' }] }, 'a', f.chat, transaction);
  f.hooks.updating({ 'history.0.video.analysis.text': '新结果' }, 'a', f.chat, transaction);
  f.hooks.deleting('b', { history: [{ role: 'user', content: '普通消息' }] }, transaction);
  assert.equal(scheduled, 0);
  f.hooks.updating({ history: [] }, 'a', f.chat, transaction);
  assert.equal(scheduled, 1);
  f.hooks.deleting('a', f.chat, transaction);
  assert.equal(scheduled, 2);
});
test('视频卡片自带删除入口：操作区红字按钮与海报右上角 ×，确认后彻底删除并清附件', async () => {
  const f = fixture(); const message = f.message();
  const bubble = renderBubble(f, message);
  const buttons = bubble.querySelectorAll('[data-cv-action=delete]');
  assert.equal(buttons.length, 2);
  assert.equal(buttons.find(b => b.tagName === 'BUTTON' && b.textContent.trim() === '删除视频')?.getAttribute('aria-label'), null);
  assert.equal(bubble.querySelector('.cv-card-delete')?.getAttribute('aria-label'), '删除视频');
  assert.match(f.api.renderCard(message), /删除视频/);
  await buttons.find(b => b.textContent.trim() === '删除视频').click();
  assert.equal(f.confirms.length, 1);
  assert.equal(f.confirms[0].title, '删除视频');
  assert.match(f.confirms[0].message, /视频文件都会一起删除|无法恢复/);
  assert.equal(f.confirms[0].options.confirmButtonClass, 'btn-danger');
  assert.deepEqual(f.sharedDeletes, [{ timestamps: [message.timestamp], erase: true }]);
  assert.equal(f.chat.history.includes(message), false);
  assert.deepEqual(f.attachmentDeletes, [message.video.mediaId]);
  assert.equal(f.records.has(message.video.mediaId), false);
});
test('海报右上角 × 同样触发删除', async () => {
  const f = fixture(); const message = f.message();
  const bubble = renderBubble(f, message);
  await bubble.querySelector('.cv-card-delete').click();
  assert.equal(f.confirms[0].title, '删除视频');
  assert.equal(f.chat.history.includes(message), false);
  assert.deepEqual(f.attachmentDeletes, [message.video.mediaId]);
});
test('删除确认框点取消时消息与附件都不动', async () => {
  const f = fixture(); const message = f.message();
  f.setConfirmResult(false);
  const bubble = renderBubble(f, message);
  await bubble.querySelectorAll('[data-cv-action=delete]')[1].click();
  assert.equal(f.confirms.length, 1);
  assert.equal(f.sharedDeletes.length, 0);
  assert.equal(f.chat.history.includes(message), true);
  assert.equal(f.attachmentDeletes.length, 0);
  assert.equal(f.records.has(message.video.mediaId), true);
});
test('共享删除被取消时不删附件', async () => {
  const f = fixture(); const message = f.message();
  f.setSharedDeleteCancelled(true);
  const bubble = renderBubble(f, message);
  await bubble.querySelectorAll('[data-cv-action=delete]')[1].click();
  assert.equal(f.confirms.length, 1);
  assert.deepEqual(f.sharedDeletes, [{ timestamps: [message.timestamp], erase: true }]);
  assert.equal(f.chat.history.includes(message), true);
  assert.equal(f.attachmentDeletes.length, 0);
  assert.equal(f.records.has(message.video.mediaId), true);
});
test('删除正在解析的视频先取消解析任务，再删消息与附件', async () => {
  const f = fixture({ fetch: (row, response) => new Promise((resolve, reject) => {
    row.request.signal?.addEventListener('abort', () => reject(new DOMException('已取消', 'AbortError')));
  }) });
  const message = f.message();
  const analyzing = f.api.analyzeMessage(f.chat, message);
  await new Promise(resolve => setImmediate(resolve));
  const bubble = renderBubble(f, message);
  await bubble.querySelectorAll('[data-cv-action=delete]')[1].click();
  await assert.rejects(analyzing, /已取消视频解析/);
  assert.equal(f.chat.history.includes(message), false);
  assert.deepEqual(f.attachmentDeletes, [message.video.mediaId]);
});

const gatewayConfig = { provider: 'gateway', endpoint: 'https://api.yuangu.dpdns.org', apiKey: 'gw-test-key', model: 'Qwen/Qwen3.5-35B-A3B', mode: 'frames' };
const openAiReply = text => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
test('网关配置校验：模型可带斜杠，地址归一化去掉 /v1/chat/completions', () => {
  const f = fixture();
  const valid = f.api.validate({ ...gatewayConfig, endpoint: 'https://api.yuangu.dpdns.org/v1/chat/completions' });
  assert.equal(valid.provider, 'gateway');
  assert.equal(valid.endpoint, 'https://api.yuangu.dpdns.org');
  assert.equal(valid.model, 'Qwen/Qwen3.5-35B-A3B');
  assert.equal(f.api.gatewayEndpoint('https://api.yuangu.dpdns.org/v1/'), 'https://api.yuangu.dpdns.org');
  assert.throws(() => f.api.validate({ ...gatewayConfig, apiKey: '' }), /网关密钥/);
  assert.throws(() => f.api.validate({ ...gatewayConfig, model: 'bad model!' }), /模型名称格式/);
  assert.throws(() => f.api.validate({ ...gatewayConfig, endpoint: 'https://api.yuangu.dpdns.org/?key=secret' }), /密钥参数/);
  // 旧配置没有 provider 时仍默认走 Google，不影响已有用户。
  assert.equal(f.api.getConfig().provider, 'google');
});
test('帧分批：6 张一批，48 帧分 8 批；OpenAI 文本解析支持字符串与数组', () => {
  const f = fixture();
  const lens = [];
  for (const batch of f.api.frameBatches([1, 2, 3, 4, 5, 6, 7], 6)) lens.push(batch.length);
  assert.deepEqual(lens, [6, 1]);
  assert.equal(f.api.frameBatches(Array.from({ length: 48 }, (_, i) => i)).length, 8);
  assert.equal(f.api.frameBatches([]).length, 0);
  assert.equal(f.api.gatewayResponseText(openAiReply('画面描述')), '画面描述');
  assert.equal(f.api.gatewayResponseText({ choices: [{ message: { content: [{ type: 'text', text: '第一' }, { type: 'text', text: '第二' }] }, finish_reason: 'stop' }] }), '第一第二');
  assert.throws(() => f.api.gatewayResponseText(openAiReply('')), /没有返回/);
  assert.throws(() => f.api.gatewayResponseText({ choices: [{ message: { content: '一半' }, finish_reason: 'length' }] }), /截断/);
});
test('网关解析：抽帧发给 /v1/chat/completions，Bearer 密钥，上下文只写仅画面观察', async () => {
  const f = fixture({ config: gatewayConfig, fetch: (row, response) => response(openAiReply('0:01 有人走进房间，0:03 拿起水杯。')) });
  const message = f.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await f.api.analyzeMessage(f.chat, message);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, 'https://api.yuangu.dpdns.org/v1/chat/completions');
  assert.equal(f.requests[0].request.headers.Authorization, 'Bearer gw-test-key');
  assert.equal(f.requests[0].body.model, 'Qwen/Qwen3.5-35B-A3B');
  const parts = f.requests[0].body.messages[0].content;
  assert.equal(parts.filter(p => p.type === 'image_url').length, 2);
  assert.ok(parts.every(p => p.type !== 'image_url' || p.image_url.url.startsWith('data:image/jpeg;base64,')));
  assert.match(message.video.analysis.text, /走进房间/);
  assert.equal(message.video.analysis.provider, 'gateway');
  assert.equal(message.video.analysis.sampled, 2);
  assert.match(f.api.content(message), /仅画面采样，无音轨/);
  assert.ok(!JSON.stringify(f.writes).includes('data:video'));
});
test('网关主模型 502 时换 122B 重试一次；401 不重试直接报错', async () => {
  let calls = 0;
  const f = fixture({ config: gatewayConfig, fetch: (row, response) => {
    calls++;
    if (row.body.model === 'Qwen/Qwen3.5-35B-A3B') return response({ error: { message: 'bad gateway' } }, 502);
    return response(openAiReply('备用模型看到的画面。'));
  } });
  const message = f.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await f.api.analyzeMessage(f.chat, message);
  assert.equal(calls, 2);
  assert.equal(f.requests[1].body.model, 'Qwen/Qwen3.5-122B-A10B');
  assert.match(message.video.analysis.text, /备用模型/);

  const g = fixture({ config: gatewayConfig, fetch: (row, response) => response({ error: { message: 'invalid key' } }, 401) });
  const denied = g.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await assert.rejects(g.api.analyzeMessage(g.chat, denied), /401/);
  assert.equal(g.requests.length, 1);
  assert.equal(denied.video.analysis, undefined);
  assert.match(g.api.content(denied), /不能声称已经看过/);
});
test('网关多批描述会汇总成一段；单批不调汇总', async () => {
  // 28 秒视频约 14 帧 → 3 批（6/6/2）→ 3 次描述 + 1 次汇总。
  const seen = [];
  const f = fixture({ config: gatewayConfig, videoDuration: 28, fetch: (row, response) => {
    seen.push(row.body);
    const isSummary = typeof row.body.messages[0].content === 'string' && row.body.messages[0].content.includes('合并成一段');
    return response(openAiReply(isSummary ? '汇总后的完整视频记录。' : `第 ${seen.length} 批画面描述。`));
  } });
  const message = f.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await f.api.analyzeMessage(f.chat, message);
  assert.equal(message.video.analysis.sampled, 14);
  assert.equal(seen.length, 4);
  assert.equal(seen.filter(b => b.messages[0].content.some?.(p => p.type === 'image_url')).length, 3);
  assert.match(seen[3].messages[0].content, /合并成一段/);
  assert.match(message.video.analysis.text, /汇总后的完整视频记录/);
  // 4 秒视频只有 2 帧，单批，不汇总。
  const g = fixture({ config: gatewayConfig, fetch: (row, response) => response(openAiReply('单批画面描述。')) });
  const short = g.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await g.api.analyzeMessage(g.chat, short);
  assert.equal(g.requests.length, 1);
  assert.match(short.video.analysis.text, /单批画面描述/);
});

const pgbridgeConfig = { provider: 'pgbridge', endpoint: 'https://aistudio-pg-bridge-7xv7.onrender.com', apiKey: 'pg-test-key', model: 'gemini-3.8-flash', mode: 'frames' };
test('PG 桥配置校验：地址归一化去掉 /v1/chat/completions，默认模型 gemini-3.8-flash', () => {
  const f = fixture();
  const valid = f.api.validate({ ...pgbridgeConfig, endpoint: 'https://aistudio-pg-bridge-7xv7.onrender.com/v1/chat/completions' });
  assert.equal(valid.provider, 'pgbridge');
  assert.equal(valid.endpoint, 'https://aistudio-pg-bridge-7xv7.onrender.com');
  assert.equal(valid.model, 'gemini-3.8-flash');
  assert.equal(f.api.PGBRIDGE_DEFAULT_ENDPOINT, 'https://aistudio-pg-bridge-7xv7.onrender.com');
  assert.equal(f.api.PGBRIDGE_DEFAULT_MODEL, 'gemini-3.8-flash');
  assert.throws(() => f.api.validate({ ...pgbridgeConfig, apiKey: '' }), /PG 桥密钥/);
});
test('PG 桥解析：走同一条抽帧路，403 同模型重试一次、不换 Qwen；401 不重试', async () => {
  let calls = 0;
  const f = fixture({ config: pgbridgeConfig, fetch: (row, response) => {
    calls++;
    if (calls === 1) return response({ error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } }, 403);
    return response(openAiReply('PG 桥看到一只猫。'));
  } });
  const message = f.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await f.api.analyzeMessage(f.chat, message);
  assert.equal(calls, 2);
  assert.equal(f.requests[0].url, 'https://aistudio-pg-bridge-7xv7.onrender.com/v1/chat/completions');
  assert.equal(f.requests[0].request.headers.Authorization, 'Bearer pg-test-key');
  assert.equal(f.requests[1].body.model, 'gemini-3.8-flash');
  assert.equal(message.video.analysis.provider, 'pgbridge');
  assert.match(message.video.analysis.text, /看到一只猫/);

  const g = fixture({ config: pgbridgeConfig, fetch: (row, response) => response({ error: { message: 'invalid key' } }, 401) });
  const denied = g.message({ dataUrl: 'data:video/mp4;base64,AQID', mime: 'video/mp4' });
  await assert.rejects(g.api.analyzeMessage(g.chat, denied), /401/);
  assert.equal(g.requests.length, 1);
});
