const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

async function exerciseFileExchange() {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const until = async (description, predicate) => {
    for (let i = 0; i < 160; i++) {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('等待超时：' + description);
  };
  const byId = id => document.getElementById(id);
  const attach = (...files) => {
    const transfer = new DataTransfer();
    files.forEach(file => transfer.items.add(file));
    byId('chat-file-picker').files = transfer.files;
    byId('chat-file-picker').dispatchEvent(new Event('change', { bubbles: true }));
  };
  const bytes = file => Uint8Array.from(atob(file.data), char => char.charCodeAt(0));
  const fileByName = (chat, name) => chat.history.find(msg => msg.attachment?.name === name)?.attachment;

  await until('网页初始化', () => window.__appInitCompleted);
  const chat = {
    id: 'file-test', name: '小岚', originalName: '小岚', isGroup: false,
    history: [], longTermMemory: [], relationship: { status: 'friend' },
    status: { text: '在线' }, settings: { aiPersona: '小岚', myPersona: '小安', maxMemory: 20, enableTts: false }
  };
  window.applyDefaultChatSettings?.(chat);
  state.chats[chat.id] = chat;
  await db.chats.put(chat);
  await window.openChat(chat.id);
  assert(byId('send-file-btn').hidden, '新聊天默认隐藏文件按钮');
  assert(!window.ChatFiles.prompt(chat), '开关默认无文件提示词');

  async function switchFiles(value) {
    byId('chat-settings-btn').click();
    await until('聊天设置打开', () => byId('chat-settings-screen').classList.contains('active'));
    byId('enable-chat-files-toggle').checked = value;
    byId('save-chat-settings-btn').click();
    await until('开关保存', async () => (await db.chats.get(chat.id))?.settings.enableChatFiles === value);
    await until('工具栏更新', () => byId('send-file-btn').hidden === !value);
  }

  await switchFiles(true);
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const documentXml = '<w:document xmlns:w="' + word + '"><w:body>'
    + '<w:p><w:r><w:t>报名表</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>姓</w:t></w:r><w:r><w:t>名：</w:t></w:r></w:p></w:tc>'
    + '<w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>';
  const source = await ChatFileFormats.createDocx('报名表');
  const zip = await JSZip.loadAsync(await source.arrayBuffer());
  zip.file('word/document.xml', documentXml);
  const docx = await zip.generateAsync({ type: 'blob' });
  const book = new JSZip();
  book.file('xl/workbook.xml', '<workbook xmlns:r="urn:r"><sheets><sheet name="报名" r:id="rId1"/></sheets></workbook>');
  book.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
  book.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>入场时间</t></is></c></row></sheetData></worksheet>');
  attach(new File(['仅用于附件的时间是下午三点'], '约定.txt'), new File([docx], '报名表.docx'),
    new File([await book.generateAsync({ type: 'blob' })], '场次.xlsx'));
  await until('原件上传', () => fileByName(chat, '场次.xlsx'));
  const form = fileByName(chat, '报名表.docx');
  assert(form?.targets?.some(target => target.table && target.text === '姓名：'), 'DOCX 提取表格和跨文本节点内容');
  assert(form.targets.some(target => target.table && target.text === ''), 'DOCX 提取空白表格位置');
  assert(fileByName(chat, '场次.xlsx').excerpt.includes('A1 入场时间'), 'XLSX 按工作表读取');

  state.apiConfig = { ...state.apiConfig, proxyUrl: 'https://file-test.invalid', apiKey: 'test', model: 'file-test-model' };
  state.globalSettings.enableApiStream = false;
  const requests = [];
  let responseActions = [
    { type: 'edit_file', file_id: form.id, filename: '已填写.docx', changes: [
      { target_id: 'p2', find: '姓名', text: '报名人' }, { target_id: 'p3', text: '小安' }
    ] },
    { type: 'send_file', filename: '示例.js', content: 'console.log("你好");' },
    { type: 'send_file', filename: '回信.txt', content: '已经填好了。' },
    { type: 'send_file', filename: '新文档.docx', content: '新建的 Word 文档' },
    { type: 'send_file', filename: '计数器.html', content: '<!doctype html><button id="counter">0</button><script>'
      + 'let isolated=false;try{parent.document.body}catch(e){isolated=true}'
      + 'parent.postMessage({checkFilePreview:"ready",isolated},"*");'
      + 'const button=document.querySelector("button");'
      + 'button.onclick=()=>{button.textContent=1;parent.postMessage({checkFilePreview:"clicked",value:button.textContent},"*")};'
      + 'addEventListener("message",event=>{if(event.source===parent&&event.data==="runTest")button.click()});</script>' },
    { type: 'send_file', filename: '网页项目.zip', files: [{ path: 'index.html', content: '<h1>项目</h1>' }, { path: 'app.js', content: 'console.log("hello");' }] }
  ];
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, options) => {
    if (!String(url).startsWith('https://file-test.invalid/')) return realFetch(url, options);
    requests.push(JSON.parse(options.body));
    return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(responseActions) } }] })));
  };
  await window.triggerAiResponse({ chatId: chat.id, manual: true });
  await until('角色文件卡片渲染', () => document.querySelectorAll('.chat-file-card').length === 9);
  assert(JSON.stringify(requests[0]).includes('## 聊天文件'), '开启后注入文件提示词');
  assert(JSON.stringify(requests[0]).includes('仅用于附件的时间是下午三点'), '发送正文给模型');
  assert(!JSON.stringify(requests[0]).includes(form.data), '模型请求排除文件二进制内容');
  const edited = fileByName(chat, '已填写.docx');
  const editedZip = await JSZip.loadAsync(bytes(edited));
  const resultXml = await editedZip.file('word/document.xml').async('string');
  assert(resultXml.includes('报名人') && resultXml.includes('小安') && resultXml.includes('<w:tbl>')
    && resultXml.includes('<w:b'), 'DOCX 填写后保留表格和样式');
  const originalZip = await JSZip.loadAsync(bytes(fileByName(chat, '报名表.docx')));
  assert(await originalZip.file('word/document.xml').async('string') === documentXml, '修改副本保留原文件');
  const created = await JSZip.loadAsync(bytes(fileByName(chat, '新文档.docx')));
  assert((await created.file('word/document.xml').async('string')).includes('新建的 Word 文档'), '角色可以新建 DOCX');
  const siteZip = await JSZip.loadAsync(bytes(fileByName(chat, '网页项目.zip')));
  assert(siteZip.file('index.html') && siteZip.file('app.js'), '多文件网页打包为 ZIP');

  const cards = () => [...document.querySelectorAll('.chat-file-card')];
  const findCard = name => cards().find(card => card.querySelector('strong').textContent === name);
  const pageResults = {};
  window.addEventListener('message', event => {
    if (event.source === document.querySelector('.chat-file-preview iframe')?.contentWindow
        && event.data?.checkFilePreview) pageResults[event.data.checkFilePreview] = event.data;
  });
  assert(!pageResults.ready && !document.querySelector('.chat-file-preview'), '网页附件到达时脚本不会打开');
  findCard('计数器.html').querySelector('button').click();
  await until('网页脚本在隔离预览内运行', () => pageResults.ready?.isolated);
  const dialog = document.querySelector('.chat-file-preview');
  dialog.querySelector('iframe').contentWindow.postMessage('runTest', '*');
  await until('网页按钮能够交互', () => pageResults.clicked?.value === '1');
  const bounds = dialog.getBoundingClientRect();
  assert(Math.abs(bounds.left - (innerWidth - bounds.right)) < 3 && bounds.left >= 12, '窄屏预览居中并保留边距');
  const light = getComputedStyle(dialog).backgroundColor;
  byId('phone-screen').classList.add('dark-mode');
  assert(getComputedStyle(dialog).backgroundColor !== light, '预览适配深色主题');
  byId('phone-screen').classList.remove('dark-mode');
  dialog.querySelector('header button').click();
  let link;
  document.addEventListener('click', event => {
    if (event.target.download === '示例.js') {
      event.preventDefault();
      link = event.target.href;
    }
  });
  findCard('示例.js').querySelector('button:last-child').click();
  assert(link && (await (await realFetch(link)).text()).includes('console.log'), 'JS 作为真实源码文件下载');

  chat.settings.backgroundQzoneOnly = false;
  responseActions = [{ type: 'send_file', filename: '主动寄出的信.txt', content: '今天想起你。' }];
  await window.triggerInactiveAiAction(chat.id);
  assert(fileByName(chat, '主动寄出的信.txt') && JSON.stringify(requests.at(-1)).includes('## 聊天文件'), '后台能主动发文件');
  chat.lastActionTimestamp = 0;
  chat.settings.backgroundQzoneOnly = true;
  responseActions = [{ type: 'send_file', filename: '只发动态时不能发送.txt', content: '不应保存' }];
  await window.triggerInactiveAiAction(chat.id);
  assert(!fileByName(chat, '只发动态时不能发送.txt') && !JSON.stringify(requests.at(-1)).includes('## 聊天文件'), '只发动态时省去文件能力');
  chat.settings.backgroundQzoneOnly = false;

  await switchFiles(false);
  responseActions = [{ type: 'send_file', filename: '关闭后不能发送.txt', content: '不应保存' },
    { type: 'text', content: '开关关闭后正常回复' }];
  await window.triggerAiResponse({ chatId: chat.id, manual: true });
  assert(!JSON.stringify(requests.at(-1)).includes('## 聊天文件')
    && !JSON.stringify(requests.at(-1)).includes('仅用于附件的时间是下午三点'), '关闭后省去提示词和正文');
  assert(!fileByName(chat, '关闭后不能发送.txt') && fileByName(chat, '已填写.docx'), '关闭后拦截新文件，保留已收附件');
  assert((await db.chats.get(chat.id)).history.some(message => message.attachment?.name === '已填写.docx'), '附件已存入聊天历史');
  const restored = { ...chat, id: 'file-import-test', history: [] };
  state.chats[restored.id] = restored;
  await db.chats.put(restored);
  const plan = await ChatHistoryTransfer.planExport(chat);
  const exported = await ChatHistoryTransfer.makePart(plan, 0);
  await ChatHistoryTransfer.importData(restored.id, JSON.parse(JSON.stringify(exported)));
  const restoredFile = fileByName(await db.chats.get(restored.id), '已填写.docx');
  assert(restoredFile?.data === edited.data, '聊天记录导入导出保留附件原始内容');
}

