// Web のヒアリング（0125）の、FP の選び方・お客さまに届く問い（暗号化する前の中身）・お客さまから届く答え（暗号化する前の中身）の形。
// - 選び方（WebSelection）: 元にするシート定義（公式の basic か full の書き出せる版）の項目から、聞く項目・並び・確かめてもらう項目・
//   FP の独自の質問（ext.office.*。自由記述。計算に使わずメモに入る。0018 の3）・頼む書類を選ぶ。項目キーは公式のものをそのまま使う（0018 の5）
// - 取り込みは、アプリの側に残した依頼の記録（選び方と指紋）を正にする。届いた答えは信用しない: 形を確かめ、選んだ項目・繰り返しの範囲の外は捨てる
// - 答えの受け皿は Excel と同じ（filled-sheet の回答の一覧 Answer[]。依頼番号）。記入の年月（hs.meta.filledOn）は送った月をページが入れる
// - 0.2（0158）: 分岐の問いの答え（配偶者の方がいるか・お子さまの人数など。gates）を答えに足した。書類は答えと別の「書類の送り」
//   （DocumentsPacket。何回でも）で届き、答えには書類ごとの状態（付けた・手元にない・あとで送る・まだ）だけを入れる
// - 0.2 のまま足した任意の欄（0192）: ご相談したいことの話題（選び方・問い・答えの topics）、独自の質問の答えの形（はい・いいえ／選択肢）、
//   ひな形の名前（選び方の name。FP の画面だけ）。どれも省けば前と同じ。知らない欄は読む側が無視する
// - 0192 の追記（2026-11-17）: ご相談したいことの話題はやめた（新しい選び方は topics を持たず、問いにも載せない）。前に発行した依頼の答えに
//   話題があれば、今まで通り確かめて読む。外部 AI の同意（任意）は、発行のときに出さないこともできる（PacketOptions の aiConsent。選び方には置かない）
import type { Answer, RawValue } from "../answers.ts";
import { axisOf, itemByKey, type Axis, type SheetDefinition, type SheetItem } from "../definition.ts";
import { canonicalJson } from "../layout.ts";
import { DOCUMENT_LIMITS, DOCUMENT_OWNERS, OWNER_INDEX, templateOf, type DocumentMime, type DocumentOwner } from "./documents.ts";
import { sha256Hex } from "./e2e.ts";

export const QUESTIONS_FORMAT = "fprise-lifeplan-hearing-web-questions";
export const ANSWERS_FORMAT = "fprise-lifeplan-hearing-web-answers";
export const DOCUMENTS_FORMAT = "fprise-lifeplan-hearing-web-documents";
export const WEB_FORMAT_VERSION = "0.2";
/** 記入の年月（送った月をページが入れる。問いには出さない） */
export const FILLED_ON = "hs.meta.filledOn";
/** FP の独自の質問の項目キーの頭（0011 の拡張の名前空間。作成者は事務所） */
export const CUSTOM_PREFIX = "ext.office.";
export const CUSTOM_MAX = 10;
export const CUSTOM_LABEL_MAX = 120;
export const CUSTOM_HELP_MAX = 300;
export const CUSTOM_ANSWER_MAX = 1000;
/** 独自の質問の選択肢（答えの形が choice のとき）の数と1つの長さ */
export const CUSTOM_CHOICES_MAX = 8;
export const CUSTOM_CHOICE_LABEL_MAX = 40;
/** ご相談したいこと（自由記述。0192 では話題を選べたが、2026-11-17 に話題はやめた。前の依頼の答えの話題は読む） */
export const CONSULT_KEY = "hs.consult.topics";
/** 外部 AI への提供の同意（任意。発行のときに出さないこともできる。出さなければ、その世帯の同意は「聞いていない」のまま） */
export const AI_CONSENT_KEY = "hs.consent.externalAi";
/** 前の依頼の話題の数と1つの長さの上限（届いた答えの確かめ・事務所の既定値の読み込みに使う） */
export const TOPICS_MAX = 20;
export const TOPIC_LABEL_MAX = 30;
/** 文の答え（自由記述）の上限 */
export const TEXT_ANSWER_MAX = 2000;

/** 項目の聞き方: ask は空欄から聞く、confirm は今の値を見せて確かめてもらう（見直し。元のシートが full のときだけ） */
export type ItemMode = "ask" | "confirm";

export interface SelectedItem {
  readonly key: string;
  readonly mode: ItemMode;
}

export interface SelectedSection {
  /** 元のシート定義の区画の id（FP の独自の質問だけの区画は "fp"） */
  readonly id: string;
  readonly items: readonly SelectedItem[];
}

/** 独自の質問の答えの形（省略は自由記述。0192） */
export type CustomAnswer = "text" | "yesNo" | "choice";

export interface CustomQuestion {
  readonly key: string;
  readonly label: string;
  readonly help?: string;
  /** 答えの形（省略は text）。答えはどれも FP 用のメモに入る */
  readonly answer?: CustomAnswer;
  /** 選択肢（answer が choice のとき。2〜8つ） */
  readonly choices?: readonly string[];
}

/** 頼む書類1通 */
export interface RequestedDocument {
  /** 依頼の中の書類の ID（英小文字・数字。d1・d2 …） */
  readonly id: string;
  /** 公式のひな形（documents.ts。独自の書類は null） */
  readonly kind: string | null;
  /** 見出し（例: ねんきん定期便（ご本人）） */
  readonly title: string;
  /** 何のためか（FP が直せる） */
  readonly purpose: string;
  /** どこを写せばよいか（FP が直せる） */
  readonly where: string;
  /** 入力の画面の書類待ち（書類のお願いの1通の鍵。0102 の DocRequest.id）。結びつけないときは省く */
  readonly docRequest?: string;
  /** 誰の書類か（ご本人・配偶者の方。0190）。人の書類は FP が選ぶ。選ばないときは省く（ご家族まとめての書類） */
  readonly owner?: DocumentOwner;
}

