const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadApply() {
  const src = read('modules/character/import/parsers-and-create.js');
  const start = src.indexOf('// ========== 发送开场白（续上插入 / 清空重开） ==========');
  const end = src.indexOf('// ========== 发送开场白结束 ==========');
  assert.ok(start >= 0 && end > start, '应包含发送开场白 helper');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end) + '\nthis.applyGreetingToChat = applyGreetingToChat;', ctx);
  return ctx.applyGreetingToChat;
}

const makeChat = () => ({
  originalName: '崔谨',
  history: [
    { role: 'assistant', senderName: '崔谨', content: '旧开场', timestamp: 1000 },
    { role: 'user', content: '聊了很久', timestamp: 2000 },
    { role: 'assistant', senderName: '崔谨', content: '上一阶段结尾', timestamp: 3000 }
  ]
});

test('续上插入：原记录全部保留，开场白发到最后面', () => {
  const apply = loadApply();
  const chat = makeChat();
  const msg = apply(chat, '新阶段开场', 'append', 4000);
  assert.equal(chat.history.length, 4);
  assert.deepEqual(chat.history.slice(0, 3).map(m => m.content), ['旧开场', '聊了很久', '上一阶段结尾']);
  assert.equal(chat.history[3], msg);
  assert.equal(msg.role, 'assistant');
  assert.equal(msg.senderName, '崔谨');
  assert.equal(msg.content, '新阶段开场');
  assert.equal(msg.insertedGreeting, true);
  assert.equal(msg.timestamp, 4000);
});

test('续上插入：时间戳保证排在最后一条之后，不串进旧记录', () => {
  const apply = loadApply();
  const chat = makeChat();
  const msg = apply(chat, '新阶段开场', 'append', 2500);
  assert.equal(msg.timestamp, 3001);
  assert.equal(chat.history[chat.history.length - 1], msg);
});

test('清空重开：只留这条开场白（旧行为不变）', () => {
  const apply = loadApply();
  const chat = makeChat();
  apply(chat, '新开场', 'replace', 4000);
  assert.equal(chat.history.length, 1);
  assert.equal(chat.history[0].content, '新开场');
  assert.equal(chat.history[0].insertedGreeting, undefined);
});

test('空聊天续上、坏数据不崩', () => {
  const apply = loadApply();
  const chat = { originalName: '崔谨' };
  apply(chat, '开场', 'append', 100);
  assert.equal(chat.history.length, 1);
  assert.equal(apply(null, 'x', 'append'), null);
  assert.equal(apply(makeChat(), 123, 'append'), null);
});

test('确认提示写清保留/清空，设置入口说明两种发法', () => {
  const src = read('modules/character/import/parsers-and-create.js');
  assert.match(src, /续上当前聊天（推荐）/);
  assert.match(src, /全部保留，不会清空/);
  assert.match(src, /清空重开/);
  assert.match(src, /不可恢复/);
  const html = read('src/html/chat-settings-main.html');
  assert.match(html, /发送 \/ 切换开场白/);
  assert.match(html, /原记录保留、不清空/);
});
