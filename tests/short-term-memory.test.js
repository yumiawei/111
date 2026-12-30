const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));

function fixture() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', checked: false, hidden: false, textContent: '',
      addEventListener() {} });
    return elements.get(id);
  };
  const context = vm.createContext({ window: {}, document: { getElementById: element, addEventListener() {} }, AbortController, console });
  vm.runInContext(read('modules/memory/short-term-memory.js'), context);
  const chat = { id: 'a', settings: { maxMemory: 600, enableAutoMemory: true, autoMemoryInterval: 500,
    shortTermMemorySwitch: { enabled: true, threshold: 3, after: 100 } }, history: [], longTermMemory: [] };
  return { context, api: context.window.ShortTermMemory, chat, element };
}

test('600 → 100 由自定义的长期记忆记录数触发，清空后恢复，原设置及历史不被改写', () => {
  const { api, chat } = fixture();
  chat.history = Array.from({ length: 1000 }, (_, i) => ({ role: 'user', content: `消息${i}` }));
  assert.equal(api.effectiveLimit(chat), 600);
  chat.longTermMemory.push({ content: '一条记录里有很多内容', facts: Array(100).fill('事实') });
  assert.equal(api.effectiveLimit(chat), 600);
  chat.longTermMemory.push({ content: '第二条' }, { content: '第三条' });
  assert.equal(api.effectiveLimit(chat), 100);
  assert.equal(api.effectiveLimit(copy(chat)), 100, '重新加载后按已保存的记录判断');
  chat.longTermMemory = [];
  assert.equal(api.effectiveLimit(chat), 600);
  assert.equal(chat.settings.maxMemory, 600);
  assert.equal(chat.settings.autoMemoryInterval, 500);
  assert.equal(chat.history.length, 1000);
});

test('阈值、切换后条数可独立修改，开关关闭及旧聊天沿用原条数', () => {
  const { api, chat } = fixture();
  chat.settings.shortTermMemorySwitch.threshold = 1;
  chat.settings.shortTermMemorySwitch.after = 80;
  chat.longTermMemory = [{ content: '记忆' }];
  assert.equal(api.effectiveLimit(chat), 80);
  chat.settings.shortTermMemorySwitch.enabled = false;
  assert.equal(api.effectiveLimit(chat), 600);
  delete chat.settings.shortTermMemorySwitch;
  assert.equal(api.effectiveLimit(chat), 600);
  assert.equal(api.effectiveLimit({ settings: {} }), 200);
});

test('每个聊天单独判断，不累计挂载记忆、结构化内部条目或普通记忆概况', () => {
  const { api, chat } = fixture();
  chat.settings.shortTermMemorySwitch.threshold = 1;
  chat.settings.linkedMemoryChatIds = ['b'];
  chat.structuredMemory = { facts: { 喜好: '很多事实' }, decisions: Array(20).fill('内容') };
  chat.normalMemory = { entries: Array(20).fill({ text: '概况' }) };
  const other = copy(chat);
  other.id = 'b';
  other.longTermMemory = [{ content: '另一个聊天的长期记忆' }];
  assert.equal(api.effectiveLimit(other), 100);
  assert.equal(api.effectiveLimit(chat), 600);
});

test('独立群聊只统计本群成员的长期记忆存档，不使用旧共享记录', () => {
  const { api, chat } = fixture();
  chat.isGroup = true;
  chat.settings.groupMemoryMode = 'independent';
  chat.longTermMemory = Array(10).fill({ content: '旧共享记录' });
  chat.groupMemory = { members: { a: { longTermMemory: [{ content: 'a' }] }, b: { longTermMemory: [] } } };
  assert.equal(api.count(chat), 1);
  assert.equal(api.effectiveLimit(chat), 600);
  chat.groupMemory.members.b.longTermMemory.push({ content: 'b1' }, { content: 'b2' });
  assert.equal(api.effectiveLimit(chat), 100);
  chat.groupMemory.members = {};
  assert.equal(api.effectiveLimit(chat), 600);
});

