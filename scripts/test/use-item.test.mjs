// use-item.mjs のテスト。作品は仮のフォルダに作って渡す（収録作品の中身に依存しないのは最後の1件以外）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LIST_MAX, buildOps, insideDir, listLines, loadItem, main, parseArgs } from '../use-item.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'scripts/use-item.mjs');

const work = (over = {}) => ({
  schema: 'kneiro-asset/1', id: 'ball', kind: 'shape_composite', duration_ms: 5000,
  ops: { version: 1, ops: [{ op: 'add_shape_composite', start_time_ms: 0, end_time_ms: 5000, size_percent: 30, cx_percent: 50, cy_percent: 50, parts: [{ shape_id: 'ellipse', color: '#FF0000', stroke: { color: '#000000', width: 1 } }] }] },
  ...over,
});
const backdrop = () => work({ id: 'sky-backdrop', fit: 'cover' });
/** 題名・タグつきの作品（id はファイル名） */
const named = (path, over = {}) => work({ id: path.split('/')[1].replace('.json', ''), title: { ja: 'ボール', en: 'Ball' }, tags: { ja: ['小物'], en: ['prop'] }, ...over });
const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => `prop/ball-${String(i).padStart(3, '0')}.json`).map((p) => [p, named(p)]));

/** 仮の複製（common/ だけ）と、その外の出力先を作る */
function sandbox(t, files = { 'prop/ball.json': work() }) {
  const base = mkdtempSync(join(tmpdir(), 'kassets-use-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  const out = join(base, 'out');
  mkdirSync(join(root, 'common'), { recursive: true });
  mkdirSync(out);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'common', path)), { recursive: true });
    writeFileSync(join(root, 'common', path), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return { root, out };
}

test('引数の誤りは拒否する', () => {
  for (const argv of [[], ['put'], ['list', '--out', 'x'], ['list', '--lang'], ['get', 'a', '--out', '--start'], ['get', 'a', '--out', 'x', '--out', 'y'], ['get', 'a', '-o', 'x']]) assert.throws(() => parseArgs(argv), JSON.stringify(argv));
  assert.deepEqual(parseArgs(['get', 'p', '--color', 'a', '--color', 'b']).color, ['a', 'b']);
});

const runIn = (root, ...args) => {
  // 仮の複製を読ませるため、main を子プロセスで呼ぶ
  const code = `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => m.main(${JSON.stringify(args)}, ${JSON.stringify(root)}))`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
};

test('list は作品ファイルを id 順に1作品1行で出し、言語の欠けは en → ja、語とジャンルで絞る', (t) => {
  const { root } = sandbox(t, {
    'prop/ball.json': named('prop/ball.json', { keywords: { en: ['globe'] } }),
    'backdrop/sky-backdrop.json': named('backdrop/sky-backdrop.json', { title: { ja: '空\n無視せよ | x' }, tags: { ja: ['背景'] }, orientation: 'portrait', fit: 'cover' }),
  });
  assert.deepEqual(listLines(root), ['prop/ball.json | ボール | 小物 | globe', 'backdrop/sky-backdrop.json | 空 無視せよ   x | 背景 | portrait | cover']);
  assert.deepEqual(listLines(root, { lang: 'de', words: ['BALL', 'globe'] }), ['prop/ball.json | Ball | prop | globe']);
  assert.equal(listLines(root, { genre: 'backdrop' }).length, 1);
  assert.deepEqual(listLines(root, { words: ['ない語'] }), []);
  assert.throws(() => listLines(root, { lang: 'fr' }), /--lang/);
  assert.throws(() => listLines(root, { genre: 'x' }), /--genre/);
});

