const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const newRole = (id, originalName, settings = {}) => ({ id, originalName, name: originalName, groupId: 1, settings });
const copy = value => JSON.parse(JSON.stringify(value));

function fixture() {
  const a = newRole('a', '小远', { linkedWorldBookIds: ['shared', 'a-book'], identityLabel: '乐队' });
  const namesake = newRole('other', '小远', { identityLabel: '同学' });
  const b = newRole('b', '小言', { linkedWorldBookIds: ['shared'] });
  const c = newRole('c', '小宇', { linkedWorldBookIds: ['a-book'] });
  const group = { id: 'group', isGroup: true, members: [{ id: 'b', groupNickname: '同事小言' }, { id: 'c', originalName: '小宇' }], settings: {} };
  const shared = { id: 'shared', name: '街区', content: [{ comment: '大路', content: 'SHARED_MARKER' }] };
  const inherited = { id: 'a-book', name: '旧乐队', content: [
    { comment: '公开的事', content: 'PUBLIC_MARKER' },
    { comment: '独知的事', content: 'SECRET_MARKER' },
    { comment: '停用条目', enabled: false, content: 'DISABLED_MARKER' }
  ] };
  const additional = { id: 'manual', name: '往事', content: [{ content: 'MANUAL_MARKER' }] };
  const global = { id: 'global', name: '全局', isGlobal: true, content: [{ content: 'GLOBAL_MARKER' }] };
  const state = { chats: { a, other: namesake, b, c, group }, worldBooks: [shared, inherited, additional, global] };
  const window = { state };
  const context = vm.createContext({ window, crypto: globalThis.crypto });
  vm.runInContext(read('modules/character/identity.js'), context);
  vm.runInContext(read('modules/character/relationship-network.js'), context);
  return { network: window.CharacterNetwork, state, a, b, c, namesake, group, inherited, shared, additional };
}

test('角色人脉按绑定 ID 识别同名角色，跟随原书并保留手动选择', () => {
  const { network, state, a, b, namesake, additional } = fixture();
  const relation = network.create(a, '前同事');
  b.settings.characterNetwork = [relation];
  assert.deepEqual(copy(network.selection(relation).all), ['shared', 'a-book']);
  assert.deepEqual(copy(network.inferredFriends(b, [relation]).map(role => role.id)), [namesake.id, 'c']);
  a.settings.linkedWorldBookIds.push(additional.id);
  assert.deepEqual(copy(network.selection(relation).all), ['shared', 'a-book']);
  relation.ignored = ['a-book'];
  relation.followNew = true;
  assert.deepEqual(copy(network.selection(relation).all), ['shared', 'manual']);
  a.settings.linkedWorldBookIds = ['shared'];
  assert.deepEqual(copy(network.selection(relation).all), ['shared']);
  relation.extra = ['manual'];
  a.originalName = '改名后的小远';
  assert.match(network.describe(network.plan(b), b), /改名后的小远（角色 ID a）/);
  delete state.chats.a;
  assert.equal(network.plan(b).relations.length, 0);
  assert.equal(network.plan(b).skipped[0].reason, '待绑定角色');
});

test('请求只发送当前可见条目，一本书从多个来源选中时正文只出现一次', async () => {
  const { network, a, b, c, inherited } = fixture();
  const row = network.create(a, '朋友');
  row.excludedEntries = { 'a-book': [network.entries(inherited)[1].id] };
  row.extra = ['manual'];
  row.truth = '只写给用户自己的备注';
  const other = network.create(c, '同事');
  other.excludedEntries = row.excludedEntries;
  b.settings.characterNetwork = [row, other];
  const plan = network.plan(b);
  assert.deepEqual(copy(plan.effectiveBooks.get('shared').sources), ['当前聊天关联', '小言 → 小远 · 乐队']);
  assert.equal(plan.effectiveBooks.get('a-book').sources.length, 2);
  const base = '普通世界书 SHARED_MARKER';
  const actual = await network.complete(base, b, { baseline: base });
  for (const value of ['SHARED_MARKER', 'PUBLIC_MARKER', 'MANUAL_MARKER', '# 角色人脉']) {
    assert.equal(actual.split(value).length, 2, value);
  }
  assert.doesNotMatch(actual, /SECRET_MARKER|DISABLED_MARKER|自己的备注/);
  const custom = network.describe(plan, b);
  const finished = await network.complete('自定义开头\n' + custom, b);
  assert.equal(finished.split('# 角色人脉').length, 2);
  assert.match(finished, /SHARED_MARKER/);
  row.selected = [];
  row.extra = [];
  other.enabled = false;
  const none = await network.complete(base, b, { baseline: base });
  assert.match(none, /朋友/);
  assert.doesNotMatch(none, /PUBLIC_MARKER|MANUAL_MARKER/);
});

