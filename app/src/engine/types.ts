// 計算エンジンの入出力のうち、画面が使う部分の型（正は engine/schemas/ の JSON Schema。0006 の5）

/** 値の箱（0008 の2） */
export interface Box<T> {
  value: T | null;
  state: string;
  origin: { kind: string };
}

/** 時点（0003 の6）: 絶対の年月・構成員の年齢・名前つきイベントから。3つの形のどれか1つだけを持つ */
export interface Timepoint {
  at?: string;
  event?: string;
  /** 出来事からのずらし（負も可） */
  offset?: { years?: number; months?: number };
  /** 年齢: months は 0〜11（省略は0）。ageSwitch の省略は reachMonth（年齢に達する月） */
  memberAge?: { member: string; years: number; months?: number; ageSwitch?: string };
}

/** 住宅購入の予定の火災保険・地震保険（0224）。保険料は years 年分を一括で払う額 */
export interface HomeInsurance {
  years: number;
  fire: Box<number>;
  earthquake: Box<number>;
  /** 建物のある都道府県（"01"〜"47"。地震保険料の推定の元だけ） */
  prefecture?: string;
  /** 買った後の本当の契約を保険の入力項目（損害保険）で入れた（ここでは数えない） */
  countedInInsurance?: boolean;
}

export interface Member {
  id: string;
  kind: "self" | "spouse" | "child" | "parent" | "grandparent" | "other" | string;
  birth: { birthYearMonth: string; bornOnFirst: boolean };
  sex: "male" | "female" | string;
  joins?: Timepoint | null;
  leaves?: Timepoint | null;
  expected?: boolean;
  /** 0078: 老齢年金の受給を始める月（年金の記録が無い人＝推計の区分。記録があれば記録の claim を使う。省略は65歳に達した月の翌月） */
  pensionClaim?: { basic?: Timepoint; employee?: Timepoint };
  /** 0283: 付加年金。paidMonths は計算基準月より前に付加保険料を納めた月数（省略は0）、paying は計算基準月から第1号の月に付加保険料（月400円）を納めるか（省略は納めない） */
  additionalPension?: { paidMonths?: number; paying?: boolean };
  /** 0081: 所得税の申告の仕方（青色・白色）と青色申告特別控除の区分（65万円 electronic・55万円 doubleEntry・10万円 simple。省略は simple）。省略は白色 */
  taxReturn?: { method: "blue" | "white"; blueDeduction?: "electronic" | "doubleEntry" | "simple" };
  support?: { dependent?: boolean; cohabiting?: boolean; allowance?: number };
  /** 0156: 配偶者の関係が無い期間の婚姻の状態（ひとり親控除・寡婦控除の判定）。省略は婚姻していないとみなす（寡婦控除は判定しない） */
  maritalStatus?: "unmarried" | "divorced" | "bereaved" | "married";
  /** 0105: 会社の借入の連帯保証の額（役員として働く人の今の額。負債には入れず、資産と負債のタブで図の外に見せる。計算には使わない） */
  companyGuarantee?: Box<number>;
  /** 世帯の外の家族（0035 の4。家計を世帯と別にする家族）。期間は家計を1つにする期間（living は生活費の人数、income は収入を世帯に入れる） */
  outside?: OutsideFamily;
  /** 世帯の外の家族のお金（0042。簡易の家計）。預金を入れたときだけ計算する。その人が介護を受ける費用は、まずこのお金から払い、尽きた月から世帯が払う */
  wallet?: OutsideWallet;
}

export interface OutsideWallet {
  /** 預金など（今の残高） */
  balance?: Box<number>;
  /** 生活費（月額） */
  living?: Box<number>;
  /** 公的年金（年額）。空はエンジンの推計 */
  pension?: Box<number>;
  /** 一時の入金 */
  lumpSums?: { id: string; at: Timepoint; amount: Box<number> }[];
}

export interface OutsideFamily {
  of?: string;
  periods: { id?: string; from: Timepoint | null; to: Timepoint | null; living?: boolean; income?: boolean }[];
  employeeInsurance?: boolean;
}

/** 関係（0008 の3 の辺）。id は並びの要素の ID（0035 の5。同じ2人の配偶者の関係を期間で分けて複数持てる） */
export type Relation = { id?: string; type: "spouse"; a: string; b: string; marriage: "legal" | "deFacto"; from: Timepoint | null; to: Timepoint | null } | { id?: string; type: "parentOf"; parent: string; child: string };

export interface HouseholdEvent {
  id: string;
  kind: string;
  member?: string;
  at: Timepoint;
}

export interface EmploymentPeriod {
  id: string;
  member: string;
  from: Timepoint;
  to: Timepoint | null;
  type: string;
  leaveKind?: string;
  healthInsurance?: { kind: string; insurer?: string; [key: string]: unknown };
  pensionCategory?: string;
  employer?: { size?: number; weeklyHours?: string; [key: string]: unknown };
  salary?: { annual: Box<number>; bonus?: Box<number>; growth?: SalaryGrowth; [key: string]: unknown };
  /** 事業所得。growth.rate はこの期間の増減率（年。省略は前提の賃金上昇率。0040） */
  business?: { income: Box<number>; growth?: { rate: string }; businessTaxClass?: "class1" | "class2" | "class3" | "class3Reduced" | "none" };
  standardMonthlyRemuneration?: { health: Box<number>; pension: Box<number> };
  /** 期間の終わり方（0037）: retirement・voluntary・involuntary・contractEnd・sickLeave。省略はエンジンが決める */
  endsWith?: string;
  /** 辞めた後に失業の給付を受け取るか（0037。省略は受け取らない） */
  unemploymentClaim?: boolean;
  /** 60〜64歳の月に高年齢雇用継続給付を受け取るか（0037。省略は受け取らない） */
  elderlyContinuationClaim?: boolean;
  [key: string]: unknown;
}

/** 給与の昇給の仕方（どちらか1つ。0040）: curve は昇給カーブの値ID、rate はこの期間の増減率（年。前提の賃金上昇率の代わり） */
export type SalaryGrowth = { curve: string; rate?: undefined } | { rate: string; curve?: undefined };

/** 額の段階の1段（0040）。at の時点から、元の額の代わりに amount（元の欄と同じ基準）か元の額×ratio。rampYears はここから次の段まで何年かけて移すか */
export interface AmountStage {
  id: string;
  at: Timepoint;
  amount?: Box<number>;
  ratio?: string;
  rampYears?: number;
}

/** 例外の年（0040）。その年だけ amount（元の欄と同じ基準。0円はその年に動かない） */
export interface AmountException {
  id: string;
  year: number;
  amount: Box<number>;
}

