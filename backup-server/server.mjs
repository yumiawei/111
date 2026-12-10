import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { createReadStream, constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const serviceToken = process.env.EPHONE_BACKUP_TOKEN || '';
const partBytes = 4 * 1024 * 1024;
const maxBytes = Number(process.env.EPHONE_BACKUP_MAX_BYTES || 2 * 1024 ** 3);
const data = resolve(process.env.EPHONE_BACKUP_DIR || 'data');
const pending = join(data, 'pending');
const completed = join(data, 'completed');
const origins = new Set((process.env.EPHONE_BACKUP_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean));
const validId = /^[a-f0-9]{32}$/;
const backupPath = /^\/v1\/backups\/([a-f0-9]{32})(?:\/(complete|parts\/([1-9]\d{0,5})))?$/;
const active = new Set();

if (!/^[A-Za-z0-9_-]{32,128}$/.test(serviceToken)) throw new Error('请设置 EPHONE_BACKUP_TOKEN，使用部署教程生成的访问密码。');
if (!Number.isSafeInteger(maxBytes) || maxBytes < partBytes || maxBytes > 999999 * partBytes) throw new Error('EPHONE_BACKUP_MAX_BYTES 设置不正确。');
if (!origins.size || [...origins].some(origin => {
  try { return !/^https?:\/\//.test(origin) || new URL(origin).origin !== origin; }
  catch (_) { return true; }
})) {
  throw new Error('请设置 EPHONE_BACKUP_ORIGINS，只填允许访问的 EPhone 网页来源，不带页面路径或末尾斜杠。');
}

await fs.mkdir(pending, { recursive: true, mode: 0o700 });
await fs.mkdir(completed, { recursive: true, mode: 0o700 });
const authorizedHeader = Buffer.from('Bearer ' + serviceToken);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function statIfPresent(path) {
  try { return await fs.stat(path); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function sweepPending() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const entry of await fs.readdir(pending, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validId.test(entry.name) || active.has(entry.name)) continue;
    const folder = join(pending, entry.name);
    const stat = await statIfPresent(folder);
    if (stat && stat.mtimeMs < cutoff && !active.has(entry.name)) {
      active.add(entry.name);
      try { await fs.rm(folder, { recursive: true, force: true }); }
      finally { active.delete(entry.name); }
    }
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readBody(request, max) {
  if (Number(request.headers['content-length']) > max) throw new RequestError(413, '上传内容过大。');
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > max) throw new RequestError(413, '上传内容过大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function uploadPart(request, folder, part, destination) {
  if (part > Math.ceil(maxBytes / partBytes)) throw new RequestError(413, '备份超过服务器限制。');
  if (await statIfPresent(destination)) throw new RequestError(409, '这份备份已经完成。');
  const bytes = await readBody(request, Math.min(partBytes, maxBytes - (part - 1) * partBytes));
  if (!bytes.length) throw new RequestError(400, '分段内容为空。');
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const temporary = join(folder, 'incoming.part');
  await fs.writeFile(temporary, bytes, { mode: 0o600 });
  await fs.rename(temporary, join(folder, `${part}.part`));
}

async function completeBackup(request, folder, destination) {
  const body = await readBody(request, 1024);
  let config;
  try { config = JSON.parse(body); }
  catch (_) { throw new RequestError(400, '备份清单格式不正确。'); }
  const { size, parts } = config || {};
  if (!Number.isSafeInteger(size) || size <= 0 || parts !== Math.ceil(size / partBytes)) {
    throw new RequestError(400, '备份清单格式不正确。');
  }
  if (size > maxBytes) throw new RequestError(413, '备份超过服务器限制。');
  const prior = await statIfPresent(destination);
  if (prior) {
    if (prior.size !== size) throw new RequestError(409, '备份大小不一致。');
    return;
  }

  for (let part = 1; part <= parts; part++) {
    const stat = await statIfPresent(join(folder, `${part}.part`));
    const expected = Math.min(partBytes, size - (part - 1) * partBytes);
    if (stat?.size !== expected) throw new RequestError(409, '备份缺少分段或大小不一致。');
  }

  const temporary = join(folder, 'assembled.json');
  const output = await fs.open(temporary, 'w', 0o600);
  try {
    for (let part = 1; part <= parts; part++) {
      await output.appendFile(await fs.readFile(join(folder, `${part}.part`)));
    }
    await output.sync();
  } finally {
    await output.close();
  }
  await fs.rename(temporary, destination);
  await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
}

async function route(request, response) {
  response.setHeader('Vary', 'Origin');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const origin = request.headers.origin;
  if (origin) {
    if (!origins.has(origin)) throw new RequestError(403, '未允许此网页访问。');
    response.setHeader('Access-Control-Allow-Origin', origin);
  }
  if (request.method === 'OPTIONS') {
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    response.writeHead(204).end();
    return;
  }
  const authorization = Buffer.from(request.headers.authorization || '');
  if (authorization.length !== authorizedHeader.length || !timingSafeEqual(authorizedHeader, authorization)) {
    throw new RequestError(401, '访问密码不正确。');
  }

  const pathname = new URL(request.url, 'http://localhost').pathname;
  if (request.method === 'GET' && pathname === '/v1/status') {
    await fs.access(pending, constants.W_OK);
    await fs.access(completed, constants.W_OK);
    return json(response, 200, { service: 'ephone-backup', version: 1 });
  }

  if (request.method === 'GET' && pathname === '/v1/backups') {
    const backups = [];
    for (const entry of await fs.readdir(completed, { withFileTypes: true })) {
      const id = entry.name.slice(0, -5);
      if (!entry.isFile() || !entry.name.endsWith('.json') || !validId.test(id)) continue;
      const stat = await statIfPresent(join(completed, entry.name));
      if (stat) backups.push({ id, size: stat.size, createdAt: stat.mtimeMs });
    }
    return json(response, 200, backups.sort((left, right) => right.createdAt - left.createdAt));
  }

  const match = pathname.match(backupPath);
  if (!match) throw new RequestError(404, '没有找到备份或服务。');
  const [, id, action, part] = match;
  const destination = join(completed, `${id}.json`);
  if (request.method === 'GET' && !action) {
    const stat = await statIfPresent(destination);
    if (!stat) throw new RequestError(404, '没有找到备份。');
    response.writeHead(200, {
      'Content-Type': 'application/json', 'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename="ephone-${id}.json"`
    });
    await pipeline(createReadStream(destination), response);
    return;
  }

  if (request.method !== 'PUT' || !action) throw new RequestError(405, '此操作不受支持。');
  if (active.has(id) || active.size >= 4) throw new RequestError(503, '正在处理其他备份，请稍后重试。');
  active.add(id);
  try {
    const folder = join(pending, id);
    if (part) await uploadPart(request, folder, Number(part), destination);
    else await completeBackup(request, folder, destination);
    return json(response, 200, { ok: true });
  } finally {
    active.delete(id);
  }
}

const server = createServer({ requestTimeout: 180000 }, (request, response) => {
  route(request, response).catch(error => {
    if (!response.headersSent && !response.destroyed) {
      const status = error.status || (error.code === 'ENOSPC' ? 507 : 500);
      if (status === 500) console.error('备份服务处理失败：', error.code || error.name);
      json(response, status, { error: error.status ? error.message : '服务器无法完成操作。' });
      request.resume();
    } else if (!response.writableEnded) {
      response.destroy();
    }
  });
});

await sweepPending();
setInterval(() => sweepPending().catch(error => console.error('清理未完成备份失败：', error.code)), 3600000).unref();
server.listen(Number(process.env.EPHONE_BACKUP_PORT || 8788), process.env.EPHONE_BACKUP_HOST || '127.0.0.1', () => {
  console.log(`EPhone 备份服务已启动，端口 ${server.address().port}`);
});
