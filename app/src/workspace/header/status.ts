// 上の帯に出す札と通知を決める（画面の部品から切り離した決まり。テストで確かめる）。
// 通知はお知らせの一覧（ベル。0087）の「世帯」「事務所」の種類に入る。
// ふだんは何も出さない。出すのは:
//   札（急ぎ）: 保存に失敗した・閲覧だけで保存しない・ほかの人が開いていて自動保存を止めている・この世帯をAIと共有中
//   通知（行動を求める）: 本体が返す保存先と同期の通知（復元キーの保管・復元キーで加わった人／PC・参加の申請・衝突の写し など）と、ほかの人が開いていること
// 一覧の入れ物（お知らせの一覧。0087）に入れるときの種類（世帯・事務所）・急ぎ具合・見出しも、ここで決める（文と開く画面は前のまま）
import type { StorageNotice } from "../../engine/host.ts";
import type { ShareState } from "../ai/model.ts";
import type { NoticeUrgency } from "../notices/center.ts";
import type { SaveState } from "../store/autosave.ts";
import { storageNoticeText } from "../store/storage.ts";

export interface BarInputs {
  /** 世帯を開いている */
  opened: boolean;
  /** 開いているのが保存した世帯 */
  stored: boolean;
  save: SaveState;
  /** ほかの人が開いているので、自動保存を止めている */
  paused: boolean;
  /** この世帯をAIと共有中 */
  aiSharing: boolean;
  /** 本体が返す保存先と同期の通知 */
  storage: readonly StorageNotice[];
  /** いま開いている画面（その画面で扱う通知は出さない） */
  showing: { recovery: boolean; office: boolean; storage: boolean };
  /** 開いている人の文（ほかの人が開いていないときは null） */
  presence: string | null;
  /** 保存の失敗の文（失敗の符号 → 文） */
  message: (code: string) => string;
  /** 開いている世帯の開いたときの知らせ（0035 の8） */
  household?: readonly { id: string; kind: string; count?: number; plans?: number; estimates?: number }[];
}

export type AlertKind = "saveError" | "readOnly" | "paused" | "aiSharing";
/** 通知を押したときに開く画面 */
export type NoticeTarget = "recovery" | "restore" | "storage" | "office" | "households" | "presence" | "family" | "work" | "living" | "input" | "plans";

export interface AlertSpec {
  kind: AlertKind;
  text: string;
  /** 帯が狭いときの短い文 */
  short: string;
  title: string;
  tone: "err" | "warn" | "ai";
}

export interface NoticeSpec {
  /** 一覧の中で重ならない名前 */
  id: string;
  target: NoticeTarget;
  text: string;
  action: string;
  /** お知らせの一覧の種類（世帯の知らせは世帯、保存先・復元キー・事務所の共有・編集中は事務所） */
  category: "household" | "office";
  /** 急ぎ具合（本体の通知の level: alert＝重大・warn＝ふつう・info＝参考。ほかはふつう） */
  urgency: NoticeUrgency;
  /** 何があったか（一覧の見出し。文は text のまま） */
  title: string;
  /** 行動が要るか（印「要対応」。種類ごとに NOTICE_TODO で決める。0245） */
  todo: boolean;
}

/** 閲覧だけで開いているので保存しない失敗の符号（上の帯の状態の印と、開いている世帯の状態の印で同じ） */
const READ_ONLY_CODES: ReadonlySet<string> = new Set(["E_STORE_READ_ONLY", "E_OFFICE_VIEW_ONLY", "E_STORE_OFFICE_DATA_TOO_NEW"]);

export function barAlerts(i: BarInputs): AlertSpec[] {
  const out: AlertSpec[] = [];
  if (i.opened && i.stored) {
    if (i.paused) out.push({ kind: "paused", text: "自動保存を止めています", short: "保存停止中", title: "ほかの人がこの世帯を開いているため、「編集を始める」を押すまでこの画面の変更は保存しません", tone: "warn" });
    else if (i.save.kind === "error" && READ_ONLY_CODES.has(i.save.code)) out.push({ kind: "readOnly", text: "閲覧だけ（保存しません）", short: "閲覧だけ", title: i.message(i.save.code), tone: "warn" });
    else if (i.save.kind === "error") out.push({ kind: "saveError", text: "保存できませんでした", short: "保存の失敗", title: i.message(i.save.code), tone: "err" });
  }
  if (i.opened && i.aiSharing) out.push({ kind: "aiSharing", text: "AIと共有中", short: "AI共有", title: "この世帯をAIと共有しています（縮約版・期限つき）。押すと、同意と共有の画面を開きます", tone: "ai" });
  return out;
}

