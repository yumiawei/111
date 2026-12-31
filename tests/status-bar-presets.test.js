const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadPresets(extra = {}) {
  const src = read('modules/settings/status-bar-presets.js');
  const ctx = { window: {}, console, ...extra };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx.window.StatusBarPresets;
}

const lephonePreset = {
  id: 'sb_1',
  name: '双面状况栏',
  tagOpen: '<status>',
  tagClose: '</status>',
  prompt: '每次回复末尾输出状况栏。',
  worldbookContent: '状况栏字段说明',
  regexScripts: [
    { id: 'r1', scriptName: '状况栏美化', findRegex: '<status>([\\s\\S]*?)</status>', replaceString: '<div>$1</div>', placement: [2] },
    { find_regex: 'x', replace_string: 'y' },
    { scriptName: '没正则的丢掉' }
  ]
};

test('上传解析认 LEPhone 形状：单个、数组、包裹对象', () => {
  const sb = loadPresets();
  assert.equal(sb.parsePresetImport(lephonePreset, 'a.json').length, 1);
  assert.equal(sb.parsePresetImport([lephonePreset, lephonePreset], 'a.json').length, 2);
  assert.equal(sb.parsePresetImport({ presets: [lephonePreset] }, 'a.json')[0].name, '双面状况栏');
  assert.equal(sb.parsePresetImport({ statusBarPresets: [lephonePreset] }, 'a.json').length, 1);
  assert.equal(sb.parsePresetImport({ foo: 1 }, 'a.json').length, 0);
  const noName = sb.parsePresetImport({ prompt: 'p' }, '我的状况栏.json')[0];
  assert.equal(noName.name, '我的状况栏');
  assert.equal(noName.tagOpen, '<status>');
});

test('没选预设不注入，选了每轮钉要求带标签', () => {
  const sb = loadPresets();
  assert.equal(sb.buildReminder({ settings: {} }), '');
  assert.equal(sb.buildReminder({ settings: { statusBar: null } }), '');
  const chat = { settings: { statusBar: sb.snapshotForChat(sb.normalizePreset(lephonePreset)) } };
  const reminder = sb.buildReminder(chat);
  assert.match(reminder, /每次回复末尾输出状况栏/);
  assert.match(reminder, /<status>/);
  assert.match(reminder, /<\/status>/);
});

test('预设正则映射成绑聊天的渲染规则，别名都认', () => {
  const sb = loadPresets();
  const rules = sb.mapRegexScripts(sb.normalizePreset(lephonePreset), 'chat1');
  assert.equal(rules.length, 2);
  assert.deepEqual([...rules[0].chatId], ['chat1']);
  assert.equal(rules[0].sourceKind, 'status-bar-preset');
  assert.deepEqual([...rules[0].options.roles], ['assistant']);
  assert.equal(rules[1].regex, 'x');
});

// 假 db/state 跑 apply/capture/restore 全流程
function fakeEnv() {
  const tables = {
    globalSettings: new Map(),
    worldBooks: new Map([['book1', { id: 'book1', name: '设定书', content: [{ content: '甲', enabled: true }] }]]),
    renderingRules: new Map(),
    chats: new Map()
  };
  let ruleSeq = 0;
  const table = name => ({
    get: async id => tables[name].get(id),
    put: async row => { tables[name].set(row.id, row); },
    add: async row => { row.id = row.id ?? ++ruleSeq; tables[name].set(row.id, row); return row.id; },
    update: async (id, patch) => { Object.assign(tables[name].get(id), patch); },
    delete: async id => { tables[name].delete(id); },
    toArray: async () => [...tables[name].values()]
  });
  const db = {
    globalSettings: table('globalSettings'),
    worldBooks: table('worldBooks'),
    renderingRules: table('renderingRules'),
    chats: table('chats')
  };
  const state = { worldBooks: [{ id: 'book1', name: '设定书', content: [{ content: '甲', enabled: true }] }], chats: {} };
  return { db, state, tables };
}

