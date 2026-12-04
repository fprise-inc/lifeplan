// 毎日のバックアップから戻す（中央のパネル。0279 の2）: 事務所データ（世帯の一覧と事務所の設定）を、毎日のバックアップの日の状態に戻す。
// - 日付の一覧から選ぶ → 毎日のバックアップから戻す確認画面（何が戻り、何が失われるか）→ 戻す
// - 戻す前の今の状態も、本体がバックアップに残す（30日。一覧に「戻す前の状態」と出て、そこへ戻せる）
// - 世帯の中身（世帯ファイル）は戻さない。事務所データが読めず起動できないときの案内（世帯の一覧）と、保存先のパネルから開く
// - 写しは本体が返した名前（日付など）だけで指す。パスは持たない（0016 の1）
import { useEffect, useRef, useState } from "preact/hooks";
import { CloseX, useEscClose } from "../../presentation/CloseX.tsx";
import type { OfficeBackup, OfficeBackupPreview, StoreHost, StoreStatus } from "../../engine/host.ts";
import { listDate, listDateTime, proseDate, proseDateTime } from "../../dates.ts";
import { storeMessage } from "./HouseholdPanel.tsx";

/** 戻すと写しの時点に戻る設定の名前（本体の符号 → 画面の言葉） */
export const REVERTED_LABELS: Readonly<Record<string, string>> = {
  defaults: "事務所の既定値",
  categories: "顧客番号の区分",
  aiConnector: "AI 接続の設定",
  branding: "事務所の名前・ロゴ・色",
  illustrations: "入力のホームの挿絵の差し替え",
  featureCodes: "機能を有効にするコード",
  statement: "明細の取り込みで覚えた分類",
};

/** 写しの時点（一覧の短い形） */
export const backupWhenList = (b: OfficeBackup): string => (b.kind === "daily" ? listDate(b.at) : listDateTime(b.at));
/** 写しの時点（文の中の形） */
export const backupWhen = (b: OfficeBackup): string => (b.kind === "daily" ? proseDate(b.at) : proseDateTime(b.at));

const KIND_LABELS: Readonly<Record<OfficeBackup["kind"], string>> = {
  daily: "毎日のバックアップ",
  beforeRestore: "戻す前の状態",
  previous: "直前の保存",
};

/** 確認画面の文（戻るもの・失われるもの・そのままのもの） */
export function previewLines(p: OfficeBackupPreview): { back: string[]; lost: string[]; kept: string[] } {
  const when = backupWhen(p.backup);
  const back: string[] = [];
  const lost: string[] = [];
  const kept: string[] = ["世帯の中身（入力・プラン・メモ）は戻しません。今のままです。"];
  if (p.backup.households !== null) back.push(`世帯の一覧（${p.backup.households}件。見本を含む）`);
  if (p.householdsAdded > 0) back.push(`${when}より後に作った世帯 ${p.householdsAdded}件も、一覧に戻します`);
  if (p.householdsDeleted > 0) lost.push(`${when}より後に削除した世帯 ${p.householdsDeleted}件は、一覧に戻しません`);
  if (p.currentReadable) {
    const names = p.reverted.map((c) => REVERTED_LABELS[c] ?? c);
    if (names.length > 0) lost.push(`次の設定が${when}の状態に戻ります（後で変えた分は失われます）: ${names.join("・")}`);
    else kept.push("事務所の設定は今と同じです。");
    kept.push("保存先・復元キーの保管の記録・顧客番号の次の番号・まだ世帯に入っていない Web のヒアリングの依頼は、今のままです。");
  } else {
    lost.push(`今の事務所データは読めないため、何が変わるかは比較できません。${when}より後に変えた事務所の設定と、まだ世帯に入っていない Web のヒアリングの依頼は戻りません`);
  }
  return { back, lost, kept };
}

export interface BackupPanelViewProps {
  /** 写しの一覧（null は読み込み中） */
  list: OfficeBackup[] | null;
  /** 確認画面の材料（選んだ写し） */
  preview: OfficeBackupPreview | null;
  /** 戻した写し（戻し終えた後） */
  done: OfficeBackup | null;
  busy: boolean;
  error: string | null;
  onPick: (id: string) => void;
  onBack: () => void;
  onRestore: () => void;
  onClose: () => void;
}

