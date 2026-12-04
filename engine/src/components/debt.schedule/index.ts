// 負債1本の返済（0008 の9。返済は月単位で計算して年に集計する。0003）。住宅ローン・車・奨学金・その他で共通。
// - 元利均等（equalPayment）: 返済額＝残高×月利×(1＋月利)^n÷((1＋月利)^n−1)（月利＝年利÷12。分数のまま計算して conv.loan.payment で1回だけ丸める）。
//   元金均等（equalPrincipal）: 元金＝残高÷回数（conv.loan.payment）、利息は毎月の残高から。利息は残高×年利÷12（conv.loan.interest）
// - 金利の段階（rateSchedule）: その月の金利は、from がその月以前の最後の段（最初の段は借入の月から）。固定・期間選択の段が変わったら、
//   その月から返済額を計算し直す。変動金利（variable）で5年ルール（variableRules.fiveYear）があれば、金利が変わっても返済額は
//   変動の始まりから5年ごと（60回目ごと）にだけ見直し、125%ルール（cap125）があれば前の返済額の1.25倍を上限にする。
//   利息が返済額を超えた分は未払利息として持ち越し（次の返済から先に払う）、最後の回に残高と一緒に払う
// - ボーナス返済（bonusShare）: 借入額のその割合を、ボーナスの月（既定は6月・12月）の年2回の元利均等で返す（半年の利率＝年利÷2）
// - 繰上返済（prepayments）: その月の返済の後に元金に充てる。期間短縮（shortenTerm）は返済額を変えずに回数を減らし、
//   返済額軽減（reducePayment）は回数を変えずに返済額を計算し直す。手数料は fee
// - 借り換え（refinance）: その月から、残高（未払利息を含む）を新しい金利の段階・期間で返す。諸費用は払う（costsFinanced なら新しいローンに含める）
// - 既に借りているローンは balance（balanceAsOf の月の返済の後の残高）から計算する。団信で残高が消える計算は万一の作業で使う（ここは入力まで）
// - 約束の版 1.1: 世帯の負債の物の ID（object）のほかに、ほかの部品が作った負債（loan。車のひな形の自動車ローン・教育ローン・貸与の奨学金）も受ける
// - 約束の版 1.2（改訂4）: 年ごとの利息（interest。計算基準月から。ボーナス返済の分を含む）を任意の欄で添える（住まい以外の不動産の不動産所得。0028）
// - 団信（改訂3。0008 の追記 2026-10-09）: 団信の部品（debt.creditLifeEvents）が返す月の返済の後に、残高（ボーナス返済の分・未払利息を含む）を
//   その割合だけ減らし、残りの回数で返済額を計算し直す（割合が1なら返し終わる）
// - 変動金利の上乗せ（改訂3。ストレステスト）: 前提の loanRateShifts の月から、変動金利（variable）の段の金利に上乗せを足す
// - 売ったときに返す（改訂5。0081）: 住まい以外の不動産を指す負債（property）で、その不動産に売却の予定があり「売ったときにローンを返す」
//   （sale.repayLoan。省略は返す）なら、売る月の返済の後に残り（ボーナス返済の分・未払利息を含む）を一括で返す（繰上返済の行。計算式ID
//   debt.schedule.salePayoff）。売却の手取りは asset.realEstate が同じ月に入れる
// - 住まいを売ったときに返す（改訂6）: 住まいの住宅ローン（property の無い mortgage）で、そのローンの住まい（debt.housing.residence、無ければ
//   借入の月に購入する持ち家、無ければ借入の月に住んでいる持ち家）を住み終わりの月に売り、「売ったときにローンを返す」（residence.sale.repayLoan。
//   省略は返す）なら、収益不動産と同じく住み終わりの月の返済の後に残りを一括で返す（計算式ID debt.schedule.salePayoff）。売却の手取りは housing.valuation
// - 約束の版 1.3（改訂6）: 借り換えごとの、借り換えの直前の残高と新しいローンの借入額・期間（refinances。任意の欄）を添える
//   （住宅ローン控除の借り換えの扱い〔新しいローンの年末残高×直前の残高÷新しい借入額・償還期間10年以上〕に使う。tax.housingLoanCredit）
// - 改訂7（0170）: 万一の想定で、債務者（主たる債務者・連帯債務者）が全員、借入の月より前に亡くなる世帯の負債（住宅購入の予定のローンなど）は
//   組めないので返済を計算せず、借入の額を借入の月に現金で払う（住宅ローンは住宅の取得の行 cf.expense.housing.purchase、ほかはその負債の行。
//   計算式ID debt.schedule.cashInstead。知らせ N_ESTIMATED debt.startsAfterDeath）。団信も効かない。前は亡くなった人の名で借りて遺族が返していた
// - 改訂8（0136・0008 の追記 2026-11-08）:
//   - 5年ルールの見直しは、借入の時から変動のローン（今の残高から入れたローンも）も最初の返済から61回目（前は60回目で1か月早かった）。
//     途中から変動になったローン・借り換えたローンと同じ数え方
//   - 繰上返済の額は、まず未払利息に充て、残りを元金に充てる（前は元金だけに充て、元金を全部返すと未払利息が消えて完済の月が付かなかった）
//   - 約束の版 1.4: 繰上返済ごとの、その後の最後の返済の見込みの月（prepayments。任意の欄）を添える（住宅ローン控除の償還期間10年の判定。
//     tax.housingLoanCredit）
// - 改訂9（0173）: 返済・借入の前の死亡の現金の支払いのお金の動きは、主たる債務者が万一の想定で亡くなった月の翌月から、相続する人（死亡の当時の配偶者。いなければ子を等分）の名にする（sdk の inheritFlows。団信で消える返済は前と同じく無い）
// - 改訂10（約束の版 1.5。0205）: 年ごとの、返済のうち利息に充てた額と、その年の最後の返済に当てた金利（byYear。計算基準月から。任意の欄）を添える。
//   利息に充てた額は、毎月の返済・ボーナス返済の利息（未払利息を先に払った分を含む）、繰上返済・売ったときの返済で払った未払利息。
//   返済額が利息に足りない月（125%ルール）は返済額の全部、借り換えで新しいローンに含めた未払利息は新しいローンの元金として数える
//   （その年の返済の行の合計＝元金に充てた額＋利息に充てた額＋手数料・諸費用）。金利は変動金利の上乗せ（loanRateShifts）を含む。計算は変えない
// - 改訂11（約束の版 1.6。0008 の追記 2026-11-14）:
//   - 年末残高（yearEnd）を、返済の表の始まりの月が12月のとき（12月に借りたローン・12月の残高から入れたローン）もその年の分を出す
//     （12月に借りたローンは借入の額。前は最初の返済の翌年1月からで、借りた年の年末残高が無く、住宅ローン控除の1年目が0円だった）
//   - 今の残高（balance・balanceAsOf）から入れたローンは、残高の時点より前の年末残高を、残高と借入の条件（借入の月・金利の段階・回数・
//     返済の方法・ボーナス返済）から1か月ずつ逆にたどって推定する（その間の繰上返済・借り換えは無いとみなす。前は無く、前年分の住宅ローン控除が
//     0円になり、計算基準年度の住民税が高く出ていた）。年末残高の使い道（住宅ローン控除・計算基準年より前の年）だけで、返済の行は変えない
//   - 債務者（保証人を除く）が万一の想定で亡くなる月の、その月の返済の後・団信で減らす前の残高（atDeath。任意の欄）を添える
// - 改訂12（0232）: 建てる・買う予定（account.property.planned）のある物件で、売る予定が予定の月か、それより前なら、売ったときに返さない（asset.realEstate も
//   その売却を入れない）。予定の無い物件の結果は同じ
//     （亡くなった年の住宅ローン控除は、死亡の日の残高で計算する。租税特別措置法41条1項・2項。tax.housingLoanCredit）
// - 改訂13（約束の版 1.7。0277）:
//   - 年ごとの利息（interest）に、計算基準年の2年前の1月から計算基準月の前の月までの利息を beforeBase（任意の欄）で添える（amount は今までどおり
//     計算基準月から）。住まい以外の不動産の不動産所得の必要経費（前年・前々年の所得の住民税と、計算基準年の計算基準月より前の月の分）に使う。
//     今の残高から入れたローンは、残高の時点より前の利息を、年末残高と同じく借入の条件から1か月ずつ逆にたどった残高から出す
//   - 今の残高（balance・balanceAsOf）から入れたローンで、返済の期間（termMonths）がもう過ぎているのに残高があれば、計算基準月に残高
//     （ボーナス返済の分を含む）と1か月の利息を一括で返す（知らせ N_ASSUMED debt.termElapsed）。前は返済の行も残高の行も無く、残高が消えていた
//   - 最後の回の返済の月がボーナスの月でなく、ボーナス返済の分が残っていれば、最後の回に一緒に返す（前は返されずに消えていた）
//   - 団信の事由の月が借りた月（返済の表の始まりの月）なら、最初の返済の前に残高を減らす（前は返済の月だけを見て、借りた月に債務者が
//     亡くなると団信が効かず、遺族が全額を返していた）
import {
  inheritFlows,
  addMonths,
  boxValue,
  defineComponent,
  formatYm,
  monthIndex,
  monthOf,
  parseYm,
  yearOf,
  yen,
  type AccountInput,
  type ContingencyEventOutput,
  type CreditLifeOutput,
  type Ctx,
  type DebtInput,
  type DebtScheduleOutput,
  type Flow,
  type MonthIndex,
  type RateStep,
  type ResidenceInput,
  type VariableRules,
  type Yen,
} from "../../sdk/index.ts";

