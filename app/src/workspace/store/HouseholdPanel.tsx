// 世帯の一覧（上の帯の世帯の箱から、下へ伸びて開く。出方は header/HouseholdDrop.tsx。頭に「世帯を選ぶ」と ×）: 顧客の世帯を開く・新しく作る・顧客番号と区分を変える・削除（0013 の5）と、
// 見本の棚（アプリに入っている見本のセットと、自分で作った見本。顧客番号を持たず、顧客の一覧には混ぜない。0033）。見本は種類ごとに並べ、
// 出ている種類が2つ以上のときだけ見出しを出す。名前の一部・家族の形・年代・項目で探す（0247 の2）。
// 一覧に出すのは表示用の顧客番号（区分の記号＋通し番号。区分を使わないときは通し番号だけ）と構成の要約（続柄と人数）だけ。氏名は持たない（0012）。
// 区分を使うかは、初めて世帯の一覧を使うときに1回だけ聞く（区分の設定がまだ一度も決まっていないとき。0033 の追記）
// 行の操作は「開く」（見本は「この見本をもとに世帯を作る」も）だけを見せ、ほかは「ほかの操作」にたたむ（行を1行にそろえる。0244）
import { splitSummary } from "../hearing/web.ts";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { PopIcon } from "../../presentation/icons.tsx";
import { CloseX, useEscClose } from "../../presentation/CloseX.tsx";
import { officeShareText, storageText } from "../header/FpMenu.tsx";
import type { StorageNotice, StoredHousehold, StoreStatus } from "../../engine/host.ts";
import { AGE_BANDS, CATEGORY_CODE, DEFAULT_CATEGORIES, FAMILY_SHAPES, NO_CATEGORY, OWN_GROUP, SAMPLE_TRAITS, CATEGORY_MOVE_QUESTION, SERIAL_MODE_LATER, SERIAL_MODES, ageBandName, categoryRemovalConfirm, editorSerialMode, categoryChangeText, serialModeName, categoryText, filterCustomers, filterShelf, ownSampleHeading, sampleNameKey, shapeText, shelfSections, type Category, type CategoryEdit, type SampleRequest, type SerialMode, type ShelfItem, type CategoryMove, type MovedNo } from "./numbering.ts";
import { SAMPLE_SETS } from "../samples/sets.ts";
import { RESTORE_REMOVED_LABEL, RemoveSampleConfirm, SAMPLE_CHANGED_MARK, SAMPLE_EDITABLE_NOTICE, SAMPLE_STALE_TEXT } from "./SampleDialogs.tsx";
import { OFFICE_MESSAGES, sinceText } from "./office.ts";
import { storageNoticeText } from "./storage.ts";
import { revealAdded } from "../../presentation/revealAdded.ts";
import { listDateTime } from "../../dates.ts";

export type HouseholdTab = "customers" | "samples";

export interface HouseholdPanelProps {
  status: StoreStatus | null;
  /** 保存の部品を使えない理由（使えるときは null） */
  unavailable: string | null;
  /** 事務所データが壊れて使えないとき: 毎日のバックアップから戻す画面を開く（0279 の2。それ以外は無し） */
  onBackups?: (() => void) | null;
  /** 直前の操作の失敗 */
  error: string | null;
  /** 顧客の世帯（見本は入れない） */
  list: StoredHousehold[];
  /** 開いている保存した世帯（見本を開いているときは見本の世帯） */
  currentId: string | null;
  /** 開いている世帯の Web のヒアリングの印（「回答が届いています」など。無ければ null。渡さなければ保存したときの印。0192） */
  currentMark?: string | null;
  /** 区分の一覧（空は区分を使わない） */
  categories: Category[];
  /** 区分を使うかを決めたか（false なら「区分を使いますか？」を1回だけ聞く。省略は決めたもの） */
  categoriesDecided?: boolean;
  /** 通し番号の振り方（省略は区分をまたいで通し番号。欄の無い古いデータもこれ。0284） */
  serialMode?: SerialMode;
  /** 区分ごとの通し番号のとき、各区分で次に振る番号（「区分を変える」の欄に出す。確定しない。0284） */
  nextNumbers?: Record<string, string>;
  /** 見本の棚（出せるセットの見本〔定義の順〕と自分で作った見本〔名前の順〕。numbering.ts の shelfItems。見本は番号を持たない。0247） */
  shelf: ShelfItem[];
  /** 開いている見本（アプリの見本の名前か、自分で作った見本の内部ID） */
  currentSample: string | null;
  /** 開いている世帯の家族の形と本人の年代（見本に登録するときの初めの値） */
  currentShape: { family: number; age: number } | null;
  /** 開いているのが保存していない空の世帯なら、その名前（見本を開いているときは null） */
  unsavedTitle: string | null;
  initialTab?: HouseholdTab;
  /** 一覧の頭の見出しのすぐ下に出す、開いている世帯の状態（header/HouseholdNow.tsx） */
  now?: ComponentChildren;
  onOpen: (id: string) => void;
  /** 新規作成（空の世帯を作る。区分を選ぶ。区分を使わないときは undefined） */
  onCreate: (category: string | undefined) => void;
  onSaveCurrent: (category: string | undefined) => void;
  onRename: (id: string, customerNo: string) => Promise<string | null>;
  onSetCategory: (id: string, category: string) => Promise<string | null>;
  onAssignSerial: (id: string) => Promise<string | null>;
  onMakeSample: (id: string, req: SampleRequest) => Promise<string | null>;
  /** 架空の世帯をお客さまの世帯にする（一方向。渡さなければ出さない） */
  onMakeClient?: (id: string) => Promise<string | null>;
  /** 区分の設定と通し番号の振り方を保存する（serialMode が無ければ振り方は今のまま。0284）。moves は世帯が使っている区分を消すときの移し先（0284 の追記 2026-12-05） */
  onSaveCategories: (edits: CategoryEdit[], serialMode?: SerialMode, moves?: CategoryMove[]) => Promise<string | null>;
  /** 世帯が使っている区分を消す前の確認画面に出す、番号の変わり方の見込み（何も変えない。失敗は理由の文。0284 の追記 2026-12-05） */
  onPreviewCategories?: (edits: CategoryEdit[], serialMode: SerialMode | undefined, moves: CategoryMove[]) => Promise<MovedNo[] | string>;
  onDelete: (id: string, confirm: string) => Promise<string | null>;
  /** 見本を開く（どの見本も、変えると自動で保存する。セットの見本は最初に変えたときに直した版を作る。0247 の4・5） */
  onOpenSample: (item: ShelfItem) => void;
  /** 見本を最初の状態に戻す（確認画面を出す。最初の状態から変わっている行だけ。0247 の6） */
  onResetSample?: (item: ShelfItem) => void;
  /** 自分で作った見本の「今の状態を最初の状態にする」（確認画面を出す。最初の状態から変わっている自分で作った見本の行だけ。0247 の6） */
  onSetSampleInitial?: (item: ShelfItem) => void;
  /** 「見本は直せるようになりました」の知らせを出す（閉じたときに呼ぶ。出さないときは null。前の版を使っていた人に1回だけ。0247 の4） */
  editableNotice?: (() => void) | null;
  /** 見本をもとに世帯を作る（見本は変わらない） */
  onCustomerFromSample: (item: ShelfItem, category: string | undefined) => void;
  /** 見本を複製する（同じ家族の形・年代の新しい見本） */
  onCopySample: (item: ShelfItem) => void;
  /** 自分で作った見本の名前・項目・家族の形・本人の年代を直す（0247） */
  onUpdateSample: (id: string, name: string, traits: string[], family: number, age: number) => Promise<string | null>;
  /** アプリの見本（ファイナンシアの見本など）を削除する（確認の後。直した版の変えた内容も消える。0247 の 2026-12-03 の追記）。渡さなければ出さない */
  onRemoveSample?: (item: ShelfItem) => Promise<string | null>;
  /** 削除したアプリの見本の数（今出すセットにある物。0 より大きいときだけ「削除したファイナンシアの見本を戻す」を出す） */
  removedCount?: number;
  /** 削除したアプリの見本を戻す（最初の状態で戻る） */
  onRestoreRemoved?: () => Promise<string | null>;
  onRecovery: () => void;
  /** AI接続口の事務所全体の設定を開く */
  onAiConnector?: () => void;
  /** 一覧の上に置く、絞り込みの結果に対する AI の操作（まとめて渡す。0248。ai/AiBulkShare.tsx）。渡さなければ出さない */
  aiBulk?: (shown: StoredHousehold[]) => ComponentChildren;
  /** 事務所の既定値を開く（0073） */
  onOfficeDefaults?: () => void;
  aiEnabled?: boolean;
  /** 事務所の共有の設定を開く（0023） */
  onOffice?: () => void;
  /** 事務所の共有の状態（off・pending・member・removed・unavailable） */
  officeState?: string;
  /** 同期サービスの衝突の写しを選ぶ画面を開く */
  onForks?: (id: string) => void;
  /** 保存先（このPCの中・同期フォルダ）の設定を開く（0024） */
  onStorage?: () => void;
  /** 使い方: 1人で複数の PC の同期フォルダ（personal）／事務所での共有（office）。共有していなければ null */
  usage?: "personal" | "office" | null;
  /** 保存先と同期の通知 */
  storageNotices?: StorageNotice[];
  /** 「ほかの操作」を開いた状態で描く行（画面の確かめ用。顧客は `c:<内部ID>`、見本は `s:<app|own>-<ID>`） */
  initialMore?: string;
  onClose: () => void;
}

