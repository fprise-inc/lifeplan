// 世帯ファイルの本文（0011 の2）を、画面の側の状態から組み立てる・読み取る。暗号化とファイルの読み書きは本体（0013・0016 の1）。
// 本文の区画（形式の版 0.67。β公開まではこの 0.x の形で、版を上げるときは本体の一方向の変換の段を足す。0011 の5）。
// 0.17 から（0035・0036）: 差分は当て先で、仮の印は物の値の状態の欄で、贈与者は世帯の外の家族の構成員で書き、並びの要素は ID を持つ。
// 0.18 から（0040）: 段階と例外の年（周期的な支出・家賃・修繕費・固定資産税・不動産の家賃と経費・器の利回り・資産配分）と、働き方の期間ごとの
// 増減率（給与・事業所得の年率）。足すだけの形（本体の変換の段は版だけを書き換える）
// 画面の中は 0.16 と同じ形のまま使い、ここで読み書きするときに format017.ts で直す（入力画面を作り直すまで）
// - meta: 形式名・形式の版・保存日時・アプリの版・表示用の顧客番号、誰が直したか（保存した人・改訂の履歴・出てくるメンバーの表示名。本体が入れる。0023 の6）
// - household: 現状の世帯（計算の要求と、画面の側の値: 呼び名・定年後の予定・FP用のメモとその行ごとの書いた人・万一の想定の前提・足した項目など）。
//   0.9 から: 教育の目標の保育所の段の保育の時間・自治体の水準の割合と、給食費の選び方（0029。保育所の段の空の月額は収入から自動で計算する読み方）
//   0.11 から: 前提の黒字のうち貯まる割合（surplusSaving）と、まとめた金融資産の器の運用しない分（uninvested。0031）。
//   0.12 から: 生活防衛資金（0.11 の前提 emergencyReserve）をなくした（本体の変換の段で捨てる。控えの中身は残り、計算するときに外す。0031 の追記）
//   0.19 から: 世帯の外の家族のお金 members[].wallet（預金・生活費・年金・一時の入金。0042。任意）
//   0.20 から: お金の行（0044。入るお金の行 incomeFlows、出るお金の行に足した月額・種類・相手・払う人・見込み（priority）・あげる贈与、口座の間の移し替えの
//   入れ物 transfers、相続で受け継ぐ借金の元の借り手・見込み・計算に入れる〔前の版の「この行を計算に入れる」〕。どれも任意）
//   0.21 から: 住まい・ローンのカード（0052・0053。住まいの建て方 style・譲渡所得の税の額 sale.tax・負債の名前 label と種類の細目 subtype、
//   画面の側のローンの入れ方の区分 loanEntry。どれも任意）
//   0.22 から: 退職金・企業年金のカード（0057。退職給付の名前 label と学歴 education。どれも任意。計算には使わない）
//   0.23 から: 子ども・教育のカード（0062。教育の目標の学校外の費用の入れ方 outOfSchoolMode・塾・習い事の行の種類 lessons[].kind。どれも任意）
//   0.24 から: 相続・贈与のカード（0060・0061。計算の要求の入力の、相続税の目安の設定 inheritanceTax〔時点を入れない〕と遺したい額 legacy。どれも任意）
//   0.25 から: 保険のカード（0054・0055。保険の種類の細目 subtype・名前 label、保障の行の被保険者 insured・入院の1回の限度日数 maxDays・
//   給付の種類 threeMajorLump、円の目安の形 simple.estimate、万一の前提の病気の想定 contingency.illness の disease・hospitalDays・surgeries。どれも任意）
//   0.26 から: 車のカード（0069。車の維持費の入れ方 cars[].upkeepMode と内訳の名前つきの行 cars[].upkeepOther。どれも任意）
//   0.27 から: 前提条件と万一のタブの前提（0070・0071。万一の前提 contingency の子の独立とみなす年齢・業務上の死亡・必要保障額の出し方 protection・
//   働き方を変える時点 work.<人>.from・復帰の後の働き方・収入が減る incomeDrop・下げる資産と戻り方・重ねる印 stackMarket、前提と推定の一覧の
//   確かめた記録 agreed〔0.92 でなくした〕。どれも任意。万一の前提のプランごとの上書きは、向き先 {plan: "contingency"} の差分）
//   0.28 から: 年金のカード（0066・0067。入るお金の行の受給中の遺族年金・障害年金の種類 incomeFlows[].pensionType と、画面の側の
//   年金の入れ方を切り替えたときに残した前の記録 pensionKept。どれも任意）
//   0.29 から: 確かめの一覧の「次回確かめる」の印 recheck（0072。行の ID・付けたときのカードと見出し・付けた日。任意。印が無ければ欄を作らない）
//   0.30 から: 年金の記録が無い人（推計の区分）の受け取り開始 members[].pensionClaim（0078。基礎・厚生の受給を始める時点。任意。計算に使う）
//   0.31 から: 収益不動産の物件を見分ける欄 accounts[].property の name・kind・location・share・tenure・units・area・memo（0079。どれも任意で表示用。計算には使わない）
//   0.32 から: 収益不動産のお金の欄 accounts[].property の acquisition（内訳 parts・建物附属設備の耐用年数 equipmentLife・諸費用 costs・自己資金 equity）・
//   rental（共益費 commonFee・駐車場 parking・その他 otherMonthly・礼金と更新料 keyMoney）・expenses.items（経費の費目）・repairs（大きな修繕）・
//   lodging（民泊・宿の営業の形と売上）（0080。どれも任意）
//   0.33 から: 税と出口の欄 accounts[].property の sale.repayLoan（売ったときにローンを返す）・lodging.incomeKind（民泊・宿の所得の区分）と、
//   members[].taxReturn（申告の仕方と青色申告特別控除の区分）（0081。どれも任意）
//   0.34 から: 画面の側の入力項目の選び方 itemChoice（0083。入力のホームに出さない入力項目 hidden と、開いたときの入れ方 levels〔詳細の項目だけ〕。
//   任意。決めていなければ欄を作らない。計算には使わない）
//   0.35 から: 確かめの注意の「確認した」の印 noticeAcks（0041・0055。注意の ID・確認したときの中身〔注意を作った物の ID〕・確認した日。
//   任意。印が無ければ欄を作らない。計算には使わない）
//   0.36 から: 万一の前提の、就業不能・収入が減るの場面の配偶者の働き方 contingency.partnerWork（0085。場面の種類 → 構成員の ID → 働き方。
//   任意。計算に使う。プランごとの上書きは入力項目ID contingencyPremise.partnerWork の差分）
//   0.37 から: 入るお金の行の表の行に「雑所得」incomeFlows[].row = cf.income.other.miscellaneous（0086。選べる値を足すだけ。計算に使う）
//   0.38 から: 給与からの推定のままの標準報酬月額の置き換え口は書かない（空欄なら給与から毎年9月に決め直す。0047 の追記 2026-10-29 の2）。
//   本体の 0.37 → 0.38 の変換の段が前の推定を外し、開いたときの知らせ smrBlank を足す
//   0.39 から: 教育の目標の段の、給食費の選び方 schoolLunch・部活動などの費用 clubAnnual・保育所の段の保育料とは別にかかるお金 extraAnnual
//   （0062・0029 の追記 2026-10-30。どれも任意。計算に使う）
//   0.40 から: 教育の目標の留学 abroad（0088。段・学年・留学の形・1回の額・万一のときの扱い。任意。計算に使う）
//   0.41 から: 教育の段の種類に大学院 graduateMaster・graduateDoctor、公立・私立にインターナショナルスクール international（0089。選べる値を足すだけ）
//   0.42 から: 教育の段の種類に高専 kosen・専門職大学院 graduateProfessional、系統に法科大学院 law（0090。選べる値を足すだけ）
//   0.43 から: 基本生活費の内訳に通信費 communication・交通費 transit・こづかいと交際費 pocketAndSocial・その他 other（0100。選べる値を足すだけ。
//   前の版の交通・通信 transport・その他の消費 otherConsumption は書き換えない）。本体の 0.42 → 0.43 の変換の段が基本生活費の「わからない」を推定にし、
//   開いたときの知らせ livingUnknown を足す
//   0.44 から: 値の状態の「わからない」（unknown）を「書類で確かめる」にし、書類で確かめる欄（住民税・退職金と企業年金の見込み額・年金の加入月数・
//   今の住宅ローン・手術の額・自動車ローン）だけに残した（0041 の追記 2026-10-31。形は変えない）。本体の 0.43 → 0.44 の変換の段が、ほかの欄の
//   unknown を推定にし、開いたときの知らせ unknownEstimated を足す
//   0.45 から: 車の買い替え cars[].purchase.replace（買い替え続ける・この1台だけ・○歳まで）と、リース・長期レンタル cars[].lease（種類・月額・
//   借り始め・契約の年数・月額に含む物。リースの車は purchase を持たない）（0101。足すだけ。本体の変換の段は版だけを書き換える）
//   0.46 から: 夢プランを出るお金の行の種類 dream と行の dream（順位 rank・計算に入れるか include・ひとことメモ note）で、
//   子への援助 goals[].education.gifts[] の見込み priority（need・want。画面は確実・不確実）を持つ（0103。足すだけ。本体の変換の段は版だけを書き換える）
//   0.47 から: 子の貸与の奨学金に返すのは誰か goals[].education.scholarships[].repaidBy（子が返す・世帯で返す。省略は子）、ほかのローンの種類
//   scholarshipFree（第一種・無利子）、時点の年齢の規則 schoolYearJanuary（子の成人式の行は子の年齢の時点）を持つ（0104。本体の変換の段は、
//   前の奨学金を世帯で返すにし、子が1人に決まる成人式の行をその子の年齢の時点に置き直す）
//   0.48 から: 役員として働く人の家計の側の欄（その他の資産の細目 accounts[].subtype の自社株〔出資額〕・会社への貸付金、ローンの細目
//   debts[].subtype の会社からの借入金 companyLoan、構成員の会社の借入の連帯保証の額 members[].companyGuarantee）と、家計の体力の目安の分母
//   display.balance.guide.basis（生活費・生活費＋ローン返済。省略は世帯から決める）を持つ（0105。足すだけ。本体の変換の段は版だけを書き換える）
//   0.49 から: 子の貸与の奨学金の種類 goals[].education.scholarships[].type（第一種 first・第二種 second。省略は第二種。表示と利率の目安の元だけ）を
//   持つ（0104 の追記 2026-11-01。足すだけ。本体の変換の段は版だけを書き換える。前の奨学金は入っている利率のまま第二種として読む）
//   0.50 から: 会社と合わせたバランスシート（法人経営者向けの機能）の入力 household.companyBs（会社の今のバランスシートの科目・基準日・毎月の
//   固定の支出・会社の段階・実力に直した額。計算の要求の外。入れていなければ欄を持たない。0107。足すだけ。本体の変換の段は版だけを書き換える）
//   0.51 から: 保険の種類の細目 insuranceContracts[].subtype に三大疾病保険 threeMajor（医療保険の型で計算し、主な保障は三大疾病一時金）を
//   持つ（0055 の追記 2026-11-02。足すだけ。本体の変換の段は版だけを書き換える）
//   0.52 から: 保険の種類の細目に低解約返戻金型終身保険 lowSurrender・アカウント型 account（どちらも終身保険の型で計算する）と、簡易の入力
//   insuranceContracts[].simple の払込中の解約返戻率 returnRateDuring・年齢ごとの解約返戻率の点 returnRatePoints（並びの要素は ID を持つ）・
//   アカウント型の積立の部分 account を持つ（0055 の追記 2026-11-03。足すだけ。本体の変換の段は版だけを書き換える）
//   0.53 から: 住宅の購入の新築か中古か residences[].purchase.newBuild（住宅の購入の種類。0052 の追記 2026-11-03）と認定長期優良住宅か
//   residences[].purchase.longLife（固定資産税の推定。0112）を持つ（どちらも表示と推定の元だけで計算に使わない。足すだけ。本体の変換の段は版だけを書き換える）
//   0.54 から: 推定の値の箱・値の状態の行の推定 estimate に、推定の元の印 source（事務所の推定の値から作った推定。使った値ID → そのときの
//   事務所の値の指紋。0111 の追記 2026-11-03）を持つ（表示と知らせだけで計算に使わない。印の無い推定は公式の目安から作った推定と読む。
//   印は画面が世帯を直したときに付ける〔input/officeSource.ts〕。足すだけ。本体の変換の段は版だけを書き換える）
//   0.55 から: 注文住宅（土地を買って建てる。0115）の土地 residences[].purchase.land（土地の決済の月・土地の代金・その月に払う頭金と諸費用。
//   どれも購入の合計の内数）と、引き渡しの前に頭金から払う建物の代金 residences[].purchase.payments（並びの要素は ID を持つ）を持つ（計算に使う。
//   足すだけ。本体の変換の段は版だけを書き換える）
//   0.56 から: 推定の出し方 migrated（他のソフトから移した時点のある値・帳票の年齢から決めた生年月。0113 の7）と、計算の要求の
//   互換モード calcConventions.compatibility の形 {source: {import, rule}, items}（0113 の8。照合用のプランだけ。source.import が
//   区画 migrations に無ければ読むときに null に直し、開いたときの知らせ compatibilityDropped を足す）。足すだけ。本体の変換の段は版だけを書き換える
//   0.57 から: 合算BS の会社の入力を household.companyBs から拡張領域 ext["ext.official.combinedBs"]（同梱の公式の拡張の入力欄。定義は
//   extDefinitions）へ移した（0114 の9。本体の変換の段が移し、meta.extTransfers に記録する）。household の区画には companyBs を書かない
//   0.58 から: 人の属性（性別・学歴）で推定の数字を分けない（0118）。統計の年齢カーブの値ID は男女計・学歴計（wageStats.curve.<雇用形態>.all.all.<企業規模>）だけ、
//   退職給付の学歴 retirementBenefits[].education は書かない（本体の変換の段が前の値ID を直し、学歴を外し、開いたときの知らせ neutralEstimates を足す）
//   0.59 から: その他の資産の細目 accounts[].subtype に中身の6つ（preciousMetal 貴金属・cryptoAsset 暗号資産・art 美術品や骨董品・membership 会員権・
//   securityDeposit 敷金や保証金・businessAsset 事業用の資産）を持つ（0120。表示とバランスシートの行の名前だけで計算に使わない。細目の無いものは「その他」。
//   足すだけ。本体の変換の段は版だけを書き換える）
//   0.60 から: 暗号資産は器の種類 cryptoAsset（金融資産の器。取り崩さない。0122）。その他の資産の細目 cryptoAsset は書かない（本体の変換の段が、
//   細目 cryptoAsset のその他の資産を種類 cryptoAsset へ移し〔評価額の増減率 valueGrowth は器の利回り expectedReturn へ〕、プランの差分・
//   画面の側の印を合わせ、開いたときの知らせ cryptoAccounts を足す。控えの中身は変えず、計算するときに細目を外す〔surplus.ts〕）
//   0.61 から: 貸していない不動産・その他の資産の売る予定 accounts[].sale（時期・価格・費用の割合・税の扱い）と取得の年月 accounts[].acquiredAt、
//   貸していない不動産の細目 accounts[].subtype（vacantLand 土地・forestFarm 山林や農地・villa 別荘・vacantHouse 空き家）、出るお金の行の
//   つながる物 periodicExpenses[].object・種類 assetCost（資産の毎年の費用）・表の行 cf.expense.other.realEstate を持つ（0123。足すだけ。
//   本体の変換の段は版だけを書き換える）
//   0.62 から: 暗号資産の器の売ったときの税の扱い accounts[].cryptoTaxation（separate 申告分離課税・miscellaneous 雑所得。省略は separate）を持つ（0124）。
//   暗号資産は2028年から取り崩す（本体の変換の段が、暗号資産の器があれば書いた取り崩しの順序に暗号資産の種類を足し、開いたときの知らせ
//   cryptoSeparateTax を足す。控えの中身は変えない）
//   0.64 から: 貸していない不動産の持ち始める時点 accounts[].holdFrom（これから相続・購入する土地・別荘など）と、建物が建った年・構造
//   accounts[].builtYear・accounts[].structure（画面の固定資産税の目安だけ）を持つ（0123 の追記 2026-11-05。足すだけ。本体の変換の段は版だけを書き換える）
//   0.65 から: 収益不動産の家賃の入れ方 accounts[].property.rental.rentBy（fullOccupancy・actual）と、減価償却の引き継ぎ
//   accounts[].property.depreciationCarryover（確定申告の数字）を持つ（0126。足すだけ。本体の変換の段は版だけを書き換える）
//   0.66 から: 住まいを売ったときに住宅ローンを返すか residences[].sale.repayLoan（省略は返す）と、持ち家の評価の入れ方
//   residences[].valuation.basis（market・purchase。画面の側）を持つ（0052・0025 の追記 2026-11-07。足すだけ。本体の変換の段は版だけを書き換える）
//   0.67 から: 前提条件の預金の利回り assumptions.depositReturn（預金・外貨預金の利回り。省略は運用利回り）と、収益不動産の取得の年月だけの
//   取得 accounts[].property.acquisition（price を省略できる）を持つ（0137。本体の変換の段は、預金の利回りの無い今の世帯に既定の値 0.1% を書く）
//   0.68 から: 本文の区画 documents（書類の読み取りの記録。0148。下の documents を見る）。足すだけ。本体の変換の段は版だけを書き換える
//   0.69 から: 構成員の婚姻の状態 members[].maritalStatus（配偶者の関係が無い期間の婚姻の状態。unmarried・divorced・bereaved・married。
//   ひとり親控除・寡婦控除の判定。省略は婚姻していないとみなす。0156）。足すだけ。本体の変換の段は版だけを書き換える
//   0.70 から: Web のヒアリングの依頼の記録 hearing.web の1件に、延長の上限 record.limitAt・分岐の問いの答え received.gates・受け取った書類の
//   送りの記録 batches・ファイルの送りの番号 files[].batchId・受け付けを終えた日時 closedAt（0158）。足すだけ。本体の変換の段は版だけを書き換える
//   （前の版の記録は欄が無い＝延長の上限は発行の日時から90日・分岐の答えは無し。受け取った答えの書類の欄は状態だけを使う）
//   0.73 から: Web のヒアリングの依頼の記録 hearing.web の1件の選び方 record.selection に、ご相談したいことの話題 topics・ひな形の名前 name と、
//   独自の質問 custom[] の答えの形 answer（text・yesNo・choice）・choices を、受け取った答え received に選んだ話題 topics を足した（どれも任意。0192）
//   0.74 から: 本文の区画 meetings（面談の履歴。0182。下の meetings を見る）。足すだけ。本体の変換の段は版だけを書き換える
//   0.75 から: 外から来た候補 candidates[] の変更 diffs[] に、場所 at・lever（0201）。候補の区画は本体だけが書く（画面の本文には来ない）。
//   足すだけ。本体の変換の段は版だけを書き換える
//   0.76 から: 資産の配分の行（器・器の利回りの段階）・旧NISA の買付の年ごとの内訳 lots・借り換え refinance とその新しい金利の段に要素の ID（0206）。
//   本体の変換の段は、ID の無い要素に、画面がその要素を指していた決まった ID と同じ ID を振る。画面も開くときに同じ決まりで振る（elementIds.ts）
//   0.77 から: 資産と負債のタブの表示の設定に、家計の体力の目安を表示するか display.balance.health（0027 の 2026-11-13 の追記）。足すだけ。
//   本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝表示する）
//   0.78 から: 画面の側の表を何歳まで見るかの決め方 endYearChoice（人と年齢 {by: "member", member, age}・年で決める {by: "year"}。0070 の追記
//   2026-11-13。既定は持たない。任意。計算には使わない〔計算は表の最後の年 endYear だけ〕）。足すだけ。本体の変換の段は版だけを書き換える
//   （前の版の世帯は欄が無い＝年から読む。input/household.ts の endYearRuleOf）
//   0.79 から: 自営の働き方の期間の事業所得に、個人事業税の業種の区分 employmentPeriods[].business.businessTaxClass（0155 の 2026-11-15 の追記）。
//   足すだけ。本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝第1種〔5%〕）
//   0.80 から: 表示の設定に、事務所の既定値に従う設定の印 display.followOffice（設定の id の並び。0213 の段C）。足すだけ。本体の変換の段は版だけを
//   書き換える（前の版の世帯は欄が無い＝どの設定もこの世帯の値。事務所の既定値を変えても変わらない）
//   0.81 から: 口座（資産の器）の名前 accounts[].label（金融機関名・用途など。40文字まで。表示だけで計算には使わない。0223）。足すだけ。
//   本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝どの口座も名前なし）
//   0.82 から: 住宅購入の予定の火災保険・地震保険 residences[].purchase.homeInsurance（契約の年数・年数分の火災保険料と地震保険料・推定の元の
//   都道府県・保険の入力項目で入れた印。0224）。足すだけ。本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝計算に入らない。画面は
//   これから買う家の購入の予定に、開いたときに推定で足す。input/homeInsurance.ts）
//   0.83 から: 明細の取り込みの記録の行 statements.imports[].rows[] に、写真・スクショの文字の読み取りが不確かの印 readUncertain（true だけ。
//   0221）。足すだけ。本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝どの行も印なし。statement/ の readLog が読む）
//   0.84 から: Web のヒアリングの依頼の記録 hearing.web の1件に、任意の欄 origin（AI から発行した依頼の出どころ。0222）。足すだけ。
//   本体の変換の段は版だけを書き換える（前の版の依頼は欄が無い＝FP の画面で発行した依頼）
//   0.85 から: 収益不動産の中身に、建てる・買う予定 accounts[].property.planned（予定の形・時期・購入代金と建築費の内訳・建物附属設備の耐用年数・
//   取得の諸費用・自己資金・建物の固定資産税評価額。0232）。足すだけ。本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝予定の無い物件）
//   0.86 から: 相続税の目安の設定 input.inheritanceTax に、任意の欄 detailed（相続税も試算する）と lands（不動産ごとの土地の面積・評価の入れ方・
//   建物の固定資産税評価額・賃貸割合・借地権割合・小規模宅地等の特例の種類と一次・二次の取得する人。0231）。足すだけ。本体の変換の段は版だけを
//   書き換える（前の版の世帯は欄が無い＝相続税も試算しない）
//   0.88 から: 相続税の目安の設定 input.inheritanceTax に、任意の欄 division（遺産の分け方: 一次で配偶者が取得する割合・配偶者のほかの相続人の割合・
//   一次と二次の推移で先に亡くなる人 first）と、
//   不動産ごとの設定の取得する人 lands[].primary.member・lands[].secondary.member（0251）。足すだけ。本体の変換の段は版だけを書き換える
//   （前の版の世帯は欄が無い＝法定相続分どおり）
//   0.89 から: AI に渡した記録 aiShares[] に、任意の欄 notesPaused（メモと面談の履歴を止めた日時と、何が変わったか）と notesResharedAfter
//   （止めた後に渡し直した共有）。同意の記録の任意の欄 notes もこの版から（0249 の 11）。どちらも本体だけが書く区画。足すだけ。
//   本体の変換の段は版だけを書き換える（前の版の記録は欄が無い＝止めていない）
//   0.90 から: 資産配分の資産の種類ごとの信託報酬 allocation.fees と新興国の資産の種類（0252。本体の変換の段が配分全体の信託報酬を移す）
//   0.91 から: 口座の預金から移す行 accounts[].fromDeposit（時期 at と額 amount。行の ID を持つ。0258）。足すだけ。本体の変換の段は版だけを
//   書き換える（前の版の世帯は欄が無い＝移す行なし）
//   0.92 から: 前提と推定の一覧の「お客さまと確かめた」記録 household.agreed（0.27 から）をなくした（0260）。本体の変換の段が外す（控え・
//   sampleInitial の中は変えない。sampleInitial は使うときに変換の段を通る）。画面も読まない・書かない
//   0.93 から: 見本の中身 meta.sample に、FP が名前を付けた見本のグループの欄 group（0247 の追記 2026-11-26。本体だけが書く meta の欄で、
//   画面はまだ出さない）。足すだけ。本体の変換の段は版だけを書き換える（前の版の見本は欄が無い＝グループに入っていない）
//   0.94 から: 生活費の行に、内訳の合計をそろえる月額 livingExpenses[].categoryTotal（値の箱。入れ方が内訳の行で結果の対策「毎月の生活費」を
//   動かすと入る。0262）。足すだけ。本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝内訳の合計で計算）
//   0.95 から: 保険の年金の保障に、年金の始まりの前に亡くなったときの死亡給付金 insuranceContracts[].coverages[].deathBeforeStart（0281。個人年金保険の
//   空欄は払った保険料の合計）。足すだけ。本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝空欄）
//   0.96 から: 構成員の付加年金 members[].additionalPension（0283。計算基準月より前に付加保険料を納めた月数 paidMonths と、これから納めるか paying）。
//   足すだけ。本体の変換の段は版だけを書き換える（前の版の世帯は欄が無い＝付加年金なし）
//   0.72 から: Web のヒアリングの依頼の記録 hearing.web の1件の受け取った書類のファイル files[] に、見た日時 viewedAt・自分のフォルダに保存した
//   日時 savedAt（0191）。足すだけ。本体の変換の段は版だけを書き換える（前の版の記録は欄が無い＝まだ見ていない・まだ保存していない）
//   0.71 から: Web のヒアリングの依頼の記録の選び方の書類 record.selection.documents[] に、書類の持ち主 owner（self・spouse。省略は選んでいない。
//   0190）。書類の種類 kind の値も増えた。足すだけ。本体の変換の段は版だけを書き換える
//   （0.46 のまま。0041 の追記 2026-11-01）: 「書類で確かめる」は今の自動車ローン（kind car の負債）の欄に出し、これから買う車のローン
//   （cars[].valueStates の car.loan/…）には出さない。前に付けた所は読むときに推定にし、開いたときの知らせ carLoanEstimated を足す（形は変えない）
//   （0.58 のまま。0043 の追記 2026-11-05）: 表の最後の年（plan.endYear）はどのプランにも共通にした。前の画面で作ったプランの差分の表の最後の年
//   （と合成の対策 endYearAge）は読むときに外し、開いたときの知らせ planEndYearShared を足す（形は変えない。plans/sharedItems.ts）
// - proposals: 案（数に上限なし。0008 の5）。案の名前は `title` に入れる（0012 の禁止語の検査に当たらない名前）
// - hearing: ヒアリングの依頼・取り込み・同意の下書きの記録（0018。取り込みの記録・同意の記録への分け方は後の版）。
//   0.63 から: Web のヒアリングの依頼の記録 hearing.web（依頼番号・サーバーの上の名前・鍵の組と合言葉・選び方・指紋・期限・URL・状態・
//   受け取った答え・受け取った書類〔base64url。1世帯 40MB まで〕。0125。足すだけ。本体の変換の段は版だけを書き換える）
// - workspace: 案の帯の並び・基準の案・選んだ案・対策に足した項目・出発点にした見本
// - display: 表示の設定（世帯ごと。タブごとの区画に分ける。0.8 から）:
//   - display.result: 結果のタブ（出す数字・○歳時点の年齢・グラフの比較の仕方・資産の推移の口座の内訳と運用の期間の帯）
//   - display.balance: 資産と負債のタブ（家計の体力の目安の幅 guide・時点を並べるときの既定の時点 points・この世帯で選んだ時点 columns、
//     0.13 から お金の3つの分け方 moneyThree（何か月分 months・何年先まで years・呼び方 wording。0032）、
//     0.77 から 家計の体力の目安を表示するか health（true・false。無ければ true＝表示する。0027 の 2026-11-13 の追記））
//   - display.followOffice（0.80 から）: 事務所の既定値に従う設定の id（result.metrics・balance.guide など11件。workspace/settings.ts の
//     OFFICE_DISPLAY_IDS）。印のある設定は事務所の既定値を読み、display.result・display.balance の値は前の版のアプリのための写し（印を付けたときの値）
//   0.7 までは display の直下に平らに置いていた（bsGuide・bsPoints・bsColumns と、なくした「操作中はグラフを上に表示」の dock）。
//   本体の変換の段（0.7 → 0.8）が区画へ移す。画面の側も、区画の無い本文は直下の値から読む
// - snapshots: 控え（0009 の2。PDF を書き出した時点・FP が残した時点の写し。0.3 から。控えが無ければ区画を作らない）。
//   0.10 から: 持ち帰り用のレポートを書き出した時点の写し（きっかけ takeaway と、載せたプラン・パスワードの有無だけの記録 takeaway。0030）
// - statements: 明細の取り込みの記録（0034。0.14 から。取り込んでいない世帯は区画を作らない）。元のファイルは持たず、指紋・読み手・
//   列の対応付け・期間・番号を消した後の行と FP が決めたこと・世帯の決まり・働き方・候補を取り込んだ記録だけ。読むときは statement/ の
//   readLog で形を確かめる（形の合わないものは捨てる）。0.15 から: 前もってお客さまに印を付けてもらう確認シートの依頼の記録 requests
//   （依頼番号・書き出した日時・書き出したファイルの指紋・シートの番号 → 行の対応・取り込んだ記録）。0.16 から: 店ごとにまとめた
//   シートの1行は、同じ番号に複数の行を対応させる
// - migrations: 他のソフトからの移行の取り込みの記録（0113 の10。0.56 から。移行したことの無い世帯は区画を作らない）。元のファイル・ファイル名・
//   伏せ字の前の文字・家族の名前は持たず、指紋と大きさ・読み手・規則と辞書の版・伏せ字の後の抽出結果・参照値（計算に入らない）・移行メモ・
//   移行元の数え方・候補・AI に見出しを渡したかだけ。読むときは store/migrations.ts の readMigrationLog で形を確かめる（形の合わないものは捨てる）
// - documents: 書類の読み取りの記録（0148。0.68 から。読んでいない世帯は区画を作らない）。書類1通ごとに、読んだ値の候補（当て先・値・
//   元の場所〔伏せ字の後の文字〕・確からしさ・承認・直した・入れないの結果）・新しい物の候補・照合だけの値・番号を消した数。元のファイル・
//   ファイル名・個人番号などの番号・名前は持たない。読むときは documents/log.ts の readDocumentLog で形を確かめ、番号を消し直す
// - meetings: 面談の履歴（0182。0.74 から。記録の無い世帯は区画を作らない）。面談1回ずつに、日・お客さまと一緒に見てよい欄 shared
//   （話したこと・決めたこと・次までにやること・既定では保険の意向）・FP だけが見る欄 fpOnly（FP のメモ・FP だけにした保険の意向）・
//   つないだ控えの ID・書いた人と直した人（事務所のメンバーの内部ID）。名前・連絡先は持たない。読むときは meetings/meetings.ts の
//   readMeetings で形を確かめる（形の合わない記録は捨てる）
// - extDefinitions / ext: 拡張領域（0011 の4。読んだものをそのまま書き戻し、失わない）
//   公式の項目 ext.official.livingParts: 基本生活費の内訳を分けた行の額（0109。input/livingParts.ts。作業中の世帯の livingParts と行き来する。
//   形式の版は上げない。知らないアプリも拡張領域のまま書き戻す）
//   公式の項目 ext.official.reviewNotes: 提案書の章「前回からの変化」で FP が書いた文（0286 の追記。report/reviewNotes.ts。作業中の世帯の reviewNotes と
//   行き来する。外した控えの文は書くときに捨てる。形式の版は上げない）
//   拡張の束の入力欄の値（0114 の4。同梱の公式の拡張の宣言にあるキーだけ。作業中の世帯の extValues と行き来する。読むときに宣言で確かめ、
//   書くときに定義を extDefinitions に写す）。宣言の無いキーは今までどおりそのまま書き戻す
// 保存しないもの: 提案書の宛名（0012 の2。出力のときだけ）、保存していない案の変更（「案として保存」「上書き」で保存する）、
// 画面の一時的な状態（開いているタブ・パネル・文字の大きさなど）
import type { EngineRequest } from "../../engine/types.ts";
import { emptyPlan } from "../contingency/planData.ts";
import type { HearingLog } from "../hearing/sheet.ts";
import { readEndYearChoice, withElementIds, withoutPlainMarks, type WorkingHousehold } from "../input/household.ts";
import { withoutFutureCarLoanDocs } from "../input/carLoanDocs.ts";
import { withoutSharedPlanDiffs } from "../plans/sharedItems.ts";
import { withLegacyAllowanceNotice } from "../input/livingAllowance.ts";
import { withLegacyPetNotice } from "../input/petTemplate.ts";
import { extWithParts, LIVING_PARTS_EXT, partsToSave, readLivingParts } from "../input/livingParts.ts";
import { extWithReviewNotes, readReviewNotes, REVIEW_NOTES_EXT, reviewNotesToSave } from "../report/reviewNotes.ts";
import { CURRENT } from "../plans/band.ts";
import type { Proposal } from "../plans/plans.ts";
import { readSnapshots, type Snapshot } from "../snapshots/snapshots.ts";
import { readRecheck } from "../input/recheck.ts";
import { readNoticeAcks } from "../input/noticeAck.ts";
import { isEmptyChoice, readItemChoice } from "../input/itemChoice.ts";
import { OFFICIAL_EXTENSIONS } from "../extensions/official.ts";
import { definitionOf, readExtValue } from "../extensions/fields.ts";
import type { ExtValue } from "../../../../report/src/index.ts";
import { readLog, type StatementLog } from "../../../../statement/src/index.ts";
import { hasMigrations, readMigrationLog, withoutOrphanCompatibility, type MigrationLog } from "./migrations.ts";
import { hasDocuments, readDocumentLog } from "../documents/log.ts";
import { meetingSection, readMeetings, type MeetingLog } from "../meetings/meetings.ts";
import type { DocumentLog } from "../documents/types.ts";
import { fromStoredBody, OUTSIDE_KEPT, toStoredBody } from "./format017.ts";
import { readDisplayPair, readFollowOffice, type StoredDisplay } from "../settings.ts";

