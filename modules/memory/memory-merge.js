// 合并记忆：把勾选的存档/其他线长期记忆补进当前线。
// 只合并记忆（日记式长期记忆、结构化记忆、普通记忆概况、变量/向量碎片，
// 群聊按成员），不碰聊天记录、人设和设置；不勾选的来源完全不动，
// 全新人设只要不勾就不会被合并污染。去重按内容归一化判定，
// 合并进来的条目标记 mergedFrom（来源时间段名），预览与实际合并共用同一套计划。
(function () {
  'use strict';
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  let seq = 0;
  const newId = prefix => `${prefix}-${Date.now()}-${(++seq).toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  // 从聊天或存档 data 里取出统一形状的记忆数据。
  function memoryDataOf(container) {
    const data = container?.data && typeof container.data === 'object' ? container.data : container;
    if (!data || typeof data !== 'object') return null;
    return {
      longTermMemory: Array.isArray(data.longTermMemory) ? data.longTermMemory : [],
      structuredMemory: data.structuredMemory || null,
      normalMemory: data.normalMemory || null,
      variableMemory: data.variableMemory || null,
      vectorMemory: data.vectorMemory || null,
      groupMemory: data.groupMemory || null
    };
  }

  function fragmentsOf(data) {
    const out = [];
    for (const frag of data?.variableMemory?.fragments || []) {
      if (frag && typeof frag.content === 'string' && frag.content.trim()) out.push(frag);
    }
    for (const frag of data?.vectorMemory?.fragments || []) {
      if (frag && typeof frag.content === 'string' && frag.content.trim()) out.push(frag);
    }
    for (const core of data?.vectorMemory?.coreMemories || []) {
      if (core && typeof core.content === 'string' && core.content.trim()) {
        out.push({ ...core, category: 'C', tags: ['核心设定'] });
      }
    }
    return out;
  }

  // 结构化记忆摊平成条目清单：{kind, key, text}，key 用于去重/合并定位。
  function structuredItems(mem) {
    const items = [];
    if (!mem || typeof mem !== 'object') return items;
    for (const [key, value] of Object.entries(mem.facts || {})) {
      items.push({ kind: 'fact', key, text: `${key}=${value}` });
    }
    for (const [month, value] of Object.entries(mem.events || {})) {
      for (const segment of String(value || '').split('|').map(s => s.trim()).filter(Boolean)) {
        items.push({ kind: 'event', key: month, text: segment });
      }
    }
    for (const text of mem.decisions || []) items.push({ kind: 'decision', key: '', text: String(text) });
    for (const text of mem.plans || []) items.push({ kind: 'plan', key: '', text: String(text) });
    for (const text of mem.emotions || []) items.push({ kind: 'emotion', key: '', text: String(text) });
    for (const segment of String(mem.relationship || '').split('→').map(s => s.trim()).filter(Boolean)) {
      items.push({ kind: 'relationship', key: '', text: segment });
    }
    for (const [code, list] of Object.entries(mem._custom || {})) {
      for (const text of list || []) items.push({ kind: 'custom', key: code, text: String(text) });
    }
    return items;
  }

  const KIND_LABELS = {
    diary: '长期记忆', fact: '事实', event: '事件', decision: '决定', plan: '计划',
    emotion: '情绪', relationship: '关系', custom: '自定义分类',
    normal: '记忆概况', fragment: '记忆碎片'
  };

  // 在一份记忆数据（target，会被就地修改）上合并一个来源，返回新增条目清单。
  // planOnly 时只算不改：先深拷贝 target 再跑同一逻辑，预览与实合并一致。
  function mergeData(target, source, sourceName, fingerprint) {
    const added = [];
    let skipped = 0;
    const push = (kind, text) => added.push({ kind, label: KIND_LABELS[kind] || kind, text, source: sourceName });

    // 1) 日记式长期记忆
    if (!Array.isArray(target.longTermMemory)) target.longTermMemory = [];
    const diaryKeys = new Set(target.longTermMemory.map(m => norm(m?.content)));
    const usedNormalIds = new Set(target.longTermMemory.map(m => m?.normalMemoryId).filter(Boolean));
    const normalIdMap = new Map(); // 来源 normalMemoryId -> 合并后条目
    for (const entry of source.longTermMemory || []) {
      const content = typeof entry?.content === 'string' ? entry.content : '';
      if (!content.trim()) continue;
      if (diaryKeys.has(norm(content))) {
        skipped++;
        const existing = target.longTermMemory.find(m => norm(m?.content) === norm(content));
        if (entry.normalMemoryId && existing) normalIdMap.set(entry.normalMemoryId, existing);
        continue;
      }
      const copy = clone(entry);
      copy.id = copy.id && !target.longTermMemory.some(m => m.id === copy.id) ? copy.id : newId('merged');
      if (copy.normalMemoryId && usedNormalIds.has(copy.normalMemoryId)) copy.normalMemoryId = newId('nm');
      if (copy.normalMemoryId) {
        usedNormalIds.add(copy.normalMemoryId);
        normalIdMap.set(entry.normalMemoryId, copy);
      }
      copy.mergedFrom = sourceName;
      target.longTermMemory.push(copy);
      diaryKeys.add(norm(content));
      push('diary', content);
    }
    target.longTermMemory.sort((a, b) => (Number(a?.timestamp) || 0) - (Number(b?.timestamp) || 0));

    // 2) 结构化记忆
    if (source.structuredMemory) {
      if (!target.structuredMemory || typeof target.structuredMemory !== 'object') {
        target.structuredMemory = { facts: {}, events: {}, decisions: [], plans: [], relationship: '', emotions: [], _customCategories: {}, _custom: {} };
      }
      const mem = target.structuredMemory;
      mem.facts = mem.facts || {}; mem.events = mem.events || {};
      mem.decisions = mem.decisions || []; mem.plans = mem.plans || []; mem.emotions = mem.emotions || [];
      mem._customCategories = mem._customCategories || {}; mem._custom = mem._custom || {};
      for (const [code, cat] of Object.entries(source.structuredMemory._customCategories || {})) {
        if (!mem._customCategories[code]) mem._customCategories[code] = clone(cat);
      }
      const seen = new Set(structuredItems(mem).map(item => `${item.kind}|${item.key}|${norm(item.text)}`));
      const factValues = key => String(mem.facts[key] || '').replace(/\((?:\d{8}|\d{6})\)$/, '')
        .split('+').map(v => norm(v)).filter(Boolean);
      for (const item of structuredItems(source.structuredMemory)) {
        const dedupKey = `${item.kind}|${item.key}|${norm(item.text)}`;
        if (item.kind === 'fact') {
          const value = item.text.slice(item.key.length + 1);
          const bare = value.replace(/\((?:\d{8}|\d{6})\)$/, '');
          const parts = bare.split('+').map(v => v.trim()).filter(Boolean);
          const fresh = parts.filter(part => !factValues(item.key).includes(norm(part)));
          if (!fresh.length) { skipped++; continue; }
          const date = (value.match(/\((\d{8}|\d{6})\)$/) || [])[1];
          const existing = String(mem.facts[item.key] || '').replace(/\((?:\d{8}|\d{6})\)$/, '');
          mem.facts[item.key] = [existing, ...fresh].filter(Boolean).join('+') + (date ? `(${date})` : '');
          push('fact', item.text);
          continue;
        }
        if (seen.has(dedupKey)) { skipped++; continue; }
        seen.add(dedupKey);
        if (item.kind === 'event') {
          mem.events[item.key] = mem.events[item.key] ? `${mem.events[item.key]}|${item.text}` : item.text;
        } else if (item.kind === 'decision') mem.decisions.push(item.text);
        else if (item.kind === 'plan') mem.plans.push(item.text);
        else if (item.kind === 'emotion') mem.emotions.push(item.text);
        else if (item.kind === 'relationship') {
          mem.relationship = mem.relationship ? `${mem.relationship}→${item.text}` : item.text;
        } else if (item.kind === 'custom') {
          if (!mem._custom[item.key]) mem._custom[item.key] = [];
          mem._custom[item.key].push(item.text);
        }
        push(item.kind, item.text);
      }
    }

    // 3) 普通记忆概况：条目引用来源的日记条目，引用能对上合并后的日记才带进来，
    //    对不上的不硬塞（概况失去证据会失效），计入跳过。
    const sourceNormal = source.normalMemory;
    if (sourceNormal && Array.isArray(sourceNormal.entries) && sourceNormal.entries.length) {
      if (!target.normalMemory || typeof target.normalMemory !== 'object') {
        target.normalMemory = { settings: {}, entries: [], journal: [], task: null };
      }
      const data = target.normalMemory;
      data.entries = Array.isArray(data.entries) ? data.entries : [];
      data.journal = Array.isArray(data.journal) ? data.journal : [];
      const texts = new Set(data.entries.map(e => `${norm(e.text)}|${e.status}`));
      const addedNormal = [];
      for (const entry of sourceNormal.entries) {
        if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) continue;
        if (texts.has(`${norm(entry.text)}|${entry.status}`)) { skipped++; continue; }
        const refs = [];
        let ok = Array.isArray(entry.sourceRefs) && entry.sourceRefs.length > 0;
        for (const ref of entry.sourceRefs || []) {
          const mapped = normalIdMap.get(ref?.id);
          if (!mapped || !mapped.normalMemoryId) { ok = false; break; }
          refs.push({
            id: mapped.normalMemoryId,
            signature: fingerprint ? fingerprint(mapped) : ref.signature
          });
        }
        if (!ok) { skipped++; continue; }
        const copy = { ...clone(entry), id: newId('nm-entry'), sourceRefs: refs, mergedFrom: sourceName };
        data.entries.push(copy);
        addedNormal.push(copy);
        texts.add(`${norm(entry.text)}|${entry.status}`);
        push('normal', entry.text);
      }
      if (addedNormal.length) {
        data.journal.push({
          id: newId('nm-journal'), date: Date.now(), action: 'import',
          addedIds: addedNormal.map(e => e.id),
          addedSignatures: addedNormal.map(e => ({ id: e.id, signature: JSON.stringify(e) })),
          removedEntries: [], note: `合并记忆：从「${sourceName}」补入${addedNormal.length}项概况`, undone: false
        });
      }
    }

    // 4) 变量/向量记忆碎片
    const sourceFragments = fragmentsOf(source);
    if (sourceFragments.length) {
      if (!target.variableMemory || typeof target.variableMemory !== 'object') {
        target.variableMemory = { fragments: [], settings: {}, stats: { totalFragments: 0, totalRecalls: 0, lastUpdated: 0 } };
      }
      const vm = target.variableMemory;
      vm.fragments = Array.isArray(vm.fragments) ? vm.fragments : [];
      const fragKeys = new Set(vm.fragments.map(f => norm(f?.content)));
      for (const frag of sourceFragments) {
        if (fragKeys.has(norm(frag.content))) { skipped++; continue; }
        const copy = clone(frag);
        copy.id = newId('merged-frag');
        copy.sourceMessageKeys = [];
        copy.sourceEvidence = [];
        copy.linkedMemories = [];
        copy.mergedFrom = sourceName;
        vm.fragments.push(copy);
        fragKeys.add(norm(frag.content));
        push('fragment', frag.content);
      }
      vm.stats = { ...(vm.stats || {}), totalFragments: vm.fragments.length, lastUpdated: Date.now() };
    }

    // 5) 群聊成员记忆（按成员 id 对位合并）
    if (source.groupMemory?.members && typeof source.groupMemory.members === 'object') {
      if (!target.groupMemory || typeof target.groupMemory !== 'object') target.groupMemory = { members: {} };
      target.groupMemory.members = target.groupMemory.members || {};
      for (const [memberId, memberData] of Object.entries(source.groupMemory.members)) {
        if (!memberData || typeof memberData !== 'object') continue;
        if (!target.groupMemory.members[memberId]) {
          target.groupMemory.members[memberId] = { name: memberData.name || '', longTermMemory: [], processed: {} };
        }
        const memberTarget = target.groupMemory.members[memberId];
        const memberSource = {
          longTermMemory: memberData.longTermMemory || [],
          structuredMemory: memberData.structuredMemory || null,
          normalMemory: null,
          variableMemory: memberData.variableMemory || null,
          vectorMemory: null,
          groupMemory: null
        };
        const label = memberData.name ? `${sourceName}·${memberData.name}` : sourceName;
        const result = mergeData(memberTarget, memberSource, label, fingerprint);
        added.push(...result.added);
        skipped += result.skipped;
      }
    }

    return { added, skipped };
  }

  // sources: [{name, data}]（data 为 memoryDataOf 的形状）
  // planOnly=true 时在深拷贝上演算，不动 target。
  function merge(target, sources, options = {}) {
    const work = options.planOnly ? clone(target) : target;
    const added = [];
    let skipped = 0;
    for (const source of sources || []) {
      if (!source?.data) continue;
      const result = mergeData(work, source.data, source.name || '未命名存档', options.fingerprint);
      added.push(...result.added);
      skipped += result.skipped;
    }
    return { added, skipped, target: work };
  }

  // 来源里一共有多少条记忆（选择列表上显示用）。
  function countOf(data) {
    if (!data) return 0;
    let count = (data.longTermMemory || []).filter(m => m?.content?.trim()).length;
    count += structuredItems(data.structuredMemory).length;
    count += (data.normalMemory?.entries || []).filter(e => e?.text?.trim()).length;
    count += fragmentsOf(data).length;
    for (const member of Object.values(data.groupMemory?.members || {})) {
      count += countOf({
        longTermMemory: member?.longTermMemory || [],
        structuredMemory: member?.structuredMemory || null,
        variableMemory: member?.variableMemory || null
      });
    }
    return count;
  }

  const api = { memoryDataOf, merge, countOf, structuredItems, fragmentsOf, KIND_LABELS };
  if (typeof window !== 'undefined') window.MemoryMerge = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
