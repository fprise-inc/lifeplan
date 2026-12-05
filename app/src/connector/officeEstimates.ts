// AI接続口（crates/lifeplan）の「事務所の前提条件の既定値と推定の値」（get_office_estimates。0289）: 計算の結果に効く事務所の値のうち、
// 前提条件の既定値（物価・賃金・利回り・不動産の評価・資産の種類ごとの利回り）と、推定の値（空欄・「わからない」を補う統計と目安）・
// 推定で埋めない入力欄を、画面と同じ一覧と同じ読み方で返す（読むだけ）。
// - 一覧は画面の表からそのまま作る（前提条件は input/premiseDefaults.ts の PREMISE_DEFS、推定の値は office/estimateCatalog.ts の estimateEntries、
//   推定で埋めない入力欄は hearing/src/estimates.ts の FILL_TARGETS。別の一覧を手で写さない。値・名前・出典を変えると、接続口の答えも一緒に変わる）。
//   公式の値（提供元の既定の値）と出典は、アプリが起動していなくても返せる
// - 今の値は、アプリ本体が事務所データの defaults から名前で選んで切り出した物（crates/ai-share の office_read。数・率の文字・表の段だけ。
//   FP が書いた根拠の文は届かず、書いてあるかの印 hasText だけが届く）を読む。推定の値は画面と同じ関数（office/estimates.ts の readOfficeEstimates・
//   usable・officialUpdates）で読む。前提条件は、画面の読み方（office/settings.ts の readOfficeSettings。拡張やヒアリングの部品まで読み込むので
//   接続口の JS に入れない）と同じ答えになることをテスト（app/test/connector-office-estimates.test.ts）で確認する
// - 事務所の値をモジュールの中に入れない（publishOfficeEstimates を呼ばない）。公式の値は事務所の値に左右されない読み方（officialEstimate・standard）で読む
// - 値を変える道・案を出す道は無い。FP顧問料の料金表・必要保障額の数え方・介護・相続の見込み・表の最後の年齢などは返さない（届いても読まない）
// - 接続口は explain.js の中で、計算と同じ固めた実行環境で動かす。答えは JSON の文字
import { FILL_TARGETS } from "../../../hearing/src/estimates.ts";
import type { BracketStep } from "../../../hearing/src/statistics.ts";
import { PREMISE_DEFS, PREMISE_SECTION_LABELS, premiseText, type PremiseDef } from "../workspace/input/premiseDefaults.ts";
import { ESTIMATE_GROUPS, estimateEntries, searchEstimates, sourceText, stepLabel, summaryText, type EstimateEntry } from "../workspace/office/estimateCatalog.ts";
import { AUTO_BASIS, monthText, officialUpdates, readOfficeEstimates, usable, type OfficeEstimates, type OfficeValue } from "../workspace/office/estimates.ts";
import { officePageName } from "../workspace/office/pageNames.ts";

export const OFFICE_ESTIMATES_SCHEMA = "office-estimates-reference@1.0";

/** 1回に返す推定の値の数の既定と上限 */
export const ESTIMATES_LIMIT_DEFAULT = 50;
export const ESTIMATES_LIMIT_MAX = 200;

/** 接続口から渡す引数（JSON の文字） */
export interface OfficeEstimatesArgs {
  /** アプリ本体から事務所の値を読めたか（false は一覧と公式の値だけ） */
  running?: boolean;
  /** 返す値の id（前提条件の id か、推定の値の値ID） */
  ids?: string[];
  /** 推定の値のまとまり（一覧の group） */
  group?: string;
  /** 探す語（値ID・画面の名前・出典。空白で区切ったすべての語が入る物） */
  query?: string;
  /** 事務所で変えた値だけ */
  changedOnly?: boolean;
  limit?: number;
  offset?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// ---- 前提条件の既定値（0214）----

/** 率の文字（画面で保存できる形。office/settings.ts と同じ） */
const RATE = /^-?\d(\.\d{1,6})?$/;

/** 前提条件の値か（欄の範囲の中。率は小数の文字、耐用年数は整数。office/settings.ts の premiseOk と同じ） */
function premiseOk(d: PremiseDef, v: unknown): boolean {
  if (d.kind === "int") return typeof v === "number" && Number.isInteger(v) && v >= d.min && v <= d.max;
  return typeof v === "string" && RATE.test(v) && Number(v) >= d.min / 100 && Number(v) <= d.max / 100;
}

/** 前提条件の id から、事務所データの中の値（置き場所は office/settings.ts の officePremise と同じ。事務所の推定の値に置く物は見ない） */
function storedPremise(office: Record<string, unknown>, d: PremiseDef): unknown {
  const at = (k: string) => (isObj(office[k]) ? office[k] : {});
  // 経済の前提は assumptions.<id>。貸していない不動産の値動き（id assetReturns.realEstate）は、版 1 からの名前 assumptions.heldEstateGrowth
  if (d.section === "economy") return at("assumptions")[d.id];
  if (d.id === "assetReturns.realEstate") return at("assumptions").heldEstateGrowth;
  if (d.id === "realEstateValuation.landGrowth") return at("realEstateValuation").landGrowth;
  if (d.id.startsWith("realEstateValuation.usefulLife.")) {
    const life = at("realEstateValuation").usefulLife;
    return isObj(life) ? life[d.id.slice("realEstateValuation.usefulLife.".length)] : undefined;
  }
  if (d.id.startsWith("assetReturns.")) return at("assetReturns")[d.id.slice("assetReturns.".length)];
  return undefined;
}

/**
 * 事務所で決めた前提条件（前提条件の id → 値の文字。決めていない物・読めない値・事務所の推定の値に置く物は入れない）。
 * 画面の officePremises(readOfficeSettings(defaults)) と同じ答え（テストで確認する）
 */
export function officePremiseValues(office: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(office)) return out;
  for (const d of PREMISE_DEFS) {
    if (d.live !== undefined) continue;
    const v = storedPremise(office, d);
    if (premiseOk(d, v)) out[d.id] = String(v);
  }
  return out;
}

