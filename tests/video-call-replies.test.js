const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function node(tag = 'div') {
  const listeners = new Map();
  const classes = new Set();
  return {
    tag, style: {}, dataset: {}, children: [], className: '', textContent: '',
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name)
    },
    set innerHTML(value) {
      this.children = [];
      if (value.startsWith('<em>')) this.appendChild(node('em'));
    },
    setAttribute() {},
    appendChild(child) {
      child.remove = () => this.children.splice(this.children.indexOf(child), 1);
      this.children.push(child);
    },
    querySelector(selector) {
      const stamp = /^\[data-timestamp="(.*)"\]$/.exec(selector)?.[1];
      return this.children.find(child => stamp
        ? String(child.dataset.timestamp) === stamp
        : selector.startsWith('.') ? child.className.split(' ').includes(selector.slice(1)) : child.tag === selector) || null;
    },
    addEventListener(event, handler) { listeners.set(event, handler); },
    click() { return listeners.get('click')?.(); }
  };
}

const flush = () => new Promise(setImmediate);
const narration = content => ({ type: 'narration', content });
const dialogue = content => ({ type: 'dialogue', content });
const completion = content => ({ choices: [{ message: { content } }] });
const success = data => ({ ok: true, json: async () => data });

function fixture({ interleavedMode = false, gemini = false, isGroupCall = false } = {}) {
  const nodes = new Map();
  const document = {
    createElement: node,
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, node());
      return nodes.get(id);
    },
    querySelector(selector) { return this.getElementById('video-call-main').querySelector(selector); },
    addEventListener() {}
  };
  const chat = {
    id: 'c', name: '角色', isGroup: isGroupCall,
    settings: { enableTts: true, myNickname: '用户' },
    history: [], videoOptimization: { interleavedMode }
  };
  const replies = [];
  const requests = [];
  const records = [];
  const summaries = [];
  const spoken = [];
  const cancelled = [];
  const alerts = [];
  const context = vm.createContext({
    document, AbortController,
    state: {
      activeChatId: chat.id, chats: { [chat.id]: chat }, worldBooks: [], globalSettings: {},
      apiConfig: { proxyUrl: gemini ? 'https://gemini.invalid' : 'https://compatible.invalid', model: 'mock', apiKey: 'mock' }
    },
    GEMINI_API_URL: 'https://gemini.invalid',
    getRandomValue: value => value,
    fetch: async (_url, request) => {
      requests.push({ body: JSON.parse(request.body), signal: request.signal });
      assert.ok(replies.length, 'each request must have a test response');
      return replies.shift()(request);
    },
    db: { callRecords: { add: async record => records.push(record) }, chats: { put: async () => {} } },
    console: { log() {}, warn() {}, error() {} },
    getMemoryContextForPrompt: () => '',
    defaultAvatar: '', defaultMyGroupAvatar: '',
    showScreen: id => document.getElementById(id).classList.add('active'),
    showCustomConfirm: async () => true,
    showCustomAlert: async () => {},
    alert: text => alerts.push(text),
    addEventListener() {},
    addLongPressListener: (element, handler) => { element.longPress = handler; },
    openChat() {},
    triggerAiResponse() {},
    stopTtsQueue() {},
    setInterval: () => 1, clearInterval() {}, setTimeout() {}, clearTimeout() {},
    ttsProvider: { voiceId: () => 'mock-voice' },
    playVideoCallPureTTS: (text, _voiceId, _id, timestamp) => spoken.push({ text, timestamp }),
    cancelCallMessageTts: (_id, timestamp) => cancelled.push(timestamp),
    summarizeCallTranscript: (_id, text) => summaries.push(text)
  });
  context.window = context;
  for (const file of [
    'modules/ai/context-and-uploads.js', 'modules/ai/response-parser.js',
    'modules/video-voice-call.js', 'modules/ai/response-actions.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  const call = context.videoCallState;
  Object.assign(call, {
    isActive: true, activeChatId: chat.id, initiator: 'user', startTime: Date.now(),
    isGroupCall, participants: [{ id: 'p', name: chat.name, originalName: chat.name }]
  });
  const feed = document.getElementById('video-call-main');
  return {
    context, chat, call, feed, replies, requests, records, summaries, spoken, cancelled, alerts,
    reply: content => replies.push(() => success(completion(content))),
    send: text => context.triggerAiInCallAction(text),
    text: () => feed.children.filter(child => child.className.includes('call-message-bubble')).map(child => child.textContent),
    error: () => feed.querySelector('.video-call-reply-error')
  };
}

for (const interleavedMode of [false, true]) {
  test(`视频开场、多轮纯文本、旁白顺序和朗读，穿插=${interleavedMode}`, async () => {
    const f = fixture({ interleavedMode });
    const opening = [narration('点头'), dialogue('你好'), narration('挥手'), dialogue('听得见吗？')];
    f.reply(JSON.stringify(opening));
    f.context.startVideoCall();
    await flush();
    assert.deepEqual(f.text(), interleavedMode ? ['点头', '你好', '挥手', '听得见吗？'] : ['点头 挥手', '你好', '听得见吗？']);
    assert.match(f.requests[0].body.messages[0].content, /刚刚接听/);
    f.reply('我一直都在。');
    await f.send('还在吗？');
    assert.equal(f.text().at(-1), '我一直都在。');
    assert.deepEqual(JSON.parse(f.requests[1].body.messages.find(message => message.role === 'assistant').content), opening);
    assert.ok(!f.requests[1].body.messages.some(message => message.content.includes('按下了接听键')));
    assert.equal(f.requests[1].body.messages.at(-1).content, '还在吗？');
    assert.match(f.requests[1].body.messages[0].content, /回应用户最新的发言/);
    f.reply(JSON.stringify([{ type: 'text', content: '当然。' }]));
    await f.send('能听见我吗？');
    assert.equal(f.text().at(-1), '当然。');
    assert.deepEqual(f.spoken.map(item => item.text), ['你好', '听得见吗？', '我一直都在。', '当然。']);
  });
}

test('视频回包只显示有效片段，并清理纯文本前面的思考', async () => {
  const f = fixture();
  f.reply('[{"type":"dialogue","content":"听得到"}, {broken}, null, {"type":"thought_chain_block","content":"内部"}, {"type":"dialogue","content":" "}]');
  await f.send();
  f.reply('<thinking>内部</thinking>我在。');
  await f.send('在吗？');
  f.reply([{ type: 'text', text: '是的。' }, { type: 'reasoning', text: '内部' }]);
  await f.send('确定？');
  assert.deepEqual(f.text(), ['听得到', '在吗？', '我在。', '确定？', '是的。']);
});

test('Gemini 视频使用多段正文与结构化历史，忽略思考和空回包', async () => {
  const f = fixture({ gemini: true });
  f.replies.push(() => success({ candidates: [{ content: { parts: [
    { thought: true, text: '内部' }, { text: '你' }, { text: '好。' }
  ] } }] }));
  await f.send();
  assert.deepEqual(f.text(), ['你好。']);
  f.replies.push(() => success({ candidates: [] }));
  await f.send('请继续。');
  assert.match(f.error().children[0].textContent, /没有返回可显示/);
  const contents = f.requests[1].body.contents;
  assert.deepEqual(JSON.parse(contents.find(item => item.role === 'model' && item.parts[0].text.startsWith('[')).parts[0].text), [dialogue('你好。')]);
  assert.equal(contents.filter(item => item.parts[0].text.includes('# 你的任务')).length, 1);
  assert.equal(f.call.callHistory.length, 2);
});

test('HTTP 失败和无效回包可以重试，用户气泡和朗读只出现一次', async () => {
  const f = fixture();
  f.replies.push(() => ({ ok: false, status: 503 }));
  await f.send('听得见吗？');
  assert.match(f.error().children[0].textContent, /HTTP 503/);
  f.reply('[{"type":');
  await f.error().children[1].click();
  assert.match(f.error().children[0].textContent, /没有返回可显示/);
  f.reply('听得见。');
  await f.error().children[1].click();
  assert.equal(f.error(), null);
  assert.deepEqual(f.text(), ['听得见吗？', '听得见。']);
  assert.deepEqual(f.spoken.map(item => item.text), ['听得见。']);
  assert.ok(f.requests.every(request => request.body.messages.at(-1).content === '听得见吗？'));
});

test('从重生成入口发起请求，失败保留旧回复，成功后只替换本轮', async () => {
  const f = fixture();
  f.reply('开场');
  await f.send();
  f.reply(JSON.stringify([narration('抬头'), dialogue('旧回复')]));
  await f.send('你好？');
  const old = f.text();
  f.reply(' ');
  await f.context.handleRegenerateCallResponse();
  assert.deepEqual(f.text().slice(0, -1), old);
  assert.equal(f.cancelled.length, 0);
  f.reply(JSON.stringify([narration('微笑'), dialogue('新回复')]));
  await f.error().children[1].click();
  assert.deepEqual(f.text(), ['开场', '你好？', '微笑', '新回复']);
  assert.ok(f.cancelled.includes(f.spoken.find(item => item.text === '旧回复').timestamp));
  assert.ok(f.requests.slice(-2).every(request => !JSON.stringify(request.body.messages).includes('旧回复')));
});

test('请求超时后恢复发言按钮，并可重试原来的发言', async () => {
  const f = fixture();
  let timeout;
  f.context.setTimeout = callback => { timeout = callback; return 1; };
  f.replies.push(request => new Promise((_resolve, reject) => {
    request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
  }));
  const pending = f.send('能听见吗？');
  await flush();
  timeout();
  await pending;
  assert.match(f.error().children[0].textContent, /请求超时/);
  assert.equal(f.context.document.getElementById('user-speak-btn').disabled, false);
  f.reply('听见了。');
  await f.error().children[1].click();
  assert.deepEqual(f.text(), ['能听见吗？', '听见了。']);
});

test('编辑合并旁白、删除对白会影响下一轮和保存后的记录，摄像头只留文字', async () => {
  const f = fixture();
  f.chat.videoOptimization.enableRealCamera = true;
  f.context.getLastCameraCapture = () => 'data:image/jpeg;base64,TESTFRAME';
  f.reply(JSON.stringify([narration('抬头'), dialogue('删掉我'), narration('微笑')]));
  await f.send('看这里');
  const [, merged, remove] = f.feed.children;
  merged.longPress();
  f.context.showCustomPrompt = async (_title, _description, initial) => {
    assert.equal(initial, '抬头 微笑');
    return '挥手';
  };
  await f.context.openCallMessageEditor();
  remove.longPress();
  await f.context.deleteCallMessage();
  f.reply('看到了。');
  await f.send('看见了吗？');
  const messages = f.requests.at(-1).body.messages;
  assert.deepEqual(JSON.parse(messages.find(message => message.role === 'assistant').content), [narration('挥手')]);
  assert.equal(messages.flatMap(message => message.content).filter(item => item.type === 'image_url').length, 1);
  await f.context.endVideoCall();
  const saved = JSON.stringify(f.records[0]);
  assert.match(saved, /看这里/);
  assert.match(saved, /\[旁白\] 挥手/);
  assert.doesNotMatch(saved, /抬头|微笑|删掉我|TESTFRAME/);
  assert.match(f.summaries[0], /角色: 看到了。/);
});

test('挂断会取消请求，迟到回包无法进入下一次通话', async () => {
  const f = fixture();
  let complete;
  f.replies.push(() => new Promise(resolve => { complete = resolve; }));
  const pending = f.send('旧通话');
  await flush();
  assert.equal(f.context.document.getElementById('user-speak-btn').disabled, true);
  await f.context.endVideoCall();
  assert.equal(f.requests[0].signal.aborted, true);
  Object.assign(f.call, { activeChatId: f.chat.id, initiator: 'user' });
  f.reply('新通话');
  f.context.startVideoCall();
  complete(success(completion('迟到的答复')));
  await pending;
  await flush();
  assert.deepEqual(f.text(), ['新通话']);
  assert.deepEqual(f.spoken.map(item => item.text), ['新通话']);
  assert.equal(f.context.document.getElementById('user-speak-btn').disabled, false);
});

test('群视频继续使用 name/speech 协议，语音继续支持纯文本', async () => {
  const group = fixture({ isGroupCall: true });
  group.reply(JSON.stringify([{ name: '角色', speech: '群视频回复' }]));
  await group.send();
  assert.equal(group.call.callHistory[0].content, '角色: 群视频回复');
  const voice = fixture();
  Object.assign(voice.context.voiceCallState, { isActive: true, activeChatId: voice.chat.id, initiator: 'user' });
  voice.reply('语音回复');
  await voice.context.triggerAiInVoiceCallAction();
  assert.equal(voice.context.voiceCallState.callHistory[0].content, '语音回复');
  assert.deepEqual(voice.spoken.map(item => item.text), ['语音回复']);
});
