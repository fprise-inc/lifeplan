// 画面の速さの計測（0290）: 見えないブラウザで開いた実際の画面で、対策のスライダーをつまんで1刻みずつ動かし、
// 動かしてから次の描画までの時間を測る。入力のパネルの「保存」（全部の枠の置き直し）も測る。
// CPU を遅くする倍率（遅い PC 相当）を変えて同じ操作をくり返す。
// 押す・動かす・離すは本物のマウスの出来事（browser.ts の Page.mouse）。時刻はページの中の測り役（probe.ts）が取る
import type { Page } from "../walkthrough/browser.ts";
import { openSample } from "../walkthrough/households.ts";
import { SPEED_PROBE } from "./probe.ts";
import { quantile, type RateRun, type ReleaseSample, type SaveSample, type SliderRun, type TickSample } from "./report.ts";

/** 測る見本（架空の世帯。プランA〜E が帯に並び、対策のスライダーが5本出る） */
export const SPEED_SAMPLE = "共働き・子2人・40代（資産運用）";
/**
 * 保存を測る入力項目と欄（ご本人の年収。値を2つの間で行き来させる。元の値は 1,140）。
 * 年収は、税・社会保険料・年金の計算をやり直すので、世帯の入力の中で計算し直しが重いほう（基本生活費の約1.7倍）
 */
const SAVE_ITEM = "働き方と収入";
const SAVE_FIELD = "年収（税込み・賞与込み）";
const SAVE_VALUES = ["1130", "1140"] as const;

