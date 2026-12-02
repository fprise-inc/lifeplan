// 住宅ローンの返済の逆算（元利均等・最初の金利の段だけ）。簡易版のシートの「残高」「毎月の返済額」から、仮の金利で返済期間か残高を解く。
// 入力の画面の住まい・ローンのカードの逆算（app/src/workspace/input/loanMath.ts）と同じ式（月の利率は年利÷12）
import { addMonths, ymIndex } from "./months.ts";
import { presetNum } from "./presets.ts";
import type { Member } from "./types.ts";

/** 今の残高・毎月の返済額・年利から、返しきるまでの月数（切り上げ）。利息に届かない返済額なら null */
export function monthsFromPayment(balance: number, payment: number, annualRate: number): number | null {
  if (payment <= 0 || balance <= 0) return null;
  const r = annualRate / 12;
  if (r === 0) return Math.max(1, Math.ceil(balance / payment - 1e-9));
  if (payment <= balance * r) return null;
  return Math.max(1, Math.ceil(-Math.log(1 - (balance * r) / payment) / Math.log(1 + r) - 1e-9));
}

/** 元利均等の毎月の返済額（計算エンジンと同じく円未満切り捨て。浮動小数の誤差でちょうどの額が1円下がらないよう、わずかに足してから切り捨てる） */
function flooredPayment(balance: number, r: number, months: number): number {
  return Math.floor((r === 0 ? balance / months : (balance * r) / (1 - Math.pow(1 + r, -months))) + 1e-6);
}

/**
 * 毎月の返済額・年利・月数から、今の残高（円）。計算エンジンの返済額（円未満切り捨て）が入れた額と同じになる、解いた値に近い額を選ぶ
 * （無ければ四捨五入。app の loanMath.ts と同じ。0267）。解けなければ null
 */
export function principalFromPayment(payment: number, annualRate: number, months: number): number | null {
  if (months <= 0 || payment <= 0) return null;
  const r = annualRate / 12;
  const center = Math.round(r === 0 ? payment * months : (payment * (1 - Math.pow(1 + r, -months))) / r);
  for (let k = 0; k <= 5; k++) {
    for (const c of k === 0 ? [center] : [center + k, center - k]) {
      if (c > 0 && flooredPayment(c, r, months) === payment) return c;
    }
  }
  return center;
}

/**
 * 今の残高・年利・月数から、毎月の返済額（円。切り上げ: その額で返すと、monthsFromPayment が同じ月数に戻る）。解けなければ null。
 * 詳細版のシートに会社からの借入金の前回の値を記入するときに使う
 */
export function paymentFromBalance(balance: number, annualRate: number, months: number): number | null {
  if (months <= 0 || balance <= 0 || !Number.isFinite(annualRate)) return null;
  const r = annualRate / 12;
  return Math.ceil((r === 0 ? balance / months : (balance * r) / (1 - Math.pow(1 + r, -months))) - 1e-9);
}

/**
 * 返済期間の標準の値: 35年。完済が80歳を超えるなら80歳まで（年の単位。入力の画面の新しい住宅ローンも、ここを使う）。
 * 年数と年齢は presets.ts の目安（事務所の推定の値があればその値）
 */
export function standardTermMonths(m: Pick<Member, "birth">, start: string): number {
  const at = addMonths(m.birth.birthYearMonth, presetNum("preset.loan.mortgage.payoffAge") * 12);
  const limit = ymIndex(at) - ymIndex(start);
  return Math.max(12, Math.min(presetNum("preset.loan.mortgage.termYears") * 12, Math.floor(limit / 12) * 12));
}
