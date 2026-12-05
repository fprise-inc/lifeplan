// 運用のばらつき（モンテカルロ。0287）の計算の段取り（作業の層）: エンジンへ渡す設定を作り、Web Worker（public/engine/montecarlo-worker.js）に
// 通りの範囲を分けて並べて計算させ、終わった通りから画面へ渡す。同じ要求・同じ設定の結果は覚えておき、2回目からは計算しない。
// - 1,000通り・乱数の種は固定（毎回同じ結果。プランの比較が揺れない）
// - 値動きの大きさは世帯の値（前提の assetVolatility）、無ければ目安（presets.ts の preset.invest.<種類>.volatility。GPIF 第5期の値）。
//   相関は presets.ts の investCorrelation（GPIF 第5期の6組と仮の値）。預金はばらつかせない
// - Worker を作れない所（テストなど）では、画面と同じ所で少しずつ計算する（setTimeout で区切り、画面を止めない）
import { CLASSES } from "../input/savings/model.ts";
import { investCorrelation, isPresetId, presetRate } from "../../../../hearing/src/presets.ts";
import type { EngineRequest } from "../../engine/types.ts";
import type { WebEngine } from "../../engine/host.ts";

/** 通りの数 */
export const MC_PATHS = 1000;
/** 乱数の種（固定。変えると結果が変わるので、変えたら記録 0287 に書く） */
export const MC_SEED = 20261205;
/** 覚えておく結果の数（古い物から捨てる） */
const CACHE_MAX = 8;

/** エンジンへ渡す設定（範囲 from・to は分けるときに足す） */
export interface McEngineOptions {
  seed: number;
  volatility: Record<string, string>;
  correlation: Record<string, number>;
}

/** 世帯の値動きの大きさ（無ければ目安）と相関から、エンジンへ渡す設定を作る（預金はばらつかせない） */
export function mcOptions(req: EngineRequest): McEngineOptions {
  const own = req.input.assumptions?.assetVolatility ?? {};
  const volatility: Record<string, string> = {};
  const keys = CLASSES.map((c) => c.key).filter((k) => k !== "cash.deposit");
  for (const k of keys) {
    const v = own[k] ?? (isPresetId(`preset.invest.${k}.volatility`) ? presetRate(`preset.invest.${k}.volatility`) : null);
    if (v !== null && Number(v) > 0) volatility[k] = v;
  }
  const correlation: Record<string, number> = {};
  for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++) {
      const a = keys[i] as string;
      const b = keys[j] as string;
      const c = investCorrelation(a, b);
      if (c !== 0) correlation[`${a}|${b}`] = c;
    }
  return { seed: MC_SEED, volatility, correlation };
}

/** 配分の無い運用の器（利回りを直接入れた器・運用利回りで計算する器）があるか（注意書きに使う） */
export function hasDirectAccounts(req: EngineRequest): boolean {
  const invest = new Set(["taxable", "nisa", "childNisa", "juniorNisa", "legacyNisa", "ideco", "corporateDc", "esop", "pooled"]);
  const method = (req.input.assumptions?.investment as { method?: string } | undefined)?.method;
  if (method === "allocation") return false;
  return (req.input.household.accounts ?? []).some((a) => invest.has(a.kind) && ((a as { assetMix?: unknown[] }).assetMix ?? []).length === 0);
}

/** 1通りの結果（エンジンの年に合わせた値） */
export interface McRawPath {
  i: number;
  fin: number[];
  short: number[];
}

export interface McResult {
  years: number[];
  /** 通りの番号の順 */
  paths: McRawPath[];
  ms: number;
}

const cache = new Map<string, McResult>();

/** 覚えておく鍵（要求とエンジンへ渡す設定の JSON） */
export const mcKey = (requestJson: string, options: McEngineOptions): string => `${JSON.stringify(options)}\n${requestJson}`;