/** お客さまに届く問いの中の書類1通（書類で分かる問いを添える。0190） */
export interface PacketDocument extends RequestedDocument {
  /**
   * この書類で分かる問い（項目キー。大人の繰り返しで持ち主の分だけなら「キー#番号」）。お客さまの画面は、この書類が「手元にない」でない間、
   * この問いを出さない（「手元にない」を選ぶと、書類の画面でかわりに聞く）。選び方から問いを作るときに documentCovers で決める
   */
  readonly covers?: readonly string[];
}

export interface WebSelection {
  readonly base: { readonly sheetId: string; readonly version: number };
  readonly sections: readonly SelectedSection[];
  readonly custom: readonly CustomQuestion[];
  readonly documents: readonly RequestedDocument[];
  /** ご相談したいことの話題（前の依頼だけ。2026-11-17 から新しい選び方には置かない。0192 の追記） */
  readonly topics?: readonly string[];
  /** どのひな形から作ったか（シンプル・詳細・見直し・カスタムの名前。FP の画面の依頼の一覧に出すだけ。問い・指紋に入れない） */
  readonly name?: string;
}

export const FP_SECTION = { id: "fp", title: "担当の FP からの質問" } as const;

/** 問いに載せる項目（シート定義の項目の写し＋繰り返し・区画・前回の値） */
export interface WebItem {
  readonly key: string;
  readonly label: string;
  readonly type: SheetItem["type"];
  readonly unit?: SheetItem["unit"];
  readonly unitLabel?: string;
  readonly choices?: SheetItem["choices"];
  readonly ranges?: SheetItem["ranges"];
  readonly rangeOf?: string;
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
  readonly example?: string;
  readonly guide?: string;
  readonly states: SheetItem["states"];
  readonly section: string;
  readonly axis?: { readonly id: string; readonly labels: readonly string[] };
  /** 確かめてもらう項目の前回の値（index → 答え。繰り返さない項目は 0） */
  readonly prefill?: Readonly<Record<string, Pick<Answer, "status" | "raw" | "raw2">>>;
  readonly confirm?: boolean;
  /** 「該当なし」のボタンの言葉（省略は「当てはまらない」。null は出さない: 分岐の問いで決まる欄） */
  readonly naLabel?: string | null;
  /** ご相談したいことの選べる話題（0192。2026-11-17 から新しい問いには載せない。前の版の問いを読むために残す） */
  readonly topics?: readonly string[];
}

export interface OfficeFace {
  readonly name: string;
  /** 基調の色（#rrggbb。0121。無ければページの標準の色） */
  readonly color: string | null;
  readonly purpose: string;
  readonly privacyContact: string;
}

/** お客さまに届く問い（暗号化する前の中身） */
export interface QuestionsPacket {
  readonly format: typeof QUESTIONS_FORMAT;
  readonly version: string;
  readonly requestId: string;
  readonly sheet: { readonly id: string; readonly version: number };
  readonly digest: string;
  readonly expiresAt: string;
  readonly office: OfficeFace;
  readonly title: string;
  readonly notes: readonly string[];
  readonly sections: readonly { readonly id: string; readonly title: string; readonly lead?: string }[];
  readonly items: readonly WebItem[];
  readonly consent: { readonly title: string; readonly lead: string; readonly items: readonly WebItem[] };
  readonly documents: readonly PacketDocument[];
  readonly years: { readonly from: number; readonly to: number };
}

/** 書類1通の答え（答えを送ったときの状態。ファイルは書類の送りで別に届く） */
export interface DocumentAnswer {
  readonly id: string;
  /** attached 付けた（送った）・notAvailable 手元にない・later あとで送る・blank まだ */
  readonly status: "attached" | "notAvailable" | "later" | "blank";
}

/** 書類のファイル1つの申告（送り状に載せる。FP は指紋・形・大きさが合うものだけを受け取る） */
export interface DocumentFile {
  readonly fileId: string;
  readonly mime: DocumentMime;
  readonly bytes: number;
  readonly sha256: string;
}

/** 書類の送りの1通分（どの書類のファイルか） */
export interface DocumentFiles {
  readonly id: string;
  readonly files: readonly DocumentFile[];
}

/** 分岐の問い（配偶者の方がいるか・お子さまの人数・住宅ローンの本数・保険の件数・ご両親のことを聞いてよいか） */
export type GateId = "spouse" | "child" | "loan" | "policy" | "parent";
export const GATE_IDS: readonly GateId[] = ["spouse", "child", "loan", "policy", "parent"];
/** 分岐の問いの答え（配偶者の方・ご両親は 1 か 0、人数・本数・件数は数。聞いた問いだけ） */
export type GateAnswers = Readonly<Partial<Record<GateId, number>>>;

/** お客さまから届く答え（暗号化する前の中身） */
export interface AnswersPacket {
  readonly format: typeof ANSWERS_FORMAT;
  readonly version: string;
  readonly requestId: string;
  readonly submittedAt: string;
  readonly answers: readonly Answer[];
  /** 分岐の問いの答え（0.2） */
  readonly gates: GateAnswers;
  readonly documents: readonly DocumentAnswer[];
  /** ご相談したいことで選んだ話題（問いの topics の言葉のまま。選ばなければ省く。0192） */
  readonly topics?: readonly string[];
}

