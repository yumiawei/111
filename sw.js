// 一次安装对应一套完整、校验过的发布资源。活动页面不自动切换版本。
// 【本部署调整】本站通过 GitHub 网页端直接推送文件、没有构建步骤，发布清单
// (generated/pwa-assets.js) 的哈希与被改过的文件必然对不上，原版“整表校验+
// 只读缓存”会让已激活的浏览器永远停在第一次安装的版本。故本文件改为：
// 安装尽力而为不因校验失败中断、安装后立即接管、发布资源网络优先。
// 只动 Cache Storage，不碰 IndexedDB / localStorage（聊天与设置都在那边）。
importScripts('./generated/pwa-assets.js');
const RELEASE = self.__EPHONE_RELEASE;
const CACHE_NAME = `ephone-cache-${RELEASE.version}`;
const MEDIA_CACHE_NAME = 'ephone-media-cache';
const byPath = new Map(RELEASE.assets.map(asset => [new URL(asset.path, self.registration.scope).pathname, asset]));
const assetUrl = asset => new URL(asset.url, self.registration.scope).href;

async function fetchAsset(asset) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(assetUrl(asset), { cache: 'no-store', signal: controller.signal });
    if (!response.ok || response.type === 'opaque') throw new Error(`资源加载失败: ${asset.path}`);
    let bytes = await response.clone().arrayBuffer();
    // 与构建端一致保留 UTF-8 BOM，仅统一换行。
    if (/\.(?:js|css|html|json)$/.test(asset.path)) bytes = new TextEncoder().encode(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes).replace(/\r\n/g, '\n'));
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== asset.sha256) throw new Error(`发布文件尚未一致: ${asset.path}`);
    return response;
  } finally { clearTimeout(timer); }
}

self.addEventListener('install', event => {
  // 【本部署调整】立即接管，不再等待页面发 ACTIVATE_UPDATE；预缓存改为尽力
  // 而为：单个资源校验失败只跳过该资源（运行时会走网络优先补取），不让整次
  // 安装失败——否则改过的文件永远装不上新 Worker，页面就永远停在旧版本。
  self.skipWaiting();
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    let next = 0;
    // 限流，避免移动端同时下载数百个文件；安装不阻塞当前页面使用。
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < RELEASE.assets.length) {
        const asset = RELEASE.assets[next++];
        try {
          if (!await cache.match(assetUrl(asset))) await cache.put(assetUrl(asset), await fetchAsset(asset));
        } catch (error) { /* 校验未通过：跳过预缓存，运行时网络优先。 */ }
      }
    }));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const versions = (await caches.keys()).filter(name => name.startsWith('ephone-cache-') && name !== CACHE_NAME);
    // 【本部署调整】旧版本缓存全部删除并立即接管已打开的页面；不删除媒体/
    // 依赖缓存，更不碰 IndexedDB / localStorage。
    await Promise.all(versions.map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  if (event.request.headers.has('Authorization') || event.request.headers.has('xi-api-key') || event.request.headers.get('X-EPhone-Feedback') === '1') return;
  const url = new URL(event.request.url);
  const own = url.origin === new URL(self.registration.scope).origin;
  const asset = own ? byPath.get(url.pathname) : null;
  if (asset) {
    event.respondWith((async () => {
      // 【本部署调整】网络优先：页面里的 ?v= 是冻结的旧版本标记，服务器按路径
      // 返回当前文件，所以始终先取线上最新版，成功后顺手刷新缓存；断网时才
      // 回退缓存。原版的“只读缓存、永不校验网络”正是旧代码赖着不走的原因。
      const cache = await caches.open(CACHE_NAME);
      try {
        // no-store: Via/HTTP cache must not hand back a stale script when
        // the ?v= release marker has not changed in a cached index.
        const response = await fetch(event.request, { cache: 'no-store' });
        if (response.ok) event.waitUntil(cache.put(assetUrl(asset), response.clone()).catch(() => {}));
        return response;
      } catch (error) {
        return (await cache.match(assetUrl(asset))) || (await caches.match(event.request)) || Response.error();
      }
    })());
    return;
  }
  if (own && event.request.mode === 'navigate' && url.pathname.startsWith(new URL(self.registration.scope).pathname) && !/\.[a-z0-9]+$/i.test(url.pathname)) {
    event.respondWith((async () => {
      // 【本部署调整】文档同样网络优先，断网才回退缓存的 index.html。
      try { return await fetch(event.request, { cache: 'no-store' }); } catch (error) {
        const cache = await caches.open(CACHE_NAME);
        return cache.match(assetUrl(byPath.get(new URL('index.html', self.registration.scope).pathname)));
      }
    })());
    return;
  }
  // API 请求继续由页面直连；这里只缓存浏览器实际加载的图片和字体。
  if (event.request.destination === 'image' || event.request.destination === 'font' || (!own && ['script', 'style'].includes(event.request.destination))) {
    event.respondWith((async () => {
      const dependency = !own && ['script', 'style'].includes(event.request.destination);
      const cache = await caches.open(dependency ? 'ephone-dependency-cache' : MEDIA_CACHE_NAME);
      const cached = await cache.match(event.request);
      if (cached && event.request.cache !== 'reload') return cached;
      try {
        const response = await fetch(event.request);
        if (response.ok || response.type === 'opaque') {
          event.waitUntil((async () => {
            try {
              await cache.put(event.request, response.clone());
              const keys = await cache.keys();
              await Promise.all(keys.slice(0, Math.max(0, keys.length - (dependency ? 32 : 128))).map(key => cache.delete(key)));
            } catch (_) { /* 媒体缓存不足不阻塞页面。 */ }
          })());
        }
        return response;
      } catch (error) { return cached || (await caches.match(event.request)) || Response.error(); }
    })());
  }
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'ACTIVATE_UPDATE' || !event.ports?.[0]) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.length > 1) {
      event.ports[0].postMessage({ ok: false, message: '请先关闭其他网页或桌面窗口，再刷新更新。' });
      return;
    }
    event.ports[0].postMessage({ ok: true });
    await self.skipWaiting();
  })());
});

