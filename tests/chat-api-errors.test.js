const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const parser = read('modules/ai/response-parser.js');
const chat = read('modules/ai/trigger-response.js');

function runtime() {
  const records = [];
  const context = vm.createContext({
    console, TextDecoder, performance,
    window: { EPhoneConsole: { recordApiError: details => records.push(details) } },
    isPreview: false, readingRequest: null, model: 'test-model', apiKey: 'example-key',
    requestData: { apiUrl: 'https://api.example.test/v1/chat/completions' }
  });
  vm.runInContext(parser, context);
  vm.runInContext(chat.slice(chat.indexOf('function reportChatApiFailure('), chat.indexOf('async function sendToolAwareRequest(')), context);
  const readStream = response => context.readChatApiResponse(response, performance.now(), true, () => context.readOpenAiStreamResponse(response));
  return { context, records, readStream };
}

test('HTTP 错误只读取一次，HTML 和读取失败仍保留状态码，JSON 保留错误信息', async () => {
  const { context, records } = runtime();
  let reads = 0;
  const html = new Response('<html>Private gateway page</html>', { status: 502, headers: { 'content-type': 'text/html' } });
  const readText = html.text.bind(html);
  html.text = () => { reads++; return readText(); };
  await assert.rejects(context.readChatApiResponse(html, performance.now(), false, () => assert.fail()), /502.*HTML/);
  assert.equal(reads, 1);
  assert.equal(records[0].stage, 'http');
  assert.equal(records[0].status, 502);
  assert.equal(records[0].contentType, 'text/html');
  assert.doesNotMatch(records[0].detail, /Private gateway page/);

  const json = new Response(JSON.stringify({ error: { code: 'rate_limit', message: 'rate limited' } }), { status: 429 });
  await assert.rejects(context.readChatApiResponse(json, performance.now(), false, () => assert.fail()), /429.*rate limited/);
  assert.equal(records[1].code, 'rate_limit');
  const broken = new Response(null, { status: 503 });
  broken.text = async () => { throw new Error('connection closed'); };
  assert.match((await context.getChatApiHttpError(broken)).message, /503/);
});

test('流里的错误在有无正文时均失败并保留上游错误码，正常流和旧式结束仍可读', async () => {
  const { records, readStream } = runtime();
  const response = body => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const text = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n';
  const error = 'data: {"error":{"code":"upstream_timeout","message":"upstream timeout"}}\n\n';
  const done = 'data: [DONE]\n\n';

  assert.equal(await readStream(response(text + done)), '你好');
  assert.equal(await readStream(response(text)), '你好');
  await assert.rejects(readStream(response(error + done)), /upstream timeout/);
  await assert.rejects(readStream(response(text + error + done)), /upstream timeout/);
  await assert.rejects(readStream(response('event: error\ndata: gateway unavailable\n\n')), /gateway unavailable/);
  await assert.rejects(readStream(response(done)), /没有返回可用文本/);
  assert.deepEqual(records.map(record => [record.stage, record.status, record.stream]), Array.from({ length: 4 }, () => ['stream', 200, true]));
  assert.equal(records[0].code, 'upstream_timeout');
  assert.equal(records[1].code, 'upstream_timeout');
});

test('流读取真断线时记录错误，用户主动取消时不写 API 报错', async () => {
  const { records, readStream } = runtime();
  const failure = error => new Response(new ReadableStream({ start(controller) { controller.error(error); } }));
  const disconnected = new TypeError('connection lost');
  await assert.rejects(readStream(failure(disconnected)), error => error === disconnected);
  const aborted = new DOMException('aborted', 'AbortError');
  await assert.rejects(readStream(failure(aborted)), error => error === aborted);
  assert.deepEqual(records.map(record => record.detail), ['connection lost']);
});
