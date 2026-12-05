// 運用のばらつき（モンテカルロ。0287）: 資産の種類ごとの年の利回りを、相関のある対数正規分布で毎年ばらつかせ、何通りも計算する。
// - ばらつかせるのは運用の利回りだけ（収入・支出・物価・賃金・年金はいつもの計算のまま）。1通りの計算は、ふつうの計算と同じエンジンで、
//   資産運用の入れ方（0026）を重ねた後の入力の利回りだけを書き換えて行う（iDeCo・NISA・課税口座の税・取り崩しの順番もそのまま効く）
// - 書き換え方: 資産の配分のある器が使う資産の種類は、前提の資産の種類ごとの利回り（assetReturns）の年ごとの値に書く。配分の無い運用の器
//   （FP が器の利回りを直接入れた器・運用利回りで計算する器）は、器の利回りの例外の年（returnExceptions）に毎年の値を書く。
//   この値は「組み合わせの値動き」（既定は GPIF の基本ポートフォリオ〔4資産25%ずつ〕で組み合わせた値動きの大きさ）でばらつかせる。
//   利回りの段階（returnStages）を持つ器は、配分の段だけが資産の種類の利回りでばらつく（器の利回りの段はばらつかない）
// - 真ん中をいつもの線に合わせる補正（2つ）:
//   1. 1年の増え方（1＋利回り）の真ん中（中央値）が、いつもの計算の（1＋利回り）になる対数正規分布にする。期待リターンは長い期間の平均の
//      年率（幾何平均。0026）なので、1つの資産の種類なら、何年分を掛けた増え方の真ん中もいつもの線と同じになる
//   2. 毎年配分を戻す（リバランスする）器は、値動きの違う資産の種類を組み合わせると、増え方の真ん中が配分でならした値より高くなる
//      （分散の効果。対数で ½（Σ w·σ² − 組み合わせの σ²））。世帯の配分（calibrationMix）で求めたこの分を、資産の種類の対数の増え方から毎年引く
// - 値動きの大きさ σ は、（1＋利回り）の標準偏差が σ になるように対数の幅 s を決める: s² = ln((1＋√(1＋4σ²/(1＋μ)²))/2)
// - 乱数は種（seed）と通りの番号から決まる（どの順・どこで計算しても、同じ番号の通りは同じ値）。相関はコレスキー分解で付ける。相関の表が
//   正定値でなければ、単位行列へ少しずつ寄せて正定値にする
import { EngineError } from "../errors.ts";
import { parseYm, yearOf } from "../time/month.ts";
import { derivedId } from "./overlay.ts";
import { createBatchContext, runEngine, type BatchContext } from "./run.ts";
import type { AccountInput, EngineInput, EngineRequest, YearSeries } from "./types.ts";

/** 運用する器（器の利回りの例外の年でばらつかせる。sdk/helpers.ts の INVEST_KINDS と同じ） */
const INVEST_KINDS: ReadonlySet<string> = new Set(["taxable", "nisa", "childNisa", "juniorNisa", "legacyNisa", "ideco", "corporateDc", "esop", "pooled"]);
/** ばらつかせない資産の種類（預金・不動産） */
const FIXED_CLASSES: ReadonlySet<string> = new Set(["cash.deposit", "realEstate"]);
/** 預金の利回りで計算する資産の種類（sdk/helpers.ts と同じ） */
const DEPOSIT_CLASSES: ReadonlySet<string> = new Set(["cash.deposit", "cash.foreign"]);

/** モンテカルロの設定（画面が渡す） */
export interface MonteCarloOptions {
  /** 乱数の種（整数） */
  readonly seed: number;
  /** 計算する通りの番号の範囲（from 以上 to 未満。0 から） */
  readonly from: number;
  readonly to: number;
  /** 資産の種類ごとの値動きの大きさ（年率の標準偏差。10進の文字） */
  readonly volatility: Readonly<Record<string, string>>;
  /** 資産の種類の間の相関（「種類|種類」→ 値。書いていない組は0） */
  readonly correlation: Readonly<Record<string, number>>;
  /** 配分の無い器の組み合わせ（資産の種類 → 割合）。省略は GPIF の基本ポートフォリオ（4資産25%ずつ） */
  readonly portfolio?: Readonly<Record<string, string>>;
  /** 分散の効果を引く補正に使う配分（資産の種類 → 割合）。省略は、運用する器の配分を器の残高（0なら1円と数える）で重み付けして合わせた配分 */
  readonly calibrationMix?: Readonly<Record<string, string>>;
  /** 1回に計算する通りの数ごとに、使い回しの記録を捨てる（記憶の使い過ぎを防ぐ。省略は 50） */
  readonly resetEvery?: number;
}

