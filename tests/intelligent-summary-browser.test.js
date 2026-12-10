const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');

async function scenario() {
  const errors = [];
  window.addEventListener('error', event => errors.push(event.message));
  window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)));
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (predicate, message) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error(message);
  };
  const byId = id => document.getElementById(id);
  const action = id => byId(id).click();
  const privateId = 'summary-private';
  const groupId = 'summary-group';
  const oldWord = '厚重的西装外套';
  const newWord = '崭新的图书馆';
  const hiddenWord = '被排除的代号';
  const ruleWord = '设置为不发送的代号';
  const defaultWord = '窗边音乐';
  const summaryIn = text => text.match(/# 智能总结[^\n]*\n(?:\n?- \*\*[^\n]*\n?)*/)?.[0] || '';
  const countLines = text => (text.match(/核心议题/g) || []).length;
  const send = async chatId => {
    const after = async () => (await (await fetch('/test-last-request')).json()).count;
    const before = await after();
    await window.triggerAiResponse({ chatId });
    check(await after() > before, '聊天请求未到达模拟 API');
    return (await (await fetch('/test-last-request')).json()).prompt;
  };
  const confirm = async buttonId => {
    await wait(() => byId('custom-modal-overlay').classList.contains('visible'), '未打开确认弹窗');
    action(buttonId);
  };
  const openSettings = async id => {
    await window.openChat(id);
    action('chat-settings-btn');
    await wait(() => byId('chat-settings-screen').classList.contains('active'), '未打开聊天设置');
    byId('clear-intelligent-summary-btn').scrollIntoView({ block: 'center' });
  };
  const reset = async () => {
    action('clear-intelligent-summary-btn');
    await confirm('custom-modal-confirm');
    await wait(() => !byId('clear-intelligent-summary-btn').disabled, '清空操作未结束');
  };
  try {
    await wait(() => window.__appInitCompleted, '网页入口未完成初始化');
    // The isolated preview has no login service.
    byId('intro-screen').style.display = 'none';
    byId('ephone-auth-screen').classList.add('hidden');
    byId('phone-screen').style.display = 'block';
    await window.loadAllDataFromDB();
    Object.assign(state.apiConfig, { proxyUrl: location.origin, apiKey: 'test-key', model: 'test-model' });

    if (location.search) {
      check(state.chats[privateId].intelligentSummaryResetAt > 0, '刷新后丢失私聊清空时间');
      check(state.chats[groupId].intelligentSummaryResetAt > 0, '刷新后丢失群聊清空时间');
      check(!summaryIn(await send(privateId)), '刷新后旧总结重新出现');
      const chat = state.chats[privateId];
      const start = Date.now();
      for (let index = 0; index < 3; index++) {
        chat.history.push({ timestamp: start + index, type: 'text', role: 'user', content: newWord });
      }
      const summary = summaryIn(await send(privateId));
      check(countLines(summary) === 6 && summary.includes(newWord), '新消息未重新生成六行总结');
      check(!summary.includes(defaultWord), '清空前的消息混入新总结');
      check(!summaryIn(await send(groupId)), '私聊新消息影响了群聊总结');
    } else {
      const start = Date.now() - 60_000;
      const rows = [oldWord, oldWord, oldWord, defaultWord, defaultWord, defaultWord, hiddenWord, ruleWord];
      const history = rows.map((content, index) => ({
        timestamp: start + index,
        role: index === 1 ? 'assistant' : 'user',
        type: 'text', content, ...(index === 6 ? { isExcluded: true } : {})
      }));
      const privateChat = { id: privateId, name: '测试角色', originalName: '测试角色', settings: {},
        relationship: { status: 'friend' },
        history, longTermMemory: [{ content: '保留的长期记忆', timestamp: start }] };
      const groupChat = { id: groupId, name: '测试群聊', isGroup: true, settings: {},
        members: [{ id: privateId, name: '测试角色', originalName: '测试角色' }], history: structuredClone(history) };
      Object.assign(state.chats, { [privateId]: privateChat, [groupId]: groupChat });
      await db.chats.bulkPut([privateChat, groupChat]);
      await db.renderingRules.add({ name: '不发送测试', chatId: ['global'], isEnabled: true, regex: ruleWord, doNotSend: true });

      let summary = summaryIn(await send(privateId));
      check(countLines(summary) === 6 && summary.includes(oldWord), '现有聊天未生成六行总结');
      check(!summary.includes(hiddenWord) && !summary.includes(ruleWord), '排除或不发送的消息进入了总结');

      await window.openChat(privateId);
      const deleteOne = window.deleteChatMessages([start], true);
      await confirm('custom-modal-confirm');
      await deleteOne;
      check(summaryIn(await send(privateId)).includes(oldWord), '仍有原词的回复，但总结未统计');
      const deleteRest = window.deleteChatMessages([start + 1, start + 2], true);
      await confirm('custom-modal-confirm');
      await deleteRest;
      summary = summaryIn(await send(privateId));
      check(summary.includes(defaultWord) && !summary.includes(oldWord), '彻底删除后仍统计已删除消息');

      await openSettings(privateId);
      let lightModalBackground;
      for (const theme of ['light', 'dark']) {
        window.applyTheme(theme);
        const button = byId('clear-intelligent-summary-btn');
        const bounds = button.getBoundingClientRect();
        const hidden = [];
        for (let node = button; node; node = node.parentElement) {
          if (getComputedStyle(node).display === 'none') hidden.push(node.id || node.className);
        }
        check(window.innerWidth === 360 && bounds.left >= 0 && bounds.right <= 360 && bounds.height >= 44,
          '窄屏按钮布局异常 ' + JSON.stringify({ viewport: window.innerWidth, bounds, hidden }));
        check(byId('phone-screen').classList.contains('dark-mode') === (theme === 'dark'), '主题未切换');
        button.click();
        const dialog = byId('custom-modal');
        const modal = dialog.getBoundingClientRect();
        check(modal.left > 0 && modal.right < 360 && modal.top > 0 && modal.bottom < window.innerHeight
          && Math.abs((modal.left + modal.right) / 2 - 180) < 3
          && Math.abs((modal.top + modal.bottom) / 2 - window.innerHeight / 2) < 3, '窄屏确认弹窗未居中');
        const background = getComputedStyle(dialog).backgroundColor;
        if (theme === 'light') lightModalBackground = background;
        else check(background !== lightModalBackground, '确认弹窗未应用深色主题');
        await confirm('custom-modal-cancel');
        await wait(() => !button.disabled, '取消后按钮仍不可用');
      }
      check(!privateChat.intelligentSummaryResetAt, '取消操作写入了清空时间');
      const before = await db.chats.get(privateId);
      await reset();
      const saved = await db.chats.get(privateId);
      check(saved.intelligentSummaryResetAt > 0, '清空时间未保存到数据库');
      check(JSON.stringify(saved.history) === JSON.stringify(before.history), '清空智能总结改动了原聊天记录');
      check(JSON.stringify(saved.longTermMemory) === JSON.stringify(before.longTermMemory), '清空智能总结改动了长期记忆');
      const privatePrompt = await send(privateId);
      check(!summaryIn(privatePrompt) && privatePrompt.includes(defaultWord), '清空没有移除总结段落，或丢失普通聊天上下文');
      check(summaryIn(await send(groupId)).includes(oldWord), '清空私聊影响了群聊总结');
      await openSettings(groupId);
      await reset();
      check(!summaryIn(await send(groupId)), '清空后仍发送群聊总结');
      location.search = 'reload=1';
      return;
    }
    await fetch('/test-report', { method: 'POST', body: 'PASS' });
  } catch (error) {
    await fetch('/test-report', { method: 'POST', body: [error.stack, ...errors].join('\n') });
  }
}

