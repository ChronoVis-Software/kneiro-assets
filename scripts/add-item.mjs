/**
 * add-item.mjs: 動画づくりで使った ops から 1 つの add_* を抜き出し、時刻を正規化して common/<genre>/<id>.json を作る（Node 標準のみ）。
 *   node scripts/add-item.mjs --from <ops.json> [--index N] --id <id> --genre <genre> --meta <meta.json> [--orientation portrait|landscape|square] [--fit cover] [--duration-ms N] [--author chronovis]
 * --meta は題名とタグ（と任意の検索用の語 keywords）の8言語の辞書 {"title":{"ja":…},"tags":{"ja":[…]},"keywords":{"ja":[…]}}。genre は backdrop・prop・character・effect（backdrop は --orientation が必須）。
 * --from は apply 用の ops 封筒 {"version":1,"ops":[...]}。add_shape / add_shape_composite / add_line / add_line_composite / add_sound のうち
 * 対象が 1 個だけならそのまま、複数あるときは --index（ops 配列の 0 起点の位置）で選ぶ。--duration-ms は図形・線の長さ（既定 5000。効果音は実際の尺から自動）。
 * 既存の id は上書きしない。作ったあと node scripts/build-index.mjs と node scripts/verify-apply.mjs を実行する。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkItem, listWorks, loadKit, GENRES, ITEM_MAX_BYTES, KIND_OP, startedDirectly } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OP_KIND = Object.fromEntries(Object.entries(KIND_OP).map(([k, v]) => [v, k]));
const FLAGS = new Set(['from', 'index', 'id', 'genre', 'meta', 'orientation', 'fit', 'duration-ms', 'author']);

export function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)$/.exec(argv[i]);
    if (!m || !FLAGS.has(m[1]) || i + 1 >= argv.length || argv[i + 1].startsWith('--') || m[1] in a) throw new Error(`引数が不正です: ${argv[i]}`);
    a[m[1]] = argv[++i];
  }
  for (const k of ['from', 'id', 'genre', 'meta']) if (!a[k]) throw new Error(`--${k} が必要です`);
  return a;
}

/** 純関数: 封筒と指定から作品オブジェクトを作る（検査は呼び出し側）。 */
export function buildItem(envelope, a, meta, kit, today = new Date().toISOString().slice(0, 10)) {
  if (!envelope || envelope.version !== 1 || !Array.isArray(envelope.ops)) throw new Error('ops 封筒（{"version":1,"ops":[...]}）ではありません');
  const cands = envelope.ops.map((op, i) => [op, i]).filter(([op]) => op && Object.hasOwn(OP_KIND, op.op));
  let pick;
  if (a.index !== undefined) {
    const n = Number(a.index);
    pick = envelope.ops[n] && Object.hasOwn(OP_KIND, envelope.ops[n].op) ? envelope.ops[n] : null;
    if (!pick) throw new Error(`--index ${a.index} は対象の op（${Object.keys(OP_KIND).join('・')}）ではありません`);
  } else if (cands.length === 1) pick = cands[0][0];
  else throw new Error(`対象の op が ${cands.length} 個あります。--index で選んでください（候補: ${cands.map(([op, i]) => `${i}:${op.op}`).join(', ')}）`);
  const kind = OP_KIND[pick.op];
  const op = JSON.parse(JSON.stringify(pick));
  op.start_time_ms = 0;
  let duration;
  if (kind === 'sound') {
    delete op.end_time_ms;
    if (!op.track) op.track = 'main';
    const c = kit.checkOp(kind, op);
    if (!c.ok) throw new Error(`効果音の検査に失敗: ${c.error}`);
    duration = c.durationMs;
  } else {
    duration = a['duration-ms'] !== undefined ? Number(a['duration-ms']) : 5000;
    op.end_time_ms = duration;
  }
  if (!meta || typeof meta !== 'object' || Object.keys(meta).some((k) => !['title', 'tags', 'keywords'].includes(k))) throw new Error('--meta は {"title":{…},"tags":{…}}（と任意の "keywords":{…}）だけを持つ JSON です');
  return {
    schema: 'kneiro-asset/1', id: a.id, kind, title: meta.title, tags: meta.tags,
    ...(meta.keywords !== undefined && { keywords: meta.keywords }),
    ...(a.orientation !== undefined && { orientation: a.orientation }),
    ...(a.fit !== undefined && { fit: a.fit }),
    author: a.author ?? 'chronovis', license: 'CC0-1.0', created: today, duration_ms: duration,
    ops: { version: 1, ops: [op] },
  };
}

if (startedDirectly(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2));
    if (!GENRES.includes(a.genre)) throw new Error(`--genre は ${GENRES.join('・')} のどれかです`);
    const same = listWorks(ROOT).files.find((f) => f.name === a.id);
    if (same) throw new Error(`common/${same.path} は既にあります（id は全体で一意。上書きしません）`);
    const kit = loadKit(ROOT);
    const meta = JSON.parse(readFileSync(resolve(a.meta), 'utf8'));
    const item = buildItem(JSON.parse(readFileSync(resolve(a.from), 'utf8')), a, meta, kit);
    const errs = checkItem(item, a.id, kit, a.genre);
    if (errs.length) throw new Error('検査に通りません: ' + errs.join(', '));
    const text = JSON.stringify(item, null, 1) + '\n';
    if (Buffer.byteLength(text, 'utf8') > ITEM_MAX_BYTES) throw new Error(`作品ファイルが ${ITEM_MAX_BYTES} バイトを超えます（item_too_large）`);
    const dir = join(ROOT, 'common', a.genre);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${a.id}.json`), text, { flag: 'wx' });
    console.log(`作成: common/${a.genre}/${a.id}.json（${item.kind}・${item.duration_ms}ms）。次に node scripts/build-index.mjs と node scripts/verify-apply.mjs`);
  } catch (e) {
    console.error('NG', e.message);
    process.exit(1);
  }
}