/** GPIF の基本ポートフォリオ（第5期。国内債券・外国債券・国内株式・外国株式を25%ずつ） */
export const GPIF_PORTFOLIO: Readonly<Record<string, string>> = { "bond.domestic": "0.25", "bond.global": "0.25", "equity.domestic": "0.25", "equity.global": "0.25" };

/** 1通りの結果: 年ごとの金融資産（表の cf.balance.financial の合計。円）と、不足（cf.balance.shortfall が正）の年の位置（years の添え字） */
export interface MonteCarloPath {
  readonly i: number;
  readonly fin: readonly number[];
  readonly short: readonly number[];
}

// ---- 乱数 ----

/** 32ビットの混ぜ合わせ（種と通りの番号から、通りごとの乱数の始まりを作る） */
function mix32(a: number, b: number): number {
  let h = (Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x6a09e667, 0xc2b2ae35)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** 決まった種からの一様乱数（mulberry32。0 より大きく 1 より小さい） */
export function uniformStream(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return u === 0 ? 1 / 8589934592 : u;
  };
}

/** 標準正規乱数（ボックス＝ミュラー法。2つずつ作る） */
export function normalStream(seed: number): () => number {
  const u = uniformStream(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const s = spare;
      spare = null;
      return s;
    }
    const r = Math.sqrt(-2 * Math.log(u()));
    const th = 2 * Math.PI * u();
    spare = r * Math.sin(th);
    return r * Math.cos(th);
  };
}

/** 相関の表のコレスキー分解（下三角）。正定値でなければ単位行列へ寄せる（(1−λ)R＋λI。λ は 0.05 刻み） */
export function choleskyOf(r: readonly (readonly number[])[]): number[][] {
  const n = r.length;
  for (let k = 0; k <= 20; k++) {
    const lambda = k * 0.05;
    const l: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      for (let j = 0; j <= i; j++) {
        const rij = i === j ? 1 : (1 - lambda) * (r[i]?.[j] ?? 0);
        let s = rij;
        for (let m = 0; m < j; m++) s -= (l[i]?.[m] ?? 0) * (l[j]?.[m] ?? 0);
        if (i === j) {
          if (s <= 1e-12) {
            ok = false;
            break;
          }
          (l[i] as number[])[j] = Math.sqrt(s);
        } else (l[i] as number[])[j] = s / (l[j]?.[j] ?? 1);
      }
    }
    if (ok) return l;
  }
  // 単位行列（相関なし）
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
}

/** （1＋利回り）の標準偏差が sigma、中央値が 1＋mu になる対数正規の、対数の幅 s */
export function logSpread(mu: number, sigma: number): number {
  const g = 1 + mu;
  if (!(sigma > 0) || !(g > 0)) return 0;
  const x = (1 + Math.sqrt(1 + (4 * sigma * sigma) / (g * g))) / 2;
  return Math.sqrt(Math.log(x));
}

// ---- 1通りの利回り ----

const corrOf = (c: Readonly<Record<string, number>>, a: string, b: string): number => (a === b ? 1 : (c[`${a}|${b}`] ?? c[`${b}|${a}`] ?? 0));
const seriesAt = (s: YearSeries | undefined, y: number): string | undefined => (s === undefined ? undefined : (s.byYear?.[String(y)] ?? s.default));
/** 率を10進の文字にする（小数第8位まで。末尾の0は削る） */
const rateText = (v: number): string => {
  const t = v.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  return t === "-0" || t === "" ? "0" : t;
};

/** 通りに使う資産の種類の並び（決まった順）と、配分の無い器の組み合わせ */
interface Plan {
  /** ばらつかせる資産の種類（値動きの大きさのある物。名前の順） */
  readonly classes: readonly string[];
  readonly sigma: readonly number[];
  readonly chol: readonly (readonly number[])[];
  /** 組み合わせの重み（classes の並び）と組み合わせの値動きの大きさ */
  readonly weights: readonly number[];
  readonly portfolioSigma: number;
  /** 資産の種類の対数の増え方から毎年引く分（分散の効果）。null は入力の器の配分から求める */
  readonly drift: number | null;
  /** 相関の表（classes の並び） */
  readonly corr: readonly (readonly number[])[];
  readonly years: readonly number[];
}