/** お客さまから届く書類の送り状（暗号化する前の中身。答えと別に、期限まで何回でも。0158） */
export interface DocumentsPacket {
  readonly format: typeof DOCUMENTS_FORMAT;
  readonly version: string;
  readonly requestId: string;
  readonly batchId: string;
  readonly sentAt: string;
  readonly documents: readonly DocumentFiles[];
}

// ---- 選び方 → 問い ----

const HIDDEN = new Set([FILLED_ON]);

/** 選べる項目（廃止していない・記入の年月と同意を除く） */
export function selectableItems(def: SheetDefinition): SheetItem[] {
  const consent = new Set(def.intro.consentItems);
  return def.items.filter((i) => i.retiredIn === null && !HIDDEN.has(i.key) && !consent.has(i.key));
}

/** ひな形: シートの全部の項目をシートの並びで（mode は全部 ask。confirm は呼ぶ側が決める） */
export function selectionFromSheet(def: SheetDefinition, mode: (key: string) => ItemMode = () => "ask"): WebSelection {
  const ok = new Set(selectableItems(def).map((i) => i.key));
  return {
    base: { sheetId: def.sheetId, version: def.version },
    sections: def.sections.map((s) => ({ id: s.id, items: s.groups.flatMap((g) => g.items).filter((k) => ok.has(k)).map((key) => ({ key, mode: mode(key) })) })).filter((s) => s.items.length > 0),
    custom: [],
    documents: [],
  };
}

/** 選び方の問題の一覧（空なら問題なし）。シート定義に無い項目・重なり・独自の質問の形・書類の数 */
export function checkSelection(def: SheetDefinition, s: WebSelection): string[] {
  const errs: string[] = [];
  if (s.base.sheetId !== def.sheetId || s.base.version !== def.version) errs.push("元のシートが違う");
  const ok = new Set(selectableItems(def).map((i) => i.key));
  const custom = new Map(s.custom.map((c) => [c.key, c]));
  const seen = new Set<string>();
  for (const sec of s.sections) {
    if (sec.id !== FP_SECTION.id && !def.sections.some((x) => x.id === sec.id)) errs.push(`知らない区画: ${sec.id}`);
    for (const it of sec.items) {
      if (seen.has(it.key)) errs.push(`項目が重なっている: ${it.key}`);
      seen.add(it.key);
      if (it.key.startsWith(CUSTOM_PREFIX)) {
        if (!custom.has(it.key)) errs.push(`独自の質問の中身が無い: ${it.key}`);
        if (it.mode !== "ask") errs.push(`独自の質問は確認してもらう項目にできない: ${it.key}`);
      } else if (!ok.has(it.key)) errs.push(`選べない項目: ${it.key}`);
      if (it.mode === "confirm" && def.sheetId !== "full") errs.push(`確認してもらえるのは詳細のシートだけ: ${it.key}`);
    }
  }
  if (s.custom.length > CUSTOM_MAX) errs.push(`独自の質問は${CUSTOM_MAX}問まで`);
  for (const c of s.custom) {
    if (!/^ext\.office\.q[a-z0-9]{4,12}$/.test(c.key)) errs.push(`独自の質問のキーの形が違う: ${c.key}`);
    if (c.label.trim() === "" || c.label.length > CUSTOM_LABEL_MAX) errs.push(`独自の質問の文が空か長すぎる: ${c.key}`);
    if ((c.help ?? "").length > CUSTOM_HELP_MAX) errs.push(`独自の質問の説明が長すぎる: ${c.key}`);
    if (c.answer !== undefined && !["text", "yesNo", "choice"].includes(c.answer)) errs.push(`独自の質問の答えの形が違う: ${c.key}`);
    if (c.answer === "choice") {
      const ch = (c.choices ?? []).map((x) => x.trim());
      if (ch.length < 2 || ch.length > CUSTOM_CHOICES_MAX || ch.some((x) => x === "" || x.length > CUSTOM_CHOICE_LABEL_MAX) || new Set(ch).size !== ch.length) errs.push(`独自の質問の選択肢は2〜${CUSTOM_CHOICES_MAX}つ（空・重なり・長すぎは不可）: ${c.key}`);
    }
    if (!seen.has(c.key)) errs.push(`独自の質問が並びに無い: ${c.key}`);
  }
  if (s.documents.length > DOCUMENT_LIMITS.documents) errs.push(`書類は${DOCUMENT_LIMITS.documents}通まで`);
  const ids = new Set<string>();
  for (const d of s.documents) {
    if (!/^d[0-9]{1,3}$/.test(d.id) || ids.has(d.id)) errs.push(`書類の ID の形が違うか重なっている: ${d.id}`);
    ids.add(d.id);
    if (d.title.trim() === "" || d.title.length > 80 || d.purpose.length > 200 || d.where.length > 200) errs.push(`書類の文が空か長すぎる: ${d.id}`);
    if (d.owner !== undefined && !DOCUMENT_OWNERS.includes(d.owner)) errs.push(`書類の持ち主が違う: ${d.id}`);
  }
  const topics = s.topics ?? [];
  if (topics.length > TOPICS_MAX) errs.push(`ご相談したいことの話題は${TOPICS_MAX}まで`);
  if (topics.some((t) => t.trim() === "" || t !== t.trim() || t.length > TOPIC_LABEL_MAX) || new Set(topics).size !== topics.length) errs.push(`ご相談したいことの話題が空か長すぎるか重なっている（${TOPIC_LABEL_MAX}字まで）`);
  if (seen.size === 0 && s.documents.length === 0) errs.push("聞く項目も頼む書類もありません");
  return errs;
}