/** 段階と例外の年を持てる額の欄（0040） */
export interface Staged {
  stages?: AmountStage[];
  exceptions?: AmountException[];
}

/** 器の利回りの段階の1段（0040）。その時点の属する年から、器の利回りか資産の配分のどちらか一方 */
export interface ReturnStage {
  id: string;
  at: Timepoint;
  expectedReturn?: string;
  /** 資産の配分の行（行の id は 0206。保存した世帯は持つ） */
  assetMix?: { id?: string; assetClass: string; share: string }[];
  rampYears?: number;
}

export interface Account {
  id: string;
  kind: string;
  /** 名前（金融機関名・用途など。40文字まで。表示だけで、計算には使わない。無ければ種類と名義で呼ぶ。空白だけの名前は持たない。0223） */
  label?: string;
  /**
   * その他の資産の細目（種類 otherAsset だけ。表示だけで、計算には使わない）: 自社株〔出資額〕・会社への貸付金（0105）と、貴金属・
   * 美術品や骨董品・会員権・敷金や保証金・事業用の資産（0120）。無ければ「その他」。暗号資産は細目でなく器の種類 cryptoAsset（0122）。
   * 貸していない不動産（種類 realEstate で中身 property の無いもの）の細目: 土地（更地）・山林や農地・別荘・空き家（0123）
   */
  subtype?: "ownCompanyShares" | "loanToCompany" | "preciousMetal" | "art" | "membership" | "securityDeposit" | "businessAsset" | HeldEstateSubtype;
  owner: string;
  marketValue?: Box<number>;
  costBasis?: Box<number>;
  /** 暗号資産を売ったときの税の扱い（種類 cryptoAsset だけ。separate 申告分離課税〔2028年から取り崩す〕・miscellaneous 雑所得〔取り崩さない〕。省略は separate。0124） */
  cryptoTaxation?: "separate" | "miscellaneous";
  asOf?: string;
  /** 資産の配分の行（行の id は 0206。保存した世帯は持つ） */
  assetMix?: { id?: string; assetClass: string; share: string }[];
  contributions?: { from: Timepoint; to: Timepoint | null; monthly: number; tranche?: string; payer?: "self" | "employer"; [key: string]: unknown }[];
  /**
   * 預金から移す（時期ごとに、まとまった額を決済口座からこの口座へ移す。課税口座・NISA・財形・持株会・外貨預金・暗号資産だけ。NISA は成長投資枠に入れ、
   * 年の枠・生涯の枠を超えた分は預金に残す。0258）
   */
  fromDeposit?: { id?: string; at: Timepoint; amount: number }[];
  /** 評価額の増減率（年率。不動産・その他の資産だけ） */
  valueGrowth?: string;
  /** FP が入れた器の利回り（年率。0026） */
  expectedReturn?: string;
  /** 利回りの段階・例外の年（0040） */
  returnStages?: ReturnStage[];
  returnExceptions?: { id: string; year: number; expectedReturn: string }[];
  /** 運用の費用（信託報酬など。年率。0026） */
  fee?: string;
  /** 運用しない分（金額。まとめた金融資産の器だけ。この額までは預金の利回り。0031） */
  uninvested?: number;
  /** iDeCo・企業型DC の受け取り（始まりが空なら退職の年。0026） */
  payout?: { start?: Timepoint; method: "lumpSum" | "annuity" | "mixed"; annuityYears?: number; lumpShare?: string; destination?: "deposit" | "invest" };
  /** 住まい以外の不動産の中身（土地と建物・家賃収入・経費・売却。0028） */
  property?: RealEstateProperty;
  /** 取得の年月（貸していない不動産・その他の資産だけ。売ったときの所有期間。取得価額は costBasis。0123） */
  acquiredAt?: string;
  /** 売る予定（貸していない不動産・その他の資産だけ。0123） */
  sale?: HeldSale;
  /** 持ち始める時点（貸していない不動産だけ。これから相続・購入する土地・別荘など。0123 の追記 2026-11-05） */
  holdFrom?: Timepoint;
  /** 建物が建った年・構造（貸していない不動産だけ。画面の固定資産税の目安に使う。計算エンジンは読まない。0123 の追記 2026-11-05） */
  builtYear?: number;
  structure?: string;
  [key: string]: unknown;
}

/** 貸していない不動産の細目（0123）: 土地（更地）・山林や農地・別荘・空き家 */
export type HeldEstateSubtype = "vacantLand" | "forestFarm" | "villa" | "vacantHouse";

/** 貸していない不動産・その他の資産の売る予定（0123）。taxation はその他の資産だけ（省略は中身から） */
export interface HeldSale {
  at: Timepoint;
  price?: number;
  costRate?: string;
  taxation?: "transfer" | "nonTaxable" | "miscellaneous";
}

/** 収益不動産の物件の種類（区分マンション・一棟アパート・一棟マンション・戸建て・店舗/事務所・駐車場・貸している土地・民泊・宿。0079） */
export type RentalPropertyKind = "condo" | "apartment" | "mansion" | "house" | "commercial" | "parking" | "land" | "lodging";

