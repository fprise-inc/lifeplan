// コードの中の目安（0111 の2回目）の一覧: 空欄・「わからない」を補う、出典の無いよくある額・割合と、ボタンで足すときのひな形の値。
// 見直しのときに直す所はここの1か所（docs/estimates-review.md の2〜9章）。値を変えたら、その行の rev を1つ上げる
// （その値を事務所の値で上書きしている事務所に「公式の値が新しくなりました」と出す）。
// - 計算エンジンが引く目安（遺族の生活費の割合・入院の限度日数・持ち家の評価・ストレステストの既定など）は engine/src/sdk/estimates.ts に置き、
//   ここで一覧に取り込む（値を書く所は向こうの1か所。画面・ヒアリングシートも同じ値を読む）
// - 事務所の推定の値（defaults.estimates.values。値ID は「preset.」で始まる）があれば、その値を使う（statistics.ts の setOfficeEstimates が入れる）
// - 法令で決まる値（税率・耐用年数・制度の利率など）はここに置かない（事務所で変えられない）。前提条件の標準値・相続税の目安の不動産の評価の割合・
//   FP顧問料の料金表は、新しい世帯に写す事務所の既定値（0073）で別に扱う
import { ENGINE_PRESETS, type PresetDef, type PresetKind, type PresetUnit, type PresetUse } from "../../engine/src/sdk/estimates.ts";
import { officeBasisOf, officeEstimates } from "./statistics.ts";

export type { PresetDef, PresetKind, PresetUnit, PresetUse };

const NONE = "出典なし";
const p = (id: string, value: number | string, unit: PresetUnit, group: string, name: string, use: PresetUse, source: string = NONE, kind: PresetKind = "guide", rev = 1): PresetDef => ({ id, value, unit, group, name, source, kind, use, rev });

/**
 * 資産配分の資産の種類の目安（0252）: [キー, 名前, 期待リターン, 値動きの大きさ, 信託報酬, 期待リターンの根拠, 信託報酬の根拠]。期待リターンの null は目安を持たない
 * （預金の種類は前提条件の預金の利回りで計算する）。値を変えたら、その行の rev を上げる（p の最後の引数）
 */
