// 持ち帰り用のレポートで顧客が動かすつまみを、プランの計算の要求に当てる（0030）。
// 反映の仕方はアプリの結果の画面の対策と同じ部品（workspace/levers.ts の applyLevers）を使う（同じ値なら同じ要求になる）。
// FP顧問料の入れる・入れないのつまみは 0288 でなくした（契約は入れたらどのプランにも入る）
import type { EngineRequest } from "../engine/types.ts";
import { monthlyMan } from "../presentation/format.ts";
import { applyLevers, readLevers } from "../workspace/levers.ts";
import type { TakeawayLeverKey, TakeawayPayload } from "./model.ts";

export type LeverConfig = TakeawayPayload["levers"];

/** 顧客が動かした値（動かしていない項目は持たない） */
export interface TryValues {
  levers: Partial<Record<TakeawayLeverKey, number>>;
}

export const NO_TRY: TryValues = { levers: {} };

/** そのプランのつまみの今の値（読めない項目は undefined） */
export function leverValues(req: EngineRequest, cfg: LeverConfig): Partial<Record<TakeawayLeverKey, number>> {
  const all = readLevers(req, cfg.self);
  const out: Partial<Record<TakeawayLeverKey, number>> = {};
  for (const it of cfg.items) {
    const v = all[it.key];
    if (v !== undefined) out[it.key] = v;
  }
  return out;
}

/** 顧客が動かした値をプランの要求に当てる（元の要求は変えない）。許していないつまみは当てない */
export function applyTry(req: EngineRequest, cfg: LeverConfig, v: TryValues): EngineRequest {
  const allowed = new Set(cfg.items.map((i) => i.key));
  const lv: Partial<Record<TakeawayLeverKey, number>> = {};
  for (const [k, x] of Object.entries(v.levers) as [TakeawayLeverKey, number][]) {
    const it = cfg.items.find((i) => i.key === k);
    if (it === undefined || !allowed.has(k) || !Number.isFinite(x)) continue;
    lv[k] = Math.max(it.min, Math.min(it.max, x));
  }
  return Object.keys(lv).length > 0 ? applyLevers(req, cfg.self, lv, cfg.reemployment !== null ? { reemployment: cfg.reemployment } : {}) : req;
}

/** つまみの値の文字（アプリの対策と同じ書き方） */
export function leverText(k: TakeawayLeverKey, v: number): string {
  if (k === "retireAge") return `${v}歳まで`;
  if (k === "pensionAge") return `${v}歳から`;
  if (k === "nisaMonthly") return v === 0 ? "なし" : `月${monthlyMan(v)}`;
  return `月${monthlyMan(v)}`;
}

/** 目盛りの文字 */
export const tickText = (k: TakeawayLeverKey, v: number): string => (k === "nisaMonthly" || k === "livingMonthly" ? (v === 0 ? "0" : `${v / 10000}万`) : String(v));
