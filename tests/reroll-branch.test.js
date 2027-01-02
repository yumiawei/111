const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadPlan() {
  const src = read('modules/message-actions.js');
  const start = src.indexOf('function planRerollFromMessage');
  const end = src.indexOf('window.planRerollFromMessage');
  assert.ok(start >= 0 && end > start);
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end) + '\nthis.plan = planRerollFromMessage;', ctx);
  return ctx.plan;
}

const history = () => ([
  { role: 'assistant', content: '开场白', timestamp: 1 },
  { role: 'user', content: '第一句', timestamp: 2 },
  { role: 'assistant', content: '回复一', timestamp: 3 },
  { role: 'user', content: '第二句', timestamp: 4 },
  { role: 'assistant', content: '回复二', timestamp: 5 },
  { role: 'assistant', content: '回复二续', timestamp: 6 }
]);

test('选 AI 消息：删这条及之后，重新生成这条', () => {
  const plan = loadPlan()(history(), 3);
  assert.equal(plan.keepUntil, 2);
  assert.equal(plan.removeCount, 4);
});

test('选用户消息：保留这条，删之后全部', () => {
  const plan = loadPlan()(history(), 4);
  assert.equal(plan.keepUntil, 4);
  assert.equal(plan.removeCount, 2);
});

test('开场白/不存在的消息不能重roll', () => {
  const plan = loadPlan();
  assert.equal(plan(history(), 1), null);
  assert.equal(plan(history(), 999), null);
  assert.equal(plan([], 1), null);
});

test('菜单入口、确认文案、自动存档齐全', () => {
  const html = read('src/html/modals-general.html');
  assert.ok(html.includes('id="reroll-from-message-btn"'));
  assert.ok(html.includes('从这里重roll'));
  assert.ok(html.includes('id="branch-from-message-btn"'));
  assert.ok(html.includes('从这里建分支'));
  const actions = read('modules/message-actions.js');
  assert.ok(actions.includes('删除前会自动存一份档到记忆库'));
  assert.ok(actions.includes('先把当前整条线自动存档到记忆库'));
  assert.ok(actions.includes('旧线完整保留'));
  assert.ok(actions.includes('copyChatAsBranch'));
  const order = read('modules/ui/button-order.js');
  assert.ok(order.includes("'reroll-from-message-btn'"));
  assert.ok(order.includes("'branch-from-message-btn'"));
});

test('分支复制截断历史且不带旧存档，存档函数可复用', () => {
  const list = read('modules/chat-list.js');
  assert.ok(list.includes('window.copyChatAsBranch'));
  assert.ok(list.includes('copied.history = copied.history.slice(0, endIndex + 1)'));
  assert.ok(list.includes('delete copied.memoryArchives'));
  const frag = read('src/js-bundles/event-bindings-b/memory-and-api-history.jsfrag');
  assert.ok(frag.includes('async function createMemoryArchive(chat, archiveName'));
  assert.ok(frag.includes('window.createMemoryArchive = createMemoryArchive'));
});

test('分支收回原角色：列表过滤 branchOf，角色内切换，存量自动收回', () => {
  const list = read('modules/chat-list.js');
  assert.ok(list.includes('isBranchHiddenFromList'));
  assert.ok(list.includes('if (window.isBranchHiddenFromList?.(chat)) return false;'));
  assert.ok(list.includes('function branchFamily'));
  assert.ok(list.includes('branchRootId(c) === rootId'));
  assert.ok(list.includes("btn.id = 'branch-switch-btn'"));
  assert.ok(list.includes('showBranchSwitchPanel'));
  // 孤儿分支（原角色已删）仍显示，不藏聊天
  assert.ok(list.includes('state.chats[chat.branchOf]'));
  // 删除分支确认写清不可恢复，子分支改挂上一层
  assert.ok(list.includes('不可恢复。主线和其他分支不受影响'));
  assert.ok(list.includes('child.branchOf = chat.branchOf || root.id'));
  const core = read('modules/chat/interface-core.js');
  assert.ok(core.includes('window.updateBranchSwitchBtn?.(chat)'));
  const html = read('src/html/chat-interface.html');
  assert.ok(html.includes('id="branch-switch-btn"'));
});
