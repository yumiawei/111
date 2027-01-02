// ============================================================

  // 参考并改写自 yxlforever/YYY：
  // https://github.com/yxlforever/YYY/commit/ece2d6bec633ced55c89af3871f96c97ebf3aa7e
  // 用途：切换聊天/离开聊天后让旧异步渲染失效，并断开已离屏媒体 DOM 的资源引用。
  // 不删除 chat.history，不改变消息窗口数量、历史加载、通知或任何聊天数据。
  let chatRenderVersion = 0;
  let chatScrollRestoreVersion = null;
  const pendingChatImageLoads = new WeakMap();
  const chatMessageReferences = new WeakMap();

  function captureChatScrollPosition(chatId) {
    const container = document.getElementById('chat-messages');
    if (!container || container.dataset.chatId !== String(chatId) ||
        !document.getElementById('chat-interface-screen').classList.contains('active')) return null;
    const top = container.getBoundingClientRect().top + container.clientTop;
    const anchors = Array.from(container.querySelectorAll('.message-wrapper'), element => ({
      message: chatMessageReferences.get(element),
      timestamp: Number(element.dataset.timestamp ?? element.querySelector('.message-bubble[data-timestamp]')?.dataset.timestamp),
      offset: element.getBoundingClientRect().top - top,
      bottom: element.getBoundingClientRect().bottom - top
    }));
    if (!anchors.length) return null;
    return {
      atBottom: container.scrollHeight - container.clientHeight - container.scrollTop <= 40,
      anchors,
      visibleIndex: Math.max(0, anchors.findIndex(anchor => anchor.bottom > 0)),
      historyMode: state.isViewingHistoryMode,
      historyCenterTimestamp: state.historyCenterTimestamp
    };
  }

  function waitForChatImage(img) {
    return new Promise(resolve => {
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        pendingChatImageLoads.delete(img);
        if (img.onload === settle) img.onload = null;
        if (img.onerror === settle) img.onerror = null;
        resolve();
      };
      pendingChatImageLoads.set(img, settle);
      img.onload = settle;
      img.onerror = settle;
    });
  }

  function disposeChatMessageDom() {
    chatRenderVersion++;
    chatScrollRestoreVersion = null;
    const messagesContainer = document.getElementById('chat-messages');
    if (!messagesContainer) return;
    messagesContainer.querySelectorAll('img, video, audio').forEach(media => {
      // 先结束仍在等待的图片加载 Promise，避免已移除节点被旧渲染闭包长期引用。
      const settlePendingLoad = pendingChatImageLoads.get(media);
      if (typeof settlePendingLoad === 'function') {
        settlePendingLoad();
      }
      media.onload = null;
      media.onerror = null;
      if (media.tagName !== 'IMG') {
        try { media.pause(); } catch (error) { }
        media.removeAttribute('src');
        try { if (media.load) media.load(); } catch (error) { }
      } else {
        media.removeAttribute('src');
      }
    });
    messagesContainer.replaceChildren();
    delete messagesContainer.dataset.chatId;
  }
