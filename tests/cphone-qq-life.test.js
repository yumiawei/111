const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { indexedDB, IDBKeyRange } = require('fake-indexeddb');
const Dexie = require('dexie');

const source = fs.readFileSync(path.join(__dirname, '../modules/phone/cphone/qq-life.js'), 'utf8');

async function fixture(t) {
  const db = new Dexie('cphone-qq-' + randomUUID(), { indexedDB, IDBKeyRange });
  db.version(1).stores({ chats: '&id' });
  t.after(() => db.delete());
  const chat = {
    id: 'char-a', name: '阿南',
    simulatedConversations: [{ type: 'private_npc', participant: { name: '小林' },
      messages: [{ sender: '小林', content: '以前的消息' }] }]
  };
  await db.chats.put(chat);
  let now = Date.parse('2026-12-02T16:04:00Z');
  const window = { TimeAwareness: { getClockInfo: () => ({ timestamp: now, characters: [{ timeZone: 'Asia/Shanghai' }] }) } };
  const context = vm.createContext({
    db, window, state: { userStickers: [], apiConfig: { proxyUrl: 'https://fixture.invalid', apiKey: 'test', model: 'mock' },
      globalSettings: {}, worldBooks: [] },
    crypto: { randomUUID }, Intl, Date, Math,
    filterHistoryWithDoNotSendRules: async () => [], getMemoryContextForPrompt: () => '',
    getStickerContextForPrompt: () => '', getGeminiResponseText: json => json,
    parseAiResponse: value => value
  });
  vm.runInContext(source, context);
  context.db = { chats: db.chats, transaction: db.transaction.bind(db), npcs: { toArray: async () => [] } };
  chat.settings = { aiPersona: '喜欢摄影' };
  chat.history = [];
  return { chat, db, context, qq: window.CPhoneQQ, setTime: time => { now = Date.parse(time); } };
}

test('QQ 默认关闭，只有选择保存的角色才会在主聊天获得经历', async t => {
  const { qq, chat, db, context } = await fixture(t);
  const entries = [{ threadId: 'legacy-0', messages: [{ sender: 'char', content: '明天带相机' }],
    memory: '2026-12-04 和小林拍照' }];
  context.fetch = async (_url, options) => {
    assert.equal(options.skipApiHistory, true);
    assert.match(JSON.parse(options.body).messages[0].content, /角色当地时间：2026-12-03 00:04/);
    return { ok: true, json: async () => entries };
  };
  const signal = new AbortController().signal;
  const reply = await qq.request(chat, qq.read(chat), 'legacy-0', signal);
  assert.equal(qq.enabled(chat), false);
  assert.equal(qq.merge(qq.read(chat), entries, reply.options)[0].messages.length, 2);
  await qq.save(chat, reply, signal);
  assert.equal((await db.chats.get(chat.id)).simulatedConversations[0].messages.length, 1);
  assert.equal(qq.memoryContext(chat), '');

  await qq.setSaving(chat, true);
  await qq.save(chat, reply, signal);
  assert.match(qq.memoryContext(chat), /2026-12-04 和小林拍照/);
  assert.equal(chat.simulatedConversations[0].messages[1].dateKey, '2026-12-03');
  assert.equal(chat.simulatedConversations[0].messages[0].dateKey, undefined);

  await qq.setSaving(chat, false);
  assert.equal(qq.memoryContext(chat), '');
  assert.equal((await db.chats.get(chat.id)).simulatedConversations[0].messages.length, 2);
  await qq.setSaving(chat, true);
  assert.match(qq.memoryContext(chat), /明天带相机/);
  await qq.clear(chat);
  assert.equal(qq.memoryContext(chat), '');
  assert.equal((await db.chats.get(chat.id)).simulatedConversations.length, 0);
});

test('保存过程中重新读取记录，不会覆盖其他续聊；已取消的请求不会追加', async t => {
  const { qq, chat, db, context, setTime } = await fixture(t);
  const controller = new AbortController();
  await qq.setSaving(chat, true);
  let content = '第一天聊过';
  context.fetch = async () => ({ ok: true, json: async () => [{ threadId: 'legacy-0',
    messages: [{ sender: 'p1', content }] }] });
  const first = await qq.request(chat, qq.read(chat), 'legacy-0', controller.signal);
  setTime('2026-12-03T16:01:00Z');
  content = '第二天接着聊';
  const second = await qq.request(chat, qq.read(chat), 'legacy-0', controller.signal);
  await qq.save(chat, first, controller.signal);
  await qq.save(chat, second, controller.signal);
  const messages = (await db.chats.get(chat.id)).simulatedConversations[0].messages;
  assert.deepEqual(messages.map(message => message.dateKey), [undefined, '2026-12-03', '2026-12-04']);
  assert.deepEqual(messages.map(message => message.content), ['以前的消息', '第一天聊过', '第二天接着聊']);
  controller.abort();
  await qq.save(chat, second, controller.signal);
  assert.equal((await db.chats.get(chat.id)).simulatedConversations[0].messages.length, 3);
});
