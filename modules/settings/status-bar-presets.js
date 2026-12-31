// ========== 状况栏预设（独立管理） ==========
// 借 LEPhone 的状况栏预设形状：{ id, name, tagOpen, tagClose, prompt,
// worldbookIds, worldbookContent, regexScripts }。
// 预设库存 db.globalSettings 的 statusBarPresets（与 LEPhone 同名，
// 以后互导不用改名）；每条聊天在 settings.statusBar 里存一份快照，
// 不同线用不同状况栏，记忆库存档整包带走（见 capture/restore）。
// 选预设时把绑定的世界书真关联进这条聊天（关联世界书里能看到、
// 能逐条关），预设自带的世界书内容建一本「预设:名字」书关联；
// 预设带的渲染正则绑到这条聊天，状况栏照原样式渲染。
(function () {
  const DEFAULT_ID = 'sbpreset_default';

  function defaultPreset() {
    return {
      id: DEFAULT_ID,
      name: '默认',
      tagOpen: '[时间:',
      tagClose: ']',
      prompt: '每次回复末尾必须输出状况栏，格式：[时间: xx | 地点: xx | 当前服装:xx | 当前想法:xx | 当前场景: xx | 当前情绪: xx]，不可省略，不可修改格式，不要漏掉场景描写。',
      worldbookIds: [],
      worldbookContent: '',
      regexScripts: []
    };
  }

  function normalizePreset(raw, fallbackName) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || fallbackName || '未命名状况栏预设').trim() || '未命名状况栏预设';
    const prompt = typeof raw.prompt === 'string' ? raw.prompt : '';
    const tagOpen = typeof raw.tagOpen === 'string' && raw.tagOpen ? raw.tagOpen : '<status>';
    const tagClose = typeof raw.tagClose === 'string' && raw.tagClose ? raw.tagClose : '</status>';
    if (!prompt && !raw.worldbookContent && !(Array.isArray(raw.regexScripts) && raw.regexScripts.length)) {
      return null;
    }
    return {
      id: raw.id ? String(raw.id) : 'sbpreset_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      name,
      tagOpen,
      tagClose,
      prompt,
      worldbookIds: Array.isArray(raw.worldbookIds) ? raw.worldbookIds.map(String) : [],
      worldbookContent: typeof raw.worldbookContent === 'string' ? raw.worldbookContent : '',
      regexScripts: Array.isArray(raw.regexScripts) ? raw.regexScripts.filter(s => s && typeof s === 'object') : []
    };
  }

  // 上传文件解析：单个预设、预设数组、{ presets: [...] }、
  // { statusBarPresets: [...] } 都认（LEPhone 导出的就是这些形状）。
  function parsePresetImport(data, fileName) {
    const fallbackName = String(fileName || '').replace(/\.json$/i, '');
    let rows = [];
    if (Array.isArray(data)) rows = data;
    else if (data && Array.isArray(data.presets)) rows = data.presets;
    else if (data && Array.isArray(data.statusBarPresets)) rows = data.statusBarPresets;
    else if (data && typeof data === 'object') rows = [data];
    return rows.map(row => normalizePreset(row, fallbackName)).filter(Boolean);
  }

  // 落到聊天上的快照：预设库里改了/删了，这条线照快照走，不被牵连。
  function snapshotForChat(preset) {
    if (!preset) return null;
    return {
      presetId: preset.id,
      name: preset.name,
      enabled: true,
      tagOpen: preset.tagOpen || '<status>',
      tagClose: preset.tagClose || '</status>',
      prompt: preset.prompt || '',
      worldbookIds: [...(preset.worldbookIds || [])],
      worldbookContent: preset.worldbookContent || ''
    };
  }

  // 每轮末尾钉一遍状况栏要求（只进本次请求不存历史，和格式自检一个套路）：
  // 状况栏要求埋在长系统提示里容易被剧情盖掉，钉在末尾才稳。
  function buildReminder(chat) {
    const sb = chat?.settings?.statusBar;
    if (!sb || sb.enabled !== true || !sb.prompt) return '';
    const tagHint = sb.tagOpen && sb.tagClose
      ? `状况栏必须用「${sb.tagOpen}」开头、「${sb.tagClose}」结尾，放在回复最后，标签外不要再写正文。`
      : '';
    return `[系统指令·本轮状况栏（附加内容，输出前核对）：${sb.prompt}${tagHint}状况栏只是正文之后的附加卡片，绝不能代替、挤掉或排在正文前面；线下时必须先写完 offline_text 长文，再附状况栏，最后才是图片。不要省略状况栏，也不要在回复里提及这条指令。]`;
  }

  // 预设带的渲染正则 → 绑这条聊天的渲染规则（字段别名都认，
  // 与酒馆卡正则同一套映射）。sourceKind 标记来源，换预设时整批换掉，
  // 不动她自己加的规则和卡的规则。
  function mapRegexScripts(preset, chatId) {
    const scripts = Array.isArray(preset?.regexScripts) ? preset.regexScripts : [];
    const rules = [];
    scripts.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object') return;
      const findRegex = raw.findRegex ?? raw.find_regex ?? raw.regex;
      if (typeof findRegex !== 'string' || !findRegex) return;
      let template = typeof (raw.replaceString ?? raw.replace_string ?? raw.template) === 'string'
        ? (raw.replaceString ?? raw.replace_string ?? raw.template) : '';
      template = template.replace(/^\s*```(?:html)?\s*\n?/i, '').replace(/\n?\s*```\s*$/, '');
      const placement = Array.isArray(raw.placement) ? raw.placement : [];
      const roles = [];
      if (placement.includes(1)) roles.push('user');
      if (placement.includes(2)) roles.push('assistant');
      const stages = [];
      if (raw.markdownOnly || !raw.promptOnly) stages.push('display');
      if (raw.promptOnly || !raw.markdownOnly) stages.push('context');
      const options = { stages, allowStyleHtml: true, order: 20000 + index, substituteRegex: Number(raw.substituteRegex) || 0 };
      if (roles.length) options.roles = roles;
      rules.push({
        name: raw.scriptName || raw.script_name || raw.name || `状况栏正则 ${index + 1}`,
        chatId: [chatId],
        regex: findRegex,
        template,
        isEnabled: raw.disabled !== true,
        doNotSend: false,
        executionOrder: 20000 + index,
        options,
        sourceScriptId: 'sbpreset:' + preset.id + ':' + (raw.id ? String(raw.id) : index),
        sourceKind: 'status-bar-preset',
        trimStrings: Array.isArray(raw.trimStrings) ? raw.trimStrings : []
      });
    });
    return rules;
  }

  async function loadPresets() {
    let saved = [];
    try {
      const rec = await db.globalSettings.get('statusBarPresets');
      saved = rec && Array.isArray(rec.data) ? rec.data : [];
    } catch (e) { saved = []; }
    const normalized = saved.map(row => normalizePreset(row)).filter(Boolean)
      .filter(p => p.id !== DEFAULT_ID);
    return [defaultPreset(), ...normalized];
  }

  async function savePresets(presets) {
    const rows = (presets || []).filter(p => p.id !== DEFAULT_ID);
    await db.globalSettings.put({ id: 'statusBarPresets', data: rows });
  }

  // 预设自带的世界书内容建/更新一本「预设:名字」书，返回书 ID。
  async function ensurePresetBook(preset) {
    if (!preset.worldbookContent || !db.worldBooks) return null;
    const bookId = 'wb_sbpreset_' + preset.id;
    const existing = await db.worldBooks.get(bookId);
    const book = {
      id: bookId,
      name: '预设:' + preset.name,
      categoryId: existing?.categoryId ?? null,
      isGlobal: false,
      content: [{ comment: '状况栏预设世界书', content: preset.worldbookContent, enabled: true }]
    };
    await db.worldBooks.put(book);
    const inState = state.worldBooks?.find(b => String(b.id) === bookId);
    if (inState) Object.assign(inState, JSON.parse(JSON.stringify(book)));
    else state.worldBooks?.push(JSON.parse(JSON.stringify(book)));
    return bookId;
  }

  // 把预设应用到聊天（preset 为 null = 不使用状况栏预设）：
  // 快照落 settings.statusBar，绑的世界书关联进聊天，
  // 预设正则整批换绑。已关联的其它书不动；取消预设不摘书
  // （书可能她自己也在用，摘不摘她在关联世界书里自己定）。
  async function applyToChat(chat, preset) {
    chat.settings = chat.settings || {};
    if (!preset) {
      chat.settings.statusBar = null;
    } else {
      chat.settings.statusBar = snapshotForChat(preset);
      const linked = new Set((chat.settings.linkedWorldBookIds || []).map(String));
      const toLink = [...(preset.worldbookIds || [])];
      const presetBookId = await ensurePresetBook(preset);
      if (presetBookId) toLink.push(presetBookId);
      let changed = false;
      for (const id of toLink) {
        if (state.worldBooks?.some(b => String(b.id) === String(id)) && !linked.has(String(id))) {
          linked.add(String(id));
          changed = true;
        }
      }
      if (changed) chat.settings.linkedWorldBookIds = [...linked];
    }
    if (db.renderingRules) {
      const all = await db.renderingRules.toArray();
      for (const rule of all) {
        if (rule.sourceKind !== 'status-bar-preset') continue;
        const scope = (Array.isArray(rule.chatId) ? rule.chatId : [rule.chatId]).map(String);
        if (!scope.includes(String(chat.id))) continue;
        const rest = scope.filter(id => id !== String(chat.id));
        if (rest.length) await db.renderingRules.update(rule.id, { chatId: rest });
        else await db.renderingRules.delete(rule.id);
      }
      if (preset) {
        for (const rule of mapRegexScripts(preset, chat.id)) {
          await db.renderingRules.add(rule);
        }
      }
      window.invalidateRenderingRuleCache?.();
    }
    await db.chats.put(chat);
  }

  // 记忆库存档整包：当前快照 + 预设本体一起存，读档整包换回，
  // 不同线不同状况栏（有的线开、有的不开、样式各是各的）。
  async function capture(chat) {
    const sb = chat.settings?.statusBar || null;
    let preset = null;
    if (sb?.presetId) {
      const presets = await loadPresets();
      preset = presets.find(p => p.id === sb.presetId) || null;
      // 预设已被删：按聊天快照重建一份本体，读档后还能用。
      if (!preset && sb.enabled) {
        preset = normalizePreset({
          id: sb.presetId, name: sb.name, tagOpen: sb.tagOpen, tagClose: sb.tagClose,
          prompt: sb.prompt, worldbookIds: sb.worldbookIds, worldbookContent: sb.worldbookContent
        });
      }
    }
    return { statusBar: sb ? JSON.parse(JSON.stringify(sb)) : null, preset };
  }

  // 读档换回。预设同 ID 内容没变用原物；被删了按快照补回库里；
  // 同 ID 内容变了（别的线改过共用预设）另存副本，不覆盖别的线。
  // bookIdMap 是世界书整包恢复时的 ID 重映射，绑的书跟着对上。
  async function restore(chat, bundle, bookIdMap) {
    if (!bundle) return;
    chat.settings = chat.settings || {};
    const sb = bundle.statusBar ? JSON.parse(JSON.stringify(bundle.statusBar)) : null;
    if (!sb || sb.enabled !== true) {
      chat.settings.statusBar = null;
      return;
    }
    let preset = bundle.preset ? normalizePreset(bundle.preset) : null;
    if (preset) {
      const presets = await loadPresets();
      const sameContent = (a, b) => JSON.stringify({ ...a, id: '' }) === JSON.stringify({ ...b, id: '' });
      const existing = presets.find(p => p.id === preset.id);
      if (existing && sameContent(existing, preset)) {
        preset = existing;
      } else if (!existing) {
        if (preset.id !== DEFAULT_ID) await savePresets([...presets, preset]);
      } else {
        let copy = presets.find(p => p.id !== preset.id && sameContent(p, preset));
        if (!copy) {
          copy = { ...preset, id: 'sbpreset_archive_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) };
          await savePresets([...presets, copy]);
        }
        preset = copy;
      }
      sb.presetId = preset.id;
      sb.name = preset.name;
      // 绑的世界书 ID 按整包恢复的重映射对上，再真关联进聊天。
      const remapped = (preset.worldbookIds || []).map(id =>
        (bookIdMap && (bookIdMap[String(id)] ?? bookIdMap[id])) || id);
      preset = { ...preset, worldbookIds: remapped };
      sb.worldbookIds = remapped;
    }
    chat.settings.statusBar = sb;
    if (preset) {
      // applyToChat 会按预设重写快照并关联书/换绑正则，与上面一致。
      await applyToChat(chat, preset);
    }
  }

  // ===== 设置页 UI =====
  let uiBound = false;

  function currentChat() {
    return state.activeChatId ? state.chats[state.activeChatId] : null;
  }

  async function renderSelect(chat) {
    const sel = document.getElementById('status-bar-preset-select');
    if (!sel || !chat) return;
    const presets = await loadPresets();
    const sb = chat.settings?.statusBar;
    sel.innerHTML = '<option value="">-- 不使用状况栏预设 --</option>';
    presets.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    });
    if (sb?.enabled && sb.presetId) {
      if (!presets.some(p => p.id === sb.presetId)) {
        const opt = document.createElement('option');
        opt.value = sb.presetId;
        opt.textContent = (sb.name || '状况栏预设') + '（库里已删，这条线照快照用）';
        sel.appendChild(opt);
      }
      sel.value = sb.presetId;
    } else {
      sel.value = '';
    }
    updateBoundSummary(chat, presets);
  }

  function updateBoundSummary(chat, presets) {
    const el = document.getElementById('status-bar-preset-bound');
    if (!el) return;
    const sb = chat.settings?.statusBar;
    if (!sb?.enabled) {
      el.textContent = '选一个预设，这条线每轮回复末尾就会带状况栏；预设绑的世界书会自动关联进来。';
      return;
    }
    const preset = (presets || []).find(p => p.id === sb.presetId);
    const bookNames = (sb.worldbookIds || [])
      .map(id => state.worldBooks?.find(b => String(b.id) === String(id))?.name)
      .filter(Boolean);
    const parts = [`当前：${sb.name || preset?.name || '状况栏预设'}`];
    if (bookNames.length) parts.push(`绑世界书：${bookNames.join('、')}`);
    if (sb.worldbookContent) parts.push('带预设世界书内容（已关联「预设:' + (sb.name || '') + '」）');
    if (preset?.regexScripts?.length) parts.push(`带 ${preset.regexScripts.length} 条渲染正则`);
    el.textContent = parts.join('；');
  }

  async function refreshWorldBookDom(chat) {
    // 选预设自动关联了书，世界书勾选列表要同步，不然保存设置时
    // 按旧勾选收集会把刚关联的书又摘掉。
    const container = document.getElementById('world-book-checkboxes-container');
    if (!container || !window.renderWorldBookSelection) return;
    const [categories, books] = await Promise.all([
      db.worldBookCategories.toArray(),
      db.worldBooks.toArray()
    ]);
    window.renderWorldBookSelection(container, categories, books, chat);
    window.updateWorldBookSelectionDisplay?.();
  }

  function openEditor(preset, isNew) {
    document.getElementById('status-bar-preset-editor')?.remove();
    const books = state.worldBooks || [];
    const modal = document.createElement('div');
    modal.id = 'status-bar-preset-editor';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;z-index:100002;padding:16px;box-sizing:border-box;';
    const boundIds = new Set((preset.worldbookIds || []).map(String));
    modal.innerHTML = `
      <div style="background:var(--card-bg,#fff);color:var(--text-primary,#222);width:100%;max-width:420px;max-height:88vh;overflow-y:auto;border-radius:16px;padding:18px;box-sizing:border-box;">
        <div style="font-size:17px;font-weight:600;text-align:center;margin-bottom:12px;">${isNew ? '新建状况栏预设' : '编辑状况栏预设'}</div>
        <label style="font-size:13px;color:var(--text-secondary,#888);">名字</label>
        <input id="sbp-name" type="text" style="width:100%;box-sizing:border-box;padding:9px;margin:4px 0 10px;border:1px solid var(--border-color,#ddd);border-radius:8px;background:transparent;color:inherit;">
        <div style="display:flex;gap:10px;">
          <div style="flex:1;"><label style="font-size:13px;color:var(--text-secondary,#888);">开始标签</label>
          <input id="sbp-tag-open" type="text" style="width:100%;box-sizing:border-box;padding:9px;margin:4px 0 10px;border:1px solid var(--border-color,#ddd);border-radius:8px;background:transparent;color:inherit;"></div>
          <div style="flex:1;"><label style="font-size:13px;color:var(--text-secondary,#888);">结束标签</label>
          <input id="sbp-tag-close" type="text" style="width:100%;box-sizing:border-box;padding:9px;margin:4px 0 10px;border:1px solid var(--border-color,#ddd);border-radius:8px;background:transparent;color:inherit;"></div>
        </div>
        <label style="font-size:13px;color:var(--text-secondary,#888);">状况栏提示词（每轮发给模型的要求）</label>
        <textarea id="sbp-prompt" rows="5" style="width:100%;box-sizing:border-box;padding:9px;margin:4px 0 10px;border:1px solid var(--border-color,#ddd);border-radius:8px;background:transparent;color:inherit;"></textarea>
        <label style="font-size:13px;color:var(--text-secondary,#888);">绑世界书（选这个预设时自动关联进聊天）</label>
        <div id="sbp-books" style="max-height:160px;overflow-y:auto;border:1px solid var(--border-color,#ddd);border-radius:8px;padding:6px 10px;margin:4px 0 10px;">
          ${books.length ? '' : '<div style="color:var(--text-secondary,#888);font-size:13px;padding:6px 0;">还没有世界书</div>'}
        </div>
        <label style="font-size:13px;color:var(--text-secondary,#888);">预设自带世界书内容（可选，会建一本「预设:名字」书关联）</label>
        <textarea id="sbp-wb-content" rows="3" style="width:100%;box-sizing:border-box;padding:9px;margin:4px 0 14px;border:1px solid var(--border-color,#ddd);border-radius:8px;background:transparent;color:inherit;"></textarea>
        <div style="display:flex;gap:10px;">
          <button type="button" id="sbp-cancel" style="flex:1;padding:11px;border:none;border-radius:10px;background:var(--hover-bg,#f0f0f0);color:inherit;cursor:pointer;">取消</button>
          <button type="button" id="sbp-save" style="flex:1;padding:11px;border:none;border-radius:10px;background:var(--accent-color,#ff7eb6);color:#fff;font-weight:600;cursor:pointer;">保存预设</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.querySelector('#sbp-name').value = preset.name || '';
    modal.querySelector('#sbp-tag-open').value = preset.tagOpen || '';
    modal.querySelector('#sbp-tag-close').value = preset.tagClose || '';
    modal.querySelector('#sbp-prompt').value = preset.prompt || '';
    modal.querySelector('#sbp-wb-content').value = preset.worldbookContent || '';
    const booksEl = modal.querySelector('#sbp-books');
    books.forEach(book => {
      const label = document.createElement('label');
      label.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 0;cursor:pointer;font-size:14px;';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = String(book.id);
      box.checked = boundIds.has(String(book.id));
      const span = document.createElement('span');
      span.textContent = book.name || '未命名世界书';
      label.append(box, span);
      booksEl.appendChild(label);
    });
    modal.querySelector('#sbp-cancel').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelector('#sbp-save').addEventListener('click', async () => {
      const edited = normalizePreset({
        ...preset,
        name: modal.querySelector('#sbp-name').value,
        tagOpen: modal.querySelector('#sbp-tag-open').value,
        tagClose: modal.querySelector('#sbp-tag-close').value,
        prompt: modal.querySelector('#sbp-prompt').value,
        worldbookContent: modal.querySelector('#sbp-wb-content').value,
        worldbookIds: Array.from(booksEl.querySelectorAll('input:checked')).map(cb => cb.value)
      });
      if (!edited) {
        await showCustomAlert('还不能保存', '名字和状况栏提示词至少填一个哦。');
        return;
      }
      const presets = await loadPresets();
      const idx = presets.findIndex(p => p.id === edited.id);
      if (idx >= 0) presets[idx] = edited;
      else presets.push(edited);
      await savePresets(presets);
      modal.remove();
      const chat = currentChat();
      if (chat) {
        // 正在用这个预设的线，编辑完立刻按新版生效。
        if (chat.settings?.statusBar?.presetId === edited.id) {
          await applyToChat(chat, edited);
          await refreshWorldBookDom(chat);
        }
        await renderSelect(chat);
      }
      showToast('状况栏预设已保存');
    });
  }

  function bindUi() {
    if (uiBound) return;
    const sel = document.getElementById('status-bar-preset-select');
    if (!sel) return;
    uiBound = true;

    sel.addEventListener('change', async () => {
      const chat = currentChat();
      if (!chat) return;
      const presets = await loadPresets();
      const preset = presets.find(p => p.id === sel.value) || null;
      await applyToChat(chat, preset);
      await refreshWorldBookDom(chat);
      await renderSelect(chat);
      showToast(preset ? `已用状况栏预设《${preset.name}》` : '已不用状况栏预设');
    });

    document.getElementById('status-bar-preset-new-btn')?.addEventListener('click', () => {
      openEditor({ ...defaultPreset(), id: 'sbpreset_' + Date.now(), name: '' }, true);
    });

    document.getElementById('status-bar-preset-edit-btn')?.addEventListener('click', async () => {
      const presets = await loadPresets();
      const preset = presets.find(p => p.id === sel.value);
      if (!preset) {
        await showCustomAlert('先选一个预设', '在上面选好要编辑的状况栏预设再点编辑哦。');
        return;
      }
      if (preset.id === DEFAULT_ID) {
        // 默认预设不直接改，复制一份编辑，免得改坏了回不去。
        openEditor({ ...preset, id: 'sbpreset_' + Date.now(), name: preset.name + '（副本）' }, true);
        return;
      }
      openEditor(preset, false);
    });

    document.getElementById('status-bar-preset-delete-btn')?.addEventListener('click', async () => {
      const presets = await loadPresets();
      const preset = presets.find(p => p.id === sel.value);
      if (!preset) {
        await showCustomAlert('先选一个预设', '在上面选好要删除的状况栏预设再点删除哦。');
        return;
      }
      if (preset.id === DEFAULT_ID) {
        await showCustomAlert('默认预设不能删', '默认的留着当底子，可以编辑它复制一份自己的。');
        return;
      }
      const confirmed = await showCustomConfirm('删除状况栏预设',
        `确定要删除《${preset.name}》吗？\n正在用它的聊天会照已存的快照继续用，不受影响。`,
        { confirmButtonClass: 'btn-danger' });
      if (!confirmed) return;
      await savePresets(presets.filter(p => p.id !== preset.id));
      const chat = currentChat();
      if (chat) await renderSelect(chat);
      showToast('状况栏预设已删除');
    });

    document.getElementById('status-bar-preset-download-btn')?.addEventListener('click', async () => {
      const presets = await loadPresets();
      const preset = presets.find(p => p.id === sel.value);
      if (!preset) {
        await showCustomAlert('先选一个预设', '在上面选好要下载的状况栏预设再点下载哦。');
        return;
      }
      const blob = new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = preset.name.replace(/[\\/:*?"<>|]/g, '_') + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const uploadInput = document.getElementById('status-bar-preset-upload-input');
    document.getElementById('status-bar-preset-upload-btn')?.addEventListener('click', () => uploadInput?.click());
    uploadInput?.addEventListener('change', async event => {
      const files = Array.from(event.target.files || []);
      event.target.value = null;
      if (!files.length) return;
      try {
        const presets = await loadPresets();
        let added = 0;
        for (const file of files) {
          const text = await file.text();
          const rows = parsePresetImport(JSON.parse(text), file.name);
          for (const row of rows) {
            const existing = presets.find(p => p.id === row.id);
            if (existing && JSON.stringify(existing) === JSON.stringify(row)) continue;
            if (existing) row.id = 'sbpreset_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
            presets.push(row);
            added++;
          }
        }
        if (!added) {
          await showCustomAlert('没导入到预设', '文件里没找到状况栏预设（要有 prompt 提示词才行）。');
          return;
        }
        await savePresets(presets);
        const chat = currentChat();
        if (chat) await renderSelect(chat);
        showToast(`已导入 ${added} 个状况栏预设`);
      } catch (error) {
        console.error('状况栏预设导入失败:', error);
        await showCustomAlert('导入失败', `无法解析预设文件。\n错误: ${error.message}`);
      }
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindUi);
    else bindUi();
  }

  window.StatusBarPresets = {
    DEFAULT_ID, defaultPreset, normalizePreset, parsePresetImport,
    snapshotForChat, buildReminder, mapRegexScripts,
    loadPresets, savePresets, applyToChat, capture, restore, renderSelect
  };
  window.buildStatusBarReminder = buildReminder;
})();
// ========== 状况栏预设结束 ==========
