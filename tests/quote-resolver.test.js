const test=require('node:test'),assert=require('node:assert');
const fs=require('fs');
global.window=globalThis;
require('../modules/chat/quote-resolver.js');
const R=globalThis.QuoteResolver;
const H=[
 {role:'user',content:'外卖到门口啦，我还没拿呢',timestamp:1700000000000},
 {role:'assistant',content:'知道啦，辛苦你啦',timestamp:1700000001000,senderName:'顾言'},
 {role:'user',content:'知道啦',timestamp:1700000002000},
 {role:'user',content:'知道啦',timestamp:1700000003000},
 {role:'user',content:'今晚吃辣子鸡好不好呀',timestamp:1700000004000},
];
test('timestamp+content agree',()=>assert.equal(R.resolve(H,{target_timestamp:1700000000000,target_content:'外卖到门口啦，我还没拿呢'}),H[0]));
test('string/seconds timestamp',()=>assert.equal(R.resolve(H,{target_timestamp:'1700000000',target_content:'外卖到门口啦我还没拿呢'}),H[0]));
test('wrong ID but unique exact text wins',()=>assert.equal(R.resolve(H,{target_timestamp:1700000001000,target_content:'今晚吃辣子鸡好不好呀'}),H[4]));
test('ID/text disagree ambiguously -> no wrong quote',()=>assert.equal(R.resolve(H,{target_timestamp:1700000001000,target_content:'知道啦'}),null));
test('punctuation paraphrase same ID kept',()=>assert.equal(R.resolve(H,{target_timestamp:1700000000000,target_content:'外卖到门口啦 我还没拿'}),H[0]));
test('content only fuzzy unique',()=>assert.equal(R.resolve(H,{target_content:'今晚吃辣子鸡好不好'}),H[4]));
test('duplicate content only takes latest',()=>assert.equal(R.resolve(H,{target_content:'知道啦'}),H[3]));
test('wiring all paths',()=>{
 for(const f of ['modules/ai/trigger-response.js','modules/ai/group-actions.js','modules/ai/spectator-group.js','modules/message-actions.js'])
   assert.match(fs.readFileSync(f,'utf8'),/QuoteResolver\?\.resolve/);
 assert.match(fs.readFileSync('src/html/document-head.html','utf8'),/quote-resolver\.js/);
});
