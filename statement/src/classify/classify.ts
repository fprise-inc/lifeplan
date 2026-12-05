// 自動の仕分け（0034 の4〜7）。取り込みの記録（行と FP の決めたこと）と辞書から、行ごとの項目・区分・印を毎回作り直す。
// - 二重に数えない: 銀行の明細のカード会社への引き落とし（カードの明細を入れているとき）、同じ口座の別の取り込みに出た同じ行
//   （分割の2回目以降の行・期間の重なった明細）、返品・取り消しと元の行の組
// - 年1回の支払い（同じ店で年1回・高額、または辞書の年1回の印）を見つけて「一時的」の候補にする
// - 迷う行に印を付ける（辞書で分からない・区分が決まらない・高額で一時的か迷う・カードの引き落としを除外できない・リボ・元の見つからない返品）
import type { HouseholdRule, StatementAccount, StatementImport, StatementLog, StatementRow } from "../log.ts";
import { categoryInfo, type StatementCategory } from "./categories.ts";
import { lookup, officeIndex, type DictionaryEntry } from "./dictionary.ts";
import { bucketsOf, memberStyles, splitByShare, type Bucket, type HouseholdLike, type WorkStyle } from "./work.ts";

/** 1行の金額がこれ以上なら「高額」（一時的か迷う） */
export const HIGH_AMOUNT = 100_000;
/** 年1回の支払いとみなす金額の下限（辞書の印が無いとき） */
export const ANNUAL_MIN = 30_000;
/**
 * 「1年分ある」とみなす日数（335日＝約11か月）。期間は使った日の最初と最後から出すので、12か月分の明細でも365日より短く出る
 * （月の初めの数日に使っていないなど）。年1回の検出と、12か月に満たないときの注意の両方でこの値を使う
 */
export const YEAR_DAYS = 335;
/** 返品・取り消しの元の行を探す日数 */
export const REFUND_WINDOW_DAYS = 120;
/**
 * 家電・家具の店の1行の金額がこれ以上なら、家電・家具の買い替え（数年おきの支出）とみなし、月平均の日用品から外して
 * 基本生活費の年払いの「家電・家具の買い替え」の候補にする（0034 の 2026-10-31 の追記）。高額の印（10万円）より低くしたのは、
 * 電子レンジ・掃除機・テレビ・椅子など3〜10万円のよくある買い替えも、毎月の日用品に入れると多く見えるため。これより小さい買い物は日用品のまま
 */
export const DURABLE_MIN = 30_000;
/** 家電・家具の買い替えとみなす項目（家具・家電の店。ドラッグストア・ホームセンターの日用品は入れない） */
const DURABLE_CATEGORIES: readonly (StatementCategory | null)[] = ["furniture"];

export type Flag =
  | "unknownMerchant"
  | "bucketUndecided"
  | "bucketNotAllowed"
  | "highAmount"
  | "annual"
  | "annualUnsure"
  | "cardPaymentExcluded"
  | "cardPaymentKept"
  | "duplicate"
  | "refund"
  | "refundUnmatched"
  | "revolving"
  | "familyCard"
  | "engineTax"
  | "durable"
  | "readUncertain"
  | "deposit"
  | "cardPaymentUnsure"
  | "cardPaymentOutside";

/** 迷う行の印（ヒアリングの画面で FP が決める） */
export const REVIEW_FLAGS: readonly Flag[] = ["readUncertain", "unknownMerchant", "bucketUndecided", "bucketNotAllowed", "highAmount", "annualUnsure", "cardPaymentKept", "cardPaymentUnsure", "revolving", "refundUnmatched"];

