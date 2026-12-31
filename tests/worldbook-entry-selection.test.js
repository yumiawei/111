const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadSelection() {
  const src = read('modules/utils.js');
  const start = src.indexOf('// ========== 世界书逐条选择');
  const end = src.indexOf('// ========== 世界书逐条选择结束 ==========');
  assert.ok(start >= 0 && end > start, 'utils.js 应包含世界书逐条选择 helper');
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end), ctx);
  return ctx.window.WorldBookSelection;
}

const book = {
  id: 'book1',
  name: '顾言_世界书',
  content: [
    { comment: '爱是伸出又缩回的手', content: '甲', enabled: true },
    { comment: '好感度法则', content: '乙', enabled: true },
    { comment: '关掉的', content: '丙', enabled: false },
    { content: '没有备注的条目内容', enabled: true }
  ]
};

test('旧数据没有排除表时，启用条目全部生效', () => {
  const sel = loadSelection();
  assert.deepEqual([...sel.activeEntries({}, book).map(e => e.content)], ['甲', '乙', '没有备注的条目内容']);
  assert.deepEqual([...sel.activeEntries(undefined, book).map(e => e.content)], ['甲', '乙', '没有备注的条目内容']);
});

test('逐条关掉后只排除那一条，其它聊天不受影响', () => {
  const sel = loadSelection();
  const id = sel.entryId(book.content[1], 1);
  const settings = { linkedWorldBookEntryExclusions: { book1: [id] } };
  assert.deepEqual([...sel.activeEntries(settings, book).map(e => e.content)], ['甲', '没有备注的条目内容']);
  // 另一条聊天没关，照旧全开
  assert.deepEqual([...sel.activeEntries({}, book).map(e => e.content)], ['甲', '乙', '没有备注的条目内容']);
  // 排除表里是别的书，不影响这本
  assert.equal(sel.activeEntries({ linkedWorldBookEntryExclusions: { other: [id] } }, book).length, 3);
});

test('条目 ID 与人脉系统一致，编辑保存后不失效', () => {
  const sel = loadSelection();
  assert.equal(sel.entryId({ relationshipEntryId: 'rel_1', comment: 'x', content: 'y' }, 0), 'rel_1');
  assert.equal(sel.entryId(book.content[0], 0), sel.entryId({ ...book.content[0] }, 0));
});

test('原书默认关的条目可在这条聊天打开，其它聊天不受影响', () => {
  const sel = loadSelection();
  const id = sel.entryId(book.content[2], 2);
  const settings = { linkedWorldBookEntryInclusions: { book1: [id] } };
  assert.deepEqual([...sel.activeEntries(settings, book).map(e => e.content)],
    ['甲', '乙', '丙', '没有备注的条目内容']);
  assert.deepEqual([...sel.activeEntries({}, book).map(e => e.content)],
    ['甲', '乙', '没有备注的条目内容']);
});

test('collectFromDom 收集关联书与关掉的条目，全关的全局书也记排除', () => {
  const sel = loadSelection();
  const entry = (checked, entryId, disabled = false) => ({
    checked, disabled: false, dataset: { entryId, enabledInBook: String(!disabled) },
    classList: { contains: c => c === 'wb-entry-checkbox' }
  });
  const group = (bookId, isGlobal, entries, bookChecked) => ({
    _bookId: bookId, _isGlobal: isGlobal, dataset: { bookId: String(bookId) },
    querySelector: () => ({ checked: bookChecked }),
    querySelectorAll: () => entries
  });
  const container = {
    querySelectorAll: () => [
      group('b1', false, [entry(true, 'e1'), entry(false, 'e2'), entry(true, 'e3', true)], true),
      group('b2', false, [entry(false, 'e4')], false),
      group('b3', true, [entry(false, 'e5'), entry(false, 'e6')], false)
    ]
  };
  const result = sel.collectFromDom(container);
  assert.deepEqual([...result.linkedWorldBookIds], ['b1', 'b3']);
  assert.deepEqual(JSON.parse(JSON.stringify(result.linkedWorldBookEntryExclusions)), { b1: ['e2'], b3: ['e5', 'e6'] });
  assert.deepEqual(JSON.parse(JSON.stringify(result.linkedWorldBookEntryInclusions)), { b1: ['e3'] });
});

