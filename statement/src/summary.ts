// 仕分けた行から、計算に使う数を出す（0034 の8）。
// - 月平均は「使った日」で数える（払う月ではない）。口座・カードごとに、取り込んだ期間（明細の期間を合わせた日数）で割って月平均にし、足し合わせる
//   （カードAは12か月分・カードBは3か月分のように期間が違っても、それぞれの期間で割るので少なく出ない）
// - 月平均＝合計 × 365.25 ÷ 12 ÷ 日数（整数の計算で、四捨五入。1461 / 48 = 365.25 / 12）
// - 12か月に満たないときも同じ出し方（季節の補正はしない）で、注意を出す: 3か月未満は候補を「要確認」にする、
//   水道・光熱などの季節で変わる項目は偏ると知らせる。年1回の支払いは月平均に入れず、一時的支出（年額・時期）として別に出す
import type { ClassifiedRow } from "./classify/classify.ts";
import { categoryInfo, LIVING_LABELS, LIVING_ORDER, UNKNOWN_LIVING, type CurrentLivingCategory, type StatementCategory } from "./classify/categories.ts";
import { issue, type Issue } from "./issues.ts";
import type { StatementLog } from "./log.ts";
import { displayMerchant } from "./merchant.ts";
import { ACCOUNT_GAP_DAYS, countDays, includedImports, periodGaps, YEAR_DAYS } from "./classify/classify.ts";


/** 3か月（これより短い期間は候補を要確認にする） */
export const MIN_DAYS_FOR_CANDIDATE = 85;
/** 1年分とみなす日数（classify の YEAR_DAYS と同じ。約11か月） */
export const FULL_YEAR_DAYS = YEAR_DAYS;

/** 合計を日数で月平均にする（四捨五入。負も対称） */
export function monthlyAverage(total: number, days: number): number {
  if (days <= 0) return 0;
  const num = BigInt(Math.abs(total)) * 1461n * 2n;
  const den = 48n * BigInt(days);
  const q = (num / den + 1n) / 2n;
  const v = Number(q);
  return total < 0 ? -v : v;
}

