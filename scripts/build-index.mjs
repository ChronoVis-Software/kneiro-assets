/**
 * build-index.mjs: common/<genre>/*.json を検査し、common/manifest.json（manifest-ids.txt の id だけの旧一覧）・index/（全件の目録）・
 * index.html（ビューア。作品は埋め込まない）を生成する。Node 標準のみ。
 *   node scripts/build-index.mjs           検査して生成物を書く
 *   node scripts/build-index.mjs --check   検査し、生成物がディスクと一致しなければ失敗（書かない）
 * 終了コード: 0=合格 / 1=検査不合格または生成物が古い。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_WARN_BYTES, checkManifestSize, collect, listIndexFiles, loadKit, makeHtml, makeIndex, makeManifest, readFixedIds, verifyKit } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const kitProblem = verifyKit(ROOT);
if (kitProblem) { console.error('NG', kitProblem); process.exit(1); }
const kit = loadKit(ROOT);
const kitMeta = JSON.parse(readFileSync(join(ROOT, 'viewer/kit.meta.json'), 'utf8'));
const { items, paths, problems } = collect(ROOT, kit);
const stop = (list, prefix = 'NG') => {
  if (!list.length) return;
  for (const p of list) console.error(prefix, p);
  process.exit(1);
};
stop(problems);
const fixed = readFixedIds(ROOT, new Set(items.map((i) => i.id)));
stop(fixed.problems);
const listed = items.filter((i) => fixed.ids.has(i.id));
const index = makeIndex(items, paths, kitMeta);
stop(index.problems);
const present = listIndexFiles(ROOT);
stop(present.problems);
const outputs = {
  'common/manifest.json': JSON.stringify(makeManifest(listed, paths, kitMeta), null, 1) + '\n',
  ...index.files,
  'index.html': makeHtml(ROOT, kitMeta),
};
const manifestText = outputs['common/manifest.json'];
stop(checkManifestSize(manifestText, listed.length), 'NG common/manifest.json:');
const extra = present.files.filter((name) => !Object.hasOwn(outputs, name));
let stale = false;
for (const [name, text] of Object.entries(outputs)) {
  const path = join(ROOT, name);
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) { console.error(`STALE ${name}（node scripts/build-index.mjs で再生成）`); stale = true; }
  } else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}
for (const name of extra) {
  if (check) { console.error(`STALE ${name}（不要なファイル。node scripts/build-index.mjs で再生成）`); stale = true; }
  else unlinkSync(join(ROOT, name));
}
if (stale) process.exit(1);
const bytes = Buffer.byteLength(manifestText, 'utf8');
if (bytes > MANIFEST_WARN_BYTES) console.error(`WARN common/manifest.json が ${bytes} バイト（上限 1MB の手前）`);
console.log(`OK ${items.length} 作品${check ? '（生成物は最新）' : '（common/manifest.json・index/・index.html を生成）'}。旧一覧 ${listed.length} 件・${bytes} バイト、旧一覧に載らない作品 ${items.length - listed.length} 件`);
