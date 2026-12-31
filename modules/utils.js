// ========== 从 script.js 第 1~185 行 + 第 682~1061 行提取 ==========
// DOMContentLoaded 之前的全局工具函数（不含 translations 部分）

// ============================================================
// 全局工具函数：生成 Pollinations 图片 URL
// ============================================================
function getPollinationsImageUrl(prompt) {
  const key = localStorage.getItem('pollinations-api-key') || '';
  const model = localStorage.getItem('pollinations-model') || 'flux';
  const encoded = encodeURIComponent(prompt);
  let url = `https://gen.pollinations.ai/image/${encoded}?model=${model}&nologo=true`;
  if (key) url += `&key=${encodeURIComponent(key)}`;
  return url;
}

const ACTIVATION_PIN_URL = 'https://gist.githubusercontent.com/cx3300-1/f04ec50b5e8f2d88365d17ff35efffcf/raw/cd28d8825c5c34ea10bda8a4518a1a6a1f5a7d13/pin.txt';

// ========== QQ主屏幕Undefined过滤器（外链功能） ==========
/**
 * 过滤消息内容中的undefined文本
 * 用于主屏幕QQ聊天，当角色输出undefined时自动过滤
 * @param {string} content - 原始消息内容
 * @returns {string} - 过滤后的消息内容
 */
function qqUndefinedFilter(content) {
  if (!content || typeof content !== 'string') {
    return content;
  }

  // 过滤各种形式的undefined
  let filtered = content
    // 过滤单独的undefined（前后可能有空格、换行等）
    .replace(/^\s*undefined\s*$/gi, '')
    // 过滤句子开头的undefined
    .replace(/^\s*undefined\s+/gi, '')
    // 过滤句子结尾的undefined
    .replace(/\s+undefined\s*$/gi, '')
    // 过滤句子中间的undefined（两边有空格）
    .replace(/\s+undefined\s+/gi, ' ')
    // 过滤连续多个undefined
    .replace(/undefined\s*undefined/gi, '')
    // 过滤undefined后面跟标点符号的情况
    .replace(/undefined([,，.。!！?？;；:：])/gi, '$1')
    // 过滤标点符号后面跟undefined的情况
    .replace(/([,，.。!！?？;；:：])\s*undefined/gi, '$1');

  // 如果过滤后只剩空白字符，返回空字符串
  filtered = filtered.trim();

  // 如果整个内容都是undefined，返回空字符串
  if (filtered === '' || filtered.toLowerCase() === 'undefined') {
    return '';
  }

  return filtered;
}
// ========== QQ主屏幕Undefined过滤器结束 ==========

// ========== 世界书逐条选择（每个聊天单独记排除项，旧数据默认全选） ==========
// chat.settings.linkedWorldBookIds 仍是关联的书；
// chat.settings.linkedWorldBookEntryExclusions = { [bookId]: [entryId, ...] }
// chat.settings.linkedWorldBookEntryInclusions = { [bookId]: [entryId, ...] }
// 分别记“这条聊天里关掉的条目”和“原书默认关、但这条聊天里打开的条目”；
// 没有这两个字段的旧聊天 = 全部条目照旧生效。
(function () {
  // 条目 ID 以前每次调用都把整条内容 JSON 化再逐字哈希：崔谨一本 68 条
  // 共 10 万字，发消息/算 token/开设置反复算就是白烧。按条目对象缓存，
  // comment/content 换了（编辑保存）自动重算，ID 算法不变旧排除表照认。
  const entryIdCache = new WeakMap();
  function entryId(entry, index) {
    if (entry && entry.relationshipEntryId) return String(entry.relationshipEntryId);
    const comment = (entry && entry.comment) || '';
    const content = (entry && entry.content) || '';
    if (entry && typeof entry === 'object') {
      const cached = entryIdCache.get(entry);
      if (cached && cached.index === index && cached.comment === comment
        && cached.content === content) return cached.id;
    }
    const source = JSON.stringify([comment, content]);
    let hash = 2166136261;
    for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
    const id = `entry_${index}_${(hash >>> 0).toString(36)}`;
    if (entry && typeof entry === 'object') {
      entryIdCache.set(entry, { index, comment, content, id });
    }
    return id;
  }
  const entriesCache = new WeakMap();
  function entriesOf(book) {
    if (!book) return [];
    if (typeof book.content === 'string') {
      return book.content.trim() ? [{ content: book.content, comment: book.name || '', enabled: true }] : [];
    }
    if (!Array.isArray(book.content)) return [];
    const cached = entriesCache.get(book);
    if (cached && cached.source === book.content
      && cached.length === book.content.length) return cached.entries;
    const entries = book.content.filter(e => e && typeof e.content === 'string');
    entriesCache.set(book, { source: book.content, length: book.content.length, entries });
    return entries;
  }
  function idsFrom(settings, field, bookId) {
    const map = settings && settings[field];
    const list = map && typeof map === 'object' ? map[String(bookId)] : null;
    return new Set(Array.isArray(list) ? list.map(String) : []);
  }
  function excludedIds(settings, bookId) {
    return idsFrom(settings, 'linkedWorldBookEntryExclusions', bookId);
  }
  function includedIds(settings, bookId) {
    return idsFrom(settings, 'linkedWorldBookEntryInclusions', bookId);
  }
  // 这条聊天里真正生效的条目：原书启用且没被关掉，或原书默认关但被这条聊天打开
  function activeEntries(settings, book) {
    const excluded = excludedIds(settings, book && book.id);
    const included = includedIds(settings, book && book.id);
    const entries = entriesOf(book);
    // 没逐条关/开过就不用算 ID：绝大多数聊天走这条，只按原书启停过滤。
    if (!excluded.size && !included.size) {
      return entries.filter(entry => entry.enabled !== false);
    }
    return entries.filter((entry, index) => {
      const id = entryId(entry, index);
      return included.has(id) || (entry.enabled !== false && !excluded.has(id));
    });
  }
  function entryTitle(entry, index) {
    const title = String((entry && (entry.comment || entry.name || entry.title)) || '').trim();
    if (title) return title;
    const text = String((entry && entry.content) || '').slice(0, 200).replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 42) : `条目 ${index + 1}`;
  }
  // 从设置页勾选 DOM 收集关联书、关掉的条目与打开的原书默认关条目
  function collectFromDom(container) {
    const linkedWorldBookIds = [];
    const linkedWorldBookEntryExclusions = {};
    const linkedWorldBookEntryInclusions = {};
    if (!container) return { linkedWorldBookIds, linkedWorldBookEntryExclusions, linkedWorldBookEntryInclusions };
    container.querySelectorAll('.wb-book-group').forEach(group => {
      const bookId = group._bookId !== undefined ? group._bookId : group.dataset.bookId;
      // 条目还没建 DOM 的书（设置页懒建，未展开过）：按打开设置时的
      // 勾选状态收集，别为了保存把所有书的条目全建出来。
      if (group._wbLazy && !group._wbLazy.built) {
        const lazy = group._wbLazy;
        if (lazy.pendingChecked === false) {
          if (group._isGlobal) {
            linkedWorldBookIds.push(bookId);
            const excluded = lazy.entries
              .map((entry, index) => entry.enabled === false ? null : entryId(entry, index))
              .filter(Boolean);
            if (excluded.length > 0) linkedWorldBookEntryExclusions[String(bookId)] = excluded;
          }
          return;
        }
        if (lazy.pendingChecked === true) {
          linkedWorldBookIds.push(bookId);
          const included = lazy.entries
            .map((entry, index) => entry.enabled === false ? entryId(entry, index) : null)
            .filter(Boolean);
          if (included.length > 0) linkedWorldBookEntryInclusions[String(bookId)] = included;
          return;
        }
        if (lazy.checkedCount > 0 || group._isGlobal) {
          linkedWorldBookIds.push(bookId);
          if (lazy.excluded.size > 0) {
            linkedWorldBookEntryExclusions[String(bookId)] = [...lazy.excluded];
          }
          if (lazy.included.size > 0) {
            linkedWorldBookEntryInclusions[String(bookId)] = [...lazy.included];
          }
        }
        return;
      }
      const entryBoxes = Array.from(group.querySelectorAll('.wb-entry-checkbox'));
      const checkedCount = entryBoxes.filter(cb => cb.checked).length;
      const bookBox = group.querySelector('.wb-book-checkbox');
      const linked = entryBoxes.length > 0 ? checkedCount > 0 : !!(bookBox && bookBox.checked);
      if (linked || group._isGlobal) {
        linkedWorldBookIds.push(bookId);
        const originallyDisabled = cb => cb.dataset.enabledInBook === 'false' || cb.disabled === true;
        const excluded = entryBoxes.filter(cb => !cb.checked && !originallyDisabled(cb))
          .map(cb => cb.dataset.entryId);
        const included = entryBoxes.filter(cb => cb.checked && originallyDisabled(cb))
          .map(cb => cb.dataset.entryId);
        if (excluded.length > 0) linkedWorldBookEntryExclusions[String(bookId)] = excluded;
        if (included.length > 0) linkedWorldBookEntryInclusions[String(bookId)] = included;
      }
    });
    return { linkedWorldBookIds, linkedWorldBookEntryExclusions, linkedWorldBookEntryInclusions };
  }
  window.WorldBookSelection = { entryId, entriesOf, excludedIds, includedIds, activeEntries, entryTitle, collectFromDom };
})();
// ========== 世界书逐条选择结束 ==========

