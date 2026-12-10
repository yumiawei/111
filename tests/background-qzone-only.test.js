const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function fixture({ global = false, override, group = false, actions = [], duringFetch } = {}) {
  const requests = [], notifications = [], errors = [], posts = new Map(), writtenChats = [];
  const chat = {
    id: 'a', name: '小林', originalName: '林', isGroup: group,
    settings: { backgroundQzoneOnly: override, enableBackgroundActivity: true, aiPersona: '喜欢散步',
      enableViewMyPhoneInBackground: true, viewMyPhoneChance: 100, enableViewMyPhone: true },
    members: [{ id: 'member', originalName: '林', groupNickname: '小林', persona: '喜欢散步' }],
    relationship: { status: 'friend' }, status: { text: '在线' }, unreadCount: 7,
    history: [{ role: 'user', content: '上次聊天', timestamp: 1 }]
  };
  const state = { activeChatId: null, globalSettings: { enableBackgroundActivity: true, backgroundQzoneOnly: global },
    chats: { a: chat }, worldBooks: [], qzoneSettings: { nickname: '我' }, userStickers: [],
    apiConfig: { proxyUrl: 'https://mock.invalid', apiKey: 'test-only', model: 'test' } };
  const chain = { orderBy() { return this; }, reverse() { return this; }, limit() { return this; }, toArray: async () => [] };
  let nextPostId = 10, indicator = 0;
  const c = vm.createContext({ state, Date, JSON, Math, Set, Map,
    console: { log() {}, warn() {}, error: (...args) => errors.push(args.map(String).join(' ')) },
    document: { getElementById: () => ({ classList: { contains: () => false } }) },
    db: {
      qzonePosts: { ...chain, get: async id => posts.get(id), add: async post => { posts.set(nextPostId, { ...post, id: nextPostId }); return nextPostId++; },
        update: async (id, changes) => Object.assign(posts.get(id), changes) },
      userWallet: { get: async () => null }, chats: { put: async row => writtenChats.push(row.id) },
      npcs: { toArray: async () => [] }
    },
    GEMINI_API_URL: 'https://gemini.invalid', toGeminiRequestData: () => ({}),
    fetch: async (url, options) => {
      requests.push({ url, ...JSON.parse(options.body) });
      duringFetch?.(state, chat);
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(actions) } }] }) };
    },
    filterHistoryWithDoNotSendRules: async rows => rows,
    filterVisiblePostsForAI: rows => rows, buildIntelligentSummaryContext: async () => '',
    getMemoryContextForPrompt: () => '', getWeatherContextForPrompt: async () => '',
    getStickerContextForPrompt: () => '', getGroupStickerContextForPrompt: () => '',
    getDisplayNameInGroup: (chat, name) => name,
    parseAiResponse: JSON.parse, setAvatarActingState() {}, renderChatList() {}, renderQzonePosts() {},
    showNotification: (...args) => notifications.push(args), updateUnreadIndicator: () => indicator++, unreadPostsCount: 0,
    processMentions: text => text,
    CharacterIdentity: {
      buildContext: () => '\n角色身份信息', prepare: async (chat, action) => { action.actorId ||= 'member'; return true; },
      member: (chat, action) => chat.members.find(member => member.id === action.actorId || member.originalName === action.name),
      commentFields: action => ({ commenterId: action.actorId }),
      addLike: (post, id, name) => { post.likes.push(name); return true; }
    }
  });
  c.window = c;
  for (const file of ['modules/chat/remark-names.js', 'modules/background-activity.js', 'modules/ai/inactive-character-actions.js', 'modules/ai/group-actions.js']) vm.runInContext(read(file), c);
  return { c, state, chat, requests, notifications, errors, posts, writtenChats, indicator: () => indicator,
    run: async () => {
      await (group ? c.triggerGroupAiAction('a') : c.triggerInactiveAiAction('a'));
      assert.deepEqual(errors, [], '后台执行不应静默失败');
    } };
}

test('旧角色跟随全局；角色的显式开启和关闭都优先于全局', () => {
  for (const global of [false, true]) {
    for (const override of [undefined, null, false, true]) {
      const f = fixture({ global, override });
      assert.equal(f.c.isBackgroundQzoneOnly(f.chat), typeof override === 'boolean' ? override : global);
    }
  }
});

