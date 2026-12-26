// License: see LICENSE-VIEWER.txt (proprietary; this build input imports the KiraNeiro app code)
// kneiro-assets ビューアの核。KiraNeiro 本体（A_Projects/2026-003_KiraNeiro/app/src/lib）の図形・効果音コードをそのままバンドルする（再実装しない）。
// scripts/build-kit.mjs が viewer/kit.js（IIFE・グローバル KN）に生成する。DOM を参照しない注入版（*With）だけを使う。
import { renderCompositeToCanvasWith, compositeFrame } from '../../A_Projects/2026-003_KiraNeiro/app/src/lib/shapeGen/shapeComposite';
import { renderShapeToCanvas } from '../../A_Projects/2026-003_KiraNeiro/app/src/lib/shapeGen/renderShape';
import { getShapeDef } from '../../A_Projects/2026-003_KiraNeiro/app/src/lib/shapeGen/shapeDefs';
import { normalizeShapeSpec, normalizeCompositeSpec, COMPOSITE_PARTS_LIMITS_STORED, resolveShapeParams, resolveShapeStyle, resolveShapePixelSize } from '../../A_Projects/2026-003_KiraNeiro/app/src/lib/shapeGen/shapeSpec';
import { renderSoundSpec } from '../../A_Projects/2026-003_KiraNeiro/app/src/lib/soundGen/renderSoundSpec';
import { validateSoundSpec } from '../../A_Projects/2026-003_KiraNeiro/app/src/lib/soundGen/soundSpec';
import { soundDurationMs } from '../../A_Projects/2026-003_KiraNeiro/app/src/lib/soundGen/soundSpecDuration';

// 部品数の上限は CLI と同じ（256）。AI 用の既定（少なめ）だと部品の多い背景（common/backdrop/）が通らない
const CANVAS = { width: 1920, height: 1080 };

/** 意味検査。本体の正規化・検証関数を通す。戻りは { ok, error?, durationMs? }（durationMs は効果音のみ） */
export function checkOp(kind: string, opIn: any): { ok: boolean; error?: string; durationMs?: number } {
  try {
    // 本体の検査は isPlainObject（Object.prototype 一致）を使う。別 realm（Node の vm）から渡された値でも通るよう、この realm で作り直す
    const op = JSON.parse(JSON.stringify(opIn));
    if (kind === 'shape') {
      const r = normalizeShapeSpec(op.shape_id, op);
      return r.ok ? { ok: true } : { ok: false, error: `shape: ${r.field}` };
    }
    if (kind === 'shape_composite') {
      const r = normalizeCompositeSpec(op, COMPOSITE_PARTS_LIMITS_STORED);
      return r.ok ? { ok: true } : { ok: false, error: `shape_composite: ${r.field}` };
    }
    if (kind === 'sound') {
      const r = validateSoundSpec(op.spec);
      return r.ok ? { ok: true, durationMs: soundDurationMs(r.spec) } : { ok: false, error: `sound: ${r.issues[0]?.path ?? ''} ${r.issues[0]?.code ?? ''}` };
    }
    return { ok: true }; // line・line_composite は構造検査のみ
  } catch (e) {
    return { ok: false, error: String(e && (e as Error).message) };
  }
}

/** 図形・組み合わせを target canvas に長辺 maxPx で描く。未対応の kind は false */
export function drawShape(target: HTMLCanvasElement, kind: string, op: any, maxPx: number): boolean {
  const mk = () => document.createElement('canvas');
  let src: HTMLCanvasElement;
  if (kind === 'shape') {
    const n = normalizeShapeSpec(op.shape_id, op);
    if (!n.ok) throw new Error('shape: ' + n.field);
    const def = getShapeDef(op.shape_id);
    const size = resolveShapePixelSize(CANVAS, def.defaultAspect, n.spec.sizePercent);
    src = mk();
    renderShapeToCanvas(src, def, resolveShapeParams(def, n.spec), resolveShapeStyle(def, n.spec), size);
  } else if (kind === 'shape_composite') {
    const n = normalizeCompositeSpec(op, COMPOSITE_PARTS_LIMITS_STORED);
    if (!n.ok) throw new Error('shape_composite: ' + n.field);
    src = renderCompositeToCanvasWith(n.spec, compositeFrame(n.spec, CANVAS).view, mk);
  } else return false;
  const k = Math.min(1, maxPx / Math.max(src.width, src.height));
  target.width = Math.max(1, Math.round(src.width * k));
  target.height = Math.max(1, Math.round(src.height * k));
  const ctx = target.getContext('2d')!;
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(src, 0, 0, target.width, target.height);
  return true;
}

/** 効果音の PCM（seed 決定的）。 */
export async function renderPcm(opIn: any): Promise<{ channels: Float32Array[]; sampleRate: number }> {
  const op = JSON.parse(JSON.stringify(opIn));
  const r = validateSoundSpec(op.spec);
  if (!r.ok) throw new Error('sound: invalid');
  return renderSoundSpec(r.spec);
}
