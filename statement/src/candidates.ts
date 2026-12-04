// 数を「候補」にする（0034 の8）。外から来た案を候補として受け、FP が承認して取り込む仕組み（0008 の5。ヒアリングの取り込み・AIの提案と同じ形）。
// - 候補の形は差分と同じ: {id, target, item, op, value, before, enabled, origin, source, sourceRef, status, confidence?}
// - 出どころは origin.kind = "import"（明細の取り込み）、ref は取り込んだ記録（StatementApplication）の ID。値の箱は推定
//   （method: statementAverage・statementAnnual、basis: 期間と月の数）。承認するまで計算エンジンは受け付けない（承認の記録が要る）
// - 取り込む先: 基本生活費（今の欄が内訳なら内訳を、合計なら合計を置き換える。無ければ足す）、年1回の支払い（基本生活費のカードの「年払い・数年おきの
//   暮らしの支出」の行として足す。車・住まいの修繕は一時的支出の行）、家電・家具の店の3万円以上の買い物（同じ区画の「家電・家具の買い替え」の1行）。
//   住居・教育・保険・車は、それぞれの入力の欄で入れるので候補にしない（summary.reference の参考の値）
import { categoryInfo, LEGACY_LIVING_SPLIT, LIVING_LABELS, periodicRowOf, type LegacyLivingCategory, type LivingCategory } from "./classify/categories.ts";
import { monthsText, MIN_DAYS_FOR_CANDIDATE, type StatementSummary } from "./summary.ts";
import { looseKey } from "./text/normalize.ts";

/** 値の箱（engine の ValueBox と同じ形） */
export interface Box<T> {
  readonly value?: T;
  readonly state: "confirmed" | "unknown" | "notApplicable" | "estimated";
  readonly origin: { readonly kind: string; readonly ref?: string };
  readonly approval?: { readonly by: "fp"; readonly at: string; readonly candidate?: string };
  readonly estimate?: { readonly method: string; readonly basis: string };
}

export interface LivingExpenseLike {
  readonly id: string;
  readonly mode: "total" | "byCategory";
  readonly from?: unknown;
  readonly to?: unknown;
  readonly monthly?: Box<number>;
  readonly categories?: readonly { readonly category: LivingCategory; readonly monthly: Box<number> }[];
  /** 内訳の合計をそろえる月額（結果の対策「毎月の生活費」で入れる。0262）。内訳を置き換える候補は外す */
  readonly categoryTotal?: Box<number>;
  readonly [k: string]: unknown;
}

export interface PeriodicExpenseLike {
  readonly id: string;
  readonly label?: string;
  readonly row: string;
  readonly [k: string]: unknown;
}

/** 候補を作るのに読む世帯の部分 */
export interface CandidateHousehold {
  readonly livingExpenses?: readonly LivingExpenseLike[];
  readonly periodicExpenses?: readonly PeriodicExpenseLike[];
}

export interface StatementCandidate {
  readonly id: string;
  readonly target: { readonly object: string };
  readonly collection: "livingExpenses" | "periodicExpenses";
  readonly item: string;
  readonly op: "set" | "add";
  readonly value: unknown;
  readonly before: unknown;
  readonly enabled: true;
  readonly origin: { readonly kind: "import"; readonly ref: string };
  readonly source: "import";
  readonly sourceRef: string;
  readonly status: "pending" | "needsReview";
  readonly confidence?: "high" | "medium";
  /** 画面の見出し（例: 基本生活費の内訳・自動車税） */
  readonly title: string;
  readonly note: string | null;
  /** 基本生活費の候補の、今の値 → 入れる値（内訳ごと。合計の世帯は合計の1行）。null は値が無い・外す */
  readonly compare?: readonly { readonly label: string; readonly before: number | null; readonly after: number | null }[];
  /** 基本生活費の候補の、今の月の合計（計算に使う額。内訳の合計をそろえる月額があればその額）。無ければ null */
  readonly beforeTotal?: number | null;
}

export interface CandidateOptions {
  /** 取り込んだ記録の ID（値の箱の origin.ref） */
  readonly ref: string;
  /** 計算基準日（YYYY-MM）。年1回の支払いの次の回をこの月より後に置く */
  readonly baseMonth: string;
  readonly newId: () => string;
}