/** 本文の形式の版（本体の household-store の migrate::CURRENT と同じ） */
export const BODY_FORMAT_VERSION = "0.96";

type StoredProposal = Omit<Proposal, "name"> & { title: string };

/** 表示の設定（タブごとの区画。0.8 から。事務所の既定値に従う印 followOffice は 0.80 から。workspace/settings.ts） */
export type { StoredDisplay } from "../settings.ts";

export interface SavedWorkspace {
  /** 出発点にした見本の世帯（目盛り・既定の値に使う）。空から作った世帯は null */
  template: string | null;
  band: string[];
  base: string;
  selected: string;
  shownItems: string[];
}

export interface HouseholdBody {
  meta?: Record<string, unknown>;
  household: Omit<WorkingHousehold, "proposals" | "hearing" | "snapshots" | "statements" | "migrations" | "documents" | "meetings">;
  proposals: StoredProposal[];
  hearing: HearingLog | null;
  /** 控え（0.3 から。無ければ区画ごと省く） */
  snapshots?: Snapshot[];
  /** 明細の取り込みの記録（0.14 から。取り込んでいなければ区画ごと省く。0034） */
  statements?: StatementLog;
  /** 他のソフトからの移行の取り込みの記録（0.56 から。移していなければ区画ごと省く。0113 の10） */
  migrations?: MigrationLog;
  /** 書類の読み取りの記録（0.68 から。読んでいなければ区画ごと省く。0148） */
  documents?: DocumentLog;
  /** 面談の履歴（0.74 から。記録が無ければ区画ごと省く。0182） */
  meetings?: MeetingLog;
  workspace: SavedWorkspace;
  display: StoredDisplay;
  extDefinitions: Record<string, unknown>;
  ext: Record<string, unknown>;
}

