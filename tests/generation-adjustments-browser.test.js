const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

test('浏览器：旧版大讨论原地迁移，保留草稿、候选和历史，合并输入保存', { timeout: 45000 }, async t => {
  const browser = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium']
    .find(file => file && fs.existsSync(file));
  if (!browser) return t.skip('需要 Chromium 浏览器');
  let dexie;
  try { dexie = require.resolve(process.env.DISCUSSION_TEST_DEPS ? path.join(process.env.DISCUSSION_TEST_DEPS, 'dexie') : 'dexie'); }
  catch (_) { return t.skip('需要 Dexie 开发依赖'); }

  const schema = read('modules/init-db-schema.js');
  const oldSchema = schema.replace(/db\.version\(67\)\.stores\(\{[\s\S]*?\}\);/, '');
  const script = `
    const report = fetch.bind(window);
    (async () => {
      const check = (ok, message) => { if (!ok) throw new Error(message); };
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const until = async predicate => {
        for (let i = 0; i < 100; i++) { if (await predicate()) return; await wait(20); }
        throw new Error('等待超时：' + predicate);
      };
      (0,eval)(${JSON.stringify(oldSchema)});
      await db.open();
      const history = [{ role: 'user', type: 'voice_message', content: '前一轮语音', audioData: 'data:audio/wav;base64,' + 'a'.repeat(2000000), timestamp: 1 },
        { role: 'assistant', content: '前一轮回复', timestamp: 2 },
        { role: 'user', content: '想继续', timestamp: 3 }, { role: 'assistant', type: 'text', content: '要讨论的原回复', timestamp: 4 }];
      const signature = JSON.stringify(history);
      const legacySession = id => ({ id, folderId: 'f', createdAt: 1, contextLimit: 12, mode: 'expression', apiSource: 'chat', scope: 'once',
        draft: '升级前草稿', guidance: '升级前要求', summary: '升级前摘要', tab: 'talk',
        target: { userIndex: 2, end: 4, history: structuredClone(history), signature, original: history.slice(3), canGenerate: true },
        candidates: [{ id: 'candidate', content: '[{"type":"text","content":"旧候选"}]', signature }],
        messages: Array.from({ length: 30 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: '旧消息 ' + index })) });
      const legacy = chatId => ({ id: chatId, chatId, currentId: 'one', sessions: ['one', 'two', 'three'].map(legacySession),
        folders: [{ id: 'f', name: '旧文件夹' }] });
      await db.modelDiscussions.put(legacy('a'));
      await db.modelDiscussions.put(legacy('interrupted'));
      await db.modelDiscussions.put(legacy('rollback'));
      db.close();
      (0,eval)(${JSON.stringify(schema)});
      await db.open();
      window.state = { activeChatId: 'a', chats: { a: { id: 'a', name: '角色', history, settings: {} } },
        globalSettings: {}, apiConfig: { proxyUrl: 'https://example.invalid', apiKey: 'test', model: 'stub' } };
      window.GEMINI_API_URL = 'gemini';
      window.getGeminiResponseText = data => data.choices[0].message.content;
      window.parseAiResponse = content => JSON.parse(content);
      let requests = 0;
      window.fetch = async (_url, request) => {
        requests++;
        check(request.body.includes('最新草稿') && request.body.includes('要讨论的原回复') && !request.body.includes('data:audio/'), '请求缺少迁移的内容或包含音频');
        return new Response(JSON.stringify({ choices: [{ message: { content: '迁移后回复' } }] }));
      };
      (0,eval)(${JSON.stringify(read('modules/ai/generation-adjustments.js'))});
      (0,eval)(${JSON.stringify(read('modules/ai/model-communication.js'))});
      const g = window.GenerationAdjustments;
      const entries = db.modelDiscussionEntries;
      const put = entries.put.bind(entries);
      entries.put = row => {
        if (row.chatId === 'rollback' && row.id === 'two') throw new Error('模拟迁移写入失败');
        return put(row);
      };
      try { await g.loadDiscussion('rollback'); throw new Error('未报告迁移失败'); }
      catch (error) { check(error.message === '模拟迁移写入失败', error.message); }
      check(await db.modelDiscussions.get('rollback'), '迁移失败后旧记录丢失');
      check(!(await g.loadSession('rollback', 'one')), '迁移失败后留下部分新记录');
      entries.put = put;

      localStorage.setItem('ephone-discussion-read:interrupted', '1');
      const interrupted = await g.loadDiscussion('interrupted');
      check(interrupted.legacyPending && !interrupted.sessions.length, '上次读取中断后未跳过旧数据');
      const fresh = g.newSession({ ...state.chats.a, id: 'interrupted' });
      fresh.draft = '等待恢复时的新草稿';
      await g.saveDiscussion(interrupted, fresh, { select: true, add: true });
      const recovered = await g.loadDiscussion('interrupted', true);
      check(!recovered.legacyPending && recovered.sessions.length === 4 && recovered.currentId === fresh.id, '手动恢复未合并到新讨论');

      await window.ModelCommunication.open('a', 'talk');
      const panel = document.getElementById('model-communication-panel');
      const select = selector => panel.querySelector(selector);
      check(select('[data-draft]').value === '升级前草稿', '旧草稿丢失');
      check(panel.textContent.includes('要讨论的原回复') && panel.textContent.includes('旧候选') && panel.textContent.includes('旧文件夹'), '旧讨论内容丢失');
      check(select('[data-action="earlier-messages"]') && !panel.textContent.includes('旧消息 0'), '未分页显示长讨论');
      select('[data-action="earlier-messages"]').click();
      await until(() => panel.textContent.includes('旧消息 0'));
      const index = await entries.get(['a', '']);
      const migrated = await g.loadSession('a', 'one');
      check(index.sessions.length === 3 && JSON.stringify(index).length < 1000, '索引仍包含讨论正文');
      check(JSON.stringify(migrated).length < 20000 && migrated.target.signature === migrated.candidates[0].signature, '旧快照未缩小或候选校验失效');
      g.assertTarget(state.chats.a, migrated.target);
      check(!(await db.modelDiscussions.get('a')), '迁移完成后仍保留重复快照');

      let sessionWrites = 0;
      entries.put = row => { if (row.chatId === 'a' && row.id) sessionWrites++; return put(row); };
      for (let i = 0; i < 12; i++) {
        select('[data-draft]').value = '最新草稿 ' + i;
        select('[data-draft]').dispatchEvent(new Event('input', { bubbles: true }));
      }
      await until(async () => (await g.loadSession('a', 'one')).draft === '最新草稿 11');
      check(sessionWrites === 1, '一次输入停顿重复写入：' + sessionWrites);
      entries.put = row => {
        if (row.chatId === 'a' && row.messages?.at(-1)?.content === '最新草稿 11') throw new Error('模拟发送前保存失败');
        return put(row);
      };
      select('[data-action="send"]').click();
      await until(() => select('[data-status]').textContent === '模拟发送前保存失败');
      check(requests === 0 && select('[data-draft]').value === '最新草稿 11', '发送前保存失败后草稿丢失或仍发出请求');
      entries.put = put;
      const send = select('[data-action="send"]');
      send.click(); send.click();
      await until(() => panel.textContent.includes('迁移后回复'));
      check(requests === 1, '发送触发重复模型请求');
      select('[data-action="close"]').click();
      await window.ModelCommunication.open('a', 'talk');
      check(panel.textContent.includes('迁移后回复') && panel.textContent.includes('最新草稿 11'), '重开后缺少发送记录');
      check((await g.loadSession('a', 'one')).messages.filter(message => message.content === '最新草稿 11').length === 1, '重试保存重复添加了用户消息');
      check((await g.loadSession('a', 'two')).draft === '升级前草稿', '其他讨论被覆盖');
      return 'PASS';
    })().then(result => report('/result', { method: 'POST', body: result }),
      error => report('/result', { method: 'POST', body: error.stack || String(error) }));
  `;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-repair-'));
  let received;
  const result = new Promise(resolve => { received = resolve; });
  const server = http.createServer((req, res) => {
    if (req.url === '/result' && req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => { res.end(); received(body); });
    } else if (req.url === '/dexie.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(fs.readFileSync(dexie));
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><meta charset="utf-8"><div id="phone-screen"></div>
        <script src="/dexie.js"></script><script>${script.replace(/<\/script/gi, '<\\/script')}</script>`);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const chrome = spawn(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    `--user-data-dir=${path.join(folder, 'profile')}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  const closed = new Promise(resolve => chrome.once('close', resolve));
  t.after(async () => {
    server.closeAllConnections(); server.close();
    chrome.kill(); await closed;
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await Promise.race([result.then(value => assert.equal(value, 'PASS')), closed.then(() => assert.fail('Chromium 提前退出'))]);
});
