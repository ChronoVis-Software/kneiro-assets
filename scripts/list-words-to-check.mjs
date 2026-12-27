#!/usr/bin/env node
// 語の意味の確認の対象（変更した作品の題名・タグ・keywords のうち、確認の表に無い語）を書き出す（読み取りのみ・Node 標準のみ）。
// 使い方は README.md。標準出力は語の一覧だけ、件数・作品 id・警告は標準エラーに出す。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENRES, LANGS, startedDirectly } from './lib.mjs';

const OWN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** 作者が読むので、サブ Agent に渡す既定の出力には入れない言語 */
const AUTHOR_LANGS = ['ja', 'en'];
const OTHER_LANGS = LANGS.filter((l) => !AUTHOR_LANGS.includes(l));
const FIX_VERDICT = /^(置き換え|削除)/;

export function parseArgs(argv) {
  const opts = { known: [], byWork: false, langs: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} に値がありません`);
      return v;
    };
    if (a === '--known') opts.known.push(value());
    else if (a === '--by-work' && !opts.byWork) opts.byWork = true;
    else if (a === '--lang' && !opts.langs) opts.langs = value().split(',');
    else throw new Error(`知らない引数か、二重の指定です: ${a}`);
  }
  if (opts.byWork && opts.langs) throw new Error('--by-work は常に8言語です（--lang は併用できません）');
  for (const l of opts.langs ?? []) if (!OTHER_LANGS.includes(l)) throw new Error(`--lang は ${OTHER_LANGS.join(',')} から指定します（ja・en は --by-work で読みます）: ${l}`);
  return opts;
}

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} が失敗しました: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout;
}
const gitPaths = (root, args) => git(root, args).split('\0').filter(Boolean);
const hasRef = (root, ref) => spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root }).status === 0;

/** 作品の置き場所なら id、manifest なら null。ほかは失敗（黙って対象から外さない） */
function workId(path) {
  if (path === 'common/manifest.json') return null;
  const m = /^common\/([^/]+)\/([^/]+)\.json$/.exec(path);
  if (!m || !GENRES.includes(m[1])) throw new Error(`common/ の下の想定外のファイルです: ${path}`);
  return m[2];
}

/** 作品の語を [言語, 語] の配列にする */
function wordsOf(text, label) {
  let item;
  try { item = JSON.parse(text); } catch (e) { throw new Error(`作品の JSON が読めません: ${label}: ${e.message}`); }
  const out = [];
  for (const field of ['title', 'tags', 'keywords']) {
    if (field === 'keywords' && item?.keywords === undefined) continue;
    for (const lang of LANGS) {
      const v = item?.[field]?.[lang];
      const list = field === 'title' ? [v] : v;
      if (!Array.isArray(list) || !list.every((w) => typeof w === 'string' && w.trim() && !/[\t\r\n]/.test(w))) throw new Error(`${label}: ${field} の ${lang} が無いか、形式が違います`);
      for (const w of list) out.push([lang, w]);
    }
  }
  return out;
}

/** 対象作品の語。id → { "言語\t語" → 由来の Set } */
export function collectTargets(root) {
  const top = git(root, ['rev-parse', '--show-toplevel']).trim();
  if (realpathSync.native(top) !== realpathSync.native(root)) throw new Error(`スクリプトのあるフォルダが git の最上位ではありません: ${root}（最上位: ${top}）`);
  if (!hasRef(root, 'origin/main')) throw new Error('origin/main がありません（git fetch してから実行します）');
  const hasMain = hasRef(root, 'main');
  const nameDiff = ['diff', '--no-renames', '--name-only', '-z'];
  const inWorktree = [
    ...gitPaths(root, [...nameDiff, 'origin/main', '--', 'common']),
    ...gitPaths(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', 'common']),
  ];
  const onMain = hasMain ? gitPaths(root, [...nameDiff, 'origin/main..main', '--', 'common']) : [];
  const mainFiles = new Set(hasMain ? gitPaths(root, ['ls-tree', '-r', '--name-only', '-z', 'main', '--', 'common']) : []);

  const works = new Map();
  const add = (id, source, text, label) => {
    const words = works.get(id) ?? new Map();
    works.set(id, words);
    for (const [lang, word] of wordsOf(text, label)) {
      const key = `${lang}\t${word}`;
      words.set(key, (words.get(key) ?? new Set()).add(source));
    }
  };
  const mainSet = new Set(onMain);
  for (const path of new Set([...inWorktree, ...onMain])) {
    const id = workId(path);
    if (id === null) continue;
    // 作業ツリー側と main 側は別々に「あれば読む」（片方で消しても、他方の語は落とさない）
    if (existsSync(join(root, path))) add(id, '作業ツリー', readFileSync(join(root, path), 'utf8'), path);
    if (mainSet.has(path) && mainFiles.has(path)) add(id, 'main', git(root, ['show', `main:${path}`]), `main:${path}`);
  }
  return { works, hasMain };
}

/** 確認の表（1列目=言語・2列目=語・3列目=指すもの・5列目=判定）を読む。"言語\t語" → 判定の Set。回答（指すもの）も判定も無い行は確認済みにしない */
export function loadKnown(paths, cwd) {
  const known = new Map();
  let unanswered = 0;
  for (const p of paths) {
    let text;
    try { text = readFileSync(resolve(cwd, p), 'utf8'); } catch (e) { throw new Error(`--known が読めません: ${p}: ${e.message}`); }
    let rows = 0;
    for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const cells = line.split('\t');
      if (!LANGS.includes(cells[0]) || !cells[1]) continue;
      rows++;
      if (!cells[2]?.trim() && !cells[4]?.trim()) { unanswered++; continue; }
      const key = `${cells[0]}\t${cells[1]}`;
      known.set(key, (known.get(key) ?? new Set()).add(cells[4]?.trim() || '表にある'));
    }
    if (rows === 0) throw new Error(`--known に言語の行がありません（1列目=言語・2列目=語の TSV）: ${p}`);
  }
  return { known, unanswered };
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** "言語\t語" を、言語の順、次に語の順で並べる */
const compareKeys = (a, b) => {
  const [al, aw] = a.split('\t');
  const [bl, bw] = b.split('\t');
  return LANGS.indexOf(al) - LANGS.indexOf(bl) || compare(aw, bw);
};

/** 出力する行と、標準エラーに出す行を作る */
export function run(argv, { root = OWN_ROOT, cwd = process.cwd() } = {}) {
  const opts = parseArgs(argv);
  const { known, unanswered } = loadKnown(opts.known, cwd);
  const { works, hasMain } = collectTargets(root);
  const ids = [...works.keys()].sort(compare);
  const langs = opts.byWork ? LANGS : (opts.langs ?? OTHER_LANGS);

  const idsByKey = new Map();
  for (const id of ids) for (const key of works.get(id).keys()) idsByKey.set(key, [...(idsByKey.get(key) ?? []), id]);
  const keys = [...idsByKey.keys()].sort(compareKeys);
  const inLangs = keys.filter((k) => langs.includes(k.split('\t')[0]));
  const listed = opts.byWork ? inLangs : inLangs.filter((k) => !known.has(k));

  const lines = opts.byWork
    ? ids.flatMap((id) => [...works.get(id).keys()].sort(compareKeys).map((key) => {
      const sources = works.get(id).get(key);
      return [id, key, [...(known.get(key) ?? ['新規'])].join(' / '), sources.size > 1 ? '両方' : [...sources][0]].join('\t');
    }))
    : listed;

  const info = [];
  if (!hasMain) info.push('注意: main ブランチがないため、main だけにある commit は対象に含めていません');
  info.push(`対象の作品: ${ids.length}件${ids.length ? ` (${ids.join(', ')})` : ''}`);
  info.push(`語の件数: ${langs.map((l) => `${l}=${listed.filter((k) => k.startsWith(`${l}\t`)).length}`).join(' ')}`);
  if (!opts.byWork) info.push(`表にあるので除いた件数: ${inLangs.length - listed.length}`);
  if (unanswered) info.push(`注意: 回答（3列目）の無い表の行は、確認済みにしていません: ${unanswered}行`);
  const omitted = LANGS.filter((l) => !langs.includes(l));
  if (omitted.length) info.push(`今回の出力に含めていない言語: ${omitted.join(',')}`);
  for (const key of keys) {
    const verdicts = [...(known.get(key) ?? [])];
    if (verdicts.some((v) => FIX_VERDICT.test(v))) info.push(`警告: 直す判定の語が残っています: ${key.replace('\t', ' ')} [${verdicts.join(' / ')}] (${idsByKey.get(key).join(', ')})`);
  }
  return { lines, info };
}

if (startedDirectly(import.meta.url)) {
  try {
    const { lines, info } = run(process.argv.slice(2));
    process.stdout.write(lines.map((l) => `${l}\n`).join(''));
    process.stderr.write(info.map((l) => `${l}\n`).join(''));
  } catch (e) {
    process.stderr.write(`失敗: ${e.message}\n`);
    process.exitCode = 1;
  }
}