export const FLAG_LABELS: Record<Flag, string> = {
  unknownMerchant: "辞書で分からない店",
  bucketUndecided: "区分が決まらない（事業・会社の分か）",
  bucketNotAllowed: "持ち主の働き方では選べない区分",
  highAmount: "10万円以上（毎月の支出か一時的な支出か）",
  annual: "年1回の支払いの候補",
  annualUnsure: "1回だけの支払い（年1回かは明細の期間が短くて分からない）",
  cardPaymentExcluded: "カード会社への引き落とし（カードの明細の行で数えるので、引き落としは数えない）",
  cardPaymentKept: "カード会社への引き落とし（そのカードの明細が無いので、生活費の「その他」に入れています）",
  cardPaymentUnsure: "カード会社への引き落とし（カード会社を選んでいないカードの明細があるので数えていません。別のカードの引き落としなら、口座・カードの登録でカード会社を選んでください）",
  duplicate: "別の明細と同じ行（二重に数えない）",
  refund: "返品・取り消しと元の行の組（差し引き0）",
  refundUnmatched: "返品・取り消し（元の行が見つからない）",
  revolving: "リボ払い（払う月が決まらない）",
  familyCard: "家族カードの行",
  engineTax: "税・社会保険料（計算で出すので除外）",
  durable: "家電・家具の店の3万円以上の買い物（月平均から外し、家電・家具の買い替えの候補）",
  readUncertain: "読み取りが不確か（日付・金額・店を確認する）",
  deposit: "入金（給与・振込・返金など。生活費に数えない）",
  cardPaymentOutside: "カード会社への引き落とし（カードの明細の無い月の分。カードの支出はカードの明細の期間の月平均で数えるので、数えない）",
};

export interface AnnualInfo {
  readonly confidence: "high" | "medium" | "low";
  readonly everyYears: 1 | 2;
}

export interface ClassifiedRow {
  readonly importId: string;
  readonly row: StatementRow;
  readonly account: StatementAccount;
  /** 行の持ち主（行で選んだ人 → 明細の持ち主） */
  readonly owner: string | null;
  readonly styles: readonly WorkStyle[];
  readonly allowed: readonly Bucket[];
  readonly category: StatementCategory | null;
  readonly categorySource: "fp" | "office" | "sourceCategory" | "builtin" | "transferMark" | null;
  readonly bucket: Bucket;
  readonly bucketSource: "fp" | "rule" | "auto";
  readonly share?: string;
  /** 区分ごとの金額（事業の割合で分けたときは事業と家計の2つ） */
  readonly parts: Readonly<Partial<Record<Bucket, number>>>;
  /** 数えるか（二重・返品の組は数えない） */
  readonly counted: boolean;
  readonly flags: readonly Flag[];
  readonly annual?: AnnualInfo;
  /** 迷う行か（FP がまだ決めていない迷う印がある） */
  readonly review: boolean;
}

export interface ClassifyContext {
  readonly log: StatementLog;
  readonly household: HouseholdLike;
  /** 働き方を決める月（計算基準日の月） */
  readonly baseMonth: string;
  /** 覚えた辞書（事務所データ） */
  readonly office: readonly DictionaryEntry[];
}

const DAY = 86_400_000;
const dayOf = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY;

/**
 * 同じ口座の明細どうしの間の空きのうち、つなげる日数（3週間まで）。月ごとの明細を1つずつ取り込むと、明細と明細の間に使っていない数日が空く。
 * 空きを期間に入れないと、日数が短く出て月平均が多く出る。これより長い空き（1か月分の明細が抜けているなど）はつなげない（その間は数えない）
 */
export const ACCOUNT_GAP_DAYS = 21;

/** 期間を合わせた日数（重なりは1回だけ。gap 日までの空きはつなげて数える。summary の coveredDays と同じ数え方） */
export function countDays(periods: readonly { from: string; to: string }[], gap = 0): number {
  return mergePeriods(periods, gap).reduce((n, [a, b]) => n + b - a + 1, 0);
}