/** 家電・家具の買い替えの行の名前と間隔（アプリの基本生活費の年払いのひな形「家電・家具の買い替え」と同じ。0100 の追記） */
export const DURABLE_LABEL = "家電・家具の買い替え";
export const DURABLE_EVERY_YEARS = 8;

const box = (value: number, ref: string, method: string, basis: string): Box<number> => ({ value, state: "estimated", origin: { kind: "import", ref }, estimate: { method, basis } });

/** 月平均の候補は百円単位に丸める（明細の期間から出した推定の値なので、1円の桁まで見せない） */
const round100 = (v: number) => Math.round(v / 100) * 100;

/** 今の値が、これより少なくなる候補は要確認（取り込んでいない口座・現金の支出の抜けを確認してもらう） */
export const LIVING_DROP_RATIO = 0.7;

/** 次の回の年月（最後に使った月を、計算基準日より後になるまで1年ずつ進める） */
function nextOccurrence(lastDate: string, everyYears: number, baseMonth: string): string {
  let y = Number(lastDate.slice(0, 4));
  const m = lastDate.slice(5, 7);
  while (`${y}-${m}` <= baseMonth) y += everyYears;
  return `${y}-${m}`;
}

/** 数から候補を作る */
export function buildCandidates(summary: StatementSummary, household: CandidateHousehold, o: CandidateOptions): StatementCandidate[] {
  const out: StatementCandidate[] = [];
  if (summary.days <= 0 || summary.from === null || summary.to === null) return out;
  const basis = `明細の取り込み（${summary.from}〜${summary.to}、${summary.months}か月）の使った日での月平均`;
  // 期間の短さは口座ごとに見る（12か月のカードと25日のカードを混ぜたときも、短いカードの分は参考の値。0180 の3）
  const shortAccounts = summary.shortAccounts;
  const short = summary.days < MIN_DAYS_FOR_CANDIDATE || shortAccounts.length > 0;
  const notes: string[] = [];
  if (summary.days < MIN_DAYS_FOR_CANDIDATE) notes.push(`期間が ${monthsText(summary.days)} か月と短いため、参考の値です`);
  else if (shortAccounts.length > 0) notes.push(`期間が3か月に満たない口座（${shortAccounts.map((a) => `「${a.label}」${monthsText(a.days)}か月`).join("・")}）があるため、参考の値です`);
  if (summary.review > 0) notes.push(`確認する行が ${summary.review} 行残っています`);
  const status: StatementCandidate["status"] = short || summary.review > 0 ? "needsReview" : "pending";
  const base = { enabled: true as const, origin: { kind: "import" as const, ref: o.ref }, source: "import" as const, sourceRef: o.ref };

  // 基本生活費（内訳ごとに百円単位に丸める）
  const lines = summary.living.filter((l) => round100(l.monthly) > 0).map((l) => ({ category: l.category, monthly: round100(l.monthly) }));
  const cats = lines.map((l) => ({ category: l.category, monthly: box(l.monthly, o.ref, "statementAverage", basis) }));
  if (cats.length > 0) {
    const living = household.livingExpenses ?? [];
    const cur = living[0];
    const total = lines.reduce((n, l) => n + l.monthly, 0);
    const yenText = (v: number) => `${v.toLocaleString("ja-JP")}円`;
    const note = [
      `合計 月${yenText(total)}（${lines.map((l) => `${LIVING_LABELS[l.category]} ${yenText(l.monthly)}`).join("・")}。百円単位に丸めています）`,
      "取り込んだ口座・カードの支出だけの額です（現金で払った分・取り込んでいない口座やカードの支出は入っていません）",
      ...(summary.tally.oneOff.total > 0 ? [`月平均から外した一時的支出（明細の期間で合計 ${yenText(summary.tally.oneOff.total)}）は、この額に入っていません（年1回の支払い・家電・家具の買い替えは別の候補です）`] : []),
      ...notes,
    ].join("。");
    const multi = living.length > 1 ? [`生活費の行が ${living.length} 行あります。いちばん上の行を置き換えます（ほかの行は今のまま）`] : [];
    const confirmedNote = (boxes: readonly (Box<number> | undefined)[]) => (boxes.some((b) => b?.state === "confirmed") ? ["今の値のうち確定の値（お客さまに聞いた値など）も、明細から出した推定の値に置き換わります"] : []);
    const dropped = (before: number | null, after: number) => before !== null && before > 0 && after < before * LIVING_DROP_RATIO;
    const dropNote = (before: number | null, after: number) => (dropped(before, after) ? [`今の値（月${yenText(before as number)}）より3割以上少ない額です。現金・取り込んでいない口座の支出の抜けが無いか確認してください`] : []);
    const titleOf = (t: string) => (living.length > 1 ? `${t}（いちばん上の生活費の行）` : t);
    if (cur === undefined) {
      const id = o.newId();
      out.push({ ...base, id: o.newId(), target: { object: id }, collection: "livingExpenses", item: "livingExpense.mode", op: "add", value: { id, mode: "byCategory", categories: cats, growth: { kind: "inflation" } }, before: null, status, title: "基本生活費（内訳）", note, compare: lines.map((l) => ({ label: LIVING_LABELS[l.category], before: null, after: l.monthly })), beforeTotal: null });
    } else if (cur.mode === "byCategory") {
      // 明細に出てこない内訳（仕送りなど）は今の値を残す。前の分け方の内訳（交通・通信費、その他の消費）は、それを分けた今の内訳のどれかが
      // 明細に出てくれば残さない（明細の値で置き換える。残すと同じ支出を二重に数える。0100）
      const has = (c: LivingCategory) => cats.some((x) => x.category === c);
      const replaced = (c: LivingCategory) => has(c) || (c in LEGACY_LIVING_SPLIT && LEGACY_LIVING_SPLIT[c as LegacyLivingCategory].some(has));
      const kept = (cur.categories ?? []).filter((c) => !replaced(c.category));
      const legacy = (cur.categories ?? []).filter((c) => !has(c.category) && replaced(c.category));
      // 明細に出てきたが、返品・取り消しが多く月平均が0円以下になった内訳は、「明細に出てこない」と分けて書く（どちらも今の値を残す。0180 の4）
      const zeroed = new Set<LivingCategory>(summary.living.filter((l) => l.monthly <= 0).map((l) => l.category));
      const absent = kept.filter((k) => !zeroed.has(k.category));
      const refunded = kept.filter((k) => zeroed.has(k.category));
      const notesHere = [
        ...(absent.length > 0 ? [`明細に出てこない内訳（${absent.map((k) => LIVING_LABELS[k.category]).join("・")}）は今の値を残します`] : []),
        ...(refunded.length > 0 ? [`返品・取り消しが多く月平均が0円以下になった内訳（${refunded.map((k) => LIVING_LABELS[k.category]).join("・")}）は今の値を残します`] : []),
        ...legacy.map((k) => `前の分け方の${LIVING_LABELS[k.category]}は、明細の${LEGACY_LIVING_SPLIT[k.category as LegacyLivingCategory].filter(has).map((c) => LIVING_LABELS[c]).join("・")}で置き換えます`),
      ];
      // 今の値 → 入れる値（内訳ごと）。計算に使う今の合計は、内訳の合計をそろえる月額（対策「毎月の生活費」。0262）があればその額
      const now = cur.categories ?? [];
      const sumNow = now.reduce((n, c) => n + (c.monthly.value ?? 0), 0);
      const beforeTotal = cur.categoryTotal?.value ?? (now.length === 0 ? null : sumNow);
      const order = [...lines.map((l) => l.category), ...now.map((c) => c.category).filter((c) => !lines.some((l) => l.category === c))];
      const compare = order.map((c) => {
        const b = now.find((x) => x.category === c)?.monthly.value ?? null;
        const nw = lines.find((l) => l.category === c)?.monthly ?? (kept.some((k) => k.category === c) ? b : null);
        return { label: LIVING_LABELS[c], before: b, after: nw };
      });
      const totalNote = cur.categoryTotal?.value !== undefined ? [`今は内訳の合計を月${yenText(cur.categoryTotal.value)}にそろえています（結果の対策「毎月の生活費」で入れた額）。置き換えると、そろえる額は外し、明細の内訳の額で計算します`] : [];
      const keptTotal = kept.reduce((n, k) => n + (k.monthly.value ?? 0), 0);
      const replacedBoxes = now.filter((c) => replaced(c.category)).map((c) => c.monthly);
      const st = dropped(beforeTotal, keptTotal + total) ? "needsReview" : status;
      out.push({
        ...base,
        id: o.newId(),
        target: { object: cur.id },
        collection: "livingExpenses",
        item: "livingExpense.categories",
        op: "set",
        value: [...cats, ...kept],
        before: cur.categories ?? null,
        status: st,
        title: titleOf("基本生活費の内訳"),
        note: [note, ...notesHere, ...totalNote, ...confirmedNote(replacedBoxes), ...dropNote(beforeTotal, keptTotal + total), ...multi].join("。"),
        compare,
        beforeTotal,
      });
    } else {
      const before = cur.monthly?.value ?? null;
      out.push({
        ...base,
        id: o.newId(),
        target: { object: cur.id },
        collection: "livingExpenses",
        item: "livingExpense.monthly",
        op: "set",
        value: box(total, o.ref, "statementAverage", basis),
        before: cur.monthly ?? null,
        status: dropped(before, total) ? "needsReview" : status,
        title: titleOf("基本生活費（月の合計）"),
        note: [note, ...confirmedNote([cur.monthly]), ...dropNote(before, total), ...multi].join("。"),
        compare: [{ label: "月の合計", before, after: total }],
        beforeTotal: before,
      });
    }
  }

  // 年1回の支払い（保険・教育・税は、それぞれの欄で入れるので候補にしない。家電・家具の買い替えは下でまとめる）
  const existing = new Set((household.periodicExpenses ?? []).map((p) => looseKey(p.label ?? "")));
  for (const it of summary.oneOffs) {
    if (it.durable === true || it.annual === undefined || it.annual.confidence === "low") continue;
    const g = it.category === null ? null : categoryInfo(it.category).group;
    if (g === "insurance" || g === "education" || g === "tax" || g === "transfer" || g === "income") continue;
    const id = o.newId();
    const last = it.occurrences[it.occurrences.length - 1] as { date: string; amount: number };
    const at = nextOccurrence(last.date, it.annual.everyYears, o.baseMonth);
    const dupName = existing.has(looseKey(it.label));
    const n = [`${it.occurrences.map((x) => `${x.date} ${x.amount.toLocaleString("ja-JP")}円`).join("・")}`, it.annual.everyYears === 2 ? "2年に1回" : "年1回", ...(dupName ? ["同じ名前の支出がすでにあります"] : [])].join("。");
    // 車は車の入力項目の「車の修理・用品など」（種類 car）、住まいの修繕は住まいの「修繕・リフォーム」（種類 repair）の行（表の行は今までどおり。それぞれの入力項目の物と
    // 見比べる）。ほかは基本生活費のカードの「年払い・数年おきの暮らしの支出」（表の行は基本生活費に含める。医療は医療・介護）
    const row = it.category === null ? "cf.expense.lumpSum.other" : periodicRowOf(it.category, it.label);
    const kind = row === "cf.expense.lumpSum.car" ? "car" : row === "cf.expense.housing.maintenance" ? "repair" : "livingAnnual";
    const annual = kind === "livingAnnual";
    out.push({
      ...base,
      id: o.newId(),
      target: { object: id },
      collection: "periodicExpenses",
      item: "periodicExpense.amount",
      op: "add",
      value: {
        id,
        label: it.label.slice(0, 40),
        kind,
        row: annual ? (row === "cf.expense.care.medical" ? row : "cf.expense.living") : row,
        from: { at },
        to: null,
        everyYears: it.annual.everyYears,
        amount: box(it.amount, o.ref, "statementAnnual", `明細の取り込み（${it.occurrences.map((x) => x.date).join("・")}）`),
      },
      before: null,
      status: dupName || it.annual.confidence !== "high" || short ? "needsReview" : "pending",
      confidence: it.annual.confidence,
      title: `${annual ? "年払いの暮らしの支出" : kind === "car" ? "車の修理・用品など" : "修繕・リフォーム"}: ${it.label.slice(0, 40)}`,
      note: n,
    });
  }
  // 家電・家具の買い替え（家電・家具の店の3万円以上の買い物。月平均の日用品から外した分）: 基本生活費のカードの年払いの「家電・家具の買い替え」の
  // 1行にまとめる。額は期間の買い物の合計、間隔はよくある目安（アプリのひな形と同じ8年ごと）。年に何回あるかは明細から分からないので、
  // いつも要確認にして、FP がその場で額・間隔・入れるかを決める
  const durables = summary.oneOffs.filter((it) => it.durable === true);
  const occ = durables.flatMap((it) => it.occurrences.map((x) => ({ ...x, label: it.label }))).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // 一部の返品（負の行）は合計から差し引く。件数と次の回は買い物の行で数える
  const buys = occ.filter((x) => x.amount > 0);
  const total = occ.reduce((n, x) => n + x.amount, 0);
  if (buys.length > 0 && total > 0) {
    const last = buys[buys.length - 1] as { date: string };
    const id = o.newId();
    const dup = (household.periodicExpenses ?? []).some((p) => /家電|家具/u.test(p.label ?? ""));
    const list = occ.map((x) => `${x.date} ${x.label.slice(0, 20)} ${x.amount.toLocaleString("ja-JP")}円`).join("・");
    out.push({
      ...base,
      id: o.newId(),
      target: { object: id },
      collection: "periodicExpenses",
      item: "periodicExpense.amount",
      op: "add",
      value: {
        id,
        label: DURABLE_LABEL,
        kind: "livingAnnual",
        row: "cf.expense.living",
        from: { at: nextOccurrence(last.date, DURABLE_EVERY_YEARS, o.baseMonth) },
        to: null,
        everyYears: DURABLE_EVERY_YEARS,
        amount: box(total, o.ref, "statementAnnual", `明細の取り込み（家電・家具の店の3万円以上の買い物 ${buys.length}件の合計${occ.length > buys.length ? "（返品を差し引く）" : ""}。${occ.map((x) => x.date).join("・")}）。間隔はよくある目安の${DURABLE_EVERY_YEARS}年ごと`),
      },
      before: null,
      status: "needsReview",
      title: `年払いの暮らしの支出: ${DURABLE_LABEL}`,
      note: [
        list,
        `合計 ${total.toLocaleString("ja-JP")}円を月平均の日用品から外し、${DURABLE_EVERY_YEARS}年ごと（よくある間隔の目安）の買い替えとして入れます。額と間隔はこの世帯に合わせて直してください（3万円未満の買い物は日用品のまま）`,
        ...(dup ? ["家電・家具の支出がすでにあります"] : []),
      ].join("。"),
    });
  }
  return out;
}

