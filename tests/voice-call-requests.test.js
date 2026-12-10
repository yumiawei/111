const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const reply = (type, decision) => JSON.stringify([{ type, decision }]);
const voiceRequest = reply('voice_call_request');
const videoRequest = reply('video_call_request');
const accept = reply('voice_call_response', 'accept');

function fixture() {
  const elements = new Map();
  const screens = new Set();
  const requests = [];
  const notices = [];
  const timers = new Map();
  const a = { id: 'a', name: '甲', settings: {}, history: [] };
  const b = { id: 'b', name: '乙', settings: {}, history: [] };
  const state = {
    chats: { a, b }, activeChatId: a.id, globalSettings: {},
    apiConfig: { model: 'mock', proxyUrl: 'https://mock.invalid', apiKey: 'test' },
    worldBooks: []
  };
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        style: {}, dataset: {}, setAttribute() {},
        classList: { add: key => classes.add(key), remove: key => classes.delete(key), contains: key => classes.has(key) },
        querySelector: element
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({
    state, AbortController, defaultAvatar: '', GEMINI_API_URL: 'https://gemini.invalid',
    document: { getElementById: element, querySelector: element, addEventListener() {} },
    addEventListener() {},
    db: { chats: { put: async () => {} } },
    RemarkNames: { callDeclined: chat => `${chat.name}拒绝了语音通话` },
    renderChatInterface() {},
    showScreen: id => {
      for (const screen of screens) element(screen).classList.remove('active');
      element(id).classList.add('active');
      screens.add(id);
    },
    showToast: text => notices.push(text),
    setTimeout: (callback, ms) => {
      const id = Symbol();
      timers.set(id, { callback, ms });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    console: { log() {}, warn() {}, error() {} },
    getGeminiResponseText: data => data.choices[0].message.content,
    fetch: (_url, init) => new Promise((resolve, reject) => {
      requests.push({
        signal: init.signal,
        resolve: content => resolve(new Response(JSON.stringify({ choices: [{ message: { content } }] }))),
        reject
      });
    }),
    GenerationAdjustments: { isBusy: () => false }
  });
  context.window = context;
  const bundle = read('modules/ai/trigger-response.js');
  const branches = bundle.slice(bundle.indexOf("          case 'video_call_request':"), bundle.indexOf("          case 'group_call_request':"));
  vm.runInContext([
    read('modules/ai/response-parser.js'),
    read('modules/video-voice-call.js'),
    `function applyReply(raw, chat) {
      const chatId = chat.id;
      for (const msgData of parseAiResponse(raw)) switch (msgData.type) { ${branches} }
    }`
  ].join('\n'), context);
  const modal = element('incoming-call-modal');
  return { context, state, a, b, requests, timers, notices, modal, active: id => element(id).classList.contains('active') };
}

test('取消拨出后其他角色可来电，迟到的接听结果不会替换新来电', async () => {
  const f = fixture();
  const outgoing = f.context.handleInitiateVoiceCall();
  assert.equal(f.active('outgoing-call-screen'), true);
  f.context.cancelOutgoingCall();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(f.context.voiceCallState.isAwaitingResponse, false);
  assert.equal(f.active('chat-interface-screen'), true);
  assert.deepEqual(f.a.history, []);

  f.context.applyReply(voiceRequest, f.b);
  f.requests[0].resolve(accept);
  await outgoing;
  assert.equal(f.context.voiceCallState.activeChatId, f.b.id);
  assert.equal(f.context.voiceCallState.isAwaitingResponse, true);
  assert.equal(f.context.voiceCallState.isActive, false);
  assert.equal(f.modal.dataset.callType, 'voice');
  assert.equal(f.modal.classList.contains('visible'), true);

  f.context.applyReply(videoRequest, f.b);
  assert.equal(f.modal.dataset.callType, 'video');
  assert.equal(f.context.voiceCallState.isAwaitingResponse, false);
  assert.equal(f.context.videoCallState.isAwaitingResponse, true);
});

test('聊天正在生成时拨语音不会创建等待状态或请求', async () => {
  const f = fixture();
  f.context.GenerationAdjustments.isBusy = id => id === f.a.id;
  await f.context.handleInitiateVoiceCall();
  assert.equal(f.context.voiceCallState.isAwaitingResponse, false);
  assert.equal(f.requests.length, 0);
  assert.equal(f.active('outgoing-call-screen'), false);
  assert.match(f.notices[0], /生成结束/);
  f.context.applyReply(voiceRequest, f.b);
  assert.equal(f.modal.classList.contains('visible'), true);
});

test('无效决策或 API 异常都会释放语音等待', async () => {
  for (const settle of [request => request.resolve(reply('text')), request => request.reject(new Error('network'))]) {
    const f = fixture();
    const outgoing = f.context.handleInitiateVoiceCall();
    settle(f.requests[0]);
    await outgoing;
    assert.equal(f.context.voiceCallState.isAwaitingResponse, false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.active('chat-interface-screen'), true);
    f.context.applyReply(voiceRequest, f.b);
    assert.equal(f.modal.classList.contains('visible'), true);
  }
});

test('角色拒绝后保留拒接消息，下一位角色仍可拨入', async () => {
  const f = fixture();
  const outgoing = f.context.handleInitiateVoiceCall();
  f.requests[0].resolve(reply('voice_call_response', 'reject'));
  await outgoing;
  assert.equal(f.context.voiceCallState.isAwaitingResponse, false);
  assert.equal(f.a.history.length, 1);
  assert.equal(f.a.history[0].content, '甲拒绝了语音通话');
  f.context.applyReply(voiceRequest, f.b);
  assert.equal(f.modal.classList.contains('visible'), true);
});

test('等待超时后能重新拨出，旧回复不能结束新请求', async () => {
  const f = fixture();
  const outgoing = f.context.handleInitiateVoiceCall();
  const [{ callback, ms }] = f.timers.values();
  assert.equal(ms, 90_000);
  callback();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(f.context.voiceCallState.isAwaitingResponse, false);
  assert.match(f.notices[0], /超时/);

  f.state.activeChatId = f.b.id;
  const retry = f.context.handleInitiateVoiceCall();
  f.requests[0].resolve(accept);
  await outgoing;
  assert.equal(f.context.voiceCallState.activeChatId, f.b.id);
  assert.equal(f.context.voiceCallState.isAwaitingResponse, true);
  assert.equal(f.requests[1].signal.aborted, false);
  f.context.cancelOutgoingCall();
  f.requests[1].reject(new Error('aborted'));
  await retry;
});