const INVEST_CLASS_ROWS: readonly (readonly [string, string, string | null, string, string, string, string])[] = [
  ["equity.domestic", "国内株式", "0.05", "0.1919", "0.0015", "仮の値", "仮の値（国内株式のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["equity.global", "先進国株式", "0.06", "0.2035", "0.001", "仮の値", "仮の値（先進国株式のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["equity.emerging", "新興国株式", "0.07", "0.25", "0.002", "仮の値（先進国株式より高い期待リターンと値動きの相場の目安。統計で確認していない）", "仮の値（新興国株式のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["bond.domestic", "国内債券", "0.01", "0.026", "0.0015", "仮の値（国内の長期金利の水準の相場の目安。統計で確認していない）", "仮の値（国内債券のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["bond.global", "先進国債券", "0.01", "0.0972", "0.0015", "仮の値", "仮の値（先進国債券のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["bond.emerging", "新興国債券", "0.03", "0.12", "0.0025", "仮の値（先進国債券より高い金利と為替の値動きの相場の目安。統計で確認していない）", "仮の値（新興国債券のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["reit.domestic", "国内REIT", "0.04", "0.18", "0.002", "仮の値（外国REIT と同じ水準の目安。統計で確認していない）", "仮の値（国内REIT のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["reit.global", "外国REIT", "0.04", "0.18", "0.0025", "仮の値", "仮の値（外国REIT のインデックス型の投資信託のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["commodity", "コモディティ（金など）", "0.02", "0.18", "0.003", "仮の値（金などは利息・配当が無いので、株式より低い期待リターンの目安。統計で確認していない）", "仮の値（金の投資信託・ETF のよくある信託報酬の目安。商品の公表の値で確認していない）"],
  ["cash.deposit", "預金", "0.001", "0.005", "0", "仮の値", "預金に信託報酬はかからない"],
  ["cash.foreign", "外貨預金", null, "0.1", "0", "", "外貨預金に信託報酬はかからない（為替の手数料は利回りに含めて入れる）"],
];

/** GPIF の第5期の基本ポートフォリオの値動きの大きさの出典（0287。4つの資産の種類の値動きの大きさと相関に使う） */
export const GPIF_5TH_SOURCE = "GPIF「第5期中期目標期間における基本ポートフォリオについて（詳細）」p.10（2025年。過去30年間の政策ベンチマークの月次リターンから推計したリスク〔標準偏差〕と相関係数）";
/** 値動きの大きさを GPIF の第5期の値にした資産の種類（0287。rev 2） */
const GPIF_VOL_CLASSES: ReadonlySet<string> = new Set(["equity.domestic", "equity.global", "bond.domestic", "bond.global"]);

function investClassPresets(): PresetDef[] {
  const out: PresetDef[] = [];
  for (const [key, name, ret, vol, fee, retBasis, feeBasis] of INVEST_CLASS_ROWS) {
    if (ret !== null) out.push(p(`preset.invest.${key}.return`, ret, "pct", "前提条件・資産運用", `資産の種類の期待リターン: ${name}`, "fill", retBasis, "market"));
    const gpif = GPIF_VOL_CLASSES.has(key);
    out.push(p(`preset.invest.${key}.volatility`, vol, "pct", "前提条件・資産運用", `資産の種類の値動きの大きさ: ${name}`, "fill", gpif ? GPIF_5TH_SOURCE : "仮の値（相場の目安。統計で確認していない）", gpif ? "statistic" : "market", gpif ? 2 : 1));
    out.push(p(`preset.invest.${key}.fee`, fee, "pct", "前提条件・資産運用", `資産の種類の信託報酬（年）: ${name}`, "template", feeBasis, "market"));
  }
  return out;
}

/**
 * 資産の種類の間の相関の目安（0252。資産配分の表の「値動きの大きさ」を組み合わせるときと、運用のばらつき〔モンテカルロ。0287〕に使う。ふだんの計算には
 * 使わない）。国内株式・先進国株式・国内債券・先進国債券の6組は GPIF の第5期の基本ポートフォリオの相関係数（GPIF_5TH_SOURCE。0287）、ほかは原本の
 * 統計で確かめていない仮の値（相場の目安）。事務所の推定の値では変えられない（55組あるため。docs/estimates-review.md の「一覧に入れていない値」）。書いていない組は0
 */
const INVEST_CORRELATIONS: Readonly<Record<string, number>> = {
  "equity.domestic|equity.global": 0.692,
  "equity.domestic|equity.emerging": 0.5,
  "equity.global|equity.emerging": 0.8,
  "equity.domestic|bond.domestic": -0.254,
  "equity.global|bond.domestic": -0.125,
  "equity.domestic|bond.global": 0.271,
  "equity.global|bond.global": 0.56,
  "equity.emerging|bond.global": 0.3,
  "equity.domestic|bond.emerging": 0.3,
  "equity.global|bond.emerging": 0.5,
  "equity.emerging|bond.emerging": 0.6,
  "bond.domestic|bond.global": 0.073,
  "bond.domestic|bond.emerging": 0.1,
  "bond.global|bond.emerging": 0.6,
  "equity.domestic|reit.domestic": 0.6,
  "equity.global|reit.domestic": 0.4,
  "equity.emerging|reit.domestic": 0.4,
  "bond.domestic|reit.domestic": 0.1,
  "bond.global|reit.domestic": 0.2,
  "bond.emerging|reit.domestic": 0.3,
  "equity.domestic|reit.global": 0.6,
  "equity.global|reit.global": 0.6,
  "equity.emerging|reit.global": 0.5,
  "bond.global|reit.global": 0.3,
  "bond.emerging|reit.global": 0.5,
  "reit.domestic|reit.global": 0.5,
  "equity.domestic|commodity": 0.1,
  "equity.global|commodity": 0.3,
  "equity.emerging|commodity": 0.3,
  "bond.global|commodity": 0.4,
  "bond.emerging|commodity": 0.3,
  "reit.domestic|commodity": 0.1,
  "reit.global|commodity": 0.3,
  "equity.domestic|cash.foreign": 0.3,
  "equity.global|cash.foreign": 0.6,
  "equity.emerging|cash.foreign": 0.5,
  "bond.global|cash.foreign": 0.8,
  "bond.emerging|cash.foreign": 0.6,
  "reit.domestic|cash.foreign": 0.2,
  "reit.global|cash.foreign": 0.6,
  "commodity|cash.foreign": 0.5,
};

/** 資産の種類の間の相関の目安（同じ種類は1、書いていない組は0） */
export function investCorrelation(a: string, b: string): number {
  if (a === b) return 1;
  return INVEST_CORRELATIONS[`${a}|${b}`] ?? INVEST_CORRELATIONS[`${b}|${a}`] ?? 0;
}

/** 画面とヒアリングシートの目安（エンジンが引く目安は ENGINE_PRESETS） */
const APP_PRESETS: readonly PresetDef[] = [
  // ---- 住まい・ローン ----
  p("preset.housing.rent", 80000, "yen", "住まい・ローン", "家賃（月額。住まいが入っていないとき）", "fill", "出典なし（地域・人数の統計はまだ無い）", "market"),
  p("preset.housing.purchase.price", 40000000, "yen", "住まい・ローン", "住宅購入の予定: 物件の価格", "template", NONE, "market"),
  p("preset.housing.purchase.downRate", "0.1", "pct", "住まい・ローン", "住宅購入の予定: 頭金の割合（物件の価格に対する）", "template"),
  // 諸費用の割合は購入の種類の新築・中古で分ける（0052 の追記 2026-11-03）。種類を選ぶ前は新築の割合（前からの値のまま）
  p("preset.housing.purchase.costsRate", "0.05", "pct", "住まい・ローン", "住宅購入の予定: 諸費用の割合（新築・種類を選ぶ前。物件の価格に対する）", "template", "出典なし（諸費用の目安は新築3〜7%）"),
  p("preset.housing.purchase.costsRate.used", "0.08", "pct", "住まい・ローン", "住宅購入の予定: 諸費用の割合（中古。物件の価格に対する）", "template", "出典なし（諸費用の目安は中古6〜10%。仲介手数料が入る）"),
  p("preset.housing.purchase.afterMonths", 24, "months", "住まい・ローン", "住宅購入の予定: 購入の時期（今から）", "template"),
  // 注文住宅（土地を買って建てる。0115）: 土地の代金は持ち家の評価の土地の割合（preset.realEstate.landShare）で、物件の価格から分ける
  p("preset.housing.purchase.custom.landLeadMonths", 9, "months", "住まい・ローン", "注文住宅: 土地の決済から建物の引き渡しまで", "fill", "出典なし（設計・建築確認の2〜4か月と工事の4〜6か月の目安）"),
  p("preset.housing.purchase.costsRate.land", "0.06", "pct", "住まい・ローン", "注文住宅: 土地の諸費用の割合（土地の代金に対する）", "fill", "出典なし（仲介手数料〔上限は売買価格の3%＋6万円と消費税〕・登記・印紙・固定資産税の精算。目安は土地の代金の5〜8%）"),
  p("preset.housing.purchase.custom.bridgeRate", "0.03", "pct", "住まい・ローン", "注文住宅: つなぎ融資の金利（年）", "fill", "出典なし（金融機関が公表するつなぎ融資の金利は年2〜4%程度）", "market"),
  p("preset.housing.purchase.custom.bridgeFee", 100000, "yen", "住まい・ローン", "注文住宅: つなぎ融資の事務手数料・印紙代", "fill", "出典なし（金融機関で0〜10万円程度）", "market"),
  p("preset.housing.purchase.custom.interimShare", "0.6", "pct", "住まい・ローン", "注文住宅: 引き渡しの前に払う着工金・中間金の割合（建物の代金に対する）", "fill", "出典なし（建物の代金の支払いの目安: 契約金1割・着工金3割・中間金3割・引き渡しの残金3割）"),
  p("preset.housing.purchase.custom.interimMonths", 3, "months", "住まい・ローン", "注文住宅: 着工金・中間金を払ってから引き渡しまでの平均の月数", "fill", "出典なし（着工金は引き渡しの4〜5か月前、中間金は1〜2か月前ほど）"),
  p("preset.housing.propertyTax", 120000, "yen", "住まい・ローン", "固定資産税・都市計画税（年額）", "template"),
  p("preset.housing.maintenance", 15000, "yen", "住まい・ローン", "修繕費・管理費（月額。戸建て・建て方が分からないとき）", "template"),
  p("preset.housing.maintenance.condo", 25000, "yen", "住まい・ローン", "管理費・修繕積立金（月額。マンションの購入）", "template", "出典なし（管理費と修繕積立金の合計のよくある額）"),
  // 固定資産税・都市計画税の推定（購入の予定の持ち家。0112）。税率の標準・都市計画税の上限・住宅用地の特例・新築の軽減の年数と割合は法令の値で、
  // ここに置かない（app/src/workspace/input/propertyTax.ts。事務所で変えられない）
  p("preset.housing.propertyTax.landRatio", "0.7", "pct", "住まい・ローン", "固定資産税の推定: 土地の評価額の割合（土地の価格に対する）", "fill", "出典なし（土地の評価額は公示価格の7割程度が目安）"),
  // 新築の評価額（経過年数1年の経年減点補正率0.80を当てた後）の、建物の価格に対する割合。0.6 → 0.4（0181。docs/estimates-review.md の出典の欄）
  p("preset.housing.propertyTax.buildingRatio", "0.4", "pct", "住まい・ローン", "固定資産税の推定: 建物の評価額の割合（新築の評価額。建物の価格に対する）", "fill", "出典なし（新築の木造の戸建ての評価額は1㎡あたり約8.8万円〔固定資産の価格等の概要調書 令和6年度〕。建物の価格が1㎡あたり20〜25万円なら3.5〜4.4割）", "guide", 2),
  p("preset.housing.propertyTax.cityPlanningRate", "0.003", "pct", "住まい・ローン", "固定資産税の推定: 都市計画税の税率（上限0.3%。かからない所は0）", "fill", "出典なし（多くの市区町村が上限の0.3%）"),
  p("preset.housing.inheritedHomeAge", 30, "yearCount", "住まい・ローン", "相続する家の築年数の目安（計算の基準の年の。建った年が分からないとき）", "fill", "出典なし（親の世代が30〜40代で建てた家を、いま住んでいる親から相続する目安）"),
  p("preset.housing.repair.amount", 1000000, "yen", "住まい・ローン", "修繕・リフォームの行: 1回の額", "template"),
  // 住宅購入の予定の火災保険・地震保険（0224）。地震保険の基本料率・長期係数・割引は法令に近い値なので app/src/workspace/input/homeInsurance.ts の QUAKE_LAW
  p("preset.housing.homeInsurance.years", 5, "yearCount", "住まい・ローン", "住宅購入の予定: 火災保険・地震保険の契約の年数", "fill", "出典なし（火災保険・地震保険とも最長5年。新しい契約の多くが5年〔損害保険料率算出機構「火災保険・地震保険の概況」2025年度 第5表〕）"),
  p("preset.housing.homeInsurance.fire.m", 17900, "yen", "住まい・ローン", "住宅購入の予定: 火災保険料の目安（M構造〔マンション〕・保険金額1,000万円あたり5年分）", "fill", "損害保険料率算出機構「火災保険・地震保険の概況」2025年度（2024年度統計）第3表 住宅物件構造別統計表の新契約の保険料÷保険金額に、第5表 保険期間別統計表の5年の契約の保険料÷保険金額と全体の保険料÷保険金額の比（1.052）を掛けた、保険金額1,000万円あたり5年分の保険料（家財・補償の違い・会社の違いを平均した目安）。M構造 1.701‰×1.052", "statistic"),
  p("preset.housing.homeInsurance.fire.t", 22000, "yen", "住まい・ローン", "住宅購入の予定: 火災保険料の目安（T構造〔鉄骨・コンクリート造の戸建て〕・保険金額1,000万円あたり5年分）", "fill", "損害保険料率算出機構「火災保険・地震保険の概況」2025年度（2024年度統計）第3表 住宅物件構造別統計表の新契約の保険料÷保険金額に、第5表 保険期間別統計表の5年の契約の保険料÷保険金額と全体の保険料÷保険金額の比（1.052）を掛けた、保険金額1,000万円あたり5年分の保険料（家財・補償の違い・会社の違いを平均した目安）。T構造 2.095‰×1.052", "statistic"),
  p("preset.housing.homeInsurance.fire.h", 32500, "yen", "住まい・ローン", "住宅購入の予定: 火災保険料の目安（H構造〔木造の戸建て〕・保険金額1,000万円あたり5年分）", "fill", "損害保険料率算出機構「火災保険・地震保険の概況」2025年度（2024年度統計）第3表 住宅物件構造別統計表の新契約の保険料÷保険金額に、第5表 保険期間別統計表の5年の契約の保険料÷保険金額と全体の保険料÷保険金額の比（1.052）を掛けた、保険金額1,000万円あたり5年分の保険料（家財・補償の違い・会社の違いを平均した目安）。H構造 3.090‰×1.052", "statistic"),
  p("preset.housing.homeInsurance.condoShare", "0.5", "pct", "住まい・ローン", "住宅購入の予定: マンションの火災保険の保険金額の割合（物件の価格の建物の分に対する。専有部分）", "fill", "出典なし（共用部分は管理組合が保険に入るので、専有部分の建て直しの額の目安）"),
  p("preset.housing.homeInsurance.quakeShare", "0.5", "pct", "住まい・ローン", "住宅購入の予定: 地震保険の保険金額の割合（火災保険の保険金額に対する）", "fill", "地震保険に関する法律施行令（火災保険の保険金額の30〜50%。建物は5,000万円まで）の上の端（地震保険で建て直しの額に近づける割合）"),
  p("preset.housing.repair.everyYears", 10, "yearCount", "住まい・ローン", "修繕・リフォームの行: 間隔", "template"),
  p("preset.loan.mortgage.balance", 30000000, "yen", "住まい・ローン", "今の残高から入れる住宅ローン: 今の残高", "template"),
  p("preset.loan.mortgage.termYears", 35, "yearCount", "住まい・ローン", "住宅ローンの返済期間の標準", "template"),
  p("preset.loan.mortgage.payoffAge", 80, "age", "住まい・ローン", "住宅ローンの完済の年齢の上限（返済期間の標準を縮める）", "template"),
  p("preset.loan.addRate.fallback", "0.01", "pct", "住まい・ローン", "金利の段階を足すときの金利（前の段が無いとき）", "template", NONE, "market"),
  p("preset.loan.outlook.up1.after5", "0.005", "pct", "住まい・ローン", "変動金利の見込み「少し上がる」: 5年後の上乗せ", "template"),
  p("preset.loan.outlook.up1.after10", "0.01", "pct", "住まい・ローン", "変動金利の見込み「少し上がる」: 10年後の上乗せ", "template"),
  p("preset.loan.outlook.up2.after5", "0.01", "pct", "住まい・ローン", "変動金利の見込み「大きく上がる」: 5年後の上乗せ", "template"),
  p("preset.loan.outlook.up2.after10", "0.02", "pct", "住まい・ローン", "変動金利の見込み「大きく上がる」: 10年後の上乗せ", "template"),
  p("preset.loan.prepay.afterMonths", 60, "months", "住まい・ローン", "繰上返済の行: 時期（今から）", "template"),
  p("preset.loan.prepay.amount", 1000000, "yen", "住まい・ローン", "繰上返済の行: 額", "template"),
  p("preset.loan.rate.cardLoan", "0.15", "pct", "住まい・ローン", "ほかのローンの金利: カードローン・リボ", "template", NONE, "market"),
  p("preset.loan.rate.renovation", "0.025", "pct", "住まい・ローン", "ほかのローンの金利: リフォームローン", "template", NONE, "market"),
  p("preset.loan.rate.policyLoan", "0.03", "pct", "住まい・ローン", "ほかのローンの金利: 契約者貸付（保険）", "template", NONE, "market"),
  p("preset.loan.rate.other", "0.03", "pct", "住まい・ローン", "ほかのローンの金利: その他のローン", "template", NONE, "market"),
  p("preset.rental.loan.principal", 20000000, "yen", "住まい・ローン", "収益不動産のローン: 借入額", "template", NONE, "market"),
  p("preset.rental.loan.rate", "0.02", "pct", "住まい・ローン", "収益不動産のローン: 金利（固定。借り換えで前の金利が無いときも）", "template", NONE, "market"),
  p("preset.rental.loan.termYears", 25, "yearCount", "住まい・ローン", "収益不動産のローン: 返済期間", "template"),
  p("preset.rental.repair.afterMonths", 60, "months", "住まい・ローン", "収益不動産の大きな修繕: 時期（今から）", "template"),
  p("preset.rental.repair.amount", 1000000, "yen", "住まい・ローン", "収益不動産の大きな修繕: 額", "template"),
  p("preset.rental.refinance.termMonths", 240, "months", "住まい・ローン", "収益不動産のローンの借り換え: 返済期間", "template"),
  p("preset.loan.inherited.principal", 1000000, "yen", "住まい・ローン", "相続で受け継ぐ借金: 額", "template"),
  p("preset.loan.inherited.rate", "0.02", "pct", "住まい・ローン", "相続で受け継ぐ借金: 金利", "template", NONE, "market"),
  p("preset.loan.inherited.termYears", 5, "yearCount", "住まい・ローン", "相続で受け継ぐ借金: 返す年数", "template"),
  // ---- 生活費 ----
  p("preset.living.single", 140000, "yen", "生活費", "1人の世帯の基本生活費（月額）", "fill", "仮の値（統計の表に単身世帯が無い）"),
  p("preset.living.stage.childIndependence", "0.85", "pct", "生活費", "生活費の段階: 子の独立の後（今の生活費に対する割合）", "template"),
  p("preset.living.stage.retirement", "0.8", "pct", "生活費", "生活費の段階: 退職の後", "fill"),
  p("preset.living.stage.age70", "0.75", "pct", "生活費", "生活費の段階: 70歳から", "fill"),
  p("preset.living.stage.age80", "0.7", "pct", "生活費", "生活費の段階: 80歳から", "fill"),
  p("preset.living.stage.other", "0.9", "pct", "生活費", "生活費の段階: その他の節目", "template"),
  p("preset.living.annual.medical", 50000, "yen", "生活費", "年払いの支出のひな形: 通院・歯の治療（年額）", "template"),
  p("preset.living.annual.pet", 50000, "yen", "生活費", "年払いの支出のひな形: ペットの病気・けが（年額）", "template"),
  p("preset.living.annual.homecoming", 100000, "yen", "生活費", "年払いの支出のひな形: 帰省（年額）", "template"),
  p("preset.living.annual.appliances", 400000, "yen", "生活費", "年払いの支出のひな形: 家電・家具の買い替え（1回）", "template"),
  p("preset.living.annual.appliances.everyYears", 8, "yearCount", "生活費", "年払いの支出のひな形: 家電・家具の買い替えの間隔", "template"),
  p("preset.living.annual.fees", 30000, "yen", "生活費", "年払いの支出のひな形: 年会費・サブスクの年払い（年額）", "template"),
  p("preset.living.annual.smartphone", 120000, "yen", "生活費", "年払いの支出のひな形: スマホの買い替え（1台・1回）", "template"),
  p("preset.living.annual.smartphone.everyYears", 4, "yearCount", "生活費", "年払いの支出のひな形: スマホの買い替えの間隔", "template"),
  p("preset.living.annual.pc", 150000, "yen", "生活費", "年払いの支出のひな形: パソコンの買い替え（1回）", "template"),
  p("preset.living.annual.pc.everyYears", 5, "yearCount", "生活費", "年払いの支出のひな形: パソコンの買い替えの間隔", "template"),
  p("preset.living.annualRow", 100000, "yen", "生活費", "年1回・数年に1回の支出の行（年額）", "template"),
  p("preset.surplus.same", "0.6", "pct", "生活費", "黒字のうち貯金に回る割合（ずっと同じ）", "template"),
  p("preset.surplus.children.before", "0.5", "pct", "生活費", "黒字のうち貯金に回る割合（子育て中）", "template"),
  p("preset.surplus.children.after", "0.8", "pct", "生活費", "黒字のうち貯金に回る割合（末子の独立の後）", "template"),
  p("preset.surplus.retirement.before", "0.6", "pct", "生活費", "黒字のうち貯金に回る割合（退職の前）", "template"),
  p("preset.surplus.retirement.after", "0.8", "pct", "生活費", "黒字のうち貯金に回る割合（退職の後）", "template"),
  // ---- 教育 ----
  p("preset.education.outside.cram", 20000, "yen", "教育", "学校外の行: 塾（月額）", "template"),
  p("preset.education.outside.lessons", 8000, "yen", "教育", "学校外の行: 習い事（月額）", "template"),
  p("preset.education.outside.other", 5000, "yen", "教育", "学校外の行: その他（月額）", "template"),
  p("preset.education.scholarship.monthly", 50000, "yen", "教育", "貸与の奨学金: 月額", "template", "仮の値（返す年数は日本学生支援機構の返還年数算出表で決まる）"),
  p("preset.education.loan.rate", "0.046", "pct", "教育", "教育ローンの金利（国の教育ローン。固定）", "template", "日本政策金融公庫「国の教育ローン」の固定金利（令和8年11月2日現在。保証料は別）", "market", 2),
  p("preset.education.abroad", 3500000, "yen", "教育", "留学の費用", "template"),
  p("preset.education.otherRow", 100000, "yen", "教育", "その他の教育費の行（年額）", "template"),
  p("preset.education.childGift.amount", 1000000, "yen", "教育", "子の結婚の援助（1人）", "template", "よくある額"),
  // ---- 介護 ----
  p("preset.care.allowance", 30000, "yen", "介護", "仕送りの行（月額）", "template"),
  // ---- 給与・収入 ----
  // 統計の値が無いときの給与・賞与の仮の値。性別で分けない（0118。前の男女別の値の平均）
  p("preset.wage.provisional.regular.salary", 3800000, "yen", "給与・収入", "統計が無いときの給与（正社員。賞与を除く年額）", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.provisional.regular.bonus", 850000, "yen", "給与・収入", "統計が無いときの賞与（正社員）", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.provisional.civilServant.salary", 4250000, "yen", "給与・収入", "統計が無いときの給与（公務員）", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.provisional.civilServant.bonus", 1500000, "yen", "給与・収入", "公務員の賞与", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.provisional.contract.salary", 2900000, "yen", "給与・収入", "統計が無いときの給与（契約社員など）", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.provisional.contract.bonus", 250000, "yen", "給与・収入", "統計が無いときの賞与（契約社員など）", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.provisional.partTime.salary", 1250000, "yen", "給与・収入", "統計が無いときのパートの年収", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.provisional.executive.salary", 5400000, "yen", "給与・収入", "役員の報酬（年額）", "fill", "仮の値（性別で分けない。前の男女別の仮の値の平均。0118）"),
  p("preset.wage.partTime.weeklyHours", 15, "hours", "給与・収入", "パートの年収の推定の働く時間（週）", "fill"),
  p("preset.health.mutualAidRate", "0.0490", "pct", "給与・収入", "共済組合・健康保険組合の保険料率の目安（本人の負担分。協会けんぽの料率が読めないとき）", "fill", "仮の値"),
  p("preset.residentTax.socialInsuranceRatio", "0.15", "pct", "給与・収入", "住民税の概算で収入から引く社会保険料の割合", "fill", "仮定"),
  p("preset.work.retirementAge", 60, "age", "給与・収入", "定年（会社員）", "fill"),
  // 自営業は定年が無い。入れないと表の最後まで事業所得が入るので、推定の印で70歳を入れる（見本の自営業の世帯も70歳）
  p("preset.work.selfEmployedRetireAge", 70, "age", "給与・収入", "自営業の働く最後の年齢", "fill"),
  p("preset.retirement.executiveMultiplier", "1", "coef", "退職金", "役員の退職金の功績倍率", "fill", "出典なし（役員の地位でおよそ1.0〜3.0）"),
  p("preset.retirement.dbYears", 10, "yearCount", "退職金", "確定給付企業年金の年金で受け取る年数", "template"),
  p("preset.retirement.dbLumpShare", "0.5", "pct", "退職金", "確定給付企業年金の一時金と年金の併用: 一時金の割合", "template"),
  p("preset.work.employerSize", 300, "count", "給与・収入", "ヒアリングシートの勤め先の規模（空欄のとき。人）", "fill", "仮の値"),
  p("preset.work.employerSize.partTime", 30, "count", "給与・収入", "ヒアリングシートの勤め先の規模（パート。空欄のとき。人）", "fill", "仮の値"),
  p("preset.work.weeklyHours", 40, "hours", "給与・収入", "ヒアリングシートの勤務時間（空欄のとき。週）", "fill", "仮の値"),
  // パートの年収の推定（週15時間）とそろえた（2026-11-07。前は20時間）
  p("preset.work.weeklyHours.partTime", 15, "hours", "給与・収入", "ヒアリングシートの勤務時間（パート。空欄のとき。週）", "fill", "仮の値", "guide", 2),
  // ---- 車 ----
  p("preset.car.everyYears", 8, "yearCount", "車", "車の乗り換えの間隔", "fill", "仮の値"),
  p("preset.car.price", 2500000, "yen", "車", "車の新車の価格", "fill", "仮の値", "market"),
  p("preset.car.tradeIn", 500000, "yen", "車", "車の下取り", "fill", "仮の値", "market"),
  // 維持費の目安は車両の価格の帯で分ける（0253）: 軽・コンパクト（境目の額未満）・普通車・大型・高級車（境目の額以上）。境目ちょうどは上の帯。
  // 普通車の値ID は前のまま（前に事務所の値で上書きした事務所は、普通車の値として使い続ける）。自動車税は法令の値なので hearing/src/estimates.ts
  p("preset.car.band.smallBelow", 2000000, "yen", "車", "車の維持費の帯の境目: 軽・コンパクト（車両の価格がこの額未満）", "fill", "仮の値"),
  p("preset.car.band.largeFrom", 4000000, "yen", "車", "車の維持費の帯の境目: 大型・高級車（車両の価格がこの額以上）", "fill", "仮の値"),
  p("preset.car.upkeep.small", 250000, "yen", "車", "車の維持費の合計（軽・コンパクト。年額。自動車税・保険・車検・駐車場・燃料）", "fill", "仮の値", "market"),
  p("preset.car.upkeep", 360000, "yen", "車", "車の維持費の合計（普通車。年額。自動車税・保険・車検・駐車場・燃料）", "fill", "仮の値", "market"),
  p("preset.car.upkeep.large", 500000, "yen", "車", "車の維持費の合計（大型・高級車。年額。自動車税・保険・車検・駐車場・燃料）", "fill", "仮の値", "market"),
  p("preset.car.insurance.small", 55000, "yen", "車", "車の任意保険（軽・コンパクト。年額）", "fill", "仮の値", "market"),
  p("preset.car.insurance", 70000, "yen", "車", "車の任意保険（普通車。年額）", "fill", "仮の値", "market"),
  p("preset.car.insurance.large", 100000, "yen", "車", "車の任意保険（大型・高級車。年額）", "fill", "仮の値", "market"),
  p("preset.car.inspection.small", 70000, "yen", "車", "車検1回の費用（軽・コンパクト。法定費用と整備）", "fill", "仮の値", "market"),
  p("preset.car.inspection", 100000, "yen", "車", "車検1回の費用（普通車。法定費用と整備）", "fill", "仮の値", "market"),
  p("preset.car.inspection.large", 130000, "yen", "車", "車検1回の費用（大型・高級車。法定費用と整備）", "fill", "仮の値", "market"),
  p("preset.car.fuel.small", 80000, "yen", "車", "車の燃料（軽・コンパクト。年額）", "fill", "仮の値", "market"),
  p("preset.car.fuel", 100000, "yen", "車", "車の燃料（普通車。年額）", "fill", "仮の値", "market"),
  p("preset.car.fuel.large", 140000, "yen", "車", "車の燃料（大型・高級車。年額）", "fill", "仮の値", "market"),
  p("preset.car.keepYears", 13, "yearCount", "車", "買い替えない車を手放すまでの年数（買ってから）", "fill", "自動車検査登録情報協会「平均使用年数」令和7年3月末の乗用車（軽自動車を除く）13.35年を丸めた値", "statistic"),
  p("preset.car.keepYearsOwned", 5, "yearCount", "車", "今の車に乗り続けるときの手放すまでの年数（今から）", "fill"),
  p("preset.car.residual.year3", "0.5", "pct", "車", "下取り・売却の残価（3年乗ったとき。車両の価格に対する割合）", "fill", "ひな形"),
  p("preset.car.residual.year5", "0.35", "pct", "車", "下取り・売却の残価（5年）", "fill", "ひな形"),
  p("preset.car.residual.year8", "0.15", "pct", "車", "下取り・売却の残価（8年）", "fill", "ひな形"),
  p("preset.car.residual.year10", "0.05", "pct", "車", "下取り・売却の残価（10年以上）", "fill", "ひな形"),
  p("preset.car.loan.share", "0.8", "pct", "車", "自動車ローンの借入の割合（下取りを引いた額に対する）", "template"),
  p("preset.car.loan.termMonths", 60, "months", "車", "自動車ローンの返済期間", "template"),
  p("preset.car.loan.principal", 2000000, "yen", "車", "今返している自動車ローン: 借入額", "template"),
  p("preset.car.afterMonthly", 10000, "yen", "車", "車を手放した後の移動の費用（月額）", "template", "よくある額"),
  p("preset.car.oldRepair", 100000, "yen", "車", "古くなってからの車の修理費（年額。買ってから10年後から）", "template", "よくある額"),
  p("preset.car.supplies", 50000, "yen", "車", "車の修理・用品などの行（年額）", "template", "よくある額"),
  // ---- 万一・保険 ----
  p("preset.insurance.surgeryRatio", 10, "count", "万一・保険", "手術の給付（入院日額の何倍か）", "template", "ひな形"),
  p("preset.insurance.lowSurrender.duringRate", "0.7", "pct", "万一・保険", "低解約返戻金型終身保険: 払込中の解約返戻率（払った保険料の累計に対する）", "template", "目安（払込中の返戻金を抑える型は、払込中に払った保険料の累計の7割ほどの設計が多い。商品で違うので設計書の率に直す）"),
  p("preset.insurance.lowSurrender.endRate", "1.05", "pct", "万一・保険", "低解約返戻金型終身保険: 払込が終わった時の解約返戻率（払った保険料の累計に対する）", "template", "目安（払込が終わると、払った保険料の累計を少し上回る設計が多い。商品で違うので設計書の率に直す）"),
  p("preset.contingency.illness.months", 12, "months", "万一・保険", "大きな病気: 働けない期間", "template", "仮の値"),
  p("preset.contingency.illness.medicalMonthly", 600000, "yen", "万一・保険", "大きな病気: 医療費（月額）", "template", "仮の値"),
  p("preset.contingency.illness.medicalMonths", 6, "months", "万一・保険", "大きな病気: 医療費のかかる期間", "template", "仮の値"),
  p("preset.contingency.illness.afterRatio", "0.7", "pct", "万一・保険", "大きな病気: 働けない期間の後の収入（元の収入に対する割合）", "template", "仮の値"),
  p("preset.contingency.hospitalDays.cancer", 20, "days", "万一・保険", "入院の日数の想定（がん）", "template", "患者調査の平均在院日数を丸めた仮の値（版は未確認）", "statistic"),
  p("preset.contingency.hospitalDays.heartStroke", 30, "days", "万一・保険", "入院の日数の想定（心疾患・脳卒中）", "template", "患者調査の平均在院日数を丸めた仮の値（版は未確認）", "statistic"),
  p("preset.contingency.hospitalDays.other", 10, "days", "万一・保険", "入院の日数の想定（その他）", "template", "患者調査の平均在院日数を丸めた仮の値（版は未確認）", "statistic"),
  // ---- 前提条件・資産運用（前提条件の標準値〔物価・賃金・運用利回り〕は 0073 の事務所の既定値で別に扱う） ----
  // 資産配分の資産の種類ごとの期待リターン（信託報酬を引く前）・値動きの大きさ・信託報酬（0252。種類は app の input/savings/model.ts の CLASSES）。
  // どれも原本の統計で確かめていない仮の値（相場の目安）。期待リターンは推定の印で世帯に書き、値動きの大きさは表示だけ、信託報酬は新しく割合の表に
  // 足す種類に入れる値（ひな形）。前の「外国株」「債券」「REIT」（equity.global・bond.global・reit.global）の値は変えず、名前だけ先進国・外国に読み替えた
  ...investClassPresets(),
  p("preset.withdrawal.startAge", 65, "age", "前提条件・資産運用", "取り崩しの計画: 始める年齢", "template", "仮の値"),
  p("preset.withdrawal.monthly", 150000, "yen", "前提条件・資産運用", "取り崩しの計画: 定額の月額", "template", "仮の値"),
  p("preset.withdrawal.rate", "0.04", "pct", "前提条件・資産運用", "取り崩しの計画: 定率の割合（年）", "template", "仮の値"),
  p("preset.assumptions.warn.investmentReturn", "0.05", "pct", "前提条件・資産運用", "注意の線: 運用利回りの上限", "template", "初めの線の仮の値"),
  p("preset.assumptions.warn.inflationHigh", "0.04", "pct", "前提条件・資産運用", "注意の線: 物価上昇率の上限", "template", "初めの線の仮の値"),
  // ---- ライフイベント ----
  p("preset.events.general", 500000, "yen", "ライフイベント", "ライフイベントの支出の行（1回）", "template"),
  p("preset.events.childSupport", 40000, "yen", "ライフイベント", "養育費を払う行（月額）", "template"),
  p("preset.events.realEstateCost", 1000000, "yen", "ライフイベント", "不動産の一時の経費の行（1回）", "template"),
  p("preset.events.other", 100000, "yen", "ライフイベント", "その他の支出の行（1回）", "template"),
  p("preset.events.comingOfAge", 150000, "yen", "ライフイベント", "子の成人式（1人）", "template", "よくある額"),
  p("preset.events.funeral", 1200000, "yen", "ライフイベント", "親の葬儀（世帯が払う分。1回）", "template", "よくある額"),
  p("preset.events.memorial", 200000, "yen", "ライフイベント", "法事（1回）", "template", "よくある額"),
];

/** 事務所で変えられるコードの中の目安の一覧（画面・ヒアリングシートの目安と、エンジンが引く目安） */
export const PRESETS: readonly PresetDef[] = [...APP_PRESETS, ...ENGINE_PRESETS];

const BY_ID: ReadonlyMap<string, PresetDef> = new Map(PRESETS.map((d) => [d.id, d]));

/** 目安の定義（無ければ undefined） */
export const presetDef = (id: string): PresetDef | undefined => BY_ID.get(id);

/** 目安の値ID か */
export const isPresetId = (id: string): boolean => BY_ID.has(id);

/** 目安の公式の値（事務所の値を当てない値。知らない値ID は投げる。打ち間違いをテストで見つけるため） */
export function officialPreset(id: string): number | string {
  const d = BY_ID.get(id);
  if (d === undefined) throw new Error(`unknown preset: ${id}`);
  return d.value;
}

/** 事務所の推定の値（無ければ null）と、その根拠の文 */
function officeOf(id: string): { value: number | string; basis: string } | null {
  const o = officeEstimates()[id];
  if (o === undefined) return null;
  return typeof o.value === "number" || typeof o.value === "string" ? { value: o.value, basis: o.basis } : null;
}

/** 目安の値（事務所の推定の値があればその値） */
export function presetValue(id: string): number | string {
  const off = officialPreset(id);
  return officeOf(id)?.value ?? off;
}

/** 目安の数（額・月数・日数。率は Number にした値） */
export const presetNum = (id: string): number => Number(presetValue(id));

/** 目安の率（10進の文字） */
export const presetRate = (id: string): string => String(presetValue(id));

/** 事務所の推定の値に置き換えているか */
export const presetIsOffice = (id: string): boolean => officeOf(id) !== null;

/**
 * 目安の根拠の文: describe（値から作る文。例 v → 「家賃 月8万円」）。事務所の推定の値なら、事務所の根拠の文そのもの（FP が書いた文か、
 * 自動の文「事務所の目安（変えた年月）」。ほかの文を足さない。事務所の値から作った推定を、根拠の文が完全に同じかで見分けるため）。
 * 文は値から作るので、一覧の値を変えれば文も変わる（見直しのときに文を直さなくてよい）
 */
export function presetText(id: string, describe: (v: number | string) => string): string {
  return officeBasisOf(id) ?? describe(officialPreset(id));
}

/** 事務所の推定の値の根拠の文（ids のうち最初の、事務所の値がある値。無ければ null。statistics.ts の officeBasisOf） */
export { officeBasisOf };