/**
 * 選び方の指紋（0018 の5 の配置の指紋に当たるもの。元のシート・項目と並び・聞き方・独自の質問のキー・書類の ID と種類と持ち主。文の言い回しは入れない）。
 * 持ち主（0190）は選んだ書類だけ入れる（持ち主の無い書類の指紋は前と同じ）
 */
export async function selectionDigest(s: WebSelection): Promise<string> {
  // 独自の質問の答えの形（0192）は、自由記述でないときだけ入れる（自由記述の指紋は前と同じ）。話題・ひな形の名前は言い回しなので入れない
  return sha256Hex(canonicalJson({ web: WEB_FORMAT_VERSION, base: s.base, sections: s.sections, custom: s.custom.map((c) => (c.answer === undefined || c.answer === "text" ? c.key : [c.key, c.answer])), documents: s.documents.map((d) => (d.owner === undefined ? [d.id, d.kind] : [d.id, d.kind, d.owner])) }));
}

/**
 * その書類で分かる問い（選んだ項目のうち、書類のひな形の covers に載るもの。0190）。範囲の項目は元の金額の項目に付いてくる。
 * - 大人の繰り返しの項目: 持ち主を選んだ書類はその人の分だけ（「キー#番号」）。選ばない書類は、人の書類（person）なら挙げない（誰の物か分からない）、
 *   ほか（either）なら全員の分（キーだけ）
 * - 繰り返さない項目（ご家族の合計など）: 持ち主を選んだ書類は挙げない（1人の書類ではご家族の合計は分からない）
 * - ほかの繰り返し（住宅ローン・保険）: 全部の分（キーだけ）
 */
export function documentCovers(def: SheetDefinition, s: WebSelection, doc: RequestedDocument): string[] {
  const t = templateOf(doc.kind);
  if (t === undefined || t.covers.length === 0) return [];
  const chosen = new Set(s.sections.flatMap((x) => x.items.map((i) => i.key)));
  const main = new Set(t.covers);
  const out: string[] = [];
  for (const it of def.items) {
    if (!chosen.has(it.key)) continue;
    if (!main.has(it.key) && !(it.rangeOf !== undefined && main.has(it.rangeOf))) continue;
    const axis = axisOf(def, it.key);
    if (axis?.id === "adult") {
      if (doc.owner !== undefined) out.push(`${it.key}#${OWNER_INDEX[doc.owner]}`);
      else if (t.whose !== "person") out.push(it.key);
    } else if (axis === null) {
      if (doc.owner === undefined) out.push(it.key);
    } else out.push(it.key);
  }
  return out;
}

/**
 * 「該当なし」のボタンの言葉（省略は「当てはまらない」。null は出さない）。
 * - 配偶者の方がいるか・人数は分岐の問いで聞くので、家族の欄には出さない
 * - 答えに合わせて飛ばした後にしか出ない問い（働いている方の年収・賃貸の方の家賃・住宅ローンのある方の残高）には出さない（0138）
 * - 「働いていない」は働き方の選択肢にあるので、小さなボタンでは出さない（同じ言葉が2つ並ばないように。0138）
 */
const NA_LABEL: Readonly<Record<string, string | null>> = {
  "hs.family.adult.birthYearMonth": null,
  "hs.family.adult.age": null,
  "hs.family.adult.sex": null,
  "hs.family.spouse.marriage": null,
  "hs.work.type": null,
  "hs.income.annual": null,
  "hs.income.salary": null,
  "hs.income.taxReturn": null,
  "hs.education.elementary": "卒業した",
  "hs.education.juniorHigh": "卒業した",
  "hs.education.highSchool": "卒業した",
  "hs.education.after": "進学しない",
  "hs.insurance.payUntilAge": "終身払い",
  "hs.housing.rent": null,
  "hs.housing.purchaseMonth": null,
  "hs.housing.purchasePrice": null,
  "hs.housing.purchaseLand": null,
  "hs.loan.monthlyTotal": "住宅ローンはない",
  "hs.loan.balanceTotal": null,
  "hs.assets.depositTotal": null,
  "hs.assets.investTotal": "持っていない",
  "hs.insurance.premiumTotal": "保険に入っていない",
  "hs.family.parent.allowance": "仕送りはしていない",
  "hs.family.parent.support": "援助は受けていない",
  "hs.family.parent.careMonthly": "払っていない",
};

/**
 * お客さまの画面の問いの言葉（シートの欄の名前のままだと分かりにくいもの。0138）。シート定義・配置の指紋は変えない（画面用の補い）。
 * 繰り返しの見出し（ご本人・ご本人のお父さま …）は問いの上に別に出す
 */
