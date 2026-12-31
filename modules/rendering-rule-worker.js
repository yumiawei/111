/* Regex execution is interruptible; this worker never accesses application storage. */
importScripts('rendering-rule-engine.js' + self.location.search);
// 规则模板整页几十 KB，以前每条消息都整包序列化发过来；现在按 rulesKey
// 缓存，只在第一次/规则变了时发全量，之后只发正文。
const rulesCache = new Map();
self.onmessage = event => {
  const { id, input, rulesKey, chatId, meta, stage, preview } = event.data;
  let { rules } = event.data;
  try {
    if (rules && rulesKey) {
      rulesCache.set(rulesKey, rules);
      while (rulesCache.size > 4) rulesCache.delete(rulesCache.keys().next().value);
    } else if (!rules && rulesKey) rules = rulesCache.get(rulesKey);
    if (!rules) throw new Error('规则缓存未命中');
    const result = self.RenderingRuleEngine.run(input, rules, chatId, meta, stage, preview, index => self.postMessage({ id, running: index }));
    self.postMessage({ id, result });
  } catch (error) { self.postMessage({ id, error: error.message }); }
};