/** 住まい以外の不動産の中身（エンジンの accounts[].property。0028） */
export interface RealEstateProperty {
  /** 物件を見分ける欄（表示用。計算には使わない。0079）: 物件名・種類・所在地（都道府県・市区町村まで）・持分・権利・戸数・面積（㎡）・メモ */
  name?: string;
  kind?: RentalPropertyKind;
  location?: string;
  share?: string;
  tenure?: "ownership" | "leasehold";
  units?: number;
  area?: { land?: string; floor?: string };
  memo?: string;
  /** 持ち始める時点（相続・贈与で受け取る不動産。0039） */
  holdFrom?: Timepoint;
  /**
   * 建てる・買う予定（0232）: 土地ごと買う buy・持っている土地に建てる build、買う・建てる時点、購入代金・建築費の内訳、建物附属設備の耐用年数、
   * 取得の諸費用、自己資金（省略は代金＋諸費用−これから借りるこの物件のローンの借入額）、建物の固定資産税評価額（画面が推定で入れる）
   */
  planned?: RealEstatePlan;
  structure?: string;
  builtYear?: number;
  landShare?: string;
  /** 取得。内訳（土地・建物・建物附属設備）・建物附属設備の耐用年数・取得時の諸費用・自己資金は 0080 */
  acquisition?: { price?: number; at: string; parts?: { land?: number; building?: number; equipment?: number }; equipmentLife?: number; costs?: number; equity?: number };
  /**
   * 減価償却の引き継ぎ（確定申告の減価償却の明細。0126）: year の年末の未償却残高 book と年間（12か月分）の償却費 annual。両方そろった部分だけを、
   * その翌年から残高が1円になるまで償却する（取得価額からの計算の代わり）
   */
  depreciationCarryover?: { year?: number; building?: { book?: number; annual?: number }; equipment?: { book?: number; annual?: number } };
  /** 家賃以外の月の収入（共益費・駐車場・その他）と礼金・更新料の年あたりの見込みは 0080 */
  /** rentBy: 家賃の入れ方（満室時の家賃と空室率 fullOccupancy〔省略〕・今の実際の家賃収入 actual。actual なら空室率は使わない。0126） */
  rental?: { rentBy?: "fullOccupancy" | "actual"; monthly: Box<number>; vacancyRate?: string; growth?: string; from?: Timepoint; to?: Timepoint | null; commonFee?: number; parking?: number; otherMonthly?: number; keyMoney?: number } & Staged;
  /** 経費の費目（年額。1つでも入れたら年額はその合計）は 0080 */
  expenses?: { annual?: Box<number>; rate?: string; growth?: string; items?: Partial<Record<RealEstateExpenseItem, number>> } & Staged;
  /** 大きな修繕の予定（0080） */
  repairs?: { id: string; at: Timepoint; amount: number; label?: string }[];
  /** 民泊・宿の営業の形と売上の入れ方（0080） */
  /** incomeKind: 所得の区分（省略は営業の形から: 旅館業は事業所得、ほかは雑所得。0081） */
  lodging?: { business?: "privateLodging" | "inn" | "specialZone"; salesBy?: "night" | "month"; nightly?: number; occupancy?: string; days?: number; platformRate?: string; incomeKind?: "miscellaneous" | "business" | "realEstate" };
  /** repayLoan: 売ったときにこの物件のローンを返す（省略は返す。0081） */
  sale?: { at: Timepoint; price?: number; costRate?: string; repayLoan?: boolean };
}

/** 収益不動産の建てる・買う予定（0232。エンジンの RealEstatePlanInput と同じ形） */
export interface RealEstatePlan {
  type: "buy" | "build";
  at: Timepoint;
  parts?: { land?: number; building?: number; equipment?: number };
  equipmentLife?: number;
  costs?: number;
  equity?: number;
  assessed?: Box<number>;
}

/** 不動産の経費の費目（0080） */
export type RealEstateExpenseItem = "management" | "propertyTax" | "insurance" | "groundRent" | "facility" | "leasing" | "cleaning" | "supplies" | "utilities" | "other";

/** 資産運用の入れ方と、運用・取り崩しの前提（0026。エンジンの assumptions.investment） */
export interface InvestmentSetting {
  method?: "total" | "accounts" | "allocation";
  allocation?: { mix: { assetClass: string; share: string }[]; fee?: string; fees?: Record<string, string>; rebalance?: boolean; stages?: { id: string; at: Timepoint; mix: { assetClass: string; share: string }[]; rampYears?: number }[] };
  nisaOverflow?: "deposit" | "taxable";
  taxableTax?: "onSale" | "annual";
  drawdown?: { start: Timepoint; method: "fixed" | "rate"; monthly?: number; rate?: string };
}

/** 黒字のうち貯まる割合・上限の1組（0031。エンジンの assumptions.surplusSaving） */
export interface SurplusSavingRule {
  ratio?: string;
  cap?: number;
}

/** 黒字のうち貯まる割合（0031）。changes は from の年から書いた組に置き換える */
export interface SurplusSavingSetting extends SurplusSavingRule {
  changes?: (SurplusSavingRule & { from: Timepoint })[];
}

/** 運用の利回りの書き換え（0026） */
export interface ReturnShift {
  from: number;
  to?: number;
  add?: string;
  cap?: string;
}

export interface LivingExpense {
  id: string;
  mode: string;
  monthly?: Box<number>;
  categories?: { id?: string; category: string; monthly: Box<number> }[];
  /** 内訳の合計をそろえる月額（入れ方が内訳のときだけ。計算のときだけ各費目を内訳の割合で分け直す。結果の対策「毎月の生活費」が書く。0262） */
  categoryTotal?: Box<number>;
  growth?: { kind: string; rate?: string };
  stages?: { id?: string; at: Timepoint; label: string; ratio?: string; monthly?: Box<number> }[];
  from?: Timepoint;
  to?: Timepoint | null;
  onContingency?: OnContingency;
  [key: string]: unknown;
}

export interface PensionRecord {
  id: string;
  member: string;
  kind: string;
  asOf?: string;
  months?: { basic?: number; employee?: number; employee2059?: number; qualifying?: number; category1?: Record<string, number> };
  amounts?: { basic?: Box<number>; employee?: Box<number>; transitional?: Box<number>; special?: Box<number> };
  history?: { from: string; to: string; category: string; averageRemuneration?: number; averageRemunerationAtTime?: number }[];
  claim?: { basic?: Timepoint; employee?: Timepoint };
  [key: string]: unknown;
}

export interface EducationStage {
  stage: string;
  sector?: string;
  field?: string;
  living?: string;
  years?: number;
  delayYears?: number;
  from?: Timepoint;
  monthly?: number;
  hours?: "standard" | "short";
  feeRatio?: string;
  /** 保育所の施設の種類（licensed 認可〔省略〕・unlicensed 認可外・employer 企業主導型。0029 の追記 2026-11-14） */
  facility?: "licensed" | "unlicensed" | "employer";
  /** 保育所の自治体の独自の無償化（認可の施設だけ。first 第1子から・second 第2子から） */
  localFree?: "first" | "second";
  /** 保育所の延長保育の月額 */
  extendedMonthly?: number;
  exam?: { amount?: number; deposits?: number };
  annualOverride?: number;
  entranceOverride?: number;
  boarding?: { monthly?: number; initial?: number };
  scienceAgriculture?: boolean;
  outOfSchool?: "statistics" | "none" | { monthly: number };
  /** 段ごとの給食費の選び方（公立の小学校・中学校。省略は目標の schoolLunch） */
  schoolLunch?: "free" | "paid";
  /** 部活動などの費用の年額（統計の教科外活動費と入れ替える） */
  clubAnnual?: number;
  /** 保育所の段の、保育料とは別にかかるお金の年額（省略は統計の目安） */
  extraAnnual?: number;
  [key: string]: unknown;
}

/** 学校外の費用の行（塾・習い事など。0062） */
export interface EducationLesson {
  id?: string;
  from: Timepoint;
  to: Timepoint;
  monthly: number;
  label?: string;
  kind?: "cram" | "lesson" | "other";
}

