// list-words-to-check.mjs のテスト。仮の git リポジトリを作り、origin/main は update-ref で向ける。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS } from '../lib.mjs';
import { parseArgs, run } from '../list-words-to-check.mjs';

const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const all = (f) => Object.fromEntries(LANGS.map((l) => [l, f(l)]));
/** 語は「名前-欄-言語」。同じ欄の語を作品どうしで共有するときは tag を指定する */
const work = (name, { tag = `${name}-tag`, keyword } = {}) => JSON.stringify({
  title: all((l) => `${name}-${l}`),
  tags: all((l) => [`${tag}-${l}`]),
  ...(keyword ? { keywords: all((l) => [`${keyword}-${l}`]) } : {}),
});

function git(root, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const put = (root, path, body) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), body);
};
const commit = (root, message) => { git(root, 'add', '-A'); git(root, 'commit', '-qm', message); };
const publish = (root) => git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

/** files を commit して origin/main に向けた仮のリポジトリ */
function repo(t, files = { 'common/prop/ball.json': work('ball') }) {
  const root = mkdtempSync(join(tmpdir(), 'kassets-words-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'common/manifest.json', '{}');
  for (const [path, body] of Object.entries(files)) put(root, path, body);
  commit(root, 'base');
  publish(root);
  return root;
}
const list = (root, ...argv) => run(argv, { root, cwd: root });
const idsOf = (root) => [...new Set(list(root, '--by-work').lines.map((l) => l.split('\t')[0]))];

test('引数の誤りは拒否する', () => {
  for (const argv of [['x'], ['--known'], ['--known', '--by-work'], ['--by-work', '--by-work'], ['--by-work', '--lang', 'ar'], ['--lang', 'fr'], ['--lang', 'ja'], ['--lang', 'ar', '--lang', 'de']]) assert.throws(() => parseArgs(argv), JSON.stringify(argv));
  assert.deepEqual(parseArgs(['--lang', 'ar,de', '--known', 'a', '--known', 'b']), { known: ['a', 'b'], byWork: false, langs: ['ar', 'de'] });
});

test('変更・未追跡の作品の全部の語を出し、変更なし・削除・manifest は出さない', (t) => {
  const root = repo(t, { 'common/prop/ball.json': work('ball'), 'common/prop/same.json': work('same'), 'common/prop/gone.json': work('gone') });
  assert.deepEqual(list(root).lines, []);
  assert.match(list(root).info.join('\n'), /対象の作品: 0件/);
  put(root, 'common/prop/ball.json', work('ball', { keyword: 'round' }));
  put(root, 'common/effect/new.json', work('new'));
  put(root, 'common/manifest.json', '{"x":1}');
  rmSync(join(root, 'common/prop/gone.json'));
  const { lines, info } = list(root, '--lang', 'de,ar');
  // 言語の順、次に語の順。変えていない題名・タグも出る
  assert.deepEqual(lines, ['ar\tball-ar', 'ar\tball-tag-ar', 'ar\tnew-ar', 'ar\tnew-tag-ar', 'ar\tround-ar', 'de\tball-de', 'de\tball-tag-de', 'de\tnew-de', 'de\tnew-tag-de', 'de\tround-de']);
  assert.match(info.join('\n'), /対象の作品: 2件 \(ball, new\)/);
  assert.match(info.join('\n'), /含めていない言語: ja,en,es,ko,pt-BR,zh-TW/);
  const defaults = list(root).lines;
  assert.equal(defaults.length, 30);
  assert.ok(!defaults.some((l) => /^(ja|en)\t/.test(l)));
  assert.equal(list(root, '--by-work').lines.length, 40);
});

test('共通の語は重複せず出す', (t) => {
  const root = repo(t);
  put(root, 'common/prop/a.json', work('a', { tag: 'shared' }));
  put(root, 'common/prop/b.json', work('b', { tag: 'shared' }));
  assert.equal(list(root).lines.filter((l) => l === 'ar\tshared-ar').length, 1);
});

test('main だけの commit は、HEAD が別の枝でも対象にする', (t) => {
  const root = repo(t, { 'common/prop/ball.json': work('ball'), 'common/prop/edit.json': work('edit'), 'common/prop/drop.json': work('drop') });
  git(root, 'branch', 'side');
  put(root, 'common/prop/added.json', work('added'));
  put(root, 'common/prop/edit.json', work('edited'));
  rmSync(join(root, 'common/prop/drop.json'));
  commit(root, 'on main');
  git(root, 'checkout', '-q', 'side');
  assert.deepEqual(idsOf(root), ['added', 'drop', 'edit']);
  const rows = list(root, '--by-work').lines.map((l) => l.split('\t'));
  const source = (id, word) => rows.find((r) => r[0] === id && r[2] === word)?.[4];
  assert.equal(source('added', 'added-ar'), 'main'); // 作業ツリーに無く main にある
  assert.equal(source('edit', 'edited-ar'), 'main');
  assert.equal(source('edit', 'edit-ar'), '作業ツリー');
  assert.equal(source('drop', 'drop-ar'), '作業ツリー'); // main で削除し、作業ツリーに残る
  git(root, 'checkout', '-q', 'main');
  assert.equal(list(root, '--by-work').lines.find((l) => l.startsWith('added\tar\tadded-ar')), 'added\tar\tadded-ar\t新規\t両方');
});

test('main に commit した作品は、作業ツリーで消しても対象にする', (t) => {
  const root = repo(t);
  put(root, 'common/prop/kept.json', work('kept'));
  commit(root, 'on main');
  rmSync(join(root, 'common/prop/kept.json'));
  assert.deepEqual(idsOf(root), ['kept']);
});

test('main が無いときは明記する', (t) => {
  const root = repo(t);
  git(root, 'branch', '-m', 'main', 'side');
  assert.match(list(root).info.join('\n'), /main ブランチがない/);
});

test('--known の組は既定の出力から除き、--by-work では判定を付けて全部出す', (t) => {
  const root = repo(t);
  put(root, 'common/prop/a.json', work('a', { tag: 'shared' }));
  put(root, 'common/prop/b.json', work('b', { tag: 'shared' }));
  put(root, 'five.tsv', '\uFEFF言語\t語\t指すもの\t政治\t判定\r\nar\tshared-ar\tx\tなし\t直さない\r\nar\ta-ar\tx\tなし\t\r\n');
  put(root, 'four.tsv', '\uFEFFde\tshared-de\tx\tなし\nde\ta-de\tx\tなし');
  const argv = ['--known', 'five.tsv', '--known', 'four.tsv'];
  const { lines, info } = list(root, ...argv);
  for (const gone of ['ar\tshared-ar', 'ar\ta-ar', 'de\tshared-de', 'de\ta-de']) assert.ok(!lines.includes(gone), gone);
  assert.ok(lines.includes('ar\tb-ar'));
  assert.match(info.join('\n'), /除いた件数: 4/);
  assert.ok(!info.some((l) => l.startsWith('警告')));
  const byWork = list(root, '--by-work', ...argv).lines;
  for (const row of ['a\tar\tshared-ar\t直さない\t作業ツリー', 'b\tar\tshared-ar\t直さない\t作業ツリー', 'a\tar\ta-ar\t表にある\t作業ツリー', 'a\tde\ta-de\t表にある\t作業ツリー', 'b\tar\tb-ar\t新規\t作業ツリー']) assert.ok(byWork.includes(row), row);
});

test('回答も判定も無い行は確認済みにしない（2列の表）', (t) => {
  const root = repo(t);
  put(root, 'common/prop/a.json', work('a'));
  put(root, 'two-col.tsv', 'ar\ta-ar\r\nar\ta-tag-ar\t \r\nde\ta-de\tx\r\nes\ta-es\t\t\t削除\r\n');
  const { lines, info } = list(root, '--known', 'two-col.tsv');
  assert.ok(lines.includes('ar\ta-ar') && lines.includes('ar\ta-tag-ar'));
  assert.ok(!lines.includes('de\ta-de'));
  assert.ok(!lines.includes('es\ta-es')); // 判定だけの行は確認済み
  assert.match(info.join('\n'), /確認済みにしていません: 2行/);
});

test('main 側で改名した作品は、元の名前の作業ツリーの内容も対象にする', (t) => {
  const root = repo(t);
  git(root, 'branch', 'side');
  git(root, 'mv', 'common/prop/ball.json', 'common/prop/ball2.json');
  commit(root, 'rename');
  git(root, 'checkout', '-q', 'side');
  assert.deepEqual(idsOf(root), ['ball', 'ball2']);
});

test('.gitignore の対象の未追跡ファイルは読まない', (t) => {
  const root = repo(t);
  put(root, '.gitignore', '*.bak\n');
  put(root, 'common/prop/ball.bak', 'x');
  assert.deepEqual(list(root).lines, []);
});

test('直す判定の語が残っていれば、作品 id を付けて警告する', (t) => {
  const root = repo(t);
  put(root, 'common/prop/a.json', work('a', { tag: 'shared' }));
  put(root, 'common/prop/b.json', work('b', { tag: 'shared' }));
  put(root, 'one.tsv', 'ar\tshared-ar\tx\tなし\t直さない\nja\ta-ja\tx\tなし\t置き換え: y\n');
  put(root, 'two.tsv', 'ar\tshared-ar\tx\tなし\t削除\n');
  for (const extra of [[], ['--by-work'], ['--lang', 'de']]) {
    const { info } = list(root, '--known', 'one.tsv', '--known', 'two.tsv', ...extra);
    assert.deepEqual(info.filter((l) => l.startsWith('警告')), [
      '警告: 直す判定の語が残っています: ja a-ja [置き換え: y] (a)',
      '警告: 直す判定の語が残っています: ar shared-ar [直さない / 削除] (a, b)',
    ], JSON.stringify(extra));
  }
});

test('対象を取れないときは失敗する', (t) => {
  const bad = {
    broken: '{', noTitle: JSON.stringify({ ...JSON.parse(work('x')), title: { ja: 'x' } }),
    noTag: JSON.stringify({ ...JSON.parse(work('x')), tags: undefined }),
    partKeywords: JSON.stringify({ ...JSON.parse(work('x')), keywords: { ja: ['x'] } }),
    tab: work('x\ty'),
  };
  for (const [name, body] of Object.entries(bad)) {
    const root = repo(t);
    put(root, 'common/prop/x.json', body);
    assert.throws(() => list(root), /x\.json/, name);
  }
  for (const path of ['common/other/x.json', 'common/x.json', 'common/prop/x.txt']) {
    const root = repo(t);
    put(root, path, work('x'));
    assert.throws(() => list(root), /想定外/, path);
  }
  const root = repo(t);
  put(root, 'empty.tsv', '言語\t語\n');
  assert.throws(() => list(root, '--known', 'empty.tsv'), /言語の行がありません/);
  assert.throws(() => list(root, '--known', 'none.tsv'), /読めません/);
  assert.throws(() => list(join(root, 'common')), /最上位ではありません/);
  git(root, 'update-ref', '-d', 'refs/remotes/origin/main');
  assert.throws(() => list(root), /origin\/main がありません/);
});

test('直接起動は cwd に依存せず、失敗は終了コード 1', (t) => {
  const root = repo(t);
  mkdirSync(join(root, 'scripts'));
  for (const f of ['lib.mjs', 'list-words-to-check.mjs']) copyFileSync(join(SCRIPTS, f), join(root, 'scripts', f));
  put(root, 'common/prop/new.json', work('new'));
  const start = (...argv) => spawnSync(process.execPath, [join(root, 'scripts/list-words-to-check.mjs'), ...argv], { cwd: tmpdir(), encoding: 'utf8' });
  const ok = start('--lang', 'ar');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, 'ar\tnew-ar\nar\tnew-tag-ar\n');
  assert.match(ok.stderr, /対象の作品: 1件 \(new\)/);
  const ng = start('--unknown');
  assert.equal(ng.status, 1);
  assert.equal(ng.stdout, '');
  assert.match(ng.stderr, /^失敗: /);
});