test('选预设绑世界书+自带书+正则，取消只摘正则不摘书', async () => {
  const { db, state, tables } = fakeEnv();
  const sb = loadPresets({ db, state });
  const preset = sb.normalizePreset({ ...lephonePreset, worldbookIds: ['book1', '不存在的书'] });
  await sb.savePresets([preset]);
  const chat = { id: 'chat1', settings: { linkedWorldBookIds: [] } };
  await sb.applyToChat(chat, preset);
  assert.equal(chat.settings.statusBar.presetId, 'sb_1');
  assert.ok(chat.settings.linkedWorldBookIds.includes('book1'));
  assert.ok(chat.settings.linkedWorldBookIds.includes('wb_sbpreset_sb_1'));
  assert.ok(!chat.settings.linkedWorldBookIds.includes('不存在的书'));
  assert.equal(tables.worldBooks.get('wb_sbpreset_sb_1').name, '预设:双面状况栏');
  assert.equal(tables.renderingRules.size, 2);

  await sb.applyToChat(chat, null);
  assert.equal(chat.settings.statusBar, null);
  assert.equal(tables.renderingRules.size, 0);
  assert.ok(chat.settings.linkedWorldBookIds.includes('book1'));
});

test('存档整包往返：删了预设读档补回，改过另存副本不覆盖', async () => {
  const { db, state, tables } = fakeEnv();
  const sb = loadPresets({ db, state });
  const preset = sb.normalizePreset({ ...lephonePreset, worldbookIds: ['book1'] });
  await sb.savePresets([preset]);
  const chat = { id: 'chat1', settings: { linkedWorldBookIds: [] } };
  await sb.applyToChat(chat, preset);
  const bundle = await sb.capture(chat);
  assert.equal(bundle.preset.id, 'sb_1');

  // 预设被删、聊天切到不用，读档应补回预设并恢复选择
  await sb.savePresets([]);
  const chat2 = { id: 'chat1', settings: { linkedWorldBookIds: [], statusBar: null } };
  await sb.restore(chat2, bundle, {});
  assert.equal(chat2.settings.statusBar.presetId, 'sb_1');
  assert.ok(chat2.settings.linkedWorldBookIds.includes('book1'));
  assert.equal((await sb.loadPresets()).some(p => p.id === 'sb_1'), true);

  // 库里同 ID 被改过，读档另存副本，原来的不动
  const changed = { ...preset, prompt: '改过的提示词' };
  await sb.savePresets([changed]);
  const chat3 = { id: 'chat1', settings: { linkedWorldBookIds: [] } };
  await sb.restore(chat3, bundle, {});
  assert.notEqual(chat3.settings.statusBar.presetId, 'sb_1');
  const library = await sb.loadPresets();
  assert.equal(library.find(p => p.id === 'sb_1').prompt, '改过的提示词');
  assert.equal(library.find(p => p.id === chat3.settings.statusBar.presetId).prompt, preset.prompt);

  // 存档里是未使用，读档关掉当前选择
  const chat4 = { id: 'chat1', settings: { statusBar: sb.snapshotForChat(preset) } };
  await sb.restore(chat4, { statusBar: null, preset: null }, {});
  assert.equal(chat4.settings.statusBar, null);
});

test('从世界书注入：条目改了读现行，书删了照快照', async () => {
  const { db, state } = fakeEnv();
  state.worldBooks = [{
    id: 'book1', name: '顾言_世界书',
    content: [
      { comment: '顾言_双面状态栏', content: '# 状态栏输出指令 v1', enabled: true },
      { comment: '别的条目', content: '无关设定', enabled: true }
    ]
  }];
  const sb = loadPresets({ db, state });
  const entry = state.worldBooks[0].content[0];
  const chat = { id: 'chat1', settings: {} };
  await sb.applyInjection(chat, [{
    bookId: 'book1', entryId: sb.wbEntryId(entry, 0),
    bookName: '顾言_世界书', entryName: '顾言_双面状态栏', content: entry.content
  }]);
  assert.match(sb.buildReminder(chat), /状态栏输出指令 v1/);
  // 条目在世界书里改了（带 relationshipEntryId 时 ID 稳定），注入读现行
  entry.relationshipEntryId = 'rel_status_1';
  chat.settings.statusBarWorldbookEntries[0].entryId = 'rel_status_1';
  entry.content = '# 状态栏输出指令 v2';
  assert.match(sb.buildReminder(chat), /状态栏输出指令 v2/);
  // 书被删了，照选中时快照继续注入
  state.worldBooks = [];
  assert.match(sb.buildReminder(chat), /状态栏输出指令 v1/);
});

