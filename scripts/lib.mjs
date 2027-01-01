// kneiro-assets の検査と生成の本体と、scripts の直接起動の判定（Node 標準のみ。scripts と scripts/test から使う）。
import { readFileSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

/** 直接起動か。リンク（ジャンクション）越しに起動しても動くように、両方を実体の場所にして比べる */
export function startedDirectly(moduleUrl) {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl)); } catch { return false; }
}

export const SCHEMA = 'kneiro-asset/1';
export const MANIFEST_SCHEMA = 'kneiro-asset-manifest/1';
/** 題名・タグの言語コード（KiraNeiro の表示言語と同じ8つ） */
export const LANGS = ['ja', 'en', 'ar', 'de', 'es', 'ko', 'pt-BR', 'zh-TW'];
/** common/ の下のジャンル。増やすときは README も直す */
export const GENRES = ['backdrop', 'prop', 'character', 'effect'];
/** 向き（orientation）ごとの固定のタグ。向きの語はタグの予約語で、欄のある作品だけが入れる */
export const ORIENTATION_WORDS = {
  portrait: { ja: '縦長', en: 'portrait', ar: 'طولي', de: 'Hochformat', es: 'vertical', ko: '세로', 'pt-BR': 'vertical', 'zh-TW': '直向' },
  landscape: { ja: '横長', en: 'landscape', ar: 'عرضي', de: 'Querformat', es: 'horizontal', ko: '가로', 'pt-BR': 'horizontal', 'zh-TW': '橫向' },
  square: { ja: '正方形', en: 'square', ar: 'مربع', de: 'quadratisch', es: 'cuadrado', ko: '정사각형', 'pt-BR': 'quadrado', 'zh-TW': '正方形' },
};
export const KIND_OP = { shape: 'add_shape', shape_composite: 'add_shape_composite', line: 'add_line', line_composite: 'add_line_composite', sound: 'add_sound' };
/** アプリのギャラリーが読める上限（app/src/lib/assetGallery/data.ts の GALLERY_*_MAX_* と同じ値） */
export const ITEM_MAX_BYTES = 200 * 1024;
export const MANIFEST_MAX_BYTES = 1024 * 1024;
export const MANIFEST_MAX_ITEMS = 1000;
/** 旧一覧（common/manifest.json）に載せる作品の id の一覧。1行1id */
export const FIXED_IDS_FILE = 'manifest-ids.txt';
export const FIXED_IDS_MAX = 500;
/** 旧一覧がこのバイト数を超えたら知らせる（上限 MANIFEST_MAX_BYTES の手前） */
export const MANIFEST_WARN_BYTES = 900_000;
/** 全件の目録 index/（公開の形式。README の「全件の目録」） */
export const INDEX_SCHEMA = 'kneiro-asset-index/1';
export const INDEX_PART_SCHEMA = 'kneiro-asset-index-part/1';
export const INDEX_PART_MAX_ITEMS = 500;
export const INDEX_PART_MAX_BYTES = 1024 * 1024;
/** 読む側（KiraNeiro のギャラリー）が受け付ける上限。app/src/lib/assetGallery/data.ts の GALLERY_INDEX_* と同じ値 */
export const INDEX_MAX_PARTS = 20;
export const INDEX_MAX_BYTES = 64 * 1024;
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const ITEM_FILE_RE = /^[a-z0-9]+(-[a-z0-9]+)*\.json$/;
const TAG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** 受け付ける作品の license（SPDX 識別子）。CC0 以外の作品は受けない運用。変えるときは LICENSE・README も直す */
export const ALLOWED_LICENSES = ['CC0-1.0'];
const TOP_KEYS = ['schema', 'id', 'kind', 'title', 'tags', 'keywords', 'orientation', 'fit', 'author', 'license', 'created', 'duration_ms', 'kneiro_cli_min', 'ops'];
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
/** キーが8言語ちょうどの辞書か */
const hasAllLangs = (d) => isObj(d) && Object.keys(d).length === LANGS.length && LANGS.every((l) => Object.hasOwn(d, l));
const isText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && v === v.trim();