test('真实单聊后台保留动态互动，拦截模型夹带的消息、来电和其他行动', async () => {
  const f = fixture({ global: true, actions: [
    null, { type: 'text', content: '主动私聊\n第二句' }, { type: 'voice_message', content: '语音' },
    { type: 'sticker', meaning: '开心' }, { type: 'initiate_video_call' }, { type: 'initiate_voice_call' },
    { type: 'view_myphone', apps: ['qq'] }, { type: 'update_status', status_text: '忙碌' },
    { type: 'buy_item', price: 1 }, { type: 'send_private_message', content: '悄悄话' },
    { type: 'unknown', content: '未知指令' },
    { type: 'qzone_post', postType: 'text_image', publicText: '今日散步', hiddenContent: '树下的小路', image_prompt: 'tree' },
    { type: 'qzone_comment', postId: 1, commentText: '风景很好' },
    { type: 'qzone_like', postId: 1 }, { type: 'repost', postId: 1, comment: '分享风景' },
    { type: 'qzone_delete_post', postId: 2 }
  ] });
  f.posts.set(1, { id: 1, authorId: 'user', content: '风景', comments: [], likes: [] });
  f.posts.set(2, { id: 2, authorId: 'a', content: '旧动态' });
  await f.run();
  assert.equal(f.requests.length, 1);
  const prompt = f.requests[0].messages[0].content;
  assert.match(prompt, /后台只发动态/);
  assert.doesNotMatch(prompt, /最高优先级指令：情感维系|发消息\+更新状态|"type": "initiate_voice_call"|"type": "sticker"|"type": "view_myphone"/);
  assert.equal(f.posts.get(10).hiddenContent, '树下的小路');
  assert.equal(f.posts.get(10).authorId, 'a');
  assert.equal(f.posts.get(1).comments[0].text, '风景很好');
  assert.equal(f.posts.get(1).likes.length, 1);
  assert.equal(f.posts.get(11).type, 'repost');
  assert.equal(f.posts.get(2).isDeleted, true);
  assert.equal(f.chat.history.length, 1);
  assert.equal(f.chat.unreadCount, 7);
  assert.equal(f.chat.status.text, '在线');
  assert.deepEqual(f.notifications, []);
  assert.ok(f.indicator() > 0, '动态区仍显示新互动');
  assert.ok(f.chat.lastActionTimestamp);
});

test('角色显式关闭覆盖全局开启，恢复原来的后台私聊和动态行为', async () => {
  const f = fixture({ global: true, override: false, actions: [
    { type: 'text', content: '正常后台私聊' }, { type: 'qzone_post', content: '正常动态' }
  ] });
  await f.run();
  assert.match(f.requests[0].messages[0].content, /最高优先级指令：情感维系/);
  assert.equal(f.chat.history.at(-1).content, '正常后台私聊');
  assert.equal(f.chat.unreadCount, 8);
  assert.equal(f.notifications.length, 1);
  assert.equal(f.posts.get(10).content, '正常动态');
});

test('全局关闭时角色可单独开启；仍使用原有后台API路由和冷却', async () => {
  const f = fixture({ override: true, actions: [{ type: 'qzone_post', content: '独立动态' }] });
  Object.assign(f.state.apiConfig, { backgroundProxyUrl: 'https://background.invalid', backgroundApiKey: 'background-test', backgroundModel: 'background-model' });
  await f.run();
  await f.run();
  assert.equal(f.requests.length, 1, '冷却期内不增加API调用');
  assert.equal(f.requests[0].url, 'https://background.invalid/v1/chat/completions');
  assert.equal(f.requests[0].model, 'background-model');
  assert.deepEqual(f.notifications, []);
});

test('请求进行中开启只发动态，也不会执行尚未返回的聊天消息', async () => {
  const f = fixture({ duringFetch: (state, chat) => { chat.settings.backgroundQzoneOnly = true; },
    actions: [{ type: 'text', content: '不应发出' }, { type: 'qzone_post', content: '可以保留' }] });
  await f.run();
  assert.equal(f.chat.history.length, 1);
  assert.equal(f.posts.get(10).content, '可以保留');
  assert.deepEqual(f.notifications, []);
});

test('响应执行期间切换开关，后续聊天动作仍按最新设置拦截', async () => {
  const f = fixture({ actions: [{ type: 'qzone_post', content: '动态' }, { type: 'text', content: '不能夹带' }] });
  f.c.CharacterIdentity.prepare = async () => { f.chat.settings.backgroundQzoneOnly = true; return true; };
  await f.run();
  assert.equal(f.chat.history.length, 1);
  assert.equal(f.posts.get(10).content, '动态');
  assert.deepEqual(f.notifications, []);
});