/**
 * 知らせの種類ごとの「要対応」（0245。利用者の判断で、推し量らず種類ごとに決める）。
 * 要対応にするのは、FP が何かしないと困ることが残る・データを失いうる物だけ。済んだことの知らせ（「〜にしました」「〜をまとめました」）と
 * 知らせるだけの物は付けない。ここに無い種類（新しく足した種類）は要対応にしない
 */
export const NOTICE_TODO: { storage: Readonly<Record<string, boolean>>; household: Readonly<Record<string, boolean>>; presence: boolean } = {
  /** 本体の保存先・復元キー・事務所の共有の通知 */
  storage: {
    // 鍵が無いと世帯を開けない
    needsRecovery: true,
    // PC が壊れたときに世帯を戻せない
    recoveryNotKept: true,
    // 共有フォルダ・同期フォルダに保存できない
    unavailable: true,
    closed: true,
    removed: true,
    // 心当たりの無い人・PC なら、すぐ外す必要がある
    recoveryJoin: true,
    // ほかの人が開けない・このPCが壊れると失う
    localHouseholds: true,
    // どちらを残すか決めないと、変更が分かれたまま
    syncCopies: true,
    // 承認を待つだけ（相手の操作）
    pending: false,
    // 同僚の参加の申請は今すぐでなくてよい（1人で使う同期フォルダに置かれた申請は「重大」で出る）
    joinRequest: false,
  },
  /** 世帯を開いたときの知らせ（0035 の8） */
  household: {
    // 古い形式のプランの変更が計算に入っていない
    unresolvedDiffs: true,
    // 仕送りが前の内訳に残ったまま（ほかの入力項目に足すと重ねて数える）
    livingAllowance: true,
    // 済んだことの知らせ（値は直してある・結果が変わることを知らせるだけ）
    outsideFamily: false,
    smrBlank: false,
    neutralEstimates: false,
    cryptoAccounts: false,
    cryptoSeparateTax: false,
    planEndYearShared: false,
    livingUnknown: false,
    unknownEstimated: false,
    carLoanEstimated: false,
    petTemplate: false,
    compatibilityDropped: false,
  },
  /** ほかの人がこの世帯を開いている（知らせるだけ） */
  presence: false,
};

const ACTION: Record<NoticeTarget, string> = { recovery: "復元キー", restore: "復元キー", storage: "保存先", office: "事務所の共有", households: "世帯の一覧", presence: "編集を始める", family: "介護・親の項目", work: "働き方と収入", living: "基本生活費", input: "入力", plans: "プランの一覧" };

