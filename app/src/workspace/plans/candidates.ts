// プランの候補の書き方（対象・入力項目ID・値）を、主画面の「動かす項目」（items.ts）に当てはめる（0015 の7・0195）。
// - 画面の「AIからの候補」（ai/model.ts）と、AI接続口の計算（connector/plan.ts の applyPlan）・動かせる項目の一覧（listPlanItems）が、
//   この1か所で当てはめる。画面と接続口で、同じ候補が同じ項目・同じ値になる（接続口に別の書き方を作らない）
// - 画面の状態（帯・選んだプラン・保存していない変更）には依らない。世帯（WorkingHousehold）と動かす項目の一覧（Catalog）だけを読む
// - 当てはめは対策の固定の項目（働く最後の年齢・年金の受け取り開始・NISA・生活費・FP顧問料）を先に探し、当たらなければ入力の欄の項目を探す
//   （同じ入力項目ID・同じ向き先の欄より、結果の画面の対策を選ぶ）
// - 同じ対象・同じ入力項目ID で場所だけが違う項目（資産運用の積立額と積立をやめる年齢・教育の段階ごとの欄など）は、候補に場所を添えて選ぶ
//   （0201）: 入力の欄の場所 at（プランの差分の当て先の at と同じ。0036 の2）か、合成の対策の名前 lever（差分の向き先 lever と同じ。0036 の3）。
//   どちらも無い候補は今までどおり対象と入力項目ID だけで当てはめる
import { ITEM_LABELS } from "../../generated/labels.ts";
import type { WorkingHousehold } from "../input/household.ts";
import { rangeText, rateInRange, type PctRange } from "../input/rateRanges.ts";
import { currentPeriodId, resolveKey, type Reading } from "../store/readings.ts";
import type { Catalog, DiffTarget, ItemValue, MovableItem } from "./items.ts";
import type { Values } from "./plans.ts";
import { addRate, cmpRate } from "./decimal.ts";
import { group } from "../../presentation/format.ts";
import type { YenBasis } from "../input/units.ts";

/** 入力項目の外で縮約版に入る項目の名前（AIに渡した記録・共有の画面の「渡す項目」。0195） */
const EXTRA_ITEM_LABELS: Record<string, string> = { postRetirement: "定年後の働き方の条件", "combinedBs.company": "会社の数字（合算BS）" };

/** 入力項目IDの短い名前。知らない ID はそのまま */
export const itemName = (id: string): string => ITEM_LABELS[id] || EXTRA_ITEM_LABELS[id] || id;

/** 候補の場所（0201）: 入力の欄の値の中の道 at か、合成の対策の名前 lever のどちらか1つ。無ければ対象と入力項目ID だけで当てはめる */
export interface ChangePlace {
  /** 入力の欄の場所（プランの差分の当て先の at と同じ。並びの要素は ID、欄は名前。欄の値そのものなら []） */
  at?: readonly string[];
  /** 合成の対策の名前（プランの差分の向き先 lever と同じ。例 investMonthly・drawdownStart） */
  lever?: string;
}

/** プランの候補の変更1件（propose_scenario の changes の1件と同じ中身。対象は物・構成員の ID か前提） */
export interface ProposedChange extends ChangePlace {
  id: string;
  target: { object: string } | { plan: "assumptions" };
  item: string;
  value: unknown;
  note: string | null;
}

/** 候補の変更1件の見せ方と、プランにできるか */
export interface CandidateRow {
  diffId: string;
  label: string;
  from: string;
  to: string;
  /** 場所を添えた候補（0201）の、人が読める場所の区別（placeText）。場所を添えない候補・当てはまらない候補は null */
  place: string | null;
  /** AIが書いた理由（信用しない文章） */
  note: string | null;
  /** プランにするときの動かす項目のキー。プランにできないときは null */
  key: string | null;
  /** プランにできない理由（use が apply 以外のときの、人が読める文） */
  reason: string | null;
  /**
   * この行の値をプランに入れるか（同じ項目は後の値が勝つ。laterWins）: apply＝入れる・same＝今と同じ値なので変わらない・
   * restore＝今と同じ値で、前の行の同じ項目の変更を取り消す（その項目は今の値のまま）・replaced＝後の行が同じ項目を動かすので使わない・
   * skip＝当てはまらない（key が null）
   */
  use: "apply" | "same" | "restore" | "replaced" | "skip";
  value: ItemValue;
}