interface SliderInfo {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  disabled: boolean;
  /** 真ん中がほかの物に隠れている */
  covered: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

const sp = <T,>(page: Page, expr: string) => page.eval<T>(`return ${expr}`);

/** つまみの幅の見込み（ピクセル。つまみの真ん中が動く幅は、欄の幅からこれを引いた分） */
const THUMB = 16;

/** 結果のタブを出して、スライダーが出るのを待つ */
async function resultTab(page: Page): Promise<void> {
  await page.click("結果", { exact: true });
  await page.until("document.querySelector('main input[type=range]')", "結果のタブの対策のスライダー");
  await page.settle("結果のタブ");
}

/** 見本を開いて結果のタブを出し、測り役を入れる（読み込みより前に入れる式 SPEED_PROBE_INIT は、ブラウザを起こすときに渡す） */
export async function prepare(page: Page): Promise<void> {
  // 初めての起動で先に出る問い（復元キーの保管）は「あとで保管する」（かぶさったままだと、スライダーを押せない）
  if (await page.eval<boolean>(`return w.all("button").some((b) => w.txt(b) === "あとで保管する")`)) await page.click("あとで保管する", { exact: true });
  const head = await page.eval<string>(`return w.all("header button").map(w.txt).find((t) => /[▼▲]$/.test(t)) ?? ""`);
  // 起動のときに開いている見本と同じなら、開き直さない（世帯を選ぶ画面に「開く」が出ない）
  if (!head.includes(SPEED_SAMPLE)) await openSample(page, SPEED_SAMPLE);
  await resultTab(page);
  await page.eval(`${SPEED_PROBE}; return true`);
  await page.until("window.__speed.ready()", "測り役の用意（開発用のサーバーの画面が持つ計算の記録）");
}

/** 結果のタブに出ているスライダーの鍵（data-lever・data-item） */
export const sliderKeys = (page: Page) => sp<string[]>(page, "window.__speed.sliders()");

/** 決まった計算を画面と同じスレッドで回した時間（ミリ秒。3回の最小）。CPU を遅くした倍率が効いているかを見る */
export async function spin(page: Page): Promise<number> {
  const out: number[] = [];
  for (let i = 0; i < 3; i++) out.push((await sp<{ ms: number }>(page, "window.__speed.spin(3000000)")).ms);
  return Math.min(...out);
}

/** 計算の記録が増えなくなるまで待つ時間（ミリ秒）: 操作が止まったと見なす 0.15秒より長く、遅くした分だけ延ばす */
const quietMs = (rate: number) => 400 + 150 * rate;

/**
 * スライダーを1本、つまんで ticks 回動かして離す（半分は広いほうへ、残りで元の値へ戻る）。
 * 1回動かすたびに、次の描画が済むのを待ってすぐ次を送る（続けて動かしているのと同じ。出来事はためない）
 */
export async function dragSlider(page: Page, key: string, ticks: number, rate: number): Promise<SliderRun | null> {
  const s = await sp<SliderInfo | null>(page, `window.__speed.slider(${JSON.stringify(key)})`);
  if (s === null || s.disabled || s.max <= s.min) return null;
  // 見える所へ動かした後の場所を読み直す（なめらかなスクロールが止まってから）
  await page.settle(`スライダー ${s.label}`);
  const at = (await sp<SliderInfo | null>(page, `window.__speed.slider(${JSON.stringify(key)})`)) ?? s;
  if (at.covered) throw new Error(`スライダー「${at.label}」がほかの物に隠れていて、つまめません`);
  const steps = Math.round((at.max - at.min) / at.step);
  const usable = at.width - THUMB;
  const x0 = at.x + THUMB / 2 + ((at.value - at.min) / (at.max - at.min)) * usable;
  const y = at.y + at.height / 2;
  // 1回に動かす幅: 1刻み分（刻みが細かいスライダーは 2 ピクセル。1回の動きで input の出来事は1回）
  const stride = Math.max(usable / steps, 2);
  const dir = at.max - at.value >= at.value - at.min ? 1 : -1;
  const room = Math.floor((dir > 0 ? at.x + at.width - THUMB / 2 - x0 : x0 - at.x - THUMB / 2) / stride);
  const half = Math.max(1, Math.min(Math.ceil(ticks / 2), room));
  const samples: TickSample[] = [];
  let still = 0;
  const calls0 = await sp<number>(page, "window.__speed.hostCalls()");
  await page.mouse("mouseMoved", x0, y);
  await page.mouse("mousePressed", x0, y);
  let lastX = x0;
  try {
    const path = [...Array.from({ length: half }, (_, i) => i + 1), ...Array.from({ length: half }, (_, i) => half - 1 - i)];
    for (const i of path) {
      await page.eval(`window.__speed.arm("input"); return true`);
      lastX = x0 + dir * stride * i;
      await page.mouse("mouseMoved", lastX, y);
      const t = await sp<TickSample | null>(page, "window.__speed.wait(400)");
      if (t === null) still++;
      else samples.push(t);
    }
    await page.eval("window.__speed.mark(); return true");
  } finally {
    await page.mouse("mouseReleased", lastX, y);
  }
  const release = await sp<ReleaseSample | null>(page, `window.__speed.settle(${String(quietMs(rate))}, ${String(20_000 * Math.max(1, rate))})`);
  await page.settle(`離した後 ${s.label}`);
  const hostCalls = (await sp<number>(page, "window.__speed.hostCalls()")) - calls0;
  return { key, label: at.label, min: at.min, max: at.max, step: at.step, ticks: samples, release, still, hostCalls };
}

/** 入力のタブで、入力項目のパネルを開いて値を1つ変え、「保存」を押した後を測る（世帯の入力が変わり、全部の枠を置き直す） */
export async function savePanel(page: Page, value: string, rate: number): Promise<SaveSample | null> {
  await page.click(SAVE_ITEM, { exact: false });
  await page.until("w.panel()", `${SAVE_ITEM}のパネルが開く`);
  await page.type(SAVE_FIELD, value);
  // 「保存」は、押した後に画面が落ち着くのを待つ手順（page.click）を使わずに押す（待つ間の問い合わせを、測る時間に混ぜない）
  const pt = await page.eval<{ x: number; y: number; covered?: boolean } | string>(`return w.target("保存", "panel", 0, true, null)`);
  if (typeof pt === "string" || pt.covered === true) throw new Error(`「保存」を押せません: ${typeof pt === "string" ? pt : "ほかの物に隠れています"}`);
  await page.settle("保存の前");
  await page.eval(`window.__speed.mark(); window.__speed.arm("click"); return true`);
  await page.mouse("mouseMoved", pt.x, pt.y);
  await page.mouse("mousePressed", pt.x, pt.y);
  await page.mouse("mouseReleased", pt.x, pt.y);
  const first = await sp<TickSample | null>(page, "window.__speed.wait(3000)");
  const rest = await sp<ReleaseSample>(page, `window.__speed.settle(${String(quietMs(rate))}, ${String(30_000 * Math.max(1, rate))})`);
  await page.until("!w.panel()", `${SAVE_ITEM}のパネルが閉じる`);
  await page.settle("保存の後");
  if (first === null) return null;
  return { inputDelay: first.inputDelay, handler: first.handler, calc: first.calc, paint: first.paint, total: first.total, hostDelay: first.hostDelay, hostPaint: first.hostPaint, releaseMs: rest.releaseMs, canonicalMs: rest.canonicalMs, host: rest.host, hostRuns: rest.hostRuns, settle: rest.total, timedOut: rest.timedOut };
}

/** 入力のタブへ移り、保存を count 回測って、結果のタブへ戻る（値は2つの間で行き来させ、偶数回なら元の値に戻る） */
export async function measureSaves(page: Page, count: number, rate: number): Promise<SaveSample[]> {
  if (count <= 0) return [];
  await page.click("入力", { exact: true });
  await page.until(`w.all("button").some((b) => w.txt(b).startsWith(${JSON.stringify(SAVE_ITEM)}))`, "入力のホーム");
  const out: SaveSample[] = [];
  for (let i = 0; i < count; i++) {
    const s = await savePanel(page, SAVE_VALUES[i % 2] as string, rate);
    if (s !== null) out.push(s);
  }
  await resultTab(page);
  return out;
}

export interface MeasureOptions {
  /** CPU を遅くする倍率（1 はそのまま） */
  rates: readonly number[];
  /** スライダー1本あたりの刻みの数 */
  ticks: number;
  /** 倍率ごとの保存の回数（偶数にすると、元の値に戻って終わる） */
  saves: number;
  /** 進み具合の知らせ */
  log?: (line: string) => void;
}

/**
 * 全部を測る: はじめに1倍で1回ずつ慣らし（記録しない。初めての処理は実行環境の準備で遅く、倍率の間で条件がそろわないため）、
 * スライダー1本ごとに倍率を順に変えて測り、最後に保存を倍率ごとに測る。倍率ごとにまとめて測らないのは、測っている間に機械の
 * 混み具合が変わっても、どの倍率にも同じように乗るようにするため。倍率を変えるたびに決まった計算も回す（その中央値を倍率の確認に使う）。
 * 終わったら CPU の速さを元に戻す
 */
export async function measureAll(page: Page, o: MeasureOptions): Promise<RateRun[]> {
  const log = o.log ?? (() => undefined);
  await prepare(page);
  const keys = await sliderKeys(page);
  if (keys.length === 0) throw new Error("結果のタブにスライダーがありません");
  log(`慣らし（スライダー ${String(keys.length)}本${o.saves > 0 ? "・保存2回" : ""}）`);
  for (const k of keys) await dragSlider(page, k, 6, 1);
  if (o.saves > 0) await measureSaves(page, 2, 1);
  const runs = o.rates.map((rate) => ({ rate, spins: [] as number[], sliders: [] as SliderRun[], saves: [] as SaveSample[] }));
  try {
    for (const k of keys)
      for (const run of runs) {
        await page.cpuSlowdown(run.rate);
        run.spins.push(await spin(page));
        const r = await dragSlider(page, k, o.ticks, run.rate);
        if (r !== null) {
          run.sliders.push(r);
          log(`${String(run.rate)}倍 ${r.label}: ${String(r.ticks.length)}刻み`);
        }
      }
    for (const run of runs) {
      await page.cpuSlowdown(run.rate);
      run.spins.push(await spin(page));
      run.saves = await measureSaves(page, o.saves, run.rate);
      if (o.saves > 0) log(`${String(run.rate)}倍 保存: ${String(run.saves.length)}回`);
    }
  } finally {
    await page.cpuSlowdown(1);
  }
  return runs.map((r) => ({ rate: r.rate, spinMs: quantile(r.spins, 0.5) ?? 0, sliders: r.sliders, saves: r.saves }));
}
