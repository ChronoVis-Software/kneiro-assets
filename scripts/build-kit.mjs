// License: see LICENSE-VIEWER.txt (proprietary; this build input derives from the KiraNeiro app code)
/**
 * build-kit.mjs: viewer/entry.ts を viewer/kit.js（ブラウザ用 IIFE・グローバル KN）にバンドルする。
 * KiraNeiro 本体（chronovis 内の相対 import）に依存するため、chronovis の中でしか実行できない（app/node_modules の rolldown を使う）。
 * 生成物 viewer/kit.js と viewer/kit.meta.json（生成元 commit）はコミットする。通常の作品追加では実行しない。
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP = resolve(ROOT, '../A_Projects/2026-003_KiraNeiro/app');
if (!existsSync(join(APP, 'package.json'))) {
  console.error('NG: build-kit.mjs はメンテナ専用です（KiraNeiro 本体のソースを同じ作業ツリーに置いた chronovis の中でだけ動きます）。生成済みの viewer/kit.js があれば、作品の追加・検査（build-index）はこのリポジトリ単体で動きます。');
  process.exit(2);
}
const { rolldown } = await import(pathToFileURL(createRequire(join(APP, 'package.json')).resolve('rolldown')).href);

const bundle = await rolldown({
  input: join(ROOT, 'viewer/entry.ts'),
  platform: 'browser',
  cwd: APP,
  logLevel: 'warn',
  transform: { define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"', __BUILD_DATE__: '"kit"' } },
});
const { output } = await bundle.generate({ format: 'iife', name: 'KN', minify: true, comments: false });
await bundle.close();
const chunks = output.filter((o) => o.type === 'chunk');
if (chunks.length !== 1) throw new Error('chunk が1つではない');
const packages = [...new Set(chunks[0].moduleIds.filter((m) => m.includes('node_modules')).map((m) => m.replace(/\\/g, '/').split('node_modules/').pop().split('/')[0]))].sort();
const sha = execFileSync('git', ['-C', APP, 'rev-parse', 'HEAD']).toString().trim();
// 生成元に未コミットの変更があるか（app/src/lib の図形・効果音。他の場所の変更は関係しない）
const dirty = execFileSync('git', ['-C', APP, 'status', '--porcelain', '--', 'src/lib/shapeGen', 'src/lib/soundGen', 'src/lib/lineGen', 'src/config']).toString().trim() !== '';
writeFileSync(join(ROOT, 'viewer/kit.js'), chunks[0].code);
writeFileSync(join(ROOT, 'viewer/kit.meta.json'), JSON.stringify({ source: 'A_Projects/2026-003_KiraNeiro/app', a_projects_head: sha, bundled_packages: packages, bytes: chunks[0].code.length, sha256: createHash('sha256').update(chunks[0].code).digest('hex'), source_dirty: dirty }, null, 2) + '\n');
console.log(`kit.js ${chunks[0].code.length} bytes, packages: ${packages.join(', ')}`);
