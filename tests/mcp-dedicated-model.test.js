'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function loadOrchestrator(executed) {
  const window = {
    mcpManager: {
      getToolsForChat: () => [{
        actorId: 'c1', connectionId: 'm1', connectionName: '测试MCP',
        toolName: 'lookup', description: '查询', inputSchema: { type: 'object', properties: {} }
      }],
      getChatSettings: () => ({ maxCallsPerTurn: 5 }),
      executeTool: async (options) => { executed.push(options); return { ok: true, text: '结果' }; }
    }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(fs.readFileSync(path.join(root, 'modules/ai/mcp-chat-orchestrator.js'), 'utf8'), context);
  return window.McpChatOrchestrator;
}

const chat = { id: 'c1', history: [{ role: 'user', content: '帮我查一下' }] };

test('专用模型从第一轮工具判断就接管，最终回复才用聊天模型', async () => {
  const executed = [];
  const orchestrator = loadOrchestrator(executed);
  const order = [];
  let toolRounds = 0;
  const text = await orchestrator.run({
    chat,
    messages: [{ role: 'user', content: '帮我查一下' }],
    send: async () => { order.push('chat-with-tools'); return { text: '不该走到', toolCalls: [] }; },
    toolSend: async (input) => {
      order.push('dedicated');
      assert.ok(input.tools.length, '专用模型每轮都带工具目录');
      toolRounds += 1;
      if (toolRounds === 1) {
        return { text: '', toolCalls: [{ id: 't1', name: 'mcp_tool_1', arguments: {} }] };
      }
      return { text: '专用模型草稿', toolCalls: [] };
    },
    finalSend: async (input) => {
      order.push('chat-final');
      assert.equal(input.tools.length, 0, '最终回复不带工具目录，不再费工具额度');
      assert.ok(input.messages.some(m => m.role === 'tool'), '最终回复能看到工具结果');
      return { text: '最终回复', toolCalls: [] };
    }
  });
  assert.equal(text, '最终回复');
  assert.deepEqual(order, ['dedicated', 'dedicated', 'chat-final']);
  assert.equal(executed.length, 1);
});

test('专用模型判断不用工具时也交回聊天模型写回复', async () => {
  const orchestrator = loadOrchestrator([]);
  const order = [];
  const text = await orchestrator.run({
    chat,
    messages: [{ role: 'user', content: '你好' }],
    send: async () => { order.push('chat-with-tools'); return { text: 'x', toolCalls: [] }; },
    toolSend: async () => { order.push('dedicated'); return { text: '草稿', toolCalls: [] }; },
    finalSend: async () => { order.push('chat-final'); return { text: '你好呀', toolCalls: [] }; }
  });
  assert.equal(text, '你好呀');
  assert.deepEqual(order, ['dedicated', 'chat-final']);
});

test('专用模型出错时退回聊天模型，不让整轮失败', async () => {
  const orchestrator = loadOrchestrator([]);
  const text = await orchestrator.run({
    chat,
    messages: [{ role: 'user', content: '帮我查一下' }],
    send: async () => ({ text: '聊天模型回复', toolCalls: [] }),
    toolSend: async () => { throw new Error('专用模型挂了'); },
    finalSend: async () => ({ text: '不该走到', toolCalls: [] })
  });
  assert.equal(text, '聊天模型回复');
});

test('没配专用模型时全程聊天模型，行为不变', async () => {
  const orchestrator = loadOrchestrator([]);
  let calls = 0;
  const text = await orchestrator.run({
    chat,
    messages: [{ role: 'user', content: '你好' }],
    send: async () => { calls += 1; return { text: '回复', toolCalls: [] }; }
  });
  assert.equal(text, '回复');
  assert.equal(calls, 1);
});

function fakeElement() {
  return {
    innerHTML: '', textContent: '', className: '', value: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, addEventListener() {}, querySelector: () => null,
    querySelectorAll: () => [], focus() {}
  };
}

async function loadManager(savedSettings, mainApiConfig) {
  const elements = new Map();
  const document = {
    readyState: 'complete',
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, fakeElement());
      return elements.get(id);
    },
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const db = {
    mcpConnections: { toArray: async () => [] },
    mcpActivities: {
      orderBy: () => ({ reverse: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
      where: () => ({ below: () => ({ delete: async () => {} }) })
    },
    mcpSettings: { get: async () => savedSettings, put: async () => {} },
    mcpSecrets: { toArray: async () => [] }
  };
  const window = { document, db, state: { apiConfig: mainApiConfig }, crypto: {} };
  const context = vm.createContext({
    window, document, db, console, Intl, setTimeout, Date, Map, Set, Promise
  });
  window.window = window;
  vm.runInContext(fs.readFileSync(path.join(root, 'modules/mcp/manager.js'), 'utf8'), context);
  await new Promise(resolve => setTimeout(resolve, 10));
  return window.mcpManager;
}

test('专用地址/Key 留空时沿用主 API，只换模型就能用', async () => {
  const manager = await loadManager(
    { id: 'main', dedicatedApiEnabled: true, dedicatedApiUrl: '', dedicatedApiKey: '', dedicatedApiModel: 'quota-rich-model' },
    { proxyUrl: 'https://relay.example.com/v1', apiKey: 'main-key', model: 'chat-model' }
  );
  assert.deepEqual({ ...manager.getDedicatedApiConfig() }, {
    proxyUrl: 'https://relay.example.com', apiKey: 'main-key', model: 'quota-rich-model'
  });
  assert.equal(manager.getDedicatedApiStatus().inheritedUrl, true);
});

test('配了一半时状态说清缺什么，不静默回退', async () => {
  const manager = await loadManager(
    { id: 'main', dedicatedApiEnabled: true, dedicatedApiUrl: '', dedicatedApiKey: '', dedicatedApiModel: '' },
    { proxyUrl: 'https://aiplatform.googleapis.com', apiKey: 'vertex-key', model: 'gemini-4-carbon' }
  );
  const status = manager.getDedicatedApiStatus();
  assert.equal(status.ready, false);
  assert.equal(manager.getDedicatedApiConfig(), null);
  assert.ok(status.missing.some(item => item.includes('不能沿用')));
  assert.ok(status.missing.includes('模型'));
});

test('设置入口文案说清分工', () => {
  const src = fs.readFileSync(path.join(root, 'modules/mcp/manager.js'), 'utf8');
  assert.match(src, /MCP 时自动用专用模型/);
  assert.match(src, /最后写回复仍用原来的聊天模型/);
  assert.match(src, /已就绪：MCP 判断与工具循环用/);
});
