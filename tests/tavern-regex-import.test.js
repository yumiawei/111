const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const engine = require('../modules/rendering-rule-engine.js');

function loadMapper() {
  const window = {};
  const ctx = vm.createContext({ window, console, handleCardImport() {}, handleCharacterFileImport() {}, cancelBatchImport() {}, confirmBatchImport() {} });
  vm.runInContext(fs.readFileSync('modules/character/import/parsers-and-create.js', 'utf8'), ctx);
  return window;
}

test('酒馆正则映射：placement/markdownOnly/disabled/depth/去重/围栏/头像宏', () => {
  const { mapTavernRegexScripts } = loadMapper();
  const rules = mapTavernRegexScripts([
    { id: 'a', scriptName: '状态栏', findRegex: '<status>([\\s\\S]*?)</status>', replaceString: '```html\n<div style="color:red">{{charAvatarPath}}$1</div>\n```', placement: [1, 2], disabled: false, markdownOnly: true, promptOnly: false, maxDepth: 3 },
    { id: 'a', scriptName: '重复', findRegex: 'x', replaceString: 'y', placement: [2] },
    { id: 'b', scriptName: '提示词', findRegex: 'foo', replaceString: 'bar', placement: [2], disabled: true, markdownOnly: false, promptOnly: true, minDepth: 1 },
    { id: 'c', scriptName: '双阶段', findRegex: 'baz', replaceString: 'qux', placement: [], markdownOnly: false, promptOnly: false }
  ], 'chat_1');
  assert.equal(rules.length, 3);
  assert.deepEqual(rules[0].chatId, ['chat_1']);
  assert.deepEqual(rules[0].options.roles, ['user', 'assistant']);
  assert.deepEqual(rules[0].options.stages, ['display']);
  assert.equal(rules[0].options.maxDepth, 3);
  assert.equal(rules[0].options.allowStyleHtml, true);
  assert.equal(rules[0].isEnabled, true);
  assert.ok(!rules[0].template.includes('```'));
  assert.ok(rules[0].template.includes('{{char_avatar}}'));
  assert.deepEqual(rules[1].options.stages, ['context']);
  assert.equal(rules[1].isEnabled, false);
  assert.deepEqual(rules[2].options.stages, ['display', 'context']);
  assert.equal(rules[2].options.roles, undefined);
});

test('酒馆规则深度不再挡正式聊天渲染（通用放行）', () => {
  const rule = { name: '状态栏', chatId: ['chat_1'], regex: '<status>(.*?)</status>', template: '<div>$1</div>', isEnabled: true, options: { stages: ['display'], roles: ['assistant'], maxDepth: 3, allowStyleHtml: true } };
  const near = engine.run('hi <status>ok</status>', [rule], 'chat_1', { role: 'assistant', depth: 2 }, 'display');
  assert.equal(near.isHtml, true);
  assert.ok(near.content.includes('<div>ok</div>'));
  const far = engine.run('hi <status>ok</status>', [rule], 'chat_1', { role: 'assistant', depth: 9 }, 'display');
  assert.equal(far.isHtml, true);
  assert.ok(far.content.includes('<div>ok</div>'));
});

test('默认开项：未设置打开、显式 false 不覆盖、短期记忆默认200、Char待办自动生成默认开', () => {
  const window = { addEventListener() {} };
  const document = { addEventListener() {} };
  const testState = { globalSettings: {} };
  const ctx = vm.createContext({ window, document, console, state: testState });
  vm.runInContext(fs.readFileSync('modules/chat-settings-presets.js', 'utf8'), ctx);
  const chat = { settings: { enableChatFiles: false } };
  window.applyDefaultOnChatSettings(chat);
  assert.equal(window.DEFAULT_ON_CHAT_SETTINGS.length, 15);
  for (const key of window.DEFAULT_ON_CHAT_SETTINGS) {
    assert.equal(chat.settings[key], key === 'enableChatFiles' ? false : true, key);
  }
  assert.equal(chat.settings.maxMemory, 200);
  assert.equal(chat.settings.characterTodos.auto, true);
  const manual = { settings: { maxMemory: 50, characterTodos: { auto: false } } };
  window.applyDefaultOnChatSettings(manual);
  assert.equal(manual.settings.maxMemory, 50);
  assert.equal(manual.settings.characterTodos.auto, false);
  const legacy = { settings: { maxMemory: 10 } };
  window.applyDefaultOnChatSettings(legacy);
  assert.equal(legacy.settings.maxMemory, 200);
  testState.globalSettings.autoBindStickerCategoryIds = [3, 'uncategorized'];
  const newcomer = { settings: { stickerCategoryIds: [1] } };
  window.applyDefaultChatSettings(newcomer);
  assert.deepEqual(newcomer.settings.stickerCategoryIds, [1, 3, 'uncategorized']);
  assert.equal(newcomer.settings.maxMemory, 200);
  for (const old of ['10', null, '']) {
    const chat2 = { settings: { maxMemory: old } };
    window.applyDefaultOnChatSettings(chat2);
    assert.equal(chat2.settings.maxMemory, 200, String(old));
  }
});

