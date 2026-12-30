const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadDetector() {
  const src = read('modules/chat/interface-core.js');
  const start = src.indexOf('  // 自动识别线上/线下');
  const end = src.indexOf('  async function renderChatInterface');
  assert.ok(start >= 0 && end > start);
  const sandbox = {
    window: {},
    document: { getElementById: () => null },
    db: { chats: { put: async () => {} } },
    showToast: () => {},
    updateOfflineQuickToggle: () => {}
  };
  vm.runInNewContext(src.slice(start, end), sandbox);
  return sandbox.window.AutoOfflineDetect;
}

test('见面切线下，分开切线上', () => {
  const { detect } = loadDetector();
  assert.equal(detect('我到你楼下了，开门').mode, 'offline');
  assert.equal(detect('（推门进来，坐在你对面）想我没').mode, 'offline');
  assert.equal(detect('我抱住你了').mode, 'offline');
  assert.equal(detect('我到家了，给你发消息').mode, 'online');
  assert.equal(detect('我先回去了，我们微信聊').mode, 'online');
  assert.equal(detect('切线下').mode, 'offline');
  assert.equal(detect('切回线上').mode, 'online');
});

test('未来、假设、回忆不误切，短应答结合上一条', () => {
  const { detect } = loadDetector();
  assert.equal(detect('明天见面好不好'), null);
  assert.equal(detect('好想见你，想抱抱你'), null);
  assert.equal(detect('梦见我们见面了'), null);
  assert.equal(detect('上次见面的时候你穿了黑衣服'), null);
  assert.equal(detect('马上到你楼下了'), null);
  assert.equal(detect('来啦', '我已经到你楼下了').mode, 'offline');
  assert.equal(detect('好', '我到家了，给你发消息').mode, 'online');
  assert.equal(detect('今天天气不错'), null);
});

test('生成前自动切换，设置可关，存档跟随', () => {
  const trigger = read('src/js-bundles/trigger-response/request-setup.jsfrag');
  assert.match(trigger, /AutoOfflineDetect\?\.applyBeforeReply\?\.\(chat, triggerMessage\)/);
  const html = read('src/html/chat-settings-extra.html');
  assert.match(html, /id="auto-offline-detect-toggle" checked/);
  assert.match(html, /见面自动切线下，分开自动切线上/);
  const save = read('src/js-bundles/event-bindings-a/chat-settings-and-members.jsfrag');
  assert.match(save, /enableAutoOfflineDetect = document\.getElementById\('auto-offline-detect-toggle'\)/);
  const archive = read('src/js-bundles/event-bindings-b/memory-and-api-history.jsfrag');
  assert.match(archive, /enableAutoOfflineDetect: settings\.enableAutoOfflineDetect !== false/);
  assert.match(archive, /chat\.settings\.enableAutoOfflineDetect = offlineSettings\.enableAutoOfflineDetect !== false/);
  const core = read('modules/chat/interface-core.js');
  assert.match(core, /autoOfflineLastMessageKey/);
  assert.match(core, /已自动切到线下模式/);
  assert.match(core, /已自动切回线上模式/);
});
