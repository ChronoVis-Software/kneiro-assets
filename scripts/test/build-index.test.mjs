// build-index の検査の node:test。合格データと、項目を1つずつ壊した変異（不合格になるべきもの）を確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkItem, checkManifestSize, collect, ITEM_MAX_BYTES, MANIFEST_MAX_BYTES, MANIFEST_MAX_ITEMS, listWorks, loadKit, makeHtml, makeManifest, verifyKit, GENRES, LANGS, ORIENTATION_WORDS, FIXED_IDS_FILE, FIXED_IDS_MAX, INDEX_PART_MAX_BYTES, MANIFEST_WARN_BYTES, checkIndexPartSize, checkIndexSize, makeIndex, INDEX_MAX_BYTES, INDEX_MAX_PARTS } from '../lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const kit = loadKit(ROOT);
const load = (name) => JSON.parse(readFileSync(join(ROOT, 'scripts/test/fixtures', name + '.json'), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));
const shape = () => load('shape');
const composite = () => load('composite');
const sound = () => load('sound');
const line = () => load('line');
/** 言語ごとの配列を作る。words は「言語 → 語」の辞書の並び */
const tagDict = (...words) => Object.fromEntries(LANGS.map((l) => [l, words.map((w) => w[l])]));
const same = (w) => Object.fromEntries(LANGS.map((l) => [l, w]));
/** 向きを持つ背景（composite の fixture を作り替える） */
const portrait = () => ({ ...composite(), orientation: 'portrait', fit: 'cover', tags: tagDict(same('x'), ORIENTATION_WORDS.portrait) });
const check = (item, genre = 'prop') => checkItem(item, item.id, kit, genre);
const fixedIds = () => readFileSync(join(ROOT, 'manifest-ids.txt'), 'utf8').split('\n').filter(Boolean);

const WORK_IDS = { peach: 'prop/peach.json', 'night-village-backdrop': 'backdrop/night-village-backdrop.json', 'sunrise-mountains-backdrop': 'backdrop/sunrise-mountains-backdrop.json', 'burning-castle-backdrop': 'backdrop/burning-castle-backdrop.json' };

test('収録作品がすべて合格し、初期の4件が決めた path にある', () => {
  const { items, paths, problems } = collect(ROOT, kit);
  assert.deepEqual(problems, []);
  for (const [id, path] of Object.entries(WORK_IDS)) assert.equal(paths.get(id), path);
  const initial = items.filter((i) => Object.hasOwn(WORK_IDS, i.id));
  assert.deepEqual(initial.filter((i) => i.fit !== undefined).map((i) => i.id).sort(), Object.keys(WORK_IDS).filter((id) => id !== 'peach').sort());
  for (const i of initial) assert.ok(i.tags.ja.includes('桃太郎'), i.id);
  const onDisk = GENRES.filter((g) => existsSync(join(ROOT, 'common', g))).flatMap((g) => readdirSync(join(ROOT, 'common', g)));
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'common/manifest.json'), 'utf8')).items.length, fixedIds().length);
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'index/index.json'), 'utf8')).count, onDisk.length);
});

test('タグは作品間で同じ語なら8言語の組も同じ（絞り込みボタンが言語によって増減しない）', () => {
  const seen = new Map();
  for (const i of collect(ROOT, kit).items) {
    i.tags.ja.forEach((_, pos) => {
      const tuple = JSON.stringify(LANGS.map((l) => i.tags[l][pos]));
      for (const l of LANGS) {
        const key = `${l}:${i.tags[l][pos]}`;
        assert.equal(seen.get(key) ?? tuple, tuple, `${i.id} ${key}`);
        seen.set(key, tuple);
      }
    });
  }
});

test('収録作品すべてに8言語の keywords があり、目録にも同じ語が出る', () => {
  const { items, paths } = collect(ROOT, kit);
  assert.deepEqual(items.filter((i) => !i.keywords).map((i) => i.id), []);
  const inManifest = new Map(makeManifest(items, paths, KIT_META()).items.map((i) => [i.id, i.keywords]));
  for (const i of items) assert.deepEqual(inManifest.get(i.id), i.keywords, i.id);
});

/** 全言語が同じ語の keywords */
const keywords = (...words) => Object.fromEntries(LANGS.map((l) => [l, [...words]]));
const nWords = (n) => Array.from({ length: n }, (_, i) => `w${i}`);

test('keywords は欄なしでも、1件・12件・30字・言語間で件数違いでも合格する', () => {
  assert.equal(shape().keywords, undefined);
  for (const k of [keywords('a'), keywords(...nWords(12)), keywords('あ'.repeat(30)), { ...keywords('a'), ja: ['a', 'b', 'c'] }]) {
    assert.deepEqual(check({ ...shape(), keywords: k }), [], JSON.stringify(k.ja));
  }
});

test('fixture と向きつきの背景が合格する', () => {
  for (const make of [shape, composite, sound, line]) assert.deepEqual(check(make()), [], make().id);
  assert.deepEqual(check(portrait(), 'backdrop'), []);
});

