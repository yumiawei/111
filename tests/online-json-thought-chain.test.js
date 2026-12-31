const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function load() {
  const context = { console, window: {} };
  context.globalThis = context;
  vm.createContext(context);
  const core = read('modules/chat/interface-core.js');
  vm.runInContext(core.slice(
    core.indexOf('  function buildOnlineSwitchInstruction'),
    core.indexOf('  function autoOfflineMessageText')
  ), context);
  vm.runInContext(read('modules/ai/response-parser.js'), context);
  return context;
}

// 截图式：thought_chain 里带 stage_check、字符串裸换行、尾逗号
const raw = '[\n'
  + '{"type":"thought_chain","subtext_perception":"她问跨年","character_thoughts":{"钟弋庭":"\n🎀 stage_check 当前处于[STAGE_A: 刚认识宝宝]，保持。\n分寸刚好。"}},\n'
  + '{"type":"narration","name":"钟弋庭","content":"深水湾的冬日午后向来晴朗。"},\n'
  + '{"type":"text","name":"钟弋庭","content":"你打算怎么跨年？"},]';

test('坏 JSON 数组修复解析，thought_chain 不当正文', () => {
  const { parseAiResponse } = load();
  const actions = parseAiResponse(raw);
  assert.equal(actions.map(a => a.type).join(','), 'thought_chain,narration,text');
  assert.equal(actions[1].content, '深水湾的冬日午后向来晴朗。');
  assert.equal(actions[2].content, '你打算怎么跨年？');
});

test('截断的 JSON 数组抢救可见正文，thought_chain 不泄漏', () => {
  const { parseAiResponse } = load();
  const truncated = raw.slice(0, raw.indexOf('你打算') + 3);
  const actions = parseAiResponse(truncated);
  assert.equal(actions[0].type, 'thought_chain');
  assert.ok(actions.some(a => a.type === 'narration' && a.content.includes('深水湾')));
  assert.ok(!JSON.stringify(actions.filter(a => a.type !== 'thought_chain')).includes('stage_check'));
});

test('旧消息整段 JSON 显示时只留正文', () => {
  const { window } = load();
  const shown = window.stripHiddenThoughtText(raw);
  assert.match(shown, /深水湾的冬日午后向来晴朗/);
  assert.match(shown, /你打算怎么跨年/);
  assert.doesNotMatch(shown, /thought_chain|stage_check|subtext_perception/);
});
