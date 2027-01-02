const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function scenario() {
  const errors = [];
  window.addEventListener('error', e => errors.push(e.message));
  const id = name => document.getElementById(name);
  const check = (v, msg) => { if (!v) throw Error(msg); };
  async function wait(fn, message) {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return;
      await new Promise(done => setTimeout(done, 30));
    }
    throw Error(message);
  }
  try {
    await wait(() => window.__appInitCompleted, '初始化');
    id('intro-screen').style.display = 'none';
    id('ephone-auth-screen').classList.add('hidden');
    id('phone-screen').style.display = 'block';
    await window.loadAllDataFromDB();
    const now = Date.now();
    const mk = (cid, name, extra = {}) => {
      const chat = { id: cid, name, originalName: '裴时霁', settings: {}, isGroup: false,
        longTermMemory: [], status: { text: '在线' }, relationship: { status: 'friend' },
        history: [
          { role: 'assistant', type: 'text', content: '开场白', timestamp: now - 3000 },
          { role: 'user', type: 'text', content: name + '的第一句', timestamp: now - 2000 },
          { role: 'assistant', type: 'text', content: name + '的回复', timestamp: now - 1000 }],
        ...extra };
      window.applyDefaultChatSettings?.(chat);
      return chat;
    };
    // 存量：主线 + 已建出的分支卡 + 分支的分支
    const root = mk('branch_root', '裴时霁');
    const branch = mk('branch_one', '裴时霁·分支 1月3日 00:20',
      { branchOf: 'branch_root', branchCreatedAt: now - 500 });
    const sub = mk('branch_sub', '裴时霁·分支 1月3日 00:21',
      { branchOf: 'branch_one', branchCreatedAt: now - 400 });
    for (const chat of [root, branch, sub]) {
      state.chats[chat.id] = chat;
      await db.chats.put(chat);
    }
    // 列表只显示主线一张卡
    await window.renderChatList();
    await wait(() => id('chat-list').innerText.includes('裴时霁'), '列表渲染');
    const cards = [...id('chat-list').querySelectorAll('.chat-list-item')];
    check(cards.length === 1, '列表应只有主线一张卡，实际 ' + cards.length + '：' + id('chat-list').innerText);
    check(!id('chat-list').innerText.includes('分支'), '列表不该出现分支卡');
    // 进主线：顶栏有分支胶囊，320 宽不溢出
    await openChat('branch_root');
    await wait(() => id('branch-switch-btn') && !id('branch-switch-btn').hidden, '分支胶囊出现');
    check(id('branch-switch-btn').textContent.includes('主线'), '胶囊显示主线');
    check(id('branch-switch-btn').textContent.includes('共3条线'), '胶囊显示共3条线：' + id('branch-switch-btn').textContent);
    const btnRect = id('branch-switch-btn').getBoundingClientRect();
    check(btnRect.right <= innerWidth + 1, '胶囊不超出屏幕右缘 ' + btnRect.right + '/' + innerWidth);
    // 点胶囊：面板列主线+两条分支，当前高亮
    id('branch-switch-btn').click();
    await wait(() => id('branch-switch-panel'), '分支面板打开');
    const rows = [...document.querySelectorAll('.branch-switch-row')];
    check(rows.length === 3, '面板应有3条线，实际 ' + rows.length);
    check(rows[0].classList.contains('is-current'), '主线当前高亮');
    check(id('branch-switch-panel').innerText.includes('分支 1月3日 00:20'), '面板显示存量分支');
    const card = document.querySelector('.branch-switch-card');
    check(card.scrollWidth <= card.clientWidth + 1, '面板窄屏不横向溢出');
    // 切到存量分支
    rows[1].querySelector('.branch-switch-main').click();
    await wait(() => state.activeChatId === 'branch_one', '切到分支');
    await wait(() => id('branch-switch-btn').textContent.includes('分支'), '胶囊显示分支');
    await wait(() => id('chat-messages').innerText.includes('裴时霁·分支 1月3日 00:20的第一句'), '分支聊天完整');
    // 再切回主线
    id('branch-switch-btn').click();
    await wait(() => id('branch-switch-panel'), '面板再打开');
    document.querySelectorAll('.branch-switch-row')[0].querySelector('.branch-switch-main').click();
    await wait(() => state.activeChatId === 'branch_root', '切回主线');
    await wait(() => id('chat-messages').innerText.includes('裴时霁的第一句'), '主线聊天完整');
    // 新建分支后列表仍不新增
    const created = await window.copyChatAsBranch('branch_root',
      { name: '裴时霁·分支 新建', historyEndTimestamp: root.history[1].timestamp });
    state.chats[created.id] = created;
    await window.renderChatList();
    const cards2 = [...id('chat-list').querySelectorAll('.chat-list-item')];
    check(cards2.length === 1, '新建分支后列表仍一张卡，实际 ' + cards2.length);
    check(window.branchFamily('branch_root').length === 4, '家族共4条线');
    check(!errors.length, errors.join('\n'));
    await fetch('/test-report', { method: 'POST', body: 'PASS' });
  } catch (error) {
    await fetch('/test-report', { method: 'POST', body: [error.stack, ...errors].join('\n') });
  }
}

