// 画面の速さの計測（0290）の、数字の集め方と表の作り方（時間に依らない部分。ふだんの npm test で確認する: test/speed-report.test.ts）

/** 目標（0005 の追記 2026-10-09）: スライダーの1刻みの先出しは 0.1秒、指を離した後のほかの枠の計算し直しは 1秒 */
export const SPEED_TARGETS = { slideMs: 100, releaseMs: 1000 } as const;

/** スライダーの1刻みの記録（ミリ秒。probe.ts が作る） */
export interface TickSample {
  value: number;
  valueText: string | null;
  /** マウスを動かしてから、input の処理が始まるまで（前の刻みの描画の後に続く処理で、画面がふさがっていた時間を含む） */
  inputDelay: number;
  /** input の処理（先出しの計算と、画面の作り直し） */
  handler: number;
  /** 先出しの計算（画面が持つ記録から。計算が走らなかった刻みは null） */
  calc: number | null;
  /** 処理の後から、次の描画の段取りが済むまで */
  paint: number;
  /** マウスを動かしてから次の描画まで（下の重なりを含む） */
  total: number;
  /** 本体の正の計算の代わり（開発用のサーバーだけ。実機では画面を止めない）が、待ちに重なった分 */
  hostDelay: number;
  /** 同じく、処理の後から描画までに重なった分 */
  hostPaint: number;
  /** 画面が変わったか（スライダーの値の文字が、動かす前と違う） */
  changed: boolean;
  /** 前の刻みからの間に、操作が止まったと見なされて計算し直し（release・正の計算）が走ったか */
  idle: boolean;
}

/** 指を離した後の記録（ミリ秒） */
export interface ReleaseSample {
  /** 離してから、計算の記録が増えなくなるまで */
  total: number;
  /** ほかの枠の先出しの計算し直し（無ければ null。対策のスライダーは選んだプランの枠しか変えないので、ふつうは無い） */
  releaseMs: number | null;
  /** 正の計算（開発用のサーバーでは代わりの計算）を頼んでから結果が出るまで */
  canonicalMs: number | null;
  /** 本体の正の計算の代わりが動いた時間の合計 */
  host: number;
  hostRuns: number;
  timedOut: boolean;
}

export interface SliderRun {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  ticks: TickSample[];
  release: ReleaseSample | null;
  /** マウスを動かしても値が変わらなかった回数 */
  still: number;
  /**
   * つまんでから離して落ち着くまでに、本体へ頼んだ計算の数（選んだプランの正の計算と、相続税の目安・ポイントなどの写しの計算）。
   * 実機では本体（別のスレッド）が順に計算する。古い記録には無い
   */
  hostCalls?: number;
}

/** 入力のパネルの「保存」を押した後の記録（世帯の入力が変わり、全部の枠を置き直す。ミリ秒） */
export interface SaveSample {
  inputDelay: number;
  handler: number;
  /** 選んだプランの枠の先出しの計算 */
  calc: number | null;
  paint: number;
  /** 押してから次の描画まで */
  total: number;
  hostDelay: number;
  hostPaint: number;
  /** ほかの枠の先出しの計算し直し（操作が止まった後。目標 1秒と同じ中身） */
  releaseMs: number | null;
  canonicalMs: number | null;
  host: number;
  /** 本体の正の計算の代わりが動いた回数（計算し直した枠の数の目安） */
  hostRuns: number;
  /** 押してから、計算の記録が増えなくなるまで */
  settle: number;
  timedOut: boolean;
}

export interface RateRun {
  /** CPU を遅くした倍率（1 はそのまま） */
  rate: number;
  /** 決まった計算を画面と同じスレッドで回した時間（倍率が効いたかを見る。その倍率に変えるたびに回した値の中央値） */
  spinMs: number;
  sliders: SliderRun[];
  saves: SaveSample[];
}

export interface Machine {
  platform: string;
  arch: string;
  cpu: string;
  cores: number;
  /** 測り始めの、1分間の負荷の平均（コアの数より高ければ、ほかの処理で混んでいる） */
  loadAverage: number;
  /** 測り終わりの、1分間の負荷の平均（古い記録には無い） */
  loadAverageEnd?: number;
  browser: string;
  build: string;
}

export interface SpeedResult {
  measuredAt: string;
  sample: string;
  machine: Machine;
  targets: typeof SPEED_TARGETS;
  rates: RateRun[];
  /** ページで出た JavaScript の例外 */
  errors: string[];
}

