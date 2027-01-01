const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const SAMPLE = `他把伞往你那边倾了倾，肩头湿了一小片，却只说雨不大。

<tan_status>
日期：2027年1月1日 星期五
时间：09:48
表面：路上滑，慢点走，不用赶。
内心：她刚才笑起来的样子，比这场雨更难应付，礼貌先顶着。
日记：早上出门我闻到他袖口有咖啡味，【他走得太快|他其实一直在等她】，鞋底踩过水洼没溅起来。吃饭时他把香菜【随手挑走|记得她不吃】，散步回来我趴在门口，听见他小声说【今天还行|今天很好】。
锐评：这小子嘴上说慢点，心里已经把婚礼流程排到第三项了。
建议：那你走慢一点陪我呀。
建议：伞再往我这边一点，你肩膀都湿了。
建议：等雨停了去吃热乎的，你请客。
好感：+2
缘由：他记得你不吃香菜，还把伞偏向你这边。
阳具状态：平静
吐槽：表面稳如老狗，耳朵红得能当信号灯。
幻想：雨停后牵着她的手慢慢走回家
幻想：她靠在沙发边睡着，他给她盖毯子
幻想：周末一起去听爵士，她枕着他的肩
风声：谈律师雨天送伞|同事甲：他今天居然提前下班|同事乙：伞还偏着呢|同事丙：傅贵都看出来了
风声：律所茶水间新传闻|同事：他买了两杯热可可|同事：其中一杯明显不是他的口味
歌曲：Fly Me to the Moon
歌手：Frank Sinatra
推荐理由：雨天配老爵士，像他那点藏不住的浪漫。
乐评：老歌不吵，正适合把心跳藏进节拍里。
X：@tan_law|雨天适合把节奏放慢。
X：@jazz_corner|今晚有小型爵士现场，留了靠窗的位置。
X：@tan_law|傅贵的新牵引绳到了，蓝灰色很衬它。
淘宝：自用|黑胶唱片收纳盒|129|给爵士唱片安个家
淘宝：傅贵|蓝灰色牵引绳|89|和它的毛色很配
淘宝：给你|粉色羊毛围巾|199|怕你下次又只穿裙子出门
</tan_status>`;

const TAN_REGEX = String.raw`/<tan_status>(?:(?:(?!<tan_status>)[\s\S])*?<\/tan_status>|(?:[ \t]*(?:(?:日期|时间|表面|内心|日记|锐评|建议|好感|好感度|好感阶段|缘由|阳具状态|吐槽|幻想|风声|歌曲|歌手|推荐理由|乐评|X|淘宝)[ \t]*[:：][^\r\n<]*)?\r?\n)*[ \t]*(?:(?:日期|时间|表面|内心|日记|锐评|建议|好感|好感度|好感阶段|缘由|阳具状态|吐槽|幻想|风声|歌曲|歌手|推荐理由|乐评|X|淘宝)[ \t]*[:：][^\r\n<]*|(?:日|日期|时|时间|表|表面|内|内心|日记|锐|锐评|建|建议|好|好感|好感度|好感阶|好感阶段|缘|缘由|阳|阳具|阳具状|阳具状态|吐|吐槽|幻|幻想|风|风声|歌|歌曲|歌手|推|推荐|推荐理|推荐理由|乐|乐评|X|淘|淘宝)[ \t]*)?(?:<|<\/|<\/t|<\/ta|<\/tan|<\/tan_|<\/tan_s|<\/tan_st|<\/tan_sta|<\/tan_stat|<\/tan_statu|<\/tan_status)?\r?(?=$)|(?:[ \t]*\r?\n[ \t]*(?:日期|时间|表面|内心|日记|锐评|建议|好感|好感度|好感阶段|缘由|阳具状态|吐槽|幻想|风声|歌曲|歌手|推荐理由|乐评|X|淘宝)[ \t]*[:：][^\r\n<]*)*)/i`;