/** 開いたときの知らせの文（0035 の8） */
export function householdNoticeText(n: { kind: string; count?: number; plans?: number; amount?: number; estimates?: number; names?: string[]; years?: number[]; endYear?: number }): { text: string; target: NoticeTarget; title: string } | null {
  if (n.kind === "outsideFamily")
    return { target: "family", title: "親・祖父母を世帯の外の家族にしました", text: "親・祖父母を世帯の外の家族（家計が別）にしました。年金などは世帯の収入に入らないので、結果が前と変わります。家計を1つにする期間は介護・親の項目で入れられます" };
  // 給与からの推定のままの標準報酬月額を空欄にした（0.38 の変換の段。0047 の追記 2026-10-29 の2）
  if (n.kind === "smrBlank") {
    const where = [(n.count ?? 0) > 0 ? `働き方の期間 ${n.count}件` : "", (n.plans ?? 0) > 0 ? `プランの変更 ${n.plans}件` : ""].filter((x) => x !== "").join("と");
    return { target: "work", title: "推定の標準報酬月額を空欄にしました", text: `給与から推定して書いていた標準報酬月額（${where}）を空欄にしました。空欄のときは、給与から毎年9月に決め直して計算するので、昇給が保険料と厚生年金の額に入ります（結果が前と変わることがあります）。入れた額はそのままです` };
  }
  // 人の属性（性別・学歴）で推定の数字を分けない（0.58 の変換の段。0118）
  if (n.kind === "neutralEstimates") {
    const fixed = [(n.count ?? 0) > 0 ? `${n.count}か所` : "", (n.plans ?? 0) > 0 ? `プランの変更 ${n.plans}件` : ""].filter((x) => x !== "").join("と");
    const parts = [
      "年収・賞与・パートの時給・退職一時金の目安と統計の年齢カーブを、性別・学歴で分けない全体の統計で出すようにしました。",
      fixed !== "" ? `性別・学歴で分けた年齢カーブと退職金の学歴（${fixed}）は、全体の表に直しました。` : "",
      (n.estimates ?? 0) > 0 ? `推定のままの年収・賞与・退職一時金（${n.estimates}件）は、次に入力を直したときに新しい目安で入れ直します。` : "",
      "結果が前と変わることがあります。入れた額はそのままです",
    ];
    return { target: "work", title: "推定を性別・学歴で分けないようにしました", text: parts.join("") };
  }
  // 暗号資産をその他の資産から金融資産の器へ移した（0.60 の変換の段。0122）
  if (n.kind === "cryptoAccounts") {
    const where = [(n.count ?? 0) > 0 ? `${n.count}件` : "", (n.plans ?? 0) > 0 ? `プランの変更 ${n.plans}件` : ""].filter((x) => x !== "").join("と");
    return {
      target: "input",
      title: "暗号資産を金融資産の口座にしました",
      text: `その他の資産の中身で「暗号資産」を選んでいた物（${where}）を、貯蓄・運用の金融資産の「暗号資産」にしました。金融資産の合計に入り、相場の下落にも当てられるので、結果が前と変わることがあります。評価額の増減率は利回りの欄に移しました`,
    };
  }
  // 暗号資産を2028年から取り崩すようにした（申告分離課税。変換の段。0124）
  if (n.kind === "cryptoSeparateTax") {
    const orders = (n.plans ?? 0) > 0 ? `取り崩す順番を決めていたプラン・今の世帯（${n.plans}か所）には、課税口座の次に暗号資産を足しました。` : "";
    return {
      target: "input",
      title: "暗号資産を2028年から取り崩すようにしました",
      text: `令和8年度税制改正で暗号資産の利益が2028年1月から申告分離課税（約20%）になる見込みなので、暗号資産（${n.count ?? 0}件）を、2028年からは課税口座の次に取り崩し、利益に税をかけるようにしました。${orders}資金の不足の出方・金融資産の残高が前と変わることがあります。取得価額を入れていない暗号資産は、今の評価額で買ったとみなします（貯蓄・運用の暗号資産の「詳細」で入れられます）`,
    };
  }
  // プランで変えていた表の最後の年を外した（読むときの直し。表の最後の年はどのプランにも共通。0043 の追記 2026-11-05）
  if (n.kind === "planEndYearShared") {
    const names = (n.names ?? []).map((x) => `「${x}」`).join("");
    const was = [...new Set(n.years ?? [])].map((y) => `${y}年`).join("・");
    const which = names !== "" ? `プラン${names}` : `プラン ${n.plans ?? 0}件`;
    const now = n.endYear !== undefined ? `（${n.endYear}年）` : "";
    return {
      target: "input",
      title: "表の最後の年をどのプランにも共通にしました",
      text: `表の最後の年は、どのプランにも共通の値（前提条件の「表を何歳まで見るか」）にしました。${which}で変えていた表の最後の年${was !== "" ? `（${was}）` : ""}は外し、現状と同じ年${now}で終わるようにしました。そのプランの結果が前と変わることがあります`,
    };
  }
  // 基本生活費の「わからない」を推定にした（0.43 の変換の段。0100）
  if (n.kind === "livingUnknown") {
    const where = [(n.count ?? 0) > 0 ? `${n.count}か所` : "", (n.plans ?? 0) > 0 ? `プランの変更 ${n.plans}件` : ""].filter((x) => x !== "").join("と");
    return {
      target: "living",
      title: "基本生活費の「わからない」を推定にしました",
      text: `基本生活費の入力項目では「わからない」を使わなくなったので、「わからない」にしていた値（${where}）を推定にしました。代わりに使っていた額のまま推定の印を付けたので、結果は変わりません（統計の平均を代わりにしていた所は、今の統計の平均で計算します）`,
    };
  }
  // 「わからない」を「書類で確かめる」にし、書類で確かめる欄だけに残した（0.44 の変換の段。0041 の追記 2026-10-31）
  if (n.kind === "unknownEstimated") {
    const where = [(n.count ?? 0) > 0 ? `${n.count}か所` : "", (n.plans ?? 0) > 0 ? `プランの変更 ${n.plans}件` : ""].filter((x) => x !== "").join("と");
    return {
      target: "input",
      title: "「わからない」にしていた値を推定にしました",
      text: `「わからない」は書類待ちになり、書類で確認する欄（住民税・退職金と企業年金の見込み額・年金の加入月数・今の住宅ローン・手術の額・今の自動車ローン）だけに残しました。ほかの欄で「わからない」にしていた値（${where}）は推定にしました。代わりに使っていた額のまま推定の印を付けたので、結果は変わりません（統計の平均を代わりにしていた所は、今の統計の平均で計算します）`,
    };
  }
  // これから買う車のローンの「書類で確かめる」を推定にした（読むときの直し。0041 の追記 2026-11-01）
  if (n.kind === "carLoanEstimated") {
    const where = [(n.count ?? 0) > 0 ? `${n.count}か所` : "", (n.plans ?? 0) > 0 ? `プランの変更 ${n.plans}件` : ""].filter((x) => x !== "").join("と");
    return { target: "input", title: "これから買う車のローンの「書類待ち」を推定にしました", text: `返済予定表で確認するのは今返している自動車ローンだけにしたので、これから買う車のローンの条件（${where}）を推定にしました。値はそのままで、結果は変わりません` };
  }
  // 基本生活費の内訳から仕送りをなくした（読むときの知らせ。値は変えない。0106）
  if (n.kind === "livingAllowance") {
    const amount = n.amount !== undefined && n.amount > 0 ? `（月${(Math.round(n.amount / 1000) / 10).toLocaleString("ja-JP")}万円）` : "";
    return {
      target: "living",
      title: "基本生活費の内訳の「仕送り」を移してください",
      text: `基本生活費の内訳から「仕送り」をなくしました。前に入れていた仕送り${amount}は「仕送り（前の内訳）」として、そのまま計算に使っています（結果は変わりません）。子の在学中の仕送りは子ども・教育、親への仕送りは介護・親の入力項目に移し、内訳の欄を空にしてください`,
    };
  }
  // 「＋ 項目を追加」のペットをやめた（読むときの知らせ。行は変えない。0106 の追記）
  if (n.kind === "petTemplate")
    return {
      target: "living",
      title: "ペットの費用の入れ先をまとめました",
      text: `「＋ 項目を追加」のペット（えさ・医療・保険）をやめ、えさ・用品・ペット保険は毎月の生活費の「趣味・娯楽」、動物病院の費用は基本生活費の「年1回・数年に1回の支出」の「ペットの病気・けが」で入れるようにしました。前に足したペットの行${(n.count ?? 0) > 1 ? `（${n.count}件）` : ""}は、額を変えずにそのまま計算に使っています（結果は変わりません）。趣味・娯楽の目安にもえさ・用品が入っているので、重ねて数えていないか確認してください`,
    };
  // 互換モード（移行元の数え方）の元の取り込みの記録が世帯に無いので、ファイナンシアの数え方に戻した（読むときの直し。0113 の8）
  if (n.kind === "compatibilityDropped")
    return {
      target: "plans",
      title: "移行元の数え方をやめました",
      text: "移行元の数え方に寄せた照合用の計算（互換モード）の元になった取り込みの記録が、この世帯にありませんでした。照合用の計算をやめ、ファイナンシアの数え方で計算しています（結果が前と変わることがあります）。比較し直すときは、取り込みの記録の照合から開いてください",
    };
  if (n.kind === "unresolvedDiffs") return { target: "plans", title: "読み替えられなかったプランの変更があります", text: `古い形式のプランの変更のうち ${n.count ?? 0}件を読み替えられませんでした。プランの一覧の「要確認」で確認してください` };
  return null;
}