test('网页聊天入口收发文档和网页，开关关闭时移除附件上下文', { timeout: 65000 }, async t => {
  const root = path.resolve(__dirname, '..');
  const browser = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(file => file && fs.existsSync(file));
  if (!browser) return t.skip('需要 Chromium 浏览器');
  const mobile = path.join(root, 'mobile');
  let jszip;
  try { jszip = require.resolve('jszip/dist/jszip.min.js', { paths: [mobile] }); }
  catch (_) { return t.skip('需要 mobile 的 JSZip 依赖'); }
  const vendor = {
    'unpkg.com/dexie': require.resolve('dexie'),
    'jszip.min.js': jszip,
    'crypto-js.min.js': path.join(mobile, 'node_modules/crypto-js/crypto-js.js'),
    'mammoth.browser.min.js': path.join(mobile, 'node_modules/mammoth/mammoth.browser.min.js')
  };
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
  let report;
  const finished = new Promise(resolve => { report = resolve; });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/__check-file-exchange') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      report(JSON.parse(Buffer.concat(chunks)));
      return res.writeHead(204).end();
    }
    if (url.pathname === '/__file-test.js') {
      return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(
        `document.addEventListener('DOMContentLoaded', () => (${exerciseFileExchange.toString()})()
          .then(() => null, error => error.stack || error.message)
          .then(error => fetch('/__check-file-exchange', { method:'POST', body:JSON.stringify({error}) }))); `);
    }
    const file = url.pathname.startsWith('/__vendor/') ? vendor[decodeURIComponent(url.pathname.slice(10))]
      : path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    let data = fs.readFileSync(file);
    if (url.pathname.endsWith('/document-head.js')) {
      const [, prefix, fragment] = data.toString().match(/^(.*? = )(.*);\s*$/s);
      const html = JSON.parse(fragment).replace(/<script\b([^>]*?)src="(https?:\/\/[^"]+)"([^>]*)><\/script>/gi,
        (_tag, before, src, after) => {
          const key = Object.keys(vendor).find(name => src.includes(name));
          return key ? `<script ${before}src="/__vendor/${encodeURIComponent(key)}"${after}></script>` : '';
        }) + '<script src="/__file-test.js" defer></script>';
      data = prefix + JSON.stringify(html) + ';';
    }
    res.writeHead(200, { 'Content-Type': (type[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' }).end(data);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-file-test-'));
  const child = spawn(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=390,844',
    '--no-first-run', '--disable-background-networking', '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port], { stdio: 'ignore' });
  try {
    assert.equal((await finished).error, null);
  } finally {
    child.kill();
    server.closeAllConnections();
    server.close();
  }
});
