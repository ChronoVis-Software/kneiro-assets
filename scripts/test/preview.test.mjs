// preview.mjs のテスト。並べ方・拡大の判定・入力の拒否は CLI なしで確かめる。
// 画像の出力は KNEIRO_PREVIEW_CLI（kneiro.mjs のあるフォルダ。@napi-rs/canvas 入り）を指定したときだけ実行する。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverPlan, insideRepo, loadInputs, parseArgs, planSheets, toInput } from '../preview.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const env = (...ops) => ({ version: 1, ops });
const shapeOp = { op: 'add_shape', shape_id: 'star', start_time_ms: 62000, end_time_ms: 70000, color: '#ffd43b', ref: 'x' };
const inputs = (n, op = 'add_shape') => Array.from({ length: n }, (_, i) => ({ id: `${op}-${i}`, op: { ...shapeOp, op }, cover: false }));
const withTmp = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'kassets-pv-test-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const put = (dir, name, json) => {
  writeFileSync(join(dir, name), JSON.stringify(json));
  return join(dir, name);
};

test('引数: --out と --cli は必須。未知・重複・値なしは拒否', () => {
  assert.deepEqual(parseArgs(['a.json', '--out', 'o', 'b.json', '--cli', 'c', '--cover', 'a, b']), { files: ['a.json', 'b.json'], out: 'o', cli: 'c', cover: ['a', 'b'] });
  for (const bad of [['--cli', 'c'], ['--out', 'o'], ['--out', 'o', '--cli', 'c', '--zzz', '1'], ['--out', 'o', '--out', 'p', '--cli', 'c'], ['--out', '--cli', 'c'], ['--cli', 'c', '--out'], ['-x', '--out', 'o', '--cli', 'c']]) assert.throws(() => parseArgs(bad), undefined, bad.join(' '));
});

test('入力: 図形・線の add_* ちょうど1個だけ。作品 JSON は fit と題名を読む', () => {
  for (const op of ['add_shape', 'add_shape_composite', 'add_line', 'add_line_composite']) assert.equal(toInput('a', env({ op })).op.op, op);
  for (const bad of [env(), env(shapeOp, shapeOp), env({ op: 'add_sound' }), env({ op: 'add_text_block' }), env(shapeOp, { op: 'add_text_block' }), { ops: [shapeOp] }, {}]) assert.throws(() => toInput('a', bad), /a:/, JSON.stringify(bad));
  const item = { schema: 'kneiro-asset/1', fit: 'cover', title: { ja: '題' }, ops: env(shapeOp) };
  assert.deepEqual([toInput('a', item).cover, toInput('a', item).title], [true, '題']);
  assert.equal(toInput('a', env(shapeOp)).cover, false);
});

test('入力の読み込み: list.json は除く。--meta の題名と --cover。同じ id・未知の cover id はエラー', () => withTmp((dir) => {
  const a = put(dir, 'a.json', env(shapeOp));
  const list = put(dir, 'list.json', [{ id: 'a' }]);
  const meta = mkdtempSync(join(dir, 'meta-'));
  put(meta, 'a.json', { title: { ja: 'えー' } });
  assert.deepEqual(loadInputs([a, list], { meta, cover: ['a'] }).map((i) => [i.id, i.title, i.cover]), [['a', 'えー', true]]);
  assert.throws(() => loadInputs([a, a]), /同じ id/);
  assert.throws(() => loadInputs([a], { cover: ['b'] }), /--cover/);
  assert.throws(() => loadInputs([list]), /入力がありません/);
}));

test('並べ方: 列数は件数と4の小さいほう。1シート12件まで', () => {
  for (const [n, cols] of [[1, 1], [2, 2], [4, 4], [5, 4], [12, 4]]) {
    const sheets = planSheets(inputs(n));
    assert.deepEqual([sheets.length, sheets[0].cols], [1, cols], String(n));
  }
  const sheets = planSheets(inputs(13));
  assert.deepEqual(sheets.map((s) => [s.items.length, s.cols]), [[12, 4], [1, 1]]);
});

test('並べ方: 線の合成は1シート10件まで。ほかの図形は数えない', () => {
  assert.deepEqual(planSheets(inputs(11, 'add_line_composite')).map((s) => s.items.length), [10, 1]);
  assert.deepEqual(planSheets(inputs(10, 'add_line_composite')).map((s) => s.items.length), [10]);
  assert.deepEqual(planSheets([...inputs(10, 'add_line_composite'), ...inputs(2)]).map((s) => s.items.length), [12]);
});