/** 本体の通知を押したときに開く画面（1人で複数の PC の同期フォルダの通知は保存先、事務所での共有の通知は事務所の共有） */
export function noticeTarget(n: StorageNotice): NoticeTarget {
  if (n.kind === "needsRecovery") return "restore";
  if (n.kind === "recoveryNotKept") return "recovery";
  if (n.kind === "syncCopies" || n.kind === "sampleRenames") return "households";
  if (n.kind === "localHouseholds" || n.scope !== "office") return "storage";
  return "office";
}

/** 本体の通知の見出し（何があったか） */
export function storageNoticeTitle(n: StorageNotice): string {
  const personal = n.scope === "personal";
  switch (n.kind) {
    case "needsRecovery":
      return "事務所の鍵が見つかりません";
    case "recoveryNotKept":
      return "復元キーをまだ保管していません";
    case "unavailable":
      return personal ? "同期フォルダを使えません" : "共有フォルダを使えません";
    case "closed":
      return personal ? "同期フォルダを使えなくなりました" : "事務所の共有が終わりました";
    case "removed":
      return personal ? "このPCが同期フォルダから外されました" : "事務所の共有から外されました";
    case "pending":
      return "共有に加わる承認を待っています";
    case "recoveryJoin":
      return personal ? "復元キーで PC が加わりました" : "復元キーで加わった人がいます";
    case "joinRequest":
      return "共有に加わる申請があります";
    case "localHouseholds":
      return "まだ移していない世帯があります";
    case "syncCopies":
      return "衝突の写しがある世帯があります";
    case "sampleRenames":
      return "同じ名前の見本の名前を直しました";
    default:
      return "保存先の通知";
  }
}

