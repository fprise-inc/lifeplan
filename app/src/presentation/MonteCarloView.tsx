// 運用のばらつき（モンテカルロ。0287）のモード（提示層）: 結果の画面の「モンテカルロ」のボタンで開き、「終わる」と Esc で戻る。
// - ほぼ全画面の大きなグラフ（資産の推移）に、いつもの線と帯（まん中の半分・まん中の8割）を重ねる。右に見る年齢・残したい額・数字の欄
// - 計算中の演出: 計算が終わった通りから順に、その通りの推移の細い線を左から右へ描いていく（上振れは藍、下振れは橙）。「○通り目／1,000通り」の数字が回り、
//   帯は終わった通りから数え直して、だんだん形になる。描く線はどれも実際に計算した通り（作り物の線は使わない）。終わったら線を消して落ち着いた帯に切り替える
// - 動きを減らす設定（prefers-reduced-motion）では、細い線を描かず、数字と進み具合の棒だけにする
// - 覚えておいた結果（2回目から）は、細い線を短く（約1秒で）描いて同じ帯に切り替える
// - 見る年齢はグラフを押す・動かす、または欄の「‹ ›」と横の棒で選ぶ（既定は表示の設定の「○歳時点」）。残したい額は計算済みの通りから数え直すだけ
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { man } from "./format.ts";
import { ageStats, bandOf, bridgeText, clipNoteText, indexOfAge, lowTenth, lowTenthText, manText, MC_DIRECT_NOTE, MC_NOTES, pctText, ratioTitle, type McPath } from "./mcStats.ts";
import { MODE_NAMES } from "./modeNames.ts";
import { prefersReducedMotion } from "./tween.ts";

export interface McViewModel {
  /** 選んだプランの名前（例「プランA（基準）」） */
  planName: string;
  /** 表示の年と本人の年齢（いない年は null） */
  years: readonly number[];
  ages: readonly (number | null)[];
  /** いつもの線（選んだプランの金融資産。円） */
  det: readonly number[];
  /** いつもの線で何歳まで持つか（尽きなければ表の最後の年齢） */
  detLasts: number | null;
  /** 通りの数 */
  total: number;
  /** 計算の終わった通り（表示の年に合わせた値） */
  paths: readonly McPath[];
  status: "running" | "done" | "error";
  /** 覚えておいた結果（短い演出） */
  replay: boolean;
  /** 計算にかかった時間（ミリ秒。終わったときだけ） */
  ms: number | null;
  /** 並べた計算の数 */
  workers: number;
  error: string | null;
  /** 配分の無い器があり、組み合わせの値動きでばらつかせた */
  directNote: boolean;
}

export interface McViewProps {
  model: McViewModel;
  age: number;
  /** 残したい額（円。0 は「金融資産が残った」） */
  threshold: number;
  onAge: (age: number) => void;
  onThreshold: (yen: number) => void;
  onClose: () => void;
}

/** 線を左から右へ描き切る時間（ミリ秒） */
const DRAW_MS = 520;
/** 覚えておいた結果の演出の長さ（ミリ秒） */
const REPLAY_MS = 1100;

interface Box {
  w: number;
  h: number;
}

const PAD = { l: 64, r: 18, t: 34, b: 52 };