const MUTATIONS = [
  ['schema が違う', shape, (i) => { i.schema = 'kneiro-asset/2'; }, 'schema'],
  ['id の書式（大文字）', shape, (i) => { i.id = 'Momotaro_Peach'; }, 'id_format'],
  ['id とファイル名の不一致', shape, (i) => { i.id = 'other-name'; }, 'id_filename_mismatch'],
  ['未知の kind', shape, (i) => { i.kind = 'video'; }, 'kind'],
  ['未知の最上位キー', shape, (i) => { i.extra = 1; }, 'unknown_key'],
  ['title が空', shape, (i) => { i.title = {}; }, 'title'],
  ['title が文字列', shape, (i) => { i.title = 'x'; }, 'title'],
  ['tags の型', shape, (i) => { i.tags = 'a'; }, 'tags'],
  ['tags の重複', shape, (i) => { i.tags = Object.fromEntries(LANGS.map((l) => [l, ['a', 'a']])); }, 'tags'],
  ['keywords の型', shape, (i) => { i.keywords = 'a'; }, 'keywords'],
  ['keywords が null', shape, (i) => { i.keywords = null; }, 'keywords'],
  ['keywords の言語が欠ける', shape, (i) => { i.keywords = keywords('a'); delete i.keywords.ko; }, 'keywords'],
  ['keywords に余分な言語', shape, (i) => { i.keywords = { ...keywords('a'), fr: ['a'] }; }, 'keywords'],
  ['keywords が1言語で配列でない', shape, (i) => { i.keywords = { ...keywords('a'), de: 'a' }; }, 'keywords'],
  ['keywords が0件', shape, (i) => { i.keywords = { ...keywords('a'), ar: [] }; }, 'keywords'],
  ['keywords が13件', shape, (i) => { i.keywords = { ...keywords('a'), es: nWords(13) }; }, 'keywords'],
  ['keywords が31字', shape, (i) => { i.keywords = keywords('あ'.repeat(31)); }, 'keywords'],
  ['keywords が空文字', shape, (i) => { i.keywords = keywords(''); }, 'keywords'],
  ['keywords が文字列でない', shape, (i) => { i.keywords = keywords(1); }, 'keywords'],
  ['keywords の前後に空白', shape, (i) => { i.keywords = keywords('a '); }, 'keywords'],
  ['keywords の重複', shape, (i) => { i.keywords = keywords('a', 'a'); }, 'keywords'],
  ['license なし', shape, (i) => { delete i.license; }, 'license'],
  ['created の書式', shape, (i) => { i.created = '2026/12/26'; }, 'created'],
  ['duration_ms が 0', shape, (i) => { i.duration_ms = 0; }, 'duration_ms'],
  ['封筒の version なし', shape, (i) => { delete i.ops.version; }, 'envelope'],
  ['op が2個', shape, (i) => { i.ops.ops.push(clone(i.ops.ops[0])); }, 'envelope'],
  ['kind と op 種別の不一致', shape, (i) => { i.kind = 'shape_composite'; }, 'kind_op_mismatch'],
  ['開始時刻が 0 でない', shape, (i) => { i.ops.ops[0].start_time_ms = 1000; }, 'time_not_normalized'],
  ['終了時刻が duration_ms と違う', shape, (i) => { i.ops.ops[0].end_time_ms = 18300; }, 'time_not_normalized'],
  ['効果音に end_time_ms', sound, (i) => { i.ops.ops[0].end_time_ms = 1135; }, 'time_not_normalized'],
  ['効果音の track なし', sound, (i) => { delete i.ops.ops[0].track; }, 'sound_track'],
  ['封筒の余分なキー', shape, (i) => { i.ops.extra = 1; }, 'envelope_extra_key'],
  ['終了時刻が duration_ms より1短い', shape, (i) => { i.ops.ops[0].end_time_ms = i.duration_ms - 1; }, 'time_not_normalized'],
  ['タグの書式（大文字）', shape, (i) => { i.tags.en = ['Bad Tag']; }, 'tags'],
  ['title が長すぎる', shape, (i) => { i.title.ja = 'あ'.repeat(81); }, 'title'],
  ['title の言語キーが不正', shape, (i) => { i.title = { 'JA!': 'x' }; }, 'title'],
  ['title の言語が1つ欠ける', shape, (i) => { delete i.title.ko; }, 'title'],
  ['title に余分な言語', shape, (i) => { i.title.fr = 'x'; }, 'title'],
  ['title の前後に空白', shape, (i) => { i.title.de = ' x'; }, 'title'],
  ['tags の言語が欠ける', shape, (i) => { delete i.tags.ar; }, 'tags'],
  ['tags の件数が言語間で違う', shape, (i) => { i.tags.de = ['a', 'b']; }, 'tags'],
  ['tags が0件', shape, (i) => { i.tags = tagDict(); }, 'tags'],
  ['tags が11件', shape, (i) => { i.tags = Object.fromEntries(LANGS.map((l) => [l, Array.from({ length: 11 }, (_, n) => `t${n}`)])); }, 'tags'],
  ['タグが31字', shape, (i) => { i.tags.ja = ['あ'.repeat(31)]; }, 'tags'],
  ['タグの前後に空白', shape, (i) => { i.tags.ja = ['桃 ']; }, 'tags'],
  ['向きの語が欄のない作品にある', shape, (i) => { i.tags = tagDict(ORIENTATION_WORDS.square); }, 'orientation_reserved_word'],
  ['fit が向きのない作品にある', shape, (i) => { i.fit = 'cover'; }, 'fit'],
  ['kind が配列（意味検査を素通りさせない）', composite, (i) => { i.kind = ['shape_composite']; i.ops.ops[0].parts = []; }, 'kind'],
  ['作品 id が manifest', shape, (i) => { i.id = 'manifest'; }, 'id_reserved_name'],
  ['license が空文字', shape, (i) => { i.license = ''; }, 'license'],
  ['license が unreleased（利用許諾なし）', shape, (i) => { i.license = 'unreleased'; }, 'license'],
  ['license が許可リスト外（MIT）', shape, (i) => { i.license = 'MIT'; }, 'license'],
  ['license の大文字小文字違い', shape, (i) => { i.license = 'cc0-1.0'; }, 'license'],
  ['author が空白だけ', shape, (i) => { i.author = '  '; }, 'author'],
  ['kneiro_cli_min が数値', shape, (i) => { i.kneiro_cli_min = 5; }, 'kneiro_cli_min'],
  ['created が存在しない日付', shape, (i) => { i.created = '2026-99-99'; }, 'created'],
  ['duration_ms が大きすぎる', shape, (i) => { i.duration_ms = 1e15; i.ops.ops[0].end_time_ms = 1e15; }, 'duration_ms'],
  ['Windows の予約名 id', shape, (i) => { i.id = 'con'; }, 'id_reserved_name'],
  ['意味: 図形の未知 shape_id', shape, (i) => { i.ops.ops[0].shape_id = 'nope'; }, 'semantic:'],
  ['意味: 図形の未知 params キー', shape, (i) => { i.ops.ops[0].params = { zzz: 1 }; }, 'semantic:'],
  ['意味: 組み合わせの部品が空', composite, (i) => { i.ops.ops[0].parts = []; }, 'semantic:'],
  ['意味: 未知の sound_id', sound, (i) => { i.ops.ops[0].spec.sound_id = 'nope'; }, 'semantic:'],
  ['意味: 効果音の seed 欠落', sound, (i) => { delete i.ops.ops[0].spec.seed; }, 'semantic:'],
  ['効果音の duration_ms が実尺と違う', sound, (i) => { i.duration_ms = 9999; }, 'duration_mismatch'],
];
for (const [name, make, mutate, expect] of MUTATIONS) {
  test(`不合格: ${name}`, () => {
    const item = make();
    const file = item.id;
    mutate(item);
    const errs = checkItem(item, file, kit, 'prop');
    assert.ok(errs.some((e) => e.startsWith(expect)), `${expect} を期待: ${JSON.stringify(errs)}`);
  });
}