/** 重み w（合計1）の組み合わせの分散 w'Σw と、Σ w·σ² */
function mixVariance(weights: readonly number[], sigma: readonly number[], r: readonly (readonly number[])[]): { v: number; own: number } {
  let v = 0;
  let own = 0;
  for (let i = 0; i < weights.length; i++) {
    own += (weights[i] ?? 0) * (sigma[i] ?? 0) ** 2;
    for (let j = 0; j < weights.length; j++) v += (weights[i] ?? 0) * (weights[j] ?? 0) * (sigma[i] ?? 0) * (sigma[j] ?? 0) * (r[i]?.[j] ?? 0);
  }
  return { v, own };
}

/** 分散の効果（対数で ½（Σ w·σ² − w'Σw））。配分に値動きのある種類が無ければ0 */
function driftOf(mix: Readonly<Record<string, string>>, classes: readonly string[], sigma: readonly number[], r: readonly (readonly number[])[]): number {
  const w = weightsOf(mix, classes);
  if (w === null) return 0;
  const m = mixVariance(w, sigma, r);
  return Math.max(0, (m.own - m.v) / 2);
}

/** 運用する器の配分を、器の残高（0なら1円）で重み付けして合わせた配分（利回りの段階の配分は数えない） */
function accountsMix(accounts: readonly AccountInput[]): Record<string, string> {
  const out = new Map<string, number>();
  for (const a of accounts) {
    if (!INVEST_KINDS.has(a.kind) || (a.assetMix?.length ?? 0) === 0) continue;
    const box = a.marketValue as { value?: number; state?: string } | undefined;
    const value = Math.max(1, box !== undefined && (box.state === "confirmed" || box.state === "estimated") ? (box.value ?? 0) : 0);
    const total = (a.assetMix ?? []).reduce((s, m) => s + Math.max(0, Number(m.share)), 0);
    if (!(total > 0)) continue;
    for (const m of a.assetMix ?? []) out.set(m.assetClass, (out.get(m.assetClass) ?? 0) + (value * Math.max(0, Number(m.share))) / total);
  }
  return Object.fromEntries([...out].map(([k, v]) => [k, String(v)]));
}

/** 割合の表を classes の並びの重み（合計1）にする（値動きの大きさの無い種類は数えない。合計0なら null） */
function weightsOf(mix: Readonly<Record<string, string>>, classes: readonly string[]): number[] | null {
  const raw = classes.map((c) => Math.max(0, Number(mix[c] ?? "0")));
  const total = raw.reduce((s, x) => s + x, 0);
  return total > 0 ? raw.map((x) => x / total) : null;
}

export function planOf(options: MonteCarloOptions, years: readonly number[]): Plan {
  const portfolio = options.portfolio ?? GPIF_PORTFOLIO;
  const names = new Set<string>();
  for (const [k, v] of Object.entries(options.volatility)) if (Number(v) > 0 && !FIXED_CLASSES.has(k)) names.add(k);
  const bad = (): never => {
    throw new EngineError("E_ARGUMENT", ["montecarlo.portfolio"]);
  };
  for (const k of Object.keys(portfolio)) if (!(Number(options.volatility[k] ?? "0") > 0)) bad();
  const classes = [...names].sort();
  const sigma = classes.map((c) => Number(options.volatility[c]));
  const r = classes.map((a) => classes.map((b) => corrOf(options.correlation, a, b)));
  const chol = choleskyOf(r);
  const weights = weightsOf(portfolio, classes) ?? bad();
  const pv = mixVariance(weights, sigma, r);
  const drift = options.calibrationMix === undefined ? null : driftOf(options.calibrationMix, classes, sigma, r);
  return { classes, sigma, chol, weights, portfolioSigma: Math.sqrt(Math.max(0, pv.v)), drift, corr: r, years };
}

/** 1通りの、年ごとの資産の種類の標準正規の値（相関あり）と、組み合わせの値（標準正規） */
export interface PathShocks {
  readonly z: ReadonlyMap<string, readonly number[]>;
  readonly portfolio: readonly number[];
}

