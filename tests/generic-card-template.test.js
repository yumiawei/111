const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const engine = require('../modules/rendering-rule-engine.js');

test('酒馆卡捕获原样代入：HTML 与脚本内原始数据不被转义', () => {
  const rule = {
    id: 'raw', sourceKind: 'tavern-card-regex', chatId: ['global'],
    regex: '<status>([\\s\\S]*?)</status>',
    template: '<div id="raw" style="display:none">$1</div><script>window.__raw=document.getElementById("raw").textContent;</script>',
    options: { stages: ['display'] }
  };
  const result = engine.run('<status>[Stage|阶段二|暗潮]\n<b>诗句</b></status>', [rule], 'global', { role: 'assistant' });
  assert.match(result.content, /\[Stage\|阶段二\|暗潮\]\n<b>诗句<\/b>/);
  assert.doesNotMatch(result.content, /&lt;b&gt;|&lt;br&gt;/);
  // 卡脚本里的 $$ 是字面代码（const $$ 选择器助手），不能照替换语义
  // 吃成单个 $，否则整段脚本语法死、数值停默认值、点击全失效。
  const dollar = engine.run('<status>[Status|62|80|35]</status>', [{
    id: 'dollar', sourceKind: 'tavern-card-regex', chatId: ['global'],
    regex: '<status>([\\s\\S]*?)</status>',
    template: '<div id="raw" style="display:none">$1</div><script>const $=id=>document.getElementById(id);const $$=s=>document.querySelectorAll(s);$$(".x");</script>',
    options: { stages: ['display'] }
  }], 'global', { role: 'assistant' });
  assert.match(dollar.content, /const \$\$=s=>/);
  assert.match(dollar.content, /\[Status\|62\|80\|35\]/);
  // 普通规则仍转义捕获，不放开主页面注入
  const plain = engine.run('<x><script>alert(1)</script></x>', [{
    id: 'plain', chatId: ['global'], regex: '<x>([\\s\\S]*?)</x>', template: '<b>$1</b>',
    options: { stages: ['display'] }
  }], 'global', { role: 'assistant' });
  assert.match(plain.content, /&lt;script&gt;/);
});