/** 貸与の奨学金（0062。エンジンの scholarships） */
export interface EducationScholarship {
  id?: string;
  monthly: number;
  from: Timepoint;
  to: Timepoint;
  rate: string;
  termMonths: number;
  repaymentStart?: Timepoint;
  /** 世帯で返すときの名義（parent は親、省略・child は子）。子が返すときは使わない */
  debtor?: "child" | "parent";
  /** 返すのは誰か（0104）: child は子が返す（返済を世帯の収支に入れない）、household は世帯で返す。省略は子 */
  repaidBy?: "child" | "household";
  /** 種類（0104 の追記）: first は第一種（無利子）、second は第二種（有利子）。省略は第二種。表示と利率の目安の元だけで、計算は rate */
  type?: "first" | "second";
}

/** 教育ローン（0062。エンジンの loans） */
export interface EducationLoan {
  id?: string;
  at: Timepoint;
  amount: number;
  rate: string;
  termMonths: number;
  borrower: string;
}

export interface EducationGift {
  at: Timepoint;
  amount: number;
  purpose: string;
  payer?: string;
  donor?: string;
  /** 見込み（画面は need 確実・want 不確実。省略は確実。計算には使わない。「不確実」の援助は、ふだんの計算から外す〔engine/moneyRows.ts の forEngine〕。0103） */
  priority?: "need" | "want";
  [key: string]: unknown;
}

/** 留学1回（0088）。leave は休学して1年（在学が1年延びる）、credit は単位が認められる1年（延びない）、short は短期 */
export interface EducationAbroad {
  id?: string;
  stage: string;
  grade: number;
  kind: "leave" | "credit" | "short";
  amount: number;
  onContingency?: { mode: "continue" | "stop" };
}

