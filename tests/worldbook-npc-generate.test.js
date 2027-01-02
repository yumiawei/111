const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));

function fixture(modelText) {
  const chat = { id: 'char1', name: '谈天序', originalName: '谈天序',
    settings: { linkedWorldBookIds: ['book1'], myNickname: '安安',
      linkedWorldBookEntryExclusions: {} } };
  const book = { id: 'book1', name: '谈天序的设定集', content: [
    { comment: '家人', content: '谈天序的母亲沈兰是医生，性格温和。' },
    { comment: '朋友', content: '好友顾秉璋是世家子弟。' },
    { comment: '关掉的', enabled: false, content: '路人甲不该出现。' }
  ] };
  const state = { chats: { char1: chat }, worldBooks: [book], qzoneSettings: { nickname: '安安' } };
  const calls = [];
  const window = { state,
    GenerationAdjustments: { resolveApi: () => ({ proxyUrl: 'https://api.example.com', apiKey: 'k', model: 'm' }) } };
  const context = vm.createContext({ window, crypto: globalThis.crypto,
    isGeminiNativeUrl: () => false,
    getGeminiResponseText: data => data.choices[0].message.content,
    fetch: async (url, options) => {
      calls.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ choices: [{ message: { content: modelText } }] }) };
    } });
  vm.runInContext(read('modules/character/identity.js'), context);
  vm.runInContext(read('modules/character/relationship-network.js'), context);
  return { network: window.CharacterNetwork, chat, book, calls };
}

test('从世界书抽取 NPC：尊重关掉条目，排除本人和用户，容错解析 JSON', async () => {
  const { network, chat, calls } = fixture('```json\n[{"name":"沈兰","identity":"医生","relation":"母亲","personality":"温和"},' +
    '{"name":"谈天序","relation":"本人"},{"name":"安安","relation":"用户"},' +
    '{"名字":"顾秉璋","身份":"世家子弟","关系":"好友","性格":"清冷"},{"name":"沈兰","relation":"重复"}]\n```');
  const result = await network.extractNpcs(chat);
  assert.deepEqual(copy(result.candidates.map(c => c.name)), ['沈兰', '顾秉璋']);
  assert.equal(result.candidates[1].relation, '好友');
  assert.equal(result.bookCount, 1);
  assert.equal(result.entryCount, 2);
  const sent = calls[0].messages[1].content;
  assert.match(sent, /沈兰/);
  assert.doesNotMatch(sent, /路人甲/);
});

test('同名已有 NPC 只补绑定不重复建，persona 拼装完整', () => {
  const { network, chat } = fixture('[]');
  const planned = network.planNpcImport(
    [{ name: '沈兰', identity: '医生', relation: '母亲', personality: '温和' },
     { name: '顾秉璋', identity: '世家子弟', relation: '好友', personality: '清冷' }],
    [{ id: 7, name: '沈兰', associatedWith: [] }]);
  assert.equal(planned[0].existing.id, 7);
  assert.equal(planned[1].existing, null);
  assert.match(network.npcPersona(planned[1], chat), /身份：世家子弟\n与谈天序的关系：好友\n性格：清冷/);
});

test('没绑世界书时中文提示，不调模型', async () => {
  const { network, chat, calls } = fixture('[]');
  chat.settings.linkedWorldBookIds = [];
  await assert.rejects(() => network.extractNpcs(chat), /还没有绑定世界书/);
  assert.equal(calls.length, 0);
});

test('人脉页有从世界书生成 NPC 入口与预览勾选文案', () => {
  const ui = read('modules/character/relationship-network-ui.js');
  assert.match(ui, /从世界书生成 NPC/);
  assert.match(ui, /确认生成并绑定/);
  assert.match(ui, /已有同名 NPC，补全人设/);
  assert.match(ui, /人设约/);
  assert.match(ui, /associatedWith/);
});

test('人设带入世界书相关条目原文完整不截断，长条目也在', async () => {
  const long = '荣国桢' + '的往事细节。'.repeat(1500) + '最后一句不能丢。';
  const { network, chat, book } = fixture(JSON.stringify([
    { name: '荣国桢', aliases: ['荣先生'], identity: '合作伙伴', relation: '朋友', personality: '材料未提及' }]));
  book.content = [
    { comment: '荣国桢', keys: ['荣先生'], content: long },
    { comment: '生意往来', content: '谈天序与荣先生合伙开公司，荣国桢管账。' },
    { comment: '无关条目', content: '城里下雨了。' },
    { comment: '关掉的', enabled: false, content: '荣国桢的秘密不该带入。' }
  ];
  const result = await network.extractNpcs(chat);
  const candidate = result.candidates[0];
  assert.ok(candidate.persona.includes(long), '长条目原文完整');
  assert.match(candidate.persona, /最后一句不能丢/);
  assert.match(candidate.persona, /世界书原文 · 《谈天序的设定集》「荣国桢」/);
  assert.match(candidate.persona, /合伙开公司/);
  assert.doesNotMatch(candidate.persona, /城里下雨/);
  assert.doesNotMatch(candidate.persona, /秘密不该带入/);
  assert.doesNotMatch(candidate.persona, /材料未提及/);
  assert.equal(candidate.sources.length, 2);
  assert.ok(candidate.personaChars > 9000);
  // 已生成的短 NPC 同名重新生成：补全人设不重复建
  const planned = network.planNpcImport([candidate],
    [{ id: 9, name: '荣国桢', persona: '与谈天序的关系：朋友', avatar: 'a.png', npcGroupId: 3 }]);
  assert.equal(planned[0].existing.id, 9);
  assert.equal(planned[0].willComplete, true);
});