export function cachedResult(key: string): McResult | null {
  const hit = cache.get(key);
  if (hit === undefined) return null;
  // 使った物を新しい方へ
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function remember(key: string, r: McResult): void {
  cache.set(key, r);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

/** テスト用: 覚えた結果を忘れる */
export function forgetMcResults(): void {
  cache.clear();
}

export interface McCallbacks {
  /** 終わった通り（順は計算の終わった順） */
  onPaths(years: number[], paths: McRawPath[]): void;
  onDone(result: McResult): void;
  onError(code: string): void;
}

export interface McHandle {
  cancel(): void;
}

/** Worker の数（新しめの Mac で 3〜5秒を目安に。画面の分を1つ残す） */
export function workerCount(): number {
  const n = typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number" ? navigator.hardwareConcurrency : 4;
  return Math.max(1, Math.min(8, n - 1));
}

interface WorkerLike {
  postMessage(m: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

export interface McEnv {
  /** Worker を作る（作れなければ null） */
  spawn: () => WorkerLike | null;
  /** 画面と同じ所で計算するときのエンジン */
  engine: WebEngine | null;
  workers: number;
  now: () => number;
}

export const defaultEnv = (engine: WebEngine | null): McEnv => ({
  spawn: () => {
    const W = (globalThis as { Worker?: new (url: string) => WorkerLike }).Worker;
    if (W === undefined) return null;
    try {
      return new W("/engine/montecarlo-worker.js");
    } catch {
      return null;
    }
  },
  engine,
  workers: workerCount(),
  now: () => performance.now(),
});

/**
 * 1,000通りを計算する。覚えた結果があれば計算せずに onDone だけを呼ぶ（呼ぶ側は cachedResult で先に見て短い演出にする）。
 * 範囲を Worker の数に分けて並べて計算し、終わった通りから onPaths で渡す
 */
export function runMonteCarlo(requestJson: string, packsJson: string, options: McEngineOptions, cb: McCallbacks, env: McEnv): McHandle {
  const key = mcKey(requestJson, options);
  const started = env.now();
  const hit = cachedResult(key);
  if (hit !== null) {
    cb.onDone(hit);
    return { cancel: () => undefined };
  }
  const all: McRawPath[] = [];
  let years: number[] = [];
  let stopped = false;
  const workers: WorkerLike[] = [];
  const stop = () => {
    stopped = true;
    for (const w of workers) w.terminate();
  };
  const finish = () => {
    if (stopped || all.length < MC_PATHS) return;
    stop();
    const r: McResult = { years, paths: [...all].sort((a, b) => a.i - b.i), ms: env.now() - started };
    remember(key, r);
    cb.onDone(r);
  };
  const take = (ys: number[], paths: McRawPath[]) => {
    if (stopped) return;
    years = ys;
    all.push(...paths);
    cb.onPaths(ys, paths);
    finish();
  };
  const fail = (code: string) => {
    if (stopped) return;
    stop();
    cb.onError(code);
  };
  const n = Math.max(1, env.workers);
  const ranges = Array.from({ length: n }, (_, k) => [Math.floor((k * MC_PATHS) / n), Math.floor(((k + 1) * MC_PATHS) / n)] as const).filter(([a, b]) => b > a);
  const first = env.spawn();
  if (first === null) {
    // 画面と同じ所で少しずつ（Worker を作れない所）
    const engine = env.engine as (WebEngine & { createMonteCarlo?: (r: string, p: string, o: string) => { next(c: number): string } }) | null;
    if (engine === null || typeof engine.createMonteCarlo !== "function") {
      setTimeout(() => fail("E_MC_ENGINE"), 0);
      return { cancel: stop };
    }
    const runner = engine.createMonteCarlo(requestJson, packsJson, JSON.stringify({ ...options, from: 0, to: MC_PATHS }));
    const step = () => {
      if (stopped) return;
      const out = JSON.parse(runner.next(4)) as { years?: number[]; paths?: McRawPath[]; done?: boolean; error?: { code: string } };
      if (out.error !== undefined) return fail(out.error.code);
      take(out.years ?? [], out.paths ?? []);
      if (out.done !== true) setTimeout(step, 0);
    };
    setTimeout(step, 0);
    return { cancel: stop };
  }
  ranges.forEach(([from, to], k) => {
    const w = k === 0 ? first : env.spawn();
    if (w === null) return fail("E_MC_WORKER");
    workers.push(w);
    w.onmessage = (e) => {
      const m = e.data as { type: string; years?: number[]; paths?: McRawPath[]; code?: string };
      if (m.type === "paths") take(m.years ?? [], m.paths ?? []);
      else if (m.type === "error") fail(m.code ?? "E_MC_RUN");
    };
    w.onerror = () => fail("E_MC_WORKER");
    w.postMessage({ type: "start", job: k, request: requestJson, packs: packsJson, options: JSON.stringify({ ...options, from, to }) });
  });
  return { cancel: stop };
}