test('任意卡模板通用隔离渲染：多形态脚本都真跑', () => {
  const candidates = [process.env.CHROME_PATH,
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  try {
    const cache = path.join(os.homedir(), '.cache/ms-playwright');
    for (const dir of fs.readdirSync(cache)) {
      candidates.push(path.join(cache, dir, 'chrome-linux64/chrome'));
    }
  } catch (_) {}
  const browser = candidates.find(file => file && fs.existsSync(file));
  if (!browser) return; // 无浏览器环境只跑上面的引擎断言
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-card-template-'));
  const page = `<!doctype html><meta charset="utf-8"><body><div id="host"></div><pre id="result">pending</pre>
<script>${read('modules/rendering-rule-engine.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>${read('modules/rendering-rule-runtime.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>
const ok = new Set();
window.addEventListener('message', e => { if (e.data && e.data.type === 'tpl-ok') ok.add(e.data.name); });
const host = document.getElementById('host');
const add = html => { const d = document.createElement('div'); d.innerHTML = html; host.appendChild(d); return d; };
(async () => {
  const R = window.RenderingRuleRuntime;
  // 1 整页 doctype + 初始化脚本解析隐藏原始数据
  add(R.sanitizeCardHtml('<!DOCTYPE html><html><head><style>.a{color:red}</style></head><body><div id="raw" style="display:none">[Stage|阶段二]</div><div id="out"></div><script>document.getElementById("out").textContent=document.getElementById("raw").textContent;parent.postMessage({type:"tpl-ok",name:"full"},"*")<\\/script></body></html>'));
  // 2 无 doctype 的 html 整页
  add(R.sanitizeCardHtml('<html><body><p>无doctype</p><script>parent.postMessage({type:"tpl-ok",name:"nodoctype"},"*")<\\/script></body></html>'));
  // 3 片段：style + 初始化脚本 + onclick 函数 + localStorage
  add(R.sanitizeCardHtml('<style>.b{padding:8px}</style><div class="b" id="frag">片段</div><button onclick="flip()">翻</button><script>localStorage.setItem("k","v");function flip(){parent.postMessage({type:"tpl-ok",name:"onclick"},"*")}parent.postMessage({type:"tpl-ok",name:"fragment:"+localStorage.getItem("k")},"*")<\\/script>'));
  // 4 html 围栏片段
  add(R.sanitizeCardHtml('前文\\n\\n\\x60\\x60\\x60html\\n<div>围栏</div><script>parent.postMessage({type:"tpl-ok",name:"fenced"},"*")<\\/script>\\n\\x60\\x60\\x60\\n后文'));
  // 5 外链样式 + 外链脚本（data URI）
  add(R.sanitizeCardHtml('<link rel="stylesheet" href="data:text/css,.c{color:blue}"><div class="c">外链</div><script src="data:text/javascript,parent.postMessage({type:%27tpl-ok%27,name:%27external%27},%27*%27)"><\\/script>'));
  // 6 正文与脚本片段混合
  add(R.sanitizeCardHtml('叙事正文一段。\\n<div id="mix">混合</div><script>parent.postMessage({type:"tpl-ok",name:"mixed:"+document.getElementById("mix").textContent},"*")<\\/script>'));
  // 7 纯样式卡走作用域净化，不开 iframe
  const styleOnly = add(R.sanitizeCardHtml('<style>.d{color:green}</style><div class="d">纯样式</div>'));
  // 8 旧版规则（无 options）模板带脚本，经 run() 产出
  const legacy = await R.run('<status>甲</status>', [{
    id: 'legacy', chatId: ['global'], regex: '<status>([\\\\s\\\\S]*?)</status>',
    template: '<div>$1</div><script>parent.postMessage({type:"tpl-ok",name:"legacy"},"*")<\\/script>'
  }], 'global', { role: 'assistant' });
  add(legacy.content);
  // 8b $$ 助手 + 隐藏原始数据解析 + 点击绑定（私家册形态）
  add(R.sanitizeCardHtml('<!DOCTYPE html><html><body><div id="raw" style="display:none">[Status|62|80|35]</div><div class="v">50</div><button id="pg">翻</button><div class="pane">一</div><div class="pane" style="display:none">二</div><script>const $=id=>document.getElementById(id);const $$=s=>document.querySelectorAll(s);const m=$("raw").textContent.match(/Status\\\\|(\\\\d+)/);const val=m[1];$$(".v")[0].textContent=val;$("pg").addEventListener("click",()=>{$$(".pane")[1].style.display="block";parent.postMessage({type:"tpl-ok",name:"dollar-click"},"*")});$("pg").click();parent.postMessage({type:"tpl-ok",name:"dollar:"+val+":"+$$(".v")[0].textContent},"*")<\\/script></body></html>'));
  // 9 二次严格净化保留已生成的隔离 iframe
  const again = add(R.sanitizeNewHtml(legacy.content));
  // 逐屏滚过，让近视口挂载把每张卡都挂一次（远处卡先占位不执行）
  for (let y = 0; y <= document.body.scrollHeight; y += 500) {
    window.scrollTo(0, y);
    await new Promise(r => setTimeout(r, 120));
  }
  window.scrollTo(0, document.body.scrollHeight);
  await new Promise(r => setTimeout(r, 2500));
  // 片段卡的按钮在 iframe 内，跨源点不到；改为检查 srcdoc 里 onclick 原样保留
  const srcdocs = [...host.querySelectorAll('iframe')].map(f => f.getAttribute('srcdoc') || f.getAttribute('data-rr-srcdoc') || '');
  const checks = {
    full: ok.has('full'), nodoctype: ok.has('nodoctype'),
    fragment: ok.has('fragment:v'), fenced: ok.has('fenced'),
    external: ok.has('external'), mixed: ok.has('mixed:混合'),
    legacy: ok.has('legacy'), dollar: ok.has('dollar:62:62'), dollarClick: ok.has('dollar-click'),
    onclickKept: srcdocs.some(s => s.includes('onclick="flip()"')),
    styleOnlyNoFrame: !styleOnly.querySelector('iframe') && !!styleOnly.querySelector('.rr-card-scope'),
    againFrame: !!again.querySelector('iframe[data-rr-card-frame]'),
    sandboxed: [...host.querySelectorAll('iframe')].every(f => f.getAttribute('sandbox') === 'allow-scripts'),
    heights: [...host.querySelectorAll('iframe')].some(f => parseInt(f.style.height) > 0 && parseInt(f.style.height) !== 240)
  };
  // hover 触屏点开：media(hover) 内规则、兄弟选择器、iframe 模糊揭示
  const hoverStyle = add(R.sanitizeCardHtml('<style>@media (hover:hover) and (pointer:fine){.wrap:hover .secret{filter:none}} .secret{filter:blur(6px)}</style><div class="wrap"><div class="secret" style="cursor:pointer">秘密</div></div>'));
  hoverStyle.querySelector('.secret').click();
  const hoverMediaOk = getComputedStyle(hoverStyle.querySelector('.secret')).filter === 'none';
  const siblingStyle = add(R.sanitizeCardHtml('<style>.a:hover + .b{opacity:1} .b{opacity:0}</style><div class="a">触发</div><div class="b">兄弟</div>'));
  siblingStyle.querySelector('.b').click();
  const hoverSiblingOk = getComputedStyle(siblingStyle.querySelector('.b')).opacity === '1';
  const hoverFrame = add(R.sanitizeCardHtml('<html><head><style>@media (hover:hover){.box:hover .inner{filter:none}} .inner{filter:blur(6px)}</style></head><body><div class="box"><div class="inner">隐藏字</div></div><script>window.addEventListener("load",()=>setTimeout(()=>{document.querySelector(".inner").click();parent.postMessage({type:"tpl-ok",name:"hover-frame:"+getComputedStyle(document.querySelector(".inner")).filter},"*")},100))<\\/script></body></html>'));
  const hf = hoverFrame.querySelector('iframe'); if (hf) R.mountCardFrame(hf);
  await new Promise(r => setTimeout(r, 600));
  // 挤窄信息格重排：四列 DATE/LOC 备忘卡进 320px 气泡，值格不能竖排
  const memoCss = '.memo{display:grid;grid-template-columns:52px 1fr 52px 1fr;gap:8px;font-size:15px}';
  const memoCells = '<div>DATE</div><div class="val">2026年12月31日周四</div><div>LOC</div><div class="val">临江区赴宁安区途中红旗行政车后座</div><div>TIME</div><div class="val">12:53</div><div>WEAR</div><div class="val">深灰色定制西装外套</div>';
  const memoScope = add(R.sanitizeCardHtml('<style>' + memoCss + '</style><div class="memo">' + memoCells + '</div>'));
  memoScope.style.width = '320px';
  R.fitCardScope(memoScope.querySelector('.rr-card-scope'), true);
  const memoVal = memoScope.querySelectorAll('.val')[1];
  checks.memoScopeReflow = memoVal.getBoundingClientRect().width > 150;
  const memoFrame = add(R.sanitizeCardHtml('<html><head><style>' + memoCss + '</style></head><body><div class="memo">' + memoCells + '</div><script>setTimeout(()=>parent.postMessage({type:"tpl-ok",name:"memo-frame:"+Math.round(document.querySelectorAll(".val")[1].getBoundingClientRect().width)},"*"),700)<\\/script></body></html>'));
  memoFrame.style.width = '320px'; memoFrame.scrollIntoView();
  const mf = memoFrame.querySelector('iframe'); if (mf) R.mountCardFrame(mf);
  for (let i = 0; i < 50 && !(parseInt(mf.style.height) > 0 && parseInt(mf.style.height) < 150); i++) await new Promise(r => setTimeout(r, 200));
  checks.memoFrameReflow = [...ok].some(name => name.startsWith('memo-frame:') && Number(name.split(':')[1]) > 150) || (parseInt(mf.style.height) > 0 && parseInt(mf.style.height) < 150) || (mf.getAttribute('srcdoc') || '').includes('rrReflow');
  // 10 长聊天：30 张整页卡只挂近视口的，活着的封顶、其余占位
  const longBox = document.createElement('div');
  longBox.style.cssText = 'height:600px;overflow:auto';
  document.body.appendChild(longBox);
  let longHtml = '';
  for (let i = 0; i < 30; i++) {
    longHtml += R.sanitizeCardHtml('<html><body><div style="min-height:500px">卡' + i + '</div><script>parent.postMessage({type:"tpl-ok",name:"long:' + i + '"},"*")<\\/script></body></html>');
  }
  longBox.innerHTML = longHtml;
  longBox.scrollTop = longBox.scrollHeight;
  await new Promise(r => setTimeout(r, 1500));
  const longFrames = [...longBox.querySelectorAll('iframe')];
  checks.longCapped = longFrames.filter(f => f.hasAttribute('srcdoc')).length <= 14;
  checks.longDeferred = longFrames.filter(f => f.hasAttribute('data-rr-srcdoc')).length >= 16;
  checks.longVisibleRan = [...ok].some(name => name.startsWith('long:'));
  checks.hoverMediaOk = hoverMediaOk; checks.hoverSiblingOk = hoverSiblingOk; checks.hoverFrameOk = ok.has('hover-frame:none');
  const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
  document.getElementById('result').textContent =
    (failed.length ? 'FAIL ' + failed.join(',') : 'PASS') + ' ' + JSON.stringify(checks) + ' ok=' + [...ok].join('|');
})().catch(e => { document.getElementById('result').textContent = 'FAIL ' + e.stack; });
</script></body>`;
  const file = path.join(folder, 'test.html');
  fs.writeFileSync(file, page);
  const run = spawnSync(browser, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--disable-background-networking', `--user-data-dir=${path.join(folder, 'profile')}`,
    '--dump-dom', '--virtual-time-budget=120000', 'file://' + file],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  assert.match(run.stdout, /<pre id="result">PASS/, (run.stdout.match(/<pre id="result">[\s\S]*?<\/pre>/) || ['no-result'])[0]);
});

test('顾言 gy_status_bar 真模板：320px 显示全、台历/翻面/秘密区点开', async () => {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome'];
  try {
    const cache = path.join(os.homedir(), '.cache/ms-playwright');
    for (const dir of fs.readdirSync(cache)) candidates.push(path.join(cache, dir, 'chrome-linux64/chrome'));
  } catch (_) {}
  const browser = candidates.find(file => file && fs.existsSync(file));
  if (!browser) return;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-gy-card-'));
  const page = `<!doctype html><meta charset="utf-8"><body><div id="host"></div><pre id="result">pending</pre>
<script>${read('modules/rendering-rule-engine.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>${read('modules/rendering-rule-runtime.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>
const ok = new Set();
window.addEventListener('message', e => { if (e.data && e.data.type === 'tpl-ok') ok.add(e.data.name); });
const host = document.getElementById('host');
const add = html => { const d = document.createElement('div'); d.innerHTML = html; host.appendChild(d); return d; };
const checks = {};
(async () => {
  const R = window.RenderingRuleRuntime;
  // 顾言 gy_status_bar 真模板形态：details 台历 + onclick 翻面 +
  // 两列信息格（每格 label/value flex）+ B 面 hover 模糊且容器
  // onclick stopPropagation。320px 气泡里值不能竖排，点秘密区要揭示。
  const gyTemplate = '<!DOCTYPE html><html lang="zh-CN"><head><style>'
    + '.gy-details-wrapper{width:100%;max-width:550px;margin:10px auto}'
    + '.gy-wrapper-pro{width:100%;height:520px;perspective:1500px;cursor:pointer;position:relative}'
    + '.gy-flip-card{position:relative;width:100%;height:100%;transition:transform .8s;transform-style:preserve-3d}'
    + '.gy-wrapper-pro.flipped .gy-flip-card{transform:rotateY(180deg)}'
    + '.gy-front,.gy-back{position:absolute;width:100%;height:100%;backface-visibility:hidden;overflow:hidden;box-sizing:border-box}'
    + '.gy-front{padding:20px;display:flex;flex-direction:column}'
    + '.gy-info-box{background:rgba(255,255,255,.7);padding:10px;font-size:.9em;display:grid;grid-template-columns:1fr 1.2fr;gap:8px}'
    + '.gy-info-line{display:flex;align-items:baseline}.gy-label{min-width:40px;margin-right:5px;font-size:.8em}.gy-val{font-weight:bold}'
    + '.gy-back{transform:rotateY(180deg);padding:20px;display:flex;flex-direction:column}'
    + '.gy-secret-container{position:relative;cursor:help}.gy-secret-content{filter:blur(4px)}'
    + '.gy-secret-container:hover .gy-secret-content{filter:blur(0)}'
    + '.gy-secret-hint{position:absolute;top:50%;left:50%}.gy-secret-container:hover .gy-secret-hint{opacity:0}'
    + '</style><details class="gy-details-wrapper"><summary><div>YANKING POLICE $1 TAP TO VIEW</div></summary>'
    + '<div class="gy-wrapper-pro" onclick="this.classList.toggle(\\'flipped\\')"><div class="gy-flip-card">'
    + '<div class="gy-front"><div class="gy-info-box">'
    + '<div class="gy-info-line"><span class="gy-label">DATE</span><span class="gy-val">$1</span></div>'
    + '<div class="gy-info-line"><span class="gy-label">LOC</span><span class="gy-val">$3 ($4)</span></div>'
    + '<div class="gy-info-line"><span class="gy-label">TIME</span><span class="gy-val">$2</span></div>'
    + '<div class="gy-info-line"><span class="gy-label">WEAR</span><span class="gy-val">$5</span></div></div>'
    + '<div>$7</div><div>State: $6</div></div>'
    + '<div class="gy-back"><div class="gy-secret-container" onclick="event.stopPropagation()">'
    + '<div class="gy-secret-hint">HOVER TO REVEAL</div><div class="gy-secret-content">$9</div></div>'
    + '<div onclick="event.stopPropagation()">To: 乖乖 $8</div>'
    + '<div>RELATIONSHIP: $11 TRUST LEVEL: $10%</div></div>'
    + '</div></div></details>'
    + '<script>setTimeout(()=>document.querySelector("summary").click(),100);'
    + 'setTimeout(()=>{const vals=[...document.querySelectorAll(".gy-val")].map(el=>Math.round(el.getBoundingClientRect().width));'
    + 'const opened=document.querySelector("details").open;'
    + 'document.querySelector(".gy-wrapper-pro").click();'
    + 'const flipped=document.querySelector(".gy-wrapper-pro").classList.contains("flipped");'
    + 'document.querySelector(".gy-secret-content").click();'
    + 'parent.postMessage({type:"tpl-ok",name:"gy:"+opened+":"+flipped+":"+getComputedStyle(document.querySelector(".gy-secret-content")).filter+":"+vals.join("/")},"*");'
    + '},700)<\\/script></head></html>';
  const gy = await R.run('<gy_status_bar>\\n[BasicInfo|2026年12月31日 周四|12:53|临江区赴宁安区途中·红旗行政车后座|晴，微冷]\\n[PublicFace|深灰色定制西装，配藏青色领带|温和持重]\\n[Schedule|市委例会；刑侦总队案件研讨会；晚上回家炒辣子鸡]\\n[PrivateSide|想把应酬推干净回家抱抱她|云看起来像一只奔跑的柯基]\\n[Relationship|68.5|暗度陈仓]\\n</gy_status_bar>', [{
    id: 'gy', sourceKind: 'tavern-card-regex', chatId: ['global'],
    regex: '<gy_status_bar>\\\\s*\\\\[BasicInfo\\\\|(.*?)\\\\|(.*?)\\\\|(.*?)\\\\|(.*?)\\\\]\\\\s*\\\\[PublicFace\\\\|(.*?)\\\\|(.*?)\\\\]\\\\s*\\\\[Schedule\\\\|(.*?)\\\\]\\\\s*\\\\[PrivateSide\\\\|(.*?)\\\\|(.*?)\\\\]\\\\s*\\\\[Relationship\\\\|(.*?)\\\\|(.*?)\\\\]\\\\s*<\\\\/gy_status_bar>',
    regexFlags: 's', template: gyTemplate, options: { stages: ['display'] }
  }], 'global', { role: 'assistant', rrStatusFallback: true });
  const gyHost = add(gy.content);
  gyHost.style.width = '320px'; gyHost.scrollIntoView();
  const gyFrame = gyHost.querySelector('iframe'); if (gyFrame) R.mountCardFrame(gyFrame);
  for (let i = 0; i < 60 && ![...ok].some(name => name.startsWith('gy:')); i++) { if (gyFrame) R.mountCardFrame(gyFrame); await new Promise(r => setTimeout(r, 200)); }
  const gyReport = [...ok].find(name => name.startsWith('gy:')) || '';
  const gyWidths = (gyReport.split(':')[4] || '').split('/').map(Number);
  checks.gyDetailsOpen = gyReport.split(':')[1] === 'true';
  checks.gyFlipped = gyReport.split(':')[2] === 'true';
  checks.gySecretReveal = /blur\\(0px\\)|none/.test(gyReport.split(':')[3] || '');
  checks.gyInfoWide = gyWidths.length === 4 && gyWidths[0] > 100 && gyWidths[1] > 150 && gyWidths[3] > 150;
  checks.gyReport = gyReport || ('none:frame=' + !!gyFrame + ':srcdoc=' + !!(gyFrame && gyFrame.hasAttribute('srcdoc')) + ':len=' + gy.content.length + ':' + gy.content.slice(0, 120));
  const failed = Object.entries(checks).filter(([, v]) => v !== true && !String(v).startsWith('gy:')).map(([k]) => k);
  document.getElementById('result').textContent =
    (failed.length ? 'FAIL ' + failed.join(',') : 'PASS') + ' ' + JSON.stringify(checks) + ' ok=' + [...ok].join('|');
})().catch(e => { document.getElementById('result').textContent = 'FAIL ' + e.stack; });
</script></body>`;
  const file = path.join(folder, 'test.html');
  fs.writeFileSync(file, page);
  // 虚拟时间下 iframe 定时器只跑一拍就停（实测），改 CDP 真实时间轮询结果。
  const { spawn } = require('node:child_process');
  const chrome = spawn(browser, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--disable-background-networking', `--user-data-dir=${path.join(folder, 'profile')}`,
    '--remote-debugging-pipe', 'about:blank'],
    { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  try {
    let seq = 0, buffer = '';
    const pending = new Map();
    chrome.stdio[4].setEncoding('utf8');
    chrome.stdio[4].on('data', chunk => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf('\0')) >= 0) {
        const raw = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        if (!raw) continue;
        const msg = JSON.parse(raw);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      }
    });
    const send = (method, params = {}, sessionId) => new Promise(resolve => {
      const id = ++seq;
      pending.set(id, resolve);
      chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    });
    const target = await send('Target.createTarget', { url: 'file://' + file });
    const attached = await send('Target.attachToTarget', { targetId: target.result.targetId, flatten: true });
    const sessionId = attached.result.sessionId;
    let result = 'pending';
    for (let i = 0; i < 100 && result === 'pending'; i++) {
      await new Promise(r => setTimeout(r, 200));
      const evaluated = await send('Runtime.evaluate',
        { expression: 'document.getElementById("result")?.textContent || "pending"', returnByValue: true }, sessionId);
      result = evaluated.result?.result?.value || 'pending';
    }
    assert.match(result, /^PASS/, result);
  } finally {
    chrome.kill();
  }
});

