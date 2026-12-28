// check-bad-words.mjs のテスト。架空の語の小さな一覧を使い、通信しない。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS } from '../lib.mjs';
import { LISTS, parseArgs, run } from '../check-bad-words.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../check-bad-words.mjs');
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** 一覧の中身。ここに無い一覧は、どの作品にも当たらない1語 */
const BODIES = {
  'ldnoobw-en': 'zorb\nflim flam\nq$$\nv\'v\n',
  'ldnoobwv2-en': 'plonk\n',
  'ldnoobw-es': 'grux\n',
  'ldnoobwv2-ja': 'ぬぺ\nぽ\n',
  'ldnoobwv2-de': 'ぬぺ\n',
  'ldnoobwv2-ko': '끄뜨\n',
  'ldnoobwv2-zh': '丒专\n',
  'ldnoobw-pt': 'brux\n',
  'ldnoobw-ar': 'ززط\n',
};
const lists = LISTS.map((l) => {
  const body = BODIES[`${l.source}-${l.lang}`] ?? 'nomatch\n';
  return { ...l, sha256: sha(body), body };
});

const all = (v) => Object.fromEntries(LANGS.map((l) => [l, v]));
const HEADER = '言語\t語\t理由\n';

/** words は { 言語: 題名の語 }。ほかの言語は当たらない語 */
function setup(t, words = {}, { allow = HEADER, keywords } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'kassets-bad-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  const dir = join(base, 'lists');
  mkdirSync(join(root, 'common/prop'), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  mkdirSync(dir);
  writeFileSync(join(root, 'scripts/bad-words-allow.tsv'), allow);
  const item = { title: { ...all('ok'), ...words }, tags: all(['ok']), ...(keywords ? { keywords } : {}) };
  writeFileSync(join(root, 'common/prop/ball.json'), JSON.stringify(item));
  for (const l of lists) writeFileSync(join(dir, l.file), l.body);
  const check = (...argv) => run(['--lists', dir, ...argv], { root, lists });
  return { base, root, dir, check };
}
/** 当たりの [言語, 語, 一覧の語, 一覧名] */
const hitsOf = async (check) => (await check()).lines.slice(0, -1).map((l) => l.split('\t').slice(1));

test('引数の誤りは拒否する', () => {
  for (const argv of [[], ['x'], ['--lists'], ['--lists', '--fetch'], ['--fetch'], ['--lists', 'a', '--lists', 'b'], ['--lists', 'a', '--fetch', '--fetch']]) assert.throws(() => parseArgs(argv), JSON.stringify(argv));
  assert.deepEqual(parseArgs(['--lists', 'a', '--fetch']), { lists: 'a', fetch: true });
});

test('一覧は8言語×2の16件で、sha256 がある', () => {
  assert.equal(LISTS.length, 16);
  for (const l of LISTS) assert.match(l.sha256, /^[0-9a-f]{64}$/, l.file);
  assert.equal(new Set(LISTS.map((l) => l.file)).size, 16);
});

test('当たりが無ければ 0。要約に件数が出る', async (t) => {
  const { check } = setup(t);
  const r = await check();
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['作品1・語8・一覧16（sha 一致）・確認済みで除いた 0']);
});

test('単語一致は大文字小文字・全角・区切りの違いを吸収し、語の一部には当てない', async (t) => {
  for (const word of ['ZORB', 'ｚｏｒｂ', 'big zorb hat', 'zorb-hat', ':zorb:', '(zorb)', 'zorb:hat', 'q$$', "zorb's hat", 'zorb’s', "'zorb'", 'zorbポーズ', 'zorb하는', 'zorb表情', 'zorb2']) {
    const { check } = setup(t, { en: word });
    assert.equal((await check()).code, 1, word);
  }
  for (const word of ['flim-flam', 'a flim flam']) {
    const { check } = setup(t, { en: word });
    assert.deepEqual(await hitsOf(check), [['en', word, 'flim flam', 'ldnoobw-en']]);
  }
  for (const word of ['zorbit', 'flim', 'flam flim', 'q']) {
    const { check } = setup(t, { en: word });
    assert.equal((await check()).code, 0, word);
  }
});

test('部分一致は ja・ko・zh-TW だけで、一覧の語が2文字以上のとき', async (t) => {
  assert.deepEqual(await hitsOf(setup(t, { ja: 'あぬぺい' }).check), [['ja', 'あぬぺい', 'ぬぺ', 'ldnoobwv2-ja']]);
  assert.equal((await setup(t, { ja: 'あぽい' }).check()).code, 0);
  assert.equal((await setup(t, { de: 'あぬぺい' }).check()).code, 0);
});