/** tags: 8言語の配列。件数は言語間でそろえ、各1〜10件・30字以内・同じ言語の中で重複なし。en は小文字英数字と - */
function tagsOk(tags) {
  if (!hasAllLangs(tags)) return false;
  const lists = LANGS.map((l) => tags[l]);
  if (!lists.every((a) => Array.isArray(a) && a.length >= 1 && a.length <= 10 && a.length === lists[0].length)) return false;
  if (!lists.every((a) => a.every((x) => isText(x, 30)) && new Set(a).size === a.length)) return false;
  return tags.en.every((x) => TAG_RE.test(x));
}

/** keywords: 検索だけに使う言い換え・読み（任意の欄）。書くなら8言語の配列。各1〜12件・30字以内・同じ言語の中で重複なし。位置の対応はない */
function keywordsOk(keywords) {
  return hasAllLangs(keywords) && LANGS.every((l) => {
    const a = keywords[l];
    return Array.isArray(a) && a.length >= 1 && a.length <= 12 && a.every((x) => isText(x, 30)) && new Set(a).size === a.length;
  });
}

/** 向きの欄とタグの対応。tags が合格しているときだけ呼ぶ */
function orientationTagErrors(item) {
  const found = [];
  for (const l of LANGS) {
    item.tags[l].forEach((tag, pos) => {
      for (const [o, words] of Object.entries(ORIENTATION_WORDS)) if (words[l] === tag) found.push({ l, o, pos });
    });
  }
  if (item.orientation === undefined) return found.length ? ['orientation_reserved_word'] : [];
  const ok = found.length === LANGS.length && found.every((f) => f.o === item.orientation && f.pos === found[0].pos) && new Set(found.map((f) => f.l)).size === LANGS.length;
  return ok ? [] : ['orientation_tag'];
}

/** viewer/kit.js を vm で読み、本体の検査関数（KN.checkOp）を得る。DOM は不要 */
export function loadKit(root) {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(readFileSync(join(root, 'viewer/kit.js'), 'utf8') + '\n;this.KN = KN;', ctx);
  return ctx.KN;
}

