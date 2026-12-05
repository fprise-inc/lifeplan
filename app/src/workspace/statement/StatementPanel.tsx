// 「明細から生活費を出す」（作業の層。0034）。基本生活費のパネルの見出しの横の「明細から出す」で開く大きなパネル。閉じる・承認すると基本生活費のパネルに戻る。
//   1 口座・カード: 呼び名・持ち主・カード会社（カード番号・口座番号は書かない）
//   2 明細の取り込み: 本体の開くダイアログで選んだ CSV・PDF を PC の中で読み、列の対応付けを確かめて（選び直して・覚えて）取り込む。期間を直す
//   3 ヒアリング: 迷う行をお客さまに画面を見せながらボタンで決める（持ち主の働き方で選べる区分を変える）。世帯の決まり・働き方の選び直し。
//     前もってお客さまに印を付けてもらう確認シート（表計算のファイル）の書き出しと、返ってきたシートの印を確かめて入れること
//   4 生活費の候補: 月平均・一時的支出・注意を見せ、FP がチェックした候補だけを現状に入れる（承認の記録と取り込んだ記録 applied を残す）
// 明細のファイルのバイト列はこのパネルの中で読むときだけ持ち、閉じれば捨てる（世帯にも事務所データにも残さない）
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { version as APP_VERSION } from "../../../package.json";
import { CloseX, useEscClose } from "../../presentation/CloseX.tsx";
import { CARD_ISSUERS, COLUMN_ROLES, keepFromRows, LIVING_LABELS, monthsText, markSheetWarnings, ROLE_LABELS, sameAsOtherAccount, WORK_STYLE_LABELS, type Bucket, type ColumnMapping, type ColumnRole, type Issue, type ReviewItem, type SourceKind, type StatementCandidate, type StatementCategory, type SameStatement, type StatementLog, type StatementReader } from "../../../../statement/src/index.ts";
import type { SaveOutcome, StatementHost, StatementOfficeData } from "../../engine/host.ts";
import { ImageCheck, ShootingTips } from "./ImageCheck.tsx";
import { prepareImage, rasterizePdf } from "./rasterize.ts";
import { approvalTime, randomBytes } from "../hearing/sheet.ts";
import { listDateTimeWritten, listDateWritten } from "../../dates.ts";
import { newId, type WorkingHousehold } from "../input/household.ts";
import {
  accountLabelProblem,
  addAccount,
  addImport,
  analyze,
  approve,
  approveMarks,
  beforeText,
  BUCKET_BUTTONS,
  candidatesOf,
  CATEGORY_GROUPS,
  categoryShort,
  decide,
  decidedRows,
  defaultCandidateSelection,
  defaultMarkSelection,
  exportMarkSheet,
  formatToLearn,
  KIND_LABELS,
  logOf,
  markDateText,
  markText,
  otherReview,
  ownerOptions,
  percentText,
  importPeriodProblem,
  periodProblem,
  statementAllowance,
  putRule,
  readFileWithYear,
  editedRows,
  editRowProblem,
  editRowsOf,
  markTotalMismatch,
  isImageFile,
  isImageRead,
  readEdited,
  readingPeriod,
  monthsOf,
  shortAccountChoice,
  widenAccountPeriod,
  statementReaders,
  readSheet,
  removeAccount,
  removeImport,
  oneOffNote,
  removeRule,
  requestSize,
  yearChoices,
  setInclude,
  setPeriod,
  setStyles,
  SHARE_CHOICES,
  shareOfPercent,
  sheetPlan,
  STYLE_CHOICES,
  styleRows,
  updateAccount,
  withSheetRequest,
  yen,
  type AccountDraft,
  type EditRow,
  type Analysis,
  type ReadOk,
  type ReadingPeriod,
  type SheetRead,
} from "./model.ts";

type Step = "accounts" | "import" | "review" | "result";

const STEPS: readonly { id: Step; label: string }[] = [
  { id: "accounts", label: "口座・カード" },
  { id: "import", label: "明細の取り込み" },
  { id: "review", label: "ヒアリング" },
  { id: "result", label: "生活費の候補" },
];

const FOCUSABLE = "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

const dateText = (d: string) => listDateWritten(d);

/** 1回に覚える行の数の上限（本体の statement_dict の MAX_LEARN と同じ） */
const MAX_LEARN = 5000;

interface PanelProps {
  wh: WorkingHousehold;
  host: StatementHost;
  /** 明細の取り込みの記録を変えた（元に戻す・やり直すの対象にしない） */
  onLog: (log: StatementLog) => void;
  /** 候補を承認した世帯（現状の値と取り込んだ記録） */
  onApprove: (next: WorkingHousehold) => void;
  /** 承認した後（入れた件数）。渡すと、パネルの中に知らせを出す代わりにこちらを呼ぶ（基本生活費のパネルに戻る） */
  onApproved?: (n: number) => void;
  onClose: () => void;
  initialStep?: Step;
  /** 表示用の顧客番号（確認シートの管理欄とファイル名に出す。英数字だけ） */
  customerNo?: string;
  /** 保存した世帯の内部ID（事務所の辞書に「この世帯で覚えた」を付ける。完全削除で消すため。0268）。まだ保存していない世帯は無し（辞書に覚えない） */
  householdId?: string;
}

function IssueList({ issues, info = false }: { issues: readonly Issue[]; info?: boolean }) {
  const shown = issues.filter((i) => info || i.level !== "info");
  if (shown.length === 0) return null;
  return (
    <ul class="hs-issues st-issues">
      {shown.map((i, n) => (
        <li key={n} class={i.level}>
          {i.message}
        </li>
      ))}
    </ul>
  );
}

// ---- 1 口座・カード ----

const blankDraft = (): AccountDraft => ({ kind: "card", label: "", owner: null });

