// iDeCo・企業型DC の受け取りの始まりの月と方法（構成員ごと）。運用利回りに依らないので、受け取りの残高を計算する account.ideco と分けた
// （利回りを変えても、受け取りの無い年の税の部品は account.ideco を読まない。0006 の追記: 判定だけを返す小さな部品）。
// - 受け取りを始められる月: 60歳の時点の通算加入者等期間（enrolledSince から60歳の前の月まで。省略は最初の掛金の月）で決まる年齢
//   （10年以上なら60歳、1か月以上なら65歳）。60歳以後に加入したときは加入から5年後。withdrawalLockedUntil があればその翌月より前には受け取らない
// - 始まり: payout.start（受け取りを始められる月より前ならその月）。75歳までに始める。payout・start が空なら、計算の前に退職の年
//   （60〜65歳に収める）の一時金を入れる（0026。engine/investment.ts）
// - 改訂2（0164）: 併用（mixed）の一時金の割合（lumpShare）の省略を半分にする（画面の空欄と同じ。0050）。前は0（全額を年金）だった
// - 約束 1.1・改訂3（0003 の追記 2026-11-15）: 計算基準月より前に掛金を払っていたとみなす期間（serviceBeforeBase）を返す。一時金の退職所得の
//   勤続年数（所得税法施行令69条1項2号。掛金を納付した加入者期間）に使う（retirement.receipts）。入れた積立（掛金）の期間を正とし、最初の積立より前は
//   加入の始まり（enrolledSince）から払っていたとみなす。計算基準月より前の積立が無ければ、加入の始まり〜計算基準月の前の月。
//   加入の始まりも計算基準月より前の積立も無いときは serviceKnown を false にする（期間は計算基準月から数える）
// - 改訂4（0277）: 受け取りの始まり（入れた始まり・退職の年の既定・受け取りを始められる月）が計算基準月より前なら、残高はまだ受け取っていない
//   分とみなす。一時金は計算基準月に受け取る。年金・併用は、計算基準月より前の回（併用の一時金を含む）を受け取り済みとし、残りの回を
//   年金（start は計算基準月以後の最初の回の月、annuityYears は残りの回数）で受け取る。知らせ N_ASSUMED（ideco.payoutStartBeforeBase）。
//   前は受け取りの月が計算基準月より前の年を飛ばしたので、一時金は受け取らずに残高が残り、年金は計算基準月から全部の回数を数え直していた
// - 改訂5: 加入の始まり（enrolledSince）も計算基準月より前の積立も無く、残高がある器は、加入の始まりを推定する（SDK の estimatedEnrollmentStart:
//   20歳に達した月と働き始めの遅い方。制度の始まり〔iDeCo 2002年1月・企業型DC 2001年10月〕より前にしない）。受け取りを始められる月と
//   serviceBeforeBase に使い、serviceKnown は true。知らせ N_ASSUMED（ideco.enrolledSinceEstimated）。前は計算基準月から加入とみなしたので、
//   残高だけを入れた世帯で受け取りが遅れ（60歳の時点の通算加入者等期間が短い）、一時金の勤続年数が数年になって退職所得の税が大きく出た。
//   残高が無い器（これから始める）は今までどおり（計算基準月か最初の積立から。serviceKnown は false）
import {
  DC_SCHEME_START,
  ENROLLMENT_ESTIMATE_READS,
  addMonths,
  boxValue,
  bracketFor,
  defineComponent,
  estimatedEnrollmentStart,
  formatYm,
  parseYm,
  yen,
  type AccountInput,
  type MonthIndex,
} from "../../sdk/index.ts";

const P = { earliest: "ideco.payout.earliestAge", byMonths: "ideco.payout.startAgeByMonths", latest: "ideco.payout.latestAge" };
/** 60歳以後に加入したときに受け取りを始められるまでの月数（加入から5年） */
const LATE_ENTRY_MONTHS = 60;

export interface IdecoPayoutPlan {
  readonly object: string;
  readonly kind: "ideco" | "corporateDc";
  readonly start: string;
  readonly method: "lumpSum" | "annuity" | "mixed";
  /** 年金で受け取る回数（年1回。一時金だけなら0） */
  readonly annuityYears: number;
  readonly lumpShare: string | null;
  /** 60歳の前の月までの通算加入者等期間の月数 */
  readonly enrolledMonths: number;
  /** 計算基準月より前に掛金を払っていたとみなす期間（年月の範囲。両端を含む。月の昇順で重ならない） */
  readonly serviceBeforeBase: readonly { readonly from: string; readonly to: string }[];
  /** 加入の始まりか、計算基準月より前の積立が入っているか（加入の始まりを推定した器も true。改訂5） */
  readonly serviceKnown: boolean;
}

/** 月の範囲（両端を含む）を並べ、重なり・隣り合いをつなぐ */
function mergeRanges(xs: readonly (readonly [MonthIndex, MonthIndex])[]): [MonthIndex, MonthIndex][] {
  const out: [MonthIndex, MonthIndex][] = [];
  for (const [a, b] of [...xs].filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last !== undefined && a <= last[1] + 1) {
      if (b > last[1]) last[1] = b;
    } else out.push([a, b]);
  }
  return out;
}

