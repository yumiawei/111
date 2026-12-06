const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 加载 modules/memory/thought-chain-manager.js 的真实实现，
// 只 stub 它在文件末尾注册 DOMContentLoaded 监听所需要的 document。
function loadManager() {
  const code = fs.readFileSync(
    path.join(__dirname, '..', 'modules', 'memory', 'thought-chain-manager.js'),
    'utf8'
  );
  const sandbox = {
    console,
    document: { addEventListener() {}, getElementById: () => null },
    setTimeout,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'thought-chain-manager.js' });
  // 文件里是 const ThoughtChainManager = {...}，不会挂到 global 上，用求值取出来。
  return vm.runInContext('ThoughtChainManager', sandbox);
}

const manager = loadManager();

function withDefaultItems() {
  // 复刻默认配置：底部有一条启用的 assistant 预填 <thinking>，
  // 这正是 pg 桥报错 "Requests ending with a model turn are not supported."
  // 的来源：inject 后 messages 最后一项是 assistant。
  manager.enabled = true;
  manager.behavior = { ...manager.defaultBehavior };
  manager.items = manager.defaultItems.map(item => ({ ...item }));
}

test('正常聊天：思维链预填不再让 messages 以 assistant 结尾', () => {
  withDefaultItems();
  const input = [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好呀' },
    { role: 'user', content: '今天过得怎么样' },
  ];
  const injected = manager.injectIntoMessages(input);
  assert.equal(injected[injected.length - 1].role, 'assistant');
  assert.equal(injected[injected.length - 1].content, '<thinking>\n');

  const fixed = manager.ensureEndsWithUser(injected);
  assert.equal(fixed[fixed.length - 1].role, 'user');
  assert.equal(fixed[fixed.length - 1].content, '今天过得怎么样');
  // vm 沙箱里建的对象和主 realm 原型不同，deepStrictEqual 会误判，先 JSON 归一化。
  assert.deepEqual(
    JSON.parse(JSON.stringify(fixed.map(m => m.role))),
    ['user', 'assistant', 'user']
  );
});

test('重新生成场景：历史本身以 assistant 结尾时也修掉', () => {
  withDefaultItems();
  const input = [
    { role: 'user', content: '讲个故事' },
    { role: 'assistant', content: '从前有座山' },
  ];
  const fixed = manager.ensureEndsWithUser(manager.injectIntoMessages(input));
  assert.equal(fixed[fixed.length - 1].role, 'user');
  assert.equal(fixed[fixed.length - 1].content, '讲个故事');
});

test('空历史或全是 assistant：补一句中性占位，不编用户原话', () => {
  withDefaultItems();
  assert.deepEqual(JSON.parse(JSON.stringify(manager.ensureEndsWithUser(manager.injectIntoMessages([])))), [
    { role: 'user', content: '继续' },
  ]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(manager.ensureEndsWithUser([{ role: 'assistant', content: 'hi' }]))),
    [{ role: 'user', content: '继续' }]
  );
});

test('末尾已经是 user 时原样不动', () => {
  withDefaultItems();
  const input = [
    { role: 'user', content: '在吗' },
    { role: 'assistant', content: '在的' },
    { role: 'user', content: '嗯' },
  ];
  const fixed = manager.ensureEndsWithUser(input);
  assert.deepEqual(fixed, input);
  assert.notEqual(fixed, input); // 返回新数组，不改原数组
});

test('思维链关闭时注入不生效，但兜底仍保证末尾是 user', () => {
  manager.enabled = false;
  manager.behavior = { ...manager.defaultBehavior };
  manager.items = manager.defaultItems.map(item => ({ ...item }));
  const input = [{ role: 'user', content: 'hi' }];
  assert.deepEqual(manager.injectIntoMessages(input), input);
  assert.equal(manager.ensureEndsWithUser(input)[0].role, 'user');
});
