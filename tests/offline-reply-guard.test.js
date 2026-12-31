const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadGuard() {
  const src = read('modules/chat/interface-core.js');
  const start = src.indexOf('  function buildOnlineSwitchInstruction');
  const end = src.indexOf('  function autoOfflineMessageText');
  const sandbox = { window: {} };
  vm.runInNewContext(src.slice(start, end), sandbox);
  return sandbox.window;
}

const chat = { settings: { isOfflineMode: true, offlineMinLength: 1500, offlineMaxLength: 2000 } };
const statusCard = '<div style="background:#fff8e7"><div>日期 建武二十一年三月八日</div><div>时刻 申时末(16:55)</div><div>地点 洛京城·崇仁坊崔宅 岁寒斋</div><div>天候 暮霞映檐·沉香浮室</div></div>';
const longBody = '崔谨抬眼看着她，方才翻名册时沉下去的脸色一点点缓了过来。他把册子合上推到一旁，伸手替她理了理被晚风吹乱的鬓发，低声道：「谁惹我，倒不如问问是谁一整日不见人影。」她晃着他的袖子撒娇，他便顺势握住她的手腕，将人带到书案边坐下，又吩咐崔安去温一盏她爱喝的甜汤。窗外暮色渐深，沉香在炉中慢慢燃着，他一面听她絮絮说着今日在外头的见闻，一面把那些适龄郎君的名册不动声色地压到了最底下，心里想着往后她的婚事也好、去留也好，总得先过他这一关。她说到兴处笑出声来，他看着她眉眼弯弯的样子，忽然觉得这一整日的烦闷都被这一声笑冲散了，只低低应着，任她靠在自己肩边把话说完。'.repeat(2);

test('状态卡+图片没有正文会被守卫判缺正文', () => {
  const { OfflineReplyGuard } = loadGuard();
  const result = OfflineReplyGuard.analyze([
    { type: 'offline_text', content: statusCard },
    { type: 'modelscopeimag', prompt: 'ancient couple by lamp' }
  ], chat);
  assert.equal(result.ok, false);
  assert.equal(result.hasImage, true);
  assert.ok(result.bodyLength < result.threshold);
});

test('长文在前、状态卡和图片附加时通过，顺序归一为正文第一', () => {
  const { OfflineReplyGuard } = loadGuard();
  const messages = [
    { type: 'text', content: statusCard },
    { type: 'modelscopeimag', prompt: 'ancient couple by lamp' },
    { type: 'offline_text', content: longBody, heartfeltVoice: '心声' }
  ];
  assert.equal(OfflineReplyGuard.analyze(messages, chat).ok, true);
  const normalized = OfflineReplyGuard.normalize(messages, chat);
  assert.equal(normalized[0].type, 'offline_text');
  assert.match(normalized[0].content, /崔谨抬眼/);
  assert.equal(normalized[0].heartfeltVoice, '心声');
  assert.match(normalized[1].content, /日期/);
  assert.equal(normalized[2].type, 'modelscopeimag');
});

test('状态卡粘在长文开头时拆到正文后面', () => {
  const { OfflineReplyGuard } = loadGuard();
  const normalized = OfflineReplyGuard.normalize([
    { type: 'offline_text', content: statusCard + '\n' + longBody },
    { type: 'googleimag', prompt: 'scene' }
  ], chat);
  assert.match(normalized[0].content, /^崔谨抬眼/);
  assert.match(normalized[1].content, /日期/);
  assert.equal(normalized[2].type, 'googleimag');
});

test('补写提示要求先长文、状态图片只能附加', () => {
  const { OfflineReplyGuard, buildOfflineFormatReminder } = loadGuard();
  const prompt = OfflineReplyGuard.repairPrompt(chat, { bodyLength: 12 });
  assert.match(prompt, /第一个元素必须是 type 为 "offline_text" 的长篇叙事正文/);
  assert.match(prompt, /状态卡\/状况栏只能作为正文之后的附加元素，图片只能排在最后/);
  const reminder = buildOfflineFormatReminder(chat);
  assert.match(reminder, /顺序必须是长文正文在前、状态卡其次、图片最后/);
  assert.match(reminder, /【绝对禁止】只返回图片或状态卡\+图片/);
});

test('主回复、推进、候选三条路径都接守卫，状况栏提醒排在线下自检之前', () => {
  const frag = read('src/js-bundles/trigger-response/todo-diary-and-album-context.jsfrag');
  assert.match(frag, /线下正文守卫[\s\S]*OfflineReplyGuard\.repairPrompt/);
  assert.match(frag, /已拦截没有写入聊天/);
  assert.match(frag, /OfflineReplyGuard\.normalize\(messagesArray, chat\)/);
  assert.ok(frag.indexOf('buildStatusBarReminder') < frag.indexOf('buildOfflineFormatReminder(chat)'));
  const propel = read('modules/ai/response-actions.js');
  assert.match(propel, /推进线下同样守正文/);
  assert.match(propel, /OfflineReplyGuard\.normalize\(messagesArray, chat\)/);
  assert.ok(propel.indexOf('buildStatusBarReminder') < propel.indexOf('buildOfflineFormatReminder(chat)'));
  assert.match(read('modules/ai/generation-adjustments.js'), /候选线下回复缺长文正文/);
  assert.match(read('modules/settings/status-bar-presets.js'), /绝不能代替、挤掉或排在正文前面/);
});
