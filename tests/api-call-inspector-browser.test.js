const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

test('API 调用记录：覆盖独立功能、失败和流式响应，按调用来源保存修改', { timeout: 45000 }, async t => {
  const browser = [process.env.CHROME_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
    .find(file => file && fs.existsSync(file));
  if (!browser) return t.skip('需要 Chromium 浏览器');
  let dexie;
  try { dexie = fs.readFileSync(process.env.API_INSPECTOR_TEST_DEXIE || require.resolve('dexie'), 'utf8'); }
  catch (_) { return t.skip('需要 Dexie 开发依赖'); }

  const fragment = read('src/html/feature-screens.html');
  const screen = fragment.match(/  <section id="api-call-inspector-screen"[\s\S]+?\n  <\/section>/)[0];
  const trigger = read('src/html/intro-and-home.html').match(/<div class="desktop-app-icon" role="button"[^>]+openApiCallInspector[\s\S]*?<span class="label">API 调用记录<\/span>\s*<\/div>/)[0];
  const consoleFragment = read('src/html/games-and-document-tail.html');
  const consolePanel = consoleFragment.slice(consoleFragment.indexOf('<div id="mobile-console"'), consoleFragment.indexOf('<div id="mobile-console-content"></div>') + '<div id="mobile-console-content"></div>'.length) + '</div>';
  const scenario = `
    const report = fetch.bind(window);
    window.showScreen = id => document.querySelectorAll('.screen').forEach(node => node.classList.toggle('active', node.id === id));
    window.showCustomConfirm = async () => true;
    const check = (value, message) => { if (!value) throw new Error(message); };
    const wait = async (predicate, message) => {
      for (let i = 0; i < 125; i++) {
        const result = await predicate();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error(message);
    };
    window.addEventListener('DOMContentLoaded', async () => {
      const app = window.ApiCallInspector;
      const group = { id: 'group-a', isGroup: true, recordLatestApiCall: true };
      const latestCall = chat => {
        const record = app.getLatestChatCall(chat.id)?.record;
        return record?.duration != null && record;
      };
      try {
        if (location.search) {
          const saved = (await app.list()).find(row => row.status === 400 && row.model === 'test-model');
          check(saved && saved.output.includes('reject tail'), '400 record was not persisted');
          check(!app.hasReplay(saved.id), 'reload retained replay credentials');
          check(!app.getLatestChatCall(group.id), 'reload retained the group capture');
          const next = await (await handleGenerateSimulatedMemos(false)).json();
          check(next.sent.messages.at(-1).content === 'saved tail', 'override was not persisted');
          check(app.recordLimit === 125, 'custom retention was not persisted');
          app.setRecording(false);
          const role = { id: 'role-a', recordLatestApiCall: true };
          const other = { id: 'role-b' };
          await (await roleCall(role, 'first role request')).json();
          const first = await wait(() => app.getLatestChatCall(role.id)?.record.duration != null && app.getLatestChatCall(role.id).record, 'role reply was not captured');
          await (await roleCall(other, 'other role request')).json();
          check(!app.getLatestChatCall(other.id) && app.getLatestChatCall(role.id).record.id === first.id, 'disabled role affected capture');
          await (await roleCall(role, 'second role request', true)).json();
          const latest = await wait(() => app.getLatestChatCall(role.id)?.record.status === 400 && app.getLatestChatCall(role.id).record.duration != null && app.getLatestChatCall(role.id).record, 'latest role error was not captured');
          check(latest.id !== first.id && latest.input.includes('second role request') && latest.output.includes('reject tail'), 'latest role capture is incomplete');
          check((await app.list()).every(row => row.id !== latest.id && row.id !== first.id), 'role-only calls entered persisted history');

          await (await roleCall(group, 'new group request')).json();
          const groupCall = await wait(() => latestCall(group), 'group reply was not captured');
          check(groupCall.input.includes('new group request') && groupCall.output.includes('reply'), 'group capture is incomplete');
          check(app.getLatestChatCall(role.id).record.id === latest.id, 'group call replaced the role capture');
          check((await app.list()).every(row => row.id !== groupCall.id), 'group-only call entered persisted history');
          group.recordLatestApiCall = false;
          app.stopChatCapture(group.id);
          await (await roleCall(group, 'disabled group request')).json();
          check(app.getLatestChatCall(group.id).record.id === groupCall.id, 'disabled group replaced its latest capture');

          window.openApiCallInspector();
          document.querySelector('#api-inspector-settings').click();
          const limitInput = document.querySelector('#api-inspector-limit');
          check(limitInput.value === '125', 'stored retention missing from settings');
          check(!await app.setRecordLimit(2) && app.recordLimit === 125, 'unconfirmed decrease trimmed history');
          limitInput.value = '2';
          document.querySelector('#api-inspector-save-limit').click();
          await wait(() => document.querySelector('#api-inspector-options-status').textContent.includes('2 条'), 'retention settings did not save');
          const storage = new Dexie('EPhoneApiInspector');
          await storage.open();
          check(await storage.table('calls').count() === 2, 'stored history was not pruned');
          document.querySelector('#api-inspector-clear').click();
          await wait(() => document.querySelector('#api-inspector-options-status').textContent.includes('已清空'), 'clear action did not finish');
          check((await app.list()).length === 0 && await storage.table('calls').count() === 0, 'clear left stored history');
          check(app.recordLimit === 2 && app.hasRule(saved.scope), 'clear removed retention or a saved rule');
          check(app.getLatestChatCall(role.id).record.id === latest.id, 'monitor clear removed the role capture');
          storage.close();
        } else {
          app.setRecording(false);
          await (await roleCall(group, 'group request before reload')).json();
          await wait(() => latestCall(group), 'group reply before reload was not captured');
          await handleGenerateSimulatedMemos(true);
          await fetch('/update-notice.html');
          document.querySelector('#open-console-btn').click();
          const apiErrorTab = document.querySelector('[data-tab="api-error"]');
          apiErrorTab.click();
          await wait(() => document.querySelector('#mobile-console-content').textContent.includes('HTTP 400'), 'API failure missing from console tab');
          const consoleErrors = window.EPhoneConsole.report('filtered').records;
          check(consoleErrors.length === 1 && consoleErrors[0].args[0].feature === '查手机 · 备忘录', 'API tab missed failure or included announcement 404');
          check(consoleErrors[0].args[0].model === 'test-model', 'console did not capture requested model');
          check(!JSON.stringify(consoleErrors).includes('private-secret-key'), 'console contains API key');
          check((await app.list()).length === 0, 'full call recording was supposed to be off');
          document.querySelector('#console-close-btn').click();
          app.setRecording(true);
          const r = await handleGenerateSimulatedMemos(true);
          check(r.status === 400 && (await r.json()).error.message.includes('reject tail'), 'fetch no longer exposes original response');
          await fetch('/api/feedback', { method: 'POST', body: JSON.stringify({ text: 'unrelated' }) });
          const failed = await wait(async () => (await app.list()).find(row => row.ok === false), '400 missing from history');
          check(failed.feature === '查手机 · 备忘录', 'phone application was not identified');
          check(failed.input.includes('system text') && failed.output.includes('reject tail'), 'input or failure detail missing');
          check(!JSON.stringify(failed).includes('private-secret-key'), 'credential leaked into history');
          const editor = { format: 'messages', head: { mode: 'replace', role: 'system', text: 'new head' },
            tail: { mode: 'add', role: 'user', text: 'retry tail' } };
          const replayId = await app.retry(failed, editor);
          const replay = await wait(async () => (await app.list()).find(row => row.id === replayId && row.ok), 'retry not recorded');
          check(replay.input.includes('retry tail') && replay.input.includes('new head'), 'replay did not send edits');
          check(replay.trace.retryOf === failed.id && replay.trace.attempt === 2 && replay.trace.cause === 'HTTP 400', 'record page retry did not link to the exact failure');
          check(failed.input.includes('system text') && !failed.input.includes('retry tail'), 'retry rewrote history');
          await app.saveRule(failed, { format: 'messages', tail: { mode: 'add', role: 'user', text: 'saved tail' } });
          const separate = await (await otherFeature()).json();
          check(separate.sent.messages.at(-1).content === 'other request', 'saved override applied to a different feature');
          const next = await (await handleGenerateSimulatedMemos(false)).json();
          check(next.sent.messages.at(-1).content === 'saved tail', 'saved override did not reach next call');
          const stream = await getStreamingReply();
          check((await stream.text()).includes('[DONE]'), 'logger consumed the original stream');
          const cached = await wait(async () => (await app.list()).find(row => row.type?.includes('text/event-stream') && row.output.includes('second chunk') && row.finishedAt), 'stream was not captured');
          check(cached.cacheUsage?.read === 800 && cached.cacheUsage.total === 1000, 'late streaming cache counts were lost');
          await getGeminiReply();
          const gemini = await wait(async () => (await app.list()).find(row => row.model === 'gemini-test' && row.ok), 'Gemini Request body not captured');
          check(gemini.prompt?.head?.text === 'Gemini system', 'Gemini system instruction not recognized');
          await app.saveRule(gemini, { format: 'gemini', head: { mode: 'add', text: 'Gemini added' },
            tail: { mode: 'replace', role: 'user', text: 'new Gemini prompt' } });
          const updatedGemini = await (await getGeminiReply()).json();
          check(updatedGemini.sent.system_instruction.parts[0].text === ['Gemini added', 'Gemini system'].join(String.fromCharCode(10, 10)), 'Gemini head not sent');
          check(updatedGemini.sent.contents[0].parts[0].text === 'new Gemini prompt'
            && updatedGemini.sent.contents[0].parts[1].inlineData.mimeType === 'image/png', 'Gemini tail edit lost a media part');
          document.querySelector('#icon-img-api-call-inspector').closest('div.desktop-app-icon').click();
          const cachedCard = await wait(() => Array.from(document.querySelectorAll('#api-inspector-list button')).find(node => node.dataset.recordId === cached.id), 'cached call is not visible');
          cachedCard.click();
          check(document.querySelector('#api-inspector-detail').textContent.includes('80.0%'), 'cache percentage was not rendered');
          const card = await wait(() => Array.from(document.querySelectorAll('#api-inspector-list button')).find(node => node.textContent.includes('400')), 'failure is not visible in app');
          card.click();
          check(document.querySelector('#api-inspector-detail').textContent.includes('reject tail'), 'failure detail was not rendered');
          Array.from(document.querySelectorAll('#api-inspector-detail button')).find(node => node.textContent === '编辑头部与底部').click();
          const tailMode = document.querySelector('[aria-label="底部操作"]');
          tailMode.value = 'add';
          tailMode.dispatchEvent(new Event('change'));
          document.querySelector('[aria-label="底部提示词"]').value = 'UI retry tail';
          Array.from(document.querySelectorAll('#api-inspector-detail button')).find(node => node.textContent === '用修改内容重试').click();
          await wait(() => document.querySelector('#api-inspector-detail').textContent.includes('UI retry tail'), 'UI did not open retry result');
          check((await app.list()).every(row => !row.endpoint.includes('/api/feedback')), 'unrelated request recorded');
          const firstChat = { id: 'chat-17', name: '阿林', originalName: '林夏' };
          const duplicateName = { id: 'chat-42', name: '阿林' };
          const message = { id: 'message-817', timestamp: 1796476010125, role: 'user' };
          const cause = app.step(null, null, { path: '聊天 → 私聊', trigger: '点等待回复', chat: firstChat, message });
          firstChat.name = '稍后改了备注';
          window.state = { activeChatId: duplicateName.id, chats: { [firstChat.id]: firstChat, [duplicateName.id]: duplicateName } };
          const vision = app.step(cause, '识别聊天图片');
          const reply = app.step(cause, '生成回复');
          const retry = app.step(reply, '生成回复', { reason: 'HTTP 400' });
          const other = app.step(null, '生成回复', { path: '聊天 → 私聊', chat: duplicateName });
          await Promise.all([tracedCall(vision), tracedCall(other)]);
          await tracedCall(reply, true);
          await tracedCall(retry);
          const privateTrace = app.step(null, '续写指定对话', { path: '查手机 → QQ 生活', chat: duplicateName,
            target: { id: 'qq-90', name: '茶话会', type: 'QQ 对话' }, metadataOnly: true });
          await tracedCall(privateTrace);
          const records = await wait(async () => {
            const rows = (await app.list()).filter(row => row.model === 'trace-test');
            return rows.length === 5 && rows.every(row => row.duration != null) && rows;
          }, 'traced calls did not complete');
          const chain = records.filter(row => row.trace.chat.id === firstChat.id).sort((a,b) => a.trace.requestNumber - b.trace.requestNumber);
          check(chain.length === 3 && chain.every(row => row.trace.chat.name === '阿林' && row.trace.message.id === 'message-817'), 'active chat or renamed contact changed request attribution');
          check(chain.map(row => row.trace.requestNumber).join(',') === '1,2,3' && new Set(chain.map(row => row.trace.operationId)).size === 1, 'subrequests were not linked to the same operation');
          check(chain[2].trace.retryOf === chain[1].id && chain[2].trace.attempt === 2, 'automatic retry not linked to the preceding request');
          check(chain.every(row => row.timestamp <= row.responseAt && row.responseAt <= row.finishedAt), 'request timing fields missing');
          const privateRecord = records.find(row => row.metadataOnly);
          check(privateRecord.trace.target.id === 'qq-90' && !privateRecord.input && !privateRecord.output && !privateRecord.prompt && !app.hasReplay(privateRecord.id), 'private QQ content was retained');
          const search = document.querySelector('#api-inspector-search');
          search.value = chain[0].trace.operationId;
          search.dispatchEvent(new Event('input'));
          const tracedCard = await wait(() => document.querySelector('[data-record-id="' + chain[0].id + '"]'), 'search could not find the operation');
          check(tracedCard.textContent.includes('识别聊天图片') && tracedCard.textContent.includes('chat-17'), 'card omits specific action or chat');
          tracedCard.click();
          const detail = document.querySelector('#api-inspector-detail').textContent;
          check(detail.includes('林夏') && detail.includes('message-817') && /[.][0-9]{3}/.test(detail), 'detail omits contact identity, message ID or milliseconds');
          await app.setRecordLimit(125);
          location.search = 'reload=1';
          return;
        }
        await report('/report', { method: 'POST', body: 'PASS' });
      } catch (error) {
        await report('/report', { method: 'POST', body: error.stack || String(error) });
      }
    });
  `;
  const source = `
    function roleCall(chat, content, fail) {
      return fetch('/v1/chat/completions', { method: 'POST',
        body: JSON.stringify({ model: 'test-model', fail, messages: [{ role: 'user', content }] }) }, chat);
    }
    function handleGenerateSimulatedMemos(fail) {
      return fetch('/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer private-secret-key' },
        body: JSON.stringify({ model: 'test-model', fail, messages: [{ role: 'system', content: 'system text' }, { role: 'user', content: 'task' }] }) });
    }
    function otherFeature() {
      return fetch('/v1/chat/completions', { method: 'POST',
        body: JSON.stringify({ model: 'test-model', messages: [{ role: 'user', content: 'other request' }] }) });
    }
    function tracedCall(apiTrace, fail = false) {
      return fetch('/v1/chat/completions', { method: 'POST', apiTrace,
        body: JSON.stringify({ model: 'trace-test', fail, messages: [{ role: 'user', content: 'private payload' }] }) });
    }
    function getStreamingReply() {
      return fetch('/v1/chat/completions', { method: 'POST',
        body: JSON.stringify({ model: 'test-model', stream: true, messages: [{ role: 'user', content: 'stream request' }] }) });
    }
    function getGeminiReply() {
      return fetch(new Request(new URL('/v1beta/models/gemini-test:generateContent?key=secret-gemini-key', location.href), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ system_instruction: { parts: [{ text: 'Gemini system' }] },
          contents: [{ role: 'user', parts: [{ text: 'Gemini prompt' }, { inlineData: { mimeType: 'image/png', data: 'AA==' } }] }] })
      }));
    }
  `;

  const scripts = new Map([
    ['/modules/tools/mobile-console.js', read('modules/tools/mobile-console.js')],
    ['/modules/ai/model-prompt-cache.js', read('modules/ai/model-prompt-cache.js')],
    ['/dexie.js', dexie], ['/modules/ai/api-call-inspector.js', read('modules/ai/api-call-inspector.js')],
    ['/modules/ai/api-call-inspector-ui.js', read('modules/ai/api-call-inspector-ui.js')],
    ['/modules/phone/cphone/generated-apps.js', source], ['/scenario.js', scenario]
  ]);
  let resolveReport;
  const result = new Promise(resolve => { resolveReport = resolve; });
  const server = http.createServer(async (req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (scripts.has(route)) {
      res.setHeader('Content-Type', 'application/javascript');
      return res.end(scripts.get(route));
    }
    if (route === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(`<!doctype html><meta charset="utf-8"><div id="home-screen" class="screen active">${trigger}</div>${screen}
        <button id="open-console-btn">控制台</button>${consolePanel}
        ${[...scripts.keys()].map(file => `<script src="${file}" defer></script>`).join('')}`);
    }
    if (route === '/update-notice.html') { res.statusCode = 404; return res.end('Not found'); }
    const data = [];
    for await (const chunk of req) data.push(chunk);
    const body = Buffer.concat(data).toString();
    if (route === '/report') { resolveReport(body); return res.end('OK'); }
    if (route !== '/v1/chat/completions' && !route.endsWith(':generateContent')) return res.end('{}');
    const sent = JSON.parse(body);
    if (sent.stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.write('data: {"choices":[{"delta":{"content":"first "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"second chunk"}}]}\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(100 * 1024) } }] }) + '\n\n');
      return setTimeout(() => res.end('data: {"choices":[],"usage":{"prompt_tokens":1000,"prompt_cache_hit_tokens":800}}\n\ndata: [DONE]\n\n'), 20);
    }
    res.setHeader('Content-Type', 'application/json');
    if (sent.fail && !sent.messages.some(message => /retry tail/.test(message.content))) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { message: 'reject tail (private-secret-key)' } }));
    }
    res.end(JSON.stringify({ choices: [{ message: { content: 'reply' } }], sent }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-api-inspector-'));
  const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-sandbox',
    `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  let timeout;
  try {
    const startup = new Promise(resolve => child.once('error', error => resolve(error.message)));
    const deadline = new Promise(resolve => { timeout = setTimeout(() => resolve('Browser test did not report a result.'), 30000); });
    assert.equal(await Promise.race([result, startup, deadline]), 'PASS');
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
    child.kill();
    child.once('close', () => {
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); } catch (_) { /* Chromium may still be closing on Windows. */ }
    });
  }
});
