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
  assert.match(src, /if \(wasOffline && !nowOffline\)/);
  assert.match(src, /你现在回到了线上聊天模式/);
  assert.match(src, /isHidden: true/);
});

test('设置页线下字数默认统一 1500-2000，不再漏旧默认', () => {
  const save = read('src/js-bundles/event-bindings-a/chat-settings-and-members.jsfrag');
  assert.doesNotMatch(save, /offline-min-length-input'\)\.value\) \|\| 100/);
  assert.doesNotMatch(save, /offline-max-length-input'\)\.value\) \|\| 300/);
  const load = read('src/js-bundles/event-bindings-a/console-and-worldbook-editor.jsfrag');
  assert.match(load, /offlineMinInput\.value = chat\.settings\.offlineMinLength \|\| 1500;/);
  assert.match(load, /offlineMaxInput\.value = chat\.settings\.offlineMaxLength \|\| 2000;/);
});