/** 画面の側の状態（本文の中身） */
export interface BodyState {
  wh: WorkingHousehold;
  workspace: SavedWorkspace;
  display: StoredDisplay;
  /** 読んだ拡張領域（書き戻すため）。outside は贈与者に戻した世帯の外の家族の元の構成員（format017.ts の OUTSIDE_KEPT） */
  carry: { extDefinitions: Record<string, unknown>; ext: Record<string, unknown>; outside?: Record<string, unknown> };
}

export const EMPTY_CARRY: BodyState["carry"] = { extDefinitions: {}, ext: {} };

export function bodyObject(s: BodyState): HouseholdBody {
  const { proposals, hearing, snapshots, statements, migrations, documents, meetings, livingParts: _parts, reviewNotes: _notes, extValues, ...household } = s.wh;
  const meetingLog = meetingSection(meetings);
  void _parts;
  void _notes;
  // 内訳を分けた行の額は拡張領域に（0109。合計が今の額と同じ物だけ）。前回からの変化の文も拡張領域に（0286 の追記。今ある控えの文だけ）
  const extra = extWithExtensions(extWithReviewNotes(extWithParts(s.carry, partsToSave(s.wh)), reviewNotesToSave(s.wh)), extValues);
  return toStoredBody({
    household,
    proposals: proposals.map(({ name, ...p }) => ({ ...p, title: name })),
    hearing: hearing ?? null,
    ...(snapshots !== undefined && snapshots.length > 0 ? { snapshots } : {}),
    ...(statements !== undefined && hasStatements(statements) ? { statements } : {}),
    ...(migrations !== undefined && hasMigrations(migrations) ? { migrations } : {}),
    ...(documents !== undefined && hasDocuments(documents) ? { documents } : {}),
    ...(meetingLog !== null ? { meetings: meetingLog } : {}),
    workspace: s.workspace,
    display: displayToSave(s.display),
    extDefinitions: extra.extDefinitions,
    ext: extra.ext,
    ...(s.carry.outside !== undefined && Object.keys(s.carry.outside).length > 0 ? { [OUTSIDE_KEPT]: s.carry.outside } : {}),
  } as unknown as Record<string, unknown>) as unknown as HouseholdBody;
}

