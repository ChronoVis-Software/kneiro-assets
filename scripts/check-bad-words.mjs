#!/usr/bin/env node
// 作品の題名・タグ・keywords を公開の卑語リスト（LDNOOBW・LDNOOBW V2）でふるう（Node 標準のみ。通信は --fetch だけ）。
// 使い方と拾えないものは README.md。終了コードは 0=未確認の当たりなし、1=あり、2=検査できなかった。
// 一覧はリポジトリに置かず、外のフォルダへ固定した commit から取得して手元で使う。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS, listWorks, startedDirectly } from './lib.mjs';

const OWN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// commit を上げるときは sha256 を取り直し、scripts/bad-words-allow.tsv を全件見直す
const RAW = 'https://raw.githubusercontent.com';
const SOURCES = {
  ldnoobw: { url: (l) => `${RAW}/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words/5faf2ba42d7b1c0977169ec3611df25a3c08eb13/${l}` },
  ldnoobwv2: { url: (l) => `${RAW}/LDNOOBWV2/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words_V2/e2f7430cde6fcc755eca7243d5cf46fc0766ff29/data/${l}.txt` },
};
/** 作品の言語 → 一覧の言語 */
const LIST_LANG = { ja: 'ja', en: 'en', ar: 'ar', de: 'de', es: 'es', ko: 'ko', 'pt-BR': 'pt', 'zh-TW': 'zh' };
const SHA256 = {
  'ldnoobw-ja': 'f83c4d0843ea6474c17bf171edd72b616b3af403f8613f2cde1bd841faf6f316',
  'ldnoobw-en': 'af851ecef1d5f212caba17339b12ac39cc2fef7d78c74876f67237644fcee8bd',
  'ldnoobw-ar': '23dbd9c55257bf2a4965f46664dc7eac04b61ff4eb3571e41f7e964c7c3ed96b',
  'ldnoobw-de': 'ebe44d7772897390e27f7bec412fdcdf0efc294e4db157f8487c4cd8d4fabd55',
  'ldnoobw-es': '073334261cc2e7c08339faefd2f19f9623e8240a0ac18fe2a26c368b897496ce',
  'ldnoobw-ko': '0dd4b74ffea6e3bb35d658e6d8262b53ee99281eaa48ecb515a2065bfcc7f69d',
  'ldnoobw-pt': '05ef524b0bb7f83f87257f6ec4dabf70e16b8bb6930f769fb93deaf608ff196d',
  'ldnoobw-zh': 'a1d9aa037c8b039ef3b40148b3364ce2ca62ce4a955b7082a16ad99f6cbd1bc0',
  'ldnoobwv2-ja': '6438691083ed13e24d4475150279eb34100559f5afc66b1078d964883632487b',
  'ldnoobwv2-en': '49fe4672510350b1756b3fdf5c69db41625a41f3ba48740d2b9100c2d49c9d36',
  'ldnoobwv2-ar': '781630cdbd8e22458f17faf95b5ee2cadc115af65d3d580e15a4992df176b537',
  'ldnoobwv2-de': '50d2f5018c14d634cd2d66671ee80d147680fe9d06dd32e67b4888c5d56b3310',
  'ldnoobwv2-es': '518d520fd96f24138fedc7057daeb4cf63944b6eee4c963b9c92fb97a616f7ee',
  'ldnoobwv2-ko': '904fa64a4f3780f951f8c413af1d1d7ad219b3f8d779b43bf520f4eea99d6d8b',
  'ldnoobwv2-pt': '56c7510261a8f87adcbe1ca23c01b3edc702eb3103ed42976244d66ffa50be65',
  'ldnoobwv2-zh': 'e55105ecda291685a54971d15ca8e573fc51c39328b879ad220494ef61e4347f',
};
export const LISTS = Object.keys(SOURCES).flatMap((source) => Object.values(LIST_LANG).map((lang) => ({
  source,
  lang,
  file: `${source}-${lang}.txt`,
  url: SOURCES[source].url(lang),
  sha256: SHA256[`${source}-${lang}`],
})));
/** 語の区切りが無い言語は部分一致でも見る（一覧側が2文字以上の語） */
const SUBSTRING_LANGS = ['ja', 'ko', 'zh-TW'];

export function parseArgs(argv) {
  const opts = { lists: undefined, fetch: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lists' && opts.lists === undefined) {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error('--lists に値がありません');
      opts.lists = v;
    } else if (a === '--fetch' && !opts.fetch) opts.fetch = true;
    else throw new Error(`知らない引数か、二重の指定です: ${a}`);
  }
  if (opts.lists === undefined) throw new Error('--lists <一覧を置くフォルダ（git 管理外）> を指定します');
  return opts;
}