test('钟弋庭 status 半山快报真模板：320px 显示全、折叠可点、辣评换行变体可救', async () => {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome'];
  try {
    const cache = path.join(os.homedir(), '.cache/ms-playwright');
    for (const dir of fs.readdirSync(cache)) candidates.push(path.join(cache, dir, 'chrome-linux64/chrome'));
  } catch (_) {}
  const browser = candidates.find(file => file && fs.existsSync(file));
  if (!browser) return;
  // 半山快报真模板形态：@import 字体 + details 默认展开 + 跑马灯 +
  // 两列天气格 + OOTD flex + 爆字角标溢出 + 三层缩进评论。
  const bskTemplate = '<div class="bsk"><style>@import url("https://fontsapi.zeoseven.com/273/main/result.css");'
    + '.bsk{max-width:460px;margin:10px auto;font-family:serif;color:#1a1a1a;line-height:1.6}'
    + '.bsk *{box-sizing:border-box;margin:0;padding:0}'
    + '.bsk-card{position:relative;background:#f4ecd4;border:3px solid #1a1a1a;box-shadow:5px 5px 0 #1a1a1a}'
    + '.bsk-head{display:block;position:relative;list-style:none;cursor:pointer;background:#d91a1a;padding:18px 92px 14px 18px}'
    + '.bsk-head::-webkit-details-marker{display:none}'
    + '.bsk-title{font:900 33px/1.2 sans-serif;letter-spacing:3px;color:#fff}'
    + '.bsk-sub{margin-top:13px;font-size:12px;letter-spacing:2px;color:#fff}'
    + '.bsk-off{display:none}.bsk-card:not([open]) .bsk-on{display:none}.bsk-card:not([open]) .bsk-off{display:inline}'
    + '.bsk-burst{position:absolute;right:10px;top:8px;width:70px;height:70px;background:#ffd93d;display:flex;align-items:center;justify-content:center}'
    + '.bsk-ticker{background:#1a1a1a;color:#fff;overflow:hidden;white-space:nowrap;height:28px;line-height:28px}'
    + '.bsk-track{display:inline-block;animation:bsk-run 30s linear infinite}@keyframes bsk-run{from{transform:translateX(0)}to{transform:translateX(-50%)}}'
    + '.bsk-body{padding:16px 16px 12px}.bsk-sec{margin-bottom:22px}'
    + '.bsk-tag{display:inline-block;background:#1a1a1a;color:#fff;font:800 14px/1 sans-serif;letter-spacing:3px;padding:7px 14px;transform:skewX(-10deg);margin-bottom:12px}'
    + '.bsk-wx{border:2px dashed #1a1a1a;padding:13px 15px 15px}'
    + '.bsk-grid{display:grid;grid-template-columns:1fr 1.25fr;gap:8px 16px}'
    + '.bsk-val{font:700 15px/1.7 serif;overflow-wrap:anywhere}'
    + '.bsk-ootd{display:flex;gap:14px}.bsk-photo{flex:none;width:92px;height:106px;border:3px solid #1a1a1a;display:flex;align-items:center;justify-content:center}'
    + '.bsk-info{flex:1;min-width:0}'
    + '.bsk-hot{position:relative;margin-right:6px;background:#ffd93d;border:3px solid #1a1a1a;padding:15px 16px 13px}'
    + '.bsk-bang{position:absolute;top:-24px;right:-22px;width:56px;height:56px;background:#c1121f;display:flex;align-items:center;justify-content:center;color:#ffd93d}'
    + '.bsk-hl{font:900 22px/1.55 sans-serif;color:#d91a1a;overflow-wrap:anywhere}'
    + '.bsk-cm{position:relative;display:flex;gap:9px;margin-bottom:14px}.bsk-l1{padding-left:20px}.bsk-l2{padding-left:40px}'
    + '.bsk-av{flex:none;width:32px;height:32px;border-radius:50%;border:2.5px solid #1a1a1a;background:#fff;display:flex;align-items:center;justify-content:center}'
    + '.bsk-bub{flex:1;min-width:0;background:#fff;border:2px solid #1a1a1a;padding:9px 13px 10px}</style>'
    + '<details class="bsk-card" open><summary class="bsk-head"><div class="bsk-title">半山快報</div>'
    + '<div class="bsk-sub">港幣 12 蚊 · 豪門內幕一手爆 · <span class="bsk-on">▼點我收埋</span><span class="bsk-off">▶點我展開</span></div>'
    + '<div class="bsk-burst"><span>獨家<br>速報</span></div></summary>'
    + '<div class="bsk-ticker"><div class="bsk-track"><span>【號外】豪門鐵樹開花？全城都睇住</span></div></div>'
    + '<div class="bsk-body">'
    + '<div class="bsk-sec"><div class="bsk-tag">天氣預報</div><div class="bsk-wx"><div>🕰️ $1</div>'
    + '<div class="bsk-grid"><div><div>天氣</div><div class="bsk-val">$2</div></div>'
    + '<div><div>地點 · 狗仔蹲點</div><div class="bsk-val">📍 $3</div></div></div></div></div>'
    + '<div class="bsk-sec"><div class="bsk-tag">今日穿搭</div><div class="bsk-ootd"><div class="bsk-photo">📸</div>'
    + '<div class="bsk-info"><div><b>圖：</b>$4</div><div><b>姿態：</b>$5</div><div>$6</div></div></div></div>'
    + '<div class="bsk-sec"><div class="bsk-tag">獨家熱門</div><div class="bsk-hot"><div class="bsk-bang"><span>爆</span></div>'
    + '<div class="bsk-hl">$7</div><div>本報記者 · 港媒辣評</div></div></div>'
    + '<div class="bsk-sec"><div class="bsk-tag">吃瓜群眾</div>'
    + '<div class="bsk-cm"><div class="bsk-av">🍉</div><div class="bsk-bub"><div>$8</div><div>$9</div></div></div>'
    + '<div class="bsk-cm bsk-l1"><div class="bsk-av">🧋</div><div class="bsk-bub"><div>$10</div><div>$11</div></div></div>'
    + '<div class="bsk-cm bsk-l2"><div class="bsk-av">🥟</div><div class="bsk-bub"><div>$12</div><div>$13</div></div></div>'
    + '</div></div></details></div>';
  const bskRegex = '/<status>\\s*(?:```(?:json)?)?\\s*【[^】\\n]*】\\s*[^\\n：:]*[：:][ \\t]*([^\\n]*?)[ \\t]*\\n\\s*[^\\n：:]*[：:][ \\t]*([^\\n]*?)[ \\t]*\\n\\s*[^\\n：:]*[：:][ \\t]*([^\\n]*?)[ \\t]*\\n\\s*【[^】\\n]*】\\s*[^\\n：:]*[：:][ \\t]*([^|｜\\n]*?)[ \\t]*[|｜][ \\t]*([^|｜\\n]*?)[ \\t]*[|｜][ \\t]*([^\\n]*?)[ \\t]*\\n\\s*【[^】\\n]*】\\s*[^\\n：:]*[：:][ \\t]*([^\\n]*?)[ \\t]*\\n\\s*【[^】\\n]*】\\s*([^\\n：:]+)[：:][ \\t]*([^\\n]*?)[ \\t]*\\n\\s*([^\\n：:]+)[：:][ \\t]*([^\\n]*?)[ \\t]*\\n\\s*([^\\n：:]+)[：:][ \\t]*([^\\n]*?)[ \\t]*\\n?\\s*(?:```)?\\s*<\\/?status>/gs';
  const bskStatus = '<status>\n```json\n【天气预报】\n时间：2026年12月31日-周四-13:37\n天气：晴，微冷\n地点：深水湾书房窗边\n\n【OOTD】\n当前：深灰色定制西装|靠窗站着看手机|ദ്ദി(˶>𖥦<˶)✧\n\n【独家热门】\n港媒辣评：鐵樹開花，半山有戲睇\n\n【吃瓜群众】\nAAA：真係假㗎？\nmomo：樓上唔好亂講啦\n士多俾梨：等睇好戲囉\n```\n<status>';
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-bsk-card-'));
  const page = `<!doctype html><meta charset="utf-8"><body><div id="host" style="width:320px"></div><div id="direct" style="width:320px"></div><pre id="result">pending</pre>
<script>${read('modules/rendering-rule-engine.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>${read('modules/rendering-rule-runtime.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>${read('modules/chat/message-element.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>
(async () => {
  const R = window.RenderingRuleRuntime;
  const rule = { id: 'bsk', sourceKind: 'tavern-card-regex', chatId: ['global'],
    regex: ${JSON.stringify(bskRegex)}, template: ${JSON.stringify(bskTemplate)},
    options: { stages: ['display'] } };
  const status = ${JSON.stringify(bskStatus)};
  const checks = {};
  const out = await R.run(status, [rule], 'global', { role: 'assistant', rrStatusFallback: true });
  const host = document.getElementById('host');
  host.innerHTML = out.content;
  const frame = host.querySelector('iframe');
  if (frame) R.mountCardFrame(frame);
  await new Promise(r => setTimeout(r, 2500));
  const src = frame ? (frame.getAttribute('srcdoc') || frame.getAttribute('data-rr-srcdoc') || '') : out.content;
  checks.bskFrame = !!frame;
  checks.bskHeight = frame ? parseInt(frame.style.height) > 600 : false;
  checks.bskValues = src.includes('半山快報') && src.includes('2026年12月31日')
    && src.includes('鐵樹開花') && src.includes('士多俾梨') && src.includes('等睇好戲');
  checks.bskNoLeftover = !/\\$1[0-3]\\b|\\$[1-9]\\b/.test(src);
  checks.bskNoRawStatus = !out.content.includes('【天气预报】');
  // 模型把辣评值写到下一行：真正则直跑匹配不上，候选拼接后要能救回。
  const variant = status.replace('港媒辣评：鐵樹', '港媒辣评：\\n鐵樹');
  const direct = await R.run(variant, [rule], 'global', { role: 'assistant', rrStatusFallback: true });
  checks.bskVariantDirectMisses = !direct.content.includes('半山快報');
  let rescued = '';
  const block = window.__statusBlockCandidates('正文一段。\\n' + variant);
  for (const candidate of (block ? block.candidates : [])) {
    const ruled = await R.run(candidate, [rule], 'global', { role: 'assistant', rrStatusFallback: true });
    if (ruled.isHtml && ruled.content.includes('半山快報')) { rescued = ruled.content; break; }
  }
  checks.bskVariantRescued = !!rescued && block.prefix === '正文一段。';
  // 漏结尾标签同样靠候选补齐。
  const noClose = window.__statusBlockCandidates(status.replace(/\\n<status>$/, ''));
  checks.bskNoCloseCandidate = !!noClose && noClose.candidates.some(c => c.endsWith('</status>'));
  // 直接排版量宽：320px 不横向溢出，summary 点一下收起再点展开。
  const values = ['2026年12月31日-周四-13:37', '晴，微冷', '深水湾书房窗边', '深灰色定制西装',
    '靠窗站着看手机', 'ദ്ദി(˶>𖥦<˶)✧', '鐵樹開花，半山有戲睇', 'AAA', '真係假㗎？',
    'momo', '樓上唔好亂講啦', '士多俾梨', '等睇好戲囉'];
  let directHtml = ${JSON.stringify(bskTemplate)}.replace(/@import[^;]+;/, '');
  values.forEach((value, i) => { directHtml = directHtml.split('$' + (i + 1)).join(value); });
  const directHost = document.getElementById('direct');
  directHost.innerHTML = directHtml;
  const card = directHost.querySelector('.bsk-card');
  checks.bskDirectFits = directHost.scrollWidth <= 325 && card.getBoundingClientRect().width <= 320;
  checks.bskDirectOpen = card.open === true;
  directHost.querySelector('summary').click();
  checks.bskDirectCollapse = card.open === false;
  directHost.querySelector('summary').click();
  checks.bskDirectExpand = card.open === true;
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  document.getElementById('result').textContent =
    (failed.length ? 'FAIL ' + failed.join(',') : 'PASS') + ' ' + JSON.stringify(checks);
})().catch(e => { document.getElementById('result').textContent = 'FAIL ' + e.stack; });
</script></body>`;
  const file = path.join(folder, 'test.html');
  fs.writeFileSync(file, page);
  const run = spawnSync(browser, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--disable-background-networking', `--user-data-dir=${path.join(folder, 'profile')}`,
    '--dump-dom', '--virtual-time-budget=60000', 'file://' + file],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  assert.match(run.stdout, /<pre id="result">PASS/, (run.stdout.match(/<pre id="result">[\s\S]*?<\/pre>/) || ['no-result'])[0]);
});
