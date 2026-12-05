// 計算の要求と正の計算の結果（ProposalBundle）から、帳票の入力（ProposalInput。0009 の9）を組み立てる。
// - 金額は計算エンジンの出力（表のマス・要約・必要保障額）をそのまま写すか、年ごと・行ごとに足したもの（円の整数のまま）。
//   2つの計算の差（提案−現状など）もここで取る。帳票（Typst）の側では計算しない。
// - 世帯の内部 ID（構成員・物の ID）、氏名・宛名、FP のメモ、カスタム計算の印は写さない（0009 の9・0016 の2）。
// - 構成員の呼び方と表の行の決め方は、アプリの提示の値（app/src/workspace/roles.ts・present.ts）と同じにしている。
import { childScholarshipNotes } from "./childScholarships.ts";
import { rowName, sameRowName, type OfficeRowNames } from "./rowNames.ts";
import type { EngineOutput, EngineRequest, ProposalBundle, RealEstateAnalysisAmounts, RealEstateAnalysisYear, RealEstateDetail, Run, TableCell } from "./bundle.ts";
import { saleCompareOf, type SaleResult } from "./rentalSale.ts";
import { surrenderCautionNotes } from "./variableSurrender.ts";
import { depreciationEndText, pctText, timesText } from "./rentalText.ts";
import { selectChapters } from "./chapters.ts";
import { bsHouseholdOf, bsSeries, BS_GROUP_LABEL, groupTotal, OTHER_ASSET_LINES, otherAssetLine, type BsGroup, type BsHousehold } from "./bsGroups.ts";
import { DEFAULT_MONEY_THREE, moneyThreeModel, type MoneyThreeModel } from "./moneyThree.ts";
import { carPurchaseMonths } from "../../engine/src/sdk/cars.ts";
import { investmentReturnUsed } from "../../engine/src/sdk/returnUse.ts";
import { dreamIncluded, dreamList, dreamPaid, dreamSummary } from "./dreams.ts";
import { addMonths, monthOfTimepoint, parseYm, ym, yearOfTimepoint } from "./timepoint.ts";
import {
  type Comparison,
  DEFAULT_LAYOUT,
  PROPOSAL_INPUT_FORMAT,
  PROPOSAL_INPUT_VERSION,
  type CfRow,
  type BalanceFigure,
  type BalanceSheetView,
  type ColoredAmount,
  type InvestmentView,
  type MarketDropView,
  type CfTable,
  type DreamsView,
  type NamedAmount,
  type Outcome,
  type ProposalInput,
  type ProtectionView,
  type RealEstateByPlan,
  type RealEstateProperty,
  type RentalMetrics,
  type RentalPropertyView,
  type RentalView,
  type RentalYearRow,
  type ReviewMetric,
  type ReviewView,
  type ScenarioView,
  type YearPoint,
  type YearTable,
  type Yen,
} from "./input.ts";

type Household = EngineRequest["input"]["household"];
type Member = Household["members"][number];
type Timepoint = NonNullable<Member["joins"]>;

const under = (row: string, prefix: string): boolean => row === prefix || row.startsWith(prefix + ".");

// ---- 時点と年齢 ----

export { parseYm };

/** その年齢に達する月（1日生まれは前の月） */
function ageReachedMonth(member: Member, age: number): string {
  const { y, m } = parseYm(member.birth.birthYearMonth);
  return addMonths(ym(y + age, m), member.birth.bornOnFirst ? -1 : 0);
}

/** その月の時点の満年齢 */
function ageAt(member: Member, month: string): number {
  let age = parseYm(month).y - parseYm(member.birth.birthYearMonth).y;
  if (ageReachedMonth(member, age) > month) age--;
  else if (ageReachedMonth(member, age + 1) <= month) age++;
  return age;
}

/** 各年12月末時点の年齢 */
const ageInYear = (m: Member, year: number): number => year - parseYm(m.birth.birthYearMonth).y;

/** 世帯を抜ける年（子の独立など）・加わる年（結婚の予定の配偶者など）。年齢・出来事の時点も解く（アプリの roles.ts と同じ。0168） */
const leaveYear = (h: Household, m: Member): number | null => yearOfTimepoint(h, m.leaves);
const joinYear = (h: Household, m: Member): number | null => yearOfTimepoint(h, m.joins);

const monthLabel = (s: string): string => {
  const { y, m } = parseYm(s);
  return `${y}年${m}月`;
};

/** 表に出す年: 計算基準月が年の途中なら翌年から、表の最後の年まで */
export function displayYears(req: EngineRequest): number[] {
  const { y, m } = parseYm(req.input.baseMonth);
  const out: number[] = [];
  for (let year = m > 1 ? y + 1 : y; year <= req.input.endYear; year++) out.push(year);
  return out;
}

// ---- 構成員の呼び方（顧客の名前は持たない・出さない。0012）----

export interface Role<M = Member> {
  key: string;
  label: string;
  member: M;
}

/** 呼び方を決めるのに使う構成員の欄（アプリの画面の型でも渡せるように、要るところだけ） */
export interface RoleMember {
  kind: string;
  sex: string;
  birth: { birthYearMonth: string };
  /** 世帯の外の家族の印（子なら「離れて暮らす子」と呼ぶ） */
  outside?: unknown;
}


export function roles<M extends RoleMember = Member>(req: { input: { household: { members: readonly M[] } } }): Role<M>[] {
  const ms = req.input.household.members;
  const self = ms.find((m) => m.kind === "self");
  const spouse = ms.find((m) => m.kind === "spouse");
  const out: Role<M>[] = [];
  if (self !== undefined) out.push({ key: "self", label: "ご本人", member: self });
  if (spouse !== undefined) out.push({ key: "spouse", label: "配偶者", member: spouse });
  const children = ms.filter((m) => m.kind === "child").sort((a, b) => (a.birth.birthYearMonth < b.birth.birthYearMonth ? -1 : 1));
  // 子は性別によらず生まれた順に呼ぶ（予定の子も同じ。性別は計算に使わないので聞かない。0046 の追記 2026-10-27）。
  // 番号は世帯の中の子（一緒に暮らす子）だけで「第1子」「第2子」…。世帯の外の子は「離れて暮らす子」（2人以上なら生まれた順に「離れて暮らす子1」…）。
  // 鍵（child1 …）は世帯の外の子も含めた生まれた順のまま（0046 の追記 2026-10-28）
  const apart = children.filter((m) => m.outside !== undefined);
  let inside = 0;
  children.forEach((m, i) => {
    const label = m.outside !== undefined ? (apart.length > 1 ? `離れて暮らす子${apart.indexOf(m) + 1}` : "離れて暮らす子") : `第${++inside}子`;
    out.push({ key: `child${i + 1}`, label, member: m });
  });
  ms.filter((m) => m.kind !== "self" && m.kind !== "spouse" && m.kind !== "child").forEach((m, i) => out.push({ key: `other${i + 1}`, label: "ご家族", member: m }));
  return out;
}

/**
 * その年に世帯にいるか（年齢を出すか）: 生まれていて、加わる年より前でなく、抜ける年より後でない（アプリの roles.ts の presentInYear と同じ。
 * 加わる年・抜ける年は、月が年の途中でもその年を含める）。構成員の時点は提案の世帯で解く
 */
function presentIn(ctx: { bundle: ProposalBundle }, r: Role, y: number): boolean {
  const h = ctx.bundle.proposal.request.input.household;
  const join = joinYear(h, r.member);
  const leave = leaveYear(h, r.member);
  return ageInYear(r.member, y) >= 0 && (join === null || y >= join) && (leave === null || y <= leave);
}

// ---- 表のマスの集計 ----

export function sumByYear(table: readonly TableCell[], pred: (c: TableCell) => boolean): Map<number, number> {
  const out = new Map<number, number>();
  for (const c of table) if (pred(c)) out.set(c.year, (out.get(c.year) ?? 0) + c.amount);
  return out;
}

const financialOf = (r: EngineOutput) => sumByYear(r.table, (c) => c.row === "cf.balance.financial");

const seriesOf = (m: Map<number, number>, years: readonly number[]): Yen[] => years.map((y) => m.get(y) ?? 0);

const total = (m: Map<number, number>, years: readonly number[]): Yen => years.reduce((s, y) => s + (m.get(y) ?? 0), 0);

/**
 * 資産が尽きる年: 使えるお金で払えなくなる年（計算エンジンの資金不足の行 cf.balance.shortfall がはじめて出る年。引き出せない器だけが
 * 残る年も尽きたとみる）か、金融資産がマイナスの年。アプリの workspace/present.ts の depletionYear と同じ（0179）
 */
function depletionYear(r: EngineOutput, years: readonly number[]): number | null {
  const fin = financialOf(r);
  const short = sumByYear(r.table, (c) => c.row === "cf.balance.shortfall");
  for (const y of years) if ((fin.get(y) ?? 0) < 0 || (short.get(y) ?? 0) > 0) return y;
  return null;
}

// ---- 書式（計算ではない）----