const CUSTOMER_NO = /^[A-Za-z0-9_-]{1,16}$/;

/** 架空の世帯をお客さまの世帯にするときの説明（一方向。お客さまの世帯を架空にはできない） */
export const MAKE_CLIENT_TEXT =
  "「架空」の印を外し、お客さまの世帯にします。外部AIへの提供の同意を記録するまで、AI とは共有できなくなります（いま AI と共有していれば、その場で止めます）。お客さまの世帯を架空の世帯に戻すことはできません。顧客番号はそのままです。";

export const STORE_MESSAGES: Record<string, string> = {
  E_STORE_OFFICE_DATA_TOO_NEW: "この PC の事務所データが、新しい版のアプリで保存されています。閲覧だけで開いています（保存しません）。アプリを更新してください",
  E_STORE_CUSTOMER_NO: "顧客番号は英数字・ハイフン・下線の16字までです（お名前は入れないでください）",
  E_STORE_CATEGORY: "区分の記号は英大文字1〜2字、名前は20字までで、記号は重ねられません",
  E_STORE_CATEGORY_IN_USE: "世帯が使っている区分を消すときは、その区分の世帯の移し先を選んでください",
  E_STORE_CATEGORY_CHANGED: "区分の世帯の数か番号が、確認画面を出した後に変わりました（ほかの PC で世帯を足した・変えた、または一覧が古かったため）。区分は消していません。一覧を読み直したので、移す世帯の数を確認してもう一度保存してください",
  E_STORE_SAMPLE: "見本の指定を確認してください（家族の形・本人の年代と、40字までの名前を入れてください。はじめから入っている見本の名前と項目は変えられません）",
  E_STORE_SAMPLE_NAME: "同じ名前の見本があります。別の名前にしてください",
  E_STORE_SAMPLE_EXISTS: "ほかの人が先にこの見本を直した版があります",
  E_STORE_SAMPLE_NOT_CHANGED: "この見本は最初の状態から変わっていません",
  E_STORE_SAMPLE_INITIAL: "この見本の最初の状態を、この版のアプリで読める形に直せなかったため、戻していません（今の中身はそのままです）。アプリを更新してください",
  E_STORE_CONFIRM: "世帯の一覧が古いため、削除していません（ほかの PC で顧客番号か見本の名前が変わった可能性があります）。一覧を開き直してから、もう一度削除してください",
  E_STORE_CONFLICT: "ほかの人（ほかのPC）がこの世帯を先に保存していました。上書きせず、今の内容はこのPCの中に残しました。どちらを残すか選んでください",
  E_STORE_READ_ONLY: "新しい版のアプリで保存された世帯のため、閲覧だけできます（保存はできません）",
  E_STORE_FORMAT_TOO_NEW: "新しい版のアプリで保存されたファイルです。アプリを更新してください",
  E_STORE_CORRUPT: "世帯ファイルを開けませんでした（壊れているか、書き換えられています）",
  E_STORE_NO_KEY: "この世帯の鍵がありません（削除した世帯の可能性があります）",
  E_STORE_NEEDS_RECOVERY: "復元キーを入れるまで、保存した世帯を開けません",
  E_STORE_KEYCHAIN: "OS の資格情報の保管庫を使えませんでした",
  E_STORE_IO: "ファイルの読み書きに失敗しました",
  E_STORE_DISK_FULL: "ディスクの空きが足りないため、保存できませんでした。不要なファイルを消して空きを作ってください（前に保存した内容はそのまま残っています。この画面の内容も消えていないので、世帯を閉じるときに保存し直せます）",
  E_STORE_FORMAT_UNKNOWN: "このアプリが知らない形式の版の世帯ファイルです（アプリを更新するか、提供元に問い合わせてください）",
  E_STORE_UNKNOWN_HOUSEHOLD: "この世帯が見つかりません（削除したか、ほかの PC で移した可能性があります）",
  E_STORE_BODY: "世帯の中身の形が合わないか、大きすぎます",
  E_STORE_NO_PREVIOUS: "直前の保存の内容は使えません（今のファイルが開けるか、直前の保存も開けません）",
  E_STORE_OFFICE_DATA_CORRUPT: "このPCの事務所データ（世帯の一覧と事務所の設定）を読めませんでした。毎日のバックアップから戻せます（世帯の中身はそのままです）",
  E_STORE_NO_BACKUP: "選んだバックアップは使えません（無いか、開けません）",
  ...OFFICE_MESSAGES,
};

export const storeMessage = (code: string) => STORE_MESSAGES[code] ?? `世帯の処理に失敗しました（${code}）`;

/**
 * 世帯を開く操作の失敗の文言（開く操作の言葉で出す。0011 の7）。開く操作に限らない符号（復元キー・新しい版・事務所の共有など）は、
 * ふだんの文言のまま
 */
const OPEN_MESSAGES: Record<string, string> = {
  E_STORE_CORRUPT: STORE_MESSAGES.E_STORE_CORRUPT as string,
  E_STORE_FORMAT_UNKNOWN: "このアプリが知らない形式の版の世帯ファイルのため、開けませんでした（アプリを更新するか、提供元に問い合わせてください）",
  E_STORE_BODY: "世帯ファイルの中身を読めなかったため、開けませんでした（壊れているか、書き換えられています）",
  E_BODY_SHAPE: "世帯ファイルの中身の形が合わないため、開けませんでした（壊れているか、書き換えられています）",
  E_STORE_UNKNOWN_HOUSEHOLD: "この世帯のファイルが見つからないため、開けませんでした（削除したか、ほかの PC で移した可能性があります）",
  E_STORE_IO: "世帯ファイルを読めなかったため、開けませんでした（ファイルの読み書きに失敗しました）",
};

export const openMessage = (code: string) => OPEN_MESSAGES[code] ?? STORE_MESSAGES[code] ?? `世帯を開けませんでした（${code}）`;

/** 見本に登録するときの「中身は架空です」の確認の文 */
export const FICTIONAL_CONFIRM = "中身は架空です（実在のお客さまの情報を入れていません）";

/** 区分を選ぶ欄の既定（新規 C。無ければ最初の区分。区分を使わないときは undefined） */
export const defaultCategory = (cats: readonly Category[]): string | undefined => (cats.some((c) => c.code === "C") ? "C" : cats[0]?.code);

/**
 * 区分の設定の画面（初めの「区分を使いますか？」の「使う」でも出る）の、区分の名前が出る場面の注意（0033 の追記 2026-12-04）。
 * 画面の題名（「世帯を開いていません」）ではなく、どんなときに出る画面かで言う（2026-12-04 利用者の指摘）。
 * 名前が出るのは、どの世帯も開いていないときの画面（新しい世帯の区分の欄）と「世帯を選ぶ」の一覧（区分の列・絞り込み・新しく作る／保存する／
 * 見本から作る／区分を変えるときの区分の欄・区分の欄）。上の帯・ヒアリングシートなどに出るのは顧客番号（記号だけ）なので入れない
 */
export const CATEGORY_NAME_NOTE = "区分の名前は、どの世帯も開いていないときの画面（世帯を閉じた後や、起動した直後）と、「世帯を選ぶ」の一覧（区分の列・新しく作るときの区分の欄）に出ます。面談でこれらの画面をお客さまに見せることがあるなら、見られても困らない名前にしてください。";

/** 初めの「区分を使いますか？」の、あとから変えられることの一文 */
export const CATEGORY_LATER = "あとから世帯の一覧の下の「区分を設定する」でいつでも変えられます。";

/** 見本にするときの一言（0182 の追記・0247 の6）: メモと面談の履歴と、お客さまから受け取った物の記録は外す */
export const SAMPLE_NOTES_TEXT = "メモと面談の履歴は外します（お客さまの記録を見本に残しません）。お客さまから受け取った物の記録（Web のヒアリングの答え・明細の取り込み・書類の読み取り）も外します。";

/** アプリに入っている見本から顧客を作るときの一言（0182 の追記）: 見本のメモ（例の文）は写さない */
export const APP_SAMPLE_MEMO_TEXT = "見本のメモ（例の文）は写しません";

/**
 * 見本を複製するときの指定（同じ家族の形・年代。名前に「（複製）」を付ける。前に付けた「（写し）」の名前はそのまま）。
 * 見本の名前は重ならない決まりなので（0247 の1）、taken（棚の見本とアプリの見本の名前）と重なれば「（複製2）」「（複製3）」…にする
 */
