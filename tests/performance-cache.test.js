const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const sha = text => crypto.createHash('sha256').update(text).digest('hex');

// 模拟 SW 环境：旧缓存里有未变文件 a.js 与已变文件 b.js，新版清单 a 不变 b 已变。
function swRuntime() {
  const assets = [
    { path: 'a.js', url: 'a.js?v=new', sha256: sha('aaa') },
    { path: 'b.js', url: 'b.js?v=new', sha256: sha('bbb-new') },
    { path: 'modules/vendor/pdf.worker.min.js', url: 'modules/vendor/pdf.worker.min.js?v=new', sha256: sha('pdf') }
  ];
  const stores = new Map();
  const makeCache = () => {
    const map = new Map();
    return {
      map,
      async match(request, options = {}) {
        const url = typeof request === 'string' ? request : request.url;
        if (map.has(url)) return map.get(url).clone();
        if (options.ignoreSearch) {
          const base = url.split('?')[0];
          for (const [key, value] of map) if (key.split('?')[0] === base) return value.clone();
        }
        return undefined;
      },
      async put(request, response) { map.set(typeof request === 'string' ? request : request.url, response); },
      async keys() { return [...map.keys()].map(url => ({ url })); },
      async delete(request) { return map.delete(typeof request === 'string' ? request : request.url); }
    };
  };
  const old = makeCache();
  old.map.set('https://x.test/a.js?v=old', new Response('aaa'));
  old.map.set('https://x.test/b.js?v=old', new Response('bbb-old'));
  stores.set('ephone-cache-old', old);
  const fetches = [];
  const listeners = {};
  const self = {
    __EPHONE_RELEASE: { version: 'new', assets },
    registration: { scope: 'https://x.test/' },
    skipWaiting() {},
    clients: { claim: async () => {}, matchAll: async () => [] },
    addEventListener: (name, fn) => { (listeners[name] ??= []).push(fn); }
  };
  const context = {
    self, console, URL, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
    crypto: crypto.webcrypto, Response, Request, Headers,
    importScripts() {},
    caches: {
      async open(name) { if (!stores.has(name)) stores.set(name, makeCache()); return stores.get(name); },
      async keys() { return [...stores.keys()]; },
      async delete(name) { return stores.delete(name); },
      async match(request) {
        for (const cache of stores.values()) { const hit = await cache.match(request); if (hit) return hit; }
        return undefined;
      }
    },
    fetch: async (request) => {
      const url = typeof request === 'string' ? request : request.url;
      fetches.push(url);
      if (url.includes('b.js')) return new Response('bbb-new');
      if (url.includes('a.js')) return new Response('aaa');
      return new Response('pdf');
    }
  };
  vm.createContext(context);
  vm.runInContext(read('sw.js'), context);
  const fire = async (name, event) => {
    const waits = [];
    event.waitUntil = promise => waits.push(Promise.resolve(promise));
    for (const fn of listeners[name] || []) fn(event);
    await Promise.all(waits);
    return event;
  };
  return { stores, fetches, fire };
}

test('安装时未变文件从旧缓存搬、已变才联网、懒加载大文件不预缓存', async () => {
  const { stores, fetches, fire } = swRuntime();
  await fire('install', {});
  const cache = stores.get('ephone-cache-new');
  assert.equal(await cache.map.get('https://x.test/a.js?v=new').text(), 'aaa');
  assert.equal(await cache.map.get('https://x.test/b.js?v=new').text(), 'bbb-new');
  assert.deepEqual(fetches, ['https://x.test/b.js?v=new']);
});

test('?v= 与当前版本一致走本地缓存零联网，旧版本仍网络优先', async () => {
  const { fetches, fire } = swRuntime();
  await fire('install', {});
  fetches.length = 0;
  const request = url => ({
    method: 'GET', url, mode: 'script', destination: 'script', cache: 'default',
    headers: new Headers()
  });
  let responded;
  await fire('fetch', { request: request('https://x.test/a.js?v=new'), respondWith: p => { responded = p; } });
  assert.equal(await (await responded).text(), 'aaa');
  assert.deepEqual(fetches, []);
  await fire('fetch', { request: request('https://x.test/a.js?v=old'), respondWith: p => { responded = p; } });
  assert.equal(await (await responded).text(), 'aaa');
  assert.deepEqual(fetches, ['https://x.test/a.js?v=old']);
});

test('解压库不再开机加载，导入压缩包时懒加载', () => {
  assert.doesNotMatch(read('src/html/document-head.html'), /<script src="modules\/vendor\/libarchive-local\.js"/);
  const beauty = read('modules/settings/beauty-import.js');
  assert.match(beauty, /loadArchiveSource/);
  assert.match(beauty, /await loadArchiveSource\(\);/);
  assert.match(read('scripts/build-index.js'), /'modules\/vendor\/libarchive-local\.js'/);
});