/** b の n 乗（整数。繰り返しの2乗） */
function powBig(b: bigint, n: number): bigint {
  let result = 1n;
  let x = b;
  let k = n;
  while (k > 0) {
    if (k % 2 === 1) result *= x;
    x *= x;
    k = Math.floor(k / 2);
  }
  return result;
}

/** 元利均等の1回の返済額。期の利率は num/den */
function annuity(ctx: Ctx, balance: Yen, num: bigint, den: bigint, n: number): Yen {
  if (balance <= 0 || n <= 0) return yen(0);
  if (num === 0n) return ctx.money.divInt(balance, n, "conv.loan.payment");
  const q = powBig(den + num, n);
  const d = powBig(den, n);
  return ctx.money.mulRatio(balance, num * q, den * (q - d), "conv.loan.payment");
}

interface Step {
  readonly from: MonthIndex;
  readonly type: RateStep["type"];
  readonly num: bigint;
  readonly den: bigint;
  readonly key: string;
  /** その段の金利（正規化した10進の文字。変動金利の上乗せを含む） */
  readonly rate: string;
}

const ROWS: Readonly<Record<DebtInput["kind"], string>> = {
  mortgage: "cf.expense.housing.loan",
  car: "cf.expense.debt.car",
  scholarship: "cf.expense.debt.scholarship",
  other: "cf.expense.debt.other",
};

