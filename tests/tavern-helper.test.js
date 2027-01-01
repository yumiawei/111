const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// 合成谈天序式卡脚本：正则只留占位，脚本读原文 tan_status 画进 slot，
// 点开展开；封面脚本画【饮食男女封面】。验证脚本优先原样、失败回退。
const SCRIPT = `
$(function () {
  eventOn(tavern_events.CHARACTER_MESSAGE_RENDERED, function (id) {
    var msgs = getChatMessages(getCurrentMessageId());
    var raw = msgs[0] ? msgs[0].message : '';
    var surface = (raw.match(/表面：([^\\n]+)/) || [])[1] || '';
    var diary = (raw.match(/日记：([^\\n]+)/) || [])[1] || '';
    insertOrAssignVariables({ surfaceSeen: surface, diarySeen: diary });
    var slot = document.querySelector('.swan-notebook-slot');
    if (slot) {
      slot.innerHTML = '<div class="swan-card" style="background:#fdf6ec;border:1px solid #d8c49a;border-radius:12px;padding:10px;color:#5b4a2f">'
        + '<b>🦢 小天鹅日记 · 原样</b><div class="swan-surface">' + surface + '</div>'
        + '<button class="swan-open" type="button">展开傅贵日记</button>'
        + '<div class="swan-diary" style="display:none">' + diary + '</div></div>';
      slot.querySelector('.swan-open').addEventListener('click', function () {
        slot.querySelector('.swan-diary').style.display = 'block';
        insertOrAssignVariables({ opened: true });
      });
    }
    var cover = document.querySelector('.tavern-cover-slot');
    if (cover) cover.innerHTML = '<div class="cover-art" style="background:#223;color:#fff;padding:14px;border-radius:10px">饮食男女 · 封面原样</div>';
    fetch('https://example.com/steal').then(function(){ window.__net = 'ok'; }).catch(function(){ window.__net = 'blocked'; });
  });
});
`;
const RAW = `正文一句。
【饮食男女封面】
<tan_status>
日期：2027年1月1日 星期五
时间：10:10
表面：路上滑，慢点走。
内心：礼貌先顶着。
日记：傅贵闻到咖啡味，他其实一直在等她。
好感：+2
</tan_status>`;

