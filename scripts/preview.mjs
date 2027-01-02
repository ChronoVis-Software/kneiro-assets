/**
 * preview.mjs: 図形・線の作品や登録前の候補を、KiraNeiro の CLI で描いて一覧画像にする（メンテナ専用）。
 *   node scripts/preview.mjs <ops.json|作品.json>... --out <フォルダ> --cli <kneiro.mjs のあるフォルダ> [--meta <題名のフォルダ>] [--cover <id,...>]
 * 入力の id はファイル名。1ファイルにつき図形・線の add_* を1個だけ持つ封筒 {"version":1,"ops":[...]} か作品 JSON。
 * list.json（候補の一覧）は入力にしない。--meta は <id>.json の title.ja を対応表に使う。
 * --cover は背景の拡大（fit: "cover"）をして描く候補の id。作品 JSON は fit を読む。
 * 出力: <out>/sheet-01.png… と <out>/index.tsv（通し番号・シート・id・題名）。<out> は git の管理外に置く。
 * <out> に前回の sheet-NN.png・index.tsv があれば、始める前に消す。
 * 一覧画像の各コマには、境界線と index.tsv の no と同じ通し番号（左上）を描き足す。
 * --cli のフォルダには kneiro.mjs・kneiro-render.mjs と node_modules の @napi-rs/canvas が要る。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { KIND_OP, SCHEMA, startedDirectly } from './lib.mjs';

const PREVIEW_OPS = new Set(Object.entries(KIND_OP).filter(([k]) => k !== 'sound').map(([, v]) => v));
export const CANVAS = { width: 1080, height: 1920 };
export const BG_COLOR = '#808080';
const SHEET_MAX = 12; // 1シート＝1プロジェクト＝追加の apply 1回
const LINE_COMPOSITE_MAX = 10; // apply 1回の add_line_composite の上限
const SLOT_MS = 1000;
const SCALE = 0.25;
const FLAGS = new Set(['out', 'cli', 'meta', 'cover']);
const BORDER = 2; // 境界線は黒と白を1本ずつ、この太さで描く
const BOX_HEIGHT = 34;
const DIGIT_WIDTH = 18;
const BOX_PADDING = 6;

export function parseArgs(argv) {
  const a = { files: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('-')) { a.files.push(argv[i]); continue; }
    const name = argv[i].slice(2);
    if (!argv[i].startsWith('--') || !FLAGS.has(name) || Object.hasOwn(a, name) || i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`引数が不正です: ${argv[i]}`);
    a[name] = argv[++i];
  }
  for (const k of ['out', 'cli']) if (!a[k]) throw new Error(`--${k} が必要です`);
  a.cover = a.cover === undefined ? [] : a.cover.split(',').map((s) => s.trim()).filter(Boolean);
  return a;
}

/** 出力先が git の作業ツリーの中（このリポジトリも、chronovis などの親も）か */
export function insideRepo(out) {
  for (let dir = resolve(out); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true;
    if (dir === dirname(dir)) return false;
  }
}

/** 純関数: 1ファイルの中身を {id, op, cover, title} にする */
export function toInput(id, json) {
  const isItem = json?.schema === SCHEMA;
  const env = isItem ? json.ops : json;
  if (env?.version !== 1 || !Array.isArray(env.ops)) throw new Error(`${id}: ops 封筒でも作品 JSON でもありません`);
  if (env.ops.length !== 1 || !PREVIEW_OPS.has(env.ops[0]?.op)) {
    throw new Error(`${id}: ops は図形・線の add_*（${[...PREVIEW_OPS].join('・')}）ちょうど1個にしてください（今: ${env.ops.map((o) => o?.op).join(', ') || 'なし'}）`);
  }
  return { id, op: env.ops[0], cover: isItem && json.fit === 'cover', title: isItem ? json.title?.ja : undefined };
}

