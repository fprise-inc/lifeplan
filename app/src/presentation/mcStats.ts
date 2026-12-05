// 運用のばらつき（モンテカルロ。0287）の数え方と文（提示層の純粋な関数）。計算済みの通り（年ごとの金融資産）から数えるだけで、計算し直さない。
// - 帯: 年ごとに、通りの金融資産を小さい順に並べた 10%・25%・50%・75%・90% の所（まん中の8割・まん中の半分・まん中）
// - 「○歳まで金融資産が残った割合」（残したい額が0）: その年齢の年まで、一度も尽きなかった（金融資産がマイナス・不足が無い）通りの割合
// - 「○歳時点で金融資産が X万円以上残った割合」（残したい額が X）: その年齢の年の金融資産が X 以上の通りの割合
// - 「運用が振るわない1割の通りでも、○歳まで」: 通りごとに、尽きる（残したい額を下回る）年の前の年の年齢を出し、短い方から1割の所の年齢
// 割合には良し悪しの色や評価の言葉を付けない（0287）
import { man } from "./format.ts";

/** 1通り（表示の年に合わせた金融資産と、不足のある年の添え字） */
export interface McPath {
  readonly fin: readonly number[];
  readonly short: readonly number[];
}

export interface McBand {
  readonly p10: number[];
  readonly p25: number[];
  readonly p50: number[];
  readonly p75: number[];
  readonly p90: number[];
}

/** 小さい順に並べた値の q の所（0〜1。最も近い順位） */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i] as number;
}

/** 年ごとの帯（通りが無ければ空の列） */
export function bandOf(paths: readonly McPath[], years: number): McBand {
  const out: McBand = { p10: [], p25: [], p50: [], p75: [], p90: [] };
  if (paths.length === 0) return out;
  for (let t = 0; t < years; t++) {
    const v = paths.map((p) => p.fin[t] ?? 0).sort((a, b) => a - b);
    out.p10.push(quantile(v, 0.1));
    out.p25.push(quantile(v, 0.25));
    out.p50.push(quantile(v, 0.5));
    out.p75.push(quantile(v, 0.75));
    out.p90.push(quantile(v, 0.9));
  }
  return out;
}

/** その通りが t の年に「残している」か（残したい額が0なら尽きていない〔マイナスでも不足でもない〕、額があればその額以上） */
const keeps = (p: McPath, t: number, threshold: number): boolean => (threshold > 0 ? (p.fin[t] ?? 0) >= threshold : (p.fin[t] ?? 0) >= 0 && !p.short.includes(t));

/** 通りが最初に残さなくなる年の添え字（最後まで残せば null） */
export function firstMiss(p: McPath, years: number, threshold: number): number | null {
  for (let t = 0; t < years; t++) if (!keeps(p, t, threshold)) return t;
  return null;
}

/** 年齢の年の添え字（その年齢の年が無ければ、表の最初・最後の年に寄せる。本人の年齢の無い年は飛ばす） */
export function indexOfAge(ages: readonly (number | null)[], age: number): number {
  let last = -1;
  for (let t = 0; t < ages.length; t++) {
    const a = ages[t];
    if (a === null || a === undefined) continue;
    if (a >= age) return t;
    last = t;
  }
  return Math.max(0, last);
}

export interface McAgeStats {
  /** 選んだ年齢（表に無ければ寄せた年齢）と、その年 */
  age: number;
  index: number;
  /** 残した通りの数と全体の数 */
  kept: number;
  total: number;
  /** その年齢の年の金融資産の、振るわない1割・まん中・上振れの1割 */
  low: number;
  mid: number;
  high: number;
}

/** 選んだ年齢の数字（残したい額が0ならその年齢まで尽きなかった通り、額があればその年齢の時点でその額以上の通り） */
export function ageStats(paths: readonly McPath[], ages: readonly (number | null)[], age: number, threshold: number): McAgeStats {
  const index = indexOfAge(ages, age);
  const years = ages.length;
  let kept = 0;
  for (const p of paths) {
    if (threshold > 0) {
      if (keeps(p, index, threshold)) kept++;
    } else {
      const miss = firstMiss(p, years, 0);
      if (miss === null || miss > index) kept++;
    }
  }
  const v = paths.map((p) => p.fin[index] ?? 0).sort((a, b) => a - b);
  return { age: ages[index] ?? age, index, kept, total: paths.length, low: quantile(v, 0.1), mid: quantile(v, 0.5), high: quantile(v, 0.9) };
}

export interface McLowTenth {
  /** 振るわない1割の通りが残せる最後の年齢（残せる年が無ければ null） */
  age: number | null;
  /** 表の最後の年まで残せる（尽きない・その額を下回らない） */
  never: boolean;
}

