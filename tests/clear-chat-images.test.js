const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadHelpers() {
  const src = read('modules/data/chat-media-cleanup.js');
  const start = src.indexOf('// ========== 一键删除当前聊天图片（人物设置） ==========');
  const end = src.indexOf('// ========== 一键删除当前聊天图片结束 ==========');
  assert.ok(start >= 0 && end > start, '应包含一键删图 helper');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end) + '\nthis.countChatImages = countChatImages; this.stripChatImages = stripChatImages;', ctx);
  return ctx;
}

const makeHistory = () => ([
  { role: 'user', content: '纯文字保留', timestamp: 1 },
  { role: 'user', content: [{ type: 'text', text: '看这张' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }], timestamp: 2 },
  { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.jpg' } }], timestamp: 3 },
  { role: 'assistant', type: 'naiimag', imageUrl: 'data:image/png;base64,BBB', content: '', timestamp: 4 },
  { role: 'assistant', type: 'user_photo', image_prompt: 'a cat', content: '照片描述文字', timestamp: 5 },
  { role: 'user', images: ['data:image/png;base64,CCC', 'https://example.com/b.jpg'], content: '旧格式带图', timestamp: 6 },
  { role: 'assistant', type: 'sticker', meaning: '开心', content: 'data:image/png;base64,DDD', timestamp: 7 },
  { role: 'assistant', content: '结尾文字', timestamp: 8 }
]);

test('统计：图片/表情/涉及消息数，纯文字不算', () => {
  const { countChatImages } = loadHelpers();
  const stats = countChatImages(makeHistory());
  assert.equal(stats.images, 6);
  assert.equal(stats.stickers, 1);
  assert.equal(stats.messages, 6);
  assert.ok(stats.bytes > 0);
  assert.equal(JSON.stringify(countChatImages([])), JSON.stringify({ images: 0, stickers: 0, messages: 0, bytes: 0 }));
  assert.equal(JSON.stringify(countChatImages(null)), JSON.stringify({ images: 0, stickers: 0, messages: 0, bytes: 0 }));
});

test('只删图片不删文字：条数不变，文字原样，纯图留占位', () => {
  const { stripChatImages } = loadHelpers();
  const history = makeHistory();
  const done = stripChatImages(history);
  assert.equal(done.images, 6);
  assert.equal(done.stickers, 1);
  assert.equal(history.length, 8);
  assert.equal(history[0].content, '纯文字保留');
  assert.equal(JSON.stringify(history[1].content), JSON.stringify([{ type: 'text', text: '看这张' }]));
  assert.equal(history[2].content, '［图片已删除］');
  assert.equal(history[3].content, '［图片已删除］');
  assert.equal(history[3].imageUrl, undefined);
  assert.equal(history[4].content, '照片描述文字');
  assert.equal(history[4].image_prompt, undefined);
  assert.equal(history[5].images.length, 0);
  assert.equal(history[5].content, '旧格式带图');
  assert.equal(history[6].content, '［表情已删除］');
  assert.equal(history[7].content, '结尾文字');
  assert.ok(!JSON.stringify(history).includes('data:image'));
});

test('入口与两次确认文案齐全', () => {
  const html = read('src/html/chat-settings-extra.html');
  assert.ok(html.includes('id="clear-current-chat-images-btn"'));
  assert.ok(html.includes('一键删除聊天图片'));
  const frag = read('src/js-bundles/event-bindings-b/memory-and-api-history.jsfrag');
  assert.ok(frag.includes("getElementById('clear-current-chat-images-btn')"));
  assert.ok(frag.includes('删除后不可恢复'));
  assert.ok(frag.includes('再确认一次'));
  assert.ok(frag.includes('只删图片，文字聊天记录全部保留'));
  // 回归：不得与全局设置旧按钮「清空聊天的本地图片」重名 ID，否则 getElementById 绑错、入口点不动
  const allHtml = fs.readdirSync(path.join(__dirname, '..', 'src/html')).filter(f => f.endsWith('.html'))
    .map(f => read('src/html/' + f)).join('\n');
  assert.equal((allHtml.match(/id="clear-current-chat-images-btn"/g) || []).length, 1);
  assert.equal((allHtml.match(/id="clear-chat-images-btn"/g) || []).length, 1);
});
