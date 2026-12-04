// 計算式ID（エンジンの出力のお金の動きの formula）の、根拠の表示での名前と説明。
// 計算式IDの名前はまだ登録簿に無いので、画面の側に置く（登録簿 registry/ に formulas を足すことを提案している）。
// 載っていない計算式IDは、IDのまま表示する

// 国民健康保険料の区分ごとの説明。料率の入力が無いときは全国の目安で計算する（目安であることを根拠の表示で示す）
const NATIONAL_HEALTH = (part: string) =>
  `${part} ＝ 前年の所得（基礎控除の後）× 所得割の率 ＋ 均等割 × 人数 ＋ 平等割（低所得の軽減の後。賦課限度額まで）。料率の入力が無いときは全国の目安（公式の統計の全国の平均）で計算する。お住まいの市区町村の料率で変わる`;
const CONTINUATION = "任意継続の保険料 ＝ 退職したときの標準報酬月額（協会けんぽは全被保険者の平均の額が上限）× 保険料率（健康保険・40〜64歳の介護保険・支援金。全額を本人が払う）。最長2年";

export const FORMULA_LABELS: Readonly<Record<string, { label: string; text: string }>> = {
  "income.salary.monthly": { label: "月々の給与", text: "月々の給与 ＝ 年収（賞与を除く）÷ 12 を、昇給率で毎年延ばしたもの" },
  "income.salary.bonus": { label: "賞与", text: "賞与 ＝ 年間の賞与を支給月に分けたもの（昇給率で毎年延ばす）" },
  "pension.oldAge.basic.payment": {
    label: "老齢基礎年金",
    text: "老齢基礎年金 ＝ 満額 × 保険料を納めた月数 ÷ 上限の月数 × 受け取り開始の調整（繰上げは減額・繰下げは増額）。付加年金のある人は、200円 × 付加保険料を納めた月数 × 受け取り開始の調整 を足す",
  },
  "socialInsurance.nationalPension.additional": { label: "付加保険料", text: "付加保険料 ＝ 月400円（第1号被保険者の月。翌月に払う。社会保険料控除に入る。保険料の免除の月と国民年金基金の掛金を出す月は納めない）" },
  "pension.oldAge.employee.payment": { label: "老齢厚生年金", text: "老齢厚生年金 ＝ 平均標準報酬額 × 乗率 × 加入月数 × 受け取り開始の調整" },
  "pension.supplementaryBenefit.payment": { label: "年金生活者支援給付金", text: "年金生活者支援給付金 ＝ 所得の条件を満たす年の給付の月額 × 月数" },
  "retirement.benefit.lumpSum.lumpSum": { label: "退職一時金", text: "退職一時金 ＝ 入力した額（退職の月に受け取る）" },
  "benefit.childAllowance.monthly": { label: "児童手当", text: "児童手当 ＝ 子の年齢と人数による月額 × 月数（支給月にまとめて受け取る）" },
  "education.support.highSchool": { label: "高等学校等就学支援金", text: "就学支援金 ＝ 制度の支給額（授業料に充てる）" },
  "education.nurseryFee.auto": {
    label: "保育料（自動計算・目安）",
    text: "保育料 ＝ 国の基準の上限（父母の市町村民税の所得割の合計の段階。4〜8月は前年度、9〜3月はその年度の住民税）× 多子の軽減（2人目は半額・3人目から0円）× 保育料の水準（国の基準に対する割合。目安 80%）。住民税非課税の世帯と3歳になった後の4月からは0円",
  },
  "education.nurseryFee.input": { label: "保育料", text: "保育料 ＝ 入力した月額 × 教育費の上昇率での延ばし（3歳になった後の4月からは0円。自治体の独自の無償化を選んだ認可の施設は、その月は0円）" },
  "education.nurseryFee.extended": { label: "延長保育", text: "延長保育 ＝ 入力した月額 × 教育費の上昇率での延ばし（通い始めから3歳になった後の4月の前の月まで。無償化の対象外）" },
  "education.nurseryFee.extra": { label: "保育料とは別にかかるお金", text: "保育料とは別にかかるお金 ＝ 教材・被服・保護者会・遠足・通園などの年額（入力か統計の平均）÷ 12 × 教育費の上昇率での延ばし（3歳になった後の4月の前の月まで）" },
  "education.cost.abroad": { label: "留学", text: "留学 ＝ 1回の額（今の値段）× 教育費の上昇率での延ばし（その学年の4月。短期は8月）" },
  "education.cost.school": { label: "学校の費用", text: "学校の費用 ＝ 学習費総額 − 学校外活動費 − 入学金等（子供の学習費調査の平均。入学金等は入学の前にまとめて払う。部活動などの費用を入れた段は教科外活動費をその額に入れ替える。教育費の上昇率で延ばす）" },
  "education.cost.entrance": { label: "入学金", text: "入学金 ＝ 入れた額か統計の平均（大学・短大は入学金の平均。幼稚園〜高校は子供の学習費調査の入学金等〔全学年の平均〕× 在学年数の標準）× 教育費の上昇率での延ばし（入学の前の2月。国公立の大学は3月）" },
  "education.cost.examEstimate": { label: "受験・併願の費用（推定）", text: "受験・併願の費用 ＝ 日本政策金融公庫「教育費負担の実態調査」令和3年度の平均（受験料・受験の交通費・宿泊費と、入学しなかった学校への納付金。入学先ごと）× 教育費の上昇率での延ばし（入学の前の1月）" },
  "education.cost.outOfSchool": { label: "学校外活動費", text: "学校外活動費 ＝ 子供の学習費調査の平均か、学校ごとに入れた月額 × 12（塾・習い事など。高専・大学などは入れた月額だけ。教育費の上昇率で延ばす）" },
  "education.cost.schoolLunchRelief": {
    label: "学校の費用（給食費の負担軽減を引いた額）",
    text: "学校の費用 ＝ 学習費総額 − 学校外活動費 − 学校給食費の負担軽減（公立小学校は令和8年度から国の基準額 月5,200円×11か月まで。自治体が無償化していれば全額）",
  },
  "expense.living.monthly": { label: "基本生活費", text: "基本生活費 ＝ 毎月の生活費 × 物価上昇率での延ばし" },
  "expense.living.stage": { label: "基本生活費（段階）", text: "段階の後の生活費 ＝ 毎月の生活費 × 段階の割合（子の独立・退職・80歳など） × 物価上昇率での延ばし" },
  "expense.periodic.payment": { label: "何年かごとの支出", text: "何年かごとの支出 ＝ 1回の額（何年かごとに払う）" },
  "debt.schedule.equalPayment": { label: "住宅ローンの返済", text: "毎月の返済額 ＝ 元利均等返済（金利の見直し・5年ルール・125%ルールを含む）" },
  "housing.residence.landDownPayment": { label: "土地の決済の頭金", text: "土地の決済の頭金 ＝ 頭金のうち土地の決済で払う額（注文住宅。頭金の合計の内数）" },
  "housing.residence.landCosts": { label: "土地の諸費用", text: "土地の諸費用 ＝ 諸費用のうち土地の決済で払う額（注文住宅。諸費用の合計の内数）" },
  "housing.residence.buildingPayment": { label: "建物の代金の支払い", text: "建物の代金の支払い ＝ 引き渡しの前に頭金から払う契約金・着工金・中間金（注文住宅。頭金の合計の内数）" },
  "housing.residence.propertyTax": { label: "固定資産税", text: "固定資産税 ＝ 入力した年額" },
  "housing.residence.propertyTaxSettlement": { label: "固定資産税の精算（購入の年）", text: "固定資産税の精算 ＝ 年額 × 引き渡しの月から12月までの月数 ÷ 12（購入の年の税は1月1日の持ち主の売主にかかり、買い主は月割りを売主に払う）" },
  "housing.residence.maintenance": { label: "修繕費", text: "修繕費 ＝ 月額 × 上昇率での延ばし" },
  "housing.residence.fireInsurance": { label: "火災保険", text: "火災保険料 ＝ 住宅購入の予定に入れた契約の年数分の保険料（買った月と、その後は契約の年数ごとに払う。住み終わりの月より前の更新まで）" },
  "housing.residence.earthquakeInsurance": { label: "地震保険", text: "地震保険料 ＝ 住宅購入の予定に入れた契約の年数分の保険料（火災保険と同じ月に払う。年数で割った額を毎年の地震保険料控除に入れる）" },
  "housing.valuation.sale": { label: "持ち家の売却の手取り", text: "売却の手取り ＝ 売却価格（入れていなければその年の評価額）− 売却価格 × 売却の費用の割合（譲渡所得の税は別の行）" },
  "housing.valuation.saleTax": { label: "持ち家の譲渡所得の税", text: "譲渡所得の税 ＝ 入れた額（所得税・住民税の合計。売った月に払う。税の自動の計算はまだ無い）" },
  "asset.realEstate.rent": { label: "家賃収入", text: "家賃収入 ＝ 満室時の家賃（月額） × (1 − 空室率)（今の実際の家賃収入で入れた物件は、その額のまま。家賃は変化率で毎年動かす）" },
  "asset.realEstate.expenses": { label: "不動産の経費", text: "経費 ＝ 年額 ÷ 12 ＋ 受け取る家賃 × 家賃に対する割合（管理費・修繕積立金・固定資産税・管理委託料など）" },
  "asset.realEstate.repair": { label: "大きな修繕", text: "大きな修繕 ＝ 入力した額（その月に払う一時の支出。貸している月なら、全額をその年の不動産所得の経費にする）" },
  "asset.realEstate.purchase": { label: "収益不動産の取得（自己資金）", text: "自己資金 ＝ 入力した自己資金（入れていなければ、購入代金・建築費 ＋ 取得の諸費用 − これから借りるこの物件のローンの借入額）。買う・建てる月に払う" },
  "asset.realEstate.sale": { label: "不動産の売却の手取り", text: "売却の手取り ＝ 売却価格（入れていなければその年の評価額）− 売却価格 × 売却の費用の割合（譲渡所得の税は別の行。ローンを返すときは返済の行）" },
  "asset.heldSale.sale": { label: "資産の売却の手取り", text: "売却の手取り ＝ 売却価格（入れていなければその年の年末の評価額）− 売却価格 × 売却の費用の割合（不動産の譲渡所得の税は別の行。その他の資産の譲渡所得は所得税・住民税の行に入る）" },
  "tax.realEstateSale.incomeTax": {
    label: "不動産の譲渡所得の所得税",
    text: "所得税 ＝ 譲渡所得（売却価格 −（取得費 ＋ 売却の費用））× 15%（長期）・30%（短期）＋ 復興特別所得税・防衛特別所得税。取得費 ＝ 取得価額 ＋ 取得時の諸費用 − 建物の減価償却の累計（売却価格の5%のほうが大きければそれ）。翌年3月に払う",
  },
  "tax.realEstateSale.residentTax": { label: "不動産の譲渡所得の住民税", text: "住民税 ＝ 譲渡所得 × 5%（長期）・9%（短期）。翌年度に4回に分けて払う" },
  "debt.schedule.equalPrincipal": { label: "ローンの返済（元金均等）", text: "毎月の返済額 ＝ 元金 ÷ 返済の月数 ＋ その月の利息（元金均等返済）" },
  "debt.schedule.prepaymentFee": { label: "繰上返済の手数料", text: "繰上返済の手数料 ＝ 入力した額（繰上返済の月に払う）" },
  "debt.schedule.refinanceCosts": { label: "借り換えの費用", text: "借り換えの費用 ＝ 入力した額（借り換えの月に払う。借入に含めるときは払わない）" },
  "debt.schedule.salePayoff": { label: "売ったときのローンの返済", text: "物件を売る月に、その月の返済の後のローンの残高を一括で返す" },
  "insurance.premiumPayment.monthly": { label: "保険料", text: "保険料 ＝ 契約の保険料（払込の期間の間）" },
  "plan.cashflow.closing": { label: "年末の金融資産", text: "年末の金融資産 ＝ 年初の残高 ＋ 年間収支 ＋ 運用益" },
  "plan.cashflow.debt": { label: "年末の借入の残高", text: "年末の残高 ＝ 返済の予定から計算した残高" },
  "plan.cashflow.contribution": { label: "NISAへの積立", text: "積立 ＝ 毎月の積立額（年の上限まで）" },
  "plan.cashflow.fromDeposit": { label: "預金から移す", text: "預金から移す ＝ 入れた時期に、入れた額を預金から移す（NISA は成長投資枠の年の枠・生涯の枠の残りまで。超えた分は預金に残す。0258）" },
  "plan.cashflow.surplus": { label: "ゆとりの支出", text: "ゆとりの支出 ＝ 黒字（年間収支 − 退職金などの一時金の収入）− 貯まる額（黒字 × 黒字のうち貯まる割合。上限を入れたときは上限まで）。黒字の年だけ（取り崩しの計画がある年は差し引かない）" },
  "plan.cashflow.cryptoGainsTax": { label: "暗号資産の譲渡益の税", text: "税 ＝ （取り崩した額 − 取得価額のうち売った割合の分 − 繰り越した暗号資産の譲渡損失）× 約20.315%（所得税15%・復興特別所得税・住民税5%。2028年からの申告分離課税。売った年に引く）" },
  "plan.cashflow.account": { label: "年末の残高", text: "年末の残高 ＝ 年初の残高 ＋ その年の出入り ＋ 運用益" },
  "incomeTax.annual.withholding": { label: "所得税（源泉徴収）", text: "所得税 ＝（所得 − 所得控除）× 税率 − 税額控除 ＋ 復興特別所得税" },
  "incomeTax.annual.settlement": { label: "所得税（精算）", text: "年末調整・確定申告での精算" },
  "residentTax.special.installment": { label: "住民税（給与から）", text: "住民税 ＝（前年の所得 − 所得控除）× 税率 − 税額控除 ＋ 均等割" },
  "residentTax.ordinary.installment": { label: "住民税（普通徴収）", text: "住民税 ＝（前年の所得 − 所得控除）× 税率 − 税額控除 ＋ 均等割" },
  "socialInsurance.health.monthly": { label: "健康保険料", text: "健康保険料 ＝ 標準報酬月額 × 保険料率（本人の負担分）" },
  "socialInsurance.health.bonus": { label: "健康保険料（賞与）", text: "健康保険料 ＝ 標準賞与額 × 保険料率（本人の負担分）" },
  "socialInsurance.pension.monthly": { label: "厚生年金保険料", text: "厚生年金保険料 ＝ 標準報酬月額 × 保険料率（本人の負担分）" },
  "socialInsurance.pension.bonus": { label: "厚生年金保険料（賞与）", text: "厚生年金保険料 ＝ 標準賞与額 × 保険料率（本人の負担分）" },
  "socialInsurance.care.monthly": { label: "介護保険料", text: "介護保険料 ＝ 標準報酬月額 × 保険料率（40〜64歳）" },
  "socialInsurance.employment.monthly": { label: "雇用保険料", text: "雇用保険料 ＝ 賃金 × 保険料率" },
  "socialInsurance.childSupport.monthly": { label: "子ども・子育て支援金", text: "支援金 ＝ 標準報酬月額 × 支援金率" },
  "socialInsurance.nationalHealth.medical": { label: "国民健康保険料（医療分）", text: NATIONAL_HEALTH("医療分") },
  "socialInsurance.nationalHealth.elderlySupport": { label: "国民健康保険料（後期高齢者支援金分）", text: NATIONAL_HEALTH("後期高齢者支援金分") },
  "socialInsurance.nationalHealth.care": { label: "国民健康保険料（介護分）", text: NATIONAL_HEALTH("介護分（40〜64歳）") },
  "socialInsurance.nationalHealth.childSupport": { label: "国民健康保険料（子ども・子育て支援金分）", text: NATIONAL_HEALTH("子ども・子育て支援金分") },
  "socialInsurance.nationalHealth.assessed": { label: "国民健康保険料（決定通知書の額）", text: "国民健康保険料 ＝ 入力した決定通知書の年額（納期に分ける）" },
  "socialInsurance.continuation.health": { label: "健康保険料（任意継続）", text: CONTINUATION },
  "socialInsurance.continuation.care": { label: "介護保険料（任意継続）", text: CONTINUATION },
  "socialInsurance.continuation.childSupport": { label: "子ども・子育て支援金（任意継続）", text: CONTINUATION },
};

/**
 * 制度の値を使わず、入力した値だけから出す計算式（0127）。根拠の「使った制度の値」に、その部品がほかの計算（譲渡所得など）のために読んだ
 * 制度の値を並べないようにする（家賃収入・不動産の経費・大きな修繕・売却の手取り・年末の借入の残高）
 */
export const INPUT_ONLY_FORMULAS: ReadonlySet<string> = new Set(["asset.realEstate.rent", "asset.realEstate.expenses", "asset.realEstate.repair", "asset.realEstate.purchase", "asset.realEstate.sale", "plan.cashflow.debt"]);

/** 住まい以外の不動産のローン（負債の property）の返済の計算式の名前（住宅ローンの名前で出さない。0127） */
export const PROPERTY_LOAN_LABELS: Readonly<Record<string, string>> = {
  "debt.schedule.equalPayment": "ローンの返済（元利均等）",
  "debt.schedule.equalPrincipal": "ローンの返済（元金均等）",
};
