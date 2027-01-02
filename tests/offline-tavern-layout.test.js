const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('线下版式可切换：设置里有酒馆全宽版/原气泡版，默认酒馆版', () => {
  const html = read('src/html/chat-settings-extra.html');
  assert.ok(html.includes('id="offline-layout-select"'));
  assert.ok(html.includes('酒馆全宽版'));
  assert.ok(html.includes('原气泡版'));
  const frag = read('src/js-bundles/event-bindings-a/console-and-worldbook-editor.jsfrag');
  assert.ok(frag.includes("chat.settings.offlineLayout === 'bubble' ? 'bubble' : 'tavern'"));
  const save = read('src/js-bundles/event-bindings-a/chat-settings-and-members.jsfrag');
  assert.equal(save.split("chat.settings.offlineLayout = offlineLayoutEl.value").length - 1, 2);
});

test('酒馆版只套线下长文与相邻用户句，选原气泡版完全不套', () => {
  const src = read('modules/chat/message-element.js');
  assert.ok(src.includes("chat.settings.offlineLayout !== 'bubble'"));
  assert.ok(src.includes("msg.type === 'offline_text'"));
  assert.ok(src.includes('nearOfflineText'));
  assert.ok(src.includes('offline-tavern-header'));
  assert.ok(src.includes('offline-tavern-name'));
});

test('全宽 CSS：整行、状态卡整行、原气泡样式不动', () => {
  const css = read('css/chat/rendering-and-images.css');
  assert.ok(css.includes('.message-wrapper.offline-tavern'));
  assert.ok(css.includes('align-self: stretch'));
  assert.ok(css.includes('.offline-tavern .message-bubble.is-card-like .content'));
});

test('全宽版宽度链压过主题气泡上限，右侧不留空白', () => {
  const css = read('css/chat/rendering-and-images.css');
  const block = css.slice(css.indexOf('.message-wrapper.offline-tavern'));
  for (const sel of ['.message-wrapper.offline-tavern {', '.offline-tavern .message-content-row {', '.offline-tavern .message-bubble {', '.offline-tavern .message-bubble .content {']) {
    assert.ok(block.includes(sel), sel);
  }
  assert.ok((block.match(/width: 100% !important/g) || []).length >= 5);
  assert.ok((block.match(/max-width: 100% !important/g) || []).length >= 5);
  assert.ok(block.includes('.rr-status-card'));
});

test('用户自己的线下消息也全宽：连发可识别、右对齐改左排', () => {
  const src = read('modules/chat/message-element.js');
  assert.ok(src.includes('nearOfflineText(1) || nearOfflineText(-1)'));
  const css = read('css/chat/rendering-and-images.css');
  assert.ok(css.includes('.message-wrapper.user.offline-tavern'));
  assert.ok(css.includes('.message-wrapper.user.offline-tavern .message-bubble .content { text-align: left; }'));
});