/** 同梱の束の入力欄の宣言（key → 宣言と束の id） */
const EXT_DECLS = new Map(OFFICIAL_EXTENSIONS.flatMap((x) => x.fields.map((d) => [d.key, { decl: d, by: x.manifest.id }] as const)));
/** 0.56 までの household の区画の欄 → 移した先の入力欄の key（変換の段を通らない本文のため。本体の変換の段と同じ。0114 の9） */
const LEGACY_HOUSEHOLD_EXT: Record<string, string> = { companyBs: "ext.official.combinedBs" };

/** 拡張の束の入力欄の値を拡張領域に書く（値のある key だけ。定義も写す） */
function extWithExtensions(carry: { extDefinitions: Record<string, unknown>; ext: Record<string, unknown> }, values: Record<string, ExtValue> | undefined): { extDefinitions: Record<string, unknown>; ext: Record<string, unknown> } {
  const ext = { ...carry.ext };
  const defs = { ...carry.extDefinitions };
  for (const [key, { decl, by }] of EXT_DECLS) {
    delete ext[key];
    delete defs[key];
    const v = values?.[key];
    if (v !== undefined && Object.keys(v).length > 0) {
      ext[key] = v;
      defs[key] = definitionOf(decl, by);
    }
  }
  return { extDefinitions: defs, ext };
}

