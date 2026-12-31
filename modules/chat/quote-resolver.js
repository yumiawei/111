// Quote target resolution: timestamp and quoted text must agree.
// If they disagree, only a uniquely identifiable text match wins; otherwise
// no quote is attached rather than attaching the reply to the wrong message.
(function (root) {
'use strict';
const norm = value => String(value?? '')
.replace(/^\s*(?:回复|引用)[^:：]{0,30}[:：]\s*/, '')
.replace(/[\s\u3000"'“”‘’「」『』\[\]()（）<>《》.,，。!！?？:：;；、~～…·\-—_]/g, '')
.toLowerCase();
const textOf = m => typeof m?.content === 'string'? m.content
: (typeof m?.meaning === 'string'? m.meaning: '');
function parseTimestamp(value) {
if (value == null || value === '') return null;
if (typeof value === 'number' && Number.isFinite(value)) {
return value > 0 && value < 1e11? value * 1000: value;
}
const s = String(value).trim();
if (/^\d+(?:\.\d+)?$/.test(s)) {
const n = Number(s);
return n > 0 && n < 1e11? n * 1000: n;
}
const parsed = Date.parse(s.replace(' ', 'T'));
return Number.isFinite(parsed)? parsed: null;
}
function bigrams(s) {
const out = new Map();
for (let i = 0; i < s.length - 1; i++) {
const g = s.slice(i, i + 2);
out.set(g, (out.get(g) || 0) + 1);
}
return out;
}
function similarity(a, b) {
if (!a ||!b) return 0;
if (a === b) return 1;
if (a.length < 2 || b.length < 2) return a.includes(b) || b.includes(a)? 0.9: 0;
const A = bigrams(a), B = bigrams(b);
let hit = 0;
for (const [g, n] of A) hit += Math.min(n, B.get(g) || 0);
return (2 * hit) / (a.length - 1 + b.length - 1);
}
function score(target, candidate) {
const t = norm(target), c = norm(candidate);
if (!t ||!c) return 0;
if (t === c) return 100;
// Stored quotes are truncated to 50 chars; models also copy a prefix.
if (t.length >= 4 && (c.startsWith(t) || t.startsWith(c))) return 92;
if (t.length >= 6 && (c.includes(t) || t.includes(c))) return 88;
const sim = similarity(t, c);
return sim >= 0.72? Math.round(sim * 80): 0;
}
function resolve(history, data = {}) {
const list = (Array.isArray(history)? history: [])
.map((m, index) => ({ m, index}))
.filter(({ m}) => m &&!m.isHidden && m.role!== 'system' &&
m.type!== 'recalled_message' && textOf(m));
if (!list.length) return null;
const senderHint = norm(data.target_sender || data.target_sender_name || data.quoted_sender || '');
const pool = senderHint
? list.filter(({ m}) => norm(m.senderName) === senderHint ||
(m.role === 'user' && ['我', 'user', '用户'].includes(senderHint)))
: list;
const usable = pool.length? pool: list;
const ts = parseTimestamp(data.target_timestamp?? data.timestamp?? data.target_id);
let byTime = null;
if (ts!= null) {
byTime = usable.find(({ m}) => Number(m.timestamp) === ts) ||
usable.find(({ m}) => {
const story = root.StoryTime?.message?.(m);
return Number(story) === ts;
}) || null;
// A seconds-level copy can be off by <1s; accept only a unique neighbour.
if (!byTime) {
const near = usable.filter(({ m}) => Math.abs(Number(m.timestamp) - ts) < 1000);
if (near.length === 1) byTime = near[0];
}
}
const target = data.target_content?? data.quoted_content?? data.quote_content?? '';
const ranked = target? usable
.map(item => ({...item, score: score(target, textOf(item.m))}))
.filter(item => item.score > 0)
.sort((a, b) => b.score - a.score || b.index - a.index): [];
const best = ranked[0] || null;
const second = ranked[1] || null;
// Exact duplicates: the most recent one is the only sane reading, but a
// timestamp (when present and agreeing) disambiguates them first.
const uniqueBest = best && (!second || best.score > second.score || (!byTime && best.score >= 100));
if (byTime && best) {
if (byTime.m === best.m) return byTime.m;
const timeScore = score(target, textOf(byTime.m));
if (timeScore >= 72) return byTime.m; // paraphrase/truncation of same msg
if (uniqueBest && best.score >= 88) return best.m; // ID copied wrong
return null; // ID and text point elsewhere: do not attach a wrong quote
}
if (byTime) return byTime.m;
if (best && uniqueBest && best.score >= 72) return best.m;
return null;
}
root.QuoteResolver = { resolve, score, parseTimestamp, normalize: norm};
if (typeof module!== 'undefined' && module.exports) module.exports = root.QuoteResolver;
})(typeof window!== 'undefined'? window: globalThis);