/** 目盛りの刻み（1・2・5 × 10の累乗の万円） */
function niceStep(range: number): number {
  const raw = range / 5;
  const p = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

/** 縦の範囲（いつもの線から決め、計算中に動かさない。上振れの外側は枠で切る） */
function yRange(det: readonly number[]): { lo: number; hi: number; step: number } {
  const max = Math.max(1_000_000, ...det);
  const min = Math.min(0, ...det);
  const span = max - min;
  const hiRaw = max + span * 0.85;
  const loRaw = min - span * 0.12;
  const step = niceStep(hiRaw - loRaw);
  return { lo: Math.floor(loRaw / step) * step, hi: Math.ceil(hiRaw / step) * step, step };
}

function cssVar(el: Element | null, name: string, fallback: string): string {
  if (el === null || typeof getComputedStyle !== "function") return fallback;
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  return v === "" ? fallback : v;
}

export function MonteCarloView({ model, age, threshold, onAge, onClose, onThreshold }: McViewProps) {
  const n = model.years.length;
  const reduce = useMemo(() => prefersReducedMotion(), []);
  // ---- 大きさ ----
  const wrap = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box>({ w: 960, h: 600 });
  useEffect(() => {
    const el = wrap.current;
    if (el === null || typeof ResizeObserver !== "function") return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setBox((b) => (Math.abs(b.w - r.width) < 1 && Math.abs(b.h - r.height) < 1 ? b : { w: Math.max(320, r.width), h: Math.max(260, r.height) }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const y = useMemo(() => yRange(model.det), [model.det]);
  const pw = box.w - PAD.l - PAD.r;
  const ph = box.h - PAD.t - PAD.b;
  const xOf = (t: number) => PAD.l + (n <= 1 ? 0 : (t / (n - 1)) * pw);
  const yOf = (v: number) => PAD.t + ((y.hi - Math.max(y.lo, Math.min(y.hi, v))) / (y.hi - y.lo)) * ph;

  // ---- 見せる通りの数（計算中は終わった数。覚えておいた結果は短く数え上げる） ----
  const [replayCount, setReplayCount] = useState(model.replay && !reduce ? 0 : model.total);
  useEffect(() => {
    if (!model.replay || reduce) return;
    const start = performance.now();
    let raf = 0;
    const tick = () => {
      const p = Math.min(1, (performance.now() - start) / REPLAY_MS);
      setReplayCount(Math.round(p * model.total));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [model.replay, model.total, reduce]);
  const shownCount = model.replay ? Math.min(replayCount, model.paths.length) : model.paths.length;
  const running = model.status === "running" || (model.replay && shownCount < model.total);
  const done = model.status === "done" && !running;
  const shown = useMemo(() => model.paths.slice(0, shownCount), [model.paths, shownCount]);

  // ---- 帯（終わった通りから数え直す。計算中は 1/40 ごと） ----
  const bandKey = done ? model.paths.length : Math.floor(shownCount / Math.max(1, Math.round(model.total / 40)));
  const band = useMemo(() => bandOf(shown, n), [bandKey, n]);

  // ---- 細い線（canvas） ----
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLCanvasElement | null>(null);
  const queue = useRef<{ p: McPath; at: number; up: boolean }[]>([]);
  const drawn = useRef(0);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (reduce) return;
    const now = performance.now();
    const last = n - 1;
    for (let k = drawn.current; k < shownCount; k++) {
      const p = model.paths[k];
      if (p === undefined) break;
      queue.current.push({ p, at: now + (k - drawn.current) * (model.replay ? 0.6 : 6), up: (p.fin[last] ?? 0) >= (model.det[last] ?? 0) });
    }
    drawn.current = Math.max(drawn.current, shownCount);
  }, [shownCount, reduce]);
  useEffect(() => {
    if (reduce) return;
    const c = canvas.current;
    if (c === null) return;
    const dpr = typeof window !== "undefined" ? (window.devicePixelRatio ?? 1) : 1;
    c.width = Math.round(box.w * dpr);
    c.height = Math.round(box.h * dpr);
    const off = (layer.current ??= document.createElement("canvas"));
    if (off.width !== c.width || off.height !== c.height) {
      off.width = c.width;
      off.height = c.height;
    }
    const up = cssVar(c, "--prop", "#2b4c8c");
    const down = cssVar(c, "--est", "#b36b00");
    const ctx = c.getContext("2d");
    const octx = off.getContext("2d");
    if (ctx === null || octx === null) return;
    const line = (g: CanvasRenderingContext2D, p: McPath, upper: boolean, upto: number, alpha: number, width: number) => {
      g.save();
      g.scale(dpr, dpr);
      g.beginPath();
      g.rect(PAD.l, PAD.t, pw, ph);
      g.clip();
      g.globalAlpha = alpha;
      g.strokeStyle = upper ? up : down;
      g.lineWidth = width;
      g.beginPath();
      for (let t = 0; t <= upto && t < n; t++) {
        const px = xOf(t);
        const py = yOf(p.fin[t] ?? 0);
        if (t === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke();
      g.restore();
    };
    let raf = 0;
    const frame = () => {
      const now = performance.now();
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(off, 0, 0);
      const keep: typeof queue.current = [];
      for (const q of queue.current) {
        const p = (now - q.at) / DRAW_MS;
        if (p < 0) {
          keep.push(q);
          continue;
        }
        if (p >= 1) {
          line(octx, q.p, q.up, n - 1, 0.07, 1);
          continue;
        }
        line(ctx, q.p, q.up, Math.ceil(p * (n - 1)), 0.75, 1.6);
        keep.push(q);
      }
      queue.current = keep;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [box.w, box.h, reduce]);
  // 終わったら、残りの線を描き切ってから細い線を消す（落ち着いた帯の表示へ）
  useEffect(() => {
    if (!done) return;
    if (reduce) {
      setSettled(true);
      return;
    }
    const t = setTimeout(() => setSettled(true), DRAW_MS + 700);
    return () => clearTimeout(t);
  }, [done, reduce]);

  // ---- 見る年齢 ----
  const ageList = model.ages.filter((a): a is number => a !== null);
  const minAge = ageList[0] ?? age;
  const maxAge = ageList.at(-1) ?? age;
  const curAge = Math.max(minAge, Math.min(maxAge, age));
  const ai = indexOfAge(model.ages, curAge);
  const stats = useMemo(() => (shown.length === 0 ? null : ageStats(shown, model.ages, curAge, threshold)), [shown, model.ages, curAge, threshold]);
  const low = useMemo(() => (done ? lowTenth(model.paths, model.ages, threshold) : null), [done, model.paths, model.ages, threshold]);
  const dragging = useRef(false);
  const ageFromX = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * box.w;
    const t = Math.max(0, Math.min(n - 1, Math.round(((x - PAD.l) / pw) * (n - 1))));
    const a = model.ages[t];
    if (a !== null && a !== undefined) onAge(a);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // ---- 残したい額の欄（万円の文字） ----
  const [amountText, setAmountText] = useState(threshold > 0 ? String(Math.round(threshold / 10000)) : "");
  const putAmount = (s: string) => {
    setAmountText(s);
    const v = Number(s.replace(/[,，\s]/g, "").replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)));
    onThreshold(s.trim() === "" || !Number.isFinite(v) || v <= 0 ? 0 : Math.round(v) * 10000);
  };

  // ---- 描く物 ----
  const area = (lo: readonly number[], hi: readonly number[]) => {
    if (lo.length < n || n === 0) return "";
    const top = hi.map((v, t) => `${xOf(t).toFixed(1)},${yOf(v).toFixed(1)}`);
    const bot = lo.map((v, t) => `${xOf(t).toFixed(1)},${yOf(v).toFixed(1)}`).reverse();
    return `M${top.join("L")}L${bot.join("L")}Z`;
  };
  const path = (vs: readonly number[]) => (vs.length === 0 ? "" : `M${vs.map((v, t) => `${xOf(t).toFixed(1)},${yOf(v).toFixed(1)}`).join("L")}`);
  const ticks: number[] = [];
  for (let v = y.lo; v <= y.hi + 1; v += y.step) ticks.push(v);
  const yearTicks = model.years.map((yr, t) => ({ yr, t })).filter(({ yr }, k) => yr % 5 === 0 || k === 0);
  const formed = Math.min(1, shownCount / Math.max(1, model.total));
  const bandOpacity = done ? 1 : 0.25 + 0.75 * formed;
  const progress = Math.round(formed * 1000) / 10;
  const thresholdY = threshold > 0 ? yOf(threshold) : null;
  // 上振れの帯が図の上で切れる年（縦の目盛りはいつもの線から決め、上振れに合わせて伸ばさない）。切れる所に印を付け、短い一文を出す
  const clipped = band.p90.flatMap((v, t) => (v > y.hi ? [t] : []));
  const clipHigh = clipped.length === 0 ? null : stats !== null && stats.high > y.hi ? stats.high : Math.max(...clipped.map((t) => band.p90[t] ?? 0));
  const clipMarks = clipped.filter((t, k) => k === 0 || t - (clipped[k - 1] ?? -9) > 1 || t % 3 === 0);

  return (
    <div class={`mc-stage${done ? " mc-done" : " mc-running"}${settled ? " mc-settled" : ""}`} role="dialog" aria-modal="true" aria-label={`${MODE_NAMES.monteCarlo}（運用のばらつき）`} data-mc-stage>
      <div class="mc-head">
        <div class="mc-title">
          <b>{MODE_NAMES.monteCarlo}</b>
          <span class="mc-sub">運用のばらつきを {model.total.toLocaleString("ja-JP")}通り計算 ・ {model.planName}</span>
        </div>
        <div class="mc-legend" aria-label="凡例">
          <span class="mc-lg mc-lg-det">
            <i />
            いつもの計算（毎年同じ利回り）
          </span>
          {done ? (
            <span class="mc-lg mc-lg-p50">
              <i />
              1,000通りのまん中
            </span>
          ) : null}
          <span class="mc-lg mc-lg-mid">
            <i />
            まん中の半分
          </span>
          <span class="mc-lg mc-lg-wide">
            <i />
            まん中の8割
          </span>
          {!settled && !reduce ? (
            <span class="mc-lg mc-lg-paths">
              <i class="up" />
              <i class="down" />
              計算した通り（上振れ・下振れ）
            </span>
          ) : null}
        </div>
        <button type="button" class="btn small primary" onClick={onClose} data-mc-close>
          終わる
        </button>
      </div>
      <div class="mc-body">
        <div class="mc-chart" ref={wrap} data-mc-chart>
          <svg class="mc-svg" width={box.w} height={box.h} viewBox={`0 0 ${box.w} ${box.h}`} role="img" aria-label={`資産の推移と運用のばらつき（${model.planName}）`}>
            <defs>
              <clipPath id="mc-clip">
                <rect x={PAD.l} y={PAD.t} width={pw} height={ph} />
              </clipPath>
            </defs>
            {ticks.map((v) => (
              <g key={v} class="mc-grid">
                <line x1={PAD.l} x2={PAD.l + pw} y1={yOf(v)} y2={yOf(v)} class={v === 0 ? "zero" : ""} />
                <text x={PAD.l - 8} y={yOf(v) + 4} text-anchor="end">
                  {man(v)}
                </text>
              </g>
            ))}
            <text x={PAD.l + 6} y={PAD.t - 14} text-anchor="start" class="mc-unit">
              （万円）
            </text>
            {yearTicks.map(({ yr, t }) => (
              <g key={yr} class="mc-xt">
                <text x={xOf(t)} y={PAD.t + ph + 18} text-anchor="middle">
                  {yr}
                </text>
                <text x={xOf(t)} y={PAD.t + ph + 36} text-anchor="middle" class="mc-age">
                  {model.ages[t] !== null && model.ages[t] !== undefined ? `${model.ages[t]}歳` : ""}
                </text>
              </g>
            ))}
            <g clip-path="url(#mc-clip)" style={{ opacity: bandOpacity }} class="mc-band" data-mc-band={done ? "done" : "forming"}>
              <path d={area(band.p10, band.p90)} class="mc-wide" />
              <path d={area(band.p25, band.p75)} class="mc-mid" />
            </g>
          </svg>
          {!reduce ? <canvas ref={canvas} class={`mc-canvas${settled ? " gone" : ""}`} style={{ width: `${box.w}px`, height: `${box.h}px` }} aria-hidden="true" /> : null}
          <svg
            class="mc-svg mc-top"
            width={box.w}
            height={box.h}
            viewBox={`0 0 ${box.w} ${box.h}`}
            aria-hidden="true"
            onPointerDown={(e) => {
              if (!done) return;
              dragging.current = true;
              (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
              ageFromX(e.clientX, e.currentTarget as Element);
            }}
            onPointerMove={(e) => {
              if (dragging.current) ageFromX(e.clientX, e.currentTarget as Element);
            }}
            onPointerUp={() => {
              dragging.current = false;
            }}
          >
            <g clip-path="url(#mc-clip)">
              {thresholdY !== null ? (
                <g class="mc-thr" data-mc-threshold>
                  <line x1={PAD.l} x2={PAD.l + pw} y1={thresholdY} y2={thresholdY} />
                  <text x={PAD.l + 8} y={thresholdY - 6}>
                    残したい額 {manText(threshold)}
                  </text>
                </g>
              ) : null}
              <path d={path(model.det)} class="mc-det" />
              {done ? <path d={path(band.p50)} class="mc-p50" /> : null}
            </g>
            {clipped.length > 0 ? (
              <g class="mc-clip" data-mc-clip aria-hidden="true">
                <line x1={xOf(clipped[0] as number)} x2={xOf(clipped.at(-1) as number)} y1={PAD.t + 1} y2={PAD.t + 1} />
                {clipMarks.map((t) => (
                  <path key={t} d={`M${xOf(t) - 5},${PAD.t - 2}L${xOf(t)},${PAD.t - 9}L${xOf(t) + 5},${PAD.t - 2}Z`} />
                ))}
              </g>
            ) : null}
            {done ? (
              <g class="mc-age-mark" data-mc-age-mark>
                <line x1={xOf(ai)} x2={xOf(ai)} y1={PAD.t} y2={PAD.t + ph} />
                <rect x={xOf(ai) - 30} y={PAD.t + 4} width={60} height={24} rx={12} />
                <text x={xOf(ai)} y={PAD.t + 21} text-anchor="middle">
                  {curAge}歳
                </text>
              </g>
            ) : null}
            <rect x={PAD.l} y={PAD.t} width={pw} height={ph} class="mc-hit" />
          </svg>
          {clipHigh !== null ? (
            <p class="mc-clipnote" data-mc-clipnote>
              {clipNoteText(clipHigh)}
            </p>
          ) : null}
          {running ? (
            <div class="mc-counter" aria-live="off" data-mc-counter>
              <span class="mc-count">{shownCount.toLocaleString("ja-JP")}</span>
              <span class="mc-of">通り目／{model.total.toLocaleString("ja-JP")}通り</span>
              <span class="mc-bar">
                <i style={{ width: `${progress}%` }} />
              </span>
              <span class="mc-run-note">{model.replay ? "前に計算した結果を出しています" : `${model.workers}つの計算を並べて、運用の成績を毎年ばらつかせています`}</span>
            </div>
          ) : null}
        </div>
        <aside class="mc-side" aria-label="運用のばらつきの数字" data-mc-side>
          <div class="mc-pick">
            <div class="mc-pick-row">
              <span class="mc-k">見る年齢</span>
              <button type="button" class="btn small" disabled={curAge <= minAge} onClick={() => onAge(curAge - 1)} aria-label="1歳前" data-mc-age-prev>
                ‹
              </button>
              <input type="range" min={minAge} max={maxAge} step={1} value={curAge} onInput={(e) => onAge(Number((e.currentTarget as HTMLInputElement).value))} aria-label="見る年齢" data-mc-age />
              <button type="button" class="btn small" disabled={curAge >= maxAge} onClick={() => onAge(curAge + 1)} aria-label="1歳後" data-mc-age-next>
                ›
              </button>
              <b class="mc-age-v">{curAge}歳</b>
            </div>
            <label class="mc-pick-row mc-amount">
              <span class="mc-k">残したい額</span>
              <input type="text" inputMode="numeric" value={amountText} placeholder="0" onInput={(e) => putAmount((e.currentTarget as HTMLInputElement).value)} aria-label="残したい額（万円以上）" data-mc-threshold-input />
              <span>万円以上</span>
            </label>
          </div>
          {model.status === "error" ? (
            <p class="mc-error" role="alert">
              計算できませんでした（{model.error ?? "E_MC"}）。もう一度「{MODE_NAMES.monteCarlo}」を押してください。
            </p>
          ) : stats === null ? (
            <p class="mc-wait">計算を始めています…</p>
          ) : (
            <div class={`mc-stats${done ? "" : " live"}`} data-mc-stats>
              <div class="mc-stat mc-ratio">
                <span class="mc-k">{ratioTitle(stats.age, threshold)}</span>
                <span class="mc-big" data-mc-ratio>
                  {pctText(stats.kept, stats.total)}
                </span>
                <span class="mc-of2">
                  （{stats.total.toLocaleString("ja-JP")}通りのうち{stats.kept.toLocaleString("ja-JP")}通り{done ? "" : "。計算中"}）
                </span>
              </div>
              <div class="mc-stat mc-range">
                <span class="mc-k">{stats.age}歳の金融資産の幅</span>
                <dl>
                  <dt>運用が振るわない1割</dt>
                  <dd data-mc-low>{manText(stats.low)}</dd>
                  <dt>まん中</dt>
                  <dd data-mc-mid>{manText(stats.mid)}</dd>
                  <dt>上振れの1割</dt>
                  <dd data-mc-high>{manText(stats.high)}</dd>
                </dl>
              </div>
              <div class="mc-stat mc-low10" data-mc-low10>
                {low !== null ? lowTenthText(low, threshold) : "運用が振るわない1割の通りが何歳まで残るかは、計算が終わると出ます"}
              </div>
            </div>
          )}
          <p class="mc-bridge" data-mc-bridge>
            {bridgeText(model.detLasts)}
          </p>
          <div class="mc-notes">
            {MC_NOTES.map((t) => (
              <p key={t}>{t}</p>
            ))}
            {model.directNote ? <p>{MC_DIRECT_NOTE}</p> : null}
            {done && model.ms !== null && !model.replay ? <p class="mc-time">計算にかかった時間: {(model.ms / 1000).toFixed(1)}秒</p> : null}
          </div>
        </aside>
      </div>
    </div>
  );
}