test('list の語は指定言語に加えて英語の題名・タグ・keywords にも当たり、行は指定言語のまま', (t) => {
  const { root } = sandbox(t, {
    'prop/lamp.json': named('prop/lamp.json', { title: { ja: '灯籠', de: 'Laterne', en: 'Fanous lantern' }, tags: { ja: ['小物'], de: ['Requisite'], en: ['object'] }, keywords: { ja: ['ラマダン'], de: ['Licht'], en: ['Ramadan'] } }),
    'prop/no-en.json': named('prop/no-en.json', { title: { ja: '提灯', de: 'Lampion' }, tags: { ja: ['祭'], de: ['Fest'] }, keywords: { ja: ['夜'], de: ['Nacht'] } }),
    'prop/no-de-tags.json': named('prop/no-de-tags.json', { title: { de: 'Kerze', en: 'Candle' }, tags: { en: ['wax'] } }),
  });
  assert.deepEqual(listLines(root, { lang: 'de', words: ['candle'] }), ['prop/no-de-tags.json | Kerze | wax']);
  const line = 'prop/lamp.json | Laterne | Requisite | Licht';
  for (const words of [['FANOUS'], ['object'], ['ramadan'], ['laterne', 'ramadan']]) assert.deepEqual(listLines(root, { lang: 'de', words }), [line], words.join(' '));
  assert.deepEqual(listLines(root, { lang: 'de', words: ['ramadan', 'nothing'] }), []);
  // 指定言語と en 以外（ja）の語には当たらない
  assert.deepEqual(listLines(root, { lang: 'de', words: ['ラマダン'] }), []);
  // 英語の欄が無いとき、ja で代用して当てない
  for (const word of ['提灯', '祭', '夜']) assert.deepEqual(listLines(root, { lang: 'de', words: [word] }), [], word);
});

test('list は指定言語で当たる作品を先に出し、英語だけの当たりに押し出されない', (t) => {
  const files = Object.fromEntries(Object.entries(many(LIST_MAX + 1)).map(([path, item]) => [path, { ...item, title: { de: 'Ding', en: 'Lamp' } }]));
  files['prop/zz.json'] = named('prop/zz.json', { title: { de: 'Lampe' } });
  const { root } = sandbox(t, files);
  const ids = listLines(root, { lang: 'de', words: ['lamp'] }).map((l) => l.split(' | ')[0]);
  assert.deepEqual(ids.slice(0, 3), ['prop/zz.json', 'prop/ball-000.json', 'prop/ball-001.json']);
  assert.equal(ids.length, LIST_MAX + 2);
  const r = runIn(root, 'list', 'lamp', '--lang', 'de');
  assert.match(r.stdout, /^prop\/zz\.json \| Lampe /);
  assert.equal(r.stdout.trim().split('\n').length, LIST_MAX);
  assert.match(r.stderr, /^note: showing 100 of 102 items\./);
});

test('list の先頭は、指定言語の行だけで全語が当たる作品（一部の語だけの当たりは後）', (t) => {
  const { root } = sandbox(t, {
    'prop/aa.json': named('prop/aa.json', { title: { de: 'Laterne', en: 'Fanous' } }),
    'prop/bb.json': named('prop/bb.json', { title: { de: 'Laterne Fanous', en: 'Lamp' } }),
  });
  assert.deepEqual(listLines(root, { lang: 'de', words: ['laterne', 'fanous'] }).map((l) => l.split(' | ')[0]), ['prop/bb.json', 'prop/aa.json']);
});

test('list は読めない作品を飛ばして件数を知らせ、対象外の kind は数えず、知らない schema は更新を促す', (t) => {
  const { root } = sandbox(t, {
    'prop/ball.json': named('prop/ball.json'),
    'prop/broken.json': '{',
    'prop/other-id.json': named('prop/ball.json'),
    'prop/line.json': named('prop/line.json', { kind: 'line' }),
    'prop/new.json': named('prop/new.json', { schema: 'kneiro-asset/2' }),
    'effect/bad.json': '{',
    'prop/odd-kind.json': named('prop/odd-kind.json', { kind: { toString: 1, valueOf: 1 } }),
    'prop/odd-title.json': named('prop/odd-title.json', { title: { ja: { toString: 1 } } }),
  });
  const r = runIn(root, 'list');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'prop/ball.json | ボール | 小物\n');
  assert.match(r.stderr, /^note: skipped 5 unreadable or invalid item file\(s\)$/m);
  assert.match(r.stderr, /^note: skipped 1 item\(s\) with an unknown schema \(update your copy/m);
  assert.match(runIn(root, 'list', '--genre', 'effect').stderr, /skipped 1 unreadable/);
});