export function copyRequest(item: ShelfItem, taken: readonly string[] = []): SampleRequest | null {
  const used = new Set(taken.map(sampleNameKey));
  for (let n = 1; n < 1000; n++) {
    const tail = n === 1 ? "（複製）" : `（複製${n}）`;
    const name = `${[...(item.baseName ?? item.name)].slice(0, 40 - tail.length).join("").trimEnd()}${tail}`;
    if (!used.has(sampleNameKey(name))) return { family: item.family, age: item.age, name, traits: [...item.traits] };
  }
  return null;
}

/** 見本を複製するボタンの説明（見本の行の「ほかの操作」） */
export const COPY_SAMPLE_TITLE = "同じ家族の形・年代の新しい見本に複製します。メモと面談の履歴・お客さまから受け取った物の記録は複製しません";

/**
 * 行の「ほかの操作」: 押すと、すぐ下に操作が並ぶ（行の高さはそのぶん伸びる）。開くのは一覧の中で1つだけ（呼ぶ側が1つの状態で持つ）。
 * Esc（重ねた順の上の1つ。0239）と、外側を押すと閉じる。Esc で閉じたときは「ほかの操作」に選択を戻す。
 * 閉じている間も中の操作は描いておく（hidden。Tab では止まらない）
 */
function RowMore(p: { id: string; open: boolean; onOpen: (open: boolean) => void; children: ComponentChildren; [attr: `data-${string}`]: string }) {
  const { id, open, onOpen, children, ...rest } = p;
  const box = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEscClose(() => {
    onOpen(false);
    btn.current?.focus();
  }, open);
  useEffect(() => {
    if (!open) return undefined;
    // 押し終えたとき（click）に閉じる。押し始め（pointerdown）で閉じると、たたんだぶん下の行が上がり、押した物から外れてしまう
    const outside = (e: MouseEvent) => {
      if (box.current !== null && e.target instanceof Node && !box.current.contains(e.target)) onOpen(false);
    };
    document.addEventListener("click", outside, true);
    return () => document.removeEventListener("click", outside, true);
  }, [open, onOpen]);
  return (
    <span class="hh-more" ref={box} {...rest}>
      <button type="button" ref={btn} class={`link-btn hh-more-btn${open ? " on" : ""}`} aria-expanded={open} aria-controls={id} onClick={() => onOpen(!open)}>
        ほかの操作
      </button>
      <span class="hh-more-list" id={id} role="group" aria-label="ほかの操作" hidden={!open}>
        {children}
      </span>
    </span>
  );
}

export function CategorySelect(p: { categories: readonly Category[]; value: string | undefined; onChange: (v: string) => void; label: string }) {
  if (p.categories.length === 0) return null;
  return (
    <select class="hh-sel" value={p.value} aria-label={p.label} onChange={(e) => p.onChange((e.currentTarget as HTMLSelectElement).value)}>
      {p.categories.map((c) => (
        <option key={c.code} value={c.code}>
          {c.code} {c.name}
        </option>
      ))}
    </select>
  );
}

function TraitPicker(p: { value: readonly string[]; onChange: (v: string[]) => void; label: string }) {
  const extra = p.value.filter((t) => !SAMPLE_TRAITS.includes(t));
  return (
    <span class="hh-traits" role="group" aria-label={p.label}>
      {[...SAMPLE_TRAITS, ...extra].map((t) => {
        const on = p.value.includes(t);
        return (
          <button type="button" key={t} class={`hh-trait${on ? " on" : ""}`} aria-pressed={on} onClick={() => p.onChange(on ? p.value.filter((x) => x !== t) : [...p.value, t])}>
            {t}
          </button>
        );
      })}
    </span>
  );
}