const sameTarget = (it: DiffTarget, t: ProposedChange["target"]): boolean => {
  if ("plan" in t) return "plan" in it && it.plan === t.plan;
  return ("object" in it && it.object === t.object) || ("member" in it && it.member === t.object);
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const DECIMAL = /^-?\d+(\.\d+)?$/;

/** 値の箱（{value: …}）・年ごとの列の既定の値だけ（{default: …}）で来たら中身を取り出す */
const unbox = (v: unknown): unknown => {
  if (isObj(v) && "value" in v && Object.keys(v).every((k) => ["value", "state", "origin", "estimate"].includes(k))) return v.value;
  if (isObj(v) && "default" in v && Object.keys(v).length === 1) return v.default;
  return v;
};

/** AI の値を、動かす項目の値の形にする（合わなければ undefined） */
export function coerce(it: MovableItem, raw: unknown): ItemValue | undefined {
  const v = unbox(raw);
  const c = it.control;
  const num = (): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && DECIMAL.test(v) ? Number(v) : undefined);
  const rate = (): string | undefined => (typeof v === "string" && DECIMAL.test(v) ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined);
  switch (c.kind) {
    case "range":
    case "age":
      return num();
    case "rate":
      return rate();
    case "toggle":
      return typeof v === "boolean" ? v : undefined;
    case "field":
      return c.field.kind === "pct" || c.field.kind === "decimal" ? rate() : num();
    case "mix":
      return Array.isArray(v) && v.every((m) => isObj(m) && typeof m.assetClass === "string" && typeof m.share === "string") ? (v as { assetClass: string; share: string }[]).map((m) => ({ assetClass: m.assetClass, share: m.share })) : undefined;
    case "shift": {
      const s = Array.isArray(v) ? v[0] : v;
      return isObj(s) && typeof s.add === "string" && typeof s.from === "string" && DECIMAL.test(s.add) ? { add: s.add, from: s.from } : undefined;
    }
    case "outlook":
      return outlookValue(c, v);
    case "choice": {
      // 選択肢の値（例 "juniorPrivate"）か、選択肢の言葉そのもの（例「中学から私立」）。{preset: 値} でもよい
      const s = typeof v === "string" ? v.trim() : isObj(v) && typeof v.preset === "string" && Object.keys(v).length === 1 ? v.preset : null;
      return s === null ? undefined : (c.options.find((o) => o.value === s) ?? c.options.find((o) => o.label === s))?.value;
    }
    case "work": {
      // 働き方の種類（選択肢のどれか）と1年の収入（0〜上限の整数の円）。スライダーと同じ範囲
      if (!isObj(v) || typeof v.type !== "string" || !c.options.some((o) => o.value === v.type)) return undefined;
      const a = v.annual;
      const annual = typeof a === "number" ? a : typeof a === "string" && DECIMAL.test(a) ? Number(a) : undefined;
      return annual !== undefined && Number.isInteger(annual) && annual >= 0 && annual <= c.max ? { type: v.type, annual } : undefined;
    }
  }
}

/**
 * 変動金利の見込みの値（0203 で足した動かす項目）: 型の名前（"flat"・"up1"・"up2"。{preset: 名前} でもよい）か、5年ごとの上乗せの並び
 * （{adds: [...]} か並びそのもの。10進の文字か数）。段の数の上限・上乗せの範囲・今の金利を下回らないことを確かめ、合わなければ undefined
 */
function outlookValue(c: Extract<MovableItem["control"], { kind: "outlook" }>, v: unknown): ItemValue | undefined {
  const name = typeof v === "string" ? v : isObj(v) && typeof v.preset === "string" && Object.keys(v).length === 1 ? v.preset : null;
  if (name !== null) {
    const p = c.presets.find((x) => x.value === name);
    return p !== undefined ? { adds: [...p.adds] } : undefined;
  }
  const list = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.adds) && Object.keys(v).length === 1 ? v.adds : null;
  if (list === null || list.length > c.maxSteps) return undefined;
  const adds: string[] = [];
  for (const a of list) {
    const t = typeof a === "number" && DECIMAL.test(String(a)) ? String(a) : typeof a === "string" && DECIMAL.test(a) ? a : null;
    if (t === null || cmpRate(t, c.range.min) < 0 || cmpRate(t, c.range.max) > 0 || cmpRate(addRate(c.current, t), "0") < 0) return undefined;
    adds.push(t);
  }
  return { adds };
}