/** 分位の値。中央値（0.5）は真ん中（偶数個なら真ん中の2つの平均）、ほかは小さい順の「近いほうの順位」。空なら null */
export function quantile(xs: readonly number[], q: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  if (q === 0.5) {
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
  }
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] as number;
}

export interface Stat {
  median: number | null;
  /** 遅いほう（9割がこれ以下） */
  p90: number | null;
  max: number | null;
}

const stat = (xs: readonly number[]): Stat => ({ median: quantile(xs, 0.5), p90: quantile(xs, 0.9), max: xs.length > 0 ? Math.max(...xs) : null });

/**
 * 本体の正の計算の代わり（開発用のサーバーでは画面と同じスレッドで動く）が重なった分を引いた時間。
 * 実機の本体の計算は別のスレッドで、画面を止めない。wait＝待ち、work＝処理（先出しの計算と画面の作り直し）、paint＝描画
 */
export function adjusted(t: Pick<TickSample, "inputDelay" | "handler" | "paint" | "total" | "hostDelay" | "hostPaint">): { wait: number; work: number; paint: number; total: number } {
  const wait = Math.max(0, t.inputDelay - t.hostDelay);
  const paint = Math.max(0, t.paint - t.hostPaint);
  return { wait, work: t.handler, paint, total: Math.max(0, t.total - t.hostDelay - t.hostPaint) };
}

export interface SliderSummary {
  key: string;
  label: string;
  n: number;
  /** 先出しの計算（目標 0.1秒と同じ中身） */
  calc: Stat;
  /** 動かしてから次の描画まで（本体の正の計算の代わりが重なった分は引く） */
  total: Stat;
  wait: Stat;
  work: Stat;
  /** 画面の作り直し（処理 − 先出しの計算） */
  render: Stat;
  paint: Stat;
  /** 引いた分（本体の正の計算の代わり） */
  host: Stat;
  still: number;
  noCalc: number;
  unchanged: number;
  idle: number;
  /** 1刻みあたりの、本体へ頼んだ計算の数（小数1桁。数えていなければ null） */
  hostCallsPerTick: number | null;
}

export function summarizeSlider(r: SliderRun): SliderSummary {
  const adj = r.ticks.map(adjusted);
  const calcs = r.ticks.flatMap((t) => (t.calc === null ? [] : [t.calc]));
  return {
    key: r.key,
    label: r.label,
    n: r.ticks.length,
    calc: stat(calcs),
    total: stat(adj.map((a) => a.total)),
    wait: stat(adj.map((a) => a.wait)),
    work: stat(adj.map((a) => a.work)),
    render: stat(r.ticks.flatMap((t) => (t.calc === null ? [] : [Math.max(0, t.handler - t.calc)]))),
    paint: stat(adj.map((a) => a.paint)),
    host: stat(r.ticks.map((t) => t.hostDelay + t.hostPaint)),
    still: r.still,
    noCalc: r.ticks.length - calcs.length,
    unchanged: r.ticks.filter((t) => !t.changed).length,
    idle: r.ticks.filter((t) => t.idle).length,
    hostCallsPerTick: r.hostCalls === undefined || r.ticks.length === 0 ? null : Math.round((r.hostCalls / r.ticks.length) * 10) / 10,
  };
}

export interface SaveSummary {
  n: number;
  /** 押してから次の描画まで（重なりは引く） */
  total: Stat;
  calc: Stat;
  /** ほかの枠の先出しの計算し直し（目標 1秒と同じ中身） */
  release: Stat;
  /** 本体の正の計算の代わり（参考） */
  canonical: Stat;
  /** 計算し直した枠の数の目安（本体の正の計算の代わりが動いた回数の中央値） */
  hostRuns: number | null;
  noRelease: number;
  timedOut: number;
}

export function summarizeSaves(saves: readonly SaveSample[]): SaveSummary {
  const rel = saves.flatMap((s) => (s.releaseMs === null ? [] : [s.releaseMs]));
  return {
    n: saves.length,
    total: stat(saves.map((s) => adjusted(s).total)),
    calc: stat(saves.flatMap((s) => (s.calc === null ? [] : [s.calc]))),
    release: stat(rel),
    canonical: stat(saves.flatMap((s) => (s.canonicalMs === null ? [] : [s.canonicalMs]))),
    hostRuns: quantile(saves.map((s) => s.hostRuns), 0.5),
    noRelease: saves.length - rel.length,
    timedOut: saves.filter((s) => s.timedOut).length,
  };
}

