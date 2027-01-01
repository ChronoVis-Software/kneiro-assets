/**
 * use-item.mjs: 手元の複製の作品を探して、`kneiro apply` / `kneiro shape` に渡せる ops ファイルにする（Node 標準のみ。通信しない）。
 *   node scripts/use-item.mjs list [語...] [--lang ja] [--genre <genre>]
 *   node scripts/use-item.mjs get <genre>/<id>.json --out <ops.json> [--start ms] [--end ms]
 *        [--cx N] [--cy N] [--size N] [--color <旧RRGGBB>=<新RRGGBB>]... [--canvas <W>x<H>] [--ref <名前>]
 * list は作品ファイルを直接読み、1作品1行で「path | 題名 | タグ | keywords | 向き | fit」（欄はある分だけ）。語はすべて含む作品に絞る。
 * 語は指定言語の行に加えて英語の題名・タグ・keywords にも当てる（行は指定言語のまま）。指定言語の行だけで当たる作品を先に、残りを後に出す（各 id 順）。
 * 出力は100行まで。打ち切りと、読めずに飛ばした作品の件数は標準エラーに出す。
 * get は検査に通った作品だけを書き出す。--out はこのリポジトリの外で、まだ無いファイルにする。
 * fit: "cover" の背景は --canvas が必須で、追加・拡大・最背面への移動を1ファイルにまとめる（1ファイル1背景。複数は --ops を分ける）。
 * fit のない backdrop/ の作品にも、アプリと同じく最背面への移動を足す（--ref も使える）。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENRES, ITEM_MAX_BYTES, KIND_OP, LANGS, SCHEMA, listWorks, startedDirectly } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PATH_RE = /^[a-z]+\/[a-z0-9]+(-[a-z0-9]+)*\.json$/;
const REF_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
/** アプリのギャラリーが取り込む kind と同じ */
const KINDS = ['shape', 'shape_composite'];
/** list が出す行の上限 */
export const LIST_MAX = 100;
/** fit: "cover" の一辺は画面の高さのこの倍（アプリの assetGallery/importItem.ts と同じ） */
const COVER_SIDE_RATIO = 1.03125;
const FLAGS = { list: ['lang', 'genre'], get: ['out', 'start', 'end', 'cx', 'cy', 'size', 'color', 'canvas', 'ref'] };

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, command ?? '')) throw new Error('usage: use-item.mjs list [words...] / use-item.mjs get <path> --out <ops.json>');
  const a = { command, words: [], color: [] };
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('-')) { a.words.push(rest[i]); continue; }
    const name = rest[i].slice(2);
    const value = rest[i + 1];
    if (!rest[i].startsWith('--') || !FLAGS[command].includes(name) || value === undefined || value.startsWith('--') || (name !== 'color' && Object.hasOwn(a, name))) throw new Error(`invalid argument: ${rest[i]}`);
    if (name === 'color') a.color.push(value);
    else a[name] = value;
    i++;
  }
  return a;
}

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;
/** 一覧を1作品1行に保つ（作品の文字列は信用しない） */
const oneLine = (s) => String(s).replace(/[\p{Cc}\p{Cf}\u2028\u2029|]+/gu, ' ').slice(0, 200);
/** 表示言語 → en → ja（アプリの pickByLang と同じ） */
const pickByLang = (dict, lang) => (isRecord(dict) ? dict[lang] ?? dict.en ?? dict.ja : undefined);
const strings = (list) => (Array.isArray(list) ? list.filter((w) => typeof w === 'string').map(oneLine) : []);
const wordList = (dict, lang) => strings(pickByLang(dict, lang));

function readJson(file, maxBytes, label) {
  let size;
  try { size = statSync(file).size; } catch { throw new Error(`${label} not found`); }
  if (size > maxBytes) throw new Error(`${label} is larger than ${maxBytes} bytes`);
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`${label} is not valid JSON`); }
}

/** 取り込めない理由。取り込めるなら null */
function importError(item, path) {
  if (!isRecord(item) || item.schema !== SCHEMA) return 'schema';
  if (item.id !== basename(path, '.json')) return 'id';
  if (!KINDS.includes(item.kind)) return 'kind';
  if (!isPositiveInt(item.duration_ms)) return 'duration_ms';
  const env = item.ops;
  if (!isRecord(env) || env.version !== 1 || !Array.isArray(env.ops) || env.ops.length !== 1) return 'ops must hold exactly one op';
  if (!isRecord(env.ops[0]) || env.ops[0].op !== KIND_OP[item.kind]) return 'op';
  return null;
}