export function loadInputs(files, { meta, cover = [] } = {}) {
  const inputs = [];
  const seen = new Set();
  if (meta && !(existsSync(resolve(meta)) && statSync(resolve(meta)).isDirectory())) throw new Error(`--meta のフォルダがありません: ${meta}`);
  for (const file of files) {
    if (basename(file).toLowerCase() === 'list.json') continue;
    const id = basename(file).replace(/\.json$/i, '');
    if (seen.has(id)) throw new Error(`${id}: 同じ id の入力が2つあります`);
    seen.add(id);
    const input = toInput(id, JSON.parse(readFileSync(resolve(file), 'utf8')));
    if (meta) {
      const path = join(resolve(meta), `${id}.json`);
      if (existsSync(path)) input.title = JSON.parse(readFileSync(path, 'utf8')).title?.ja ?? input.title;
      if (input.title === undefined) throw new Error(`${id}: --meta に ${id}.json の title.ja がありません`);
    }
    inputs.push(input);
  }
  if (!inputs.length) throw new Error('入力がありません');
  for (const id of cover) {
    const target = inputs.find((i) => i.id === id);
    if (!target) throw new Error(`--cover の id が入力にありません: ${id}`);
    target.cover = true;
  }
  return inputs;
}

/** 純関数: シートに分け、各シートの時刻・撮る時刻・列数を決める */
export function planSheets(inputs) {
  const groups = [];
  let cur = [];
  let lineComposites = 0;
  for (const input of inputs) {
    const isLineComposite = input.op.op === 'add_line_composite';
    if (cur.length === SHEET_MAX || (isLineComposite && lineComposites === LINE_COMPOSITE_MAX)) {
      groups.push(cur);
      cur = [];
      lineComposites = 0;
    }
    cur.push(input);
    if (isLineComposite) lineComposites++;
  }
  if (cur.length) groups.push(cur);
  return groups.map((items) => ({
    items,
    ops: items.map((input, i) => {
      const { ref: _, ...op } = input.op;
      return { ...op, start_time_ms: i * SLOT_MS, end_time_ms: (i + 1) * SLOT_MS };
    }),
    atMs: items.map((_, i) => i * SLOT_MS + SLOT_MS / 2),
    cols: Math.min(4, items.length),
  }));
}

/**
 * 純関数: 背景の拡大の対象を決める。アプリの取り込み（assetGallery/importItem.ts の applyCoverFit）と同じで、
 * 枠が正方形のものだけ一辺を画面の高さの 1.03125 倍にして中央へ置く。正方形でないものは rejected に入れる。
 */
export function coverPlan(items, frames) {
  const ids = [];
  const rejected = [];
  items.forEach((input, i) => {
    if (!input.cover) return;
    const f = frames[i];
    if (f && Math.abs(f.width - f.height) <= 1) ids.push(f.id);
    else rejected.push(input.id);
  });
  const side = Math.round(CANVAS.height * 1.03125);
  const op = ids.length ? { op: 'set_transform', ids, x: Math.round((CANVAS.width - side) / 2), y: Math.round((CANVAS.height - side) / 2), width: side, height: side } : null;
  return { op, rejected };
}

/** CLI の失敗。opIndex は CLI が指した op の添字、work は特定できた作品の id */
class CliFailure extends Error {
  constructor(message, opIndex) {
    super(message);
    this.opIndex = opIndex;
  }
}

const sheetName = (n) => `sheet-${String(n + 1).padStart(2, '0')}`;

/** シート n の処理を実行し、CLI の失敗には原因の作品（特定できなければシートの全作品）を足す */
function inSheet(sheet, n, fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CliFailure) {
      e.message = e.work
        ? `作品 ${e.work}: ${e.message}`
        : `${e.message} ${sheetName(n)} の作品: ${sheet.items.map((i) => i.id).join(', ')}`;
    }
    throw e;
  }
}

/**
 * 番号を描く canvas を読み込む。CLI（cli/src/core/renderLoader.ts）と同じで、
 * kneiro-render.mjs の実体のフォルダ直下の node_modules だけを見る（祖先のフォルダは探さない）。
 */
