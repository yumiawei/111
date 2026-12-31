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

test('status+长文+图片三段齐全时通过，顺序归一为 status 在最前', () => {
  const { OfflineReplyGuard } = loadGuard();
  const messages = [
    { type: 'text', content: statusCard },
    { type: 'modelscopeimag', prompt: 'ancient couple by lamp' },
    { type: 'offline_text', content: longBody, heartfeltVoice: '心声' }
  ];
  assert.equal(OfflineReplyGuard.analyze(messages, chat).ok, true);
  const normalized = OfflineReplyGuard.normalize(messages, chat);
  assert.match(normalized[0].content, /日期/);
  assert.equal(normalized[1].type, 'offline_text');
  assert.match(normalized[1].content, /崔谨抬眼/);
  assert.equal(normalized[1].heartfeltVoice, '心声');
  assert.equal(normalized[2].type, 'modelscopeimag');
});

test('状态卡粘在长文里时拎到最前面且原样保留', () => {
  const { OfflineReplyGuard } = loadGuard();
  const normalized = OfflineReplyGuard.normalize([
    { type: 'offline_text', content: statusCard + '\n' + longBody },
    { type: 'googleimag', prompt: 'scene' }
  ], chat);
  assert.match(normalized[0].content, /日期/);
  assert.match(normalized[1].content, /^崔谨抬眼/);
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

test('长文纯文本在卡外时HTML附加卡排正文后，status 仍在最前', () => {
  const { OfflineReplyGuard } = loadGuard();
  const messages = [
    { type: 'offline_text', content: statusCard + '\n<div class="card"><div>名册批注卡，里面的字不算正文</div></div>\n' + longBody },
    { type: 'modelscopeimag', prompt: 'scene' }
  ];
  assert.equal(OfflineReplyGuard.analyze(messages, chat).ok, true);
  const normalized = OfflineReplyGuard.normalize(messages, chat);
  assert.match(normalized[0].content, /日期/);
  assert.match(normalized[1].content, /^崔谨抬眼/);
  assert.doesNotMatch(normalized[1].content, /名册批注卡/);
  assert.match(normalized[2].content, /名册批注卡/);
  assert.equal(normalized[3].type, 'modelscopeimag');
});

test('补写提示要求 status 在前、正文居中、图片最后', () => {
  const { OfflineReplyGuard, buildOfflineFormatReminder } = loadGuard();
  const prompt = OfflineReplyGuard.repairPrompt(chat, { bodyLength: 12, missing: ['status', 'body', 'image'] });
  assert.match(prompt, /纯文字小说体、不要 JSON/);
  assert.match(prompt, /缺：前面的 status 状态卡/);
  assert.match(prompt, /最前面先输出 status/);
  const reminder = buildOfflineFormatReminder(chat);
  assert.match(reminder, /最前面先输出 status 状态卡/);
  assert.match(reminder, /紧接着写 1500–2000 字完整长文正文/);
  assert.match(reminder, /只有正文没有前面的 status/);
});

test('主回复、推进、候选三条路径都不拦截不补写，缺段照常落库', () => {
  const frag = read('src/js-bundles/trigger-response/todo-diary-and-album-context.jsfrag');
  assert.match(frag, /线下不拦截、不补写重生成/);
  assert.doesNotMatch(frag, /OfflineReplyGuard\.repairPrompt|已拦截没有写入聊天/);
  assert.match(frag, /OfflineReplyGuard\.normalize\(messagesArray, chat\)/);
  assert.ok(frag.indexOf('buildStatusBarReminder') < frag.indexOf('buildOfflineFormatReminder(chat)'));
  const propel = read('modules/ai/response-actions.js');
  assert.match(propel, /推进线下同样不拦截、不补写重生成/);
  assert.doesNotMatch(propel, /OfflineReplyGuard\.repairPrompt|已拦截没有写入聊天/);
  assert.match(propel, /OfflineReplyGuard\.normalize\(messagesArray, chat\)/);
  assert.ok(propel.indexOf('buildStatusBarReminder') < propel.indexOf('buildOfflineFormatReminder(chat)'));
  const candidate = read('modules/ai/generation-adjustments.js');
  assert.match(candidate, /候选线下缺段不拦截/);
  assert.doesNotMatch(candidate, /候选线下回复不齐全/);
});

test('LEPhone式纯文本线下回复整段作正文，末行生图标记拆成图片', () => {
  const { OfflineReplyGuard } = loadGuard();
  const actions = OfflineReplyGuard.parsePlain('[时间: 酉时 | 地点: 岁寒斋 | 当前情绪: 宠溺]\n' + longBody + '\n[生图: ancient couple by lamp, warm light]', chat);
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

test('只有正文+图片缺前面的 status 会被判不齐全，补写提示点名 status', () => {
  const { OfflineReplyGuard } = loadGuard();
  const result = OfflineReplyGuard.analyze([
    { type: 'offline_text', content: longBody },
    { type: 'modelscopeimag', prompt: 'scene' }
  ], chat);
  assert.equal(result.ok, false);
  assert.equal(result.missing.join(','), 'status');
  assert.equal(result.hasStatus, false);
  assert.match(OfflineReplyGuard.repairPrompt(chat, result), /缺：前面的 status 状态卡/);
});

test('<status> 标签段原样保留并归一到最前，不被正文清洗吞掉', () => {
  const { OfflineReplyGuard } = loadGuard();
  const status = '<status>\n时间: 酉时\n地点: 岁寒斋\n当前情绪: 宠溺\n</status>';
  const messages = [
    { type: 'offline_text', content: longBody + '\n' + status },
    { type: 'modelscopeimag', prompt: 'scene' }
  ];
  assert.equal(OfflineReplyGuard.analyze(messages, chat).hasStatus, true);
  const normalized = OfflineReplyGuard.normalize(messages, chat);
  assert.equal(normalized[0].content, status);
  assert.match(normalized[1].content, /^崔谨抬眼/);
  assert.doesNotMatch(normalized[1].content, /<status>/);
  assert.equal(normalized[2].type, 'modelscopeimag');
});

test('生图开启时缺图片判不齐全，关掉状况栏时不验 status', () => {
  const { OfflineReplyGuard } = loadGuard();
  const needImage = { settings: { ...chat.settings, offlineRequireImage: true } };
  const noImage = OfflineReplyGuard.analyze([
    { type: 'text', content: statusCard },
    { type: 'offline_text', content: longBody }
  ], needImage);
  assert.equal(noImage.missing.join(','), 'image');
  const statusOff = { settings: { ...chat.settings, statusBar: { enabled: false } } };
  assert.equal(OfflineReplyGuard.analyze([{ type: 'offline_text', content: longBody }], statusOff).ok, true);
});

test('崔谨卡式 top_status/bottom_status 英文字段通用识别，首尾各回原位', () => {
  const { OfflineReplyGuard, buildOfflineFormatReminder } = loadGuard();
  const top = '<top_status>\n[Time|建武二十一年三月八日|酉时初(17:05)]\n[Location|洛京城-崇仁坊崔宅 岁寒斋]\n[Weather|暮云收尽·暗香浮窗]\n</top_status>';
  const bottom = '<bottom_status>\n[Stage|阶段二|暗潮涌动]\n[Sentence|手植海棠初着蕊，春风莫教外人攀。]\n[Status|62|80|35]\n[Mind|这丫头一撒娇便心软]\n[DesireMind|想把她扣在怀里不放]\n[Journal|旧年游历趣事一段。|友人评一句。]\n[Storytelling|市井奇谈|茶肆里说书一段。]\n[Audience|茶博士|这相爷今日好兴致。]\n[Audience|落第举子|诗笺怕是藏不住了。]\n[Audience|老掌柜|晚膳怕要添菜喽。]\n</bottom_status>';
  const messages = [
    { type: 'offline_text', content: top + '\n' + longBody + '\n' + bottom },
    { type: 'modelscopeimag', prompt: 'scene' }
  ];
  const result = OfflineReplyGuard.analyze(messages, chat);
  assert.equal(result.hasStatus, true);
  assert.equal(result.ok, true);
  const normalized = OfflineReplyGuard.normalize(messages, chat);
  assert.equal(normalized[0].content, top);
  assert.match(normalized[1].content, /^崔谨抬眼/);
  assert.doesNotMatch(normalized[1].content, /top_status|bottom_status/);
  assert.equal(normalized[2].content, bottom);
  assert.equal(normalized[3].type, 'modelscopeimag');
  assert.match(buildOfflineFormatReminder(chat), /卡内正则\/上一轮已有的 status 格式原样/);
});

test('裸英文字段 [Time|…][Location|…] 也认作 status，不靠世界书明写', () => {
  const { OfflineReplyGuard } = loadGuard();
  const messages = [
    { type: 'offline_text', content: '[Time|建武二十一年三月八日|酉时初] [Location|洛京城-岁寒斋] [Weather|暮云收尽·暗香浮窗]\n' + longBody },
    { type: 'modelscopeimag', prompt: 'scene' }
  ];
  assert.equal(OfflineReplyGuard.analyze(messages, chat).ok, true);
  const normalized = OfflineReplyGuard.normalize(messages, chat);
  assert.match(normalized[0].content, /\[Time\|/);
  assert.match(normalized[1].content, /^崔谨抬眼/);
});

test('照LEPhone卡正则识别：未知自定义标签靠局部正则命中原样保留', () => {
  const { OfflineReplyGuard } = loadGuard();
  const cardChat = { settings: { ...chat.settings }, regex_scripts: [
    { scriptName: '尾部心情卡', findRegex: '/<mood_card>([\\s\\S]*?)<\\/mood_card>/i', replaceString: '<div>$1</div>', placement: [2] },
    { scriptName: '首部天气卡', findRegex: '<sky>([\\s\\S]*?)</sky>', replaceString: '<div>$1</div>', placement: [2] }
  ] };
  const top = '<sky>暮云收尽，暗香浮窗</sky>';
  const bottom = '<mood_card>宠溺纵容，暗藏醋意</mood_card>';
  const messages = [
    { type: 'offline_text', content: top + '\n' + longBody + '\n' + bottom },
    { type: 'modelscopeimag', prompt: 'scene' }
  ];
  assert.equal(OfflineReplyGuard.analyze(messages, cardChat).ok, true);
  const normalized = OfflineReplyGuard.normalize(messages, cardChat);
  assert.equal(normalized[0].content, top);
  assert.match(normalized[1].content, /^崔谨抬眼/);
  assert.equal(normalized[2].content, bottom);
  assert.equal(normalized[3].type, 'modelscopeimag');
});


test('bottom_status 缺 DesireMind/Journal/Storytelling/Audience 判不齐全并点名补写', () => {
  const { OfflineReplyGuard } = loadGuard();
  const top = '<top_status>\n[Time|建武二十一年三月八日|酉时初]\n[Location|洛京城-岁寒斋]\n[Weather|暮云收尽]\n</top_status>';
  const bottom = '<bottom_status>\n[Stage|阶段二|暗潮涌动]\n[Sentence|手植海棠初着蕊。]\n[Status|62|80|35]\n[Mind|这丫头一撒娇便心软]\n</bottom_status>';
  const result = OfflineReplyGuard.analyze([
    { type: 'offline_text', content: top + '\n' + longBody + '\n' + bottom },
    { type: 'modelscopeimag', prompt: 'scene' }
  ], chat);
  assert.equal(result.ok, false);
  assert.ok(result.missing.includes('bottomStatus'));
  assert.equal(result.missingBottomFields.join(','), 'DesireMind,Journal,Storytelling,Audience×3');
  assert.match(OfflineReplyGuard.repairPrompt(chat, result), /DesireMind\/Journal\/Storytelling\/Audience/);
});

test('整页 HTML 私家册模板走隔离 iframe 原样渲染，不剥 script 落粉卡', () => {
  const runtime = fs.readFileSync(path.join(__dirname, '..', 'modules/rendering-rule-runtime.js'), 'utf8');
  assert.match(runtime, /fullHtmlDocumentsToFrames/);
  assert.match(runtime, /sandbox="allow-scripts"/);
  assert.doesNotMatch(runtime, /sandbox="allow-scripts allow-same-origin"/);
  assert.match(runtime, /rr-card-height/);
});

test('世界书思维链注释不显示：完整注释/thinking/孤儿尾巴都剥掉', () => {
  const { OfflineReplyGuard } = loadGuard();
  const chain = '<!--\n先判断阶段：崔谨对<user>是掌上明珠。\n- 最后承诺：正文不出现阶段、好感度等词语。\n-->\n';
  const normalized = OfflineReplyGuard.normalize([
    { type: 'offline_text', content: statusCard + '\n' + chain + longBody },
    { type: 'modelscopeimag', prompt: 'scene' }
  ], chat);
  const body = normalized.find(row => row.type === 'offline_text').content;
  assert.match(body, /^崔谨抬眼/);
  assert.doesNotMatch(body, /最后承诺|-->|思维链/);
  // 截图式旧消息：开头已被吃掉，只剩链尾 + 独占一行的 -->
  const orphan = ', 对她是怎样感情，行为是否超出了该阶段的界线。\n- 最后承诺：我保证严格遵守。\n-->\n岁末的洛京刚落过一场薄雪。';
  assert.equal(OfflineReplyGuard.stripHiddenThought(orphan), '岁末的洛京刚落过一场薄雪。');
  assert.equal(
    OfflineReplyGuard.stripHiddenThought('<thinking>推演中</thinking>\n正文开始'),
    '\n\n正文开始');
  // 代码围栏里的注释示例保留
  const code = '```html\n<!-- 示例 -->\n```';
  assert.equal(OfflineReplyGuard.stripHiddenThought(code), code);
  // 显示层接线：富文本与角色消息都剥
  const ui = read('modules/ui-loaders.js');
  assert.match(ui, /stripHiddenThoughtText\(String\(rawText\), \{ orphanTail: false \}\)/);
  const element = read('modules/chat/message-element.js');
  assert.match(element, /window\.stripHiddenThoughtText\(rawContent\)/);
});