function group(n: number): string {
  return String(Math.abs(Math.trunc(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const yenText = (n: number): string => `${n < 0 ? "▲" : ""}${group(n)}円`;

/** 小数の文字列の率を百分率の文字列にする（"0.0065" → "0.65%"）。数としては計算しない */
export function percent(rate: string): string {
  const neg = rate.startsWith("-");
  const body = neg ? rate.slice(1) : rate;
  const [i = "0", f = ""] = body.split(".");
  const frac = f.padEnd(2, "0");
  const intPart = String(Number(i + frac.slice(0, 2)));
  const rest = frac.slice(2).replace(/0+$/, "");
  return `${neg ? "−" : ""}${intPart}${rest !== "" ? "." + rest : ""}%`;
}

// ---- 表の行の決め方（アプリの rowDefs と同じ）----

interface RowDef {
  key: string;
  label: string;
  group: "income" | "expense" | "net" | "assets";
  kind: "value" | "total";
  match: (c: TableCell) => boolean;
}

/** 車（何台でも）の支出のマス: 買い替え・維持費（車検・税・保険・駐車場・燃料）・ローンの返済。車の物の ID で見分ける */
export function carExpense(req: EngineRequest): (c: TableCell) => boolean {
  const ids = new Set((req.input.household.cars ?? []).map((c) => c.id));
  return (c) => ids.size > 0 && c.object !== undefined && ids.has(c.object) && under(c.row, "cf.expense");
}

function rowDefs(req: EngineRequest, names?: OfficeRowNames): RowDef[] {
  const rs = roles(req).filter((r) => r.key === "self" || r.key === "spouse");
  const defs: RowDef[] = [];
  const byMember = (prefix: string, role: Role) => (c: TableCell) => under(c.row, prefix) && c.member === role.member.id;
  // 車があるときだけ「車」の行を出し、車の支出はほかの行（基本生活費・保険料・一時的な支出・その他）から外す（台数が増えても1行）
  const hasCar = (req.input.household.cars ?? []).length > 0;
  const car = carExpense(req);
  const notCar = (p: (c: TableCell) => boolean) => (c: TableCell) => p(c) && !car(c);
  // 住まい以外の不動産の家賃収入・経費があるときだけ、その行を出す（ほかの行から外す。アプリと同じ）
  const props = (req.input.household.accounts ?? []).filter((a) => a.kind === "realEstate" && a.property !== undefined);
  const hasRent = props.some((a) => a.property?.rental !== undefined);
  const hasReExp = props.some((a) => a.property?.rental !== undefined || a.property?.expenses !== undefined || (a.property?.repairs ?? []).length > 0);
  const isRent = (c: TableCell) => hasRent && c.row === "cf.income.other.rental";
  const isReExp = (c: TableCell) => hasReExp && c.row === "cf.expense.other.realEstate";
  // 住まい以外の不動産を売った手取りは「不動産の売却」の行にする（売る予定を入れた物件があるときだけ。住まいの売却は「その他の収入」のまま。アプリと同じ。0128）
  const propIds = new Set(props.map((a) => a.id));
  const hasReSale = props.some((a) => a.property?.sale !== undefined);
  const isReSale = (c: TableCell) => hasReSale && c.row === "cf.income.lumpSum.realEstateSale" && c.object !== undefined && propIds.has(c.object);
  // 住まい以外の不動産のローン（負債の property）の返済と残高は、住まいのローン・その他の支出と分けた行にする（アプリと同じ。0127）
  const reLoanIds = new Set((req.input.household.debts ?? []).filter((d) => d.property !== undefined).map((d) => d.id));
  const reLoan = (c: TableCell) => reLoanIds.size > 0 && c.object !== undefined && reLoanIds.has(c.object);
  const isReLoanPay = (c: TableCell) => reLoan(c) && under(c.row, "cf.expense");
  const hasReLoan = reLoanIds.size > 0;
  // 収益不動産の建てる・買う予定の自己資金は「不動産の取得」の行にする（予定のある物件があるときだけ。一時的支出から外す。アプリと同じ。0232）
  const hasRePlan = props.some((a) => a.property?.planned !== undefined);
  const isRePurchase = (c: TableCell) => hasRePlan && c.row === "cf.expense.lumpSum.realEstatePurchase";
  for (const r of rs) defs.push({ key: `salary:${r.key}`, label: rowName(names, "salary", { person: r.label }), group: "income", kind: "value", match: byMember("cf.income.salary", r) });
  // 事業所得（自営業・フリーランス）は人ごとに給与と並べる。値の無い世帯・人は行を出さない（アプリと同じ）
  for (const r of rs) defs.push({ key: `business:${r.key}`, label: rowName(names, "business", { person: r.label }), group: "income", kind: "value", match: byMember("cf.income.business", r) });
  for (const r of rs) defs.push({ key: `pension:${r.key}`, label: rowName(names, "pension", { person: r.label }), group: "income", kind: "value", match: byMember("cf.income.pension", r) });
  const ids = new Set(rs.map((r) => r.member.id));
  const known = (c: TableCell, p: string) => under(c.row, p) && c.member !== undefined && ids.has(c.member);
  const known5 = ["cf.expense.living", "cf.expense.housing", "cf.expense.education", "cf.expense.insurance", "cf.expense.lumpSum", "cf.expense.advisoryFee"];
  defs.push(
    // 年金で受け取る企業年金・iDeCo・小規模企業共済の分割・個人年金保険など（cf.income.corporatePension の全部。一時金は「退職金」か「その他の収入」）
    { key: "corporatePension", label: "企業年金・個人年金", group: "income", kind: "value", match: (c) => under(c.row, "cf.income.corporatePension") },
    { key: "retirement", label: "退職金", group: "income", kind: "value", match: (c) => under(c.row, "cf.income.lumpSum.retirement") },
    { key: "benefit", label: "給付・手当", group: "income", kind: "value", match: (c) => under(c.row, "cf.income.benefit") },
    ...(hasRent ? [{ key: "rent", label: "家賃収入", group: "income" as const, kind: "value" as const, match: isRent }] : []),
    ...(hasReSale ? [{ key: "realEstateSale", label: "不動産の売却", group: "income" as const, kind: "value" as const, match: isReSale }] : []),
    {
      key: "incomeOther",
      label: "その他の収入",
      group: "income",
      kind: "value",
      match: (c) => under(c.row, "cf.income") && !known(c, "cf.income.salary") && !known(c, "cf.income.business") && !known(c, "cf.income.pension") && !under(c.row, "cf.income.corporatePension") && !under(c.row, "cf.income.lumpSum.retirement") && !under(c.row, "cf.income.benefit") && !isRent(c) && !isReSale(c),
    },
    { key: "incomeTotal", label: "収入合計", group: "income", kind: "total", match: (c) => under(c.row, "cf.income") },
    { key: "living", label: "基本生活費", group: "expense", kind: "value", match: notCar((c) => under(c.row, "cf.expense.living") && c.row !== "cf.expense.living.surplus") },
    // 黒字のうち貯まらない分（0031。値のある年だけ）
    { key: "surplusSpend", label: "ゆとりの支出", group: "expense", kind: "value", match: (c) => c.row === "cf.expense.living.surplus" },
    { key: "housing", label: "住居費（ローン・税・修繕）", group: "expense", kind: "value", match: (c) => under(c.row, "cf.expense.housing") && !isReLoanPay(c) },
    { key: "education", label: "教育費", group: "expense", kind: "value", match: (c) => under(c.row, "cf.expense.education") },
    { key: "insurance", label: "保険料", group: "expense", kind: "value", match: notCar((c) => under(c.row, "cf.expense.insurance")) },
    { key: "lumpSum", label: "一時的支出（旅行など）", group: "expense", kind: "value", match: notCar((c) => under(c.row, "cf.expense.lumpSum") && !isRePurchase(c)) },
    ...(hasCar ? [{ key: "car", label: "車の費用", group: "expense" as const, kind: "value" as const, match: car }] : []),
    ...(hasReExp ? [{ key: "realEstateExpense", label: "不動産の経費", group: "expense" as const, kind: "value" as const, match: isReExp }] : []),
    ...(hasReLoan ? [{ key: "realEstateLoan", label: "不動産のローンの返済", group: "expense" as const, kind: "value" as const, match: isReLoanPay }] : []),
    ...(hasRePlan ? [{ key: "realEstatePurchase", label: "不動産の取得", group: "expense" as const, kind: "value" as const, match: isRePurchase }] : []),
    { key: "advisoryFee", label: "FP顧問料", group: "expense", kind: "value", match: (c) => under(c.row, "cf.expense.advisoryFee") },
    { key: "expenseOther", label: "その他の支出", group: "expense", kind: "value", match: notCar((c) => under(c.row, "cf.expense") && !known5.some((p) => under(c.row, p)) && !isReExp(c) && !isReLoanPay(c)) },
    { key: "taxSi", label: "税・社会保険料", group: "expense", kind: "value", match: (c) => under(c.row, "cf.taxSi") },
    { key: "expenseTotal", label: "支出合計", group: "expense", kind: "total", match: (c) => under(c.row, "cf.expense") || under(c.row, "cf.taxSi") },
    { key: "net", label: "年間収支", group: "net", kind: "total", match: (c) => c.row === "cf.net" },
    { key: "nisaIn", label: "NISAへの積立", group: "assets", kind: "value", match: (c) => under(c.row, "cf.transfer.nisa") },
    { key: "financial", label: "金融資産残高", group: "assets", kind: "total", match: (c) => c.row === "cf.balance.financial" },
    { key: "debt", label: "住宅ローン残高", group: "assets", kind: "value", match: (c) => under(c.row, "cf.balance.debt") && !reLoan(c) },
    ...(hasReLoan ? [{ key: "realEstateDebt", label: "不動産のローン残高", group: "assets" as const, kind: "value" as const, match: (c: TableCell) => under(c.row, "cf.balance.debt") && reLoan(c) }] : []),
  );
  // 事務所の名前（カスタム層の名前の差し替え。人ごとの行は上で当てた）
  return defs.map((d) => (d.key.includes(":") ? d : { ...d, label: rowName(names, d.key) }));
}

const GROUP_LABEL: Record<RowDef["group"], string> = { income: "収入", expense: "支出", net: "", assets: "貯蓄・資産" };

function cashflowTable(run: Run, years: readonly number[], title: string, names?: OfficeRowNames): CfTable {
  const rows: CfRow[] = [];
  let lastGroup: RowDef["group"] | null = null;
  for (const d of rowDefs(run.request, names)) {
    const sums = sumByYear(run.result.table, d.match);
    const cells = years.map((y) => sums.get(y) ?? null);
    if (d.kind === "value" && cells.every((c) => (c ?? 0) === 0)) continue;
    if (d.group !== lastGroup && GROUP_LABEL[d.group] !== "") rows.push({ kind: "group", key: `group:${d.group}`, label: GROUP_LABEL[d.group], cells: [] });
    lastGroup = d.group;
    rows.push({ kind: d.kind, key: d.key, label: d.label, cells });
  }
  return { title, rows };
}

// ---- ラベルの表 ----

const ACCOUNT_LABEL: Record<string, string> = {
  deposit: "預金",
  taxable: "課税口座（株式・投資信託）",
  nisa: "NISA",
  juniorNisa: "ジュニアNISA",
  childNisa: "こどもNISA",
  legacyNisa: "旧NISA",
  ideco: "iDeCo",
  corporateDc: "企業型DC",
  zaikei: "財形貯蓄",
  esop: "持株会",
  fxDeposit: "外貨預金",
  cryptoAsset: "暗号資産",
  insurance: "保険（積立部分）",
  realEstate: "不動産",
  smallBusinessMutualAid: "小規模企業共済",
  otherAsset: "その他の資産",
  car: "車",
};

const PACK_LABEL: Record<string, string> = {
  "regulation.tax": "所得税・住民税",
  "regulation.socialInsurance": "社会保険",
  "regulation.pension": "公的年金",
  "regulation.nisaIdeco": "NISA・iDeCo",
  "regulation.housing": "住宅",
  "regulation.educationSupport": "教育の支援制度",
  "regulation.retirement": "退職給付",
  "master.lifeTable": "生命表（平均余命）",
  "master.education.statistics": "教育費の統計",
  "master.education.tuition": "学校別の学費",
  "master.care.statistics": "介護の統計",
  "master.wageStats": "賃金・事業所得の統計",
  "master.retirementBenefit": "退職給付の統計",
  "master.living.statistics": "生活費の統計",
  "master.housing.statistics": "住まい・ローンの統計",
  "master.loanRates": "ローンの金利の目安",
};

const INSURANCE_LABEL: Record<string, string> = {
  "insurance.wholeLife": "終身保険",
  "insurance.term": "定期保険",
  "insurance.incomeProtection": "収入保障保険",
  "insurance.incapacity": "就業不能保険",
  "insurance.medical": "医療保険",
  "insurance.cancer": "がん保険",
  "insurance.endowment": "養老保険",
  "insurance.education": "学資保険",
  "insurance.privateAnnuity": "個人年金保険",
  "insurance.nonLife": "損害保険（火災・地震など）",
};

/** 計算の型と名前が違う種類の細目（三大疾病保険は医療保険の型、低解約返戻金型・アカウント型は終身保険の型で計算する。0055 の追記 2026-11-02・11-03） */
const SUBTYPE_LABEL: Record<string, string> = { threeMajor: "三大疾病保険", lowSurrender: "低解約返戻金型終身保険", account: "アカウント型保険" };

const BENEFIT_LABEL: Record<string, string> = {
  death: "死亡保険金",
  incomeProtection: "収入保障（月額）",
  incapacity: "就業不能給付（月額）",
  highDisability: "高度障害保険金",
  maturity: "満期保険金",
  annuity: "年金",
  survival: "生存給付金",
  hospitalDaily: "入院給付（日額）",
  surgery: "手術給付",
  cancerLump: "がん診断一時金",
  threeMajorLump: "三大疾病一時金",
  other: "その他の給付",
};

const STAGE_AGE: Record<string, number> = { elementary: 6, juniorHigh: 12, highSchool: 15, university: 18 };
const STAGE_NAME: Record<string, string> = { elementary: "小学校", juniorHigh: "中学校", highSchool: "高校", university: "大学" };
const SECTOR: Record<string, string> = { public: "公立", private: "私立", national: "国立" };
const FIELD: Record<string, string> = { humanities: "文系", science: "理系", medical: "医歯系" };
const LIVING: Record<string, string> = { away: "自宅外", home: "自宅" };

/** 遺族の生活費の割合の既定（エンジンの expense.living・protection.need の既定と同じ。省略したときの値） */
const SURVIVOR_DEFAULT = { beforeIndependence: "0.7", afterIndependence: "0.5", noChildren: "0.7" };

function schoolEntryYear(m: Member, stage: string): number | null {
  const age = STAGE_AGE[stage];
  if (age === undefined) return null;
  const { y, m: mo } = parseYm(m.birth.birthYearMonth);
  const early = mo < 4 || (mo === 4 && m.birth.bornOnFirst);
  return y + age + (early ? 0 : 1);
}

// ---- 部分ごとの組み立て ----

interface Ctx {
  bundle: ProposalBundle;
  years: number[];
  rs: Role[];
  self: Role | undefined;
  target: YearPoint;
  baseYear: number;
}

function pointLabel(ctx: Ctx, year: number): string {
  return ctx.self !== undefined ? `${ctx.self.label}${ageInYear(ctx.self.member, year)}歳（${year}年）` : `${year}年`;
}

function outcome(ctx: Ctx, run: Run): Outcome {
  const dep = depletionYear(run.result, ctx.years);
  const t = run.result.summary.totals;
  return {
    financialAtTarget: financialOf(run.result).get(ctx.target.year) ?? 0,
    depletion: dep === null ? null : { year: dep, label: pointLabel(ctx, dep) },
    totals: { income: t.income, taxSi: t.taxSi, expense: t.expense, net: t.net },
  };
}

/** 退職の月（働き方の期間の最後の終わりの翌月。終わりの無い期間があれば null）。終わりは年齢・出来事の時点も解く（0168） */
function retirementMonth(req: EngineRequest, member: Member): string | null {
  const h = req.input.household;
  const ends = h.employmentPeriods
    .filter((e) => e.member === member.id)
    .map((e) => monthOfTimepoint(h, e.to))
    .filter((x): x is string => x !== null)
    .sort();
  const open = req.input.household.employmentPeriods.some((e) => e.member === member.id && e.to === null);
  const last = ends.at(-1);
  return open || last === undefined ? null : addMonths(last, 1);
}

/**
 * 公的年金の受け取りを始める月（基礎年金。指定が無ければ65歳に達した月の翌月）。年金の記録があれば記録の claim、記録が無い人
 * （働き方の期間からの推計）は構成員の pensionClaim（計算エンジンの sdk/pension.ts の claimInput・アプリの打ち手と同じ。0078）。
 * 時点は年齢・出来事の形も解く（0168）
 */
function pensionStartMonth(req: EngineRequest, member: Member): string {
  const h = req.input.household;
  const rec = (h.pensionRecords ?? []).find((r) => r.member === member.id);
  const claim = rec !== undefined ? rec.claim : member.pensionClaim;
  return monthOfTimepoint(h, claim?.basic) ?? addMonths(ageReachedMonth(member, 65), 1);
}

/**
 * 年金の章の「受け取りの開始」の年: 受け取り開始の月の年から後で、老齢年金のある最初の年（受け取り開始が表より前なら、表の中の最初の年）。
 * 特別支給の老齢厚生年金（65歳より前の分）で開始の年を決めない。年金の無い人は null
 */
function pensionStartYear(req: EngineRequest, member: Member, m: Map<number, number>, years: readonly number[]): number | null {
  const from = parseYm(pensionStartMonth(req, member)).y;
  return years.find((y) => y >= from && (m.get(y) ?? 0) > 0) ?? null;
}

/** 年金の年額: 受け取りの開始の翌年（1年を通して受け取る年）の額。翌年が表に無ければ開始の年の額 */
const pensionAnnual = (m: Map<number, number>, start: number | null): number | null => (start === null ? null : (m.get(start + 1) ?? m.get(start) ?? null));

/**
 * 車の買い替え（購入）の年: 計算エンジンの車の部品と同じ決め方（SDK の carPurchaseMonths。最初の年月から周期ごと、手放す月より前と表の最後まで、
 * 買い替えの決まり。0101）。車が2台以上なら「車1」「車2」と分ける。リース・長期レンタルの車は購入が無い
 */
function carPurchases(req: EngineRequest): { year: number; text: string }[] {
  const h = req.input.household;
  const cars = h.cars ?? [];
  const base = req.input.baseMonth;
  const end = `${req.input.endYear}-12`;
  const out: { year: number; text: string }[] = [];
  const idx = (ym: string) => { const p = parseYm(ym); return p.y * 12 + p.m - 1; };
  cars.forEach((c, i) => {
    const p = c.purchase;
    if (p === undefined) return;
    const first = monthOfTimepoint(h, p.first);
    if (first === null || p.everyYears < 1) return;
    const until = c.until === undefined || c.until === null ? null : monthOfTimepoint(h, c.until);
    const r = p.replace;
    const lastAt = r?.kind === "until" ? monthOfTimepoint(h, r.until) : null;
    const replace = r === undefined || r.kind === "repeat" || (r.kind === "until" && lastAt === null) ? "repeat" : r.kind === "none" ? "none" : { lastAt: idx(lastAt as string) };
    const name = cars.length > 1 ? `車${i + 1}` : "車";
    const months = carPurchaseMonths({ first: idx(first), everyYears: p.everyYears, owned: p.owned === true, release: until === null ? null : idx(until), end: idx(end), replace });
    months.forEach((m, k) => {
      if (m < idx(base)) return;
      out.push({ year: Math.floor(m / 12), text: k === 0 && p.owned !== true ? `${name}を購入` : `${name}の買い替え` });
    });
  });
  return out;
}

/** 額の文字（「120万円」「3.5万円」）。0円は null（額の無い行は名前だけ） */
const manText = (v: number): string | null => (v > 0 ? `${(Math.round(v / 1000) / 10).toLocaleString("ja-JP")}万円` : null);

type RowLike = { from: Timepoint; to?: Timepoint | null; monthly?: boolean; everyYears: number; amount: { value?: number | null } };

/** 1回の行か（何年ごとが1で、終わりが始まりと同じ月） */
const onceRow = (h: Household, r: RowLike): boolean => r.monthly !== true && r.everyYears === 1 && r.to != null && monthOfTimepoint(h, r.to) !== null && monthOfTimepoint(h, r.to) === monthOfTimepoint(h, r.from);

/**
 * お金の行の額と時期の言い方（1回は額だけ、くり返しは「毎年30万円」「3年ごとに40万円」「毎月3万円」）。額 v は、キャッシュフロー表と同じ
 * エンジンの額（その年の額。物価の上昇などで伸ばした額。毎月の行は1か月の額）。0円は null
 */
function rowAmountText(h: Household, r: RowLike, v0: number): string | null {
  const v = manText(v0);
  if (v === null) return null;
  if (r.monthly === true) return `毎月${v}`;
  return onceRow(h, r) ? v : r.everyYears === 1 ? `毎年${v}` : `${r.everyYears}年ごとに${v}`;
}

/**
 * 行（出るお金・入るお金の行の ID）の、年 year のキャッシュフロー表の額（提案の計算のマス。物価の上昇などで伸ばした額）。毎月の行は
 * その年に払う月の数で割った1か月の額。計算に出ない行（世帯の外の家族が払うなど）は0
 */
function cfRowAmount(run: Run, r: RowLike & { id: string }, year: number, prefix: "cf.expense" | "cf.income"): number {
  const h = run.request.input.household;
  let sum = 0;
  for (const c of run.result.table) if (c.object === r.id && c.year === year && under(c.row, prefix)) sum += c.amount;
  if (r.monthly !== true || sum <= 0) return sum;
  const base = run.request.input.baseMonth;
  const from = monthOfTimepoint(h, r.from);
  const to = r.to == null ? null : monthOfTimepoint(h, r.to);
  const start = [from ?? base, base, `${year}-01`].sort().at(-1) as string;
  const end = [to ?? `${year}-12`, `${year}-12`].sort()[0] as string;
  const months = (parseYm(end).y - parseYm(start).y) * 12 + parseYm(end).m - parseYm(start).m + 1;
  return months > 0 ? Math.round(sum / months) : sum;
}

/** ライフイベントの入力項目の出るお金の種類（種類の無い古い行も。子の年齢で始まる種類の無い行は子ども・教育の物）と入るお金の種類 */
const EVENT_OUT_KINDS: ReadonlySet<string | undefined> = new Set([undefined, "general", "other", "dream"]);
const EVENT_IN_KINDS: ReadonlySet<string> = new Set(["celebration", "saleGoods", "temporary", "other"]);

/**
 * 提案書の「ライフイベント」の表に載せる、ライフイベントの入力項目の行（0068 の追記 2026-10-31）: 出るお金・入るお金の行（くり返す行は最初の年。
 * アプリの「この世帯の予定」と同じ）と、子への援助（結婚資金）。名前と額（額が0円の行は名前だけ）。
 * 額はキャッシュフロー表と同じその年の額（物価の上昇などで伸ばした額。今の値段ではない。0068 の追記 2026-11-01）。子への援助は入れた額のまま
 * （エンジンも伸ばさない）
 */
function lifeEventItems(ctx: Ctx, run: Run = ctx.bundle.proposal): { year: number; text: string }[] {
  const req = run.request;
  const h = req.input.household;
  const base = req.input.baseMonth;
  const out: { year: number; text: string }[] = [];
  const firstYear = (r: { from: Timepoint; to?: Timepoint | null; monthly?: boolean; everyYears: number }): number | null => {
    const from = monthOfTimepoint(h, r.from);
    if (from === null) return null;
    if (from >= base) return parseYm(from).y;
    // もう始まっているくり返す行は、計算の基準の月より後の最初の支払いの年（毎月は今年）
    if (r.monthly === true) return parseYm(base).y;
    const to = r.to == null ? null : monthOfTimepoint(h, r.to);
    let m = from;
    while (m < base) m = addMonths(m, 12 * Math.max(1, r.everyYears));
    return to !== null && m > to ? null : parseYm(m).y;
  };
  const isChild = (id: string | undefined) => id !== undefined && h.members.some((m) => m.id === id && m.kind === "child");
  for (const p of h.periodicExpenses ?? []) {
    if (!EVENT_OUT_KINDS.has(p.kind) || (p.kind === undefined && isChild((p.from as { memberAge?: { member: string } }).memberAge?.member))) continue;
    // 夢プランの夢は★を付ける。計算に入れない夢は、前提の出来事でないので載せない（ご家族の夢の章には載る。0103）
    if (p.kind === "dream" && !dreamIncluded(p)) continue;
    const y = firstYear(p);
    if (y === null) continue;
    const amt = rowAmountText(h, p, cfRowAmount(run, p, y, "cf.expense"));
    const named = p.label !== undefined && p.label !== "" ? p.label : p.kind === "dream" ? "夢" : onceRow(h, p) ? "一時的支出" : p.monthly === true ? "毎月の支出" : "何年かごとの支出";
    const name = p.kind === "dream" ? `★${named}` : named;
    out.push({ year: y, text: amt === null ? name : `${name}（${amt}）` });
  }
  for (const f of h.incomeFlows ?? []) {
    if (!EVENT_IN_KINDS.has(f.kind)) continue;
    const y = firstYear(f);
    if (y === null) continue;
    const name = f.label !== undefined && f.label !== "" ? f.label : "一時的な入金";
    const amt = rowAmountText(h, f, cfRowAmount(run, f, y, "cf.income"));
    out.push({ year: y, text: `${name}（受け取り${amt === null ? "" : ` ${amt}`}）` });
  }
  for (const g of h.goals ?? []) {
    const r = ctx.rs.find((x) => x.member.id === g.owner);
    if (g.kind !== "education" || r === undefined) continue;
    for (const gift of g.education?.gifts ?? []) {
      const m = gift.purpose === "wedding" ? monthOfTimepoint(h, gift.at) : null;
      if (m === null || m < base) continue;
      const amt = manText(gift.amount);
      out.push({ year: parseYm(m).y, text: `${r.label}の結婚の援助${amt === null ? "" : `（${amt}）`}` });
    }
  }
  return out;
}

/**
 * 不動産の出来事（0127）: 住まいの購入・売却、住まい以外の不動産を売る・持ち始める、収益不動産の大きな修繕。
 * 売る・買うはキャッシュフロー表のマス（その案で起きる年）から、大きな修繕は物件の入力と分析の数字（その年に持っていて修繕の額がある）から
 */
function propertyEvents(run: Run): { year: number; text: string }[] {
  const h = run.request.input.household;
  const base = run.request.input.baseMonth;
  const out: { year: number; text: string }[] = [];
  const residences = new Set((h.residences ?? []).map((r) => r.id));
  const accounts = new Map((h.accounts ?? []).filter((a) => a.kind === "realEstate").map((a) => [a.id, a]));
  // 物件名（収益不動産のまとめの章と同じ: 入れていなければ「物件1」）。中身の無い不動産の器は「不動産」
  const nameOf = (id: string): string => (accounts.get(id)?.property !== undefined ? rentalNameOf(run.request, id).label : "不動産");
  const seen = new Set<string>();
  const once = (year: number, text: string) => {
    const k = `${year}|${text}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ year, text });
  };
  for (const c of run.result.table) {
    if (c.amount <= 0 || c.object === undefined) continue;
    if (c.row === "cf.income.lumpSum.realEstateSale") {
      if (residences.has(c.object)) once(c.year, "住まいを売却");
      else if (accounts.has(c.object)) once(c.year, `${nameOf(c.object)}を売却`);
    } else if (under(c.row, "cf.expense.housing.purchase") && residences.has(c.object)) once(c.year, "住まいを購入");
  }
  const analysis = new Map((run.result.summary.realEstateAnalysis?.properties ?? []).map((p) => [p.object, p]));
  for (const a of accounts.values()) {
    const p = a.property;
    if (p === undefined) continue;
    // これから持ち始める物件（建てる・買う予定の月・持ち始める月・取得の月が計算基準月より後。建てる予定は「建てる」。0232）
    const planned = monthOfTimepoint(h, p.planned?.at);
    const from = planned ?? monthOfTimepoint(h, p.holdFrom) ?? (p.acquisition !== undefined && p.acquisition.at > base ? p.acquisition.at : null);
    if (from !== null && from > base) once(parseYm(from).y, p.planned?.type === "build" ? `${nameOf(a.id)}に建物を建てる` : `${nameOf(a.id)}を取得`);
    const rows = analysis.get(a.id)?.years ?? [];
    for (const r of p.repairs ?? []) {
      const m = monthOfTimepoint(h, r.at);
      if (m === null || m < base) continue;
      const y = parseYm(m).y;
      if (!rows.some((x) => x.year === y && x.repairs > 0)) continue;
      const amt = manText(r.amount);
      const what = [r.label !== undefined && r.label !== "" ? r.label : null, amt].filter((x): x is string => x !== null).join(" ");
      out.push({ year: y, text: `${nameOf(a.id)}の大きな修繕${what !== "" ? `（${what}）` : ""}` });
    }
  }
  return out;
}

/** その案の出来事（年ごと）。ライフイベント表は提案の案、キャッシュフロー表の抜粋の年は現状と提案の両方から作る（0127） */
function eventsByYear(ctx: Ctx, run: Run): Map<number, string[]> {
  const req = run.request;
  const h = req.input.household;
  const first = ctx.years[0] ?? 0;
  const last = ctx.years.at(-1) ?? 0;
  const byYear = new Map<number, string[]>();
  const add = (year: number, text: string) => {
    if (year < first || year > last) return;
    const list = byYear.get(year) ?? [];
    list.push(text);
    byYear.set(year, list);
  };
  for (const g of h.goals ?? []) {
    const role = ctx.rs.find((r) => r.member.id === g.owner);
    if (g.kind !== "education" || role === undefined) continue;
    for (const s of g.education?.stages ?? []) {
      const name = STAGE_NAME[s.stage];
      const y = schoolEntryYear(role.member, s.stage);
      if (name === undefined || y === null || (s.stage !== "highSchool" && s.stage !== "university")) continue;
      const detail = (s.sector !== undefined ? (SECTOR[s.sector] ?? "") : "") + (s.field !== undefined ? (FIELD[s.field] ?? "") : "") + (s.living !== undefined ? `・${LIVING[s.living] ?? ""}` : "");
      add(y, `${role.label}が${name}に入学${detail !== "" ? `（${detail}）` : ""}`);
    }
  }
  for (const r of ctx.rs) {
    const ly = leaveYear(h, r.member);
    if (ly !== null && r.member.kind === "child") add(ly, `${r.label}が独立`);
  }
  for (const r of ctx.rs.filter((x) => x.key === "self" || x.key === "spouse")) {
    const ret = retirementMonth(req, r.member);
    if (ret !== null) add(parseYm(ret).y, `${r.label}が退職（${ageAt(r.member, ret)}歳）`);
    const ps = pensionStartMonth(req, r.member);
    add(parseYm(ps).y, `${r.label}が年金の受け取りを開始（${ageAt(r.member, addMonths(ps, -1))}歳）`);
  }
  for (const e of carPurchases(req)) add(e.year, e.text);
  for (const e of propertyEvents(run)) add(e.year, e.text);
  for (const e of lifeEventItems(ctx, run)) add(e.year, e.text);
  const loan = sumByYear(run.result.table, (c) => under(c.row, "cf.expense.housing.loan"));
  const paid = [...loan.entries()].filter(([, v]) => v > 0).map(([y]) => y).sort((a, b) => a - b).at(-1);
  if (paid !== undefined && paid < req.input.endYear) add(paid, "住宅ローンの返済が終わる");
  const fee = run.result.summary.advisoryFee;
  const feeFirst = fee?.byYear.find((b) => b.amount > 0)?.year;
  if (feeFirst !== undefined) add(Math.max(feeFirst, first), "FP顧問料の支払いを開始");
  const dep = depletionYear(run.result, ctx.years);
  if (dep !== null) add(dep, run === ctx.bundle.proposal ? "金融資産が不足する（提案）" : "金融資産が不足する（現状）");
  return byYear;
}

function events(ctx: Ctx): ProposalInput["events"] {
  return [...eventsByYear(ctx, ctx.bundle.proposal).entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, items]) => ({
      year,
      ages: ctx.rs.filter((r) => presentIn(ctx, r, year) && (r.key === "self" || r.key === "spouse")).map((r) => `${r.label}${ageInYear(r.member, year)}歳`).join("・"),
      items,
    }));
}

/** キャッシュフロー表の抜粋に必ず載せる年: 現状と提案の両方の出来事の年（退職・売却・大きな修繕・住まいの購入など。0127） */
function keyYears(ctx: Ctx): number[] {
  const ys = new Set<number>();
  for (const run of [ctx.bundle.current, ctx.bundle.proposal]) for (const y of eventsByYear(ctx, run).keys()) ys.add(y);
  return [...ys].sort((a, b) => a - b);
}

/** 夢の時期の文（「2031年（ご本人60歳）」「2031年から2040年まで・毎年」） */
function dreamWhen(ctx: Ctx, h: Household, p: { from: Timepoint; to?: Timepoint | null; monthly?: boolean; everyYears: number }): string {
  const from = monthOfTimepoint(h, p.from);
  if (from === null) return "時期は未定";
  const y0 = parseYm(from).y;
  const who = (y: number) => (ctx.self !== undefined ? `（${ctx.self.label}${ageInYear(ctx.self.member, y)}歳）` : "");
  const to = p.to == null ? null : monthOfTimepoint(h, p.to);
  if (to !== null && to === from && p.monthly !== true) return `${y0}年${who(y0)}`;
  const every = p.monthly === true ? "毎月" : p.everyYears === 1 ? "毎年" : `${p.everyYears}年ごと`;
  return `${y0}年${who(y0)}から${to === null ? "最後まで" : `${parseYm(to).y}年まで`}・${every}`;
}

/**
 * ご家族の夢（夢プラン。0103）: 順位の順の夢（名前・時期・額・計算に入れているか・払った後の金融資産）と、要約の1文（夢を入れた提案と、夢を全部外した提案の
 * 資産が尽きる年から。夢を外した計算が無ければ null）。夢が無ければ null
 */
function dreams(ctx: Ctx): DreamsView | null {
  const req = ctx.bundle.proposal.request;
  const h = req.input.household;
  const list = dreamList(h.periodicExpenses);
  if (list.length === 0) return null;
  const table = ctx.bundle.proposal.result.table;
  const rows = list.map((p, i) => {
    const v = p.amount.value ?? 0;
    const included = dreamIncluded(p);
    // 払った後の金融資産（計算に入れている夢で額があるときだけ。結果の画面の夢ごとの一言と同じ数字）
    const paid = included && v > 0 ? dreamPaid(p.id, table, ctx.years) : null;
    return { rank: i + 1, name: p.label !== undefined && p.label !== "" ? p.label : "夢", when: dreamWhen(ctx, h, p), amount: v > 0 ? v : null, included, paid };
  });
  const included = rows.filter((r) => r.included).length;
  const withYear = depletionYear(ctx.bundle.proposal.result, ctx.years);
  const without = ctx.bundle.proposalWithoutDreams;
  const withoutYear = included === 0 ? withYear : without === undefined ? undefined : depletionYear(without.result, ctx.years);
  const last = ctx.years.at(-1) ?? req.input.endYear;
  const self = ctx.self;
  const summary =
    withoutYear === undefined
      ? null
      : dreamSummary({ total: rows.length, included, withYear, withoutYear, ageText: (y) => (self !== undefined ? `${ageInYear(self.member, y)}歳` : `${y}年`), until: self !== undefined ? `${ageInYear(self.member, last)}歳まで` : "最後まで" });
  return { rows, summary };
}

function basics(ctx: Ctx): ProposalInput["basics"] {
  const run = ctx.bundle.current;
  const year = ctx.years[0] ?? ctx.baseYear;
  const t = run.result.table;
  const sum = (pred: (c: TableCell) => boolean, y = year) => t.reduce((s, c) => (c.year === y && pred(c) ? s + c.amount : s), 0);
  // 表の行と同じ名前の内訳は、表の行の事務所の名前にする（カスタム層の名前の差し替え）
  const nonZero = (xs: NamedAmount[]) => xs.filter((x) => x.amount !== 0).map((x) => ({ ...x, label: sameRowName(ctx.bundle.names, x.label) }));
  const isWork = (c: TableCell) => under(c.row, "cf.income.salary") || under(c.row, "cf.income.business");
  const known = ["cf.expense.living", "cf.expense.housing", "cf.expense.education", "cf.expense.insurance"];
  const income = nonZero([
    { label: "給与・事業の収入", amount: sum(isWork) },
    { label: "公的年金", amount: sum((c) => under(c.row, "cf.income.pension")) },
    { label: "その他の収入", amount: sum((c) => under(c.row, "cf.income") && !isWork(c) && !under(c.row, "cf.income.pension")) },
  ]);
  const expense = nonZero([
    { label: "基本生活費", amount: sum((c) => under(c.row, "cf.expense.living")) },
    { label: "住居費", amount: sum((c) => under(c.row, "cf.expense.housing")) },
    { label: "教育費", amount: sum((c) => under(c.row, "cf.expense.education")) },
    { label: "保険料", amount: sum((c) => under(c.row, "cf.expense.insurance")) },
    { label: "その他の支出", amount: sum((c) => under(c.row, "cf.expense") && !known.some((p) => under(c.row, p))) },
    { label: "税・社会保険料", amount: sum((c) => under(c.row, "cf.taxSi")) },
  ]);
  const by = ctx.baseYear;
  return {
    year,
    income,
    expense,
    net: sum((c) => c.row === "cf.net"),
    balanceYear: by,
    balance: sheetOf(t, [{ year: by, label: `${by}年末` }], run.request.input.household),
  };
}

// ---- バランスシート（全資産・全負債。アプリの資産と負債の推移と同じ分け方: 不動産・その他の資産は金融資産の合計に入らない）----

const REAL_ESTATE_ROW = "cf.balance.account.realEstate";
/** その他の資産の行（保険の解約返戻金・車・その他の資産）。並びは帳票の行の順。器の種類 otherAsset は中身の細目ごとの行（0105・0120。下の sheetOf） */
const OTHER_ASSET_KINDS = ["car", "insurance", "otherAsset"];
const OTHER_ASSET_LABEL: Record<string, string> = { car: "車", insurance: "保険の解約返戻金" };
/** 金融資産の器の並び（帳票の行の順） */
const FINANCIAL_KINDS = ["deposit", "fxDeposit", "zaikei", "taxable", "nisa", "childNisa", "juniorNisa", "legacyNisa", "ideco", "corporateDc", "esop", "cryptoAsset", "smallBusinessMutualAid"];

/**
 * 年末の時点ごとのバランスシート。金融資産の器のマイナス（預金の不足）は負債の側に出す。資産の合計＝負債の合計＋純資産。
 * その他の資産（器の種類 otherAsset）は、世帯の細目で行を分ける（同じ細目はまとめる。アプリの資産と負債のタブと同じ名前。0120）
 */
export function sheetOf(table: readonly TableCell[], points: readonly YearPoint[], household?: BsHousehold): BalanceSheetView {
  const ys = points.map((p) => p.year);
  const at = (pred: (c: TableCell) => boolean): Yen[] => ys.map((y) => table.reduce((s, c) => (c.year === y && pred(c) ? s + c.amount : s), 0));
  const kindOf = (row: string) => row.slice("cf.balance.account.".length);
  const present = new Set(table.filter((c) => under(c.row, "cf.balance.account") && ys.includes(c.year)).map((c) => kindOf(c.row)));
  const isRealEstate = (k: string) => k === "realEstate" || k.startsWith("realEstate.");
  const finKinds = [...FINANCIAL_KINDS.filter((k) => present.has(k)), ...[...present].filter((k) => !FINANCIAL_KINDS.includes(k) && !OTHER_ASSET_KINDS.includes(k) && !isRealEstate(k)).sort()];
  const fin = finKinds.map((k) => ({ label: ACCOUNT_LABEL[k] ?? "その他の金融資産", values: at((c) => c.row === `cf.balance.account.${k}`) }));
  const pos = (v: Yen) => Math.max(0, v);
  const any = (xs: readonly Yen[]) => xs.some((v) => v !== 0);
  const finPos = ys.map((_, i) => fin.reduce((s, x) => s + pos(x.values[i] ?? 0), 0));
  const short = ys.map((_, i) => fin.reduce((s, x) => s + pos(-(x.values[i] ?? 0)), 0));
  // 不動産は土地と建物の行に分けて出る（中身の無い住まい以外の不動産は分けない1行）
  const realEstate = at((c) => under(c.row, REAL_ESTATE_ROW));
  const reParts = [
    { label: "土地", values: at((c) => c.row === `${REAL_ESTATE_ROW}.land`) },
    { label: "建物", values: at((c) => c.row === `${REAL_ESTATE_ROW}.building`) },
    { label: "土地と建物に分けていない不動産", values: at((c) => c.row === REAL_ESTATE_ROW) },
  ].filter((x) => any(x.values));
  const subOf = new Map((household?.accounts ?? []).filter((a) => a.kind === "otherAsset").map((a) => [a.id, otherAssetLine(a.subtype).key]));
  const lineOfCell = (c: TableCell) => (c.object !== undefined ? subOf.get(c.object) : undefined) ?? "otherAsset";
  const otherAssetLines = OTHER_ASSET_LINES.map((x) => ({ label: x.label, values: at((c) => c.row === "cf.balance.account.otherAsset" && lineOfCell(c) === x.key) }));
  const others = [...OTHER_ASSET_KINDS.filter((k) => k !== "otherAsset").map((k) => ({ label: OTHER_ASSET_LABEL[k] as string, values: at((c) => c.row === `cf.balance.account.${k}`) })), ...otherAssetLines].filter((x) => any(x.values));
  const totalAssets = ys.map((_, i) => (finPos[i] ?? 0) + (realEstate[i] ?? 0) + others.reduce((s, x) => s + (x.values[i] ?? 0), 0));
  // 住まい以外の不動産のローン（負債の property）は「不動産のローン」の行（図の分け方と同じ。0127）
  const propertyDebts = new Set((household?.debts ?? []).filter((d) => d.property !== undefined).map((d) => d.id));
  const isPropertyDebt = (c: TableCell) => c.object !== undefined && propertyDebts.has(c.object);
  const isDebtRow = (c: TableCell) => c.row === "cf.balance.debt.mortgage" || c.row === "cf.balance.debt.unpaidInterest" || c.row === "cf.balance.debt.other";
  const mortgage = at((c) => (c.row === "cf.balance.debt.mortgage" || c.row === "cf.balance.debt.unpaidInterest") && !isPropertyDebt(c));
  const propertyLoan = at((c) => isDebtRow(c) && isPropertyDebt(c));
  const otherDebt = at((c) => c.row === "cf.balance.debt.other" && !isPropertyDebt(c));
  const debts = [
    { label: "住宅ローン", values: mortgage },
    { label: "不動産のローン", values: propertyLoan },
    { label: "その他の負債", values: otherDebt },
    { label: "預金の不足", values: short },
  ].filter((x) => any(x.values));
  const totalLiabilities = ys.map((_, i) => debts.reduce((s, x) => s + (x.values[i] ?? 0), 0));
  return {
    points: [...points],
    assets: [
      { label: "金融資産", kind: "item", amounts: finPos },
      ...fin.filter((x) => any(x.values.map(pos))).map((x) => ({ label: x.label, kind: "sub" as const, amounts: x.values.map(pos) })),
      { label: "不動産", kind: "item", amounts: realEstate },
      ...reParts.map((x) => ({ label: x.label, kind: "sub" as const, amounts: x.values })),
      ...others.map((x) => ({ label: x.label, kind: "item" as const, amounts: x.values })),
      { label: "資産の合計", kind: "total", amounts: totalAssets },
    ],
    liabilities: [...debts.map((x) => ({ label: x.label, kind: "item" as const, amounts: x.values })), { label: "負債の合計", kind: "total", amounts: totalLiabilities }],
    netWorth: ys.map((_, i) => (totalAssets[i] ?? 0) - (totalLiabilities[i] ?? 0)),
  };
}

/** 純資産の推移（basis.years と同じ並び） */
const netWorthOf = (table: readonly TableCell[], years: readonly number[]): Yen[] => sheetOf(table, years.map((y) => ({ year: y, label: "" }))).netWorth;

/** 図に並べる時点の数の上限（紙の幅に収まる数。画面の「時点を並べる」と同じ 2〜4つ） */
const FIGURE_POINTS_MAX = 4;
/** 年の抜粋の表の列の数の上限（縦の紙に収まる数） */
const SHEET_POINTS_MAX = 5;

/** 本人の年齢つきの呼び方（本人がいなければ年） */
const whoOf = (ctx: Ctx) => (y: number): string => (ctx.self !== undefined ? `${ctx.self.label}${ageInYear(ctx.self.member, y)}歳` : `${y}年`);

/** 表の範囲の中（計算基準年の年末から表の最後の年まで）だけを、同じ年は先のものを残して並べる */
function keepPoints(ctx: Ctx, points: readonly YearPoint[], max: number): YearPoint[] {
  const last = ctx.years.at(-1) ?? ctx.baseYear;
  const kept: YearPoint[] = [];
  for (const p of points) if (p.year >= ctx.baseYear && p.year <= last && !kept.some((k) => k.year === p.year) && kept.length < max) kept.push(p);
  return kept.sort((a, b) => a.year - b.year);
}

/** 主な時点: 今（計算基準年の年末）・10年後・本人の退職の年・本人75歳 */
function standardPoints(ctx: Ctx): { now: YearPoint; ten: YearPoint; retire: YearPoint | null; age75: YearPoint | null } {
  const who = whoOf(ctx);
  const self = ctx.self;
  const ret = self !== undefined ? retirementMonth(ctx.bundle.proposal.request, self.member) : null;
  const y75 = self !== undefined ? parseYm(self.member.birth.birthYearMonth).y + 75 : null;
  return {
    now: { year: ctx.baseYear, label: "今" },
    ten: { year: ctx.baseYear + 10, label: `10年後（${who(ctx.baseYear + 10)}）` },
    retire: ret !== null ? { year: parseYm(ret).y, label: `退職の年（${who(parseYm(ret).y)}）` } : null,
    age75: y75 !== null ? { year: y75, label: who(y75) } : null,
  };
}

/**
 * バランスシートの図の時点。画面で並べている時点（bundle.balancePoints）があればそれ（2〜4つ）、
 * 無ければ今・退職の年・75歳（無い時点は10年後で埋める）。表の範囲の中だけ
 */
function figurePoints(ctx: Ctx): YearPoint[] {
  const who = whoOf(ctx);
  const given = ctx.bundle.balancePoints ?? [];
  // 時点の名前は見出しの呼び方にする: 今／年齢の時点と年を直に選んだ時点は「ご本人75歳」／それ以外は「退職の年（ご本人65歳）」
  const label = (year: number, name: string | null): string => (year === ctx.baseYear ? "今" : name === null || /^\d+歳$/.test(name) ? who(year) : `${name}（${who(year)}）`);
  const chosen = keepPoints(ctx, given.map((p) => ({ year: p.year, label: label(p.year, p.name) })), FIGURE_POINTS_MAX);
  if (chosen.length > 0) return chosen;
  const s = standardPoints(ctx);
  const out: YearPoint[] = [];
  for (const p of [s.now, s.retire, s.age75, s.ten]) if (p !== null && out.length < 3 && keepPoints(ctx, [...out, p], 3).length > out.length) out.push(p);
  return keepPoints(ctx, out, 3);
}

/**
 * バランスシートの年の抜粋（表）: 図の時点と目標の年を必ず入れ、5列に満たなければ10年後を足す
 * （図の時点が今・退職の年・75歳なら、今・10年後・退職の年・75歳・目標の年。表の範囲の中だけ。同じ年は1つ）
 */
function balancePoints(ctx: Ctx, figure: readonly YearPoint[]): YearPoint[] {
  const who = whoOf(ctx);
  const base = keepPoints(ctx, [...figure, { year: ctx.target.year, label: who(ctx.target.year) }], SHEET_POINTS_MAX);
  return keepPoints(ctx, [...base, standardPoints(ctx).ten], SHEET_POINTS_MAX);
}

/** バランスシートの図（提案。アプリの「資産と負債」のタブと同じ分け方。共通の縮尺） */
function balanceFigure(ctx: Ctx, points: readonly YearPoint[]): BalanceFigure {
  const h = ctx.bundle.proposal.request.input.household;
  const at = bsSeries(ctx.bundle.proposal.result.table, points.map((p) => p.year), bsHouseholdOf(h));
  const box = (a: (typeof at)[number], g: BsGroup) => ({ key: g, label: BS_GROUP_LABEL[g], amount: groupTotal(a, g) });
  const line = (a: (typeof at)[number], key: string) => a.lines.filter((l) => l.key === key).reduce((s, l) => s + l.amount, 0);
  // 換金しにくい資産は、土地・建物・そのほか（車・保険の解約返戻金・分けていない不動産など）の箱に分ける（建物は年数とともに減り、土地は残る）
  const illiquid = (a: (typeof at)[number]) => {
    const land = line(a, "land");
    const building = line(a, "building");
    return [
      { key: "land", label: "土地", amount: land },
      { key: "building", label: "建物", amount: building },
      { key: "illiquidOther", label: "車・その他", amount: groupTotal(a, "illiquid") - land - building },
    ];
  };
  const columns = at.map((a, i) => ({
    point: points[i] as YearPoint,
    fact: a.year === ctx.baseYear,
    assets: [...(["liquid", "market", "locked"] as const).map((g) => box(a, g)), ...illiquid(a)].filter((b) => b.amount > 0),
    liabilities: [box(a, "mortgage"), box(a, "propertyLoan"), box(a, "debt"), { key: "netWorth", label: "純資産", amount: Math.max(0, a.netWorth) }].filter((b) => b.amount > 0),
    negative: Math.max(0, -a.netWorth),
    totalAssets: a.totalAssets,
    totalLiabilities: a.totalLiabilities,
    netWorth: a.netWorth,
    financial: a.financial,
  }));
  return { scale: Math.max(1, ...columns.map((c) => Math.max(c.totalAssets, c.totalLiabilities))), columns };
}

function balanceSheet(ctx: Ctx): NonNullable<ProposalInput["balanceSheet"]> {
  const figure = figurePoints(ctx);
  const points = balancePoints(ctx, figure);
  const cur = ctx.bundle.current.result.table;
  const prop = ctx.bundle.proposal.result.table;
  const fig = balanceFigure(ctx, figure);
  // 会社の借入の連帯保証（0105）: 負債には入れず、図の下の1行の注に（今の額。保証を含めた今の純資産を添える。0107）
  const guarantee = ctx.bundle.proposal.request.input.household.members.reduce((s, m) => s + (m.companyGuarantee?.value ?? 0), 0);
  const nowNetWorth = fig.columns.find((c) => c.fact)?.netWorth ?? netWorthOf(prop, [ctx.baseYear])[0] ?? 0;
  return {
    figure: fig,
    proposal: sheetOf(prop, points, ctx.bundle.proposal.request.input.household),
    currentNetWorth: sheetOf(cur, points).netWorth,
    netWorth: { current: netWorthOf(cur, ctx.years), proposal: netWorthOf(prop, ctx.years) },
    ...(guarantee > 0 ? { guarantee: { amount: guarantee, netWorthWith: nowNetWorth - guarantee } } : {}),
  };
}

/** 提案書の拡張の章の材料（0114 の6）: 作業の層が束の関数で作った対を、そのまま渡す（材料の無い章は持たない） */
function extensionsOf(ctx: Ctx): Record<string, Record<string, unknown>> | null {
  const e = ctx.bundle.extensions;
  if (e === undefined) return null;
  const out = Object.fromEntries(Object.entries(e).filter(([id, v]) => /^ext\.[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/.test(id) && typeof v === "object" && v !== null && !Array.isArray(v)));
  return Object.keys(out).length > 0 ? out : null;
}

function trimYears(maps: Map<number, number>[], years: readonly number[]): number[] {
  const active = years.filter((y) => maps.some((m) => (m.get(y) ?? 0) !== 0));
  if (active.length === 0) return [];
  const a = active[0] as number;
  const b = active.at(-1) as number;
  return years.filter((y) => y >= a && y <= b);
}

function education(ctx: Ctx): ProposalInput["education"] {
  const t = ctx.bundle.proposal.result.table;
  const kids = ctx.rs.filter((r) => r.member.kind === "child");
  const maps = kids.map((r) => ({ r, m: sumByYear(t, (c) => under(c.row, "cf.expense.education") && c.member === r.member.id) }));
  const other = sumByYear(t, (c) => under(c.row, "cf.expense.education") && !kids.some((k) => k.member.id === c.member));
  const all = sumByYear(t, (c) => under(c.row, "cf.expense.education"));
  const years = trimYears([all], ctx.years);
  if (years.length === 0) return null;
  const rows = maps.filter((x) => total(x.m, years) !== 0).map((x) => ({ label: x.r.label, amounts: seriesOf(x.m, years), total: total(x.m, years) }));
  if (total(other, years) !== 0) rows.push({ label: "その他", amounts: seriesOf(other, years), total: total(other, years) });
  return { years, rows, total: seriesOf(all, years), grandTotal: total(all, years) };
}

function housingLoan(ctx: Ctx): ProposalInput["housingLoan"] {
  const isBal = (c: TableCell) => c.row === "cf.balance.debt.mortgage" || c.row === "cf.balance.debt.unpaidInterest";
  const isPay = (c: TableCell) => under(c.row, "cf.expense.housing.loan");
  const p = ctx.bundle.proposal.result.table;
  const bal = sumByYear(p, isBal);
  const pay = sumByYear(p, isPay);
  const years = trimYears([bal, pay], ctx.years);
  if (years.length === 0) return null;
  const compare = (label: string, run: Run) => {
    const m = sumByYear(run.result.table, isPay);
    const paid = [...m.entries()].filter(([, v]) => v > 0).map(([y]) => y).sort((a, b) => a - b).at(-1);
    return { label, payoff: paid === undefined || paid >= ctx.bundle.proposal.request.input.endYear ? null : { year: paid, label: pointLabel(ctx, paid) }, totalRepayment: total(m, ctx.years) };
  };
  const c = compare("現状", ctx.bundle.current);
  const q = compare("提案", ctx.bundle.proposal);
  return { years, balance: seriesOf(bal, years), repayment: seriesOf(pay, years), compare: [c, q], effect: c.totalRepayment === q.totalRepayment ? null : q.totalRepayment - c.totalRepayment };
}

const isOldAgePension = (c: TableCell) => under(c.row, "cf.income.pension") && !under(c.row, "cf.income.pension.survivor") && !under(c.row, "cf.income.pension.disability");

function retirement(ctx: Ctx): ProposalInput["retirement"] {
  const run = ctx.bundle.proposal;
  const adults = ctx.rs.filter((r) => r.key === "self" || r.key === "spouse");
  const maps = adults.map((r) => ({ r, m: sumByYear(run.result.table, (c) => isOldAgePension(c) && c.member === r.member.id) }));
  if (maps.every((x) => total(x.m, ctx.years) === 0)) return null;
  const pensions = maps.map(({ r, m }) => {
    const start = pensionStartYear(run.request, r.member, m, ctx.years);
    // 年齢は受け取り開始の年齢（ライフイベント表の「年金の受け取りを開始（65歳）」と同じ）。受け取り開始が表より前なら、その年の年齢
    const ps = pensionStartMonth(run.request, r.member);
    const age = start !== null && parseYm(ps).y >= (ctx.years[0] ?? 0) ? ageAt(r.member, addMonths(ps, -1)) : start === null ? null : ageInYear(r.member, start);
    return {
      label: r.label,
      start: start === null ? null : { year: start, label: `${r.label}${age}歳（${start}年）` },
      annual: pensionAnnual(m, start),
      total: total(m, ctx.years),
    };
  });
  const all = sumByYear(run.result.table, isOldAgePension);
  const years = trimYears([all], ctx.years);
  const ageText = (y: number) => adults.filter((r) => presentIn(ctx, r, y)).map((r) => `${r.label}${ageInYear(r.member, y)}歳`).join("・");
  const table: YearTable = {
    columns: [...adults.map((r) => `${r.label}の年金`), "ご家族の合計"],
    rows: years.map((y) => ({ year: y, ages: ageText(y), cells: [...maps.map((x) => x.m.get(y) ?? 0), all.get(y) ?? 0] })),
  };
  const finP = financialOf(run.result);
  const finC = financialOf(ctx.bundle.current.result);
  const atRetirement: { label: string; current: Yen; proposal: Yen }[] = [];
  for (const r of adults) {
    const ret = retirementMonth(run.request, r.member);
    if (ret === null) continue;
    const y = parseYm(ret).y;
    if (!ctx.years.includes(y)) continue;
    atRetirement.push({ label: `${r.label}の退職の年（${y}年・${ageAt(r.member, ret)}歳）`, current: finC.get(y) ?? 0, proposal: finP.get(y) ?? 0 });
  }
  let afterRetirement: NonNullable<ProposalInput["retirement"]>["afterRetirement"] = null;
  const selfRet = ctx.self !== undefined ? retirementMonth(run.request, ctx.self.member) : null;
  if (selfRet !== null) {
    const from = parseYm(selfRet).y + 1;
    const ys = ctx.years.filter((y) => y >= from);
    if (ys.length > 0) {
      const income = total(sumByYear(run.result.table, (c) => under(c.row, "cf.income")), ys);
      const spending = total(sumByYear(run.result.table, (c) => under(c.row, "cf.expense") || under(c.row, "cf.taxSi")), ys);
      afterRetirement = { from, income, spending, gap: income - spending };
    }
  }
  let deferral: NonNullable<ProposalInput["retirement"]>["deferral"] = null;
  const d = ctx.bundle.deferral;
  if (d !== undefined) {
    const who = ctx.rs.find((r) => r.key === d.memberKey);
    if (who !== undefined) {
      const upTo = ctx.years.filter((y) => y <= ctx.target.year);
      deferral = {
        label: who.label,
        options: d.options.map((o) => {
          const m = sumByYear(o.run.result.table, (c) => isOldAgePension(c) && c.member === who.member.id);
          const member = o.run.request.input.household.members.find((x) => x.id === who.member.id) ?? who.member;
          return {
            label: `${o.startAge}歳から受け取る`,
            annual: pensionAnnual(m, pensionStartYear(o.run.request, member, m, ctx.years)),
            totalToTarget: total(m, upTo),
            financialAtTarget: financialOf(o.run.result).get(ctx.target.year) ?? 0,
          };
        }),
      };
    }
  }
  return { pensions, table, atRetirement, afterRetirement, deferral };
}

const REFORM_NOTICE = "N_REFORM_NOT_REFLECTED";
const REFORM_TEXT = "遺族年金は2028年4月の見直し前の制度で計算しています（2028年4月以後に亡くなる想定）";
const hasReform = (r: EngineOutput) => (r.header.notices ?? []).some((n) => n.code === REFORM_NOTICE);

function contingency(ctx: Ctx): ProposalInput["contingency"] {
  const scenarios: ScenarioView[] = [];
  const base = ctx.bundle.proposal.result;
  const finBase = financialOf(base);
  const groups: { label: string; match: (c: TableCell) => boolean }[] = [
    { label: "給与・事業の収入", match: (c) => under(c.row, "cf.income.salary") || under(c.row, "cf.income.business") },
    { label: "公的年金（遺族年金を含む）", match: (c) => under(c.row, "cf.income.pension") },
    { label: "保険金・一時金", match: (c) => under(c.row, "cf.income.lumpSum") || under(c.row, "cf.income.other") },
    { label: "その他の収入", match: (c) => under(c.row, "cf.income") && !["cf.income.salary", "cf.income.business", "cf.income.pension", "cf.income.lumpSum", "cf.income.other"].some((p) => under(c.row, p)) },
    { label: "基本生活費", match: (c) => under(c.row, "cf.expense.living") },
    { label: "住居費", match: (c) => under(c.row, "cf.expense.housing") },
    { label: "教育費", match: (c) => under(c.row, "cf.expense.education") },
    { label: "その他の支出", match: (c) => under(c.row, "cf.expense") && !["cf.expense.living", "cf.expense.housing", "cf.expense.education"].some((p) => under(c.row, p)) },
    { label: "税・社会保険料", match: (c) => under(c.row, "cf.taxSi") },
  ];
  for (const s of ctx.bundle.contingencies ?? []) {
    const r = s.run.result;
    const fin = financialOf(r);
    const dep = depletionYear(r, ctx.years);
    const surv = sumByYear(r.table, (c) => under(c.row, "cf.income.pension.survivor"));
    const breakdown = groups
      .map((g) => ({ label: sameRowName(ctx.bundle.names, g.label), amount: total(sumByYear(r.table, g.match), ctx.years) - total(sumByYear(base.table, g.match), ctx.years) }))
      .filter((b) => b.amount !== 0);
    scenarios.push({
      title: s.title,
      withEvent: seriesOf(fin, ctx.years),
      withoutEvent: seriesOf(finBase, ctx.years),
      depletion: dep === null ? null : { year: dep, label: pointLabel(ctx, dep) },
      survivorPension: ctx.years.filter((y) => (surv.get(y) ?? 0) !== 0).map((y) => ({ year: y, amount: surv.get(y) ?? 0 })),
      survivorPensionTotal: total(surv, ctx.years),
      breakdown,
      notices: hasReform(r) && (s.run.request.input.contingencies ?? []).some((c) => c.kind === "death") ? [REFORM_TEXT] : [],
    });
  }
  const protection: ProtectionView[] = [];
  const pr = ctx.bundle.protection;
  if (pr?.result.protection !== undefined) {
    const kind = pr.request.input.protection?.horizon?.kind ?? "lifeExpectancy";
    for (const m of pr.result.protection.members) {
      const who = ctx.rs.find((r) => r.member.id === m.member);
      if (who === undefined || m.years.length === 0) continue;
      const surv = ctx.rs.find((r) => r.member.id === m.survivor);
      const until = kind === "youngestIndependence" || (kind === "lifeExpectancy" && surv?.member.kind === "child") ? "末子の独立" : kind === "age" ? `${surv?.label ?? "ご家族"}が${pr.request.input.protection?.horizon?.age ?? ""}歳` : `${surv?.label ?? "ご家族"}の平均余命`;
      let maxShort: ProtectionView["maxShort"] = null;
      for (const y of m.years) {
        const short = y.needWithAssets - y.coverage;
        if (short > 0 && (maxShort === null || short > maxShort.amount)) maxShort = { year: y.year, amount: short };
      }
      const horizon = m.years[0]?.horizon;
      // 逆算の方式（万一のタブでそのプランに選んだ出し方。0168 の追記）: 遺族が目標の年齢になるまで金融資産が尽きない保険金
      const pp = pr.request.input.protection;
      const reverse = pp?.method === "reverse";
      const target = pp?.reverseUntilAge !== undefined ? `${surv?.label ?? "ご家族"}が${pp.reverseUntilAge}歳になる` : `${until}${horizon !== undefined ? `（${horizon}年）` : ""}`;
      protection.push({
        title: `${who.label}が亡くなった場合`,
        sub: reverse
          ? `逆算方式: ${target}まで金融資産が尽きない保険金。遺族は${surv?.label ?? "お子さま"}`
          : `${until}${horizon !== undefined ? `（${horizon}年）` : ""}までの資金。遺族は${surv?.label ?? "お子さま"}`,
        years: m.years.map((y) => y.year),
        need: m.years.map((y) => y.need),
        needWithAssets: m.years.map((y) => y.needWithAssets),
        coverage: m.years.map((y) => y.coverage),
        maxShort,
      });
    }
  }
  if (scenarios.length === 0 && protection.length === 0) return null;
  return { scenarios, protection };
}

function premiumText(h: Household, p: Household["insuranceContracts"][number]["premium"]): string {
  const head = p.frequency === "monthly" ? "月額" : p.frequency === "annual" ? "年額" : "一時払";
  const until = monthOfTimepoint(h, p.payUntil);
  return `${head}${yenText(p.amount)}${until !== null ? `（${monthLabel(until)}まで）` : ""}`;
}

function insurance(ctx: Ctx): ProposalInput["insurance"] {
  const cur = ctx.bundle.current.request.input.household.insuranceContracts;
  const pro = ctx.bundle.proposal.request.input.household.insuranceContracts;
  if (cur.length === 0 && pro.length === 0) return null;
  const label = new Map(ctx.rs.map((r) => [r.member.id, r.label]));
  const curIds = new Set(cur.map((c) => c.id));
  const proIds = new Set(pro.map((c) => c.id));
  const all = [...pro, ...cur.filter((c) => !proIds.has(c.id))];
  const names = all.map((c) => (c.subtype !== undefined ? SUBTYPE_LABEL[c.subtype] : undefined) ?? INSURANCE_LABEL[c.template] ?? "保険");
  const display = all.map((c, i) => {
    const n = names[i] as string;
    return names.filter((x) => x === n).length > 1 ? `${n}（${label.get(c.insured) ?? "ご家族"}）` : n;
  });
  // 払込の終わりの時点は、その契約のある世帯で解く（提案の契約は提案の世帯、解約する契約は現状の世帯）
  const hP = ctx.bundle.proposal.request.input.household;
  const hC = ctx.bundle.current.request.input.household;
  const contracts = all.map((c, i) => ({
    label: display[i] as string,
    insured: label.get(c.insured) ?? "ご家族",
    premium: premiumText(proIds.has(c.id) ? hP : hC, c.premium),
    benefits: (c.coverages ?? []).map((v) => `${BENEFIT_LABEL[v.benefit] ?? "給付"} ${yenText(v.amount)}`),
    status: (curIds.has(c.id) && proIds.has(c.id) ? "継続" : proIds.has(c.id) ? "新規" : "解約") as "継続" | "新規" | "解約",
  }));
  const isIns = (c: TableCell) => under(c.row, "cf.expense.insurance");
  const pT = ctx.bundle.proposal.result.table;
  const perContract = pro.map((c) => sumByYear(pT, (x) => isIns(x) && x.object === c.id));
  const totalP = sumByYear(pT, isIns);
  const totalC = sumByYear(ctx.bundle.current.result.table, isIns);
  const years = trimYears([totalP, totalC], ctx.years);
  const shown = pro.map((_, i) => i).filter((i) => total(perContract[i] as Map<number, number>, years) !== 0);
  const adults = ctx.rs.filter((r) => r.key === "self" || r.key === "spouse");
  const table: YearTable = {
    columns: [...shown.map((i) => display[i] as string), "合計（提案）", "合計（現状）"],
    rows: years.map((y) => ({
      year: y,
      ages: adults.filter((r) => presentIn(ctx, r, y)).map((r) => `${r.label}${ageInYear(r.member, y)}歳`).join("・"),
      cells: [...shown.map((i) => (perContract[i] as Map<number, number>).get(y) ?? 0), totalP.get(y) ?? 0, totalC.get(y) ?? 0],
    })),
  };
  return { contracts, table, total: { current: total(totalC, ctx.years), proposal: total(totalP, ctx.years) } };
}

/**
 * FP顧問料の料金の段階の文（例: 「2030年1月から月15,000円、2033年1月から月20,000円」）。段階が無ければ null。
 * 計算（エンジンの expense.advisoryFee）と同じ読み方: 段階ごとに、その段階の払い方で「年」「月」を付ける（年額と月額の両方があれば契約の払い方）。
 * 始まりより前の段階は始まりの月から、年額で払う契約の年額の段階は段階の月からの最初の払う月（始まりと同じ月）から（0070 の追記 2026-11-08）
 */
function stepsText(h: Household, rec: { from?: unknown; annual?: number; monthly?: number; revision?: { steps?: readonly { at: unknown; annual?: number; monthly?: number }[] } }): string | null {
  const payAnnual = rec.annual !== undefined;
  const from = monthOfTimepoint(h, rec.from);
  const parts = (rec.revision?.steps ?? []).flatMap((st) => {
    let at = monthOfTimepoint(h, st.at);
    const annual = st.annual !== undefined && (payAnnual || st.monthly === undefined);
    const amount = annual ? st.annual : st.monthly;
    if (at === null || amount === undefined) return [];
    if (from !== null && at < from) at = from;
    if (from !== null && annual && payAnnual && at.slice(5) !== from.slice(5)) at = `${Number(at.slice(0, 4)) + (at.slice(5) > from.slice(5) ? 1 : 0)}-${from.slice(5)}`;
    return [{ at, text: `${monthLabel(at)}から${annual ? "年" : "月"}${yenText(amount)}` }];
  });
  parts.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return parts.length > 0 ? parts.map((p) => p.text).join("、") : null;
}

function advisoryFeeAssumption(ctx: Ctx): ProposalInput["assumptions"]["advisoryFee"] {
  const fee = ctx.bundle.proposal.result.summary.advisoryFee;
  if (fee === undefined || fee.total === 0) return null;
  const h = ctx.bundle.proposal.request.input.household;
  const contracts = (h.advisoryFees ?? [])
    .filter((f) => f.enabled !== false)
    .map((f) => {
      const rec = f.terms?.recurring;
      const from = monthOfTimepoint(h, rec?.from);
      const to = monthOfTimepoint(h, rec?.to);
      return {
        label: f.menu?.label ?? "FP顧問料",
        oneTime: (f.terms?.oneTime ?? []).flatMap((o) => {
          const at = monthOfTimepoint(h, o.at);
          return at === null ? [] : [{ month: monthLabel(at), amount: o.amount }];
        }),
        recurring:
          rec === undefined
            ? null
            : {
                amount: rec.annual ?? rec.monthly ?? 0,
                per: (rec.annual !== undefined ? "year" : "month") as "year" | "month",
                from: from !== null ? monthLabel(from) : "契約の時点",
                to: to !== null ? monthLabel(to) : null,
                // 改定は料金の段階の額だけを書く（「2030年1月から月15,000円」）。値上げの率は顧客に見せない（計算には入っている）
                revision: stepsText(h, rec),
              },
      };
    });
  const paid = fee.byYear.filter((b) => b.amount > 0).map((b) => b.year);
  return { contracts, total: fee.total, firstYear: paid[0] ?? null, lastYear: paid.at(-1) ?? null };
}

/** 黒字のうち貯まる割合の文（例: 「60%（黒字の年だけ。貯まらない分は「ゆとりの支出」）」。入れていなければ null。0031） */
export function surplusText(s: EngineRequest["input"]["assumptions"]["surplusSaving"], h: Household): string | null {
  if (s === undefined) return null;
  const one = (r: { ratio?: string; cap?: number }) => [r.ratio !== undefined ? percent(r.ratio) : "", r.cap !== undefined ? `年${group(Math.round(r.cap / 10000))}万円まで` : ""].filter((x) => x !== "").join("・");
  const head = one(s);
  // 変わる時点は、年月・年齢・出来事のどの形でも解いた年で書く（解けない時点は「途中」。0168）
  const changes = (s.changes ?? []).map((c) => {
    const y = yearOfTimepoint(h, c.from);
    return `${y !== null ? `${y}年` : "途中"}から${one(c) || "100%"}`;
  });
  if (head === "" && changes.length === 0) return null;
  return `${[head || "100%", ...changes].join("、")}（黒字の年だけ。貯まらない分は「ゆとりの支出」として支出に入れています）`;
}

function assumptions(ctx: Ctx): ProposalInput["assumptions"] {
  const a = ctx.bundle.proposal.request.input.assumptions;
  const rates: { label: string; value: string }[] = [];
  type Series = { default: string; byYear?: Readonly<Record<string, string>> };
  const seriesText = (s: Series) => `年${percent(s.default)}${s.byYear !== undefined && Object.keys(s.byYear).length > 0 ? "（年により変わる）" : ""}`;
  // 提案のプランで前提を動かした（対策の「物価の上昇率」など。0271）ときは、現状の値を添える（現状の列は現状の値で計算しているため）
  const rate = (label: string, s: Series | undefined, now?: Series) => {
    if (s === undefined) return;
    const t = seriesText(s);
    const c = now === undefined ? null : seriesText(now);
    rates.push({ label, value: c !== null && c !== t ? `${t}（現状は${c}）` : t });
  };
  const cur = ctx.bundle.current.request.input.assumptions;
  // 運用利回り（配分も利回りも入れていない運用の口座の率）は、その率を使う口座・資産の種類・保険の積立・逆算方式の必要保障額があるときだけ出す（0260）
  const req = ctx.bundle.proposal.request;
  const used = [req, ...(ctx.bundle.comparison?.plans ?? []).map((p) => p.run.request), ...(ctx.bundle.protection !== undefined ? [ctx.bundle.protection.request] : [])].some((r) => investmentReturnUsed(r.input));
  if (used) rate("運用利回り（資産の器ごとの指定が無いもの）", a.investmentReturn, cur.investmentReturn);
  for (const [k, v] of Object.entries(a.assetReturns ?? {})) rate(`運用利回り（${k}）`, v, cur.assetReturns?.[k]);
  rate("物価上昇率", a.inflation, cur.inflation);
  rate("賃金上昇率", a.wageGrowth, cur.wageGrowth);
  rate("教育費の上昇率", a.educationInflation, cur.educationInflation);
  rate("公的年金の調整率（マクロ経済スライド）", a.pensionMacroSlide, cur.pensionMacroSlide);
  // 黒字のうち貯まる割合（0031）
  const surplus = surplusText(a.surplusSaving, ctx.bundle.proposal.request.input.household);
  if (surplus !== null) rates.push({ label: "黒字のうち貯まる割合", value: surplus });
  const dataSet = (ctx.bundle.proposal.result.header.data ?? []).map((d) => ({ label: PACK_LABEL[d.packId] ?? d.packId, version: d.version, fictional: d.fictional === true }));
  let survivor: ProposalInput["assumptions"]["survivor"] = null;
  const hasContingency = (ctx.bundle.contingencies ?? []).length > 0 || ctx.bundle.protection !== undefined;
  if (hasContingency) {
    const given =
      (ctx.bundle.contingencies ?? []).map((c) => c.run.request.input.contingencies?.[0]?.survivor?.livingRatio).find((x) => x !== undefined) ??
      ctx.bundle.protection?.request.input.protection?.survivor?.livingRatio;
    survivor = {
      beforeIndependence: percent(given?.beforeIndependence ?? SURVIVOR_DEFAULT.beforeIndependence),
      afterIndependence: percent(given?.afterIndependence ?? SURVIVOR_DEFAULT.afterIndependence),
      noChildren: percent(given?.noChildren ?? SURVIVOR_DEFAULT.noChildren),
      source: given !== undefined ? "input" : "default",
    };
  }
  const reform = [...(ctx.bundle.contingencies ?? []).map((c) => c.run), ...(ctx.bundle.protection !== undefined ? [ctx.bundle.protection] : [])].some((r) => hasReform(r.result));
  const advisoryFee = advisoryFeeAssumption(ctx);
  const notes: string[] = [];
  if (advisoryFee !== null) notes.push("ご本人が払うFP顧問料は、所得から差し引かない扱いで計算しています。");
  // 子が返す貸与の奨学金の返済（世帯の収支に入れていない額。0104）
  for (const n of childScholarshipNotes(ctx.bundle.proposal.result.summary, (id) => ctx.rs.find((r) => r.member.id === id)?.label ?? "お子さま")) notes.push(`${n}。`);
  // 変額保険を解約するプラン（0233）: 提案か比較のページのプランが、現状では解約の予定が無い変額保険を解約するとき（手で作ったプランでも）
  for (const n of surrenderCautionNotes(ctx.bundle.current.request, [ctx.bundle.proposal.request, ...(ctx.bundle.comparison?.plans ?? []).map((p) => p.run.request)])) notes.push(n);
  // 推定の値: どの欄かは書かない（FP 向けの画面だけで示す）
  if (ctx.bundle.estimated === true || hasEstimatedBox(ctx.bundle.current.request.input.household) || hasEstimatedBox(ctx.bundle.proposal.request.input.household)) notes.push(ESTIMATED_NOTE);
  return { rates, dataSet, survivor, survivorReform: reform, advisoryFee, notes };
}

/** 推定の値があるときの注意書き（提案書にはこの一文だけを書く） */
export const ESTIMATED_NOTE = "一部は統計の平均で補っています。";

/** 値の箱（0008 の2）のうち、推定（統計などで補った値）のものがあるか */
export function hasEstimatedBox(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasEstimatedBox);
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  if (o.state === "estimated" && "value" in o) return true;
  return Object.values(o).some(hasEstimatedBox);
}

function changes(ctx: Ctx, current: Outcome, proposal: Outcome): ProposalInput["changes"] {
  const b = ctx.bundle;
  const diff = (c: number | null, p: number | null) => (c === null || p === null ? null : p - c);
  const yen = (label: string, c: number, p: number) => ({ label, unit: "yen" as const, current: c, proposal: p, diff: p - c });
  const metrics: ProposalInput["changes"]["metrics"] = [
    yen(`${ctx.target.label}の金融資産`, current.financialAtTarget, proposal.financialAtTarget),
    { label: "金融資産が不足する年", unit: "year", current: current.depletion?.year ?? null, proposal: proposal.depletion?.year ?? null, diff: diff(current.depletion?.year ?? null, proposal.depletion?.year ?? null) },
    yen("収入の合計（表の期間）", current.totals.income, proposal.totals.income),
    yen("税・社会保険料の合計", current.totals.taxSi, proposal.totals.taxSi),
    yen("支出の合計", current.totals.expense, proposal.totals.expense),
    yen("年間収支の合計", current.totals.net, proposal.totals.net),
  ];
  // FP顧問料の累計の額は、この章には出さない（結果の画面の一文と同じ扱い。顧問料の額は「前提条件と注意書き」の章にある）
  const finC = current.financialAtTarget;
  const finAt = (r: Run) => financialOf(r.result).get(ctx.target.year) ?? 0;
  let fee: ProposalInput["changes"]["fee"] = null;
  const af = b.proposal.result.summary.advisoryFee;
  if (af !== undefined && af.total !== 0) {
    fee = {
      total: af.total,
      totalToTarget: af.byYear.filter((x) => x.year <= ctx.target.year).at(-1)?.cumulative ?? 0,
      diffAtTarget: proposal.financialAtTarget - finC,
      diffWithoutFee: b.proposalWithoutFee !== undefined ? finAt(b.proposalWithoutFee) - finC : null,
    };
  }
  let steps: ProposalInput["changes"]["steps"] = null;
  let excludingInvestment: Yen | null = b.excludingInvestment !== undefined ? finAt(b.excludingInvestment) - finC : null;
  if (b.steps !== undefined && b.steps.length > 0) {
    let prev = finC;
    steps = b.steps.map((s) => {
      const v = finAt(s.run);
      const out = { label: s.label, investment: s.investment === true, effect: v - prev, cumulative: v - finC };
      prev = v;
      return out;
    });
    if (excludingInvestment === null) {
      // 運用の前提の変更が最後にまとまっているときだけ、その手前の累計を「運用の前提の変更を除いた効果」とする
      const firstInv = steps.findIndex((s) => s.investment);
      if (firstInv === -1) excludingInvestment = steps.at(-1)?.cumulative ?? null;
      else if (steps.slice(firstInv).every((s) => s.investment)) excludingInvestment = firstInv === 0 ? 0 : (steps[firstInv - 1]?.cumulative ?? null);
    }
  }
  return { metrics, items: b.changes ?? [], fee, steps, excludingInvestment };
}

/** 案の主な数字（主画面の比較の表 app/src/workspace/plans/compare.ts の metricsOf と同じ決め方） */
export interface ComparisonMetrics {
  target: Yen;
  depletion: number | null;
  /** 生涯の手取りの合計（収入−税・社会保険料。表に出す年の合計） */
  takeHome: Yen;
  /** 生涯の支出の合計（税・社会保険料を除く） */
  expense: Yen;
  min: { year: number; amount: Yen };
  /** 住宅ローンの返済の合計（繰上返済・手数料を含む） */
  loan: Yen;
}

export function comparisonMetrics(run: Run, years: readonly number[], targetYear: number): ComparisonMetrics {
  const ys = new Set(years);
  const fin = financialOf(run.result);
  let takeHome = 0;
  let expense = 0;
  let loan = 0;
  for (const c of run.result.table) {
    if (!ys.has(c.year)) continue;
    if (under(c.row, "cf.income")) takeHome += c.amount;
    else if (under(c.row, "cf.taxSi")) takeHome -= c.amount;
    else if (under(c.row, "cf.expense")) {
      expense += c.amount;
      if (under(c.row, "cf.expense.housing.loan")) loan += c.amount;
    }
  }
  let min = { year: years[0] ?? run.request.input.endYear, amount: Number.POSITIVE_INFINITY };
  for (const y of years) {
    const v = fin.get(y) ?? 0;
    if (v < min.amount) min = { year: y, amount: v };
  }
  if (!Number.isFinite(min.amount)) min = { ...min, amount: 0 };
  return { target: fin.get(targetYear) ?? 0, depletion: depletionYear(run.result, years), takeHome, expense, min, loan };
}

function comparison(ctx: Ctx): Comparison | null {
  const c = ctx.bundle.comparison;
  if (c === undefined || c.plans.length < 2) return null;
  const plans = c.plans.slice(0, 6);
  const b = Math.min(Math.max(0, c.base), plans.length - 1);
  const ms = plans.map((p) => comparisonMetrics(p.run, ctx.years, ctx.target.year));
  const bm = ms[b] as ComparisonMetrics;
  const yenRow = (key: "target" | "takeHome" | "expense" | "loan", label: string, get: (m: ComparisonMetrics) => number): Comparison["rows"][number] => ({
    key,
    label,
    unit: "yen",
    values: ms.map(get),
    years: [],
    diffs: ms.map((m, i) => (i === b ? null : get(m) - get(bm))),
  });
  const rows: Comparison["rows"] = [
    yenRow("target", `${ctx.target.label}時点の金融資産`, (m) => m.target),
    {
      key: "depletion",
      label: "資産が尽きる年",
      unit: "year",
      values: ms.map((m) => m.depletion),
      years: [],
      diffs: ms.map((m, i) => (i === b || m.depletion === null || bm.depletion === null ? null : m.depletion - bm.depletion)),
    },
    yenRow("takeHome", "生涯の手取りの合計", (m) => m.takeHome),
    yenRow("expense", "生涯の支出の合計（税・社会保険料を除く）", (m) => m.expense),
    { key: "min", label: "金融資産がいちばん少ない年", unit: "yen", values: ms.map((m) => m.min.amount), years: ms.map((m) => m.min.year), diffs: ms.map((m, i) => (i === b ? null : m.min.amount - bm.min.amount)) },
  ];
  if (ms.some((m) => m.loan > 0)) rows.push(yenRow("loan", "住宅ローンの返済の合計（繰上返済を含む）", (m) => m.loan));
  return { target: ctx.target, base: b, columns: plans.map((p) => ({ letter: p.letter, name: p.name })), rows };
}

/** 計算の要求と正の計算の結果から、帳票の入力を組み立てる */
// ---- 資産運用の計画・相場が下がった場合（0026。アプリの資産の推移と同じまとめ方）----

/** 口座の内訳のまとまり（下から積む順。アプリの workspace/invest/present.ts と同じ） */
const INVEST_GROUPS: readonly { label: string; color: string; kinds: readonly string[] }[] = [
  { label: "預金", color: "#cad2dd", kinds: ["deposit", "fxDeposit", "zaikei"] },
  { label: "まだ分けていない", color: "#ddd6e8", kinds: ["pooled"] },
  { label: "iDeCo・企業型DC", color: "#a8c59e", kinds: ["ideco", "corporateDc"] },
  { label: "NISA", color: "#8ea7d5", kinds: ["nisa", "childNisa", "juniorNisa", "legacyNisa"] },
  { label: "課税口座など", color: "#e2cd9b", kinds: ["taxable", "esop", "smallBusinessMutualAid", "cryptoAsset"] },
];
const NOT_FINANCIAL_KINDS = new Set(["realEstate", "insurance", "car", "otherAsset"]);
const kindOfRow = (row: string): string | null => (row.startsWith("cf.balance.account.") ? row.slice("cf.balance.account.".length) : null);

/** 何歳まで持つか（尽きる年の前の年。尽きなければ表の最後の年）の文 */
function lastsText(ctx: Ctx, r: EngineOutput): string {
  if (ctx.self === undefined || ctx.years.length === 0) return "";
  const dep = depletionYear(r, ctx.years);
  return `${ageInYear(ctx.self.member, dep === null ? (ctx.years.at(-1) as number) : dep - 1)}歳まで持つ`;
}

/** その年の口座ごとの内訳（0以下は除く） */
function accountMix(r: EngineOutput, year: number): ColoredAmount[] {
  return INVEST_GROUPS.map((g) => ({
    label: g.label,
    color: g.color,
    amount: r.table.filter((c) => c.year === year && c.amount > 0 && g.kinds.includes(kindOfRow(c.row) ?? "")).reduce((x, c) => x + c.amount, 0),
  })).filter((x) => x.amount > 0);
}

function investment(ctx: Ctx): InvestmentView | null {
  const m = ctx.bundle.investment;
  if (m === undefined) return null;
  const p = ctx.bundle.proposal.result;
  const accounts = INVEST_GROUPS.map((g) => ({
    label: g.label,
    color: g.color,
    values: ctx.years.map((y) => Math.max(0, p.table.filter((c) => c.year === y && g.kinds.includes(kindOfRow(c.row) ?? "") && !NOT_FINANCIAL_KINDS.has(kindOfRow(c.row) ?? "")).reduce((x, c) => x + c.amount, 0))),
  })).filter((x) => x.values.some((v) => v > 0));
  const year = ctx.years.includes(m.donutYear) ? m.donutYear : (ctx.years.at(-1) ?? m.donutYear);
  return {
    method: m.method,
    condition: m.condition,
    lasts: { current: lastsText(ctx, ctx.bundle.current.result), proposal: lastsText(ctx, p) },
    periods: { ...m.periods, steps: m.periods.steps.map((x) => ({ ...x })) },
    accounts,
    donut: { year, label: pointLabel(ctx, year), current: accountMix(ctx.bundle.current.result, year), proposal: accountMix(p, year) },
  };
}

function marketDrop(ctx: Ctx): MarketDropView | null {
  const st = ctx.bundle.investment?.stress;
  if (st === undefined || st.length === 0) return null;
  return {
    proposal: seriesOf(financialOf(ctx.bundle.proposal.result), ctx.years),
    lasts: lastsText(ctx, ctx.bundle.proposal.result),
    lines: st.map((x) => ({ label: x.label, lasts: lastsText(ctx, x.run.result), values: seriesOf(financialOf(x.run.result), ctx.years) })),
  };
}

/** お金の3つの分け方（提案のプランの今の時点。説明用の図。0032）。出せないときは null */
function moneyThreeOf(ctx: Ctx): MoneyThreeModel | null {
  try {
    return moneyThreeModel({ req: ctx.bundle.proposal.request, table: ctx.bundle.proposal.result.table, settings: ctx.bundle.moneyThree ?? DEFAULT_MONEY_THREE });
  } catch {
    return null;
  }
}

// ---- 住まい以外の不動産の物件ごとの数字（独自帳票の材料。0009 の追記）----

const STRUCTURE_LABEL: Record<string, string> = { wood: "木造", lightSteel: "軽量鉄骨造", steel: "重量鉄骨造", rc: "鉄筋コンクリート造" };

/**
 * 1つの案の物件ごとの数字。評価額・不動産所得の内訳・売却はエンジンの要約（asset.realEstate の出力）、家賃収入・経費・借入の残高と返済は
 * 表のマス（物の ID ごと）から写す。足し算は年ごと・行ごとだけで、計算し直さない
 */
export function realEstateOf(run: Run): RealEstateProperty[] {
  const req = run.request;
  const years = displayYears(req);
  const details: readonly RealEstateDetail[] = run.result.summary.realEstate ?? [];
  const accounts = req.input.household.accounts ?? [];
  const debts = req.input.household.debts ?? [];
  const rs = roles(req);
  // 表のマスを物の ID・年ごとに集める
  const cells = new Map<string, TableCell[]>();
  for (const c of run.result.table) {
    if (c.object === undefined) continue;
    const xs = cells.get(c.object);
    if (xs === undefined) cells.set(c.object, [c]);
    else xs.push(c);
  }
  const sumOf = (ids: readonly string[], pred: (c: TableCell) => boolean) => {
    const out = new Map<number, number>();
    for (const id of ids) for (const c of cells.get(id) ?? []) if (pred(c)) out.set(c.year, (out.get(c.year) ?? 0) + c.amount);
    return out;
  };
  return details.map((d, i) => {
    const a = accounts.find((x) => x.id === d.object);
    const p = a?.property;
    const owner = rs.find((r) => r.member.id === d.owner);
    const loans = debts.filter((x) => x.property === d.object).map((x) => x.id);
    const rent = sumOf([d.object], (c) => c.row === "cf.income.other.rental");
    const expenses = sumOf([d.object], (c) => c.row === "cf.expense.other.realEstate");
    const loanBalance = sumOf(loans, (c) => under(c.row, "cf.balance.debt"));
    const loanRepayment = sumOf(loans, (c) => under(c.row, "cf.expense"));
    const valueOf = new Map(d.years.map((e) => [e.year, e]));
    const incomeOf = new Map(d.income.map((e) => [e.year, e]));
    const rows = years.map((y) => {
      const v = valueOf.get(y);
      const t = incomeOf.get(y);
      const r = rent.get(y) ?? 0;
      const e = expenses.get(y) ?? 0;
      const pay = loanRepayment.get(y) ?? 0;
      return {
        year: y,
        held: v !== undefined,
        value: v === undefined ? null : { land: v.land, building: v.building, total: v.value },
        rent: r,
        expenses: e,
        depreciation: t?.depreciation ?? null,
        interest: t?.interest ?? null,
        landInterest: t?.landInterest ?? null,
        income: t?.income ?? null,
        loanBalance: loanBalance.get(y) ?? 0,
        loanRepayment: pay,
        cashAfterLoan: r - e - pay,
      };
    });
    const sum = (k: "rent" | "expenses" | "loanRepayment" | "cashAfterLoan") => rows.reduce((s, x) => s + x[k], 0);
    const structure = p?.structure ?? "wood";
    const named = rentalNameOf(req, d.object);
    return {
      key: `property${i + 1}`,
      label: `不動産${i + 1}`,
      name: named.name,
      kind: named.kind,
      owner: owner === undefined ? null : { key: owner.key, label: owner.label },
      use: p?.rental !== undefined ? "rental" : "held",
      structure: { key: structure, label: STRUCTURE_LABEL[structure] ?? structure },
      builtYear: p?.builtYear ?? null,
      acquisition: p?.acquisition?.price === undefined ? null : { price: p.acquisition.price, month: p.acquisition.at },
      years: rows,
      totals: { rent: sum("rent"), expenses: sum("expenses"), loanRepayment: sum("loanRepayment"), cashAfterLoan: sum("cashAfterLoan") },
      sale: d.sale === null ? null : { month: d.sale.ym, value: d.sale.value, price: d.sale.price, costs: d.sale.costs, proceeds: d.sale.proceeds, tax: null },
    };
  });
}

function realEstate(ctx: Ctx): RealEstateByPlan {
  const c = ctx.bundle.comparison;
  return {
    current: realEstateOf(ctx.bundle.current),
    proposal: realEstateOf(ctx.bundle.proposal),
    plans: c === undefined || c.plans.length < 2 ? [] : c.plans.slice(0, 6).map((p) => ({ letter: p.letter, name: p.name, properties: realEstateOf(p.run) })),
  };
}

// ---- 収益不動産のまとめ（公式の帳票の章。提案のプランの貸している物件。0082）----

const RENTAL_KIND_LABEL: Record<string, string> = {
  condo: "区分マンション",
  apartment: "一棟アパート",
  mansion: "一棟マンション",
  house: "戸建て",
  commercial: "店舗/事務所",
  parking: "駐車場",
  land: "貸している土地",
  lodging: "民泊・宿",
};

/** 物件名（入れていなければ「物件1」。収益不動産の物件の並びの番号）と種類。提案書の PDF には物件名を載せる（所在地・メモは載せない。0082） */
function rentalNameOf(req: EngineRequest, object: string): { name: string | null; label: string; kind: { key: string; label: string } | null } {
  const props = (req.input.household.accounts ?? []).filter((a) => a.kind === "realEstate" && a.property !== undefined);
  const i = props.findIndex((a) => a.id === object);
  const p = props[i]?.property as { name?: string; kind?: string } | undefined;
  const name = p?.name !== undefined && p.name.trim() !== "" ? p.name.trim() : null;
  const kind = p?.kind === undefined ? null : { key: p.kind, label: RENTAL_KIND_LABEL[p.kind] ?? p.kind };
  return { name, label: name ?? `物件${i + 1}`, kind };
}

/** 減価償却を確定申告の数字から引き継いだ年（未償却残高と年間の償却費の両方がそろった部分があるときだけ。エンジンと同じ。0126） */
function carryFrom(p: { depreciationCarryover?: { year?: number; building?: { book?: number; annual?: number }; equipment?: { book?: number; annual?: number } } } | undefined): number | null {
  const c = p?.depreciationCarryover;
  if (c?.year === undefined) return null;
  return [c.building, c.equipment].some((x) => x?.book !== undefined && x.annual !== undefined) ? c.year : null;
}

/** 月の手残り（年の手残り÷貸している月数。0の側へ切り捨て。画面と同じ） */
const monthlyOf = (v: number, months: number): number => (months > 0 ? Math.trunc(v / months) : 0);

/** actual: 今の実際の家賃収入で入れた物件（表面利回りは今の収入での利回り、損益分岐の入居率は「—」。画面と同じ。0126） */
function rentalMetrics(y: RealEstateAnalysisYear | undefined, lodging: boolean, actual = false): RentalMetrics | null {
  if (y === undefined) return null;
  return {
    year: y.year,
    grossYield: lodging ? "—" : actual ? pctText(y.currentYield) : pctText(y.grossYield),
    netYield: pctText(y.netYield),
    breakEven: actual ? "—" : pctText(y.breakEven),
    repaymentRatio: pctText(y.repaymentRatio),
    dscr: timesText(y.dscr),
    ltv: pctText(y.ltv),
    ccr: pctText(y.ccr),
    monthlyBeforeTax: monthlyOf(y.cashBeforeTax, y.months),
    monthlyAfterTax: monthlyOf(y.cashAfterTax, y.months),
    equity: y.equity,
    unrealizedGain: y.unrealizedGain ?? null,
    age: y.age,
    remainingLife: y.remainingLife,
    lodging: y.lodging === undefined ? null : { occupancy: pctText(y.lodging.occupancy), nightly: y.lodging.nightly, days: y.lodging.days, sales: y.lodging.sales },
  };
}

const rentalRow = (y: RealEstateAnalysisAmounts, deadCross: number | null): RentalYearRow => ({
  year: y.year,
  rent: y.rent,
  expenses: y.expenses,
  repairs: y.repairs,
  depreciation: y.depreciation,
  interest: y.interest,
  income: y.income,
  repayment: y.repayment,
  cashBeforeTax: y.cashBeforeTax,
  tax: y.tax,
  cashAfterTax: y.cashAfterTax,
  loanBalance: y.loanBalance,
  value: y.value,
  deadCross: deadCross === y.year,
});

function rental(ctx: Ctx): RentalView | null {
  const run = ctx.bundle.proposal;
  const a = run.result.summary.realEstateAnalysis;
  if (a === undefined || a.properties.length === 0) return null;
  const req = run.request;
  const shown = new Set(ctx.years);
  const pointYear = ctx.years[0] ?? ctx.baseYear;
  const details = run.result.summary.realEstate ?? [];
  const accounts = req.input.household.accounts ?? [];
  const endYear = ctx.years.at(-1) ?? req.input.endYear;
  const properties: RentalPropertyView[] = a.properties.map((p) => {
    const i = details.findIndex((d) => d.object === p.object);
    const acc = accounts.find((x) => x.id === p.object);
    const prop = acc?.property;
    const owner = ctx.rs.find((r) => r.member.id === p.owner);
    const structure = prop?.structure ?? "wood";
    const n = rentalNameOf(req, p.object);
    const years = p.years.filter((y) => shown.has(y.year));
    const at = years.find((y) => y.year === pointYear && y.months > 0) ?? years.find((y) => y.months > 0);
    const sc = ctx.bundle.rentalSale?.find((x) => x.object === p.object);
    const cmp = sc === undefined ? null : saleCompareOf(p.object, endYear, sc.variants.map((v) => v.variant), sc.variants.map((v) => v.run.result as unknown as SaleResult));
    return {
      key: `property${(i < 0 ? 0 : i) + 1}`,
      label: n.label,
      kind: n.kind,
      owner: owner === undefined ? null : { key: owner.key, label: owner.label },
      structure: { key: structure, label: STRUCTURE_LABEL[structure] ?? structure },
      builtYear: p.builtYear,
      acquisition: p.acquisition === null || prop?.acquisition === undefined ? null : { month: prop.acquisition.at, total: p.acquisition.total, costs: p.acquisition.costs, equity: p.acquisition.equity ?? null },
      legalLife: p.legalLife,
      depreciationEnd: { ...p.depreciationEnd },
      depreciationEndText: depreciationEndText({ ...p, sells: p.exit !== null, baseYear: ctx.baseYear }),
      deadCross: p.deadCross !== null && p.deadCross <= endYear ? p.deadCross : null,
      deadCrossNow: p.deadCross !== null && p.deadCross <= ctx.baseYear,
      lodging: p.lodging,
      ...(p.rentBy === "actual" ? { actualRent: true } : {}),
      ...(carryFrom(prop) !== null ? { depreciationFrom: carryFrom(prop) as number } : {}),
      point: rentalMetrics(at, p.lodging, p.rentBy === "actual"),
      // 計算の最初の年から上回っている（もう上回っている）ときは、表の行に印を付けない（画面と同じ）
      years: years.map((y) => rentalRow(y, p.deadCross !== null && p.deadCross > ctx.baseYear ? p.deadCross : null)),
      exit: p.exit === null ? null : { month: p.exit.ym, price: p.exit.price, costs: p.exit.costs, proceeds: p.exit.proceeds, loanPayoff: p.exit.loanPayoff, tax: p.exit.tax, net: p.exit.net },
      saleCompare: cmp === null || cmp.rows.length < 2 ? null : { endYear: cmp.endYear, rows: cmp.rows.map((r) => ({ label: r.label, current: r.current, net: r.net, financialEnd: r.financialEnd, diff: r.diff, equityEnd: r.equityEnd })) },
    };
  });
  let total: RentalView["total"] = null;
  if (a.properties.length >= 2) {
    const ty = a.total.filter((y) => shown.has(y.year));
    const t = ty.find((y) => y.year === pointYear) ?? ty[0];
    // 合計の月の手残りは物件ごとの月の手残り（円未満を切り捨てた、物件の行に出す額）の合計（画面と同じ）。
    // 端数を足してから切り捨てると、物件の行の合計と合計の行が1円ずれるため
    const monthly = (k: "cashBeforeTax" | "cashAfterTax") =>
      a.properties.reduce((s, p) => {
        const y = p.years.find((x) => x.year === t?.year);
        return y === undefined || y.months === 0 ? s : s + monthlyOf(y[k], y.months);
      }, 0);
    total = {
      point:
        t === undefined
          ? null
          : { year: t.year, grossYield: pctText(t.grossYield), netYield: pctText(t.netYield), breakEven: pctText(t.breakEven), repaymentRatio: pctText(t.repaymentRatio), dscr: timesText(t.dscr), ltv: pctText(t.ltv), ccr: pctText(t.ccr), monthlyBeforeTax: monthly("cashBeforeTax"), monthlyAfterTax: monthly("cashAfterTax"), equity: t.equity, unrealizedGain: t.unrealizedGain ?? null, age: null, remainingLife: null, lodging: null },
      years: ty.map((y) => rentalRow(y, null)),
    };
  }
  return { pointYear, properties, total };
}

// ---- 前回からの変化（0286） ----

/** 章の見出しの既定 */
export const DEFAULT_REVIEW_TITLE = "前回からの変化";

/** 1つの計算の主な数字（前回・今回のそれぞれの表の年で読む） */
interface ReviewFigures {
  target: { year: number; amount: Yen } | null;
  peak: { year: number; amount: Yen } | null;
  retiredMin: { year: number; amount: Yen } | null;
  /** 資金が尽きる年（尽きなければ null） */
  depletion: number | null;
}

/** 退職の後の最低残高を見始める年: 本人の退職の月の年（終わりの無い働き方なら65歳の年） */
function retiredFromYear(req: EngineRequest, self: Member): number {
  const m = retirementMonth(req, self);
  return m !== null ? parseYm(m).y : parseYm(self.birth.birthYearMonth).y + 65;
}

function reviewFigures(run: Run, targetAge: number | undefined): ReviewFigures {
  const years = displayYears(run.request);
  const fin = financialOf(run.result);
  const self = roles(run.request).find((r) => r.key === "self")?.member;
  const at = (y: number) => ({ year: y, amount: fin.get(y) ?? 0 });
  const last = years.at(-1);
  let target: ReviewFigures["target"] = null;
  if (last !== undefined) {
    const ty = self !== undefined && targetAge !== undefined ? Math.min(last, Math.max(years[0] as number, parseYm(self.birth.birthYearMonth).y + targetAge)) : last;
    target = at(ty);
  }
  let peak: ReviewFigures["peak"] = null;
  for (const y of years) if (peak === null || (fin.get(y) ?? 0) > peak.amount) peak = at(y);
  let retiredMin: ReviewFigures["retiredMin"] = null;
  if (self !== undefined) {
    const from = retiredFromYear(run.request, self);
    for (const y of years) if (y >= from && (retiredMin === null || (fin.get(y) ?? 0) < retiredMin.amount)) retiredMin = at(y);
  }
  return { target, peak, retiredMin, depletion: depletionYear(run.result, years) };
}

/** 金額の変化の言葉（万円に丸めて同じなら変わらない。良し悪しは言わない） */
function amountChange(diff: number): string {
  const v = Math.round(Math.abs(diff) / 10000);
  if (v === 0) return "変わりません";
  return `${group(v)}万円${diff > 0 ? "増えました" : "減りました"}`;
}

/** 必要保障額（計算基準年の翌年に亡くなった場合の、金融資産を差し引いた額。提案書の万一のときと同じ年。その年が無ければ最初の年）。大人ごと */
function protectionFirst(run: Run | undefined): Map<string, { year: number; amount: Yen }> {
  const out = new Map<string, { year: number; amount: Yen }>();
  if (run === undefined) return out;
  const next = parseYm(run.request.input.baseMonth).y + 1;
  for (const m of run.result.protection?.members ?? []) {
    const y = m.years.find((x) => x.year === next) ?? m.years[0];
    if (y !== undefined) out.set(m.member, { year: y.year, amount: Math.max(0, y.needWithAssets) });
  }
  return out;
}

const manRound = (yen: number): string => `${yen < 0 ? "▲" : ""}${group(Math.round(Math.abs(yen) / 10000))}万円`;

function review(ctx: Ctx): ReviewView | null {
  const rv = ctx.bundle.review;
  if (rv === undefined) return null;
  const prev = rv.previous;
  const now = ctx.bundle.current;
  const age = ctx.bundle.targetAge;
  const a = reviewFigures(prev, age);
  const b = reviewFigures(now, age);
  const selfOf = (run: Run) => roles(run.request).find((r) => r.key === "self");
  const sp = selfOf(prev);
  const sn = selfOf(now);
  // 時点の呼び方（ご本人58歳（2045年））。本人がいなければ年だけ
  const label = (r: Role | undefined, y: number) => (r !== undefined ? `${r.label}${ageInYear(r.member, y)}歳（${y}年）` : `${y}年`);
  const ageOf = (r: Role | undefined, y: number | null) => (y === null || r === undefined ? null : ageInYear(r.member, y));
  const metrics: ReviewMetric[] = [];
  const money = (key: string, title: string, x: { year: number; amount: Yen } | null, y: { year: number; amount: Yen } | null, withPoint: boolean) => {
    if (x === null && y === null) return;
    const diff = x !== null && y !== null ? y.amount - x.amount : null;
    metrics.push({
      key,
      label: title,
      unit: "yen",
      before: x?.amount ?? null,
      after: y?.amount ?? null,
      beforeNote: withPoint && x !== null ? label(sp, x.year) : null,
      afterNote: withPoint && y !== null ? label(sn, y.year) : null,
      diff,
      change: diff === null ? "—" : amountChange(diff),
    });
  };
  const targetTitle = sn !== undefined && b.target !== null ? `${sn.label}${ageInYear(sn.member, b.target.year)}歳の時の金融資産` : "表の最後の年の金融資産";
  money("target", targetTitle, a.target, b.target, false);
  money("peak", "いちばん多い時の金融資産", a.peak, b.peak, true);
  money("retiredMin", "退職後でいちばん少ない金融資産", a.retiredMin, b.retiredMin, true);
  // 資金が尽きる年齢（尽きない見通しは null）
  const da = ageOf(sp, a.depletion);
  const db = ageOf(sn, b.depletion);
  const dChange =
    a.depletion === null && b.depletion === null
      ? "どちらも尽きない見通しです"
      : a.depletion !== null && b.depletion === null
        ? "尽きない見通しになりました"
        : a.depletion === null && b.depletion !== null
          ? "尽きる見通しになりました"
          : (b.depletion as number) === (a.depletion as number)
            ? "変わりません"
            : (b.depletion as number) > (a.depletion as number)
              ? `${(b.depletion as number) - (a.depletion as number)}年遅くなりました`
              : `${(a.depletion as number) - (b.depletion as number)}年早くなりました`;
  metrics.push({
    key: "depletion",
    label: "資金が尽きる年齢",
    unit: "age",
    before: da,
    after: db,
    beforeNote: a.depletion !== null ? `${a.depletion}年` : null,
    afterNote: b.depletion !== null ? `${b.depletion}年` : null,
    diff: a.depletion !== null && b.depletion !== null ? b.depletion - a.depletion : null,
    change: dChange,
  });
  // 必要保障額（大人ごと。前回と今回の両方で計算できた人。どちらも0の人は省く）
  const pa = protectionFirst(rv.protection?.previous);
  const pb = protectionFirst(rv.protection?.now);
  for (const r of roles(now.request).filter((x) => x.key === "self" || x.key === "spouse")) {
    const x = pa.get(r.member.id);
    const y = pb.get(r.member.id);
    // 前回も今回も0（保障が要らない）の人は載せない
    if (x === undefined || y === undefined || (x.amount === 0 && y.amount === 0)) continue;
    metrics.push({
      key: `protection:${r.key}`,
      label: `${r.label}に万一のときの必要保障額`,
      unit: "yen",
      before: x.amount,
      after: y.amount,
      beforeNote: `${x.year}年に亡くなった場合`,
      afterNote: `${y.year}年に亡くなった場合`,
      diff: y.amount - x.amount,
      change: amountChange(y.amount - x.amount),
    });
  }
  // 金融資産の推移を重ねる年: 今回の表の年のうち、前回の計算にもある年
  const prevYears = new Set(displayYears(prev.request));
  const years = ctx.years.filter((y) => prevYears.has(y));
  const fa = financialOf(prev.result);
  const fb = financialOf(now.result);
  // 章の頭の一言: FP が書いた文があればそれ。無ければ、資金が尽きるかの変化 → 尽きる年齢の変化 → 目標の年齢の金融資産の変化
  let headline = rv.headline?.trim() ?? "";
  if (headline === "") {
    if (a.depletion !== null && b.depletion === null) headline = `前回は${da ?? a.depletion}歳で資金が尽きる見通しでしたが、今回は尽きない見通しになりました。`;
    else if (a.depletion === null && b.depletion !== null) headline = `今回の見通しでは、${db ?? b.depletion}歳で資金が尽きます（前回は尽きない見通しでした）。`;
    else if (a.depletion !== null && b.depletion !== null && a.depletion !== b.depletion) {
      const n = b.depletion - a.depletion;
      headline = `資金が尽きる年齢が、前回の${da ?? a.depletion}歳から${db ?? b.depletion}歳へ、${Math.abs(n)}年${n > 0 ? "遅く" : "早く"}なりました。`;
    } else if (a.target !== null && b.target !== null) {
      const d = b.target.amount - a.target.amount;
      const what = sn !== undefined ? `${sn.label}${ageInYear(sn.member, b.target.year)}歳の時の金融資産の見通し` : "金融資産の見通し";
      const v = Math.round(Math.abs(d) / 10000);
      headline = v === 0 ? `${what}は、前回とほぼ変わりません（${manRound(b.target.amount)}）。` : `${what}が、前回より${group(v)}万円${d > 0 ? "増えました" : "減りました"}（${manRound(a.target.amount)} → ${manRound(b.target.amount)}）。`;
    }
  }
  const title = rv.title?.trim() ?? "";
  return {
    title: title === "" ? DEFAULT_REVIEW_TITLE : title,
    previousOn: rv.previousOn,
    previousBaseMonthLabel: monthLabel(prev.request.input.baseMonth),
    headline,
    metrics,
    years,
    assets: { previous: years.map((y) => fa.get(y) ?? 0), now: years.map((y) => fb.get(y) ?? 0) },
    changes: rv.changes.map((c) => ({ group: c.group, label: c.label, before: c.before, after: c.after, comment: c.comment === null || c.comment.trim() === "" ? null : c.comment.trim() })),
    message: rv.message === null || rv.message.trim() === "" ? null : rv.message.trim(),
  };
}

/** 表に載る年が1つも無い（表の最後の年が計算基準の年で、計算基準月が年の途中）ときの符号。帳票は年の並びが空でないことを前提にしている */
export const E_REPORT_NO_YEARS = "E_REPORT_NO_YEARS";

export function buildProposalInput(bundle: ProposalBundle): ProposalInput {
  const req = bundle.proposal.request;
  const years = displayYears(req);
  if (years.length === 0) throw new Error(E_REPORT_NO_YEARS);
  const rs = roles(req);
  const self = rs.find((r) => r.key === "self");
  const lastYear = years.at(-1) ?? req.input.endYear;
  // 目標の年: 本人のその年齢の年。今より前の年齢（保存した表示の設定・別の世帯で選んだ年齢が残っていたとき）は表の最初の年、
  // 表の最後の年より後は表の最後の年（アプリの present.ts の targetYearOf と同じ。表に無い年を引くと「0円」になるため）
  const targetYear = self !== undefined && bundle.targetAge !== undefined ? Math.min(lastYear, Math.max(years[0] as number, parseYm(self.member.birth.birthYearMonth).y + bundle.targetAge)) : lastYear;
  const baseYear = parseYm(req.input.baseMonth).y;
  const ctx: Ctx = { bundle, years, rs, self, baseYear, target: { year: targetYear, label: "" } };
  ctx.target = { year: targetYear, label: pointLabel(ctx, targetYear) };
  const current = outcome(ctx, bundle.current);
  const proposal = outcome(ctx, bundle.proposal);
  const input: ProposalInput = {
    format: PROPOSAL_INPUT_FORMAT,
    version: PROPOSAL_INPUT_VERSION,
    document: { title: bundle.document.title ?? "ライフプランのご提案", issuedOn: bundle.document.issuedOn, preparedBy: bundle.document.preparedBy ?? null },
    basis: { baseMonth: req.input.baseMonth, baseMonthLabel: monthLabel(req.input.baseMonth), years },
    // 世帯の外の家族（介護・親で足した親・祖父母など）は家族の行に出さない（「ご家族 92歳」が並ぶため。アプリの結果のタブと同じ）
    members: rs.filter((r) => r.member.outside === undefined).map((r) => ({ key: r.key, label: r.label, ageAtBase: ageAt(r.member, req.input.baseMonth), ages: years.map((y) => (presentIn(ctx, r, y) ? ageInYear(r.member, y) : null)) })),
    assumptions: assumptions(ctx),
    summary: {
      target: ctx.target,
      current,
      proposal,
      diffAtTarget: proposal.financialAtTarget - current.financialAtTarget,
      depletionShift: current.depletion !== null && proposal.depletion !== null ? proposal.depletion.year - current.depletion.year : null,
    },
    basics: basics(ctx),
    events: events(ctx),
    dreams: dreams(ctx),
    cashflow: { current: cashflowTable(bundle.current, years, "キャッシュフロー表（現状）", bundle.names), proposal: cashflowTable(bundle.proposal, years, "キャッシュフロー表（提案）", bundle.names), keyYears: keyYears(ctx) },
    assets: { current: seriesOf(financialOf(bundle.current.result), years), proposal: seriesOf(financialOf(bundle.proposal.result), years) },
    balanceSheet: balanceSheet(ctx),
    education: education(ctx),
    housingLoan: housingLoan(ctx),
    retirement: retirement(ctx),
    contingency: contingency(ctx),
    insurance: insurance(ctx),
    changes: changes(ctx, current, proposal),
    comparison: comparison(ctx),
    investment: investment(ctx),
    marketDrop: marketDrop(ctx),
    moneyThree: moneyThreeOf(ctx),
    extensions: extensionsOf(ctx),
    realEstate: realEstate(ctx),
    rental: rental(ctx),
    review: review(ctx),
    layout: { ...DEFAULT_LAYOUT, ...bundle.layout },
  };
  return bundle.chapters !== undefined ? selectChapters(input, bundle.chapters) : input;
}
