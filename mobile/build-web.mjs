import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { buildSync } from 'esbuild';
import embedUpdateAnnouncement from '../scripts/embed-update-announcement.js';

const mobile = import.meta.dirname;
const project = path.dirname(mobile);
const www = path.join(mobile, 'www');
const publicEntries = [
  'archive/330--main/index.html', 'css', 'icons', 'js', 'modules', 'manifest.json',
  'online-help-deploy.html', 'online-help-explain.html', 'online-help-guide.html',
  'tutorial.html', 'update-log.html', 'update-notification.css', 'update-notification.js',
];
const publicTypes = /\.(?:css|gif|html|ico|jpe?g|js|json|mp3|ogg|otf|png|svg|ttf|wasm|webp|woff2?)$/i;
const libraries = [
  ['crypto-js/4.1.1/crypto-js.min.js', 'crypto-js', 'crypto-js.js'],
  ['unpkg.com/dexie/dist/dexie.js', 'dexie', 'dist/dexie.js'],
  ['html2canvas/1.4.1/html2canvas.min.js', 'html2canvas', 'dist/html2canvas.min.js'],
  ['jszip/3.10.1/jszip.min.js', 'jszip', 'dist/jszip.min.js'],
  ['browser-image-compression@2.0.2/dist/browser-image-compression.js', 'browser-image-compression', 'dist/browser-image-compression.js'],
  ['tone/14.8.49/Tone.js', 'tone', 'build/Tone.js'],
  ['mammoth/1.6.0/mammoth.browser.min.js', 'mammoth', 'mammoth.browser.min.js'],
  ['pako/2.1.0/pako.min.js', 'pako', 'dist/pako.min.js'],
  ['chart.js@4.4.0/dist/chart.umd.min.js', 'chart.js', 'dist/chart.umd.js'],
  ['hls.js@latest', 'hls.js', 'dist/hls.min.js'],
];

function copyPublic(source, target) {
  const relative = path.relative(project, source).split(path.sep).join('/');
  if (relative === 'modules/wechat-connect.js' || relative === 'css/ui/wechat-connect.css') return;
  const entry = fs.lstatSync(source);
  if (entry.isSymbolicLink()) return;
  if (entry.isDirectory()) {
    for (const name of fs.readdirSync(source)) {
      if (!name.startsWith('.')) copyPublic(path.join(source, name), path.join(target, name));
    }
    return;
  }
  if (!entry.isFile() || !publicTypes.test(source)) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function bundleLibraries(html, output) {
  for (const [address, name, file] of libraries) {
    const packageDir = path.join(mobile, 'node_modules', name);
    const vendor = path.join(output, 'vendor', name);
    fs.mkdirSync(vendor, { recursive: true });
    fs.copyFileSync(path.join(packageDir, file), path.join(vendor, path.basename(file)));
    for (const license of fs.readdirSync(packageDir).filter(entry => /^(?:licen[cs]e|copying)(?:\.|$)/i.test(entry))) {
      fs.copyFileSync(path.join(packageDir, license), path.join(vendor, license));
    }
    const sourceTag = new RegExp('src="https://[^"]*' + address.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '"');
    if (!sourceTag.test(html)) throw new Error('Missing browser library in EPhone document: ' + name);
    html = html.replace(sourceTag, 'src="vendor/' + name + '/' + path.basename(file) + '"');
  }
  return html;
}

async function bundleLegacyFeature(html, output) {
  const commit = 'd2c88bfb483bf77f7fc76341dc360e32183b856e';
  const sha256 = 'e0e972b8156e933cb9fa5f2e4b4690b9b5edc8dfa8031b8f16a3e8bb79405284';
  const cache = path.join(mobile, '.cache', sha256 + '.js');
  const matches = bytes => createHash('sha256').update(bytes).digest('hex') === sha256;
  let data = fs.existsSync(cache) ? fs.readFileSync(cache) : null;
  if (!data || !matches(data)) {
    const url = 'https://raw.githubusercontent.com/phoebeboo/mewoooo/' + commit + '/pp.js';
    const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error('Unable to fetch the packaged EPhone feature script: HTTP ' + response.status);
    data = Buffer.from(await response.arrayBuffer());
    if (!matches(data)) throw new Error('EPhone feature script checksum mismatch');
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    fs.writeFileSync(cache, data);
  }
  const vendor = path.join(output, 'vendor');
  fs.writeFileSync(path.join(vendor, 'pp.js'), data);
  return html.replace('https://phoebeboo.github.io/mewoooo/pp.js', 'vendor/pp.js');
}

function bundleSilentAudio(html, output) {
  const rate = 8000;
  const bytes = Buffer.alloc(44 + rate, 128);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(rate, 40);
  fs.writeFileSync(path.join(output, 'vendor', 'silence.wav'), bytes);
  return html.replace(
    'https://phoebeboo.github.io/mewoooo/1-second-of-silence.mp3" type="audio/mpeg',
    'vendor/silence.wav" type="audio/wav',
  );
}

const stage = fs.mkdtempSync(path.join(mobile, '.www-'));
try {
  const output = path.join(stage, 'web');
  for (const entry of publicEntries) copyPublic(path.join(project, entry), path.join(output, entry));

  const generator = path.join(stage, 'scripts', 'build-script-bundles.js');
  fs.mkdirSync(path.dirname(generator));
  fs.copyFileSync(path.join(project, 'scripts', 'build-script-bundles.js'), generator);
  fs.cpSync(path.join(project, 'src', 'js-bundles'), path.join(stage, 'src', 'js-bundles'), { recursive: true });
  fs.renameSync(path.join(output, 'modules'), path.join(stage, 'modules'));
  execFileSync(process.execPath, [generator], { stdio: 'inherit' });
  fs.renameSync(path.join(stage, 'modules'), path.join(output, 'modules'));

  const fragments = JSON.parse(fs.readFileSync(path.join(project, 'html-fragments.json'), 'utf8'));
  let html = fragments.map(file => {
    const source = fs.readFileSync(path.join(project, 'src', 'html', file), 'utf8');
    return embedUpdateAnnouncement(project, file, source);
  }).join('\n');
  html = bundleLibraries(html, output)
    .replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/streamsaver@[^"]+"[^>]*><\/script>/, '')
    .replace('<title>EPhone</title>', '<title>EPhone</title>\n  <script src="mobile-runtime.js" defer></script>');
  html = await bundleLegacyFeature(html, output);
  html = bundleSilentAudio(html, output);
  buildSync({
    entryPoints: [path.join(mobile, 'runtime.mjs')],
    outfile: path.join(output, 'mobile-runtime.js'),
    bundle: true,
    format: 'iife',
    legalComments: 'linked',
  });
  fs.writeFileSync(path.join(output, 'index.html'), html);

  fs.copyFileSync(path.join(mobile, 'update.js'), path.join(output, 'force-update.js'));
  const revision = Number(process.env.EPHONE_WEB_REVISION ?? 4);
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('EPHONE_WEB_REVISION must be a positive integer');
  fs.writeFileSync(path.join(output, 'ephone-web-version.json'), JSON.stringify({ revision }) + '\n');

  const backup = path.join(stage, 'previous');
  if (fs.existsSync(www)) fs.renameSync(www, backup);
  try {
    fs.renameSync(output, www);
  } catch (error) {
    if (fs.existsSync(backup)) fs.renameSync(backup, www);
    throw error;
  }
  console.log('Built EPhone mobile assets in ' + www);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
