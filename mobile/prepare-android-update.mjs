import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';

const [channel, apkPath, outputDir] = process.argv.slice(2);
const packageIds = { '111': 'io.github.wq70.ephone', '2222': 'io.github.wq70.ephone.fullscreen' };
if (!Object.hasOwn(packageIds, channel) || !apkPath || !outputDir) {
  throw new Error('Usage: node prepare-android-update.mjs <111|2222> <verified-apk> <updates-directory>');
}

const mobile = import.meta.dirname;
const webDir = path.join(mobile, 'www');
const properties = await fs.readFile(path.join(mobile, 'android/gradle.properties'), 'utf8');
const versionName = /^ephoneAndroidVersionName=([A-Za-z0-9_.-]+)\r?$/m.exec(properties)?.[1];
const versionCode = Number(/^ephoneAndroidVersionCode=(\d+)\r?$/m.exec(properties)?.[1]);
const { revision } = JSON.parse(await fs.readFile(path.join(webDir, 'ephone-web-version.json'), 'utf8'));
if (!versionName || !Number.isInteger(versionCode) || versionCode < 1 || !Number.isInteger(revision) || revision < 1) {
  throw new Error('Build the web files and set valid Android versions before preparing an update');
}

const zip = new JSZip();
async function addFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const source = path.join(directory, entry.name);
    if (entry.isDirectory()) await addFiles(source);
    else if (entry.isFile()) zip.file(path.relative(webDir, source).split(path.sep).join('/'), await fs.readFile(source), {
      date: new Date(1980, 0, 1), createFolders: false,
    });
  }
}

await addFiles(webDir);
const outputs = await Promise.all([
  fs.readFile(apkPath),
  zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
]);
const apkSuffix = revision > 1 ? `-r${revision}` : '';
const apk = { file: `EPhone-${channel}-${versionName}${apkSuffix}.apk`, versionCode, versionName };
const web = { file: `EPhone-web-${versionCode}-${revision}.zip`, revision, apkVersionCode: versionCode };
await fs.mkdir(outputDir, { recursive: true });
for (const [index, metadata] of [apk, web].entries()) {
  const bytes = outputs[index];
  if (bytes.length > 64 * 1024 * 1024) throw new Error(`Update exceeds the app's download limit: ${metadata.file}`);
  metadata.sha256 = createHash('sha256').update(bytes).digest('hex');
  await fs.writeFile(path.join(outputDir, metadata.file), bytes);
}

await fs.writeFile(path.join(outputDir, 'latest.json'), JSON.stringify({
  schema: 1, channel, applicationId: packageIds[channel], apk, web,
}, null, 2) + '\n');