const LEVEL: Record<StorageNotice["level"], NoticeUrgency> = { alert: "critical", warn: "normal", info: "info" };

export function barNotices(i: BarInputs): NoticeSpec[] {
  const out: NoticeSpec[] = [];
  i.storage.forEach((n, k) => {
    const target = noticeTarget(n);
    // その通知を扱う画面を開いている間は出さない
    if ((target === "recovery" || target === "restore") && i.showing.recovery) return;
    if (target === "office" && i.showing.office) return;
    if (target === "storage" && i.showing.storage) return;
    out.push({ id: `${n.kind}:${k}`, target, text: storageNoticeText(n), action: ACTION[target], category: "office", urgency: LEVEL[n.level] ?? "normal", title: storageNoticeTitle(n), todo: NOTICE_TODO.storage[n.kind] === true });
  });
  if (i.opened && i.stored && i.presence !== null) out.push({ id: "presence", target: "presence", text: i.presence, action: ACTION.presence, category: "office", urgency: "normal", title: "ほかの人がこの世帯を開いています", todo: NOTICE_TODO.presence });
  for (const n of i.opened ? (i.household ?? []) : []) {
    const t = householdNoticeText(n);
    if (t !== null) out.push({ id: `household:${n.id}`, target: t.target, text: t.text, action: ACTION[t.target], category: "household", urgency: "normal", title: t.title, todo: NOTICE_TODO.household[n.kind] === true });
  }
  return out;
}

/**
 * まだ世帯として保存していない新しい世帯を開いている（保存した世帯でも見本でもない）。
 * 世帯の選択のメニューの「いま開いている「新しい世帯」は保存していません。」と「この世帯を保存して使う」を出す条件と、
 * 入力のパネルの「保存」の後の知らせ（まだ世帯を保存していない）で同じ条件
 */
export function unsavedNewHousehold(i: { opened: boolean; stored: boolean; sample: boolean }): boolean {
  return i.opened && !i.stored && !i.sample;
}

/**
 * 開いている世帯の状態（header/HouseholdNow.tsx）の印の色合い。色だけに頼らず、印には必ず短い文字を添える。
 * 色はアプリのほかの印と同じ決め事: ok＝済み（--good）・info＝基調の色（AIとの共有の画面の「同意あり」と同じ）・
 * warn＝注意（上の帯の状態の印「閲覧だけ」「AIと共有中」と同じ）・err＝失敗（上の帯の状態の印「保存の失敗」と同じ塗り）・
 * stop＝断られた（AIとの共有の画面の「同意しない」「撤回」と同じ）・idle＝灰（ふつう・まだ何もしていない）
 */
export type NowTone = "ok" | "info" | "warn" | "err" | "stop" | "idle";

/** 開いている世帯の状態の1項目: 色つきの小さな印（label・tone）と、その横の短い文（text） */
export interface NowMark {
  label: string;
  tone: NowTone;
  /** 短い文（幅 1440・文字の大きさ中で、操作のリンクと並んで1行に収まる長さ） */
  text: string;
  /** 文に入りきらない詳しい理由（文にマウスを乗せると出す） */
  title?: string;
}