export const WEB_LABELS: Readonly<Record<string, string>> = {
  "hs.family.adult.birthYearMonth": "生まれた年と月",
  "hs.family.adult.age": "年齢",
  "hs.family.child.birthYearMonth": "生まれた年と月（生まれる前なら予定の年月）",
  "hs.family.parent.alive": "ご健在ですか",
  "hs.family.parent.age": "お年はおいくつですか",
  "hs.family.parent.cohabiting": "いっしょに暮らしていますか",
  "hs.family.parent.care": "介護は始まっていますか",
  "hs.family.parent.allowance": "毎月の仕送り（ご両親へ）",
  "hs.family.parent.support": "毎月の援助（ご両親から）",
  "hs.inherit.expected": "これから受け取る予定の相続・贈与はありますか",
  "hs.housing.rent": "毎月の家賃（管理費・共益費を含む）",
  "hs.housing.purchaseMonth": "家を買ったのはいつですか",
  "hs.housing.purchasePrice": "買ったときの値段（土地と建物の合計）",
  "hs.housing.purchasePriceRange": "買ったときの値段のだいたいの範囲",
  "hs.housing.purchaseLand": "そのうち土地の値段（分からなければ空のままで大丈夫です）",
  "hs.plan.events": "これからの予定はありますか（住宅の購入・転職・独立・車の買い替えなど）",
  "hs.consult.topics": "ご相談したいこと・気になっていることを、自由にお書きください",
  // 同意の文の「このことに同意します」は、ボタンの言葉（同意する・同意しない）と重なるので外す。お客さまに見える言葉は「お答え」でなく「回答」
  // （0192 の追記 2026-11-17。Excel の票の言葉は変えない）
  "hs.consent.externalAi": "（任意）担当の FP が、AI を使って回答を整理することがあります（お名前は AI と共有しません）。",
  "hs.pension.notice.type": "お手元にある年金の書類はどれですか",
  "hs.loan.debtor": "このローンを借りている方（名義）",
  "hs.education.elementary": "小学校は公立・私立のどちらですか（予定を含む）",
  "hs.education.juniorHigh": "中学校は公立・私立のどちらですか（予定を含む）",
  "hs.education.highSchool": "高校は公立・私立のどちらですか（予定を含む）",
  "hs.education.after": "高校の後は、どこへ進む予定ですか",
};

/** シートの手引きの文を Web の言葉にする（「該当なし」→ ボタンの言葉。ボタンを出さない項目は、その文を外す。分岐の問いで聞く「配偶者の方がいらっしゃらない場合」の文は外す） */
export function webGuide(text: string | undefined, key?: string): string | undefined {
  if (text === undefined) return undefined;
  const na = key === undefined ? undefined : NA_LABEL[key];
  const t = text
    .split(/(?<=。)/)
    .filter((x) => !x.includes("配偶者の方がいらっしゃらない") && !(na === null && x.includes("「該当なし」")))
    .join("")
    .replaceAll("「該当なし」", `「${na ?? "当てはまらない"}」`)
    .trim();
  return t === "" ? undefined : t;
}

/** 前回の値（Excel の書き出しと同じ言葉）を、お客さまの画面の答えの形にする: 選択肢はラベル → 値、年月は「1985年（昭和60年）」「4月」→ 1985・4（0138） */
export function webPrefill(item: SheetItem, a: Pick<Answer, "status" | "raw" | "raw2">): Pick<Answer, "status" | "raw" | "raw2"> {
  if (a.status !== "value" || a.raw === undefined || a.raw.kind === "bool") return a;
  const t = a.raw.text.normalize("NFKC").trim();
  if (item.type === "choice") {
    const c = (item.choices ?? []).find((x) => x.label.normalize("NFKC") === t) ?? (item.choices ?? []).find((x) => x.value === t);
    return c === undefined ? a : { status: "value", raw: { kind: "text", text: c.value } };
  }
  if (item.type === "yearMonth") {
    const y = /^(\d{4})/.exec(t)?.[1];
    const m = a.raw2 === undefined || a.raw2.kind === "bool" ? undefined : /^(\d{1,2})/.exec(a.raw2.text.normalize("NFKC").trim())?.[1];
    if (y === undefined) return a;
    return { status: "value", raw: { kind: "text", text: y }, ...(m !== undefined ? { raw2: { kind: "number", text: String(Number(m)) } } : {}) };
  }
  if (item.type === "moneyRange") {
    const r = (item.ranges ?? []).find((x) => x.label.normalize("NFKC") === t);
    return r === undefined ? a : { status: "value", raw: { kind: "text", text: r.label } };
  }
  return a;
}

function webItem(def: SheetDefinition, i: SheetItem, section: string): WebItem {
  const axis = axisOf(def, i.key);
  const guide = webGuide(i.guide, i.key);
  const copy = <K extends keyof SheetItem>(k: K) => (i[k] !== undefined ? { [k]: i[k] } : {});
  return {
    key: i.key,
    label: WEB_LABELS[i.key] ?? i.label,
    type: i.type,
    ...copy("unit"),
    ...copy("unitLabel"),
    ...copy("choices"),
    ...copy("ranges"),
    ...copy("rangeOf"),
    ...copy("min"),
    ...copy("max"),
    ...copy("maxLength"),
    ...copy("example"),
    ...(guide !== undefined ? { guide } : {}),
    states: i.states,
    section,
    ...(axis !== null ? { axis: axisFace(axis) } : {}),
    ...(i.states.includes("notApplicable") && NA_LABEL[i.key] !== undefined ? { naLabel: NA_LABEL[i.key] as string | null } : {}),
  };
}

const axisFace = (a: Axis) => ({ id: a.id, labels: a.labels.slice(0, a.count) });

export interface PacketOptions {
  readonly requestId: string;
  readonly expiresAt: string;
  readonly office: OfficeFace;
  /** 確かめてもらう項目の前回の値（exportAnswers の答え） */
  readonly prefill?: readonly Answer[];
  /** 外部 AI への提供の同意（任意）を聞くか（省略は聞く）。false なら同意の画面に出さない */
  readonly aiConsent?: boolean;
}