// ========== 货币映射配置 ==========
// 1 单位货币折合的人民币金额。除 INR、VND 外，外币汇率取自中国外汇交易中心中间价。
// https://www.chinamoney.com.cn/chinese/bkccpr/index.html?tab=2
const CURRENCY_RATE_DATE = '2026-11-20';
const CURRENCY_MAP = {
  'China': { countryName: '中国', symbol: '¥', name: '人民币', code: 'CNY', rate: 1.0 },
  'USA': { countryName: '美国', symbol: '$', name: '美元', code: 'USD', rate: 6.7131 },
  'Japan': { countryName: '日本', symbol: '¥', name: '日元', code: 'JPY', rate: 0.041961 }, // 4.1961 / 100
  'UK': { countryName: '英国', symbol: '£', name: '英镑', code: 'GBP', rate: 8.7634 },
  'Europe': { countryName: '欧洲', symbol: '€', name: '欧元', code: 'EUR', rate: 7.3446 },
  'Austria': { countryName: '奥地利', symbol: '€', name: '欧元', code: 'EUR', rate: 7.3446 },
  'Korea': { countryName: '韩国', symbol: '₩', name: '韩元', code: 'KRW', rate: 0.005003252 }, // 1 / 199.87
  'Russia': { countryName: '俄罗斯', symbol: '₽', name: '卢布', code: 'RUB', rate: 0.08155809 }, // 1 / 12.2612
  // ECB 欧元参考汇率交叉换算：7.3388 CNY / 101.8500 INR。
  // https://www.ecb.europa.eu/stats/exchange/eurofxref/shared/pdf/2026/11/20261120.pdf
  'India': { countryName: '印度', symbol: '₹', name: '卢比', code: 'INR', rate: 0.07205498 },
  'Canada': { countryName: '加拿大', symbol: 'C$', name: '加元', code: 'CAD', rate: 4.6671 },
  'Australia': { countryName: '澳大利亚', symbol: 'A$', name: '澳元', code: 'AUD', rate: 4.4518 },
  'Singapore': { countryName: '新加坡', symbol: 'S$', name: '新加坡元', code: 'SGD', rate: 5.1837 },
  'Thailand': { countryName: '泰国', symbol: '฿', name: '泰铢', code: 'THB', rate: 0.1968969 }, // 1 / 5.0788
  // 俄罗斯央行卢布汇率交叉换算：31.9461 RUB / 10,000 VND ÷ 12.2546 RUB/CNY。
  // https://www.cbr.ru/eng/currency_base/daily/?UniDbQuery.Posted=True&UniDbQuery.To=20.11.2026
  'Vietnam': { countryName: '越南', symbol: '₫', name: '越南盾', code: 'VND', rate: 0.0002606866 },
  'None': { countryName: '无国籍', symbol: '¥', name: '人民币', code: 'CNY', rate: 1.0 }
};

// 获取角色的货币信息
function getCurrencyForChat(chat) {
  if (!chat || !chat.country) {
    return CURRENCY_MAP['China']; // 默认中国
  }
  return CURRENCY_MAP[chat.country] || CURRENCY_MAP['China'];
}

// 通过货币代码获取货币信息
function getCurrencyObjByCode(code) {
  if (!code) return CURRENCY_MAP['China'];
  const upperCode = code.toUpperCase();
  for (const key in CURRENCY_MAP) {
    if (CURRENCY_MAP[key].code === upperCode) {
      return CURRENCY_MAP[key];
    }
  }
  return CURRENCY_MAP['China']; // 默认返回人民币
}

