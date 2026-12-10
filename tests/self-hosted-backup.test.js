const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const test = require('node:test');

test('self-hosted backups publish only completed uploads and preserve previously saved files', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ephone-backup-test-'));
  const token = 'a'.repeat(64);
  const origin = 'https://ephone.example.com';
  const server = spawn(process.execPath, [join(__dirname, '../backup-server/server.mjs')], {
    env: { ...process.env, EPHONE_BACKUP_PORT: '0', EPHONE_BACKUP_HOST: '127.0.0.1', EPHONE_BACKUP_DIR: directory,
      EPHONE_BACKUP_ORIGINS: origin, EPHONE_BACKUP_TOKEN: token, EPHONE_BACKUP_MAX_BYTES: String(8 * 1024 ** 2) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const exited = once(server, 'exit');
  t.after(async () => {
    if (server.exitCode === null) server.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  const lines = createInterface({ input: server.stdout });
  const port = await Promise.race([
    once(lines, 'line').then(([line]) => Number(line.match(/(\d+)$/)?.[1])),
    exited.then(() => { throw new Error('备份服务未启动'); })
  ]);
  assert.ok(port > 0);
  const send = (path, method = 'GET', body, headers = {}) => fetch(`http://127.0.0.1:${port}/v1/${path}`, {
    method, body, headers: { Authorization: 'Bearer ' + token, Origin: origin, ...headers }
  });
  assert.equal((await send('status', 'OPTIONS', undefined, { Authorization: '' })).headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal((await send('status', 'GET', undefined, { Authorization: 'Bearer invalid' })).status, 401);
  assert.equal((await send('status', 'GET', undefined, { Origin: 'https://other.example.com' })).status, 403);
  assert.deepEqual(await (await send('status')).json(), { service: 'ephone-backup', version: 1 });

  const id = '1'.repeat(32);
  const content = Buffer.from(JSON.stringify({ version: 3, data: { chats: [{ text: '测试' + '你'.repeat(1600000) }] } }));
  const split = 4 * 1024 ** 2;
  const finish = JSON.stringify({ parts: 2, size: content.length });
  assert.equal((await send(`backups/${id}/parts/1`, 'PUT', content.subarray(0, split))).status, 200);
  assert.equal((await send(`backups/${id}/complete`, 'PUT', finish)).status, 409);
  assert.deepEqual(await (await send('backups')).json(), []);
  assert.equal((await send(`backups/${id}/parts/2`, 'PUT', content.subarray(split))).status, 200);
  assert.equal((await send(`backups/${id}/parts/2`, 'PUT', content.subarray(split))).status, 200);
  assert.equal((await send(`backups/${id}/complete`, 'PUT', finish)).status, 200);
  assert.equal((await send(`backups/${id}/complete`, 'PUT', finish)).status, 200);

  const interruptedId = '2'.repeat(32);
  assert.equal((await send(`backups/${interruptedId}/parts/1`, 'PUT', content.subarray(0, split))).status, 200);
  assert.equal((await send(`backups/${interruptedId}/parts/3`, 'PUT', Buffer.from('too many parts'))).status, 413);
  assert.equal((await send(`backups/${interruptedId}`)).status, 404);
  const backups = await (await send('backups')).json();
  assert.deepEqual(backups.map(backup => [backup.id, backup.size]), [[id, content.length]]);
  assert.deepEqual(Buffer.from(await (await send(`backups/${id}`)).arrayBuffer()), content);
});