const short = (v: unknown): string => {
  const s = typeof v === "string" ? v : JSON.stringify(v) ?? "—";
  return s.length > 60 ? `${s.slice(0, 60)}…` : s;
};

/** 率の項目の入れてよい範囲（割合の欄の min・max か、率のスライダーの limit。0098）。無ければ null */
function rangeOf(it: MovableItem): PctRange | { min?: number; max?: number } | null {
  const c = it.control;
  if (c.kind === "rate") return c.limit ?? null;
  if (c.kind === "field" && c.field.kind === "pct" && (c.field.min !== undefined || c.field.max !== undefined)) return { ...(c.field.min !== undefined ? { min: c.field.min } : {}), ...(c.field.max !== undefined ? { max: c.field.max } : {}) };
  return null;
}

/**
 * 対策の固定の項目の数の値が、入れてよい範囲の外なら理由（0195。今と同じ値は確かめない）。年齢は1歳ずつで、スライダーの下の端（働く最後の年齢は今の年齢の次・
 * 年金の受け取り開始は過ぎていない年齢）から上の端まで。金額（NISA・生活費）は0以上の整数の円（スライダーの幅は目盛りなので確かめない）
 */
function leverOutOfRange(it: MovableItem, v: ItemValue, now: ItemValue): string | null {
  const c = it.control;
  if (typeof v !== "number" || it.same(v, now)) return null;
  // 上の端は、今の値が外にあれば広げる（画面のスライダーと同じ。items.ts の ageSliderBounds）
  const max = typeof now === "number" ? Math.max(c.kind === "age" ? c.max : 0, now) : c.kind === "age" ? c.max : 0;
  if (c.kind === "age") return Number.isInteger(v) && v >= c.min && v <= max ? null : `入れてよい範囲（${c.min}〜${max}歳の整数）の外の値のため、取り込みません`;
  if (c.kind === "range") return Number.isInteger(v) && v >= 0 ? null : "0以上の整数（円）でないため、取り込みません";
  return null;
}

/**
 * 金額の上の端（円）。円と万円の取り違え・桁の誤り（月30万円のつもりの 3,000,000,000 など）を止める。入力の欄の「桁を確かめてください」の目安
 * （月額1,000万円・年額1億円。input/units.ts の amountWarning）の10倍で、一時の額（借入額・繰上返済など）は年額の10倍。画面のスライダーの幅は
 * 目盛りなので使わない。今の値が上の端より大きければ、今の値まで広げる（年齢の上の端と同じ）
 */
export const AMOUNT_LIMITS: Readonly<Record<YenBasis, number>> = { monthly: 100_000_000, annual: 1_000_000_000, once: 10_000_000_000 };

/** 金額の項目の月額・年額・一時の別（金額でない項目は null）。数のスライダー（range）は per、入力の欄の金額は欄の basis */
function amountBasis(it: MovableItem): YenBasis | null {
  const c = it.control;
  if (c.kind === "range") return c.per === "月" ? "monthly" : c.per === "年" ? "annual" : "once";
  if (c.kind === "field" && c.field.kind === "yen") return c.field.basis;
  return null;
}

const yenLimitText = (v: number): string => (v % 100_000_000 === 0 ? `${group(v / 100_000_000)}億円` : `${group(v)}円`);

/** 金額の値が上の端（AMOUNT_LIMITS）を超えていれば理由（今と同じ値は確かめない）。対策の固定の項目にも、入力の欄の項目にも当てる */
export function amountOutOfRange(it: MovableItem, v: ItemValue, now: ItemValue): string | null {
  const basis = amountBasis(it);
  if (basis === null || typeof v !== "number" || it.same(v, now)) return null;
  const limit = Math.max(AMOUNT_LIMITS[basis], typeof now === "number" ? now : 0);
  if (v <= limit) return null;
  const per = basis === "monthly" ? "月" : basis === "annual" ? "年" : "";
  return `入れてよい範囲（${per}${yenLimitText(limit)}まで）の外の値のため、取り込みません（金額は円の整数で書きます。万円との取り違え・桁の誤りではありませんか）`;
}