test('酒馆正则内联标志 (?s)/(?i:)/(?P< 不再编译失败', () => {
  const rule = { name: '状态栏', chatId: ['chat_1'], regex: '(?s)<status>(?<body>.*?)</status>', template: '<div>$<body></div>', isEnabled: true, options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true } };
  const result = engine.run('hi <status>line1\nline2</status>', [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(result.isHtml, true);
  assert.ok(result.content.includes('line1'));
  const named = { ...rule, regex: '(?i)<STATUS>(?P<body>[\\s\\S]*?)</STATUS>' };
  const second = engine.run('<status>ok</status>', [named], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(second.isHtml, true);
  assert.ok(second.content.includes('<div>ok</div>'));
});

test('酒馆语义：{{match}}/$0/trimStrings/{{char}}/substituteRegex/非法标志', () => {
  const base = { chatId: ['chat_1'], isEnabled: true, options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true } };
  const matchRule = { ...base, name: 'm', regex: '<STATUS>([\\s\\S]*?)</STATUS>', template: '<div>{{match}}|$0|$1</div>', trimStrings: ['<STATUS>', '</STATUS>'] };
  const r1 = engine.run('<STATUS>关注: 128</STATUS>', [matchRule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(r1.isHtml, true);
  assert.ok(r1.content.includes('<div>关注: 128|关注: 128|关注: 128</div>'), r1.content);

  const macroRule = { ...base, name: 'macro', regex: '{{char}}说:([\\s\\S]*)', template: '<div>{{char}}/$1</div>', options: { ...base.options, substituteRegex: 2 } };
  const r2 = engine.run('林夏宜.说:你好', [macroRule], 'chat_1',
    { role: 'assistant', depth: 0, appearanceVariables: { char_name: '林夏宜.', user_name: '安安' } }, 'display');
  assert.equal(r2.isHtml, true);
  assert.ok(r2.content.includes('林夏宜./你好'), r2.content);

  const flagRule = { ...base, name: 'flags', regex: '/<STATUS>(.*?)<\\/STATUS>/gsx', template: '<div>$1</div>' };
  const r3 = engine.run('<STATUS>ok</STATUS>', [flagRule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(r3.isHtml, true);
  assert.ok(r3.content.includes('<div>ok</div>'), r3.content);
});

test('纯文本状态兜底解析：截图同款成卡、普通聊天不误伤', () => {
  const window = {};
  const ctx = vm.createContext({ window, console, document: { createElement: () => ({}) } });
  const source = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  // 只取状态解析段（文件其余部分依赖完整页面环境）
  const start = source.indexOf('const STATUS_KEYS');
  const end = source.indexOf('function renderMixedCardHtml');
  vm.runInContext('const escapeHTML = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");\n' + source.slice(start, end), ctx);
  const parse = window.__parsePlainStatus;
  const parsed = parse('关注: 128 粉丝: 5200万 好感: 100 时间: 2026-12-30 13:32 天气: 冬日晴朗 地点: 湖畔顶层大平层客厅 心声: 这小家伙一发个靠近的表情包过来，我就有点手痒想亲她了。');
  assert.equal(parsed.items.length, 7);
  assert.equal(parsed.items[0].value, '128');
  assert.equal(parsed.items[6].key, '心声');
  assert.ok(parsed.items[6].value.includes('手痒'));
  assert.equal(parse('今天天气: 晴朗，我们去吃饭吧，地点: 家里'), null);
  assert.equal(parse('时间: 明天见'), null);
  assert.equal(parse('她说心情: 很好，然后聊了很久很久，中间隔了好多话好多话好多话好多话好多话好多话好多话好多话好多话，地点: 湖边，天气: 晴'), null);
  // 其他卡格式：复合键（当前时间/内心想法）与 【键】值 写法也要能解析。
  const compound = parse('当前时间: 夜里十点 当前地点: 书房 当前状态: 疲惫 内心想法: 想早点休息了');
  assert.equal(compound.items.length, 4);
  assert.equal(compound.items[0].key, '当前时间');
  const bracket = parse('【时间】夜里十点 【地点】书房 【心情】平静 【好感度】80');
  assert.equal(bracket.items.length, 4);
  assert.equal(bracket.items[3].value, '80');
  assert.equal(bracket.prefix, '');
});

test('通用直跑兜底：普通路径没产出 HTML 时现读直跑本角色酒馆规则', () => {
  const rules = fs.readFileSync('modules/rendering-rules.js', 'utf8');
  assert.ok(rules.includes('metadata.rrDirectTavern'));
  assert.ok(rules.includes('boundRules(fresh)'));
  const messageElement = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  assert.ok(messageElement.includes('tryDirectTavernRules'));
  // 导入字段别名与存放位置别名。
  const { mapTavernRegexScripts, findTavernRegexScripts } = loadMapper();
  const aliased = mapTavernRegexScripts([
    { script_name: '状态', find_regex: '<status>(.*?)</status>', replace_string: '<div>$1</div>', placement: [2] }
  ], 'chat_9');
  assert.equal(aliased.length, 1);
  assert.equal(aliased[0].name, '状态');
  assert.equal(findTavernRegexScripts({ data: { extensions: { regex: [{ findRegex: 'x' }] } } }).length, 1);
});

test('旧消息纯文字状态串：重组 <STATUS> 后走卡正则出微博卡、不是粉色兜底', async () => {
  const window = {};
  const ctx = vm.createContext({ window, console, document: { createElement: () => ({}) } });
  const source = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  const start = source.indexOf('const STATUS_KEYS');
  const end = source.indexOf('function renderMixedCardHtml');
  vm.runInContext('const escapeHTML = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");\n' + source.slice(start, end), ctx);
  const plain = '关注: 128 粉丝: 5200万 好感: 100 时间: 2026-12-30 13:32 天气: 冬日晴朗 地点: 湖畔顶层大平层客厅 心声: 这小家伙一发个靠近的表情包过来，我就有点手痒想亲她了。';
  const rebuilt = window.__rebuildPlainStatusBlock(plain);
  assert.ok(rebuilt.block.startsWith('<STATUS>'));
  assert.ok(rebuilt.block.includes('关注: 128'));
  assert.ok(rebuilt.block.includes('心声: 这小家伙'));
  // 她那条卡正则结构：find 带 <STATUS> 标签，replace 是微博卡 HTML（$1-$7）。
  const rule = {
    name: '微博状态栏', chatId: ['chat_1'], isEnabled: true,
    regex: '<STATUS>\\s*关注:\\s*([^\\n]*?)\\s*粉丝:\\s*([^\\n]*?)\\s*好感:\\s*([^\\n]*?)\\s*时间:\\s*([^\\n]*?)\\s*天气:\\s*([^\\n]*?)\\s*地点:\\s*([^\\n]*?)\\s*心声:\\s*([\\s\\S]*?)\\s*</STATUS>',
    template: '<div class="stb-wb-wrapper"><input type="checkbox" id="stb-wb-toggle"><label for="stb-wb-toggle">演员-林夏宜 发布了新微博</label><div class="stb-wb-main"><span>$1</span> 关注 <span>$2</span> 粉丝 专属好感 $3% $4 $5 发布于 $6 <div>$7</div></div></div>',
    options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true }
  };
  // 纯文字串直接跑规则匹配不到（这就是之前落粉色兜底的原因）。
  const direct = engine.run(plain, [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(direct.isHtml, false);
  // 重组后再跑：出卡自带微博卡。
  const ruled = engine.run(rebuilt.block, [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(ruled.isHtml, true);
  assert.ok(ruled.content.includes('stb-wb-wrapper'));
  assert.ok(ruled.content.includes('5200万'));
  assert.ok(ruled.content.includes('专属好感 100%'));
  assert.ok(!ruled.content.includes('rr-status-card'));
  // 新消息带标签时直接走卡正则。
  const fresh = engine.run('<STATUS>\n关注: 128\n粉丝: 5200万\n好感: 100\n时间: 2026-12-30 13:32\n天气: 冬日晴朗\n地点: 湖畔顶层大平层客厅\n心声: 想亲她。\n</STATUS>', [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(fresh.isHtml, true);
  assert.ok(fresh.content.includes('stb-wb-wrapper'));
  // 没有对应规则时重组也不产 HTML，调用方才用粉色兜底。
  const noRule = engine.run(rebuilt.block, [], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(noRule.isHtml, false);
  // tryRebuiltStatusRules 全链路：有规则出微博卡、无规则返回 null 走粉色兜底。
  ctx.applyRenderingRulesDetailed = async block => engine.run(block, [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  const viaHelper = await vm.runInContext(`tryRebuiltStatusRules(${JSON.stringify(plain)}, 'chat_1', {})`, ctx);
  assert.ok(viaHelper.html.includes('stb-wb-wrapper'));
  ctx.applyRenderingRulesDetailed = async block => engine.run(block, [], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(await vm.runInContext(`tryRebuiltStatusRules(${JSON.stringify(plain)}, 'chat_1', {})`, ctx), null);
});

test('真实链路筛选：规则绑旧聊天ID、同名副本聊天仍出微博卡；异名角色不放行', () => {
  const rule = {
    name: '微博状态栏', chatId: ['chat_old_copy'], isEnabled: true,
    sourceKind: 'tavern-card-regex', sourceChatName: '林夏宜',
    regex: '<STATUS>\\s*关注:\\s*([^\\n]*?)\\s*粉丝:\\s*([^\\n]*?)\\s*好感:\\s*([^\\n]*?)\\s*时间:\\s*([^\\n]*?)\\s*天气:\\s*([^\\n]*?)\\s*地点:\\s*([^\\n]*?)\\s*心声:\\s*([\\s\\S]*?)\\s*</STATUS>',
    template: '<div class="stb-wb-wrapper"><span>$1</span> 关注 <span>$2</span> 粉丝 专属好感 $3% $4 $5 发布于 $6 <div>$7</div></div>',
    options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true,
      targets: { origins: ['ai'], views: ['ephone.chat'], afterEdit: true } }
  };
  const fresh = '<STATUS>\n关注: 128\n粉丝: 5200万\n好感: 100\n时间: 2026-12-30 13:55\n天气: 冬日晴朗\n地点: 湖畔顶层大平层客厅\n心声: 想亲她。\n</STATUS>';
  // 新聊天 ID 不同、名字带线别后缀、消息无 rrOrigin：靠角色名+来源推断放行。
  const meta = { role: 'assistant', depth: 0, rrView: 'ephone.chat', rrOrigin: '',
    chatName: '林夏宜（影后线）', originalName: '林夏宜（影后线）' };
  const result = engine.run(fresh, [rule], 'chat_new_copy', meta, 'display');
  assert.equal(result.isHtml, true, JSON.stringify(result));
  assert.ok(result.content.includes('stb-wb-wrapper'));
  assert.ok(!result.content.includes('rr-status-card'));
  // 通用放行：绑在别的角色身上在正式聊天也能匹配（find 是卡专属格式）。
  const other = engine.run(fresh, [rule], 'chat_jing', { ...meta, chatName: '京明远', originalName: '京明远' }, 'display');
  assert.equal(other.isHtml, true);
  // 旧规则无 sourceChatName、运行时补 scopeChatName 同样放行。
  const legacy = { ...rule, sourceChatName: '', scopeChatName: '林夏宜' };
  assert.equal(engine.run(fresh, [legacy], 'chat_new_copy', meta, 'display').isHtml, true);
});

test('全角冒号/小写标签/字段空格容忍，带标签文本重组后出微博卡', async () => {
  const rule = {
    name: '微博状态栏', chatId: ['chat_1'], isEnabled: true, sourceKind: 'tavern-card-regex',
    regex: '<STATUS>\\s*关注:\\s*([^\\n]*?)\\s*粉丝:\\s*([^\\n]*?)\\s*好感:\\s*([^\\n]*?)\\s*时间:\\s*([^\\n]*?)\\s*天气:\\s*([^\\n]*?)\\s*地点:\\s*([^\\n]*?)\\s*心声:\\s*([\\s\\S]*?)\\s*</STATUS>',
    template: '<div class="stb-wb-wrapper">$1|$2|$3|$7</div>',
    options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true }
  };
  const fullwidth = '<status>\n关注：128\n粉丝：5200万\n好感：100\n时间：2026-12-30 13:55\n天气：冬日晴朗\n地点：湖畔顶层大平层客厅\n心声：想亲她。\n</status>';
  const direct = engine.run(fullwidth, [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  assert.equal(direct.isHtml, true, JSON.stringify(direct));
  assert.ok(direct.content.includes('stb-wb-wrapper'));
  // tryRebuiltStatusRules 对带标签文本不再提前返回。
  const window = {};
  const ctx = vm.createContext({ window, console, document: { createElement: () => ({}) } });
  const source = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  const start = source.indexOf('const STATUS_KEYS');
  const end = source.indexOf('function renderMixedCardHtml');
  vm.runInContext('const escapeHTML = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");\n' + source.slice(start, end), ctx);
  ctx.applyRenderingRulesDetailed = async block => engine.run(block, [rule], 'chat_1', { role: 'assistant', depth: 0 }, 'display');
  const viaHelper = await vm.runInContext(`tryRebuiltStatusRules(${JSON.stringify(fullwidth)}, 'chat_1', {})`, ctx);
  assert.ok(viaHelper.html.includes('stb-wb-wrapper'));
});

test('状态兜底放宽：异名绑定/targets不含普通聊天/来源缺标记/启用字段变体仍出微博卡', async () => {
  // 规则绑在异名角色京明远身上、targets 没勾普通聊天、来源留空、
  // isEnabled 没写只写 enabled:true、sourceKind 也丢了（早期导入/编辑保存）。
  const rule = {
    name: '微博状态栏', chatId: ['chat_jingmingyuan'], enabled: true,
    sourceChatName: '京明远',
    regex: '<STATUS>\\s*关注:\\s*([^\\n]*?)\\s*粉丝:\\s*([^\\n]*?)\\s*好感:\\s*([^\\n]*?)\\s*时间:\\s*([^\\n]*?)\\s*天气:\\s*([^\\n]*?)\\s*地点:\\s*([^\\n]*?)\\s*心声:\\s*([\\s\\S]*?)\\s*</STATUS>',
    template: '<div class="stb-wb-wrapper"><span>$1</span> 关注 <span>$2</span> 粉丝 专属好感 $3% $4 $5 发布于 $6 <div>$7</div></div>',
    options: { stages: ['display'], roles: ['assistant'],
      targets: { origins: [], views: ['ephone.thoughts'], afterEdit: true } }
  };
  const plain = '关注: 128 粉丝: 5200万 好感: 100 时间: 2026-12-30 14:09 天气: 冬日晴朗 地点: 湖畔顶层大平层客厅 心声: 想亲她。';
  const meta = { role: 'assistant', depth: 0, rrView: 'ephone.chat', rrOrigin: '',
    chatName: '林夏宜（影后线）', originalName: '林夏宜（影后线）' };
  // 正常筛选：异名绑定被滤掉，出不了卡（这就是之前一直粉卡的关卡）。
  const window = {};
  const ctx = vm.createContext({ window, console, document: { createElement: () => ({}) } });
  const source = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  const start = source.indexOf('const STATUS_KEYS');
  const end = source.indexOf('function renderMixedCardHtml');
  vm.runInContext('const escapeHTML = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");\n' + source.slice(start, end), ctx);
  const rebuilt = window.__rebuildPlainStatusBlock(plain);
  assert.equal(engine.run(rebuilt.block, [rule], 'chat_linxiayi', meta, 'display').isHtml, true);
  // tryRebuiltStatusRules 全链路：正常没命中后放宽试酒馆规则，出微博卡不是粉卡。
  ctx.applyRenderingRulesDetailed = async (block, chatId, ruleMeta) =>
    engine.run(block, [rule], chatId, { ...meta, ...(ruleMeta || {}) }, 'display');
  const viaHelper = await vm.runInContext(
    `tryRebuiltStatusRules(${JSON.stringify(plain)}, 'chat_linxiayi', {})`, ctx);
  assert.ok(viaHelper.html.includes('stb-wb-wrapper'), JSON.stringify(viaHelper));
  assert.ok(viaHelper.html.includes('5200万'));
  assert.ok(!viaHelper.html.includes('rr-status-card'));
  // 规范 <STATUS> 块（新消息）同样走放宽，不再提前放弃。
  const viaFresh = await vm.runInContext(
    `tryRebuiltStatusRules(${JSON.stringify(rebuilt.block)}, 'chat_linxiayi', {})`, ctx);
  assert.ok(viaFresh.html.includes('stb-wb-wrapper'));
  // 普通规则不参与放宽：绑异名的普通规则匹配得上也不许产出。
  const normal = { name: '普通规则', chatId: ['chat_jingmingyuan'], isEnabled: true,
    regex: '关注: ([^\\n]*)', template: '<div class="normal-card">$1</div>',
    options: { stages: ['display'] } };
  ctx.applyRenderingRulesDetailed = async (block, chatId, ruleMeta) =>
    engine.run(block, [normal], chatId, { ...meta, ...(ruleMeta || {}) }, 'display');
  assert.equal(await vm.runInContext(
    `tryRebuiltStatusRules(${JSON.stringify(plain)}, 'chat_linxiayi', {})`, ctx), null);
  // 关掉的酒馆规则放宽也不许跑。
  const disabled = { ...rule, isEnabled: false };
  ctx.applyRenderingRulesDetailed = async (block, chatId, ruleMeta) =>
    engine.run(block, [disabled], chatId, { ...meta, ...(ruleMeta || {}) }, 'display');
  assert.equal(await vm.runInContext(
    `tryRebuiltStatusRules(${JSON.stringify(plain)}, 'chat_linxiayi', {})`, ctx), null);
  // 上下文阶段不放宽，免得状态卡 HTML 进提示词。
  assert.equal(engine.run(rebuilt.block, [rule], 'chat_linxiayi',
    { ...meta, rrStatusFallback: true }, 'context').isHtml, false);
});

test('编辑器测当前规则：范围/来源/阶段/保护HTML 都不挡，纯文字补标签后出微博卡', () => {
  // 复现用户截图：规则启用、测试聊天林夏宜（影后线）、AI生成/角色/普通消息/显示/当前规则，
  // 却显示 0 处匹配。规则绑异名聊天、roles 只含 user、stages 只有 context、
  // targets 没勾普通聊天、protectHtml 开着——真实筛选全挡，测当前规则不该挡。
  const rule = {
    name: '微博状态栏', chatId: ['chat_jingmingyuan'], isEnabled: true,
    regex: '<STATUS>\\s*关注:\\s*([^\\n]*?)\\s*粉丝:\\s*([^\\n]*?)\\s*好感:\\s*([^\\n]*?)\\s*时间:\\s*([^\\n]*?)\\s*天气:\\s*([^\\n]*?)\\s*地点:\\s*([^\\n]*?)\\s*心声:\\s*([\\s\\S]*?)\\s*</STATUS>',
    template: '<div class="stb-wb-wrapper">$1|$2|$3|$7</div>',
    options: { stages: ['context'], roles: ['user'], allowStyleHtml: true, protectHtml: true,
      targets: { origins: ['user'], views: ['ephone.thoughts'], afterEdit: true },
      condition: { contains: '不存在的词' } }
  };
  const tagged = '<STATUS>\n关注: 128\n粉丝: 5200万\n好感: 100\n时间: 2026-12-30 13:32\n天气: 冬日晴朗\n地点: 湖畔顶层大平层客厅\n心声: 测试一下\n</STATUS>';
  const meta = { messageId: 'preview', role: 'assistant', type: 'text', field: 'content',
    rrView: 'ephone.chat', rrOrigin: 'ai', rrEdited: false, rrMode: '',
    chatName: '林夏宜（影后线）', originalName: '林夏宜（影后线）' };
  // 不带 rrTestCurrent：真实筛选挡成 0 匹配（截图原样）。
  assert.equal(engine.run(tagged, [rule], 'chat_linxiayi', meta, 'display', true).trace[0].matched, 0);
  // 测当前规则：匹配出微博卡。
  const tested = engine.run(tagged, [rule], 'chat_linxiayi', { ...meta, rrTestCurrent: true }, 'display', true);
  assert.equal(tested.trace[0].matched, 1, JSON.stringify(tested.trace));
  assert.ok(tested.content.includes('stb-wb-wrapper'));
  assert.ok(tested.content.includes('5200万'));
  // 粘贴丢标签只剩纯文字：重组回 <STATUS> 后同样匹配（工作台测试的重试路径）。
  const window = {};
  const ctx = vm.createContext({ window, console, document: { createElement: () => ({}) } });
  const source = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  const start = source.indexOf('const STATUS_KEYS');
  const end = source.indexOf('function renderMixedCardHtml');
  vm.runInContext('const escapeHTML = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");\n' + source.slice(start, end), ctx);
  const plain = tagged.replace(/<\/?STATUS>/gi, '\n');
  assert.equal(engine.run(plain, [rule], 'chat_linxiayi', { ...meta, rrTestCurrent: true }, 'display', true).trace[0].matched, 0);
  const rebuilt = window.__rebuildPlainStatusBlock(plain);
  const retried = engine.run(rebuilt.block, [rule], 'chat_linxiayi', { ...meta, rrTestCurrent: true }, 'display', true);
  assert.equal(retried.trace[0].matched, 1);
  assert.ok(retried.content.includes('stb-wb-wrapper'));
  // 关掉的规则测当前规则仍报关闭，不假装匹配。
  const disabled = { ...rule, isEnabled: false };
  assert.equal(engine.run(tagged, [disabled], 'chat_linxiayi', { ...meta, rrTestCurrent: true }, 'display', true).trace[0].matched, 0);
});

test('正式聊天正文末尾带状态段：混合渲染不再抢先粉卡，重组出微博卡且保留正文', async () => {
  // 复现：编辑器测试 1 处匹配，正式聊天还是粉卡。世界书要求状态段在回复末尾，
  // 整条消息是「正文 + <STATUS>…</STATUS>」，走不到整条标签块分支；
  // 而 <STATUS> 本身会被 hasCardHtml 当自定义标签命中混合渲染直接做粉卡，
  // 卡规则（含放宽兜底）根本没机会跑。修复后带状态标签先重组跑卡规则。
  const window = {};
  const ctx = vm.createContext({ window, console, document: { createElement: () => ({}) } });
  const source = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  const cardStart = source.indexOf('const CARD_BLOCK_TAGS');
  const cardEnd = source.indexOf('// 纯文本状态栏兜底');
  const start = source.indexOf('const STATUS_KEYS');
  const end = source.indexOf('function renderMixedCardHtml');
  vm.runInContext('const escapeHTML = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");\n'
    + source.slice(cardStart, cardEnd) + source.slice(start, end), ctx);
  const message = '她笑了笑，靠近过来。\n<STATUS>\n关注: 128\n粉丝: 5200万\n好感: 100\n'
    + '时间: 2026-12-30 14:35\n天气: 冬日晴朗\n地点: 湖畔顶层大平层客厅\n心声: 想亲她。\n</STATUS>';
  // 病灶确认：正文+状态段会被混合渲染抢先（旧顺序下 rebuilt 永远不跑）。
  assert.equal(vm.runInContext(`hasCardHtml(${JSON.stringify(message)})`, ctx), true);
  // 规则按存储形态：绑异名聊天、targets 没勾普通聊天，正常筛选匹配不到，
  // 只能靠状态放宽兜底——编辑器测当前规则绕过筛选所以能匹配。
  const rule = {
    name: '微博状态栏', chatId: ['chat_jingmingyuan'], isEnabled: true,
    sourceKind: 'tavern-card-regex', sourceChatName: '京明远',
    regex: '<STATUS>\\s*关注:\\s*([^\\n]*?)\\s*粉丝:\\s*([^\\n]*?)\\s*好感:\\s*([^\\n]*?)\\s*时间:\\s*([^\\n]*?)\\s*天气:\\s*([^\\n]*?)\\s*地点:\\s*([^\\n]*?)\\s*心声:\\s*([\\s\\S]*?)\\s*</STATUS>',
    template: '<div class="stb-wb-wrapper"><span>$1</span> 关注 <span>$2</span> 粉丝 专属好感 $3% $4 $5 发布于 $6 <div>$7</div></div>',
    options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true,
      targets: { origins: [], views: ['ephone.thoughts'], afterEdit: true } }
  };
  const meta = { role: 'assistant', depth: 0, rrView: 'ephone.chat', rrOrigin: 'ai',
    chatName: '林夏宜（影后线）', originalName: '林夏宜（影后线）' };
  // 通用放行后异名绑定在正式聊天也能直接匹配（用户要求所有酒馆规则都能匹配）。
  assert.equal(engine.run(message, [rule], 'chat_linxiayi', meta, 'display').isHtml, true);
  ctx.applyRenderingRulesDetailed = async (block, chatId, ruleMeta) =>
    engine.run(block, [rule], chatId, { ...meta, ...(ruleMeta || {}) }, 'display');
  const viaHelper = await vm.runInContext(
    `tryRebuiltStatusRules(${JSON.stringify(message)}, 'chat_linxiayi', {})`, ctx);
  assert.ok(viaHelper.html.includes('stb-wb-wrapper'), JSON.stringify(viaHelper));
  assert.ok(viaHelper.html.includes('5200万'));
  assert.ok(!viaHelper.html.includes('rr-status-card'));
  assert.equal(viaHelper.prefix, '她笑了笑，靠近过来。');
  assert.equal(viaHelper.suffix, '');
  // 状态段后还有尾随文字：作 suffix 保留，不污染心声字段。
  const tailed = await vm.runInContext(
    `tryRebuiltStatusRules(${JSON.stringify(message + '\n（未完待续）')}, 'chat_linxiayi', {})`, ctx);
  assert.equal(tailed.suffix, '（未完待续）');
  assert.ok(tailed.html.includes('想亲她。'));
  assert.ok(!tailed.html.includes('未完待续'));
  // 源码顺序守卫：普通分支带状态标签必须先跑重组、混合渲染在后。
  const branch = source.slice(source.indexOf('const rebuiltStatus = !isUser'));
  assert.ok(branch.indexOf('tryRebuiltStatusRules') < branch.indexOf('renderMixedCardHtml(plainText)'));
});

test('微博卡整页样式：全局规则作用域化保留、图片约束、checkbox 展开不丢', () => {
  const runtime = fs.readFileSync('modules/rendering-rule-runtime.js', 'utf8');
  const start = runtime.indexOf('function scopeCardCss');
  const end = runtime.indexOf('// 酒馆卡状态栏专用净化');
  const ctx = vm.createContext({ console });
  vm.runInContext(runtime.slice(start, end) + '\nthis.scopeCardCss = scopeCardCss;', ctx);
  const css = "@import url('https://fonts.example/x.css');"
    + '*{margin:0;box-sizing:border-box}'
    + 'body{width:100vw;font-family:serif}'
    + '.stb-wb-wrapper{max-width:340px;margin:0 auto}'
    + '.stb-wb-wrapper *{box-sizing:border-box}'
    + '.stb-wb-header img{width:100%;height:120px;object-fit:cover}'
    + 'img{max-width:100%}'
    + '#stb-wb-toggle:checked ~ .stb-wb-main{display:block}'
    + '@media (max-width:400px){.stb-wb-wrapper{max-width:100%}}'
    + '@keyframes stb-fade{from{opacity:0}to{opacity:1}}';
  const scoped = ctx.scopeCardCss(css, 'rr-card-test');
  assert.ok(!scoped.includes('@import'), scoped);
  assert.ok(scoped.includes('.rr-card-test,.rr-card-test *{margin:0;box-sizing:border-box}'), scoped);
  assert.ok(scoped.includes('.rr-card-test{width:100%;font-family:serif}'), scoped);
  assert.ok(scoped.includes('.rr-card-test .stb-wb-wrapper{max-width:340px') || scoped.includes('.rr-card-test .stb-wb-wrapper{') || scoped.includes('.rr-card-test .stb-wb-wrapper,'), scoped);
  assert.ok(scoped.includes('.rr-card-test .stb-wb-wrapper *{box-sizing:border-box}'), scoped);
  assert.ok(scoped.includes('.rr-card-test .stb-wb-header img{width:100%;height:120px;object-fit:cover}'), scoped);
  assert.ok(scoped.includes('.rr-card-test img{max-width:100%}'), scoped);
  assert.ok(scoped.includes('.rr-card-test #stb-wb-toggle:checked ~ .stb-wb-main{display:block}'), scoped);
  assert.ok(scoped.includes('@media (max-width:400px){') && scoped.includes('.rr-card-test .stb-wb-wrapper') && scoped.includes('max-width:100%'), scoped);
  assert.ok(scoped.includes('@keyframes stb-fade'), scoped);
  // 净化包装与预览路径守卫：作用域容器 + img 约束在，预览不再严格净化剥样式。
  assert.ok(runtime.includes('rr-card-scope'));
  assert.ok(runtime.includes('img{max-width:100%;height:auto}'));
  // 超宽卡完整显示：作用域内 box-sizing + 量宽等比缩小，不靠 overflow 裁右边。
  assert.ok(runtime.includes('*::before'));
  assert.ok(runtime.includes('box-sizing:border-box'));
  assert.ok(runtime.includes('function fitCardScope'));
  assert.ok(runtime.includes('kid.style.zoom'));
  assert.ok(runtime.includes('MutationObserver'));
  // all7：zoom 后复量、没缩到位 transform scale 兜底，量宽含绝对定位与 scrollWidth，
  // 进视口/延迟补量（插入时聊天页藏着量宽为 0 的卡不能一直缺右边）。
  assert.ok(runtime.includes('measureCardSpan'));
  assert.ok(runtime.includes('scope.scrollWidth'));
  assert.ok(runtime.includes('scale(${extra})'));
  assert.ok(runtime.includes('IntersectionObserver'));
  assert.ok(runtime.includes('tavern-all12'));
  const renderingCss = fs.readFileSync('css/chat/rendering-and-images.css', 'utf8');
  assert.ok(renderingCss.includes('.message-bubble:has(.rr-card-scope)'));
  assert.ok(renderingCss.includes('.content:has(.rr-card-scope)'));
  assert.ok(renderingCss.includes('.message-wrapper:has(.rr-card-scope) { max-width: 100%; width: 100%; align-self: stretch; }'));
  const preview = fs.readFileSync('modules/rendering-rule-preview.js', 'utf8');
  assert.ok(preview.includes('sanitizeCardHtml(result.content)'));
  const workbench = fs.readFileSync('modules/rendering-rule-workbench.js', 'utf8');
  assert.ok(workbench.includes('sanitizeCardHtml(result.content)'));
  // 展开区 max-height:100vh 不能被收成 %（按折叠父高算会看不见字段）。
  const scopedVh = ctx.scopeCardCss('.stb-wb-main{max-height:0;overflow:hidden}#stb-wb-toggle:checked ~ .stb-wb-main{max-height:100vh}', 'rr-card-test');
  assert.ok(scopedVh.includes('max-height:100vh'), scopedVh);
  // Via label[for] 兜底委托 + 版本标记在。
  assert.ok(runtime.includes("trigger?.tagName === 'LABEL'"));
  assert.ok(runtime.includes('__EPHONE_RENDER_VERSION'));
  assert.ok(workbench.includes('渲染版本'));
  // 正文带 HTML 卡 + 纯文字状态串时不能跳过重组（正式聊天一直粉卡的关卡）。
  const messageElement = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  assert.ok(!messageElement.includes('|| !hasCardHtml(plainText))'));
  assert.ok(!messageElement.includes('|| !hasCardHtml(combinedText))'));
});

test('通用酒馆规则：正式聊天显示阶段不被绑定/角色/深度/条件挡住，promptOnly 仍不显示', () => {
  const rule = {
    name: '其他卡规则', chatId: ['chat_other_card'], isEnabled: true,
    sourceKind: 'tavern-card-regex', sourceChatName: '别的角色',
    regex: '<MOOD>([\\s\\S]*?)</MOOD>',
    template: '<div class="mood-card">$1</div>',
    options: { stages: ['display'], roles: ['user'], types: ['offline_text'],
      maxDepth: 0, allowStyleHtml: true,
      targets: { origins: [], views: ['ephone.thoughts'], afterEdit: false },
      condition: { contains: '不存在的词' } }
  };
  const meta = { role: 'assistant', type: 'text', depth: 99, rrView: 'ephone.chat',
    rrOrigin: 'ai', rrEdited: true, chatName: '林夏宜（影后线）', originalName: '林夏宜（影后线）' };
  const result = engine.run('正文 <MOOD>开心</MOOD>', [rule], 'chat_linxiayi', meta, 'display');
  assert.equal(result.isHtml, true, JSON.stringify(result));
  assert.ok(result.content.includes('mood-card'));
  assert.ok(result.content.includes('开心'));
  // promptOnly（只进上下文）不该在显示阶段渲染。
  const promptOnly = { ...rule, options: { ...rule.options, stages: ['context'] } };
  assert.equal(engine.run('正文 <MOOD>开心</MOOD>', [promptOnly], 'chat_linxiayi', meta, 'display').isHtml, false);
  // 关掉的规则仍不跑；普通规则不参与通用放行。
  assert.equal(engine.run('正文 <MOOD>开心</MOOD>', [{ ...rule, isEnabled: false }], 'chat_linxiayi', meta, 'display').isHtml, false);
  const plainRule = { name: '普通', chatId: ['chat_other'], isEnabled: true,
    regex: '<MOOD>([\\s\\S]*?)</MOOD>', template: '<div>$1</div>', options: { stages: ['display'] } };
  assert.equal(engine.run('正文 <MOOD>开心</MOOD>', [plainRule], 'chat_linxiayi', meta, 'display').isHtml, false);
  // 预览字段不重复：显示阶段隐藏处理结果框，只留设备预览。
  const workbench = fs.readFileSync('modules/rendering-rule-workbench.js', 'utf8');
  assert.ok(workbench.includes("$('rr-test-output').hidden = !host.hidden"));
});

test('酒馆正则默认 dotAll：.* 跨行匹配整段内容', () => {
  const rule = { name: '跨行卡', chatId: ['chat_1'], isEnabled: true, sourceKind: 'tavern-card-regex',
    regex: '<CARD>(.*)</CARD>', template: '<div class="x-card">$1</div>',
    options: { stages: ['display'], allowStyleHtml: true } };
  const result = engine.run('<CARD>第一行\n第二行</CARD>', [rule], 'chat_1', { role: 'assistant' }, 'display');
  assert.equal(result.isHtml, true, JSON.stringify(result));
  assert.ok(result.content.includes('第二行'));
});

test('正式聊天状态兜底照 lingsha 现读现跑：不吃规则缓存/暂停开关/Worker 队列', () => {
  const rules = fs.readFileSync('modules/rendering-rules.js', 'utf8');
  const runtime = fs.readFileSync('modules/rendering-rule-runtime.js', 'utf8');
  // 状态兜底现读数据库（5 秒短缓存共享，增删改立即失效），
  // 不走可能为空/过期的 activeRules 缓存。
  assert.ok(rules.includes('metadata.rrStatusFallback && window.RenderingRuleRuntime'));
  assert.ok(rules.includes('boundRules(await loadFreshEnabledRules())'));
  // 空缓存不钉死，规则随后导入/启用能重新读到。
  assert.ok(rules.includes('cacheToPopulate.activeRulesPromise = null'));
  // 暂停开关与 Worker 队列不挡状态兜底（测试 preview 本就绕过暂停，两边须一致）。
  assert.ok(runtime.includes('!preview && !meta.rrStatusFallback'));
  assert.ok(runtime.includes('const needsIsolation = !meta.rrStatusFallback'));
  assert.ok(runtime.includes('if (meta.rrStatusFallback || !rules.some'));
  assert.ok(runtime.includes('tavern-all12'));
});

test('管道段状态栏解析重组 + HTML 卡缩放下限可读', () => {
  const messageElement = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  const start = messageElement.indexOf('function parsePipeStatus');
  const end = messageElement.indexOf('window.__parsePipeStatus');
  const ctx = vm.createContext({ console });
  vm.runInContext(messageElement.slice(start, end) + '\nthis.parsePipeStatus = parsePipeStatus;', ctx);
  const sample = '[Basic|2026年12月30日|10:17 周三|太平半山璟峯一楼餐厅|阴天微凉|深灰色羊绒开衫配亚麻长裤]\n'
    + '[Love|78|+1|明明快到上班时间却特意推迟了出门。]\n'
    + '[Activities|机械表维修记录|清晨六点半完成校准。|私人厨师|早餐改为鲜虾云吞面。]';
  const parsed = ctx.parsePipeStatus(sample);
  assert.equal(parsed.sections.length, 3);
  assert.equal(parsed.sections[0].name, 'Basic');
  assert.equal(parsed.sections[1].fields[0], '78');
  assert.equal(ctx.parsePipeStatus('普通聊天 [a|b] 不成卡'), null);
  // 重组多形态候选 + 结构化兜底都在，不再落原始管道文字粉卡。
  assert.ok(messageElement.includes('parsePipeStatus(candidate[2])'));
  assert.ok(messageElement.includes('`<STATUS>\\n${pipeBlock}\\n</STATUS>`'));
  assert.ok(messageElement.includes('renderPipeStatusCard'));
  // 缩放下限 0.85、到下限横滑、气泡占满整行、装饰贴纸不撑量宽。
  const runtime = fs.readFileSync('modules/rendering-rule-runtime.js', 'utf8');
  assert.ok(runtime.includes('MIN_FIT_RATIO = 0.85'));
  assert.ok(!runtime.includes('Math.max(0.3,'));
  assert.ok(runtime.includes('rr-fit-floor'));
  assert.ok(runtime.includes('left - 16'));
  const renderingCss = fs.readFileSync('css/chat/rendering-and-images.css', 'utf8');
  assert.ok(renderingCss.includes('align-self: stretch'));
  assert.ok(renderingCss.includes('.rr-card-scope.rr-fit-floor'));
});

test('卡顿优化：规则现读短缓存、结果键哈希+并发去重、量宽同宽跳过', () => {
  const rules = fs.readFileSync('modules/rendering-rules.js', 'utf8');
  // 状态栏/直跑兜底不再每条消息全表读，5 秒共享一次，失效走 reset。
  assert.ok(rules.includes('loadFreshEnabledRules'));
  assert.ok(rules.includes('now - freshRulesCache.at < 5000'));
  assert.ok(rules.includes('freshRulesCache = null;'));
  assert.equal((rules.match(/= (?:await )?db\.renderingRules\.toArray\(\)/g) || []).length, 3,
    '全表读只剩现读缓存/普通缓存/历史过滤三处（规则列表页除外）');
  const runtime = fs.readFileSync('modules/rendering-rule-runtime.js', 'utf8');
  // 结果键不再拼接完整模板，短哈希 + 同键并发共用一次执行。
  assert.ok(runtime.includes('function hashText'));
  assert.ok(runtime.includes('inflight'));
  assert.ok(!runtime.includes('rules.map(rule => [engine.fingerprint(rule)'));
  // 量宽：同宽跳过、定位缓存、resize 防抖、点击/图片强制重测。
  assert.ok(runtime.includes('rrFitWidth'));
  assert.ok(runtime.includes('positionCache'));
  assert.ok(runtime.includes('scheduleFitCardScopes([scope], true)'));
  assert.ok(runtime.includes('resizeTimer'));
  // 照 lingsha：只跑全局+本角色规则、旧消息不因深度变化重跑、批量并行建元素。
  assert.ok(rules.includes('boundRules'));
  assert.ok(rules.includes('hasTavern(bound)'));
  assert.ok(runtime.includes('usesVolatileMeta'));
  const interfaceCore = fs.readFileSync('modules/chat/interface-core.js', 'utf8');
  assert.ok(interfaceCore.includes('Promise.all(initialMessages.map'));
  assert.ok(interfaceCore.includes('Promise.all(messagesToPrepend.map'));
});

test('卡内 onclick+script 点击展开：委托模拟通用解析，不执行任意 JS', () => {
  const runtime = fs.readFileSync('modules/rendering-rule-runtime.js', 'utf8');
  const start = runtime.indexOf('function extractCardFunctions');
  const end = runtime.indexOf('// 酒馆卡状态栏专用净化');
  const ctx = vm.createContext({ console });
  vm.runInContext(runtime.slice(start, end)
    + '\nthis.extractCardFunctions = extractCardFunctions;'
    + '\nthis.parseCardClickOps = parseCardClickOps;'
    + '\nthis.isCounterClick = isCounterClick;', ctx);
  const script = `
    function toggleSubDials(el) {
      var d = document.getElementById('sub-dials');
      d.classList.toggle('open');
      el.classList.toggle('active');
    }
    function openPwModal() {
      const m = document.querySelector('.pw-modal');
      m.style.display = 'flex';
      document.body.classList.add('modal-open');
    }
    function closePwModal(ev) {
      ev.stopPropagation();
      document.getElementById('pw-modal').style.display = 'none';
    }
    const likeIt = (el) => { el.textContent = parseInt(el.textContent) + 1; };
  `;
  const functions = ctx.extractCardFunctions(script);
  const idMap = new Map([['sub-dials', 'sub-dials-rr1'], ['pw-modal', 'pw-modal-rr1']]);
  const toggle = ctx.parseCardClickOps('toggleSubDials(this)', functions, idMap);
  assert.ok(toggle.some(op => op.op === 'toggleClass' && op.v === 'open'
    && op.target[0].t === 'id' && op.target[0].v === 'sub-dials-rr1'), JSON.stringify(toggle));
  assert.ok(toggle.some(op => op.op === 'toggleClass' && op.target[0].t === 'self'));
  const open = ctx.parseCardClickOps('openPwModal()', functions, idMap);
  assert.ok(open.some(op => op.op === 'setStyle' && op.prop === 'display' && op.v === 'flex'
    && op.target[0].v === '.pw-modal'), JSON.stringify(open));
  const close = ctx.parseCardClickOps('closePwModal(event)', functions, idMap);
  assert.ok(close.some(op => op.op === 'setStyle' && op.v === 'none'
    && op.target[0].v === 'pw-modal-rr1'), JSON.stringify(close));
  // 内联 onclick 直接切换显隐、closest/querySelector 链、hidden 切换。
  const inline = ctx.parseCardClickOps(
    "this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none'",
    functions, idMap);
  assert.ok(inline.some(op => op.op === 'toggleStyle' && op.prop === 'display'), JSON.stringify(inline));
  const chained = ctx.parseCardClickOps(
    "this.closest('.watch').querySelector('.sub').classList.toggle('show')", functions, idMap);
  assert.deepEqual(chained[0].target.map(s => s.t), ['self', 'closest', 'query']);
  // 计数与未知函数不误判成展开；未知 onclick 走启发式兜底标记。
  assert.equal(ctx.isCounterClick(functions.likeIt.body), true);
  assert.deepEqual(ctx.parseCardClickOps('doSomethingCrazy()', functions, idMap), []);
  assert.ok(runtime.includes('data-rr-actions'));
  assert.ok(runtime.includes('data-rr-onclick-unknown'));
  assert.ok(runtime.includes('elementsFromPoint'));
  assert.ok(runtime.includes('toggleHeuristic'));
  assert.ok(runtime.includes('rr-modal-open'));
  assert.ok(runtime.includes('tavern-all12'));
  // :hover/:target 展开复制成 .rr-open/.rr-target 选择器，触屏点得开。
  const cssStart = runtime.indexOf('function scopeCardCss');
  const cssCtx = vm.createContext({ console });
  vm.runInContext(runtime.slice(cssStart, start) + '\nthis.scopeCardCss = scopeCardCss;', cssCtx);
  const scoped = cssCtx.scopeCardCss(
    '.watch:hover .sub{display:block}#panel:target{display:block}', 'rr-card-test');
  assert.ok(scoped.includes('.rr-card-test .watch.rr-open .sub{display:block}'), scoped);
  assert.ok(scoped.includes('.rr-card-test #panel.rr-target{display:block}'), scoped);
  const renderingCss = fs.readFileSync('css/chat/rendering-and-images.css', 'utf8');
  assert.ok(renderingCss.includes('.rr-card-scope.rr-modal-open'));
});

test('连续中文标签只开不闭：重组补闭标签跑卡规则；全局变量点击折叠/主题切换', async () => {
  const window = {};
  const ctx = vm.createContext({ window, console, document: { createElement: () => ({}) } });
  const source = fs.readFileSync('modules/chat/message-element.js', 'utf8');
  const start = source.indexOf('const STATUS_KEYS');
  const end = source.indexOf('function renderMixedCardHtml');
  vm.runInContext('const escapeHTML = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");\n' + source.slice(start, end), ctx);
  // AI 只输出开标签、无闭标签，正文在前。
  const message = '她把外套挂好。\n<位置>湖畔顶层大平层客厅<服装>深灰色羊绒开衫<性器状态>平静<精神状态>清醒'
    + '<人际关系>亲近<事件标签>日常<欲望>想靠近<内心独白>心跳有点快<对user想法>想抱抱<待办>煮一杯热茶';
  const parsed = window.__parseTaggedStatus(message);
  assert.equal(parsed.items.length, 10);
  assert.equal(parsed.items[0].key, '位置');
  assert.equal(parsed.items[9].value, '煮一杯热茶');
  assert.equal(parsed.prefix, '她把外套挂好。');
  const rebuilt = window.__rebuildTaggedStatusBlock(message);
  assert.ok(rebuilt.block.includes('<位置>湖畔顶层大平层客厅</位置>'));
  assert.ok(rebuilt.block.includes('<待办>煮一杯热茶</待办>'));
  // 普通正文带 HTML 标签不误拆成状态段。
  assert.equal(window.__parseTaggedStatus('正文 <b>加粗</b> <span>片段</span> <i>斜体</i>'), null);
  // 卡规则：find 带闭标签 + /s 标志，replace 整页 HTML（onclick 折叠/主题）。
  const rule = {
    name: '角色状态面板', chatId: ['chat_other'], isEnabled: true,
    regex: '/<位置>(.*?)<\\/位置>[\\s\\n]*<服装>(.*?)<\\/服装>[\\s\\n]*<性器状态>(.*?)<\\/性器状态>[\\s\\n]*<精神状态>(.*?)<\\/精神状态>[\\s\\n]*<人际关系>(.*?)<\\/人际关系>[\\s\\n]*<事件标签>(.*?)<\\/事件标签>[\\s\\n]*<欲望>(.*?)<\\/欲望>[\\s\\n]*<内心独白>(.*?)<\\/内心独白>[\\s\\n]*<对user想法>(.*?)<\\/对user想法>[\\s\\n]*<待办>(.*?)<\\/待办>/s',
    template: '<html><head><style>.dark-mode .status-container{background:#1e293b}</style></head><body>'
      + '<div class="status-container" id="status-widget"><div class="status-header" onclick="toggleCollapse(event)">'
      + '<button id="theme-toggle" onclick="toggleTheme(event)"></button><h3>角色状态面板</h3></div>'
      + '<div class="status-content">$1 $2 $10</div></div></body></html>',
    options: { stages: ['display'], roles: ['assistant'], allowStyleHtml: true }
  };
  // 原文只开不闭直接跑匹配不到，重组补闭标签后出卡。
  assert.equal(engine.run(message, [rule], 'chat_1', { role: 'assistant' }, 'display').isHtml, false);
  ctx.applyRenderingRulesDetailed = async (block, chatId, ruleMeta) =>
    engine.run(block, [rule], chatId, { role: 'assistant', ...(ruleMeta || {}) }, 'display');
  const viaHelper = await vm.runInContext(
    `tryRebuiltStatusRules(${JSON.stringify(message)}, 'chat_1', {})`, ctx);
  assert.ok(viaHelper.html.includes('status-container'), JSON.stringify(viaHelper));
  assert.ok(viaHelper.html.includes('湖畔顶层大平层客厅'));
  assert.ok(viaHelper.html.includes('煮一杯热茶'));
  assert.equal(viaHelper.prefix, '她把外套挂好。');
  // 点击解析：script 顶层全局变量（widget/body/图标常量）+ 函数嵌套调用。
  const runtime = fs.readFileSync('modules/rendering-rule-runtime.js', 'utf8');
  const fnStart = runtime.indexOf('function extractCardFunctions');
  const fnEnd = runtime.indexOf('// 酒馆卡状态栏专用净化');
  const rctx = vm.createContext({ console });
  vm.runInContext(runtime.slice(fnStart, fnEnd)
    + '\nthis.extractCardFunctions = extractCardFunctions;'
    + '\nthis.extractCardGlobals = extractCardGlobals;'
    + '\nthis.resolveCardTargetExpr = resolveCardTargetExpr;'
    + '\nthis.parseCardClickOps = parseCardClickOps;', rctx);
  const script = [
    "const sunIcon = `<svg viewBox=\"0 0 24 24\"><path d=\"M12 2v2\"/></svg>`;",
    "const moonIcon = `<svg viewBox=\"0 0 24 24\"><path d=\"M9 2a9 9 0 109 9\"/></svg>`;",
    "const themeToggleButton = document.getElementById('theme-toggle');",
    "const widget = document.getElementById('status-widget');",
    'const body = document.body;',
    'function initializeTheme() {',
    "  const isDarkMode = body.classList.contains('dark-mode');",
    '  themeToggleButton.innerHTML = isDarkMode ? sunIcon : moonIcon;',
    '}',
    'function toggleTheme(event) {',
    '  event.stopPropagation();',
    "  body.classList.toggle('dark-mode');",
    '  initializeTheme();',
    '}',
    'function toggleCollapse(event) {',
    "  if (event.target.closest('#theme-toggle')) return;",
    "  widget.classList.toggle('collapsed');",
    '}'
  ].join('\n');
  const functions = rctx.extractCardFunctions(script);
  const idMap = new Map([['status-widget', 'status-widget-rr1'], ['theme-toggle', 'theme-toggle-rr1']]);
  const globals = {};
  for (const [name, entry] of Object.entries(rctx.extractCardGlobals(script))) {
    globals[name] = entry.literal !== undefined
      ? { literal: entry.literal }
      : rctx.resolveCardTargetExpr(entry.expr, {}, idMap);
  }
  const collapse = rctx.parseCardClickOps('toggleCollapse(event)', functions, idMap, 0, {}, globals);
  assert.ok(collapse.some(op => op.op === 'toggleClass' && op.v === 'collapsed'
    && op.target[0].t === 'id' && op.target[0].v === 'status-widget-rr1'), JSON.stringify(collapse));
  const theme = rctx.parseCardClickOps('toggleTheme(event)', functions, idMap, 0, {}, globals);
  assert.ok(theme.some(op => op.op === 'toggleClass' && op.v === 'dark-mode'
    && op.target[0].t === 'scope'), JSON.stringify(theme));
  assert.ok(theme.some(op => op.op === 'toggleHtml'
    && op.target[0].v === 'theme-toggle-rr1'
    && op.v.includes('<svg') && op.v2.includes('<svg')), JSON.stringify(theme));
  // 主题 CSS：.dark-mode 加在作用域本身时也要命中（body 委托成作用域）。
  const cssStart = runtime.indexOf('function scopeCardCss');
  const cssCtx = vm.createContext({ console });
  vm.runInContext(runtime.slice(cssStart, fnStart) + '\nthis.scopeCardCss = scopeCardCss;', cssCtx);
  const scoped = cssCtx.scopeCardCss(
    ':root{--bg:#fff}.dark-mode, .dark-mode body{background:#1e293b}'
    + '.dark-mode .status-container{background:#111}'
    + '.status-container.collapsed .status-content{max-height:0}', 'rr-card-test');
  assert.ok(scoped.includes('.rr-card-test.dark-mode'), scoped);
  assert.ok(scoped.includes('.rr-card-test.dark-mode .status-container'), scoped);
  assert.ok(scoped.includes('.rr-card-test .status-container.collapsed .status-content'), scoped);
  // SVG 图标净化保留、use/animate 仍剥；整页 HTML 走卡片净化。
  assert.ok(runtime.includes("'SVG', 'PATH'"));
  assert.ok(runtime.includes("'USE', 'ANIMATE'"));
  assert.ok(runtime.includes('tavern-all12'));
});

test('世界书不全：对象型条目/多位置合并/字段别名/关闭条目都保留', () => {
  const { findWorldBookEntries, normalizeWorldBookEntries } = loadMapper();
  const card = { data: { name: '甲', character_book: { entries: { 1: { keys: '乙,丙', name: '第二', text: '内容二', disabled: true }, 0: { key: ['甲'], comment: '第一', content: '内容一' } } },
    extensions: { lorebook: { entries: [{ keys: ['甲'], comment: '第一', content: '内容一' }, { secondary_keys: ['丁'], title: '第三', value: '内容三' }] } } } };
  const entries = normalizeWorldBookEntries(findWorldBookEntries(card));
  assert.equal(entries.length, 3);
  assert.equal(entries[0].comment, '第一');
  assert.deepEqual(entries[1].keys, ['乙', '丙']);
  assert.equal(entries[1].enabled, false);
  assert.deepEqual(entries[2].keys, ['丁']);
  assert.equal(entries[2].content, '内容三');
});

test('线下模式不默认开、字数默认1500-2000（模板带开也压掉）', () => {
  const window = { addEventListener() {} };
  const document = { addEventListener() {} };
  const testState = { globalSettings: { chatSettingsDefaults: { single: { settings: { isOfflineMode: true, offlineMinLength: 1000, offlineMaxLength: 1500 } } } } };
  const ctx = vm.createContext({ window, document, console, state: testState });
  vm.runInContext(fs.readFileSync('modules/chat-settings-presets.js', 'utf8'), ctx);
  const chat = { settings: {} };
  window.applyDefaultChatSettings(chat);
  assert.equal(chat.settings.isOfflineMode, false);
  assert.equal(chat.settings.offlineMinLength, 1500);
  assert.equal(chat.settings.offlineMaxLength, 2000);
});

test('同名卡明确选更新：开场白换新版、不重复建卡、世界书换新', async () => {
  const window = {};
  const existing = { id: 'chat_old', name: '甲', originalName: '甲', isGroup: false,
    settings: { aiPersona: '旧', alternateGreetings: ['旧开场'], linkedWorldBookIds: ['wb_old'] },
    history: [{ role: 'assistant', content: '旧开场' }, { role: 'user', content: '你好' }] };
  const state = { chats: { chat_old: existing }, worldBooks: [{ id: 'wb_old', name: '甲的设定集', content: [] }] };
  const db = { chats: { put: async () => {} }, worldBooks: { add: async () => {}, put: async () => {} }, renderingRules: { toArray: async () => [], add: async () => {}, update: async () => {} } };
  const ctx = vm.createContext({ window, console, state, db, defaultAvatar: 'x', renderChatList() {}, showCustomAlert: async () => {}, handleCardImport() {}, handleCharacterFileImport() {}, cancelBatchImport() {}, confirmBatchImport() {} });
  vm.runInContext(fs.readFileSync('modules/character/import/parsers-and-create.js', 'utf8'), ctx);
  const card = { data: { name: '甲', description: '新人设', first_mes: '新开场', alternate_greetings: ['备选开场'],
    character_book: { entries: [{ keys: ['k'], comment: '条目', content: '新内容' }] } } };
  const chat = await window.createChatFromCardData(card, null, { quiet: true, updateExisting: true });
  assert.equal(chat.id, 'chat_old');
  assert.equal(Object.keys(state.chats).length, 1);
  assert.equal(existing.history[0].content, '新开场');
  assert.equal(existing.history.length, 2);
  assert.deepEqual(existing.settings.alternateGreetings, ['新开场', '备选开场']);
  assert.ok(existing.settings.aiPersona.includes('新人设'));
  assert.equal(existing.settings.linkedWorldBookIds.length, 1);
  assert.equal(existing.settings.linkedWorldBookIds[0], 'wb_old', '世界书原地覆盖复用同一本，不再新建');
  assert.equal(state.worldBooks.length, 1);
});

test('同名卡未明确选更新：默认新建独立角色，不合并 BL/BG 分线', async () => {
  const window = {};
  const existing = { id: 'chat_bl', name: '甲', originalName: '甲', isGroup: false,
    settings: { aiPersona: 'BL线', alternateGreetings: ['BL开场'], linkedWorldBookIds: [] },
    history: [{ role: 'assistant', content: 'BL开场' }] };
  const state = { chats: { chat_bl: existing }, worldBooks: [] };
  const db = { chats: { put: async () => {} }, worldBooks: { add: async () => {}, put: async () => {} }, renderingRules: { toArray: async () => [], add: async () => {}, update: async () => {} } };
  const ctx = vm.createContext({ window, console, state, db, defaultAvatar: 'x', renderChatList() {}, showCustomAlert: async () => {}, handleCardImport() {}, handleCharacterFileImport() {}, cancelBatchImport() {}, confirmBatchImport() {} });
  vm.runInContext(fs.readFileSync('modules/character/import/parsers-and-create.js', 'utf8'), ctx);
  const card = { data: { name: '甲', description: 'BG线', first_mes: 'BG开场' } };
  const chat = await window.createChatFromCardData(card, null, { quiet: true });
  assert.notEqual(chat.id, 'chat_bl');
  assert.equal(Object.keys(state.chats).length, 2);
  assert.equal(existing.settings.aiPersona, 'BL线');
  assert.equal(existing.history[0].content, 'BL开场');
  assert.equal(chat.history[0].content, 'BG开场');
});

test('批量同名卡：预览可选新建/更新/跳过，确认时不强制合并', () => {
  const source = fs.readFileSync('modules/character/import/batch-import.js', 'utf8');
  assert.match(source, /batch-import-duplicate-action/);
  assert.match(source, /新建一个独立角色（分线分开保留）/);
  assert.match(source, /更新已有同名角色/);
  assert.match(source, /跳过这张卡/);
  assert.match(source, /duplicateAction === 'update'[\s\S]*updateExisting: true/);
  assert.match(source, /duplicateAction === 'skip'/);
  assert.match(source, /forceCreate: true/);
});