/** 1作品を検査して問題の配列を返す（空なら合格）。fileName は拡張子を除いた名前、genre は置き場所のジャンル */
export function checkItem(item, fileName, kit, genre) {
  const errs = [];
  if (!isObj(item)) return ['not_object'];
  for (const k of Object.keys(item)) if (!TOP_KEYS.includes(k)) errs.push(`unknown_key:${k}`);
  if (item.schema !== SCHEMA) errs.push('schema');
  if (typeof item.id !== 'string' || !ID_RE.test(item.id) || item.id.length > 64) errs.push('id_format');
  else if (item.id !== fileName) errs.push('id_filename_mismatch');
  if (typeof item.id === 'string' && (WIN_RESERVED.test(item.id) || item.id === 'manifest')) errs.push('id_reserved_name');
  if (typeof item.kind !== 'string' || !Object.hasOwn(KIND_OP, item.kind)) errs.push('kind');
  if (!GENRES.includes(genre)) errs.push('genre');
  if (!hasAllLangs(item.title) || !LANGS.every((l) => isText(item.title[l], 80))) errs.push('title');
  const orientationKnown = item.orientation === undefined || Object.hasOwn(ORIENTATION_WORDS, item.orientation);
  if (!orientationKnown) errs.push('orientation');
  else if (genre === 'backdrop' && item.orientation === undefined) errs.push('orientation_required');
  if (!tagsOk(item.tags)) errs.push('tags');
  else if (orientationKnown) errs.push(...orientationTagErrors(item));
  if (item.keywords !== undefined && !keywordsOk(item.keywords)) errs.push('keywords');
  // fit は「縦長の画面を覆うように拡大する」指定。横長・正方形の意味は、その作品を足すときに決める
  if (item.fit !== undefined && (item.fit !== 'cover' || !['shape', 'shape_composite'].includes(item.kind) || item.orientation !== 'portrait')) errs.push('fit');
  if (typeof item.author !== 'string' || !item.author.trim()) errs.push('author');
  if (!ALLOWED_LICENSES.includes(item.license)) errs.push('license');
  if (typeof item.created !== 'string' || !DATE_RE.test(item.created) || Number.isNaN(Date.parse(item.created)) || new Date(item.created).toISOString().slice(0, 10) !== item.created) errs.push('created');
  if (!Number.isInteger(item.duration_ms) || item.duration_ms < 1 || item.duration_ms > 3_600_000) errs.push('duration_ms');
  if (item.kneiro_cli_min !== undefined && typeof item.kneiro_cli_min !== 'string') errs.push('kneiro_cli_min');
  // 封筒: apply 互換 {version:1, ops:[ちょうど1個の add_*]}
  const env = item.ops;
  if (!isObj(env) || env.version !== 1 || !Array.isArray(env.ops) || env.ops.length !== 1 || !isObj(env.ops[0])) { errs.push('envelope'); return errs; }
  if (Object.keys(env).some((k) => k !== 'version' && k !== 'ops')) errs.push('envelope_extra_key');
  const op = env.ops[0];
  if (Object.hasOwn(KIND_OP, item.kind) && op.op !== KIND_OP[item.kind]) errs.push('kind_op_mismatch');
  // 時刻は正規化済み（取り込み側が調整する）。start=0、end=duration_ms（効果音は end なし）
  if (op.start_time_ms !== 0) errs.push('time_not_normalized');
  if (item.kind === 'sound') {
    if (op.end_time_ms !== undefined) errs.push('time_not_normalized');
    if (typeof op.track !== 'string' || !op.track) errs.push('sound_track');
  } else if (op.end_time_ms !== item.duration_ms) errs.push('time_not_normalized');
  // 意味検査（本体の正規化・検証関数）
  if (errs.length === 0 || !errs.some((e) => e === 'kind_op_mismatch' || e === 'kind')) {
    const c = kit.checkOp(item.kind, op);
    if (!c.ok) errs.push(`semantic:${c.error}`);
    else if (item.kind === 'sound' && c.durationMs !== item.duration_ms) errs.push(`duration_mismatch:${c.durationMs}`);
  }
  return errs;
}

/** common/<genre>/<id>.json を列挙する。想定外の場所・名前と、旧構成の残りは problems に入れる（黙って無視しない） */
export function listWorks(root) {
  const files = [];
  const problems = [];
  const langDirs = LANGS.map((l) => l.toLowerCase());
  for (const name of readdirSync(root)) {
    if (['items', 'index.json'].includes(name.toLowerCase())) problems.push(`${name}: legacy_layout`);
    else if (langDirs.includes(name.toLowerCase()) || GENRES.includes(name.toLowerCase())) problems.push(`${name}: unexpected_location`);
  }
  const common = join(root, 'common');
  if (!existsSync(common)) return { files, problems };
  for (const d of readdirSync(common, { withFileTypes: true })) {
    if (d.isFile() && d.name === 'manifest.json') continue;
    if (!d.isDirectory() || !GENRES.includes(d.name)) { problems.push(`common/${d.name}: unexpected_location`); continue; }
    for (const f of readdirSync(join(common, d.name), { withFileTypes: true })) {
      const path = `${d.name}/${f.name}`;
      if (!f.isFile() || !ITEM_FILE_RE.test(f.name)) problems.push(`common/${path}: unexpected_file`);
      else files.push({ genre: d.name, name: f.name.replace(/\.json$/, ''), path, abs: join(common, d.name, f.name) });
    }
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.path < b.path ? -1 : 1));
  return { files, problems };
}