/** 目標との比較（中央値で見る。速さの計測 engine/scripts/bench.ts と同じ） */
export function verdict(ms: number | null, target: number): string {
  if (ms === null) return "—";
  return ms <= target ? "目標の内" : `超え（${(ms / target).toFixed(1)}倍）`;
}

/** CPU を遅くした倍率が効いたか: 決まった計算の時間の、1倍のときとの比（小数1桁）。1倍を測っていなければ null */
export function effectiveRates(rates: readonly Pick<RateRun, "rate" | "spinMs">[]): (number | null)[] {
  const base = rates.find((r) => r.rate === 1)?.spinMs;
  return rates.map((r) => (base === undefined || base <= 0 ? null : Math.round((r.spinMs / base) * 10) / 10));
}

export interface RateSummary {
  rate: number;
  spinMs: number;
  effectiveRate: number | null;
  sliders: SliderSummary[];
  saves: SaveSummary;
  /** 動かしてから描画までの中央値がいちばん長いスライダー */
  worst: { label: string; calc: number | null; total: number | null } | null;
}

export interface SpeedSummary {
  rates: RateSummary[];
}

export function summarize(result: SpeedResult): SpeedSummary {
  const eff = effectiveRates(result.rates);
  return {
    rates: result.rates.map((r, i) => {
      const sliders = r.sliders.map(summarizeSlider);
      const worst = sliders.reduce<SliderSummary | null>((w, s) => (s.total.median !== null && (w === null || s.total.median > (w.total.median ?? 0)) ? s : w), null);
      return { rate: r.rate, spinMs: r.spinMs, effectiveRate: eff[i] ?? null, sliders, saves: summarizeSaves(r.saves), worst: worst === null ? null : { label: worst.label, calc: worst.calc.median, total: worst.total.median } };
    }),
  };
}

const ms = (v: number | null): string => (v === null ? "—" : Math.round(v).toLocaleString("en-US"));
const join = (...v: (number | null)[]): string => v.map(ms).join("／");