/** 動かす項目のキーの読み替え（resolveKey）を、一覧と現状ごとに1回だけ作る（一覧のすべての項目を当てはめ直す listPlanItems のため） */
const READINGS = new WeakMap<Catalog, { input: object; map: Map<string, Reading | null> }>();
function readingsOf(cat: Catalog, input: Record<string, unknown>): (key: string) => Reading | null {
  let c = READINGS.get(cat);
  if (c === undefined || c.input !== input) {
    c = { input, map: new Map() };
    READINGS.set(cat, c);
  }
  const map = c.map;
  return (key) => {
    if (!map.has(key)) map.set(key, resolveKey(key, input));
    return map.get(key) ?? null;
  };
}

/**
 * 候補の変更1件に当てはまる動かす項目（同じ値を指す欄は1つに数える）。1つに決まらなければ、0件か2件以上を返す。
 * 当て先を正にする（0036 の9）: 欄の当て先の向き先と入力項目ID が候補と同じ欄。今までの向き先（働き方の欄は構成員など、欄の
 * 一覧の向き先）で送る AI のアプリも当てはまるよう、どちらで合っても当てはめる。候補はまだ場所（at）を持たない
 */
export function matchItems(d: Pick<ProposedChange, "target" | "item" | "at" | "lever">, wh: WorkingHousehold, cat: Catalog): MovableItem[] {
  const input = wh.request.input as unknown as Record<string, unknown>;
  // 働き方の値を構成員に向けて送る候補は、その人の今の働き方の期間の欄にも当てはめる（今の働き方の年収は標準では年収〔賞与込み〕の1欄で、
  // 年収・賞与の動かす項目は働き方の期間の欄にある。0078）
  const tid = "object" in d.target ? d.target.object : null;
  const memberId = tid !== null && wh.request.input.household.members.some((m) => m.id === tid) ? tid : null;
  const period = memberId !== null && d.item?.startsWith("employment.") === true ? currentPeriodId(input, memberId) : null;
  const hits = (t: DiffTarget) => sameTarget(t, d.target) || (period !== null && sameTarget(t, { object: period }));
  const read = readingsOf(cat, input);
  // 場所を添えた候補は、その場所の項目だけ（0201）: at は当て先の場所が同じ欄、lever は同じ合成の対策
  const at = d.at !== undefined ? JSON.stringify(d.at) : null;
  const inPlace = (r: Reading | null): boolean => {
    if (d.lever !== undefined) return r !== null && r.kind === "lever" && r.lever === d.lever;
    if (at !== null) return r !== null && r.kind === "address" && JSON.stringify(r.address.at) === at;
    return true;
  };
  const matchIn = (phase: (p: MovableItem["phase"]) => boolean) =>
    cat.items.filter((it) => {
      if (!phase(it.phase) || it.item !== d.item) return false;
      const r = read(it.key);
      if (!inPlace(r)) return false;
      return (r !== null && r.kind === "address" && hits(r.address.target as DiffTarget)) || hits(it.target);
    });
  // 対策の固定の項目（働く最後の年齢・年金の受け取り開始・NISA・生活費・FP顧問料。向き先は構成員・物）を先に探し、当たらなければ入力の欄の
  // 項目を探す（同じ入力項目ID・同じ向き先の欄〔本人の定年の年齢など〕より、結果の画面の対策を選ぶ。0195）
  const levers = matchIn((p) => p !== "field");
  const found = levers.length > 0 ? levers : matchIn((p) => p === "field");
  // 同じ値を指す欄（今の働き方の期間の欄と、その期間の欄など）は1つに数える
  const placeOf = (it: MovableItem) => {
    const r = read(it.key);
    return r !== null && r.kind === "address" ? JSON.stringify(r.address) : it.key;
  };
  return found.filter((it, i) => found.findIndex((x) => placeOf(x) === placeOf(it)) === i);
}

