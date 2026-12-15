// ============================================================
// init-and-state.js
// 主入口文件（精简后）
// 内容：DOMContentLoaded 入口、billState/state 定义、
//       loadAllDataFromDB()、saveGlobalPlaylist()、init() 函数壳
// 已拆分到独立文件：
//   - init-avatar-frames.js（头像框数据）
//   - init-db-schema.js（数据库 schema）
//   - init-data-protection.js（数据保护/崩溃恢复/自动保存）
//   - init-crash-recovery.js（崩溃恢复检测）
//   - init-pin-city.js（PIN/城市搜索）
//   - init-event-bindingsA.js（事件绑定前半段）
//   - init-event-bindingsB.js（事件绑定中段）
//   - init-features.js（功能模块后半段）
// ============================================================

// 参考并改写自 yxlforever/YYY：
// https://github.com/yxlforever/YYY/commit/ece2d6bec633ced55c89af3871f96c97ebf3aa7e
// 用途：防止 PWA 恢复或脚本重复执行时再次初始化整套功能与事件。
// 不改变任何现有入口、配置、数据读取或用户操作行为。
if (!window.__appBootstrapStarted) {
  window.__appBootstrapStarted = true;
  document.addEventListener('DOMContentLoaded', () => {

  // ========================================
  // References to globals from split files
  // ========================================
  const db = window.db;
  const avatarFrames = window.avatarFrames;


  let billState = {
    page: 0,
    pageSize: 30,
    isLoading: false,
    hasMore: true,
    filterDate: '',
    filterType: 'all'
  };
  let state = {
    chats: {},
    activeChatId: null,
    isViewingHistoryMode: false,
    historyCenterTimestamp: null,
    globalSettings: {},
    apiConfig: {},
    userStickers: [],
    worldBooks: [],
    personaPresets: [],
    qzoneSettings: {},
    activeAlbumId: null,
    cache: {
      songs: new Map(),
      lyrics: new Map()
    },
    ttsCache: new Map(),
    quickReplies: []
  };

  // 音乐播放器状态
  let musicState = {
    isActive: false,
    activeChatId: null,
    isPlaying: false,
    playlist: [],
    currentIndex: -1,
    playMode: 'order',
    totalElapsedTime: 0,
    timerId: null,
    parsedLyrics: [],
    currentLyricIndex: -1,
    // 歌单系统
    playlists: [{ id: 'default', name: '默认', createdAt: Date.now() }],
    activePlaylistId: 'default'
  };

  // 音频播放器元素
  const audioPlayer = document.getElementById('audio-player');

  // 【新增】暴露 state 到 window，供联机功能访问
  window.state = state;
  window.billState = billState;
  window.musicState = musicState;
  window.audioPlayer = audioPlayer;

  async function loadAllDataFromDB() {
    // 【默认API骨架】数据库里尚无任何 API/MCP 配置（全新浏览器/设备）时，
    // 先写入随应用发布的骨架配置（密钥为空），紧接着的读取便能直接读到它；
    // 已配置过的浏览器完全不介入，任何异常都静默跳过，绝不阻断启动。
    if (typeof window.seedDefaultApiConfigIfUnconfigured === 'function') {
      try {
        await window.seedDefaultApiConfigIfUnconfigured();
      } catch (seedError) {
        console.warn('[默认API骨架] 种子写入异常，跳过:', seedError);
      }
    }

    // 【内置表情包】表情表与分类表都为空（全新浏览器/设备）时，先种入随应用
    // 发布的 default-stickers.json，紧接着的读取便能直接读到；已有任何表情
    // 或分类的浏览器完全不介入，任何异常都静默跳过，绝不阻断启动。
    if (typeof window.seedDefaultStickersIfEmpty === 'function') {
      try {
        await window.seedDefaultStickersIfEmpty();
      } catch (seedError) {
        console.warn('[内置表情包] 种子写入异常，跳过:', seedError);
      }
    }

    const [
      chatsArr, apiConfig, loadedGlobalSettings, userStickers, worldBooks,
      musicLib, personaPresets, qzoneSettings, initialFavorites,
      allMemories,

      allPresets,
      allQuickReplies
    ] = await Promise.all([
      db.chats.toArray(), db.apiConfig.get('main'), db.globalSettings.get('main'),
      db.userStickers.toArray(), db.worldBooks.toArray(), db.musicLibrary.get('main'),
      db.personaPresets.toArray(), db.qzoneSettings.get('main'), db.favorites.orderBy('timestamp').reverse().toArray(),
      db.memories.toArray(),

      db.presets.toArray(),
      db.quickReplies.toArray()
    ]);


    // 【默认外观】数据库中尚无 globalSettings 记录（全新浏览器/设备）时，
    // 载入随应用发布的默认外观配置作为初始值；已有记录则完全不介入，
    // 用户在当前浏览器中的外观调整永远优先。种子数据随后走与手动导入
    // 外观配置相同的合并路径（默认值打底 + 配置覆盖）。
    let effectiveLoadedGlobalSettings = loadedGlobalSettings;
    let usedDefaultAppearanceSeed = false;
    if (!effectiveLoadedGlobalSettings && typeof window.loadDefaultAppearanceSeed === 'function') {
      try {
        const seedSettings = await window.loadDefaultAppearanceSeed();
        if (seedSettings) {
          effectiveLoadedGlobalSettings = seedSettings;
          usedDefaultAppearanceSeed = true;
        }
      } catch (seedError) {
        console.warn('[默认外观] 种子载入异常，使用内置默认外观:', seedError);
      }
    }


    state.presets = allPresets || [];
    state.quickReplies = allQuickReplies || [];
    await initUserWallet();
    const defaultGlobalSettings = {
      id: 'main',
      showStatusBar: false,
      lockInterfaceZoom: false,
      allowPreviewZoom: true,
      wallpaper: 'linear-gradient(135deg, #89f7fe, #66a6ff)',
      fontUrl: '',
      fontLocalData: '',
      fontScope: { all: true, homeScreen: true, qq: true, cphone: true, myphone: true, worldBook: true, douban: true, alipay: true, settings: true },
      globalFontSize: 16,
      enableThoughts: false,              // 新增：全局心声开关，默认关闭
      enableOnlineOnlyRestriction: true,   // 全局线下关系与见面限制，角色默认跟随
      customThoughtsPromptEnabled: false,  // 自定义心声提示词开关，默认关闭
      customThoughtsPrompt: '',            // 自定义心声提示词内容，空字符串表示使用默认
      customThoughtsUIEnabled: false,      // 自定义心声外观开关，默认关闭
      customThoughtsHTML: '',              // 自定义心声 HTML
      customThoughtsCSS: '',               // 自定义心声 CSS
      customSummaryPromptEnabled: false,   // 自定义结构化总结提示词开关，默认关闭
      customSummaryPrompt: '',             // 自定义结构化总结提示词内容，空字符串表示使用默认
      customChatPromptEnabled: false,      // 自定义聊天提示词开关，默认关闭
      customChatPromptSingle: '',          // 自定义单聊提示词内容
      customChatPromptGroup: '',           // 自定义群聊提示词内容
      customChatPromptOffline: '',         // 自定义线下模式提示词内容
      customChatPromptGroupOffline: '',    // 自定义群聊线下模式提示词内容
      customPromptCollections: null,       // 条目式提示词；为空时继续读取上述旧字符串
      promptMacros: { enabled: false, offMode: 'preserve', scopes: { presets: true, worldbooks: true, prompts: true }, rules: [] },
      modelRouteObservation: false,
      geminiAutoRandomHead: false,
      modelPromptCache: false,
      enableQzoneActions: false,          // 新增：全局动态开关，默认关闭
      enableViewMyPhone: false,           // 新增：全局查看User手机开关，默认关闭
      enableCrossChat: true,              // 新增：全局跨聊天消息开关（群聊↔私聊），默认开启
      promptClearMemoryOnChatClear: false, // 新增：全局清空聊天记录时是否弹窗询问一并清除长期记忆，默认关闭
      enableBackgroundActivity: false,
      backgroundQzoneOnly: false,
      backgroundActivityInterval: 60,
      enableViewMyPhoneInBackground: false,  // 新增：后台查看用户手机开关，默认关闭
      viewMyPhoneChance: null,               // 新增：后台查看用户手机概率，null=AI自主决定，0-100=按概率触发
      blockCooldownHours: 1,
      apiTemperatureEnabled: true,
      apiTemperature: 0.8,
      apiTopPEnabled: false,
      apiMaxTokensEnabled: false,
      apiPresencePenaltyEnabled: false,
      apiFrequencyPenaltyEnabled: false,
      enableApiStream: false,
      apiMaxTokens: 0,
      appIcons: {
        ...DEFAULT_APP_ICONS
      },
      cphoneWallpaper: 'linear-gradient(135deg, #f6d365, #fda085)',
      cphoneAppIcons: {
        ...DEFAULT_CPHONE_ICONS
      },
      myphoneWallpaper: 'linear-gradient(135deg, #a8edea, #fed6e3)',
      myphoneAppIcons: {
        ...DEFAULT_MYPHONE_ICONS
      },
      globalCss: '',
      notificationSoundUrl: '',
      notificationVolume: 1.0, // 消息提示音音量 (0.0-1.0)
      soundPresets: [], // 消息提示音预设列表
      widgetData: {},
      homeLayoutMode: 'classic',
      freeHomeLayout: null,
      globalChatBackground: '',
      enableAiDrawing: true,
      showPhoneFrame: false,
      lockScreenEnabled: false,
      lockScreenPassword: '',
      lockScreenWallpaper: '',
      alwaysShowMusicIsland: false,
      detachStatusBar: false,
      enableMinimalChatUI: false,
      chatActionButtonsOrder: null,
      chatHeaderButtonsOrder: null,
      chatSelectionButtonsOrder: null,
      messageActionsOrder: null,
      shoppingCategoryCount: 3,
      shoppingProductCount: 8,
      chatRenderWindow: 50,
      safeRenderMode: false,
      dropdownPopupMode: false,
      memoryDialogStyle: false,
      showThoughtChainInChat: true, // 新增：是否在聊天界面显示思考气泡
      systemNotification: {
        enabled: false,
        appName: 'EPhone',
        notifyInChatPage: false,  // 在聊天页面也发送通知
        disableInternalNotification: false,  // 禁用内部弹窗
        pushServer: {
          enabled: false,
          serverUrl: '',
          apiKey: ''
        },
        vibration: {
          enabled: false,
          pattern: 'short'
        },
        sound: {
          enabled: false,
          useGlobalSound: true,
          customSoundUrl: ''
        }
      },
    };
    state.globalSettings = {
      ...defaultGlobalSettings,
      ...(effectiveLoadedGlobalSettings || {})
    };
    if (!Number.isFinite(state.globalSettings.apiTemperature)) {
      state.globalSettings.apiTemperature = defaultGlobalSettings.apiTemperature;
    }
    window.applyInterfaceZoomSettings?.();

    // 确保 systemNotification 配置完整
    if (!state.globalSettings.systemNotification) {
      state.globalSettings.systemNotification = defaultGlobalSettings.systemNotification;
    } else {
      state.globalSettings.systemNotification = {
        ...defaultGlobalSettings.systemNotification,
        ...state.globalSettings.systemNotification,
        pushServer: {
          ...defaultGlobalSettings.systemNotification.pushServer,
          ...(state.globalSettings.systemNotification.pushServer || {})
        },
        vibration: {
          ...defaultGlobalSettings.systemNotification.vibration,
          ...(state.globalSettings.systemNotification.vibration || {})
        },
        sound: {
          ...defaultGlobalSettings.systemNotification.sound,
          ...(state.globalSettings.systemNotification.sound || {})
        }
      };
    }

    state.globalSettings.appIcons = {
      ...defaultGlobalSettings.appIcons,
      ...(state.globalSettings.appIcons || {})
    };
    state.globalSettings.cphoneAppIcons = {
      ...defaultGlobalSettings.cphoneAppIcons,
      ...(state.globalSettings.cphoneAppIcons || {})
    };
    state.globalSettings.myphoneAppIcons = {
      ...defaultGlobalSettings.myphoneAppIcons,
      ...(state.globalSettings.myphoneAppIcons || {})
    };

    // 【默认外观】首次载入种子外观后立即落盘，保证种子只生效一次：
    // 之后每次启动都能在数据库里读到这条记录，不会重复套用默认外观。
    if (usedDefaultAppearanceSeed) {
      try {
        await db.globalSettings.put(state.globalSettings);
      } catch (seedSaveError) {
        console.warn('[默认外观] 种子外观保存失败:', seedSaveError);
      }
    }

    // 【魔改·美化图片迁移】把已保存外观中旧 postimage 美化图片链接替换为
    // 自有图床链接（见 appearance-theme.js），在外观应用前完成并写回数据库；
    // 幂等，异常静默跳过，绝不阻断启动。
    if (typeof window.migrateAppearanceImageUrls === 'function') {
      try {
        await window.migrateAppearanceImageUrls();
      } catch (migrationError) {
        console.warn('[美化图片迁移] 异常，跳过:', migrationError);
      }
    }

    // 仅迁移明确的官方旧默认图标。其他 URL/Base64 均属于用户自定义内容，必须保留。
    const appIconDefaultsMigrationVersion = 2;
    const savedAppIconDefaultsMigrationVersion = Number(state.globalSettings.appIconDefaultsMigrationVersion) || 0;
    if (savedAppIconDefaultsMigrationVersion < appIconDefaultsMigrationVersion) {
      const legacyDefaultAppIcons = {
        mcp: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'%3E%3Crect width='96' height='96' rx='22' fill='%2323272f'/%3E%3Cpath d='M26 62V38l22 13 22-13v24' fill='none' stroke='%23f5f6f7' stroke-width='7' stroke-linecap='round' stroke-linejoin='round'/%3E%3Ccircle cx='26' cy='34' r='6' fill='%2359c3ff'/%3E%3Ccircle cx='48' cy='51' r='6' fill='%2368d391'/%3E%3Ccircle cx='70' cy='34' r='6' fill='%23ffcb6b'/%3E%3C/svg%3E"
      };
      if (savedAppIconDefaultsMigrationVersion < 1) {
        legacyDefaultAppIcons['char-phone'] = 'https://i.postimg.cc/pXj9h20L/IMG-7275.jpg';
        legacyDefaultAppIcons.douban = 'https://i.postimg.cc/Pq2xJN1g/IMG-7301.jpg';
      }

      Object.entries(legacyDefaultAppIcons).forEach(([iconId, legacyDefault]) => {
        const savedIcon = state.globalSettings.appIcons[iconId];
        if (savedIcon === legacyDefault) {
          state.globalSettings.appIcons[iconId] = defaultGlobalSettings.appIcons[iconId];
        }
      });

      state.globalSettings.appIconDefaultsMigrationVersion = appIconDefaultsMigrationVersion;
      db.globalSettings.put(state.globalSettings).catch(console.error);
    }

    // 【魔改·Hello Kitty 图标一键更换】只跑一次（版本号控制）：
    // 没图案的图标（缺失/通用占位图 IMG-6436/纯色 SVG 字形默认图）以及
    // 在本机加载失败的外链图标，换成 Hello Kitty 贴纸；有图案且能加载的
    // 自定义图标一律不动。MCP/信息/桌宠已有图案，明确排除。
    // 同时种入可选外观预设「Hello Kitty 全套（全部图标）」：只进预设列表，
    // 不覆盖当前外观，她想换时在外观设置里选它即可（切换前自动备份当前外观）。
    if ((Number(state.globalSettings.kittyIconMigrationVersion) || 0) < 1
        && typeof KITTY_ICON_STICKERS !== 'undefined') {
      const kittyPriorityIcons = ['online-app', 'forum', 'new-world', 'thought-chain',
        'api-call-inspector', 'service-center', 'script', 'widget-market'];
      const kittyExcludedIcons = new Set(['mcp', 'messages', 'desktop-pet']);
      const kittySections = [
        ['appIcons', Object.keys(DEFAULT_APP_ICONS).concat(['wechat-connect'])],
        ['cphoneAppIcons', Object.keys(DEFAULT_CPHONE_ICONS)],
        ['myphoneAppIcons', Object.keys(DEFAULT_MYPHONE_ICONS)]
      ];
      const isKittySticker = v => typeof v === 'string' && KITTY_ICON_STICKERS.includes(v);
      const isNoPatternIcon = v => !v || typeof v !== 'string' || !v.trim()
        || v.includes('IMG-6436') || v.startsWith('data:image/svg+xml');
      let kittyChanged = false;
      const kittyProbeList = [];
      let kittyOrder = 0;
      kittySections.forEach(([section, ids]) => {
        if (!state.globalSettings[section]) state.globalSettings[section] = {};
        const allIds = ids.concat(Object.keys(state.globalSettings[section]).filter(id => !ids.includes(id)));
        allIds.forEach(iconId => {
          const order = kittyOrder++;
          if (section === 'appIcons' && kittyExcludedIcons.has(iconId)) return;
          const savedIcon = state.globalSettings[section][iconId];
          if (isKittySticker(savedIcon)) return;
          const priorityIndex = section === 'appIcons' ? kittyPriorityIcons.indexOf(iconId) : -1;
          const sticker = priorityIndex >= 0
            ? KITTY_ICON_STICKERS[priorityIndex]
            : KITTY_ICON_STICKERS[(8 + order) % KITTY_ICON_STICKERS.length];
          if (isNoPatternIcon(savedIcon)) {
            state.globalSettings[section][iconId] = sticker;
            kittyChanged = true;
          } else if (/^https?:\/\//.test(savedIcon)) {
            kittyProbeList.push({ section, iconId, url: savedIcon, sticker });
          }
          // data:image  base64 等本地图案图标：能显示，不动。
        });
      });
      if (kittyChanged) db.globalSettings.put(state.globalSettings).catch(console.error);

      // 外链图标在本机探测：加载成功=有图案不动；失败/超时=没图案，换贴纸。
      // 异步进行不阻塞启动，全部探完才落版本号，中途关掉下次会重跑（幂等）。
      Promise.all(kittyProbeList.map(item => new Promise(resolve => {
        const img = new Image();
        const timer = setTimeout(() => resolve(false), 8000);
        img.onload = () => { clearTimeout(timer); resolve(true); };
        img.onerror = () => { clearTimeout(timer); resolve(false); };
        img.src = item.url;
      }).then(ok => {
        if (!ok && state.globalSettings[item.section][item.iconId] === item.url) {
          state.globalSettings[item.section][item.iconId] = item.sticker;
          kittyChanged = true;
        }
      }))).then(async () => {
        state.globalSettings.kittyIconMigrationVersion = 1;
        try { await db.globalSettings.put(state.globalSettings); } catch (e) { console.error(e); }
        if (kittyChanged) {
          window.applyAppIcons?.();
          window.applyCPhoneAppIcons?.();
          window.applyMyPhoneAppIconsGlobal?.();
          window.renderIconSettings?.();
          window.renderCPhoneIconSettings?.();
          window.renderMyPhoneIconSettings?.();
        }
      }).catch(console.error);

      // 种入可选的「Hello Kitty 全套」预设（全部图标换贴纸），不覆盖当前外观。
      (async () => {
        try {
          if (state.globalSettings.kittyAllPresetSeeded) return;
          const existing = await db.appearancePresets
            .where({ name: KITTY_ALL_ICONS_PRESET_NAME, type: 'appearance' }).first();
          if (!existing) {
            let n = 0;
            const allKitty = ids => Object.fromEntries(ids.map(id =>
              [id, KITTY_ICON_STICKERS[(n++) % KITTY_ICON_STICKERS.length]]));
            await db.appearancePresets.add({
              name: KITTY_ALL_ICONS_PRESET_NAME,
              type: 'appearance',
              value: {
                __kittyAllIcons: true,
                appIcons: allKitty(Object.keys(DEFAULT_APP_ICONS).concat(['wechat-connect'])),
                cphoneAppIcons: allKitty(Object.keys(DEFAULT_CPHONE_ICONS)),
                myphoneAppIcons: allKitty(Object.keys(DEFAULT_MYPHONE_ICONS))
              }
            });
          }
          state.globalSettings.kittyAllPresetSeeded = true;
          await db.globalSettings.put(state.globalSettings);
        } catch (e) { console.warn('[Hello Kitty 预设] 种入失败:', e); }
      })();
    }

    // 启动阶段会多次按 id 关联群成员；建立只读索引，避免角色较多时反复全表扫描。
    const startupChatById = new Map();
    chatsArr.forEach(chat => {
      if (chat && !startupChatById.has(chat.id)) startupChatById.set(chat.id, chat);
    });

    chatsArr.forEach(chat => {
      if (!chat) return;
      if (!chat.settings) chat.settings = {};
      if (!chat.isGroup && window.CharacterBond) {
        window.CharacterBond.ensureChat(chat);
      } else if (!chat.isGroup) {
        if (typeof chat.settings.enableCharacterSpark !== 'boolean') chat.settings.enableCharacterSpark = false;
        if (typeof chat.settings.enableSharedPet !== 'boolean') chat.settings.enableSharedPet = false;
      }
      // 默认开十项：仅未设置时打开，已有显式开关不覆盖。
      if (window.applyDefaultOnChatSettings) window.applyDefaultOnChatSettings(chat);
      else if (typeof chat.settings.enableTimePerception === 'undefined') {
        chat.settings.enableTimePerception = true;
      }
      if (!chat.settings.lyricsPosition) {
        chat.settings.lyricsPosition = {
          vertical: 'top',
          horizontal: 'center',
          offset: 10
        };
      }
      if (!chat.isGroup && !chat.settings.myAvatarLibrary) {
        chat.settings.myAvatarLibrary = [];
      }
      if (!chat.isGroup && typeof chat.originalName === 'undefined') {
        chat.originalName = chat.name;
      }
    });
    state.chats = chatsArr.reduce((acc, chat) => {
      if (!chat) return acc;
      window.MemoryWorldTime?.observe(chat);
      if (typeof chat.unreadCount === 'undefined') chat.unreadCount = 0;
      if (chat.isGroup) {
        if (typeof chat.settings.enableBackgroundActivity === 'undefined') {
          chat.settings.enableBackgroundActivity = true;
        }
        if (chat.members && chat.members.length > 0 && chat.members[0].name) {
          chat.members.forEach(member => {
            if (typeof member.originalName === 'undefined') {
              member.originalName = member.name;
              member.groupNickname = member.name;
              delete member.name;
            }
          });
        }
      }
      if (!chat.settings) chat.settings = {};
      if (typeof chat.settings.actionCooldownMinutes === 'undefined') {
        chat.settings.actionCooldownMinutes = 10;
      }
      if (!chat.isGroup && !chat.status) chat.status = {
        text: '在线',
        lastUpdate: Date.now(),
        isBusy: false
      };
      // 初始化USER状态
      if (!chat.settings.userStatus) chat.settings.userStatus = {
        text: '在线',
        lastUpdate: Date.now(),
        isBusy: false
      };
      if (!chat.isGroup && !chat.relationship) chat.relationship = {
        status: 'friend',
        blockedTimestamp: null,
        applicationReason: ''
      };
      if (!chat.isGroup && (!chat.settings || !chat.settings.aiAvatarLibrary)) {
        if (!chat.settings) chat.settings = {};
        chat.settings.aiAvatarLibrary = [];
      }
      if (chat.isGroup) {
        (chat.members || []).forEach(member => {
          if (typeof member.avatarFrame === 'undefined') member.avatarFrame = '';
        });
      }
      if (!chat.musicData) chat.musicData = {
        totalTime: 0
      };
      if (chat.settings && chat.settings.linkedWorldBookId && !chat.settings.linkedWorldBookIds) {
        chat.settings.linkedWorldBookIds = [chat.settings.linkedWorldBookId];
        delete chat.settings.linkedWorldBookId;
      }
      if (typeof chat.isPinned === 'undefined') chat.isPinned = false;
      if (!chat.isGroup && typeof chat.settings.myNickname === 'undefined') {
        chat.settings.myNickname = '我';
      }
      if (chat.isGroup && chat.members) {
        let needsUpdate = false;
        if (chat.originalName) delete chat.originalName;
        chat.members.forEach(member => {
          const originalCharacter = startupChatById.get(member.id);
          if (originalCharacter && originalCharacter.settings) {
            const correctAvatar = originalCharacter.settings.aiAvatar;
            if (correctAvatar && member.avatar !== correctAvatar) {
              member.avatar = correctAvatar;
              needsUpdate = true;
            }
            const correctFrame = originalCharacter.settings.aiAvatarFrame || '';
            if (member.avatarFrame !== correctFrame) {
              member.avatarFrame = correctFrame;
              needsUpdate = true;
            }
          } else if (typeof member.avatarFrame === 'undefined') {
            member.avatarFrame = '';
            needsUpdate = true;
          }
        });
        if (needsUpdate) db.chats.put(chat);
      }
      if (!chat.settings.enableAutoMemory) chat.settings.enableAutoMemory = false;
      if (!chat.settings.autoMemoryInterval) chat.settings.autoMemoryInterval = 20;
      if (typeof chat.settings.enableDiaryMode === 'undefined') chat.settings.enableDiaryMode = false;
      if (typeof chat.settings.memoryMode === 'undefined') {
        // 兼容旧数据：根据已有开关推断模式
        if (chat.settings.enableStructuredMemory) chat.settings.memoryMode = 'structured';
        else chat.settings.memoryMode = 'diary';
      }
      if (!chat.longTermMemory) chat.longTermMemory = [];
      if (!chat.lastMemorySummaryTimestamp) chat.lastMemorySummaryTimestamp = 0;
      if (!chat.isGroup) {
        if (typeof chat.settings.enableBackgroundActivity === 'undefined') {
          chat.settings.enableBackgroundActivity = true;
        }
        if (typeof chat.settings.enableTts === 'undefined') {
          chat.settings.enableTts = false;
        }
        if (typeof chat.settings.enableAutoCartClear === 'undefined') {
          chat.settings.enableAutoCartClear = false;
        }
        if (!chat.status) chat.status = {
          text: '在线',
          lastUpdate: Date.now(),
          isBusy: false
        };
        // 初始化USER状态
        if (!chat.settings.userStatus) chat.settings.userStatus = {
          text: '在线',
          lastUpdate: Date.now(),
          isBusy: false
        };
        if (!chat.relationship) chat.relationship = {
          status: 'friend',
          blockedTimestamp: null,
          applicationReason: ''
        };
        if (!chat.settings || !chat.settings.aiAvatarLibrary) {
          if (!chat.settings) chat.settings = {};
          chat.settings.aiAvatarLibrary = [];
        }
        if (typeof chat.settings.isOfflineMode === 'undefined') chat.settings.isOfflineMode = false;
        if (typeof chat.settings.offlineMinLength === 'undefined') chat.settings.offlineMinLength = 100;
        if (typeof chat.settings.offlineMaxLength === 'undefined') chat.settings.offlineMaxLength = 300;
        if (typeof chat.settings.offlineContinuousLayout === 'undefined') chat.settings.offlineContinuousLayout = false;

        if (typeof chat.settings.injectLatestThought === 'undefined') {
          chat.settings.injectLatestThought = false;
        }

        // 新增：初始化心声和动态功能开关
        if (typeof chat.settings.enableThoughts === 'undefined') {
          chat.settings.enableThoughts = null; // null表示使用全局设置
        }
        if (typeof chat.settings.enableQzoneActions === 'undefined') {
          chat.settings.enableQzoneActions = null; // null表示使用全局设置
        }
        if (typeof chat.settings.enableViewMyPhone === 'undefined') {
          chat.settings.enableViewMyPhone = null; // null表示使用全局设置
        }
        if (typeof chat.settings.enableCrossChat === 'undefined') {
          chat.settings.enableCrossChat = null; // null表示使用全局设置
        }
        if (typeof chat.settings.promptClearMemoryOnChatClear === 'undefined') {
          chat.settings.promptClearMemoryOnChatClear = null; // null表示使用全局设置
        }
        
        // 新增：初始化后台查看用户手机设置
        if (typeof chat.settings.enableViewMyPhoneInBackground === 'undefined') {
          chat.settings.enableViewMyPhoneInBackground = null; // null表示使用全局设置
        }
        if (typeof chat.settings.viewMyPhoneChance === 'undefined') {
          chat.settings.viewMyPhoneChance = null; // null表示使用全局设置
        }

        if (typeof chat.heartfeltVoice === 'undefined') chat.heartfeltVoice = '...';
        if (typeof chat.randomJottings === 'undefined') chat.randomJottings = '...';
        if (typeof chat.customThoughts === 'undefined') chat.customThoughts = {};
        if (!Array.isArray(chat.thoughtsHistory)) {
          chat.thoughtsHistory = [];
        }
      }
      if (typeof chat.settings.stickerCategoryIds === 'undefined') {

        if (chat.settings.stickerCategoryId) {

          chat.settings.stickerCategoryIds = [chat.settings.stickerCategoryId];
        } else {

          chat.settings.stickerCategoryIds = [];
        }

        delete chat.settings.stickerCategoryId;
      }
      acc[chat.id] = chat;
      return acc;
    }, {});
    const memoriesToUpdate = [];
    // 启动兼容迁移仍保持“本名优先、现名兜底”的原规则，但避免每条记忆反复扫描全部角色。
    const chatByOriginalName = new Map();
    const chatByCurrentName = new Map();
    chatsArr.forEach(chat => {
      if (!chat || chat.isGroup) return;
      if (chat.originalName && !chatByOriginalName.has(chat.originalName)) {
        chatByOriginalName.set(chat.originalName, chat);
      }
      if (chat.name && !chatByCurrentName.has(chat.name)) {
        chatByCurrentName.set(chat.name, chat);
      }
    });
    allMemories.forEach(memory => {
      if (memory.type === 'ai_generated' && memory.authorName && !memory.authorId) {
        const foundChat = chatByOriginalName.get(memory.authorName);
        if (foundChat) {
          memory.authorId = foundChat.id;
          memoriesToUpdate.push(memory);
        } else {
          const fallbackChat = chatByCurrentName.get(memory.authorName);
          if (fallbackChat) {
            memory.authorId = fallbackChat.id;
            memoriesToUpdate.push(memory);
          }
        }
      }
    });
    if (memoriesToUpdate.length > 0) {
      await db.memories.bulkPut(memoriesToUpdate);
    }
    const defaultApiConfig = {
      id: 'main',
      proxyUrl: '',
      apiKey: '',
      model: '',
      secondaryProxyUrl: '',
      secondaryApiKey: '',
      secondaryModel: '',
      backgroundProxyUrl: '',
      backgroundApiKey: '',
      backgroundModel: '',
      visionProxyUrl: '',
      visionApiKey: '',
      visionModel: '',
      couplespaceProxyUrl: '',
      couplespaceApiKey: '',
      couplespaceModel: '',
      ...window.ttsProvider.defaults,
      minimaxGroupId: '',
      minimaxApiKey: '',
      minimaxModel: 'speech-01',
      imgbbEnable: false,
      imgbbApiKey: '',

      catboxEnable: false,
      catboxUserHash: '',
      githubEnable: false, // 默认为关闭
      githubAutoBackup: false,
      githubUsername: '',
      githubRepo: '',
      githubToken: '',
      githubFilename: 'ephone_backup.json',
      imageContextLimit: 3
    };
    
    // 合并默认配置和数据库配置，确保新增字段不会丢失
    state.apiConfig = {
      ...defaultApiConfig,
      ...(apiConfig || {})
    };
    if (localStorage.getItem('imgbb-enabled') !== null) {
      state.apiConfig.imgbbEnable = localStorage.getItem('imgbb-enabled') === 'true';
    }
    if (localStorage.getItem('imgbb-api-key') !== null) {
      state.apiConfig.imgbbApiKey = localStorage.getItem('imgbb-api-key');
    }
    if (localStorage.getItem('catbox-enabled') !== null) {
      state.apiConfig.catboxEnable = localStorage.getItem('catbox-enabled') === 'true';
    }
    if (localStorage.getItem('catbox-userhash') !== null) {
      state.apiConfig.catboxUserHash = localStorage.getItem('catbox-userhash');
    }
    if (localStorage.getItem('minimax-group-id') !== null) {
      state.apiConfig.minimaxGroupId = localStorage.getItem('minimax-group-id');
    }
    if (localStorage.getItem('minimax-api-key') !== null) {
      state.apiConfig.minimaxApiKey = localStorage.getItem('minimax-api-key');
    }
    if (localStorage.getItem('minimax-model') !== null) {
      state.apiConfig.minimaxModel = localStorage.getItem('minimax-model');
    }
    if (localStorage.getItem('github-proxy-enabled') !== null) {
      state.apiConfig.githubProxyEnable = localStorage.getItem('github-proxy-enabled') === 'true';
    }
    if (localStorage.getItem('github-proxy-url') !== null) {
      state.apiConfig.githubProxyUrl = localStorage.getItem('github-proxy-url');
    }
    state.userStickers = userStickers || [];
    state.worldBooks = worldBooks || [];
    musicState.playlist = musicLib?.playlist || [];
    musicState.playlists = musicLib?.playlists || [{ id: 'default', name: '默认', createdAt: Date.now() }];
    musicState.activePlaylistId = musicLib?.activePlaylistId || 'default';
    // 给没有playlistId的旧歌曲补上默认值
    musicState.playlist.forEach(t => { if (!t.playlistId) t.playlistId = 'default'; });
    state.personaPresets = personaPresets || [];
    state.qzoneSettings = qzoneSettings || {
      id: 'main',
      nickname: '{{user}}',
      avatar: 'https://files.catbox.moe/q6z5fc.jpeg',
      banner: 'https://files.catbox.moe/r5heyt.gif'
    };
    allFavoriteItems = initialFavorites || [];
  }

  // 暴露 loadAllDataFromDB 到 window，供其他模块调用
  window.loadAllDataFromDB = loadAllDataFromDB;


  async function saveGlobalPlaylist() {
    await db.musicLibrary.put({
      id: 'main',
      playlist: musicState.playlist,
      playlists: musicState.playlists,
      activePlaylistId: musicState.activePlaylistId
    });
  }



  async function init() {

    if (window.__appInitCompleted || window.__appInitInProgress) return;
    window.__appInitInProgress = true;

    try {

    // ==================== Event Bindings A (from init-event-bindingsA.js) ====================
    await window.initEventBindingsA(state, db);


    // ==================== Event Bindings B (from init-event-bindingsB.js) ====================
    window.initEventBindingsB(state, db);

    // ==================== Features (from init-features.js) ====================
    window.initFeatures(state, db);
    if (window.FreeHomeLayout) await window.FreeHomeLayout.init(state, db);

    initLockScreen();
    checkForUpdates();
    updateLockedFeatureUI();
    initSystemNotification();
    initializeBackgroundKeepAlive();
    bindBackgroundKeepAliveEvents();
    loadBackgroundKeepAliveSettings();
    if (window.ReplyGuardian && typeof window.ReplyGuardian.init === 'function') {
      await window.ReplyGuardian.init();
    }
    loadShoppingCart(); // 加载购物车数据
    
    // 初始化悬浮球
    if (typeof initFloatingBall === 'function') {
      initFloatingBall();
    }
    
    showScreen('home-screen');
    window.__appInitCompleted = true;
    } finally {
      window.__appInitInProgress = false;
    }
  }

  init();

  });
}
