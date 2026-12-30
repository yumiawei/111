const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('锁脸提示词保原图画风色调，不加冷蓝紫暗黑滤镜', () => {
  const src = read('modules/media/image/character-references.js');
  assert.match(src, /original art style, color palette, lighting, skin tone and hair color/);
  assert.match(src, /never use a plain solid yellow background/);
  assert.match(src, /soft, natural, gentle colors/);
  assert.match(src, /Avoid cold blue or purple color casts, harsh contrast/);
});

test('魔搭锁脸编辑带负面词压偏色，文生图不带', () => {
  const src = read('modules/media/image/generation-providers.js');
  const editBranch = src.slice(src.indexOf('imageUrls.length ? {'), src.indexOf('} : {', src.indexOf('imageUrls.length ? {')));
  assert.match(editBranch, /negative_prompt: 'cold blue color cast/);
  assert.match(editBranch, /horror atmosphere/);
});

test('锁脸只锁性别和脸，发型服装放开', () => {
  const src = read('modules/media/image/character-references.js');
  assert.match(src, /same gender, age, face and hair color/);
  assert.match(src, /never turn dark hair blonde or golden/);
  assert.match(src, /A woman in the reference must stay a woman/);
  assert.match(src, /never change their gender/);
  assert.match(src, /Hairstyle and clothing may change freely/);
  assert.doesNotMatch(src, /hairstyle and hair length, body type and outfit/);
  const providers = read('modules/media/image/generation-providers.js');
  const editBranch = providers.slice(providers.indexOf('imageUrls.length ? {'), providers.indexOf('} : {', providers.indexOf('imageUrls.length ? {')));
  assert.match(editBranch, /gender swap, opposite gender, different person, yellow background, solid yellow backdrop, plain empty background, blonde hair/);
  assert.doesNotMatch(editBranch, /changed hairstyle|changed outfit/);
});

test('锁脸生图可后台生成：关弹窗不中断，好了通知', () => {
  const src = read('modules/media/image/character-references.js');
  const html = read('src/html/modals-feature.html');
  assert.match(html, /id="image-reference-background"[^>]*>后台生</);
  assert.match(src, /image-reference-pill/);
  assert.match(src, /job = \{chatId: jobChatId, status: 'running'\}/);
  assert.match(src, /showToast\('锁脸图生好啦/);
  // 生成中关闭/后台按钮不禁用，取消弹窗不取消任务
  assert.match(src, /control\.id !== 'image-reference-close'/);
  assert.match(src, /control\.id !== 'image-reference-background'/);
  assert.doesNotMatch(src, /cancel.*job.*preventDefault|if \(job\?\.status === 'running'\) event\.preventDefault/);
});

test('后台生图悬浮小条可拖动并记住位置，默认避开输入栏', () => {
  const src = read('modules/media/image/character-references.js');
  const css = read('css/chat/settings.css');
  assert.match(src, /image-reference-pill-pos/);
  assert.match(src, /pointerdown/);
  assert.match(src, /pointermove/);
  assert.match(src, /setPointerCapture/);
  assert.match(src, /pillSuppressClick/);
  assert.match(src, /localStorage\.setItem\(PILL_POS_KEY/);
  assert.match(css, /#image-reference-pill \{[^}]*touch-action: none/);
  assert.match(css, /bottom: calc\(88px/);
});

test('锁脸默认近景半身，场景明确全身/远景才放开', () => {
  const src = read('modules/media/image/character-references.js');
  assert.match(src, /function wantsWideFraming/);
  assert.match(src, /全身\|远景\|全景/);
  assert.match(src, /full\[ -\]\?body/);
  assert.match(src, /Default framing: a close medium close-up, half-body shot/);
  assert.match(src, /Do not show the legs or feet/);
  assert.match(src, /face is large and clearly visible/);
  assert.match(src, /Do not use a full-body shot, long shot or distant wide shot/);
  assert.match(src, /unless the scene explicitly asks for full body or a wide shot/);
  assert.match(src, /closeFraming: !wantsWideFraming\(prompt\)/);
  const providers = read('modules/media/image/generation-providers.js');
  const editBranch = providers.slice(providers.indexOf('imageUrls.length ? {'), providers.indexOf('} : {', providers.indexOf('imageUrls.length ? {')));
  assert.match(editBranch, /options\.closeFraming \? ', full body shot, long shot, wide shot, distant view, tiny person in frame/);
});

test('锁脸默认带风格词原段一字不改', () => {
  const src = read('modules/media/image/character-references.js');
  assert.ok(src.includes('光影：soft layered lighting, brighten skin & hair texture, realistic light and shadow,画风质感：一种韩系半写实厚涂+二次元美型的男性/女性角色插画风格，笔触细腻，细节丰富，光影柔和，色彩偏冷调，自然融合油画/板绘质感，人物皮肤白皙通透但不夸张，比例偏美型，头身比、五官比例更精致，整体呈现出精致、魅惑、略带慵懒的氛围感，需严格规避真实人像质感，整体风格偏二次元插画！'));
});
