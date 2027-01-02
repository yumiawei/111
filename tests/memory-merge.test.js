const test = require('node:test');
const assert = require('node:assert/strict');
const MM = require('../modules/memory/memory-merge.js');

const fingerprint = m => JSON.stringify([m.content, m.normalMemorySource || null]);

function target() {
  return {
    longTermMemory: [{ id: 'a', content: '初识：雨天借伞', timestamp: 100, normalMemoryId: 'nm-a' }],
    structuredMemory: {
      facts: { 喜好: '辣(20260101)' }, events: { '202601': '[01]初见' },
      decisions: [], plans: [], relationship: '初识(20260101)', emotions: [],
      _customCategories: {}, _custom: {}
    },
    normalMemory: { settings: {}, entries: [], journal: [], task: null },
    variableMemory: { fragments: [{ id: 'f1', content: '她怕打雷' }], stats: {} }
  };
}
function source() {
  return {
    name: '恋爱期',
    data: {
      longTermMemory: [
        { id: 'a', content: '初识：雨天借伞', timestamp: 100, normalMemoryId: 'nm-a' },
        { id: 'b', content: '恋爱：一起看海', timestamp: 200, normalMemoryId: 'nm-b', normalMemorySource: { chatId: 'x' } }
      ],
      structuredMemory: {
        facts: { 喜好: '辣+甜点(20260202)', 住址: '武昌(20260202)' },
        events: { '202601': '[01]初见|[15]约会' },
        decisions: ['[20260202]同居'], plans: [], relationship: '初识(20260101)→恋爱(20260202)',
        emotions: [], _customCategories: { X: { name: '小秘密' } }, _custom: { X: ['[20260202]怕黑'] }
      },
      normalMemory: {
        entries: [
          { id: 'e1', text: '已经在一起了', status: 'active', sourceRefs: [{ id: 'nm-b', signature: 'old' }] },
          { id: 'e2', text: '证据对不上', status: 'active', sourceRefs: [{ id: 'missing', signature: 'old' }] }
        ], journal: []
      },
      variableMemory: { fragments: [{ id: 'f1', content: '她怕打雷' }, { id: 'f2', content: '喜欢粉色裙子', embedding: [1] }] },
      vectorMemory: null, groupMemory: null
    }
  };
}

test('合并去重补满并标来源', () => {
  const chat = target();
  const { added, skipped } = MM.merge(chat, [source()], { fingerprint });
  assert.equal(chat.longTermMemory.length, 2);
  assert.equal(chat.longTermMemory[1].mergedFrom, '恋爱期');
  assert.equal(chat.structuredMemory.facts['喜好'], '辣+甜点(20260202)');
  assert.equal(chat.structuredMemory.facts['住址'], '武昌(20260202)');
  assert.equal(chat.structuredMemory.events['202601'], '[01]初见|[15]约会');
  assert.equal(chat.structuredMemory.relationship, '初识(20260101)→恋爱(20260202)');
  assert.deepEqual(chat.structuredMemory._custom.X, ['[20260202]怕黑']);
  assert.equal(chat.variableMemory.fragments.length, 2);
  assert.equal(chat.variableMemory.fragments[1].mergedFrom, '恋爱期');
  assert.ok(added.every(item => item.source === '恋爱期'));
  assert.ok(skipped >= 4); // 重复日记/事实值/事件/关系段/碎片/证据对不上的概况
});

test('普通概况引用重映射到合并后的日记', () => {
  const chat = target();
  MM.merge(chat, [source()], { fingerprint });
  assert.equal(chat.normalMemory.entries.length, 1);
  const entry = chat.normalMemory.entries[0];
  const diary = chat.longTermMemory.find(m => m.content.includes('看海'));
  assert.equal(entry.sourceRefs[0].id, diary.normalMemoryId);
  assert.equal(entry.sourceRefs[0].signature, fingerprint(diary));
  assert.equal(chat.normalMemory.journal.length, 1);
});

test('预览不改原数据，不勾不合并', () => {
  const chat = target();
  const before = JSON.stringify(chat);
  const plan = MM.merge(MM.memoryDataOf(chat), [source()], { planOnly: true, fingerprint });
  assert.ok(plan.added.length > 0);
  assert.equal(JSON.stringify(chat), before);
  const none = MM.merge(chat, [], { fingerprint });
  assert.equal(none.added.length, 0);
  assert.equal(JSON.stringify(chat), before);
});

test('重复合并第二次没有新条目', () => {
  const chat = target();
  MM.merge(chat, [source()], { fingerprint });
  const again = MM.merge(chat, [source()], { fingerprint });
  assert.equal(again.added.length, 0);
});

test('群聊按成员合并，countOf 计数', () => {
  const chat = { longTermMemory: [], groupMemory: { members: { m1: { name: '甲', longTermMemory: [], processed: {} } } } };
  const src = { name: '群存档', data: { longTermMemory: [], groupMemory: { members: { m1: { name: '甲', longTermMemory: [{ content: '甲的记忆', timestamp: 1 }] }, m2: { name: '乙', longTermMemory: [{ content: '乙的记忆', timestamp: 2 }] } } } } };
  assert.equal(MM.countOf(src.data), 2);
  const { added } = MM.merge(chat, [src], {});
  assert.equal(added.length, 2);
  assert.equal(chat.groupMemory.members.m1.longTermMemory[0].mergedFrom, '群存档·甲');
  assert.equal(chat.groupMemory.members.m2.longTermMemory[0].content, '乙的记忆');
});

test('memoryDataOf 认存档形状', () => {
  const data = MM.memoryDataOf({ name: '暧昧期', data: { longTermMemory: [{ content: 'x' }] } });
  assert.equal(data.longTermMemory.length, 1);
  assert.equal(MM.countOf(data), 1);
});