/** 作品ファイルを読んで一覧の行を作る（並びは先頭コメント）。skipped は読めない・不正、unknownSchema は新しい版の作品の件数 */
export function scanWorks(root, { lang = 'ja', genre, words = [] } = {}) {
  if (!LANGS.includes(lang)) throw new Error(`--lang must be one of: ${LANGS.join(', ')}`);
  if (genre !== undefined && !GENRES.includes(genre)) throw new Error(`--genre must be one of: ${GENRES.join(', ')}`);
  if (!existsSync(join(root, 'common'))) throw new Error('common/ not found');
  const needles = words.map((w) => w.toLowerCase());
  const lines = [];
  const enOnly = [];
  let skipped = 0;
  let unknownSchema = 0;
  for (const f of listWorks(root).files) {
    if (genre !== undefined && f.genre !== genre) continue;
    let i;
    try { i = readJson(f.abs, ITEM_MAX_BYTES, f.path); } catch { skipped++; continue; }
    if (isRecord(i) && typeof i.schema === 'string' && i.schema !== SCHEMA && i.schema.startsWith('kneiro-asset/')) { unknownSchema++; continue; }
    // 線・効果音は取り込みの対象外で、壊れた作品には数えない
    if (isRecord(i) && i.schema === SCHEMA && typeof i.kind === 'string' && Object.hasOwn(KIND_OP, i.kind) && !KINDS.includes(i.kind)) continue;
    if (importError(i, f.path) !== null) { skipped++; continue; }
    let line;
    let english;
    // 題名などが文字列にできない形（{"toString":1} など）の作品も、一覧全体を止めずに飛ばす
    try {
      const fields = [f.path, oneLine(pickByLang(i.title, lang) ?? ''), wordList(i.tags, lang).join(','), wordList(i.keywords, lang).join(','), oneLine(i.orientation ?? ''), i.fit === 'cover' ? 'cover' : ''];
      line = fields.filter(Boolean).join(' | ');
      english = [oneLine(i.title?.en ?? ''), strings(i.tags?.en).join(','), strings(i.keywords?.en).join(',')].join(' | ');
    } catch { skipped++; continue; }
    const own = line.toLowerCase();
    if (needles.every((n) => own.includes(n))) lines.push(line);
    else if (needles.every((n) => own.includes(n) || english.toLowerCase().includes(n))) enOnly.push(line);
  }
  return { lines: lines.concat(enOnly), skipped, unknownSchema };
}

export const listLines = (root, options) => scanWorks(root, options).lines;

/** 作品を読んで検査する（アプリの assetGallery/data.ts の parseItem と同じ考え方） */
export function loadItem(root, path) {
  if (typeof path !== 'string' || !PATH_RE.test(path) || !GENRES.includes(path.split('/')[0])) throw new Error('path must be <genre>/<id>.json as printed by list');
  const item = readJson(join(root, 'common', path), ITEM_MAX_BYTES, `common/${path}`);
  const why = importError(item, path);
  if (why !== null) throw new Error(`common/${path}: this item cannot be imported (${why})`);
  return item;
}

function integer(value, name, min) {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min) throw new Error(`--${name} must be an integer of ${min} or more`);
  return n;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** op の中の色（"#RRGGBB" の文字列）を、map（小文字の旧 → 新）で置き換えながら写す。found に元の色を集める */
function mapColors(value, map, found) {
  if (typeof value === 'string') {
    if (!HEX_RE.test(value)) return value;
    const key = value.slice(1).toLowerCase();
    found.add(key);
    return map.has(key) ? `#${map.get(key)}` : value;
  }
  if (Array.isArray(value)) return value.map((v) => mapColors(v, map, found));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapColors(v, map, found)]));
  return value;
}

function colorMap(pairs) {
  const map = new Map();
  for (const pair of pairs) {
    const m = /^#?([0-9a-fA-F]{6})=#?([0-9a-fA-F]{6})$/.exec(pair);
    if (!m) throw new Error(`--color takes <oldRRGGBB>=<newRRGGBB> (without #): ${pair}`);
    const from = m[1].toLowerCase();
    if (map.has(from)) throw new Error(`--color lists the same old color twice: ${from}`);
    map.set(from, m[2].toUpperCase());
  }
  return map;
}

/** アプリの applyCoverFit と同じ条件。対応しない画面比は例外 */
function coverTransform(canvas) {
  const m = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/.exec(canvas ?? '');
  if (!m) throw new Error('a background (fit: "cover") needs --canvas <width>x<height> (for example 1080x1920)');
  const width = Number(m[1]);
  const height = Number(m[2]);
  const side = Math.round(height * COVER_SIDE_RATIO);
  if (height * 9 < width * 16 || side > width * 2) throw new Error(`this background cannot cover a ${canvas} canvas (portrait only, from 9:16 to about 1:1.94)`);
  return { x: Math.round((width - side) / 2), y: Math.round((height - side) / 2), width: side, height: side };
}

