const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// 加载导入模块里世界书相关函数（文件是页面片段，截取到全局暴露处并补桩）
function loadImporter() {
  const src = read('modules/character/import/parsers-and-create.js');
  const start = src.indexOf('  // 世界书条目可能是数组');
  const end = src.indexOf('  function findExistingCardChat');
  assert.ok(start >= 0 && end > start);
  const updateStart = src.indexOf('  function findExistingCardChat');
  const updateEnd = src.indexOf('  // 酒馆助手脚本');
  assert.ok(updateStart >= 0 && updateEnd > updateStart);

  const store = new Map();
  const state = { chats: {}, worldBooks: [] };
  const db = {
    worldBooks: {
      async add(book) { store.set(String(book.id), structuredClone(book)); },
      async put(book) { store.set(String(book.id), structuredClone(book)); }
    },
    chats: { async put(chat) { state.chats[chat.id] = chat; } }
  };
  const ctx = {
    state, db, console,
    window: {},
    renderChatList() {},
    storeTavernHelperScripts: () => 0,
    importTavernRegexScripts: async () => 0
  };
  vm.createContext(ctx);
  vm.runInContext(
    src.slice(start, end) + src.slice(updateStart, updateEnd)
    + '\nthis.api = { importCardWorldBook, pickReusableCardBook, mergeEntrySelectionInto, updateChatFromCardData };',
    ctx
  );
  return { ...ctx.api, state, store };
}

const card = (name, entries) => ({
  data: {
    name, description: '人设', first_mes: '开场',
    character_book: { entries: entries.map(([comment, content]) => ({ comment, content, keys: [comment], enabled: true })) }
  }
});

test('更新已有角色重复导入：世界书原地覆盖只剩一本，勾选与分类保留', async () => {
  const { updateChatFromCardData, state, store } = loadImporter();
  const chat = {
    id: 'chat_1', name: '谈天序', originalName: '谈天序', history: [{ role: 'user', content: 'hi' }],
    longTermMemory: ['记忆'],
    settings: { linkedWorldBookIds: [], linkedWorldBookEntryExclusions: {}, linkedWorldBookEntryInclusions: {} }
  };
  state.chats[chat.id] = chat;

  // 首次更新导入（模拟旧书已关联）
  await updateChatFromCardData(card('谈天序', [['条目甲', '旧内容']]), null, chat);
  assert.equal(state.worldBooks.length, 1);
  const bookId = state.worldBooks[0].id;
  state.worldBooks[0].categoryId = 'cat_1';
  chat.settings.linkedWorldBookEntryExclusions[String(bookId)] = ['entry_0_abc'];

  // 再次更新导入新版卡
  const result = await updateChatFromCardData(card('谈天序', [['条目甲', '新内容'], ['条目乙', '新增']]), null, chat);
  assert.equal(state.worldBooks.length, 1, '不应多出一本');
  assert.equal(store.size, 1);
  assert.equal(result.book.id, bookId, '复用同一本 id');
  assert.equal(result.book.content.length, 2);
  assert.equal(result.book.content[0].content, '新内容');
  assert.equal(result.book.categoryId, 'cat_1', '分类保留');
  assert.equal(result.book.sourceChatId, 'chat_1');
  assert.equal(JSON.stringify(chat.settings.linkedWorldBookIds), JSON.stringify([bookId]));
  assert.equal(JSON.stringify(chat.settings.linkedWorldBookEntryExclusions[String(bookId)]), '["entry_0_abc"]', '逐条勾选保留');
  assert.equal(chat.history.length, 1, '聊天记录不动');
  assert.equal(JSON.stringify(chat.longTermMemory), '["记忆"]');
});

test('存量重复：更新时取消关联多余同名本、勾选并入保留本，但不自动删书', async () => {
  const { updateChatFromCardData, state, store } = loadImporter();
  const chat = {
    id: 'chat_1', name: '顾秉璋', originalName: '顾秉璋', history: [],
    settings: {
      linkedWorldBookIds: ['wb_old1', 'wb_old2'],
      linkedWorldBookEntryExclusions: { wb_old1: ['e1'], wb_old2: ['e2'] },
      linkedWorldBookEntryInclusions: {}
    }
  };
  state.chats[chat.id] = chat;
  state.worldBooks = [
    { id: 'wb_old1', name: '顾秉璋的设定集', content: [], categoryId: null },
    { id: 'wb_old2', name: '顾秉璋的设定集', content: [], categoryId: null }
  ];
  state.worldBooks.forEach(b => store.set(b.id, structuredClone(b)));

  const result = await updateChatFromCardData(card('顾秉璋', [['甲', '内容']]), null, chat);
  assert.equal(result.book.id, 'wb_old1');
  assert.equal(JSON.stringify(chat.settings.linkedWorldBookIds), '["wb_old1"]');
  assert.deepEqual(new Set(chat.settings.linkedWorldBookEntryExclusions.wb_old1), new Set(['e1', 'e2']));
  assert.equal(chat.settings.linkedWorldBookEntryExclusions.wb_old2, undefined);
  assert.equal(store.size, 2, '存量重复不自动删，等手动合并');
  assert.equal(result.duplicateBookCount, 1);
});

test('同名不同角色：没关联在本聊天上的同名书不被覆盖', async () => {
  const { pickReusableCardBook, state } = loadImporter();
  state.worldBooks = [{ id: 'wb_other', name: '谈天序的设定集', content: [], sourceChatId: 'chat_other' }];
  const chat = { id: 'chat_new', settings: { linkedWorldBookIds: [] } };
  assert.equal(pickReusableCardBook(chat, '谈天序'), null);
  const own = { id: 'chat_other', settings: { linkedWorldBookIds: [] } };
  assert.equal(pickReusableCardBook(own, '谈天序').id, 'wb_other', '来源标记指向本聊天才复用');
});

test('存量合并入口：确认写清保留/删除本数，不自动删', () => {
  const src = read('modules/worldbook/editor.js');
  assert.match(src, /合并同名重复（共 \$\{duplicateCount\} 本）/);
  assert.match(src, /确认合并，删除其余 \$\{plan\.drops\.length\} 本/);
  assert.match(src, /聊天记录和长期记忆不动。删除不可恢复/);
  assert.match(src, /mergeEntrySelectionInto/);
});
