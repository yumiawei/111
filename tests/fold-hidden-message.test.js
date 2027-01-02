const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');

function loadActions() {
  const src = fs.readFileSync('modules/message-actions.js', 'utf8');
  const start = src.indexOf('function applyFoldHidden');
  const end = src.indexOf('window.applyFoldHidden = applyFoldHidden;') + 'window.applyFoldHidden = applyFoldHidden;'.length;
  const ctx = { window: {} };
  vm.runInNewContext(src.slice(start, end), ctx);
  return ctx.window.applyFoldHidden;
}

test('隐藏置 isExcluded, 上下文过滤读不到, 恢复还原', () => {
  const apply = loadActions();
  const history = [
    { role: 'user', content: '你好', timestamp: 1 },
    { role: 'assistant', content: '秘密', timestamp: 2 },
    { role: 'user', content: '继续', timestamp: 3 },
  ];
  apply(history[1], true);
  assert.equal(history[1].isFoldHidden, true);
  assert.equal(history[1].isExcluded, true);
  const ctx = history.filter(m => !m.isExcluded && m.type !== 'thought_chain_block');
  assert.deepEqual(ctx.map(m => m.content), ['你好', '继续']);
  apply(history[1], false);
  assert.equal(history[1].isFoldHidden, false);
  assert.equal(history[1].isExcluded, false);
});

test('原本已排除的消息隐藏再恢复仍保持排除', () => {
  const apply = loadActions();
  const msg = { role: 'user', content: 'x', timestamp: 1, isExcluded: true };
  apply(msg, true); apply(msg, true);
  assert.equal(msg.foldHiddenPrevExcluded, true);
  apply(msg, false);
  assert.equal(msg.isExcluded, true);
});

test('菜单/折叠渲染/记忆提取入口齐全', () => {
  const modal = fs.readFileSync('src/html/modals-general.html', 'utf8');
  assert.match(modal, /hide-message-btn[^>]*>隐藏这条（AI不读）/);
  const el = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  assert.match(el, /已隐藏的消息（AI 不读）· 点击恢复/);
  const ext = fs.readFileSync('modules/memory/extraction-support.js', 'utf8');
  assert.match(ext, /!message\.isExcluded/);
  const actions = fs.readFileSync('modules/message-actions.js', 'utf8');
  assert.match(actions, /恢复显示（AI可读）/);
});