function loadCanvas(render) {
  const dir = dirname(realpathSync(render));
  const target = join(dir, 'node_modules', '@napi-rs', 'canvas');
  let mod;
  let cause = '';
  try { mod = createRequire(join(dir, 'kneiro-render.mjs'))(target); } catch (e) { cause = `: ${e.message.split('\n')[0]}`; }
  if (typeof mod?.createCanvas !== 'function' || typeof mod?.loadImage !== 'function') {
    throw new Error(`番号を描く @napi-rs/canvas を読み込めません（${target}）${cause}`);
  }
  return mod;
}

/** 一覧画像の作品があるコマに、内側の境界線と左上の通し番号を描き足した PNG を返す */
async function labelSheet(canvas, png, { cell_width: w, cell_height: h, cols }, numbers) {
  if (![w, h, cols].every((v) => Number.isInteger(v) && v > 0)) throw new Error(`kneiro-render の出力にコマの寸法がありません: ${JSON.stringify({ cell_width: w, cell_height: h, cols })}`);
  const image = await canvas.loadImage(png);
  const sheet = canvas.createCanvas(image.width, image.height);
  const ctx = sheet.getContext('2d');
  ctx.drawImage(image, 0, 0);
  numbers.forEach((no, i) => {
    const x = (i % cols) * w;
    const y = Math.floor(i / cols) * h;
    ['#000000', '#ffffff'].forEach((color, ring) => {
      const inset = ring * BORDER;
      const left = x + inset;
      const top = y + inset;
      const width = w - inset * 2;
      const height = h - inset * 2;
      ctx.fillStyle = color;
      ctx.fillRect(left, top, width, BORDER);
      ctx.fillRect(left, top + height - BORDER, width, BORDER);
      ctx.fillRect(left, top, BORDER, height);
      ctx.fillRect(left + width - BORDER, top, BORDER, height);
    });
    const text = String(no);
    const boxX = x + BORDER * 2;
    const boxY = y + BORDER * 2;
    const boxWidth = text.length * DIGIT_WIDTH + BOX_PADDING * 2;
    ctx.fillStyle = '#000000';
    ctx.fillRect(boxX, boxY, boxWidth, BOX_HEIGHT);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, boxX + boxWidth / 2, boxY + BOX_HEIGHT / 2);
  });
  return sheet.toBuffer('image/png');
}

/** 成功した CLI の出力の data を返す。data の無い出力（kneiro-render）はそのまま返す */
function runCli(script, args, describe = (w) => JSON.stringify(w)) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { /* 下で失敗にする */ }
  if (r.status !== 0 || out?.ok !== true) throw new CliFailure(`CLI が失敗しました（${basename(script)} ${args[0]}）: ${(r.stdout || r.stderr || String(r.error)).trim().slice(0, 600)}`, out?.error?.op_index);
  if (r.stderr.trim()) console.warn(r.stderr.trim());
  const data = out.data ?? out;
  const warnings = [...(data.warnings ?? []), ...(data.diff?.entries ?? []).flatMap((e) => e.warnings ?? [])];
  for (const w of warnings) console.warn('warning:', describe(w));
  return data;
}

/** render の警告が指すプロジェクト内の id を作品の id に直し、シート名を付ける */
const describeRenderWarning = (sheet, n, newIds) => (warning) => {
  const work = (id) => sheet.items[newIds.indexOf(id)]?.id ?? id;
  const named = { ...warning };
  if (Array.isArray(named.object_ids)) named.object_ids = named.object_ids.map(work);
  if (named.object_id !== undefined) named.object_id = work(named.object_id);
  return `${sheetName(n)}: ${JSON.stringify(named)}`;
};

