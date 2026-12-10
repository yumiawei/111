const assert = require('node:assert/strict');
const test = require('node:test');

async function createExports(save) {
  const { createFileExports } = await import('../file-exports.mjs');
  const written = new Map();
  const shared = [];
  const filesystem = {
    async writeFile({ path, data, directory, recursive }) {
      assert.equal(directory, 'CACHE');
      assert.equal(recursive, true);
      written.set(path, [Buffer.from(data, 'base64')]);
    },
    async appendFile({ path, data }) {
      written.get(path).push(Buffer.from(data, 'base64'));
    },
    async deleteFile({ path }) {
      written.delete(path);
    },
    async getUri({ path }) {
      assert.ok(written.has(path));
      return { uri: 'file:///cache/' + path };
    },
  };
  const files = createFileExports({
    directory: 'CACHE',
    filesystem,
    share: { async share(options) { shared.push(options); } },
    save,
  });
  return { files, filesystem, written, shared };
}

test('系统分享使用完整文件，分块写入保留 ZIP 的二进制内容', async () => {
  const { files, written, shared } = await createExports();
  const bytes = Buffer.alloc(850_000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const writer = files.createWriteStream('聊天备份.zip').getWriter();
  await writer.write(bytes.subarray(0, 800_000));
  await writer.write(bytes.subarray(800_000));
  assert.equal(shared.length, 0);
  await writer.close();
  const [[filename, chunks]] = written;
  assert.ok(chunks.length > 3);
  assert.deepEqual(Buffer.concat(chunks), bytes);
  assert.ok(filename.endsWith('/聊天备份.zip'));
  assert.deepEqual(shared[0].files, ['file:///cache/' + filename]);
});

test('导出中断和写入失败时都不分享残缺备份', async () => {
  const { files, filesystem, written, shared } = await createExports();
  const writer = files.createWriteStream('聊天备份.json').getWriter();
  await writer.write(new TextEncoder().encode('{"聊天":'));
  await writer.abort();
  assert.equal(written.size, 0);

  filesystem.appendFile = async () => { throw new Error('storage full'); };
  await assert.rejects(files.saveBlob(new Blob(['hello']), '备份.json'), /storage full/);
  assert.equal(written.size, 0);
  assert.equal(shared.length, 0);
});

test('Android 只在写完全部字节后打开另存为，保存后清理缓存', async () => {
  const bytes = Buffer.alloc(450_000, 0xfe);
  const { files, written, shared } = await createExports(async ({ path, filename }) => {
    assert.equal(filename, '备份.json');
    assert.deepEqual(Buffer.concat(written.get(path)), bytes);
    return { saved: true };
  });
  await files.saveBlob(new Blob([bytes]), '备份.json');
  assert.equal(written.size, 0);
  assert.equal(shared.length, 0);
});

test('取消另存为和写入目标失败可以区分，都会清理缓存', async () => {
  const cancelled = await createExports(async () => ({ saved: false }));
  await assert.rejects(cancelled.files.saveBlob(new Blob(['{}']), '备份.json'), { name: 'AbortError' });
  assert.equal(cancelled.written.size, 0);

  const failed = await createExports(async () => { throw new Error('storage full'); });
  await assert.rejects(failed.files.saveBlob(new Blob(['{}']), '备份.json'), /storage full/);
  assert.equal(failed.written.size, 0);
});