// 生成供AI参考的汇率上下文
function getCurrencyExchangeContext() {
  let context = `【可用货币与参考汇率】(${CURRENCY_RATE_DATE}，1 单位货币折合的人民币金额)：\n`;
  const addedCodes = new Set();
  for (const key in CURRENCY_MAP) {
    const c = CURRENCY_MAP[key];
    if (!addedCodes.has(c.code)) {
      context += `- ${c.name} (${c.code}): 汇率 ≈ ${c.rate}\n`;
      addedCodes.add(c.code);
    }
  }
  return context;
}

// 获取角色的记忆上下文（自动判断记忆模式）
function getMemoryContextForPrompt(chat, options = {}) {
  if (window.GroupMemory?.independent(chat)) return window.GroupMemory.contextSync(chat, options.queryText || '');
  const { includeTimestamp = false, queryText = '' } = options;
  const memoryMode = chat.settings?.memoryMode;

  if (memoryMode === 'vector' && window.vectorMemoryManager) {
    return window.vectorMemoryManager.serializeForPromptSync(chat, queryText);
  }
  
  // 结构化记忆模式（或兼容旧开关）
  if ((memoryMode === 'structured' || chat.settings?.enableStructuredMemory) && window.structuredMemoryManager) {
    return window.structuredMemoryManager.serializeForPrompt(chat);
  }
  
  // 日记模式（默认）
  if (window.normalMemoryManager) return window.normalMemoryManager.serialize(chat, options);
  if (!chat.longTermMemory || chat.longTermMemory.length === 0) {
    return '- (暂无)';
  }
  
  // 新增：如果开启了限制，只取最近的 N 条
  let memoriesToUse = chat.longTermMemory;
  if (chat.settings?.limitLongTermMemory && chat.settings?.longTermMemoryLimit) {
    const limit = parseInt(chat.settings.longTermMemoryLimit);
    if (limit > 0 && limit < chat.longTermMemory.length) {
      memoriesToUse = chat.longTermMemory.slice(-limit);
    }
  }
  
  if (includeTimestamp) {
    // formatTimeAgo 在 DOMContentLoaded 内部定义，这里用简单的时间格式替代
    return memoriesToUse.map(mem => {
      const d = new Date(mem.storyTime ?? mem.timestamp);      const dateStr = `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
      return `- (${dateStr}) ${mem.content}`;
    }).join('\n');
  }
  return memoriesToUse.map(mem => `- ${mem.content}`).join('\n');
}

async function getMemoryContextForPromptAsync(chat, options = {}) {
  if (window.GroupMemory?.independent(chat)) return window.GroupMemory.context(chat, options.queryText || '');
  if (chat?.settings?.memoryMode === 'vector' && window.vectorMemoryManager) {
    return window.vectorMemoryManager.serializeForPrompt(chat, options.queryText || '');
  }
  return getMemoryContextForPrompt(chat, options);
}

window.getMemoryContextForPrompt = getMemoryContextForPrompt;
window.getMemoryContextForPromptAsync = getMemoryContextForPromptAsync;

// 外币换算成人民币
function convertToCNY(amount, currency) {
  if (!currency || !currency.rate) {
    return amount; // 默认不换算
  }
  return amount * currency.rate;
}
// ========== 货币映射配置结束 ==========

function escapeHTML(str) {
  if (!str) return '';
  return str.replace(/[&<>"']/g, function (match) {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[match];
  });
}
function generateRandomPacketAmounts(totalAmount, count) {
  let remainingAmount = totalAmount;
  let remainingCount = count;
  const amounts = [];
  const min = 0.01;

  for (let i = 0; i < count - 1; i++) {

    const avg = remainingAmount / remainingCount;
    const absoluteMax = remainingAmount - (remainingCount - 1) * min;

    let max = Math.min(avg * 2, absoluteMax);
    if (max < min) {
      max = min;
    }

    let amount = Math.random() * (max - min) + min;
    amount = parseFloat(amount.toFixed(2));

    amounts.push(amount);
    remainingAmount -= amount;
    remainingCount--;
  }


  amounts.push(parseFloat(remainingAmount.toFixed(2)));

  for (let i = amounts.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [amounts[i], amounts[j]] = [amounts[j], amounts[i]];
  }

  console.log(`[红包生成]: 总金额 ${totalAmount}, 数量 ${count}. 分配结果:`, amounts);
  return amounts;
}

function getDeviceId() {
  let deviceId = localStorage.getItem('ephoneDeviceId');
  if (!deviceId) {

    deviceId = ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c =>
      (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
    );
    localStorage.setItem('ephoneDeviceId', deviceId);
  }
  return deviceId;
}


const EPHONE_DEVICE_ID = getDeviceId();
console.log(`EPhone 设备ID: ${EPHONE_DEVICE_ID}`);

// 全局 API 调用控制器
let currentApiController = null;

// 本部署已移除 PIN 激活门：酒馆格式导入功能永久视为已激活
localStorage.setItem('ephonePinActivated', 'true');
let isPinActivated = true;

// ========== 从 script.js 第 682~1061 行提取 ==========

(function () {
  'use strict';


  function downloadImage(imageSrc, filename) {
    try {

      const link = document.createElement('a');
      link.href = imageSrc;
      link.download = filename;
      link.style.display = 'none';

      document.body.appendChild(link);
      link.click();


      setTimeout(() => {
        document.body.removeChild(link);
      }, 100);

      console.log('✅ [NAI下载] 开始下载图片:', filename);

      // 显示下载提示
      showDownloadToast();
    } catch (error) {
      console.error('❌ [NAI下载] 下载失败:', error);
      showDownloadToast('下载失败，请重试', 'error');
    }
  }

  // showDownloadToast 已移至 ui-modals.js，此处不再重复定义

  function generateFilename(imgElement) {

    const title = imgElement.getAttribute('title') || imgElement.getAttribute('alt') || '';


    let cleanTitle = title
      .replace(/[^a-zA-Z0-9\u4e00-\u9fa5\s]/g, '_')
      .replace(/\s+/g, '_')
      .substring(0, 30);

    if (!cleanTitle) {
      cleanTitle = 'NAI_Image';
    }


    const timestamp = new Date().toISOString()
      .replace(/[-:]/g, '')
      .replace('T', '_')
      .split('.')[0];


    return `${cleanTitle}_${timestamp}.png`;
  }


  function addVisualFeedback(imgElement) {
    const originalTransform = imgElement.style.transform || '';
    const originalTransition = imgElement.style.transition || '';


    imgElement.style.transition = 'transform 0.15s ease';
    imgElement.style.transform = 'scale(0.95)';

    setTimeout(() => {
      imgElement.style.transform = originalTransform;
      setTimeout(() => {
        imgElement.style.transition = originalTransition;
      }, 150);
    }, 150);
  }
  window.downloadImage = downloadImage;     // 把下载函数暴露给全局
  window.generateFilename = generateFilename; // 把文件名生成暴露给全局
  window.addVisualFeedback = addVisualFeedback;

  let clickCount = 0;
  let clickTimer = null;
  let lastClickedElement = null;



  document.addEventListener('click', function (e) {
    const target = e.target;


    if (target.tagName === 'IMG' &&
      (target.classList.contains('realimag-image') ||
        target.classList.contains('naiimag-image'))) {


      if (target === lastClickedElement) {
        clickCount++;
      } else {

        clickCount = 1;
        lastClickedElement = target;
      }

      // 清除之前的定时器
      if (clickTimer) {
        clearTimeout(clickTimer);
      }


      if (clickCount === 3) {

        clickCount = 0;
        lastClickedElement = null;


        e.preventDefault();
        e.stopPropagation();

        console.log('🖼️ [NAI下载] 检测到三击NAI图片');


        addVisualFeedback(target);


        const imageSrc = target.src;

        if (!imageSrc || imageSrc === 'about:blank') {
          console.warn('⚠️ [NAI下载] 图片源为空，无法下载');
          showDownloadToast('图片加载中，请稍后重试', 'error');
          return;
        }


        const filename = generateFilename(target);


        downloadImage(imageSrc, filename);
      } else {

        clickTimer = setTimeout(() => {
          clickCount = 0;
          lastClickedElement = null;
        }, 500);
      }
    }
  }, true);

  console.log('✅ [NAI下载] 三击下载功能已初始化');
  console.log('💡 [NAI下载] 提示：三击任意NAI图片即可下载');
})();


if (!Array.prototype.findLastIndex) {
  Object.defineProperty(Array.prototype, 'findLastIndex', {
    value: function (predicate) {
      if (this == null) {
        throw new TypeError('Cannot read property \'findLastIndex\' of null or undefined');
      }
      if (typeof predicate !== 'function') {
        throw new TypeError('predicate must be a function');
      }
      let o = Object(this);
      let len = o.length >>> 0;
      let thisArg = arguments[1];
      let k = len - 1;
      while (k >= 0) {
        let kValue = o[k];
        if (predicate.call(thisArg, kValue, k, o)) {
          return k;
        }
        k--;
      }
      return -1;
    },
    configurable: true,
    writable: true
  });
}

const dynamicIslandContent = document.getElementById('dynamic-island-content');
const islandAlbumArt = document.getElementById('island-album-art');
const islandLyricContainer = document.getElementById('island-lyric-container');
const islandLyricText = document.getElementById('island-lyric-text');
const phoneScreenForIsland = document.getElementById('phone-screen');

let activeMessageTimestamp = null;
let activeTransferTimestamp = null;

let lastRawAiResponse = '';
let lastResponseTimestamps = [];
let lastPrivateMessagesSent = [];
let lastGroupMessagesSent = [];
let currentQzoneReplyContext = null;
let editingNpcId = null;
let pendingBackupData = null;
const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models'
// Vertex AI 快速模式（Express Mode）：反代地址填这个哨兵值即走 Vertex，
// 请求发到全局端点 aiplatform.googleapis.com，Key 放 x-goog-api-key 头。
// 快速模式端点不带项目/地区（官方口径），项目ID只存设置里对照，地区固定 global。
const VERTEX_EXPRESS_API_URL = 'https://aiplatform.googleapis.com'
const VERTEX_RELAY_API_URL = 'https://vertex.ffgghh.ccwu.cc'
function isVertexExpressUrl(url) {
  const value = String(url || '').trim().replace(/\/+$/, '');
  return /^(https?:)?\/\/([a-z0-9-]+-)?aiplatform\.googleapis\.com(\/.*)?$/i.test(value)
    || /^https?:\/\/vertex\.ffgghh\.ccwu\.cc(\/.*)?$/i.test(value);
}
function vertexBaseUrl(url) {
  const value = String(url || '').trim().replace(/\/+$/, '');
  return /vertex\.ffgghh\.ccwu\.cc/i.test(value) ? VERTEX_RELAY_API_URL : VERTEX_EXPRESS_API_URL;
}
// 快速V双槽位：两个 Key+项目ID 只存本地 apiConfig.vertexSlots，
// 主API与角色独立配置各记自己当前槽位，一键在两槽位间切换。
function normalizeVertexSlots(slots) {
  const list = Array.isArray(slots) ? slots : [];
  return [0, 1].map(i => ({
    apiKey: String(list[i]?.apiKey || '').trim(),
    projectId: String(list[i]?.projectId || '').trim()
  }));
}
function prepareVertexSlots(savedSlots, activeSlot, apiKey, projectId) {
  const slots = normalizeVertexSlots(savedSlots);
  const active = activeSlot === 1 ? 1 : 0;
  if (String(apiKey || '').trim()) {
    slots[active] = { apiKey: String(apiKey).trim(), projectId: String(projectId || '').trim() };
  }
  return { slots, activeSlot: active };
}
function isGeminiNativeUrl(url) {
  const value = String(url || '').trim().replace(/\/+$/, '');
  return value === GEMINI_API_URL || value.includes('generativelanguage') || isVertexExpressUrl(value);
}
function findBestStickerMatch(meaning, availableStickers) {
  if (!meaning || !availableStickers || availableStickers.length === 0) {
    return null;
  }

  const SIMILARITY_THRESHOLD = 0.7;
  const candidates = [];
  let highestScore = 0;

  const getTokens = (str) => [...new Set(str.replace(/\s+/g, ''))];
  const meaningTokens = getTokens(meaning);

  availableStickers.forEach(sticker => {
    if (!sticker.name) return;

    const stickerNameTokens = getTokens(sticker.name);
    const intersection = stickerNameTokens.filter(token => meaningTokens.includes(token));
    // Jaccard Similarity Score
    const score = intersection.length / (stickerNameTokens.length + meaningTokens.length - intersection.length);


    if (score > highestScore) {
      highestScore = score;
    }


    if (score >= SIMILARITY_THRESHOLD) {
      candidates.push({ sticker, score });
    }
  });

  if (candidates.length > 0) {

    const bestCandidates = candidates.filter(c => c.score === highestScore);


    const randomIndex = Math.floor(Math.random() * bestCandidates.length);
    const chosenSticker = bestCandidates[randomIndex].sticker;

    console.log(`[模糊随机匹配成功] AI含义: "${meaning}", 匹配到 ${bestCandidates.length} 个最佳选项, 随机选中: "${chosenSticker.name}", 相似度: ${highestScore.toFixed(2)}`);
    return chosenSticker;
  }

  console.log(`[模糊随机匹配失败] AI含义: "${meaning}", 最高相似度为 ${highestScore.toFixed(2)}，未达到阈值 ${SIMILARITY_THRESHOLD}。`);
  return null;
}
function getRandomValue(str) {

  if (str.includes(',')) {

    const arr = str.split(',').map(item => item.trim());

    const randomIndex = Math.floor(Math.random() * arr.length);

    return arr[randomIndex];
  }

  return str;
}

function isImage(content) {
  if (content.image_url && content.image_url.url) {
    let currentImageData = content.image_url.url

    const base64Data = currentImageData.split(',')[1];

    const mimeType = currentImageData.match(/^data:(.*);base64/)[1];
    return [{
      text: '用户向你发送了一张图片'
    },
    {
      inline_data: {
        mime_type: mimeType,
        data: base64Data
      }
    }
    ]
  }
  return []
}



function getGeminiResponseText(data) {
  if (data?.type === 'message' && Array.isArray(data.content)) {
    const text = data.content.filter(part => part.type === 'text').map(part => part.text).join('');
    if (text.trim()) return text;
  }


  if (data.choices && Array.isArray(data.choices) && data.choices.length > 0 && data.choices[0].message) {
    const msg = data.choices[0].message;
    // 优先使用 content，为空时回退到 reasoning_content（某些"假流式"模型会把全部输出放在 reasoning_content）
    if (msg.content) {
      return msg.content;
    }
    if (msg.reasoning_content) {
      console.warn("[警告] message.content 为空，回退使用 reasoning_content 作为回复内容。");
      return msg.reasoning_content;
    }
  }


  if (data.candidates && Array.isArray(data.candidates) && data.candidates.length > 0 && data.candidates[0].content && data.candidates[0].content.parts) {
    return data.candidates[0].content.parts[0].text;
  }


  console.error("API返回了非预期的格式:", data);
  let errorReason = "AI返回了空内容或未知格式。";


  if (data.candidates && Array.isArray(data.candidates) && data.candidates.length > 0 && data.candidates[0].finishReason === 'SAFETY') {
    const safetyRatings = data.candidates[0].safetyRatings;
    const blockedCategories = safetyRatings
      .filter(r => r.probability !== 'NEGLIGIBLE' && r.probability !== 'LOW')
      .map(r => `${r.category} (概率: ${r.probability})`)
      .join(', ');
    errorReason = `内容因安全策略被屏蔽。触发类别: ${blockedCategories || '未知'}`;
  }

  else if (data.promptFeedback?.blockReason) {
    const reason = data.promptFeedback.blockReason;
    const details = data.promptFeedback.safetyRatings?.map(r => `${r.category}: ${r.probability}`).join(', ');
    errorReason = `内容因安全策略被屏蔽 (原因: ${reason})。详情: ${details || '无'}`;
  }

  else if (data.error?.message) {
    errorReason = `API错误: ${data.error.message}`;
  }

  else if (data.message) {
    errorReason = `API错误: ${data.message}`;
  }

  else if (data.detail) {
    errorReason = `API错误: ${data.detail}`;
  }

  else if (data.error && typeof data.error === 'string') {
    errorReason = `API错误: ${data.error}`;
  }

  throw new Error(errorReason);
}


// ========== 共享变量定义（原 script.js DOMContentLoaded 闭包内，拆分后需全局可访问） ==========

// 【魔改·Hello Kitty 图标】41 张贴纸图床链接（切好的单个贴纸），
// 用于一键把没图案/失效图标换成贴纸，以及可选的「Hello Kitty 全套」外观预设。
const KITTY_ICON_STICKERS = [
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909579389_贴纸01-1.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909581446_贴纸01-2.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909581764_贴纸01-3.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909591414_贴纸01-4.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909591887_贴纸01-5.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909594498_贴纸01-6.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909596902_贴纸01-7.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909592501_贴纸01-8.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909602718_贴纸01-9.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909597675_贴纸02-1.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909604241_贴纸02-2.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909604285_贴纸02-3.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909603275_贴纸02-4.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909603879_贴纸02-5.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909605707_贴纸02-6.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909614435_贴纸03-1.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909611695_贴纸03-2.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909613999_贴纸03-3.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909618672_贴纸03-4.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909622016_贴纸03-5.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909619856_贴纸03-6.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909626530_贴纸04-1.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909621322_贴纸04-2.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909623329_贴纸04-3.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909625191_贴纸04-4.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909626419_贴纸04-5.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909638104_贴纸04-6.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909632139_贴纸05-1.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909634010_贴纸05-2.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909636545_贴纸05-3.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909644691_贴纸05-4.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909641030_贴纸06.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909640272_贴纸07.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909647921_贴纸08.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909644771_贴纸09.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909657189_贴纸10.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909655254_贴纸11.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909654724_贴纸12.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909658132_贴纸13.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909656679_贴纸14.png',
    'https://cloudflare-imgbed-43k.pages.dev/file/1796909665503_贴纸15.png'
];
const KITTY_ALL_ICONS_PRESET_NAME = 'Hello Kitty 全套（全部图标）';
const KITTY_BACKUP_PRESET_NAME = '切换 Hello Kitty 前的外观';

const DEFAULT_APP_ICONS = {
    'qq': 'https://i.postimg.cc/MTC3Tkw8/IMG-6436.jpg',
    'world-book': 'https://i.postimg.cc/HWf1JKzn/IMG-6435.jpg',
    'wallpaper': 'https://i.postimg.cc/T1j03pQr/IMG-6440.jpg',
    'renderer': 'https://s3plus.meituan.net/opapisdk/op_ticket_885190757_1756312261242_qdqqd_g0eriz.jpeg',
    'api-settings': 'https://i.postimg.cc/MK8rJ8t7/IMG-6438.jpg',
    'font': 'https://i.postimg.cc/pXxk1JXk/IMG-6442.jpg',

    'char-phone': "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='22' fill='%23ffffff'/%3E%3Ctext x='50' y='57' font-family='-apple-system, BlinkMacSystemFont, %22SF Pro Display%22, %22PingFang SC%22, %22Hiragino Sans GB%22, sans-serif' font-size='42' font-weight='700' fill='%23000000' text-anchor='middle' dominant-baseline='middle' letter-spacing='0.5'%3ECP%3C/text%3E%3C/svg%3E",
    'douban': "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='22' fill='%23ffffff'/%3E%3Ctext x='50' y='56' font-family='-apple-system, BlinkMacSystemFont, %22PingFang SC%22, %22Hiragino Sans GB%22, %22Microsoft YaHei%22, sans-serif' font-size='44' font-weight='700' fill='%23000000' text-anchor='middle' dominant-baseline='middle'%3E豆%3C/text%3E%3C/svg%3E",

    'preset': 'https://i.postimg.cc/nMbyyt1t/D7CD735A73F5FD1D7B8407E0EB8BBAC0.png',

    'tutorial': 'https://i.postimg.cc/d10GjC4g/IMG-7302.jpg',
    'werewolf': 'https://i.postimg.cc/k401K5g7/IMG-7304.jpg',

    'x': 'https://i.postimg.cc/Y9d3BztC/1.png',
    'alipay': 'https://i.postimg.cc/Hs7BLh76/alipay.png',
    'auction': 'https://i.postimg.cc/Hs7BLh76/alipay.png',
    'green-river': 'https://i.postimg.cc/0j55Pj1L/green-river-icon.png',
    'mail': 'https://i.postimg.cc/PfR7f37x/mail.png',
    'messages': 'icons/messages.svg',
    'period-tracker': 'https://i.postimg.cc/RVGt0yMN/calendar-pink.png',
    'focus-timer': 'https://i.postimg.cc/Kz8d9YJy/tomato-timer.png',

    // 第三页的APP
    'myphone': 'https://i.postimg.cc/MTC3Tkw8/IMG-6436.jpg',
    'draw-guess': 'https://i.postimg.cc/k5dG3B4p/draw-guess-icon.png',
    'char-generator': 'https://i.postimg.cc/nzGYM8qb/character-gen.jpg',
    'online-app': KITTY_ICON_STICKERS[0],
    'forum': KITTY_ICON_STICKERS[1],
    'new-world': KITTY_ICON_STICKERS[2],
    'mcp': "data:image/svg+xml,%3Csvg xmlns%3D'http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg' viewBox%3D'0 0 60 60'%3E%3Crect width%3D'60' height%3D'60' rx%3D'13' fill%3D'%23454b68'%2F%3E%3Cg fill%3D'none' stroke%3D'%23fff' stroke-width%3D'2.5' stroke-linecap%3D'round' stroke-linejoin%3D'round'%3E%3Cpath d%3D'M24 15v9m12-9v9M18 24h24m-3 0v6a9 9 0 0 1-18 0v-6m9 15v3a4 4 0 0 1-4 4h-3'%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E",
    'widget-market': KITTY_ICON_STICKERS[7],
    // 第四页的APP（此前不在默认图标表里，美化界面没有换图入口）
    'thought-chain': KITTY_ICON_STICKERS[3],
    'api-call-inspector': KITTY_ICON_STICKERS[4],
    'service-center': KITTY_ICON_STICKERS[5],
    'desktop-pet': "data:image/svg+xml,%3Csvg xmlns%3D'http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg' viewBox%3D'0 0 60 60'%3E%3Cstyle%3E%3Aroot%7B--tile%3A%23755045%3B--glyph%3A%23fff%7D%40media(prefers-color-scheme%3Alight)%7B%3Aroot%7B--tile%3A%23fff%3B--glyph%3A%23755045%7D%7D%3C%2Fstyle%3E%3Crect width%3D'60' height%3D'60' rx%3D'13' fill%3D'var(--tile)'%2F%3E%3Cg fill%3D'none' stroke%3D'var(--glyph)' stroke-width%3D'2.5' stroke-linecap%3D'round' stroke-linejoin%3D'round'%3E%3Cpath d%3D'M16 29V18q0-3 2.5-1.5l8 5.5a20 20 0 0 1 7 0l8-5.5Q44 15 44 18v11a11 11 0 0 1 2 6c0 7-7 11-16 11s-16-4-16-11a11 11 0 0 1 2-6Z'%2F%3E%3C%2Fg%3E%3Cg fill%3D'var(--glyph)'%3E%3Ccircle cx%3D'23' cy%3D'31' r%3D'1.65'%2F%3E%3Ccircle cx%3D'37' cy%3D'31' r%3D'1.65'%2F%3E%3Cpath d%3D'M27 35h6l-3 3Z'%2F%3E%3C%2Fg%3E%3Cpath d%3D'm13 35 6 1m-6 4 6-1m22-3 6-1m-6 4 6 1' fill%3D'none' stroke%3D'var(--glyph)' stroke-width%3D'1.7' stroke-linecap%3D'round'%2F%3E%3C%2Fsvg%3E",
    'script': KITTY_ICON_STICKERS[6],
    // 1.0.7 新功能：从贴纸清单最后往前取没用过的（前面她已逐个换过，避免重复）
    'receipts': KITTY_ICON_STICKERS[39],
    'app-studio': KITTY_ICON_STICKERS[40]  };


  const DEFAULT_CPHONE_ICONS = {
    'qq': 'https://i.postimg.cc/MTC3Tkw8/IMG-6436.jpg',
    'album': 'https://i.postimg.cc/HWf1JKzn/IMG-6435.jpg',
    'browser': 'https://i.postimg.cc/KzC2gTq6/IMG-7276.jpg',
    'taobao': 'https://i.postimg.cc/L6R7x16R/IMG-7278.jpg',
    'memo': 'https://i.postimg.cc/J0b6Nym4/IMG-7279.jpg',
    'diary': 'https://i.postimg.cc/DZ541sbt/IMG-7280.jpg',
    'amap': 'https://i.postimg.cc/Jz2Tz0dw/IMG-7281.jpg',
    'usage': 'https://i.postimg.cc/WbF8kzz9/IMG-7282.jpg',
    'music': 'https://is1-ssl.mzstatic.com/image/thumb/Purple112/v4/64/9d/21/649d21e8-a151-6136-3914-256e54f15d9a/AppIcon-0-0-1x_U007emarketing-0-0-0-7-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png',
    'bilibili': 'https://i.postimg.cc/Wz5gV0jB/bilibili-icon.png',
    'reddit': 'https://www.redditinc.com/assets/images/site/reddit-logo.png',
    'ephone': 'https://i.postimg.cc/pXj9h20L/IMG-7275.jpg',
    'settings': 'https://i.postimg.cc/mkmMRpqb/settings-icon.png'  };

  const DEFAULT_MYPHONE_ICONS = {
    'qq': 'https://i.postimg.cc/MTC3Tkw8/IMG-6436.jpg',
    'album': 'https://i.postimg.cc/HWf1JKzn/IMG-6435.jpg',
    'browser': 'https://i.postimg.cc/KzC2gTq6/IMG-7276.jpg',
    'taobao': 'https://i.postimg.cc/L6R7x16R/IMG-7278.jpg',
    'memo': 'https://i.postimg.cc/J0b6Nym4/IMG-7279.jpg',
    'diary': 'https://i.postimg.cc/DZ541sbt/IMG-7280.jpg',
    'amap': 'https://i.postimg.cc/Jz2Tz0dw/IMG-7281.jpg',
    'usage': 'https://i.postimg.cc/WbF8kzz9/IMG-7282.jpg',
    'music': 'https://is1-ssl.mzstatic.com/image/thumb/Purple112/v4/64/9d/21/649d21e8-a151-6136-3914-256e54f15d9a/AppIcon-0-0-1x_U007emarketing-0-0-0-7-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png',
    'settings': 'https://i.postimg.cc/hvFpZYjJ/IMG-7283.jpg',
    'records': 'https://i.postimg.cc/fyXNLqYL/IMG-7284.jpg',
    'ephone': 'https://i.postimg.cc/pXj9h20L/IMG-7275.jpg'
  };

  const STICKER_REGEX = /(^https:\/\/i\.postimg\.cc\/.+|^https:\/\/files\.catbox\.moe\/.+|^https?:\/\/sharkpan\.xyz\/.+|^data:image|\.(png|jpg|jpeg|gif|webp)\?.*$|\.(png|jpg|jpeg|gif|webp)$)/i;

  var currentRenderedCount = 0;
  var activeCountdownTimers = [];

  var dynamicFontStyle = document.createElement('style');
  dynamicFontStyle.id = 'dynamic-font-style';
  document.head.appendChild(dynamicFontStyle);

// ========== 跨模块共享变量（原 script.js DOMContentLoaded 闭包内） ==========
// 这些变量被多个模块引用，需要在全局作用域中声明

const defaultAvatar = 'https://i.postimg.cc/PxZrFFFL/o-o-1.jpg';
const defaultMyGroupAvatar = 'https://i.postimg.cc/cLPP10Vm/4.jpg';
const defaultGroupMemberAvatar = 'https://i.postimg.cc/VkQfgzGJ/1.jpg';
const defaultGroupAvatar = 'https://i.postimg.cc/gc3QYCDy/1-NINE7-Five.jpg';
const DEFAULT_NOTIFICATION_SOUND = 'https://www.myinstants.com/media/sounds/notification-sound-2.mp3';

let notificationTimeout;
let simulationIntervalId = null;
let currentReplyContext = null;
let activePostId = null;
let currentNaiPresetId = null;
let drawGuessState = {
  isActive: false,
  partnerId: null,
  history: [],
  isAiResponding: false,
  mode: 'online',
  messageManager: {
    isOpen: false,
    mode: null,
    selectedTimestamps: new Set()
  }
};
let originalChatMessagesPaddingTop = null;

// 记忆分页状态（被 memory-summary.js 和 init-and-state.js 共享）
var memoryCache = [];
var memoryRenderCount = 0;
var isLoadingMoreMemories = false;

// 待办事项分页状态（被 init-and-state.js 内部使用）
var todoCache = [];
var todoRenderCount = 0;
var isLoadingMoreTodos = false;

// ========== 更多跨模块共享变量（原 script.js DOMContentLoaded 闭包内） ==========

// 选择模式相关
var isSelectionMode = false;
var selectedMessages = new Set();

// 编辑状态
var editingMemberId = null;
var editingWorldBookId = null;
var editingMemoId = null;
var editingDiaryId = null;

// 加载状态
var isLoadingMoreChats = false;
var isLoadingMoreMessages = false;
var isLoadingMoreThoughts = false;

// 聊天列表
var sortedChatListItems = [];

// 外卖定时器
var waimaiTimers = {};

// 旁观模式
var currentSpectatorMode = 'group';

// CPhone 相关
var activeCharacterId = null;
var cphoneRenderedCount = 0;
var cphoneActiveConversationType = null;
var isLoadingMoreCphoneMessages = false;

// MyPhone 相关
var myphoneRenderedCount = 0;
var myphoneActiveConversationIndex = null;
var isLoadingMoreMyPhoneMessages = false;

// 查看状态
var activeDiaryForViewing = null;
var activeArticleForViewing = null;
var activeMemoForViewing = null;

// 豆瓣相关
var activeDoubanPostId = null;
var unreadPostsCount = 0;

// 照片查看器
var photoViewerState = {
  isOpen: false,
  photos: [],
  currentIndex: -1,
};

// 壁纸
var newWallpaperBase64 = null;

// 快捷回复
var activeQuickReplyCategoryId = 'all';

// 音频播放器（全局引用）
var audioPlayer = document.getElementById('audio-player');

// 音乐播放器状态
var musicState = {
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
  playlists: [{ id: 'default', name: '默认', createdAt: Date.now() }],
  activePlaylistId: 'default'
};

// ========== 遗漏的全局函数（原 script.js DOMContentLoaded 闭包内） ==========

function updateUnreadIndicator(count) {
  unreadPostsCount = count;
  localStorage.setItem('unreadPostsCount', count);

  const navItem = document.querySelector('.nav-item[data-view="qzone-screen"]');
  if (!navItem) return;

  const targetSpan = navItem.querySelector('span');
  let indicator = navItem.querySelector('.unread-indicator');

  if (count > 0) {
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'unread-indicator';
      targetSpan.style.position = 'relative';
      targetSpan.appendChild(indicator);
    }
    indicator.textContent = count > 99 ? '99+' : count;
    indicator.style.display = 'block';
  } else {
    if (indicator) {
      indicator.style.display = 'none';
    }
  }
}

// 心声历史分页
var thoughtsHistoryRenderCount = 0;
const THOUGHTS_RENDER_WINDOW = 15;

// ========== Token 计算函数（从 script.js 补充拆分，原第 55823~55975 行） ==========

function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 1.5);
}

async function calculateCurrentContextTokens() {
  if (!state.activeChatId) return 0;
  const chat = state.chats[state.activeChatId];
  if (!chat) return 0;

  const maxMemory = parseInt(document.getElementById('max-memory').value) || 200;
  const linkedMemoryCount = parseInt(document.getElementById('linked-memory-count').value) || 10;
  const isOfflineMode = document.getElementById('offline-mode-toggle').checked;
  const aiPersona = document.getElementById('ai-persona').value;
  const myPersona = document.getElementById('my-persona').value;

  // 只估 token 数就只累长度：以前把世界书+记忆+200 条历史拼成一整串
  // 再量长度，勾一次条目就拼一次几十万字，设置页明显卡。
  let totalLength = 0;
  const add = text => { totalLength += String(text || '').length; };

  const wbSelection = window.WorldBookSelection.collectFromDom(
    document.getElementById('world-book-checkboxes-container'));
  const globalBookIds = state.worldBooks.filter(wb => wb.isGlobal).map(wb => wb.id);
  const allBookIds = [...new Set([...wbSelection.linkedWorldBookIds, ...globalBookIds].map(String))];
  const booksById = new Map(state.worldBooks.map(wb => [String(wb.id), wb]));

  for (const bookId of allBookIds) {
    const worldBook = booksById.get(bookId);
    if (!worldBook) continue;
    for (const entry of window.WorldBookSelection.activeEntries(
      { linkedWorldBookEntryExclusions: wbSelection.linkedWorldBookEntryExclusions,
        linkedWorldBookEntryInclusions: wbSelection.linkedWorldBookEntryInclusions }, worldBook)) {
      totalLength += entry.content.length + 1;
    }
  }

  add(getMemoryContextForPrompt(chat));

  const linkedMemoryToggle = document.getElementById('link-memory-toggle').checked;
  if (linkedMemoryToggle) {
    const linkedChatIds = Array.from(document.querySelectorAll('#linked-chats-checkboxes-container input:checked')).map(cb => cb.value);
    for (const linkedId of linkedChatIds) {
      const linkedChat = state.chats[linkedId];
      if (linkedChat && (!window.GroupMemory || window.GroupMemory.canMount(chat, linkedChat)) && linkedChat.history.length > 0) {
        for (const msg of linkedChat.history.slice(-linkedMemoryCount)) {
          totalLength += String(msg.content).length + 1;
        }
      }
    }
  }

  if (chat.isGroup) {
    chat.members.forEach(member => add(member.persona));
  } else {
    add(aiPersona);
  }
  add(myPersona);
  add(getStickerContextForPrompt(chat));
  if (chat.isGroup) add(getGroupStickerContextForPrompt(chat));

  if (!chat.isGroup && isOfflineMode) {
    const offlinePresetId = document.getElementById('offline-preset-select').value;
    if (offlinePresetId) {
      const preset = state.presets.find(p => p.id === offlinePresetId);
      if (preset) {
        for (const entry of preset.content) {
          if (entry.enabled !== false) totalLength += String(entry.content || '').length + 1;
        }
      }
    }
  }

  const historySlice = chat.history.filter(msg => !msg.isExcluded && msg.type !== 'thought_chain_block').slice(-maxMemory);
  for (const msg of historySlice) {
    if (typeof msg.content === 'string') totalLength += msg.content.length + 1;
    else if (Array.isArray(msg.content)) {
      for (const part of msg.content) totalLength += String(part.text || '').length + 1;
    }
  }

  return Math.ceil(totalLength / 1.5);
}

function debounce(func, delay) {
  let timeout;
  return function (...args) {
    const context = this;
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(context, args), delay);
  };
}

const updateTokenCountDisplay = debounce(async () => {
  const tokenValueEl = document.getElementById('token-count-value');
  const msgValueEl = document.getElementById('message-count-value');

  if (!tokenValueEl) return;

  const chat = state.activeChatId ? state.chats[state.activeChatId] : null;
  if (msgValueEl) {
    if (chat && chat.history) {
      const visibleCount = chat.history.filter(m => !m.isHidden).length;
      msgValueEl.textContent = `${visibleCount} 条`;
      msgValueEl.style.color = "#000000";
    } else {
      msgValueEl.textContent = "--";
    }
  }

  // 更新已排除消息数
  const excludedCountEl = document.getElementById('excluded-count-value');
  if (excludedCountEl) {
    if (chat && chat.history) {
      const excludedCount = chat.history.filter(m => m.isExcluded).length;
      excludedCountEl.textContent = excludedCount > 0 ? `${excludedCount} 条` : '0 条';
      excludedCountEl.style.color = excludedCount > 0 ? 'var(--accent-color)' : '#8a8a8a';
    } else {
      excludedCountEl.textContent = '--';
    }
  }

  tokenValueEl.textContent = "计算中...";
  try {
    const tokenCount = await calculateCurrentContextTokens();
    tokenValueEl.textContent = `${tokenCount} Tokens`;
    tokenValueEl.style.color = "#000000";

    if (document.body.classList.contains('dark-mode') || document.getElementById('phone-screen').classList.contains('dark-mode')) {
      if (msgValueEl) msgValueEl.style.color = "#ffffff";
      tokenValueEl.style.color = "#ffffff";
    }

  } catch (error) {
    console.error("Token calculation error:", error);
    tokenValueEl.textContent = "Error";
  }
}, 300);

// ============================================================
// 简易图片放大查看器（独立于相册）
// ============================================================
function openSimpleImageZoom(src) {
  // 1. 检查页面上是否已经有这个遮罩层，没有就创建
  let overlay = document.getElementById('simple-image-zoom-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'simple-image-zoom-overlay';
    overlay.innerHTML = '<img src="" alt="Zoomed Image">';

    // 点击遮罩层任意位置关闭
    overlay.addEventListener('click', () => {
      overlay.classList.remove('visible');
      setTimeout(() => { overlay.style.display = 'none'; }, 250);
    });

    document.body.appendChild(overlay);
  }

  // 2. 设置图片并显示
  const img = overlay.querySelector('img');
  window.prepareLockedImagePreview?.(overlay, img);
  img.src = src;

  overlay.style.display = 'flex';
  // 强制重绘以触发 transition
  void overlay.offsetWidth;
  overlay.classList.add('visible');
}