interface PremiseView {
  id: string;
  label: string;
  section: string;
  /** rate は率（小数の文字。"0.01" は 1%）、years は年の数 */
  type: "rate" | "years";
  /** 画面で入れられる範囲（率はパーセントの値） */
  range: { min: number; max: number; unit: "%" | "年" };
  /** 提供元の既定の値（value が null は、値を持たずほかの値と同じになる物。text にそう書く） */
  standard: { value: string | null; text: string };
  /** 置き場所が事務所の推定の値の物（土地の割合など）: その値ID（estimates の同じ値ID と同じ値） */
  estimateId?: string;
  /** 事務所の今の値（アプリから読めたときだけ）。decided が false は事務所で決めていない（提供元の既定の値のまま） */
  current?: { value: string | null; text: string; decided: boolean };
}

function premiseView(d: PremiseDef, decided: Readonly<Record<string, string>> | null, est: OfficeEstimates | null): PremiseView {
  const out: PremiseView = {
    id: d.id,
    label: d.officeLabel ?? d.label,
    section: PREMISE_SECTION_LABELS[d.section],
    type: d.kind === "int" ? "years" : "rate",
    range: { min: d.min, max: d.max, unit: d.kind === "int" ? "年" : "%" },
    standard: { value: d.standard, text: premiseText(d, d.standard) },
    ...(d.live !== undefined ? { estimateId: d.live } : {}),
  };
  if (decided === null || est === null) return out;
  let value: string | null;
  let isDecided: boolean;
  if (d.live !== undefined) {
    // 事務所の推定の値に置く物: 使える事務所の値があればその値（無ければ提供元の既定の値）
    const v = est.values[d.live];
    const x = v !== undefined && usable(d.live, v) ? v.value : undefined;
    isDecided = typeof x === "string" || typeof x === "number";
    value = isDecided ? String(x) : d.standard;
  } else {
    isDecided = decided[d.id] !== undefined;
    value = decided[d.id] ?? d.standard;
  }
  out.current = { value, text: premiseText(d, value), decided: isDecided };
  return out;
}

// ---- 推定の値（0111）----

interface EstimateView {
  id: string;
  group: string;
  name: string;
  unit: EstimateEntry["unit"];
  /** 段階表の段の読み方（例「世帯人員」）。定数には無い */
  axis?: string;
  /** 段階表の段の名前（value の並びと同じ順。例「2人」「〜24歳」） */
  steps?: string[];
  /** statistic は統計（出典のある値）、preset はアプリが決めた目安 */
  kind: "statistic" | "preset";
  /** 目安の効く所（fill＝空欄を補う推定・template＝ボタンで足すときの初めの値・engine＝計算のときに引く目安）。統計には無い */
  use?: string;
  /** 今は使わない前の分け方の値 */
  legacy?: true;
  official: { value: OfficeValue; text: string; source: string; retrievedAt: string | null; reviewed: boolean; rev: number };
  /** 事務所の値（事務所で変えた値だけ。アプリから読めたときだけ） */
  office?: {
    value: OfficeValue;
    text: string;
    changedOn: string;
    /** 根拠の文: written は FP が書いた文がある（文そのものは渡さない）、auto は書いていない（basisText が画面に出る自動の文） */
    basis: "written" | "auto";
    basisText?: string;
    /** 今の計算と推定に使っているか（公式の表の段の分け方が変わって使えなくなった値は false） */
    inUse: boolean;
    /** 変えたとき（か「このまま」を選んだとき）の公式の値 */
    officialThen: { rev: number; value: OfficeValue };
    /** 公式の値がその後に新しくなった（value＝値が変わった・source＝出典だけ・broken＝段の分け方が変わって事務所の値を使えない）。画面に知らせが出ている */
    officialUpdated?: { kind: string; change: string | null };
  };
}