/** 結果の表（Markdown。ミリ秒は整数） */
export function markdown(result: SpeedResult): string {
  const s = summarize(result);
  const m = result.machine;
  const out: string[] = [];
  out.push("## 画面の速さ（遅い PC 相当）");
  out.push("");
  out.push(`- 測った日時: ${result.measuredAt}／世帯: 見本「${result.sample}」（架空）`);
  out.push(`- 測った機械: ${m.cpu}（${m.platform} ${m.arch}・${String(m.cores)}コア）／${m.browser}／${m.build}`);
  out.push(`- 倍率: CPU を何倍か遅くして同じ操作をした（1倍はそのまま）。決まった計算で見た実際の倍率: ${s.rates.map((r) => `${String(r.rate)}倍 → ${r.effectiveRate === null ? "—" : `${String(r.effectiveRate)}倍`}（${ms(r.spinMs)}ミリ秒）`).join("・")}`);
  const load = Math.max(m.loadAverage, m.loadAverageEnd ?? 0);
  if (load > m.cores) out.push(`- **注意: ほかの処理で混んでいる機械で測った値です**（負荷の平均 ${load.toFixed(1)}・${String(m.cores)}コア）。空いているときに測り直してください`);
  // 1倍より大きい倍率で、決まった計算の比が倍率と3割より大きくずれたら知らせる（測っている間に機械の混み具合が変わった）
  const off = s.rates.filter((r) => r.rate > 1 && r.effectiveRate !== null && Math.abs(r.effectiveRate / r.rate - 1) > 0.3);
  if (off.length > 0) out.push(`- **注意: 遅くした倍率と、決まった計算で見た実際の倍率がずれています**（${off.map((r) => `${String(r.rate)}倍 → ${String(r.effectiveRate)}倍`).join("・")}）。測っている間に機械の混み具合が変わったので、空いているときに測り直してください`);
  out.push("- 表すもの: CPU の遅さだけ（画面の処理が同じ割合で遅くなる）。メモリの少なさ・ディスク・GPU・Windows の WebView2 との違いは表さない");
  out.push("- 本体の正の計算（quickjs-ng。別のスレッド）は、この計測には入らない（開発用のサーバーでは画面と同じスレッドで代わりの計算が動くので、重なった分を引いた）。本体の速さは engine の npm run bench");
  out.push("");
  out.push(`### 対策のスライダーをつまんで動かす（1刻みごと。目標 ${ms(SPEED_TARGETS.slideMs)}ms＝先出しの計算。単位はミリ秒）`);
  out.push("");
  out.push("| 倍率 | スライダー | 先出しの計算（中央値／最大） | 目標との比較 | 動かしてから描画まで（中央値／遅いほう／最大） | 内訳の中央値（待ち＋計算＋画面の作り直し＋描画） | 本体へ頼んだ計算（1刻みあたり） | 刻み |");
  out.push("|---|---|---|---|---|---|---|---|");
  for (const r of s.rates)
    for (const x of r.sliders) {
      const notes = [`${String(x.n)}回`, ...(x.still > 0 ? [`動かず ${String(x.still)}`] : []), ...(x.unchanged > 0 ? [`画面が変わらず ${String(x.unchanged)}`] : []), ...(x.noCalc > 0 ? [`計算なし ${String(x.noCalc)}`] : [])];
      out.push(`| ${String(r.rate)}倍 | ${x.label} | ${join(x.calc.median, x.calc.max)} | ${verdict(x.calc.median, SPEED_TARGETS.slideMs)} | ${join(x.total.median, x.total.p90, x.total.max)} | ${[x.wait.median, x.calc.median, x.render.median, x.paint.median].map(ms).join("＋")} | ${x.hostCallsPerTick === null ? "—" : `${x.hostCallsPerTick.toFixed(1)}回`} | ${notes.join("・")} |`);
    }
  out.push("");
  out.push("- 先出しの計算: スライダーの1刻みで、選んだプランの枠を画面側で計算する時間（目標と同じ中身。engine の npm run bench の slider… と同じ所）");
  out.push("- 動かしてから描画まで: マウスを動かしてから、新しい数字が画面に出る（次の描画の段取りが済む）まで。続けて動かしているので、前の刻みの描画の後に続く処理の待ちを含む。グラフの線は、その後 約0.5秒かけて新しい形へ動く（補間。待ちではない）");
  out.push("- 本体へ頼んだ計算: つまんでから離して落ち着くまでに、本体の正の計算へ頼んだ計算の数を刻みの数で割った値（選んだプランの正の計算と、相続税の目安・ポイントなどの写しの計算）。実機では本体（quickjs-ng。別のスレッド）が順に計算するので、画面は止まらないが、数が多いと指を離した後の数字がそろうのが遅れる。開発用のサーバーでは、代わりの計算が画面を止める分だけ刻みの間が空き、選んだプランの正の計算も刻みごとに頼むことがあるので、実機より多めに出る");
  out.push("");
  out.push(`### 入力のパネルを保存する（世帯の入力が変わり、全部の枠を置き直す。目標 ${ms(SPEED_TARGETS.releaseMs)}ms＝ほかの枠の先出しの計算し直し。単位はミリ秒）`);
  out.push("");
  out.push("| 倍率 | 押してから描画まで（中央値／最大） | ほかの枠の先出しの計算し直し（中央値／最大） | 目標との比較 | 参考: 本体の正の計算の代わり（中央値） | 回数 |");
  out.push("|---|---|---|---|---|---|");
  for (const r of s.rates) {
    const x = r.saves;
    if (x.n === 0) continue;
    out.push(`| ${String(r.rate)}倍 | ${join(x.total.median, x.total.max)} | ${join(x.release.median, x.release.max)} | ${verdict(x.release.median, SPEED_TARGETS.releaseMs)} | ${ms(x.canonical.median)}${x.hostRuns === null ? "" : `（${String(Math.round(x.hostRuns))}回の計算）`} | ${String(x.n)}回${x.timedOut > 0 ? `・待ちきれず ${String(x.timedOut)}` : ""} |`);
  }
  out.push("");
  out.push("- 押してから描画まで: 「保存」を押してから、パネルが閉じた画面が出るまで（推定の入れ直しと、選んだプランの枠の先出しの計算を含む）");
  out.push("- ほかの枠の先出しの計算し直し: 操作が止まった後（0.15秒）に、残りの枠を画面側で計算し直す時間（この間、画面は止まる）");
  out.push("- 参考の列は、開発用のサーバーの代わりの計算（画面と同じスレッド・V8）。実機の本体の時間ではない");
  if (result.errors.length > 0) {
    out.push("");
    out.push("### ページで出た例外");
    out.push("");
    for (const e of result.errors) out.push(`- ${e}`);
  }
  out.push("");
  return out.join("\n");
}