test('他の言語の語には LDNOOBW の en だけを当てる', async (t) => {
  assert.deepEqual(await hitsOf(setup(t, { es: 'zorb' }).check), [['es', 'zorb', 'zorb', 'ldnoobw-en']]);
  assert.equal((await setup(t, { es: 'plonk' }).check()).code, 0);
  assert.equal((await setup(t, { en: 'plonk' }).check()).code, 1);
  assert.equal((await setup(t, { en: 'grux' }).check()).code, 0);
});

test('英字でない語も、記号やアポストロフィで区切って当てる', async (t) => {
  for (const word of ['(ززط)', 'ززط:ا', "ززط'ا"]) assert.equal((await setup(t, { ar: word }).check()).code, 1, word);
  // アポストロフィを含む一覧の語は、ほかの記号に囲まれていても当てる
  assert.equal((await setup(t, { en: "(v'v)" }).check()).code, 1);
});

test('tags と keywords も見る', async (t) => {
  const { check } = setup(t, {}, { keywords: { ...all(['ok']), es: ['grux'] } });
  assert.deepEqual(await hitsOf(check), [['es', 'grux', 'grux', 'ldnoobw-es']]);
});

test('確認済みの表の (言語, 語) は除いて件数を出す。別の言語・別の語は除かない', async (t) => {
  const allow = `${HEADER}en\tzorb\t理由\n`;
  const ok = await setup(t, { en: 'zorb' }, { allow }).check();
  assert.equal(ok.code, 0);
  assert.match(ok.lines.at(-1), /確認済みで除いた 1$/);
  assert.equal((await setup(t, { es: 'zorb' }, { allow }).check()).code, 1);
  assert.equal((await setup(t, { en: 'big zorb' }, { allow }).check()).code, 1);
});

test('検査できないときは失敗する（当たりなしにしない）', async (t) => {
  const broken = [
    ['表の見出し', (s) => writeFileSync(join(s.root, 'scripts/bad-words-allow.tsv'), 'en\tzorb\tx\n')],
    ['表の列', (s) => writeFileSync(join(s.root, 'scripts/bad-words-allow.tsv'), `${HEADER}en\tzorb\n`)],
    ['表が無い', (s) => rmSync(join(s.root, 'scripts/bad-words-allow.tsv'))],
    ['一覧が無い', (s) => rmSync(join(s.dir, lists[3].file))],
    ['一覧の改変', (s) => writeFileSync(join(s.dir, lists[3].file), 'x\n')],
    ['作品0件', (s) => rmSync(join(s.root, 'common/prop/ball.json'))],
    ['壊れた作品', (s) => writeFileSync(join(s.root, 'common/prop/ball.json'), '{')],
    ['言語の欠け', (s) => writeFileSync(join(s.root, 'common/prop/ball.json'), JSON.stringify({ title: { en: 'ok' }, tags: all(['ok']) }))],
    ['keywords の言語の欠け', (s) => writeFileSync(join(s.root, 'common/prop/ball.json'), JSON.stringify({ title: all('ok'), tags: all(['ok']), keywords: { en: ['ok'] } }))],
    ['想定外の置き場所', (s) => writeFileSync(join(s.root, 'common/prop/note.txt'), 'x')],
  ];
  for (const [name, breakIt] of broken) {
    const s = setup(t);
    breakIt(s);
    await assert.rejects(s.check(), name);
  }
});

test('ko・zh-TW の部分一致と、pt-BR・zh-TW・ar・ko の自言語の一覧', async (t) => {
  for (const [lang, word, list] of [
    ['ko', '아끄뜨아', 'ldnoobwv2-ko'], ['zh-TW', '大丒专大', 'ldnoobwv2-zh'], ['ko', '끄뜨', 'ldnoobwv2-ko'],
    ['pt-BR', 'brux', 'ldnoobw-pt'], ['ar', 'ززط', 'ldnoobw-ar'],
  ]) assert.deepEqual((await hitsOf(setup(t, { [lang]: word }).check)).map((h) => h[3]), [list], `${lang} ${word}`);
});

test('tags だけの当たりと、2件目の作品の当たりを落とさない', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.root, 'common/prop/cup.json'), JSON.stringify({ title: all('ok'), tags: { ...all(['ok']), es: ['grux'] } }));
  const r = await s.check();
  assert.equal(r.code, 1);
  assert.deepEqual(r.lines.slice(0, -1), ['cup\tes\tgrux\tgrux\tldnoobw-es']);
  assert.match(r.lines.at(-1), /^作品2・/);
});