function stepsOf(e: EstimateEntry, v: OfficeValue): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const t = v as readonly BracketStep[];
  return t.map((_, i) => stepLabel(e.axis, t, i, e.points === true));
}

function estimateView(e: EstimateEntry, est: OfficeEstimates | null, hasText: ReadonlySet<string>, updates: ReadonlyMap<string, { kind: string; change: string | null }>): EstimateView {
  const steps = stepsOf(e, e.official.value);
  const out: EstimateView = {
    id: e.id,
    group: e.group,
    name: e.name,
    unit: e.unit,
    ...(e.axis !== null ? { axis: e.axis } : {}),
    ...(steps !== undefined ? { steps } : {}),
    kind: e.source,
    ...(e.use !== undefined ? { use: e.use } : {}),
    ...(e.legacy === true ? { legacy: true as const } : {}),
    official: { value: e.official.value, text: summaryText(e, e.official.value), source: sourceText(e.official.title).trim(), retrievedAt: e.official.retrievedAt, reviewed: e.official.reviewed, rev: e.official.rev },
  };
  const v = est?.values[e.id];
  if (v === undefined) return out;
  const written = hasText.has(e.id);
  const up = updates.get(e.id);
  out.office = {
    value: v.value,
    text: summaryText(e, v.value),
    changedOn: v.changedOn,
    basis: written ? "written" : "auto",
    ...(written ? {} : { basisText: `${AUTO_BASIS}（${monthText(v.changedOn)}）` }),
    inUse: usable(e.id, v),
    officialThen: { rev: v.officialRev, value: v.officialValue },
    ...(up !== undefined ? { officialUpdated: up } : {}),
  };
  return out;
}

/** FP が根拠の文を書いた値ID（アプリ本体が付けた印 hasText。文そのものは届かない） */
function writtenIds(office: unknown): Set<string> {
  const out = new Set<string>();
  const values = isObj(office) && isObj(office.estimates) && isObj(office.estimates.values) ? office.estimates.values : {};
  for (const [id, x] of Object.entries(values)) if (isObj(x) && x.hasText === true) out.add(id);
  return out;
}

const HOW_TO_CHANGE = `この道具では値を変えません（読むだけ。AI が値を変える道具・変えるよう頼む道具はありません）。値は、FP がアプリの世帯の一覧の「事務所の既定値」で変えます: 前提条件（premises）は「${officePageName("premises")}」の画面、推定の値（estimates）と推定で埋めない入力欄（noFill）は「${officePageName("estimates")}」の画面。前提条件の既定値は、これから作る世帯に写します（作った世帯は黙って変わりません。その世帯の値は get_shared_household・calculate の答えの assumptions にあります）。推定の値は、どの世帯でも、これから入れる推定と計算のときの目安にすぐ効きます（FP が入れた値・確定にした値は変わりません）。`;

const NOT_INCLUDED = [
  "FP顧問料の料金表（事務所の値付け）",
  "必要保障額の数え方・本人と配偶者の介護を最初から入れるか・受け取る予定の相続の見込み・相続税の目安の不動産の評価の割合・表の最後の年の年齢・資産配分の資産の種類ごとの割合（事務所の既定値の画面で FP が確認します）",
  "FP が書いた推定の根拠の文（書いてあるかどうかだけを basis で返します）",
  "画面の見せ方だけの設定（get_display_settings で読みます）",
  "法令で決まる値（税・社会保険・年金などの制度の値は get_regulation_value、国立大学の授業料の標準額などは事務所で変えられません）",
];

/**
 * 事務所の前提条件の既定値と推定の値。officeJson はアプリ本体が切り出した事務所の値（読めなければ null）、argsJson は絞り方。
 * 絞り方を書かなければ、あらまし（前提条件の全部・推定の値のまとまりごとの数・事務所で変えた推定の値・推定で埋めない入力欄）。
 * ids・group・query・changedOnly を書くと、その推定の値を limit 件ずつ（ids・query は前提条件も選ぶ）。
 * 戻り値は JSON の文字（status: ok・unknownId・unknownGroup）
 */
