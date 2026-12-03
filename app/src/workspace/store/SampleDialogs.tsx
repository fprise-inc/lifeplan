// 見本を直せるようにしたときの中央のパネル（0247 の5・6）:
// - 見本を最初の状態に戻す確認画面（セットの見本を直した版は、直した版を消す。取り消せない。自分で作った見本は、中身を最初の状態に置き換える。
//   戻す前の中身は直前の世代に1つだけ残る）
// - 自分で作った見本の「今の状態を最初の状態にする」確認画面（中身は変えない。前の最初の状態には戻せなくなる）
// - ほかの人が先にこの見本を直していたときに選ぶ画面（先にある版を開く・今の中身を複製する・あとで選ぶ。今の変更は黙って捨てない）
// - 見本を開いているときの帯（0247 の 2026-12-03 の追記）と、アプリの見本を削除する確認（世帯の一覧の見本の行）
import type { ComponentChildren } from "preact";
import { ChoicePanel, type Choice } from "../ChoicePanel.tsx";

/**
 * 見本を開いているときの帯の2行目（1行目は「見本「名前」（家族の形・年代・架空）を開いています。」だけ。2026-12-03 の利用者の判断）。
 * 直していない見本・直した版・自分で作った見本で同じ文（変えたときに保存が始まる）。閲覧だけなどで保存しない見本には出さない
 */
export const SAMPLE_BAND_SAVED = "変更した内容は、この見本に保存されます。";

/** 帯の「最初の状態に戻す」がほかにどこにあるか（世帯の一覧の見本の行の「ほかの操作」。最初の状態から変わっている行だけに出る） */
export const SAMPLE_RESET_ELSEWHERE = "（世帯の一覧の「見本」のタブの「ほかの操作」にもあります）";

/**
 * 見本を開いているときの帯（0247 の4〜6・2026-12-03 の追記）。1行目は見本の名前の文だけ、2行目は変えた内容が見本に保存されることと、
 * 最初の状態に戻せるときだけ「元に戻したいときは、最初の状態に戻す（リンク）を押してください」。右上の × で閉じる（見本を開くたびにまた出す。
 * 閉じたかは呼ぶ側が持つ）。ボタンは「この見本をもとに世帯を作る」と、自分で作った見本で変わっているときの「今の状態を最初の状態にする」
 */
export function SampleBand(p: {
  id: string;
  name: string;
  /** 家族の形・年代（「夫婦と子・50代」） */
  shape: string;
  /** セットの見本を直した版を開いている */
  edited: boolean;
  /** 変えた内容を見本に保存する（閲覧だけなどで保存しないときは false。2行目の保存の文を出さない） */
  saves: boolean;
  /** 最初の状態に戻す（確認画面を出す）。戻せないとき（最初の状態から変わっていない・最初の状態が無い・保存の部品を使えない）は null */
  onReset: (() => void) | null;
  /** この見本をもとに世帯を作る（保存の部品を使えないときは null） */
  onCreate: (() => void) | null;
  /** 「この見本をもとに世帯を作る」の説明（アプリの見本は「見本のメモ（例の文）は写しません」） */
  createTitle?: string;
  /** 今の状態を最初の状態にする（自分で作った見本で変わっているときだけ） */
  onSetInitial: (() => void) | null;
  onClose: () => void;
  /** 帯の下の一行（閲覧だけ・保存できなかった・元の見本が新しくなった） */
  children?: ComponentChildren;
}) {
  return (
    <div class="sample-band" role="status" data-sample-band={p.id} {...(p.edited ? { "data-sample-edited": "" } : {})}>
      <p class="sample-band-text">
        <span class="sample-band-line" data-sample-band-name>
          <b>見本「{p.name}」</b>（{p.shape}・架空）を開いています。
        </span>
        {p.saves || p.onReset !== null ? (
          <span class="sample-band-line" data-sample-band-saved>
            {p.saves ? SAMPLE_BAND_SAVED : null}
            {p.onReset !== null ? (
              <>
                元に戻したいときは、
                <button type="button" class="link-btn sample-band-link" onClick={p.onReset} data-band-reset>
                  最初の状態に戻す
                </button>
                を押してください{SAMPLE_RESET_ELSEWHERE}。
              </>
            ) : null}
          </span>
        ) : null}
      </p>
      {p.onCreate !== null || p.onSetInitial !== null ? (
        <span class="sample-band-ops">
          {p.onCreate !== null ? (
            <button type="button" class="btn small" onClick={p.onCreate} {...(p.createTitle !== undefined ? { title: p.createTitle } : {})} data-band-customer>
              この見本をもとに世帯を作る
            </button>
          ) : null}
          {p.onSetInitial !== null ? (
            <button type="button" class="link-btn" onClick={p.onSetInitial} data-band-set-initial>
              今の状態を最初の状態にする
            </button>
          ) : null}
        </span>
      ) : null}
      {p.children}
      <button type="button" class="x-btn sample-band-x" aria-label="閉じる" title="閉じる" onClick={p.onClose} data-sample-band-close>
        ×
      </button>
    </div>
  );
}

