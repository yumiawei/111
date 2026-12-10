const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function checkEditor() {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const root = document.getElementById('prompt-entry-single-root');
  const modal = () => document.getElementById('prompt-entry-modal');
  const cards = () => [...root.querySelectorAll('.prompt-entry-card')];
  const entries = () => PromptEntryManager.exportScope('single');
  const composed = () => document.getElementById('custom-chat-prompt-single-textarea').value;
  const click = (selector, parent = modal()) => parent.querySelector(selector).click();
  const open = index => click('.prompt-entry-edit', cards()[index]);
  const field = name => modal().querySelector('.prompt-entry-' + name);
  const checkOrder = (expected, message) => {
    check(entries().map(item => item.name).join('|') === expected, message + ' (export)');
    check(cards().map(card => card.querySelector('strong').textContent).join('|') === expected, message + ' (list)');
  };

  window.state = { globalSettings: { customChatPromptEnabled: true } };
  PromptEntryManager.mountAll(state.globalSettings);
  const worldBookIndex = entries().findIndex(item => item.name.includes('(World Book)'));
  const worldBook = entries()[worldBookIndex];
  check(worldBookIndex > 0, 'The default single-chat template has a World Book entry');
  open(worldBookIndex);
  click('.prompt-entry-up');
  check(entries()[worldBookIndex - 1].id === worldBook.id, 'The default World Book entry moves up');

  PromptEntryManager.replaceWithLegacy('single', '# A\nA content\n\n# B\nB content\n\n# C\nC content');
  open(1);
  click('.prompt-entry-up');
  checkOrder('B|A|C', 'Move up');
  check(composed() === '# B\nB content\n\n# A\nA content\n\n# C\nC content', 'Moving past the first entry preserves the separator');
  open(0);
  check(field('up').disabled, 'First entry cannot move up');
  click('.prompt-entry-down');
  checkOrder('A|B|C', 'Move down');
  open(2);
  check(field('down').disabled, 'Last entry cannot move down');
  click('.prompt-entry-close');

  const [first, , last] = cards();
  const dataTransfer = new DataTransfer();
  const drag = (card, type) => card.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  drag(last, 'dragstart');
  drag(first, 'dragover');
  drag(first, 'drop');
  drag(last, 'dragend');
  checkOrder('C|A|B', 'Drag to the top');

  open(1);
  field('name').value = 'Edited A';
  field('note').value = 'Draft note';
  field('content').value = '\nEdited body';
  click('.prompt-entry-up');
  checkOrder('A|C|B', 'Move while editing');
  check(field('up').disabled && field('content').value === '\nEdited body', 'Moving keeps the draft and updates the buttons');
  click('.prompt-entry-duplicate');
  checkOrder('A|Edited A 副本|C|B', 'Duplicate the draft beside the original');
  check(entries()[0].content === '# A\nA content', 'Copy leaves the original content alone');
  const copy = entries()[1];
  check(copy.content === '\nEdited body' && copy.note === 'Draft note', 'Copy captures the current form fields');
  click('.prompt-entry-save');
  checkOrder('Edited A|Edited A 副本|C|B', 'Saving after moving and copying keeps the new order');
  open(1);
  check(field('content').value === '\nEdited body', 'Opening the copy preserves leading newlines');
  click('.prompt-entry-close');

  state.globalSettings.customPromptCollections = PromptEntryManager.exportState();
  PromptEntryManager.mountAll(state.globalSettings);
  checkOrder('Edited A|Edited A 副本|C|B', 'Reload saved collections');
  check(getActiveChatPrompt('single') === composed(), 'Saved prompt uses the same order as the editor');
  PromptEntryManager.syncAll();
  click('input[type="checkbox"]', cards()[2]);
  check(!entries()[2].enabled && !composed().includes('C content'), 'Toggle works after settings are synchronized');

  const search = root.querySelector('.prompt-entry-search');
  search.value = 'B content';
  search.dispatchEvent(new Event('input'));
  const displayed = cards().filter(card => getComputedStyle(card).display !== 'none');
  check(displayed.length === 1 && displayed[0].querySelector('strong').textContent === 'B', 'Search hides nonmatching cards');
  search.value = 'unmatched text';
  search.dispatchEvent(new Event('input'));
  check(cards().every(card => getComputedStyle(card).display === 'none'), 'A search with no matches hides every card');
  search.value = '';
  search.dispatchEvent(new Event('input'));
  check(cards().every(card => getComputedStyle(card).display !== 'none'), 'Clearing the search restores all cards');
  click('.prompt-entry-preview-btn', root);
  check(modal().querySelector('.prompt-preview-output').textContent === composed(), 'Preview matches the composed template');
}

test('浏览器：提示词条目排序、编辑草稿、持久化与搜索', { timeout: 25000 }, async t => {
  const browser = [
    process.env.CHROME_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium'
  ].find(file => file && fs.existsSync(file));
  if (!browser) return t.skip('需要 Chromium 浏览器');

  const providers = read('src/html/api-settings-providers.html');
  const editorElements = providers.match(/<(textarea|div)\b[^>]*\bclass="[^"]*\bprompt-entry-(backing-input|root)\b[^"]*"[^>]*><\/\1>/g);
  assert.equal(editorElements?.length, 12);
  const html = `<!doctype html><meta charset="utf-8"><style>${read('css/settings/prompt-entries.css')}</style>
    ${editorElements.join('\n')}
    <script>${read('modules/settings/prompt-templates.js')}</script>
    <script>${read('modules/settings/prompt-entry-manager.js')}</script>
    <script>
      try { (${checkEditor.toString()})(); fetch('/result', { method: 'POST', body: 'PASS' }); }
      catch (error) { fetch('/result', { method: 'POST', body: error.stack }); }
    </script>`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-prompt-entries-'));
  let receive;
  const result = new Promise(resolve => { receive = resolve; });
  const server = http.createServer((req, res) => {
    if (req.url === '/result' && req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => { res.end(); receive(body); });
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const chrome = spawn(browser, ['--headless', '--disable-gpu', '--no-sandbox',
    `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  const closed = new Promise(resolve => chrome.once('close', resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    chrome.kill();
    await closed;
    if (path.dirname(path.resolve(profile)) === path.resolve(os.tmpdir()) &&
        path.basename(profile).startsWith('ephone-prompt-entries-')) {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  await Promise.race([
    result.then(value => assert.equal(value, 'PASS')),
    closed.then(() => assert.fail('浏览器提前退出'))
  ]);
});