test('非法条数不会导致无限或负数历史截取', () => {
  const { api, chat } = fixture();
  chat.settings.maxMemory = -1;
  assert.equal(api.effectiveLimit(chat), 200);
  chat.settings.shortTermMemorySwitch = { enabled: true, threshold: 0, after: -50 };
  chat.longTermMemory = [{ content: '记忆' }];
  assert.equal(api.effectiveLimit(chat), 100);
  chat.settings.shortTermMemorySwitch = { enabled: true, threshold: Infinity, after: 1.5 };
  assert.equal(api.effectiveLimit(chat), 100);
});

test('设置表单可编辑、预览、保存，切换聊天时重新加载该聊天配置', () => {
  const { api, chat, element } = fixture();
  element('max-memory').value = 600;
  api.load(chat);
  assert.equal(element('short-term-memory-switch-toggle').checked, true);
  assert.equal(element('short-term-memory-switch-options').hidden, false);
  element('short-term-memory-switch-threshold').value = '1';
  element('short-term-memory-switch-after').value = '75';
  chat.longTermMemory.push({ content: '记忆' });
  element('short-term-memory-switch-after').oninput();
  assert.match(element('short-term-memory-switch-status').textContent, /75 条/);
  assert.equal(api.effectiveLimit(chat), 600, '预览不会提前保存配置');
  api.save(chat);
  assert.equal(api.effectiveLimit(chat), 75);
  const restored = copy(chat);
  api.load(restored);
  assert.equal(element('short-term-memory-switch-after').value, 75);
  api.load({ settings: { maxMemory: 20 }, longTermMemory: [] });
  assert.equal(element('short-term-memory-switch-toggle').checked, false);
  assert.equal(element('short-term-memory-switch-options').hidden, true);
});

test('切换后短期只读100条，真实自动总结入口仍每500条完整新消息触发', async () => {
  const { api, chat, context } = fixture();
  chat.settings.shortTermMemorySwitch.threshold = 1;
  chat.longTermMemory = [{ content: '已有长期记忆' }];
  chat.history = Array.from({ length: 499 }, (_, i) => ({ role: 'user', content: `消息${i}`, timestamp: i + 1 }));
  let summaries = 0;
  context.state = { chats: { a: chat } };
  context.triggerAutoSummary = async () => {
    const pending = chat.history.filter(message => message.timestamp > (chat.lastMemorySummaryTimestamp || 0));
    assert.equal(pending.length, 500);
    summaries++;
    chat.lastMemorySummaryTimestamp = pending.at(-1).timestamp;
    chat.longTermMemory.push({ content: `总结${summaries}` });
  };
  const source = read('modules/memory/summary-orchestration.js');
  vm.runInContext(source.slice(source.indexOf('async function checkAndTriggerAutoSummary('), source.indexOf('async function summarizeCallTranscript(')), context);
  assert.equal(chat.history.slice(-api.effectiveLimit(chat)).length, 100);
  await context.checkAndTriggerAutoSummary('a');
  assert.equal(summaries, 0);
  chat.history.push({ role: 'assistant', content: '第500条', timestamp: 500 });
  await context.checkAndTriggerAutoSummary('a');
  await context.checkAndTriggerAutoSummary('a');
  assert.equal(summaries, 1);
  chat.history.push(...Array.from({ length: 500 }, (_, i) => ({ role: 'user', content: `后续${i}`, timestamp: i + 501 })));
  await context.checkAndTriggerAutoSummary('a');
  assert.equal(summaries, 2);
  assert.equal(chat.history.length, 1000);
  assert.equal(chat.settings.autoMemoryInterval, 500);
});

test('设置模板保存独立规则副本，旧模板不会意外启用自动切换', () => {
  const { chat, context } = fixture();
  context.state = { activeChatId: 'a', chats: { a: chat }, globalSettings: {} };
  vm.runInContext(read('modules/chat-settings-presets.js'), context);
  const preset = context.window.getCurrentChatSettings();
  assert.deepEqual(copy(preset.shortTermMemorySwitch), copy(chat.settings.shortTermMemorySwitch));
  preset.shortTermMemorySwitch.after = 20;
  assert.equal(chat.settings.shortTermMemorySwitch.after, 100);
  const oldChat = { settings: {} };
  assert.equal(context.window.getCurrentChatSettings(oldChat).shortTermMemorySwitch.enabled, false);
});
