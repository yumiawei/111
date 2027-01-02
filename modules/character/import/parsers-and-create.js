  function parsePngForTavernData(arrayBuffer) {
    return new Promise((resolve, reject) => {
      const view = new DataView(arrayBuffer);

      if (view.getUint32(0) !== 0x89504E47 || view.getUint32(4) !== 0x0D0A1A0A) {
        return reject(new Error("文件不是一个有效的PNG。"));
      }

      let offset = 8;
      const decoder = new TextDecoder();

      while (offset < view.byteLength) {
        const length = view.getUint32(offset);
        const type = decoder.decode(arrayBuffer.slice(offset + 4, offset + 8));

        if (type === 'tEXt') {
          const data = new Uint8Array(arrayBuffer, offset + 8, length);
          const nullSeparatorIndex = data.indexOf(0);
          if (nullSeparatorIndex !== -1) {
            const key = decoder.decode(data.slice(0, nullSeparatorIndex));
            if (key === 'chara') {
              const value = decoder.decode(data.slice(nullSeparatorIndex + 1));
              try {





                const binaryString = atob(value);


                const bytes = new Uint8Array(binaryString.length);
                for (let i = 0; i < binaryString.length; i++) {
                  bytes[i] = binaryString.charCodeAt(i);
                }



                const decodedData = new TextDecoder('utf-8').decode(bytes);



                resolve(JSON.parse(decodedData));
                return;
              } catch (e) {
                return reject(new Error("在PNG中找到角色数据，但解码或解析失败。错误: " + e.message));
              }
            }
          }
        }


        offset += 4 + 4 + length + 4;
      }

      reject(new Error("在PNG文件中未找到有效的Tavern AI角色数据(chara chunk)。"));
    });
  }





  // 世界书条目可能是数组，也可能是酒馆世界信息那种 {"0":{...},"1":{...}} 对象；
  // 书本身可能挂在多个位置（character_book/lorebook/world_info/extensions 里），
  // 以前只取第一个命中的数组、其余全丢，导入看着就不全。现在全部候选合并去重。
  function worldBookEntryList(book) {
    if (!book) return [];
    const entries = Array.isArray(book) ? book : book.entries;
    if (Array.isArray(entries)) return entries;
    if (entries && typeof entries === 'object') {
      return Object.keys(entries).sort((a, b) => (Number(a) || 0) - (Number(b) || 0)).map(k => entries[k]);
    }
    return [];
  }
  function findWorldBookEntries(cardData) {
    const data = cardData.data || {};
    const candidates = [
      data.character_book, cardData.character_book,
      data.extensions?.character_book, cardData.extensions?.character_book,
      data.lorebook, cardData.lorebook,
      data.world_info, cardData.world_info,
      data.char_book, cardData.char_book,
      data.extensions?.worldbook, cardData.extensions?.worldbook,
      data.extensions?.lorebook, cardData.extensions?.lorebook,
      data.extensions?.world_info, cardData.extensions?.world_info
    ];
    const seenBooks = new Set();
    const merged = [];
    const seenEntries = new Set();
    for (const book of candidates) {
      if (!book || seenBooks.has(book)) continue;
      seenBooks.add(book);
      for (const entry of worldBookEntryList(book)) {
        if (!entry || typeof entry !== 'object') continue;
        const fingerprint = JSON.stringify([entry.comment || entry.name || '', entry.content || entry.text || '', entry.keys || entry.key || '']);
        if (seenEntries.has(fingerprint)) continue;
        seenEntries.add(fingerprint);
        merged.push(entry);
      }
    }
    return merged.length ? merged : null;
  }
  function normalizeWorldBookEntries(entries) {
    const splitKeys = value => {
      if (Array.isArray(value)) return value.flatMap(splitKeys);
      if (typeof value === 'string') return value.split(/[,，、\n]/).map(k => k.trim()).filter(Boolean);
      return value == null ? [] : [String(value)];
    };
    return (entries || [])
      .filter(entry => entry && typeof entry === 'object')
      .map(entry => {
        const content = typeof entry.content === 'string' ? entry.content
          : typeof entry.text === 'string' ? entry.text
          : typeof entry.value === 'string' ? entry.value : '';
        return {
          keys: [...new Set([...splitKeys(entry.keys), ...splitKeys(entry.key), ...splitKeys(entry.secondary_keys), ...splitKeys(entry.keysecondary)])],
          comment: entry.comment || entry.name || entry.title || '',
          content: content.replace(/<memory>|<\/memory>/g, '').trim(),
          // 关闭的条目也必须导入，只是不参与上下文注入。
          enabled: typeof entry.enabled === 'boolean' ? entry.enabled
            : entry.disable !== true && entry.disabled !== true,
          constant: entry.constant === true,
          order: Number.isFinite(entry.insertion_order) ? entry.insertion_order
            : Number.isFinite(entry.order) ? entry.order : undefined
        };
      })
      // 有内容/备注/触发词的都保留，空壳才丢，别把条目数吃掉。
      .filter(entry => entry.content || entry.comment || entry.keys.length);
  }
  // 卡内世界书导入：更新已有角色时必须复用原来那本原地覆盖（existingBook），
  // 以前每次都新建一本、旧的只取消关联，列表里同名设定集越堆越多。
  // 复用同一 id，逐条勾选（按 bookId 记的排除/包含表）天然保留；
  // 分类/置顶/全局等用户整理状态也保留，只换条目内容。
  // 新建时打上来源标记（sourceKind/sourceChatId/sourceChatName），
  // 以后认「这本是哪个角色的」不用只靠书名猜，同名不同角色不会误合并。
  async function importCardWorldBook(cardData, name, options = {}) {
    const structuredEntries = normalizeWorldBookEntries(findWorldBookEntries(cardData));
    if (!structuredEntries.length) return null;
    const now = Date.now();
    if (options.existingBook) {
      const book = {
        ...options.existingBook,
        name: `${name}的设定集`,
        content: structuredEntries,
        updatedAt: now,
        sourceKind: 'tavern-card',
        sourceChatName: name,
        sourceChatId: options.chatId || options.existingBook.sourceChatId || null
      };
      await db.worldBooks.put(book);
      const index = state.worldBooks.findIndex(wb => String(wb.id) === String(book.id));
      if (index >= 0) state.worldBooks[index] = book;
      else state.worldBooks.push(book);
      return book;
    }
    const book = {
      id: 'wb_' + now + '_' + Math.random().toString(36).slice(2, 8),
      createdAt: now,
      updatedAt: now,
      name: `${name}的设定集`,
      content: structuredEntries,
      categoryId: null,
      sourceKind: 'tavern-card',
      sourceChatName: name,
      sourceChatId: options.chatId || null
    };
    await db.worldBooks.add(book);
    state.worldBooks.push(book);
    return book;
  }
  // 给这个角色挑要复用的旧设定集：优先来源标记指向本聊天的，
  // 其次本聊天已关联的同名设定集。只认「关联在本聊天上」的，
  // 没关联的同名书可能是别的同名角色的，绝不拿来覆盖。
  function pickReusableCardBook(chat, name) {
    const bookName = `${name}的设定集`;
    const bySource = state.worldBooks.find(wb => wb.sourceChatId && String(wb.sourceChatId) === String(chat.id));
    if (bySource) return bySource;
    const linked = Array.isArray(chat.settings?.linkedWorldBookIds) ? chat.settings.linkedWorldBookIds : [];
    const linkedBooks = linked
      .map(id => state.worldBooks.find(wb => String(wb.id) === String(id)))
      .filter(Boolean);
    const linkedSameName = linkedBooks.find(wb => wb.name === bookName);
    if (linkedSameName) return linkedSameName;
    // 关联丢了时复用没被任何角色关联、也无来源标记的同名孤本，
    // 不然每次更新都新建一本（她实机谈天序 3 本变 4 本就是这么堆的）。
    const anyLinkedIds = new Set();
    Object.values(state.chats || {}).forEach(other => {
      (Array.isArray(other?.settings?.linkedWorldBookIds) ? other.settings.linkedWorldBookIds : [])
        .forEach(id => anyLinkedIds.add(String(id)));
    });
    return state.worldBooks
      .filter(wb => wb.name === bookName && !wb.sourceChatId && !anyLinkedIds.has(String(wb.id)))
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))[0] || null;
  }
  // 选了合并时保留哪一本：优先本角色复用本；没有就挑被关联最多、
  // 最近更新的同名本原地覆盖，绝不为了合并再新建一本。
  function pickMergeKeeperBook(chat, name) {
    const reusable = pickReusableCardBook(chat, name);
    if (reusable) return reusable;
    const bookName = `${name}的设定集`;
    const linkCount = id => Object.values(state.chats || {}).filter(other =>
      (Array.isArray(other?.settings?.linkedWorldBookIds) ? other.settings.linkedWorldBookIds : [])
        .some(linked => String(linked) === String(id))).length;
    return state.worldBooks.filter(wb => wb.name === bookName)
      .sort((a, b) => linkCount(b.id) - linkCount(a.id)
        || (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))[0] || null;
  }
  // 把重复本上记的逐条勾选并进保留本（并集），合并/去重时勾选不丢。
  function mergeEntrySelectionInto(settings, keepId, dropIds) {
    if (!settings || !dropIds.length) return;
    for (const field of ['linkedWorldBookEntryExclusions', 'linkedWorldBookEntryInclusions']) {
      const map = settings[field];
      if (!map || typeof map !== 'object') continue;
      const merged = new Set(Array.isArray(map[String(keepId)]) ? map[String(keepId)].map(String) : []);
      let touched = false;
      for (const dropId of dropIds) {
        const list = map[String(dropId)];
        if (Array.isArray(list)) {
          list.forEach(id => merged.add(String(id)));
          touched = true;
        }
        delete map[String(dropId)];
      }
      if (touched || merged.size) map[String(keepId)] = [...merged];
    }
  }
  // 找同名重复设定集（只有她导入时明确选了合并才删，默认不删）：
  // 以前只认本聊天关联/孤本，关联在别的同名角色上的书被漏掉，
  // 她选了合并重复本还在。选合并就是要只剩一本：同名设定集全算，
  // 删时关联它们的角色（含分线）自动改指向保留本、勾选并集并入，
  // 选项文案写清共几本删几本，她看清才选。
  function findDuplicateCardBooks(chat, name, keepId = null) {
    const bookName = `${name}的设定集`;
    return state.worldBooks.filter(wb => wb.name === bookName
      && (keepId == null || String(wb.id) !== String(keepId)));
  }
  // 导入确认界面用：先算清共几本、合并会删几本，写在选项上让她看清再选。
  function planCardBookMerge(chat, name) {
    const keeper = pickMergeKeeperBook(chat, name);
    const duplicates = findDuplicateCardBooks(chat, name, keeper?.id ?? null);
    return {
      keeper, duplicates, duplicateCount: duplicates.length,
      totalCount: duplicates.length + (keeper ? 1 : 0)
    };
  }
  // 她在导入时明确选了合并才走这里：删其余重复本，关联改指向保留本、
  // 逐条勾选并集并入；聊天记录和长期记忆不动。删除不可恢复。
  async function mergeDuplicateCardBooks(chat, name, keeper) {
    const drops = findDuplicateCardBooks(chat, name, keeper.id);
    if (!drops.length) return 0;
    const dropIds = drops.map(wb => wb.id);
    if (drops.some(wb => wb.isGlobal) && !keeper.isGlobal) {
      keeper.isGlobal = true;
      await db.worldBooks.put(keeper);
      const index = state.worldBooks.findIndex(wb => String(wb.id) === String(keeper.id));
      if (index >= 0) state.worldBooks[index] = keeper;
    }
    mergeEntrySelectionInto(chat.settings, keeper.id, dropIds);
    for (const other of Object.values(state.chats || {})) {
      if (!other || String(other.id) === String(chat.id)) continue;
      const linked = other.settings?.linkedWorldBookIds;
      if (!Array.isArray(linked) || !linked.some(id => dropIds.some(d => String(d) === String(id)))) continue;
      const next = [];
      for (const id of linked) {
        const mapped = dropIds.some(d => String(d) === String(id)) ? keeper.id : id;
        if (!next.some(existing => String(existing) === String(mapped))) next.push(mapped);
      }
      other.settings.linkedWorldBookIds = next;
      mergeEntrySelectionInto(other.settings, keeper.id, dropIds);
      await db.chats.put(other);
    }
    if (typeof db.worldBooks.bulkDelete === 'function') await db.worldBooks.bulkDelete(dropIds);
    else for (const id of dropIds) await db.worldBooks.delete(id);
    state.worldBooks = state.worldBooks.filter(wb => !dropIds.some(d => String(d) === String(wb.id)));
    // 回读数据库校验：选了合并就必须只剩保留本，删不干净报错不静默。
    if (typeof db.worldBooks.toArray === 'function') {
      const remaining = (await db.worldBooks.toArray())
        .filter(wb => wb.name === `${name}的设定集`);
      if (remaining.length !== 1 || String(remaining[0].id) !== String(keeper.id)) {
        throw new Error(`同名重复世界书合并未完成：应只剩 1 本，实际还剩 ${remaining.length} 本，请去世界书列表点「合并同名重复」再清一次。`);
      }
      state.worldBooks = state.worldBooks.filter(wb => wb.name !== `${name}的设定集`);
      state.worldBooks.push(remaining[0]);
    }
    return drops.length;
  }
  function cardPersonaAndGreetings(cardData) {
    const effective = cardData.data || cardData;
    let alternateGreetings = Array.isArray(effective.alternate_greetings) ? effective.alternate_greetings
      : Array.isArray(cardData.alternate_greetings) ? cardData.alternate_greetings : [];
    alternateGreetings = alternateGreetings.filter(g => typeof g === 'string' && g.trim() !== '');
    const firstGreeting = effective.first_mes || cardData.first_mes || '';
    if (typeof firstGreeting === 'string' && firstGreeting.trim() && !alternateGreetings.includes(firstGreeting)) {
      alternateGreetings.unshift(firstGreeting);
    }
    let description = effective.description || cardData.description || '无';
    description = String(description)
      .replace(/```yaml/g, '').replace(/```/g, '')
      .replace(/<\/?info>/g, '').replace(/<\/?character>/g, '')
      .replace(/<\/?writing_rule>/g, '').replace(/\[OOC：.*?\]/g, '').trim();
    let persona = `# 角色核心设定\n${description}\n\n`;
    if (effective.personality) persona += `# 性格补充\n${effective.personality}\n\n`;
    if (effective.scenario) persona += `# 场景设定\n${effective.scenario}\n\n`;
    if (effective.system_prompt) persona += `# 系统提示\n${effective.system_prompt}\n\n`;
    if (effective.post_history_instructions) persona += `# 历史后指令\n${effective.post_history_instructions}\n\n`;
    if (effective.mes_example) persona += `# 对话示例\n${effective.mes_example}\n\n`;
    return { effective, persona, alternateGreetings, firstGreeting: typeof firstGreeting === 'string' ? firstGreeting : '' };
  }
  function findExistingCardChat(name) {
    const cardName = String(name || '').trim();
    if (!cardName) return null;
    return Object.values(state.chats).filter(chat => !chat.isGroup
      && ((chat.originalName || '').trim() === cardName || (chat.name || '').trim() === cardName))
      .sort((a, b) => (b.history?.length || 0) - (a.history?.length || 0))[0] || null;
  }
  // 同名卡更新：更新人设/开场白/世界书/正则，不新建重复卡；聊天记录保留，
  // 只把开场那条换成新卡开场白（还没聊过、或首条就是旧开场白时）。
  async function updateChatFromCardData(cardData, avatarBase64 = null, existingChat = null, options = {}) {
    const { effective, persona, alternateGreetings, firstGreeting } = cardPersonaAndGreetings(cardData);
    const chat = existingChat || findExistingCardChat(effective.name);
    if (!chat) return null;
    const oldGreetings = Array.isArray(chat.settings?.alternateGreetings) ? chat.settings.alternateGreetings : [];
    chat.settings = chat.settings || {};
    chat.settings.aiPersona = persona;
    chat.settings.alternateGreetings = alternateGreetings;
    if (avatarBase64) {
      chat.settings.aiAvatar = avatarBase64;
      chat.settings.aiAvatarLibrary = Array.isArray(chat.settings.aiAvatarLibrary) ? chat.settings.aiAvatarLibrary : [];
      if (!chat.settings.aiAvatarLibrary.some(item => item.url === avatarBase64)) {
        chat.settings.aiAvatarLibrary.push({ name: '默认头像', url: avatarBase64 });
      }
    }
    const cleanGreeting = firstGreeting.replace(/原作者.*?开局/s, '').trim();
    if (cleanGreeting) {
      chat.history = Array.isArray(chat.history) ? chat.history : [];
      const first = chat.history[0];
      const hasUserMessage = chat.history.some(m => m.role === 'user');
      if (!first) {
        chat.history.push({ role: 'assistant', senderName: chat.originalName || chat.name, content: cleanGreeting, timestamp: Date.now() });
      } else if (first.role === 'assistant' && (!hasUserMessage || oldGreetings.includes(first.content))) {
        first.content = cleanGreeting;
        first.senderName = chat.originalName || chat.name;
      }
    }
    const cardName = effective.name.trim();
    const reusable = options.mergeDuplicateBooks === true
      ? pickMergeKeeperBook(chat, cardName)
      : pickReusableCardBook(chat, cardName);
    const book = await importCardWorldBook(cardData, cardName, { chatId: chat.id, existingBook: reusable });
    let duplicateBookCount = 0;
    let mergedBookCount = 0;
    if (book) {
      const linked = Array.isArray(chat.settings.linkedWorldBookIds) ? chat.settings.linkedWorldBookIds : [];
      // 本聊天关联的其余同名设定集是以前重复导入堆出来的：取消关联、
      // 勾选并进保留本，但不自动删书（存量去世界书列表手动合并）。
      const duplicateIds = linked.filter(id => {
        if (String(id) === String(book.id)) return false;
        const old = state.worldBooks.find(wb => String(wb.id) === String(id));
        return old && old.name === `${cardName}的设定集`;
      });
      mergeEntrySelectionInto(chat.settings, book.id, duplicateIds);
      const kept = linked.filter(id => String(id) !== String(book.id) && !duplicateIds.some(d => String(d) === String(id)));
      chat.settings.linkedWorldBookIds = [...kept, book.id];
      // 只有她导入时明确勾选/选了合并，才一并删掉存量重复本；没选保持不删。
      if (options.mergeDuplicateBooks === true) {
        mergedBookCount = await mergeDuplicateCardBooks(chat, cardName, book);
      }
      duplicateBookCount = state.worldBooks.filter(wb => wb.name === `${cardName}的设定集`
        && String(wb.id) !== String(book.id)).length;
    }
    const scriptCount = storeTavernHelperScripts(cardData, chat);
    await db.chats.put(chat);
    let regexCount = 0;
    try { regexCount = await importTavernRegexScripts(cardData, chat.id); } catch (e) { console.warn('[酒馆卡正则导入] 失败:', e); }
    renderChatList();
    return {
      chat, book, regexCount, scriptCount, greetingCount: alternateGreetings.length,
      duplicateBookCount, mergedBookCount, mergeRequested: options.mergeDuplicateBooks === true
    };
  }

  // 酒馆助手脚本（extensions.tavern_helper.scripts）：有些卡正则只留占位、
  // 靠脚本画状态栏/封面。脚本随角色保存，运行时在隔离 iframe 里跑
  // （见 modules/tavern-helper-runtime.js），够不到钥匙和聊天数据。
  function findTavernHelperScripts(cardData) {
    const holders = [
      cardData.data?.extensions?.tavern_helper,
      cardData.extensions?.tavern_helper,
      cardData.data?.extensions?.tavernHelper,
      cardData.extensions?.tavernHelper,
      cardData.data?.tavern_helper,
      cardData.tavern_helper
    ];
    for (const holder of holders) {
      const list = Array.isArray(holder) ? holder
        : Array.isArray(holder?.scripts) ? holder.scripts
        : Array.isArray(holder?.script) ? holder.script : null;
      if (!list?.length) continue;
      const scripts = [];
      let total = 0;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const content = typeof item.content === 'string' ? item.content
          : typeof item.code === 'string' ? item.code
          : typeof item.script === 'string' ? item.script : '';
        if (!content.trim() || content.length > 512 * 1024) continue;
        total += content.length;
        if (total > 2 * 1024 * 1024) break;
        scripts.push({
          id: item.id ? String(item.id) : '',
          name: item.name || item.script_name || `酒馆助手脚本 ${scripts.length + 1}`,
          content,
          enabled: item.enabled !== false && item.disabled !== true,
          info: typeof item.info === 'string' ? item.info : ''
        });
      }
      if (scripts.length) return scripts;
    }
    return [];
  }
  // 把脚本存进角色设置；重导更新已有角色时整表换新版，聊天保留。
  function storeTavernHelperScripts(cardData, chat) {
    const scripts = findTavernHelperScripts(cardData);
    if (!scripts.length) return 0;
    chat.settings = chat.settings || {};
    chat.settings.tavernHelperScripts = scripts;
    return scripts.length;
  }

  // 酒馆卡正则（extensions.regex_scripts）→ EPhone 渲染规则。
  function findTavernRegexScripts(cardData) {
    const candidates = [
      cardData.data?.extensions?.regex_scripts,
      cardData.extensions?.regex_scripts,
      cardData.data?.regex_scripts,
      cardData.regex_scripts,
      // 其他卡/工具的存放位置：regex 别名、tavern_helper 扩展里。
      cardData.data?.extensions?.regex,
      cardData.extensions?.regex,
      cardData.data?.extensions?.tavern_helper?.regex_scripts,
      cardData.extensions?.tavern_helper?.regex_scripts
    ];
    for (const list of candidates) {
      if (Array.isArray(list) && list.length > 0) return list;
    }
    return [];
  }

  function mapTavernRegexScripts(scripts, chatId, chatName = '') {
    const seen = new Set();
    const rules = [];
    (Array.isArray(scripts) ? scripts : []).forEach((script, index) => {
      // 字段别名都认：有些卡/工具写 find_regex/replace_string/script_name，
      // 只认驼峰会把整卡正则静默丢掉，导入了也永远匹配不上。
      if (script && typeof script === 'object') {
        script = {
          ...script,
          findRegex: script.findRegex ?? script.find_regex ?? script.regex,
          replaceString: script.replaceString ?? script.replace_string ?? script.template,
          scriptName: script.scriptName ?? script.script_name ?? script.name
        };
      }
      if (!script || typeof script.findRegex !== 'string' || !script.findRegex) return;
      const sourceId = script.id ? String(script.id) : '';
      if (sourceId && seen.has(sourceId)) return;
      if (sourceId) seen.add(sourceId);
      const placement = Array.isArray(script.placement) ? script.placement : [];
      const roles = [];
      if (placement.includes(1)) roles.push('user');
      if (placement.includes(2)) roles.push('assistant');
      const stages = [];
      if (script.markdownOnly || !script.promptOnly) stages.push('display');
      if (script.promptOnly || !script.markdownOnly) stages.push('context');
      let template = typeof script.replaceString === 'string' ? script.replaceString : '';
      // 状态卡常把整页 HTML 包在 ```html 代码围栏里，去掉围栏才能渲染。
      template = template.replace(/^\s*```(?:html)?\s*\n?/i, '').replace(/\n?\s*```\s*$/, '');
      // 酒馆头像宏 → EPhone 外观变量。
      template = template.replace(/\{\{\s*charAvatarPath\s*\}\}/g, '{{char_avatar}}')
                         .replace(/\{\{\s*userAvatarPath\s*\}\}/g, '{{user_avatar}}');
      const options = { stages, allowStyleHtml: true, order: 10000 + index, substituteRegex: Number(script.substituteRegex) || 0 };
      if (roles.length) options.roles = roles;
      if (Number.isFinite(script.minDepth)) options.minDepth = script.minDepth;
      if (Number.isFinite(script.maxDepth)) options.maxDepth = script.maxDepth;
      rules.push({
        name: script.scriptName || `酒馆正则 ${index + 1}`,
        chatId: [chatId],
        regex: script.findRegex,
        template,
        isEnabled: script.disabled !== true,
        doNotSend: false,
        executionOrder: 10000 + index,
        options,
        sourceScriptId: sourceId || null,
        sourceKind: 'tavern-card-regex',
        // 记下卡的角色名：同一张卡的聊天副本 ID 不同，渲染时按名认对应聊天。
        sourceChatName: chatName || '',
        trimStrings: Array.isArray(script.trimStrings) ? script.trimStrings : []
      });
    });
    return rules;
  }

  // 把卡内正则绑到指定角色：新规则新增，同 sourceScriptId 的旧规则按卡内最新版更新
  // （旧卡补导入、卡更新后重导都走这里，不动聊天记录）。
  async function importTavernRegexScripts(cardData, chatId) {
    const cardName = cardData.data?.name || cardData.name || '';
    const rules = mapTavernRegexScripts(findTavernRegexScripts(cardData), chatId, cardName);
    if (!rules.length || !db.renderingRules) return 0;
    const existing = (await db.renderingRules.toArray())
      .filter(rule => (Array.isArray(rule.chatId) ? rule.chatId : [rule.chatId]).includes(chatId));
    const bySourceId = new Map(existing.filter(rule => rule.sourceScriptId).map(rule => [rule.sourceScriptId, rule]));
    let affected = 0;
    for (const rule of rules) {
      const prior = rule.sourceScriptId ? bySourceId.get(rule.sourceScriptId) : null;
      if (prior) {
        await db.renderingRules.update(prior.id, { ...rule, chatId: prior.chatId });
      } else {
        await db.renderingRules.add(rule);
      }
      affected++;
    }
    if (affected) window.invalidateRenderingRuleCache?.();
    return affected;
  }

  async function createChatFromCardData(cardData, avatarBase64 = null, options = {}) {
    const { effective: effectiveCardData, persona, alternateGreetings, firstGreeting } = cardPersonaAndGreetings(cardData);
    if (!effectiveCardData.name) throw new Error("角色卡数据无效或缺少'name'字段。");
    // 同名不等于同一条线（例如 BL/BG 分线），绝不默认合并。
    // 只有导入界面里明确选了「更新已有角色」才 updateExisting；
    // 没选、批量未指定或 forceCreate 时，都新建一个独立角色。
    if (options.updateExisting === true && !options.forceCreate) {
      const existing = options.existingChat || findExistingCardChat(effectiveCardData.name);
      if (existing) {
        const result = await updateChatFromCardData(cardData, avatarBase64, existing,
          { mergeDuplicateBooks: options.mergeDuplicateBooks === true });
        options.onResult?.(result);
        if (!options.quiet) {
          let message = `已有角色「${existing.name}」已按新卡更新，开场白也换成新版啦，没有重复建卡。`;
          if (result.book) message += `\n\n世界书 ${result.book.content.length} 条已原地覆盖更新，不会再多出一本。`;
          if (result.mergeRequested) {
            message += result.mergedBookCount > 0
              ? `\n\n同名重复设定集已合并，删除其余 ${result.mergedBookCount} 本，只剩这一本啦。`
              : `\n\n同名重复设定集已检查，没有需要删除的重复本，只剩这一本啦。`;
          }
          if (result.duplicateBookCount > 0) message += `\n\n以前重复导入堆的同名设定集还有 ${result.duplicateBookCount} 本没删，下次导入时选「更新 + 合并同名重复世界书」，或去世界书列表点那本书的「⋯」选「合并同名重复」就能清掉。`;
          if (result.regexCount > 0) message += `\n\n卡内 ${result.regexCount} 条正则也已更新。`;
          if (result.scriptCount > 0) message += `\n\n卡内 ${result.scriptCount} 个酒馆助手脚本已装上，状态栏/封面会按卡原来的样子画。`;
          if (result.greetingCount > 1) message += `\n\n共 ${result.greetingCount} 条开场白，可在"聊天设置"中发送续上或切换。`;
          await showCustomAlert('更新完成！', message);
        }
        return result.chat;
      }
    }
    const newChatId = 'chat_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const book = await importCardWorldBook(cardData, effectiveCardData.name.trim(), { chatId: newChatId });
    const newChat = {
      id: newChatId,
      name: effectiveCardData.name.trim(),
      originalName: effectiveCardData.name.trim(),
      isGroup: false,
      relationship: { status: 'friend' },
      status: { text: '在线', lastUpdate: Date.now(), isBusy: false },
      settings: {
        aiPersona: persona,
        myPersona: '我是谁呀。',
        maxMemory: 200,
        aiAvatar: defaultAvatar,
        myAvatar: defaultAvatar,
        background: '',
        theme: 'default',
        fontSize: 13,
        customCss: '',
        linkedWorldBookIds: book ? [book.id] : [],
        aiAvatarLibrary: [],
        alternateGreetings,
        isOfflineMode: false,
        offlineMinLength: 1500,
        offlineMaxLength: 2000,
        myPhoneLockScreenEnabled: false,
        myPhoneLockScreenPassword: '',
        userStatus: { text: '在线', lastUpdate: Date.now(), isBusy: false }
      },
      history: [],
      musicData: { totalTime: 0 },
      longTermMemory: []
    };
    if (avatarBase64) {
      newChat.settings.aiAvatar = avatarBase64;
      newChat.settings.aiAvatarLibrary.push({ name: '默认头像', url: avatarBase64 });
    }
    if (firstGreeting) {
      const cleanGreeting = firstGreeting.replace(/原作者.*?开局/s, '').trim();
      if (cleanGreeting) {
        newChat.history.push({ role: 'assistant', senderName: newChat.originalName, content: cleanGreeting, timestamp: Date.now() });
      }
    }
    window.applyDefaultChatSettings?.(newChat);
    const importedScriptCount = storeTavernHelperScripts(cardData, newChat);
    state.chats[newChatId] = newChat;
    await db.chats.put(newChat);
    let importedRegexCount = 0;
    try { importedRegexCount = await importTavernRegexScripts(cardData, newChatId); }
    catch (e) { console.warn('[酒馆卡正则导入] 失败，角色本身已导入:', e); }
    renderChatList();
    if (!options.quiet) {
      let successMessage = `角色 "${newChat.name}" 已成功导入！`;
      if (book) successMessage += `\n\n其专属的"世界书"（${book.content.length} 条）也已自动创建并关联。`;
      if (importedRegexCount > 0) successMessage += `\n\n卡内 ${importedRegexCount} 条正则也已导入并绑定本角色（状态栏等将自动渲染）。`;
      if (importedScriptCount > 0) successMessage += `\n\n卡内 ${importedScriptCount} 个酒馆助手脚本已装上，状态栏/封面会按卡原来的样子画。`;
      if (alternateGreetings.length > 1) successMessage += `\n\n检测到 ${alternateGreetings.length} 条开场白，可在"聊天设置"中发送续上或切换。`;
      await showCustomAlert('导入成功！', successMessage);
    }
    return newChat;
  }

  // ========== 发送开场白（续上插入 / 清空重开） ==========
  // 纯逻辑：mode='append' 把开场白作为一条新消息发到当前聊天最后面，
  // 原记录全部保留，不同阶段直接续上；mode='replace' 才是旧行为，
  // 清空记录只留这条开场白。返回插入的消息，chat.history 原地更新。
  function applyGreetingToChat(chat, greetingText, mode, now) {
    if (!chat || typeof greetingText !== 'string') return null;
    if (!Array.isArray(chat.history)) chat.history = [];
    const last = chat.history[chat.history.length - 1];
    const baseTime = typeof now === 'number' ? now : Date.now();
    // 时间戳保证排在最后一条之后，续上的新阶段不会串到旧记录中间
    const timestamp = last && typeof last.timestamp === 'number' && last.timestamp >= baseTime
      ? last.timestamp + 1
      : baseTime;
    const message = {
      role: 'assistant',
      senderName: chat.originalName,
      content: greetingText,
      timestamp
    };
    if (mode === 'append') {
      message.insertedGreeting = true;
      chat.history.push(message);
    } else {
      chat.history = [message];
    }
    return message;
  }
  // ========== 发送开场白结束 ==========

  async function handleSwitchGreeting() {
    console.log("点击了切换开场按钮");

    if (!state.activeChatId) return;
    const chat = state.chats[state.activeChatId];

    const greetings = chat.settings?.alternateGreetings || [];

    if (greetings.length === 0) {
      alert("未检测到可用的候补开场白数据。\n请确认您已使用修复后的代码重新导入了角色卡。");
      return;
    }


    const options = greetings.map((text, index) => {

      const safeText = String(text || "");
      const preview = safeText.replace(/<[^>]*>/g, '').trim().substring(0, 20);
      return {
        text: `📜 开场 ${index + 1}: ${preview}...`,
        value: index
      };
    });


    const selectedIndex = await showChoiceModal('选择一个开场白', options);
    if (selectedIndex === null || selectedIndex === undefined) return;

    const historyCount = Array.isArray(chat.history) ? chat.history.length : 0;
    const mode = await showChoiceModal(`开场 ${selectedIndex + 1} 怎么发？`, [
      {
        text: `🎀 续上当前聊天（推荐）<br><small>把这条开场白发到聊天最后面，前面 ${historyCount} 条记录全部保留、不清空，不同阶段直接续上接着聊</small>`,
        value: 'append'
      },
      {
        text: `⚠️ 清空重开<br><small>删掉当前全部 ${historyCount} 条记录，只留这条开场白，像重新开始一样</small>`,
        value: 'replace'
      }
    ]);
    if (mode !== 'append' && mode !== 'replace') return;

    const confirmed = mode === 'append'
      ? await showCustomConfirm(
        '🎀 确认续上插入？',
        `将把「开场 ${selectedIndex + 1}」作为新消息发到当前聊天最后面。<br><br>前面 ${historyCount} 条聊天记录【全部保留，不会清空】，之后就会接着这个新阶段往下聊。<br><br>确定插入吗？`, {
        confirmText: '插入续上'
      }
      )
      : await showCustomConfirm(
        '⚠️ 警告：确认清空重开？',
        `将会【清空并替换】当前全部 ${historyCount} 条聊天记录，只留「开场 ${selectedIndex + 1}」，就像重新开始一样，此操作不可恢复。<br><br>如果只是想换个阶段接着聊，请取消后选「续上当前聊天」。<br><br>确定要清空吗？`, {
        confirmButtonClass: 'btn-danger',
        confirmText: '确定清空重开'
      }
      );

    if (!confirmed) return;

    applyGreetingToChat(chat, greetings[selectedIndex], mode);

    await db.chats.put(chat);

    renderChatInterface(chat.id);

    await showCustomAlert('成功', mode === 'append'
      ? '已把开场白续上当前聊天啦，原记录都保留着。\n点击左上角返回，就能接着新阶段聊。'
      : '已切换到新的开场故事！\n点击左上角返回即可开始对话。');
  }

  // ========== 全局暴露 ==========
  window.mapTavernRegexScripts = mapTavernRegexScripts;
  window.importCardWorldBook = importCardWorldBook;
  window.pickReusableCardBook = pickReusableCardBook;
  window.planCardBookMerge = planCardBookMerge;
  window.findDuplicateCardBooks = findDuplicateCardBooks;
  window.mergeEntrySelectionInto = mergeEntrySelectionInto;
  window.findWorldBookEntries = findWorldBookEntries;
  window.normalizeWorldBookEntries = normalizeWorldBookEntries;
  window.findExistingCardChat = findExistingCardChat;
  window.updateChatFromCardData = updateChatFromCardData;
  window.createChatFromCardData = createChatFromCardData;
  window.findTavernHelperScripts = findTavernHelperScripts;
  window.findTavernRegexScripts = findTavernRegexScripts;
  window.importTavernRegexScripts = importTavernRegexScripts;
  window.handleCardImport = handleCardImport;
  window.handleCharacterFileImport = handleCharacterFileImport;
  window.handleSwitchGreeting = handleSwitchGreeting;
  window.applyGreetingToChat = applyGreetingToChat;
  window.cancelBatchImport = cancelBatchImport;
  window.confirmBatchImport = confirmBatchImport;