/** 明細の取り込みの記録に、残す中身があるか（空の記録は区画を作らない） */
function hasStatements(l: StatementLog): boolean {
  return l.accounts.length > 0 || l.imports.length > 0 || l.rules.length > 0 || l.applied.length > 0 || Object.keys(l.styles ?? {}).length > 0 || (l.requests ?? []).length > 0;
}

/** 本文の JSON（本体の store_create・store_save に渡す） */
export function bodyOf(s: BodyState): string {
  return JSON.stringify(bodyObject(s));
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** 本文の JSON から画面の側の状態へ（形の合わない本文は E_BODY_SHAPE） */
export function fromBody(json: string): BodyState {
  const raw = JSON.parse(json) as unknown;
  if (!isObj(raw) || !isObj(raw.household) || !isObj(raw.household.request)) throw new Error("E_BODY_SHAPE");
  const b = fromStoredBody(raw);
  if (!isObj(b.household) || !isObj(b.household.request)) throw new Error("E_BODY_SHAPE");
  // 前提と推定の一覧の「お客さまと確かめた」記録 agreed（0.27〜0.91。0260 でなくした）は読まない（本体の変換の段が 0.92 で外す。変換の段を通らない本文でも残さない）
  const { snapshots: _inHousehold, statements: _st, migrations: _mg, documents: _dc, meetings: _mt, agreed: _agreed, ...h } = b.household as unknown as Partial<WorkingHousehold> & { request: EngineRequest; agreed?: unknown };
  void _agreed;
  void _inHousehold;
  void _mt;
  void _st;
  void _mg;
  void _dc;
  const proposals: Proposal[] = (Array.isArray(b.proposals) ? (b.proposals as StoredProposal[]) : []).map(({ title, ...p }) => ({ ...p, name: title }));
  // 推定と呼ばない欄（性別）に前の版の画面で付けた仮の印は、読むときに外す（値はそのまま。household.ts の withoutPlainMarks）。
  // これから買う車のローンに付けた「書類で確かめる」は、読むときに推定にする（値はそのまま。carLoanDocs.ts。0041 の追記 2026-11-01）。
  // 内訳の仕送り（前の内訳）に値があれば、ほかの入力項目に移すよう知らせる（値はそのまま。livingAllowance.ts。0106）。
  // 前の「＋ 項目を追加」のペットの行があれば、えさ・用品と病気・けがの入れ先を知らせる（行はそのまま。petTemplate.ts。0106 の追記）
  // プランで変えていた表の最後の年（前の版の差分）は外し、どのプランも現状の年で終わると知らせる（表の最後の年はどのプランにも共通。sharedItems.ts。0043 の追記 2026-11-05）
  const wh: WorkingHousehold = withoutSharedPlanDiffs(withLegacyPetNotice(withLegacyAllowanceNotice(withoutFutureCarLoanDocs(withoutPlainMarks({
    labelsByMember: {},
    postRetirement: {},
    memo: [],
    assumed: {},
    addedItems: [],
    confirmed: [],
    contingency: emptyPlan(),
    ...h,
    // 並びの要素に ID を振る（ID の無い古いデータは場所から決まった ID。0035 の5）
    request: withElementIds(h.request),
    proposals,
    ...(isObj(b.hearing) ? { hearing: b.hearing as unknown as HearingLog } : {}),
  })))));
  // 次回確かめるの印（0.29 から）: 形の合わない行は捨て、空なら欄を持たない
  const recheck = readRecheck(wh.recheck);
  if (recheck.length > 0) wh.recheck = recheck;
  else delete wh.recheck;
  // 確かめの注意の「確認した」の印（0.35 から）: 形の合わない行は捨て、空なら欄を持たない
  const acks = readNoticeAcks(wh.noticeAcks);
  if (acks.length > 0) wh.noticeAcks = acks;
  else delete wh.noticeAcks;
  // 入力項目の選び方（0.34 から）: 形の合わない所は捨て、何も決めていなければ欄を持たない
  const choice = readItemChoice(wh.itemChoice);
  if (!isEmptyChoice(choice)) wh.itemChoice = choice;
  else delete wh.itemChoice;
  // 表を何歳まで見るかの決め方（0.78 から。0070 の追記 2026-11-13）: 形の合わない値は捨てる（年から読む）
  const endChoice = readEndYearChoice(wh.endYearChoice);
  if (endChoice !== undefined) wh.endYearChoice = endChoice;
  else delete wh.endYearChoice;
  const snapshots = readSnapshots(b.snapshots);
  if (snapshots.length > 0) wh.snapshots = snapshots;
  if (isObj(b.statements)) {
    const statements = readLog(b.statements);
    if (hasStatements(statements)) wh.statements = statements;
  }
  // 移行の取り込みの記録（0.56 から。0113 の10）と、元の記録の無い互換モードの直し（0113 の8）
  if (isObj(b.migrations)) {
    const migrations = readMigrationLog(b.migrations);
    if (hasMigrations(migrations)) wh.migrations = migrations;
  }
  // 書類の読み取りの記録（0.68 から。0148）: 形の合わない記録・候補は捨て、番号を消し直す。空なら欄を持たない
  if (isObj(b.documents)) {
    const documents = readDocumentLog(b.documents);
    if (hasDocuments(documents)) wh.documents = documents;
  }
  // 面談の履歴（0.74 から。0182）: 形の合わない記録は捨てる。空なら欄を持たない
  const meetings = readMeetings(b.meetings);
  if (meetings.length > 0) wh.meetings = meetings;
  const fixed = withoutOrphanCompatibility(wh);
  if (fixed !== wh) {
    wh.request = fixed.request;
    if (fixed.notices !== undefined) wh.notices = fixed.notices;
  }
  const w = isObj(b.workspace) ? b.workspace : {};
  const workspace: SavedWorkspace = {
    template: typeof w.template === "string" ? w.template : null,
    band: strings(w.band),
    base: typeof w.base === "string" ? w.base : CURRENT,
    selected: typeof w.selected === "string" ? w.selected : CURRENT,
    shownItems: strings(w.shownItems),
  };
  const display = readDisplay(b.display);
  // 内訳を分けた行の額（0109。拡張領域から作業中の世帯へ。書き戻すときは bodyObject が入れ直す）
  const ext = isObj(b.ext) ? b.ext : {};
  const parts = readLivingParts(ext[LIVING_PARTS_EXT]);
  if (Object.keys(parts).length > 0) wh.livingParts = parts;
  else delete wh.livingParts;
  // 前回からの変化の文（0286 の追記。拡張領域から作業中の世帯へ）
  const notes = readReviewNotes(ext[REVIEW_NOTES_EXT]);
  if (notes !== null) wh.reviewNotes = notes;
  else delete wh.reviewNotes;
  const { [LIVING_PARTS_EXT]: _parts, [REVIEW_NOTES_EXT]: _notes, ...restExt } = ext;
  void _parts;
  void _notes;
  const defs = isObj(b.extDefinitions) ? b.extDefinitions : {};
  const { [LIVING_PARTS_EXT]: _def, [REVIEW_NOTES_EXT]: _notesDef, ...restDefs } = defs;
  void _def;
  void _notesDef;
  // 拡張の束の入力欄の値（0114 の4）: 宣言のあるキーだけを作業中の世帯へ（宣言で確かめ、形の合わない所は捨てる。何も無ければ欄を持たない）。
  // 0.56 までの household の区画の欄（変換の段を通らない本文）は、移した先に値が無いときだけ読む。どちらも household の区画には残さない
  const legacy = wh as unknown as Record<string, unknown>;
  const values: Record<string, ExtValue> = {};
  for (const [key, { decl }] of EXT_DECLS) {
    const old = Object.entries(LEGACY_HOUSEHOLD_EXT).find(([, k]) => k === key)?.[0];
    const v = readExtValue(decl, restExt[key]) ?? (old !== undefined ? readExtValue(decl, legacy[old]) : null);
    if (v !== null) values[key] = v;
    delete restExt[key];
    delete restDefs[key];
  }
  for (const old of Object.keys(LEGACY_HOUSEHOLD_EXT)) delete legacy[old];
  if (Object.keys(values).length > 0) wh.extValues = values;
  else delete wh.extValues;
  return {
    wh,
    workspace,
    display,
    carry: { extDefinitions: restDefs, ext: restExt, ...(isObj(b[OUTSIDE_KEPT]) ? { outside: b[OUTSIDE_KEPT] } : {}) },
  };
}

/**
 * 表示の設定を読む（タブごとの区画 display.result・display.balance。区画の無い 0.7 までの本文は直下の値から読む）。
 * 読めない値は既定。区画の中の知らない欄は持たない（なくした dock など）。
 * 事務所の既定値に従う印 display.followOffice（0.80 から）: 無い本文（前の版の世帯）は空＝どの設定もこの世帯の値（今の値のまま。0213 の段C）
 */
export function readDisplay(v: unknown): StoredDisplay {
  const d = isObj(v) ? v : {};
  const follow = readFollowOffice(d.followOffice);
  return { ...readDisplayPair(d), ...(follow.length > 0 ? { followOffice: follow } : {}) };
}

/** 本文に書く表示の設定（事務所の既定値に従う印が無ければ欄を持たない） */
function displayToSave(d: StoredDisplay): Record<string, unknown> {
  const { followOffice = [], ...pair } = d;
  return followOffice.length > 0 ? { ...pair, followOffice: [...followOffice] } : pair;
}

/** 一覧に出す構成の要約（続柄と人数だけ。氏名・年齢は入れない）。例: 本人・配偶者・子2人 */
export function summaryOf(req: EngineRequest): string {
  const ms = req.input.household.members;
  const parts: string[] = [];
  if (ms.some((m) => m.kind === "self")) parts.push("本人");
  if (ms.some((m) => m.kind === "spouse")) parts.push("配偶者");
  const kids = ms.filter((m) => m.kind === "child").length;
  if (kids > 0) parts.push(`子${kids}人`);
  const others = ms.filter((m) => m.kind !== "self" && m.kind !== "spouse" && m.kind !== "child").length;
  if (others > 0) parts.push(`ほか${others}人`);
  return parts.join("・");
}
