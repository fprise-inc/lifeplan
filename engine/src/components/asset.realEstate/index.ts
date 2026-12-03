// 住まい以外の不動産（不動産の器のうち中身 property を入れたもの）の評価額・家賃収入・経費・不動産所得・売却（0028）。
// - 評価額: 器の時価（asOf の時点の土地と建物の合計）を土地の割合（property.landShare → 前提 realEstateValuation.landShare → 目安 0.3。目安を
//   使ったら知らせ N_DEFAULT_USED）で分け、持ち家と同じ決まり（0025 の2。sdk の landBuildingValuer）で、土地は上昇率（器の valueGrowth →
//   前提 landGrowth → 物価上昇率）、建物は構造の耐用年数で定額で減らす。建った年の省略は取得の年（取得も無ければ時価の時点の年＝新築）
// - 家賃収入（cf.income.other.rental）: 貸している月ごとに、満室時の家賃（月額）×(1−空室率)。家賃は貸し始めの年（計算基準年より前なら
//   計算基準年）の額で、その後の年は家賃の変化率で動かす（省略は0）
// - 経費（cf.expense.other.realEstate）: 年額（持っている間。12か月に分ける。変化率の省略は0）と、受け取る家賃×割合（管理委託料など）の合計
// - 不動産所得（年ごと。名義の人。tax.totalIncome が合計所得金額に入れる）＝家賃収入−経費（貸している月の分）−減価償却費−借入の利息
//   - 減価償却費: 建物の取得価額（取得価額×(1−土地の割合)）×定額法の償却率（1÷耐用年数を小数3桁に切り上げ）。耐用年数は法定（木造22・
//     軽量鉄骨19・重量鉄骨34・鉄筋コンクリート47年）、中古（建った年が取得の年より前）は簡便法（経過年数を年で数え、全部過ぎていれば法定×0.2、
//     一部なら法定−経過＋経過×0.2。端数は切り捨て、2年未満は2年）。貸し始め（取得の月が後ならその月）から貸している月数で月割りし、
//     帳簿の残りが1円になるまで。取得の入力が無ければ減価償却費を入れない（知らせ N_INPUT_REQUIRED）
//   - 借入の利息: この不動産を指す負債（debt.property）の年ごとの利息（debt.schedule）の、貸している月数の分。土地の取得のための分（借入額の
//     うち建物の取得価額を超える分の割合。借入は建物から先に充てたとみなす）を landInterest として添える（損失のときに引けない分。tax.totalIncome）
// - 売却（property.sale）: その月に、売却価格（省略はその年の評価額）から売却の費用（割合 sale.costRate → 前提 saleCostRate → 目安 0.04）を
//   引いた手取りを、名義の人の一時金の収入（cf.income.lumpSum.realEstateSale）にする。売った年の年末には持っていない。貸すのは前の月まで。
//   譲渡所得の税は tax.realEstateSale（改訂5）。借入の残りは、売ったときにローンを返す（sale.repayLoan。省略は返す）なら debt.schedule が売る月に返す
// - 段階と例外の年（改訂2。0040）: 家賃（月ごと）と経費の年額（年ごと）に、元の額の代わりに段の額（割合の段は元の額×割合）を使い、
//   同じ変化率をそのまま重ねる（家賃は貸し始めの年〔計算基準年より前なら計算基準年〕から、経費は計算基準年からの年数）。例外の年は、その年だけ
//   例外の額（元の額と同じ基準。変化率は重ねる。0円はその年に受け取らない・払わない）。家賃に対する割合の経費は、受け取る家賃に掛ける
// - 改訂3（0039）: 持ち始める時点（property.holdFrom。相続・贈与で受け取る不動産）。その月から評価額（その年の年末から）・家賃収入・経費・
//   減価償却に入れる。受け取るときの支払いは無い（買うなら住まいの購入か出るお金の行で入れる）。時価は asOf の時点の額で、上昇率で動かす
// - 改訂4（0080。お金の欄）: どれも任意の欄で、入れなければ今までと同じ結果
//   - 取得価額の内訳（acquisition.parts: 土地・建物・建物附属設備）: 入れたら土地の割合より優先して取得価額を分ける（減価償却・土地の利息の分）。
//     評価額の土地の割合は、入れた土地の割合 → 内訳の土地の割合 → 前提 → 目安の順。建物附属設備は別の耐用年数（acquisition.equipmentLife。
//     省略は法定15年で、中古は建物と同じ経過年数の簡便法）の定額法で、建物と同じく貸し始めから月割り・1円まで
//   - 取得時の諸費用（acquisition.costs）: 建物と建物附属設備の分（取得価額の比で分け、円未満切り捨て）を償却の基に足す（税の上は取得価額に
//     含める扱い）。土地の分は償却しない。自己資金（acquisition.equity）は計算に使わない（分析の数字のために持つ）
//   - 家賃以外の月の収入（rental.commonFee 共益費・parking 駐車場・otherMonthly その他）: 家賃と同じ空室の割合・変化率で、段階・例外の年は
//     当てない。家賃に対する割合の経費は、家賃とこれらの合計に掛ける。礼金・更新料の年あたりの見込み（rental.keyMoney）は12か月に分けて
//     貸している月に受け取る（空室の割合は掛けない。変化率は家賃と同じ。割合の経費は掛けない）
//   - 経費の費目（expenses.items）: 1つでも入れたら、年額（expenses.annual）の代わりにその合計を年額にする（段階・例外の年・変化率はその合計に当てる）
//   - 大きな修繕（repairs）: その月に一時の支出（cf.expense.other.realEstate、計算式ID asset.realEstate.repair）。貸している月なら、全額を
//     その年の経費にする（資本的支出として償却する扱いはしない。知らせ N_ASSUMED realEstate.repairExpensed）
//   - 民泊・宿（lodging）: 売上は「1泊の単価×稼働率×営業日数」（salesBy night）か「月の売上の見込み」（rental.monthly）。住宅宿泊事業は
//     営業日数を年180日までにする（超えたら知らせ N_LIMIT_APPLIED）。空室の割合・家賃以外の月の収入・礼金は使わない。仲介サイトの手数料
//     （lodging.platformRate）は家賃に対する割合の経費（運営代行など）に足す。売上が年1,000万円を超えても消費税は計算しない
//     （知らせ N_NOT_SUPPORTED realEstate.consumptionTax）
// - 改訂5・約束の版 1.1（0081。税と出口）: どれも任意の欄・任意の出力で、売却の予定と民泊・宿の無い物件の結果は同じ
//   - 民泊・宿の所得の区分（lodging.incomeKind。省略は営業の形から: 旅館業は事業所得、住宅宿泊事業・特区民泊・営業の形なしは雑所得）を
//     出力の incomeKind に出す（不動産所得なら出さない）。内訳の計算（減価償却・利息）は同じ。事業所得なら個人事業税は計算しない
//     （知らせ N_NOT_SUPPORTED realEstate.businessTax）。今までの「不動産所得として計算」の知らせ（realEstate.lodgingIncome）はやめた
//   - 事業的規模の目安に数える室数・棟数（units）: 不動産所得の物件で、区分マンションは1室、一棟アパート・一棟マンション・店舗/事務所・
//     民泊・宿は戸数（省略は1）室、戸建ては1棟。駐車場・貸している土地・種類なしは数えない（数えるものが無ければ出さない。
//     tax.totalIncome が名義の人ごとに足す）
//   - 売却の譲渡所得の内訳: 取得費＝取得価額（内訳があれば内訳の合計）＋取得時の諸費用−建物と建物附属設備の減価償却の累計（売る前の月まで）。
//     概算取得費（売却価格×incomeTax.landBuilding.estimatedCostRate）のほうが大きければそれ。取得の入力が無ければ概算取得費（知らせ
//     N_ASSUMED realEstate.saleEstimatedCost）で、所有期間は長期とみなす（知らせ N_ASSUMED realEstate.saleHoldingLong）。
//     所有期間は、取得の年が売った年の（holdingYears＋1）年前以前なら長期（売った年の1月1日に5年を超える。月の端数は年で数えると同じ）。
//     貸していない期間（取得から貸し始めまで・貸し終わりから売るまでが12か月以上、または貸していない物件）の建物の減価（非業務用の償却）は
//     引かない（知らせ N_NOT_SUPPORTED realEstate.saleNonBusinessPeriod。0028 の未対応のまま）
// - 改訂6・約束の版 1.2（分析の数字の材料。計算は変えない）: 任意の出力 cash（計算基準年から、持っている年ごとの、表に載る月〔計算基準月から〕の
//   貸している月数・満室のときの収入〔家賃と家賃以外の月の収入の空室を見込む前の額。礼金・更新料は入れない。民泊・宿は「1泊の単価×営業日数」
//   で売上を入れたときだけ、稼働率100%の売上〕・受け取った収入〔家賃収入の行と同じ〕・経費〔大きな修繕を除く〕・大きな修繕）と facts（取得価額の
//   合計・取得時の諸費用・自己資金、建った年、法定耐用年数、建物と建物附属設備の減価償却が終わる年〔表の期間の後でも数える〕、民泊・宿の
//   1泊の単価・稼働率・営業日数）。asset.realEstateAnalysis が読む
// - 改訂7・約束の版 1.3（建物の無い種類・帳簿価額・貸し続けたときの償却の終わり）:
//   - 種類（property.kind）が貸している土地（land）・駐車場（parking）なら、土地の割合の省略は 1（取得価額も評価額も全部土地。前提の土地の割合・
//     内訳の土地の割合・目安は使わず、目安の知らせ N_DEFAULT_USED も出さない）。建物の減価償却は無い。土地の割合・取得価額の内訳の建物を入れて
//     あれば、今までどおりその値で分ける（黙って変えない。画面が知らせる）。駐車場の舗装・機械式駐車設備などは、取得価額の内訳の建物附属設備
//     （acquisition.parts.equipment と equipmentLife）で償却する。facts.noBuilding は、建物の分が無い（評価額にも償却にも）とき true
//   - 年末の帳簿価額（years[].book。取得の入力があるときだけ）: 取得価額（内訳があれば内訳の合計）＋取得時の諸費用−その年の年末までの建物と
//     建物附属設備の減価償却の累計。分析の数字の含み益（評価額−帳簿価額）の材料
//   - 売る・貸し終わるまでに償却が終わらないとき、貸し続けたら終わる年（facts.depreciationEndIfContinued。終わる部分は null）
// - 改訂8・約束の版 1.4（0126。家賃の入れ方・減価償却の引き継ぎ）: どれも任意の欄で、入れなければ今までと同じ結果
//   - 家賃の入れ方（rental.rentBy）が actual（今の実際の家賃収入）なら、rental.monthly と家賃以外の月の収入（共益費・駐車場・その他）は空室を
//     見込んだ後の額とみなし、空室率（rental.vacancyRate）を掛けない（値が残っていても読まない）。分析の材料の cash.gross は null（満室の額が無い）、
//     代わりに cash.current（受け取った家賃と家賃以外の月の収入。礼金・更新料は入れない）を出し、facts.rentBy に actual を書く
//   - 減価償却の引き継ぎ（depreciationCarryover）: ある年（year）の年末の未償却残高（book）と年間の償却費（annual。12か月分）を、建物と建物附属設備に
//     分けて入れたら、取得価額からの計算（構造・建った年・簡便法）の代わりに、その翌年から入れた年額で、残高が1円になるまで償却する（貸している月数で
//     月割り）。入れた年とその前の年（計算の窓の中）は同じ年額を償却費とする。入れていない部分（設備など）は償却しない。取得価額が無くても償却する。
//     帳簿価額・譲渡所得の取得費は、取得価額があれば「土地の分（取得価額＋諸費用−建物と設備の償却の基）＋その時点の未償却残高」
// - 改訂9・約束の版 1.5（0137。取得の年月だけの取得）: 取得（acquisition）は取得の年月（at）だけでもよい（price を省略できる）。取得価額（price。
//   内訳 parts があれば内訳の合計）が無い取得は、減価償却・帳簿価額・売ったときの取得費に使わず（取得の入力が無いときと同じ。知らせ N_INPUT_REQUIRED・
//   概算取得費）、取得の年月だけを建った年の省略・貸し始めの省略・売ったときの長期と短期の分けに使う。取得価額のある取得は今までと同じ結果
// - 改訂10・約束の版 1.6（0173。亡くなった人の名義）: 名義の人が万一の想定で亡くなったら、亡くなった月の翌月から相続する人（死亡の当時の配偶者。
//   いなければ子を等分）の物とみなす。家賃・経費・修繕・売却の手取りのお金の動きは相続する人の名（sdk の inheritFlows）。不動産所得は、
//   亡くなった年からの年ごとに、名義の人と相続する人の分（holders）に分ける: 家賃と経費は月ごとに、減価償却費・借入の利息（土地の分を含む）は
//   貸している月数で分け、相続する人の分を人数で等分する。売却の譲渡所得は売る月に持つ人に付く（tax.realEstateSale。取得費と所有期間は
//   亡くなった人から引き継ぐ。所得税法60条）。名義の人（owner）・評価額・帳簿価額は変えない
// - 改訂11（0028 の追記 2026-11-15）: 不動産所得の経費にする借入の利息は、その年の利息（debt.schedule の interest）を、その年にローンのある月
//   （最初の返済の月〔計算基準月より前なら計算基準月〕から返し終わる月まで）のうち貸している月の割合で按分する。前は貸している月数÷12 を
//   掛けていたので、年の途中で借りた・返した年（買った年・売った年）は、利息そのものが数か月分なのにさらに月割りされ、半分ほどになっていた
// - 改訂12・約束の版 1.7（0232。建てる・買う予定）: 中身に任意の欄 planned（type・at・parts・equipmentLife・costs・equity・assessed）。入れていない物件の
//   結果は同じ
//   - 土地ごと買う（buy）: at の月から持つ（holdFrom の代わり）。評価額（時価）は代金の合計（parts）を at の年の額とし（器の marketValue は読まない）、
//     土地の割合は入れた割合 → 代金の土地の割合。取得は planned の parts・costs・equipmentLife（property.acquisition は読まない）で、建った年の省略は
//     at の年（中古で買うなら建った年を入れる）
//   - 持っている土地に建てる（build）: 器の時価を土地の額とみなし（土地の割合 1）、at の月から、建物（parts の building と equipment）を at の年に
//     新築の建物として足す（評価額は構造の耐用年数で減らす）。減価償却の基は建物と建物附属設備（＋諸費用を額の比で分けた分）、新築の法定耐用年数。
//     property.acquisition は土地の取得（売ったときの取得費と所有期間。土地の取得価額が無ければ取得費の土地の分は0〔概算取得費のほうが大きければ
//     それ〕、所有期間は土地の取得の年月で分け、無ければ長期とみなす）
//   - どちらも: at の月に自己資金（equity。省略は代金＋諸費用−計算基準月以後に借りるこの物件のローンの借入額）を一時の支出
//     cf.expense.lumpSum.realEstatePurchase（計算式ID asset.realEstate.purchase）に出す。家賃（貸し始めの省略も at の月）・経費・大きな修繕・
//     減価償却は at の月から（at の月より前に貸し始めを入れても、at の月より前は貸していない）。減価償却の引き継ぎ（depreciationCarryover）は読まない。
//     売る予定が at の月か、それより前なら売らない（知らせ N_ASSUMED realEstate.planSaleIgnored。debt.schedule も返さない）
//   - 相続税の評価の材料（任意の出力。評価額〔時価〕・税は変えない）: years[].assessed（予定の物件の建物の固定資産税評価額の目安。planned.assessed を
//     at の年の額とし、評価替えの年ごとに経年減点補正率・再建築費評点補正率で動かす。sdk の assessedBuildingRatio。0181 の式）、years[].rentedShare
//     （貸している物件の年末の月に貸している割合。予定の無い物件にも出す）、facts.planned（type・ym・払う自己資金）
// - 改訂13（0277）: 借入の利息に、計算基準月より前の分（debt.schedule の interest の beforeBase。計算基準年の2年前の1月から）も入れる。
//   前は計算基準月からの利息だけで、計算基準月が12月なら計算基準年の利息が1か月分になり、家賃・減価償却は1年分のまま所得が大きく出ていた
// 計算基準年の2年前から計算する（前の年の所得で決まる住民税・国民健康保険料のため。お金の動きは計算基準月から）
import {
  inheritanceOf,
  inheritFlows,
  splitEqually,
  addMonths,
  addYen,
  assessedBuildingRatio,
  boxValue,
  defineComponent,
  formatYm,
  landBuildingValuer,
  LAND_SHARE,
  monthIndex,
  parseYm,
  propertyHoldStart,
  RATE_ONE,
  RATE_ZERO,
  SALE_COST_RATE,
  stagedYen,
  yearOf,
  yen,
  type AccountInput,
  type BuildingStructure,
  type DebtInput,
  type DebtScheduleOutput,
  type Flow,
  type MonthIndex,
  type Rate,
  type RealEstateOutput,
  type RealEstatePropertyInput,
  type RealEstateValuationSetting,
  type Yen,
} from "../../sdk/index.ts";

