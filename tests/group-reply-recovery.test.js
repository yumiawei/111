const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const identity = read('modules/character/identity.js');
const parser = read('modules/ai/response-parser.js');

test('群聊恢复多角色纯文本，仅绑定能确认的身份，保留歧义和未知 ID', () => {
  const context = vm.createContext({ window: {}, console });
  vm.runInContext(identity + '\n' + parser, context);
  const chat = { name: '测试群', isGroup: true, members: [
    { id: 'a', originalName: '小林', groupNickname: '领队' },
    { id: 'b', originalName: '小林', groupNickname: '摄影师' }
  ] };
  const summarize = reply => Array.from(reply.messages, action =>
    [action.actorId || '', action.content, reply.pending.has(action)]
  );
  const prose = '**领队**：第一句\n插入一段没有姓名的内容。\n**摄影师：** 第三句';
  for (const raw of [prose, JSON.stringify([{ type: 'text', content: prose }]), JSON.stringify([prose])]) {
    assert.deepEqual(summarize(context.parseGroupChatReply(raw, chat)), [
      ['a', '第一句', false], ['', '插入一段没有姓名的内容。', true], ['b', '第三句', false]
    ]);
  }

  const structured = context.parseGroupChatReply(JSON.stringify([
    { type: 'text', actorId: 'b', name: '小林', content: '有效 ID' },
    { type: 'text', name: '小林', content: '同名待确认' },
    { type: 'text', actorId: 'deleted', name: '领队', content: '未知 ID 待确认' },
    { type: 'transfer', content: '保留原指令类型' }
  ]), chat);
  assert.deepEqual(summarize(structured), [
    ['b', '有效 ID', false], ['', '同名待确认', true],
    ['deleted', '未知 ID 待确认', true], ['', '保留原指令类型', false]
  ]);
  assert.equal(structured.messages.at(-1).type, 'transfer');
  assert.equal(structured.retryAction, null);

  const pendingOnly = context.parseGroupChatReply('小林：同名台词\n一段无署名的台词', chat);
  assert.equal(pendingOnly.pending.size, 2);
  assert.equal(pendingOnly.retryAction, pendingOnly.messages.at(-1));
  assert.equal(context.parseGroupChatReply('<think>领队：思考内容</think>\n领队：最终答复', chat).messages.at(-1).content, '最终答复');
  const thinkingJson = JSON.stringify([{ type: 'text', actorId: 'b', content: '思考中的草稿' }]);
  const afterThinking = context.parseGroupChatReply('<think>' + thinkingJson + '</think>\n领队：最终答复', chat);
  assert.deepEqual(summarize(afterThinking), [['a', '最终答复', false]]);
  const literalText = '这个标签叫 <think>。';
  const literal = context.parseGroupChatReply(JSON.stringify([{ type: 'text', actorId: 'a', content: literalText }]), chat);
  assert.deepEqual(summarize(literal), [['a', literalText, false]]);
});

test('群聊回复按原顺序写入，有待确认的台词不计为已完成消息', async () => {
  const chat = {
    id: 'group', isGroup: true, name: '测试群', settings: {}, history: [],
    members: [{ id: 'a', originalName: '甲' }, { id: 'b', originalName: '乙' }]
  };
  const writes = [];
  const appended = [];
  const taskEvents = [];
  const context = vm.createContext({
    window: {
      CharacterTodos: { add: () => 0 },
      ReplyTaskStore: {
        setStage: async () => {},
        fail: async (_id, error) => { taskEvents.push(error.message); },
        complete: async (_id, result) => { taskEvents.push(result.messageCount); return true; }
      }
    },
    state: { activeChatId: chat.id },
    document: { getElementById: () => ({ classList: { contains: () => true } }) },
    db: { chats: { put: async current => { writes.push(structuredClone(current.history)); } } },
    showNotification() {},
    triggerSystemNotificationInChatPage() {},
    appendMessage: async message => { appended.push(message); },
    setTimeout: resolve => resolve(),
    console
  });
  const bundle = read('modules/ai/trigger-response.js').replace(/\r\n/g, '\n');
  const start = bundle.indexOf('      lastRawAiResponse = aiResponseContent;');
  const end = bundle.indexOf('    } catch (error) {\n      if (isPreview || options.candidateContent) throw error;', start);
  assert.ok(start >= 0 && end > start);
  const harness = [
    'async function applyReply(chat, aiResponseContent) {',
    "const chatId = chat.id, options = {}, characterTodoContext = {}, replyGuardianTaskId = 'task';",
    'let needsImmediateReaction = false, isViewingThisChat, replyGuardianTaskSettled = false;',
    'let lastRawAiResponse, lastResponseTimestamps;',
    'const safelyUpdateReplyGuardian = update => update();',
    bundle.slice(start, end),
    'return replyGuardianTaskSettled;',
    '}'
  ].join('\n');
  vm.runInContext([identity, parser, harness].join('\n'), context);

  assert.equal(await context.applyReply(chat, '一段没有发言人的台词'), true);
  assert.equal(writes[0][0].type, 'pending_group_reply');
  assert.equal(writes[0][0].pendingGroupReply.canRetry, true);
  assert.deepEqual(taskEvents, ['群聊回复有待确认的发言。']);

  await context.applyReply(chat, '甲：一\n中间台词身份不明\n乙：三');
  assert.deepEqual(writes[1].slice(1).map(message => [message.senderId || '', message.pendingGroupReply?.text || message.content]), [
    ['a', '一'], ['', '中间台词身份不明'], ['b', '三']
  ]);
  assert.equal(appended.length, 4);
  assert.equal(taskEvents.at(-1), 2);
});