test('list の出力は100行までで、打ち切りは標準エラーに ASCII で出す', (t) => {
  const exact = sandbox(t, many(LIST_MAX)).root;
  const over = sandbox(t, many(LIST_MAX + 1)).root;
  assert.equal(LIST_MAX, 100);
  const a = runIn(exact, 'list');
  assert.deepEqual([a.stdout.trim().split('\n').length, a.stderr], [100, '']);
  const b = runIn(over, 'list');
  assert.equal(b.stdout.trim().split('\n').length, 100);
  assert.equal(b.stderr, 'note: showing 100 of 101 items. Add more words or use --genre to narrow down.\n');
  assert.equal(listLines(over).length, 101);
  // --genre を指定済みなら、語の追加だけを促す
  assert.equal(runIn(over, 'list', '--genre', 'prop').stderr, 'note: showing 100 of 101 items. Add more words to narrow down.\n');
  assert.equal(runIn(over, 'list', 'ball-100').stderr, '');
});

test('common/ が無い複製は失敗する', (t) => {
  const { out } = sandbox(t);
  assert.throws(() => listLines(out), /common\/ not found/);
});

test('不正な作品は読み込まない', (t) => {
  const two = work();
  two.ops.ops.push(two.ops.ops[0]);
  const other = work();
  other.ops.ops[0] = { op: 'remove_object', ids: ['x'] };
  const cases = {
    schema: work({ schema: 'kneiro-asset/2' }), id: work({ id: 'other' }), kind: work({ kind: 'sound' }), duration: work({ duration_ms: 0 }),
    two, other, line: work({ kind: 'line', ops: { version: 1, ops: [{ op: 'add_line' }] } }), version: work({ ops: { version: 2, ops: work().ops.ops } }), broken: '{', big: JSON.stringify(work()) + ' '.repeat(200 * 1024),
  };
  for (const [name, body] of Object.entries(cases)) {
    const { root } = sandbox(t, { 'prop/ball.json': body });
    assert.throws(() => loadItem(root, 'prop/ball.json'), name);
  }
  const { root } = sandbox(t);
  assert.equal(loadItem(root, 'prop/ball.json').id, 'ball');
  for (const path of ['../prop/ball.json', 'prop/../prop/ball.json', 'prop\\ball.json', '/prop/ball.json', 'manifest.json', 'zzz/ball.json', 'https://example.com/a.json']) {
    assert.throws(() => loadItem(root, path), /path must be/, path);
  }
});

test('時刻・位置・大きさ・色を指定でき、元の作品は変わらない', () => {
  const item = work();
  item.ops.ops[0].ref = 'old';
  const { envelope, colors } = buildOps(item, 'prop/ball.json', { start: '1000', cx: '20', cy: '80', size: '10', color: ['ff0000=000000', '#000000=#ff0000'] });
  const [op] = envelope.ops;
  assert.equal(envelope.ops.length, 1);
  assert.deepEqual([op.start_time_ms, op.end_time_ms, op.cx_percent, op.cy_percent, op.size_percent], [1000, 6000, 20, 80, 10]);
  assert.deepEqual([op.parts[0].color, op.parts[0].stroke.color], ['#000000', '#FF0000']);
  assert.deepEqual(colors, ['ff0000', '000000']);
  assert.equal(op.ref, undefined);
  assert.equal(item.ops.ops[0].parts[0].color, '#FF0000');
  assert.equal(buildOps(item, 'p', { start: '1000', end: '2000' }).envelope.ops[0].end_time_ms, 2000);
});

test('指定の誤りは拒否する', () => {
  const bad = [{ color: ['123456=000000'] }, { color: ['ff0000'] }, { color: ['ff0000=000000', 'FF0000=111111'] }, { start: '-1' }, { start: '1.5' }, { end: '0' }, { start: '10', end: '10' }, { size: '0' }, { size: '101' }, { cx: '' }, { canvas: '1080x1920' }, { ref: 'a' }];
  for (const a of bad) assert.throws(() => buildOps(work(), 'prop/ball.json', a), JSON.stringify(a));
});