// chat-interface.js
// 聊天界面模块：renderChatInterface、loadMoreMessages、
// scrollToOriginalMessage、createMessageElement、prependMessage、
// appendMessage、openChat、setAvatarActingState
// 从 script.js 第 10276~10560 + 12670~13710 行拆分
// ============================================================

  // 根据本名查找显示名称（非群聊场景）
  function getDisplayNameByOriginalName(nameIdentifier, characterId) {
    if (window.CharacterIdentity) return window.CharacterIdentity.display(nameIdentifier, characterId);
    if (!nameIdentifier) return '';

    if (state.qzoneSettings && nameIdentifier === state.qzoneSettings.nickname) {
      return state.qzoneSettings.nickname;
    }

    const matches = Object.values(state.chats).filter(chat => !chat.isGroup && chat.originalName === nameIdentifier);
    let characterChat = matches.length === 1 ? matches[0] : null;
    if (matches.length > 1) return nameIdentifier;
    if (characterChat) {
      return characterChat.name;
    }

    const historicalMatches = Object.values(state.chats).filter(chat =>
      !chat.isGroup &&
      (chat.nameHistory && chat.nameHistory.includes(nameIdentifier))
    );
    characterChat = historicalMatches.length === 1 ? historicalMatches[0] : null;
    if (characterChat) {
      return characterChat.name;
    }

    return nameIdentifier;
  }

  // 处理消息中的 @[[originalName]] 提及，替换为显示昵称
  function processMentions(text, chat = null) {
    if (!text || typeof text !== 'string' || !text.includes('@[[')) {
      return text;
    }

    const petProcessedText = window.CharacterBond ? window.CharacterBond.displayMentions(text, chat) : text;
    return petProcessedText.replace(/@\[\[([^\]]+)\]\]/g, (match, originalName) => {
      const trimmedOriginalName = originalName.trim();
      let displayName;

      if (chat && chat.isGroup) {
        displayName = getDisplayNameInGroup(chat, trimmedOriginalName);
      } else {
        displayName = getDisplayNameByOriginalName(trimmedOriginalName);
      }

      return `@${displayName}`;
    });
  }

  // 更新聊天界面返回按钮上的未读消息总数指示器
  function updateBackButtonUnreadCount() {
    const totalChatUnread = Object.values(state.chats).reduce((sum, chat) => {
      if (chat.id === state.activeChatId) {
        return sum;
      }
      return sum + (chat.unreadCount || 0);
    }, 0);

    const totalQzoneUnread = unreadPostsCount || 0;

    const totalUnread = totalChatUnread + totalQzoneUnread;

    const backBtn = document.getElementById('back-to-list-btn');
    if (!backBtn) return;

    let indicator = backBtn.querySelector('.unread-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'unread-indicator';
      backBtn.appendChild(indicator);
    }

    // 清除旧的 back-btn-indicator
    let qzoneIndicator = backBtn.querySelector('.unread-indicator.back-btn-indicator');
    if (qzoneIndicator) {
      qzoneIndicator.remove();
    }

    if (totalUnread > 0) {
      indicator.textContent = totalUnread > 99 ? '99+' : totalUnread;
      indicator.style.display = 'block';
      indicator.style.zIndex = '20';
      indicator.style.transform = 'scale(0.8)';
    } else {
      indicator.style.display = 'none';
    }
  }

  // ======= 新增：渲染上下文（历史模式） =======
  async function renderChatContext(chatId, targetTimestamp) {
    state.isViewingHistoryMode = true;
    state.historyCenterTimestamp = targetTimestamp;
    
    // 显示返回最新按钮
    const returnBtn = document.getElementById('return-to-latest-btn');
    if (returnBtn) returnBtn.style.display = 'block';

    const chat = state.chats[chatId];
    if (!chat) return;
    // 旧版删图留下的占位消息直接清理，不再显示
    if (Array.isArray(chat.history)) {
      const beforeLen = chat.history.length;
      chat.history = chat.history.filter(msg => !(msg && typeof msg.content === 'string'
        && ['［图片已删除］', '[图片已删除]', '［表情已删除］', '[表情已删除]'].includes(msg.content.trim())
        && !msg.imageUrl && !(Array.isArray(msg.images) && msg.images.length)));
      if (chat.history.length !== beforeLen) { try { await db.chats.put(chat); } catch (e) {} }
    }
    if (window.CharacterBond) {
      window.CharacterBond.ensureChat(chat);
      window.CharacterBond.reconcile(chat);
      window.CharacterBond.refreshVisibleUi(chat);
    }
    if (window.voiceRecording?.refreshAvailability) window.voiceRecording.refreshAvailability(chat);

    const messagesContainer = document.getElementById('chat-messages');
    disposeChatMessageDom();
    const renderVersion = chatRenderVersion;
    messagesContainer.dataset.chatId = chatId;
    showLoader(messagesContainer, 'center'); // 临时显示加载

    // 寻找目标消息索引
    const targetIndex = chat.history.findIndex(m => m.timestamp === targetTimestamp);
    if (targetIndex === -1) {
      hideLoader(messagesContainer);
      alert('未找到该消息的上下文');
      return;
    }

    // 计算切片范围
    const renderWindow = state.globalSettings.chatRenderWindow || 50;
    const halfWindow = Math.floor(renderWindow / 2);
    
    let startIndex = Math.max(0, targetIndex - halfWindow);
    let endIndex = Math.min(chat.history.length, targetIndex + halfWindow + 1);
    
    // 如果靠近开头或结尾，补齐数量
    if (endIndex - startIndex < renderWindow) {
      if (startIndex === 0) {
        endIndex = Math.min(chat.history.length, startIndex + renderWindow);
      } else if (endIndex === chat.history.length) {
        startIndex = Math.max(0, endIndex - renderWindow);
      }
    }

    const messagesToRender = chat.history.slice(startIndex, endIndex);
    currentRenderedCount = endIndex - startIndex; // 在历史模式下，这个变量的意义可能需要调整，但目前用于保持兼容性
    
    // 隐藏加载动画
    hideLoader(messagesContainer);

    const fragment = document.createDocumentFragment();
    let lastTimestamp = null;

    // 并行建元素（顺序不变）：逐条 await 时每条的规则/净化等待串成一条长队，
    // 进聊天要等 50 条依次跑完才出画面。
    const renderedEls = await Promise.all(messagesToRender.map(msg => createMessageElement(msg, chat, true)));
    if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) return;
    messagesToRender.forEach((msg, index) => {
      if (!msg.isHidden) {
        const storyStamp = window.StoryTime?.message(msg) ?? msg.timestamp;
        if (lastTimestamp !== null && Math.abs(storyStamp - lastTimestamp) > 600000) {
          fragment.appendChild(createSystemTimestampElement(storyStamp,chat));
        }
        lastTimestamp = storyStamp;
      }
      const messageEl = renderedEls[index];
      if (messageEl) {
        chatMessageReferences.set(messageEl, msg);
        fragment.appendChild(messageEl);
      }
    });

    if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) return;
    messagesContainer.appendChild(fragment);

    // 滚动定位到目标消息
    setTimeout(() => {
      if (renderVersion === chatRenderVersion && state.activeChatId === chatId) {
        scrollToOriginalMessage(targetTimestamp);
      }
    }, 100);
  }

  // 快速线上/线下切换：顶栏状态左边的小胶囊，点一下切换当前聊天模式并落库，
  // 不用进聊天设置翻开关。字数/预设沿用该聊天已存的线下设置。
  function updateOfflineQuickToggle(chat) {
    const btn = document.getElementById('offline-quick-toggle-btn');
    if (!btn) return;
    const target = chat || state.chats[state.activeChatId];
    if (!target || target.isSpectatorGroup) {
      btn.style.display = 'none';
      return;
    }
    btn.style.display = '';
    const offline = target.settings?.isOfflineMode === true;
    btn.textContent = offline ? '🎀 线下' : '💬 线上';
    btn.classList.toggle('is-offline', offline);
    btn.setAttribute('aria-pressed', String(offline));
    btn.title = offline ? '当前线下模式，点一下切回线上' : '当前线上模式，点一下切到线下';
  }
  window.updateOfflineQuickToggle = updateOfflineQuickToggle;

  let offlineQuickToggleBusy = false;
  document.addEventListener('click', async (event) => {
    const btn = event.target.closest?.('#offline-quick-toggle-btn');
    if (!btn || offlineQuickToggleBusy) return;
    const chat = state.chats[state.activeChatId];
    if (!chat || chat.isSpectatorGroup) return;
    offlineQuickToggleBusy = true;
    try {
      chat.settings = chat.settings || {};
      const wasOffline = chat.settings.isOfflineMode === true;
      const nowOffline = !wasOffline;
      chat.settings.isOfflineMode = nowOffline;
      // 手动纠正只对当前最新一条消息生效，下一条新消息恢复自动识别
      window.AutoOfflineDetect?.markManualOverride?.(chat, nowOffline);
      if (nowOffline) {
        if (!(Number(chat.settings.offlineMinLength) > 0)) chat.settings.offlineMinLength = 1500;
        if (!(Number(chat.settings.offlineMaxLength) > 0)) chat.settings.offlineMaxLength = 2000;
      }
      // 两个方向都落一条带 modeSwitch 的隐藏切换标记：既是指令，
      // 也是版式判定的轮次边界，切换前的线上气泡不会被线下轮带宽。
      // 切回线上注入格式指令，免得角色还按线下长篇回；指令必须明说保留
      // 原有线上格式要求（见 buildOnlineSwitchInstruction），否则示例里
      // 只有一条 text，模型会把她原先要求的 2 个 HTML 等格式丢掉。
      chat.history.push({
        role: 'system',
        content: nowOffline
          ? '[系统指令：模式已切换！你们现在已经见面、同处一地，进入线下模式。请按线下模式用动作、神态、心理与对白描写当面互动，不要再写成隔着手机发消息。]'
          : buildOnlineSwitchInstruction(),
        modeSwitch: nowOffline ? 'offline' : 'online',
        timestamp: Date.now(),
        isHidden: true
      });
      await db.chats.put(chat);
      // 设置页开关同步，避免之后打开设置看到旧状态
      const toggle = document.getElementById('offline-mode-toggle');
      if (toggle) toggle.checked = nowOffline;
      const options = document.getElementById('offline-mode-options');
      if (options) options.style.display = nowOffline ? 'block' : 'none';
      updateOfflineQuickToggle(chat);
      showToast(nowOffline
        ? `已切到线下模式（${chat.settings.offlineMinLength}–${chat.settings.offlineMaxLength}字）`
        : '已切回线上模式');
    } catch (error) {
      showToast('切换失败：' + error.message, 'error');
      updateOfflineQuickToggle(chat);
    } finally {
      offlineQuickToggleBusy = false;
    }
  });


  // 自动识别线上/线下：生成回复前合并连发的用户消息一起看（必要时结合上一条角色消息），
  // 见面/同处一地切线下，分开/回到手机聊天切线上。只认已经发生的场景变化，
  // 明天见、想见你、梦见、约好等未来/假设/回忆不切；顶栏胶囊随时可手动纠正。
  // 每条新消息都重新识别（见面切线下、分开切线上、再见面再切回来，来回都认），
  // 不再有“只识别一次”的守卫；手动纠正只挡当前最新一条消息的重新生成，
  // 下一条新消息一来就恢复自动识别。
  // 切回线上的注入指令：只改场景（停线下长篇、回线上聊天），不改格式。
  // 旧版只给 [{"type":"text",...}] 一个示例又说“严格遵守”，模型常把示例
  // 当成完整格式，于是把人设/世界书/预设里原先要求的 2 个 HTML、状态栏等
  // 一并省略——手动切回线上时尤其明显（指令在历史末尾、离生成最近）。
  // 所以这里明说：原有线上格式要求全部保留，示例仅示意 JSON 外层结构。
  function buildOnlineSwitchInstruction(separated = false) {
    return `[系统指令：模式已切换！${separated ? '你们已经分开，' : ''}你现在回到了线上聊天模式。只停止线下长篇叙事，改回线上聊天；回复【必须】继续严格遵守系统提示、人设、世界书和预设里原有的全部线上输出格式要求，包括要求给出的 HTML 数量与位置（例如要求 2 个 HTML 就仍须给 2 个）、状态栏、心声等，一个都不能因为切换模式而省略、减少或改掉。JSON 数组只是外层结构，示例 [{"type": "text", "content": "你好"}] 仅示意结构，不是完整格式，也不是只能发一条 text；原有格式要求该包含什么，仍须包含什么。]`;
  }
  // 历史里已经注入的旧版切回线上指令，组装请求时换成新版说法，
  // 不动她存的历史记录，旧指令不再继续把 HTML 等格式要求盖掉。
  function normalizeOnlineSwitchInstruction(content) {
    if (typeof content !== 'string') return content;
    if (!content.includes('模式已切换') || !content.includes('回到了线上聊天模式')) return content;
    return buildOnlineSwitchInstruction(content.includes('已经分开'));
  }
  window.buildOnlineSwitchInstruction = buildOnlineSwitchInstruction;
  window.normalizeOnlineSwitchInstruction = normalizeOnlineSwitchInstruction;

  // 线上每轮末尾格式自检：原设定在长系统提示前面，生成时容易被剧情盖掉，
  // 只剩纯文字气泡（无 HTML、无引用）。组装请求时在消息最末尾再钉一遍，
  // 并把系统提示里明写的 HTML 个数/引用要求抽出来写成具体清单。
  function buildOnlineFormatReminder(systemPrompt) {
    const source = String(systemPrompt || '');
    const checks = [];
    const htmlCounts = [...source.matchAll(/(?:必须|务必|严格|每次|每轮|至少|恰好|固定|要求|需要|给出|输出|包含|附带|带上)[^。；;\n]{0,24}?([0-9]+|一|两|二|三|四|五)\s*个\s*HTML/gi)]
      .map(match => ({ '一': 1, '两': 2, '二': 2, '三': 3, '四': 4, '五': 5 }[match[1]] || Number(match[1])))
      .filter(count => Number.isFinite(count) && count > 0);
    if (htmlCounts.length) {
      const count = Math.max(...htmlCounts);
      checks.push(`原设定明写 ${count} 个 HTML：本轮必须按原设定位置给出 ${count} 个彼此独立的 HTML 块，少一个、合并成一个、或用纯文字/图片代替都不合格`);
    }
    if (/(?:必须|务必|严格|每次|每轮|至少|要求|需要)[^。；;\n]{0,32}?(?:引用回复|quote_reply)|(?:引用回复|quote_reply)[^。；;\n]{0,32}?(?:必须|务必|每次|每轮|至少)/i.test(source)) {
      checks.push('原设定要求引用回复：本轮至少包含一条 type 为 "quote_reply" 的引用，target_timestamp/target_content 必须对应她最新相关消息，不得只用普通 text 代替');
    }
    if (/<[a-zA-Z_][\w-]*_status\b/i.test(source)) {
      checks.push('原设定要求每轮附带 *_status 状态块（如 <tan_status>…</tan_status>）：本轮必须完整输出该状态块、字段齐全，不得省略、不得只给占位标题');
    }
    if (/(?:必须|务必|严格|每次|每轮|至少|要求|需要)[^。；;\n]{0,24}?(?:状态栏|心声)/.test(source)) {
      checks.push('原设定要求的状态栏/心声必须照常给出，不得省略');
    }
    const concrete = checks.length ? `具体清单：${checks.join('；')}。` : '';
    return `[系统指令·本轮线上格式自检（最高优先级，输出前逐项核对）：当前是线上聊天。严格执行系统提示、人设、世界书和预设里原有的全部线上输出格式，不要只发普通 text 气泡就结束。${concrete}若原设定还规定了 HTML/引用/状态栏/心声的数量、顺序或位置，逐项照做；发现缺项先补齐再输出。不要在回复里提及这条自检。]`;
  }
  window.buildOnlineFormatReminder = buildOnlineFormatReminder;

  // 线下每轮末尾格式自检：线下格式铁律埋在长系统提示前面，后面又叠生图/
  // 角色图等提示时，模型会只回一个生图对象、整段长文全丢（截图里线下
  // 只出图不出字）。组装请求时在消息最末尾再钉一遍：长文是主体，
  // 图片只能是长文之后的附加，绝不能用图片代替正文。
  function buildOfflineFormatReminder(chat) {
    const settings = chat?.settings || {};
    const minLength = Number(settings.offlineMinLength) > 0 ? Number(settings.offlineMinLength) : 1500;
    const maxLength = Number(settings.offlineMaxLength) > 0 ? Number(settings.offlineMaxLength) : 2000;
    if (chat?.isGroup) {
      return `[系统指令·本轮线下格式自检（最高优先级）：当前是群聊线下，每个发言角色先给出自己的 offline_text 长篇叙事（带 name），正文合计 ${minLength}–${maxLength} 字；状态卡/图片只能附加在长文之后，绝不能代替正文。不要提及这条自检。]`;
    }
    // 固定三段顺序：status 在最前面先落下，再写长文，生图最后。
    // 以前 status 写成“如需”又排正文之后，长文写完模型就漏掉它；
    // 现在 status 是必填项，靠生成前提醒要求齐全；事后不拦截不补写。
    const imageEnabled = offlineImageGenerationEnabled();
    return `[系统指令·本轮线下格式自检（最高优先级，覆盖前面一切 JSON 数组格式要求）：当前是线下模式，直接输出纯文字小说体，【不要使用 JSON 格式】，不要输出 type/content 之类的字段名。本轮必须三段齐全、顺序固定：①最前面先输出 status 状态卡：优先照这张卡/世界书/卡内正则/上一轮已有的 status 格式原样输出（例如 <top_status>…</top_status>、<bottom_status>…</bottom_status> 这类标签名和字段名别改名、别合并，卡里有首尾两个 status 就两个都给、各自放回原位置），其次按状况栏预设/世界书注入格式，完全没先例才用 [时间: xx | 地点: xx | 当前服装: xx | 当前想法: xx | 当前场景: xx | 当前情绪: xx]；status 不可省略；若卡要求 <bottom_status> 尾部状态栏，必须在正文结束后完整输出且字段齐全、顺序固定：[Stage|阶段X|四字关系词]、[Sentence|诗句]、[Status|好感度|克制度|欲望值]、[Mind|心理活动]、[DesireMind|欲望想法]、[Journal|随笔|他人评语]、[Storytelling|传闻类型|话本正文]、[Audience|看客|发言] 三组，严禁省略任一字段、严禁改名合并，Journal/Storytelling 多段用真实换行不要写 \\n；②紧接着写 ${minLength}–${maxLength} 字完整长文正文（场景、动作、神态、心理与对白，第三人称，段落之间空一行），紧接上一轮剧情并回应对方刚才的话，status/HTML 卡内文字不算正文；③${imageEnabled ? '全文最后一行单独写一行 [生图: 画面描述]，图片不可省略、不可代替正文' : '本轮不要输出生图标记'}。卡/世界书若要求每轮附带 *_status 状态块（如 <tan_status>…</tan_status> 这类手记/日记块），必须每轮在正文之后完整输出、字段齐全，不得省略或偷懒只给占位。HTML 附加卡只能排在正文之后、生图之前。【绝对禁止】只有 status+图片没有正文，【绝对禁止】只有正文没有前面的 status。不要在回复里提及这条自检。]`;
  }
  window.buildOfflineFormatReminder = buildOfflineFormatReminder;

  // 线下解析/归一：识别 status/正文/图片并排好顺序。缺段不拦截、
  // 不补写重生成（省额度），有什么显示什么，照常落库。
  const offlineStatusLabels = '日期|时刻|时间|地点|天候|天气|场景|状态|状况|好感度|克制|亲密度|心情|服装|衣着|当前服装|当前想法|当前场景|当前情绪|想法|情绪|位置|阶段|回合|开局|返回主页';
  function offlineImageGenerationEnabled() {
    try {
      return typeof localStorage !== 'undefined' && ['novelai-enabled','google-imagen-enabled','openai-image-enabled','modelscope-image-enabled']
        .some(key => localStorage.getItem(key) === 'true');
    } catch (_) { return false; }
  }
  const offlineStatusEnglishLabels = ['Time','Location','Weather','Stage','Sentence','Status','Mind','DesireMind','Journal','Storytelling','Audience','Date','Place','Mood','Emotion','Thought','Scene','Outfit','Favor','Affection'];
  function offlineStatusLabelHits(text) {
    const plain = String(text || '').replace(/<[^>]+>/g, ' ');
    const labels = offlineStatusLabels.split('|');
    return labels.filter(label => plain.includes(label)).length
      + offlineStatusEnglishLabels.filter(label => new RegExp(`\\b${label}\\b`).test(plain)).length;
  }
  function offlineStatusPosition(nameOrText) {
    const value = String(nameOrText || '');
    if (/bottom|footer|tail|尾部|尾栏/i.test(value)) return 'bottom';
    return 'top';
  }
  function escapeOfflineRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  // 世界书自带思维链：卡要求模型先在 <!-- … -->（或 <thinking> 等）里
  // 推演再写正文，酒馆靠 HTML 注释语义天然隐藏，EPhone 以前转义显示，
  // 注释内容就整段露出来；正文清洗还会把 <!-- 当标签吃掉、只剩尾巴
  // 和 -->。这里通用剥掉：完整注释、未闭合注释、thinking 类标签，
  // 以及开头被吃掉只剩尾巴的孤儿 --> / </thinking>（前面整段是链尾）。
  // 代码围栏里的示例原样保留，不误伤她贴的代码。
  function stripHiddenThoughtText(text, options) {
    const orphanTail = !options || options.orphanTail !== false;
    const stripSegment = segment => {
      let out = String(segment || '');
      out = out.replace(/<!--[\s\S]*?(?:-->|--!>|$)/g, '\n');
      out = out.replace(/<(thinking|think|reasoning|cot|thought|inner[_-]?thoughts?)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '\n');
      out = out.replace(/【\s*(?:思维链|思考过程|内心推演)\s*】[\s\S]*?【\s*\/\s*(?:思维链|思考过程|内心推演)\s*】/g, '\n');
      if (orphanTail) {
        // 孤儿尾巴：开头没有 <!-- 却在靠前处出现独占一行的 -->，
        // 它前面整段都是被吃掉开头的思维链尾巴，整段不要。
        const hasCardTag = value => /<\/?(?:div|section|article|table|aside|details|figure|header|footer|main|nav|form|ul|ol|blockquote|pre|h[1-6]|top_status|bottom_status|status|状态栏)\b/i
          .test(value.replace(/<\/?(?:user|char)>/gi, ''));
        const orphan = out.match(/^[\s\S]*?\n[ \t]*-->[ \t]*\n/);
        if (orphan && orphan[0].length <= 4000 && !hasCardTag(orphan[0])) {
          out = out.slice(orphan[0].length);
        }
        const orphanTag = out.match(/^[\s\S]*?<\/\s*(?:thinking|think|reasoning|cot|thought)\s*>\s*\n?/i);
        if (orphanTag && orphanTag[0].length <= 4000 && !hasCardTag(orphanTag[0])) {
          out = out.slice(orphanTag[0].length);
        }
      }
      return out;
    };
    const source = String(text ?? '');
    // 旧消息若已把整段线上 JSON（含 thought_chain）当正文存下，
    // 显示时重新解析，只留可见正文，思维链和 stage_check 都不露。
    if (/^\s*\[/.test(source) && /"type"\s*:\s*"thought_chain"/.test(source)
      && typeof (window.parseAiResponse || globalThis.parseAiResponse) === 'function') {
      try {
        const visible = (window.parseAiResponse || globalThis.parseAiResponse)(source, { cleanTextFallback: true })
          .filter(action => action && !['thought_chain', 'thought_chain_block'].includes(action.type))
          .map(action => [action.content, action.message, action.dialogue]
            .find(value => typeof value === 'string' && value.trim()) || '')
          .filter(Boolean);
        if (visible.length) return visible.join('\n\n');
      } catch (_) { /* 落回普通剥离 */ }
    }
    if (!source.includes('```')) return stripSegment(source);
    return source.split(/(```[\s\S]*?(?:```|$))/g)
      .map(part => part.startsWith('```') ? part : stripSegment(part)).join('');
  }
  window.stripHiddenThoughtText = stripHiddenThoughtText;
  // HTML 卡（div/section/table 等块级元素，含嵌套卡）整块剥掉：卡里的
  // 标题、说明、批注、菜单等文字一律不算叙事正文。只有卡外纯文本算。
  const offlineHtmlBlockTags = new Set(['div','section','article','table','aside','details','figure','header','footer','main','nav','form','fieldset','ul','ol','dl','pre','blockquote','h1','h2','h3','h4','h5','h6']);
  function splitOfflineHtmlCards(text) {
    const source = String(text || '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n');
    const plain = [];
    const cards = [];
    const tagRe = /<\/?([a-zA-Z][\w-]*)\b[^>]*?\/?>/g;
    let last = 0;
    let depth = 0;
    let cardStart = -1;
    let match;
    while ((match = tagRe.exec(source))) {
      const tag = match[1].toLowerCase();
      const closing = match[0].startsWith('</');
      const selfClosing = /\/>$/.test(match[0]);
      if (!offlineHtmlBlockTags.has(tag)) continue;
      if (!closing && !selfClosing) {
        if (depth === 0) {
          plain.push(source.slice(last, match.index));
          cardStart = match.index;
        }
        depth += 1;
      } else if (closing && depth > 0) {
        depth -= 1;
        if (depth === 0) {
          cards.push(source.slice(cardStart, tagRe.lastIndex));
          last = tagRe.lastIndex;
          cardStart = -1;
        }
      }
    }
    if (depth > 0 && cardStart >= 0) {
      // 未闭合的 HTML 卡残段也整段算卡，不让里面的字冒充正文
      cards.push(source.slice(cardStart));
    } else {
      plain.push(source.slice(last));
    }
    return { plain: plain.join('\n'), cards };
  }
  function stripOfflineBracketStatus(text) {
    // [时间: … | 地点: … | 当前想法: …] 这类整段括号状态（含长想法/场景
    // 描述）整段剥掉；一行里多个「标签: 值 | 标签: 值」同样整行剥掉。
    let out = String(text || '').replace(/\[[^\]]{0,2000}\]/g, segment => {
      const labelHits = (segment.match(new RegExp(`(?:${offlineStatusLabels})\\s*[:：]`, 'g')) || []).length;
      return labelHits >= 2 || (labelHits >= 1 && segment.includes('|')) ? '\n' : segment;
    });
    out = out.replace(/【[^】]{0,2000}】/g, segment => {
      const labelHits = (segment.match(new RegExp(`(?:${offlineStatusLabels})\\s*[:：]`, 'g')) || []).length;
      return labelHits >= 2 ? '\n' : segment;
    });
    return out.split(/\r?\n/).filter(line => {
      const labelHits = (line.match(new RegExp(`(?:${offlineStatusLabels})\\s*[:：]`, 'g')) || []).length;
      return !(labelHits >= 2 && line.includes('|'));
    }).join('\n');
  }
  // 把 status 从正文里完整拎出来（不吞、不改写）：状况栏预设的自定义
  // 标签、<status>、括号状况栏、日期/时刻/地点式 HTML 卡、纯文字标签行
  // 都认。以前只认 HTML 卡和括号段，<status> 里的字段行被正文清洗滤掉，
  // 她看到的就是“前面的 status 没了”。
  // 照 LEPhone 正则识别：全局正则 + 这条聊天的局部（卡内）正则一起用，
  // 按 placement/启停筛选，卡正则命中的段原样保留交给渲染，不靠世界书
  // 明写 status 格式。规则异步从 db.renderingRules 加载后缓存到 WeakMap，
  // 不写进 chat 对象（免得落库）。
  const offlineRegexRulesByChat = new WeakMap();
  function compileOfflineRegexRule(rule) {
    let source = String(rule?.regex ?? rule?.findRegex ?? rule?.find_regex ?? '').trim();
    if (!source) return null;
    let flags = 'g';
    const wrapped = source.match(/^\/(.*)\/([a-z]*)$/s);
    if (wrapped) { source = wrapped[1]; flags = wrapped[2].includes('g') ? wrapped[2] : wrapped[2] + 'g'; }
    try { return new RegExp(source, flags); } catch (_) { return null; }
  }
  function offlineRuleIsStatusLike(rule) {
    const hay = [rule?.name, rule?.scriptName, rule?.regex, rule?.findRegex, rule?.template, rule?.replaceString]
      .filter(Boolean).join(' ');
    return rule?.sourceKind === 'tavern-card-regex'
      || rule?.sourceKind === 'status-bar-preset'
      || /status|state|状态|状况/i.test(hay);
  }
  async function loadOfflineRegexRules(chat) {
    if (!chat || chat.isGroup) return [];
    let rules = [];
    try {
      if (typeof db !== 'undefined' && db?.renderingRules) {
        const all = await db.renderingRules.toArray();
        rules = all.filter(rule => rule
          && rule.isEnabled !== false && rule.enabled !== false && !rule.disabled
          && !(rule.promptOnly && !rule.markdownOnly)
          && (!Array.isArray(rule.chatId) || !rule.chatId.length
            || rule.chatId.includes('global') || rule.chatId.map(String).includes(String(chat.id))));
      }
    } catch (_) { rules = []; }
    const local = [...(Array.isArray(chat.regex_scripts) ? chat.regex_scripts : []),
      ...(Array.isArray(chat.settings?.regexScripts) ? chat.settings.regexScripts : [])]
      .filter(rule => rule && !rule.disabled && !(rule.promptOnly && !rule.markdownOnly));
    // 全局规则只取状态类/酒馆卡规则；局部卡正则照 LEPhone 全用
    const merged = [...rules.filter(offlineRuleIsStatusLike), ...local]
      .sort((a, b) => (a.executionOrder ?? a.options?.order ?? 0) - (b.executionOrder ?? b.options?.order ?? 0));
    offlineRegexRulesByChat.set(chat, merged);
    return merged;
  }
  function extractOfflineStatus(text, chat) {
    let rest = stripHiddenThoughtText(String(text || ''));
    const statusTop = [];
    const statusBottom = [];
    const pushStatus = segment => {
      const value = String(segment || '').trim();
      if (!value) return;
      (offlineStatusPosition(value.slice(0, 80)) === 'bottom' ? statusBottom : statusTop).push(value);
    };
    // 先跑卡正则（LEPhone 式全局+局部）：命中段原样拎出，不改写，
    // 渲染时卡的 find 才能匹配上。过宽的匹配（吞大半正文）不拎。
    const ruleList = (chat && offlineRegexRulesByChat.get(chat)) || [
      ...(Array.isArray(chat?.regex_scripts) ? chat.regex_scripts : []),
      ...(Array.isArray(chat?.settings?.regexScripts) ? chat.settings.regexScripts : [])
    ].filter(rule => rule && !rule.disabled);
    for (const rule of ruleList) {
      const re = compileOfflineRegexRule(rule);
      if (!re) continue;
      rest = rest.replace(re, segment => {
        if (!segment.trim() || segment.length > 3000 || segment.length > rest.length * 0.7) return segment;
        if (/bottom|footer|tail|尾部|尾栏/i.test(String(rule.name || rule.scriptName || ''))) statusBottom.push(segment.trim());
        else pushStatus(segment);
        return '\n';
      });
    }
    const sb = chat?.settings?.statusBar;
    const tagPairs = [];
    if (sb?.tagOpen && sb?.tagClose && sb.tagOpen !== '[时间:') tagPairs.push([sb.tagOpen, sb.tagClose]);
    tagPairs.push(['<status>', '</status>'], ['<状态>', '</状态>'], ['<状况栏>', '</状况栏>']);
    for (const [open, close] of tagPairs) {
      const re = new RegExp(escapeOfflineRegExp(open) + '[\\s\\S]*?' + escapeOfflineRegExp(close), 'gi');
      rest = rest.replace(re, segment => { pushStatus(segment); return '\n'; });
    }
    // 其它自定义标签段：里面有至少两个状况字段就整段算 status，原样保留
    rest = rest.replace(/<([A-Za-z][\w-]*)>([\s\S]*?)<\/\1>/g, (segment, tag, inner) => {
      if (offlineHtmlBlockTags.has(tag.toLowerCase())) return segment;
      // 卡内正则定义的状态标签（top_status/bottom_status/status_bar 等）
      // 不靠世界书明写、也不看里面字段是中文还是英文，整段原样拎出，
      // 交给卡的渲染正则去美化。连续中文标签（<位置>…<服装>…）同理。
      if (/status|state|状态|状况/i.test(tag)
        || offlineStatusLabels.split('|').includes(tag)
        || offlineStatusLabelHits(inner) >= 2) { pushStatus(segment); return '\n'; }
      return segment;
    });
    const { plain, cards } = splitOfflineHtmlCards(rest);
    const extraCards = [];
    for (const card of cards) {
      if (offlineStatusLabelHits(card) >= 2) pushStatus(card);
      else extraCards.push(card.trim());
    }
    rest = plain;
    rest = rest.replace(/\[[^\]]{0,2000}\]/g, segment => {
      const labelHits = (segment.match(new RegExp(`(?:${offlineStatusLabels})\\s*[:：]`, 'g')) || []).length;
      const englishField = new RegExp(`^\\[(?:${offlineStatusEnglishLabels.join('|')})\\|`).test(segment);
      if (englishField || labelHits >= 2 || (labelHits >= 1 && segment.includes('|'))) {
        if (/^\[(?:Stage|Sentence|Status|Mind|DesireMind|Journal|Storytelling|Audience)\|/.test(segment)) statusBottom.push(segment.trim());
        else pushStatus(segment);
        return '\n';
      }
      return segment;
    });
    rest = rest.replace(/【[^】]{0,2000}】/g, segment => {
      const labelHits = (segment.match(new RegExp(`(?:${offlineStatusLabels})\\s*[:：]`, 'g')) || []).length;
      if (labelHits >= 2) { pushStatus(segment); return '\n'; }
      return segment;
    });
    // 纯文字标签行（日期 xxx / 时刻 xxx / 地点 xxx…）：至少两行才算
    // status 块拎走，单行可能是正文里提一句，不动。
    const lines = rest.split(/\r?\n/);
    const labelLine = new RegExp(`^\\s*(?:${offlineStatusLabels})\\s*[:： ]\\s*\\S`);
    const labelLines = lines.filter(line => labelLine.test(line) && line.trim().length <= 120);
    if (labelLines.length >= 2) {
      pushStatus(labelLines.map(line => line.trim()).join('\n'));
      rest = lines.filter(line => !(labelLine.test(line) && line.trim().length <= 120)).join('\n');
    }
    const uniqueTop = [...new Set(statusTop.filter(Boolean))];
    const uniqueBottom = [...new Set(statusBottom.filter(Boolean))];
    return { status: [...uniqueTop, ...uniqueBottom], statusTop: uniqueTop, statusBottom: uniqueBottom, cards: extraCards, rest };
  }
  function offlineNarrativeText(text, chat) {
    const { rest } = extractOfflineStatus(stripHiddenThoughtText(String(text || '')), chat);
    return stripOfflineBracketStatus(rest)
      .replace(/<[^>]+>/g, '\n')
      .replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line
        && !new RegExp(`^(?:【|\\[|<)?\\s*(?:${offlineStatusLabels})\\s*(?:】|\\]|>)?\\s*[:：]`, 'i').test(line)
        && !new RegExp(`^(?:【|\\[|<)\\s*(?:${offlineStatusLabels})`, 'i').test(line)
        && !/^(?:【返回主页】|\[返回主页\]|返回主页)$/.test(line)
        && !/^[\d\s:：.\-/年月日时分秒]+$/.test(line))
      .join('\n')
      .trim();
  }
  function offlineBodyThreshold(chat) {
    const minLength = Number(chat?.settings?.offlineMinLength) > 0 ? Number(chat.settings.offlineMinLength) : 1500;
    return Math.min(600, Math.max(240, Math.round(minLength * 0.35)));
  }
  function offlineActionText(action) {
    if (!action || typeof action !== 'object') return '';
    return [action.content, action.message, action.dialogue, action.description]
      .filter(value => typeof value === 'string' && value.trim())
      .map(value => value.trim()).join('\n');
  }
  function isOfflineTextAction(action) {
    if (!action || typeof action !== 'object') return false;
    if (['offline_text', 'text', 'narration', 'quote_reply'].includes(action.type)) return true;
    return !action.type && !!offlineActionText(action);
  }
  function offlineRequirements(chat) {
    const settings = chat?.settings || {};
    return {
      // 单聊线下 status 必填；只有她明确关掉状况栏（enabled:false）才不验
      status: !chat?.isGroup && settings.statusBar?.enabled !== false,
      image: !chat?.isGroup && (typeof settings.offlineRequireImage === 'boolean'
        ? settings.offlineRequireImage
        : offlineImageGenerationEnabled())
    };
  }
  function analyzeOfflineReply(messages, chat) {
    const rows = Array.isArray(messages) ? messages : [];
    const textRows = rows.filter(isOfflineTextAction);
    const narrative = textRows
      .map(action => offlineNarrativeText(offlineActionText(action), chat)).filter(Boolean).join('\n');
    const bodyLength = narrative.replace(/\s/g, '').length;
    const threshold = offlineBodyThreshold(chat);
    const hasStatus = textRows.some(action => extractOfflineStatus(offlineActionText(action), chat).status.length > 0);
    const hasImage = rows.some(action => /imag|image|photo/i.test(String(action?.type || '')))
      || textRows.some(action => /\[(?:生图|图片|image)\s*[:：]/i.test(offlineActionText(action)));
    const required = offlineRequirements(chat);
    const missing = [];
    if (required.status && !hasStatus) missing.push('status');
    // bottom_status 完整性：卡正则模板/已输出字段表明这张卡用尾部状态栏规范时，
    // Stage/Sentence/Status/Mind/DesireMind/Journal/Storytelling/Audience×3 完整性仅供 analyze 参考，
    // 缺字段也不拦截，半截尾栏照常落库显示。
    const allText = textRows.map(action => offlineActionText(action)).join('\n');
    const bottomMatch = /<bottom_status>([\s\S]*?)<\/bottom_status>/i.exec(allText);
    const ruleText = [...(offlineRegexRulesByChat.get(chat) || []),
      ...(Array.isArray(chat?.regex_scripts) ? chat.regex_scripts : []),
      ...(Array.isArray(chat?.settings?.regexScripts) ? chat.settings.regexScripts : [])]
      .map(rule => `${rule?.findRegex || rule?.regex || ''} ${rule?.replaceString || rule?.template || ''}`).join('\n');
    const bottomExpected = /bottom_status/i.test(ruleText)
      && /(?:DesireMind|Journal|Storytelling|Audience)/.test(ruleText);
    const bottomFields = ['Stage', 'Sentence', 'Status', 'Mind', 'DesireMind', 'Journal', 'Storytelling'];
    const bottomInner = bottomMatch ? bottomMatch[1] : '';
    const bottomLooksSpec = bottomFields.some(field => new RegExp(`\\[${field}\\|`).test(bottomInner));
    let missingBottomFields = [];
    if (required.status && (bottomExpected || bottomLooksSpec)) {
      missingBottomFields = bottomFields.filter(field => !new RegExp(`\\[${field}\\|[^\\]]+\\]`).test(bottomInner));
      const audienceCount = (bottomInner.match(/\[Audience\|[^\]]+\]/g) || []).length;
      if (audienceCount < 3) missingBottomFields.push(`Audience×${3 - audienceCount}`);
      if (missingBottomFields.length) missing.push('bottomStatus');
    }
    if (bodyLength < threshold) missing.push('body');
    if (required.image && !hasImage) missing.push('image');
    return {
      ok: missing.length === 0,
      missing,
      required,
      bodyLength,
      threshold,
      hasImage,
      hasStatus,
      missingBottomFields
    };
  }
  // 单聊线下归一，固定顺序：首部 status → 长文正文 → HTML 附加卡
  // → 尾部 status → 图片最后（卡里首尾两个 status 各回原位）。status 无论模型放在哪都拎到最前且原样保留，不再被
  // 正文清洗吞掉。群聊保持原顺序只做校验。
  function normalizeOfflineReply(messages, chat) {
    const rows = Array.isArray(messages) ? messages : [];
    if (chat?.isGroup) return rows;
    const bodyParts = [];
    const statusTopParts = [];
    const statusBottomParts = [];
    const cardParts = [];
    const extras = [];
    const extraFields = {};
    for (const action of rows) {
      if (!isOfflineTextAction(action)) { extras.push(action); continue; }
      const text = offlineActionText(action);
      if (text) {
        const split = extractOfflineStatus(text, chat);
        statusTopParts.push(...(split.statusTop || split.status));
        statusBottomParts.push(...(split.statusBottom || []));
        cardParts.push(...split.cards);
        const narrative = offlineNarrativeText(text, chat);
        if (narrative.replace(/\s/g, '').length >= 80) {
          bodyParts.push(narrative);
        } else if (narrative && !split.status.length && !split.cards.length) {
          // 短文本且不是 status/卡（例如一句旁白），别吞，留作附加卡
          cardParts.push(text);
        }
      }
      for (const field of ['heartfeltVoice', 'randomJottings', 'customThoughts', 'thoughts']) {
        if (action[field] != null && action[field] !== '') extraFields[field] = action[field];
      }
    }
    if (!bodyParts.length) return rows;
    const normalized = [];
    const uniqueTop = [...new Set(statusTopParts.filter(Boolean))];
    const uniqueBottom = [...new Set(statusBottomParts.filter(Boolean))];
    if (uniqueTop.length) normalized.push({ type: 'text', content: uniqueTop.join('\n') });
    normalized.push({ type: 'offline_text', content: bodyParts.join('\n\n'), ...extraFields });
    if (cardParts.length) normalized.push({ type: 'text', content: [...new Set(cardParts)].join('\n') });
    if (uniqueBottom.length) normalized.push({ type: 'text', content: uniqueBottom.join('\n') });
    return normalized.concat(extras);
  }
  function buildOfflineRepairPrompt(chat, analysis) {
    const settings = chat?.settings || {};
    const minLength = Number(settings.offlineMinLength) > 0 ? Number(settings.offlineMinLength) : 1500;
    const maxLength = Number(settings.offlineMaxLength) > 0 ? Number(settings.offlineMaxLength) : 2000;
    const missingNames = { status: '前面的 status 状态卡', bottomStatus: `尾部 <bottom_status> 完整字段（缺 ${(analysis?.missingBottomFields || []).join('、') || '字段'}，须 Stage/Sentence/Status/Mind/DesireMind/Journal/Storytelling/Audience 三组齐全）`, body: `长文正文（有效叙事约 ${analysis?.bodyLength || 0} 字）`, image: '最后的生图标记' };
    const missing = (analysis?.missing?.length ? analysis.missing : ['body'])
      .map(key => missingNames[key] || key).join('、');
    const imageEnabled = offlineRequirements(chat).image;
    return `[系统指令·线下补写：你上一条回复不合格，缺：${missing}。现在直接重新输出完整一轮，纯文字小说体、不要 JSON，顺序固定三段齐全：①最前面先输出 status 状态卡（优先照卡/世界书/卡内正则/上一轮已有的 status 格式原样，如 <top_status>/<bottom_status> 标签字段别改名别合并、首尾两个都给；没先例才用 [时间: xx | 地点: xx | 当前服装: xx | 当前想法: xx | 当前场景: xx | 当前情绪: xx]），不可省略；若卡要求 <bottom_status> 尾部状态栏，必须在正文结束后完整输出且字段齐全、顺序固定：[Stage|阶段X|四字关系词]、[Sentence|诗句]、[Status|好感度|克制度|欲望值]、[Mind|心理活动]、[DesireMind|欲望想法]、[Journal|随笔|他人评语]、[Storytelling|传闻类型|话本正文]、[Audience|看客|发言] 三组，严禁省略任一字段、严禁改名合并，Journal/Storytelling 多段用真实换行不要写 \\n；②紧接着写 ${minLength}–${maxLength} 字完整长文正文，紧接上一轮剧情，包含场景、动作、神态、心理与对白，并回应对方刚才的话，status/HTML 卡内文字不算正文；③${imageEnabled ? '全文最后一行单独写 [生图: 画面描述]，不可省略' : '不要输出生图标记'}。上一条已有的 status 时间地点、正文剧情和图片意图保留并补齐缺项，不要只补缺的那一段就交差。不要解释、不要道歉、不要提及补写。]`;
  }
  // LEPhone 式纯文本线下回复解析：整段就是长文，末尾 [生图: …] 拆成
  // 图片行动；模型若仍回 JSON 数组则返回 null 交回原解析器兼容。
  function parseOfflinePlainReply(content, chat) {
    const raw = String(content || '').trim();
    if (!raw || chat?.isGroup) return null;
    const unfenced = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (unfenced.startsWith('[')) {
      try {
        const parsed = JSON.parse(unfenced);
        if (Array.isArray(parsed) && parsed.some(row => row && typeof row === 'object')) return null;
      } catch (_) { /* 不是 JSON 数组，按纯文本长文处理 */ }
    }
    let body = stripHiddenThoughtText(raw);
    const actions = [];
    const imageMatch = body.match(/\n?\s*\[(?:生图|图片|image)\s*[:：]\s*([^\]]+)\]\s*$/i);
    if (imageMatch) {
      body = body.slice(0, imageMatch.index).trim();
      let imageType = 'modelscopeimag';
      try {
        if (localStorage.getItem('novelai-enabled') === 'true') imageType = 'naiimag';
        else if (localStorage.getItem('google-imagen-enabled') === 'true') imageType = 'googleimag';
        else if (localStorage.getItem('openai-image-enabled') === 'true') imageType = 'openaiimag';
      } catch (_) {}
      actions.push({ type: imageType, prompt: imageMatch[1].trim() });
    }
    if (!body) return actions.length ? actions : null;
    return [{ type: 'offline_text', content: body }, ...actions];
  }
  window.OfflineReplyGuard = {
    analyze: analyzeOfflineReply,
    normalize: normalizeOfflineReply,
    narrativeText: offlineNarrativeText,
    threshold: offlineBodyThreshold,
    repairPrompt: buildOfflineRepairPrompt,
    parsePlain: parseOfflinePlainReply,
    stripHiddenThought: stripHiddenThoughtText,
    extractStatus: extractOfflineStatus,
    requirements: offlineRequirements,
    loadRules: loadOfflineRegexRules
  };

  function autoOfflineMessageText(message) {
    if (!message) return '';
    const content = message.content;
    if (typeof content === 'string') {
      const trimmed = content.trim();
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          const rows = Array.isArray(parsed) ? parsed : [parsed];
          const texts = rows.map(row => typeof row === 'string' ? row : (row?.content || row?.text || '')).filter(Boolean);
          if (texts.length) return texts.join('\n');
        } catch (_) {}
      }
      return content;
    }
    if (Array.isArray(content)) {
      return content.map(row => typeof row === 'string' ? row : (row?.content || row?.text || '')).filter(Boolean).join('\n');
    }
    return '';
  }

  function autoOfflineMessageIdentity(message) {
    if (!message) return '';
    const text = typeof message.content === 'string' ? message.content : '';
    return `${message.timestamp || ''}:${text.slice(0, 80)}`;
  }

  // 手动切换（胶囊/设置页）时记录：只对当时最新一条用户消息生效，
  // 重新生成这条不会被自动切回去；发了新消息身份就变了，自动识别照常。
  function markAutoOfflineManualOverride(chat, nowOffline) {
    if (!chat) return;
    chat.settings = chat.settings || {};
    const history = Array.isArray(chat.history) ? chat.history : [];
    const latestUser = [...history].reverse().find(message => message.role === 'user' && !message.isHidden);
    chat.settings.autoOfflineManualOverride = {
      key: autoOfflineMessageIdentity(latestUser),
      mode: nowOffline ? 'offline' : 'online',
      at: Date.now()
    };
    delete chat.settings.autoOfflineLastMessageKey;
  }

  const AUTO_OFFLINE_PATTERNS = [
    /(?:切(?:到|成)?|转|进入|开启)线下|线下模式|面对面(?:聊|说|讲)?/,
    // 只认明确指向对方的真见面：泛地点/开门/拿外卖不算（2026-12-31 误判收紧）。
    /(?:我|我们|他|她)?(?:已经)?(?:到|来)了?(?:你|他|她)(?:家|楼下|门口|面前|身边|对面)/,
    /(?:在|到)(?:你|他|她)(?:面前|身边|对面)/,
    /见到你了|看见你了|看到你了|你来啦|你来了|你到了|抬头(?:就)?(?:看见|看到)你/,
    /(?:我们|终于)?见面(?:啦|了)|见着(?:你|他|她)了/,
    /坐在(?:你|他|她)(?:对面|旁边|身边)|站在(?:你|他|她)(?:面前|身边|身后)|走到(?:你|他|她)(?:面前|身边)|就在(?:你|他|她)(?:面前|身边|对面)/,
    /(?:抱住|抱着|牵着|握住|搂住|靠在|扑进|吻住|亲了|摸了摸|揉了揉)[^，。！？\n]{0,10}(?:你|他|她|怀里|手|肩|腰|头)/,
    /(?:我)?(?:来找你了|来找你啦)/,
    /(?:躺|坐|靠|趴|窝)(?:在|到)?(?:你|他|她)(?:身边|怀里)/,
    /(?:拉着|牵着|挽着|握着|抱着|搂着|贴着|靠着|蹭着)[^，。！？\n]{0,8}(?:你|他|她|手|胳膊|肩|腰)/
  ];
  const AUTO_ONLINE_PATTERNS = [
    /(?:切(?:回|到|成)?|转|回到)线上|线上模式|手机上聊|微信(?:上)?聊|(?:在)?(?:手机|微信|线上)(?:上)?(?:聊|说)/,
    /(?:我|我们|他|她)?(?:已经)?(?:到家了|回到家了|回宿舍了|到宿舍了|回去了|先走了|先回去了|我走了|离开了)/,
    /(?:到家|回去|回宿舍)(?:了)?[^，。！？\n]{0,8}(?:发消息|联系你|跟你说|聊)/,
    /(?:我)?先走(?:啦|了)|先回去(?:啦|了)|路上小心/,
    /(?:我|我们|他|她)?(?:已经)?(?:回家了|回家啦|回去啦|走啦|离开啦|分开啦|各回各家)/,
    /(?:他|她|我)走了(?![几过进来到向])/,
    /挂(?:了)?(?:电话|视频)|视频(?:通话)?里|电话里|语音通话里/
  ];
  const AUTO_SCENE_GUARD = /明天|后天|下次|以后|将来|等会儿|待会儿|一会儿|马上|准备|打算|计划|如果|要是|假如|梦里|梦见|昨天|上次|之前|曾经|约好|约了|能不能|要不要|可以吗|想见|想去|想来/;

  function autoOfflineLastCue(text, patterns) {
    let best = null;
    for (const pattern of patterns) {
      const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g';
      const regex = new RegExp(pattern.source, flags);
      let match;
      while ((match = regex.exec(text))) {
        // 未来/假设/回忆只挡住紧挨着它的那处线索：长条里别处出现“明天/准备”
        // 不该把整段已经见面的描写全否掉（长消息识别不了的根源之一）。
        const clauseStart = Math.max(
          text.lastIndexOf('。', match.index - 1),
          text.lastIndexOf('！', match.index - 1),
          text.lastIndexOf('？', match.index - 1),
          text.lastIndexOf('\n', match.index - 1)
        ) + 1;
        const before = text.slice(Math.max(clauseStart, match.index - 24), match.index);
        const guarded = AUTO_SCENE_GUARD.test(before)
          && !/(?:已经|早就|刚刚|刚才)/.test(before + match[0]);
        if (!guarded && (!best || match.index >= best.index)) best = { index: match.index, text: match[0] };
        if (!match[0]) regex.lastIndex += 1;
      }
    }
    return best;
  }

  // 长条线下写法：整段动作/神态/对白叙事（括号动作、「」对白、第三人称描写），
  // 本身就是当面场景，不必非等“到楼下/开门”这类词出现。
  function autoOfflineLongFormCue(text) {
    const compact = text.replace(/\s/g, '');
    if (compact.length < 60) return null;
    const actionBrackets = (text.match(/[（(][^）)\n]{2,60}[）)]/g) || []).length;
    const dialogueQuotes = (text.match(/[「“][^」”\n]{1,80}[」”]/g) || []).length;
    const narrationVerbs = (text.match(/(?:躺|坐|站|走|抱|靠|拉|牵|挽|搂|亲|吻|摸|蹭|扑|贴|凑|抬头|低头|看着|望着|盯着|笑着|哭着|伸手|转身|回头|点头|摇头|皱眉|挑眉|勾唇|垂眸|眼眶|指尖|掌心|怀里|身边|对面|床边|沙发)/g) || []).length;
    const score = actionBrackets * 2 + dialogueQuotes + Math.min(narrationVerbs, 6);
    // 线索位置取最后一段叙事标记处，段尾若已写分开/微信聊，线上线索仍能赢。
    const cueIndex = Math.max(text.lastIndexOf('）'), text.lastIndexOf('」'), text.lastIndexOf('”'), 0);
    if (compact.length >= 120 && score >= 4) return { index: cueIndex, text: '长条叙事' };
    if (compact.length >= 60 && actionBrackets >= 1 && score >= 5) return { index: cueIndex, text: '长条叙事' };
    return null;
  }

  function detectAutoOfflineScene(latestText, previousText = '') {
    const latest = String(latestText || '').trim();
    if (!latest) return null;
    const explicitOffline = /(?:切(?:到|成)?|转|进入|开启)线下|线下模式/.test(latest);
    const explicitOnline = /(?:切(?:回|到|成)?|转|回到)线上|线上模式/.test(latest);
    if (explicitOffline && !explicitOnline) return { mode: 'offline', reason: '你说了切线下' };
    if (explicitOnline && !explicitOffline) return { mode: 'online', reason: '你说了切线上' };

    // 最新消息只是短短应答时，结合上一条角色消息判断场景是否已经变了
    // （如角色说“我到你楼下了”，她回“来啦/开门啦”）。
    const shortReply = latest.replace(/[\s，。！？~～…,.!?]/g, '').length <= 8;
    const combined = shortReply && previousText ? `${previousText}\n${latest}` : latest;
    // 未来/假设/回忆在 autoOfflineLastCue 里按线索就近判断，不再整段一票否决，
    // 否则长条里随口一句“明天”就会让整段见面描写识别不了。
    const offlineCue = autoOfflineLastCue(combined, AUTO_OFFLINE_PATTERNS);
    const onlineCue = autoOfflineLastCue(combined, AUTO_ONLINE_PATTERNS);
    // 短应答结合上一条时，线索若只在上一条角色消息里，标 fromPrevious，
    // 这样她手动切过之后不会被旧消息带回去（见 applyAutoOfflineDetect）。
    const latestHasCue = autoOfflineLastCue(latest, AUTO_OFFLINE_PATTERNS)
      || autoOfflineLastCue(latest, AUTO_ONLINE_PATTERNS);
    const fromPrevious = !!(shortReply && previousText && !latestHasCue);
    if (offlineCue && onlineCue) {
      return offlineCue.index > onlineCue.index
        ? { mode: 'offline', reason: '检测到见面啦', fromPrevious }
        : { mode: 'online', reason: '检测到分开啦', fromPrevious };
    }
    if (offlineCue) return { mode: 'offline', reason: '检测到见面啦', fromPrevious };
    if (onlineCue) return { mode: 'online', reason: '检测到分开啦', fromPrevious };
    // 用户这条没写场景变化时，再看上一条角色消息的结尾：
    // 分开/见面常常是角色先说的（“我先走了，到家给你发消息”），
    // 只认结尾一小段，免得长篇线下描写里的动作词把模式带偏。
    if (previousText && !shortReply) {
      const tail = String(previousText).slice(-160);
      const prevOffline = autoOfflineLastCue(tail, AUTO_OFFLINE_PATTERNS);
      const prevOnline = autoOfflineLastCue(tail, AUTO_ONLINE_PATTERNS);
      if (prevOffline && prevOnline) {
        return prevOffline.index > prevOnline.index
          ? { mode: 'offline', reason: '检测到见面啦', fromPrevious: true }
          : { mode: 'online', reason: '检测到分开啦', fromPrevious: true };
      }
      if (prevOffline) return { mode: 'offline', reason: '检测到见面啦', fromPrevious: true };
      if (prevOnline) return { mode: 'online', reason: '检测到分开啦', fromPrevious: true };
    }
    return null;
  }

  async function applyAutoOfflineDetect(chat, triggerMessage) {
    if (!chat || chat.isSpectatorGroup) return null;
    chat.settings = chat.settings || {};
    // 默认关：只有显式打开（true）才自动识别，未设置/旧数据一律不切。
    if (chat.settings.enableAutoOfflineDetect !== true) return null;
    const history = Array.isArray(chat.history) ? chat.history : [];
    const latestUser = triggerMessage?.role === 'user' && !triggerMessage.isHidden
      ? triggerMessage
      : [...history].reverse().find(message => message.role === 'user' && !message.isHidden);
    if (!latestUser) return null;
    // 连发多段合并识别：她常常分好几条发（短句+表情包+括号动作），
    // 线索可能在前面几段，只看最后一条就会漏。取上一条角色回复之后
    // 连着的全部用户消息（最多 12 段）拼起来一起判断。
    const latestIndex = history.lastIndexOf(latestUser);
    const segmentMessages = [];
    if (latestIndex >= 0) {
      for (let i = latestIndex; i >= 0 && segmentMessages.length < 12; i -= 1) {
        const message = history[i];
        if (message.role === 'assistant' && !message.isHidden) break;
        if (message.role === 'user' && !message.isHidden) segmentMessages.unshift(message);
      }
    }
    if (!segmentMessages.includes(latestUser)) segmentMessages.push(latestUser);
    const latestText = segmentMessages.map(autoOfflineMessageText).filter(Boolean).join('\n')
      || autoOfflineMessageText(latestUser);
    // 每条新消息都重新识别，不再用旧的“只识别一次”守卫挡住后续切换；
    // 只有手动纠正过的当前这一条（重新生成时）才跳过，下一条新消息照常识别。
    delete chat.settings.autoOfflineLastMessageKey;
    const override = chat.settings.autoOfflineManualOverride;
    if (override && override.key && override.key === autoOfflineMessageIdentity(latestUser)) return null;
    const firstSegmentIndex = segmentMessages.length ? history.indexOf(segmentMessages[0]) : latestIndex;
    const previous = firstSegmentIndex > 0
      ? [...history.slice(0, firstSegmentIndex)].reverse().find(message => message.role === 'assistant' && !message.isHidden)
      : null;
    const result = detectAutoOfflineScene(latestText, autoOfflineMessageText(previous));
    if (!result) return null;
    // 线索只来自上一条角色消息、且她在这条之后手动切过模式时，尊重手动结果，
    // 不被旧的角色消息带回去；她自己新消息里的线索不受影响。
    if (result.fromPrevious && override && Number(override.at) >= Number(previous?.timestamp || 0)) return null;
    const nowOffline = result.mode === 'offline';
    const wasOffline = chat.settings.isOfflineMode === true;
    if (wasOffline === nowOffline) return null;
    chat.settings.isOfflineMode = nowOffline;
    if (nowOffline) {
      if (!(Number(chat.settings.offlineMinLength) > 0)) chat.settings.offlineMinLength = 1500;
      if (!(Number(chat.settings.offlineMaxLength) > 0)) chat.settings.offlineMaxLength = 2000;
      chat.history.push({
        role: 'system',
        content: '[系统指令：场景已切换！你们现在已经见面、同处一地，进入线下模式。请按线下模式用动作、神态、心理与对白描写当面互动，不要再写成隔着手机发消息。]',
        modeSwitch: 'offline',
        timestamp: Date.now(),
        isHidden: true
      });
    } else {
      chat.history.push({
        role: 'system',
        content: buildOnlineSwitchInstruction(true),
        modeSwitch: 'online',
        timestamp: Date.now(),
        isHidden: true
      });
    }
    await db.chats.put(chat);
    const toggle = document.getElementById('offline-mode-toggle');
    if (toggle) toggle.checked = nowOffline;
    const options = document.getElementById('offline-mode-options');
    if (options) options.style.display = nowOffline ? 'block' : 'none';
    updateOfflineQuickToggle(chat);
    showToast(nowOffline
      ? `${result.reason}，已自动切到线下模式（${chat.settings.offlineMinLength}–${chat.settings.offlineMaxLength}字）`
      : `${result.reason}，已自动切回线上模式`);
    return result;
  }
  window.AutoOfflineDetect = { detect: detectAutoOfflineScene, applyBeforeReply: applyAutoOfflineDetect, markManualOverride: markAutoOfflineManualOverride };

  async function renderChatInterface(chatId, options = {}) {
    window.ChatFiles?.sync(state.chats[chatId]);
    const scrollPosition = options.preserveScroll ? captureChatScrollPosition(chatId) : null;
    const preserveHistoryMode = scrollPosition && !scrollPosition.atBottom && scrollPosition.historyMode;
    state.isViewingHistoryMode = !!preserveHistoryMode;
    state.historyCenterTimestamp = preserveHistoryMode ? scrollPosition.historyCenterTimestamp : null;
    const returnBtn = document.getElementById('return-to-latest-btn');
    if (returnBtn) returnBtn.style.display = preserveHistoryMode ? 'block' : 'none';

    applyButtonOrder();
    cleanupWaimaiTimers();
    const chat = state.chats[chatId];
    if (!chat) return;
    window.PromptMacroSettings?.renderObservations();
    if (window.CharacterBond) {
      window.CharacterBond.ensureChat(chat);
      window.CharacterBond.reconcile(chat);
      window.CharacterBond.refreshVisibleUi(chat);
    }

    exitSelectionMode();

    const messagesContainer = document.getElementById('chat-messages');
    const chatInputArea = document.getElementById('chat-input-area');
    const lockOverlay = document.getElementById('chat-lock-overlay');
    const lockContent = document.getElementById('chat-lock-content');

    messagesContainer.dataset.theme = chat.settings.theme || 'default';
    
    // 如果是自定义主题，动态注入自定义颜色的 CSS 变量
    if (chat.settings.theme && chat.settings.theme.startsWith('custom_')) {
      try {
        const savedThemesStr = localStorage.getItem('custom_bubble_themes');
        if (savedThemesStr) {
          const customThemes = JSON.parse(savedThemesStr);
          const currentCustomTheme = customThemes.find(t => t.id === chat.settings.theme);
          if (currentCustomTheme) {
            messagesContainer.style.setProperty('--custom-user-bg', currentCustomTheme.userColor);
            messagesContainer.style.setProperty('--custom-ai-bg', currentCustomTheme.aiColor);
          }
        }
      } catch (e) {
        console.error("加载自定义气泡主题颜色失败", e);
      }
    }
    
    const fontSize = chat.settings.fontSize || 13;
    messagesContainer.style.setProperty('--chat-font-size', `${fontSize}px`);
    window.refreshAppearanceVariables?.(chat);

    document.getElementById('chat-header-title').textContent = chat.name;
    updateOfflineQuickToggle(chat);
    window.updateBranchSwitchBtn?.(chat);
    const statusContainer = document.getElementById('chat-header-status');
    const statusTextEl = statusContainer.querySelector('.status-text');

    if (chat.isGroup) {
      statusContainer.style.display = 'none';
      document.getElementById('chat-header-title-wrapper').style.justifyContent = 'center';
    } else {
      statusContainer.style.display = 'flex';
      document.getElementById('chat-header-title-wrapper').style.justifyContent = 'flex-start';
      statusTextEl.textContent = chat.status?.text || '在线';
      statusContainer.classList.toggle('busy', chat.status?.isBusy || false);
    }

    const chatScreen = document.getElementById('chat-interface-screen');
    const individualBg = chat.settings.background;
    const globalBg = state.globalSettings.globalChatBackground;
    chatScreen.classList.toggle('has-chat-wallpaper', !!(individualBg || globalBg));

    if (individualBg) {
      chatScreen.style.backgroundImage = `url("${individualBg}")`;
      chatScreen.style.backgroundColor = 'transparent';
    } else if (globalBg) {
      chatScreen.style.backgroundImage = `url("${globalBg}")`;
      chatScreen.style.backgroundColor = 'transparent';
    } else {
      chatScreen.style.backgroundImage = 'none';
      chatScreen.style.backgroundColor = 'var(--chat-page-bg, #f0f2f5)';
    }


    if (chat.isSpectatorGroup) {
      chatInputArea.style.display = 'none';
      lockOverlay.style.display = 'flex';
      lockContent.innerHTML = `
                    <span class="lock-text">正在围观AI们的群聊...</span>
                    <div class="spectator-actions-container">
                        <button id="spectator-reroll-btn" class="lock-action-btn secondary" title="重新生成上一轮对话">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4"></path>
                                <path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"></path>
                            </svg>
                        </button>
                        <button id="spectator-propel-btn" class="lock-action-btn">🎬 推进剧情</button>
                        <button id="spectator-edit-btn" class="lock-action-btn secondary" title="导演剪辑室：编辑AI上一轮的响应">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"></path>
                                <line x1="16" y1="8" x2="2" y2="22"></line>
                                <line x1="17.5" y1="15" x2="9" y2="15"></line>
                            </svg>
                        </button>
                    </div>
                `;
      document.getElementById('spectator-propel-btn').onclick = triggerSpectatorGroupAiAction;
    } else {
      chatInputArea.style.display = 'flex';
      lockOverlay.style.display = 'none';
      lockContent.innerHTML = '';
      if (!chat.isGroup && chat.relationship.status !== 'friend') {
        lockOverlay.style.display = 'flex';
        chatInputArea.style.visibility = 'hidden';

        let lockHtml = '';
        switch (chat.relationship.status) {
          case 'blocked_by_user':
            const isSimulationRunning = simulationIntervalId !== null;
            const blockedTimestamp = chat.relationship.blockedTimestamp;
            const cooldownHours = state.globalSettings.blockCooldownHours || 1;
            const cooldownMilliseconds = cooldownHours * 60 * 60 * 1000;
            const timeSinceBlock = Date.now() - blockedTimestamp;
            const isCooldownOver = timeSinceBlock > cooldownMilliseconds;
            const timeRemainingMinutes = Math.max(0, Math.ceil((cooldownMilliseconds - timeSinceBlock) / (1000 * 60)));

            lockHtml = `
                                <span class="lock-text">你已将"${chat.name}"拉黑。</span>
                                <button id="unblock-btn" class="lock-action-btn">解除拉黑</button>
                                <div style="margin-top: 20px; padding: 10px; border: 1px dashed #ccc; border-radius: 8px; font-size: 11px; text-align: left; color: #666; background: rgba(0,0,0,0.02);">
                                    <strong style="color: #333;">【开发者诊断面板】</strong><br>
                                    - 后台活动总开关: ${state.globalSettings.enableBackgroundActivity ? '<span style="color: green;">已开启</span>' : '<span style="color: red;">已关闭</span>'}<br>
                                    - 系统心跳计时器: ${isSimulationRunning ? '<span style="color: green;">运行中</span>' : '<span style="color: red;">未运行</span>'}<br>
                                    - 当前角色状态: <strong>${chat.relationship.status}</strong><br>
                                    - 需要冷静(小时): <strong>${cooldownHours}</strong><br>
                                    - 冷静期是否结束: ${isCooldownOver ? '<span style="color: green;">是</span>' : `<span style="color: orange;">否 (还剩约 ${timeRemainingMinutes} 分钟)</span>`}<br>
                                    - 触发条件: ${isCooldownOver && state.globalSettings.enableBackgroundActivity ? '<span style="color: green;">已满足，等待下次系统心跳</span>' : '<span style="color: red;">未满足</span>'}
                                </div>
                                <button id="force-apply-check-btn" class="lock-action-btn secondary" style="margin-top: 10px;">强制触发一次好友申请检测</button>
                            `;
            break;
          case 'blocked_by_ai':
            lockHtml = `
                                <span class="lock-text">你被对方拉黑了。</span>
                                <button id="apply-friend-btn" class="lock-action-btn">重新申请加为好友</button>
                            `;
            break;
          case 'pending_user_approval':
            lockHtml = `
                                <span class="lock-text">"${chat.name}"请求添加你为好友：<br><i>"${chat.relationship.applicationReason}"</i></span>
                                <button id="accept-friend-btn" class="lock-action-btn">接受</button>
                                <button id="reject-friend-btn" class="lock-action-btn secondary">拒绝</button>
                            `;
            break;
          case 'pending_ai_approval':
            lockHtml = `<span class="lock-text">好友申请已发送，等待对方通过...</span>`;
            break;
        }
        lockContent.innerHTML = lockHtml;
      } else {
        lockOverlay.style.display = 'none';
        chatInputArea.style.visibility = 'visible';
      }
    }

    disposeChatMessageDom();
    const renderVersion = chatRenderVersion;
    chatScrollRestoreVersion = renderVersion;
    messagesContainer.dataset.chatId = chatId;
    try {
    const history = chat.history;
    currentRenderedCount = 0;
    const renderWindow = state.globalSettings.chatRenderWindow || 50;
    let startIndex = Math.max(0, history.length - renderWindow);
    let endIndex = history.length;
    if (scrollPosition && !scrollPosition.atBottom) {
      // 保留对象引用可跟随编辑时重排的时间戳；数据库重读的消息用原时间戳匹配。
      const indexes = new Map(history.map((message, index) => [message, index]));
      const timestamps = new Map(history.map((message, index) => [message.timestamp, index]));
      scrollPosition.anchors = scrollPosition.anchors.map(anchor => {
        const index = indexes.get(anchor.message) ?? timestamps.get(anchor.timestamp);
        return { ...anchor, message: index === undefined ? null : history[index], index };
      });
      const surviving = scrollPosition.anchors.filter(anchor => anchor.index !== undefined);
      if (surviving.length) {
        startIndex = Math.min(...surviving.map(anchor => anchor.index));
        if (preserveHistoryMode) endIndex = Math.min(history.length, Math.max(startIndex + renderWindow, ...surviving.map(anchor => anchor.index + 1)));
      }
    }
    const initialMessages = history.slice(startIndex, endIndex);



    const fragment = document.createDocumentFragment();
    let lastTimestamp = null;


    // 并行建元素（顺序不变），别让 50 条消息逐条 await 串成长队。
    const renderedEls = await Promise.all(initialMessages.map(msg => createMessageElement(msg, chat, true)));
    if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) return;
    initialMessages.forEach((msg, index) => {

      if (!msg.isHidden) {
        const storyStamp = window.StoryTime?.message(msg) ?? msg.timestamp;
        if (lastTimestamp !== null && Math.abs(storyStamp - lastTimestamp) > 600000) {

          fragment.appendChild(createSystemTimestampElement(storyStamp,chat));
        }
        lastTimestamp = storyStamp;
      }


      const messageEl = renderedEls[index];
      if (messageEl) {
        chatMessageReferences.set(messageEl, msg);
        fragment.appendChild(messageEl);
      }
    });


    if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) return;
    messagesContainer.appendChild(fragment);

    currentRenderedCount = initialMessages.length;

    const typingIndicator = document.createElement('div');
    typingIndicator.id = 'typing-indicator';
    typingIndicator.style.display = 'none';
    typingIndicator.textContent = '对方正在输入...';
    messagesContainer.appendChild(typingIndicator);
    const images = messagesContainer.querySelectorAll('img');
    const imageLoadPromises = [];

    images.forEach(img => {

      if (!img.complete) {

        imageLoadPromises.push(waitForChatImage(img));
      }
    });


    let restoredScrollTop = null;
    const scrollToLatest = () => {
      if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) return;
      if (!document.getElementById('chat-interface-screen').classList.contains('active')) return;
      // 图片迟到时不覆盖用户已经改变的阅读位置。
      if (restoredScrollTop !== null && Math.abs(messagesContainer.scrollTop - restoredScrollTop) > 1) return;
      let restoredAnchor = false;
      if (scrollPosition && !scrollPosition.atBottom) {
        const elements = new Map(Array.from(messagesContainer.querySelectorAll('.message-wrapper'), element => [chatMessageReferences.get(element), element]));
        const anchors = scrollPosition.anchors.slice(scrollPosition.visibleIndex).concat(scrollPosition.anchors.slice(0, scrollPosition.visibleIndex).reverse());
        for (const anchor of anchors) {
          const element = anchor.message && elements.get(anchor.message);
          if (!element) continue;
          const top = messagesContainer.getBoundingClientRect().top + messagesContainer.clientTop;
          messagesContainer.scrollTop += element.getBoundingClientRect().top - top - anchor.offset;
          restoredAnchor = true;
          break;
        }
      }
      if (!restoredAnchor) messagesContainer.scrollTop = messagesContainer.scrollHeight;
      restoredScrollTop = messagesContainer.scrollTop;
    };
    Promise.all(imageLoadPromises).then(() => {
      requestAnimationFrame(scrollToLatest);
    }).catch(err => {
      console.error("等待图片加载时出错:", err);
      requestAnimationFrame(scrollToLatest);
    });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      scrollToLatest();
      if (chatScrollRestoreVersion === renderVersion) chatScrollRestoreVersion = null;
    }));
    } catch (error) {
      if (chatScrollRestoreVersion === renderVersion) chatScrollRestoreVersion = null;
      throw error;
    }
  }




  async function loadMoreMessages() {
    if (isLoadingMoreMessages || chatScrollRestoreVersion === chatRenderVersion) return;
    isLoadingMoreMessages = true;

    const messagesContainer = document.getElementById('chat-messages');
    const chat = state.chats[state.activeChatId];
    const chatId = state.activeChatId;
    const renderVersion = chatRenderVersion;
    if (!chat) {
      isLoadingMoreMessages = false;
      return;
    }

    // 历史模式下暂时禁用上滑加载，或者提示用户返回最新
    if (state.isViewingHistoryMode) {
      isLoadingMoreMessages = false;
      return;
    }

    showLoader(messagesContainer, 'top');
    const oldScrollHeight = messagesContainer.scrollHeight;
    const oldScrollTop = messagesContainer.scrollTop;

    try {
    await new Promise(resolve => setTimeout(resolve, 100));

    if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) {
      isLoadingMoreMessages = false;
      return;
    }
    if (Math.abs(messagesContainer.scrollTop - oldScrollTop) > 1) {
      hideLoader(messagesContainer);
      isLoadingMoreMessages = false;
      return;
    }


    const totalMessages = chat.history.length;
    const renderWindow = state.globalSettings.chatRenderWindow || 50;
    const nextSliceStart = totalMessages - currentRenderedCount - renderWindow;
    const nextSliceEnd = totalMessages - currentRenderedCount;
    const messagesToPrepend = chat.history.slice(Math.max(0, nextSliceStart), nextSliceEnd);


    if (messagesToPrepend.length === 0) {
      hideLoader(messagesContainer);
      isLoadingMoreMessages = false;
      return;
    }

    const messageElements = await Promise.all(messagesToPrepend.map(msg => createMessageElement(msg, chat)));
    if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) {
      isLoadingMoreMessages = false;
      return;
    }
    messageElements.forEach((el, index) => {
      if (el) chatMessageReferences.set(el, messagesToPrepend[index]);
    });



    const fragment = document.createDocumentFragment();
    const firstVisibleMessage = messagesContainer.querySelector('.message-wrapper[data-timestamp]');

    let timestampOfFirstVisible = firstVisibleMessage ? parseInt(firstVisibleMessage.dataset.timestamp) : 0;

    let lastTimestampInNewBatch = null;


    messagesToPrepend.forEach((msg, index) => {
      if (!msg.isHidden) {

        const storyStamp = window.StoryTime?.message(msg) ?? msg.timestamp;
        if (lastTimestampInNewBatch !== null && Math.abs(storyStamp - lastTimestampInNewBatch) > 600000) {
          fragment.appendChild(createSystemTimestampElement(storyStamp,chat));
        }
        lastTimestampInNewBatch = storyStamp;
      }

      const element = messageElements[index];
      if (element) {
        fragment.appendChild(element);
      }
    });

    timestampOfFirstVisible = window.StoryTime?.message(chatMessageReferences.get(firstVisibleMessage)) ?? timestampOfFirstVisible;
    if (timestampOfFirstVisible && lastTimestampInNewBatch !== null && Math.abs(timestampOfFirstVisible - lastTimestampInNewBatch) > 600000) {
      fragment.appendChild(createSystemTimestampElement(timestampOfFirstVisible,chat));
    }



    if (renderVersion !== chatRenderVersion || state.activeChatId !== chatId) {
      isLoadingMoreMessages = false;
      return;
    }
    if (Math.abs(messagesContainer.scrollTop - oldScrollTop) > 1) {
      hideLoader(messagesContainer);
      isLoadingMoreMessages = false;
      return;
    }
    hideLoader(messagesContainer);
    messagesContainer.prepend(fragment);
    currentRenderedCount += messagesToPrepend.length;


    const newScrollHeight = messagesContainer.scrollHeight;
    messagesContainer.scrollTop = oldScrollTop + newScrollHeight - oldScrollHeight;

    isLoadingMoreMessages = false;
    } finally {
      isLoadingMoreMessages = false;
      if (renderVersion === chatRenderVersion && state.activeChatId === chatId) hideLoader(messagesContainer);
    }
  }


  function scrollToOriginalMessage(originalTimestamp) {
    const selector = `.message-bubble[data-timestamp="${originalTimestamp}"]`;
    const originalMessageBubble = document.querySelector(selector);

    if (originalMessageBubble) {
      originalMessageBubble.scrollIntoView({
        behavior: 'smooth',
        block: 'center'
      });

      originalMessageBubble.classList.add('highlighted');
      setTimeout(() => {
        if (document.body.contains(originalMessageBubble)) {
          originalMessageBubble.classList.remove('highlighted');
        }
      }, 1500);

    } else {

      alert("找不到原始消息。可能已被删除或位于更早的历史记录中。");
    }
  }
