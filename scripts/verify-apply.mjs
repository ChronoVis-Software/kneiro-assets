/**
 * verify-apply.mjs: 全作品の ops を、KiraNeiro 本体の CLI（kneiro apply --dry-run）で実際に通す（chronovis 内でだけ実行できる）。
 * build-index の検査は本体の正規化関数を通すが、op 直下のキー・値の全部までは見ない。apply 互換（不変条件）の最終確認はこちら。
 *   node scripts/verify-apply.mjs [path/to/kneiro.mjs]   既定: ../A_Projects/2026-003_KiraNeiro/cli/dist/kneiro.mjs
 * 一時ディレクトリに空の .kneiro（短い 3 秒）を作り、作品ごとに --dry-run する。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listWorks } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = resolve(process.argv[2] ?? join(ROOT, '../A_Projects/2026-003_KiraNeiro/cli/dist/kneiro.mjs'));
if (!existsSync(CLI)) {
  console.error(`NG: kneiro.mjs が見つかりません（${CLI}）。verify-apply.mjs はメンテナ専用で、chronovis の中の cli/dist/kneiro.mjs、または引数で渡したパスを使います。`);
  process.exit(2);
}
const { files, problems } = listWorks(ROOT);
if (problems.length || files.length === 0) {
  for (const p of problems) console.error('NG', p);
  console.error(`NG: 確認する作品がありません、または配置が不正です（${files.length} 件）`);
  process.exit(1);
}
const tmp = mkdtempSync(join(tmpdir(), 'kassets-apply-'));
let bad = 0;
try {
  const proj = join(tmp, 't.kneiro');
  execFileSync(process.execPath, [CLI, 'new', proj, '--size', '1080x1920', '--yes'], { stdio: 'pipe' });
  for (const f of files) {
    const item = JSON.parse(readFileSync(f.abs, 'utf8'));
    const ops = join(tmp, `${f.name}.json`);
    writeFileSync(ops, JSON.stringify(item.ops));
    const r = spawnSync(process.execPath, [CLI, 'apply', proj, '--ops', ops, '--dry-run'], { encoding: 'utf8' });
    let ok = false;
    try { ok = JSON.parse(r.stdout).ok === true; } catch { /* 下で NG */ }
    console.log(ok ? 'OK ' : 'NG ', f.path, ok ? '' : (r.stdout || r.stderr).slice(0, 200));
    if (!ok) bad++;
  }
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(`${files.length - bad}/${files.length} 件が apply できる`);
process.exit(bad ? 1 : 0);