/** 閲覧だけの失敗の符号ごとの短い文（詳しい文は title に出す） */
const READ_ONLY_SHORT: Readonly<Record<string, string>> = {
  E_STORE_READ_ONLY: "新しい版のアプリで保存された世帯なので、保存しません",
  E_OFFICE_VIEW_ONLY: "閲覧だけの役割なので、保存しません",
  E_STORE_OFFICE_DATA_TOO_NEW: "事務所データが新しい版なので保存しません。アプリを更新してください",
};

/**
 * 直した版をまだ作っていないセットの見本を開いているときの、保存の状態（0247 の5）。blocked は作れない理由（閲覧だけなど。変えても保存しない）
 */
export function pendingSampleSaveText(blocked: string | null, st: SaveState, message: (code: string) => string): NowMark {
  if (blocked !== null) return { label: "保存しない", tone: "warn", text: "この見本は、変えても保存しません", title: message(blocked) };
  if (st.kind === "pending" || st.kind === "saving") return { label: "保存中", tone: "idle", text: "保存しています…" };
  if (st.kind === "error") return { label: "保存できない", tone: "err", text: message(st.code) };
  return { label: "変えると保存", tone: "idle", text: "数字を変えると、変えた内容をこの見本に保存します" };
}

/** 世帯の選択のメニューに出す保存の状態（印と文） */
export function saveText(stored: boolean, st: SaveState, message: (code: string) => string, paused = false): NowMark {
  if (!stored) return { label: "保存していない", tone: "warn", text: "見本・新しい世帯は、「この世帯を保存して使う」で保存できます" };
  if (paused) return { label: "保存停止中", tone: "warn", text: "ほかの人が開いているため、編集を始めるまで保存しません" };
  if (st.kind === "pending" || st.kind === "saving") return { label: "保存中", tone: "idle", text: "保存しています…" };
  if (st.kind === "error") return READ_ONLY_CODES.has(st.code) ? { label: "閲覧だけ", tone: "warn", text: READ_ONLY_SHORT[st.code] ?? "閲覧だけで開いているので、保存しません", title: message(st.code) } : { label: "保存できない", tone: "err", text: message(st.code) };
  if (st.kind === "saved") {
    const d = new Date(st.at);
    return { label: "保存済み", tone: "ok", text: Number.isNaN(d.getTime()) ? "自動で保存しています" : `自動で保存しています（${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} に保存）` };
  }
  return { label: "自動保存", tone: "ok", text: "自動で保存しています" };
}

/**
 * 開いている世帯の状態の「AIとの共有」（印と文）。共有中は残りの時間（remaining。例「残り1時間30分」）があれば文に入れる。
 * 色は AIとの共有の画面の状態の枠（.ai-state）と同じ: 同意あり・事務所のポリシー・架空は基調の色、共有中は注意、断られた・撤回は赤、ほかは灰
 */
export function aiNowMark(state: ShareState, remaining: string | null = null): NowMark {
  switch (state) {
    case "sharing":
      return { label: "共有中", tone: "warn", text: `この世帯をAIと共有しています（縮約版・${remaining ?? "期限つき"}）` };
    case "given":
      return { label: "同意あり", tone: "info", text: "いまはAIと共有していません" };
    case "office":
      return { label: "事務所のポリシー", tone: "info", text: "事務所のポリシーで共有できます。いまは共有していません" };
    case "fictional":
      return { label: "架空の世帯", tone: "info", text: "架空の世帯なので同意なしで共有できます。いまは共有していません" };
    case "refused":
      return { label: "同意しない", tone: "stop", text: "お客さまが「同意しない」と答えました。AIと共有できません" };
    case "withdrawn":
      return { label: "同意を撤回", tone: "stop", text: "お客さまが同意を撤回しました。AIと共有できません" };
    case "none":
      return { label: "同意なし", tone: "idle", text: "同意を記録すると、AIと共有できます" };
    case "unsaved":
      return { label: "共有できない", tone: "idle", text: "保存していない世帯はAIと共有できません" };
    case "off":
      return { label: "使わない", tone: "idle", text: "AI との接続はオフです（事務所の設定）" };
  }
}
