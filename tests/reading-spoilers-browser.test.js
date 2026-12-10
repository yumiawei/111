const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

async function checkReading() {
  const $ = id => document.getElementById(id);
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const load = [window.ReadingPageSource, window.ReadingRoomSource, window.ChatInputSource];
  load.forEach(source => (0, eval)(source));
  const lines = Array.from({ length: 45 }, (_, i) =>
    i === 0 ? '正文可见 ' + '很长的段落写到了这里。'.repeat(32) + '段尾未读' : 'TXT_MARK_' + i + '_END'
  );
  const books = new Map([
    [1, { title: '示例 TXT', content: lines.join('\n') }],
    [2, {
      title: '示例绿江', linkedStoryId: 'story', structuredChapters: [{
        id: 'chapter', title: '第一章', paragraphs: [
          { id: 'p1', text: '绿江可见 ' + '很长的段落写到了这里。'.repeat(60) + '绿江段尾未读' },
          { id: 'p2', text: '绿江下一页未读 ' + '下一段。'.repeat(200) }
        ]
      }]
    }]
  ]);
  const otherChat = { id: 'b', settings: { fontSize: 13 }, history: [] };
  const chat = { id: 'a', settings: { fontSize: 13 }, history: [] };
  window.state = { activeChatId: 'a', chats: { a: chat, b: otherChat } };
  window.db = {
    readingLibrary: {
      get: async bookId => structuredClone(books.get(bookId)),
      update: async (bookId, changes) => Object.assign(books.get(bookId), structuredClone(changes))
    },
    grStories: { get: async () => undefined },
    chats: { put: async () => {} },
    transaction: async (_mode, _table, operation) => operation()
  };
  window.showCustomAlert = () => {};
  window.showCustomPrompt = async () => '3';
  window.appendMessage = async () => {};
  window.renderChatList = async () => {};
  const reading = $('reading-content');
  const request = () => window.prepareReadingRequest(state.activeChatId);
  const context = () => request().context;
  const scroll = top => { reading.scrollTop = top; window.updateReadingContextOnScroll(); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));

  window.openReadingRoom();
  await window.loadBookFromLibrary(1);
  check(reading.clientWidth <= 320, 'fixture is narrower than the mobile reading width');
  const initial = request();
  check(initial.context.includes('正文可见'), 'initial viewport reaches visible text');
  check(!initial.context.includes('段尾未读'), 'initial viewport excludes the unclipped paragraph tail');
  check(!initial.context.includes(lines[15]), 'initial viewport excludes the next page');
  check(initial.context.includes('# 防剧透'), 'existing readers get the default prompt');
  check(!$('reading-char-position').textContent.includes('已读到这里'), 'preparing a request does not paint sent text');
  await window.recordReadingRequest(initial);
  check(reading.querySelector('[data-reading-sent-end]'), 'acknowledged request adds a marker');
  check(Array.from(reading.querySelector('[data-reading-sent-end]').textContent).length === 1, 'the position marker points to a single character');
  check(![...reading.querySelectorAll('.reading-char-highlight')].some(mark => mark.textContent.includes('段尾未读')), 'highlight matches the sent text');

  $('reading-display-settings-btn').click();
  check($('reading-spoiler-protection').checked && $('reading-spoiler-prompt').checked, 'both switches default on');
  $('reading-spoiler-prompt').checked = false;
  $('reading-font-size-range').value = '24';
  $('save-reading-display-settings').click();
  check(!context().includes('# 防剧透'), 'prompt turns off independently');
  check(!context().includes('段尾未读'), 'after resizing, prompt switch leaves clipping applied');
  $('reading-display-settings-btn').click();
  $('reading-spoiler-prompt').checked = true;
  $('reading-spoiler-protection').checked = false;
  $('save-reading-display-settings').click();
  check(context().includes('# 防剧透') && context().includes('段尾未读'), 'prompt can remain on with clipping off');
  check(!context().includes(lines[15]), 'clipping off still excludes the next page');
  $('reading-display-settings-btn').click();
  $('reading-spoiler-protection').checked = true;
  $('save-reading-display-settings').click();

  const source = reading.querySelector('.reading-source');
  const firstText = document.createTreeWalker(source, NodeFilter.SHOW_TEXT).nextNode();
  const range = document.createRange();
  range.setStart(firstText, 0);
  range.setEnd(firstText, 4);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  $('reading-open-notes').click();
  $('reading-note-input').value = '只存本地的笔记';
  await $('reading-note-save').onclick();
  check(reading.querySelector('.reading-note-highlight'), 'saved source is underlined');
  await $('reading-note-cutoff').onclick();
  getSelection().removeAllRanges();
  scroll(reading.scrollHeight);
  check(context().includes('正文可见') && !context().includes('很长的段落'), 'manual cutoff clips the request to the selected endpoint');
  check(!context().includes('只存本地的笔记') && !chat.history.length, 'saved notes remain private');
  $('reading-clear-cutoff').click();
  await tick();
  check(!context().includes(lines[15]), 'scrolling at the end of page one does not send page two');

  await window.showNextPage();
  const second = request();
  check(second.context.includes(lines[15]) && !second.context.includes('正文可见'), 'switching pages immediately replaces the old excerpt');
  await window.recordReadingRequest(second);
  await window.recordReadingRequest(initial);
  check($('reading-char-position').textContent.includes('第 2 页'), 'a delayed acknowledgement cannot replace a newer marker');
  await window.handlePageJump();
  check(context().includes(lines[30]) && !context().includes(lines[15]), 'jumping requests only the newly displayed page');
  $('reading-char-position').click();
  await tick();
  check(reading.querySelector('[data-reading-sent-end]'), 'CHAR position button jumps to the sent highlight');
  await window.showPrevPage();
  check(!context().includes(lines[15]), 'turning back immediately cannot send cached page two');
  $('reading-char-position').click();
  await tick();
  window.minimizeReadingRoom();
  check(context().includes(lines[15]), 'the minimized reader retains its own page context');
  window.restoreReadingRoom();

  window.switchReadingChat('b');
  state.activeChatId = 'b';
  window.openReadingRoom();
  await window.loadBookFromLibrary(1);
  check(context().includes('正文可见'), 'a different chat starts its own page progress');
  check($('reading-char-position').disabled && !reading.querySelector('.reading-note-highlight'), 'book annotations are isolated by chat');
  window.switchReadingChat('a');
  state.activeChatId = 'a';
  window.openReadingRoom();
  window.closeReadingRoom();
  window.openReadingRoom();
  await window.loadBookFromLibrary(1);
  check($('reading-char-position').textContent.includes('第 2 页'), 'reopening restores the saved CHAR marker');
  $('reading-open-notes').click();
  $('reading-note-list').querySelector('button').click();
  check($('reading-note-input').value === '只存本地的笔记', 'reopening restores the note');
  await $('reading-note-share').onclick();
  check(chat.history.length === 1 && chat.history[0].content.includes('只存本地的笔记'), 'explicit sharing adds an ordinary user message');
  check(!otherChat.history.length, 'sharing does not touch the other chat');
  window.restoreReadingRoom();

  await window.loadBookFromLibrary(2);
  check(context().includes('绿江可见') && !context().includes('绿江段尾未读'), 'a visible fraction of a Green River paragraph does not expose its tail');
  check(!context().includes('绿江下一页未读') && !context().includes('TXT_MARK_'), 'another book has independent source text and annotations');
  check($('reading-char-position').disabled, 'new book does not show a stale CHAR position');
}

