const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('批量导入预览用全局 escapeHTML，不再报 escapeHtml is not defined', () => {
  const src = read('modules/character/import/batch-import.js');
  assert.doesNotMatch(src, /\bescapeHtml\(/);
  assert.match(src, /escapeHTML\(card\.fileName\)/);
  // 全局定义在 modules/utils.js，名字是大写 HTML
  assert.match(read('modules/utils.js'), /function escapeHTML\(str\)/);

  const listContainer = { innerHTML: '' };
  const selectAll = { checked: false, indeterminate: false };
  const ctx = {
    console,
    window: {},
    document: {
      getElementById: id => (id === 'batch-import-preview-list' ? listContainer : selectAll),
      querySelectorAll: () => []
    },
    escapeHTML: str => (!str ? '' : String(str).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c])))
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  vm.runInContext(`pendingImportCards = [
    { id: 'a', fileName: 'a<b>.json', fileType: 'json', selected: true, parseSuccess: true,
      isEPhoneFormat: false, cardData: { name: '角色<一>', description: '简介&说明' }, avatarBase64: null },
    { id: 'b', fileName: 'b.json', fileType: 'json', selected: true, parseSuccess: true,
      isEPhoneFormat: false, cardData: { name: '角色二', description: '' }, avatarBase64: null },
    { id: 'c', fileName: '坏卡.json', fileType: 'json', selected: false, parseSuccess: false, error: '解析<失败>' }
  ]; renderBatchImportPreview();`, ctx);
  assert.match(listContainer.innerHTML, /角色&lt;一&gt;/);
  assert.match(listContainer.innerHTML, /简介&amp;说明/);
  assert.match(listContainer.innerHTML, /a&lt;b&gt;\.json/);
  assert.match(listContainer.innerHTML, /解析失败: 解析&lt;失败&gt;/);
  assert.match(listContainer.innerHTML, /角色二/);
});
