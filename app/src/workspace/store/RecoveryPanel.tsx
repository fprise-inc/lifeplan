// 復元キーの案内（中央のパネル。0013 の3）:
// - 初回: 復元キーを表示して、保管を強く勧める（保管するかは FP が選ぶ）。「保管した」を記録する。初回の案内には「試す」を出さない
// - 「復元キーで実際に開けるか試す」（データは変えない）は、設定から開く復元キーの画面（manage）にだけ置く（0013 の3の追記）
// - 保管庫に親鍵が無いとき: 復元キーを入れて戻す
// - 事務所で共有しているとき（shared）: 事務所の復元キー（共有の事務所の鍵）。試して開けたら保管済みとして記録する（0023 の5）
// - 1人で2台の PC の同期フォルダ（personal。0024）: 同期フォルダの復元キー（どの PC でも同じ）。初回の案内には「2台目の PC なら、
//   すでに使っている同期フォルダを開く」への入口を出す
// - 入れた中身が復元キーの形でない（アドレス・文字数が大きく違う・使わない文字が多い）ときは、打ち間違いと分けて伝える
// - キーの横の「コピー」: パスワード管理のソフトに保存しやすくする。クリップボードの履歴・端末をまたぐ同期に残ることを短く伝える
//   （アプリからは消せない。数十秒後に空にする仕組みは入れない: 中身がまだ鍵かを確かめるにはクリップボードを読む必要があり、
//   空にしても履歴と同期に残った分は消えないため）
// 復元キーは表示のためだけに受け取り、パネルを閉じたら消す（画面はどこにも保存しない。0016 の1）
import { useEffect, useRef, useState } from "preact/hooks";
import { CloseX, useEscClose } from "../../presentation/CloseX.tsx";
import type { StoreHost, StoreStatus } from "../../engine/host.ts";

export type RecoveryMode = "first" | "manage" | "restore";

const MESSAGES: Record<string, string> = {
  E_RECOVERY_TYPO: "打ち間違いがあります。文字を確認してください（大文字・小文字、区切りの有無は問いません）",
  E_RECOVERY_MISMATCH: "この事務所の復元キーではありません",
};
/** 復元キーの形でない中身を入れたときの文（打ち間違いとは分ける） */
export const NOT_A_KEY_TEXT = "復元キーではない文字が入っています（貼り付けた中身を確認してください）。復元キーは XXXX-XXXX-… の72文字です（4文字ずつ「-」で区切った英数字）";

// 復元キーの形（crates/household-store/src/recovery.rs と同じ）: 数字と英大文字の32文字（I・L・O・U を使わない）で58文字、4文字ずつ「-」で区切って72文字
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CHARS = 58;
/** 打ち間違いとみなす幅: 区切りを除いた文字数が 58 から 1組（4文字）＋2文字まで多い・少ない、使わない文字が 3文字まで */
const LEN_SLACK = 6;
const BAD_SLACK = 3;
const isSeparator = (c: string) => /\s/.test(c) || "-‐－ー—–_.・".includes(c);
/** 全角の英数字を半角に、小文字を大文字に、O→0・I と L→1（入力で吸収する紛らわしい文字） */
function normalizeChar(c: string): string {
  const code = c.codePointAt(0) ?? 0;
  const half = (code >= 0xff10 && code <= 0xff19) || (code >= 0xff21 && code <= 0xff3a) || (code >= 0xff41 && code <= 0xff5a) ? String.fromCodePoint(code - 0xfee0) : c;
  const up = half.toUpperCase();
  return up === "O" ? "0" : up === "I" || up === "L" ? "1" : up;
}

/**
 * 入れた中身が復元キーの形か。"key" は形が合う（確かめ用の4バイトの照合と打ち間違いの判定は本体がする）、
 * "notKey" は復元キーでない物が入っている（アドレス・文字数が大きく違う・使わない文字が多い）
 */
export function recoveryKeyShape(input: string): "key" | "notKey" {
  if (/:\/\/|^\s*(https?|www\.)|@/i.test(input)) return "notKey";
  let n = 0;
  let bad = 0;
  for (const c of input) {
    if (isSeparator(c)) continue;
    n++;
    if (!ALPHABET.includes(normalizeChar(c))) bad++;
  }
  return Math.abs(n - CHARS) > LEN_SLACK || bad > BAD_SLACK ? "notKey" : "key";
}

