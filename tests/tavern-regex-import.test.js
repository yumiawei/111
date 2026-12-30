const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const engine = require('../modules/rendering-rule-engine.js');

function loadMapper() {
  const window = {};
  const ctx = vm.createContext({ window, console, handleCardImport() {}, handleCharacterFileImport() {}, cancelBatchImport() {}, confirmBatchImport() {} });
  vm.runInContext(fs.readFileSync('modules/character/import/parsers-and-create.js', 'utf8'), ctx);
  return window;
}

test('酒馆正则映射：placement/markdownOnly/disabled/depth/去重/围栏/头像宏', () => {
  const { mapTavernRegexScripts } = loadMapper();
  const rules = mapTavernRegexScripts([
    { id: 'a', scriptName: '状态栏', findRegex: '<status>([\\s\\S]*?)</status>', replaceString: '```html\n<div style="color:red">{{charAvatarPath}}$1</div>\n```', placement: [1, 2], disabled: false, markdownOnly: true, promptOnly: false, maxDepth: 3 },
    { id: 'a', scriptName: '重复', findRegex: 'x', replaceString: 'y', placement: [2] },
    { id: 'b', scriptName: '提示词', findRegex: 'foo', replaceString: 'bar', placement: [2], disabled: true, markdownOnly: false, promptOnly: true, minDepth: 1 },
    { id: 'c', scriptName: '双阶段', findRegex: 'baz', replaceString: 'qux', placement: [], markdownOnly: false, promptOnly: false }
  ], 'chat_1');
  assert.equal(rules.length, 3);
  assert.deepEqual(rules[0].chatId, ['chat_1']);
  assert.deepEqual(rules[0].options.roles, ['user', 'assistant']);
  assert.deepEqual(rules[0].options.stages, ['display']);
  assert.equal(rules[0].options.maxDepth, 3);
  assert.equal(rules[0].options.allowStyleHtml, true);
  assert.equal(rules[0].isEnabled, true);
  assert.ok(!rules[0].template.includes('```'));
  assert.ok(rules[0].template.includes('{{char_avatar}}'));
  assert.deepEqual(rules[1].options.stages, ['context']);
  assert.equal(rules[1].isEnabled, false);
  assert.deepEqual(rules[2].options.stages, ['display', 'context']);
  assert.equal(rules[2].options.roles, undefined);
});

test('引擎深度限制：maxDepth 内渲染、超出不渲染', () => {
  const rule = { name: '状态栏', chatId: ['chat_1'], regex: '<status>(.*?)</status>', template: '<div>$1</div>', isEnabled: true, options: { stages: ['display'], roles: ['assistant'], maxDepth: 3, allowStyleHtml: true } };
  const near = engine.run('hi <status>ok</status>', [rule], 'chat_1', { role: 'assistant', depth: 2 }, 'display');
  assert.equal(near.isHtml, true);
  assert.ok(near.content.includes('<div>ok</div>'));
  const far = engine.run('hi <status>ok</status>', [rule], 'chat_1', { role: 'assistant', depth: 9 }, 'display');
  assert.equal(far.isHtml, false);
  assert.ok(far.content.includes('<status>ok</status>'));
});

test('默认开项：未设置打开、显式 false 不覆盖、短期记忆默认200、Char待办自动生成默认开', () => {
  const window = { addEventListener() {} };
  const document = { addEventListener() {} };
  const ctx = vm.createContext({ window, document, console, state: { globalSettings: {} } });
  vm.runInContext(fs.readFileSync('modules/chat-settings-presets.js', 'utf8'), ctx);
  const chat = { settings: { enableChatFiles: false } };
  window.applyDefaultOnChatSettings(chat);
  assert.equal(window.DEFAULT_ON_CHAT_SETTINGS.length, 15);
  for (const key of window.DEFAULT_ON_CHAT_SETTINGS) {
    assert.equal(chat.settings[key], key === 'enableChatFiles' ? false : true, key);
  }
  assert.equal(chat.settings.maxMemory, 200);
  assert.equal(chat.settings.characterTodos.auto, true);
  const manual = { settings: { maxMemory: 50, characterTodos: { auto: false } } };
  window.applyDefaultOnChatSettings(manual);
  assert.equal(manual.settings.maxMemory, 50);
  assert.equal(manual.settings.characterTodos.auto, false);
  const legacy = { settings: { maxMemory: 10 } };
  window.applyDefaultOnChatSettings(legacy);
  assert.equal(legacy.settings.maxMemory, 200);
});

test('酒馆正则内联标志 (?s)/(?i:)/(?P< 不再编译失败', () => {
  const rule = { name: '状态栏', chatId: ['chat_1'], regex: '(?s)<status>(?<body>.*?)</status>', template: '<div>$<body></div>', isEnabled: true, options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true } };
  const result = engine.run('hi <status>line1\nline2</status>', [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(result.isHtml, true);
  assert.ok(result.content.includes('line1'));
  const named = { ...rule, regex: '(?i)<STATUS>(?P<body>[\\s\\S]*?)</STATUS>' };
  const second = engine.run('<status>ok</status>', [named], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(second.isHtml, true);
  assert.ok(second.content.includes('<div>ok</div>'));
});
