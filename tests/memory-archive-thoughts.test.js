const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('保存记忆库连带心声整包一起保存，不同线不同', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /function captureThoughtsBundle\(chat\)/);
  assert.match(src, /const thoughtsBundle = captureThoughtsBundle\(chat\);/);
  assert.match(src, /thoughtsBundle,/);
  // 开关三态（开/关/跟随全局）+注入+当前心声+历史都进整包
  assert.match(src, /enableThoughts: typeof settings\.enableThoughts === 'boolean' \? settings\.enableThoughts : null,/);
  assert.match(src, /injectLatestThought: !!settings\.injectLatestThought,/);
  assert.match(src, /thoughtInjectionRounds: getThoughtInjectionRounds\(settings\.thoughtInjectionRounds\),/);
  assert.match(src, /heartfeltVoice: chat\.heartfeltVoice \?\? '\.\.\.',/);
  assert.match(src, /customThoughts: clone\(chat\.customThoughts \|\| \{\}\),/);
  assert.match(src, /thoughtsHistory: clone\(chat\.thoughtsHistory \|\| \[\]\),/);
  // settings 里也带上心声开关，兼容旧读法
  assert.match(src, /enableThoughts: thoughtsBundle\.enableThoughts,/);
});

test('设置页还没点保存的心声编辑也带进存档', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /getElementById\('chat-enable-thoughts-select'\)/);
  assert.match(src, /bundle\.enableThoughts = thoughtsSelect\.value === 'null' \? null : thoughtsSelect\.value === 'true';/);
  assert.match(src, /getElementById\('inject-thought-toggle'\)/);
  assert.match(src, /getElementById\('inject-thought-rounds'\)/);
});

test('读档把心声整包换回，旧存档没存开关不动当前开关', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /const thoughtsBundle = archive\.data\.thoughtsBundle \?\? savedSettings;/);
  assert.match(src, /if \(Object\.hasOwn\(thoughtsBundle, 'enableThoughts'\)\)/);
  assert.match(src, /chat\.settings\.enableThoughts = typeof thoughtsBundle\.enableThoughts === 'boolean'/);
  assert.match(src, /setCurrentThought\(chat, archive\.data\.thoughtsBundle \?\? archive\.data\);/);
  assert.match(src, /archive\.data\.thoughtsBundle\?\.thoughtsHistory \?\? archive\.data\.thoughtsHistory/);
  // 预览能分清这条线心声开没开、历史几条
  assert.match(src, /\['心声', enableThoughts === undefined/);
});
