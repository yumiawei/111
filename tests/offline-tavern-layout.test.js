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

test('酒馆版按整轮判定，选原气泡版完全不套', () => {
  const src = read('modules/chat/message-element.js');
  assert.ok(src.includes("settings.offlineLayout === 'bubble'"));
  assert.ok(src.includes('isOfflineTavernMessage(historyList, historyIndex, chat.settings)'));
  assert.ok(src.includes('offline-tavern-header'));
  assert.ok(src.includes('offline-tavern-name'));
});

const classify = (() => {
  const src = read('modules/chat/message-element.js');
  const start = src.indexOf('// offline-tavern-classifier:start');
  const end = src.indexOf('// offline-tavern-classifier:end');
  assert.ok(start >= 0 && end > start);
  return new Function(`${src.slice(start, end)}; return isOfflineTavernMessage;`)();
})();
const all = (history, settings = {}) => history.map((_, i) => classify(history, i, settings));

test('一轮线下拆分条全宽：状态/正文/附加卡/尾栏/图片和用户条都算', () => {
  // 谈天序截图的存法：用户 → status(text) → 正文(offline_text)
  // → 附加卡(text) → 图片；以前只有正文全宽、用户被 status 隔断。
  const history = [
    { role: 'user', type: 'text', content: '（推门进来）' },
    { role: 'assistant', type: 'text', content: '<tan_status>…</tan_status>' },
    { role: 'assistant', type: 'offline_text', content: '长文正文' },
    { role: 'assistant', type: 'text', content: '<div>伤情记录卡</div>' },
    { role: 'assistant', type: 'text', content: '<bottom_status>…</bottom_status>' },
    { role: 'assistant', type: 'modelscopeimag', content: '' },
  ];
  assert.deepEqual(all(history), [true, true, true, true, true, true]);
  // 已切回线上（isOfflineMode=false）历史线下轮仍全宽
  assert.deepEqual(all(history, { isOfflineMode: false }), [true, true, true, true, true, true]);
  // 选原气泡版整轮都不套
  assert.deepEqual(all(history, { offlineLayout: 'bubble' }), [false, false, false, false, false, false]);
});

test('线上轮保持气泡，不被相邻线下轮带宽', () => {
  const history = [
    { role: 'user', type: 'text', content: '在吗' },
    { role: 'assistant', type: 'text', content: '在的' },
    { role: 'assistant', type: 'text', content: '怎么啦' },
    { role: 'user', type: 'text', content: '（坐在你对面）' },
    { role: 'assistant', type: 'text', content: '[时间: 夜|地点: 家]' },
    { role: 'assistant', type: 'offline_text', content: '长文' },
    { role: 'assistant', type: 'ai_image', content: '' },
    { role: 'user', type: 'text', content: '哈哈好' },
    { role: 'assistant', type: 'text', content: '嗯嗯' },
  ];
  assert.deepEqual(all(history), [false, false, false, true, true, true, true, false, false]);
});

test('用户连发/发图在线下轮前也全宽，尾部未回复看当前模式', () => {
  const history = [
    { role: 'user', type: 'text', content: '我来啦' },
    { role: 'user', type: 'user_photo', content: '' },
    { role: 'user', type: 'text', content: '（抱住你）' },
    { role: 'assistant', type: 'offline_text', content: '长文' },
  ];
  assert.deepEqual(all(history), [true, true, true, true]);
  const pending = [{ role: 'assistant', type: 'text', content: '在' }, { role: 'user', type: 'text', content: '（推门）' }];
  assert.deepEqual(all(pending, { isOfflineMode: true }), [false, true]);
  assert.deepEqual(all(pending, { isOfflineMode: false }), [false, false]);
});

test('系统/隐藏条不隔断线下轮，旁白和思维链本身不全宽', () => {
  const history = [
    { role: 'user', type: 'text', content: '（进来）' },
    { role: 'system', type: 'text', content: '系统', isHidden: true },
    { role: 'assistant', type: 'text', content: 'status' },
    { role: 'assistant', type: 'thought_chain_block', content: '' },
    { role: 'assistant', type: 'offline_text', content: '长文' },
    { role: 'assistant', type: 'narration', content: '旁白' },
    { role: 'assistant', type: 'voice_message', content: '语音' },
  ];
  assert.deepEqual(all(history), [true, false, true, false, true, false, true]);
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
  assert.ok(src.includes("current.role === 'user'"));
  const css = read('css/chat/rendering-and-images.css');
  assert.ok(css.includes('.message-wrapper.user.offline-tavern'));
  assert.ok(css.includes('.message-wrapper.user.offline-tavern .message-bubble .content { text-align: left; }'));
});