test('谈天序 tan_status 手记：占位回填成卡、流式不露残字、320px 不溢出', () => {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome'];
  try {
    const cache = path.join(os.homedir(), '.cache/ms-playwright');
    for (const dir of fs.readdirSync(cache)) candidates.push(path.join(cache, dir, 'chrome-linux64/chrome'));
  } catch (_) {}
  const browser = candidates.find(file => file && fs.existsSync(file));
  if (!browser) return;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-notebook-'));
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<div id="host" style="width:320px"></div><div id="stream" style="width:320px"></div>
<pre id="result">pending</pre>
<script>window.escapeHTML = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));</script>
<script>${read('modules/rendering-rule-engine.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>${read('modules/chat/message-element.js').replace(/<\/script/gi, '<\\/script')}</script>
<script>
const sample = ${JSON.stringify(SAMPLE)};
const checks = {};
try {
  // 卡正则本身能匹配，但只产出标题占位、整块数据被吃掉——这就是失败根源。
  const ruled = window.RenderingRuleEngine.run(sample, [{
    id: 'tan', sourceKind: 'tavern-card-regex', chatId: ['global'],
    regex: ${JSON.stringify(TAN_REGEX)},
    template: '<span class="swan-notebook-slot">🦢 小天鹅日记</span>',
    options: { stages: ['display'] }
  }], 'global', { role: 'assistant' });
  checks.ruleOnlySlot = ruled.content.includes('swan-notebook-slot') && !ruled.content.includes('傅贵日记');
  const filled = window.__fillNotebookSlot(ruled.content, sample);
  const host = document.getElementById('host');
  host.innerHTML = filled;
  const card = host.querySelector('.rr-notebook-card');
  const text = host.textContent;
  checks.card = !!card && text.includes('🦢 小天鹅日记') && text.includes('他把伞往你那边倾了倾');
  checks.groups = ['傅贵日记', '锐评', '建议', '认真喜欢', '幻想', '律所风声', '今日歌曲', '模拟购物车（未下单）']
    .every(label => text.includes(label));
  checks.repeated = (text.match(/那你走慢一点|伞再往我这边|等雨停了去吃/g) || []).length === 3
    && (text.match(/@tan_law/g) || []).length === 2
    && text.includes('粉色羊毛围巾') && text.includes('¥199');
  checks.diaryStrike = !!host.querySelector('s') && text.includes('他其实一直在等她')
    && !text.includes('【他走得太快|');
  checks.noRaw = !filled.includes('<tan_status>') && !text.includes('tan_status');
  checks.fits = host.scrollWidth <= 325 && card.getBoundingClientRect().width <= 320;
  card.querySelector('summary').click();
  checks.collapse = card.open === false;
  card.querySelector('summary').click();
  checks.expand = card.open === true;
  // 无规则时直接渲染同样成卡；同类 *_status 也认。
  checks.direct = (window.__renderNotebookStatus(sample, v => window.escapeHTML(v)) || '').includes('rr-notebook-card');
  checks.genericTag = !!window.__parseNotebookStatus(sample.replace(/tan_status/g, 'someone_status'));
  // 流式未闭合：半截字段名不露、已写完的字段成卡并标记录中。
  const partial = sample.slice(0, sample.indexOf('阳具状态')) + '阳具状';
  const streamHtml = window.__renderNotebookStatus(partial, v => window.escapeHTML(v)) || '';
  const stream = document.getElementById('stream');
  stream.innerHTML = streamHtml;
  checks.streaming = streamHtml.includes('rr-notebook-card') && streamHtml.includes('记录中')
    && !stream.textContent.includes('阳具状') && !streamHtml.includes('<tan_status>');
  // 普通聊天不误伤。
  checks.plainSafe = window.__parseNotebookStatus('普通聊天，日期：明天见。') === null;
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  document.getElementById('result').textContent =
    (failed.length ? 'FAIL ' + failed.join(',') : 'PASS') + ' ' + JSON.stringify(checks);
} catch (e) {
  document.getElementById('result').textContent = 'FAIL ' + e.stack;
}
</script></body>`;
  const file = path.join(folder, 'test.html');
  fs.writeFileSync(file, page);
  const run = spawnSync(browser, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--disable-background-networking', `--user-data-dir=${path.join(folder, 'profile')}`,
    '--dump-dom', '--virtual-time-budget=30000', 'file://' + file],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  assert.match(run.stdout, /<pre id="result">PASS/, (run.stdout.match(/<pre id="result">[\s\S]*?<\/pre>/) || ['no-result'])[0]);
});