const BACKDROP_MUTATIONS = [
  ['backdrop に orientation がない', (i) => { delete i.orientation; delete i.fit; i.tags = tagDict(same('x')); }, 'orientation_required'],
  ['orientation が未知の値', (i) => { i.orientation = 'wide'; }, 'orientation'],
  ['向きの語が1言語で欠ける', (i) => { i.tags.ko[1] = 'y'; }, 'orientation_tag'],
  ['別の向きの語が混ざる', (i) => { i.tags.en[0] = 'square'; }, 'orientation_tag'],
  ['向きの語の位置がずれる', (i) => { i.tags.de.reverse(); }, 'orientation_tag'],
  ['欄とタグの向きが違う', (i) => { i.orientation = 'landscape'; delete i.fit; }, 'orientation_tag'],
  ['landscape に fit', (i) => { i.orientation = 'landscape'; i.tags = tagDict(same('x'), ORIENTATION_WORDS.landscape); }, 'fit'],
  ['fit が未知の値', (i) => { i.fit = 'contain'; }, 'fit'],
];
for (const [name, mutate, expect] of BACKDROP_MUTATIONS) {
  test(`不合格: ${name}`, () => {
    const item = portrait();
    mutate(item);
    const errs = check(item, 'backdrop');
    assert.ok(errs.includes(expect), `${expect} を期待: ${JSON.stringify(errs)}`);
  });
}

test('図形以外の fit は不合格。backdrop 以外の orientation は任意で書ける', () => {
  const s2 = { ...sound(), orientation: 'portrait', fit: 'cover', tags: tagDict(same('x'), ORIENTATION_WORDS.portrait) };
  assert.ok(check(s2, 'effect').includes('fit'));
  delete s2.fit;
  assert.deepEqual(check(s2, 'effect'), []);
});

test('線の作品は portrait でも fit を持てない', () => {
  const l = { ...line(), orientation: 'portrait', fit: 'cover', tags: tagDict(same('x'), ORIENTATION_WORDS.portrait) };
  assert.ok(check(l, 'effect').includes('fit'));
});

test('向きの固定の語は README の表と一致する', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  for (const [o, words] of Object.entries(ORIENTATION_WORDS)) assert.ok(readme.includes(`| \`${o}\` | ${LANGS.map((l) => words[l]).join(' | ')} |`), o);
});

test('ビューアは作品由来の文字を HTML として解釈しない', () => {
  assert.doesNotMatch(readFileSync(join(ROOT, 'viewer/app.js'), 'utf8'), /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/);
});

test('未知のジャンルは不合格', () => {
  assert.ok(check(shape(), 'misc').includes('genre'));
});

test('意味検査は他の誤りがあっても省略されない（kind=shape）', () => {
  const it = shape();
  it.tags = 'x';
  it.ops.ops[0].shape_id = 'nope';
  const errs = check(it);
  assert.ok(errs.includes('tags') && errs.some((e) => e.startsWith('semantic:')), JSON.stringify(errs));
});

/** 作業用コピーで CLI を動かす（items と生成物を壊しても本物に影響しない） */
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'kassets-'));
  for (const f of ['common', 'viewer', 'scripts', 'index', 'index.html', 'manifest-ids.txt']) cpSync(join(ROOT, f), join(dir, f), { recursive: true });
  return dir;
}
const put = (dir, path, item) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), typeof item === 'string' ? item : JSON.stringify(item, null, 1) + '\n');
};
const peach = () => JSON.parse(readFileSync(join(ROOT, 'common/prop/peach.json'), 'utf8'));
const run = (dir, args = []) => spawnSync(process.execPath, [join(dir, 'scripts/build-index.mjs'), ...args], { encoding: 'utf8' });