/** common/ を読んで検査する。items は id 順の作品、paths は id → common/ 内の相対パス */
export function collect(root, kit) {
  const { files, problems } = listWorks(root);
  const items = [];
  const paths = new Map();
  const seen = new Set();
  for (const f of files) {
    let item;
    const bytes = readFileSync(f.abs);
    if (bytes.length > ITEM_MAX_BYTES) { problems.push(`common/${f.path}: item_too_large`); continue; }
    try { item = JSON.parse(bytes.toString('utf8')); } catch { problems.push(`common/${f.path}: json_parse`); continue; }
    const errs = checkItem(item, f.name, kit, f.genre);
    if (item && typeof item.id === 'string' && seen.has(item.id)) errs.push('id_duplicate');
    if (item && typeof item.id === 'string') seen.add(item.id);
    for (const e of errs) problems.push(`common/${f.path}: ${e}`);
    if (errs.length === 0) { items.push(item); paths.set(item.id, f.path); }
  }
  return { items, paths, problems };
}

/** 目録の1項目。欄の順は旧一覧と index/ で同じ */
const entryOf = (i, paths) => ({ id: i.id, path: paths.get(i.id), kind: i.kind, title: i.title, tags: i.tags, keywords: i.keywords, orientation: i.orientation, author: i.author, created: i.created, license: i.license, duration_ms: i.duration_ms, fit: i.fit });

export function makeManifest(items, paths, kitMeta) {
  return {
    schema: MANIFEST_SCHEMA,
    kit_sha256: kitMeta.sha256,
    items: items.map((i) => entryOf(i, paths)),
  };
}

/** manifest-ids.txt を読む。problems が空でないときは使わない。known は今ある作品の id */
export function readFixedIds(root, known) {
  const file = join(root, FIXED_IDS_FILE);
  if (!existsSync(file)) return { ids: new Set(), problems: [`${FIXED_IDS_FILE}: not_found`] };
  // BOM と CRLF は trim で落ちる
  const list = readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  const ids = new Set();
  const problems = [];
  for (const id of list) {
    if (ids.has(id)) problems.push(`${FIXED_IDS_FILE}: duplicate ${id}`);
    else if (!known.has(id)) problems.push(`${FIXED_IDS_FILE}: no_such_work ${id}`);
    ids.add(id);
  }
  if (list.length > FIXED_IDS_MAX) problems.push(`${FIXED_IDS_FILE}: too_many_ids（${list.length} > ${FIXED_IDS_MAX}）`);
  return { ids, problems };
}

export const checkIndexPartSize = (text) => (Buffer.byteLength(text, 'utf8') > INDEX_PART_MAX_BYTES ? ['index_part_too_large'] : []);

export const checkIndexSize = (text) => (Buffer.byteLength(text, 'utf8') > INDEX_MAX_BYTES ? ['index_too_large'] : []);

/** 全件の目録。files は リポジトリからの相対パス → 内容 */
export function makeIndex(items, paths, kitMeta) {
  const files = {};
  const problems = [];
  const languages = {};
  for (const lang of LANGS) {
    const only = (dict) => (dict === undefined ? undefined : lang === 'en' ? { en: dict.en } : { [lang]: dict[lang], en: dict.en });
    const parts = [];
    for (let at = 0; at < items.length; at += INDEX_PART_MAX_ITEMS) {
      const chunk = items.slice(at, at + INDEX_PART_MAX_ITEMS);
      const lines = chunk.map((i) => JSON.stringify({ ...entryOf(i, paths), title: only(i.title), tags: only(i.tags), keywords: only(i.keywords) }));
      const text = `{"schema":${JSON.stringify(INDEX_PART_SCHEMA)},"items":[\n${lines.join(',\n')}\n]}\n`;
      const path = `${lang}/${parts.length + 1}.json`;
      for (const e of checkIndexPartSize(text)) problems.push(`index/${path}: ${e}`);
      files[`index/${path}`] = text;
      parts.push({ path, sha256: createHash('sha256').update(text).digest('hex'), count: chunk.length });
    }
    if (parts.length > INDEX_MAX_PARTS) problems.push(`index/${lang}: index_too_many_parts`);
    languages[lang] = parts;
  }
  files['index/index.json'] = JSON.stringify({ schema: INDEX_SCHEMA, kit_sha256: kitMeta.sha256, count: items.length, languages }, null, 1) + '\n';
  for (const e of checkIndexSize(files['index/index.json'])) problems.push(`index/index.json: ${e}`);
  return { files, problems };
}

