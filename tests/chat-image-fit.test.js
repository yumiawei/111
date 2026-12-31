const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const css = fs.readFileSync(path.join(__dirname, '..', 'css/chat/rendering-and-images.css'), 'utf8');
test('聊天图片整链收缩完整显示不截右边', () => {
  assert.match(css, /\.message-wrapper:has\(\.chat-image/);
  assert.match(css, /\.message-bubble\.is-ai-image[\s\S]*?min-width: 0 !important/);
  assert.match(css, /:is\(\.chat-image, \.ai-generated-image\) \{[^}]*max-width: min\(100%, 360px\) !important;[^}]*object-fit: contain !important;/);
});