/** 運用が振るわない1割の通りでも、何歳まで残せるか（通りごとの残せる最後の年の、短い方から1割の所） */
export function lowTenth(paths: readonly McPath[], ages: readonly (number | null)[], threshold: number): McLowTenth {
  const years = ages.length;
  if (paths.length === 0 || years === 0) return { age: null, never: false };
  // 残せる最後の年の添え字（最後まで残せば years-1、最初の年から残せなければ -1）。表の最後まで残す通りは years で数える
  const last = paths.map((p) => {
    const miss = firstMiss(p, years, threshold);
    return miss === null ? years : miss - 1;
  });
  last.sort((a, b) => a - b);
  const t = quantile(last, 0.1);
  if (t >= years) return { age: lastAge(ages), never: true };
  if (t < 0) return { age: null, never: false };
  return { age: ageAt(ages, t), never: false };
}

const lastAge = (ages: readonly (number | null)[]): number | null => {
  for (let t = ages.length - 1; t >= 0; t--) if (ages[t] !== null && ages[t] !== undefined) return ages[t] as number;
  return null;
};
const ageAt = (ages: readonly (number | null)[], t: number): number | null => {
  for (let k = t; k >= 0; k--) if (ages[k] !== null && ages[k] !== undefined) return ages[k] as number;
  return null;
};

// ---- 文 ----

/** 万円の文字（1,000万円・▲200万円） */
export function manText(yen: number): string {
  return `${man(yen)}万円`;
}

/** 大きい額の文字（1億円以上は「5億8,025万円」。1億円未満は manText と同じ） */
export function largeManText(yen: number): string {
  const man = Math.round(yen / 10000);
  if (Math.abs(man) < 10000) return manText(yen);
  const oku = Math.trunc(man / 10000);
  const rest = Math.abs(man % 10000);
  return `${oku < 0 ? "▲" : ""}${Math.abs(oku).toLocaleString("ja-JP")}億${rest === 0 ? "" : rest.toLocaleString("ja-JP") + "万"}円`;
}

/** 上振れの帯が図の上で切れているときの一文（縦の目盛りは伸ばさない） */
export function clipNoteText(high: number): string {
  return `上振れの通りは図の上に続きます（上振れの1割 ${largeManText(high)}）`;
}

/** 割合（%。整数） */
export const pctText = (kept: number, total: number): string => `${total === 0 ? 0 : Math.round((kept / total) * 100)}%`;

/** 割合の行の見出し（残したい額で変わる） */
export function ratioTitle(age: number, threshold: number): string {
  return threshold > 0 ? `${age}歳時点で金融資産が ${manText(threshold)}以上残った割合` : `${age}歳まで金融資産が残った割合`;
}

/** 運用が振るわない1割の行 */
export function lowTenthText(l: McLowTenth, threshold: number): string {
  if (threshold > 0) {
    if (l.age === null) return `運用が振るわない1割の通りでは、${manText(threshold)}以上を保てません`;
    return l.never ? `運用が振るわない1割の通りでも、${l.age}歳まで ${manText(threshold)}以上を保てます（表の最後まで）` : `運用が振るわない1割の通りでも、${l.age}歳まで ${manText(threshold)}以上を保てます`;
  }
  if (l.age === null) return "運用が振るわない1割の通りでは、金融資産がすぐに尽きます";
  return l.never ? `運用が振るわない1割の通りでも、${l.age}歳まで尽きません` : `運用が振るわない1割の通りでも、金融資産は${l.age}歳まで残ります`;
}

/**
 * いつもの線との食い違いをつなぐ一文（いつもの見通しで「100歳まで持ちます」と出ているのに割合が低く見えるとき）。いつもの線は毎年の利回りを
 * 1,000通りのまん中の値にした線で、積み立てる間はまん中の通りとほぼ重なる。取り崩しの間は、振るわない年の取り崩しが響くので、まん中の通りは少し下になる
 */
export function bridgeText(lastsAge: number | null): string {
  const head = "いつもの線は、毎年の利回りを1,000通りのまん中の値にして計算した線です。";
  return lastsAge === null ? `${head}取り崩しの間に運用が振るわない年が続くと、尽きる通りもあります` : `${head}取り崩しの間に運用が振るわない年が続くと、${lastsAge}歳より前に尽きる通りもあります`;
}

/** 注意書き（案の文と、割合の扱いの一文） */
export const MC_NOTES: readonly string[] = [
  "運用の成績を、過去の値動きの大きさ（GPIF の基本ポートフォリオの推計に使われた値）から毎年ばらつかせて1,000通り計算した目安です。将来の予測や保証ではありません。収入・支出・物価・年金はいつもの計算のままで、運用の利回りだけをばらつかせています。",
  "割合は目安です。100%に近づけるほど、今の暮らしを切り詰めすぎることもあります。",
];

/** 配分の無い器（利回りを直接入れた器）があるときの注意書き */
export const MC_DIRECT_NOTE = "資産の配分を入れずに利回りを直接入れた口座は、GPIF の基本ポートフォリオ（4資産25%ずつ）と同じ値動きの大きさ（年10.34%）でばらつかせています。";