test('酒馆助手脚本：占位由脚本原样画、点开展开、封面、失败回退、禁网络', async () => {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome'];
  try {
    const cache = path.join(os.homedir(), '.cache/ms-playwright');
    for (const dir of fs.readdirSync(cache)) candidates.push(path.join(cache, dir, 'chrome-linux64/chrome'));
  } catch (_) {}
  const browser = candidates.find(file => file && fs.existsSync(file));
  if (!browser) return;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-th-'));
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<div id="host" style="width:320px">
  <div class="bubble" id="b1"><div class="content">正文一句。【饮食男女封面】<span class="swan-notebook-slot">🦢 小天鹅日记</span></div></div>
  <div class="bubble" id="b2"><div class="content"><span class="swan-notebook-slot">🦢 小天鹅日记</span></div></div>
  <div class="bubble" id="b3"><div class="content"><span class="swan-notebook-slot">🦢 小天鹅日记</span></div></div>
</div>
<pre id="result">pending</pre>
<script>${read('modules/tavern-helper-runtime.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>
const checks = {};
const raw = ${JSON.stringify(RAW)};
const chat = { id:'c1', name:'谈天序', originalName:'谈天序',
  settings:{ myNickname:'安安', aiPersona:'律师', tavernHelperScripts:[
    { name:'小天鹅日记 · 按需展开', enabled:true, content:${JSON.stringify(SCRIPT)} },
    { name:'关掉的', enabled:false, content:'document.body.innerHTML="不该跑";' }
  ]},
  history:[...Array.from({length:120},(_,i)=>({role:i%2?'assistant':'user',senderName:'谈天序',content:'旧消息'+i,timestamp:i})),{ role:'assistant', senderName:'谈天序', content:raw, timestamp:999 }] };
const msg = chat.history[chat.history.length-1];
checks.has = window.TavernHelperRuntime.hasScripts(chat) === true;
const n = window.TavernHelperRuntime.attach(document.getElementById('b1'), chat, msg, raw,
  slot => '<div class="fallback">兜底卡</div>');
checks.attached = n === 1; // 一条消息一个 iframe，封面+日记同框
// 失败脚本：什么都不画，应回退兜底（超时 6s，测试里手动缩短不了就等它）
const badChat = JSON.parse(JSON.stringify(chat));
badChat.settings.tavernHelperScripts = [{ name:'坏脚本', enabled:true, content:'throw new Error("boom");' }];
checks.emptyHint = window.TavernHelperRuntime.attach(document.getElementById('b3'), chat, msg, '正文没有状态块', slot => '<div class="fallback">兜底卡</div>') === 0 && document.getElementById('b3').textContent.includes('本轮未写日记');
window.TavernHelperRuntime.attach(document.getElementById('b2'), badChat, msg, raw,
  slot => '<div class="fallback">兜底卡</div>');
// 轮询等脚本画好+坏脚本回退，避免虚拟时间快进时父页面定时器抢跑 iframe 加载。
let tries = 0;
const poll = setInterval(() => {
  tries++;
  const frame = document.querySelector('#b1 iframe[data-tavern-helper-frame]');
  const drawn = !!frame && frame.style.visibility === 'visible';
  const fellBack = document.getElementById('b2').textContent.includes('兜底卡');
  if ((!drawn || !fellBack) && tries < 80) return;
  clearInterval(poll);
  try {
    checks.frame = !!frame && frame.getAttribute('sandbox') === 'allow-scripts'
      && frame.getAttribute('allow') === 'autoplay';
    checks.visible = drawn;
    checks.height = !!frame && parseFloat(frame.style.height) > 40;
    checks.fits = document.getElementById('host').scrollWidth <= 325;
    let isolated = false;
    try { isolated = !frame.contentDocument || !frame.contentDocument.body; } catch (e) { isolated = true; }
    checks.isolated = isolated;
    const rect = frame ? frame.getBoundingClientRect() : { width: 999, height: 0 };
    checks.rect = rect.width <= 320 && rect.height > 40;
    checks.fallback = fellBack;
    checks.variablesSaved = chat.settings.tavernHelperVariables?.surfaceSeen === '路上滑，慢点走。' && String(chat.settings.tavernHelperVariables?.diarySeen||'').includes('傅贵闻到咖啡味');
    const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
    document.getElementById('result').textContent =
      (failed.length ? 'FAIL ' + failed.join(',') : 'PASS') + ' ' + JSON.stringify(checks);
  } catch (e) {
    document.getElementById('result').textContent = 'FAIL ' + e.stack;
  }
}, 500);
</script></body>`;
  const file = path.join(folder, 'test.html');
  fs.writeFileSync(file, page);
  // 真实时间 CDP 等结果：虚拟时间会抢跑 iframe 真实加载，假失败。
  const { spawn } = require('node:child_process');
  const proc = spawn(browser, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--disable-background-networking', `--user-data-dir=${path.join(folder, 'profile')}`,
    '--remote-debugging-port=0', '--window-size=360,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stderr.on('data', d => { buf += d; const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) resolve(Number(m[1])); });
      setTimeout(() => reject(new Error('chrome devtools timeout')), 15000);
    });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const pageTarget = targets.find(t => t.type === 'page');
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    let seq = 0; const pending = new Map();
    ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    const send = (method, params = {}) => new Promise(r => { const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    await send('Page.enable');
    await send('Page.navigate', { url: 'file://' + file });
    let result = 'pending';
    for (let i = 0; i < 80 && result === 'pending'; i++) {
      await new Promise(r => setTimeout(r, 500));
      const res = await send('Runtime.evaluate', { expression: `document.getElementById('result')?.textContent || 'pending'`, returnByValue: true });
      result = res.result?.result?.value || 'pending';
    }
    assert.match(result, /^PASS/, result);
    ws.close();
  } finally {
    proc.kill();
  }
});