/** index/ の中のファイル。生成物の名前でないものは problems に入れる（消さない） */
export function listIndexFiles(root) {
  const files = [];
  const problems = [];
  const dir = join(root, 'index');
  if (!existsSync(dir)) return { files, problems };
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.isFile() && d.name === 'index.json') files.push('index/index.json');
    else if (d.isDirectory() && LANGS.includes(d.name)) {
      for (const f of readdirSync(join(dir, d.name), { withFileTypes: true })) {
        if (f.isFile() && /^[1-9]\d*\.json$/.test(f.name)) files.push(`index/${d.name}/${f.name}`);
        else problems.push(`index/${d.name}/${f.name}: unexpected_file`);
      }
    } else problems.push(`index/${d.name}: unexpected_location`);
  }
  return { files, problems };
}

/** 目録がアプリの読める上限を超えていないか。超えた項目の配列を返す（空なら合格） */
export function checkManifestSize(text, count) {
  const errs = [];
  if (Buffer.byteLength(text, 'utf8') > MANIFEST_MAX_BYTES) errs.push('manifest_too_large');
  if (count > MANIFEST_MAX_ITEMS) errs.push('manifest_too_many_items');
  return errs;
}

/** index.html を組み立てる。作品は埋め込まない（ビューアが common/ から取得する） */
export function makeHtml(root, kitMeta) {
  const tpl = readFileSync(join(root, 'viewer/template.html'), 'utf8');
  const kit = readFileSync(join(root, 'viewer/kit.js'), 'utf8');
  const app = readFileSync(join(root, 'viewer/app.js'), 'utf8');
  const header = `<!-- generated by scripts/build-index.mjs. viewer source: KiraNeiro app @ ${kitMeta.a_projects_head}

Copyright (c) ChronoVis Software. All rights reserved (the viewer, including the embedded viewer code).
This file is governed as a whole by LICENSE-VIEWER.txt in https://github.com/ChronoVis-Software/kneiro-assets
(viewing, auditioning and local use are permitted; redistribution, modification and reverse engineering of the viewer are not).
Works shown by this viewer (common/**) and the catalog generated from them (index/**) are released under CC0-1.0 (https://creativecommons.org/publicdomain/zero/1.0/).

The embedded viewer code includes perfect-freehand:
MIT License - Copyright (c) 2021 Stephen Ruiz Ltd
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
-->`;
  const fill = (s, key, v) => s.split(key).join(v); // 置換文字列中の $ を解釈させない
  let out = fill(tpl, '<!--HEADER-->', header);
  out = fill(out, '/*KIT*/', kit.replace(/<\/script/gi, '<\\/script'));
  out = fill(out, '/*APP*/', app.replace(/<\/script/gi, '<\\/script'));
  return out;
}

/** viewer/kit.js が kit.meta.json の sha256 と一致するか（差し替え・手編集の検出）。問題があれば文字列を返す */
export function verifyKit(root) {
  const meta = JSON.parse(readFileSync(join(root, 'viewer/kit.meta.json'), 'utf8'));
  const sha = createHash('sha256').update(readFileSync(join(root, 'viewer/kit.js'))).digest('hex');
  return sha === meta.sha256 ? null : `kit_sha256_mismatch（kit.js の sha256=${sha} ≠ kit.meta.json）。node scripts/build-kit.mjs で作り直す`;
}