/** 減価償却の法定耐用年数（住宅用の建物。減価償却資産の耐用年数等に関する省令の別表第一） */
export const TAX_USEFUL_LIFE: Readonly<Record<BuildingStructure, number>> = { wood: 22, lightSteel: 19, steel: 34, rc: 47 };

/** 建物附属設備の法定耐用年数の既定（給排水・電気・ガスの設備など。減価償却資産の耐用年数等に関する省令の別表第一） */
export const EQUIPMENT_LIFE = 15;

/** 住宅宿泊事業の営業日数の上限（住宅宿泊事業法2条3項） */
export const PRIVATE_LODGING_DAYS = 180;

const HOLDING = "incomeTax.landBuilding.longTerm.holdingYears";
const ESTIMATED = "incomeTax.landBuilding.estimatedCostRate";

/** 民泊・宿の所得の区分（省略は営業の形から: 旅館業は事業所得、ほかは雑所得。0081） */
export function lodgingIncomeKind(l: { readonly business?: string; readonly incomeKind?: "miscellaneous" | "business" | "realEstate" }): "miscellaneous" | "business" | "realEstate" {
  return l.incomeKind ?? (l.business === "inn" ? "business" : "miscellaneous");
}

/** 事業的規模の目安に数える室数・棟数（種類と戸数から。駐車場・土地・種類なしは数えない。0081） */
export function scaleUnits(kind: string | undefined, units: number | undefined): { rooms: number; houses: number } {
  if (kind === "condo") return { rooms: 1, houses: 0 };
  if (kind === "house") return { rooms: 0, houses: 1 };
  if (kind === "apartment" || kind === "mansion" || kind === "commercial" || kind === "lodging") return { rooms: units ?? 1, houses: 0 };
  return { rooms: 0, houses: 0 };
}