test('群聊覆盖按成员生效，独知关系及其世界书只放入明确指定成员的请求', async () => {
  const { network, a, b, c, group } = fixture();
  a.settings.aiPersona = 'B_PERSONA';
  b.settings.characterNetwork = [{ ...network.create(a, '私下是朋友'), knowledge: 'B_ONLY', personaSharing: { mode: 'all' } }];
  c.settings.characterNetwork = [{ ...network.create(a, '公众同事'), selected: [], visibility: 'public' }];
  assert.doesNotMatch(await network.complete('', group), /B_ONLY|B_PERSONA|私下是朋友|SECRET_MARKER/);
  assert.match(await network.complete('', group), /公众同事/);
  const directed = await network.complete('', group, { memberId: b.id });
  assert.match(directed, /B_ONLY/);
  assert.match(directed, /B_PERSONA/);
  assert.match(directed, /SECRET_MARKER/);
  assert.doesNotMatch(directed, /公众同事/);
  group.members[0].characterNetwork = [{ ...network.create(a, '本群主管'), selected: [], visibility: 'public' }];
  assert.match(await network.complete('', group, { members: [group.members[0]] }), /本群主管/);
  assert.doesNotMatch(await network.complete('', group, { memberId: b.id }), /B_ONLY|SECRET_MARKER/);
  group.members[0].characterNetwork[0].enabled = false;
  assert.doesNotMatch(await network.complete('', group, { memberId: b.id }), /本群主管|私下是朋友/);
});

test('角色描述须主动选择，所选段落跟随原文，并提示已经删掉的段落', async () => {
  const { network, a, b } = fixture();
  a.settings.aiPersona = '医院同事\r\n\r\n急诊医生\r\n秘密身份\r\n常去书店';
  const oldRow = { targetId: a.id, relation: '朋友' };
  b.settings.characterNetwork = [oldRow];
  assert.doesNotMatch(await network.complete('', b), /急诊医生|秘密身份/);

  const row = network.create(a, '朋友');
  row.selected = [];
  b.settings.characterNetwork = [row];
  assert.doesNotMatch(await network.complete('', b), /急诊医生|秘密身份/);
  row.personaSharing = { mode: 'all' };
  assert.match(await network.complete('', b), /急诊医生\n    秘密身份/);

  const [, occupation, , hobby] = network.personaParagraphs(a);
  row.personaSharing = { mode: 'selected', paragraphIds: [hobby.id, occupation.id] };
  const selected = await network.complete('', b);
  assert.match(selected, /急诊医生\n    常去书店/);
  assert.doesNotMatch(selected, /秘密身份/);

  network.setPersona(a.settings, '新段落\n医院同事\n\n外科医生\n秘密身份\n常去书店');
  assert.match(await network.complete('', b), /外科医生\n    常去书店/);
  network.setPersona(a.settings, '新段落\n医院同事\n秘密身份\n常去书店\n从未选过的资料');
  const plan = network.plan(b);
  assert.equal(plan.relations[0].persona, '常去书店');
  assert.ok(plan.skipped.some(item => item.reason.includes('请重新选择')));
  network.setPersona(a.settings, '新段落\n医院同事\n后来写的职业\n秘密身份\n常去书店');
  assert.doesNotMatch(await network.complete('', b), /后来写的职业/);
});

test('打包带走所选角色和条目，导入使用新 ID，描述模式保持待绑定', () => {
  const { network, state, a, b, inherited, shared } = fixture();
  network.setPersona(a.settings, '乐手\n好友知道的资料');
  const row = { ...network.create(a, '朋友'), truth: '本地备注' };
  row.personaSharing = { mode: 'selected', paragraphIds: [network.personaParagraphs(a)[1].id] };
  const excluded = network.entries(inherited)[1].id;
  row.excludedEntries = { 'a-book': [excluded] };
  b.settings.characterNetwork = [row];
  const detailsOnly = network.exportNetwork(b, [], [shared]);
  assert.equal(detailsOnly.relations[0].targetId, '');
  assert.equal(detailsOnly.relations[0].truth, '');
  assert.equal(detailsOnly.relations[0].personaSharing.mode, 'none');
  const exported = network.exportNetwork(b, [a.id], [shared]);
  assert.equal(exported.characters[0].id, a.id);
  assert.deepEqual(copy(exported.characters[0].history), []);
  assert.deepEqual(copy(exported.worldBooks.find(book => book.id === 'a-book').content.map(entry => entry.content)), ['PUBLIC_MARKER']);
  const settings = { characterNetwork: exported.relations };
  network.remapNetwork(settings, new Map([['a', 'new-a']]), new Map([['a-book', 'new-book']]));
  assert.equal(settings.characterNetwork[0].targetId, 'new-a');
  assert.deepEqual(copy(settings.characterNetwork[0].selected), ['new-book']);
  assert.deepEqual(copy(settings.characterNetwork[0].excludedEntries), { 'new-book': [excluded] });
  state.chats['new-a'] = { ...exported.characters[0], id: 'new-a' };
  assert.equal(network.plan({ ...b, settings }).relations[0].persona, '好友知道的资料');
});