/** アプリの見本を削除する確認の問い（世帯の削除の確認と同じ形。0247 の 2026-12-03 の追記） */
export const REMOVE_SAMPLE_QUESTION = "本当に削除してよろしいですか？";

/** 世帯の一覧の「見本」のタブの、削除したアプリの見本を戻すボタン（削除したものがあるときだけ） */
export const RESTORE_REMOVED_LABEL = "削除したファイナンシアの見本を戻す";

/** アプリの見本を削除する確認の説明（直した版があれば、変えた内容も消える） */
export const removeSampleNote = (edited: boolean): string =>
  `この PC の見本の一覧から外します${edited ? "（変えた内容は消えます）" : ""}。「${RESTORE_REMOVED_LABEL}」で、最初の状態で戻せます。`;

/**
 * アプリの見本（ファイナンシアの見本など）を削除する確認（世帯の一覧の見本の行。0247 の 2026-12-03 の追記）: 「本当に削除してよろしいですか？」と
 * 「削除する」「やめる」。名前を入れる確認は付けない（見本は最初の状態で戻せるため）
 */
export function RemoveSampleConfirm(p: { id: string; edited: boolean; busy: boolean; error: string | null; onRemove: () => void; onCancel: () => void }) {
  return (
    <form
      class="pl-confirm hh-delete"
      onSubmit={(e) => {
        e.preventDefault();
        p.onRemove();
      }}
      data-remove-sample-confirm={p.id}
    >
      <span class="hh-delete-q">{REMOVE_SAMPLE_QUESTION}</span>
      <button type="submit" class="btn danger" disabled={p.busy} data-remove-sample-go>
        削除する
      </button>
      <button type="button" class="link-btn" onClick={p.onCancel} data-remove-sample-cancel>
        やめる
      </button>
      <span class="pl-sub">{removeSampleNote(p.edited)}</span>
      {p.error !== null ? <span class="hh-err">{p.error}</span> : null}
    </form>
  );
}

/** セットの見本を直した版の、元の見本（アプリの中の見本）の中身の版が新しくなったとき（0247 の5） */
export const SAMPLE_STALE_TEXT = "元の見本が新しくなっています（最初の状態に戻すと新しい中身になります）";

/** 見本の一覧の、セットの見本を直した版の行の印 */
export const SAMPLE_CHANGED_MARK = "変えた内容あり";

/** 前の版を使っていた人に1回だけ出す知らせ（世帯の一覧の見本の所。0247 の4） */
export const SAMPLE_EDITABLE_NOTICE = "見本は直せるようになりました。元に戻すときは「最初の状態に戻す」";

export type SampleResetChoice = "reset" | "cancel";

/** 見本を最初の状態に戻す確認画面の文（セットの見本を直した版。0247 の6） */
export const SAMPLE_RESET_TEXT = "この見本を最初の状態に戻します。直した中身（プラン・控え・面談の履歴・メモ・読み取った書類）は消えます。取り消せません。残したいときは、先に「複製する」で自分の見本にしてください。";

/**
 * 見本を最初の状態に戻す確認画面の文（自分で作った見本。0247 の6）。「取り消せません」の代わりに、戻す前の中身が直前の世代に1つだけ残ること
 * （次に保存すると入れ替わる）を書く
 */