/**
 * 最初の案内で「あとで保管する」を選ぶときの、あとから開く道（世帯の一覧の下の「復元キー」→「復元キーを表示する」）。
 * 復元キーは保管庫に鍵がある間は何度でも表示できる（本体の recovery_key は表示の回数を数えない。共有の事務所・同期フォルダでも同じ道）
 */
export const LATER_HINT = "あとで保管するときは、世帯の一覧（上の帯の世帯の名前を押すと開きます）の下の「復元キー」を押して「復元キーを表示する」から、何度でも表示できます。";

/**
 * PC をなくしたときの備え（0013 の6）。事務所の鍵は PC の保管庫にパスワードなしで置くので、ディスクの暗号化とログインのパスワードが前提になる。
 * 最初の案内と、設定から開く復元キーの画面に出す（いまは文の案内だけ。状態を調べて出し分けるのは後の版）
 */
export const DISK_PROTECTION_TEXT =
  "PC をなくしたときに備えて、ディスクの暗号化（Mac は FileVault、Windows は BitLocker またはデバイスの暗号化）と、PC のログインのパスワードを設定してください。事務所の鍵はこの PC の資格情報の保管庫に置いているので、設定が無いと、PC と一緒に鍵も渡ってしまいます。";

/** 「コピー」の横の注意（クリップボードの履歴・同期に残る） */
export const COPY_CAUTION = "コピーした復元キーは、クリップボードの履歴（Windows の Win＋V など）や、ほかの端末とのクリップボードの同期に残ることがあります。アプリからは消せないので、貼り付けたら履歴から消してください。";
export const COPY_OK = "復元キーをコピーしました。パスワード管理のソフトに貼り付けたら、クリップボードの履歴からも消してください";
export const COPY_FAILED = "コピーできませんでした。キーの枠を押して選び、コピーするか、印刷してください";

/** 復元キーをクリップボードに写す（ほかの画面の「写す」と同じく navigator.clipboard）。知らせの文を返す */
export async function copyRecoveryKey(value: string, write: (text: string) => Promise<void> = (t) => navigator.clipboard.writeText(t)): Promise<{ ok: boolean; text: string }> {
  try {
    await write(value);
    return { ok: true, text: COPY_OK };
  } catch {
    return { ok: false, text: COPY_FAILED };
  }
}

/** 復元キーの枠と「コピー」（最初の案内と、設定から開いて「復元キーを表示する」を押した後） */
export function RecoveryKeyBox({ value, write }: { value: string; write?: (text: string) => Promise<void> }) {
  const [copied, setCopied] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <>
      <div class="rk-key" data-recovery-key>
        {keyLines(value).map((l) => (
          <div key={l}>{l}</div>
        ))}
      </div>
      <div class="rk-copy">
        <button type="button" class="btn" onClick={() => void copyRecoveryKey(value, write).then(setCopied)} data-recovery-copy>
          コピー
        </button>
        <p class="in-note" data-recovery-copy-caution>
          {COPY_CAUTION}
        </p>
      </div>
      {copied !== null ? (
        <p class={copied.ok ? "rk-ok" : "hh-err"} role="status" data-recovery-copied>
          {copied.text}
        </p>
      ) : null}
    </>
  );
}

const message = (code: string) => MESSAGES[code] ?? `確認できませんでした（${code}）`;
const codeOf = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "E_STORE");

/** 復元キーを5組ずつの行に分ける（表示用） */
export function keyLines(key: string): string[] {
  const groups = key.split("-");
  const out: string[] = [];
  for (let i = 0; i < groups.length; i += 5) out.push(groups.slice(i, i + 5).join("-"));
  return out;
}

