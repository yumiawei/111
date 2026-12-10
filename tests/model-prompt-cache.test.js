const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function load() {
  const state = { globalSettings: {} };
  let random = 0;
  const context = vm.createContext({
    window: { state }, URL, console, TextDecoder, Uint8Array,
    crypto: { getRandomValues: target => { target[0] = ++random; return target; } }
  });
  for (const name of ['model-prompt-cache', 'prompt-macros', 'response-parser']) {
    vm.runInContext(readFileSync(path.join(__dirname, '..', 'modules', 'ai', name + '.js'), 'utf8'), context);
  }
  return { context, state, cache: context.window.ModelPromptCache, macros: context.window.PromptMacros };
}

test('Gemini 自动随机桶是独立开关，同一条原文可生成不同标记', () => {
  const { state, macros } = load();
  assert.equal(macros.autoGeminiHead('角色设定', 'gemini-3.1-pro', true), '角色设定');
  state.globalSettings.geminiAutoRandomHead = true;
  assert.equal(macros.autoGeminiHead('角色设定', 'google/gemini-3.1-pro', false), '[本轮标记 1]\n角色设定');
  assert.equal(macros.autoGeminiHead('角色设定', 'gemini-3.1-pro', true), '[本轮标记 2]\n角色设定');
  assert.equal(macros.autoGeminiHead('角色设定', 'deepseek-v4-pro', false), '角色设定');
});

test('发给 DeepSeek 的时间变化留在固定设定后，并请求流式用量', () => {
  const { cache, state } = load();
  const prompt = '长期规则\n今天是周一\n角色设定';
  const address = 'https://api.deepseek.com';
  const model = 'deepseek-v4-pro';
  assert.equal(cache.stableSystem(prompt, model, address, ['今天是周一']).prompt, prompt);
  state.globalSettings.modelPromptCache = true;
  const first = cache.stableSystem(prompt, model, address, ['今天是周一']);
  const next = cache.stableSystem(prompt.replace('周一', '周二'), model, address, ['今天是周二']);
  assert.equal(first.stablePrefix, next.stablePrefix);
  assert.ok(next.prompt.endsWith('今天是周二'));
  assert.equal(cache.request(address, 'key', { model, stream: true }).body.stream_options.include_usage, true);
  assert.equal(cache.usage({ usage: { prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 200 } }).total, 200);
});

test('Claude 官方使用消息接口，OpenRouter 用独立缓存字段，其他线路保持原来的请求', () => {
  const { cache, state } = load();
  const body = { model: 'claude-sonnet-5-5', messages: [
    { role: 'system', content: '固定设定\n\n现在是晚上' },
    { role: 'user', content: '你好' }
  ], stream: true };
  const official = 'https://api.anthropic.com/v1';
  assert.ok(cache.request(official, 'key', body).url.endsWith('/v1/chat/completions'));
  state.globalSettings.modelPromptCache = true;
  const prepared = cache.request(official, 'key', body, { stablePrefix: '固定设定' });
  assert.equal(prepared.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(prepared.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(prepared.body.system[0].cache_control.type, 'ephemeral');
  assert.equal(prepared.body.messages[0].content[0].text, '你好');
  assert.equal(prepared.body.cache_control.type, 'ephemeral');
  assert.equal(cache.modelsRequest(official, 'key').url, 'https://api.anthropic.com/v1/models');
  const relay = cache.request('https://relay.test/anthropic/v1/messages', 'key', body);
  assert.equal(relay.native, true);
  assert.equal(relay.headers['anthropic-dangerous-direct-browser-access'], undefined);
  const router = cache.request('https://openrouter.ai/api/v1', 'key', body);
  assert.equal(router.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(router.body.cache_control.type, 'ephemeral');
  assert.equal(cache.request('https://relay.test', 'key', body).body.cache_control, undefined);
  assert.equal(body.messages[0].content, '固定设定\n\n现在是晚上');
  const usage = cache.usage({ message: { usage: { input_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 90 } } });
  assert.equal(usage.read, 90);
  assert.equal(usage.written, 10);
  assert.equal(usage.total, 150);
  assert.equal(cache.usage({ usage: { prompt_tokens: 100 } }), null);
});

test('原有聊天流可以读取 Claude 文字和模型标识', async () => {
  const { context } = load();
  const events = [
    { type: 'message_start', message: { model: 'claude-sonnet-5-5' } },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '略' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '你好' } }
  ];
  context.response = new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  const models = [];
  context.observe = payload => { if (payload.model) models.push(payload.model); };
  assert.equal(await vm.runInContext('readOpenAiStreamResponse(response, null, observe)', context), '你好');
  assert.deepEqual(models, ['claude-sonnet-5-5']);
});
