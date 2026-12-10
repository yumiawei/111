const CHUNK_SIZE = 384 * 1024;

function encode(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function createFileExports({ directory, filesystem, share, save }) {
  function createWriteStream(filename) {
    const title = String(filename).trim().replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '');
    if (!title) throw new Error('导出文件名为空');
    const folder = 'ephone-exports/' + crypto.randomUUID();
    const path = folder + '/' + title;
    const target = { path, directory };
    const buffer = new Uint8Array(CHUNK_SIZE);
    let buffered = 0;

    async function discard() {
      await filesystem.deleteFile(target).catch(() => {});
      if (filesystem.rmdir) {
        await filesystem.rmdir({ path: folder, directory }).catch(() => {});
      }
    }

    async function flush() {
      if (!buffered) return;
      await filesystem.appendFile({ ...target, data: encode(buffer.subarray(0, buffered)) });
      buffered = 0;
    }

    return new WritableStream({
      async start() {
        try {
          await filesystem.writeFile({ ...target, data: '', recursive: true });
        } catch (error) {
          await discard();
          throw error;
        }
      },
      async write(chunk) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        try {
          for (let offset = 0; offset < bytes.length;) {
            const end = Math.min(bytes.length, offset + CHUNK_SIZE - buffered);
            buffer.set(bytes.subarray(offset, end), buffered);
            buffered += end - offset;
            offset = end;
            if (buffered === CHUNK_SIZE) await flush();
          }
        } catch (error) {
          await discard();
          throw error;
        }
      },
      async close() {
        try {
          await flush();
          if (save) {
            const { saved } = await save({ path, filename: title });
            if (!saved) throw new DOMException('已取消保存备份', 'AbortError');
          } else {
            const { uri } = await filesystem.getUri(target);
            await share.share({ title, files: [uri], dialogTitle: '保存或分享 EPhone 文件' });
          }
        } catch (error) {
          if (!save) await discard();
          throw error;
        } finally {
          if (save) await discard();
        }
      },
      abort: discard,
    });
  }

  function saveBlob(blob, filename) {
    return blob.stream().pipeTo(createWriteStream(filename));
  }

  return { createWriteStream, saveBlob };
}
