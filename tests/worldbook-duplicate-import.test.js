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
      async put(book) { store.set(String(book.id), structuredClone(book)); },
      async bulkDelete(ids) { ids.forEach(id => store.delete(String(id))); },
      async delete(id) { store.delete(String(id)); }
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
    + '\nthis.api = { importCardWorldBook, pickReusableCardBook, mergeEntrySelectionInto, updateChatFromCardData, planCardBookMerge, findDuplicateCardBooks };',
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

test('导入时选合并：删本角色重复本与孤本，别的同名角色的书不碰', async () => {
  const { updateChatFromCardData, planCardBookMerge, state, store } = loadImporter();
  const chat = {
    id: 'chat_1', name: '谈天序', originalName: '谈天序',
    history: [{ role: 'user', content: 'hi' }], longTermMemory: ['记忆'],
    settings: {
      linkedWorldBookIds: ['wb_keep', 'wb_dup'],
      linkedWorldBookEntryExclusions: { wb_keep: ['e1'], wb_dup: ['e2'], wb_orphan: ['e3'] },
      linkedWorldBookEntryInclusions: {}
    }
  };
  const otherLine = {
    id: 'chat_2', name: '谈天序', originalName: '谈天序', history: [],
    settings: { linkedWorldBookIds: ['wb_other_line'], linkedWorldBookEntryExclusions: {}, linkedWorldBookEntryInclusions: {} }
  };
  state.chats = { chat_1: chat, chat_2: otherLine };
  state.worldBooks = [
    { id: 'wb_keep', name: '谈天序的设定集', content: [], sourceChatId: 'chat_1' },
    { id: 'wb_dup', name: '谈天序的设定集', content: [], sourceChatId: 'chat_1' },
    { id: 'wb_orphan', name: '谈天序的设定集', content: [] },
    { id: 'wb_other_src', name: '谈天序的设定集', content: [], sourceChatId: 'chat_2' },
    { id: 'wb_other_line', name: '谈天序的设定集', content: [] }
  ];
  state.worldBooks.forEach(b => store.set(b.id, structuredClone(b)));

  const plan = planCardBookMerge(chat, '谈天序');
  assert.equal(plan.totalCount, 3, '共 3 本（保留 1 + 删 2），分线的书不计入');
  assert.equal(plan.duplicateCount, 2);

  const result = await updateChatFromCardData(
    card('谈天序', [['甲', '新内容']]), null, chat, { mergeDuplicateBooks: true });
  assert.equal(result.book.id, 'wb_keep');
  assert.equal(result.mergedBookCount, 2);
  assert.deepEqual([...store.keys()].sort(), ['wb_keep', 'wb_other_line', 'wb_other_src'],
    '只删本角色重复本与孤本');
  assert.equal(JSON.stringify(chat.settings.linkedWorldBookIds), '["wb_keep"]');
  assert.deepEqual(new Set(chat.settings.linkedWorldBookEntryExclusions.wb_keep),
    new Set(['e1', 'e2', 'e3']), '勾选并集并入保留本');
  assert.equal(JSON.stringify(otherLine.settings.linkedWorldBookIds), '["wb_other_line"]', '分线关联不动');
  assert.equal(chat.history.length, 1, '聊天记录不动');
  assert.equal(JSON.stringify(chat.longTermMemory), '["记忆"]');
});

test('导入合并选项：单卡写清本数、批量勾选框默认不勾', () => {
  const src = read('modules/character/import/batch-import.js');
  assert.match(src, /更新 \+ 合并同名重复世界书（共 \$\{mergePlan\.totalCount\} 本，保留 1 本、删除其余 \$\{mergePlan\.duplicateCount\} 本，不可恢复）/);
  assert.match(src, /class="batch-import-merge-books"/);
  assert.match(src, /合并同名重复世界书（共 \$\{mergePlan\.totalCount\} 本，保留 1 本、删除其余 \$\{mergePlan\.duplicateCount\} 本，不可恢复/);
  assert.match(src, /mergeDuplicateBooks: card\.mergeDuplicateBooks === true/);
  assert.doesNotMatch(src, /mergeDuplicateBooks = true;/, '默认不勾、不自动合并');
});