export function shocksOf(plan: Plan, seed: number, index: number): PathShocks {
  const next = normalStream(mix32(seed, index));
  const n = plan.classes.length;
  const z = plan.classes.map(() => new Array<number>(plan.years.length).fill(0));
  const portfolio = new Array<number>(plan.years.length).fill(0);
  for (let t = 0; t < plan.years.length; t++) {
    const e = Array.from({ length: n }, () => next());
    let p = 0;
    for (let i = 0; i < n; i++) {
      let v = 0;
      const row = plan.chol[i] as readonly number[];
      for (let j = 0; j <= i; j++) v += (row[j] ?? 0) * (e[j] ?? 0);
      (z[i] as number[])[t] = v;
      p += (plan.weights[i] ?? 0) * (plan.sigma[i] ?? 0) * v;
    }
    portfolio[t] = plan.portfolioSigma > 0 ? p / plan.portfolioSigma : 0;
  }
  return { z: new Map(plan.classes.map((c, i) => [c, z[i] as number[]])), portfolio };
}

/** 書き換えた後の利回り（1＋利回り）×exp(s·z − drift) − 1 */
const shocked = (base: string, sigma: number, z: number, drift = 0): string => {
  const mu = Number(base);
  return rateText((1 + mu) * Math.exp(logSpread(mu, sigma) * z - drift) - 1);
};

/** 器が使う資産の種類（配分と、利回りの段階の配分の段） */
function mixClasses(a: AccountInput): string[] {
  const out: string[] = [];
  for (const m of a.assetMix ?? []) out.push(m.assetClass);
  for (const s of a.returnStages ?? []) for (const m of s.assetMix ?? []) out.push(m.assetClass);
  return out;
}

/**
 * 資産運用の入れ方を重ねた後の入力に、1通りの利回りを書く（runEngine の afterInvestment）。
 * 配分のある器の資産の種類は前提の資産の種類ごとの利回りに、配分の無い運用の器は器の利回りの例外の年に、毎年の値を書く
 */
export function applyShocks(input: EngineInput, plan: Plan, shocks: PathShocks): EngineInput {
  const a = input.assumptions;
  const sigmaOf = new Map(plan.classes.map((c, i) => [c, plan.sigma[i] as number]));
  const used = new Set<string>();
  for (const acc of input.household.accounts) if (INVEST_KINDS.has(acc.kind) || (acc.assetMix?.length ?? 0) > 0) for (const c of mixClasses(acc)) if (!FIXED_CLASSES.has(c)) used.add(c);
  const assetReturns: Record<string, YearSeries> = { ...(a.assetReturns ?? {}) };
  const drift = plan.drift ?? driftOf(accountsMix(input.household.accounts), plan.classes, plan.sigma, plan.corr);
  for (const c of [...used].sort()) {
    const own = a.assetReturns?.[c];
    const z = shocks.z.get(c);
    const sigma = z === undefined ? plan.portfolioSigma : (sigmaOf.get(c) as number);
    const zs = z ?? shocks.portfolio;
    const byYear: Record<string, string> = {};
    plan.years.forEach((y, t) => {
      // 前提に無い資産の種類は、エンジンと同じ代わり（預金の種類は預金の利回り〔省略は運用利回り〕、ほかは運用利回り）
      const base = seriesAt(own, y) ?? (DEPOSIT_CLASSES.has(c) ? (seriesAt(a.depositReturn, y) ?? seriesAt(a.investmentReturn, y)) : seriesAt(a.investmentReturn, y)) ?? "0";
      byYear[String(y)] = shocked(base, sigma, zs[t] ?? 0, z === undefined ? 0 : drift);
    });
    assetReturns[c] = { default: own?.default ?? seriesAt(a.investmentReturn, plan.years[0] ?? 0) ?? "0", byYear };
  }
  const accounts = input.household.accounts.map((acc) => {
    if (!INVEST_KINDS.has(acc.kind) || (acc.assetMix?.length ?? 0) > 0 || (acc.returnStages?.length ?? 0) > 0) return acc;
    // 配分の無い運用の器: 器の利回り（無ければ運用利回り。例外の年はその値）を組み合わせの値動きでばらつかせる
    const own = new Map((acc.returnExceptions ?? []).map((x) => [x.year, x.expectedReturn]));
    const returnExceptions = plan.years.map((y, t) => ({ id: derivedId(acc.id, 1000 + t), year: y, expectedReturn: shocked(own.get(y) ?? acc.expectedReturn ?? seriesAt(a.investmentReturn, y) ?? "0", plan.portfolioSigma, shocks.portfolio[t] ?? 0) }));
    return { ...acc, returnExceptions } as AccountInput;
  });
  return { ...input, assumptions: { ...a, ...(used.size > 0 ? { assetReturns } : {}) }, household: { ...input.household, accounts } };
}