/** 日数を月の数（小数1桁の文字列）に */
export function monthsText(days: number): string {
  const tenths = Math.round((days * 48 * 10) / 1461);
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

/** 期間を合わせた日数（重なりは1回だけ数える。gap 日までの空きはつなげる）と最初・最後の日 */
export function coveredDays(periods: readonly { from: string; to: string }[], gap = 0): { days: number; from: string | null; to: string | null } {
  const ok = periods.filter((p) => p.from !== "" && p.to !== "" && p.from <= p.to);
  if (ok.length === 0) return { days: 0, from: null, to: null };
  const from = ok.map((p) => p.from).sort()[0] as string;
  const to = ok.map((p) => p.to).sort().at(-1) as string;
  return { days: countDays(ok, gap), from, to };
}

/** 数えたもの・数えなかったものの1つ（明細の期間の行の数と合計。入金は正の数にした合計） */
export interface TallyLine {
  readonly rows: number;
  readonly total: number;
}

/**
 * 数えたもの・数えなかったもの（画面の結果の1か所に出す。直す前でも FP が数え漏れ・数えすぎに気づけるように）。
 * 数えたもの: 基本生活費（月平均に入れた）・参考（住居・教育・保険・車・税）・一時的支出（月平均から外して別に出す）・家計の外（立替・事業・会社）。
 * 数えなかったもの: カードの引き落とし（カードの明細の行で数える）・入金（給与・振込・返金など）・振替・積立・計算で出す税・二重の行と返品の組
 */
export interface StatementTally {
  readonly living: TallyLine;
  readonly reference: TallyLine;
  readonly oneOff: TallyLine;
  readonly outside: TallyLine;
  readonly cardPayment: TallyLine;
  readonly deposit: TallyLine;
  readonly transfer: TallyLine;
  readonly tax: TallyLine;
  readonly duplicate: TallyLine;
}

/** 基本生活費の内訳（数えるときの入れ先）。振替・収入の項目の行を家計に入れたとき（カードの明細の無い引き落としなど）は「その他」 */
function livingOf(k: string): CurrentLivingCategory | undefined {
  if (k === "unknown") return UNKNOWN_LIVING;
  const info = categoryInfo(k as StatementCategory);
  if (info.living !== undefined) return info.living;
  return info.group === "transfer" || info.group === "income" ? UNKNOWN_LIVING : undefined;
}

export interface AccountCoverage {
  readonly account: string;
  readonly days: number;
  readonly from: string | null;
  readonly to: string | null;
}

export interface LivingLine {
  /** 基本生活費の内訳（0100 の10費目と仕送り。前の分け方の内訳は出さない） */
  readonly category: CurrentLivingCategory;
  readonly monthly: number;
  /** 内訳（仕分けの項目ごとの月平均） */
  readonly detail: readonly { readonly category: StatementCategory | "unknown"; readonly monthly: number }[];
  /**
   * 内訳の和が負（期間の前に買った物の返品・取り消しが多い月）で、monthly を 0 にしたときの内訳の和（負の数）。画面と候補の説明に使う
   * （候補はこの内訳を今の値のまま残す。0180 の4）
   */
  readonly negative?: number;
}

export interface OneOffItem {
  /** 店の鍵 */
  readonly key: string;
  readonly label: string;
  readonly category: StatementCategory | null;
  /** 年1回の支払いか（high・medium は候補にする。low と無しは一覧に出すだけ） */
  readonly annual?: { readonly confidence: "high" | "medium" | "low"; readonly everyYears: 1 | 2 };
  /** 使った日と金額（古い順） */
  readonly occurrences: readonly { readonly date: string; readonly amount: number }[];
  /** 1回の額（最後の回） */
  readonly amount: number;
  /** 年の額（年1回なら1回の額。2年に1回なら半分。年1回でなければ期間の合計を年の額に直したもの） */
  readonly perYear: number;
  /** 家電・家具の買い替えの行（家電・家具の店の3万円以上の買い物。基本生活費の年払いの「家電・家具の買い替え」の候補にまとめる） */
  readonly durable?: true;
}

export interface StatementSummary {
  readonly coverage: readonly AccountCoverage[];
  /** 全体の期間（どれかの口座の期間の最初と最後） */
  readonly from: string | null;
  readonly to: string | null;
  /** 一番長い口座の期間の日数 */
  readonly days: number;
  /**
   * 期間が3か月（MIN_DAYS_FOR_CANDIDATE）に満たない口座で、家計に入る行があるもの（ほかの口座が長くても、この口座の月平均は短い期間で
   * 割った値なので、候補を要確認にする。0180 の3）。全部の口座が短いとき（days が短い）は入れない（全体の注意で知らせる）
   */
  readonly shortAccounts: readonly { readonly account: string; readonly label: string; readonly days: number }[];
  readonly months: string;
  readonly living: readonly LivingLine[];
  readonly livingTotal: number;
  /** 辞書で分からない店の月平均（基本生活費の「その他」に入れてある） */
  readonly unknownMonthly: number;
  /** 参考（それぞれの入力の欄で入れる）: 住居・教育・保険・車・税（計算で出す税・社会保険料を除く） */
  readonly reference: Readonly<Record<"housing" | "education" | "insurance" | "car" | "tax", number>>;
  /** 家計から外した分の月平均（立替・事業の経費・会社の経費。持ち主ごと） */
  readonly outside: readonly { readonly owner: string | null; readonly bucket: "reimbursable" | "business" | "company"; readonly monthly: number }[];
  readonly oneOffs: readonly OneOffItem[];
  /** 迷う行の数（FP がまだ決めていない） */
  readonly review: number;
  /** 数えたもの・数えなかったもの */
  readonly tally: StatementTally;
  readonly notices: readonly Issue[];
}

/** 仕分けた行から数を出す */
export function summarize(log: StatementLog, rows: readonly ClassifiedRow[]): StatementSummary {
  const imports = includedImports(log);
  // 口座ごとの期間: 同じ口座の明細どうしの短い空き（月ごとの明細の間の使っていない数日）はつなげる
  const coverage: AccountCoverage[] = log.accounts
    .map((a) => ({ account: a.id, ...coveredDays(imports.filter((i) => i.account === a.id).map((i) => i.period), ACCOUNT_GAP_DAYS) }))
    .filter((c) => c.days > 0);
  const daysOf = new Map(coverage.map((c) => [c.account, c.days]));
  const all = coveredDays(imports.map((i) => i.period));
  const days = Math.max(0, ...coverage.map((c) => c.days));

  // 口座ごと・項目ごとの合計
  const totals = new Map<string, Map<string, number>>();
  const outsideTotals = new Map<string, number>();
  const add = (acc: string, key: string, v: number) => {
    const m = totals.get(acc) ?? new Map<string, number>();
    m.set(key, (m.get(key) ?? 0) + v);
    totals.set(acc, m);
  };
  for (const r of rows) {
    if (!r.counted) continue;
    const hh = r.parts.household;
    if (hh !== undefined) add(r.account.id, r.category ?? "unknown", hh);
    for (const b of ["reimbursable", "business", "company"] as const) {
      const v = r.parts[b];
      if (v !== undefined) {
        const k = `${r.account.id}\u001f${r.owner ?? ""}\u001f${b}`;
        outsideTotals.set(k, (outsideTotals.get(k) ?? 0) + v);
      }
    }
  }
  // 口座ごとに月平均にしてから足す
  const monthlyBy = new Map<string, number>();
  for (const [acc, m] of totals) {
    const d = daysOf.get(acc) ?? 0;
    for (const [k, v] of m) monthlyBy.set(k, (monthlyBy.get(k) ?? 0) + monthlyAverage(v, d));
  }
  const living: LivingLine[] = [];
  for (const lc of LIVING_ORDER) {
    const detail: { category: StatementCategory | "unknown"; monthly: number }[] = [];
    for (const [k, v] of monthlyBy) {
      if (livingOf(k) === lc && v !== 0) detail.push({ category: k as StatementCategory | "unknown", monthly: v });
    }
    const monthly = detail.reduce((n, x) => n + x.monthly, 0);
    if (detail.length > 0) living.push({ category: lc, monthly: Math.max(0, monthly), detail, ...(monthly < 0 ? { negative: monthly } : {}) });
  }
  const reference = { housing: 0, education: 0, insurance: 0, car: 0, tax: 0 };
  for (const [k, v] of monthlyBy) {
    if (k === "unknown") continue;
    const g = categoryInfo(k as StatementCategory).group;
    if (g === "housing" || g === "education" || g === "insurance" || g === "car" || g === "tax") reference[g] += v;
  }
  const outsideMap = new Map<string, number>();
  for (const [k, v] of outsideTotals) {
    const [acc, owner, b] = k.split("\u001f") as [string, string, string];
    const kk = `${owner}\u001f${b}`;
    outsideMap.set(kk, (outsideMap.get(kk) ?? 0) + monthlyAverage(v, daysOf.get(acc) ?? 0));
  }
  const outside = [...outsideMap].map(([k, monthly]) => {
    const [owner, bucket] = k.split("\u001f") as [string, "reimbursable" | "business" | "company"];
    return { owner: owner === "" ? null : owner, bucket, monthly };
  });

  // 数えたもの・数えなかったもの（明細の期間の合計）
  const t = { living: [0, 0], reference: [0, 0], oneOff: [0, 0], outside: [0, 0], cardPayment: [0, 0], deposit: [0, 0], transfer: [0, 0], tax: [0, 0], duplicate: [0, 0] } as Record<keyof StatementTally, [number, number]>;
  const put = (k: keyof StatementTally, v: number) => {
    t[k][0]++;
    t[k][1] += v;
  };
  for (const r of rows) {
    if (!r.counted) {
      put("duplicate", r.row.amount);
      continue;
    }
    const hh = r.parts.household;
    if (hh !== undefined) put(r.category === null || livingOf(r.category) !== undefined ? "living" : "reference", hh);
    if (r.parts.oneOff !== undefined) put("oneOff", r.parts.oneOff);
    const out = (r.parts.reimbursable ?? 0) + (r.parts.business ?? 0) + (r.parts.company ?? 0);
    if (r.parts.reimbursable !== undefined || r.parts.business !== undefined || r.parts.company !== undefined) put("outside", out);
    const ex = r.parts.excluded;
    if (ex !== undefined) {
      if (r.flags.includes("cardPaymentExcluded")) put("cardPayment", ex);
      else if (r.flags.includes("deposit") || r.category === "income" || ex < 0) put("deposit", Math.abs(ex));
      else if (r.flags.includes("engineTax")) put("tax", ex);
      else put("transfer", ex);
    }
  }
  const tally = Object.fromEntries(Object.entries(t).map(([k, [n, v]]) => [k, { rows: n, total: v }])) as unknown as StatementTally;

  // 一時的支出（区分が一時的の行を店ごとに）
  const groups = new Map<string, ClassifiedRow[]>();
  // 家電・家具の買い替えの行は、同じ店のほかの一時的な支出と分けてまとめる
  const groupKey = (r: ClassifiedRow) => (r.flags.includes("durable") ? `durable\u001f${r.row.key}` : r.row.key);
  for (const r of rows) if (r.counted && r.parts.oneOff !== undefined) groups.set(groupKey(r), [...(groups.get(groupKey(r)) ?? []), r]);
  const oneOffs: OneOffItem[] = [...groups].map(([gk, list]) => {
    const key = list[0]?.row.key ?? gk;
    const durable = list[0]?.flags.includes("durable") === true;
    const sorted = [...list].sort((a, b) => (a.row.date < b.row.date ? -1 : 1));
    const last = sorted[sorted.length - 1] as ClassifiedRow;
    const occurrences = sorted.map((r) => ({ date: r.row.date, amount: r.parts.oneOff as number }));
    const total = occurrences.reduce((n, o) => n + o.amount, 0);
    const annual = last.annual;
    // 家電・家具の買い替えは一部の返品を同じまとまりに入れるので、1回の額は最後の買い物（返品の行ではなく）
    const lastBuy = durable ? ([...sorted].reverse().find((r) => (r.parts.oneOff ?? 0) > 0) ?? last) : last;
    const amount = lastBuy.parts.oneOff as number;
    const perYear = annual !== undefined && annual.confidence !== "low" ? (annual.everyYears === 2 ? Math.floor(amount / 2) : amount) : days > 0 ? monthlyAverage(total, days) * 12 : total;
    return { key, label: displayMerchant(last.row.merchant), category: last.category, ...(annual !== undefined ? { annual } : {}), occurrences, amount, perYear, ...(durable ? { durable: true as const } : {}) };
  });
  oneOffs.sort((a, b) => b.perYear - a.perYear);

  // 期間の短い口座（ほかの口座が長くても、口座ごとに見る。0180 の3）
  const labelOf = new Map(log.accounts.map((a) => [a.id, a.label]));
  const shortAccounts =
    days >= MIN_DAYS_FOR_CANDIDATE ? coverage.filter((c) => c.days < MIN_DAYS_FOR_CANDIDATE && totals.has(c.account)).map((c) => ({ account: c.account, label: labelOf.get(c.account) ?? "", days: c.days })) : [];

  const notices: Issue[] = [];
  if (days === 0) notices.push(issue("error", "S_NO_PERIOD", "仕分けに使う明細がありません"));
  else if (days < MIN_DAYS_FOR_CANDIDATE) notices.push(issue("warning", "S_VERY_SHORT_PERIOD", `取り込んだ期間が ${monthsText(days)} か月しかありません。月平均は参考にとどめ、3か月以上の明細を足してください（候補は要確認にします）`));
  else if (days < FULL_YEAR_DAYS) notices.push(issue("warning", "S_SHORT_PERIOD", `取り込んだ期間が ${monthsText(days)} か月で、12か月に足りません。月平均はこの期間で割った値です（季節の補正はしていません）。年1回の支払いは見つけきれないことがあります`));
  if (shortAccounts.length > 0) {
    const list = shortAccounts.map((a) => `「${a.label}」${monthsText(a.days)}か月`).join("・");
    notices.push(issue("warning", "S_VERY_SHORT_ACCOUNT", `期間が3か月に満たない口座があります（${list}）。この口座の月平均は短い期間で割った値で、偏りやすいため、参考にとどめてください。3か月以上の明細を足すとよくなります（候補は要確認にします）`));
  }
  if (days > 0 && days < FULL_YEAR_DAYS && living.some((l) => l.detail.some((d) => d.category !== "unknown" && categoryInfo(d.category).seasonal === true))) {
    notices.push(issue("info", "S_SEASONAL", "水道・光熱は季節で変わるため、12か月に満たない期間の月平均は偏ることがあります"));
  }
  const keptRows = rows.filter((r) => r.counted && r.flags.includes("cardPaymentKept") && r.parts.household !== undefined);
  if (keptRows.length > 0) {
    const total = keptRows.reduce((n, r) => n + (r.parts.household ?? 0), 0);
    notices.push(issue("warning", "S_CARD_PAYMENT_KEPT", `カード会社への引き落とし ${keptRows.length} 件（合計 ${total.toLocaleString("ja-JP")}円）は、そのカードの明細が入っていないため、生活費の「その他」に入れています（何に使ったかは分かりません）。カードの明細を足すと、引き落としは数えず、カードの明細の行で数えます`));
  }
  const excluded = rows.filter((r) => r.counted && r.flags.includes("cardPaymentExcluded") && !r.flags.includes("cardPaymentUnsure")).length;
  if (excluded > 0) notices.push(issue("info", "S_CARD_PAYMENT_EXCLUDED", `カード会社への引き落とし ${excluded} 件は、カードの明細の行で数えるので、引き落としは数えていません`));
  // 使った日の幅が期間の3分の1に満たない口座（ほかの明細と同じ期間に広げた口座・期間を広く入れた口座）: 短い期間の明細なら期間を直してもらう
  for (const c of coverage) {
    const dates = imports.filter((i) => i.account === c.account).flatMap((i) => i.rows.map((r) => r.date)).sort();
    const first = dates[0];
    const last = dates[dates.length - 1];
    if (first === undefined || last === undefined || c.days < 60) continue;
    const span = countDays([{ from: first, to: last }]);
    if (span * 3 < c.days) notices.push(issue("info", "S_SPARSE_ACCOUNT", `「${labelOf.get(c.account) ?? ""}」の明細は、期間 ${monthsText(c.days)}か月のうち、使った日が ${first}〜${last} だけです。この期間の分だけの明細（新しいカードなど）なら、明細の期間を直してください（月平均が少なく出ます）`));
  }
  // 期間の外の行（書かれた期間の外の分割の行など）: 合計に入れたまま期間の日数で割っている
  for (const i of imports) {
    const n = i.rows.filter((r) => r.date < i.period.from || r.date > i.period.to).length;
    if (n > 0) notices.push(issue("info", "S_ROWS_OUTSIDE_PERIOD", `「${labelOf.get(i.account) ?? ""}」の明細に、明細の期間（${i.period.from}〜${i.period.to}）の外の行が ${n} 行あります（分割の前の月の行・前の締めの行など）。合計に入れたまま期間の日数で割るので、その分だけ月平均が多めに出ます`));
  }
  const noCardMonths = rows.filter((r) => r.counted && r.flags.includes("cardPaymentOutside"));
  if (noCardMonths.length > 0) {
    const total = noCardMonths.reduce((n, r) => n + r.row.amount, 0);
    notices.push(issue("info", "S_CARD_PAYMENT_OUTSIDE", `カードの明細の無い月のカード会社への引き落とし ${noCardMonths.length} 件（合計 ${total.toLocaleString("ja-JP")}円）は数えていません。カードの支出は、取り込んだカードの明細の期間の月平均で数えています（カードの明細を足すと、その月平均がより確かになります）`));
  }
  const unsure = rows.filter((r) => r.counted && r.flags.includes("cardPaymentUnsure"));
  if (unsure.length > 0) {
    const total = unsure.reduce((n, r) => n + r.row.amount, 0);
    notices.push(issue("warning", "S_CARD_PAYMENT_UNSURE", `カード会社への引き落とし ${unsure.length} 件（合計 ${total.toLocaleString("ja-JP")}円）を、カード会社を選んでいないカードの明細で数えるものとして、数えていません。別の会社のカードの引き落としなら生活費から抜けるので、口座・カードの登録でカード会社を選んでください`));
  }
  if (tally.deposit.rows > 0) notices.push(issue("info", "S_DEPOSIT", `入金 ${tally.deposit.rows} 件（合計 ${tally.deposit.total.toLocaleString("ja-JP")}円。給与・振込・ATM の預け入れ・返金など）は、生活費に数えていません（返金も差し引いていないので、生活費が少し多めに出ることがあります）`));
  // 同じ口座の明細の間の空き（つなげなかった長い空き）: その間は期間に入れていない
  const gaps = log.accounts.flatMap((a) => periodGaps(imports.filter((i) => i.account === a.id).map((i) => i.period), ACCOUNT_GAP_DAYS).map((g) => ({ label: a.label, ...g })));
  if (gaps.length > 0) {
    const list = gaps.map((g) => `「${g.label}」${g.from}〜${g.to}`).join("・");
    notices.push(issue("info", "S_ACCOUNT_GAP", `明細と明細の間が空いている所があります（${list}）。その間は期間に入れずに月平均を出しています。抜けている月の明細があれば足してください（使っていなかったなら、明細の期間を広げてください）`));
  }
  if (days > 0 && rows.some((r) => r.counted) && living.every((l) => l.monthly === 0)) notices.push(issue("warning", "S_NO_LIVING", "基本生活費に数えた支出がありません。列の対応付け（金額の列・支払いが正の数か負の数か）を確認してください"));
  const revolving = rows.filter((r) => r.counted && r.flags.includes("revolving")).length;
  if (revolving > 0) notices.push(issue("info", "S_REVOLVING", `リボ払いの行が ${revolving} 件あります。使った日で月平均に入れています（払う月の分け方は分かりません）`));
  // 家電・家具の買い替えの一部の返品は、買い替えの候補から差し引く（S_DURABLE で知らせる）
  const unmatched = rows.filter((r) => r.counted && r.flags.includes("refundUnmatched") && !r.flags.includes("durable")).length;
  if (unmatched > 0) notices.push(issue("info", "S_REFUND_UNMATCHED", `元の行が見つからない返品・取り消しが ${unmatched} 件あり、その月の項目から差し引いています`));
  const durables = rows.filter((r) => r.counted && r.flags.includes("durable"));
  const durableBuys = durables.filter((r) => r.row.amount > 0).length;
  if (durableBuys > 0) {
    const total = durables.reduce((n, r) => n + (r.parts.oneOff ?? 0), 0);
    const refunds = durables.length - durableBuys;
    notices.push(issue("info", "S_DURABLE", `家電・家具の店の3万円以上の買い物 ${durableBuys} 件（${refunds > 0 ? `返品 ${refunds} 件を差し引いた` : ""}合計 ${total.toLocaleString("ja-JP")}円）は、月平均の日用品から外し、「家電・家具の買い替え」の候補にしました（3万円未満は日用品のまま）`));
  }
  const negatives = living.filter((l) => l.negative !== undefined);
  if (negatives.length > 0) {
    const list = negatives.map((l) => `${LIVING_LABELS[l.category]} 月${(l.negative as number).toLocaleString("ja-JP")}円`).join("・");
    notices.push(issue("info", "S_NEGATIVE_LIVING", `返品・取り消しが多く、月平均が負になった内訳があります（${list}）。明細の期間の前に買った物の返品のときに起きます。0円として数え、候補ではこの内訳の今の値を残します`));
  }
  const dups = rows.filter((r) => r.flags.includes("duplicate")).length;
  if (dups > 0) notices.push(issue("info", "S_DUPLICATE_ROWS", `別の明細と同じ行が ${dups} 件あり、二重に数えていません（分割の2回目以降・期間の重なった明細）`));

  const livingTotal = living.reduce((n, l) => n + l.monthly, 0);
  const unknownMonthly = monthlyBy.get("unknown") ?? 0;
  return { coverage, from: all.from, to: all.to, days, shortAccounts, months: monthsText(days), living, livingTotal, unknownMonthly, reference, outside, oneOffs, review: rows.filter((r) => r.review).length, tally, notices };
}

/** 払う月ごとの金額（分割は回数で分け、端数は1回目に。リボは払う月が分からないので外し、件数を返す） */
export function paymentSchedule(rows: readonly ClassifiedRow[]): { byMonth: Map<string, number>; unknown: number } {
  const byMonth = new Map<string, number>();
  let unknown = 0;
  const addMonths = (ym: string, n: number) => {
    const y = Number(ym.slice(0, 4));
    const m = Number(ym.slice(5, 7)) - 1 + n;
    // 月の数が負（前の年へさかのぼる）でも 1〜12 にする（% は負の数で負を返すため）
    return `${y + Math.floor(m / 12)}-${String((((m % 12) + 12) % 12) + 1).padStart(2, "0")}`;
  };
  for (const r of rows) {
    if (!r.counted || r.parts.excluded !== undefined) continue;
    const row = r.row;
    const first = row.payMonth ?? addMonths(row.date.slice(0, 7), r.account.kind === "card" ? 1 : 0);
    const put = (ym: string, v: number) => byMonth.set(ym, (byMonth.get(ym) ?? 0) + v);
    if (row.plan?.kind === "revolving") {
      unknown++;
      continue;
    }
    if (row.plan?.kind === "installment" && row.fromPayment !== true) {
      const n = row.plan.count;
      const base = Math.trunc(row.amount / n);
      const rest = row.amount - base * n;
      const startIndex = row.plan.index ?? 1;
      for (let k = 0; k < n; k++) put(addMonths(first, k - (startIndex - 1)), base + (k === 0 ? rest : 0));
      continue;
    }
    put(first, row.amount);
  }
  return { byMonth, unknown };
}