test('渲染出展开的集合与逐条勾选，关一条后收集结果正确', () => {
  const sel = loadSelection();
  class El {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.dataset = {}; this.style = {};
      this.className = ''; this._text = ''; this.checked = false; this.disabled = false;
      this.classList = { contains: c => this.className.split(' ').includes(c) };
    }
    set textContent(v) { this._text = v; this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set innerHTML(v) { if (!v) { this.children = []; this._text = ''; } }
    get innerHTML() { return ''; }
    append(...kids) { this.children.push(...kids); }
    appendChild(kid) { this.children.push(kid); return kid; }
    setAttribute() {}
    addEventListener() {}
    querySelectorAll(selector) {
      const classes = selector.split(',').map(s => s.trim().replace(/^\./, '').replace(':not(:disabled)', ''));
      const wantEnabled = false;
      const found = [];
      const walk = el => el.children.forEach(kid => {
        if (classes.some(c => kid.className.split(' ').includes(c)) && (!wantEnabled || !kid.disabled)) found.push(kid);
        walk(kid);
      });
      walk(this);
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  const frag = read('src/js-bundles/event-bindings-a/console-and-worldbook-editor.jsfrag');
  const start = frag.indexOf('    // 世界书集合展开');
  const end = frag.indexOf('    function updateWorldBookSelectionDisplay()');
  assert.ok(start >= 0 && end > start);
  const ctx = {
    window: { WorldBookSelection: sel },
    document: { createElement: tag => new El(tag) },
    worldBookCheckboxesContainer: new El('div')
  };
  vm.createContext(ctx);
  vm.runInContext(frag.slice(start, end), ctx);
  const container = new El('div');
  const chat = { settings: { linkedWorldBookIds: ['book1'],
    linkedWorldBookEntryExclusions: { book1: [sel.entryId(book.content[1], 1)] } } };
  ctx.renderWorldBookSelection(container, [], [book], chat);
  const groups = container.querySelectorAll('.wb-book-group');
  assert.equal(groups.length, 1);
  const entryBoxes = groups[0].querySelectorAll('.wb-entry-checkbox');
  assert.equal(entryBoxes.length, 4);
  assert.deepEqual(entryBoxes.map(cb => cb.checked), [true, false, false, true]);
  assert.equal(entryBoxes[2].disabled, false, '原书默认关的条目也可勾选打开');
  assert.equal(entryBoxes[2].dataset.enabledInBook, 'false');
  entryBoxes[2].checked = true;
  const bookBox = groups[0].querySelector('.wb-book-checkbox');
  assert.equal(bookBox.checked, true);
  assert.equal(bookBox.indeterminate, true, '部分条目关掉时书名处半选');
  assert.match(groups[0].textContent, /顾言_世界书/);
  // 总数含原书关闭条目：4 条里 1 条关闭，不能只显示启用条数
  assert.match(groups[0].textContent, /已选2\/共4条·原书默认关1/);
  assert.match(groups[0].textContent, /爱是伸出又缩回的手/);
  const collected = sel.collectFromDom(container);
  assert.deepEqual([...collected.linkedWorldBookIds], ['book1']);
  assert.deepEqual(JSON.parse(JSON.stringify(collected.linkedWorldBookEntryExclusions)),
    { book1: [sel.entryId(book.content[1], 1)] });
  assert.deepEqual(JSON.parse(JSON.stringify(collected.linkedWorldBookEntryInclusions)),
    { book1: [sel.entryId(book.content[2], 2)] });
});

test('人物设置里是集合展开逐条勾选，保存写排除表', () => {
  const consoleFrag = read('src/js-bundles/event-bindings-a/console-and-worldbook-editor.jsfrag');
  assert.match(consoleFrag, /renderWorldBookSelection/);
  assert.match(consoleFrag, /wb-entry-checkbox/);
  assert.match(consoleFrag, /wb-book-expand/);
  assert.match(consoleFrag, /syncWorldBookGroup/);
  const chatFrag = read('src/js-bundles/event-bindings-a/chat-settings-and-members.jsfrag');
  assert.match(chatFrag, /linkedWorldBookEntryExclusions = worldBookSelection\.linkedWorldBookEntryExclusions/);
  assert.match(chatFrag, /linkedWorldBookEntryInclusions = worldBookSelection\.linkedWorldBookEntryInclusions/);
  assert.doesNotMatch(consoleFrag, /entryBox\.disabled = disabledInBook/);
  // 主回复按排除表过滤
  const trigger = read('src/js-bundles/trigger-response/request-setup.jsfrag');
  assert.match(trigger, /WorldBookSelection\.activeEntries\(chat\.settings, worldBook\)/);
});

test('世界书条数不被吃掉：编辑保存与单独导入都保留关闭/分隔条目', () => {
  const saveFrag = read('src/js-bundles/event-bindings-a/wallpaper-and-chat-input.jsfrag');
  assert.match(saveFrag, /if \(content \|\| comment \|\| keys\.length\)/);
  const importFrag = read('src/js-bundles/event-bindings-a/worldbook-and-character.jsfrag');
  assert.match(importFrag, /entry\.disable !== true && entry\.disabled !== true/);
  assert.match(importFrag, /filter\(entry => entry\.content \|\| entry\.comment \|\| entry\.keys\.length\)/);
  assert.match(importFrag, /共 \$\{newEntries\.length\} 条/);
});

test('逐条选不拖慢：条目ID缓存、未展开的书不建条目DOM、收集照常', () => {
  const sel = loadSelection();
  // ID 算法不变（旧排除表照认），编辑内容后重算
  const entry = { comment: '甲', content: '内容一', enabled: true };
  const id1 = sel.entryId(entry, 0);
  assert.equal(sel.entryId(entry, 0), id1);
  assert.equal(sel.entryId({ ...entry }, 0), id1);
  entry.content = '内容二';
  assert.notEqual(sel.entryId(entry, 0), id1);
  // 没逐条关/开时 activeEntries 不算 ID 也结果正确
  assert.deepEqual([...sel.activeEntries({}, book).map(e => e.content)],
    ['甲', '乙', '没有备注的条目内容']);

  // 未关联的书打开设置时不建条目 DOM，计数照常显示，收集不丢
  const frag = read('src/js-bundles/event-bindings-a/console-and-worldbook-editor.jsfrag');
  assert.match(frag, /_wbLazy/);
  assert.match(frag, /buildEntries/);
  const utils = read('modules/utils.js');
  assert.match(utils, /entryIdCache/);
  assert.match(utils, /_wbLazy && !group\._wbLazy\.built/);
  // token 只累长度不拼整串
  assert.doesNotMatch(utils, /fullContextString \+= linkedContents/);
});

test('规则必含字面预筛：标记不在正文就跳过，拿不准不筛', () => {
  const engine = require('../modules/rendering-rule-engine.js');
  assert.equal(engine.requiredLiteral(
    { findRegex: '/<bottom_status>([\\s\\S]*?)<\\/bottom_status>/i' }).text, '</bottom_status>');
  assert.equal(engine.requiredLiteral({ regex: '【开场白】' }).text, '【开场白】');
  assert.equal(engine.requiredLiteral({ regex: '<STATUS>([\\s\\S]*?)</STATUS>' }).insensitive, true);
  assert.equal(engine.requiredLiteral({ regex: '<a>|<b>' }), null, '顶层交替不筛');
  assert.equal(engine.requiredLiteral({ regex: '[\\s\\S]+' }), null);
  assert.equal(engine.requiredLiteral(
    { regex: 'abc', options: { matchMode: 'text' } }), null, '非正则模式不筛');
  const runtime = read('modules/rendering-rule-runtime.js');
  assert.match(runtime, /requiredLiteral/);
  assert.match(runtime, /workerSentRuleKeys/, 'Worker 规则整包只发一次');
});