/** 純関数: 検査済みの作品と指定から ops 封筒を作る */
export function buildOps(item, path, a = {}) {
  const map = colorMap(a.color ?? []);
  const found = new Set();
  const { ref: _ref, ...op } = mapColors(item.ops.ops[0], map, found);
  const missing = [...map.keys()].filter((c) => !found.has(c));
  if (missing.length) throw new Error(`color not used by this item: ${missing.join(', ')} (colors in use: ${[...found].join(', ') || 'none'})`);
  const start = a.start === undefined ? 0 : integer(a.start, 'start', 0);
  const end = a.end === undefined ? start + item.duration_ms : integer(a.end, 'end', 1);
  if (end <= start) throw new Error('--end must be later than --start');
  Object.assign(op, { start_time_ms: start, end_time_ms: end });
  const ops = [op];
  const cover = item.fit === 'cover';
  // アプリと同じく backdrop/ の作品は後ろに置く。cover は拡大もする
  const behind = cover || path.startsWith('backdrop/');
  let ref;
  if (behind) {
    ref = a.ref ?? `bg-${createHash('sha256').update(`${path}:${start}`).digest('hex').slice(0, 10)}`;
    if (!REF_RE.test(ref)) throw new Error('--ref must start with a letter and use at most 32 letters, digits, _ or -');
    op.ref = ref;
  }
  if (cover) {
    if (a.cx !== undefined || a.cy !== undefined || a.size !== undefined) throw new Error('--cx, --cy and --size cannot be used: a background (fit: "cover") is sized to cover the canvas');
    ops.push({ op: 'set_transform', ids: [`@${ref}`], ...coverTransform(a.canvas) });
  } else {
    if (a.canvas !== undefined) throw new Error('--canvas is only for items with fit: "cover"');
    if (a.ref !== undefined && !behind) throw new Error('--ref is only for background items');
    if (a.cx !== undefined) op.cx_percent = integer(a.cx, 'cx', 0);
    if (a.cy !== undefined) op.cy_percent = integer(a.cy, 'cy', 0);
    if (a.size !== undefined) op.size_percent = integer(a.size, 'size', 1);
    if (op.size_percent > 100) throw new Error('--size must be from 1 to 100');
  }
  if (behind) ops.push({ op: 'set_z_order', ids: [`@${ref}`], to: 'back' });
  return { envelope: { version: 1, ops }, colors: [...found], start, end, cover };
}

/** out（まだ無いファイル）の実体の場所が root の中か。リンクをたどって比べる */
export function insideDir(root, out) {
  const rel = relative(realpathSync(root), join(realpathSync(dirname(resolve(out))), basename(out)));
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function main(argv, root = ROOT) {
  const a = parseArgs(argv);
  if (a.command === 'list') {
    const { lines, skipped, unknownSchema } = scanWorks(root, a);
    console.log(lines.slice(0, LIST_MAX).join('\n') || 'no matching items');
    // 通知は標準エラーへ（標準出力の行の形を変えない）
    if (lines.length > LIST_MAX) console.error(`note: showing ${LIST_MAX} of ${lines.length} items. Add more words${a.genre === undefined ? ' or use --genre' : ''} to narrow down.`);
    if (skipped) console.error(`note: skipped ${skipped} unreadable or invalid item file(s)`);
    if (unknownSchema) console.error(`note: skipped ${unknownSchema} item(s) with an unknown schema (update your copy of the repository)`);
    return;
  }
  if (a.words.length !== 1) throw new Error('get takes exactly one path');
  if (!a.out) throw new Error('--out is required');
  const [path] = a.words;
  const { envelope, colors, start, end, cover } = buildOps(loadItem(root, path), path, a);
  if (/^[\\/]{2}/.test(a.out)) throw new Error('--out cannot be a network path (starting with \\\\)');
  let inside;
  try { inside = insideDir(root, a.out); } catch { throw new Error(`the folder for --out does not exist: ${a.out}`); }
  if (inside) throw new Error('--out must be outside this repository');
  try {
    writeFileSync(resolve(a.out), JSON.stringify(envelope) + '\n', { flag: 'wx' });
  } catch (e) {
    throw new Error(e.code === 'EEXIST' ? `the --out file already exists: ${a.out}` : `cannot write the file: ${e.message}`);
  }
  console.log(`OK ${a.out} (${start}-${end}ms${cover ? ', background' : ''}; colors: ${colors.join(' ') || 'none'})`);
}

if (startedDirectly(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error('NG', e.message);
    process.exit(1);
  }
}