function AccountForm({ wh, initial, onDone, onCancel, edit }: { wh: WorkingHousehold; initial: AccountDraft; onDone: (d: AccountDraft) => void; onCancel?: () => void; edit: boolean }) {
  const [d, setD] = useState<AccountDraft>(initial);
  const [touched, setTouched] = useState(false);
  const problem = accountLabelProblem(d.label);
  const owners = ownerOptions(wh);
  return (
    <div class="st-acc-form" data-statement-account-form>
      {!edit ? (
        <div class="st-kinds" role="group" aria-label="明細の種類">
          {(["card", "bank", "app"] as const).map((k) => (
            <button type="button" key={k} class={d.kind === k ? "on" : ""} aria-pressed={d.kind === k} onClick={() => setD({ ...d, kind: k })} data-statement-kind={k}>
              {KIND_LABELS[k]}
            </button>
          ))}
        </div>
      ) : null}
      <div class="hs-form">
        <label>
          <span>呼び名</span>
          <input type="text" value={d.label} maxLength={60} placeholder={d.kind === "card" ? "例: ご本人のカード（Aカード）" : d.kind === "bank" ? "例: 配偶者の給与口座" : "例: 家計簿アプリ"} onInput={(e) => setD({ ...d, label: (e.currentTarget as HTMLInputElement).value })} onBlur={() => setTouched(true)} aria-invalid={touched && problem !== null} data-statement-label />
        </label>
        <label>
          <span>持ち主</span>
          <select value={d.owner ?? ""} onChange={(e) => setD({ ...d, owner: (e.currentTarget as HTMLSelectElement).value || null })} data-statement-owner>
            <option value="">共用（世帯の家計）</option>
            {owners.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {d.kind === "card" ? (
          <label>
            <span>カード会社（銀行の引き落としと結びつける）</span>
            <select value={d.issuer ?? ""} onChange={(e) => setD({ ...d, issuer: (e.currentTarget as HTMLSelectElement).value })} data-statement-issuer>
              <option value="">選ばない</option>
              {CARD_ISSUERS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {touched && problem !== null ? <p class="st-err">{problem}</p> : <p class="rp-note">呼び名には、カード番号・口座番号を書きません。</p>}
      {d.kind === "card" && (d.issuer ?? "") === "" ? <p class="rp-note">カード会社を選ぶと、銀行の明細の引き落としのうち、このカードの会社の分だけを数えないようにします（選ばないと、カード会社の分かる引き落としを、どのカードの分か確認する行に出します）。</p> : null}
      <div class="rp-actions">
        <button
          type="button"
          class="btn primary"
          disabled={problem !== null}
          onClick={() => {
            onDone(d);
            if (!edit) setD({ ...blankDraft(), kind: d.kind });
            setTouched(false);
          }}
          data-statement-account-add
        >
          {edit ? "直す" : "足す"}
        </button>
        {onCancel !== undefined ? (
          <button type="button" class="btn" onClick={onCancel}>
            キャンセル
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function AccountsStep({ wh, log, onLog, onNext }: { wh: WorkingHousehold; log: StatementLog; onLog: (l: StatementLog) => void; onNext: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const owners = new Map(ownerOptions(wh).map((o) => [o.value, o.label]));
  return (
    <div class="st-step" data-statement-step="accounts">
      <p class="st-lead">明細を取り込む口座・カードを登録します。持ち主の働き方で、ヒアリングで選べる区分（立替・事業の経費・会社の経費）が変わります。</p>
      {log.accounts.length > 0 ? (
        <ul class="st-accounts">
          {log.accounts.map((a) => {
            const n = log.imports.filter((i) => i.account === a.id).length;
            return (
              <li key={a.id} class="st-acc" data-statement-account={a.kind}>
                {editing === a.id ? (
                  <AccountForm
                    wh={wh}
                    edit
                    initial={{ kind: a.kind, label: a.label, owner: a.owner, ...(a.issuer !== undefined ? { issuer: a.issuer } : {}) }}
                    onDone={(d) => {
                      onLog(updateAccount(log, a.id, d));
                      setEditing(null);
                    }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <>
                    <span class={`st-kind k-${a.kind}`}>{KIND_LABELS[a.kind]}</span>
                    <b>{a.label}</b>
                    <span class="st-acc-meta">
                      持ち主: {a.owner === null ? "共用" : (owners.get(a.owner) ?? "（いない家族）")}
                      {a.issuer !== undefined ? `・${CARD_ISSUERS.find((c) => c.id === a.issuer)?.label ?? a.issuer}` : ""}
                      {`・明細 ${n}件`}
                    </span>
                    <span class="st-acc-act">
                      {removing === a.id ? (
                        <>
                          <small class="st-ask-q" data-statement-account-remove-ask>
                            この口座・カードを外しますか（{n > 0 ? `取り込んだ明細 ${n}件もいっしょに外します。` : ""}元に戻せません）
                          </small>
                          <span class="st-ask-acts">
                            <button type="button" class="btn small danger" onClick={() => onLog(removeAccount(log, a.id))} data-statement-account-remove-go>
                              外す
                            </button>
                            <button type="button" class="btn small" onClick={() => setRemoving(null)} data-statement-account-remove-cancel>
                              やめる
                            </button>
                          </span>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            class="btn small"
                            onClick={() => {
                              setRemoving(null);
                              setEditing(a.id);
                            }}
                          >
                            直す
                          </button>
                          <button type="button" class="btn small" onClick={() => setRemoving(a.id)} data-statement-account-remove>
                            外す
                          </button>
                        </>
                      )}
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <h3 class="st-h3">口座・カードを足す</h3>
      <AccountForm wh={wh} edit={false} initial={blankDraft()} onDone={(d) => onLog(addAccount(log, d, newId()))} />
      {log.accounts.length > 0 ? (
        <div class="rp-actions st-next">
          <button type="button" class="btn primary" onClick={onNext} data-statement-next>
            明細の取り込みへ
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ---- 2 明細の取り込み ----

/** 読み手の呼び名（読んだ明細の見出しの横） */
const READER_TEXT: Readonly<Record<string, string>> = { csv: "CSV", pdfText: "PDF", image: "写真・スクショ", pdfScan: "画像だけの PDF" };

const SOURCE_TEXT: Record<ReadOk["mappingSource"], string> = {
  fp: "選び直した列の対応付けで読みました",
  learned: "前に確認した同じ形の明細の、列の対応付けで読みました",
  guessed: "見出しの言葉から、どの列が日付・店・金額かを決めました。列が合っているか確認してください（確認した対応付けは、次から同じ形の明細に使います）",
  reader: "明細の行の形（日付・店・金額）から読みました",
};

function roleOfColumn(m: ColumnMapping, j: number): ColumnRole | "" {
  return (COLUMN_ROLES.find((r) => m.columns[r] === j) ?? "") as ColumnRole | "";
}

function withRole(m: ColumnMapping, j: number, role: ColumnRole | ""): ColumnMapping {
  const columns: Partial<Record<ColumnRole, number>> = {};
  for (const r of COLUMN_ROLES) {
    const v = m.columns[r];
    if (v === undefined || v === j || r === role) continue;
    columns[r] = v;
  }
  if (role !== "") columns[role] = j;
  return { ...m, columns };
}

function MappingEditor({ out, onMapping, busy }: { out: ReadOk; onMapping: (m: ColumnMapping) => void; busy: boolean }) {
  const m = out.mapping;
  const cells = out.table.cells;
  const width = Math.min(20, Math.max(0, ...cells.slice(0, 60).map((r) => r.length)));
  const start = m.headerRow ?? 0;
  const shown = cells.slice(start, start + 9);
  return (
    <div class="st-map" data-statement-mapping>
      <div class="st-map-opts">
        <label>
          <span>見出しの行</span>
          <select value={m.headerRow === null ? "" : String(m.headerRow)} disabled={busy} onChange={(e) => onMapping({ ...m, headerRow: (e.currentTarget as HTMLSelectElement).value === "" ? null : Number((e.currentTarget as HTMLSelectElement).value) })}>
            <option value="">見出しなし</option>
            {cells.slice(0, 30).map((_, i) => (
              <option key={i} value={String(i)}>
                {i + 1}行目
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>金額の符号（金額が1つの列のとき）</span>
          <select value={m.sign} disabled={busy} onChange={(e) => onMapping({ ...m, sign: (e.currentTarget as HTMLSelectElement).value === "expenseNegative" ? "expenseNegative" : "expensePositive" })}>
            <option value="expensePositive">支払いが正の数（カードに多い）</option>
            <option value="expenseNegative">支払いが負の数（家計簿アプリ・入出金が1つの列の銀行に多い）</option>
          </select>
        </label>
      </div>
      <div class="st-map-scroll">
        <table class="st-map-t">
          <thead>
            <tr>
              {Array.from({ length: width }, (_, j) => {
                const r = roleOfColumn(m, j);
                return (
                  <th key={j} class={r !== "" ? "on" : ""}>
                    <select value={r} disabled={busy} aria-label={`${j + 1}列目の使い方`} onChange={(e) => onMapping(withRole(m, j, (e.currentTarget as HTMLSelectElement).value as ColumnRole | ""))} data-statement-col={j}>
                      <option value="">使わない</option>
                      {COLUMN_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {ROLE_LABELS[role]}
                        </option>
                      ))}
                    </select>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, i) => (
              <tr key={i} class={m.headerRow !== null && i === 0 ? "hd" : ""}>
                {Array.from({ length: width }, (_, j) => (
                  <td key={j} class={roleOfColumn(m, j) !== "" ? "on" : ""}>
                    {row[j] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {width > 6 ? <p class="rp-note">表は横に動かせます（右に続く列があります）。</p> : null}
      <p class="rp-note">表はカード番号・口座番号らしき数字を消した後のものです（●●●●）。元のファイルは保存しません。</p>
    </div>
  );
}

interface ReadItem {
  bytes: Uint8Array;
  out: ReadOk;
  /** 写真・スクショ・画像だけの PDF の、画像の横で直す行（CSV・文字の入った PDF は null） */
  rows: EditRow[] | null;
  /** 読んだときに明細の合計と合わず、全部の行に「読み取りが不確か」の印を付けた */
  totalMarked?: boolean;
}

interface Reading {
  account: string;
  kind: SourceKind;
  /** 読んだファイル（写真・スクショは何枚か。1枚を1つの取り込みにする） */
  items: ReadItem[];
  /** 見ている画像 */
  index: number;
  period: { from: string; to: string };
  /** 期間の初期値と、その出どころ（明細に書かれた期間・ほかの口座と同じ期間・使った日から見積もった期間） */
  suggested: ReadingPeriod;
  /** FP が期間を直した（読み直しても初期値に戻さない） */
  periodEdited: boolean;
}

const itemOf = (bytes: Uint8Array, out: ReadOk): ReadItem => ({ bytes, out, rows: isImageRead(out) ? editRowsOf(out) : null });

/** 読んだファイルすべての使った日の最初と最後（直した行があればその日付から） */
function readingSpan(items: readonly ReadItem[]): { from: string; to: string } | null {
  const d = items.flatMap((it) => (it.rows !== null ? it.rows.map((r) => r.date).filter((x) => /^\d{4}-\d{2}-\d{2}$/u.test(x)) : it.out.rows.map((r) => r.date))).sort();
  return d.length === 0 ? null : { from: d[0] as string, to: d[d.length - 1] as string };
}

/** 読んだファイルすべての使った日（直した行があればその日付から） */
function readingDates(items: readonly ReadItem[]): string[] {
  return items.flatMap((it) => (it.rows !== null ? it.rows.map((r) => r.date).filter((x) => /^\d{4}-\d{2}-\d{2}$/u.test(x)) : it.out.rows.map((r) => r.date)));
}

export function ImportStep({ wh, log, office, host, readers, onLog, onOffice, onNext, onAccounts, onPending }: { wh: WorkingHousehold; log: StatementLog; office: StatementOfficeData; host: StatementHost; readers: readonly StatementReader[]; onLog: (l: StatementLog) => void; onOffice: (o: StatementOfficeData) => void; onNext: () => void; onAccounts: () => void; onPending?: (pending: boolean) => void }) {
  const [account, setAccount] = useState<string | null>(log.accounts[0]?.id ?? null);
  const [reading, setReading] = useState<Reading | null>(null);
  // 読んだのにまだ取り込んでいない明細がある間は、パネルを閉じる前に聞く
  useEffect(() => onPending?.(reading !== null), [reading !== null]);
  /** 期間の初期値（FP が直していなければ、読み直した行で出し直す） */
  const periodFor = (accountId: string, items: readonly ReadItem[], prev: Reading | null): Pick<Reading, "period" | "suggested" | "periodEdited"> => {
    const suggested = readingPeriod(log, accountId, items.map((it) => it.out), readingDates(items));
    if (prev !== null && prev.periodEdited) {
      const span = readingSpan(items);
      // 直した期間が、直した行の使った日を含まなくなったときだけ広げる
      const p = span === null ? prev.period : { from: prev.period.from === "" || span.from < prev.period.from ? span.from : prev.period.from, to: prev.period.to === "" || span.to > prev.period.to ? span.to : prev.period.to };
      return { period: p, suggested, periodEdited: true };
    }
    return { period: suggested.period, suggested, periodEdited: false };
  };
  const [failed, setFailed] = useState<readonly Issue[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // 同じ明細を別の口座に取り込もうとしている疑い（取り込む前に FP に聞く。0180 の6）。読み直したら消す
  const [same, setSame] = useState<SameStatement | null>(null);
  useEffect(() => setSame(null), [reading]);
  const [removing, setRemoving] = useState<string | null>(null);
  /** 取り込んだ明細の期間を直せなかったとき（行の使った日より狭いなど）の知らせ */
  const [periodMsg, setPeriodMsg] = useState<{ id: string; text: string } | null>(null);
  const changePeriod = (id: string, period: { from: string; to: string }) => {
    const p = importPeriodProblem(log, id, period);
    setPeriodMsg(p === null ? null : { id, text: p });
    if (p === null) onLog(setPeriod(log, id, period));
  };
  // 選んだ口座が無い（はじめて口座を登録したとき・外したとき）は、最初の口座を使う（2026-12-05 の再点検）
  const acc = log.accounts.find((a) => a.id === account) ?? log.accounts[0] ?? null;
  const accLabel = (id: string) => log.accounts.find((a) => a.id === id)?.label ?? "（外した口座）";
  void wh;

  const pick = async () => {
    if (acc === null) return;
    setMsg(null);
    setFailed(null);
    setBusy(true);
    try {
      const files = await host.open();
      if (files.length === 0) return;
      if (files.length > 1 && !files.every(isImageFile)) {
        setFailed([{ level: "error", code: "S_FORMAT_UNKNOWN", message: "何枚かまとめて選べるのは、写真・スクショだけです。CSV・PDF は1つずつ選んでください" }]);
        setReading(null);
        return;
      }
      const items: ReadItem[] = [];
      for (const [i, bytes] of files.entries()) {
        const out = await readFileWithYear(bytes, acc.kind, office.formats, undefined, undefined, readers);
        if (!out.ok) {
          setFailed(files.length > 1 ? out.issues.map((x) => ({ ...x, message: `${i + 1}枚目: ${x.message}` })) : out.issues);
          setReading(null);
          return;
        }
        items.push(itemOf(bytes, out));
      }
      // 明細の合計と読んだ行の和が合わなければ、読んだ全部の行（まとめて読んだ何枚かは全部）に「読み取りが不確か」の印を付ける
      const t = markTotalMismatch(items, acc.kind);
      const marked = t.items.map((it) => (t.marked && it.rows !== null ? { ...it, totalMarked: true } : it));
      setReading({ account: acc.id, kind: acc.kind, items: marked, index: 0, ...periodFor(acc.id, marked, null) });
      setShowMap(items.length === 1 && (items[0] as ReadItem).out.needsMapping);
    } catch (e) {
      setFailed([{ level: "error", code: "S_FORMAT_UNKNOWN", message: e === "E_IMPORT_TOO_LARGE" ? "ファイルが大きすぎます（1つ10MB・まとめて100MBまで）。期間を分けて書き出してください" : e === "E_IMPORT_TOO_MANY" ? "一度に選べるのは30枚までです。何回かに分けて選んでください" : `読み込めませんでした（${typeof e === "string" ? e : "E_STATEMENT_OPEN"}）` }]);
    } finally {
      setBusy(false);
    }
  };
  /** 見ているファイルを読み直す（列の対応付け・年を選び直したとき。画像の横で直した行は読み直した行に戻る） */
  const reread = async (m: ColumnMapping | undefined, year: number | undefined) => {
    if (reading === null) return;
    const cur = reading.items[reading.index] as ReadItem;
    setBusy(true);
    try {
      const out = await readFileWithYear(cur.bytes, reading.kind, office.formats, m, year, readers);
      if (!out.ok) setFailed(out.issues);
      else {
        // 読み直した画像の行だけ、明細の合計と合わなければ印を付ける（ほかの画像の確かめた行はそのまま）
        const t = markTotalMismatch(
          reading.items.map((it, i) => (i === reading.index ? itemOf(cur.bytes, out) : it)),
          reading.kind,
          reading.index,
        );
        const items = t.items.map((it, i) => (i === reading.index && t.marked && it.rows !== null ? { ...it, totalMarked: true } : it));
        setReading({ ...reading, items, ...periodFor(reading.account, items, reading) });
      }
    } finally {
      setBusy(false);
    }
  };
  const cur = reading?.items[reading.index];
  const remap = (m: ColumnMapping) => void reread(m, cur?.out.yearless?.year);
  // 年の書かれていない明細の年を選び直す（FP が選び直した列の対応付けはそのまま）
  const reyear = (year: number) => void reread(cur !== undefined && cur.out.mappingSource === "fp" ? cur.out.mapping : undefined, year);
  const setRows = (i: number, rows: EditRow[]) => {
    if (reading === null) return;
    const items = reading.items.map((it, k) => (k === i ? { ...it, rows } : it));
    setReading({ ...reading, items, ...periodFor(reading.account, items, reading) });
  };
  const editProblem = reading?.items.some((it) => it.rows !== null && it.rows.some((r) => editRowProblem(r) !== null)) === true;
  const take = async (force = false) => {
    if (reading === null) return;
    setBusy(true);
    try {
      // 画像の横で直した行を、今の取り込みの流れにもう一度通す（番号はここでもう一度消える）
      const outs: ReadOk[] = [];
      for (const it of reading.items) {
        if (it.rows === null) {
          outs.push(it.out);
          continue;
        }
        const rows = editedRows(it.rows);
        if (rows === null) return setMsg("直す表に、日付・店・金額の読めない行があります");
        const o = await readEdited(it.bytes, it.out, rows, reading.kind);
        if (!o.ok) return setFailed(o.issues);
        outs.push(o);
      }
      // 別の口座の行とほとんど同じ明細なら、取り込む前に聞く（「別の明細として取り込む」で force。0034 の8 の重ねない決めは変えない）
      if (!force) {
        const s = sameAsOtherAccount(log, outs.flatMap((o) => o.rows), reading.account);
        if (s !== null) {
          setSame(s);
          return;
        }
      }
      setSame(null);
      const at = approvalTime();
      let next = log;
      let total = 0;
      for (const o of outs) {
        const r = addImport(next, o, { id: newId(), account: reading.account, at, period: reading.period });
        if (!r.ok) {
          setMsg(
            r.reason === "duplicate"
              ? outs.length > 1
                ? `${outs.indexOf(o) + 1}枚目はもう取り込んでいます（同じファイルは2回取り込みません）。その画像を外してから取り込んでください`
                : "このファイルはもう取り込んでいます（同じファイルは2回取り込みません）"
              : r.reason === "period"
                ? "期間を確認してください"
                : r.reason === "tooMany"
                  ? "明細の行が多すぎるため取り込みませんでした（1つの世帯で5万行まで）。使わない明細を外してから取り込んでください"
                  : outs.length > 1
                    ? `${outs.indexOf(o) + 1}枚目に取り込める行がありません。その画像を外すか、行を足してください`
                    : "取り込める行がありません。列の対応付けを確認してください",
          );
          return;
        }
        next = r.log;
        total += r.rows;
      }
      onLog(next);
      setReading(null);
      const where = outs.length > 1 ? `（${outs.length}枚を、1枚ずつ別の取り込みにしました。重なった行は2回数えません）` : "";
      setMsg(`「${accLabel(reading.account)}」に ${total}行を取り込みました${where}`);
      const first = outs[0] as ReadOk;
      const f = outs.length === 1 && !isImageRead(first) ? formatToLearn(first, reading.kind, at) : null;
      if (f !== null) {
        try {
          onOffice(await host.learn([], [f]));
        } catch {
          setMsg(`「${accLabel(reading.account)}」に ${total}行を取り込みました（列の対応付けは覚えられませんでした）`);
        }
      }
    } finally {
      setBusy(false);
    }
  };
  const dropItem = (i: number) => {
    if (reading === null) return;
    const items = reading.items.filter((_, k) => k !== i);
    if (items.length === 0) return setReading(null);
    setReading({ ...reading, items, index: Math.min(reading.index, items.length - 1), ...periodFor(reading.account, items, reading) });
  };

  if (log.accounts.length === 0)
    return (
      <div class="st-step" data-statement-step="import">
        <p class="st-lead">先に、明細を取り込む口座・カードを登録してください。</p>
        <div class="rp-actions">
          <button type="button" class="btn primary" onClick={onAccounts}>
            口座・カードの登録へ
          </button>
        </div>
      </div>
    );
  const out = cur?.out;
  const image = cur !== undefined && cur.rows !== null;
  const rowCount = reading === null ? 0 : reading.items.reduce((n, it) => n + (it.rows ?? it.out.rows).length, 0);
  const pp = reading !== null ? periodProblem(reading.period, readingSpan(reading.items), statementAllowance(reading.period, reading.items.map((it) => it.out), readingDates(reading.items))) : null;
  return (
    <div class="st-step" data-statement-step="import">
      <p class="st-lead">口座・カードを選んでから、明細のファイル（CSV・TSV・PDF、明細の写真・スクショ）を選びます。写真・スクショは何枚かまとめて選べます。読むのはこの PC の中だけで、外には送りません（文字は PC の OS の文字認識で読みます）。</p>
      {reading === null ? <ShootingTips /> : null}
      <div class="st-pick" role="radiogroup" aria-label="取り込む口座・カード">
        {log.accounts.map((a) => (
          <button type="button" role="radio" key={a.id} aria-checked={account === a.id} class={account === a.id ? "on" : ""} onClick={() => setAccount(a.id)} data-statement-pick={a.kind}>
            <span class={`st-kind k-${a.kind}`}>{KIND_LABELS[a.kind]}</span>
            {a.label}
          </button>
        ))}
      </div>
      <div class="rp-actions">
        <button type="button" class="btn primary" disabled={busy || acc === null} onClick={() => void pick()} data-statement-open>
          {busy && reading === null ? "読んでいます…" : "明細のファイルを選ぶ"}
        </button>
      </div>
      {msg !== null && reading === null ? (
        <p class="hs-msg st-msg" role="status" data-statement-msg>
          {msg}
        </p>
      ) : null}
      {failed !== null ? (
        <div class="st-failed" role="alert">
          <b>読めませんでした</b>
          <IssueList issues={failed} />
        </div>
      ) : null}
      {reading !== null && out !== undefined ? (
        <section class="st-read" aria-label="読んだ明細" data-statement-read>
          <h3 class="st-h3">
            「{accLabel(reading.account)}」の明細を読みました
            <small>
              {READER_TEXT[out.reader.id] ?? "CSV"}
              {reading.items.length > 1 ? `・${reading.items.length}枚` : ""}・{rowCount}行{out.skipped > 0 ? `（読み飛ばした行 ${out.skipped}）` : ""}
            </small>
          </h3>
          {image && out.mappingSource === "reader" ? null : <p class={`rp-note${out.needsMapping ? " warn" : ""}`}>{SOURCE_TEXT[out.mappingSource]}</p>}
          <IssueList issues={out.issues} info />
          {out.yearless !== undefined ? (
            <div class="st-period st-year" data-statement-year>
              <label>
                <span class="st-period-h">年の書かれていない日付の年</span>{" "}
                <select value={String(out.yearless.year ?? out.yearless.suggested)} disabled={busy} onChange={(e) => void reyear(Number((e.currentTarget as HTMLSelectElement).value))} data-statement-year-select>
                  {yearChoices(out.yearless.suggested).map((o) => (
                    <option key={o.value} value={String(o.value)}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                日付に年が書かれていない明細です（{out.yearless.rows}行）。いちばん新しい日（{Number(out.yearless.end.slice(0, 2))}月{Number(out.yearless.end.slice(3, 5))}日）の年を選んでください。それより後の月日は前の年として読みます（推定の年は、いちばん新しい日が今日より後にならない年です）。
              </small>
            </div>
          ) : null}
          {showMap ? (
            <MappingEditor out={out} busy={busy} onMapping={(m) => void remap(m)} />
          ) : (
            <button type="button" class="btn small" onClick={() => setShowMap(true)} data-statement-show-mapping>
              列の対応付けを見る・選び直す
            </button>
          )}
          {image && showMap ? <p class="rp-note">列を選び直すと、画像の横で直した行は読み直した行に戻ります。</p> : null}
          {image ? (
            <>
              <ImageCheck items={reading.items.map((it) => ({ bytes: it.bytes, out: it.out, rows: it.rows ?? [], ...(it.totalMarked === true ? { totalMarked: true } : {}) }))} index={reading.index} kind={reading.kind} busy={busy} onIndex={(i) => setReading({ ...reading, index: i })} onRows={setRows} />
              {reading.items.length > 1 ? (
                <div class="rp-actions">
                  <button type="button" class="btn small" disabled={busy} onClick={() => dropItem(reading.index)} data-statement-image-drop>
                    この画像（{reading.index + 1}枚目）を外す
                  </button>
                </div>
              ) : null}
              <ShootingTips compact />
            </>
          ) : null}
          <div class="st-period" data-statement-period={reading.suggested.basis}>
            <span class="st-period-h">明細の期間</span>
            <input type="date" value={reading.period.from} onInput={(e) => setReading({ ...reading, periodEdited: true, period: { ...reading.period, from: (e.currentTarget as HTMLInputElement).value } })} aria-label="期間の始め" data-statement-from />
            〜
            <input type="date" value={reading.period.to} onInput={(e) => setReading({ ...reading, periodEdited: true, period: { ...reading.period, to: (e.currentTarget as HTMLInputElement).value } })} aria-label="期間の終わり" data-statement-to />
            <button type="button" class="btn small" disabled={reading.period.from === "" || reading.period.to === ""} onClick={() => setReading({ ...reading, periodEdited: true, period: monthsOf(reading.period) })} data-statement-months>
              月の初日〜末日にそろえる
            </button>
            <small>
              {reading.suggested.basis === "statement"
                ? "明細に書かれた期間（ご利用期間など）を入れています。"
                : reading.suggested.basis === "household" && reading.suggested.usage !== null
                  ? `この明細の使った日は ${dateText(reading.suggested.usage.from)}〜${dateText(reading.suggested.usage.to)} だけなので、ほかの口座の明細と同じ期間にしています（ほとんど使っていないカードの数行を、その数日で割ると月平均が大きく出るため）。新しいカード・短い期間だけの明細なら、その明細の期間に直してください。`
                  : "使った日の最初と最後に、使った日の間隔の分を前後に足した期間です（明細の初めと終わりの使っていない日も入れるため）。"}
              月平均は、この期間の合計を期間の日数で割って出します。明細の期間（ご利用期間・書き出した期間）が分かれば、その期間に直してください。1か月分・3か月分の明細でも同じです（使った日より狭くはできません）。
            </small>
          </div>
          {pp !== null ? <p class="st-err">{pp}</p> : null}
          {msg !== null ? (
            <p class="hs-msg st-msg" role="status" data-statement-msg>
              {msg}
            </p>
          ) : null}
          {same !== null ? (
            <div class="rp-note warn" role="alert" data-statement-same>
              <p>
                同じ明細ではありませんか？（「{accLabel(same.account)}」の口座と {same.matched}件が同じです。取り込もうとしている {same.rows}行のうち、使った日・金額・店が同じ行の数）
              </p>
              <p>同じ明細を2つの口座に入れると、生活費が2倍近くに数えられます。家族のそれぞれのカードなど、別の明細なら、そのまま取り込めます。</p>
              <div class="rp-actions">
                <button type="button" class="btn" disabled={busy} onClick={() => void take(true)} data-statement-same-take>
                  別の明細として取り込む
                </button>
                <button type="button" class="btn primary" onClick={() => setReading(null)} data-statement-same-cancel>
                  やめる
                </button>
              </div>
            </div>
          ) : (
            <div class="rp-actions">
              <button type="button" class="btn primary" disabled={busy || rowCount === 0 || pp !== null || editProblem} onClick={() => void take()} data-statement-take>
                取り込む（{rowCount}行）
              </button>
              <button type="button" class="btn" onClick={() => setReading(null)} data-statement-take-cancel>
                キャンセル
              </button>
            </div>
          )}
        </section>
      ) : null}
      {log.imports.length > 0 ? (
        <>
          <h3 class="st-h3">取り込んだ明細</h3>
          <table class="st-imports">
            <thead>
              <tr>
                <th>口座・カード</th>
                <th>期間</th>
                <th>行</th>
                <th>仕分けに使う</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {log.imports.map((i) => (
                <tr key={i.id} class={i.include ? "" : "off"} data-statement-import>
                  <td>{accLabel(i.account)}</td>
                  <td class="st-imp-period">
                    <input type="date" value={i.period.from} aria-label="期間の始め" onChange={(e) => changePeriod(i.id, { from: (e.currentTarget as HTMLInputElement).value, to: i.period.to })} />
                    〜
                    <input type="date" value={i.period.to} aria-label="期間の終わり" onChange={(e) => changePeriod(i.id, { from: i.period.from, to: (e.currentTarget as HTMLInputElement).value })} />
                    {periodMsg?.id === i.id ? (
                      <p class="st-err" role="alert" data-statement-period-problem>
                        {periodMsg.text}
                      </p>
                    ) : null}
                  </td>
                  <td class="num">{i.rows.length}</td>
                  <td>
                    <input type="checkbox" checked={i.include} aria-label="仕分けに使う" onChange={(e) => onLog(setInclude(log, i.id, (e.currentTarget as HTMLInputElement).checked))} />
                  </td>
                  <td>
                    {removing === i.id ? (
                      <span class="st-ask" data-statement-import-remove-ask>
                        <small class="st-ask-q">この明細を外しますか（元に戻せません）</small>
                        <span class="st-ask-acts">
                          <button type="button" class="btn small danger" onClick={() => onLog(removeImport(log, i.id))} data-statement-import-remove-go>
                            外す
                          </button>
                          <button type="button" class="btn small" onClick={() => setRemoving(null)} data-statement-import-remove-cancel>
                            やめる
                          </button>
                        </span>
                      </span>
                    ) : (
                      <button type="button" class="btn small" onClick={() => setRemoving(i.id)} data-statement-import-remove>
                        外す
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div class="rp-actions st-next">
            <button type="button" class="btn primary" onClick={onNext} data-statement-next>
              ヒアリングへ
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

// ---- 3 ヒアリング ----

function CategoryButtons({ current, onPick, compact = false }: { current: StatementCategory | null; onPick: (c: StatementCategory) => void; compact?: boolean }) {
  const [more, setMore] = useState(false);
  const groups = compact && !more ? CATEGORY_GROUPS.slice(0, 1) : CATEGORY_GROUPS;
  return (
    <div class="st-cats">
      {groups.map((g) => (
        <div key={g.label} class="st-cat-g" role="group" aria-label={g.label}>
          {CATEGORY_GROUPS.length > 1 && (!compact || more) ? <small>{g.label}</small> : null}
          {g.ids.map((id) => (
            <button type="button" key={id} class={current === id ? "on" : ""} aria-pressed={current === id} onClick={() => onPick(id)} data-statement-cat={id}>
              {categoryShort(id)}
            </button>
          ))}
        </div>
      ))}
      {compact ? (
        <button type="button" class="st-more" onClick={() => setMore(!more)} aria-expanded={more}>
          {more ? "▲ 基本生活費だけにする" : "▼ ほかの項目（住居・車・一時的支出など）"}
        </button>
      ) : null}
    </div>
  );
}

function ReviewCard({ item, label, owners, onDecide }: { item: ReviewItem; label: string; owners: { value: string; label: string }[]; onDecide: (d: { category?: StatementCategory | null; bucket?: Bucket; share?: string; owner?: string | null }) => void }) {
  const [askShare, setAskShare] = useState(false);
  const [custom, setCustom] = useState("");
  const [catOpen, setCatOpen] = useState(item.category === null);
  const cs = shareOfPercent(Number(custom));
  return (
    <li class="st-item" data-statement-review={item.reasons[0]}>
      <div class="st-item-h">
        <span class="st-date">{dateText(item.date)}</span>
        <b class="st-merchant">{item.merchant}</b>
        <span class="st-amt">{yen(item.amount)}</span>
      </div>
      <div class="st-item-meta">
        <span>{label}</span>
        <label class="st-owner">
          持ち主
          <select value={item.owner ?? ""} onChange={(e) => onDecide({ owner: (e.currentTarget as HTMLSelectElement).value || null })}>
            <option value="">明細の持ち主のまま</option>
            {owners.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <span class="st-reason">{item.reasonText}</span>
      </div>
      <div class="st-item-cat">
        <span>項目: </span>
        <button type="button" class="st-catnow" onClick={() => setCatOpen(!catOpen)} aria-expanded={catOpen}>
          {item.category === null ? "分からない（選ぶ）" : categoryShort(item.category)} {catOpen ? "▲" : "▼"}
        </button>
      </div>
      {catOpen ? (
        <CategoryButtons
          compact
          current={item.category}
          onPick={(c) => {
            onDecide({ category: c });
            setCatOpen(false);
          }}
        />
      ) : null}
      <p class="st-now" data-statement-now={item.bucket}>
        いまは「{BUCKET_BUTTONS[item.bucket]}」に入れています。変えるときは、下のボタンを押します。
      </p>
      <div class="st-buckets" role="group" aria-label="どこに入れるか">
        {item.allowed.map((b) => (
          <button
            type="button"
            key={b}
            class={`b-${b}${item.bucket === b ? " now" : ""}`}
            onClick={() => {
              if (b === "business") setAskShare(true);
              else onDecide({ bucket: b });
            }}
            data-statement-bucket={b}
          >
            {BUCKET_BUTTONS[b]}
          </button>
        ))}
      </div>
      {askShare ? (
        <div class="st-share" role="group" aria-label="事業で使った割合">
          <span>事業で使った割合</span>
          {SHARE_CHOICES.map((p) => (
            <button type="button" key={p} onClick={() => onDecide({ bucket: "business", share: shareOfPercent(p) ?? "1" })} data-statement-share={p}>
              {p}%
            </button>
          ))}
          <label>
            <input type="number" min={1} max={100} value={custom} onInput={(e) => setCustom((e.currentTarget as HTMLInputElement).value)} aria-label="割合（％）" />%
          </label>
          <button type="button" class="btn small" disabled={cs === null} onClick={() => cs !== null && onDecide({ bucket: "business", share: cs })}>
            決める
          </button>
        </div>
      ) : null}
    </li>
  );
}

// ---- 3 の中: 確認シート（前もってお客さまに印を付けてもらう表計算のファイル） ----

function SheetSection({ wh, log, an, office, host, customerNo, onLog, onLearn }: { wh: WorkingHousehold; log: StatementLog; an: Analysis; office: StatementOfficeData; host: StatementHost; customerNo?: string; onLog: (l: StatementLog) => void; onLearn: (e: ReturnType<typeof decide>["learn"]) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SaveOutcome | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [read, setRead] = useState<SheetRead | null>(null);
  const [failed, setFailed] = useState<readonly Issue[] | null>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  const rest = an.review.length;
  const plan = useMemo(() => sheetPlan(an), [an]);
  const requests = log.requests ?? [];
  const write = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const at = approvalTime();
      const r = await exportMarkSheet(wh, an, { random: randomBytes(), at, appVersion: APP_VERSION, ...(customerNo !== undefined ? { customerNo } : {}) });
      const out = await host.saveSheet(r.bytes, { customerNo: customerNo ?? "", exportedOn: at.slice(0, 10) });
      setSaved(out);
      // 依頼の記録は保存したときだけ残す（取り込むときに、これを正にして読む）
      if (out.saved) onLog(withSheetRequest(log, r.request));
      setAsking(false);
    } catch (e) {
      setErr(typeof e === "string" ? e : e instanceof Error ? e.message : "E_STATEMENT_SHEET_EXPORT");
    } finally {
      setBusy(false);
    }
  };
  const open = async () => {
    setBusy(true);
    setFailed(null);
    setMsg(null);
    setSaved(null);
    try {
      const bytes = await host.openSheet();
      if (bytes === null) return;
      const r = await readSheet(bytes, wh, an);
      if (!r.ok) {
        setFailed(r.issues);
        setRead(null);
        return;
      }
      setRead(r);
      setSel(defaultMarkSelection(r.candidates));
    } catch (e) {
      setFailed([{ level: "error", code: "S_SHEET_FILE", message: e === "E_IMPORT_TOO_LARGE" ? "ファイルが大きすぎます（10MBまで）" : `読み込めませんでした（${typeof e === "string" ? e : "E_STATEMENT_SHEET_OPEN"}）` }]);
    } finally {
      setBusy(false);
    }
  };
  const take = () => {
    if (read === null) return;
    const r = approveMarks(log, read, sel, office.dictionary, approvalTime());
    onLog(r.log);
    if (r.learn.length > 0) onLearn(r.learn);
    setMsg(`お客さまの印 ${r.lines}行${r.decided !== r.lines ? `（明細の ${r.decided}行）` : ""}を仕分けに入れました${read.unmarked > 0 ? `（印の無い ${read.unmarked}行は確認する行のまま残っています）` : ""}`);
    setRead(null);
  };
  const toggle = (no: number, on: boolean) =>
    setSel((x) => {
      const n = new Set(x);
      if (on) n.add(no);
      else n.delete(no);
      return n;
    });
  return (
    <section class="st-sec st-sheet" aria-label="確認シート" data-statement-sheet>
      <h3 class="st-h3">
        確認シート（お客さまに前もって印を付けてもらう）<small>確認する行を表計算のファイル（.xlsx）に書き出し、お客さまが選んだ印を読み込みます。読み込んだ印は、ここで確認してから入れます</small>
      </h3>
      <div class="rp-actions">
        <button type="button" class="btn" disabled={busy || rest === 0} onClick={() => setAsking(true)} data-statement-sheet-export>
          確認シートを書き出す（{plan.lines.length}行）
        </button>
        <button type="button" class="btn" disabled={busy || requests.length === 0} onClick={() => void open()} data-statement-sheet-open>
          {busy && !asking ? "読んでいます…" : "印の付いたシートを読み込む"}
        </button>
      </div>
      {asking ? (
        <div class="st-sheet-ask" role="alert" data-statement-sheet-warn>
          <IssueList issues={markSheetWarnings(plan)} info />
          <p class="rp-note">シートには、日付・店・金額・口座の呼び名・お使いになった方と、選ぶ欄だけが載ります（お名前・世帯の番号は載りません）。分からない店は同じ店を1行にまとめ（期間・回数・合計）、答えはその店の行すべてに使います。高額の行などは1行ずつ載せます。</p>
          <div class="rp-actions">
            <button type="button" class="btn primary" disabled={busy} onClick={() => void write()} data-statement-sheet-go>
              {busy ? "作っています…" : "わかりました。書き出す"}
            </button>
            <button type="button" class="btn" onClick={() => setAsking(false)} data-statement-sheet-cancel>
              キャンセル
            </button>
          </div>
        </div>
      ) : null}
      {err !== null ? <p class="st-err">書き出せませんでした（{err}）</p> : null}
      {saved !== null ? (
        <p class={`rp-note${saved.syncFolder ? " warn" : ""}`} role="status" data-statement-sheet-saved={saved.saved ? "1" : "0"}>
          {saved.saved ? `「${saved.fileName ?? ""}」を保存しました。${saved.syncFolder ? "同期フォルダの中です。" : ""}お客さまに送ってください。返ってきたら「印の付いたシートを読み込む」から読みます。` : "保存しませんでした。"}
        </p>
      ) : null}
      {msg !== null ? (
        <p class="hs-msg st-msg" role="status" data-statement-sheet-msg>
          {msg}
        </p>
      ) : null}
      {failed !== null ? (
        <div class="st-failed" role="alert" data-statement-sheet-failed>
          <b>読み込めませんでした</b>
          <IssueList issues={failed} />
        </div>
      ) : null}
      {requests.length > 0 ? (
        <ul class="hs-list st-requests">
          {[...requests].reverse().map((r) => (
            <li key={r.id}>
              {r.id}: {dateText(r.at)} に {requestSize(r).lines}行{requestSize(r).rows !== requestSize(r).lines ? `（明細の ${requestSize(r).rows}行）` : ""}を書き出し
              {r.received.length > 0 ? `・${dateText(r.received.at(-1)?.at ?? "")} に取り込み（${r.received.at(-1)?.decided ?? 0}行）` : "・まだ返っていません"}
            </li>
          ))}
        </ul>
      ) : null}
      {read !== null ? (
        <div class="st-marks" data-statement-marks>
          <h3 class="st-h3">
            お客さまの印（依頼 {read.request.id}）<small>チェックした行だけを仕分けに入れます。要確認の行は、理由を見てからチェックしてください</small>
          </h3>
          <IssueList issues={read.issues} />
          {read.candidates.length > 0 ? (
            <table class="st-decided st-marks-t">
              <thead>
                <tr>
                  <th />
                  <th>番号</th>
                  <th>使った日（まとめた店は期間・回数）</th>
                  <th>店</th>
                  <th class="num">金額</th>
                  <th>お客さまの印</th>
                  <th>メモ・確認すること</th>
                </tr>
              </thead>
              <tbody>
                {read.candidates.map((c) => (
                  <tr key={c.no} class={c.status === "needsReview" ? "attn" : ""} data-statement-mark={c.status}>
                    <td>
                      <input type="checkbox" checked={sel.has(c.no)} aria-label={`${c.no}番を入れる`} onChange={(e) => toggle(c.no, (e.currentTarget as HTMLInputElement).checked)} />
                    </td>
                    <td class="num">{c.no}</td>
                    <td>{markDateText(c)}</td>
                    <td>
                      {c.merchant}
                      {c.kind === "shop" ? <small class="st-note">同じ店の {c.count}行にまとめて入れます</small> : null}
                    </td>
                    <td class="num">{c.kind === "shop" ? `合計 ${yen(c.amount)}` : yen(c.amount)}</td>
                    <td>
                      <b>{markText(c)}</b>
                      {c.status === "needsReview" ? <span class="hs-kind review">要確認</span> : null}
                    </td>
                    <td>
                      {c.memo !== undefined ? <span class="st-memo">「{c.memo}」</span> : null}
                      {c.notes.map((n, i) => (
                        <small key={i} class="st-note">
                          {n}
                        </small>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p class="rp-note">印の付いた行はありませんでした。</p>
          )}
          {read.memos.length > 0 ? (
            <>
              <h3 class="st-h3">メモだけの行（確認する行のまま）</h3>
              <ul class="hs-list">
                {read.memos.map((m) => (
                  <li key={m.no}>
                    {m.no}番 {markDateText(m)} {m.merchant} {m.kind === "shop" ? `合計 ${yen(m.amount)}` : yen(m.amount)}: 「{m.memo}」
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <p class="rp-note">メモは画面に出すだけで、保存しません。印の無い明細の行（{read.unmarked}行）は確認する行のまま残ります。同じ店をまとめた行の印は、書き出したときのその店の行すべてに入ります（書き出した後に取り込んだ行には入りません）。</p>
          <div class="rp-actions">
            <button type="button" class="btn primary" disabled={sel.size === 0} onClick={take} data-statement-marks-approve>
              承認して仕分けに入れる（{sel.size}行）
            </button>
            <button type="button" class="btn" onClick={() => setRead(null)} data-statement-marks-cancel>
              キャンセル
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function ReviewStep({ wh, log, an, office, host, customerNo, householdId, onLog, onLearn, onNext }: { wh: WorkingHousehold; log: StatementLog; an: Analysis; office: StatementOfficeData; host: StatementHost; customerNo?: string; householdId?: string; onLog: (l: StatementLog) => void; onLearn: (e: ReturnType<typeof decide>["learn"]) => void; onNext: () => void }) {
  const [asRule, setAsRule] = useState(false);
  const [showDecided, setShowDecided] = useState(false);
  const [rule, setRule] = useState<{ category: StatementCategory; owner: string; bucket: Bucket; share: string }>({ category: "communication", owner: "", bucket: "business", share: "50" });
  const owners = ownerOptions(wh);
  const ownerName = new Map(owners.map((o) => [o.value, o.label]));
  const accounts = new Map(log.accounts.map((a) => [a.id, a]));
  const others = otherReview(an.review);
  const decided = decidedRows(an.rows);
  const styles = styleRows(wh);
  const rest = an.review.length;
  const apply = (decisions: Parameters<typeof decide>[1], extra?: (l: StatementLog) => StatementLog) => {
    const at = approvalTime();
    const r = decide(log, decisions, office.dictionary, at, householdId);
    onLog(extra !== undefined ? extra(r.log) : r.log);
    if (r.learn.length > 0) onLearn(r.learn);
  };
  const itemLabel = (it: ReviewItem) => {
    const a = accounts.get(it.account);
    return `${a?.label ?? ""}${it.owner !== null ? `・${ownerName.get(it.owner) ?? ""}` : ""}`;
  };
  const allBuckets: Bucket[] = ["reimbursable", "business", "company", "oneOff", "excluded", "household"];
  const ruleShare = shareOfPercent(Number(rule.share));
  return (
    <div class="st-step" data-statement-step="review">
      <div class={`st-progress${rest === 0 ? " done" : ""}`} role="status" data-statement-rest={rest}>
        {rest === 0 ? "確認する行はありません。「生活費の候補」で数を確認してください" : `確認する行 あと ${rest}行`}
        <small>（取り込んだ行 {an.rows.length}・決めた行 {decided.length}）</small>
      </div>

      <SheetSection wh={wh} log={log} an={an} office={office} host={host} {...(customerNo !== undefined ? { customerNo } : {})} onLog={onLog} onLearn={onLearn} />

      <section class="st-sec" aria-label="働き方">
        <h3 class="st-h3">
          働き方<small>持ち主の働き方で、選べる区分が変わります（副業のときは2つ選びます）</small>
        </h3>
        <ul class="st-styles">
          {styles.map((s) => (
            <li key={s.member} data-statement-style={s.member}>
              <b>{s.label}</b>
              <span class="st-chips" role="group" aria-label={`${s.label}の働き方`}>
                {STYLE_CHOICES.map((st) => {
                  const on = s.styles.includes(st);
                  return (
                    <button
                      type="button"
                      key={st}
                      class={on ? "on" : ""}
                      aria-pressed={on}
                      onClick={() => {
                        const cur = s.styles.filter((x) => x !== "none");
                        onLog(setStyles(log, s.member, on ? cur.filter((x) => x !== st) : [...cur, st]));
                      }}
                      data-statement-style-pick={st}
                    >
                      {WORK_STYLE_LABELS[st]}
                    </button>
                  );
                })}
              </span>
              <small>
                選べる区分: {s.buckets.map((b) => BUCKET_BUTTONS[b]).join("・")}
                {s.chosen ? (
                  <>
                    （働き方の期間では {s.fromPeriods.map((x) => WORK_STYLE_LABELS[x]).join("・")}）{" "}
                    <button type="button" class="st-link" onClick={() => onLog(setStyles(log, s.member, null))}>
                      働き方の期間に戻す
                    </button>
                  </>
                ) : null}
              </small>
            </li>
          ))}
        </ul>
      </section>

      {an.unknown.length > 0 ? (
        <section class="st-sec" aria-label="辞書で分からない店">
          <h3 class="st-h3">
            辞書で分からない店（{an.unknown.length}店）<small>項目を選ぶと、同じ店の行にまとめて入ります。次からこの事務所では、同じ店を同じ項目にします（使うのは店の名前と項目だけ）。区分（事業の経費など）を決める行は、項目を選んだ後に下に出ます</small>
          </h3>
          <ul class="st-items">
            {an.unknown.map((u) => (
              <li key={u.key} class="st-item" data-statement-unknown>
                <div class="st-item-h">
                  <b class="st-merchant">{u.label}</b>
                  <span class="st-amt">
                    {u.count}回・{u.count > 1 ? `${dateText(u.from)}〜${dateText(u.to)}・合計 ` : `${dateText(u.from)}・`}
                    {yen(u.total)}
                  </span>
                </div>
                <CategoryButtons compact current={null} onPick={(c) => apply(u.rows.map((r) => ({ importId: r.importId, rowId: r.rowId, category: c })))} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {others.length > 0 ? (
        <section class="st-sec" aria-label="確認する行">
          <h3 class="st-h3">
            確認する行（{others.length}行）<small>どこに入れるかをボタンで決めます</small>
          </h3>
          <label class="hs-check st-asrule">
            <input type="checkbox" checked={asRule} onChange={(e) => setAsRule((e.currentTarget as HTMLInputElement).checked)} data-statement-asrule />
            決めた区分を、同じ店の世帯の決まりにする（この世帯の同じ店の行にも使う）
          </label>
          <ul class="st-items">
            {others.map((it) => (
              <ReviewCard
                key={`${it.importId}:${it.rowId}`}
                item={it}
                label={itemLabel(it)}
                owners={owners}
                onDecide={(d) =>
                  apply([{ importId: it.importId, rowId: it.rowId, ...d }], asRule && d.bucket !== undefined ? (l) => putRule(l, { match: { key: it.key }, ...(it.owner !== null ? { owner: it.owner } : {}), bucket: d.bucket as Bucket, ...(d.share !== undefined ? { share: d.share } : {}) }, newId(), approvalTime()) : undefined)
                }
              />
            ))}
          </ul>
        </section>
      ) : null}

      <section class="st-sec" aria-label="世帯の決まり">
        <h3 class="st-h3">
          世帯の決まり<small>「通信の半分は事業」のような、この世帯だけの決まり（事務所の辞書には入れません）</small>
        </h3>
        {log.rules.length > 0 ? (
          <ul class="st-rules">
            {log.rules.map((r) => (
              <li key={r.id}>
                {"key" in r.match ? `店「${r.match.key}」` : `項目「${categoryShort(r.match.category)}」`} → {BUCKET_BUTTONS[r.bucket]}
                {r.bucket === "business" && r.share !== undefined ? ` ${percentText(r.share)}` : ""}
                {r.owner !== undefined ? `（${ownerName.get(r.owner) ?? ""}の行）` : ""}
                <button type="button" class="btn small" onClick={() => onLog(removeRule(log, r.id))}>
                  外す
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div class="st-rule-form">
          <select value={rule.category} aria-label="項目" onChange={(e) => setRule({ ...rule, category: (e.currentTarget as HTMLSelectElement).value as StatementCategory })}>
            {CATEGORY_GROUPS.flatMap((g) => g.ids).map((id) => (
              <option key={id} value={id}>
                {categoryShort(id)}
              </option>
            ))}
          </select>
          <select value={rule.owner} aria-label="持ち主" onChange={(e) => setRule({ ...rule, owner: (e.currentTarget as HTMLSelectElement).value })}>
            <option value="">全員の行</option>
            {owners.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}の行
              </option>
            ))}
          </select>
          →
          <select value={rule.bucket} aria-label="区分" onChange={(e) => setRule({ ...rule, bucket: (e.currentTarget as HTMLSelectElement).value as Bucket })}>
            {allBuckets.map((b) => (
              <option key={b} value={b}>
                {BUCKET_BUTTONS[b]}
              </option>
            ))}
          </select>
          {rule.bucket === "business" ? (
            <label>
              <input type="number" min={1} max={100} value={rule.share} aria-label="割合（％）" onInput={(e) => setRule({ ...rule, share: (e.currentTarget as HTMLInputElement).value })} />%
            </label>
          ) : null}
          <button
            type="button"
            class="btn small"
            disabled={rule.bucket === "business" && ruleShare === null}
            onClick={() => onLog(putRule(log, { match: { category: rule.category }, ...(rule.owner !== "" ? { owner: rule.owner } : {}), bucket: rule.bucket, ...(rule.bucket === "business" && ruleShare !== null ? { share: ruleShare } : {}) }, newId(), approvalTime()))}
            data-statement-rule-add
          >
            決まりを足す
          </button>
        </div>
        <p class="rp-note">持ち主の働き方で選べない区分の決まりは使いません（会社員の行に「事業の経費」など）。</p>
      </section>

      {decided.length > 0 ? (
        <section class="st-sec" aria-label="決めた行">
          <button type="button" class="st-more" onClick={() => setShowDecided(!showDecided)} aria-expanded={showDecided}>
            {showDecided ? "▲" : "▼"} 決めた行（{decided.length}行）
          </button>
          {showDecided ? (
            <table class="st-decided">
              <tbody>
                {decided.map((r) => (
                  <tr key={`${r.importId}:${r.row.id}`}>
                    <td>{dateText(r.row.date)}</td>
                    <td>{r.row.merchant}</td>
                    <td class="num">{yen(r.row.amount)}</td>
                    <td>{r.category === null ? "分からない" : categoryShort(r.category)}</td>
                    <td>
                      {BUCKET_BUTTONS[r.bucket]}
                      {r.share !== undefined ? ` ${percentText(r.share)}` : ""}
                    </td>
                    <td>
                      <button type="button" class="btn small" onClick={() => apply([{ importId: r.importId, rowId: r.row.id, category: null, bucket: null, share: null, owner: null }])}>
                        取り消す
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </section>
      ) : null}
      <div class="rp-actions st-next">
        <button type="button" class="btn primary" onClick={onNext} data-statement-next>
          生活費の候補へ
        </button>
      </div>
    </div>
  );
}

// ---- 4 生活費の候補 ----

/** 数えたもの・数えなかったものの表の行（明細の期間の合計） */
const TALLY_ROWS: readonly { key: keyof Analysis["summary"]["tally"]; counted: boolean; label: string }[] = [
  { key: "living", counted: true, label: "基本生活費（月平均に入れた）" },
  { key: "reference", counted: true, label: "住居・教育・保険・車・税（参考。それぞれの入力項目で入れる）" },
  { key: "oneOff", counted: true, label: "一時的支出（月平均から外して、下の一時的支出に出す）" },
  { key: "outside", counted: true, label: "家計の外（立替・事業の経費・会社の経費）" },
  { key: "cardPayment", counted: false, label: "カード会社への引き落とし（カードの明細の行で数える）" },
  { key: "deposit", counted: false, label: "入金（給与・振込・ATM の預け入れ・返金など）" },
  { key: "transfer", counted: false, label: "振替・積立・証券など（除外にしたものも）" },
  { key: "tax", counted: false, label: "税・社会保険料（計算で出すもの）" },
  { key: "duplicate", counted: false, label: "二重の行・返品とその元の行の組" },
];

function ResultStep({ wh, log, an, office, onLog, onApprove }: { wh: WorkingHousehold; log: StatementLog; an: Analysis; office: StatementOfficeData; onLog: (l: StatementLog) => void; onApprove: (next: WorkingHousehold, n: number) => void }) {
  const s = an.summary;
  const [allOneOffs, setAllOneOffs] = useState(false);
  const ref = useMemo(() => newId(), [s]);
  const list = useMemo(() => candidatesOf(wh, s, ref, newId), [wh, s, ref]);
  const [sel, setSel] = useState<Set<string>>(() => defaultCandidateSelection(list));
  useEffect(() => setSel(defaultCandidateSelection(list)), [list]);
  const owners = new Map(ownerOptions(wh).map((o) => [o.value, o.label]));
  const accounts = new Map(log.accounts.map((a) => [a.id, a.label]));
  const max = Math.max(1, ...s.living.map((l) => l.monthly));
  const toggle = (c: StatementCandidate, on: boolean) =>
    setSel((x) => {
      const n = new Set(x);
      if (on) n.add(c.id);
      else n.delete(c.id);
      return n;
    });
  if (s.days === 0)
    return (
      <div class="st-step" data-statement-step="result">
        <IssueList issues={s.notices} />
        <p class="st-lead">明細を取り込むと、ここに月平均と生活費の候補が出ます。</p>
      </div>
    );
  const range = s.from !== null && s.to !== null ? { from: s.from, to: s.to } : null;
  return (
    <div class="st-step" data-statement-step="result">
      <IssueList issues={s.notices} />
      {range !== null && s.shortAccounts.length > 0 ? (
        <section class="st-sec st-short" aria-label="期間の短い口座" data-statement-short>
          <h3 class="st-h3">
            期間の短い口座・カード<small>何か月分の明細かで、月平均の割り方を選んでください</small>
          </h3>
          <ul class="st-items">
            {s.shortAccounts.map((a) => {
              const ch = shortAccountChoice(wh, office.dictionary, a.account, range);
              return (
                <li key={a.account} class="st-item" data-statement-short-account={a.account}>
                  <p>
                    「{a.label}」の明細は {monthsText(a.days)}か月分です。この口座の期間で割ると基本生活費は 月{yen(ch.own)}、ほかの明細と同じ期間（{dateText(range.from)}〜{dateText(range.to)}）で割ると 月{yen(ch.wide)}です。
                  </p>
                  <p class="rp-note">新しいカード・短い期間の明細だけをもらったときは、いまのまま（この口座の期間で割る）。ほとんど使っていないカードなら、ほかの明細と同じ期間で割ります。</p>
                  <div class="rp-actions">
                    <button type="button" class="btn small" onClick={() => onLog(widenAccountPeriod(log, a.account, range))} data-statement-short-widen>
                      ほかの明細と同じ期間で割る
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <div class="st-basis">
        期間 {dateText(s.from ?? "")}〜{dateText(s.to ?? "")}（{s.months}か月）
        <small>{s.coverage.map((c) => `${accounts.get(c.account) ?? ""} ${(c.days / 30.44).toFixed(1)}か月`).join("・")}・口座ごとの期間で割ってから足しています（使った日で数えます）</small>
      </div>
      <div class="st-result">
        <section class="st-living" aria-label="基本生活費の月平均" data-statement-living>
          <h3 class="st-h3">基本生活費の月平均</h3>
          <div class="st-total">
            月 <b>{s.livingTotal.toLocaleString("ja-JP")}</b>円
          </div>
          <ul class="st-bars">
            {s.living.map((l) => (
              <li key={l.category}>
                <span class="nm">{LIVING_LABELS[l.category]}</span>
                <span class="bar" aria-hidden="true">
                  <i style={{ width: `${Math.round((l.monthly / max) * 100)}%` }} />
                </span>
                <span class="v">{yen(l.monthly)}</span>
                <small>
                  {/* 内訳が1つで、言葉も同じときは繰り返さない */}
                  {l.detail.length === 1 && l.detail[0]?.category !== "unknown" && categoryShort(l.detail[0]?.category as StatementCategory) === LIVING_LABELS[l.category] ? null : l.detail.map((d) => `${d.category === "unknown" ? "分からない店" : categoryShort(d.category)} ${d.monthly.toLocaleString("ja-JP")}`).join("・")}
                  {/* 返品・取り消しが多く月平均が負になった行は 0円で数える（行の額と内訳の和が合わない訳を書く。0180 の4） */}
                  {l.negative !== undefined ? "（返品・取り消しが多く月平均が負のため、0円で数えています）" : null}
                </small>
              </li>
            ))}
          </ul>
          {s.unknownMonthly !== 0 ? <p class="rp-note warn">分からない店の月平均 {yen(s.unknownMonthly)} を「その他」に入れています（ヒアリングで決めると移ります）。</p> : null}
          <h3 class="st-h3">
            数えたもの・数えなかったもの<small>明細の期間の合計です。数え漏れ・数えすぎが無いかを見ます</small>
          </h3>
          <table class="st-tally" data-statement-tally>
            <tbody>
              {TALLY_ROWS.filter((t) => s.tally[t.key].rows > 0).map((t) => (
                <tr key={t.key} class={t.counted ? "" : "off"} data-statement-tally-row={t.key}>
                  <th>{t.counted ? "数えた" : "数えなかった"}</th>
                  <td>{t.label}</td>
                  <td class="num">{s.tally[t.key].rows}行</td>
                  <td class="num">{yen(s.tally[t.key].total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section class="st-side" aria-label="参考の値">
          <h3 class="st-h3">参考（それぞれの入力の欄で入れます）</h3>
          <dl class="st-ref">
            {(
              [
                ["housing", "住居関連"],
                ["education", "教育"],
                ["insurance", "保険"],
                ["car", "車"],
                ["tax", "税・社会保険料（計算で出す分は除く）"],
              ] as const
            )
              .filter(([k]) => s.reference[k] !== 0)
              .map(([k, label]) => (
                <div key={k}>
                  <dt>{label}</dt>
                  <dd>月 {yen(s.reference[k])}</dd>
                </div>
              ))}
            {s.outside.map((o, i) => (
              <div key={`o${i}`}>
                <dt>
                  家計から外した{BUCKET_BUTTONS[o.bucket]}
                  {o.owner !== null ? `（${owners.get(o.owner) ?? ""}）` : ""}
                </dt>
                <dd>月 {yen(o.monthly)}</dd>
              </div>
            ))}
          </dl>
          {s.oneOffs.length > 0 ? (
            <>
              <h3 class="st-h3">一時的支出</h3>
              <ul class="st-oneoffs" data-statement-oneoffs>
                {(allOneOffs ? s.oneOffs : s.oneOffs.slice(0, 12)).map((o) => (
                  <li key={o.durable === true ? `durable/${o.key}` : o.key}>
                    <span class="nm">{o.label}</span>
                    <span class="v">{yen(o.amount)}</span>
                    <small>{oneOffNote(o)}</small>
                  </li>
                ))}
              </ul>
              {s.oneOffs.length > 12 ? (
                <button type="button" class="st-more" onClick={() => setAllOneOffs(!allOneOffs)} aria-expanded={allOneOffs} data-statement-oneoffs-all>
                  {allOneOffs ? "▲ 12件だけにする" : `▼ すべて見る（${s.oneOffs.length}件）`}
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      </div>
      <section class="st-sec st-cands" aria-label="生活費の候補" data-statement-candidates>
        <h3 class="st-h3">
          入力に入れる候補<small>チェックした候補だけを現状に入れます（推定の値として。入れるまでは計算に使いません）</small>
        </h3>
        {list.length === 0 ? <p class="rp-note">入れる候補はありません。</p> : null}
        {list.map((c) => (
          <label key={c.id} class={`hs-cand st-cand${c.status === "needsReview" ? " attn" : ""}`} data-statement-candidate={c.collection}>
            <span class="hs-cand-h">
              <input type="checkbox" checked={sel.has(c.id)} onChange={(e) => toggle(c, (e.currentTarget as HTMLInputElement).checked)} />
              <span class={`hs-kind ${c.op === "add" ? "new" : ""}`}>{c.op === "add" ? "新規" : "変更"}</span>
              <b>{c.title}</b>
              {c.status === "needsReview" ? <span class="hs-kind review">要確認</span> : null}
            </span>
            {beforeText(c) !== null ? <span class="st-before">{beforeText(c)}</span> : null}
            {c.compare !== undefined && c.compare.length > 0 ? (
              <table class="st-compare" data-statement-compare>
                <thead>
                  <tr>
                    <th>内訳</th>
                    <th class="num">今</th>
                    <th class="num">入れる値</th>
                  </tr>
                </thead>
                <tbody>
                  {c.compare.map((r) => (
                    <tr key={r.label} class={r.before !== r.after ? "chg" : ""}>
                      <td>{r.label}</td>
                      <td class="num">{r.before === null ? "—" : yen(r.before)}</td>
                      <td class="num">{r.after === null ? "（外す）" : r.before === r.after ? "今のまま" : yen(r.after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {c.note !== null ? <span class="rp-note">{c.note}</span> : null}
          </label>
        ))}
        <div class="rp-actions">
          <button type="button" class="btn primary" disabled={sel.size === 0} onClick={() => onApprove(approve(wh, list, sel, s, ref, approvalTime()), sel.size)} data-statement-approve>
            承認して現状に入れる（{sel.size}件）
          </button>
        </div>
      </section>
      {log.applied.length > 0 ? (
        <section class="st-sec" aria-label="取り込んだ記録">
          <h3 class="st-h3">取り込んだ記録</h3>
          <ul class="hs-list">
            {log.applied.map((a) => (
              <li key={a.id}>
                {listDateTimeWritten(a.at)} に {a.items.length}件を入れました（{dateText(a.basis.from)}〜{dateText(a.basis.to)}、{a.basis.months}か月の明細から）
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

// ---- パネル ----

export function StatementPanel({ wh, host, onLog, onApprove, onApproved, onClose, initialStep, customerNo, householdId }: PanelProps) {
  const log = logOf(wh);
  const [step, setStep] = useState<Step>(initialStep ?? (log.accounts.length === 0 ? "accounts" : log.imports.length === 0 ? "import" : "review"));
  const [office, setOffice] = useState<StatementOfficeData | null>(null);
  const [officeErr, setOfficeErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // 読んだのに取り込んでいない明細があるか（閉じる前に聞く。手順を切り替えても、読んだ明細は残す）
  const [pending, setPending] = useState(false);
  const [askClose, setAskClose] = useState(false);
  const close = () => (pending ? setAskClose(true) : onClose());
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    host.office().then(
      (o) => live && setOffice(o),
      (e: unknown) => {
        if (!live) return;
        // 事務所データを読めなくても、同梱の辞書だけで仕分けられる（覚える操作は止める）
        setOffice({ dictionary: [], formats: [] });
        setOfficeErr(typeof e === "string" ? e : "E_STATEMENT_OFFICE");
      },
    );
    return () => {
      live = false;
    };
  }, [host]);
  const an = useMemo(() => (office === null ? null : analyze(wh, office.dictionary)), [wh, office]);
  // 写真・スクショ・画像だけの PDF も読む読み手（文字は本体の OS の文字認識で読む。写真は向きをそろえてから渡す。パネルを開いている間は同じ画像を読み直さない）
  const readers = useMemo(() => statementReaders(async (b) => host.ocr(await prepareImage(b)), rasterizePdf), [host]);
  // 事務所の辞書に覚える（保存した世帯だけ。本体が「この世帯で覚えた」を付ける。まだ保存していない世帯は、この世帯の決めたことだけ残す）
  const learn = (entries: ReturnType<typeof decide>["learn"]) => {
    if (officeErr !== null || householdId === undefined || entries.length === 0) return;
    host.learn(entries.slice(0, MAX_LEARN), [], householdId).then(setOffice, () => setMsg("事務所の辞書に覚えられませんでした（この世帯の決めたことは残っています）"));
  };
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>(".st-steps button.on")?.focus({ preventScroll: true });
    document.documentElement.classList.add("panel-open");
    return () => document.documentElement.classList.remove("panel-open");
  }, []);
  useEscClose(askClose ? () => setAskClose(false) : close);
  useEffect(() => {
    panel.current?.querySelector(".ip-body")?.scrollTo({ top: 0 });
  }, [step]);
  const count: Record<Step, string> = {
    accounts: String(log.accounts.length),
    import: String(log.imports.length),
    review: an === null ? "" : String(an.review.length),
    result: "",
  };
  return (
    <>
      <div class="scrim" onClick={close} aria-hidden="true" />
      <div
        ref={panel}
        class="ipanel wide st-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="st-title"
        data-statement-panel
        onKeyDown={(e) => {
          if (e.key !== "Tab" || panel.current === null) return;
          const els = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
          const first = els[0];
          const last = els.at(-1);
          if (first === undefined || last === undefined) return;
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }}
      >
        <div class="ip-band" aria-hidden="true" />
        <div class="ip-head st-head">
          <h2 id="st-title">明細から生活費を出す</h2>
          <nav class="st-steps" aria-label="手順">
            {STEPS.map((s, i) => (
              <button type="button" key={s.id} class={step === s.id ? "on" : ""} aria-current={step === s.id ? "step" : undefined} onClick={() => setStep(s.id)} data-statement-tab={s.id}>
                <span class="no">{i + 1}</span>
                {s.label}
                {count[s.id] !== "" && count[s.id] !== "0" ? <span class={`ct${s.id === "review" ? " attn" : ""}`}>{count[s.id]}</span> : null}
              </button>
            ))}
          </nav>
          <CloseX onClose={close} />
        </div>
        <div class="ip-body">
          {askClose ? (
            <div class="rp-note warn st-close-ask" role="alert" data-statement-close-ask>
              <p>取り込んでいない明細があります。閉じると、読んだ明細と画像の横で直した行は消えます。閉じますか。</p>
              <div class="rp-actions">
                <button type="button" class="btn danger" onClick={onClose} data-statement-close-go>
                  閉じる
                </button>
                <button type="button" class="btn" onClick={() => setAskClose(false)} data-statement-close-cancel>
                  キャンセル
                </button>
              </div>
            </div>
          ) : null}
          {officeErr !== null ? <p class="rp-note warn">事務所で覚えた辞書と形を読めませんでした（{officeErr}）。同梱の辞書だけで仕分けます。</p> : null}
          {msg !== null ? (
            <p class="hs-msg st-msg" role="status">
              {msg}
            </p>
          ) : null}
          {office === null || an === null ? (
            <p class="rp-note">読み込んでいます…</p>
          ) : step === "accounts" ? (
            <AccountsStep wh={wh} log={log} onLog={onLog} onNext={() => setStep("import")} />
          ) : step === "import" ? null : step === "review" ? (
            <ReviewStep wh={wh} log={log} an={an} office={office} host={host} {...(customerNo !== undefined ? { customerNo } : {})} {...(householdId !== undefined ? { householdId } : {})} onLog={onLog} onLearn={learn} onNext={() => setStep("result")} />
          ) : (
            <ResultStep
              wh={wh}
              log={log}
              an={an}
              office={office}
              onLog={onLog}
              onApprove={(next, n) => {
                // 承認した仕分けのうち、事務所の辞書と同じ項目の店を「この世帯でも覚えた」にする（ほかの世帯を完全削除しても残るように。0268）
                if (householdId !== undefined && office !== null) learn(keepFromRows(an.rows, office.dictionary, householdId));
                onApprove(next);
                // 取り込んでいない明細があるときは、パネルを閉じずに知らせる（閉じると読んだ明細が消えるため。閉じるときに確認する。2026-12-05 の再点検）
                if (pending) {
                  setMsg(`${n}件を現状に入れました。取り込んでいない明細があるので、パネルを開いたままにしています（「明細の取り込み」で取り込むか、閉じるときに捨てるかを選べます）`);
                  panel.current?.querySelector(".ip-body")?.scrollTo({ top: 0 });
                  return;
                }
                if (onApproved !== undefined) {
                  onApproved(n);
                  return;
                }
                setMsg(`${n}件を現状に入れました。入力の「基本生活費」などで確認できます`);
                panel.current?.querySelector(".ip-body")?.scrollTo({ top: 0 });
              }}
            />
          )}
          {/* 明細の取り込みの手順は、ほかの手順を見ている間も隠して残す（読んだ明細・画像の横で直した行を消さない） */}
          {office !== null && an !== null ? (
            <div hidden={step !== "import"}>
              <ImportStep wh={wh} log={log} office={office} host={host} readers={readers} onLog={onLog} onOffice={setOffice} onNext={() => setStep("review")} onAccounts={() => setStep("accounts")} onPending={setPending} />
            </div>
          ) : null}
        </div>
        <div class="ip-foot">
          <p class="ip-note">読む・仕分ける・数えるはこの PC の中だけで行い、明細を外へ送りません。元のファイルは保存しません（同じファイルを2回取り込まないための目印と、取り込んだ行だけを、暗号化した世帯ファイルに残します）。明細の取り込み・決めたことは、元に戻す・やり直すの対象ではありません（承認して入れた値は元に戻せます）。</p>
          <button type="button" class="btn" onClick={close}>
            閉じる
          </button>
        </div>
      </div>
    </>
  );
}