export default defineComponent<{ member: string }, { accounts: IdecoPayoutPlan[] }>({
  id: "account.idecoPayout",
  title: "iDeCo・企業型DCの受け取りの始まり",
  contract: "1.1",
  revision: 5,
  requires: { "account.dcList": ">=1 <2" },
  params: Object.values(P),
  reads: ["account.kind", "account.owner", "account.contributions", "account.enrolledSince", "account.withdrawalLockedUntil", "account.payout", "account.marketValue", ...ENROLLMENT_ESTIMATE_READS],
  memberScope: ["account", "employment"],
  input: "member.input",
  output: "account.idecoPayout.output",
  compute(input, ctx) {
    const member = input.member;
    const { base } = ctx.time;
    const ids = ctx.call<{ ids: string[] }>("account.dcList", { member }).ids;
    if (ids.length === 0) return { accounts: [] };
    const at = ctx.at(base);
    const age60 = ctx.time.ageSwitch(member, { years: at.paramCount(P.earliest) ?? 60 }, "reachMonth");
    const latest = ctx.time.ageSwitch(member, { years: at.paramCount(P.latest) ?? 75 }, "reachMonth");
    const out: IdecoPayoutPlan[] = [];
    for (const id of ids) {
      const a = ctx.get<AccountInput>("account", id);
      let since: MonthIndex = a.enrolledSince !== undefined ? parseYm(a.enrolledSince) : base;
      if (a.enrolledSince === undefined) for (const c of a.contributions) if (ctx.time.resolve(c.from) < since) since = ctx.time.resolve(c.from);
      // 加入の始まりも計算基準月より前の積立も無く、残高がある器: 加入の始まりを推定する（改訂5）
      let estimated = false;
      if (a.enrolledSince === undefined && since >= base && (boxValue(a.marketValue) ?? 0) > 0) {
        const guess = estimatedEnrollmentStart(ctx, member, base, a.kind === "corporateDc" ? DC_SCHEME_START.corporateDc : DC_SCHEME_START.ideco);
        if (guess !== null) {
          since = guess;
          estimated = true;
          ctx.notice("N_ASSUMED", ["ideco.enrolledSinceEstimated", a.id]);
        }
      }
      let earliest: MonthIndex;
      let enrolledMonths: number;
      if (since >= age60) {
        enrolledMonths = 0;
        earliest = addMonths(since, LATE_ENTRY_MONTHS);
      } else {
        enrolledMonths = age60 - since;
        const startAge = bracketFor(ctx.at(age60).paramBrackets(P.byMonths) ?? [], yen(enrolledMonths)).amount ?? yen(65);
        earliest = ctx.time.ageSwitch(member, { years: startAge }, "reachMonth");
      }
      // 計算基準月より前に掛金を払っていたとみなす期間（入れた積立の期間を正とし、最初の積立より前は加入の始まりから）
      const past = a.contributions.filter((c) => c.monthly > 0 && ctx.time.resolve(c.from) < base);
      const ranges: (readonly [MonthIndex, MonthIndex])[] = [];
      if (past.length === 0) ranges.push([since, addMonths(base, -1)]);
      else {
        let firstFrom = base;
        for (const c of past) {
          const f = ctx.time.resolve(c.from);
          if (f < firstFrom) firstFrom = f;
          const t = c.to === null ? base : ctx.time.resolve(c.to);
          ranges.push([f, t < base ? t : addMonths(base, -1)]);
        }
        if (since < firstFrom) ranges.push([since, addMonths(firstFrom, -1)]);
      }
      const serviceBeforeBase = mergeRanges(ranges).map(([f, t]) => ({ from: formatYm(f), to: formatYm(t) }));
      if (a.withdrawalLockedUntil !== undefined && a.withdrawalLockedUntil !== null) {
        const lock = addMonths(ctx.time.resolve(a.withdrawalLockedUntil), 1);
        if (lock > earliest) earliest = lock;
      }
      // 始まりが空のときは、エンジンが計算の前に退職の年（60〜65歳）を入れる（0026。engine/investment.ts）
      const wanted = a.payout?.start === undefined ? latest : ctx.time.resolve(a.payout.start);
      let start = wanted < earliest ? earliest : wanted;
      if (start > latest) start = latest;
      const method = a.payout?.method ?? "lumpSum";
      let planMethod = method;
      let annuityYears = method === "lumpSum" ? 0 : (a.payout?.annuityYears ?? 10);
      // 始まりが計算基準月より前（改訂4。0277）: 残高はまだ受け取っていない分とみなす。一時金は計算基準月に受け取り、年金（併用の一時金は
      // 受け取り済み）は、計算基準月より前の回を受け取り済みとして、残りの回を同じ月に受け取る（残りが無ければ計算基準月に1回で）
      if (start < base) {
        if (method === "lumpSum") start = base;
        else {
          let done = 0;
          while (done < annuityYears && addMonths(start, 12 * done) < base) done++;
          planMethod = "annuity";
          if (done >= annuityYears) {
            start = base;
            annuityYears = 1;
          } else {
            start = addMonths(start, 12 * done);
            annuityYears -= done;
          }
        }
        ctx.notice("N_ASSUMED", ["ideco.payoutStartBeforeBase", a.id]);
      }
      out.push({
        object: a.id,
        kind: a.kind as "ideco" | "corporateDc",
        start: formatYm(start),
        method: planMethod,
        annuityYears,
        // 併用の一時金の割合の省略は半分（画面の空欄と同じ。0050・改訂2）
        lumpShare: planMethod === "mixed" ? (a.payout?.lumpShare ?? "0.5") : null,
        enrolledMonths,
        serviceBeforeBase,
        serviceKnown: a.enrolledSince !== undefined || past.length > 0 || estimated,
      });
    }
    return { accounts: out };
  },
});