/**
 * 住まいの住宅ローンの、住まいを売る月（改訂6）。そのローンの住まいを住み終わりの月に売り、売ったときにローンを返す（省略は返す）なら
 * 住み終わりの月。住まいは debt.housing.residence、無ければ借入の月に購入する持ち家、無ければ借入の月に住んでいる持ち家
 */
function homeSaleMonth(ctx: Ctx, d: DebtInput, start: MonthIndex): MonthIndex | null {
  if (d.kind !== "mortgage" || d.property !== undefined || d.inheritedFrom !== undefined) return null;
  const own = ctx.list<ResidenceInput>("residence").filter((r) => r.kind === "own");
  const span = (r: ResidenceInput) => ({ from: ctx.time.resolve(r.from), to: r.to === null ? null : ctx.time.resolve(r.to) });
  const r =
    own.find((x) => x.id === d.housing?.residence) ??
    own.find((x) => x.purchase !== undefined && ctx.time.resolve(x.purchase.at ?? x.from) === start) ??
    own.find((x) => {
      const p = span(x);
      return p.from <= start && (p.to === null || start <= p.to);
    });
  if (r === undefined || r.to === null || r.sale === undefined || r.sale.repayLoan === false) return null;
  return ctx.time.resolve(r.to);
}

export default defineComponent<{ object: string } | { loan: DebtInput }, DebtScheduleOutput>({
  id: "debt.schedule",
  title: "負債の返済",
  contract: "1.7",
  revision: 13,
  requires: { "debt.creditLifeEvents": ">=1 <2", "contingency.event": ">=1 <2" },
  params: [],
  reads: [
    "assumptions.loanRateShifts",
    "debt.kind",
    "debt.debtors",
    "debt.principal",
    "debt.start",
    "debt.balance",
    "debt.balanceAsOf",
    "debt.rateSchedule",
    "debt.repayment",
    "debt.prepayments",
    "debt.refinance",
    "debt.property",
    "debt.housing",
    "account.property",
    "residence.kind",
    "residence.from",
    "residence.to",
    "residence.purchase",
    "residence.sale",
  ],
  input: "debt.schedule.input",
  output: "debt.schedule.output",
  compute(input, ctx) {
    const d = "loan" in input ? input.loan : ctx.get<DebtInput>("debt", input.object);
    const { base, end } = ctx.time;
    const member = (d.debtors.find((x) => x.role === "primary") ?? d.debtors[0])?.member;
    const row = ROWS[d.kind];
    const prepayRow = d.kind === "mortgage" ? "cf.expense.housing.loan.prepayment" : row;
    const feeRow = d.kind === "mortgage" ? "cf.expense.housing.loan.fees" : row;
    const start = ctx.time.resolve(d.start);
    // 債務者（保証人を除く）が万一の想定で亡くなる月（改訂11。亡くなった年の住宅ローン控除の残高に使う）
    const deaths: { member: string; m: MonthIndex }[] = [];
    // 債務者が全員、借入の月より前に亡くなる（万一の想定）なら、ローンは組めないので借入の額を借入の月に現金で払う（改訂7。0170）
    if (!("loan" in input)) {
      const borrowers = d.debtors.filter((x) => x.role !== "guarantor");
      for (const x of borrowers) {
        const ev = ctx.call<ContingencyEventOutput>("contingency.event", { member: x.member }).event;
        if (ev !== null && ev.kind === "death") deaths.push({ member: x.member, m: parseYm(ev.month) });
      }
      const dead = borrowers.length > 0 && borrowers.every((x) => deaths.some((e) => e.member === x.member && e.m < start));
      const given = d.balance === undefined ? null : boxValue(d.balance);
      if (dead && (given === null || given === undefined)) {
        const cash: Flow[] = [];
        if (d.principal > 0 && start >= base && start <= end) {
          cash.push({ row: d.kind === "mortgage" ? "cf.expense.housing.purchase" : row, ym: formatYm(start), amount: d.principal, accrualYear: yearOf(start), ...(member !== undefined ? { member } : {}), object: d.id, formula: "debt.schedule.cashInstead" });
        }
        ctx.notice("N_ESTIMATED", ["debt.startsAfterDeath", d.id]);
        return { flows: inheritFlows(ctx, cash), yearEnd: [], firstPayment: formatYm(addMonths(start, 1)), payoff: null };
      }
    }
    // ストレステストの変動金利の上乗せ（月の昇順）
    const shifts = (ctx.setting<readonly { from: string; add: string }[]>("loanRateShifts") ?? []).map((x) => ({ m: parseYm(x.from), add: x.add })).sort((a, b) => a.m - b.m);
    const stepsOf = (s: readonly RateStep[], from: MonthIndex): Step[] => {
      const raw = s
        .map((x) => {
          const at = ctx.time.resolve(x.from);
          return { from: at < from ? from : at, type: x.type, rate: x.rate };
        })
        .sort((a, b) => a.from - b.from);
      if (shifts.length === 0) {
        return raw.map((x) => {
          const r = ctx.rate.of(x.rate);
          const f = ctx.rate.fraction(r);
          return { from: x.from, type: x.type, num: f.num, den: f.den, key: `${x.type}|${x.rate}`, rate: ctx.rate.toString(r) };
        });
      }
      // 段の始まりと上乗せの始まりで区切り、変動の段には、その月までの上乗せの合計を足す
      const cuts = [...new Set([...raw.map((x) => x.from as number), ...shifts.map((x) => (x.m < from ? from : x.m) as number)])].sort((a, b) => a - b);
      const out: Step[] = [];
      for (const c of cuts) {
        let b = raw[0];
        for (const x of raw) if (x.from <= c) b = x;
        if (b === undefined) continue;
        let r = ctx.rate.of(b.rate);
        if (b.type === "variable") for (const sh of shifts) if (sh.m <= c) r = ctx.rate.add(r, ctx.rate.of(sh.add));
        const f = ctx.rate.fraction(r);
        const key = `${b.type}|${ctx.rate.toString(r)}`;
        if (out.length > 0 && (out[out.length - 1] as Step).key === key) continue;
        out.push({ from: c as MonthIndex, type: b.type, num: f.num, den: f.den, key, rate: ctx.rate.toString(r) });
      }
      return out;
    };
    // 団信で残高が消える月と割合（世帯の負債だけ）
    const credit = "loan" in input ? [] : ctx.call<CreditLifeOutput>("debt.creditLifeEvents", { object: input.object }).events.map((e) => ({ m: parseYm(e.month), keep: ctx.rate.sub(ctx.rate.of("1"), ctx.rate.of(e.ratio)) }));
    let steps = stepsOf(d.rateSchedule, start);
    let method = d.repayment.method;
    let rules: VariableRules = d.repayment.variableRules ?? {};
    const bonusMonths = d.repayment.bonusMonths ?? [6, 12];
    const bonusShare = ctx.rate.of(d.repayment.bonusShare ?? "0");
    const stepAt = (m: MonthIndex): Step => {
      let s = steps[0] as Step;
      for (const x of steps) if (x.from <= m) s = x;
      return s;
    };

    // 始まりの残高と残りの回数
    let cur: MonthIndex;
    let total: Yen;
    let n: number;
    const given = d.balance === undefined ? null : boxValue(d.balance);
    if (given !== null && given !== undefined && d.balanceAsOf !== undefined) {
      cur = parseYm(d.balanceAsOf);
      total = given;
      n = d.repayment.termMonths - (cur - start);
    } else {
      cur = start;
      total = d.principal;
      n = d.repayment.termMonths;
    }
    // 返済の期間が過ぎているのに残高がある（改訂13）: 計算基準月に残高と1か月の利息を一括で返す
    const elapsed = n <= 0 && total > 0;
    if (elapsed) {
      ctx.notice("N_ASSUMED", ["debt.termElapsed", d.id]);
      n = 1;
      if (cur < addMonths(base, -1)) cur = addMonths(base, -1);
    }
    let bonus = elapsed ? yen(0) : ctx.money.mulRate(total, bonusShare, "conv.loan.payment");
    let main = yen(total - bonus);
    let unpaid = yen(0);
    // from から count か月のうちのボーナス月の数。続く12か月にはどの月も1回ずつあるので、12か月ごとにボーナス月（1〜12月の異なる月）の数を足し、
    // 残りの月だけを数える（月ごとにたどらない。数は同じ）
    const bonusPerYear = new Set(bonusMonths.filter((x) => Number.isInteger(x) && x >= 1 && x <= 12)).size;
    const bonusLeft = (from: MonthIndex, count: number) => {
      if (!(count > 0)) return 0;
      const full = Math.floor(count / 12);
      let c = full * bonusPerYear;
      for (let k = full * 12; k < count; k++) if (bonusMonths.includes(monthOf(addMonths(from, k)))) c++;
      return c;
    };
    let step = stepAt(addMonths(cur, 1));
    // 5年ルールの数え始め（変動の最初の返済の月。そこから60か月後＝61回目に見直す）。借入の時から変動なら最初の返済の月（借入の翌月）
    let variableFrom: MonthIndex = step.type === "variable" ? (step.from > start ? step.from : addMonths(start, 1)) : addMonths(cur, 1);
    let principalPart = yen(0);
    let payment = yen(0);
    let bonusPayment = yen(0);
    const reprice = (m: MonthIndex) => {
      if (method === "equalPayment") payment = annuity(ctx, main, step.num, step.den * 12n, n);
      else principalPart = n > 0 ? ctx.money.divInt(main, n, "conv.loan.payment") : main;
      bonusPayment = annuity(ctx, bonus, step.num, step.den * 2n, bonusLeft(m, n));
    };
    reprice(addMonths(cur, 1));

    const flows: Flow[] = [];
    const yearEnd: { year: number; balance: Yen; unpaidInterest: Yen }[] = [];
    // 今の残高から入れたローンの、残高の時点より前の年末残高（改訂11）: 残高と借入の条件から1か月ずつ逆にたどる。その月の返済の前の残高は、
    // 元利均等なら 返済の後の残高×((1＋月利)^k−1)÷((1＋月利)^k−(1＋月利))（k はその月の返済の前の残りの回数）、元金均等なら 返済の後の残高＋毎月の元金。
    // ボーナス返済の分は、ボーナスの月に半年の利率とボーナスの残りの回数で同じようにたどる。その間の繰上返済・借り換えは無いとみなす
    // 計算基準年の2年前の1月から計算基準月の前の月までの利息（改訂13。beforeBase）
    const calcStart = monthIndex(yearOf(base) - 2, 1);
    const interestBefore = new Map<number, Yen>();
    const addBefore = (m: MonthIndex, amount: Yen) => {
      if (amount > 0 && m >= calcStart && m < base) interestBefore.set(yearOf(m), yen((interestBefore.get(yearOf(m)) ?? 0) + amount));
    };
    if (cur > start && !elapsed) {
      let mainBack = main;
      let bonusBack = bonus;
      const back: { year: number; balance: Yen; unpaidInterest: Yen }[] = [];
      const undo = (b: Yen, num: bigint, den: bigint, k: number, equalPayment: boolean): Yen => {
        if (b <= 0 || k <= 1) return b;
        if (!equalPayment) return yen(b + principalPart);
        if (num === 0n) return ctx.money.mulRatio(b, k, k - 1, "conv.loan.payment");
        const q = powBig(den + num, k);
        return ctx.money.mulRatio(b, q - powBig(den, k), q - (den + num) * powBig(den, k - 1), "conv.loan.payment");
      };
      for (let m = cur; m > start; m = addMonths(m, -1)) {
        const s = stepAt(m);
        const k = n + (cur - m) + 1;
        mainBack = undo(mainBack, s.num, s.den * 12n, k, method === "equalPayment");
        // その月の利息（その月の返済の前の残高から。改訂13）
        addBefore(m, ctx.money.mulRatio(mainBack, s.num, s.den * 12n, "conv.loan.interest"));
        if (bonusMonths.includes(monthOf(m))) {
          bonusBack = undo(bonusBack, s.num, s.den * 2n, bonusLeft(m, k), true);
          addBefore(m, ctx.money.mulRatio(bonusBack, s.num, s.den * 2n, "conv.loan.interest"));
        }
        const prev = addMonths(m, -1);
        if (monthOf(prev) === 12) back.push({ year: yearOf(prev), balance: yen(mainBack + bonusBack), unpaidInterest: yen(0) });
      }
      yearEnd.push(...back.reverse());
    }
    // 債務者が亡くなる月の、その月の返済の後・団信で減らす前の残高（改訂11）
    const atDeath: { member: string; ym: string; balance: Yen }[] = [];
    // 借りた月（返済の表の始まりの月）までの団信の事由（改訂13）: 最初の返済の前に残高を減らす（前は返済の月だけを見て、借りた月に亡くなると
    // 団信が効かず、遺族が全額を返していた）
    for (const c of credit) {
      if (c.m < start || c.m > cur) continue;
      for (const e of deaths) if (e.m === c.m && !atDeath.some((x) => x.member === e.member)) atDeath.push({ member: e.member, ym: formatYm(e.m), balance: yen(main + bonus) });
      main = ctx.money.mulRate(main, c.keep, "conv.loan.payment");
      bonus = ctx.money.mulRate(bonus, c.keep, "conv.loan.payment");
      unpaid = ctx.money.mulRate(unpaid, c.keep, "conv.loan.payment");
      if (main > 0 || bonus > 0) reprice(addMonths(cur, 1));
    }
    // 返済の表の始まりの月が12月なら、その年の年末残高（12月に借りたローンは借入の額。12月の残高から入れたローンはその残高。改訂11。団信で減らした後）
    if (monthOf(cur) === 12 && cur <= end && total > 0) yearEnd.push({ year: yearOf(cur), balance: yen(main + bonus), unpaidInterest: yen(0) });
    let payoff: MonthIndex | null = null;
    // 年ごとの利息（計算基準月から。約束の版 1.2。住まい以外の不動産の不動産所得の必要経費に使う。0028）
    const interestByYear = new Map<number, Yen>();
    const addInterest = (m: MonthIndex, amount: Yen) => {
      if (amount > 0 && m >= base) interestByYear.set(yearOf(m), yen((interestByYear.get(yearOf(m)) ?? 0) + amount));
      else addBefore(m, amount);
    };
    // 年ごとの、返済のうち利息に充てた額と、その年の最後の返済に当てた金利（計算基準月から。約束の版 1.5）
    const paidByYear = new Map<number, { interest: Yen; rate: string }>();
    const addPaid = (m: MonthIndex, amount: Yen) => {
      if (m < base) return;
      const e = paidByYear.get(yearOf(m)) ?? { interest: yen(0), rate: step.rate };
      paidByYear.set(yearOf(m), { interest: yen(e.interest + amount), rate: e.rate });
    };
    const markRate = (m: MonthIndex) => {
      if (m < base) return;
      const e = paidByYear.get(yearOf(m));
      paidByYear.set(yearOf(m), { interest: e?.interest ?? yen(0), rate: step.rate });
    };
    const emit = (m: MonthIndex, r: string, amount: Yen, formula: string) => {
      if (amount <= 0 || m < base) return;
      flows.push({ row: r, ym: formatYm(m), amount, accrualYear: yearOf(m), ...(member === undefined ? {} : { member }), object: d.id, formula });
    };
    const prepayments = (d.prepayments ?? []).map((p) => ({ ...p, m: ctx.time.resolve(p.at) }));
    const refinances = (d.refinance ?? []).map((p) => ({ ...p, m: ctx.time.resolve(p.at) }));
    // 売ったときに返す月（住まい以外の不動産のローン。0081）
    const prop = d.property === undefined ? undefined : ctx.list<AccountInput>("account").find((a) => a.id === d.property)?.property;
    const propSale = prop?.sale;
    // 建てる・買う予定の月か、それより前に売る予定は売らない（asset.realEstate と同じ。改訂12）
    const saleBeforePlan = propSale !== undefined && prop?.planned !== undefined && ctx.time.resolve(propSale.at) <= ctx.time.resolve(prop.planned.at);
    const payoffAt: MonthIndex | null = propSale !== undefined && propSale.repayLoan !== false && !saleBeforePlan ? ctx.time.resolve(propSale.at) : homeSaleMonth(ctx, d, start);
    const refinanced: { ym: string; before: Yen; principal: Yen; termMonths: number }[] = [];
    // 繰上返済ごとの、その後の最後の返済の見込みの月（約束の版 1.4）
    const prepaid: { ym: string; lastPayment: string }[] = [];
    for (let m = addMonths(cur, 1); m <= end && n > 0; m = addMonths(m, 1)) {
      // 借り換え: その月から新しいローン
      const rf = refinances.find((x) => x.m === m);
      if (rf !== undefined) {
        const costs = yen(rf.costs ?? 0);
        const before = yen(main + bonus + unpaid);
        main = yen(before + (rf.costsFinanced === true ? costs : 0));
        refinanced.push({ ym: formatYm(m), before, principal: main, termMonths: rf.termMonths });
        if (rf.costsFinanced !== true) emit(m, feeRow, costs, "debt.schedule.refinanceCosts");
        bonus = yen(0);
        unpaid = yen(0);
        steps = stepsOf(rf.rateSchedule, m);
        method = rf.method ?? method;
        rules = rf.variableRules ?? {};
        n = rf.termMonths;
        step = stepAt(m);
        variableFrom = m;
        reprice(m);
      }
      // 金利の段階
      const s = stepAt(m);
      if (s !== step) {
        const keepPayment = s.type === "variable" && step.type === "variable" && rules.fiveYear === true;
        if (s.type === "variable" && step.type !== "variable") variableFrom = m;
        step = s;
        if (!keepPayment) reprice(m);
      }
      // 5年ルール: 変動の始まりから60回目ごとに返済額を見直す（125%ルールで上限）
      if (step.type === "variable" && rules.fiveYear === true && m > variableFrom && (m - variableFrom) % 60 === 0) {
        const before = payment;
        const beforeBonus = bonusPayment;
        reprice(m);
        if (rules.cap125 === true && method === "equalPayment") {
          const cap = ctx.money.mulRatio(before, 5, 4, "conv.loan.payment");
          if (payment > cap) payment = cap;
          const capB = ctx.money.mulRatio(beforeBonus, 5, 4, "conv.loan.payment");
          if (bonusPayment > capB) bonusPayment = capB;
        }
      }
      // 毎月の返済
      const interest = ctx.money.mulRatio(main, step.num, step.den * 12n, "conv.loan.interest");
      addInterest(m, interest);
      const due = yen(interest + unpaid);
      let pay: Yen;
      markRate(m);
      if (n === 1) {
        pay = yen(main + due);
        main = yen(0);
        unpaid = yen(0);
        addPaid(m, due);
      } else if (method === "equalPayment") {
        if (payment >= due) {
          const principal = payment - due < main ? yen(payment - due) : main;
          pay = yen(principal + due);
          main = yen(main - principal);
          unpaid = yen(0);
          addPaid(m, due);
        } else {
          pay = payment;
          unpaid = yen(due - payment);
          addPaid(m, payment);
        }
      } else {
        const principal = principalPart < main ? principalPart : main;
        pay = yen(principal + due);
        main = yen(main - principal);
        unpaid = yen(0);
        addPaid(m, due);
      }
      // ボーナス返済
      if (bonus > 0 && bonusMonths.includes(monthOf(m))) {
        const bi = ctx.money.mulRatio(bonus, step.num, step.den * 2n, "conv.loan.interest");
        addInterest(m, bi);
        addPaid(m, bi);
        const last = bonusLeft(m, n) <= 1;
        const principal = last ? bonus : bonusPayment - bi > 0 ? (bonusPayment - bi < bonus ? yen(bonusPayment - bi) : bonus) : yen(0);
        pay = yen(pay + principal + bi);
        bonus = yen(bonus - principal);
      }
      // 最後の回: 残っているボーナス返済の分も返す（最後の回がボーナスの月でないとき。改訂13）
      if (n === 1 && bonus > 0) {
        pay = yen(pay + bonus);
        bonus = yen(0);
      }
      emit(m, row, pay, method === "equalPayment" ? "debt.schedule.equalPayment" : "debt.schedule.equalPrincipal");
      n--;
      // 繰上返済（その月の返済の後）
      for (const p of prepayments) {
        if (p.m !== m || main <= 0) continue;
        // まず未払利息に充て、残りを元金に充てる（元金を全部返すなら未払利息も一緒に払う）
        const toUnpaid = p.amount < unpaid ? yen(p.amount) : unpaid;
        unpaid = yen(unpaid - toUnpaid);
        addPaid(m, toUnpaid);
        const rest = p.amount - toUnpaid;
        const amount = rest < main ? yen(rest) : main;
        main = yen(main - amount);
        emit(m, prepayRow, yen(toUnpaid + amount), `debt.schedule.prepayment.${p.mode}`);
        emit(m, feeRow, yen(p.fee ?? 0), "debt.schedule.prepaymentFee");
        if (main <= 0) {
          n = bonus > 0 ? n : 0;
          prepaid.push({ ym: formatYm(m), lastPayment: formatYm(addMonths(m, n)) });
          continue;
        }
        if (method === "equalPayment") {
          if (p.mode === "reducePayment") payment = annuity(ctx, main, step.num, step.den * 12n, n);
          else {
            // 返済額を変えずに済む最も少ない回数
            let lo = 1;
            let hi = n;
            while (lo < hi) {
              const mid = Math.floor((lo + hi) / 2);
              if (annuity(ctx, main, step.num, step.den * 12n, mid) <= payment) hi = mid;
              else lo = mid + 1;
            }
            n = lo;
          }
        } else if (p.mode === "reducePayment") principalPart = ctx.money.divInt(main, n, "conv.loan.payment");
        else {
          // 元金を変えずに返し終える回数（切り上げ）
          n = ctx.money.divInt(main, principalPart > 0 ? principalPart : 1, "conv.loan.term") as number;
        }
        if (bonus > 0) bonusPayment = annuity(ctx, bonus, step.num, step.den * 2n, bonusLeft(addMonths(m, 1), n));
        prepaid.push({ ym: formatYm(m), lastPayment: formatYm(addMonths(m, n)) });
      }
      for (const e of deaths) if (e.m === m) atDeath.push({ member: e.member, ym: formatYm(m), balance: yen(main + bonus) });
      // 団信: その月の返済の後に、残高をその割合だけ減らし、残りの回数で返済額を計算し直す
      for (const c of credit) {
        if (c.m !== m) continue;
        main = ctx.money.mulRate(main, c.keep, "conv.loan.payment");
        bonus = ctx.money.mulRate(bonus, c.keep, "conv.loan.payment");
        unpaid = ctx.money.mulRate(unpaid, c.keep, "conv.loan.payment");
        if (main > 0 || bonus > 0) reprice(addMonths(m, 1));
      }
      // 売ったときに返す: 売る月の返済の後に、残りを一括で返す
      if (payoffAt !== null && m === payoffAt && main + bonus + unpaid > 0) {
        emit(m, prepayRow, yen(main + bonus + unpaid), "debt.schedule.salePayoff");
        addPaid(m, unpaid);
        main = yen(0);
        bonus = yen(0);
        unpaid = yen(0);
      }
      const done = main <= 0 && bonus <= 0 && unpaid <= 0;
      if (monthOf(m) === 12 || done) {
        const y = yearOf(m);
        const last = yearEnd[yearEnd.length - 1];
        const entry = { year: y, balance: yen(main + bonus), unpaidInterest: unpaid };
        if (last !== undefined && last.year === y) yearEnd[yearEnd.length - 1] = entry;
        else yearEnd.push(entry);
      }
      if (done) {
        payoff = m;
        break;
      }
    }
    const interestYears = [...new Set([...interestByYear.keys(), ...interestBefore.keys()])].sort((a, b) => a - b);
    const interest = interestYears.map((year) => {
      const before = interestBefore.get(year) ?? yen(0);
      return { year, amount: interestByYear.get(year) ?? yen(0), ...(before > 0 ? { beforeBase: before } : {}) };
    });
    const byYear = [...paidByYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, e]) => ({ year, interestPaid: e.interest, rate: e.rate }));
    return { flows: inheritFlows(ctx, flows), yearEnd, firstPayment: formatYm(addMonths(start, 1)), payoff: payoff === null ? null : formatYm(payoff), ...(interest.length > 0 ? { interest } : {}), ...(refinanced.length > 0 ? { refinances: refinanced } : {}), ...(prepaid.length > 0 ? { prepayments: prepaid } : {}), ...(byYear.length > 0 ? { byYear } : {}), ...(atDeath.length > 0 ? { atDeath } : {}) };
  },
});
