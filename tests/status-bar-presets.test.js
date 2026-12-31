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

test('设置页入口、生成注入、存档整包都接上了', () => {
  const html = read('src/html/chat-settings-main.html');
  assert.match(html, /id="status-bar-preset-select"/);
  assert.match(html, /id="status-bar-preset-upload-input"/);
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