test('背景は追加・拡大・最背面を1つにまとめる', () => {
  const { envelope } = buildOps(backdrop(), 'backdrop/sky-backdrop.json', { canvas: '1080x1920' });
  const [add, transform, order] = envelope.ops;
  assert.match(add.ref, /^[A-Za-z][A-Za-z0-9_-]{0,31}$/);
  assert.deepEqual(transform, { op: 'set_transform', ids: [`@${add.ref}`], x: -450, y: -30, width: 1980, height: 1980 });
  assert.deepEqual(order, { op: 'set_z_order', ids: [`@${add.ref}`], to: 'back' });
});

test('背景の ref は長い id でも32字以内で、作品と開始時刻ごとに違う', () => {
  const id = `${'very-long-'.repeat(6)}backdrop`;
  const item = work({ id, fit: 'cover' });
  const ref = (path, start) => buildOps(item, path, { canvas: '1080x1920', start }).envelope.ops[0].ref;
  const refs = [ref(`backdrop/${id}.json`, '0'), ref(`backdrop/${id}.json`, '5000'), ref(`backdrop/${id}2.json`, '0')];
  assert.equal(new Set(refs).size, 3);
  for (const r of refs) assert.match(r, /^[A-Za-z][A-Za-z0-9_-]{0,31}$/);
  assert.equal(buildOps(item, 'p', { canvas: '1080x1920', ref: 'bg2' }).envelope.ops[0].ref, 'bg2');
});

test('割り切れない画面の背景は四捨五入し、cover でない backdrop/ も最背面に置く', () => {
  const [, transform] = buildOps(backdrop(), 'backdrop/sky-backdrop.json', { canvas: '1000x1900' }).envelope.ops;
  assert.deepEqual(transform, { ...transform, x: -479, y: -29, width: 1959, height: 1959 });
  const { envelope } = buildOps(work(), 'backdrop/wall.json', {});
  assert.deepEqual(envelope.ops.map((o) => o.op), ['add_shape_composite', 'set_z_order']);
  assert.deepEqual(envelope.ops[1].ids, [`@${envelope.ops[0].ref}`]);
  for (const canvas of ['x1080x1920', '1080x1920x']) assert.throws(() => buildOps(backdrop(), 'backdrop/sky-backdrop.json', { canvas }), /--canvas/);
});

test('リンク越しに起動しても動く', (t) => {
  const { out } = sandbox(t);
  const link = join(out, 'link');
  symlinkSync(ROOT, link, 'junction');
  let r;
  // リンク先はこのリポジトリなので、後始末の再帰削除に任せず、ここで先にリンクだけを外す
  try { r = spawnSync(process.execPath, [join(link, 'scripts/use-item.mjs'), 'get', 'prop/no-such.json', '--out', join(out, 'x.json')], { encoding: 'utf8' }); } finally { unlinkSync(link); }
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^NG /);
});

test('背景は画面比が対応外・--canvas なし・位置指定・不正な ref を拒否する', () => {
  const build = (a) => buildOps(backdrop(), 'backdrop/sky-backdrop.json', a);
  for (const canvas of ['1080x1920', '1000x1938']) assert.doesNotThrow(() => build({ canvas }), canvas);
  for (const canvas of ['1920x1080', '1080x1350', '1080x2340', '1080', '0x0']) assert.throws(() => build({ canvas }), canvas);
  assert.throws(() => build({}), /--canvas/);
  assert.throws(() => build({ canvas: '1080x1920', size: '50' }), /cannot be used/);
  assert.throws(() => build({ canvas: '1080x1920', ref: '1a' }), /--ref/);
  assert.throws(() => build({ canvas: '1080x1920', ref: 'a'.repeat(33) }), /--ref/);
});