test('Edge reading viewport, request markers, spoiler switches and notes', t => {
  const browser = [process.env.CHROME_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome'].find(file => file && fs.existsSync(file));
  if (!browser) return t.skip('需要本机 Chromium 浏览器');
  const css = ['base', 'chat-ui', 'ui/home-and-voice', 'media/reading-and-home'].map(name => read('css/' + name + '.css')).join('\n');
  const chat = read('src/html/chat-interface.html');
  const overlay = chat.slice(chat.indexOf('<div id="reading-overlay">'), chat.indexOf('<input type="file" id="book-upload-input"'));
  const modals = read('src/html/modals-feature.html');
  const readerModals = modals.slice(modals.indexOf('<div id="reading-display-settings-modal"'), modals.indexOf('<div id="product-category-manager-modal"'));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-reading-'));
  try {
    const file = path.join(folder, 'reading.html');
    const sources = ['modules/reading-page.js', 'modules/reading-room.js', 'modules/chat-input.js'].map(name =>
      JSON.stringify(read(name)).replace(/<\/script/gi, '<\\/script'));
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${css}
      #phone-screen { position:relative; width:320px; height:540px }
      #reading-window {height:300px; transition:none}
    </style>
    <div id="phone-screen"><div class="screen active">${overlay}</div>${readerModals}<div id="reading-library-modal"></div></div>
    <pre id="result">pending</pre><script>
      [window.ReadingPageSource, window.ReadingRoomSource, window.ChatInputSource] = [${sources.join(',')}];
      (${checkReading.toString()})().then(() => { document.getElementById('result').textContent = 'PASS'; })
        .catch(error => { document.getElementById('result').textContent = error.stack; });
    </script>`);
    const run = spawnSync(browser, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', `--user-data-dir=${path.join(folder, 'profile')}`, '--dump-dom',
      '--virtual-time-budget=4000', pathToFileURL(file).href],
    { encoding: 'utf8', timeout: 25000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    const result = run.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
    assert.equal(result, 'PASS');
  } finally {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir()));
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
});