/** dir（無ければ実在する親）が git の管理下なら拒否する。git で確かめられないときも失敗にする */
function assertOutsideGit(dir) {
  let at = dir;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  const env = { ...process.env, LC_ALL: 'C' };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  // cwd にせず -C で渡す。Windows は cwd の git.exe を先に実行することがあり、取得先や起動した場所は信頼できないことがあるため（検索先は自分のリポジトリにする）
  const r = spawnSync('git', ['-C', at, 'rev-parse', '--is-inside-work-tree'], { cwd: OWN_ROOT, env, encoding: 'utf8' });
  if (r.status === 0) throw new Error(`取得先が git の管理下です。一覧はリポジトリの外に置きます: ${dir}`);
  if (r.status !== 128 || !r.stderr.includes('not a git repository')) throw new Error(`取得先が git の管理下かを確かめられません: ${r.error?.message ?? r.stderr.trim()}`);
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function fetchMissing(dir, lists, fetchImpl) {
  assertOutsideGit(dir);
  mkdirSync(dir, { recursive: true });
  for (const list of lists) {
    const path = join(dir, list.file);
    if (existsSync(path)) continue;
    let body;
    try {
      const res = await fetchImpl(list.url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw new Error(`一覧を取得できません: ${list.url}: ${e.message}`);
    }
    if (sha256(body) !== list.sha256) throw new Error(`取得した一覧の sha256 が違います（保存していません）: ${list.url}`);
    writeFileSync(`${path}.part`, body);
    renameSync(`${path}.part`, path);
  }
}

/** 全部の一覧の sha256 を照合して読む */
function loadLists(dir, lists) {
  const missing = [];
  const changed = [];
  const loaded = [];
  for (const list of lists) {
    const path = join(dir, list.file);
    if (!existsSync(path)) { missing.push(list.file); continue; }
    const body = readFileSync(path);
    if (sha256(body) !== list.sha256) { changed.push(path); continue; }
    loaded.push({ ...list, entries: body.toString('utf8').replace(/^\uFEFF/, '').split('\n').map((l) => l.trim()).filter(Boolean) });
  }
  if (changed.length) throw new Error(`一覧の sha256 が違います。次のファイルを消して --fetch で取り直します: ${changed.join(', ')}`);
  if (missing.length) throw new Error(`一覧がありません（--fetch で取得します）: ${missing.join(', ')}`);
  return loaded;
}

const norm = (s) => s.normalize('NFKC').toLowerCase().trim();
const split = (s, re) => s.split(re).filter(Boolean);
const PLAIN_SEPARATORS = /[\s\-_・,]+/u;
/** 作品側は、記号でも区切る（アポストロフィを残す方と、それも区切る方）。一覧側は区切ると語が壊れる（a$$ → a）ので使わない */
const SYMBOL_SEPARATORS = /[^\p{L}\p{M}\p{N}'’]+/u;
const ALL_SYMBOL_SEPARATORS = /[^\p{L}\p{M}\p{N}]+/u;
/** 日本語などの文字や数字に接した英字の語（Xポーズ・X2）を取り出す */
const LATIN_RUNS = /\p{Script=Latin}+/gu;

const addTo = (map, key, value) => map.set(key, (map.get(key) ?? new Set()).add(value));

function indexList(list) {
  const tokens = new Map();
  const substrings = new Map();
  for (const entry of list.entries) {
    const key = split(norm(entry), PLAIN_SEPARATORS).join(' ');
    if (key) addTo(tokens, key, entry);
    if ([...norm(entry)].length >= 2) addTo(substrings, norm(entry), entry);
  }
  return { ...list, tokens, substrings };
}

/** 語の連なり（連続する部分）を全部 */
function runs(parts, joiner) {
  const out = [];
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j <= parts.length; j++) out.push(parts.slice(i, j).join(joiner));
  return out;
}

/** 1つの (言語, 語) の当たり。[{ entry, list }] */
function matches(lang, word, indexes) {
  const w = norm(word);
  const splits = [...[PLAIN_SEPARATORS, SYMBOL_SEPARATORS, ALL_SYMBOL_SEPARATORS].map((re) => split(w, re)), w.match(LATIN_RUNS) ?? []];
  const tokenKeys = new Set(splits.flatMap((parts) => runs(parts, ' ')));
  const substringKeys = SUBSTRING_LANGS.includes(lang) ? new Set(runs([...w], '')) : new Set();
  const out = [];
  for (const list of indexes) {
    const own = list.lang === LIST_LANG[lang];
    // en の一覧を他の言語の語にも当てるのは LDNOOBW だけ（V2 は普通の語が多く当たる）
    if (!own && !(list.source === 'ldnoobw' && list.lang === 'en')) continue;
    const found = new Set();
    for (const k of tokenKeys) for (const e of list.tokens.get(k) ?? []) found.add(e);
    if (own) for (const k of substringKeys) for (const e of list.substrings.get(k) ?? []) found.add(e);
    if (found.size) out.push({ entry: [...found].sort().join(' | '), list: `${list.source}-${list.lang}` });
  }
  return out;
}

const isWord = (w) => typeof w === 'string' && w.trim() !== '' && !/[\t\r\n]/.test(w);

/** 作品の語を [言語, 語] の配列にする。欠けた言語や形式の違いは失敗（黙って対象から外さない） */
function wordsOf(item, label) {
  const out = [];
  for (const field of ['title', 'tags', 'keywords']) {
    if (field === 'keywords' && item?.keywords === undefined) continue;
    for (const lang of LANGS) {
      const v = item?.[field]?.[lang];
      const list = field === 'title' ? [v] : v;
      if (!Array.isArray(list) || !list.every(isWord)) throw new Error(`${label}: ${field} の ${lang} が無いか、形式が違います`);
      for (const w of list) out.push([lang, w]);
    }
  }
  return out;
}

/** 全作品の語。"言語\t語" → 作品 id の Set */
function collectWords(root) {
  const { files, problems } = listWorks(root);
  if (problems.length) throw new Error(`作品の置き場所に想定外のものがあります: ${problems.join(', ')}`);
  if (!files.length) throw new Error(`作品が1件もありません: ${join(root, 'common')}`);
  const words = new Map();
  for (const file of files) {
    let item;
    try { item = JSON.parse(readFileSync(file.abs, 'utf8')); } catch (e) { throw new Error(`作品が読めません: ${file.path}: ${e.message}`); }
    for (const [lang, word] of wordsOf(item, file.path)) addTo(words, `${lang}\t${word}`, file.name);
  }
  return { words, works: files.length };
}

/** 確認済みの表（言語・語・理由の TSV。1行目は見出し） */
function loadAllowed(path) {
  const [header, ...rows] = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  if (header !== '言語\t語\t理由') throw new Error(`確認済みの表の見出しが違います: ${path}`);
  const allowed = new Set();
  rows.forEach((row, i) => {
    if (row === '') return;
    const cells = row.split('\t');
    if (cells.length !== 3 || !LANGS.includes(cells[0]) || !cells[1].trim() || !cells[2].trim()) throw new Error(`確認済みの表の ${i + 2} 行目が、言語・語・理由の3列になっていません: ${path}`);
    allowed.add(`${cells[0]}\t${cells[1]}`);
  });
  return allowed;
}

/** lists・fetchImpl・root の差し替えはテスト用（コマンドラインからはできない） */
export async function run(argv, { root = OWN_ROOT, cwd = process.cwd(), lists = LISTS, fetchImpl = fetch } = {}) {
  const opts = parseArgs(argv);
  const dir = resolve(cwd, opts.lists);
  if (opts.fetch) await fetchMissing(dir, lists, fetchImpl);
  const indexes = loadLists(dir, lists).map(indexList);
  const allowed = loadAllowed(join(root, 'scripts', 'bad-words-allow.tsv'));
  const { words, works } = collectWords(root);

  const hits = [];
  let skipped = 0;
  for (const [key, ids] of words) {
    const [lang, word] = key.split('\t');
    const found = matches(lang, word, indexes);
    if (!found.length) continue;
    if (allowed.has(key)) { skipped++; continue; }
    for (const id of ids) for (const f of found) hits.push([id, lang, word, f.entry, f.list].join('\t'));
  }
  hits.sort();
  const summary = `作品${works}・語${words.size}・一覧${indexes.length}（sha 一致）・確認済みで除いた ${skipped}`;
  return { lines: [...hits, summary], code: hits.length ? 1 : 0 };
}

if (startedDirectly(import.meta.url)) {
  try {
    const { lines, code } = await run(process.argv.slice(2));
    process.stdout.write(lines.map((l) => `${l}\n`).join(''));
    process.exitCode = code;
  } catch (e) {
    process.stderr.write(`検査できませんでした: ${e.message}\n`);
    process.exitCode = 2;
  }
}