/** 建物の無い種類（貸している土地・駐車場）。土地の割合の省略を 1 にする（改訂7） */
export const isLandOnlyKind = (kind: string | undefined): boolean => kind === "land" || kind === "parking";

/** 中古の建物の耐用年数（簡便法。経過年数は年で数える） */
export function usedLife(life: number, elapsed: number): number {
  if (elapsed <= 0) return life;
  // 0.2 を掛けて端数を切り捨てる＝5で割って切り捨てる
  const y = elapsed >= life ? Math.floor(life / 5) : life - elapsed + Math.floor(elapsed / 5);
  return Math.max(2, y);
}

/** 定額法の償却率（1÷耐用年数を小数3桁に切り上げ。率の文字列） */
export function straightLineRate(life: number): string {
  const k = Math.ceil(1000 / life);
  return k >= 1000 ? "1" : `0.${String(k).padStart(3, "0")}`;
}

const RENT = "conv.realEstate.rent";
const DEP = "conv.realEstate.depreciation";
const VAL = "conv.asset.valuation";

const minM = (a: MonthIndex, b: MonthIndex): MonthIndex => (a < b ? a : b);
const maxM = (a: MonthIndex, b: MonthIndex): MonthIndex => (a > b ? a : b);

/** 年の中で lo〜hi（両端を含む）に入る月の数 */
function monthsIn(y: number, lo: MonthIndex, hi: MonthIndex): number {
  const a = Math.max(lo, monthIndex(y, 1));
  const b = Math.min(hi, monthIndex(y, 12));
  return b >= a ? b - a + 1 : 0;
}