/** 見本の家族の形・年代・名前・絞り込みの項目の欄 */
function SampleFields(p: { value: SampleRequest; onChange: (v: SampleRequest) => void; shapeFixed?: boolean }) {
  const v = p.value;
  return (
    <span class="hh-sample-fields">
      {p.shapeFixed === true ? null : (
        <>
          <label>
            家族の形{" "}
            <select class="hh-sel" value={v.family} onChange={(e) => p.onChange({ ...v, family: Number((e.currentTarget as HTMLSelectElement).value) })} data-sample-family>
              {FAMILY_SHAPES.map((f) => (
                <option key={f.n} value={f.n}>
                  {f.n} {f.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            本人の年代{" "}
            <select class="hh-sel" value={v.age} onChange={(e) => p.onChange({ ...v, age: Number((e.currentTarget as HTMLSelectElement).value) })} data-sample-age>
              {AGE_BANDS.map((a) => (
                <option key={a} value={a}>
                  {a} {ageBandName(a)}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <label>
        見本の名前 <input value={v.name} maxLength={40} onInput={(e) => p.onChange({ ...v, name: (e.currentTarget as HTMLInputElement).value })} data-sample-name />
      </label>
      <TraitPicker value={v.traits} onChange={(traits) => p.onChange({ ...v, traits })} label="見本の絞り込みの項目" />
    </span>
  );
}

/**
 * 区分の設定（足す・名前と記号を変える・使っていない区分を消す）と、通し番号の振り方（区分ごとに通し番号・区分をまたいで通し番号。0284）。
 * 振り方は区分があるときだけ選べる（区分を使わない形は1本）。初めの「区分を使いますか？」の「使う」でも同じ欄を出す。
 * 区分がまだ無いとき（初めの「使う」・区分を使っていなかった事務所が区分を設定し始めるとき）は既定の区分ごとに1からを選んでおき、
 * 区分があるときは今の振り方を選んでおく（欄の無い古いデータは区分をまたいで通し番号。0284 の追記）。
 * どちらの選択肢の下にも違いの説明を常に出す。「振り方を変えても…」は区分の設定の画面にだけ出す
 */
export function CategoryEditor(p: {
  categories: readonly Category[];
  inUse: ReadonlySet<string>;
  onSave: (edits: CategoryEdit[], serialMode?: SerialMode, moves?: CategoryMove[]) => Promise<string | null>;
  onClose: () => void;
  initial?: CategoryEdit[];
  saveLabel?: string;
  serialMode?: SerialMode;
  /** 区分の記号 → その区分の顧客の世帯の数（世帯が使っている区分を消すときの確認に出す。0284 の追記 2026-12-05） */
  counts?: Readonly<Record<string, number>>;
  onPreview?: (edits: CategoryEdit[], serialMode: SerialMode | undefined, moves: CategoryMove[]) => Promise<MovedNo[] | string>;
  /** 事務所で共有しているか（確認画面の文） */
  office?: boolean;
  /** 画面の確認用: 消すことにした区分（世帯の移し先を選ぶ欄を出した状態）と、区分を消す前の確認画面を出した状態で描く */
  initialRemoved?: { from: string; to: string | null }[];
  initialConfirm?: { rs: CategoryEdit[]; mode?: SerialMode; moves: CategoryMove[]; moved: MovedNo[] };
}) {
  const [rows, setRows] = useState<CategoryEdit[]>(p.initial ?? p.categories.filter((c) => !(p.initialRemoved ?? []).some((m) => m.from === c.code)).map((c) => ({ from: c.code, code: c.code, name: c.name })));
  const [mode, setMode] = useState<SerialMode>(editorSerialMode(p.categories, p.serialMode));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 世帯が使っていて消す区分（from は今の記号）と、選んだ移し先（残す区分の今の記号。まだ選んでいなければ null＝一番上の区分） */
  const [removed, setRemoved] = useState<{ from: string; to: string | null }[]>(p.initialRemoved ?? []);
  /** 区分を消す前の確認画面（本体の見込みの番号を出す） */
  const [confirm, setConfirm] = useState<{ rs: CategoryEdit[]; mode?: SerialMode; moves: CategoryMove[]; moved: MovedNo[] } | null>(p.initialConfirm ?? null);
  const change = (next: CategoryEdit[]) => {
    setRows(next);
    setConfirm(null);
  };
  const put = (i: number, r: Partial<CategoryEdit>) => change(rows.map((x, j) => (j === i ? { ...x, ...r } : x)));
  const countOf = (code: string) => p.counts?.[code] ?? 0;
  const original = (code: string): Category => p.categories.find((c) => c.code === code) ?? { code, name: code };
  /** 移し先にできる区分（今ある区分で、残すもの。新しく足す区分へは移せない） */
  const dests = rows.filter((r) => r.from !== undefined);
  const destOf = (m: { to: string | null }) => (dests.some((d) => d.from === m.to) ? (m.to as string) : (dests[0]?.from ?? null));
  const rowCategory = (from: string): Category => {
    const r = rows.find((x) => x.from === from);
    return r !== undefined ? { code: r.code.trim().toUpperCase() || from, name: r.name.trim() || original(from).name } : original(from);
  };
  const remove = (i: number) => {
    const r = rows[i];
    if (r?.from !== undefined && p.inUse.has(r.from)) setRemoved([...removed, { from: r.from, to: null }]);
    change(rows.filter((_, j) => j !== i));
  };
  const restore = (from: string) => {
    const c = original(from);
    setRemoved(removed.filter((m) => m.from !== from));
    change([...rows, { from, code: c.code, name: c.name }]);
  };
  const save = (rs: CategoryEdit[], sendMode: SerialMode | undefined, moves: CategoryMove[] | undefined) => {
    setBusy(true);
    void p.onSave(rs, sendMode, moves).then((err) => {
      setBusy(false);
      if (err === null) p.onClose();
      else {
        setError(err);
        setConfirm(null);
      }
    });
  };
  const confirmText =
    confirm === null
      ? null
      : categoryRemovalConfirm(
          confirm.moves.map((m) => ({ from: original(m.from), to: m.to !== undefined ? rowCategory(m.to) : null, count: m.count })),
          confirm.moved,
          confirm.rs.length === 0 ? (p.serialMode ?? "shared") : (confirm.mode ?? p.serialMode ?? "shared"),
          p.office === true,
        );
  return (
    <form
      class="hh-cats"
      data-category-editor
      onSubmit={(e) => {
        e.preventDefault();
        const rs = rows.map((r) => ({ ...r, code: r.code.trim().toUpperCase(), name: r.name.trim() }));
        if (rs.some((r) => !CATEGORY_CODE.test(r.code) || r.name === "" || r.name.length > 20) || new Set(rs.map((r) => r.code)).size !== rs.length) return setError(storeMessage("E_STORE_CATEGORY"));
        const sendMode = rs.length === 0 ? undefined : mode;
        if (removed.length === 0) return save(rs, sendMode, undefined);
        if (rs.length > 0 && dests.length === 0) return setError(NO_MOVE_DEST);
        const moves: CategoryMove[] = removed.map((m) => ({ from: m.from, ...(rs.length > 0 ? { to: destOf(m) as string } : {}), count: countOf(m.from) }));
        setError(null);
        setBusy(true);
        void (p.onPreview?.(rs, sendMode, moves) ?? Promise.resolve([] as MovedNo[])).then((moved) => {
          setBusy(false);
          if (typeof moved === "string") setError(moved);
          else setConfirm({ rs, mode: sendMode, moves, moved });
        });
      }}
    >
      <p class="pl-sub">
        区分の記号（英大文字1〜2字）は顧客番号の頭に付きます。記号を変えると、その区分の世帯の顧客番号の記号も付け替えます（通し番号はそのまま。自由な番号の世帯は付け替えません）。
        {p.initial !== undefined ? "" : p.categories.length === 0 ? `区分を使わずに付けた番号（0042 など）は区分なしのまま残ります。必要なら1件ずつ「区分を変える」で付けられます（${mode === "perCategory" ? "区分ごとに通し番号のときは、その区分の次の番号に変わります。前の番号でも探せます" : "通し番号は変わりません"}）。` : "世帯が使っている区分も消せます（消すときに、その区分の世帯の移し先を選びます）。区分をすべて消すと、区分を使わない形（番号は通し番号だけ）になり、世帯は区分なしの番号に戻ります。"}
      </p>
      <p class="pl-sub hh-cat-name-note" data-category-name-note>
        {CATEGORY_NAME_NOTE}
      </p>
      <table class="plan-list hh-cat-list">
        <thead>
          <tr>
            <th>記号</th>
            <th>名前</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>
                <input value={r.code} maxLength={2} size={3} aria-label="区分の記号" onInput={(e) => put(i, { code: (e.currentTarget as HTMLInputElement).value.toUpperCase() })} data-category-code={i} />
              </td>
              <td>
                <input value={r.name} maxLength={20} aria-label="区分の名前" onInput={(e) => put(i, { name: (e.currentTarget as HTMLInputElement).value })} data-category-name={i} />
              </td>
              <td>
                <button type="button" class="link-btn danger" onClick={() => remove(i)} data-category-remove={i}>
                  消す
                </button>
                {r.from !== undefined && p.inUse.has(r.from) ? <span class="pl-sub">世帯 {countOf(r.from)}件が使っています</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {removed.length > 0 ? (
        <div class="hh-cat-moves" data-category-moves>
          {removed.map((m) => {
            const c = original(m.from);
            const head = `「${c.code} ${c.name}」の世帯 ${countOf(m.from)}件`;
            return (
              <p key={m.from} class="hh-cat-move" data-category-move={m.from}>
                {rows.length === 0 ? (
                  <span>{head}は、区分なしの番号に戻します。</span>
                ) : dests.length === 0 ? (
                  <span class="hh-err">{head}の移し先がありません。{NO_MOVE_DEST}</span>
                ) : (
                  <label>
                    {head}を、どの区分へ移しますか？{" "}
                    <select
                      value={destOf(m) ?? ""}
                      onChange={(e) => {
                        const to = (e.currentTarget as HTMLSelectElement).value;
                        setRemoved(removed.map((x) => (x.from === m.from ? { ...x, to } : x)));
                        setConfirm(null);
                      }}
                      aria-label={`${c.code} ${c.name} の世帯の移し先`}
                      data-category-move-to={m.from}
                    >
                      {dests.map((d) => (
                        <option key={d.from} value={d.from}>
                          {d.code} {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}{" "}
                <button type="button" class="link-btn" onClick={() => restore(m.from)} data-category-move-cancel={m.from}>
                  消すのをやめる
                </button>
              </p>
            );
          })}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <fieldset class="hh-serial-mode" data-serial-mode>
          <legend>通し番号の振り方</legend>
          {SERIAL_MODES.map((m) => (
            <label key={m.mode} class="hh-serial-opt">
              <input type="radio" name="hh-serial-mode" value={m.mode} checked={mode === m.mode} onChange={() => setMode(m.mode)} data-serial-mode-option={m.mode} />
              <span>
                <span class="hh-serial-label">{m.label}</span>
                <span class="pl-sub hh-serial-note" data-serial-mode-note={m.mode}>
                  {m.note}
                </span>
              </span>
            </label>
          ))}
          {p.initial === undefined ? (
            <span class="pl-sub" data-serial-mode-later>
              {SERIAL_MODE_LATER}
            </span>
          ) : null}
        </fieldset>
      ) : null}
      <div class="hh-new">
        <button
          type="button"
          class="link-btn"
          onClick={(e) => {
            revealAdded(e.currentTarget);
            change([...rows, { code: "", name: "" }]);
          }}
          data-category-add
        >
          ＋ 区分を足す
        </button>
        {rows.length === 0 ? (
          <button type="button" class="link-btn" onClick={() => change(DEFAULT_CATEGORIES.map((c) => ({ code: c.code, name: c.name })))} data-category-defaults>
            A 顧問契約・B 単発相談・C 新規 を入れる
          </button>
        ) : null}
        <button type="submit" class="btn primary" disabled={busy || confirm !== null} data-category-save>
          {p.saveLabel ?? (rows.length === 0 ? "区分を使わないで保存" : "区分を保存")}
        </button>
        <button type="button" class="link-btn" onClick={p.onClose}>
          キャンセル
        </button>
        {error !== null ? <span class="hh-err">{error}</span> : null}
      </div>
      {confirm !== null && confirmText !== null ? (
        <div class="pl-confirm hh-cat-move-confirm" role="alert" data-category-move-confirm>
          <b>{CATEGORY_MOVE_QUESTION}</b>
          {confirmText.lines.map((l) => (
            <span key={l}>{l}</span>
          ))}
          {confirmText.examples.length > 0 ? (
            <span data-category-move-examples>
              番号の変わり方: {confirmText.examples.join("、")}
              {confirmText.more > 0 ? `、ほか ${confirmText.more}件` : ""}
            </span>
          ) : null}
          {confirmText.notes.map((l) => (
            <span key={l} class="pl-sub">
              {l}
            </span>
          ))}
          <span class="hh-new">
            <button type="button" class="btn primary" disabled={busy} onClick={() => save(confirm.rs, confirm.mode, confirm.moves)} data-category-move-go>
              移して区分を保存
            </button>
            <button type="button" class="link-btn" onClick={() => setConfirm(null)} data-category-move-back>
              戻る
            </button>
          </span>
        </div>
      ) : null}
    </form>
  );
}

/** 世帯が使っている区分を消すのに、移し先にできる今の区分が残っていないとき */
export const NO_MOVE_DEST = "移し先にする今の区分を1つ残してください（新しく足す区分へは移せません）。";

/** 削除の確認の問い（顧客の世帯・見本で同じ） */
export const DELETE_QUESTION = "本当に削除してよろしいですか？";

/**
 * 削除の確認（顧客の世帯・見本で同じ形）: 問いと「削除する」（危ない段）・「やめる」。名前や番号は打たせない（コピーして貼れず、迷う人がいるため。0013 の追記）。
 * 本体へ渡す確かめ（顧客番号・見本の名前）は、押した行の値を画面がそのまま渡す。「削除する」を押すまで何も消さない
 */
export function DeleteConfirm(p: { busy: boolean; error: string | null; onGo: () => void; onCancel: () => void; children?: ComponentChildren }) {
  return (
    <div class="pl-confirm hh-delete" role="alert" data-delete-confirm>
      <b>{DELETE_QUESTION}</b>
      {p.children !== undefined ? <span>{p.children}</span> : null}
      <button type="button" class="btn danger" disabled={p.busy} onClick={p.onGo} data-delete-go>
        削除する
      </button>
      <button type="button" class="link-btn" onClick={p.onCancel} data-delete-cancel>
        やめる
      </button>
      {p.error !== null ? <span class="hh-err">{p.error}</span> : null}
    </div>
  );
}

/** 見本の削除で本体へ渡す確かめ: 本体の名前（同じ出どころの2つ目の版は「（別の版）」を付けない名前。0247 の5） */
export const sampleDeleteName = (s: Pick<ShelfItem, "name" | "baseName">): string => s.baseName ?? s.name;

type RowForm =
  | { kind: "rename"; id: string; value: string; error: string | null }
  | { kind: "category"; id: string; value: string; error: string | null }
  | { kind: "delete"; id: string; error: string | null }
  | { kind: "sample"; id: string; value: SampleRequest; ok: boolean; error: string | null }
  | { kind: "client"; id: string; value: boolean; error: string | null };

export function HouseholdPanel(p: HouseholdPanelProps) {
  const [tab, setTab] = useState<HouseholdTab>(p.initialTab ?? "customers");
  const [form, setForm] = useState<RowForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState("");
  const [editCats, setEditCats] = useState(false);
  const [newCat, setNewCat] = useState(defaultCategory(p.categories));
  /** 初めの「区分を使いますか？」: 「使う」を押したら、既定の区分をその場で直せる欄を出す */
  const [choosing, setChoosing] = useState(false);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const useCats = p.categories.length > 0;
  const decided = p.categoriesDecided !== false;
  // 区分の一覧が変わったら（使う・使わないを決めた・区分を消した）、新しい世帯の区分の既定を合わせる
  useEffect(() => {
    if (newCat === undefined || !p.categories.some((c) => c.code === newCat)) setNewCat(defaultCategory(p.categories));
  }, [p.categories]);
  // 見本の棚の絞り込みと操作
  const [shelfFamily, setShelfFamily] = useState(0);
  const [shelfAge, setShelfAge] = useState(0);
  const [shelfTraits, setShelfTraits] = useState<string[]>([]);
  const [shelfName, setShelfName] = useState("");
  const [fromSample, setFromSample] = useState<{ item: ShelfItem; category: string | undefined } | null>(null);
  const [sampleEdit, setSampleEdit] = useState<{ id: string; name: string; traits: string[]; family: number; age: number; error: string | null } | null>(null);
  const [sampleDelete, setSampleDelete] = useState<{ id: string; error: string | null } | null>(null);
  /** 「ほかの操作」を開いている行（一覧の中で1つだけ。顧客は `c:<内部ID>`、見本は `s:<app|own>-<ID>`） */
  const [more, setMore] = useState<string | null>(p.initialMore ?? null);
  const moreOf = (key: string) => ({ id: `hh-more-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`, open: more === key, onOpen: (open: boolean) => setMore(open ? key : null) });
  /** 「ほかの操作」の中の操作を選んだら、たたんでから進める */
  const pick = (fn: () => void) => () => {
    setMore(null);
    fn();
  };
  /** アプリの見本を削除する確認を出している行（0247 の 2026-12-03 の追記） */
  const [removing, setRemoving] = useState<{ id: string; busy: boolean; error: string | null } | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const switchTab = (t: HouseholdTab) => {
    setMore(null);
    setTab(t);
  };

  useEscClose(p.onClose);

  const ready = p.status?.state === "ready" && p.unavailable === null;
  const shared = p.officeState === "member";
  /** 1人で複数の PC の同期フォルダ: 「人」ではなく「PC」の言葉で出す（0024） */
  const personal = p.usage === "personal";
  // 一覧に出す通知（鍵が無い・PC の中だけで復元キーを保管していないは、この下と帯の案内で出すので除く）
  const notices = (p.storageNotices ?? []).filter((n) => n.kind !== "needsRecovery" && !(n.kind === "recoveryNotKept" && n.scope === "local"));
  const storageLabel = storageText(p.officeState, personal);
  const shown = filterCustomers(p.list, query, catFilter);
  const inUse = new Set(p.list.flatMap((h) => (h.category !== undefined ? [h.category] : [])));
  /** 区分ごとの顧客の世帯の数（世帯が使っている区分を消すときの確認に出す。本体も保存するときに同じ数か確認する。0284 の追記） */
  const counts: Record<string, number> = {};
  for (const h of p.list) if (h.category !== undefined && h.sample === undefined) counts[h.category] = (counts[h.category] ?? 0) + 1;
  const shelf = filterShelf(p.shelf, { family: shelfFamily, age: shelfAge, traits: shelfTraits, name: shelfName });
  /** 見本の種類の見出し（セットの名前と、自分で作った見本。出ている種類が2つ以上のときだけ出す。0247 の2） */
  const shelfHeadings: Record<string, string> = { ...Object.fromEntries(SAMPLE_SETS.map((set) => [set.id, set.name])), [OWN_GROUP]: ownSampleHeading(shared && !personal) };
  const sections = shelfSections(shelf, shelfHeadings);
  /** 行の操作の共通の流れ（失敗したら、その欄に理由を出す） */
  const run = (f: RowForm, fn: () => Promise<string | null>) => {
    setBusy(true);
    void fn().then((err) => {
      setBusy(false);
      if (err === null) setForm(null);
      else setForm({ ...f, error: err });
    });
  };

  const rowForm = (h: StoredHousehold) => {
    if (form === null || form.id !== h.id) return null;
    const cancel = (
      <button type="button" class="link-btn" onClick={() => setForm(null)}>
        キャンセル
      </button>
    );
    const err = form.error !== null ? <span class="hh-err">{form.error}</span> : null;
    switch (form.kind) {
      case "rename":
        return (
          <form
            class="pl-edit"
            onSubmit={(e) => {
              e.preventDefault();
              const v = form.value.trim();
              if (!CUSTOMER_NO.test(v)) return setForm({ ...form, error: storeMessage("E_STORE_CUSTOMER_NO") });
              run(form, () => p.onRename(h.id, v));
            }}
          >
            <input value={form.value} maxLength={16} aria-label="新しい顧客番号" onInput={(e) => setForm({ ...form, value: (e.currentTarget as HTMLInputElement).value, error: null })} data-rename-input />
            <button type="submit" class="btn" disabled={busy}>
              変える
            </button>
            {cancel}
            <span class="pl-sub">{useCats ? "区分の記号＋通し番号（A0042）、関係する世帯は枝番（A0042-1・A0042-C）。" : "通し番号（0042）、関係する世帯は枝番（0042-1・0042-C）。"}ほかの形は自由な番号として持ちます。英数字・ハイフン・下線の16字まで。お名前は入れないでください</span>
            {err}
          </form>
        );
      case "category":
        return (
          <form
            class="pl-edit"
            onSubmit={(e) => {
              e.preventDefault();
              run(form, () => p.onSetCategory(h.id, form.value));
            }}
          >
            <CategorySelect categories={p.categories} value={form.value} onChange={(v) => setForm({ ...form, value: v, error: null })} label="新しい区分" />
            <button type="submit" class="btn" disabled={busy} data-set-category>
              変える
            </button>
            {cancel}
            <span class="pl-sub" data-category-change-text>{categoryChangeText(h, form.value, p.serialMode, p.nextNumbers)}</span>
            {err}
          </form>
        );
      case "sample":
        return (
          <form
            class="pl-confirm hh-make-sample"
            onSubmit={(e) => {
              e.preventDefault();
              run(form, () => p.onMakeSample(h.id, { ...form.value, name: form.value.name.trim() }));
            }}
            data-make-sample-form
          >
            <span>見本の棚へ移します。顧客番号（{h.customerNo}）は外れます。外れた通し番号は使い回しません。見本の名前は、ほかの見本と重ならない名前にしてください。</span>
            <span class="pl-sub" data-make-sample-notes>{SAMPLE_NOTES_TEXT}</span>
            <SampleFields value={form.value} onChange={(v) => setForm({ ...form, value: v, error: null })} />
            <label class="hh-fictional">
              <input type="checkbox" checked={form.ok} onChange={(e) => setForm({ ...form, ok: (e.currentTarget as HTMLInputElement).checked })} data-fictional-confirm />
              {FICTIONAL_CONFIRM}
            </label>
            <button type="submit" class="btn" disabled={busy || !form.ok || form.value.name.trim() === ""} data-make-sample-go>
              見本に登録する
            </button>
            {cancel}
            {err}
          </form>
        );
      case "client":
        return (
          <form
            class="pl-confirm hh-make-client"
            onSubmit={(e) => {
              e.preventDefault();
              const go = p.onMakeClient;
              if (go !== undefined) run(form, () => go(h.id));
            }}
            data-make-client-form
          >
            <span>{MAKE_CLIENT_TEXT}</span>
            <label>
              <input type="checkbox" checked={form.value} onChange={(e) => setForm({ ...form, value: (e.currentTarget as HTMLInputElement).checked, error: null })} data-make-client-confirm />
              架空の世帯には戻せないことを確認しました
            </label>
            <button type="submit" class="btn" disabled={busy || !form.value} data-make-client-go>
              お客さまの世帯にする
            </button>
            {cancel}
            {err}
          </form>
        );
      case "delete":
        return (
          <DeleteConfirm busy={busy} error={form.error} onGo={() => run(form, () => p.onDelete(h.id, h.customerNo))} onCancel={() => setForm(null)}>
            世帯ファイル・直前の世代・アプリのバックアップの写しを消し、この世帯の鍵を消します。元に戻せません。
            アプリのバックアップからも完全に読めなくなるのは30日後です。同期サービスの版の履歴や、ご自分で取ったバックアップはアプリから消せません。
            書き出したファイル（提案書の PDF・ヒアリングシート・持ち帰り用のレポート・保存した書類など）も、ご自分で消してください。
          </DeleteConfirm>
        );
    }
  };

  const customers = (
    <>
      {p.unsavedTitle !== null && ready ? (
        <div class="hh-unsaved">
          <span>いま開いている「{p.unsavedTitle}」は保存していません。</span>
          <CategorySelect categories={p.categories} value={newCat} onChange={setNewCat} label="保存するときの区分" />
          <button type="button" class="btn small primary" onClick={() => p.onSaveCurrent(newCat)} data-save-current>
            この世帯を保存して使う
          </button>
        </div>
      ) : null}
      {ready && !decided ? (
        <div class="hh-choice" data-category-choice>
          <h3 class="hh-h">区分を使いますか？</h3>
          <p>
            顧客番号の頭に区分の記号を付けると、番号を見ただけで顧問契約・単発相談・新規の別が分かります（例 A0042・C0043）。使わないときは通し番号だけです（例 0042）。
          </p>
          <p class="hh-choice-later" data-category-later>
            {CATEGORY_LATER}
          </p>
          {choosing ? (
            <CategoryEditor categories={[]} inUse={new Set()} initial={DEFAULT_CATEGORIES.map((c) => ({ code: c.code, name: c.name }))} saveLabel="この区分で始める" onSave={p.onSaveCategories} onClose={() => setChoosing(false)} />
          ) : (
            <div class="hh-new">
              <button type="button" class="btn primary" onClick={() => setChoosing(true)} data-category-choice-use>
                使う（A 顧問契約・B 単発相談・C 新規）
              </button>
              <button
                type="button"
                class="btn"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void p.onSaveCategories([]).then((err) => {
                    setBusy(false);
                    setChoiceError(err);
                  });
                }}
                data-category-choice-none
              >
                使わない（通し番号だけ）
              </button>
              {choiceError !== null ? <span class="hh-err">{choiceError}</span> : null}
            </div>
          )}
        </div>
      ) : null}
      {ready ? (
        <>
          <h3 class="hh-h">顧客の世帯（{p.list.length}）</h3>
          {p.list.length === 0 ? <p class="in-note">まだありません。下の「新しく作る」か、「見本」の一覧の「この見本をもとに世帯を作る」から始めてください。</p> : null}
          {p.list.length > 0 ? (
            <div class="hh-tools">
              <label>
                番号で探す{" "}
                <input type="search" value={query} placeholder={useCats ? "例: 42、C0042" : "例: 42、0042"} onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} data-household-search />
              </label>
              {useCats ? (
              <label>
                区分{" "}
                <select class="hh-sel" value={catFilter} onChange={(e) => setCatFilter((e.currentTarget as HTMLSelectElement).value)} data-category-filter>
                  <option value="">すべて</option>
                  {p.categories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} {c.name}
                    </option>
                  ))}
                  <option value={NO_CATEGORY}>区分なし</option>
                </select>
              </label>
              ) : null}
              {query !== "" || catFilter !== "" ? <span class="pl-sub">{shown.length}件</span> : null}
            </div>
          ) : null}
          {p.aiBulk !== undefined && shown.length > 0 ? p.aiBulk(shown) : null}
          {shown.length > 0 ? (
            <div class="plan-list-wrap">
              <table class="plan-list hh-list">
                <thead>
                  <tr>
                    <th>顧客番号</th>
                    {useCats ? <th>区分</th> : null}
                    <th>家族</th>
                    <th>最後に保存</th>
                    {shared ? <th>{personal ? "最後に直したPC" : "最後に直した人"}</th> : null}
                    {shared ? <th>{personal ? "開いているPC" : "開いている人"}</th> : null}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((h) => (
                    <tr key={h.id} class={h.id === p.currentId ? "sel" : ""} data-household-row={h.customerNo}>
                      <td>
                        {h.id === p.currentId ? (
                          <b>{h.customerNo}</b>
                        ) : (
                          <button type="button" class="hh-no-btn" onClick={() => p.onOpen(h.id)} title="この世帯を開く" data-open-household-no={h.customerNo}>
                            {h.customerNo}
                          </button>
                        )}
                        {h.serial === undefined || h.fictional === true ? (
                          <div class="hh-tags">
                            {h.fictional === true ? (
                              <span class="pl-tag hh-fictional-tag" title="AIの候補から作った架空の世帯（お客さまの世帯ではありません。同意の記録が無くても AI と共有できます）" data-household-fictional={h.customerNo}>
                                架空
                              </span>
                            ) : null}
                            {h.serial === undefined ? (
                              <span class="pl-tag hh-free" title={useCats ? "区分の記号＋通し番号の形でない番号（区分を変えても付け替えません）" : "通し番号の形でない番号"}>
                                自由な番号
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                        {h.formerNos !== undefined && h.formerNos.length > 0 ? (
                          <div class="pl-sub hh-former" title="区分を変える前の番号（この番号でも探せます）" data-household-former={h.formerNos.join(" ")}>
                            前の番号 {h.formerNos.join("・")}
                          </div>
                        ) : null}
                        {h.forks > 0 ? (
                          <button type="button" class="link-btn danger hh-fork" onClick={() => p.onForks?.(h.id)} data-household-forks={h.forks}>
                            同期の衝突の写しがあります
                            <PopIcon />
                          </button>
                        ) : null}
                      </td>
                      {useCats ? <td data-household-category={h.category ?? ""}>{categoryText(p.categories, h.category)}</td> : null}
                      <td class="hh-wrap">
                        {((x) => (
                          <>
                            {x.family || "—"}
                            {/* Web のヒアリングの印（保存したときの印。開いている世帯は今の印。0192） */}
                            {(h.id === p.currentId && p.currentMark !== undefined ? p.currentMark : x.mark) !== null ? (
                              <span class="pl-tag hh-hearing" data-household-hearing>
                                {h.id === p.currentId && p.currentMark !== undefined ? p.currentMark : x.mark}
                              </span>
                            ) : null}
                          </>
                        ))(splitSummary(h.summary))}
                      </td>
                      <td class="num">{listDateTime(h.updatedAt, "")}</td>
                      {shared ? <td data-household-editor>{h.updatedBy ?? "—"}</td> : null}
                      {shared ? (
                        <td class="hh-wrap" data-household-presence={h.openBy.length}>
                          {h.openBy.length === 0 ? (
                            "—"
                          ) : (
                            <span class="hh-presence">
                              {h.openBy.map((o) => (personal ? `「${o.name}」（${sinceText(o.since)}）` : `${o.name}さん（${sinceText(o.since)}）`)).join("、")}
                            </span>
                          )}
                        </td>
                      ) : null}
                      <td>
                        {rowForm(h) ?? (
                          <div class="pl-ops hh-ops">
                            {h.id !== p.currentId ? (
                              <button type="button" class="btn small hh-open" onClick={() => p.onOpen(h.id)} data-open-household={h.customerNo}>
                                開く
                              </button>
                            ) : (
                              <span class="hh-open hh-open-now" data-household-current>
                                開いています
                              </span>
                            )}
                            <RowMore {...moreOf(`c:${h.id}`)} data-household-more={h.customerNo}>
                              {useCats ? (
                                <button type="button" class="link-btn" onClick={pick(() => setForm({ kind: "category", id: h.id, value: h.category ?? defaultCategory(p.categories) ?? "", error: null }))} data-change-category={h.customerNo}>
                                  区分を変える
                                </button>
                              ) : null}
                              <button type="button" class="link-btn" onClick={pick(() => setForm({ kind: "rename", id: h.id, value: h.customerNo, error: null }))} data-rename-household={h.customerNo}>
                                顧客番号を変える
                              </button>
                              {h.serial === undefined ? (
                                <button type="button" class="link-btn" onClick={pick(() => run({ kind: "rename", id: h.id, value: h.customerNo, error: null }, () => p.onAssignSerial(h.id)))} title={useCats ? "区分の記号＋新しい通し番号に付け替えます（元の番号には戻りません）" : "新しい通し番号に付け替えます（元の番号には戻りません）"} data-assign-serial={h.customerNo}>
                                  通し番号を付ける
                                </button>
                              ) : null}
                              {h.fictional === true && p.onMakeClient !== undefined ? (
                                <button type="button" class="link-btn" onClick={pick(() => setForm({ kind: "client", id: h.id, value: false, error: null }))} data-make-client={h.customerNo}>
                                  お客さまの世帯にする
                                </button>
                              ) : null}
                              <button type="button" class="link-btn" onClick={pick(() => setForm({ kind: "sample", id: h.id, value: { ...(h.id === p.currentId && p.currentShape !== null ? p.currentShape : { family: 3, age: 4 }), name: "", traits: [] }, ok: false, error: null }))} data-make-sample={h.customerNo}>
                                見本に登録
                              </button>
                              <button type="button" class="link-btn danger" onClick={pick(() => setForm({ kind: "delete", id: h.id, error: null }))} data-delete-household={h.customerNo}>
                                削除
                              </button>
                            </RowMore>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : p.list.length > 0 ? (
            <p class="in-note">該当する世帯がありません。</p>
          ) : null}
          {p.status !== null && p.status.deletionsPending > 0 ? (
            <p class="in-note">削除した世帯が {p.status.deletionsPending}件 あります。アプリのバックアップからも読めなくなるまで、削除の日から30日かかります。</p>
          ) : null}
          {decided ? (
            <>
          <h3 class="hh-h">新しく作る</h3>
          <div class="hh-new">
            <CategorySelect categories={p.categories} value={newCat} onChange={setNewCat} label="新しい世帯の区分" />
            <button type="button" class="btn" onClick={() => p.onCreate(newCat)} data-create-blank>
              新規作成
            </button>
            <button type="button" class="link-btn" onClick={() => switchTab("samples")}>
              見本から作る
            </button>
            <span class="pl-sub">{!useCats ? "顧客番号は通し番号で自動で付きます（例 0042）。" : p.serialMode === "perCategory" ? "顧客番号は「区分の記号＋通し番号」で自動で付きます（例 C0042。区分ごとに通し番号）。区分を変えると、その区分の次の番号に変わります（前の番号でも探せます）。" : "顧客番号は「区分の記号＋通し番号」で自動で付きます（例 C0042。区分をまたいで通し番号）。区分を変えても数字はそのままです。"}</span>
          </div>
          <h3 class="hh-h">区分</h3>
          {editCats ? (
            <CategoryEditor categories={p.categories} inUse={inUse} counts={counts} serialMode={p.serialMode} onSave={p.onSaveCategories} onPreview={p.onPreviewCategories} office={shared} onClose={() => setEditCats(false)} />
          ) : (
            <div class="hh-new">
              <span class="pl-sub" data-category-list>
                {useCats ? `${p.categories.map((c) => `${c.code} ${c.name}`).join("・")}（${serialModeName(p.serialMode)}）` : "区分を使っていません（番号は通し番号だけ）"}
              </span>
              <button type="button" class="link-btn" onClick={() => setEditCats(true)} data-edit-categories>
                区分を設定する
              </button>
            </div>
          )}
            </>
          ) : null}
        </>
      ) : null}
    </>
  );

  const sampleOps = (s: ShelfItem, isCurrent: boolean) => {
    if (s.kind === "app" && removing?.id === s.id && p.onRemoveSample !== undefined) {
      const remove = p.onRemoveSample;
      return (
        <RemoveSampleConfirm
          id={s.id}
          edited={s.edited !== undefined}
          busy={removing.busy}
          error={removing.error}
          onRemove={() => {
            setRemoving({ ...removing, busy: true, error: null });
            void remove(s).then((err) => setRemoving(err === null ? null : { id: s.id, busy: false, error: err }));
          }}
          onCancel={() => setRemoving(null)}
        />
      );
    }
    if (fromSample?.item.id === s.id)
      return (
        <form
          class="pl-edit"
          onSubmit={(e) => {
            e.preventDefault();
            setFromSample(null);
            p.onCustomerFromSample(s, fromSample.category);
          }}
        >
          <CategorySelect categories={p.categories} value={fromSample.category} onChange={(v) => setFromSample({ ...fromSample, category: v })} label="作る世帯の区分" />
          <button type="submit" class="btn primary" data-customer-from-sample-go>
            世帯を作る
          </button>
          <button type="button" class="link-btn" onClick={() => setFromSample(null)}>
            キャンセル
          </button>
          <span class="pl-sub">新しい顧客番号を付けた世帯を作ります。見本は変わりません{s.kind === "app" ? `。${APP_SAMPLE_MEMO_TEXT}` : ""}</span>
        </form>
      );
    if (sampleDelete?.id === s.id)
      return (
        <DeleteConfirm
          busy={busy}
          error={sampleDelete.error}
          onGo={() => {
            setBusy(true);
            void p.onDelete(s.id, sampleDeleteName(s)).then((err) => {
              setBusy(false);
              if (err === null) setSampleDelete(null);
              else setSampleDelete({ ...sampleDelete, error: err });
            });
          }}
          onCancel={() => setSampleDelete(null)}
        />
      );
    return (
      <div class="pl-ops hh-ops">
        {!isCurrent ? (
          <button type="button" class="btn small hh-open" onClick={() => p.onOpenSample(s)} data-open-sample={s.id}>
            開く
          </button>
        ) : (
          <span class="hh-open hh-open-now" data-sample-current>
            開いています
          </span>
        )}
        {ready ? (
          <button type="button" class="link-btn" onClick={pick(() => setFromSample({ item: s, category: defaultCategory(p.categories) }))} data-customer-from-sample={s.id}>
            この見本をもとに世帯を作る
          </button>
        ) : null}
        {ready || s.kind === "own" ? (
          <RowMore {...moreOf(`s:${s.kind}-${s.id}`)} data-sample-more={s.id}>
            {ready ? (
              <button type="button" class="link-btn" onClick={pick(() => p.onCopySample(s))} title={COPY_SAMPLE_TITLE} data-copy-sample={s.id}>
                複製する
              </button>
            ) : null}
            {ready && s.changed === true && p.onResetSample !== undefined ? (
              <button type="button" class="link-btn danger" onClick={pick(() => p.onResetSample?.(s))} data-reset-sample={s.id}>
                最初の状態に戻す
              </button>
            ) : null}
            {ready && s.kind === "own" && s.versionOf === undefined && s.changed === true && p.onSetSampleInitial !== undefined ? (
              <button type="button" class="link-btn" onClick={pick(() => p.onSetSampleInitial?.(s))} data-set-sample-initial={s.id}>
                今の状態を最初の状態にする
              </button>
            ) : null}
            {ready && s.kind === "app" && p.onRemoveSample !== undefined ? (
              <button type="button" class="link-btn danger" onClick={pick(() => setRemoving({ id: s.id, busy: false, error: null }))} data-remove-sample={s.id}>
                削除
              </button>
            ) : null}
            {s.kind === "own" ? (
              <>
                {s.versionOf === undefined ? (
                  <button type="button" class="link-btn" onClick={pick(() => setSampleEdit({ id: s.id, name: s.name, traits: [...s.traits], family: s.family, age: s.age, error: null }))} data-edit-sample={s.id}>
                    名前と項目を直す
                  </button>
                ) : null}
                <button type="button" class="link-btn danger" onClick={pick(() => setSampleDelete({ id: s.id, error: null }))} data-delete-sample={s.id}>
                  削除
                </button>
              </>
            ) : null}
          </RowMore>
        ) : null}
      </div>
    );
  };

  const samples = (
    <>
      <p class="pl-sub hh-shelf-note">
        見本は架空の世帯です。顧客番号を持たず、顧客の一覧には出ません。どの見本も、開いて数字を変えると、変えた内容はその見本に残ります（元の内容に戻すときは「最初の状態に戻す」）。
        {shared && !personal ? "はじめから入っている見本を直した内容は、事務所の全員に同じものが出ます。" : ""}
        {shared && !personal ? "事務所" : "自分"}で作った見本は、名前・家族の形・項目も直せます。
      </p>
      {p.editableNotice !== undefined && p.editableNotice !== null ? (
        <p class="rp-note hh-editable-notice" role="status" data-sample-editable-notice>
          {SAMPLE_EDITABLE_NOTICE}
          <button type="button" class="link-btn" onClick={p.editableNotice} data-sample-editable-close>
            閉じる
          </button>
        </p>
      ) : null}
      <div class="hh-tools">
        <label>
          名前で探す{" "}
          <input type="search" value={shelfName} placeholder="名前の一部" onInput={(e) => setShelfName((e.currentTarget as HTMLInputElement).value)} data-shelf-name />
        </label>
        <label>
          家族の形{" "}
          <select class="hh-sel" value={shelfFamily} onChange={(e) => setShelfFamily(Number((e.currentTarget as HTMLSelectElement).value))} data-shelf-family>
            <option value={0}>すべて</option>
            {FAMILY_SHAPES.map((f) => (
              <option key={f.n} value={f.n}>
                {f.n} {f.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          本人の年代{" "}
          <select class="hh-sel" value={shelfAge} onChange={(e) => setShelfAge(Number((e.currentTarget as HTMLSelectElement).value))} data-shelf-age>
            <option value={0}>すべて</option>
            {AGE_BANDS.map((a) => (
              <option key={a} value={a}>
                {ageBandName(a)}
              </option>
            ))}
          </select>
        </label>
        <TraitPicker value={shelfTraits} onChange={setShelfTraits} label="項目で絞り込む" />
      </div>
      {shelf.length === 0 ? <p class="in-note">該当する見本がありません。</p> : null}
      {shelf.length > 0 ? (
        <div class="plan-list-wrap">
          <table class="plan-list hh-list hh-shelf">
            <thead>
              <tr>
                <th>名前</th>
                <th>家族・年代</th>
                <th>項目</th>
                <th />
              </tr>
            </thead>
            {sections.map((sec) => (
              <tbody key={sec.group} data-shelf-group={sec.group}>
                {sec.heading !== null ? (
                  <tr class="hh-group">
                    <th colSpan={4} scope="colgroup" data-shelf-heading>
                      {sec.heading}
                    </th>
                  </tr>
                ) : null}
                {sec.items.map((s) => {
                  const isCurrent = p.currentSample === s.id;
                  return (
                    <tr key={`${s.kind}-${s.id}`} class={isCurrent ? "sel" : ""} data-sample-row={s.id} {...(s.edited !== undefined ? { "data-sample-edited": s.edited.id } : {})}>
                      <td class="hh-wrap">
                        {sampleEdit?.id === s.id ? (
                          <form
                            class="pl-edit"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const name = sampleEdit.name.trim();
                              if (name === "") return setSampleEdit({ ...sampleEdit, error: storeMessage("E_STORE_SAMPLE") });
                              setBusy(true);
                              void p.onUpdateSample(s.id, name, sampleEdit.traits, sampleEdit.family, sampleEdit.age).then((err) => {
                                setBusy(false);
                                if (err === null) setSampleEdit(null);
                                else setSampleEdit({ ...sampleEdit, error: err });
                              });
                            }}
                          >
                            <SampleFields value={{ family: sampleEdit.family, age: sampleEdit.age, name: sampleEdit.name, traits: sampleEdit.traits }} onChange={(v) => setSampleEdit({ ...sampleEdit, name: v.name, traits: v.traits, family: v.family, age: v.age, error: null })} />
                            <button type="submit" class="btn" disabled={busy}>
                              直す
                            </button>
                            <button type="button" class="link-btn" onClick={() => setSampleEdit(null)}>
                              キャンセル
                            </button>
                            {sampleEdit.error !== null ? <span class="hh-err">{sampleEdit.error}</span> : null}
                          </form>
                        ) : (
                          <>
                            <span data-sample-name-cell>{s.name}</span>
                            {s.edited !== undefined || (s.kind === "own" && s.versionOf === undefined && s.changed === true) ? (
                              <span class="hh-tag hh-changed" data-sample-changed>
                                {SAMPLE_CHANGED_MARK}
                              </span>
                            ) : null}
                            {s.edited?.stale === true ? (
                              <span class="pl-sub hh-stale" data-sample-stale>
                                {SAMPLE_STALE_TEXT}
                              </span>
                            ) : null}
                          </>
                        )}
                      </td>
                      <td class="hh-nowrap">{shapeText(s.family, s.age)}</td>
                      <td>
                        <span class="hh-tags">
                          {s.traits.map((t) => (
                            <span key={t} class="hh-tag">
                              {t}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td>{sampleOps(s, isCurrent)}</td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      ) : null}
      {ready && (p.removedCount ?? 0) > 0 && p.onRestoreRemoved !== undefined ? (
        <p class="hh-restore-removed" data-restore-removed-row>
          <button
            type="button"
            class="link-btn"
            disabled={busy}
            onClick={() => {
              const restore = p.onRestoreRemoved;
              if (restore === undefined) return;
              setBusy(true);
              setRestoreError(null);
              void restore().then((err) => {
                setBusy(false);
                setRestoreError(err);
              });
            }}
            data-restore-removed
          >
            {RESTORE_REMOVED_LABEL}
          </button>
          <span class="pl-sub">削除した{p.removedCount}件を、最初の状態で一覧に戻します</span>
          {restoreError !== null ? <span class="hh-err">{restoreError}</span> : null}
        </p>
      ) : null}
      <p class="pl-sub">自分で作った世帯を見本にするときは、「顧客」の一覧の行の「ほかの操作」の「見本に登録」から（中身が架空であることを確認します）。</p>
    </>
  );

  return (
    <section class="card hh-panel" aria-label="世帯の一覧" data-household-panel>
      <div class="card-h hh-head">
        <h2 id="hh-title">世帯を選ぶ</h2>
        <span class="aside">{shared ? (personal ? "世帯ごとに暗号化して、同期フォルダに自動で保存します（2台のPCで使えます）" : "世帯ごとに暗号化して、事務所の共有フォルダに自動で保存します") : "世帯ごとに暗号化して、このPCのアプリのデータの場所に自動で保存します"}</span>
        <CloseX onClose={p.onClose} what="世帯の一覧" data-household-close />
      </div>
      {p.now}
      <div class="tabs hh-tabs" role="tablist" aria-label="世帯の一覧の切り替え">
        <button type="button" role="tab" aria-selected={tab === "customers"} class={tab === "customers" ? "on" : ""} onClick={() => switchTab("customers")} data-hh-tab="customers">
          顧客（{p.list.length}）
        </button>
        <button type="button" role="tab" aria-selected={tab === "samples"} class={tab === "samples" ? "on" : ""} onClick={() => switchTab("samples")} data-hh-tab="samples">
          見本（{p.shelf.length}）
        </button>
      </div>
      {p.unavailable !== null ? (
        <p class="hh-warn">
          {p.unavailable}
          {p.onBackups != null ? (
            <>
              {" "}
              <button type="button" class="btn" onClick={p.onBackups} data-hh-backups>
                毎日のバックアップから戻す…
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {notices.length > 0 ? (
        <ul class="sp-notices" data-household-notices>
          {notices.map((n) => (
            <li key={`${n.kind}-${n.at ?? ""}`} class={`sp-n-${n.level}`}>
              {storageNoticeText(n)}
              {p.onStorage !== undefined && personal ? (
                <button type="button" class="link-btn" onClick={p.onStorage}>
                  保存先を開く
                  <PopIcon />
                </button>
              ) : p.onOffice !== undefined && n.scope === "office" ? (
                <button type="button" class="link-btn" onClick={p.onOffice}>
                  事務所の共有を開く
                  <PopIcon />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {p.error !== null ? (
        <p class="hh-warn" role="alert">
          {p.error}
        </p>
      ) : null}
      {p.status?.state === "needsRecovery" ? (
        <p class="hh-warn">
          この PC の資格情報の保管庫に、事務所の鍵が見つかりません。
          <button type="button" class="link-btn" onClick={p.onRecovery}>
            復元キーを入れる
            <PopIcon />
          </button>
        </p>
      ) : null}
      {tab === "customers" ? customers : samples}
      <div class="hh-foot">
        <button type="button" class="link-btn" onClick={p.onRecovery} data-open-recovery>
          復元キー
          <PopIcon />
        </button>
        {p.status?.state === "ready" ? <span class="pl-sub">{p.status.recoveryAcknowledged ? "復元キーは保管済みです" : "復元キーをまだ保管していません"}</span> : null}
        {p.onStorage !== undefined ? (
          <>
            <button type="button" class="link-btn" onClick={p.onStorage} data-open-storage>
              保存先
              <PopIcon />
            </button>
            <span class="pl-sub" data-storage-label>{storageLabel}</span>
          </>
        ) : null}
        {p.onOffice !== undefined ? (
          <>
            <button type="button" class="link-btn" onClick={p.onOffice} data-open-office>
              事務所の共有
              <PopIcon />
            </button>
            <span class="pl-sub">{officeShareText(p.officeState, personal)}</span>
          </>
        ) : null}
        {p.onOfficeDefaults !== undefined ? (
          <>
            <button type="button" class="link-btn" onClick={p.onOfficeDefaults} data-open-office-defaults>
              事務所の既定値
              <PopIcon />
            </button>
            <span class="pl-sub">新しい世帯に写す値・ホームの並び</span>
          </>
        ) : null}
        {p.onAiConnector !== undefined ? (
          <>
            <button type="button" class="link-btn" onClick={p.onAiConnector} data-open-ai-connector>
              AI との接続
              <PopIcon />
            </button>
            <span class="pl-sub">{p.aiEnabled === true ? "オン" : "オフ（既定）"}</span>
          </>
        ) : null}
      </div>
    </section>
  );
}