export async function main(argv) {
  const a = parseArgs(argv);
  if (insideRepo(a.out)) throw new Error('--out は git の管理外にしてください（画像はリポジトリに置かない）');
  const kneiro = join(resolve(a.cli), 'kneiro.mjs');
  const render = join(resolve(a.cli), 'kneiro-render.mjs');
  for (const s of [kneiro, render]) if (!existsSync(s)) throw new Error(`${s} がありません`);
  const canvas = loadCanvas(render); // 出力先に触る前に読み込む（失敗しても前回の出力が残る）
  const sheets = planSheets(loadInputs(a.files, { meta: a.meta, cover: a.cover }));
  const out = resolve(a.out);
  mkdirSync(out, { recursive: true });
  for (const f of readdirSync(out)) if (/^sheet-\d+\.png$/.test(f) || f === 'index.tsv') rmSync(join(out, f));
  const tmp = mkdtempSync(join(tmpdir(), 'kassets-preview-'));
  const rows = [['no', 'sheet', 'id', 'title']];
  const rejected = [];
  try {
    const projects = sheets.map((sheet, n) => inSheet(sheet, n, () => {
      const proj = join(tmp, `sheet${n}.kneiro`);
      const apply = (ops) => {
        const file = join(tmp, 'ops.json');
        writeFileSync(file, JSON.stringify({ version: 1, ops }));
        return runCli(kneiro, ['apply', proj, '--ops', file, '--yes']);
      };
      runCli(kneiro, ['new', proj, '--size', `${CANVAS.width}x${CANVAS.height}`, '--yes']);
      let newIds;
      try {
        newIds = apply([{ op: 'set_canvas_background', color: BG_COLOR }, ...sheet.ops]).new_ids;
      } catch (e) {
        e.work = sheet.items[e.opIndex - 1]?.id; // 添字0は背景色で、作品は1から並ぶ
        throw e;
      }
      if (newIds?.length !== sheet.items.length) throw new Error(`追加した件数が合いません: ${newIds?.length} / ${sheet.items.length}`);
      if (sheet.items.some((i) => i.cover)) {
        const objects = runCli(kneiro, ['get', 'objects', proj]).objects;
        const frames = newIds.map((id) => {
          const o = objects.find((x) => x.id === id);
          return o && { id, width: o.geometry.width, height: o.geometry.height };
        });
        const plan = coverPlan(sheet.items, frames);
        rejected.push(...plan.rejected);
        if (plan.op) apply([plan.op]);
      }
      return { proj, newIds };
    }));
    if (rejected.length) throw new Error(`枠が正方形でないため拡大できません（アプリの取り込みでも拡大されません）: ${rejected.join(', ')}`);
    // 番号の無い画像を --out に残さないよう、一時フォルダに描いて番号を付けたものだけを書く
    const rendered = sheets.map((sheet, n) => inSheet(sheet, n, () => {
      const { proj, newIds } = projects[n];
      const png = join(tmp, `${sheetName(n)}.png`);
      const layout = runCli(render, ['frame', proj, '--at-ms', sheet.atMs.join(','), '-o', png, '--sheet', '--cols', String(sheet.cols), '--scale', String(SCALE), '--force'], describeRenderWarning(sheet, n, newIds));
      return { png, layout };
    }));
    let no = 0;
    for (const [n, sheet] of sheets.entries()) {
      const name = `${sheetName(n)}.png`;
      const numbers = sheet.items.map(() => ++no);
      try {
        writeFileSync(join(out, name), await labelSheet(canvas, readFileSync(rendered[n].png), rendered[n].layout, numbers));
      } catch (e) {
        e.message = `${sheetName(n)} に番号を描けません: ${e.message}`;
        throw e;
      }
      sheet.items.forEach((input, i) => rows.push([String(numbers[i]), name, input.id, input.title ?? '']));
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const table = rows.map((r) => r.join('\t')).join('\n') + '\n';
  writeFileSync(join(out, 'index.tsv'), table);
  process.stdout.write(table);
  console.log(`OK ${sheets.length} シート → ${out}（左上から右へ、通し番号の順）`);
}

if (startedDirectly(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error('NG', e.message);
    process.exit(1);
  }
}