test('id 不一致（複製ファイル）・不正 JSON・ジャンルをまたぐ id の重複は問題として報告される', () => {
  const dir = sandbox();
  try {
    put(dir, 'common/prop/broken.json', '{not json');
    put(dir, 'common/prop/zzz-copy.json', peach());
    put(dir, 'common/effect/peach.json', peach());
    const { problems } = collect(dir, kit);
    assert.ok(problems.some((p) => p.includes('broken.json') && p.includes('json_parse')));
    assert.ok(problems.some((p) => p.includes('zzz-copy.json') && p.includes('id_filename_mismatch')));
    assert.ok(problems.some((p) => p.includes('peach.json') && p.includes('id_duplicate')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('想定外の場所・名前と旧構成の残りは黙って無視せず不合格', () => {
  const dir = sandbox();
  try {
    const bad = ['common/prop/Bad.JSON', 'common/prop/peach.json.bak', 'common/prop/sub/x.json', 'common/misc/x.json', 'common/x.json', 'Items/x.json', 'index.json', 'backdrop/x.json', ...LANGS.map((l) => `${l}/manifest.json`)];
    for (const p of bad) put(dir, p, '{}');
    const { problems } = listWorks(dir);
    for (const p of ['common/prop/Bad.JSON: unexpected_file', 'common/prop/peach.json.bak: unexpected_file', 'common/prop/sub: unexpected_file', 'common/misc: unexpected_location', 'common/x.json: unexpected_location', 'Items: legacy_layout', 'index.json: legacy_layout', 'backdrop: unexpected_location', ...LANGS.map((l) => `${l}: unexpected_location`)]) assert.ok(problems.includes(p), `${p}: ${JSON.stringify(problems)}`);
    assert.equal(run(dir, ['--check']).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--check: 最新なら成功、作品を変えて再生成しないと失敗、再生成後は成功', () => {
  const dir = sandbox();
  try {
    assert.equal(run(dir, ['--check']).status, 0);
    const it = peach();
    it.title.ja = '変更後のタイトル';
    put(dir, 'common/prop/peach.json', it);
    const stale = run(dir, ['--check']);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /STALE/);
    assert.equal(run(dir).status, 0);
    assert.equal(run(dir, ['--check']).status, 0);
    // manifest だけが古くても失敗する
    put(dir, 'common/manifest.json', '{}');
    const onlyManifest = run(dir, ['--check']);
    assert.equal(onlyManifest.status, 1);
    assert.match(onlyManifest.stderr, /STALE common\/manifest\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('検査不合格なら生成物を書かず失敗する', () => {
  const dir = sandbox();
  try {
    const before = readFileSync(join(dir, 'common/manifest.json'), 'utf8');
    const it = peach();
    it.kind = 'video';
    put(dir, 'common/prop/peach.json', it);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.equal(readFileSync(join(dir, 'common/manifest.json'), 'utf8'), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('作品が0件でも common/manifest.json を出す', () => {
  const dir = sandbox();
  try {
    rmSync(join(dir, 'common'), { recursive: true });
    put(dir, 'manifest-ids.txt', '');
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /OK 0 作品/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'common/manifest.json'), 'utf8')).items, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('index.html は作品を埋め込まない（作品を足して生成しても変わらない）', () => {
  const dir = sandbox();
  try {
    assert.equal(run(dir).status, 0);
    const before = readFileSync(join(dir, 'index.html'), 'utf8');
    const it = peach();
    it.id = 'zzqx-embed-marker';
    it.title = same('zzqx埋め込み目印');
    put(dir, `common/prop/${it.id}.json`, it);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    const after = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.ok(indexText(dir, 'ja').includes(it.id));
    assert.ok(!after.includes('zzqx'));
    assert.equal(after, before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('manifest は id 昇順で、path と作品の欄を持つ（fit・orientation は背景だけ）', () => {
  const { items, paths } = collect(ROOT, kit);
  const m = JSON.parse(readFileSync(join(ROOT, 'common/manifest.json'), 'utf8'));
  assert.equal(m.schema, 'kneiro-asset-manifest/1');
  const listed = items.filter((i) => fixedIds().includes(i.id));
  assert.deepEqual(m.items.map((i) => i.id), fixedIds().sort());
  assert.deepEqual(m, JSON.parse(JSON.stringify(makeManifest(listed, paths, { sha256: m.kit_sha256 }))));
  const night = m.items.find((i) => i.id === 'night-village-backdrop');
  assert.equal(night.path, 'backdrop/night-village-backdrop.json');
  assert.deepEqual([night.fit, night.orientation, night.kind, night.license], ['cover', 'portrait', 'shape_composite', 'CC0-1.0']);
  const p = m.items.find((i) => i.id === 'peach');
  assert.ok(!('fit' in p) && !('orientation' in p) && p.author && p.created && p.duration_ms);
});

test('kit.js が kit.meta.json の sha256 と合わなければ build-index は失敗する', () => {
  assert.equal(verifyKit(ROOT), null);
  const dir = sandbox();
  try {
    writeFileSync(join(dir, 'viewer/kit.js'), readFileSync(join(dir, 'viewer/kit.js'), 'utf8') + '\n//tamper');
    assert.match(verifyKit(dir), /kit_sha256_mismatch/);
    const r = run(dir, ['--check']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /kit_sha256_mismatch/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const KIT_META = () => JSON.parse(readFileSync(join(ROOT, 'viewer/kit.meta.json'), 'utf8'));

test('index.html の script は kit と app の2つだけで、通信は同じ配信元だけ', () => {
  const html = makeHtml(ROOT, KIT_META());
  assert.equal(html.split(/<\/script/i).length - 1, 2); // 構造上の2つ（kit・app）だけ
  assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*; connect-src 'self'"/);
});

// ---- add-item ----
import { buildItem, parseArgs } from '../add-item.mjs';

const META = () => ({ title: same('桃'), tags: tagDict(same('prop')) });
const args = (...extra) => parseArgs(['--from', 'x', '--id', 'my-peach', '--genre', 'prop', '--meta', 'm', ...extra]);

test('add-item: 動画用の ops（時刻つき・複数 op）から図形を正規化して作る', () => {
  const op = composite().ops.ops[0];
  const env = { version: 1, ops: [{ op: 'add_text_block', start_time_ms: 0 }, { ...clone(op), start_time_ms: 62500, end_time_ms: 88100 }] };
  const item = buildItem(env, args(), META(), kit, '2026-12-26');
  assert.equal(item.kind, 'shape_composite');
  assert.equal(item.ops.ops[0].start_time_ms, 0);
  assert.equal(item.ops.ops[0].end_time_ms, 5000);
  assert.deepEqual(item.tags, META().tags);
  assert.ok(!('orientation' in item) && !('fit' in item) && !('keywords' in item));
  assert.deepEqual(check(item), []);
});

test('add-item: meta の keywords を作品の tags の後ろに入れる', () => {
  const words = keywords('もも');
  const item = buildItem({ version: 1, ops: [clone(shape().ops.ops[0])] }, args(), { ...META(), keywords: words }, kit);
  assert.deepEqual(item.keywords, words);
  assert.equal(Object.keys(item).indexOf('keywords'), Object.keys(item).indexOf('tags') + 1);
  assert.deepEqual(check(item), []);
});

test('add-item: 効果音は end を消し、track を補い、尺を実測する', () => {
  const op = clone(sound().ops.ops[0]);
  op.start_time_ms = 38400; op.end_time_ms = 39500; delete op.track;
  const item = buildItem({ version: 1, ops: [op] }, args(), META(), kit);
  assert.equal(item.ops.ops[0].track, 'main');
  assert.equal(item.ops.ops[0].end_time_ms, undefined);
  assert.equal(item.duration_ms, sound().duration_ms);
  assert.deepEqual(check(item), []);
});

test('add-item: 対象 op が複数で --index なしは拒否、--index で選べる、対象外と余分な meta は拒否', () => {
  const env = { version: 1, ops: [clone(shape().ops.ops[0]), clone(composite().ops.ops[0])] };
  assert.throws(() => buildItem(env, args(), META(), kit), /--index/);
  assert.equal(buildItem(env, args('--index', '1'), META(), kit).kind, 'shape_composite');
  assert.throws(() => buildItem({ version: 1, ops: [{ op: 'add_text_block' }] }, args(), META(), kit), /対象の op が 0 個/);
  assert.throws(() => buildItem({ ops: [] }, args(), META(), kit), /封筒/);
  assert.throws(() => buildItem({ version: 1, ops: [env.ops[0]] }, args(), { ...META(), id: 'x' }, kit), /--meta/);
});

test('add-item: 引数の誤り（未知・廃止・重複・値なし・必須なし）は拒否', () => {
  const base = ['--from', 'x', '--id', 'a', '--genre', 'prop'];
  assert.throws(() => parseArgs(base), /--meta/);
  assert.throws(() => parseArgs([...base, '--meta', 'm', '--id', 'b']), /不正/);
  assert.throws(() => parseArgs([...base, '--meta', 'm', '--title-ja', 't']), /不正/);
  assert.throws(() => parseArgs([...base, '--meta']), /不正/);
});

test('add-item: リンク越しに起動しても動く', () => {
  const dir = sandbox();
  const link = join(dir, 'link');
  try {
    symlinkSync(join(dir, 'scripts'), link, 'junction');
    const r = spawnSync(process.execPath, [join(link, 'add-item.mjs')], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^NG --from /);
  } finally {
    if (existsSync(link)) unlinkSync(link); // 再帰削除の前にリンクだけを外す
    rmSync(dir, { recursive: true, force: true });
  }
});

test('add-item: CLI 実行で作成され、重複 id と検査に通らない指定は書かない', () => {
  const dir = sandbox();
  try {
    put(dir, 'in.json', { version: 1, ops: [{ ...clone(composite().ops.ops[0]), start_time_ms: 9000, end_time_ms: 12000 }] });
    put(dir, 'meta.json', META());
    put(dir, 'meta-portrait.json', { title: same('背景'), tags: tagDict(ORIENTATION_WORDS.portrait) });
    const go = (id, genre = 'prop', meta = 'meta.json', extra = []) => spawnSync(process.execPath, [join(dir, 'scripts/add-item.mjs'), '--from', join(dir, 'in.json'), '--id', id, '--genre', genre, '--meta', join(dir, meta), ...extra], { encoding: 'utf8' });
    const ok = go('peach-two', 'character');
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(existsSync(join(dir, 'common/character/peach-two.json')));
    const bg = go('sky-backdrop', 'backdrop', 'meta-portrait.json', ['--orientation', 'portrait', '--fit', 'cover']);
    assert.equal(bg.status, 0, bg.stderr);
    const made = JSON.parse(readFileSync(join(dir, 'common/backdrop/sky-backdrop.json'), 'utf8'));
    assert.deepEqual([made.orientation, made.fit], ['portrait', 'cover']);
    assert.equal(run(dir).status, 0);
    const rejected = [
      [go('peach-two'), /既にあります.*--replace/],
      [go('peach', 'effect'), /既にあります/],
      [go('manifest'), /id_reserved_name/],
      [go('con'), /id_reserved_name/],
      [go('no-orientation', 'backdrop'), /orientation_required/],
      [go('bad-genre', '../x'), /--genre/],
    ];
    for (const [r, pattern] of rejected) { assert.equal(r.status, 1); assert.match(r.stderr, pattern); }
    const { files } = listWorks(dir);
    assert.ok(!files.some((f) => ['manifest', 'con', 'no-orientation', 'bad-genre'].includes(f.name)));
    assert.equal(files.filter((f) => ['peach', 'peach-two'].includes(f.name)).length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('add-item: --replace の引数（値なし・--meta 不要・併用不可・重複は拒否）', () => {
  const base = ['--replace', '--from', 'x', '--id', 'a', '--genre', 'prop'];
  assert.deepEqual(parseArgs(base), { replace: true, from: 'x', id: 'a', genre: 'prop' });
  for (const f of ['meta', 'orientation', 'fit', 'author']) assert.throws(() => parseArgs([...base, `--${f}`, 'v']), new RegExp(`--${f} は併用できません`));
  assert.throws(() => parseArgs([...base, '--replace']), /不正/);
  assert.throws(() => parseArgs([...base, 'true']), /不正/);
  assert.throws(() => parseArgs(['--replace', '--from', 'x', '--id', 'a']), /--genre が必要/);
});

/** --replace の CLI を動かす作業用コピー。prop/work に、任意の欄を持つ図形の作品を置く */
function replaceSandbox() {
  const dir = sandbox();
  const old = {
    schema: 'kneiro-asset/1', id: 'work', kind: 'shape_composite', title: same('桃'), tags: tagDict(same('x'), ORIENTATION_WORDS.portrait),
    keywords: keywords('もも'), orientation: 'portrait', fit: 'cover', author: 'someone', license: 'CC0-1.0', created: '2026-01-02',
    kneiro_cli_min: '1.0.0', duration_ms: 7000, ops: composite().ops,
  };
  old.ops.ops[0].start_time_ms = 0;
  old.ops.ops[0].end_time_ms = 7000;
  put(dir, 'common/prop/work.json', old);
  const art = { ...clone(composite().ops.ops[0]), start_time_ms: 9000, end_time_ms: 12000 };
  art.parts = art.parts.slice(0, 1);
  const go = (op, { id = 'work', genre = 'prop', extra = [] } = {}) => {
    put(dir, 'in.json', { version: 1, ops: [op] });
    return spawnSync(process.execPath, [join(dir, 'scripts/add-item.mjs'), '--replace', '--from', join(dir, 'in.json'), '--id', id, '--genre', genre, ...extra], { encoding: 'utf8' });
  };
  const text = () => readFileSync(join(dir, 'common/prop/work.json'), 'utf8');
  return { dir, old, art, go, text };
}

test('add-item --replace: 絵・尺・kind だけを差し替え、他の欄と欄の順は残す', () => {
  const { dir, old, art, go, text } = replaceSandbox();
  try {
    assert.deepEqual(check(old), []);
    const r = go(art);
    assert.equal(r.status, 0, r.stderr);
    const made = JSON.parse(text());
    assert.deepEqual(Object.keys(made), Object.keys(old));
    assert.deepEqual(made, { ...old, ops: { version: 1, ops: [{ ...art, start_time_ms: 0, end_time_ms: 7000 }] } });
    assert.match(r.stdout, /差し替え: common\/prop\/work\.json（shape_composite・7000ms → shape_composite・7000ms）/);

    const longer = go(art, { extra: ['--duration-ms', '3000'] });
    assert.equal(longer.status, 0, longer.stderr);
    assert.equal(JSON.parse(text()).duration_ms, 3000);
    assert.equal(JSON.parse(text()).ops.ops[0].end_time_ms, 3000);

    const single = go(clone(shape().ops.ops[0]));
    assert.equal(single.status, 0, single.stderr);
    assert.equal(JSON.parse(text()).kind, 'shape');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('add-item --replace: --index で選ぶ・線は line_composite にできる・効果音の尺は実測', () => {
  const { dir, old, art, go, text } = replaceSandbox();
  try {
    put(dir, 'two.json', { version: 1, ops: [clone(shape().ops.ops[0]), art] });
    const picked = spawnSync(process.execPath, [join(dir, 'scripts/add-item.mjs'), '--replace', '--from', join(dir, 'two.json'), '--id', 'work', '--genre', 'prop', '--index', '1'], { encoding: 'utf8' });
    assert.equal(picked.status, 0, picked.stderr);
    assert.equal(JSON.parse(text()).kind, 'shape_composite');

    put(dir, 'common/prop/work.json', { ...line(), id: 'work' });
    const { op, start_time_ms, end_time_ms, line_id, output, ...part } = line().ops.ops[0];
    const lines = go({ op: 'add_line_composite', start_time_ms: 0, parts: [part] });
    assert.equal(lines.status, 0, lines.stderr);
    assert.equal(JSON.parse(text()).kind, 'line_composite');

    put(dir, 'common/prop/work.json', { ...sound(), id: 'work', duration_ms: 9999 });
    const heard = go(clone(sound().ops.ops[0]), { extra: ['--duration-ms', '3000'] });
    assert.equal(heard.status, 0, heard.stderr);
    assert.equal(JSON.parse(text()).duration_ms, sound().duration_ms);

    put(dir, 'common/prop/work.json', { ...old, created: null });
    assert.match(go(art).stderr, /引き継ぐ欄がありません: created/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('add-item --replace: 対象なし・genre 違い・系統違い・検査に落ちる内容・大きすぎる内容は、何も変えない', () => {
  const { dir, art, go, text } = replaceSandbox();
  try {
    const before = text();
    const rejected = [
      [go(art, { id: 'no-such' }), /の作品はありません/],
      [go(art, { genre: 'effect' }), /--genre effect と違います/],
      [go(clone(line().ops.ops[0])), /系統が違います/],
      [go(clone(sound().ops.ops[0])), /系統が違います/],
      [go({ ...art, parts: [] }), /検査に通りません/],
      [go({ ...art, pad: 'a'.repeat(ITEM_MAX_BYTES) }), /item_too_large/],
    ];
    for (const [r, pattern] of rejected) { assert.equal(r.status, 1); assert.match(r.stderr, pattern); }
    assert.equal(text(), before);
    assert.ok(!existsSync(join(dir, 'common/prop/no-such.json')) && !existsSync(join(dir, 'common/effect/work.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('add-item --replace: 既存が壊れていても直せる。読めない・必須の欄が無いときは拒否', () => {
  const { dir, old, art, go, text } = replaceSandbox();
  try {
    put(dir, 'common/prop/work.json', { ...old, ops: { version: 1, ops: [] } });
    const fixed = go(art);
    assert.equal(fixed.status, 0, fixed.stderr);
    assert.equal(JSON.parse(text()).ops.ops.length, 1);

    for (const field of ['kind', 'title', 'tags', 'author', 'created', 'duration_ms']) {
      const broken = { ...old };
      delete broken[field];
      put(dir, 'common/prop/work.json', broken);
      const before = text();
      const r = go(art);
      assert.equal(r.status, 1, field);
      assert.match(r.stderr, new RegExp(`引き継ぐ欄がありません: ${field}`));
      assert.equal(text(), before);
    }
    put(dir, 'common/prop/work.json', '{not json');
    const r = go(art);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /work\.json を読めません/);
    assert.equal(text(), '{not json');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** 作品ファイルを空白で埋めてちょうど bytes バイトにする */
const padded = (item, bytes) => {
  const text = JSON.stringify(item);
  return text + ' '.repeat(bytes - Buffer.byteLength(text, 'utf8'));
};

test('作品ファイルは 200KB ちょうどまで合格し、1バイト超えると build-index が何も書かず失敗する', () => {
  const dir = sandbox();
  try {
    assert.equal(ITEM_MAX_BYTES, 204800);
    put(dir, 'common/prop/peach.json', padded(peach(), ITEM_MAX_BYTES));
    assert.equal(run(dir).status, 0);
    const before = readFileSync(join(dir, 'common/manifest.json'), 'utf8');
    put(dir, 'common/prop/peach.json', padded(peach(), ITEM_MAX_BYTES + 1));
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /peach\.json: item_too_large/);
    assert.equal(readFileSync(join(dir, 'common/manifest.json'), 'utf8'), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('目録の上限はバイト数 1MB・1000件ちょうどまで合格', () => {
  assert.deepEqual([MANIFEST_MAX_BYTES, MANIFEST_MAX_ITEMS], [1048576, 1000]);
  assert.deepEqual(checkManifestSize('a'.repeat(MANIFEST_MAX_BYTES), MANIFEST_MAX_ITEMS), []);
  assert.deepEqual(checkManifestSize('a'.repeat(MANIFEST_MAX_BYTES + 1), MANIFEST_MAX_ITEMS), ['manifest_too_large']);
  assert.deepEqual(checkManifestSize('a', MANIFEST_MAX_ITEMS + 1), ['manifest_too_many_items']);
  // 文字数でなく UTF-8 のバイト数で数える
  assert.deepEqual(checkManifestSize('あ'.repeat(Math.floor(MANIFEST_MAX_BYTES / 3) + 1), 1), ['manifest_too_large']);
});

/** 生成物の内容（何も書かないことの確認に使う） */
const outputsOf = (dir) => ['common/manifest.json', 'index.html', 'index/index.json', 'index/ja/1.json'].map((p) => readFileSync(join(dir, p), 'utf8'));
/** ある言語の全分割ファイルの内容をつないだ文字列（作品が500件を超えると分割が増える） */
const indexText = (dir, lang) => JSON.parse(readFileSync(join(dir, 'index/index.json'), 'utf8')).languages[lang].map((p) => readFileSync(join(dir, 'index', p.path), 'utf8')).join('');
const addWorks = (dir, n) => {
  const ids = Array.from({ length: n }, (_, i) => `zz-${String(i).padStart(4, '0')}`);
  for (const id of ids) put(dir, `common/prop/${id}.json`, { ...peach(), id });
  return ids;
};

test('旧一覧は manifest-ids.txt の id だけを載せ、全件は index/ に載せる', () => {
  const dir = sandbox();
  try {
    const before = readFileSync(join(dir, 'common/manifest.json'), 'utf8');
    addWorks(dir, 1);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dir, 'common/manifest.json'), 'utf8'), before);
    assert.match(r.stdout, /旧一覧に載らない作品 \d+ 件/);
    assert.equal(Number(/載らない作品 (\d+) 件/.exec(r.stdout)[1]), listWorks(dir).files.length - fixedIds().length);
    assert.ok(indexText(dir, 'ja').includes('"zz-0000"'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('固定 id の一覧の誤りは何も書かず失敗し、書式の揺れと500件は通る', () => {
  const dir = sandbox();
  try {
    assert.deepEqual([FIXED_IDS_MAX, FIXED_IDS_FILE], [500, 'manifest-ids.txt']);
    const ids = addWorks(dir, FIXED_IDS_MAX + 1);
    const before = outputsOf(dir);
    const cases = [[ids.join('\n'), /too_many_ids/], [[ids[0], ids[0]].join('\n'), /duplicate/], ['no-such-work\n', /no_such_work no-such-work/], [undefined, /manifest-ids\.txt: not_found/]];
    for (const [text, expected] of cases) {
      if (text === undefined) unlinkSync(join(dir, 'manifest-ids.txt'));
      else put(dir, 'manifest-ids.txt', text);
      const r = run(dir);
      assert.equal(r.status, 1, String(expected));
      assert.match(r.stderr, expected);
      assert.deepEqual(outputsOf(dir), before, String(expected));
    }
    // BOM・CRLF・空行・末尾改行なし
    put(dir, 'manifest-ids.txt', '\uFEFF' + ids.slice(0, FIXED_IDS_MAX).join('\r\n\r\n'));
    const ok = run(dir);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(readFileSync(join(dir, 'common/manifest.json'), 'utf8')).items.length, FIXED_IDS_MAX);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('index/ は言語ごとに id 順で500件ずつに分け、その言語と en の語だけを持つ', () => {
  const dir = sandbox();
  try {
    addWorks(dir, 1001);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    const total = listWorks(dir).files.length;
    const top = JSON.parse(readFileSync(join(dir, 'index/index.json'), 'utf8'));
    assert.deepEqual([top.schema, top.count, Object.keys(top.languages)], ['kneiro-asset-index/1', total, LANGS]);
    for (const l of LANGS) {
      const parts = top.languages[l];
      const counts = Array.from({ length: Math.ceil(total / 500) }, (_, n) => Math.min(500, total - n * 500));
      assert.ok(counts.length >= 3);
      assert.deepEqual(parts.map((p) => p.path), counts.map((_, n) => `${l}/${n + 1}.json`));
      assert.deepEqual(parts.map((p) => p.count), counts);
      const all = parts.flatMap((p) => {
        const text = readFileSync(join(dir, 'index', p.path), 'utf8');
        assert.equal(createHash('sha256').update(text).digest('hex'), p.sha256);
        const json = JSON.parse(text);
        assert.equal(json.schema, 'kneiro-asset-index-part/1');
        assert.equal(json.items.length, p.count);
        assert.equal(text.trimEnd().split('\n').length, p.count + 2); // 1項目1行
        return json.items;
      });
      assert.deepEqual(all.map((i) => i.id), all.map((i) => i.id).sort());
      const p = all.find((i) => i.id === 'peach');
      const keys = l === 'en' ? ['en'] : [l, 'en'];
      for (const field of ['title', 'tags', 'keywords']) assert.deepEqual(Object.keys(p[field]), keys, `${l} ${field}`);
      assert.deepEqual([p.path, p.license], ['prop/peach.json', 'CC0-1.0']);
    }
    assert.equal(run(dir, ['--check']).status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('index/ の分割ファイルは 1MB ちょうどまで合格', () => {
  assert.equal(INDEX_PART_MAX_BYTES, 1048576);
  assert.deepEqual(checkIndexPartSize('a'.repeat(INDEX_PART_MAX_BYTES)), []);
  assert.deepEqual(checkIndexPartSize('a'.repeat(INDEX_PART_MAX_BYTES + 1)), ['index_part_too_large']);
});

test('index/ の親は 64KB ちょうどまで合格', () => {
  assert.equal(INDEX_MAX_BYTES, 65536);
  assert.deepEqual(checkIndexSize('a'.repeat(INDEX_MAX_BYTES)), []);
  assert.deepEqual(checkIndexSize('a'.repeat(INDEX_MAX_BYTES + 1)), ['index_too_large']);
});

test('index/ は1言語20分割まで。21分割は生成の問題にする', () => {
  assert.equal(INDEX_MAX_PARTS, 20);
  const make = (count) => makeIndex(Array.from({ length: count }, (_, i) => ({ id: `w${i}` })), new Map(), { sha256: 'x' });
  assert.deepEqual(make(10_000).problems, []);
  assert.deepEqual(make(10_001).problems, LANGS.map((l) => `index/${l}: index_too_many_parts`));
});

test('--check は index/ の古い・不足・余分を失敗にし、再生成で余分を消す', () => {
  const dir = sandbox();
  try {
    assert.equal(run(dir, ['--check']).status, 0);
    const breaks = [
      [() => put(dir, 'index/ja/1.json', '{}'), /STALE index\/ja\/1\.json/],
      [() => unlinkSync(join(dir, 'index/de/1.json')), /STALE index\/de\/1\.json/],
      [() => put(dir, 'index/ja/99.json', '{}'), /STALE index\/ja\/99\.json（不要なファイル/],
    ];
    for (const [damage, expected] of breaks) {
      damage();
      const r = run(dir, ['--check']);
      assert.equal(r.status, 1, String(expected));
      assert.match(r.stderr, expected);
      // --check は書きも消しもしない
      if (String(expected).includes('ja\\/1')) assert.equal(readFileSync(join(dir, 'index/ja/1.json'), 'utf8'), '{}');
      if (String(expected).includes('99')) assert.ok(existsSync(join(dir, 'index/ja/99.json')));
      assert.equal(run(dir).status, 0);
      assert.equal(run(dir, ['--check']).status, 0, String(expected));
    }
    assert.ok(!existsSync(join(dir, 'index/ja/99.json')));
    // 生成物の名前でないファイルは消さずに失敗する
    put(dir, 'index/ja/note.txt', 'x');
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /index\/ja\/note\.txt: unexpected_file/);
    assert.ok(existsSync(join(dir, 'index/ja/note.txt')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** 合成した作品だけを置く（実データの量に左右されない）。author は長さを検査しないので大きさの詰め物にする */
const onlyWorks = (dir, n, pad) => {
  rmSync(join(dir, 'common/prop'), { recursive: true });
  for (const g of GENRES.filter((g) => g !== 'prop')) rmSync(join(dir, 'common', g), { recursive: true, force: true });
  const ids = addWorks(dir, n);
  for (const id of ids) put(dir, `common/prop/${id}.json`, { ...peach(), id, author: 'a'.repeat(pad) });
  return ids;
};

test('旧一覧が90万バイトを超えると警告し、失敗にはしない', () => {
  const dir = sandbox();
  try {
    assert.equal(MANIFEST_WARN_BYTES, 900000);
    const ids = onlyWorks(dir, 6, 155_000);
    put(dir, 'manifest-ids.txt', ids.slice(0, 5).join('\n'));
    const quiet = run(dir);
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.doesNotMatch(quiet.stderr, /WARN/);
    put(dir, 'manifest-ids.txt', ids.join('\n'));
    const warned = run(dir);
    assert.equal(warned.status, 0, warned.stderr);
    assert.match(warned.stderr, /WARN common\/manifest\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('分割ファイルが 1MB を超えると、build-index は何も書かず失敗する', () => {
  const dir = sandbox();
  try {
    const before = outputsOf(dir);
    onlyWorks(dir, 8, 140_000);
    put(dir, 'manifest-ids.txt', '');
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /index\/ja\/1\.json: index_part_too_large/);
    assert.deepEqual(outputsOf(dir), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('旧一覧が 1MB を超えると、build-index は何も書かず失敗する', () => {
  const dir = sandbox();
  try {
    const before = outputsOf(dir);
    // 旧一覧は8言語の語を持つので、分割ファイル（その言語と en）より先に上限を超える
    put(dir, 'manifest-ids.txt', onlyWorks(dir, 240, 3000).join('\n'));
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /manifest_too_large/);
    assert.doesNotMatch(r.stderr, /index_part_too_large/);
    assert.deepEqual(outputsOf(dir), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('add-item は 200KB ちょうどまで書き、超える作品は書かない', () => {
  const dir = sandbox();
  try {
    put(dir, 'meta.json', META());
    // op 直下の余分な文字列は意味検査を通るので、作品ファイルの大きさだけを変えられる
    const go = (id, pad) => {
      put(dir, `${id}.ops.json`, { version: 1, ops: [{ ...clone(composite().ops.ops[0]), pad: 'a'.repeat(pad) }] });
      return spawnSync(process.execPath, [join(dir, 'scripts/add-item.mjs'), '--from', join(dir, `${id}.ops.json`), '--id', id, '--genre', 'prop', '--meta', join(dir, 'meta.json')], { encoding: 'utf8' });
    };
    const size = (id) => readFileSync(join(dir, `common/prop/${id}.json`)).length;
    assert.equal(go('pad-a', 0).status, 0);
    const room = ITEM_MAX_BYTES - size('pad-a'); // id の長さは同じなので、増やせる量はそのまま pad の長さ
    assert.equal(go('pad-b', room).status, 0);
    assert.equal(size('pad-b'), ITEM_MAX_BYTES);
    const over = go('pad-c', room + 1);
    assert.equal(over.status, 1);
    assert.match(over.stderr, /item_too_large/);
    assert.ok(!existsSync(join(dir, 'common/prop/pad-c.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('全初期作品の license は CC0-1.0', () => {
  const { items } = collect(ROOT, kit);
  assert.ok(items.every((i) => i.license === 'CC0-1.0'));
});

test('index.html の先頭コメント（header）に権利表示とMIT全文が入る（単体で保存されても残る）', () => {
  const html = makeHtml(ROOT, KIT_META());
  // フッターなど本文の文言で満たされないよう、<html> より前の header コメントだけを検査する
  const header = html.slice(0, html.indexOf('<html'));
  for (const needle of ['Copyright (c) ChronoVis Software', 'LICENSE-VIEWER.txt', 'CC0-1.0', 'index/**', 'perfect-freehand', 'MIT License - Copyright (c) 2021 Stephen Ruiz Ltd', 'Permission is hereby granted', 'The above copyright notice and this permission notice shall be included', 'THE SOFTWARE IS PROVIDED "AS IS"']) {
    assert.ok(header.includes(needle), `header に無い: ${needle}`);
  }
  assert.doesNotMatch(html, /unreleased/);
});