export const OWN_SAMPLE_RESET_TEXT = "この見本を最初の状態（見本に登録・複製したとき、または「今の状態を最初の状態にする」を押したときの中身）に戻します。直した中身（プラン・控え・面談の履歴・メモ・読み取った書類）は消えます。戻す前の中身は、直前の世代として1つだけ残ります（次に保存すると入れ替わります）。残したいときは、先に「複製する」で別の見本にしてください。";

export function SampleResetDialog(p: { name: string; own?: boolean; busy: boolean; error: string | null; onChoose: (c: SampleResetChoice) => void }) {
  const choices: Choice<SampleResetChoice>[] = [
    { key: "reset", label: "最初の状態に戻す", note: p.own === true ? "直した中身を、この見本の最初の状態の中身に置き換えます" : "直した中身を消し、アプリに入っている見本の中身に戻します" },
    { key: "cancel", label: "やめる", note: "直した中身のまま残します" },
  ];
  return (
    <ChoicePanel name="sample-reset" title={`見本「${p.name}」を最初の状態に戻す`} choices={choices} cancel="cancel" busy={p.busy} busyLabel={{ reset: "戻しています…" }} onChoose={p.onChoose}>
      <p data-sample-reset-text>{p.own === true ? OWN_SAMPLE_RESET_TEXT : SAMPLE_RESET_TEXT}</p>
      {p.error !== null ? (
        <p class="fatal" role="status">
          {p.error}
        </p>
      ) : null}
    </ChoicePanel>
  );
}

export type SampleSetInitialChoice = "set" | "cancel";

/** 「今の状態を最初の状態にする」確認画面の文（自分で作った見本。0247 の6） */
export const SAMPLE_SET_INITIAL_TEXT = "この見本の今の中身を、最初の状態にします。これからは「最初の状態に戻す」を押すと、今の中身に戻ります。今までの最初の状態には戻せなくなります。";

export function SampleSetInitialDialog(p: { name: string; busy: boolean; error: string | null; onChoose: (c: SampleSetInitialChoice) => void }) {
  const choices: Choice<SampleSetInitialChoice>[] = [
    { key: "set", label: "今の状態を最初の状態にする", note: "見本の中身は変えません" },
    { key: "cancel", label: "やめる", note: "最初の状態はそのままです" },
  ];
  return (
    <ChoicePanel name="sample-set-initial" title={`見本「${p.name}」の今の状態を最初の状態にする`} choices={choices} cancel="cancel" busy={p.busy} busyLabel={{ set: "書いています…" }} onChoose={p.onChoose}>
      <p data-sample-set-initial-text>{SAMPLE_SET_INITIAL_TEXT}</p>
      {p.error !== null ? (
        <p class="fatal" role="status">
          {p.error}
        </p>
      ) : null}
    </ChoicePanel>
  );
}

export type SampleExistsChoice = "open" | "copy" | "later";

export function SampleExistsDialog(p: { name: string; by: string | null; busy: boolean; error: string | null; onChoose: (c: SampleExistsChoice) => void }) {
  const choices: Choice<SampleExistsChoice>[] = [
    { key: "open", label: "先にある版を開く", note: "この画面で変えた内容は残りません" },
    { key: "copy", label: "今の中身を複製する", note: "この画面の中身を、自分で作った見本として保存します（先にある版はそのまま）" },
    { key: "later", label: "あとで選ぶ", note: "このまま開いておきます（変えた内容は、まだ保存していません）" },
  ];
  return (
    <ChoicePanel name="sample-exists" title={`見本「${p.name}」は、ほかの人が先に直していました`} choices={choices} cancel="later" busy={p.busy} onChoose={p.onChoose}>
      <p data-sample-exists-text>
        {p.by !== null ? `${p.by}さん` : "ほかの人（ほかの PC）"}が先にこの見本を直して保存していたため、この画面で変えた内容は、この見本に保存できませんでした。先にある版を開くか、今の中身を複製して自分の見本にするかを選んでください。
      </p>
      {p.error !== null ? (
        <p class="fatal" role="status">
          {p.error}
        </p>
      ) : null}
    </ChoicePanel>
  );
}