/** 毎日のバックアップから戻す画面の見た目（読み込み・操作は BackupPanel） */
export function BackupPanelView(p: BackupPanelViewProps) {
  const err =
    p.error !== null ? (
      <p class="hh-err" role="alert">
        {p.error}
      </p>
    ) : null;
  let body;
  if (p.done !== null) {
    body = (
      <>
        <p class="rk-ok" role="status" data-backup-done>
          {backupWhen(p.done)}の状態に戻しました。
        </p>
        <p class="pl-sub">戻す前の状態もバックアップに残しています（30日）。この画面の一覧の「戻す前の状態」から戻せます。</p>
        <div class="rk-foot">
          <button type="button" class="btn" onClick={p.onClose}>
            閉じる
          </button>
        </div>
      </>
    );
  } else if (p.preview !== null) {
    const v = p.preview;
    const lines = previewLines(v);
    body = (
      <div data-backup-confirm>
        <h3>{backupWhen(v.backup)}の状態に戻しますか</h3>
        {lines.back.length > 0 ? (
          <>
            <p>
              <b>戻るもの</b>
            </p>
            <ul class="of-notes">
              {lines.back.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </>
        ) : null}
        {lines.lost.length > 0 ? (
          <>
            <p>
              <b>失われるもの</b>
            </p>
            <ul class="of-notes" data-backup-lost>
              {lines.lost.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </>
        ) : null}
        <ul class="of-notes">
          {lines.kept.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        <p class="pl-sub">戻す前の今の状態も、バックアップに残します（30日）。</p>
        {err}
        <div class="rk-foot">
          <button type="button" class="btn primary" disabled={p.busy} onClick={p.onRestore} data-backup-restore>
            戻す
          </button>
          <button type="button" class="btn" disabled={p.busy} onClick={p.onBack}>
            やめる
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <>
        <p>事務所データ（世帯の一覧と事務所の設定）を、選んだ日の状態に戻します。世帯の中身は戻しません。</p>
        {p.list === null ? <p>読み込んでいます…</p> : null}
        {p.list !== null && p.list.length === 0 ? <p data-backup-empty>毎日のバックアップがまだありません。</p> : null}
        {p.list !== null && p.list.length > 0 ? (
          <div class="plan-list-wrap">
            <table class="plan-list" data-backup-list>
              <thead>
                <tr>
                  <th>日付</th>
                  <th>種類</th>
                  <th>世帯の一覧</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {p.list.map((b) => (
                  <tr key={b.id} data-backup-row={b.id}>
                    <td class="num">{backupWhenList(b)}</td>
                    <td>{KIND_LABELS[b.kind]}</td>
                    <td class="num">{b.households !== null ? `${b.households}件` : "—"}</td>
                    <td>
                      {b.usable ? (
                        <button type="button" class="link-btn" disabled={p.busy} onClick={() => p.onPick(b.id)} data-backup-pick={b.id}>
                          この日に戻す…
                        </button>
                      ) : (
                        <span class="pl-sub">開けないため戻せません</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <p class="pl-sub">毎日のバックアップは、このPCの中に30日分あります。</p>
        {err}
        <div class="rk-foot">
          <button type="button" class="btn" onClick={p.onClose}>
            閉じる
          </button>
        </div>
      </>
    );
  }
  return body;
}

export interface BackupPanelProps {
  store: Pick<StoreHost, "officeBackups" | "officeBackupPreview" | "restoreOfficeBackup">;
  /** 戻し終えた（世帯の一覧・事務所の既定値を読み直す） */
  onRestored: (s: StoreStatus) => void;
  onClose: () => void;
}

const codeOf = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "E_STORE_IO");

/** 毎日のバックアップから戻す画面 */
export function BackupPanel(p: BackupPanelProps) {
  const [list, setList] = useState<OfficeBackup[] | null>(null);
  const [preview, setPreview] = useState<OfficeBackupPreview | null>(null);
  const [done, setDone] = useState<OfficeBackup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);
  // Esc・× は、確認画面なら一覧へ戻り、一覧なら閉じる（戻している間は閉じない）
  const back = () => {
    setPreview(null);
    setError(null);
  };
  useEscClose(busy ? null : preview !== null ? back : p.onClose);
  const load = () => {
    const f = p.store.officeBackups;
    if (f === undefined) return setList([]);
    void f().then(setList, (e: unknown) => {
      setList([]);
      setError(storeMessage(codeOf(e)));
    });
  };
  useEffect(load, []);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(storeMessage(codeOf(e)));
    } finally {
      setBusy(false);
    }
  };
  const pick = (id: string) =>
    void run(async () => {
      const f = p.store.officeBackupPreview;
      if (f === undefined) return;
      setPreview(await f(id));
    });
  const restore = () =>
    void run(async () => {
      const f = p.store.restoreOfficeBackup;
      if (f === undefined || preview === null) return;
      const st = await f(preview.backup.id);
      setDone(preview.backup);
      setPreview(null);
      p.onRestored(st);
    });
  return (
    <>
      <div class="scrim" aria-hidden="true" />
      <div ref={panel} class="rk-panel of-panel" role="dialog" aria-modal="true" aria-labelledby="bk-title" tabIndex={-1} data-backup-panel>
        <CloseX onClose={p.onClose} what="毎日のバックアップから戻す" disabled={busy} />
        <h2 id="bk-title">毎日のバックアップから戻す</h2>
        <BackupPanelView list={list} preview={preview} done={done} busy={busy} error={error} onPick={pick} onBack={back} onRestore={restore} onClose={p.onClose} />
      </div>
    </>
  );
}