test('並べ方: 時刻は重ならないようにずらし、ref は外し、各時間の中ほどを撮る', () => {
  const [sheet] = planSheets(inputs(3));
  assert.deepEqual(sheet.ops.map((o) => [o.start_time_ms, o.end_time_ms, 'ref' in o, o.color]), [[0, 1000, false, '#ffd43b'], [1000, 2000, false, '#ffd43b'], [2000, 3000, false, '#ffd43b']]);
  assert.deepEqual(sheet.atMs, [500, 1500, 2500]);
});

test('拡大: 正方形の枠だけを画面の高さの約1.03倍にして中央へ。正方形でないものは全件を返す', () => {
  const items = [{ id: 'sq', cover: true }, { id: 'no', cover: false }, { id: 'near', cover: true }, { id: 'wide', cover: true }, { id: 'tall', cover: true }];
  const frame = (id, width, height) => ({ id, width, height });
  const plan = coverPlan(items, [frame('1', 1080, 1080), frame('2', 1080, 500), frame('3', 1000, 999), frame('4', 1080, 1078), frame('5', 500, 900)]);
  assert.deepEqual(plan.op, { op: 'set_transform', ids: ['1', '3'], x: -450, y: -30, width: 1980, height: 1980 });
  assert.deepEqual(plan.rejected, ['wide', 'tall']);
  assert.equal(coverPlan([{ id: 'a', cover: false }], [frame('1', 10, 10)]).op, null);
});

test('出力先は git の管理外だけ（親のリポジトリの中も拒否）', () => withTmp((dir) => {
  mkdirSync(join(dir, 'repo/.git'), { recursive: true });
  for (const p of [ROOT, join(ROOT, 'out'), join(ROOT, 'common/prop'), join(dir, 'repo'), join(dir, 'repo/a/b')]) assert.equal(insideRepo(p), true, p);
  for (const p of [dir, join(dir, 'repo-out'), tmpdir()]) assert.equal(insideRepo(p), false, p);
}));

/** CLI の代わり。呼ばれた引数と ops を log に残し、本物と同じ形の JSON を返す。mode で失敗や非正方形の枠を作る */
const fakeCli = (dir, mode = '') => {
  const log = join(dir, 'calls.jsonl');
  const common = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const at = (f) => argv[argv.indexOf(f) + 1];
const log = (x) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(x) + '\\n');
const say = (x, code = 0) => { process.stdout.write(JSON.stringify(x)); process.exit(code); };
const mode = ${JSON.stringify(mode)};
`;
  writeFileSync(join(dir, 'kneiro.mjs'), common + `
const calls = () => readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').map(JSON.parse);
if (argv[0] === 'new') { log({ cmd: 'new', proj: argv[1] }); say({ ok: true, data: {} }); }
if (argv[0] === 'apply') {
  const ops = JSON.parse(readFileSync(at('--ops'), 'utf8')).ops;
  log({ cmd: 'apply', proj: argv[1], ops });
  if (mode === 'apply-ng') say({ ok: false }, 0);
  if (mode === 'cover-ng' && ops[0].op === 'set_transform') say({ ok: false, error: { reason: 'value_invalid', op_index: 0 } }, 1);
  const bad = ops.findIndex((o) => o.bad); // 本物と同じ 0 始まりの添字
  if (bad >= 0) say({ ok: false, error: { reason: 'value_invalid', field: 'parts.1', ...(ops[bad].bad === 'none' ? {} : { op_index: ({ zero: 0, over: ops.length })[ops[bad].bad] ?? bad }) } }, 1);
  const n = ops.filter((o) => o.op.startsWith('add_')).length - (mode === 'short-ids' ? 1 : 0);
  say({ ok: true, data: { new_ids: Array.from({ length: n }, (_, i) => 'id' + i), diff: { entries: [{ warnings: mode === 'warn' ? ['fake-warning'] : [] }] } } });
}
if (mode === 'get-ng') say({ ok: false, error: { reason: 'internal' } }, 1);
const added = calls().filter((c) => c.cmd === 'apply' && c.proj === argv[2]).pop().ops.filter((o) => o.op.startsWith('add_'));
// 並びを逆にして返す（id で対応させていることを確かめる）
say({ ok: true, data: { objects: added.map((o, i) => ({ id: 'id' + i, geometry: { width: 100, height: o.wide ? 50 : 100 } })).reverse() } });
`);
  writeFileSync(join(dir, 'kneiro-render.mjs'), common + `
