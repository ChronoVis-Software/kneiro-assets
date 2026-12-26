/**
 * build-index.mjs: common/<genre>/*.json を検査し、common/manifest.json と index.html（ビューア。作品は埋め込まない）を生成する。Node 標準のみ。
 *   node scripts/build-index.mjs           検査して生成物を書く
 *   node scripts/build-index.mjs --check   検査し、生成物がディスクと一致しなければ失敗（書かない）
 * 終了コード: 0=合格 / 1=検査不合格または生成物が古い。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkManifestSize, collect, loadKit, makeHtml, makeManifest, verifyKit } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const kitProblem = verifyKit(ROOT);
if (kitProblem) { console.error('NG', kitProblem); process.exit(1); }
const kit = loadKit(ROOT);
const kitMeta = JSON.parse(readFileSync(join(ROOT, 'viewer/kit.meta.json'), 'utf8'));
const { items, paths, problems } = collect(ROOT, kit);
if (problems.length) {
  for (const p of problems) console.error('NG', p);
  process.exit(1);
}
const outputs = {
  'common/manifest.json': JSON.stringify(makeManifest(items, paths, kitMeta), null, 1) + '\n',
  'index.html': makeHtml(ROOT, kitMeta),
};
const sizeProblems = checkManifestSize(outputs['common/manifest.json'], items.length);
if (sizeProblems.length) {
  for (const p of sizeProblems) console.error('NG common/manifest.json:', p);
  process.exit(1);
}
let stale = false;
if (!check) mkdirSync(join(ROOT, 'common'), { recursive: true });
for (const [name, text] of Object.entries(outputs)) {
  const path = join(ROOT, name);
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) { console.error(`STALE ${name}（node scripts/build-index.mjs で再生成）`); stale = true; }
  } else writeFileSync(path, text);
}
if (stale) process.exit(1);
console.log(`OK ${items.length} 作品${check ? '（生成物は最新）' : '（common/manifest.json・index.html を生成）'}`);