test('分支收回原角色：列表一张卡、顶栏切换、存量分支可切回', { timeout: 50000 }, async t => {
  const browser = [process.env.CHROME_PATH, '/opt/meta-chromium/chrome', '/usr/bin/chromium']
    .find(p => p && fs.existsSync(p));
  if (!browser) return t.skip('需要 Chromium 浏览器');
  const root = path.resolve(__dirname, '..');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-branch-'));
  const prepare = (name, data) => {
    if (name.endsWith('/document-head.js')) data = data.toString()
      .replace('https://unpkg.com/dexie/dist/dexie.js', 'dexie.js')
      .replace(/<script src=\\"https?:[^"\\]+\\"/g, '<script src=\\"empty.js\\"');
    if (name.endsWith('/games-and-document-tail.js'))
      data = data.toString().replace('</body>', '<script src=\\"scenario.js\\"></script></body>');
    return data;
  };
  let report;
  const result = new Promise(done => { report = done; });
  const server = http.createServer(async (req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname;
    if (name === '/test-report') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      report(Buffer.concat(chunks).toString()); return res.end('ok');
    }
    if (name === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<iframe src="/index.html" style="width:320px;height:700px;border:0"></iframe>');
    }
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
    res.setHeader('Content-Type', (types[path.extname(name)] || 'application/octet-stream') + '; charset=utf-8');
    if (name === '/scenario.js') return res.end('(' + scenario.toString() + ')()');
    if (name === '/empty.js') return res.end();
    if (name === '/dexie.js') return res.end(fs.readFileSync(require.resolve('dexie')));
    if (!/^\/(index\.html|manifest\.json|(?:generated|modules|js|css|icons)\/)/.test(name)) { res.statusCode = 404; return res.end(); }
    let data;
    try { data = fs.readFileSync(path.join(root, name)); } catch { res.statusCode = 404; return res.end(); }
    res.end(prepare(name, data));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const child = spawn(browser, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile,
    '--window-size=420,800', base], { stdio: 'ignore', windowsHide: true });
  let timer;
  try {
    const timeout = new Promise(done => { timer = setTimeout(() => done('浏览器检查超时'), 42000); });
    const start = new Promise(done => child.once('error', e => done(e.message)));
    assert.equal(await Promise.race([result, timeout, start]), 'PASS');
  } finally {
    clearTimeout(timer); server.closeAllConnections(); server.close();
    child.once('close', () => {
      if (path.dirname(path.resolve(profile)) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('ephone-branch-')) {
        try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); } catch { /* closing */ }
      }
    });
    child.kill();
  }
});