/** 当てはまる動かす項目が1つに決まらない候補の理由（count は matchItems の数。接続口の感度・境目探しの振る項目も同じ文。0204） */
export const unmatchedReason = (count: number): string =>
  count === 0 ? "「結果」の画面のプランでは動かせない項目です（取り込みません。必要なら入力で直してください）" : "対応する欄が複数あるため、取り込みません";

/**
 * 候補の変更を、主画面の動かす項目に当てはめる（当てはまらないものは理由つきで返す）。同じ項目を2回以上動かす候補は、後の値が勝つ（laterWins）。
 * reject は、ほかに当てない変更の理由（接続口の「場所は at か lever のどちらか1つ」など。null なら当てはめる）。後の値が勝つかを決める前に見る
 */
export function candidateRows(c: { diffs: readonly ProposedChange[] }, wh: WorkingHousehold, cat: Catalog, reject?: (d: ProposedChange) => string | null): CandidateRow[] {
  return laterWins(
    c.diffs.map((d): CandidateRow => {
      const matches = matchItems(d, wh, cat);
      const placed = d.at !== undefined || d.lever !== undefined;
      const base = { diffId: d.id, note: d.note, place: placed && matches.length === 1 ? placeText(matches[0] as MovableItem) : null };
      const skip = { key: null, value: null, use: "skip" as const };
      const other = reject?.(d) ?? null;
      if (matches.length !== 1) return { ...base, label: itemName(d.item), from: "—", to: short(unbox(d.value)), ...skip, reason: other ?? unmatchedReason(matches.length) };
      const it = matches[0] as MovableItem;
      const v = coerce(it, d.value);
      const now = it.read(wh);
      if (other !== null) return { ...base, label: it.label, from: it.text(now), to: short(unbox(d.value)), ...skip, reason: other };
      if (v === undefined) return { ...base, label: it.label, from: it.text(now), to: short(unbox(d.value)), ...skip, reason: "値の形がこの項目に合わないため、取り込みません" };
      const range = rangeOf(it);
      if (range !== null && typeof v === "string" && !rateInRange(v, range)) return { ...base, label: it.label, from: it.text(now), to: short(unbox(d.value)), ...skip, reason: `入れてよい範囲（${rangeText(range)}）の外の値のため、取り込みません` };
      const out = (it.phase === "field" ? null : leverOutOfRange(it, v, now)) ?? amountOutOfRange(it, v, now);
      if (out !== null) return { ...base, label: it.label, from: it.text(now), to: short(unbox(d.value)), ...skip, reason: out };
      const same = it.same(v, now);
      return { ...base, label: it.label, from: it.text(now), to: it.text(v), key: it.key, value: v, use: same ? "same" : "apply", reason: same ? SAME_AS_NOW : null };
    }),
  );
}

const SAME_AS_NOW = "今と同じ値です";

/**
 * 同じ項目（同じ動かす項目のキー）を2回以上動かす行は、後の値が勝つ（画面で同じつまみを2回動かしたのと同じ）。前の行は使わない（replaced）。
 * 後の値が今の値と同じなら、その項目は動かさない（今の値のまま）: 前の行の変更を取り消す（restore）。前に同じ項目を動かす行が無ければ、
 * 今までどおり「今と同じ値です」（same）。当てはまらない行（key が null）は数えない（前の行を消さない）
 *
 * 独立した点検で、後の値が今の値と同じときだけ前の値のまま計算されていた（今と同じ値の行を飛ばすだけで、前の行を消していなかった）のを直した
 */
function laterWins(rows: readonly CandidateRow[]): CandidateRow[] {
  const last = new Map<string, number>();
  rows.forEach((r, i) => {
    if (r.key !== null) last.set(r.key, i);
  });
  return rows.map((r, i): CandidateRow => {
    if (r.key === null) return r;
    const j = last.get(r.key) as number;
    if (j !== i) return { ...r, use: "replaced", reason: `${j + 1}件目の変更が同じ項目を動かすため、この値は使いません（同じ項目は後の値が勝ちます）` };
    if (r.use !== "same") return r;
    const undone = rows.flatMap((x, k) => (k < i && x.key === r.key && x.use === "apply" ? [`${k + 1}件目の変更（${x.to}）`] : []));
    if (undone.length === 0) return r;
    return { ...r, use: "restore", reason: `${SAME_AS_NOW}。${undone.join("・")}を取り消し、今の値（${r.from}）のままにします` };
  });
}