log({ cmd: 'render', proj: argv[1], atMs: at('--at-ms'), cols: at('--cols') });
// 本物の失敗は標準出力が空で、標準エラーに1行
if (mode === 'render-ng' || (mode === 'render-ng-2nd' && argv[1].endsWith('sheet1.kneiro'))) { process.stderr.write('kneiro-render: failed (reason: internal)\\n'); process.exit(1); }
writeFileSync(at('-o'), 'png');
say({ ok: true, data: {} });
`);
  return () => readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
};
const preview = (args) => spawnSync(process.execPath, [join(ROOT, 'scripts/preview.mjs'), ...args], { encoding: 'utf8' });

test('CLI への指示: 背景色を敷き、拡大の対象を id で対応させ、シートごとに別のプロジェクトを撮る', () => withTmp((dir) => {
  const calls = fakeCli(dir, 'warn');
  const files = Array.from({ length: 13 }, (_, i) => put(dir, `s${String(i).padStart(2, '0')}.json`, env(i === 10 ? { ...shapeOp, wide: true } : shapeOp)));
  const meta = mkdtempSync(join(dir, 'meta-'));
  files.forEach((_, i) => put(meta, `s${String(i).padStart(2, '0')}.json`, { title: { ja: `題${i}` } }));
  const out = join(dir, 'out');
  mkdirSync(out);
  for (const f of ['sheet-07.png', 'index.tsv', 'keep.png']) writeFileSync(join(out, f), 'old');
  const r = preview([...files, '--out', out, '--cli', dir, '--meta', meta, '--cover', 's01']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /fake-warning/);
  assert.deepEqual(readdirSync(out).sort(), ['index.tsv', 'keep.png', 'sheet-01.png', 'sheet-02.png']);
  const rows = readFileSync(join(out, 'index.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
  assert.deepEqual([rows[1], rows[13]], [['1', 'sheet-01.png', 's00', '題0'], ['13', 'sheet-02.png', 's12', '題12']]);
  const all = calls();
  const applies = all.filter((c) => c.cmd === 'apply');
  assert.deepEqual(applies[0].ops[0], { op: 'set_canvas_background', color: '#808080' });
  assert.deepEqual(applies[1].ops.map((o) => [o.op, o.ids, o.width]), [['set_transform', ['id1'], 1980]]);
  assert.equal(applies.length, 3);
  const renders = all.filter((c) => c.cmd === 'render');
  assert.deepEqual(renders.map((c) => [c.cols, c.atMs.split(',').length]), [['4', 12], ['1', 1]]);
  assert.deepEqual(renders.map((c) => c.proj), [applies[0].proj, applies[2].proj]);
  assert.notEqual(renders[0].proj, renders[1].proj);
  assert.equal(renders[0].atMs, '500,1500,2500,3500,4500,5500,6500,7500,8500,9500,10500,11500');
}));

test('CLI の失敗・件数の不一致・非正方形の拡大は非0で終わり、対応表を残さない', () => {
  for (const [mode, op, pattern] of [['apply-ng', shapeOp, /CLI が失敗/], ['render-ng', shapeOp, /CLI が失敗/], ['short-ids', shapeOp, /件数が合いません/], ['', { ...shapeOp, wide: true }, /正方形でない.*a/]]) {
    withTmp((dir) => {
      fakeCli(dir, mode);
      const out = join(dir, 'out');
      const r = preview([put(dir, 'a.json', env(op)), '--out', out, '--cli', dir, '--cover', 'a']);
      assert.equal(r.status, 1, mode);
      assert.match(r.stderr, pattern);
      assert.ok(!existsSync(join(out, 'index.tsv')), mode);
    });
  }
});

/** 15件（2シート目は s12〜s14）を下見し、marks の番号の op に印を足して、失敗の出力を返す */
const failRun = (dir, mode, marks = {}, cover) => {
  fakeCli(dir, mode);
  const files = Array.from({ length: 15 }, (_, i) => put(dir, `s${String(i).padStart(2, '0')}.json`, env({ ...shapeOp, ...marks[i] })));
  const r = preview([...files, '--out', join(dir, 'out'), '--cli', dir, ...(cover ? ['--cover', cover] : [])]);
  assert.equal(r.status, 1, r.stderr);
  return r.stderr;
};

test('CLI の失敗: 追加の apply が指した添字の作品の id を先頭に出し、CLI の本文も残す', () => withTmp((dir) => {
  const err = failRun(dir, '', { 13: { bad: true } });
  assert.match(err, /^NG 作品 s13: CLI が失敗しました（kneiro\.mjs apply）/);
  assert.match(err, /"field":"parts\.1".*"op_index":2/);
  assert.doesNotMatch(err, /s12|s14|の作品:/);
}));

test('CLI の失敗: 作品を特定できないときは、そのシートの作品の id だけを並べる', () => {
  const cases = [
    ['添字0', '', { 13: { bad: 'zero' } }],
    ['添字なし', '', { 13: { bad: 'none' } }],
    ['添字が範囲外', '', { 13: { bad: 'over' } }],
    ['get objects', 'get-ng', {}, 's13'],
    ['拡大の apply', 'cover-ng', {}, 's13'],
    ['render', 'render-ng-2nd', {}],
  ];
  for (const [label, mode, marks, cover] of cases) {
    withTmp((dir) => {
      const err = failRun(dir, mode, marks, cover);
      assert.match(err, /^NG CLI が失敗しました/, label);
      assert.match(err, /sheet-02 の作品: s12, s13, s14\n/, label);
      assert.doesNotMatch(err, /s00|作品 s\d+:/, label);
      if (mode === 'render-ng-2nd') assert.match(err, /reason: internal\) sheet-02 の作品/); // 一覧は CLI の本文と同じ行
    });
  }
});

test('--meta はフォルダが要り、候補の題名が無ければエラー', () => withTmp((dir) => {
  const a = put(dir, 'a.json', env(shapeOp));
  const meta = mkdtempSync(join(dir, 'meta-'));
  assert.throws(() => loadInputs([a], { meta: join(dir, 'nope') }), /--meta のフォルダ/);
  assert.throws(() => loadInputs([a], { meta: a }), /--meta のフォルダ/);
  assert.throws(() => loadInputs([a], { meta }), /title\.ja/);
}));

test('CLI: リポジトリ内の --out と、CLI が無いフォルダは非0で終わり何も書かない', () => withTmp((dir) => {
  const a = put(dir, 'a.json', env(shapeOp));
  const go = (out, cli) => spawnSync(process.execPath, [join(ROOT, 'scripts/preview.mjs'), a, '--out', out, '--cli', cli], { encoding: 'utf8' });
  const inRepo = go(join(ROOT, 'pv-should-not-exist'), dir);
  assert.equal(inRepo.status, 1);
  assert.match(inRepo.stderr, /git の管理外/);
  assert.ok(!existsSync(join(ROOT, 'pv-should-not-exist')));
  const noCli = go(join(dir, 'out'), dir);
  assert.equal(noCli.status, 1);
  assert.match(noCli.stderr, /kneiro\.mjs がありません/);
  assert.ok(!existsSync(join(dir, 'out')));
}));

const CLI = process.env.KNEIRO_PREVIEW_CLI;
const skip = CLI ? false : 'KNEIRO_PREVIEW_CLI が未指定';

test('画像出力: 図形・線・拡大する背景を一覧画像と対応表にする', { skip, timeout: 120_000 }, () => withTmp((dir) => {
  const star = put(dir, 'star.json', env(shapeOp));
  const bg = join(ROOT, 'common/backdrop/night-village-backdrop.json');
  const line = put(dir, 'line.json', JSON.parse(readFileSync(join(ROOT, 'scripts/test/fixtures/line.json'), 'utf8')));
  const out = join(dir, 'out');
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/preview.mjs'), star, bg, line, '--out', out, '--cli', CLI], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(out, 'sheet-01.png')));
  const rows = readFileSync(join(out, 'index.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
  assert.deepEqual(rows.slice(1).map((c) => c.slice(0, 3)), [['1', 'sheet-01.png', 'star'], ['2', 'sheet-01.png', 'night-village-backdrop'], ['3', 'sheet-01.png', 'line']]);
}));

test('画像出力: 正方形でない枠に拡大を指定すると、id を示して非0で終わる', { skip, timeout: 120_000 }, () => withTmp((dir) => {
  const wide = put(dir, 'wide.json', env({ op: 'add_shape_composite', start_time_ms: 0, end_time_ms: 1000, size_percent: 60, cx_percent: 50, cy_percent: 50, parts: [{ shape_id: 'rect', cx: 50, cy: 50, size_percent: 80, aspect: 3, color: '#ffffff' }] }));
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/preview.mjs'), wide, '--out', join(dir, 'out'), '--cli', CLI, '--cover', 'wide'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /正方形でない.*wide/);
}));

test('リンク越しに起動しても動く', () => withTmp((dir) => {
  const copy = join(dir, 'scripts');
  mkdirSync(copy);
  for (const f of ['preview.mjs', 'lib.mjs']) cpSync(join(ROOT, 'scripts', f), join(copy, f));
  const link = join(dir, 'link');
  symlinkSync(copy, link, 'junction');
  let r;
  // 後始末の再帰削除の前に、ここでリンクだけを外す
  try { r = spawnSync(process.execPath, [join(link, 'preview.mjs')], { encoding: 'utf8' }); } finally { unlinkSync(link); }
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^NG --out /);
}));