export interface Goal {
  id: string;
  kind: string;
  owner?: string;
  priority?: "need" | "want" | "wish";
  education?: {
    stages: EducationStage[];
    /** 学校外の費用の入れ方（0062。省略は前の形: 統計の平均に行を足す） */
    outOfSchoolMode?: "statistics" | "rows";
    lessons?: EducationLesson[];
    scholarships?: EducationScholarship[];
    loans?: EducationLoan[];
    gifts?: EducationGift[];
    childAllowance?: boolean;
    highSchoolSupport?: "eligible" | "ineligible";
    schoolLunch?: "free" | "paid";
    abroad?: EducationAbroad[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface PeriodicExpense {
  id: string;
  row: string;
  label?: string;
  from: Timepoint;
  to?: Timepoint | null;
  everyYears: number;
  amount: Box<number>;
  /** 1回の額の段階・例外の年（0040） */
  stages?: AmountStage[];
  exceptions?: AmountException[];
  growth?: { kind: "inflation" | "rate" | "none"; rate?: string };
  onContingency?: OnContingency;
  /** お金の行（0044）: 額は月額（最初の月から終わりの月まで毎月。何年ごとは1だけ） */
  monthly?: boolean;
  /** お金の行（0044）: 出るお金の種類・相手・払う人・見込み（priority）・あげる贈与 */
  kind?: MoneyOutKind;
  counterparty?: string;
  payer?: string;
  priority?: Priority;
  gift?: { method?: "calendar" | "settlement"; purpose?: "general" | "housing" | "asNeeded" };
  /** 夢プラン（種類 dream の行だけ。0103）: 順位・計算に入れるか（省略は入れる）・ひとことメモ。計算には使わない（入れない夢は要求を作るときに外す） */
  dream?: DreamInfo;
  /** つながる物（資産の器の ID。0123）。その器を売る月から払わない */
  object?: string;
  [key: string]: unknown;
}

/** 夢プランの1件の、行の外の値（0103） */
export interface DreamInfo {
  /** 順位（1が最初。同じ順位・省略は並びの順） */
  rank?: number;
  /** 計算に入れるか（省略は入れる） */
  include?: boolean;
  /** ひとことメモ（なぜかなえたいか） */
  note?: string;
}

/** お金の行（0044）の見込み（入るお金は likelihood、出るお金は priority。画面はどちらも「確実／不確実」） */
export type Likelihood = "certain" | "likely" | "uncertain";
export type Priority = "need" | "want" | "wish";

/** 出るお金の種類（0044。エンジンの moneyOutKind） */
export type MoneyOutKind = "general" | "allowance" | "childSupport" | "gift" | "education" | "repair" | "realEstateCost" | "livingAnnual" | "car" | "other" | "dream" | "assetCost";

/** 入るお金の種類（0044。エンジンの incomeFlow.kind） */
export type IncomeFlowKind =
  | "inheritance"
  | "giftReceived"
  | "support"
  | "educationSupport"
  | "childSupport"
  | "propertyDivision"
  | "householdContribution"
  | "benefit"
  | "unemployment"
  | "survivorPension"
  | "foreignPension"
  | "scholarshipGrant"
  | "childPays"
  | "sideJob"
  | "otherWork"
  | "saleBusiness"
  | "saleGoods"
  | "temporary"
  | "celebration"
  | "subsidy"
  | "powerSale"
  | "insuranceBenefit"
  | "other";

/** 入るお金の課税の扱い（0044） */
export type IncomeTaxTreatment = "nonTaxable" | "temporary" | "miscBusiness" | "miscOther" | "salary" | "business" | "capitalGains" | "inheritance" | "gift";

/** 入るお金の行（0044。出るお金の行と同じ形の土台） */
export interface IncomeFlow {
  id: string;
  label?: string;
  kind: IncomeFlowKind;
  taxTreatment?: IncomeTaxTreatment;
  row?: string;
  from: Timepoint;
  to?: Timepoint | null;
  everyYears: number;
  monthly?: boolean;
  amount: Box<number>;
  cost?: Box<number>;
  growth?: { kind: "inflation" | "rate" | "none"; rate?: string };
  stages?: AmountStage[];
  exceptions?: AmountException[];
  onContingency?: OnContingency;
  recipient?: string;
  counterparty?: string;
  likelihood?: Likelihood;
  includeInBase?: boolean;
  giftMethod?: "calendar" | "settlement";
  /** 0066: 受給中の遺族年金・障害年金の種類（表示と終わりの推定だけ。計算には使わない） */
  pensionType?: ReceivingPensionType;
  [key: string]: unknown;
}

/** 受給中の遺族年金・障害年金の種類（0066） */
export type ReceivingPensionType = "survivorBasic" | "survivorEmployee" | "widow" | "disabilityBasic" | "disabilityEmployee";

/** 口座の間の移し替え（0044。入れ物だけ。画面には出さない） */
export interface Transfer {
  id: string;
  label?: string;
  at: Timepoint;
  from: string;
  to: string;
  how: { kind: "amount"; amount: Box<number> } | { kind: "ratio"; ratio: string } | { kind: "all" } | { kind: "over"; threshold: Box<number> };
  linked?: string;
  [key: string]: unknown;
}

export interface Debt {
  id: string;
  kind: string;
  debtors: { member: string; role: string; share?: string }[];
  principal: number;
  start: Timepoint;
  balance?: Box<number>;
  balanceAsOf?: string;
  rateSchedule: { id?: string; from: Timepoint; type: string; rate: string }[];
  repayment: { method: string; termMonths: number; bonusShare?: string; variableRules?: { fiveYear?: boolean; cap125?: boolean }; [key: string]: unknown };
  /** 繰上返済（要素の id は 0206。画面の世帯は持つ。プランの打ち手で足した物には無いことがある） */
  prepayments?: { id?: string; at: Timepoint; amount: number; mode: string; fee?: number }[];
  /** 借り換え（その月に残高を新しいローンで返す。要素の id は 0206。保存した世帯は持つ） */
  refinance?: { id?: string; at: Timepoint; rateSchedule: { id?: string; from: Timepoint; type: string; rate: string }[]; termMonths: number; method?: string; costs?: number; costsFinanced?: boolean }[];
  creditLife?: { covered: string[]; ratio?: string; events?: string[]; [key: string]: unknown };
  pairWith?: string;
  /** 0052: 名前と種類の細目（表示と推定の元だけ。計算には使わない） */
  label?: string;
  /** companyLoan は役員の会社からの借入金（0105） */
  subtype?: "cardLoan" | "scholarship" | "scholarshipFree" | "renovation" | "policyLoan" | "personal" | "other" | "companyLoan";
  /** この借入で取得した住まい以外の不動産（不動産の器の ID。0028） */
  property?: string;
  /** 0044: 相続で受け継ぐ借金の元の借り手・見込み・基本の計算に入れるか（計算には使わない。不確かなら要求から外す） */
  inheritedFrom?: string;
  likelihood?: Likelihood;
  includeInBase?: boolean;
  /** 住宅ローン控除に使う住宅の情報（tax.housingLoanCredit。入居は名前つきイベント kind moveIn） */
  housing?: DebtHousing;
  [key: string]: unknown;
}

export interface DebtHousing {
  residence?: string;
  moveIn: string;
  propertyType: "certified" | "zeh" | "energySaving" | "other";
  newBuild: boolean;
  acquisitionCost?: number;
  ownership?: { member: string; share: string }[];
  childRearing?: boolean;
  creditDisabled?: boolean;
}

export interface Gift {
  recipient: string;
  giver: string;
  donor?: string;
  amount: number;
  [key: string]: unknown;
}

/** 注文住宅の土地（0115。土地の代金・頭金・諸費用は購入の合計の内数） */
export interface PurchaseLand {
  at: Timepoint;
  price: number;
  downPayment?: number;
  costs?: number;
}

/** 引き渡しの前に頭金から払う建物の代金（0115。頭金の内数） */
export interface PurchasePayment {
  id: string;
  at: Timepoint;
  amount: number;
  kind?: "contract" | "start" | "interim" | "other";
}

export interface Residence {
  id: string;
  kind: "rent" | "own" | string;
  from: Timepoint;
  to: Timepoint | null;
  /** 0052: 建て方（持ち家。表示と推定の元だけ） */
  style?: "house" | "condo";
  rent?: { monthly: Box<number>; stages?: AmountStage[]; exceptions?: AmountException[]; [key: string]: unknown };
  /** newBuild: 新築か中古か（住宅の購入の種類。0052 の追記 2026-11-03）、longLife: 認定長期優良住宅か（固定資産税の推定。0112）。どちらも表示と推定の元だけ */
  /** land・payments: 注文住宅の土地（土地の決済の月・土地の代金・その月に払う頭金と諸費用。どれも合計の内数）と、引き渡しの前に頭金から払う建物の代金（0115） */
  /** homeInsurance: 買った後の火災保険・地震保険（契約の年数・年数分の保険料・推定の元の都道府県・保険の入力項目で入れた印。0224） */
  purchase?: { at: Timepoint; price: number; downPayment?: number; costs?: number; gifts?: Gift[]; newBuild?: boolean; longLife?: boolean; land?: PurchaseLand; payments?: PurchasePayment[]; homeInsurance?: HomeInsurance };
  propertyTax?: { annual: Box<number>; growth?: string } & Staged;
  maintenance?: { monthly: Box<number>; growth?: string } & Staged;
  ownership?: { member: string; share: string }[];
  /** 持ち家の評価（housing.valuation） */
  /** basis: 評価の基にする額の入れ方（画面の側。market 今の時価・purchase 買った値段。計算エンジンは読まない。形式 0.66） */
  valuation?: { value?: Box<number>; asOf?: string; structure?: string; builtYear?: number; landShare?: string; basis?: "market" | "purchase" };
  /** 住み終わりの月に売る。tax は譲渡所得の税の額（0053。入れた額を売った月に払う）。repayLoan は売ったときに住宅ローンを返すか（省略は返す。形式 0.66） */
  sale?: { price?: number; costRate?: string; tax?: Box<number>; repayLoan?: boolean };
  [key: string]: unknown;
}

/** 持ち家の評価の前提 */
export interface RealEstateValuationSetting {
  landGrowth?: YearSeries;
  landShare?: string;
  usefulLife?: { wood?: number; lightSteel?: number; steel?: number; rc?: number };
  residualFloor?: string;
  saleCostRate?: string;
}

export interface Coverage {
  id: string;
  role: string;
  benefit: string;
  amount: number;
  from: Timepoint;
  to: Timepoint | null;
  /** この保障の被保険者（家族特約。省略は契約の被保険者。0054） */
  insured?: string;
  /** 入院の1回の限度日数（省略は60日。0054） */
  maxDays?: number;
  minimumMonths?: number;
  waitingMonths?: number;
  years?: number;
  everyYears?: number;
  /** 年金の始まりの前に亡くなったときの死亡給付金（年金の保障。個人年金保険の省略は払った保険料の合計。0281） */
  deathBeforeStart?: number;
  [key: string]: unknown;
}

/** 数表の1行（保険年度ごと。coverage のある行はその保障だけ。0054） */
export interface ScheduleRow {
  coverage?: string;
  policyYear: number;
  premium?: number;
  deathBenefit?: number;
  surrenderValue?: number;
  annuity?: number;
  survivalBenefit?: number;
}

/** アカウント型（利率変動型積立終身保険）の積立の部分（0055 の追記 2026-11-03） */
export interface InsuranceAccountInput {
  /** 払込が終わった時の積立金の目安（設計書の額） */
  value: number;
  /** 払込が終わった後の扱い: 終身保険に移す・年金で受け取る・解約して受け取る */
  after: "wholeLife" | "annuity" | "surrender";
  /** 終身保険に移した後の死亡保険金 */
  deathBenefit?: number;
  /** 年金の年額 */
  annual?: number;
  /** 年金の年数（省略は10年） */
  years?: number;
}

export interface InsuranceContract {
  id: string;
  template: string;
  policyholder: string;
  insured: string;
  contractDate: string;
  currency: string;
  premium: { amount: number; frequency: string; payUntil: Timepoint | null };
  beneficiaries?: { member?: string; external?: "child" | "parent" | "sibling" | "other"; share: string }[];
  coverages?: Coverage[];
  deductionCategory: { type: string; regime?: string };
  /** 0054: 種類の細目（画面のひな形。表示と推定の元だけ） */
  subtype?: string;
  /** 0054: 名前（表示用） */
  label?: string;
  annuitant?: string;
  waiver?: boolean;
  renewals?: { id?: string; at: Timepoint; premium: number }[];
  schedule?: { rows: ScheduleRow[]; source?: { productRef: string; digest: string } };
  /** estimate（0054）: 変額・外貨建の円の目安の形 */
  simple?: {
    returnRate?: string;
    assetClass?: string;
    loadRate?: string;
    estimate?: boolean;
    /** 0055 の追記 2026-11-03: 払込中の解約返戻率（低解約返戻金型） */
    returnRateDuring?: string;
    /** 0055 の追記 2026-11-03: 払込が終わった後の年齢ごとの解約返戻率（点の間はまっすぐ） */
    returnRatePoints?: { id?: string; age: number; rate: string }[];
    /** 0055 の追記 2026-11-03: アカウント型の積立の部分 */
    account?: InsuranceAccountInput;
  };
  surrender?: Timepoint;
  [key: string]: unknown;
}

export interface Donor {
  id: string;
  kind: "parent" | "grandparent" | "other" | string;
  of?: string;
}

export interface CareExpense {
  id: string;
  member: string;
  payer?: string;
  from: Timepoint;
  months?: number;
  place?: string;
  serviceMonthly?: Box<number>;
  otherMonthly?: Box<number>;
  initial?: Box<number>;
  /** 伸び方（省略は物価上昇率） */
  growth?: { kind: string; rate?: string };
  /** 万一のときの扱い（払う人の万一） */
  onContingency?: OnContingency;
  [key: string]: unknown;
}

export interface RetirementBenefit {
  id: string;
  member: string;
  kind: string;
  /** 0057: 名前（表示だけ。計算には使わない）。前の版の学歴 education は使わない（人の属性で推定の数字を分けない。0118。形式 0.58 の変換の段が外す） */
  label?: string;
  employment?: string;
  service?: { from: Timepoint; to: Timepoint };
  officerService?: { from: Timepoint; to: Timepoint };
  amount?: Box<number>;
  paidAt?: Timepoint;
  estimate?: { finalMonthly?: number; reason?: "retirementAge" | "voluntary"; multiplier?: string };
  receipt?: { method?: "lumpSum" | "annuity" | "mixed"; lumpShare?: string; start?: Timepoint; years?: number | null; guaranteeYears?: number; perYear?: 1 | 2 | 4 | 6 | 12; annualAmount?: number; conversionRate?: string };
  contributions?: { monthly: number; from: Timepoint; to?: Timepoint | null };
  disability?: boolean;
  valueStates?: Record<string, unknown>;
  [key: string]: unknown;
}

/** 万一のときの扱い（万一の想定の層で使う） */
export interface OnContingency {
  mode: "continue" | "stop" | "ratio";
  ratio?: string;
  kinds?: ("death" | "disability" | "incapacity")[];
}

/** 車の買い替え（0101）: 買い替え続ける（省略と同じ）・この1台だけ・○歳まで（その年齢になる前の月まで買い替える） */
export type CarReplace = { kind: "repeat" } | { kind: "none" } | { kind: "until"; until: Timepoint };

/** 車のリース・長期レンタル（0101） */
export interface CarLease {
  type: "carLease" | "longRental";
  monthly: number;
  from?: Timepoint;
  termYears?: number;
  includes?: { taxAndCompulsory?: boolean; inspectionMaintenance?: boolean; insurance?: boolean };
}

export interface Car {
  id: string;
  owner: string;
  /** 買い替え（買って持つ車。リースの車は持たない。0101） */
  purchase?: { first: Timepoint; everyYears: number; price: number; tradeIn?: number; owned?: boolean; replace?: CarReplace };
  /** リース・長期レンタル（月額。0101） */
  lease?: CarLease;
  until?: Timepoint | null;
  loan?: { share?: string; rate: string; termMonths: number; method?: string };
  inspection?: { amount: number; firstAfterYears?: number; everyYears?: number };
  insurance?: { annual: number };
  tax?: { annual: number };
  upkeep?: { annual: number };
  parking?: { annual: number };
  fuel?: { annual: number };
  /** 維持費の内訳の名前つきの行（0069） */
  upkeepOther?: { id: string; label?: string; annual: number }[];
  /** 維持費の入れ方（0069。合計だけ／内訳だけを数える。省略は入っている物を全部） */
  upkeepMode?: "total" | "detail";
  growth?: { kind: string; rate?: string };
  onContingency?: OnContingency;
  valueStates?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AdvisoryFee {
  id: string;
  payer: string;
  enabled?: boolean;
  menu?: { id: string; label?: string; [key: string]: unknown };
  terms?: {
    oneTime?: { at: Timepoint; amount: number }[];
    recurring?: {
      from: Timepoint;
      to?: Timepoint | null;
      annual?: number;
      monthly?: number;
      revision?: { rate?: string; steps?: { id?: string; at: Timepoint; annual?: number; monthly?: number }[] };
      onContingency?: OnContingency;
    };
  };
  [key: string]: unknown;
}

export type OldAgeChoice = "disability" | "oldAge" | "disabilityBasicOldAgeEmployee";

export interface SurvivorAssumptions {
  livingRatio?: { beforeIndependence?: string; afterIndependence?: string; noChildren?: string };
  independenceAge?: number;
  funeral?: number;
  reserveMonths?: number;
  deathBenefits?: { retirementAllowance?: number; condolence?: number; workRelated?: boolean };
}

/** 万一の想定（0008 の5。要求1つに1件まで） */
export interface Contingency {
  id: string;
  kind: "death" | "disability" | "incapacity";
  member: string;
  occurs: Timepoint;
  grade?: 1 | 2 | 3;
  recovery?: Timepoint;
  oldAgeChoice?: OldAgeChoice;
  survivor?: SurvivorAssumptions & { spouseWork?: EmploymentPeriod[] };
  medical?: { monthly: number; months: number; from?: Timepoint };
  /** 病気の想定（医療・がんの給付に使う。0054） */
  illness?: Illness;
}

/** 病気の想定（0054） */
export interface Illness {
  disease: "cancer" | "heartStroke" | "other";
  hospitalDays?: number;
  surgeries?: number;
}

/** 必要保障額の内訳（0054） */
export interface ProtectionBreakdown {
  expenses: { living: number; housing: number; education: number; premiums: number; care: number; taxSi: number; other: number };
  lump: { funeral: number; reserve: number };
  resources: { survivorPension: number; survivorIncome: number; publicSupport: number };
  /** mutualAidLump は小規模企業共済の死亡を事由とする共済金（約束の版 1.2。0173） */
  lumpResources: { retirementAllowance: number; dcLump: number; condolence: number; mutualAidLump?: number };
  creditLife: number;
}

/** 必要保障額の推移の要求（6.3） */
export interface ProtectionRequest {
  members?: string[];
  method?: "accumulation" | "reverse";
  horizon?: { kind: "lifeExpectancy" | "age" | "youngestIndependence"; age?: number };
  reverseUntilAge?: number;
  fromYear?: number;
  toYear?: number;
  survivor?: SurvivorAssumptions;
}

export interface ProtectionYear {
  year: number;
  death: string;
  horizon: number;
  need: number;
  needWithAssets: number;
  coverage: number;
  expenses: number;
  resources: number;
  lumpSum: number;
  assets: number;
  /** 内訳（0054） */
  breakdown?: ProtectionBreakdown;
  /** 加入中の死亡保険金の契約ごとの内訳（0054） */
  coverageBy?: { object: string; amount: number }[];
}

export interface ProtectionOutput {
  method: "accumulation" | "reverse";
  members: { member: string; survivor?: string; years: ProtectionYear[] }[];
}

/** 相続税の目安の要求（0039。指定したときだけ計算し、出力の inheritanceTax に出す。お金の流れには入れない） */
export interface InheritanceTaxRequest {
  points?: ("now" | "bothAfter" | "contingency")[];
  members?: string[];
  lastSurvivor?: string;
  realEstateRatio?: string;
  unassignedShare?: string;
  funeral?: number;
  adopted?: string[];
  heirCounts?: { decedent: string; count: number }[];
  retirementAllowances?: { decedent: string; amount: number }[];
  overrides?: { point: "now" | "bothAfter" | "contingency"; decedent?: string; amount: number }[];
  /** 相続税も試算する（0231）。チェックした世帯だけ lands と2割加算・未成年者控除を計算に入れる */
  detailed?: boolean;
  /** 相続税の試算の、不動産ごとの設定（0231） */
  lands?: InheritanceLandSetting[];
  /** 遺産の分け方（0251。相続税も試算する世帯だけ読む） */
  division?: InheritanceDivision;
  /** 一次と二次の推移を求める（0251。画面が目安を求める要求にだけ入れる。世帯には保存しない） */
  timeline?: { alternatives?: { key: string; spouseShare?: string }[]; step?: number };
}

/** 遺産の分け方（0251。割合は財産の評価額〔小規模宅地等の特例の前〕のうち。shares は配偶者の分を除いた残りのうちの割合） */
export interface InheritanceDivision {
  spouseShare?: string;
  /** 一次と二次の推移で先に亡くなる人（相続税も試算する世帯だけ読む） */
  first?: string;
  shares?: { member: string; share: string }[];
}

/** 小規模宅地等の特例で土地を取得する人と、要件を満たすか（0231） */
export interface SmallLandChoice {
  acquirer: "spouse" | "cohabiting" | "noHome" | "successor" | "other";
  met?: boolean;
  /** 取得する人（配偶者のほかの相続人。0251） */
  member?: string;
}

/** 相続税の試算の不動産1つの設定（0231。物件全体の値） */
export interface InheritanceLandSetting {
  object: string;
  area?: string;
  method?: "market" | "routePrice" | "multiplier" | "fixedEstimate";
  routePrice?: number;
  fixedValue?: number;
  multiplier?: string;
  adjustment?: string;
  leaseholdRatio?: "A" | "B" | "C" | "D" | "E" | "F" | "G";
  buildingValue?: number;
  /** 建物の固定資産税評価額の推定（画面が計算の要求を作るときだけ入れる。世帯には保存しない） */
  buildingEstimate?: number;
  rentalRatio?: string;
  use?: "residence" | "rental" | "business" | "familyCompany" | "none";
  rentalContinued?: boolean;
  primary?: SmallLandChoice;
  secondary?: SmallLandChoice;
}

/** 相続税の試算の不動産1つの結果（0231。額は亡くなる人の分） */
export interface InheritanceLandResult {
  object: string;
  method: "market" | "routePrice" | "multiplier" | "fixedEstimate";
  landMarket: number;
  buildingMarket: number;
  land: number;
  building: number;
  buildingSource: "entered" | "estimate" | "market" | "none";
  /** 建物の固定資産税評価額が経過年数の補正率の下限に届いていて、評価替えでも下がらない（0181） */
  buildingFloor?: true;
  rentalRatio?: string;
  area?: string;
  use: "residence" | "rental" | "business" | "familyCompany" | "none";
  special: { status: "applied" | "limit" | "notSet" | "notMet" | "noArea" | "within3Years" | "notLived" | "notRented" | "none"; rate?: string; acquirer?: SmallLandChoice["acquirer"]; member?: string; defaulted?: boolean; appliedArea?: string; reduction: number; recentRental?: boolean };
}

/** 相続税の目安の1時点（0039。engine/schemas/engine.output.json の inheritanceTax のうち画面が使う部分） */
export interface InheritancePoint {
  point: "now" | "bothAfter" | "contingency";
  decedent: string;
  month: string;
  valuationYear: number;
  status: "ok" | "noHeirs" | "noData";
  assets: { taxablePrice: number; [key: string]: number };
  heirCount: number;
  basicDeduction: number;
  totalTax: number;
  payable: number;
  payableHousehold: number;
  payableOutside: number;
  noTax: boolean;
  margin: number;
  amount: number;
  state: "estimated" | "confirmed";
  cautions: string[];
  /** 0231: 相続税も試算する世帯だけ */
  surcharge?: number;
  minorCredit?: number;
  lands?: InheritanceLandResult[];
  /** 0251: 人ごとの取得と税（分け方。相続税も試算する世帯は分け方と、特例の減額を取得する人に寄せた額） */
  byHeir?: { member?: string; count?: number; outside: boolean; acquisition: number; tax: number; payable: number; landReduction?: number; successiveCredit?: number }[];
  division?: { entered: boolean; spouseShare?: string; adjusted?: true };
}

/** 一次と二次の推移の1年（0251） */
export interface InheritanceTimelineRow {
  year: number;
  month: string;
  primary: number;
  secondary: number;
  total: number;
  primaryTaxable: number;
  secondaryTaxable: number;
  spouseAcquisition: number;
  spouseTax: number;
  inherited: number;
  successiveCredit: number;
  secondaryMinorCredit: number;
}

/** 一次と二次の推移（0251。相続税も試算する法律婚の夫婦の世帯で、要求に timeline を入れたときだけ） */
export interface InheritanceTimeline {
  first: string;
  second: string;
  secondMonth: string;
  step: number;
  /** 二次の相続人がいないので二次を計算していない */
  secondaryStatus?: "noHeirs";
  series: { key: string; spouseShare?: string; rows: InheritanceTimelineRow[] }[];
}

export interface InheritanceOutput {
  points: InheritancePoint[];
  notIncluded: string[];
  timeline?: InheritanceTimeline;
}

export interface YearSeries {
  default: string;
  byYear?: Record<string, string>;
}

export interface Household {
  members: Member[];
  relations?: Relation[];
  events?: HouseholdEvent[];
  employmentPeriods?: EmploymentPeriod[];
  accounts?: Account[];
  insuranceContracts?: InsuranceContract[];
  livingExpenses?: LivingExpense[];
  pensionRecords?: PensionRecord[];
  goals?: Goal[];
  periodicExpenses?: PeriodicExpense[];
  /** 入るお金の行（0044） */
  incomeFlows?: IncomeFlow[];
  /** 口座の間の移し替え（0044。入れ物だけ） */
  transfers?: Transfer[];
  debts?: Debt[];
  residences?: Residence[];
  donors?: Donor[];
  careExpenses?: CareExpense[];
  retirementBenefits?: RetirementBenefit[];
  cars?: Car[];
  advisoryFees?: AdvisoryFee[];
  [key: string]: unknown;
}

export interface EngineRequest {
  trace: "none" | "summary" | "full";
  input: {
    baseMonth: string;
    endYear: number;
    household: Household;
    assumptions?: { investmentReturn: YearSeries; depositReturn?: YearSeries; wageGrowth?: YearSeries; inflation?: YearSeries; educationInflation?: YearSeries; pensionMacroSlide?: YearSeries; assetReturns?: Record<string, YearSeries>; realEstateValuation?: RealEstateValuationSetting; investment?: InvestmentSetting; assetVolatility?: Record<string, string>; returnShifts?: ReturnShift[]; surplusSaving?: SurplusSavingSetting; withdrawal?: { order?: ({ kind: string } | { object: string })[]; minimumDeposit?: number }; marketShocks?: { year: number; drop: string; kinds?: string[]; assetClasses?: string[] }[]; pensionMacroSlideEmployee?: YearSeries; incomeShocks?: { id?: string; member: string; from: string; to: string; ratio: string }[]; [key: string]: unknown };
    contingencies?: Contingency[];
    /** 働き方の置き換え（0085。万一の重ねの後に、期間の始まりからその人の働き方の期間を置き換える） */
    workChanges?: EmploymentPeriod[];
    protection?: ProtectionRequest;
    inheritanceTax?: InheritanceTaxRequest;
    /** 遺したい額（0060。表示だけ。計算には使わない） */
    legacy?: { amount?: Box<number> };
    /** 事務所の推定の値（0111。エンジンへ渡すときに forEngine が足す。世帯ファイルには持たない） */
    estimateValues?: Record<string, EstimateValue>;
    /** 推定で埋めない、エンジンが引く統計の目安（0111 の2回目。forEngine が足す。世帯ファイルには持たない） */
    estimateNoFill?: EngineNoFill[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** 事務所の推定の値の1つ（マスタデータの値と同じ形。定数は数か10進の文字、段階表は段の並び。0111） */
export type EstimateValue = number | string | readonly { upTo: number | null; amount?: number; rate?: string }[];

/** 推定で埋めない、エンジンが引く統計の目安（0111 の2回目。engine/src/sdk/estimates.ts の ENGINE_NO_FILL と同じ） */
export type EngineNoFill = "care" | "education" | "lifeExpectancy";

/** 表の1マス（行×年。0004・0006 の追記） */
export interface TableCell {
  row: string;
  year: number;
  amount: number;
  member?: string;
  object?: string;
}

export interface EngineHeader {
  engine: { version: string; sourceDigest: string };
  baseMonth: string;
  endYear: number;
  calcConventions?: { aggregation?: string };
  notices?: { code: string; ids: string[] }[];
  [key: string]: unknown;
}

/** 表示の形（先出し・engine.preview）: 見出し・表・要約 */
export interface PreviewResult {
  header: EngineHeader;
  table: TableCell[];
  summary: unknown;
  /** 必要保障額の推移（要求に protection を入れたときだけ） */
  protection?: ProtectionOutput;
  /** 相続税の目安（要求に inheritanceTax を入れたときだけ。0039） */
  inheritanceTax?: InheritanceOutput;
}

/** 要約のうち FP顧問料（0008 の追記。顧問料の行があるときだけ） */
export interface AdvisoryFeeSummary {
  total: number;
  byYear: { year: number; amount: number; cumulative: number }[];
}

export function advisoryFeeSummary(r: PreviewResult): AdvisoryFeeSummary | null {
  const s = (r.summary as { advisoryFee?: AdvisoryFeeSummary } | null)?.advisoryFee;
  return s === undefined ? null : s;
}

export interface Flow {
  row: string;
  ym: string;
  amount: number;
  accrualYear: number;
  member?: string;
  object?: string;
  formula: string;
}

export interface AnnualRow {
  row: string;
  year: number;
  amount: number;
  member?: string;
  object?: string;
  formula: string;
}

export interface TraceSource {
  locator?: string;
  url?: string;
  type?: string;
  retrievedAt?: string;
}

export type TraceNode =
  | { type: "call"; component: string; uses: number[] }
  | { type: "param"; id: string; ref: string; value: unknown; packVersion: string; appliesFrom: string | null; appliesTo: string | null; sources: TraceSource[] }
  | { type: "input"; collection: string; object?: string; value: unknown }
  | { type: "rounding"; rule: string; op: string; input: string; result: number }
  | { type: "timepoint"; ym: string; [key: string]: unknown };

/** 出力全体（根拠の記録「全部」つき。0006 の7） */
export interface FullResult extends PreviewResult {
  flows: Flow[];
  annual: AnnualRow[];
  trace: { mode: string; nodes: TraceNode[]; flows: number[]; annual: number[] };
}

/** エンジン・ホストのエラー（値を含まない。0005 の8） */
export interface EngineError {
  error: { code: string; ids: string[] };
}

export function isEngineError(x: unknown): x is EngineError {
  return typeof x === "object" && x !== null && "error" in x;
}