/** 独自の質問の選択肢（はい・いいえ／FP が書いた選択肢。値も言葉にして、FP 用のメモにそのまま入るように）。自由記述は undefined */
export function customChoices(c: CustomQuestion): { value: string; label: string }[] | undefined {
  if (c.answer === "yesNo") return [{ value: "はい", label: "はい" }, { value: "いいえ", label: "いいえ" }];
  if (c.answer === "choice") return (c.choices ?? []).map((x) => ({ value: x.trim(), label: x.trim() }));
  return undefined;
}

/** 選び方から問いを作る（選び方は checkSelection で確かめてから） */
export async function buildPacket(def: SheetDefinition, s: WebSelection, o: PacketOptions): Promise<QuestionsPacket> {
  const body = packetBody(def, s, o);
  return { ...body, digest: await selectionDigest(s) };
}

/**
 * 選び方から問いの中身を作る（指紋は空の文字。同期で作れるので、FP の画面の数え方〔問いの画面の数・所要時間〕に使う）。
 * 選び方は checkSelection で確かめてから
 */
export function packetBody(def: SheetDefinition, s: WebSelection, o: PacketOptions): QuestionsPacket {
  const errs = checkSelection(def, s);
  if (errs.length > 0) throw new Error(`E_WEB_SELECTION: ${errs.join("・")}`);
  const items = itemByKey(def);
  const custom = new Map(s.custom.map((c) => [c.key, c]));
  const out: WebItem[] = [];
  for (const sec of s.sections) {
    for (const it of sec.items) {
      const c = custom.get(it.key);
      if (c !== undefined) {
        const choices = customChoices(c);
        out.push({ key: c.key, label: c.label, ...(choices !== undefined ? { type: "choice" as const, choices } : { type: "text" as const, maxLength: CUSTOM_ANSWER_MAX }), states: [], section: sec.id, ...(c.help !== undefined && c.help !== "" ? { guide: c.help } : {}) });
        continue;
      }
      // ご相談したいことの話題は載せない（2026-11-17 にやめた。前の依頼の選び方に話題があっても、問いは自由記述のまま）
      const base = webItem(def, items.get(it.key) as SheetItem, sec.id);
      if (it.mode !== "confirm") {
        out.push(base);
        continue;
      }
      const prefill: Record<string, Pick<Answer, "status" | "raw" | "raw2">> = {};
      for (const a of o.prefill ?? []) {
        if (a.key !== it.key || a.status === "blank") continue;
        const w = webPrefill(items.get(it.key) as SheetItem, a);
        prefill[String(a.index ?? 0)] = { status: w.status, ...(w.raw !== undefined ? { raw: w.raw } : {}), ...(w.raw2 !== undefined ? { raw2: w.raw2 } : {}) };
      }
      out.push({ ...base, confirm: true, ...(Object.keys(prefill).length > 0 ? { prefill } : {}) });
    }
  }
  const sections = s.sections.map((sec) => {
    if (sec.id === FP_SECTION.id) return { id: sec.id, title: FP_SECTION.title };
    const d = def.sections.find((x) => x.id === sec.id);
    // 区画の題の番号（「2. ご家族」）は並びが変わるので外す
    return { id: sec.id, title: (d?.title ?? sec.id).replace(/^\d+\.\s*/, ""), ...(d?.lead !== undefined ? { lead: d.lead } : {}) };
  });
  const consent = def.intro.consentItems.filter((k) => o.aiConsent !== false || k !== AI_CONSENT_KEY).map((k) => webItem(def, items.get(k) as SheetItem, "consent"));
  return {
    format: QUESTIONS_FORMAT,
    version: WEB_FORMAT_VERSION,
    requestId: o.requestId,
    sheet: { id: def.sheetId, version: def.version },
    digest: "",
    expiresAt: o.expiresAt,
    office: o.office,
    title: def.intro.title,
    notes: WEB_NOTES,
    sections,
    items: out,
    consent: { title: def.intro.consentTitle, lead: def.intro.consentLead, items: consent },
    documents: s.documents.map((d) => {
      const covers = documentCovers(def, s, d);
      return covers.length > 0 ? { ...d, covers } : d;
    }),
    years: def.years,
  };
}

/**
 * お客さまのページの最初の画面の注意（シートの注意書きの Web 版。0138 で短く: 「当てはまらない」の説明は外し、名前の代わりに見分ける仕組みは言葉を変えた。
 * ご家族の生年月と性別は必ず入れていただく一言を、いちばん上の箇条に足した。0138 の追記 2026-11-18）
 */
export const WEB_NOTES: readonly string[] = [
  "ご家族の生年月と性別は、ライフプランの土台になるので必ずご入力ください。",
  "お名前は書かないでください。お名前がなくても、担当の FP にはどなたの回答か分かります。",
  "わからないときは「わからない」を、あとで考えたいときは「あとで」を押してください。途中まででも送れます。答えていない所は、面談のときに伺います。",
  "次のことはお聞きしません: 病歴など健康の情報、マイナンバー・基礎年金番号・証券番号・口座番号などの番号。",
  "途中で閉じても、この端末のこのブラウザなら続きから答えられます（端末の中に暗号化して残します）。",
];

// ---- 取り込みに使うシート定義（選んだ項目だけ） ----

/**
 * 選び方から、取り込みに使うシート定義を作る（元のシート定義から選んだ項目・同意・記入の年月だけを残し、独自の質問をメモの項目として足す）。
 * シートID と版は元のまま（取り込みの手順が版の決まりで読むため）。選ばなかった項目は「このシートではお聞きしていません」になる
 */