/** 期間を合わせる（重なりと gap 日までの空きをつなげる）。日の番号の組 */
function mergePeriods(periods: readonly { from: string; to: string }[], gap: number): [number, number][] {
  const iv = periods
    .filter((p) => p.from !== "" && p.to !== "" && p.from <= p.to)
    .map((p) => [dayOf(p.from), dayOf(p.to)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  let cur: [number, number] | null = null;
  for (const x of iv) {
    if (cur !== null && x[0] <= cur[1] + 1 + gap) cur[1] = Math.max(cur[1], x[1]);
    else {
      if (cur !== null) out.push(cur);
      cur = [x[0], x[1]];
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

/** 期間の間のつなげなかった空き（gap 日より長いもの。最初と最後の日） */
export function periodGaps(periods: readonly { from: string; to: string }[], gap: number): { from: string; to: string }[] {
  const iv = mergePeriods(periods, gap);
  const text = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
  return iv.slice(1).map(([a], k) => ({ from: text((iv[k] as [number, number])[1] + 1), to: text(a - 1) }));
}

/** 数える取り込み（FP が外したものは使わない） */
export function includedImports(log: StatementLog): StatementImport[] {
  return log.imports.filter((i) => i.include && log.accounts.some((a) => a.id === i.account));
}

function dedupKey(r: StatementRow): string {
  const plan = r.plan?.kind === "installment" ? `i${r.plan.count}` : (r.plan?.kind ?? "");
  const pay = r.fromPayment === true ? `|${r.payMonth ?? ""}|${r.plan?.kind === "installment" ? (r.plan.index ?? "") : ""}` : "";
  return `${r.date}|${r.key}|${r.amount}|${plan}${pay}`;
}

function ruleFor(rules: readonly HouseholdRule[], r: StatementRow, category: StatementCategory | null, owner: string | null, allowed: readonly Bucket[]): HouseholdRule | undefined {
  const fits = (x: HouseholdRule) => (x.owner === undefined || x.owner === owner) && allowed.includes(x.bucket);
  return rules.find((x) => "key" in x.match && x.match.key === r.key && fits(x)) ?? (category !== null ? rules.find((x) => "category" in x.match && x.match.category === category && fits(x)) : undefined);
}

/** 事業・会社の分かを聞くことの多い項目 */
const BUSINESS_PRONE: readonly (StatementCategory | null)[] = ["communication", "transport", "car", "social", "furniture", "recreation", "otherLiving", null];
/** 年1回の自動の検出から外す項目（ふだんの買い物） */
const NOT_ANNUAL: readonly (StatementCategory | null)[] = ["food", "dailyGoods", "utilities", "communication", "transport", "cash", "transfer", "income", "tax"];

/** 仕分ける */
export function classify(ctx: ClassifyContext): ClassifiedRow[] {
  const { log } = ctx;
  const office = officeIndex(ctx.office);
  const styles = memberStyles(ctx.household, ctx.baseMonth, log.styles);
  const imports = includedImports(log).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const accountOf = new Map(log.accounts.map((a) => [a.id, a]));
  const cardImports = imports.filter((i) => accountOf.get(i.account)?.kind === "card");

  // 1. 二重の行（同じ口座の別の取り込みに出た同じ行。同じ取り込みの中の同じ行は別の買い物として数える）
  const dup = new Set<StatementRow>();
  const seenMax = new Map<string, Map<string, number>>();
  for (const imp of imports) {
    const prev = seenMax.get(imp.account) ?? new Map<string, number>();
    const here = new Map<string, number>();
    for (const r of imp.rows) {
      const k = dedupKey(r);
      const n = (here.get(k) ?? 0) + 1;
      here.set(k, n);
      if (n <= (prev.get(k) ?? 0)) dup.add(r);
    }
    for (const [k, n] of here) prev.set(k, Math.max(prev.get(k) ?? 0, n));
    seenMax.set(imp.account, prev);
  }

  // 2. 項目
  interface Work {
    imp: StatementImport;
    acc: StatementAccount;
    r: StatementRow;
    owner: string | null;
    st: WorkStyle[];
    allowed: Bucket[];
    category: StatementCategory | null;
    source: ClassifiedRow["categorySource"];
    flags: Set<Flag>;
    counted: boolean;
    annual?: AnnualInfo;
    annualHint: boolean;
    issuer?: string;
    /** 家電・家具の買い替えの一部の返品のとき、その元の買い物（候補から差し引く） */
    durableOf?: Work;
  }
  const work: Work[] = [];
  for (const imp of imports) {
    const acc = accountOf.get(imp.account) as StatementAccount;
    for (const r of imp.rows) {
      const owner = r.owner ?? acc.owner;
      const st = owner !== null ? (styles.get(owner) ?? ["none"]) : ["none" as WorkStyle];
      let category: StatementCategory | null = null;
      let source: ClassifiedRow["categorySource"] = null;
      const flags = new Set<Flag>();
      let annualHint = false;
      let issuer: string | undefined;
      if (r.category !== undefined) {
        category = r.category;
        source = "fp";
      } else if (r.transfer === true) {
        category = "transfer";
        source = "transferMark";
      } else {
        const m = lookup(r.key, {
          office,
          ...(r.sourceCategory !== undefined ? { sourceCategory: r.sourceCategory } : {}),
          ...(r.sourceSubCategory !== undefined ? { sourceSubCategory: r.sourceSubCategory } : {}),
          bank: acc.kind === "bank",
        });
        if (m !== null) {
          category = m.category;
          source = m.source;
          if (m.flags.includes("cardPayment") && acc.kind === "bank" && r.amount > 0) {
            flags.add("cardPaymentExcluded");
            issuer = m.issuer;
          }
          if (m.flags.includes("engineTax")) flags.add("engineTax");
          if (m.flags.includes("annual")) annualHint = true;
        }
      }
      if (category === "tax") flags.add("engineTax");
      // 銀行・家計簿アプリの入金（負の行）で、項目が分からない・現金（ATM の預け入れ）・収入・振替のもの: 給与・振込・ATM の預け入れなどの入金。
      // 生活費から差し引かない（返品の扱いにすると、ほかの支出を消してしまう）。FP がその行の項目を決めたときはそれに従う
      if (acc.kind !== "card" && r.amount < 0 && r.category === undefined && (category === null || category === "cash" || category === "income" || category === "transfer")) flags.add("deposit");
      // 覚えた辞書・同梱の辞書の年1回の印がある店は、年1回の支払いの検出に任せる（FP が教えた年払いを買い替えにしない）
      if (DURABLE_CATEGORIES.includes(category) && r.amount >= DURABLE_MIN && !flags.has("cardPaymentExcluded") && !annualHint) flags.add("durable");
      if (r.cardUser === "family" && r.owner === undefined) flags.add("familyCard");
      if (r.plan?.kind === "revolving") flags.add("revolving");
      if (r.readUncertain === true) flags.add("readUncertain");
      const counted = !dup.has(r);
      if (!counted) flags.add("duplicate");
      work.push({ imp, acc, r, owner, st, allowed: bucketsOf(st), category, source, flags, counted, annualHint, ...(issuer !== undefined ? { issuer } : {}) });
    }
  }

  // 3. カード会社への引き落とし: そのカード会社のカード（会社を選んでいないカードも）の明細が1つでもあれば、引き落としは数えない
  //    （カードの支出は、カードの明細の期間の月平均で1年を代表する。明細の無い月の引き落としを足すと二重に数える。2026-12-05 の再点検）。
  //    その頃を覆う明細が無い引き落としには印を付けて知らせる。そのカード会社のカードの明細が1つも無ければ、数えて知らせる。
  //    どのカード会社か分かる引き落としは、同じカード会社のカード（issuer）の明細で覆う。カード会社を決めていないカードの明細は、どの引き落としも覆う
  for (const w of work) {
    if (!w.flags.has("cardPaymentExcluded")) continue;
    const d = dayOf(w.r.date);
    const fits = (i: StatementImport) => {
      const iss = accountOf.get(i.account)?.issuer;
      return w.issuer === undefined || iss === undefined || iss === w.issuer;
    };
    const covers = (i: StatementImport) => fits(i) && dayOf(i.period.to) >= d - 62 && dayOf(i.period.from) <= d;
    if (!cardImports.some(fits)) {
      w.flags.delete("cardPaymentExcluded");
      w.flags.add("cardPaymentKept");
      continue;
    }
    if (!cardImports.some(covers)) w.flags.add("cardPaymentOutside");
    if (w.issuer !== undefined && !cardImports.some((i) => accountOf.get(i.account)?.issuer === w.issuer)) {
      // どのカード会社か分かる引き落としを、カード会社を選んでいないカードの明細だけで外した: 別の会社のカードかもしれないので FP に聞く
      w.flags.add("cardPaymentUnsure");
    }
  }

  // 4. 返品・取り消し（同じ口座・同じ店・同じ額の正の行を、前の120日から探して組にする）
  const byAccount = new Map<string, Work[]>();
  for (const w of work) if (w.counted) byAccount.set(w.acc.id, [...(byAccount.get(w.acc.id) ?? []), w]);
  for (const list of byAccount.values()) {
    const used = new Set<Work>();
    for (const neg of list) {
      // 入金・収入・振替の行は返品として扱わない（家計簿アプリの給与の行など）
      if (neg.r.amount >= 0 || neg.acc.kind === "bank" || neg.flags.has("deposit") || neg.category === "income" || neg.category === "transfer") continue;
      const d = dayOf(neg.r.date);
      const orig = list
        .filter((p) => !used.has(p) && p.r.amount === -neg.r.amount && p.r.key === neg.r.key && dayOf(p.r.date) <= d && d - dayOf(p.r.date) <= REFUND_WINDOW_DAYS)
        .sort((a, b) => dayOf(b.r.date) - dayOf(a.r.date))[0];
      if (orig !== undefined) {
        used.add(orig);
        used.add(neg);
        orig.flags.add("refund");
        neg.flags.add("refund");
        orig.counted = false;
        neg.counted = false;
      } else {
        neg.flags.add("refundUnmatched");
        // 家電・家具の買い替えの一部の返品（同じ店の前の120日の、返品より大きい買い替えの行）: 買い替えの候補から差し引く。
        // 日用品の月平均から引くと、買い替えの候補は買った額のまま、日用品だけが少なく出る
        const buy = list
          .filter((p) => !used.has(p) && p.flags.has("durable") && p.r.amount > -neg.r.amount && p.r.key === neg.r.key && dayOf(p.r.date) <= d && d - dayOf(p.r.date) <= REFUND_WINDOW_DAYS)
          .sort((a, b) => dayOf(b.r.date) - dayOf(a.r.date))[0];
        if (buy !== undefined) {
          neg.flags.add("durable");
          neg.durableOf = buy;
        }
      }
    }
  }

  // 5. 年1回の支払い（店の鍵ごと。数える正の行だけ）
  // 期間は、その店の行が出てくる口座の期間（明細の期間を合わせた日数）の長いほう。短い期間の口座では年1回かを決めない
  const spanOf = new Map<string, number>();
  for (const a of log.accounts) spanOf.set(a.id, countDays(imports.filter((i) => i.account === a.id).map((i) => i.period), ACCOUNT_GAP_DAYS));
  const groups = new Map<string, Work[]>();
  for (const w of work) {
    // 家電・家具の買い替えは年1回の支払いにしない（数年おきの1つの候補にまとめる）
    if (!w.counted || w.r.amount <= 0 || w.flags.has("cardPaymentExcluded") || w.flags.has("cardPaymentKept") || w.flags.has("engineTax") || w.flags.has("durable")) continue;
    if (w.r.bucket !== undefined && w.r.bucket !== "oneOff" && w.r.bucket !== "household") continue;
    groups.set(w.r.key, [...(groups.get(w.r.key) ?? []), w]);
  }
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => dayOf(a.r.date) - dayOf(b.r.date));
    const gaps = sorted.slice(1).map((w, i) => dayOf(w.r.date) - dayOf((sorted[i] as Work).r.date));
    const amounts = sorted.map((w) => w.r.amount);
    const hint = sorted.some((w) => w.annualHint || w.r.bucket === "oneOff");
    const category = sorted[0]?.category ?? null;
    const span = Math.max(...sorted.map((w) => spanOf.get(w.acc.id) ?? 0));
    // 分割の買い物は、年1回の支払いではなく大きな買い物（高額の印で FP に見せる）
    if (!hint && sorted.some((w) => w.r.plan?.kind === "installment")) continue;
    const similar = Math.max(...amounts) <= Math.min(...amounts) * 1.2;
    let info: AnnualInfo | undefined;
    if (sorted.length >= 2 && gaps.every((g) => g >= 330 && g <= 400) && similar) info = { confidence: "high", everyYears: 1 };
    else if (sorted.length >= 2 && gaps.every((g) => g >= 700 && g <= 760) && similar) info = { confidence: "high", everyYears: 2 };
    else if (sorted.length === 1) {
      const a = amounts[0] as number;
      if (hint) info = { confidence: span >= YEAR_DAYS ? "medium" : "low", everyYears: /車検/u.test(sorted[0]?.r.merchant ?? "") ? 2 : 1 };
      else if (!NOT_ANNUAL.includes(category) && a >= ANNUAL_MIN && span >= YEAR_DAYS) info = { confidence: "medium", everyYears: 1 };
      else if (!NOT_ANNUAL.includes(category) && a >= HIGH_AMOUNT && span < YEAR_DAYS) info = { confidence: "low", everyYears: 1 };
    } else if (hint && gaps.every((g) => g >= 300)) info = { confidence: "medium", everyYears: 1 };
    if (info === undefined) continue;
    for (const w of sorted) {
      w.annual = info;
      w.flags.add(info.confidence === "low" ? "annualUnsure" : "annual");
    }
  }

  // 6. 区分と迷う印
  const decide = (w: Work): { bucket: Bucket; bucketSource: ClassifiedRow["bucketSource"]; share?: string } => {
    const r = w.r;
    const rule = ruleFor(ctx.log.rules, r, w.category, w.owner, w.allowed);
    if (r.bucket !== undefined && w.allowed.includes(r.bucket)) return { bucket: r.bucket, bucketSource: "fp", ...(r.bucket === "business" && r.share !== undefined ? { share: r.share } : {}) };
    if (r.bucket !== undefined) w.flags.add("bucketNotAllowed");
    if (rule !== undefined) return { bucket: rule.bucket, bucketSource: "rule", ...(rule.bucket === "business" && rule.share !== undefined ? { share: rule.share } : {}) };
    return { bucket: autoBucket(w.category, w.flags), bucketSource: "auto" };
  };
  // FP・世帯の決まりで一時的な支出でない区分にした買い物は、家電・家具の買い替えの候補にしない（日用品などとして数える）。
  // その一部の返品も、元の買い物に合わせる（買い物を日用品にしたなら、返品も日用品から差し引く）
  for (const w of work) if (w.durableOf === undefined && w.flags.has("durable") && decide(w).bucket !== "oneOff") w.flags.delete("durable");
  for (const w of work) if (w.durableOf !== undefined && !w.durableOf.flags.has("durable")) w.flags.delete("durable");
  return work.map((w): ClassifiedRow => {
    const r = w.r;
    const flags = w.flags;
    const { bucket, bucketSource, share } = decide(w);
    if (bucket !== "oneOff") flags.delete("durable");
    if (w.category === null && w.source === null && !flags.has("deposit")) flags.add("unknownMerchant");
    if (bucketSource === "auto" && (bucket === "household" || flags.has("durable")) && (w.st.includes("selfEmployed") || w.st.includes("executive")) && BUSINESS_PRONE.includes(w.category)) flags.add("bucketUndecided");
    if (r.amount >= HIGH_AMOUNT && bucket === "household" && !flags.has("annual") && !flags.has("annualUnsure") && !flags.has("cardPaymentKept")) {
      const g = w.category === null ? null : categoryInfo(w.category).group;
      if (g === null || g === "living" || g === "oneOff") flags.add("highAmount");
    }
    let parts: Partial<Record<Bucket, number>> = { [bucket]: r.amount };
    if (bucket === "business" && share !== undefined) {
      const s = splitByShare(r.amount, share);
      if (s !== null) parts = { business: s.business, household: s.household };
    }
    const decided = r.decidedAt !== undefined;
    const reviewFlags = [...flags].filter((f) => REVIEW_FLAGS.includes(f) && (f === "bucketNotAllowed" || !decided));
    const counted = w.counted;
    return {
      importId: w.imp.id,
      row: r,
      account: w.acc,
      owner: w.owner,
      styles: w.st,
      allowed: w.allowed,
      category: w.category,
      categorySource: w.source,
      bucket,
      bucketSource,
      ...(share !== undefined ? { share } : {}),
      parts,
      counted,
      flags: [...flags],
      ...(w.annual !== undefined ? { annual: w.annual } : {}),
      review: counted && reviewFlags.length > 0,
    };
  });
}

/** 自動の区分: 振替・収入・計算で出す税は除外、年会費・一時的な支出・年1回の候補・家電・家具の買い替えは一時的、ほかは家計 */
function autoBucket(category: StatementCategory | null, flags: Set<Flag>): Bucket {
  if (flags.has("cardPaymentKept")) return "household";
  if (flags.has("cardPaymentExcluded") || flags.has("engineTax") || flags.has("deposit")) return "excluded";
  if (category === "transfer" || category === "income") return "excluded";
  if (category === "cardFee" || category === "lumpSum" || flags.has("annual") || flags.has("durable")) return "oneOff";
  return "household";
}