/** プランにする値（当てはまり、今と違うものだけ。同じ項目は後の値。後の値が今の値と同じ項目は入れない＝今の値のまま） */
export function candidateValues(rows: readonly CandidateRow[]): Values {
  const out: Values = {};
  for (const r of rows) if (r.key !== null && r.use === "apply") out[r.key] = r.value;
  return out;
}

/** 候補の書き方での、動かす項目の選び方（対象と、要るときだけ場所。0201） */
export interface CandidateRef extends ChangePlace {
  target: string;
}

/**
 * 動かす項目の、候補の書き方での選び方（0201）。対象と入力項目ID だけで1つに決まり、プランの候補にも出せるならそれだけ（今までと同じ書き方）。
 * 決まらない（同じ対象・同じ入力項目ID で場所だけが違う）・前提を対象にする前提条件でない入力項目のときは、場所（入力の欄の at か合成の対策の
 * lever）を添えて、その項目自身に1つに決まる選び方を返す。どれでも決まらなければ null（一覧に出さない）
 */
export function candidateRefOf(it: MovableItem, wh: WorkingHousehold, cat: Catalog): CandidateRef | null {
  const target = candidateTargetOf(it, wh, cat);
  if (target !== null && (target !== "assumptions" || it.item.startsWith("assumptions."))) return { target };
  const r = readingsOf(cat, wh.request.input as unknown as Record<string, unknown>)(it.key);
  const place: ChangePlace | null = r === null ? null : r.kind === "address" ? { at: r.address.at } : r.kind === "lever" ? { lever: r.lever } : null;
  if (place === null) return target === null ? null : { target };
  for (const t of targetsOf(it, r)) {
    const matches = matchItems({ target: t === "assumptions" ? { plan: "assumptions" } : { object: t }, item: it.item, ...place }, wh, cat);
    if (matches.length === 1 && matches[0]?.key === it.key) return { target: t, ...place };
  }
  return target === null ? null : { target };
}

/** 候補の書き方での対象の候補（項目の向き先と、当て先の向き先。物・構成員の ID か "assumptions"） */
function targetsOf(it: MovableItem, r: Reading | null): string[] {
  const tries: DiffTarget[] = [it.target, ...(r !== null && r.kind === "address" ? [r.address.target as DiffTarget] : [])];
  const out: string[] = [];
  for (const t of tries) {
    const target = "plan" in t ? (t.plan === "assumptions" ? "assumptions" : null) : "object" in t ? t.object : t.member;
    if (target !== null && !out.includes(target)) out.push(target);
  }
  return out;
}

/**
 * 人が読める、場所だけ違う項目の区別（0201）: まとまり・欄の区切り・物の名前（例「子ども・教育 › 第1子 › 中学校（12歳から）」「資産運用」）。
 * 同じ言葉は重ねない
 */
export function placeText(it: MovableItem): string {
  const parts: string[] = [];
  for (const p of [it.group, it.section, it.where]) if (p !== undefined && p !== "" && !parts.includes(p)) parts.push(p);
  return parts.join(" › ");
}

/**
 * 動かす項目の、候補の書き方での対象（物・構成員の ID か "assumptions"）。この書き方で当てはめると、その項目自身に1つに決まるときだけ返す
 * （同じ入力項目ID・同じ対象の項目が2つ以上ある、同じ入力項目ID・同じ対象の対策の固定の項目に隠れる、などは null。一覧に出さない）
 */
export function candidateTargetOf(it: MovableItem, wh: WorkingHousehold, cat: Catalog): string | null {
  const r = readingsOf(cat, wh.request.input as unknown as Record<string, unknown>)(it.key);
  for (const target of targetsOf(it, r)) {
    const matches = matchItems({ target: target === "assumptions" ? { plan: "assumptions" } : { object: target }, item: it.item }, wh, cat);
    if (matches.length === 1 && matches[0]?.key === it.key) return target;
  }
  return null;
}