export function importDefinition(def: SheetDefinition, s: WebSelection): SheetDefinition {
  const keep = new Set<string>([FILLED_ON, ...def.intro.consentItems, ...s.sections.flatMap((x) => x.items.map((i) => i.key))]);
  // 範囲の答えの元の金額の項目（範囲だけを選んだとき、取り込みが範囲を金額に読むために要る。答えは来ないので空欄のまま）
  for (const i of def.items) if (keep.has(i.key) && i.rangeOf !== undefined) keep.add(i.rangeOf);
  const items: SheetItem[] = def.items.filter((i) => keep.has(i.key));
  for (const c of s.custom) {
    const choices = customChoices(c);
    items.push({ key: c.key, label: c.label, ...(choices !== undefined ? { type: "choice" as const, choices } : { type: "text" as const, maxLength: CUSTOM_ANSWER_MAX }), states: [], inputItems: [], destination: "memo", addedIn: def.version, retiredIn: null });
  }
  const sections = def.sections.map((sec) => ({ ...sec, groups: sec.groups.map((g) => ({ ...g, items: g.items.filter((k) => keep.has(k)) })).filter((g) => g.items.length > 0) })).filter((sec) => sec.groups.length > 0);
  if (s.custom.length > 0) sections.push({ id: FP_SECTION.id, title: FP_SECTION.title, groups: [{ id: "fp", items: s.custom.map((c) => c.key) }] });
  const rows = def.layout.rows.filter((r) => r.kind !== "item" || keep.has(r.key));
  return { ...def, items, sections, layout: { ...def.layout, rows } };
}

// ---- 届いた答えを確かめる（信用しない） ----

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readRaw(v: unknown, max: number): RawValue | null {
  if (!isObj(v)) return null;
  if (v.kind === "bool" && typeof v.value === "boolean" && Object.keys(v).length === 2) return { kind: "bool", value: v.value };
  if ((v.kind === "number" || v.kind === "text") && typeof v.text === "string" && Object.keys(v).length === 2 && v.text.length <= max) return { kind: v.kind, text: v.text };
  return null;
}

export interface CheckedAnswers {
  readonly answers: Answer[];
  readonly documents: DocumentAnswer[];
  /** 分岐の問いの答え（選んだ項目に関わる問いだけ） */
  readonly gates: GateAnswers;
  /** ご相談したいことで選んだ話題（選び方の話題に載るものだけ。並びは選び方の順。0192） */
  readonly topics: string[];
  readonly submittedAt: string;
  /** 捨てた答え（形が違う・選んでいない項目・範囲の外など）の数 */
  readonly dropped: number;
}

/** その分岐の問いが、選んだ項目に関わるか（関わらない分岐の答えは捨てる）。人数・本数・件数の上限（繰り返しの数）も返す */
function gateLimit(def: SheetDefinition, s: WebSelection, g: GateId): number | null {
  const keys = s.sections.flatMap((x) => x.items.map((i) => i.key));
  const axes = new Set(keys.map((k) => axisOf(def, k)?.id).filter((x): x is string => x !== undefined));
  if (g === "spouse") return axes.has("adult") || axes.has("parent") || keys.includes("hs.family.spouse.marriage") ? 1 : null;
  if (g === "parent") return axes.has("parent") ? 1 : null;
  if (!axes.has(g)) return null;
  return def.axes.find((a) => a.id === g)?.count ?? null;
}

/**
 * 届いた答えの中身（JSON）を確かめる。形の違うものは E_WEB_ANSWERS_SHAPE、依頼番号が違えば E_WEB_ANSWERS_REQUEST。
 * 選んでいない項目・繰り返しの範囲の外・選べない状態・重なりは捨てて数える（黙って取り込まない）
 */
