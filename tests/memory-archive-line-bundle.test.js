const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('保存记忆库连带世界书、正则和预设整包快照', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /async function captureLineBundle\(chat, offlineSettings\)/);
  assert.match(src, /const lineBundle = await captureLineBundle\(chat, offlineSettings\);/);
  assert.match(src, /lineBundle,/);
  // 世界书存内容快照不只存 ID，设置页未保存的勾选也带上
  assert.match(src, /world-book-checkboxes-container/);
  assert.match(src, /const worldBooks = linkedWorldBookIds/);
  assert.match(src, /linkedWorldBookIds: \[\.\.\.lineBundle\.linkedWorldBookIds\]/);
  // 正则只快照绑当前聊天的，全局规则不进存档
  assert.match(src, /db\.renderingRules\.toArray\(\)/);
  assert.match(src, /some\(id => String\(id\) === String\(chat\.id\)\)/);
  // 线下预设存整包内容
  assert.match(src, /offlinePreset = clone\(state\.presets/);
});

test('读档整包换回世界书正则预设，共用物不覆盖、旧存档兼容', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /async function restoreLineBundle\(chat, archive\)/);
  assert.match(src, /if \(!bundle\) return null;/);
  assert.match(src, /const lineRestore = await restoreLineBundle\(chat, archive\);/);
  // 同 ID 内容变了另存副本，不覆盖别的线共用的书/预设；被删了补回
  assert.match(src, /wb_archive_/);
  assert.match(src, /preset_archive_/);
  assert.match(src, /await db\.worldBooks\.put\(clone\(snapshot\)\)/);
  assert.match(src, /await db\.presets\.put\(clone\(presetSnapshot\)\)/);
  // 正则：共绑的只摘本聊天，独绑的删掉，快照绑回并失效缓存
  assert.match(src, /await db\.renderingRules\.update\(rule\.id, \{ chatId: rest \}\)/);
  assert.match(src, /await db\.renderingRules\.add\(\{ \.\.\.rule, chatId: \[chat\.id\] \}\)/);
  assert.match(src, /window\.invalidateRenderingRuleCache\?\.\(\)/);
  // 解析出的关联 ID 落回设置
  assert.match(src, /chat\.settings\.linkedWorldBookIds = lineRestore/);
  assert.match(src, /if \(lineRestore\) chat\.settings\.offlinePresetId = lineRestore\.offlinePresetId/);
  // 预览能分清这条线的世界书和正则
  assert.match(src, /\['渲染正则', renderingRules\]/);
});

test('存档可改名、可按名字搜索', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /async function renameMemoryArchive\(archiveId\)/);
  assert.match(src, /showCustomPrompt\('存档改名'/);
  assert.match(src, /item\.id === archiveId \? \{ \.\.\.item, name: newName\.trim\(\) \} : item/);
  assert.match(src, /memory-archive-btn rename">改名/);
  assert.match(src, /getElementById\('memory-archive-search'\)/);
  assert.match(src, /archiveSearchInput\?\.addEventListener\('input'/);
  assert.match(src, /\(archive\.name \|\| ''\)\.toLowerCase\(\)\.includes\(query\)/);
  assert.match(src, /没有找到匹配的存档/);
  const html = read('src/html/chat-settings-extra.html');
  assert.match(html, /id="memory-archive-search"/);
  assert.match(html, /placeholder="搜索存档名…"/);
});