test('从世界书条目存为预设：正文拼提示词、标签从正文猜、绑来源书', () => {
  const sb = loadPresets();
  const preset = sb.presetFromEntries([
    { bookId: 'book1', entryId: 'e1', bookName: '顾言_世界书', entryName: '顾言_双面状态栏', content: '# 状态栏输出指令\n每轮末尾输出 <status>好感度: xx</status>' },
    { bookId: 'book1', entryId: 'e2', bookName: '顾言_世界书', entryName: '补充', content: '状态栏不可省略。' }
  ]);
  assert.equal(preset.name, '顾言_双面状态栏 等2条');
  assert.match(preset.prompt, /状态栏输出指令/);
  assert.match(preset.prompt, /状态栏不可省略/);
  assert.equal(preset.tagOpen, '<status>');
  assert.equal(preset.tagClose, '</status>');
  assert.deepEqual([...preset.worldbookIds], ['book1']);
  assert.equal(sb.presetFromEntries([]), null);
});

test('注入条目进每轮提醒，与预设叠加不重复，存档整包带走', async () => {
  const { db, state } = fakeEnv();
  const sb = loadPresets({ db, state });
  const chat = { id: 'chat1', settings: { linkedWorldBookIds: [] } };
  const selected = [{
    bookId: 'book1', entryId: 'e1', bookName: '设定书',
    entryName: '双面状态栏', content: '每轮末尾输出双面状态栏。'
  }];
  await sb.applyInjection(chat, selected);
  // 没选预设，只靠注入条目也有提醒
  let reminder = sb.buildReminder(chat);
  assert.match(reminder, /从世界书注入的状况栏条目《双面状态栏》/);
  assert.match(reminder, /每轮末尾输出双面状态栏/);

  // 选了预设后叠加；条目与预设提示词相同时不重复钉
  const preset = sb.normalizePreset({ ...lephonePreset, prompt: '每轮末尾输出双面状态栏。' });
  await sb.applyToChat(chat, preset);
  reminder = sb.buildReminder(chat);
  assert.equal(reminder.split('每轮末尾输出双面状态栏。').length - 1, 1);

  // 存档整包带注入条目，读档换回（含书 ID 重映射）
  const bundle = await sb.capture(chat);
  assert.equal(bundle.worldbookEntries.length, 1);
  const chat2 = { id: 'chat2', settings: {} };
  await sb.restore(chat2, bundle, { book1: 'book1_copy' });
  assert.equal(chat2.settings.statusBarWorldbookEntries[0].bookId, 'book1_copy');
  assert.match(sb.buildReminder(chat2), /双面状态栏/);

  // 存档里没注入（旧存档形状），读档清空当前注入
  await sb.restore(chat2, { statusBar: null, preset: null }, {});
  assert.equal(chat2.settings.statusBarWorldbookEntries.length, 0);
  assert.equal(sb.buildReminder(chat2), '');
});

test('设置页入口、生成注入、存档整包都接上了', () => {
  const html = read('src/html/chat-settings-main.html');
  assert.match(html, /id="status-bar-preset-select"/);
  assert.match(html, /id="status-bar-preset-upload-input"/);
  assert.match(html, /id="status-bar-worldbook-btn"/);
  assert.match(html, /从世界书注入/);
  assert.match(read('modules/settings/status-bar-presets.js'), /openWorldBookPicker/);
  assert.match(read('src/html/document-head.html'), /status-bar-presets\.js/);
  assert.match(read('modules/ai/trigger-response.js'), /buildStatusBarReminder/);
  assert.match(read('modules/ai/response-actions.js'), /buildStatusBarReminder/);
  const archive = read('src/js-bundles/event-bindings-b/memory-and-api-history.jsfrag');
  assert.match(archive, /StatusBarPresets\.capture/);
  assert.match(archive, /StatusBarPresets\.restore/);
  assert.match(archive, /statusBarBundle/);
  const settings = read('src/js-bundles/event-bindings-a/console-and-worldbook-editor.jsfrag');
  assert.match(settings, /StatusBarPresets\?\.renderSelect/);
});