export function checkAnswers(json: unknown, def: SheetDefinition, s: WebSelection, requestId: string): CheckedAnswers {
  if (!isObj(json) || json.format !== ANSWERS_FORMAT || json.version !== WEB_FORMAT_VERSION || !Array.isArray(json.answers) || !Array.isArray(json.documents) || typeof json.submittedAt !== "string" || !isObj(json.gates)) throw new Error("E_WEB_ANSWERS_SHAPE");
  if (json.requestId !== requestId) throw new Error("E_WEB_ANSWERS_REQUEST");
  if (json.answers.length > 2000 || json.documents.length > DOCUMENT_LIMITS.documents) throw new Error("E_WEB_ANSWERS_SHAPE");
  const idef = importDefinition(def, s);
  const items = itemByKey(idef);
  const seen = new Set<string>();
  const answers: Answer[] = [];
  let dropped = 0;
  for (const a of json.answers as unknown[]) {
    if (!isObj(a) || typeof a.key !== "string" || typeof a.status !== "string") {
      dropped++;
      continue;
    }
    const it = items.get(a.key);
    const axis = it === undefined ? null : axisOf(idef, a.key);
    const index = a.index === undefined ? undefined : a.index;
    const okIndex = axis === null ? index === undefined : typeof index === "number" && Number.isInteger(index) && index >= 1 && index <= axis.count;
    const status = a.status;
    const okStatus = status === "value" || status === "blank" || ((status === "unknown" || status === "notApplicable") && it !== undefined && it.states.includes(status));
    const tag = `${a.key}#${String(index ?? 0)}`;
    if (it === undefined || !okIndex || !okStatus || seen.has(tag)) {
      dropped++;
      continue;
    }
    seen.add(tag);
    const max = it.type === "text" ? (it.maxLength ?? TEXT_ANSWER_MAX) : 64;
    const raw = a.raw === undefined ? undefined : readRaw(a.raw, max);
    const raw2 = a.raw2 === undefined ? undefined : readRaw(a.raw2, 16);
    if (raw === null || raw2 === null || (status === "value" && raw === undefined)) {
      dropped++;
      continue;
    }
    answers.push({ key: a.key, ...(index !== undefined ? { index: index as number } : {}), status: status as Answer["status"], ...(status === "value" && raw !== undefined ? { raw } : {}), ...(status === "value" && raw2 !== undefined ? { raw2 } : {}) });
  }
  // 分岐の答え: 知っている問い・選んだ項目に関わる問い・数の範囲の中だけ
  const gates: Partial<Record<GateId, number>> = {};
  for (const [g, n] of Object.entries(json.gates)) {
    const lim = (GATE_IDS as readonly string[]).includes(g) ? gateLimit(def, s, g as GateId) : null;
    if (lim === null || typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > lim) {
      dropped++;
      continue;
    }
    gates[g as GateId] = n;
  }
  // ご相談したいことの話題: ご相談したいことを聞いたときだけ・選び方の話題に載る言葉だけ（言い換えた話題は言い換えた言葉で届く。0192）
  let topics: string[] = [];
  if (json.topics !== undefined) {
    const asked = s.sections.some((x) => x.items.some((i) => i.key === CONSULT_KEY));
    const known = s.topics ?? [];
    const list = Array.isArray(json.topics) && json.topics.length <= TOPICS_MAX ? (json.topics as unknown[]) : null;
    if (list === null) dropped++;
    else {
      const ok = new Set(list.filter((t): t is string => typeof t === "string" && asked && known.includes(t)));
      dropped += list.length - ok.size;
      topics = known.filter((t) => ok.has(t));
    }
  }
  const docIds = new Set(s.documents.map((d) => d.id));
  const documents: DocumentAnswer[] = [];
  for (const d of json.documents as unknown[]) {
    if (!isObj(d) || typeof d.id !== "string" || !docIds.has(d.id) || !["attached", "notAvailable", "later", "blank"].includes(d.status as string) || documents.some((x) => x.id === d.id)) {
      dropped++;
      continue;
    }
    documents.push({ id: d.id, status: d.status as DocumentAnswer["status"] });
  }
  return { answers, documents, gates, topics, submittedAt: json.submittedAt.slice(0, 40), dropped };
}

export interface CheckedDocuments {
  readonly sentAt: string;
  readonly documents: DocumentFiles[];
  /** 捨てた申告（頼んでいない書類・形の違うファイル・送りに載っていないファイル）の数 */
  readonly dropped: number;
}

const MIMES: readonly string[] = ["image/jpeg", "image/png", "image/heic", "application/pdf"];

/**
 * 届いた書類の送り状（JSON）を確かめる。形の違うものは E_WEB_DOCUMENTS_SHAPE、依頼番号・送りの番号が違えば E_WEB_DOCUMENTS_REQUEST。
 * 頼んでいない書類・形の違うファイル・サーバーの送りに載っていないファイル・重なりは捨てて数える。1回の送りの数と大きさの上限を超えれば形の違うもの
 */
export function checkDocuments(json: unknown, s: WebSelection, requestId: string, batchId: string, serverFiles: readonly string[]): CheckedDocuments {
  if (!isObj(json) || json.format !== DOCUMENTS_FORMAT || json.version !== WEB_FORMAT_VERSION || !Array.isArray(json.documents) || typeof json.sentAt !== "string") throw new Error("E_WEB_DOCUMENTS_SHAPE");
  if (json.requestId !== requestId || json.batchId !== batchId) throw new Error("E_WEB_DOCUMENTS_REQUEST");
  if (json.documents.length > DOCUMENT_LIMITS.documents) throw new Error("E_WEB_DOCUMENTS_SHAPE");
  const docIds = new Set(s.documents.map((d) => d.id));
  const allowed = new Set(serverFiles);
  const used = new Set<string>();
  const documents: DocumentFiles[] = [];
  let dropped = 0;
  let files = 0;
  let total = 0;
  for (const d of json.documents as unknown[]) {
    if (!isObj(d) || typeof d.id !== "string" || !docIds.has(d.id) || !Array.isArray(d.files) || documents.some((x) => x.id === d.id)) {
      dropped++;
      continue;
    }
    const list: DocumentFile[] = [];
    for (const f of (d.files as unknown[]).slice(0, DOCUMENT_LIMITS.filesPerDocument)) {
      if (!isObj(f) || typeof f.fileId !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(f.fileId) || !allowed.has(f.fileId) || used.has(f.fileId) || !MIMES.includes(f.mime as string) || typeof f.bytes !== "number" || !Number.isInteger(f.bytes) || f.bytes <= 0 || f.bytes > DOCUMENT_LIMITS.fileBytes || typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) {
        dropped++;
        continue;
      }
      used.add(f.fileId);
      files++;
      total += f.bytes;
      if (files > DOCUMENT_LIMITS.files || total > DOCUMENT_LIMITS.totalBytes) throw new Error("E_WEB_DOCUMENTS_SHAPE");
      list.push({ fileId: f.fileId, mime: f.mime as DocumentMime, bytes: f.bytes, sha256: f.sha256 });
    }
    dropped += Math.max(0, (d.files as unknown[]).length - DOCUMENT_LIMITS.filesPerDocument);
    if (list.length > 0) documents.push({ id: d.id, files: list });
  }
  return { sentAt: json.sentAt.slice(0, 40), documents, dropped };
}
