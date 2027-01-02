const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('每个存档有覆盖按钮，确认写清存档名和不可恢复', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /memory-archive-btn overwrite">覆盖/);
  assert.match(src, /row\.querySelector\('\.overwrite'\)\.onclick = \(\) => overwriteMemoryArchive\(archive\.id\)/);
  assert.match(src, /async function overwriteMemoryArchive\(archiveId\)/);
  assert.match(src, /确定要用当前状态覆盖存档/);
  assert.match(src, /存档名字不变，内容和时间将更新为现在。原存档内容将被覆盖，不可恢复。/);
  assert.match(src, /confirmText: '确认覆盖'/);
  // 取消确认不覆盖
  assert.match(src, /if \(!confirmed\) return;\s+try \{\s+await createMemoryArchive\(chat, archive\.name, archive\);/);
});

test('覆盖保留 id 和名字，只换内容和时间，不新建一份', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /async function createMemoryArchive\(chat, archiveName, overwriteArchive = null\)/);
  assert.match(src, /id: overwriteArchive \? overwriteArchive\.id : Date\.now\(\)/);
  assert.match(src, /name: overwriteArchive \? overwriteArchive\.name : archiveName\.trim\(\)/);
  assert.match(src, /timestamp: Date\.now\(\)/);
  // 原地替换同 id 那份，其余存档不动；找不到就报错不新增
  assert.match(src, /archives\.map\(item => \{\s+if \(item\.id !== overwriteArchive\.id\) return item;/);
  assert.match(src, /if \(!replaced\) throw new Error\('要覆盖的存档已不存在'\)/);
  // 新建路径不变
  assert.match(src, /\[\.\.\.archives, archive\]/);
});

test('四个按钮两列排布，窄屏不挤存档名', () => {
  const css = read('css/memory.css');
  assert.match(css, /\.memory-archive-actions \{\s+display: grid;\s+grid-template-columns: repeat\(2, minmax\(52px, auto\)\);/);
  assert.match(css, /\.memory-archive-btn\.overwrite/);
});