/** 承認した候補を計算の要求の世帯に入れる（承認の記録を値の箱に付ける）。世帯は写して返す */
export function applyCandidates<H extends CandidateHousehold>(household: H, candidates: readonly StatementCandidate[], selected: ReadonlySet<string>, at: string): H {
  const h = structuredClone(household) as H & { livingExpenses?: LivingExpenseLike[]; periodicExpenses?: PeriodicExpenseLike[] };
  // 承認の記録は、この候補が作った値の箱（出どころがこの取り込みの記録 ref のもの）にだけ付ける。内訳を置き換える候補が残す今の内訳
  // （前の明細の取り込みで承認した仕送りなど）は、今回承認したものではないので、前の承認の記録のまま写す
  const stamp = (v: unknown, c: StatementCandidate): unknown => {
    if (Array.isArray(v)) return v.map((x) => stamp(x, c));
    if (v === null || typeof v !== "object") return v;
    const o = { ...(v as Record<string, unknown>) };
    for (const k of Object.keys(o)) o[k] = stamp(o[k], c);
    const origin = o.origin as { kind?: string; ref?: string } | undefined;
    if (typeof o.state === "string" && origin?.kind === "import" && origin.ref === c.origin.ref) o.approval = { by: "fp", at, candidate: c.id };
    return o;
  };
  for (const c of candidates) {
    if (!selected.has(c.id)) continue;
    const value = stamp(c.value, c);
    if (c.collection === "livingExpenses") {
      const list = (h.livingExpenses = [...(h.livingExpenses ?? [])]);
      if (c.op === "add") list.push(value as LivingExpenseLike);
      else {
        const i = list.findIndex((x) => x.id === c.target.object);
        if (i < 0) continue;
        const cur = list[i] as LivingExpenseLike;
        if (c.item === "livingExpense.categories") {
          // 内訳を置き換えるときは、内訳の合計をそろえる月額（対策で入れた額。0262）を外す（残すと、明細の内訳の割合でその額に戻され、承認しても合計が変わらない）
          const { categoryTotal: _t, ...rest } = cur;
          void _t;
          list[i] = { ...rest, mode: "byCategory", categories: value as LivingExpenseLike["categories"] };
        } else list[i] = { ...cur, monthly: value as Box<number> };
      }
    } else if (c.op === "add") {
      h.periodicExpenses = [...(h.periodicExpenses ?? []), value as PeriodicExpenseLike];
    }
  }
  return h;
}
