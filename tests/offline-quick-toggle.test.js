const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('聊天顶栏有快速线上/线下切换胶囊', () => {
  const html = read('src/html/chat-interface.html');
  assert.match(html, /id="offline-quick-toggle-btn"/);
  assert.match(html, /快速切换线上\/线下模式/);
  // 胶囊放在状态（● 在线）左边，不在标题行里，也不在可点编辑的状态容器内
  const capsuleAt = html.indexOf('id="offline-quick-toggle-btn"');
  const statusAt = html.indexOf('id="chat-header-status"');
  assert.ok(capsuleAt > html.indexOf('class="chat-header-status-row"'));
  assert.ok(capsuleAt < statusAt, '胶囊应在状态左边');
  assert.doesNotMatch(html, /chat-header-title-row[^<]*<span id="chat-header-title">[^<]*<\/span>\s*<button[^>]*offline-quick-toggle-btn/);
  const css = read('css/chat/content-and-settings.css');
  assert.match(css, /#offline-quick-toggle-btn\.is-offline/);
  // 名字在图案/图标上面，长名字省略不被图标挡，胶囊固定不被长状态挤
  assert.match(css, /#chat-header-title-wrapper \{[^}]*z-index: 3 !important/);
  // 容器、名字行、名字本身三层几何都写死，美化主题靠右也推不走名字
  assert.match(css, /#chat-header-title-wrapper \{[^}]*left: 50% !important/);
  assert.match(css, /#chat-header-title-wrapper \{[^}]*transform: translateX\(-50%\) !important/);
  assert.match(css, /#chat-header-title-wrapper \{[^}]*width: min\(62%, calc\(100% - 150px\)\) !important/);
  assert.match(css, /\.chat-header-title-row \{[^}]*justify-content: center !important/);
  assert.match(css, /#chat-header-title \{[^}]*position: relative !important/);
  assert.match(css, /#chat-header-title \{[^}]*right: auto !important/);
  assert.match(css, /#chat-header-title \{[^}]*transform: none !important/);
  assert.match(css, /#chat-header-title \{[^}]*margin: 0 auto !important/);
  assert.match(css, /#chat-header-title \{[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.chat-header-status-row #offline-quick-toggle-btn \{[^}]*flex: 0 0 auto/);
  assert.match(css, /\.chat-header-status-row \.status-text \{[^}]*text-overflow: ellipsis/);
});

test('点胶囊切换当前聊天模式并落库，字数沿用已存设置', () => {
  const src = read('modules/chat/interface-core.js');
  assert.match(src, /function updateOfflineQuickToggle\(chat\)/);
  assert.match(src, /closest\?\.\('#offline-quick-toggle-btn'\)/);
  assert.match(src, /chat\.settings\.isOfflineMode = nowOffline;/);
  assert.match(src, /await db\.chats\.put\(chat\);/);
  // 没设过字数才补默认 1500-2000，不覆盖她改过的
  assert.match(src, /if \(!\(Number\(chat\.settings\.offlineMinLength\) > 0\)\) chat\.settings\.offlineMinLength = 1500;/);
  assert.match(src, /if \(!\(Number\(chat\.settings\.offlineMaxLength\) > 0\)\) chat\.settings\.offlineMaxLength = 2000;/);
  // 进聊天时胶囊状态跟当前聊天走
  assert.match(src, /updateOfflineQuickToggle\(chat\);/);
});

test('线下切回线上注入格式指令，与设置页保存一致', () => {
  const src = read('modules/chat/interface-core.js');
  // 两个方向都落 modeSwitch 标记当版式轮次边界
  assert.match(src, /modeSwitch: nowOffline \? 'offline' : 'online'/);
  assert.match(src, /你现在回到了线上聊天模式/);
  assert.match(src, /isHidden: true/);
  assert.match(src, /: buildOnlineSwitchInstruction\(\),/);
  assert.match(src, /content: buildOnlineSwitchInstruction\(true\),/);
});

test('切回线上指令保留原有格式要求，不把示例当完整格式丢掉 2 个 HTML', () => {
  const vm = require('node:vm');
  const src = read('modules/chat/interface-core.js');
  const start = src.indexOf('  function buildOnlineSwitchInstruction');
  const end = src.indexOf('  function autoOfflineMessageText');
  assert.ok(start >= 0 && end > start);
  const sandbox = { window: {} };
  vm.runInNewContext(src.slice(start, end), sandbox);
  const build = sandbox.window.buildOnlineSwitchInstruction;
  const normalize = sandbox.window.normalizeOnlineSwitchInstruction;
  for (const instruction of [build(), build(true)]) {
    assert.match(instruction, /回到了线上聊天模式/);
    assert.match(instruction, /原有的全部线上输出格式要求/);
    assert.match(instruction, /要求 2 个 HTML 就仍须给 2 个/);
    assert.match(instruction, /一个都不能因为切换模式而省略/);
    assert.match(instruction, /仅示意结构，不是完整格式，也不是只能发一条 text/);
  }
  assert.match(build(true), /你们已经分开/);
  // 历史里旧版指令组装请求时换成新版，普通消息不动
  const old = '[系统指令：模式已切换！你现在回到了线上聊天模式。你的回复【必须】严格遵守线上模式的JSON数组格式，例如 [{"type": "text", "content": "你好"}]]';
  assert.match(normalize(old), /要求 2 个 HTML 就仍须给 2 个/);
  assert.equal(normalize('普通消息'), '普通消息');
  assert.equal(normalize(null), null);
  // 设置页两个保存入口（群聊/单聊）都走同一条新指令，不再注入旧版
  const save = read('src/js-bundles/event-bindings-a/chat-settings-and-members.jsfrag');
  assert.equal((save.match(/buildOnlineSwitchInstruction\(\)/g) || []).length, 2);
  assert.doesNotMatch(save, /严格遵守线上模式的JSON数组格式，例如/);
  // 单聊/群聊/推进三条组装路径都规范化历史里的旧指令
  assert.match(read('src/js-bundles/trigger-response/memory-and-social-context.jsfrag'), /normalizeOnlineSwitchInstruction\(msg\.content\)/);
  assert.match(read('src/js-bundles/trigger-response/prompt-context.jsfrag'), /normalizeOnlineSwitchInstruction\(msg\.content\)/);
  assert.match(read('modules/ai/response-actions.js'), /normalizeOnlineSwitchInstruction\(String\(msg\.content\)\)/);
});

test('设置页线下字数默认统一 1500-2000，不再漏旧默认', () => {
  const save = read('src/js-bundles/event-bindings-a/chat-settings-and-members.jsfrag');
  assert.doesNotMatch(save, /offline-min-length-input'\)\.value\) \|\| 100/);
  assert.doesNotMatch(save, /offline-max-length-input'\)\.value\) \|\| 300/);
  const load = read('src/js-bundles/event-bindings-a/console-and-worldbook-editor.jsfrag');
  assert.match(load, /offlineMinInput\.value = chat\.settings\.offlineMinLength \|\| 1500;/);
  assert.match(load, /offlineMaxInput\.value = chat\.settings\.offlineMaxLength \|\| 2000;/);
});

test('线上每轮末尾格式自检抽出 HTML 个数与引用要求', () => {
  const vm = require('node:vm');
  const src = read('modules/chat/interface-core.js');
  const start = src.indexOf('  function buildOnlineSwitchInstruction');
  const end = src.indexOf('  function autoOfflineMessageText');
  const sandbox = { window: {} };
  vm.runInNewContext(src.slice(start, end), sandbox);
  const reminder = sandbox.window.buildOnlineFormatReminder(
    '每轮必须给出两个 HTML，并至少使用一次引用回复；状态栏必须保留。'
  );
  assert.match(reminder, /本轮线上格式自检/);
  assert.match(reminder, /原设定明写 2 个 HTML/);
  assert.match(reminder, /2 个彼此独立的 HTML 块/);
  assert.match(reminder, /type 为 "quote_reply"/);
  assert.match(reminder, /不要只发普通 text 气泡就结束/);
  // 无明写个数时不硬编，只保留通用自检
  assert.doesNotMatch(sandbox.window.buildOnlineFormatReminder('正常聊天'), /原设定明写/);
  // 正常生成与推进两条路径都只在线上注入、且不存历史
  assert.match(read('src/js-bundles/trigger-response/todo-diary-and-album-context.jsfrag'),
    /if \(!chat\.settings\.isOfflineMode && window\.buildOnlineFormatReminder\) \{\s+messagesPayload\.push/);
  assert.match(read('modules/ai/response-actions.js'),
    /if \(!chat\.settings\.isOfflineMode && window\.buildOnlineFormatReminder\) \{\s+messagesForApi\.push/);
});

test('线下每轮末尾自检长文主体，禁止只出图不出字', () => {
  const vm = require('node:vm');
  const src = read('modules/chat/interface-core.js');
  const start = src.indexOf('  function buildOnlineSwitchInstruction');
  const end = src.indexOf('  function autoOfflineMessageText');
  const sandbox = { window: {} };
  vm.runInNewContext(src.slice(start, end), sandbox);
  const reminder = sandbox.window.buildOfflineFormatReminder({
    settings: { offlineMinLength: 1500, offlineMaxLength: 2000 }
  });
  assert.match(reminder, /本轮线下格式自检/);
  assert.match(reminder, /直接输出纯文字小说体/);
  assert.match(reminder, /最前面先输出 status 状态卡/);
  assert.match(reminder, /紧接着写 1500–2000 字完整长文正文/);
  assert.match(reminder, /status 不可省略/);
  assert.match(reminder, /只有正文没有前面的 status/);
  assert.match(reminder, /不要使用 JSON 格式/);
  // 没设字数时补默认 1500-2000；群聊每个发言角色都要长文
  assert.match(sandbox.window.buildOfflineFormatReminder({ settings: {} }), /1500–2000 字/);
  assert.match(sandbox.window.buildOfflineFormatReminder({ isGroup: true, settings: {} }),
    /每个发言角色先给出自己的 offline_text/);
  // 正常生成与推进两条路径都只在线下注入、且不存历史
  assert.match(read('src/js-bundles/trigger-response/todo-diary-and-album-context.jsfrag'),
    /else if \(chat\.settings\.isOfflineMode && window\.buildOfflineFormatReminder\) \{\s+messagesPayload\.push/);
  assert.match(read('modules/ai/response-actions.js'),
    /else if \(chat\.settings\.isOfflineMode && window\.buildOfflineFormatReminder\) \{\s+messagesForApi\.push/);
});