test('已按只发动态发出的请求，即使途中关闭，也不接受夹带的私聊', async () => {
  const f = fixture({ override: true, duringFetch: (state, chat) => { chat.settings.backgroundQzoneOnly = false; },
    actions: [{ type: 'text', content: '不能夹带' }, { type: 'qzone_post', content: '动态' }] });
  await f.run();
  assert.equal(f.chat.history.length, 1);
  assert.deepEqual(f.notifications, []);
});

test('模型只返回聊天或空数组时不补发、不重试，不制造聊天通知', async () => {
  for (const actions of [[], [{ type: 'text', content: '不能发' }]]) {
    const f = fixture({ global: true, actions });
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.equal(f.posts.size, 0);
    assert.equal(f.chat.history.length, 1);
    assert.equal(f.chat.unreadCount, 7);
    assert.deepEqual(f.notifications, []);
  }
});

test('群聊后台只执行已有动态分支，不抢红包、不写聊天提示或增加未读', async () => {
  const f = fixture({ global: true, group: true, actions: [
    { type: 'text', name: '林', content: '不应发出' }, { type: 'group_call_request', name: '林' },
    { type: 'open_red_packet', name: '林', packet_timestamp: 2 },
    { type: 'qzone_post', name: '林', content: '群成员动态' },
    { type: 'qzone_comment', name: '林', postId: 1, commentText: '评论' },
    { type: 'qzone_like', name: '林', postId: 1 },
    { type: 'repost', name: '林', content: '群后台不支持的类型不能降级成聊天' }
  ] });
  f.chat.history.push({ type: 'red_packet', timestamp: 2, isFullyClaimed: false });
  f.posts.set(1, { id: 1, authorId: 'user', comments: [], likes: [] });
  await f.run();
  const prompt = f.requests[0].messages[0].content;
  assert.match(prompt, /后台只发动态/);
  assert.doesNotMatch(prompt, /你的任务是：选择【一个或多个】.*立刻|让群聊再次热闹|发送文本/);
  assert.equal(f.posts.get(10).authorId, 'member');
  assert.equal(f.posts.get(1).comments.length, 1);
  assert.equal(f.posts.get(1).likes.length, 1);
  assert.equal(f.chat.history.length, 2);
  assert.equal(f.chat.unreadCount, 7);
  assert.deepEqual(f.notifications, []);
});

test('后台心跳沿用概率与活动开关，只发动态时不另行触发购物和情侣空间', async () => {
  const f = fixture({ global: true });
  const calls = [];
  f.c.Math = Object.create(Math);
  f.c.Math.random = () => 0.05;
  f.c.triggerInactiveAiAction = id => calls.push('action:' + id);
  f.c.checkAndClearShoppingCart = () => calls.push('cart');
  f.c.triggerCoupleSpaceAiDecide = () => calls.push('couple');
  await f.c.runBackgroundSimulationTick();
  assert.deepEqual(calls, ['action:a']);
  f.chat.settings.enableBackgroundActivity = false;
  await f.c.runBackgroundSimulationTick();
  assert.deepEqual(calls, ['action:a']);
  f.chat.settings.enableBackgroundActivity = true;
  f.chat.settings.backgroundQzoneOnly = false;
  await f.c.runBackgroundSimulationTick();
  assert.deepEqual(calls.slice(1), ['action:a', 'cart', 'couple']);
});

test('聊天设置模板保存并还原开启、关闭和跟随全局，旧模板不覆盖现有选择', () => {
  const f = fixture();
  f.c.document.addEventListener = () => {};
  vm.runInContext(read('modules/chat-settings-presets.js'), f.c);
  for (const value of [true, false, null]) {
    f.chat.settings.backgroundQzoneOnly = value;
    const settings = f.c.getCurrentChatSettings(f.chat);
    assert.equal(settings.backgroundQzoneOnly, value);
    f.state.globalSettings.chatSettingsDefaults = { single: { settings } };
    const newChat = { settings: {} };
    f.c.applyDefaultChatSettings(newChat);
    assert.equal(newChat.settings.backgroundQzoneOnly, value);
  }
  f.state.globalSettings.chatSettingsDefaults = { single: { settings: { enableNarratorMode: true } } };
  const existing = { settings: { backgroundQzoneOnly: false } };
  f.c.applyDefaultChatSettings(existing);
  assert.equal(existing.settings.backgroundQzoneOnly, false);
});