export function RecoveryPanel({
  mode,
  store,
  status,
  onStatus,
  onClose,
  shared = false,
  personal = false,
  onOpenSync,
  onStorage,
  onOffice,
}: {
  mode: RecoveryMode;
  store: StoreHost;
  status: StoreStatus | null;
  onStatus: (s: StoreStatus) => void;
  onClose: () => void;
  shared?: boolean;
  /** 1人で2台の PC の同期フォルダで使っている（0024） */
  personal?: boolean;
  /** 初回の案内で「2台目の PC: すでに使っている同期フォルダを開く」を選んだ */
  onOpenSync?: () => void;
  /** 保存先のパネルを開く */
  onStorage?: () => void;
  /** 事務所の共有のパネルを開く（上の帯の FP のメニューの「事務所の共有」と同じ） */
  onOffice?: () => void;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [kept, setKept] = useState(false);
  const [input, setInput] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode === "first") void store.recoveryKey().then(setKey, () => setKey(null));
    panel.current?.focus({ preventScroll: true });
    return () => setKey(null);
  }, [mode, store]);

  // 鍵を戻す画面（restore）は閉じられない（Esc を下の物にも渡さない）
  useEscClose(mode === "restore" ? null : onClose);

  const tryKey = async () => {
    if (recoveryKeyShape(input) === "notKey") {
      setResult({ ok: false, text: NOT_A_KEY_TEXT });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const s = mode === "restore" ? await store.restoreWithRecoveryKey(input) : await store.testRecoveryKey(input);
      onStatus(s);
      setInput("");
      setResult({ ok: true, text: mode === "restore" ? "事務所の鍵を戻しました。保存した世帯を開けます" : personal ? "この復元キーで開けることを確認しました。保管済みとして記録しました" : shared ? "この復元キーで開けることを確認しました。事務所の復元キーを保管済みとして記録しました" : "この復元キーで開けることを確認しました" });
    } catch (e) {
      setResult({ ok: false, text: message(codeOf(e)) });
    } finally {
      setBusy(false);
    }
  };

  const title = mode === "restore" ? "復元キーで事務所の鍵を戻す" : personal ? "復元キー（同期フォルダ）" : shared ? "事務所の復元キー" : "復元キー";
  return (
    <>
      <div class="scrim" aria-hidden="true" onClick={mode === "restore" ? undefined : onClose} />
      <div ref={panel} class="rk-panel" role="dialog" aria-modal="true" aria-labelledby="rk-title" tabIndex={-1} data-recovery-panel={mode}>
        {mode !== "restore" ? <CloseX onClose={onClose} what="復元キー" /> : null}
        <h2 id="rk-title">{title}</h2>
        {mode === "first" && !shared && onOpenSync !== undefined ? (
          <div class="sp-second" data-recovery-second-pc>
            <p>
              <b>2台目のPCですか？</b> 別のPCで同期フォルダに置いて使っているなら、そのフォルダを開きます（そのときの復元キーを使います。下のこのPCの復元キーは使いません）。
            </p>
            <button type="button" class="btn" onClick={onOpenSync} data-recovery-open-sync>
              すでに使っている同期フォルダを開く
            </button>
          </div>
        ) : null}
        {mode === "restore" ? (
          <p>
            この PC の資格情報の保管庫に、事務所の鍵が見つかりません（OS の入れ直し・PC の交換など）。保管しておいた復元キーを入れると、鍵を戻して、保存した世帯を開けるようになります。
            同期フォルダで2台のPCで使っていたときは、同期フォルダの復元キー（どのPCでも同じ）を入れてください。
          </p>
        ) : (
          <>
            {personal ? (
              <p data-recovery-personal>
                同期フォルダの世帯は、この復元キーの鍵で暗号化しています。<b>どのPCでも同じ復元キーです。</b>新しいPCで同期フォルダを開くとき・PCの保管庫の鍵がなくなったときに使います。
                <b>復元キーが無いと、すべての世帯とバックアップを誰も読めなくなります（提供元にも戻せません）。</b>PCを外すと新しくなります（古い控えは破棄してください）。
              </p>
            ) : shared ? (
              <p data-recovery-shared>
                共有している事務所の世帯は、事務所の鍵で暗号化しています。<b>事務所の全員の PC が使えなくなったときは、この復元キーで新しい PC を事務所に加えられます。復元キーが無いと、誰も読めなくなります（提供元にも戻せません）。</b>
                復元キーを持つ人は事務所のすべての世帯を開けるので、事務所の代表の方が保管してください。メンバーを外すたびに新しくなります（古い控えは破棄してください）。保管するまで、共有に加わる承認とメンバーを外す操作は止まります。
              </p>
            ) : (
              <p>
                保存した世帯は、この PC の資格情報の保管庫にある事務所の鍵で暗号化しています。ふだんはパスワードの入力は要りません。
                <b>PC の故障・入れ替え・OS の入れ直しで鍵がなくなったときは、復元キーが無いと、すべての世帯とバックアップを誰も読めなくなります（提供元にも戻せません）。</b>
              </p>
            )}
            <p class="rk-advice">印刷するか、パスワード管理のソフトに保存してください。画面の写真やメールでの保管は避けてください。</p>
            <p class="in-note" data-recovery-disk>
              {DISK_PROTECTION_TEXT}
            </p>
            {key !== null ? (
              <RecoveryKeyBox value={key} />
            ) : mode === "manage" ? (
              <button type="button" class="btn" onClick={() => void store.recoveryKey().then(setKey, () => setKey(null))} data-show-key>
                復元キーを表示する
              </button>
            ) : null}
            {key !== null && status?.recoveryAcknowledged !== true ? (
              <div class="rk-ack">
                <label>
                  <input type="checkbox" checked={kept} onChange={(e) => setKept((e.currentTarget as HTMLInputElement).checked)} data-kept />
                  復元キーを安全な場所に保管しました
                </label>
                <button
                  type="button"
                  class="btn primary"
                  disabled={!kept || busy}
                  onClick={() => {
                    setBusy(true);
                    void store
                      .acknowledgeRecovery()
                      .then((s) => {
                        onStatus(s);
                        onClose();
                      })
                      .catch(() => setResult({ ok: false, text: "記録できませんでした" }))
                      .finally(() => setBusy(false));
                  }}
                  data-acknowledge
                >
                  保管した
                </button>
              </div>
            ) : null}
            {/* 初回の案内には「試す」の欄が無いので、「保管した」の記録に失敗したときの文はここに出す */}
            {mode === "first" && result !== null ? <p class={result.ok ? "rk-ok" : "hh-err"} role="status">{result.text}</p> : null}
            {status?.recoveryAcknowledged === true ? <p class="in-note">復元キーは保管済みとして記録しています。</p> : null}
          </>
        )}
        {mode !== "first" ? (
          <form
            class="rk-test"
            onSubmit={(e) => {
              e.preventDefault();
              void tryKey();
            }}
          >
            <h3>{mode === "restore" ? "復元キーを入れる" : "復元キーで実際に開けるか試す"}</h3>
            {mode !== "restore" ? (
              <p class="in-note">
                控えた復元キーを下の欄に入れて「試す」を押すと、控えが正しいかを確認します。世帯のデータは変えません。{shared ? "開けたら、事務所の復元キーを保管済みとして記録します。" : ""}
                {status?.recoveryVerifiedAt != null ? "（前に確認した控えがあります）" : ""}
              </p>
            ) : null}
            <div class="rk-row">
              <input value={input} onInput={(e) => setInput((e.currentTarget as HTMLInputElement).value)} placeholder="XXXX-XXXX-…（72文字）" aria-label="復元キー" autoComplete="off" spellcheck={false} data-recovery-input />
              <button type="submit" class="btn" disabled={busy || input.trim() === ""} data-recovery-try>
                {mode === "restore" ? "戻す" : "試す"}
              </button>
            </div>
            {result !== null ? <p class={result.ok ? "rk-ok" : "hh-err"} role="status">{result.text}</p> : null}
          </form>
        ) : null}
        {mode !== "restore" && !shared ? (
          <div class="rk-later">
            <h3>別の PC で使う・同期フォルダに置く</h3>
            <p class="in-note">
              1人で2台のPCで使うときは、世帯の一覧の「保存先」から同期フォルダを選びます（この復元キーをそのまま使います。2台目のPCで開くときに入れます）。
              複数のFPで使うときは「事務所の共有」から始めます（上の帯の FP のメニュー〔かばんのアイコン〕の「事務所の設定」にあります。事務所の復元キーは新しくなり、保管が必須になります）。
            </p>
            {onStorage !== undefined || onOffice !== undefined ? (
              <div class="rk-row">
                {onStorage !== undefined ? (
                  <button type="button" class="btn" onClick={onStorage} data-recovery-to-storage>
                    保存先を開く
                  </button>
                ) : null}
                {onOffice !== undefined ? (
                  <button type="button" class="btn" onClick={onOffice} data-recovery-to-office>
                    事務所の共有を開く
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {mode !== "restore" ? (
          <div class="rk-foot">
            {mode === "first" && status?.recoveryAcknowledged !== true ? (
              <p class="in-note" data-recovery-later-hint>
                {LATER_HINT}
              </p>
            ) : null}
            <button type="button" class="btn" onClick={onClose} data-recovery-close>
              {status?.recoveryAcknowledged === true ? "閉じる" : "あとで保管する"}
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