async function exercisePendingCard() {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const members = [{ id: 'a', originalName: '小林', name: '角色 A' }, { id: 'b', originalName: '小林', name: '角色 B' }];
  const pending = {
    role: 'system', type: 'pending_group_reply', timestamp: 2, content: '待确认发言', isExcluded: true,
    pendingGroupReply: { text: '<img src=x onerror="window.injected=true">', name: '小林', round: 2, canRetry: true, taskId: 'task' }
  };
  let stored = { id: 'group', name: '测试群', isGroup: true, members, settings: {}, history: [
    { role: 'user', content: '开始', timestamp: 1 }, pending
  ] };
  window.state = { activeChatId: 'group', chats: { group: structuredClone(stored) } };
  window.isSelectionMode = false;
  window.addLongPressListener = () => {};
  window.formatTimestamp = () => '';
  window.defaultGroupMemberAvatar = '';
  window.escapeHTML = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  window.showToast = () => {};
  let failWrite = false;
  window.db = { chats: { async put(chat) {
    if (failWrite) throw new Error('模拟写入失败');
    stored = structuredClone(chat);
  } } };
  let taskCount = 0;
  window.ReplyTaskStore = { get: async id => ({ id, chatId: 'group' }),
    complete: async (_id, details) => { taskCount = details.messageCount; } };
  let regeneration = 0;
  window.triggerAiResponse = async options => {
    check(options.chatId === 'group' && options.manual, '重生成没有使用当前群聊的主动回复入口');
    regeneration++;
  };

  const screen = document.getElementById('chat-interface-screen');
  const render = async () => {
    const chat = state.chats.group;
    const card = await createMessageElement(chat.history[1], chat);
    screen.replaceChildren(card);
  };
  window.renderChatInterface = render;
  const run = (button) => button.onclick({ stopPropagation() {} });
  const choose = async name => {
    const action = run(screen.querySelector('button'));
    const button = [...document.querySelectorAll('#custom-modal button')].find(item => item.textContent.includes(name));
    check(button, '缺少可选角色：' + name);
    button.click();
    await action;
  };
  await render();
  check(!screen.querySelector('img') && screen.textContent.includes('<img'), '模型原文作为 HTML 插入了待确认卡片');
  await run(screen.querySelectorAll('button')[1]);
  check(regeneration === 1, '没有触发群聊重生成');
  await choose('取消');
  check(state.chats.group.history[1].type === 'pending_group_reply', '取消选人丢失了待确认内容');
  state.chats.group = structuredClone(stored);
  await render();
  failWrite = true;
  await choose('角色 B');
  check(state.chats.group.history[1].pendingGroupReply.canRetry, '写入失败没有恢复待确认卡片');
  failWrite = false;
  await choose('角色 B');
  check(stored.history[1].timestamp === 2 && stored.history[1].senderId === 'b' && taskCount === 1, '已选发言者没有原位入库或同步任务状态');
  check(!screen.querySelector('.content img') && screen.querySelector('.content').textContent.includes('<img'), '恢复后的聊天气泡执行了模型 HTML');
}

test('浏览器：取消、重开和写入失败后仍可选人，确认后原位入库', t => {
  const browser = [process.env.CHROME_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium']
    .find(file => file && fs.existsSync(file));
  if (!browser) return t.skip('需要 Chromium 浏览器');
  const dialogs = read('modules/ui-modals.js');
  const choice = dialogs.slice(dialogs.indexOf('  function showChoiceModal('), dialogs.indexOf('  function showCategoryPickerModal('));
  const script = [identity, choice, read('modules/chat/message-element.js'),
    '(' + exercisePendingCard.toString() + ')().then(() => result.textContent = "PASS", error => result.textContent = error.stack);'
  ].join('\n').replace(/<\/script/gi, '<\\/script');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ephone-group-reply-'));
  const page = path.join(folder, 'test.html');
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><div id="chat-interface-screen" class="active"></div>'
    + '<div id="custom-modal-overlay"><div id="custom-modal"><h2 id="custom-modal-title"></h2>'
    + '<div id="custom-modal-body"></div><div class="custom-modal-footer"></div></div></div>'
    + '<pre id="result"></pre><script>' + script + '</script>');
  try {
    const result = spawnSync(browser, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--user-data-dir=' + path.join(folder, 'profile'),
      '--dump-dom', '--virtual-time-budget=3000', pathToFileURL(page).href],
    { encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    assert.ifError(result.error);
    const actual = result.stdout?.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
    assert.equal(actual, 'PASS', actual || result.stderr?.slice(-1500));
  } finally {
    if (path.dirname(folder) === path.resolve(os.tmpdir()) && path.basename(folder).startsWith('ephone-group-reply-')) {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
});