export default defineComponent<Record<string, never>, RealEstateOutput>({
  id: "asset.realEstate",
  title: "住まい以外の不動産（評価額・家賃収入・経費・不動産所得・売却）",
  contract: "1.7",
  revision: 13,
  requires: { "debt.schedule": ">=1 <2", "contingency.event": ">=1 <2" },
  params: [HOLDING, ESTIMATED],
  reads: ["account.kind", "account.owner", "account.marketValue", "account.asOf", "account.valueGrowth", "account.property", "debt.property", "debt.principal", "debt.start", "assumptions.inflation", "assumptions.realEstateValuation"],
  input: "empty.input",
  output: "asset.realEstate.output",
  compute(_input, ctx) {
    const { base, end } = ctx.time;
    const baseYear = yearOf(base);
    const endYear = yearOf(end);
    const calcStart = monthIndex(baseYear - 2, 1);
    const setting = ctx.setting<RealEstateValuationSetting>("realEstateValuation");
    const flows: Flow[] = [];
    const properties: RealEstateOutput["properties"][number][] = [];
    const debts = ctx.list<Pick<DebtInput, "id" | "property" | "principal" | "start">>("debt");
    for (const a of ctx.list<AccountInput>("account")) {
      const p = a.property;
      if (a.kind !== "realEstate" || p === undefined) continue;
      const owner = a.owner;
      // 名義の人が亡くなったら、亡くなった月の翌月（inh.from）から相続する人の物（0173）
      const inh = inheritanceOf(ctx, owner);
      const push = (m: MonthIndex, row: string, amount: Yen, formula: string) => {
        if (amount <= 0 || m < base || m > end) return;
        flows.push({ row, ym: formatYm(m), amount, accrualYear: yearOf(m), member: owner, object: a.id, formula });
      };
      // 建てる・買う予定（改訂12。0232）
      const plan = p.planned;
      const planAt: MonthIndex | null = plan === undefined ? null : ctx.time.resolve(plan.at);
      const buying = plan?.type === "buy" && planAt !== null;
      const builds = plan?.type === "build" && planAt !== null;
      const planBuilding = yen((plan?.parts?.building ?? 0) + (plan?.parts?.equipment ?? 0));
      // 取得（買う予定は予定の代金・諸費用・自己資金。建てる予定と予定の無い物件は入れた取得。建てる予定の取得は土地の取得）
      const acqIn: RealEstatePropertyInput["acquisition"] =
        buying && plan !== undefined && planAt !== null
          ? { at: formatYm(planAt), ...(plan.parts !== undefined ? { parts: plan.parts } : {}), ...(plan.equipmentLife !== undefined ? { equipmentLife: plan.equipmentLife } : {}), ...(plan.costs !== undefined ? { costs: plan.costs } : {}) }
          : p.acquisition;
      const acqAt: MonthIndex | null = acqIn === undefined ? null : buying && planAt !== null ? planAt : ctx.time.resolve({ at: acqIn.at });
      // 取得価額の内訳（入れたら土地の割合より優先して取得価額を分ける。評価額の土地の割合の省略にも使う）
      const parts = acqIn?.parts;
      // 取得価額のある取得（取得の年月だけの取得は、減価償却・帳簿価額・取得費に使わない。改訂9）
      const priced = acqIn !== undefined && (acqIn.price !== undefined || parts !== undefined) ? acqIn : undefined;
      const partLand = yen(parts?.land ?? 0);
      const partBuilding = yen(parts?.building ?? 0);
      const partEquipment = yen(parts?.equipment ?? 0);
      const partsTotal = partLand + partBuilding + partEquipment;
      const partsShare = parts !== undefined && partsTotal > 0 ? ctx.rate.toString(ctx.rate.div(ctx.rate.of(String(partLand)), ctx.rate.of(String(partsTotal)))) : undefined;
      // 評価額（土地と建物）。買う予定は代金の合計を買う年の額にする（器の時価は読まない。改訂12）
      const basis = buying && parts !== undefined ? yen(partsTotal) : (boxValue(a.marketValue) ?? yen(0));
      const y0 = buying && planAt !== null ? yearOf(planAt) : yearOf(ctx.time.resolve({ at: a.asOf }));
      // 建物の無い種類（貸している土地・駐車場）は、土地の割合の省略を 1 にする（改訂7）。建てる予定は、器の時価を全部土地とみなす（改訂12）
      const landOnly = isLandOnlyKind(p.kind);
      const shareText = builds ? "1" : (p.landShare ?? (landOnly ? "1" : (partsShare ?? setting?.landShare)));
      if (shareText === undefined) ctx.notice("N_DEFAULT_USED", [a.id, "account.property.landShare"]);
      const share = shareText ?? String(ctx.estimate(LAND_SHARE));
      const noBuilding = !builds && landOnly && ctx.rate.compare(ctx.rate.of(share), RATE_ONE) >= 0 && partBuilding === 0;
      const structure = p.structure ?? "wood";
      // 建てる予定の建物は、建てる年に新築（入れた建った年は読まない）
      const built = builds && planAt !== null ? yearOf(planAt) : (p.builtYear ?? (acqAt === null ? y0 : yearOf(acqAt)));
      const growthOf = (y: number): Rate => (a.valueGrowth !== undefined ? ctx.rate.of(a.valueGrowth) : (ctx.assumptionIn("realEstateValuation", "landGrowth", y) ?? ctx.assumption("inflation", y, RATE_ZERO)));
      const valuer = landBuildingValuer(ctx, { basis, y0, share, structure, builtYear: built, setting, growthOf });
      // 建てる予定の建物（建てる年に新築。建物の額は建物と建物附属設備の建築費。改訂12）
      const newBuilding = builds && planAt !== null ? landBuildingValuer(ctx, { basis: planBuilding, y0: yearOf(planAt), share: "0", structure, builtYear: yearOf(planAt), setting, growthOf }) : null;
      const valueAt = (y: number): { land: Yen; building: Yen } => {
        const lb = valuer.at(y);
        if (newBuilding === null || planAt === null || monthIndex(y, 12) < planAt) return lb;
        return { land: lb.land, building: addYen(lb.building, newBuilding.at(y).building) };
      };
      // 持ち始める月（省略は前から持っている。買う予定は買う月。改訂12）
      const holdStart: MonthIndex | null = propertyHoldStart(ctx, p);
      // 家賃・経費・減価償却を始める月（予定があれば予定の月。無ければ持ち始める月）
      const opStart: MonthIndex | null = planAt ?? holdStart;
      const saleAt0: MonthIndex | null = p.sale === undefined ? null : ctx.time.resolve(p.sale.at);
      // 予定の月か、それより前に売る予定は売らない（改訂12）
      const saleBeforePlan = plan !== undefined && planAt !== null && saleAt0 !== null && saleAt0 <= planAt;
      if (saleBeforePlan) ctx.notice("N_ASSUMED", [a.id, "realEstate.planSaleIgnored"]);
      const saleAt: MonthIndex | null = saleBeforePlan ? null : saleAt0;
      const sold = saleAt !== null && saleAt <= end;
      // 持っている最後の月（売るならその前の月）
      const holdEnd: MonthIndex = sold && saleAt !== null ? addMonths(saleAt, -1) : end;
      const years: { year: number; land: Yen; building: Yen; value: Yen }[] = [];
      if (holdEnd >= base) {
        for (let y = baseYear; y <= endYear; y++) {
          if (monthIndex(y, 12) > holdEnd) break;
          if (holdStart !== null && monthIndex(y, 12) < holdStart) continue;
          const { land, building } = valueAt(y);
          years.push({ year: y, land, building, value: addYen(land, building) });
        }
      }
      let sale: RealEstateOutput["properties"][number]["sale"] = null;
      if (sold && saleAt !== null && saleAt >= base) {
        const y = yearOf(saleAt);
        const lb = valueAt(y);
        const value = addYen(lb.land, lb.building);
        const price = p.sale?.price ?? value;
        const costs = ctx.money.mulRate(price, ctx.rate.of(p.sale?.costRate ?? setting?.saleCostRate ?? String(ctx.estimate(SALE_COST_RATE))), VAL);
        const proceeds = yen(Math.max(0, price - costs));
        sale = { ym: formatYm(saleAt), value, price, costs, proceeds };
        if (proceeds > 0) flows.push({ row: "cf.income.lumpSum.realEstateSale", ym: formatYm(saleAt), amount: proceeds, accrualYear: y, member: owner, object: a.id, formula: "asset.realEstate.sale" });
      }

      // 建てる・買う予定の自己資金（予定の月の一時の支出。省略は代金＋諸費用−計算基準月以後に借りるこの物件のローンの借入額。改訂12）
      let paid: Yen | null = null;
      if (plan !== undefined && planAt !== null) {
        const pp = plan.parts;
        const price = buying ? (pp?.land ?? 0) + (pp?.building ?? 0) + (pp?.equipment ?? 0) : planBuilding;
        const borrowed = debts.filter((d) => d.property === a.id && ctx.time.resolve(d.start) >= base).reduce((s0, d) => s0 + d.principal, 0);
        paid = plan.equity !== undefined ? yen(plan.equity) : yen(Math.max(0, price + (plan.costs ?? 0) - borrowed));
        if (paid > 0 && planAt >= base && planAt <= end) flows.push({ row: "cf.expense.lumpSum.realEstatePurchase", ym: formatYm(planAt), amount: paid, accrualYear: yearOf(planAt), member: owner, object: a.id, formula: "asset.realEstate.purchase" });
      }

      // 貸している月（rFrom〜rTo。計算は計算基準年の2年前から）
      const r = p.rental;
      const lodging = p.lodging;
      const rFrom0: MonthIndex | null = r === undefined ? null : r.from !== undefined ? ctx.time.resolve(r.from) : (planAt ?? acqAt ?? calcStart);
      const rFrom: MonthIndex | null = rFrom0 !== null && opStart !== null ? maxM(rFrom0, opStart) : rFrom0;
      const rTo: MonthIndex | null = r === undefined ? null : r.to === undefined || r.to === null ? holdEnd : minM(ctx.time.resolve(r.to), holdEnd);
      const rented = (y: number) => (rFrom === null || rTo === null ? 0 : monthsIn(y, maxM(rFrom, calcStart), rTo));
      // 民泊・宿は空室の割合を使わない（稼働率で入れる）
      // 今の実際の家賃収入で入れたとき（rentBy actual）も空室率を掛けない（改訂8）
      const actualRent = lodging === undefined && r?.rentBy === "actual";
      const keep = lodging !== undefined || actualRent ? RATE_ONE : ctx.rate.sub(RATE_ONE, ctx.rate.of(r?.vacancyRate ?? "0"));
      const rentGrowth = ctx.rate.of(r?.growth ?? "0");
      const rentRef = rFrom === null ? baseYear : Math.max(yearOf(rFrom), baseYear);
      // 月の売上・家賃の元の額（民泊・宿の「1泊の単価×稼働率×営業日数」は、年の売上を12で割る。円未満切り捨て）
      let rent0 = r === undefined ? yen(0) : (boxValue(r.monthly) ?? yen(0));
      // 満室のときの月の収入の元の額（民泊・宿は「1泊の単価×営業日数」のときだけ。月の売上の見込みで入れたときは無い）
      let potential0: Yen | null = lodging === undefined ? null : yen(0);
      let lodgingFacts: { nightly: Yen; occupancy: string; days: number } | null = null;
      const incomeKind = lodging === undefined ? "realEstate" : lodgingIncomeKind(lodging);
      if (r !== undefined && incomeKind === "business") ctx.notice("N_NOT_SUPPORTED", [a.id, "realEstate.businessTax"]);
      if (r !== undefined && lodging !== undefined) {
        if (lodging.salesBy === "night") {
          const cap = lodging.business === "privateLodging" ? PRIVATE_LODGING_DAYS : 366;
          const days0 = lodging.days ?? (lodging.business === "privateLodging" ? PRIVATE_LODGING_DAYS : 365);
          if (days0 > cap) ctx.notice("N_LIMIT_APPLIED", [a.id, "realEstate.lodging.days"]);
          if (lodging.nightly === undefined || lodging.occupancy === undefined) ctx.notice("N_INPUT_REQUIRED", [a.id, "account.property.lodging"]);
          const perDay = ctx.money.mulRate(yen(lodging.nightly ?? 0), ctx.rate.of(lodging.occupancy ?? "0"), RENT);
          rent0 = ctx.money.mulRatio(perDay, Math.min(days0, cap), 12, RENT);
          // 稼働率100%の月の売上（分析の数字の「満室のときの収入」。損益分岐の稼働率の分母）
          potential0 = ctx.money.mulRatio(yen(lodging.nightly ?? 0), Math.min(days0, cap), 12, RENT);
          lodgingFacts = { nightly: yen(lodging.nightly ?? 0), occupancy: lodging.occupancy ?? "0", days: Math.min(days0, cap) };
        }
      }
      let rentMonthly = rent0;
      let rentYear = rentRef;
      const rentFor = (y: number): Yen => {
        while (rentYear < y) {
          rentYear++;
          if (ctx.rate.compare(rentGrowth, RATE_ZERO) !== 0) rentMonthly = addYen(rentMonthly, ctx.money.mulRate(rentMonthly, rentGrowth, RENT));
        }
        return rentMonthly;
      };
      const e = p.expenses;
      // 費目を1つでも入れたら、年額はその合計（年額の欄は使わない）
      const items = e?.items === undefined ? [] : Object.values(e.items).filter((v): v is Yen => typeof v === "number");
      const fixed0 = items.length > 0 ? items.reduce((s0, v) => addYen(s0, v), yen(0)) : e?.annual === undefined ? yen(0) : (boxValue(e.annual) ?? yen(0));
      // 家賃に対する割合の経費（管理委託料・運営代行）と、民泊・宿の仲介サイトの手数料
      const rateParts = [e?.rate, lodging?.platformRate].filter((x): x is string => x !== undefined);
      const expRate = rateParts.length === 0 ? null : rateParts.slice(1).reduce((acc, x) => ctx.rate.add(acc, ctx.rate.of(x)), ctx.rate.of(rateParts[0] as string));
      // 家賃以外の月の収入（共益費・駐車場・その他）と礼金・更新料の年あたりの見込み（民泊・宿は使わない）
      const extra0 = r === undefined || lodging !== undefined ? yen(0) : yen((r.commonFee ?? 0) + (r.parking ?? 0) + (r.otherMonthly ?? 0));
      const keyMoney0 = r === undefined || lodging !== undefined ? yen(0) : yen(r.keyMoney ?? 0);
      // 大きな修繕（月ごとの額）
      const repairs = new Map<MonthIndex, Yen>();
      for (const x of p.repairs ?? []) {
        if (x.amount <= 0) continue;
        const m = ctx.time.resolve(x.at);
        repairs.set(m, addYen(repairs.get(m) ?? yen(0), x.amount));
      }
      let repairExpensed = false;
      const expGrowth = ctx.rate.of(e?.growth ?? "0");
      let fixed = fixed0;
      let fixedYear = baseYear;
      const fixedFor = (y: number): Yen => {
        while (fixedYear < y) {
          fixedYear++;
          if (ctx.rate.compare(expGrowth, RATE_ZERO) !== 0) fixed = addYen(fixed, ctx.money.mulRate(fixed, expGrowth, RENT));
        }
        return fixed;
      };
      // 段階と例外の年（0040）: 元の基準の額ごとに、変化率を当てた額を覚えておく
      const rentStaged = r === undefined ? null : stagedYen(ctx, rent0, r, RENT);
      const fixedStaged = stagedYen(ctx, fixed0, e, RENT);
      const growMemo = (g: Rate) => {
        const memo = new Map<number, Yen[]>();
        return (amount: Yen, k: number): Yen => {
          let xs = memo.get(amount);
          if (xs === undefined) {
            xs = [amount];
            memo.set(amount, xs);
          }
          while (xs.length <= k) {
            const v = xs[xs.length - 1] as Yen;
            xs.push(ctx.rate.compare(g, RATE_ZERO) !== 0 ? addYen(v, ctx.money.mulRate(v, g, RENT)) : v);
          }
          return xs[Math.max(0, k)] as Yen;
        };
      };
      const rentUp = growMemo(rentGrowth);
      const fixedUp = growMemo(expGrowth);
      const rentByYear = new Map<number, Yen>();
      const expByYear = new Map<number, Yen>();
      // 相続する人の分（亡くなった月の翌月から。0173）
      const rentAfterByYear = new Map<number, Yen>();
      const expAfterByYear = new Map<number, Yen>();
      // 分析の数字の材料（表に載る月〔計算基準月から〕の分。改訂6）
      const cash: NonNullable<RealEstateOutput["properties"][number]["cash"]>[number][] = [];
      const lodgingNight = lodging !== undefined && potential0 !== null && lodgingFacts !== null;
      for (let y = yearOf(calcStart); y <= endYear; y++) {
        const fixedAnnual = fixedStaged.plain ? fixedFor(y) : fixedUp(fixedStaged.inYear(y), y - baseYear);
        const fixedParts = fixed0 > 0 || fixedStaged.anyPositive ? ctx.money.allocate(fixedAnnual, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], "conv.flow.allocate", "last") : null;
        const rentPlain = rentStaged === null || rentStaged.plain;
        const monthlyRent = r !== undefined && rFrom !== null && rTo !== null && rentPlain ? ctx.money.mulRate(rentFor(Math.max(y, rentRef)), keep, RENT) : yen(0);
        // 段階のある家賃は月ごと（空室を見込んだ後の額）
        const rentOf = (m: MonthIndex): Yen => (rentPlain ? monthlyRent : ctx.money.mulRate(rentUp((rentStaged as NonNullable<typeof rentStaged>).at(m), Math.max(y, rentRef) - rentRef), keep, RENT));
        // 家賃以外の月の収入（空室を見込んだ後）と、礼金・更新料（12か月に分ける）。変化率は家賃と同じ年から
        const k = Math.max(y, rentRef) - rentRef;
        const extraM = extra0 > 0 ? ctx.money.mulRate(rentUp(extra0, k), keep, RENT) : yen(0);
        const keyParts = keyMoney0 > 0 ? ctx.money.allocate(rentUp(keyMoney0, k), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], "conv.flow.allocate", "last") : null;
        let rentSum = yen(0);
        let expSum = yen(0);
        let rentAfter = yen(0);
        let expAfter = yen(0);
        const c = { months: 0, held: 0, gross: yen(0), current: yen(0), rent: yen(0), expenses: yen(0), repairs: yen(0) };
        // 満室のときの月の収入（空室を見込む前。家賃以外の月の収入を含み、礼金・更新料は入れない）
        const grossOf = (m: MonthIndex): Yen => {
          if (lodging !== undefined) return lodgingNight ? rentUp(potential0 as Yen, k) : yen(0);
          const base0 = rentPlain ? rentFor(Math.max(y, rentRef)) : rentUp((rentStaged as NonNullable<typeof rentStaged>).at(m), Math.max(y, rentRef) - rentRef);
          return addYen(base0, extra0 > 0 ? rentUp(extra0, k) : yen(0));
        };
        for (let mo = 1; mo <= 12; mo++) {
          const m = monthIndex(y, mo);
          if (m > holdEnd) break;
          if (m < calcStart || (opStart !== null && m < opStart)) continue;
          const isRented = rFrom !== null && rTo !== null && m >= rFrom && m <= rTo;
          const inTable = m >= base && m <= end;
          if (inTable) {
            c.held++;
            if (isRented) {
              c.months++;
              c.gross = addYen(c.gross, grossOf(m));
            }
          }
          let exp = fixedParts === null ? yen(0) : (fixedParts[mo - 1] as Yen);
          // 割合の経費を掛ける収入（家賃と家賃以外の月の収入）と、掛けない収入（礼金・更新料）
          const rentM = isRented ? addYen(rentOf(m), extraM) : yen(0);
          const keyM = isRented && keyParts !== null ? (keyParts[mo - 1] as Yen) : yen(0);
          if (isRented && rentM + keyM > 0) {
            push(m, "cf.income.other.rental", addYen(rentM, keyM), "asset.realEstate.rent");
            rentSum = addYen(rentSum, addYen(rentM, keyM));
            if (inh !== null && m >= inh.from) rentAfter = addYen(rentAfter, addYen(rentM, keyM));
            if (inTable) {
              c.rent = addYen(c.rent, addYen(rentM, keyM));
              c.current = addYen(c.current, rentM);
            }
            if (expRate !== null && rentM > 0) exp = addYen(exp, ctx.money.mulRate(rentM, expRate, RENT));
          }
          push(m, "cf.expense.other.realEstate", exp, "asset.realEstate.expenses");
          if (inTable && exp > 0) c.expenses = addYen(c.expenses, exp);
          if (isRented) expSum = addYen(expSum, exp);
          if (isRented && inh !== null && m >= inh.from) expAfter = addYen(expAfter, exp);
          // 大きな修繕（一時の支出。貸している月なら全額をその年の経費にする）
          const rep = repairs.get(m);
          if (rep !== undefined) {
            push(m, "cf.expense.other.realEstate", rep, "asset.realEstate.repair");
            if (inTable) c.repairs = addYen(c.repairs, rep);
            if (isRented) {
              expSum = addYen(expSum, rep);
              if (inh !== null && m >= inh.from) expAfter = addYen(expAfter, rep);
              repairExpensed = true;
            }
          }
        }
        rentByYear.set(y, rentSum);
        expByYear.set(y, expSum);
        if (rentAfter > 0) rentAfterByYear.set(y, rentAfter);
        if (expAfter > 0) expAfterByYear.set(y, expAfter);
        if (c.held > 0) cash.push({ year: y, months: c.months, gross: (lodging !== undefined && !lodgingNight) || actualRent ? null : c.gross, ...(actualRent ? { current: c.current } : {}), rent: c.rent, expenses: c.expenses, repairs: c.repairs });
        if (lodging !== undefined && y >= baseYear && rentSum > 10_000_000) ctx.notice("N_NOT_SUPPORTED", [a.id, "realEstate.consumptionTax"]);
      }
      if (repairExpensed) ctx.notice("N_ASSUMED", [a.id, "realEstate.repairExpensed"]);

      // 減価償却費（貸している月数で月割り。帳簿の残りが1円になるまで）
      // 建物と建物附属設備を別の耐用年数で。取得時の諸費用の建物・建物附属設備の分は償却の基に足す
      const depByYear = new Map<number, Yen>();
      let buildingCost: Yen | null = null;
      // 減価償却が終わる年（帳簿の残りが1円になる年。表の期間の後でも、同じ年額で数える。改訂6）
      const depEnd: { building: number | null; equipment: number | null } = { building: null, equipment: null };
      // 売る・貸し終わるまでに終わらないとき、貸し続けたら終わる年（改訂7）
      const depEndIfContinued: { building: number | null; equipment: number | null } = { building: null, equipment: null };
      // 年ごとの減価償却費（計算基準年の2年前より前の年も。年末の帳簿価額の材料。改訂7）
      const depAll = new Map<number, Yen>();
      // 取得価額からの償却の基（建物・建物附属設備）。取得の入力があるときだけ（帳簿価額・取得費の土地の分を出す）
      let bases: { building: Yen; equipment: Yen } | null = null;
      if (builds && plan !== undefined) {
        // 建てる予定: 償却の基は建物と建物附属設備の建築費（＋諸費用を額の比で分けた分）。土地の取得（acquisition）は償却しない（改訂12）
        const building = yen(plan.parts?.building ?? 0);
        const equipment = yen(plan.parts?.equipment ?? 0);
        const total = yen(building + equipment);
        const costs = yen(plan.costs ?? 0);
        const costOf = (x: Yen): Yen => (costs > 0 && total > 0 && x > 0 ? ctx.money.mulRatio(costs, x, total, VAL) : yen(0));
        if (total > 0) {
          bases = { building: addYen(building, costOf(building)), equipment: addYen(equipment, costOf(equipment)) };
          buildingCost = addYen(bases.building, bases.equipment);
        }
      } else if (priced !== undefined) {
        const acq = priced;
        const price = yen(acq.price ?? 0);
        const building = parts !== undefined ? partBuilding : yen(price - ctx.money.mulRate(price, ctx.rate.of(share), VAL));
        const equipment = parts !== undefined ? partEquipment : yen(0);
        const total = parts !== undefined ? yen(partsTotal) : price;
        const costs = yen(acq.costs ?? 0);
        const costOf = (x: Yen): Yen => (costs > 0 && total > 0 && x > 0 ? ctx.money.mulRatio(costs, x, total, VAL) : yen(0));
        bases = { building: addYen(building, costOf(building)), equipment: addYen(equipment, costOf(equipment)) };
        buildingCost = addYen(bases.building, bases.equipment);
      }
      // 減価償却の引き継ぎ（確定申告の数字。改訂8）: 入れた部分だけ。建てる・買う予定の物件は読まない（改訂12）
      const carry = plan === undefined ? p.depreciationCarryover : undefined;
      // 未償却残高と年間の償却費の両方がそろった部分だけ（どれもそろっていなければ、取得価額からの計算のまま）
      const carryParts = carry === undefined ? [] : (["building", "equipment"] as const).flatMap((k) => {
        const x = carry[k];
        return x?.book === undefined || x.annual === undefined ? [] : [{ part: k, book: yen(x.book), annual: yen(x.annual) }];
      });
      // 引き継いだ年の年末の未償却残高の合計と、引き継いだ年より前の年（計算の窓の中）の償却費
      const carryPre = new Map<number, Yen>();
      const carryAfter = new Map<number, Yen>();
      /**
       * 年額 annual で、fromYear の年から（startM の月から貸している月数で月割り）帳簿の残り book0 が1円になるまで償却する。last0 は、もう終わって
       * いるときの終わった年（引き継いだ残高が1円以下）
       */
      const depreciateFrom = (book0: Yen, annual: Yen, fromYear: number, startM: MonthIndex, rTo0: MonthIndex, part: "building" | "equipment", last0: number | null, after: Map<number, Yen> | null) => {
        let book = book0;
        let last: number | null = last0;
        for (let y = fromYear; y <= endYear && book > 1; y++) {
          const months = monthsIn(y, startM, rTo0);
          if (months === 0) continue;
          const d0 = months === 12 ? annual : ctx.money.mulRatio(annual, months, 12, DEP);
          const d = yen(Math.min(d0, book - 1));
          book = yen(book - d);
          if (d > 0) last = y;
          if (d > 0) depAll.set(y, addYen(depAll.get(y) ?? yen(0), d));
          if (d > 0 && after !== null) after.set(y, addYen(after.get(y) ?? yen(0), d));
          if (y >= yearOf(calcStart)) depByYear.set(y, addYen(depByYear.get(y) ?? yen(0), d));
        }
        // 表の最後の月まで貸していて、まだ残っていれば、その後も同じ年額で数える（売る・貸し終わるなら、そこで終わり）
        if (book > 1 && rTo0 >= end && annual > 0) {
          let b = book;
          let y = endYear;
          while (b > 1) {
            y++;
            b = yen(b - Math.min(annual, b - 1));
          }
          last = y;
        } else if (book > 1) {
          last = null;
          // 貸し終わり（売る前の月）の後も同じ年額で貸し続けたら終わる年（その年の残りの月は月割り）
          if (annual > 0 && rTo0 >= startM) {
            let b = book;
            let y = yearOf(rTo0);
            const rest = monthIndex(y, 12) - rTo0;
            if (rest > 0) b = yen(b - Math.min(ctx.money.mulRatio(annual, rest, 12, DEP), b - 1));
            while (b > 1) {
              y++;
              b = yen(b - Math.min(annual, b - 1));
            }
            depEndIfContinued[part] = y;
          }
        }
        depEnd[part] = last;
      };
      if (r !== undefined && carry !== undefined && carryParts.length > 0 && rFrom !== null && rTo !== null) {
        const from = maxM(rFrom, monthIndex(carry.year + 1, 1));
        for (const x of carryParts) {
          // 引き継いだ年とその前の年（計算の窓の中）は、入れた年額を貸している月数で（残高は前の年ほど多いので、1円の止めは当てない）
          for (let y = yearOf(calcStart); y <= Math.min(carry.year, endYear); y++) {
            const months = rented(y);
            if (months === 0 || x.annual <= 0) continue;
            const d = months === 12 ? x.annual : ctx.money.mulRatio(x.annual, months, 12, DEP);
            if (d <= 0) continue;
            depAll.set(y, addYen(depAll.get(y) ?? yen(0), d));
            carryPre.set(y, addYen(carryPre.get(y) ?? yen(0), d));
            depByYear.set(y, addYen(depByYear.get(y) ?? yen(0), d));
          }
          depreciateFrom(x.book, x.annual, carry.year + 1, from, rTo, x.part, x.book <= 1 ? carry.year : null, carryAfter);
        }
      } else if (r !== undefined && builds && plan !== undefined && planAt !== null && bases !== null && rFrom !== null && rTo !== null) {
        // 建てる予定の建物（新築。建てる月か貸し始めの遅いほうから）
        const start = maxM(planAt, rFrom);
        if (bases.building > 0) depreciateFrom(bases.building, ctx.money.mulRate(bases.building, ctx.rate.of(straightLineRate(TAX_USEFUL_LIFE[structure])), DEP), yearOf(start), start, rTo, "building", null, null);
        if (bases.equipment > 0) depreciateFrom(bases.equipment, ctx.money.mulRate(bases.equipment, ctx.rate.of(straightLineRate(plan.equipmentLife ?? EQUIPMENT_LIFE)), DEP), yearOf(start), start, rTo, "equipment", null, null);
      } else if (r !== undefined && !builds && priced !== undefined && bases !== null && acqAt !== null && rFrom !== null && rTo !== null) {
        const acq = priced;
        const { building: buildingBase, equipment: equipmentBase } = bases;
        const elapsed = yearOf(acqAt) - built;
        const start = maxM(acqAt, rFrom);
        if (buildingBase > 0) depreciateFrom(buildingBase, ctx.money.mulRate(buildingBase, ctx.rate.of(straightLineRate(usedLife(TAX_USEFUL_LIFE[structure], elapsed))), DEP), yearOf(start), start, rTo, "building", null, null);
        if (equipmentBase > 0) depreciateFrom(equipmentBase, ctx.money.mulRate(equipmentBase, ctx.rate.of(straightLineRate(acq.equipmentLife ?? usedLife(EQUIPMENT_LIFE, elapsed))), DEP), yearOf(start), start, rTo, "equipment", null, null);
      } else if (r !== undefined && carryParts.length === 0) ctx.notice("N_INPUT_REQUIRED", [a.id, "account.property.acquisition"]);
      // 帳簿の上の償却の累計（その年の年末まで。取得価額の償却の基からの差）。引き継いだときは「償却の基−その年の年末の未償却残高」
      const carryBook0 = carryParts.reduce((s0, x) => addYen(s0, x.book), yen(0));
      const accDep = (y: number): number => {
        if (carry === undefined || carryParts.length === 0 || r === undefined) {
          let acc = 0;
          for (const [yy, d] of depAll) if (yy <= y) acc += d;
          return acc;
        }
        // 引き継いだ年の年末の残高から、その後の償却を引き（前の年なら、その年の後の引き継いだ年までの償却を足し）た残高
        let left: number = carryBook0;
        if (y >= carry.year) for (const [yy, d] of carryAfter) if (yy <= y) left -= d;
        if (y < carry.year) for (const [yy, d] of carryPre) if (yy > y && yy <= carry.year) left += d;
        return (buildingCost ?? 0) - left;
      };

      // 借入の利息（この不動産を指す負債。ローンのある月のうち貸している月の分）と、そのうち土地の取得のための分
      const intByYear = new Map<number, Yen>();
      const landIntByYear = new Map<number, Yen>();
      if (r !== undefined) {
        for (const d of debts) {
          if (d.property !== a.id) continue;
          const out = ctx.call<DebtScheduleOutput>("debt.schedule", { object: d.id });
          const landPart = buildingCost === null || d.principal <= 0 ? 0 : Math.max(0, d.principal - buildingCost);
          // ローンのある月（利息の付く月。計算基準年の2年前の1月から。debt.schedule の interest の amount と beforeBase を合わせた範囲。改訂13）
          const loanFrom = maxM(parseYm(out.firstPayment), calcStart);
          const loanTo = out.payoff === null ? end : parseYm(out.payoff);
          for (const x0 of out.interest ?? []) {
            const x = { year: x0.year, amount: yen(x0.amount + (x0.beforeBase ?? 0)) };
            if (rented(x.year) === 0 || x.amount <= 0 || rFrom === null || rTo === null) continue;
            // その年のローンのある月のうち、貸している月の割合（改訂11。前は貸している月数÷12）
            const loanMonths = monthsIn(x.year, loanFrom, loanTo);
            const both = monthsIn(x.year, maxM(maxM(loanFrom, rFrom), calcStart), minM(loanTo, rTo));
            if (both === 0) continue;
            const i = both >= loanMonths ? x.amount : ctx.money.mulRatio(x.amount, both, loanMonths, RENT);
            intByYear.set(x.year, addYen(intByYear.get(x.year) ?? yen(0), i));
            if (landPart > 0) landIntByYear.set(x.year, addYen(landIntByYear.get(x.year) ?? yen(0), ctx.money.mulRatio(i, Math.min(landPart, d.principal), d.principal, RENT)));
          }
        }
      }
      const income: RealEstateOutput["properties"][number]["income"][number][] = [];
      // 亡くなった年からの、名義の人と相続する人の分（0173）
      const holders: NonNullable<RealEstateOutput["properties"][number]["holders"]>[number][] = [];
      if (r !== undefined) {
        for (let y = yearOf(calcStart); y <= endYear; y++) {
          const months = rented(y);
          if (months === 0) continue;
          const rent = rentByYear.get(y) ?? yen(0);
          const expenses = expByYear.get(y) ?? yen(0);
          const depreciation = depByYear.get(y) ?? yen(0);
          const interest = intByYear.get(y) ?? yen(0);
          const landInterest = landIntByYear.get(y) ?? yen(0);
          const total = yen(rent - expenses - depreciation - interest);
          income.push({ year: y, rent, expenses, depreciation, interest, landInterest, income: total });
          // 相続する人の分: 家賃と経費は月ごと、減価償却費・利息は貸している月数で分ける
          const after = inh === null || rFrom === null || rTo === null ? 0 : monthsIn(y, maxM(maxM(rFrom, calcStart), inh.from), rTo);
          if (inh === null || after === 0) continue;
          const part = (v: Yen): Yen => (after >= months ? v : ctx.money.mulRatio(v, after, months, RENT));
          const heirIncome = yen((rentAfterByYear.get(y) ?? 0) - (expAfterByYear.get(y) ?? 0) - part(depreciation) - part(interest));
          const heirLand = part(landInterest);
          if (after < months) holders.push({ year: y, member: owner, income: yen(total - heirIncome), landInterest: yen(landInterest - heirLand) });
          const incomes = splitEqually(ctx, heirIncome, inh.heirs.length);
          const lands = splitEqually(ctx, heirLand, inh.heirs.length);
          inh.heirs.forEach((h, i) => holders.push({ year: y, member: h, income: incomes[i] as Yen, landInterest: lands[i] as Yen }));
        }
      }
      // 取得価額の合計と取得時の諸費用（建てる予定は、土地の取得〔取得価額があれば〕＋建物と建物附属設備の建築費。改訂12）
      const landPriced = priced === undefined ? 0 : parts !== undefined ? partsTotal : (priced.price ?? 0);
      const acqSummary: { total: Yen; costs: Yen } | null = builds
        ? planBuilding > 0 || priced !== undefined
          ? { total: yen(landPriced + planBuilding), costs: yen((priced?.costs ?? 0) + (plan?.costs ?? 0)) }
          : null
        : priced === undefined
          ? null
          : { total: yen(landPriced), costs: yen(priced.costs ?? 0) };
      // 売却の譲渡所得の内訳（0081）
      if (sale !== null && saleAt !== null) {
        const y = yearOf(saleAt);
        const at0 = ctx.at(monthIndex(y, 1));
        const estRate = at0.paramRate(ESTIMATED);
        const estimatedCost = estRate === null ? yen(0) : ctx.money.mulRate(sale.price, estRate, VAL);
        const acq = acqIn;
        let acquisitionCost = estimatedCost;
        let estimated = true;
        let term: "long" | "short" = "long";
        if (builds && priced === undefined && acqSummary !== null) {
          // 土地の取得価額の無い建てる予定（相続した土地など）: 土地の分は売却価格を評価額の土地と建物の比で分けた土地の分の概算取得費（5%）、
          // 建物の分は建築費＋諸費用−償却の累計（改訂12）
          const landOfPrice = sale.value > 0 ? ctx.money.mulRatio(sale.price, valueAt(y).land, sale.value, VAL) : yen(0);
          const landEst = estRate === null ? yen(0) : ctx.money.mulRate(landOfPrice, estRate, VAL);
          const buildingActual = Math.max(0, acqSummary.total + acqSummary.costs - accDep(y));
          const actual = yen(landEst + buildingActual);
          if (actual >= estimatedCost) acquisitionCost = actual;
          ctx.notice("N_ASSUMED", [a.id, "realEstate.saleEstimatedCost"]);
          if (acq === undefined || acqAt === null) ctx.notice("N_ASSUMED", [a.id, "realEstate.saleHoldingLong"]);
        }
        if (acq !== undefined && acqAt !== null) {
          if (priced !== undefined && acqSummary !== null) {
            // 償却の累計（売る前の月まで。売った年の年末までと同じ。引き継いだときは償却の基−売るときの未償却残高）
            const actual = yen(Math.max(0, acqSummary.total + acqSummary.costs - accDep(y)));
            if (actual >= estimatedCost) {
              acquisitionCost = actual;
              estimated = false;
            }
          } else if (!builds) ctx.notice("N_ASSUMED", [a.id, "realEstate.saleEstimatedCost"]);
          const years0 = at0.paramCount(HOLDING);
          if (years0 === null) ctx.notice("N_PARAM_MISSING", [HOLDING]);
          term = yearOf(acqAt) <= y - (years0 ?? 5) - 1 ? "long" : "short";
          // 貸していない期間が長い（非業務用の期間の償却は引いていない。0028 の未対応）。建てる予定は建物を建てた月から数える
          const idle = r === undefined || rFrom === null || rTo === null || rFrom - (builds && planAt !== null ? planAt : acqAt) >= 12 || holdEnd - rTo >= 12;
          if (idle) ctx.notice("N_NOT_SUPPORTED", [a.id, "realEstate.saleNonBusinessPeriod"]);
        } else if (!builds || acqSummary === null) {
          ctx.notice("N_ASSUMED", [a.id, "realEstate.saleEstimatedCost"]);
          ctx.notice("N_ASSUMED", [a.id, "realEstate.saleHoldingLong"]);
        }
        if (estRate === null) ctx.notice("N_PARAM_MISSING", [ESTIMATED]);
        const gain = yen(sale.price - acquisitionCost - sale.costs);
        sale = { ...sale, acquisitionCost, estimated, gain, term };
      }
      const u = r !== undefined && incomeKind === "realEstate" ? scaleUnits(p.kind, p.units) : null;
      const units = u !== null && u.rooms + u.houses > 0 ? u : null;
      // 自己資金: 予定の物件は払う額（paid）、ほかは入れた自己資金
      const equityOf = paid !== null ? paid : priced?.equity !== undefined ? yen(priced.equity) : null;
      const facts: NonNullable<RealEstateOutput["properties"][number]["facts"]> = {
        acquisition: acqSummary === null ? null : { ...acqSummary, ...(equityOf !== null ? { equity: equityOf } : {}) },
        builtYear: built,
        legalLife: TAX_USEFUL_LIFE[structure],
        depreciationEnd: depEnd,
        ...(depEndIfContinued.building !== null || depEndIfContinued.equipment !== null ? { depreciationEndIfContinued: depEndIfContinued } : {}),
        ...(noBuilding ? { noBuilding: true } : {}),
        ...(lodgingFacts !== null ? { lodging: lodgingFacts } : {}),
        ...(actualRent ? { rentBy: "actual" as const } : {}),
        ...(plan !== undefined && planAt !== null && paid !== null ? { planned: { type: plan.type, ym: formatYm(planAt), paid } } : {}),
      };
      // 年末の帳簿価額（取得価額＋取得時の諸費用−その年の年末までの償却の累計。取得の入力があるときだけ。改訂7）
      const bookBase = facts.acquisition === null ? null : addYen(facts.acquisition.total, facts.acquisition.costs);
      // 相続税の評価の材料（改訂12）: 予定の物件の建物の固定資産税評価額の目安と、年末の月に貸している割合
      const assessed0 = plan === undefined ? null : boxValue(plan.assessed);
      const assessedOf = (y: number): Yen | null => {
        if (assessed0 === null || assessed0 === undefined || planAt === null || monthIndex(y, 12) < planAt) return null;
        return ctx.money.mulRate(assessed0, assessedBuildingRatio(ctx, structure, built, yearOf(planAt), y), VAL);
      };
      const rentedShareOf = (y: number): string | null => {
        if (r === undefined || lodging !== undefined) return null;
        const dec = monthIndex(y, 12);
        if (rFrom === null || rTo === null || dec < rFrom || dec > rTo) return "0";
        return ctx.rate.toString(keep);
      };
      const booked = years.map((v) => {
        const as = assessedOf(v.year);
        const rs = rentedShareOf(v.year);
        return { ...v, ...(bookBase !== null ? { book: yen(Math.max(0, bookBase - accDep(v.year))) } : {}), ...(as !== null ? { assessed: as } : {}), ...(rs !== null ? { rentedShare: rs } : {}) };
      });
      properties.push({ object: a.id, owner, years: booked, income, ...(holders.length > 0 ? { holders } : {}), sale, ...(incomeKind !== "realEstate" ? { incomeKind } : {}), ...(units !== null ? { units } : {}), cash, facts });
    }
    return { flows: inheritFlows(ctx, flows), properties };
  },
});
