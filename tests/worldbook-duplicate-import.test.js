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
      async delete(id) { store.delete(String(id)); },
      async toArray() { return [...store.values()].map(b => structuredClone(b)); }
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

test('导入时选合并：同名设定集全合并只剩一本，分线关联改指向保留本', async () => {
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
  assert.equal(plan.totalCount, 5, '共 5 本（保留 1 + 删 4），关联在别的同名角色上的也算');
  assert.equal(plan.duplicateCount, 4);

  const result = await updateChatFromCardData(
    card('谈天序', [['甲', '新内容']]), null, chat, { mergeDuplicateBooks: true });
  assert.equal(result.book.id, 'wb_keep');
  assert.equal(result.mergedBookCount, 4);
  assert.deepEqual([...store.keys()], ['wb_keep'], '选合并后只剩保留本');
  assert.equal(JSON.stringify(chat.settings.linkedWorldBookIds), '["wb_keep"]');
  assert.deepEqual(new Set(chat.settings.linkedWorldBookEntryExclusions.wb_keep),
    new Set(['e1', 'e2', 'e3']), '勾选并集并入保留本');
  assert.equal(JSON.stringify(otherLine.settings.linkedWorldBookIds), '["wb_keep"]', '分线关联改指向保留本');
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

test('她截图形态：谈天序 4 本分散关联，选合并后只剩 1 本且不新建', async () => {
  const { updateChatFromCardData, planCardBookMerge, state, store } = loadImporter();
  const mkChat = (id, linked) => ({
    id, name: '谈天序', originalName: '谈天序', history: [], longTermMemory: [],
    settings: { linkedWorldBookIds: linked, linkedWorldBookEntryExclusions: {}, linkedWorldBookEntryInclusions: {} }
  });
  const chat = mkChat('chat_main', ['wb_1']);
  state.chats = { chat_main: chat, chat_a: mkChat('chat_a', ['wb_2']), chat_b: mkChat('chat_b', ['wb_3']) };
  state.worldBooks = [
    { id: 'wb_1', name: '谈天序的设定集', content: [], updatedAt: 1 },
    { id: 'wb_2', name: '谈天序的设定集', content: [], updatedAt: 2 },
    { id: 'wb_3', name: '谈天序的设定集', content: [], updatedAt: 3 },
    { id: 'wb_4', name: '谈天序的设定集', content: [], updatedAt: 4 }
  ];
  state.worldBooks.forEach(b => store.set(b.id, structuredClone(b)));
  const plan = planCardBookMerge(chat, '谈天序');
  assert.equal(plan.totalCount, 4);
  assert.equal(plan.duplicateCount, 3);
  const result = await updateChatFromCardData(
    card('谈天序', [['甲', '新内容']]), null, chat, { mergeDuplicateBooks: true });
  assert.equal(result.mergedBookCount, 3);
  assert.equal(result.duplicateBookCount, 0);
  assert.equal(store.size, 1, '数据库只剩一本');
  assert.equal(state.worldBooks.filter(b => b.name === '谈天序的设定集').length, 1);
  for (const other of Object.values(state.chats)) {
    assert.equal(JSON.stringify(other.settings.linkedWorldBookIds), JSON.stringify([result.book.id]));
  }
});

test('关联丢了只剩孤本：更新导入复用孤本不新建', async () => {
  const { updateChatFromCardData, state, store } = loadImporter();
  const chat = {
    id: 'chat_1', name: '京明远', originalName: '京明远', history: [],
    settings: { linkedWorldBookIds: [], linkedWorldBookEntryExclusions: {}, linkedWorldBookEntryInclusions: {} }
  };
  state.chats = { chat_1: chat };
  state.worldBooks = [{ id: 'wb_orphan', name: '京明远的设定集', content: [] }];
  store.set('wb_orphan', structuredClone(state.worldBooks[0]));
  const result = await updateChatFromCardData(card('京明远', [['甲', '新']]), null, chat);
  assert.equal(result.book.id, 'wb_orphan');
  assert.equal(store.size, 1, '不新建第二本');
});

test('批量勾合并：自动切更新、确认时强制更新、汇总报删除数', () => {
  const src = read('modules/character/import/batch-import.js');
  assert.match(src, /card\.duplicateAction = 'update';/);
  assert.match(src, /card\.duplicateAction === 'update' \|\| card\.mergeDuplicateBooks === true/);
  assert.match(src, /同名重复设定集已合并，删除其余 \$\{mergedBookTotal\} 本/);
  assert.match(src, /勾选后自动改为更新已有角色/);
});

test('世界书列表有可见版本标志', () => {
  const src = read('modules/worldbook/editor.js');
  assert.match(src, /世界书合并修复版/);
});
