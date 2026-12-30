const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('保存记忆库连带线下开关、字数和预设一起保存', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /function captureOfflineSettings\(chat\)/);
  assert.match(src, /const offlineSettings = captureOfflineSettings\(chat\);/);
  assert.match(src, /offlineSettings,/);
  // 开关/字数/预设都进存档 settings，字数默认 1500-2000
  assert.match(src, /isOfflineMode: offlineSettings\.isOfflineMode,/);
  assert.match(src, /offlineMinLength: offlineSettings\.offlineMinLength,/);
  assert.match(src, /offlineMaxLength: offlineSettings\.offlineMaxLength,/);
  assert.match(src, /offlinePresetId: offlineSettings\.offlinePresetId,/);
  assert.match(src, /positiveInt\(settings\.offlineMinLength, 1500\)/);
  assert.match(src, /positiveInt\(settings\.offlineMaxLength, 2000\)/);
});

test('设置页还没点保存的线下编辑也带进存档', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /getElementById\('offline-mode-toggle'\)/);
  assert.match(src, /offline\.isOfflineMode = toggle\.checked === true;/);
  assert.match(src, /getElementById\('offline-min-length-input'\)/);
  assert.match(src, /getElementById\('offline-max-length-input'\)/);
  assert.match(src, /getElementById\('offline-preset-select'\)/);
});

test('读档把线下整包换回，旧存档没存字数不动当前字数', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /const offlineSettings = archive\.data\.offlineSettings \?\? savedSettings;/);
  assert.match(src, /chat\.settings\.isOfflineMode = offlineSettings\.isOfflineMode === true;/);
  assert.match(src, /for \(const key of \['offlineMinLength', 'offlineMaxLength'\]\)/);
  assert.match(src, /if \(Number\.isFinite\(value\) && value > 0\) chat\.settings\[key\] = value;/);
  assert.match(src, /chat\.settings\.offlinePresetId = offlineSettings\.offlinePresetId \?\? null;/);
  // 预览能分清这条线线下开没开、多少字
  assert.match(src, /\['线下模式', offlineSettings\.isOfflineMode == null/);
});