test('网页入口的智能总结可以分别清空私聊和群聊，刷新后从新消息重建', { timeout: 45_000 }, async t => {
  const browser = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium']
    .find(file => file && fs.existsSync(file));
  if (!browser) return t.skip('需要 Chromium 浏览器');
  const dexie = fs.readFileSync(require.resolve('dexie'));
  const mimeTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  let report;
  const result = new Promise(resolve => { report = resolve; });
  let lastRequest = { count: 0, prompt: '' };
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<iframe src="/index.html" style="border:0;width:360px;height:760px"></iframe>');
    }
    if (['/test-dexie.js', '/test-empty.js', '/test-scenario.js'].includes(pathname)) {
      res.setHeader('Content-Type', 'text/javascript');
      if (pathname === '/test-scenario.js') return res.end('(' + scenario.toString() + ')()');
      return res.end(pathname === '/test-dexie.js' ? dexie : '');
    }
    if (pathname === '/test-last-request') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(lastRequest));
    }
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      if (pathname === '/test-report') {
        report(body);
        return res.end('ok');
      }
      if (pathname === '/v1/chat/completions') {
        const messages = JSON.parse(body).messages;
        lastRequest = { count: lastRequest.count + 1, prompt: messages.map(message => message.content).join('\n') };
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ choices: [{ message: { content: '[]' }, finish_reason: 'stop' }] }));
      }
    }
    let asset;
    try { asset = fs.readFileSync(path.join(root, decodeURIComponent(pathname).slice(1))); }
    catch (_) { res.statusCode = 404; return res.end(); }
    const mimeType = mimeTypes[path.extname(pathname)];
    if (mimeType) res.setHeader('Content-Type', mimeType + '; charset=utf-8');
    if (pathname === '/generated/html-fragments/document-head.js') {
      asset = asset.toString().replace('https://unpkg.com/dexie/dist/dexie.js', '/test-dexie.js')
        .replace(/<script src=\\"https?:[^"\\]+\\"/g, '<script src=\\"/test-empty.js\\"');
    }
    if (pathname === '/generated/html-fragments/games-and-document-tail.js') {
      asset = asset.toString().replace('</body>', '<script src=\\"/test-scenario.js\\"></script></body>');
    }
    res.end(asset);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-intelligent-summary-'));
  const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-sandbox',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  let deadline;
  try {
    const timeout = new Promise(done => { deadline = setTimeout(() => done('网页测试超时'), 30_000); });
    const startup = new Promise(done => child.once('error', error => done(error.message)));
    assert.equal(await Promise.race([result, timeout, startup]), 'PASS');
  } finally {
    clearTimeout(deadline);
    server.closeAllConnections();
    server.close();
    child.once('close', () => {
      const target = path.resolve(profile);
      if (path.dirname(target) !== path.resolve(os.tmpdir()) || !path.basename(target).startsWith('ephone-intelligent-summary-')) return;
      try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
      catch (_) { /* Chromium may still be closing on Windows. */ }
    });
    child.kill();
  }
});