export function officeEstimates(officeJson: string, argsJson: string): string {
  const a = JSON.parse(argsJson) as OfficeEstimatesArgs;
  const running = a.running === true;
  const raw = JSON.parse(officeJson) as unknown;
  // アプリは起動しているが事務所データを読めなかったときは、画面と同じく既定として読む
  const office: unknown = running ? (isObj(raw) ? raw : {}) : null;
  const est = office === null ? null : readOfficeEstimates(isObj(office) ? office.estimates : undefined);
  const decided = office === null ? null : officePremiseValues(office);
  const written = writtenIds(office);
  const updates = new Map(officialUpdates(est ?? undefined).map((u) => [u.id, { kind: u.kind, change: u.change }]));

  const all = estimateEntries();
  const ids = (a.ids ?? []).map((s) => s.trim()).filter((s) => s !== "");
  const group = (a.group ?? "").trim();
  const query = (a.query ?? "").trim();
  const changedOnly = a.changedOnly === true;
  const groups = ESTIMATE_GROUPS.filter((g) => all.some((e) => e.group === g));
  const changed = (e: EstimateEntry) => est?.values[e.id] !== undefined;
  const estimateGroups = groups.map((g) => ({ group: g, count: all.filter((e) => e.group === g && e.legacy !== true).length, ...(est !== null ? { changed: all.filter((e) => e.group === g && changed(e)).length } : {}) }));

  const unknown = ids.find((id) => !all.some((e) => e.id === id) && !PREMISE_DEFS.some((d) => d.id === id));
  if (unknown !== undefined) {
    const near = searchEstimates(unknown.split(".").slice(-1)[0] ?? unknown).slice(0, 5).map((e) => e.id);
    return JSON.stringify({ status: "unknownId", id: unknown, near, premiseIds: PREMISE_DEFS.map((d) => d.id), estimateGroups });
  }
  if (group !== "" && !groups.some((g) => g === group)) return JSON.stringify({ status: "unknownGroup", group, estimateGroups });

  const overview = ids.length === 0 && group === "" && query === "" && !changedOnly;
  // 前提条件: あらましでは全部。ids・query では合う物だけ（まとまり・変えた値だけで絞ったときは出さない）
  const words = query.toLowerCase().split(/[\s\u3000]+/).filter((w) => w !== "");
  const premiseHit = (d: PremiseDef): boolean => {
    if (overview) return true;
    if (ids.length > 0) return ids.includes(d.id);
    if (group !== "" || changedOnly || words.length === 0) return false;
    const hay = `${d.id} ${d.officeLabel ?? d.label} ${PREMISE_SECTION_LABELS[d.section]}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const premises = PREMISE_DEFS.filter(premiseHit).map((d) => premiseView(d, decided, est));

  // 推定の値: あらましでは事務所で変えた値だけ。前の分け方の値（legacy）は、探したとき・id で選んだとき・事務所で変えてあるときだけ（画面と同じ）
  let list: readonly EstimateEntry[] = all;
  if (ids.length > 0) list = list.filter((e) => ids.includes(e.id));
  if (group !== "") list = list.filter((e) => e.group === group);
  if (query !== "") list = searchEstimates(query, list);
  if (overview || changedOnly) list = list.filter(changed);
  if (ids.length === 0 && query === "") list = list.filter((e) => e.legacy !== true || changed(e));
  const limit = Math.min(Math.max(Math.trunc(a.limit ?? ESTIMATES_LIMIT_DEFAULT), 1), ESTIMATES_LIMIT_MAX);
  const offset = Math.max(Math.trunc(a.offset ?? 0), 0);
  const items = list.slice(offset, offset + limit).map((e) => estimateView(e, est, written, updates));

  const noFill = FILL_TARGETS.map((t) => ({ id: t.id, label: t.label, note: t.note, ...(est !== null ? { on: est.noFill.includes(t.id) } : {}) }));
  return JSON.stringify({
    status: "ok",
    schema: OFFICE_ESTIMATES_SCHEMA,
    listed: overview ? "overview" : "filtered",
    ...(est !== null && decided !== null
      ? { counts: { premisesDecided: PREMISE_DEFS.filter((d) => premiseView(d, decided, est).current?.decided === true).length, estimatesChanged: Object.keys(est.values).length, noFill: est.noFill.length, officialUpdated: updates.size } }
      : {}),
    premises,
    estimateGroups,
    estimates: { total: list.length, offset, count: items.length, items, ...(overview ? { note: "あらましでは、事務所で変えた推定の値だけを並べています。ほかの値（公式の値と出典）は group・query・ids で選んでください。" } : {}) },
    ...(overview ? { noFill } : {}),
    notIncluded: NOT_INCLUDED,
    howToChange: HOW_TO_CHANGE,
  });
}