test('git で確かめられないときは取得しない。GIT_DIR の指定に左右されない', async (t) => {
  const { base, root } = setup(t);
  const seen = [];
  const go = (dir) => run(['--lists', dir, '--fetch'], { root, lists, fetchImpl: fakeFetch((l) => l.body, seen) });
  const set = (name, value) => {
    const old = process.env[name];
    process.env[name] = value;
    return () => { if (old === undefined) delete process.env[name]; else process.env[name] = old; };
  };
  let restore = set('PATH', join(base, 'none'));
  try { await assert.rejects(go(join(base, 'out')), /確かめられません/); } finally { restore(); }
  assert.equal(spawnSync('git', ['init', '-q', base]).status, 0);
  restore = set('GIT_DIR', join(base, 'none'));
  try { await assert.rejects(go(join(base, 'out2')), /git の管理下です/); } finally { restore(); }
  assert.deepEqual(seen, []);
});

test('取得先のフォルダに置かれた git.exe は実行しない', { skip: process.platform !== 'win32' && 'Windows だけの挙動' }, async (t) => {
  const { base, root, dir } = setup(t);
  // git でない実行ファイルを git.exe の名前で置く（実行されると失敗する）
  copyFileSync(join(process.env.SystemRoot, 'System32/whoami.exe'), join(base, 'git.exe'));
  const old = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  try {
    assert.equal((await run(['--lists', dir, '--fetch'], { root, lists })).code, 0);
    assert.equal((await run(['--lists', join(base, 'new'), '--fetch'], { root, lists, fetchImpl: fakeFetch((l) => l.body, []) })).code, 0);
  } finally {
    if (old !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = old;
  }
});

test('コマンドは、当たりがあると終了コード1、なければ0', (t) => {
  // コマンドは一覧の差し替えができないので、scripts を写して架空の一覧の sha256 に書き換える
  const s = setup(t, { en: 'zorb' });
  copyFileSync(join(dirname(SCRIPT), 'lib.mjs'), join(s.root, 'scripts/lib.mjs'));
  const table = lists.map((l) => `  '${l.source}-${l.lang}': '${l.sha256}',`).join('\n');
  const script = join(s.root, 'scripts/check-bad-words.mjs');
  writeFileSync(script, readFileSync(SCRIPT, 'utf8').replace(/const SHA256 = \{[\s\S]*?\n\};/, () => `const SHA256 = {\n${table}\n};`));
  const cli = () => spawnSync(process.execPath, [script, '--lists', s.dir], { encoding: 'utf8' });
  const hit = cli();
  assert.equal(hit.status, 1, hit.stderr);
  assert.match(hit.stdout, /^ball\ten\tzorb\t/);
  writeFileSync(join(s.root, 'scripts/bad-words-allow.tsv'), `${HEADER}en\tzorb\t理由\n`);
  assert.equal(cli().status, 0);
});

const fakeFetch = (bodyOf, seen) => async (url) => {
  seen.push(url);
  const body = bodyOf(lists.find((l) => l.url === url));
  return body === undefined ? new Response('', { status: 404 }) : new Response(body);
};

test('--fetch は無い一覧だけを取得する。sha256 が違えば保存しない', async (t) => {
  const { root, dir } = setup(t);
  rmSync(join(dir, lists[0].file));
  rmSync(join(dir, lists[1].file));
  const go = (bodyOf, seen) => run(['--lists', dir, '--fetch'], { root, lists, fetchImpl: fakeFetch(bodyOf, seen) });
  await assert.rejects(go(() => 'other\n', []), /sha256/);
  assert.equal(existsSync(join(dir, lists[0].file)), false);
  await assert.rejects(go(() => undefined, []), /HTTP 404/);
  const seen = [];
  assert.equal((await go((l) => l.body, seen)).code, 0);
  assert.deepEqual(seen, [lists[0].url, lists[1].url]);
  assert.equal(readFileSync(join(dir, lists[0].file), 'utf8'), lists[0].body);
});

test('--fetch は git の管理下への取得を拒む（まだ無いフォルダも）', async (t) => {
  const { base, root } = setup(t);
  assert.equal(spawnSync('git', ['init', '-q', base]).status, 0);
  const seen = [];
  for (const dir of [join(base, 'lists'), join(base, 'new/deep'), join(base, '.git')]) {
    await assert.rejects(run(['--lists', dir, '--fetch'], { root, lists, fetchImpl: fakeFetch((l) => l.body, seen) }), /git の管理下です/, dir);
  }
  assert.deepEqual(seen, []);
});

test('コマンドは、検査できないとき終了コード2', (t) => {
  const { dir } = setup(t);
  for (const argv of [[], ['--lists', join(dir, 'none')], ['--lists', dir]]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });
    assert.equal(r.status, 2, argv.join(' '));
    assert.match(r.stderr, /検査できませんでした/);
    assert.equal(r.stdout, '');
  }
});
