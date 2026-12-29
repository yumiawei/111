const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// 只截取 utils 里的地址判定与 context-and-uploads 里的请求构造，避免整文件 DOM 依赖
function runtime(apiConfig) {
  const utils = read('modules/utils.js');
  const helpers = utils.slice(utils.indexOf('const GEMINI_API_URL'), utils.indexOf('function findBestStickerMatch'));
  const uploads = read('modules/ai/context-and-uploads.js');
  const builder = uploads.slice(uploads.indexOf('function toGeminiRequestData'), uploads.indexOf('async function uploadImageToImgBB'));
  const context = vm.createContext({
    console,
    state: { apiConfig, chats: {}, globalSettings: {} },
    getRandomValue: value => String(value || '').split(',')[0].trim()
  });
  vm.runInContext(helpers, context);
  vm.runInContext(builder, context);
  return context;
}

test('Vertex 快速模式地址判定', () => {
  const { isVertexExpressUrl, isGeminiNativeUrl } = runtime({});
  assert.equal(isVertexExpressUrl('https://aiplatform.googleapis.com'), true);
  assert.equal(isVertexExpressUrl('https://aiplatform.googleapis.com/'), true);
  assert.equal(isVertexExpressUrl('https://api.openai.com'), false);
  assert.equal(isGeminiNativeUrl('https://aiplatform.googleapis.com'), true);
  assert.equal(isGeminiNativeUrl('https://generativelanguage.googleapis.com/v1beta/models'), true);
  assert.equal(isGeminiNativeUrl('https://example.com'), false);
  assert.equal(isGeminiNativeUrl(''), false);
});

test('Vertex 请求走全局端点 + x-goog-api-key，不带项目/地区', () => {
  const context = runtime({ proxyUrl: 'https://aiplatform.googleapis.com', apiKey: 'vertex-key', vertexProjectId: 'demo-project', vertexRegion: 'global' });
  const request = context.toGeminiRequestData('gemini-2.5-pro', 'vertex-key', '系统', [{ role: 'user', content: '你好' }]);
  assert.equal(request.url, 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-pro:generateContent');
  assert.equal(request.data.headers['x-goog-api-key'], 'vertex-key');
  const body = JSON.parse(request.data.body);
  assert.equal(body.safetySettings.length, 4);
  assert.ok(body.safetySettings.every(item => item.threshold === 'BLOCK_NONE'));
});

test('Gemini 原生仍走 generativelanguage + key 参数', () => {
  const context = runtime({ proxyUrl: 'https://generativelanguage.googleapis.com/v1beta/models', apiKey: 'studio-key' });
  const request = context.toGeminiRequestData('gemini-2.5-flash', 'studio-key', '系统', [{ role: 'user', content: '你好' }]);
  assert.match(request.url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash:generateContent\?key=studio-key$/);
  assert.equal(request.data.headers['x-goog-api-key'], undefined);
});

test('设置页有 Vertex 快速模式入口与项目ID/地区字段', () => {
  const html = read('src/html/api-settings-core.html');
  assert.match(html, /id="use-vertex-express-btn"/);
  assert.match(html, /id="vertex-project-id"/);
  assert.match(html, /id="vertex-region" value="global"/);
  assert.match(html, /gemini-4-neon \/ gemini-4-argon/);
});

test('Gemini 4 模型名手写直通请求，拉取列表预置 4 系列', () => {
  const context = runtime({ proxyUrl: 'https://aiplatform.googleapis.com', apiKey: 'vertex-key' });
  for (const model of ['gemini-4-neon', 'gemini-4-argon']) {
    const request = context.toGeminiRequestData(model, 'vertex-key', '系统', [{ role: 'user', content: '你好' }]);
    assert.equal(request.url, `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`);
  }
  const frag = read('src/js-bundles/event-bindings-a/wallpaper-and-chat-input.jsfrag');
  for (const model of ['gemini-4-neon', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen']) {
    assert.match(frag, new RegExp(model));
  }
});