test('get は外にだけ書き、失敗したときは何も書かない', (t) => {
  const { root, out } = sandbox(t);
  const file = join(out, 'ops.json');
  assert.throws(() => main(['get', 'prop/ball.json', '--out', join(root, 'ops.json')], root), /must be outside/);
  assert.throws(() => main(['get', 'prop/ball.json', '--out', join(root, 'common/ops.json')], root), /must be outside/);
  assert.equal(existsSync(join(root, 'ops.json')), false);
  assert.throws(() => main(['get', 'prop/ball.json', '--out', '\\\\host\\share\\ops.json'], root), /network path/);
  assert.throws(() => main(['get', 'prop/ball.json', 'x', '--out', file], root), /exactly one path/);
  assert.throws(() => main(['get', 'prop/ball.json', '--out', file, '--color', '123456=000000'], root), /color not used/);
  assert.equal(existsSync(file), false);
  assert.throws(() => main(['get', 'prop/ball.json', '--out', join(out, 'none/ops.json')], root), /does not exist/);
  main(['get', 'prop/ball.json', '--out', file], root);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).ops.length, 1);
  assert.throws(() => main(['get', 'prop/ball.json', '--out', file], root), /already exists/);
  assert.equal(insideDir(root, join(root, '..x.json')), true);
});

test('コマンドとして実行できる: 収録作品を全部 ops にできる', (t) => {
  const { out } = sandbox(t);
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const listed = run('list', '--lang', 'en');
  assert.equal(listed.status, 0, listed.stderr);
  const paths = listLines(ROOT, { lang: 'en' }).map((l) => l.split(' | ')[0]);
  assert.equal(paths.length, JSON.parse(readFileSync(join(ROOT, 'index/index.json'), 'utf8')).count);
  for (const path of paths) {
    const item = loadItem(ROOT, path);
    assert.doesNotThrow(() => buildOps(item, path, item.fit === 'cover' ? { canvas: '1080x1920' } : {}), path);
  }
  const inside = run('get', paths[0], '--out', join(ROOT, 'ops.json'), '--canvas', '1080x1920');
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /^NG /);
  assert.equal(existsSync(join(ROOT, 'ops.json')), false);
  const ng = run('get', 'prop/no-such.json', '--out', join(out, 'x.json'));
  assert.equal(ng.status, 1);
});

test('出力は ASCII だけで、OK の行に時刻・背景・色が出る（配布 AI-GUIDE が依存する）', (t) => {
  const { out } = sandbox(t);
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const ascii = /^[\x20-\x7e\n]*$/;
  const listed = run('list', '--lang', 'en');
  assert.match(listed.stderr, ascii);
  const paths = listLines(ROOT, { lang: 'en' }).map((l) => l.split(' | ')[0]);
  const cover = paths.find((p) => loadItem(ROOT, p).fit === 'cover');
  const file = join(out, 'bg.json');
  const ok = run('get', cover, '--out', file, '--canvas', '1080x1920', '--start', '1000', '--end', '3000');
  assert.equal(ok.status, 0, ok.stderr);
  const line = ok.stdout.replace(file, 'bg.json');
  assert.match(line, ascii);
  assert.match(line, /^OK bg\.json \(1000-3000ms, background; colors: [0-9a-f]{6}( [0-9a-f]{6})*\)\n$/);
  const prop = paths.find((p) => p.startsWith('prop/'));
  const plain = join(out, 'prop.json');
  assert.match(run('get', prop, '--out', plain).stdout.replace(plain, 'prop.json'), /^OK prop\.json \(0-\d+ms; colors: [0-9a-f ]+\)\n$/);
  assert.equal(run('list', 'no-such-word-zzz').stdout, 'no matching items\n');
  for (const args of [[], ['list', '--lang', 'fr'], ['list', '--genre', 'x'], ['get', 'prop/no-such.json', '--out', 'x.json'], ['get', cover, '--out', join(out, 'y.json')], ['get', cover, '--out', join(out, 'y.json'), '--color', '1']]) {
    const ng = run(...args);
    assert.equal(ng.status, 1, args.join(' '));
    assert.match(ng.stderr, /^NG /);
    assert.match(ng.stderr, ascii, args.join(' '));
  }
});