/** 表の年ごとの金融資産（cf.balance.financial の合計）と、不足のある年の位置 */
function financialOf(table: readonly { row: string; year: number; amount: number }[], years: readonly number[]): { fin: number[]; short: number[] } {
  const at = new Map(years.map((y, i) => [y, i]));
  const fin = new Array<number>(years.length).fill(0);
  const short = new Set<number>();
  for (const c of table) {
    const i = at.get(c.year);
    if (i === undefined) continue;
    if (c.row === "cf.balance.financial") fin[i] = (fin[i] ?? 0) + c.amount;
    else if (c.row === "cf.balance.shortfall" && c.amount > 0) short.add(i);
  }
  return { fin, short: [...short].sort((a, b) => a - b) };
}

/** モンテカルロの計算（1つの範囲の通りを、少しずつ計算する） */
export interface MonteCarloRunner {
  /** 表の年 */
  readonly years: readonly number[];
  /** 次の count 通りを計算する（範囲の終わりまで）。done は範囲を全部計算したか */
  next(count: number): { paths: MonteCarloPath[]; done: boolean };
}

function readOptions(v: unknown): MonteCarloOptions {
  const o = v as Partial<MonteCarloOptions> | null;
  const bad = (id: string): never => {
    throw new EngineError("E_ARGUMENT", [`montecarlo.${id}`]);
  };
  if (o === null || typeof o !== "object") return bad("options");
  if (!Number.isInteger(o.seed)) bad("seed");
  if (!Number.isInteger(o.from) || !Number.isInteger(o.to) || (o.from as number) < 0 || (o.to as number) < (o.from as number) || (o.to as number) > 100000) bad("range");
  if (o.volatility === null || typeof o.volatility !== "object") bad("volatility");
  for (const v of Object.values(o.volatility as object)) if (typeof v !== "string" || !/^\d+(\.\d+)?$/.test(v) || Number(v) > 2) bad("volatility");
  if (o.correlation === null || typeof o.correlation !== "object") bad("correlation");
  for (const v of Object.values(o.correlation as object)) if (typeof v !== "number" || !(v >= -1 && v <= 1)) bad("correlation");
  return o as MonteCarloOptions;
}

export function createMonteCarloRunner(request: EngineRequest, packs: readonly unknown[], options: MonteCarloOptions): MonteCarloRunner {
  const base = yearOf(parseYm(request.input.baseMonth));
  const years = Array.from({ length: Math.max(0, request.input.endYear - base + 1) }, (_, i) => base + i);
  const plan = planOf(options, years);
  const every = Math.max(1, options.resetEvery ?? 50);
  let batch: BatchContext | null = null;
  let done = 0;
  let i = options.from;
  return {
    years,
    next(count: number) {
      const paths: MonteCarloPath[] = [];
      for (let k = 0; k < count && i < options.to; k++, i++) {
        if (batch === null || done % every === 0) batch = createBatchContext(packs);
        const shocks = shocksOf(plan, options.seed, i);
        const r = runEngine(request, packs, { preview: true, batch, afterInvestment: (input) => applyShocks(input, plan, shocks) });
        paths.push({ i, ...financialOf(r.table as unknown as readonly { row: string; year: number; amount: number }[], years) });
        done++;
      }
      return { paths, done: i >= options.to };
    },
  };
}

/** JSON の入口（まとめた JS の FinanciaEngine.createMonteCarlo）。next は {"years", "paths", "done"} か {"error"} を返す */
export function createMonteCarloJson(requestJson: string, packsJson: string, optionsJson: string): { next(count: number): string } {
  let runner: MonteCarloRunner | null = null;
  let failure: string | null = null;
  const fail = (e: unknown): string => {
    if (e instanceof EngineError) return JSON.stringify({ error: { code: e.code, ids: e.ids } });
    if (e instanceof SyntaxError) return JSON.stringify({ error: { code: "E_INPUT_SCHEMA", ids: ["json"] } });
    throw e;
  };
  try {
    runner = createMonteCarloRunner(JSON.parse(requestJson) as EngineRequest, JSON.parse(packsJson) as unknown[], readOptions(JSON.parse(optionsJson)));
  } catch (e) {
    failure = fail(e);
  }
  return {
    next(count: number): string {
      if (failure !== null || runner === null) return failure ?? "";
      try {
        const r = runner.next(count);
        return JSON.stringify({ years: runner.years, paths: r.paths, done: r.done });
      } catch (e) {
        return fail(e);
      }
    },
  };
}
