const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('锁脸提示词保原图画风色调，不加冷蓝紫暗黑滤镜', () => {
  const src = read('modules/media/image/character-references.js');
  assert.match(src, /original art style, color palette, lighting, skin tone and hair color/);
  assert.match(src, /soft, natural, gentle colors/);
  assert.match(src, /Avoid cold blue or purple color casts, harsh contrast/);
});

test('魔搭锁脸编辑带负面词压偏色，文生图不带', () => {
  const src = read('modules/media/image/generation-providers.js');
  const editBranch = src.slice(src.indexOf('imageUrls.length ? {'), src.indexOf('} : {', src.indexOf('imageUrls.length ? {')));
  assert.match(editBranch, /negative_prompt: 'cold blue color cast/);
  assert.match(editBranch, /horror atmosphere/);
});

test('锁脸提示词保性别发型服装，女生不生成男生', () => {
  const src = read('modules/media/image/character-references.js');
  assert.match(src, /same gender, age, face/);
  assert.match(src, /hairstyle and hair length, body type and outfit/);
  assert.match(src, /A woman in the reference must stay a woman/);
  assert.match(src, /never change their gender/);
  const providers = read('modules/media/image/generation-providers.js');
  const editBranch = providers.slice(providers.indexOf('imageUrls.length ? {'), providers.indexOf('} : {', providers.indexOf('imageUrls.length ? {')));
  assert.match(editBranch, /gender swap, opposite gender, different person/);
});
