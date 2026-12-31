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


test('截图式状态卡+嵌套HTML卡+括号状态没有叙事会被判缺正文', () => {
  const { OfflineReplyGuard } = loadGuard();
  const htmlCard = '<div class="card"><div>📜 镇纸下的世家名册 朱批</div><p>寿山石镇纸压着一角折痕，墨迹未干。点击翻看相爷方才划掉的批注：</p><div class="menu"><div>🍲 崔府小厨房 · 晚膳改单 ♨</div><p>崔安一路小跑传来的新谕，原单已被相爷打回重拟：</p></div></div>'
    + '[时间: 建武二十一年三月八日 酉时初(17:05) | 地点: 洛京城·崇仁坊崔宅·岁寒斋 | 当前服装: 素白中衣外罩月白色暗纹对襟长衫，乌木簪束发 | 当前想法: 这丫头一进门扯着袖子软声撒娇，便把我攒了一下午的郁气揉散了大半；外头那些毛头小子也配拿几句酸诗凑到她跟前，且先不动声色敲打一番，晚膳再多添几样她爱吃的菜哄她高兴 | 当前场景: 暮色染窗、烛火初明的岁寒斋罗汉榻旁，案头寿山石镇纸压着合上的世家名册，沉水香与苦茶气交织 | 当前情绪: 郁气渐消、宠溺纵容中藏着几分不动声色的护短与隐晦醋意]';
  const result = OfflineReplyGuard.analyze([
    { type: 'offline_text', content: statusCard },
    { type: 'text', content: htmlCard },
    { type: 'modelscopeimag', prompt: 'ancient couple' }
  ], chat);
  assert.equal(result.ok, false);
  assert.equal(result.bodyLength, 0);
});

test('长文纯文本在卡外时HTML卡不影响通过且归一拆卡到后面', () => {
  const { OfflineReplyGuard } = loadGuard();
  const messages = [
    { type: 'offline_text', content: '<div class="card"><div>名册批注卡，里面的字不算正文</div></div>\n' + longBody },
    { type: 'modelscopeimag', prompt: 'scene' }
  ];
  assert.equal(OfflineReplyGuard.analyze(messages, chat).ok, true);
  const normalized = OfflineReplyGuard.normalize(messages, chat);
  assert.match(normalized[0].content, /^崔谨抬眼/);
  assert.doesNotMatch(normalized[0].content, /名册批注卡/);
  assert.match(normalized[1].content, /名册批注卡/);
});

test('补写提示要求先长文、状态图片只能附加', () => {
  const { OfflineReplyGuard, buildOfflineFormatReminder } = loadGuard();
  const prompt = OfflineReplyGuard.repairPrompt(chat, { bodyLength: 12 });
  assert.match(prompt, /直接重新输出纯文字小说体，不要 JSON/);
  assert.match(prompt, /状态卡\/状况栏\/HTML卡只能排在正文写完之后附加、卡内文字不算正文/);
  const reminder = buildOfflineFormatReminder(chat);
  assert.match(reminder, /先写 1500–2000 字完整长文正文/);
  assert.match(reminder, /【绝对禁止】只给状态卡、HTML 卡或图片/);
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

test('LEPhone式纯文本线下回复整段作正文，末行生图标记拆成图片', () => {
  const { OfflineReplyGuard } = loadGuard();
  const actions = OfflineReplyGuard.parsePlain(longBody + '\n[生图: ancient couple by lamp, warm light]', chat);
  assert.equal(actions[0].type, 'offline_text');
  assert.match(actions[0].content, /崔谨抬眼/);
  assert.doesNotMatch(actions[0].content, /生图/);
  assert.equal(actions[1].prompt, 'ancient couple by lamp, warm light');
  assert.equal(OfflineReplyGuard.analyze(actions, chat).ok, true);
  // 模型仍回 JSON 数组时交回原解析器
  assert.equal(OfflineReplyGuard.parsePlain('[{"type":"offline_text","content":"x"}]', chat), null);
  // 纯文本只有括号状态没有正文仍判缺正文
  const onlyStatus = OfflineReplyGuard.parsePlain('[时间: 酉时 | 地点: 岁寒斋 | 当前想法: 她一撒娇便心软 | 当前情绪: 宠溺]', chat);
  assert.equal(OfflineReplyGuard.analyze(onlyStatus, chat).ok, false);
});

test('线下提示词是纯文字小说体不走JSON，括号状态可解析成卡', () => {
  const { buildOfflineFormatReminder } = loadGuard();
  const reminder = buildOfflineFormatReminder(chat);
  assert.match(reminder, /纯文字小说体/);
  assert.match(reminder, /不要使用 JSON/);
  const trigger = read('modules/ai/trigger-response.js');
  assert.match(trigger, /照 LEPhone 线下机制：纯文字小说体/);
  const element = read('modules/chat/message-element.js');
  assert.match(element, /'当前服装', '当前想法', '当前场景', '当前情绪'/);
  assert.match(element, /括号状态段/);
});