// 4. 推送通知事件：接收服务器推送的通知
self.addEventListener('push', event => {
  console.log('[SW] 收到推送消息:', event);
  
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch (e) {
      data = { body: event.data.text() };
    }
  }
  
  const title = data.title || 'EPhone';
  const options = {
    body: data.body || '您有新消息',
    icon: data.icon || 'https://i.postimg.cc/nMbyyt1t/D7CD735A73F5FD1D7B8407E0EB8BBAC0.png',
    badge: data.badge || 'https://i.postimg.cc/nMbyyt1t/D7CD735A73F5FD1D7B8407E0EB8BBAC0.png',
    tag: data.tag || 'default',
    data: data.data || {},
    requireInteraction: true,
    vibrate: [200, 100, 200],
    timestamp: Date.now()
  };
  
  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

// 5. 接收来自页面的消息（用于手动触发通知）
self.addEventListener('message', event => {
  console.log('[SW] 收到页面消息:', event.data);
  
  if (event.data && event.data.type === 'SHOW_NOTIFICATION') {
    const { title, options } = event.data;
    event.waitUntil(
      self.registration.showNotification(title, options)
    );
  }
});

// 6. 通知点击事件：用户点击通知时触发
self.addEventListener('notificationclick', event => {
  console.log('[SW] 通知被点击:', event);
  
  event.notification.close();
  
  const chatId = event.notification.data?.chatId;
  const urlToOpen = chatId ? `/?openChat=${chatId}` : '/';
  
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(clientList => {
        // 如果已有窗口打开，聚焦它
        for (let client of clientList) {
          if (client.url.includes(self.location.origin) && 'focus' in client) {
            return client.focus().then(client => {
              if (chatId) {
                client.postMessage({ type: 'OPEN_CHAT', chatId });
              }
              return client;
            });
          }
        }
        // 否则打开新窗口
        if (clients.openWindow) {
          return clients.openWindow(urlToOpen);
        }
      })
  );
});
