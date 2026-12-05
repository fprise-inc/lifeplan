// 上のタブ「提案書」（作業の層）: 載せる案と章を選び、宛名を入れ（保存しない）、PDF の見本を画面の中で見て、「PDFを保存」で書き出す。
// - 計算は本体の正の計算（host.compute）。画面側の先出しの結果は PDF に使わない（0005 の2）
// - PDF は本体が作り、本体の中に置く。画面は見本の画像（ページごとの PNG）だけを受け取る（CSP の object-src・frame-src が none）
// - 保存は本体の平文の書き出しの出口（OS の保存のダイアログ）。最初の保存の前に、平文の注意を出す（0020 の5）
// - 保存したら、その時点の控え（0009 の2。きっかけ「PDF書き出し」）を残す（宛名・担当は控えに入れない）
// - タブの上の切り替えで「持ち帰り用のレポート」（顧客に渡す HTML ファイル1つ。0030。workspace/takeaway/TakeawayPanel.tsx）も作る。
//   どちらも「顧客に渡すもの」で、載せるプランの選び方・宛名・平文の書き出しの出口が同じなので、上のタブを増やさずに同じタブの中に置く
import { brandingNow, reportAccent } from "../office/branding.ts";
import { useContext, useEffect, useMemo, useState } from "preact/hooks";
import { chapterList, E_REPORT_NO_YEARS, hasMaterial, type CashflowLayout, type ChapterId, type Orientation, type ProposalInput } from "../../../../report/src/index.ts";
import type { HostApi, RenderInfo, SaveOutcome } from "../../engine/host.ts";
import { forEngine } from "../../engine/moneyRows.ts";
import { isEngineError, type PreviewResult } from "../../engine/types.ts";
import type { WorkingHousehold } from "../input/household.ts";
import { CURRENT } from "../plans/band.ts";
import type { Catalog } from "../plans/items.ts";
import type { Values } from "../plans/plans.ts";
import type { SnapshotDraft } from "../snapshots/snapshots.ts";
import type { BsColumn, BsPointKey, MoneyThreeSettings } from "../../presentation/model.ts";
import { BS_POINT_CHOICES, DEFAULT_BS_POINTS } from "../balanceTab.ts";
import { DEFAULT_CHAPTERS, DEFAULT_LAYOUT, estimatedCards, isReviewOnly, planReport, reportInput, today, type ReportChoice } from "./assemble.ts";
import { defaultReviewSnapshot, newestSnapshots, REVIEW_COMMENT_MAX, REVIEW_HEADLINE_MAX, REVIEW_MESSAGE_MAX, REVIEW_TITLE_MAX, reviewChangeRows, DEFAULT_REVIEW_TITLE, type ReviewChangeRow, type ReviewChoice } from "./review.ts";
import type { ReviewNote, ReviewNotes } from "./reviewNotes.ts";
import { TRIGGER_TEXT, type Snapshot } from "../snapshots/snapshots.ts";
import { listDateTimeWritten } from "../../dates.ts";
import { ReportViewer } from "./ReportViewer.tsx";
import { TakeawayPanel } from "../takeaway/TakeawayPanel.tsx";
import { rowNamesOf } from "../office/customTexts.ts";
import { OfficeNamesContext } from "../office/customTextsContext.ts";
import type { LoadedExtension } from "../extensions/manifest.ts";

interface Props {
  host: HostApi;
  wh: WorkingHousehold;
  catalog: Catalog;
  /** 主画面の帯（現状のほかに並べた案）・基準の案・選んだ案 */
  band: string[];
  base: string;
  selected: string;
  /** 保存していない変更がある案 */
  modified: ReadonlySet<string>;
  valuesOf: (id: string) => Values;
  letterOf: (id: string) => { letter: string; name: string };
  /** 表示の設定の「○歳時点」 */
  targetAge: number;
  /** 資産と負債のタブで時点を並べるときの既定の時点と、この世帯で選んだ時点（表示の設定。提案書のバランスシートの図も同じ時点にする） */
  bsPoints?: readonly BsPointKey[];
  bsColumns?: readonly BsColumn[] | null;
  /** お金の3つの分け方（資産と負債のタブの表示の設定。0032） */
  moneyThree?: MoneyThreeSettings;
  /** 提案書の拡張の章（今使える束の章。合算BS は、コードで有効・事務所の設定の印・役員として働く人のいる世帯のときだけ。0107・0114 の6） */
  extChapters?: readonly { id: `ext.${string}`; label: string }[];
  /** 今使える拡張の束（拡張の章の材料を作る） */
  extensions?: readonly LoadedExtension[];
  /** PDF を保存したときに控えを残す（App が現状とプランの写しを足して世帯に入れる） */
  onSnapshot?: (d: SnapshotDraft) => Promise<void>;
  /** 最初に開く形（提案書の PDF・持ち帰り用のレポート） */
  initialMode?: "pdf" | "takeaway";
  /** 面談の準備の「前回から変わったこと」から開いたとき（0286）: 比較する控えと、前回からの変化だけの資料にするか */
  initialReview?: { snapshot: string; only: boolean } | null;
  /** 前回からの変化で FP が書いた文を世帯に残す（0286 の追記。省くと画面を閉じると消える） */
  onReviewNotes?: (notes: ReviewNotes | null) => void;
}

/** 提案書のタブ: 上の切り替えで、提案書の PDF と持ち帰り用のレポート（0030）を選ぶ */
export function ReportTab(p: Props) {
  const [mode, setMode] = useState<"pdf" | "takeaway">(p.initialMode ?? "pdf");
  return (
    <div class="rp-wrap">
      <div class="seg-g rp-mode" role="group" aria-label="作るもの">
        <button type="button" aria-pressed={mode === "pdf"} onClick={() => setMode("pdf")} data-report-mode="pdf">
          提案書（PDF）
        </button>
        <button type="button" aria-pressed={mode === "takeaway"} onClick={() => setMode("takeaway")} data-report-mode="takeaway">
          持ち帰り用のレポート（ブラウザで開くファイル）
        </button>
      </div>
      {mode === "pdf" ? (
        <ProposalPdf {...p} />
      ) : p.band.length === 0 ? (
        <section class="card rp-empty">
          <h2>持ち帰り用のレポート</h2>
          <p>載せるプランがありません。結果でプランを作り、帯に並べてから開いてください。</p>
        </section>
      ) : (
        <TakeawayPanel host={p.host} wh={p.wh} catalog={p.catalog} band={p.band} base={p.base} selected={p.selected} valuesOf={p.valuesOf} letterOf={p.letterOf} targetAge={p.targetAge} {...(p.moneyThree !== undefined ? { moneyThree: p.moneyThree } : {})} {...(p.onSnapshot !== undefined ? { onSnapshot: p.onSnapshot } : {})} />
      )}
    </div>
  );
}

export interface ReportTimings {
  /** 正の計算（本体） */
  computeMs: number;
  /** 帳票の入力の組み立て（画面） */
  buildMs: number;
  /** PDF を作る（本体の中の時間・画面から見た時間） */
  renderHostMs: number;
  renderMs: number;
  /** 押してから見本の1ページ目が出るまで */
  totalMs: number;
  pages: number;
  bytes: number;
  slots: number;
}

type Status = { kind: "idle" } | { kind: "busy"; step: string } | { kind: "ready" } | { kind: "error"; code: string };

/** 平文の注意（提案書の PDF は最初の保存の前に出す。0020 の5）。アプリを開いている間だけ覚える（設定の保存は後の回） */
let warnedThisSession = false;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}秒`;

/** 紙の向きの選択肢（1冊の中の向き） */
const ORIENTATIONS: { id: Orientation; label: string; note: string }[] = [
  { id: "portrait", label: "縦にそろえる", note: "印刷して綴じる・両面印刷に向きます" },
  { id: "landscape", label: "横にそろえる", note: "画面で見せる（オンライン面談）に向きます" },
  { id: "mixed", label: "年ごとの表だけ横", note: "以前の形。キャッシュフロー表の章だけ A4 横" },
];

/** キャッシュフロー表の載せ方の選択肢 */
const CASHFLOWS: { id: CashflowLayout; label: string; note: string }[] = [
  { id: "summary", label: "要約（主な行・全年）", note: "収入合計・支出合計・年間収支・金融資産残高を、現状と提案で並べます" },
  { id: "excerpt", label: "抜粋（全部の行・5年ごと）", note: "最初と最後の年・5年ごと・主なできごとの年だけ" },
  { id: "full", label: "全年（全部の行）", note: "内訳まですべて。ページが増えます" },
];

/** 前回の控えの計算ができなかったとき（0286） */
export const E_REPORT_REVIEW_COMPUTE = "E_REPORT_REVIEW_COMPUTE";

/** 作れなかったときの文。直し方が決まっているものは案内を出し、ほかは符号をそのまま出す */
export function reportErrorText(code: string): string {
  // 時間切れ: 本体は時間切れの計算だけを2回まで頼み直している（0180 の2）。それでも終わらなかったときの文。「作り直す」を押せばよい
  if (code === "E_HOST_TIMEOUT") return "作れませんでした。計算に時間がかかりすぎて、途中で止まりました。入力のせいではなく、パソコンの負荷が高いときに起きます。ほかのアプリを閉じるか、少し待ってから、「作り直す」を押してください（E_HOST_TIMEOUT）";
  if (code === E_REPORT_REVIEW_COMPUTE) return "作れませんでした。比較する控えの入力を、今の計算の仕組みで計算できませんでした。別の控えを選ぶか、章の「前回からの変化」の印を外してください（E_REPORT_REVIEW_COMPUTE）";
  if (code === E_REPORT_NO_YEARS) return "作れませんでした（表に載る年がありません。表は計算基準月の翌年から載せます。前提条件の「表を何歳まで見るか」で、表の最後の年を計算基準の年より後にしてください）";
  return `作れませんでした（${code}）`;
}

/** 並べる時点の呼び方（例: 今・退職の年・75歳。年を直に選んだ時点は「2040年」） */
export function bsPointsText(columns: readonly BsColumn[] | null, defaults: readonly BsPointKey[]): string {
  const cols = columns ?? defaults.map((k) => ({ point: k }));
  return cols.map((c) => ("point" in c ? (BS_POINT_CHOICES.find((x) => x.key === c.point)?.label ?? c.point) : `${c.year}年`)).join("・");
}

function ProposalPdf(p: Props) {
  // 表の行の事務所の名前（カスタム層の名前の差し替え。承認した物だけ）。提案書でも画面と同じ名前にする
  const rowNames = rowNamesOf(useContext(OfficeNamesContext));
  const slots = [CURRENT, ...p.band];
  const firstProposal = p.selected !== CURRENT ? p.selected : (p.band[0] ?? CURRENT);
  const [proposal, setProposal] = useState(firstProposal);
  const [compare, setCompare] = useState<string[]>(slots);
  const [chapters, setChapters] = useState<Set<ChapterId>>(new Set(p.initialReview?.only === true ? ["review"] : DEFAULT_CHAPTERS));
  // 前回からの変化（0286）: 比較する控え（保存しない）と、FP が書いた文（世帯の reviewNotes に残す。0286 の追記）
  const snaps = useMemo(() => newestSnapshots(p.wh.snapshots ?? []), [p.wh.snapshots]);
  const [reviewSnap, setReviewSnap] = useState<string | null>(() => (p.initialReview != null && snaps.some((x) => x.id === p.initialReview?.snapshot) ? p.initialReview.snapshot : (defaultReviewSnapshot(snaps, today())?.id ?? null)));
  const snap = snaps.find((x) => x.id === reviewSnap) ?? null;
  const reviewRows = useMemo(() => (snap === null ? [] : reviewChangeRows(snap, p.wh)), [snap, p.wh]);
  // FP が書いた文（章の見出しと、控えごとの一言・ひとこと・載せない行・担当FPから）。世帯の reviewNotes から始め、書くたびに世帯に戻す
  const [notes, setNotesState] = useState<ReviewNotes>(() => p.wh.reviewNotes ?? { bySnapshot: {} });
  const setNotes = (f: (n: ReviewNotes) => ReviewNotes) => {
    const n = f(notes);
    setNotesState(n);
    p.onReviewNotes?.(n);
  };
  const note: ReviewNote = (snap !== null ? notes.bySnapshot[snap.id] : undefined) ?? {};
  const setNote = (f: (n: ReviewNote) => ReviewNote) => {
    if (snap === null) return;
    const id = snap.id;
    setNotes((cur) => ({ ...cur, bySnapshot: { ...cur.bySnapshot, [id]: f(cur.bySnapshot[id] ?? {}) } }));
  };
  const reviewOff = useMemo(() => new Set(note.off ?? []), [note.off]);
  const reviewComments = note.comments ?? {};
  const headline = note.headline ?? "";
  const message = note.message ?? "";
  const title = notes.title ?? "";
  // 帯にプランが無い（見直しの面談でプランを作っていない）ときは、前回からの変化だけを作れる
  const noPlan = p.band.length === 0;
  // 提案書の拡張の章（合算BS など。0114 の6）は、今使える束の章だけを「提案での変更点」の後に出す
  const extKey = (p.extChapters ?? []).map((c) => c.id).join(",");
  const shownChapters = useMemo(() => chapterList(p.extChapters ?? []), [extKey]);
  const [addressee, setAddressee] = useState("");
  const [preparedBy, setPreparedBy] = useState("");
  const [orientation, setOrientation] = useState<Orientation>(DEFAULT_LAYOUT.orientation);
  const [cashflow, setCashflow] = useState<CashflowLayout>(DEFAULT_LAYOUT.cashflow);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [info, setInfo] = useState<RenderInfo | null>(null);
  const [built, setBuilt] = useState<{ key: string; input: ProposalInput; timings: ReportTimings; firstSvg: string | null } | null>(null);
  const [version, setVersion] = useState(0);
  const [warn, setWarn] = useState(false);
  const [saved, setSaved] = useState<SaveOutcome | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // 帯が変わったら、選べない案を外す
  useEffect(() => {
    if (!slots.includes(proposal) || proposal === CURRENT) setProposal(firstProposal);
    setCompare((c) => c.filter((id) => slots.includes(id)));
  }, [p.band.join(","), p.selected]);
  // 画面を離れたら、本体の中の PDF（宛名入り）を捨てる
  useEffect(() => () => void p.host.report.discard().catch(() => undefined), [p.host]);

  const review: ReviewChoice | null = useMemo(
    () => (snap === null ? null : { snapshot: snap, title, changes: reviewRows.filter((r) => !reviewOff.has(r.key)).map((r) => ({ ...r, comment: reviewComments[r.key] ?? "" })), headline, message }),
    [snap, title, reviewRows, reviewOff, reviewComments, headline, message],
  );
  const choice: ReportChoice = useMemo(
    () => ({ proposal: noPlan ? CURRENT : proposal, compare: slots.filter((id) => compare.includes(id) || id === proposal), base: p.base, chapters: shownChapters.filter((c) => c.fixed || (noPlan ? c.id === "review" : chapters.has(c.id))).map((c) => c.id), targetAge: p.targetAge, issuedOn: today(), preparedBy, layout: { orientation, cashflow }, bsPoints: p.bsPoints ?? DEFAULT_BS_POINTS, bsColumns: p.bsColumns ?? null, ...(p.moneyThree !== undefined ? { moneyThree: p.moneyThree } : {}), review }),
    [noPlan, proposal, compare.join(","), p.base, [...chapters].join(","), extKey, p.targetAge, preparedBy, slots.join(","), orientation, cashflow, JSON.stringify(p.bsPoints ?? null), JSON.stringify(p.bsColumns ?? null), JSON.stringify(p.moneyThree ?? null), review],
  );
  const reviewOnly = isReviewOnly(choice);
  // 提案のプランを選ばずに作れるのは、前回からの変化だけの資料
  const canBuild = choice.proposal !== CURRENT || reviewOnly;
  // 何を変えたら作り直しが要るか（宛名も PDF に入るので含める。帳票の入力そのものは保存しない。控えは ID だけ）
  const key = JSON.stringify({ choice: { ...choice, review: review === null ? null : { ...review, snapshot: review.snapshot.id } }, addressee: addressee.trim(), names: rowNames ?? null, wh: p.wh.request, ext: p.wh.extValues ?? null, values: slots.map((id) => p.valuesOf(id)) });
  const stale = built !== null && built.key !== key;
  const busy = status.kind === "busy";

  const build = async () => {
    if (!canBuild) return;
    setSaved(null);
    setSaveErr(null);
    const t0 = performance.now();
    try {
      setStatus({ kind: "busy", step: "計算しています…" });
      const plan = planReport({ wh: p.wh, catalog: p.catalog, valuesOf: p.valuesOf, letterOf: p.letterOf, ...(p.extensions !== undefined ? { extensions: p.extensions } : {}) }, choice);
      const names = Object.keys(plan.requests);
      const res = await p.host.compute(names.map((id) => ({ id, rev: 1, request: JSON.stringify(forEngine(plan.requests[id] as NonNullable<(typeof plan.requests)[string]>)) })));
      const results: Record<string, PreviewResult> = {};
      for (const id of names) {
        const r = res.slots[id]?.result;
        // 前回の控えの計算ができないとき（前の版の入力など）は、そう分かる符号にする
        if ((r === undefined || isEngineError(r)) && id.startsWith("review")) throw E_REPORT_REVIEW_COMPUTE;
        if (r === undefined || isEngineError(r)) throw r !== undefined && isEngineError(r) ? r.error.code : "E_REPORT_COMPUTE";
        results[id] = r;
      }
      const t1 = performance.now();
      setStatus({ kind: "busy", step: "作成しています…" });
      const input = reportInput({ ...plan.bundle(results), ...(rowNames !== undefined ? { names: rowNames } : {}) });
      const t2 = performance.now();
      // 事務所の基調の色（0121）を見出しなどの色に。事務所の名前とロゴは本体が事務所データから入れる
      const ri = await p.host.report.render(JSON.stringify(input), addressee.trim() === "" ? null : addressee.trim(), reportAccent(brandingNow()));
      const t3 = performance.now();
      // 見本の1ページ目を待つ（ここまでを「できるまでの時間」とする。読んだものは見本の画面がそのまま使う）
      const firstSvg = await p.host.report.pageSvg(0).catch(() => null);
      const timings: ReportTimings = { computeMs: t1 - t0, buildMs: t2 - t1, renderHostMs: ri.ms, renderMs: t3 - t2, totalMs: performance.now() - t0, pages: ri.pages, bytes: ri.bytes, slots: names.length };
      setInfo(ri);
      setBuilt({ key, input, timings, firstSvg });
      setVersion((v) => v + 1);
      setStatus({ kind: "ready" });
      if (import.meta.env.DEV) (globalThis as { __financiaReport?: unknown }).__financiaReport = { timings, chapters: input.chapters, comparison: input.comparison?.columns ?? null };
    } catch (e) {
      setStatus({ kind: "error", code: typeof e === "string" ? e : e instanceof Error ? e.message : "E_REPORT" });
    }
  };

  const doSave = async () => {
    setWarn(false);
    setSaveErr(null);
    try {
      const r = await p.host.report.save();
      warnedThisSession = true;
      setSaved(r);
      if (r.saved && built !== null && p.onSnapshot !== undefined) {
        const l = p.letterOf(choice.proposal);
        const input = built.input;
        await p.onSnapshot({
          trigger: "pdf",
          memo: reviewOnly ? `前回からの変化（${built.timings.pages}ページ）` : `提案書（${built.timings.pages}ページ）`,
          plan: { id: choice.proposal, letter: l.letter, name: l.name },
          report: { chapters: [...(input.chapters ?? choice.chapters)], orientation: (input.layout ?? DEFAULT_LAYOUT).orientation, cashflow: (input.layout ?? DEFAULT_LAYOUT).cashflow, targetAge: choice.targetAge, issuedOn: input.document.issuedOn },
          outputs: { summary: input.summary, dataSet: input.assumptions.dataSet },
        }).catch(() => undefined);
      }
    } catch (e) {
      setSaveErr(typeof e === "string" ? e : "E_EXPORT");
    }
  };
  const save = () => (warnedThisSession ? void doSave() : setWarn(true));

  const material = (id: ChapterId) => (built === null ? true : hasMaterial(built.input, id) || !chapters.has(id));
  const drafted = [proposal, ...compare].some((id) => p.modified.has(id));
  const estimates = useMemo(() => estimatedCards(p.wh), [p.wh]);

  if (noPlan && snaps.length === 0)
    return (
      <section class="card rp-empty">
        <h2>提案書</h2>
        <p>提案書に載せるプランがありません。結果でプランを作り、帯に並べてから開いてください。</p>
      </section>
    );

  return (
    <div class="rp" data-report-tab>
      <section class="card rp-side" aria-label="提案書の設定">
        <div class="card-h">
          <h2>提案書</h2>
          <span class="aside">各ページの下に制度データの版と計算基準日が入ります</span>
        </div>
        <div class="rp-actions">
          <button type="button" class="btn primary" disabled={busy || !canBuild || (built !== null && !stale && status.kind === "ready")} onClick={() => void build()} data-report-build>
            {built === null ? "見本を作る" : stale || status.kind !== "ready" ? "作り直す" : "見本は最新です"}
          </button>
          <button type="button" class="btn" disabled={busy || built === null || stale || status.kind !== "ready"} onClick={save} data-report-save>
            PDFを保存
          </button>
        </div>
        {busy ? (
          <p class="rp-status" role="status" data-report-busy>
            {status.step}
          </p>
        ) : null}
        {status.kind === "error" ? <p class="fatal" data-report-error>{reportErrorText(status.code)}</p> : null}
        {stale && !busy ? <p class="rp-note warn">設定を変えました。「作り直す」を押すと見本と保存する PDF が新しくなります。</p> : null}
        {built !== null && !busy ? (
          <p class="rp-note" data-report-ready>
            {built.timings.pages}ページ・{Math.round(built.timings.bytes / 1024)}KB（作成 {seconds(built.timings.totalMs)}：計算 {seconds(built.timings.computeMs)}・PDF {seconds(built.timings.renderMs)}）
          </p>
        ) : null}
        {noPlan ? (
          <p class="rp-note" data-report-noplan>
            帯にプランが無いので、前回からの変化だけの資料を作ります（提案のプランを載せるときは、結果でプランを作り、帯に並べてください）。
          </p>
        ) : null}
        {/* 前回からの変化だけの資料では、提案のプランは載らないので選ばせない */}
        {noPlan || reviewOnly ? null : (
        <fieldset class="rp-set">
          <legend>載せるプラン</legend>
          <label class="rp-row">
            <span>提案</span>
            <select value={proposal} onChange={(e) => setProposal((e.currentTarget as HTMLSelectElement).value)} data-report-proposal>
              {p.band.map((id) => (
                <option value={id} key={id}>
                  プラン{p.letterOf(id).letter} {p.letterOf(id).name}
                </option>
              ))}
            </select>
          </label>
          <p class="rp-note">現状は プランA（入力の値）です。目標の年齢は表示の設定の {p.targetAge}歳です。</p>
          <p class="rp-note" data-report-bs-points>
            バランスシートの図の時点は、資産と負債のタブで並べている時点（{bsPointsText(p.bsColumns ?? null, p.bsPoints ?? DEFAULT_BS_POINTS)}）です。提案のプランの年で並べます。
          </p>
          <div class="rp-checks" role="group" aria-label="比較のページに載せるプラン">
            <span class="rp-sub">比較のページに載せるプラン（基準: プラン{p.letterOf(p.base).letter}）</span>
            {slots.map((id) => (
              <label key={id} class="rp-check">
                <input type="checkbox" checked={compare.includes(id) || id === proposal} disabled={id === proposal} onChange={(e) => setCompare((c) => ((e.currentTarget as HTMLInputElement).checked ? [...c, id] : c.filter((x) => x !== id)))} data-report-compare={p.letterOf(id).letter} />
                プラン{p.letterOf(id).letter} {id === CURRENT ? "現状" : p.letterOf(id).name}
              </label>
            ))}
          </div>
          {drafted ? <p class="rp-note warn">保存していない変更を含むプランがあります。今の中身（結果と同じ）で作ります。</p> : null}
          {estimates.length > 0 ? (
            <p class="rp-note" data-report-estimates>
              推定・仮の値のままの欄があります（FP向けの表示）: {estimates.map((e) => `${e.label} ${e.count}か所`).join("・")}。提案書には「一部は統計の平均で補っています」とだけ載せ、どの欄かは書きません。
            </p>
          ) : null}
        </fieldset>
        )}
        <ReviewSettings
          snaps={snaps}
          snap={snap}
          onSnap={(id) => setReviewSnap(id)}
          rows={reviewRows}
          off={reviewOff}
          onOff={(off) => setNote((n) => ({ ...n, off: [...off] }))}
          comments={reviewComments}
          onComment={(k, v) => setNote((n) => ({ ...n, comments: { ...(n.comments ?? {}), [k]: v } }))}
          headline={headline}
          onHeadline={(v) => setNote((n) => ({ ...n, headline: v }))}
          autoHeadline={built !== null && headline.trim() === "" ? (built.input.review?.headline ?? null) : null}
          message={message}
          onMessage={(v) => setNote((n) => ({ ...n, message: v }))}
          title={title}
          onTitle={(v) => setNotes((n) => ({ ...n, title: v }))}
          saved={p.onReviewNotes !== undefined}
          on={noPlan || chapters.has("review")}
          noPlan={noPlan}
          only={reviewOnly}
          onOnly={() => setChapters(new Set<ChapterId>(["review"]))}
          onAll={() => setChapters(new Set(DEFAULT_CHAPTERS))}
        />
        {noPlan ? null : (
        <fieldset class="rp-set">
          <legend>章</legend>
          <div class="rp-checks cols" role="group" aria-label="載せる章">
            {shownChapters.map((c) => (
              <label key={c.id} class={`rp-check${material(c.id) ? "" : " none"}`}>
                <input
                  type="checkbox"
                  checked={c.fixed || chapters.has(c.id)}
                  disabled={c.fixed}
                  onChange={(e) =>
                    setChapters((s) => {
                      const n = new Set(s);
                      if ((e.currentTarget as HTMLInputElement).checked) n.add(c.id);
                      else n.delete(c.id);
                      return n;
                    })
                  }
                  data-report-chapter={c.id}
                />
                {c.label}
                {c.fixed ? <small>（外せません）</small> : material(c.id) ? null : <small>（材料が無いので省きます）</small>}
              </label>
            ))}
          </div>
        </fieldset>
        )}
        <fieldset class="rp-set">
          <legend>紙の向きとキャッシュフロー表</legend>
          <div class="rp-checks" role="radiogroup" aria-label="紙の向き">
            <span class="rp-sub">紙の向き（1冊の中）</span>
            {ORIENTATIONS.map((o) => (
              <label key={o.id} class="rp-check">
                <input type="radio" name="rp-orientation" checked={orientation === o.id} onChange={() => setOrientation(o.id)} data-report-orientation={o.id} />
                {o.label}
                <small>（{o.note}）</small>
              </label>
            ))}
          </div>
          <div class="rp-checks" role="radiogroup" aria-label="キャッシュフロー表の載せ方">
            <span class="rp-sub">キャッシュフロー表の載せ方</span>
            {CASHFLOWS.map((c) => (
              <label key={c.id} class="rp-check">
                <input type="radio" name="rp-cashflow" checked={cashflow === c.id} onChange={() => setCashflow(c.id)} data-report-cashflow={c.id} />
                {c.label}
                <small>（{c.note}）</small>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset class="rp-set">
          <legend>宛名と担当</legend>
          <label class="rp-row">
            <span>宛名</span>
            <input type="text" value={addressee} maxLength={40} autocomplete="off" placeholder="例: 見本 太郎" onInput={(e) => setAddressee((e.currentTarget as HTMLInputElement).value)} data-report-addressee />
            <span class="rp-unit">様</span>
          </label>
          <p class="rp-note">宛名は PDF に重ねるだけで、保存しません（画面を閉じると消えます）。</p>
          <label class="rp-row">
            <span>担当</span>
            <input type="text" value={preparedBy} maxLength={40} autocomplete="off" placeholder="事務所名・担当FP（任意）" onInput={(e) => setPreparedBy((e.currentTarget as HTMLInputElement).value)} />
          </label>
        </fieldset>
        {warn ? (
          <div class="rp-warn" role="alertdialog" aria-label="保存の前の注意" data-export-warn>
            <p>この PDF は暗号化されません。顧客の個人情報（宛名・家族・金額）を含みます。送り方と保管は FP の責任です。</p>
            <p class="rp-note">保存先は書類のフォルダの「ファイナンシア書き出し」が既定です。クラウドと同期するフォルダの中を選ぶとお知らせします。</p>
            <div class="rp-actions">
              <button type="button" class="btn primary" onClick={() => void doSave()} data-export-ok>
                わかりました。保存する
              </button>
              <button type="button" class="btn" onClick={() => setWarn(false)}>
                キャンセル
              </button>
            </div>
          </div>
        ) : null}
        {saved !== null ? (
          <p class={`rp-note${saved.syncFolder ? " warn" : ""}`} role="status" data-report-saved={saved.saved ? "1" : "0"}>
            {saved.saved ? `「${saved.fileName ?? ""}」を保存しました。${saved.syncFolder ? "同期フォルダの中です。共有の範囲に気をつけてください。" : ""}${p.onSnapshot !== undefined ? "この時点の控えを残しました（入力の「控えの一覧」）。" : ""}` : "保存しませんでした。"}
          </p>
        ) : null}
        {saveErr !== null ? <p class="fatal">保存できませんでした（{saveErr === "E_EXPORT_FORBIDDEN_DIR" ? "データフォルダ・カスタム層の中には保存できません" : saveErr}）</p> : null}
      </section>
      <section class="card rp-view" aria-label="PDF の見本">
        {info === null || built === null ? (
          <div class="rp-blank">
            <p>{busy ? status.step : "「見本を作る」を押すと、ここに PDF の見本が出ます。"}</p>
          </div>
        ) : (
          <ReportViewer host={p.host} info={info} version={version} stale={stale} firstSvg={built.firstSvg} />
        )}
      </section>
    </div>
  );
}

interface ReviewSettingsProps {
  snaps: readonly Snapshot[];
  snap: Snapshot | null;
  onSnap: (id: string) => void;
  rows: readonly ReviewChangeRow[];
  off: ReadonlySet<string>;
  onOff: (s: ReadonlySet<string>) => void;
  comments: Readonly<Record<string, string>>;
  onComment: (key: string, v: string) => void;
  /** 章の見出し（空なら「前回からの変化」） */
  title: string;
  onTitle: (v: string) => void;
  headline: string;
  onHeadline: (v: string) => void;
  /** 作った見本の、数字の変化から作った一言（FP が一言を書いていないとき） */
  autoHeadline: string | null;
  message: string;
  onMessage: (v: string) => void;
  /** 章に印が付いているか */
  on: boolean;
  noPlan: boolean;
  /** 前回からの変化だけの資料か */
  only: boolean;
  onOnly: () => void;
  onAll: () => void;
  /** 書いた文を世帯に残すか（残さないのは、世帯を開いていない試しの画面だけ） */
  saved?: boolean;
}

/** 提案書の設定の「前回からの変化」（0286）: 比較する控え・章の見出し・章の頭の一言・載せる入力の変化とひとこと・担当FPから */
export function ReviewSettings(r: ReviewSettingsProps) {
  const shown = r.rows.filter((x) => !r.off.has(x.key)).length;
  const heading = r.title.trim() === "" ? DEFAULT_REVIEW_TITLE : r.title.trim();
  return (
    <fieldset class="rp-set rp-review" data-report-review>
      <legend>前回からの変化</legend>
      {r.snaps.length === 0 || r.snap === null ? (
        <p class="rp-note" data-report-review-none>
          控えがまだありません。区切りの時に「この時点を残す」を押すと、次から前回と今回を比較した資料を作れます。
        </p>
      ) : (
        <>
          <label class="rp-row">
            <span>比較する控え</span>
            <select value={r.snap.id} onChange={(e) => r.onSnap((e.currentTarget as HTMLSelectElement).value)} data-report-review-snapshot>
              {r.snaps.map((s) => (
                <option key={s.id} value={s.id}>
                  {listDateTimeWritten(s.createdAt)}（{TRIGGER_TEXT[s.trigger]}
                  {s.memo !== "" ? `・${s.memo}` : ""}）
                </option>
              ))}
            </select>
          </label>
          <p class="rp-note">表紙の次の章に、一言・主な数字の変化・金融資産の残高の推移（前回と今回）・前回から変わったことを載せます。前回の数字は、控えの入力を今の計算の仕組みで計算し直します。</p>
          {!r.on ? <p class="rp-note warn">章の「前回からの変化」の印を外しているので、載りません。</p> : null}
          {r.noPlan ? null : (
            <div class="rp-actions">
              <button type="button" class="btn" disabled={r.only} onClick={r.onOnly} data-report-review-only>
                前回からの変化だけの資料にする
              </button>
              {r.only ? (
                <button type="button" class="link-btn" onClick={r.onAll} data-report-review-all>
                  章をすべて載せる
                </button>
              ) : null}
            </div>
          )}
          {r.only || r.noPlan ? <p class="rp-note">この章だけの資料では、表紙の題を章の見出し（{heading}）にします。前提条件と注意書きは外せません。</p> : null}
          <label class="rp-row rp-wide">
            <span>章の見出し</span>
            <input type="text" value={r.title} maxLength={REVIEW_TITLE_MAX} autocomplete="off" placeholder={DEFAULT_REVIEW_TITLE} onInput={(e) => r.onTitle((e.currentTarget as HTMLInputElement).value)} data-report-review-title />
          </label>
          <label class="rp-row rp-wide">
            <span>章の頭の一言</span>
            <input type="text" value={r.headline} maxLength={REVIEW_HEADLINE_MAX} autocomplete="off" placeholder="空のときは、数字の変化から作ります" onInput={(e) => r.onHeadline((e.currentTarget as HTMLInputElement).value)} data-report-review-headline />
          </label>
          {r.autoHeadline !== null ? (
            <p class="rp-note" data-report-review-auto>
              今の一言: {r.autoHeadline}
            </p>
          ) : null}
          <details class="rp-review-rows" open={r.rows.length > 0 && r.rows.length <= 8}>
            <summary>
              載せる入力の変化（{r.rows.length}件中{shown}件）
            </summary>
            {r.rows.length === 0 ? <p class="rp-note">控えの時点から入力は変わっていません。</p> : null}
            <ul class="rp-review-list">
              {r.rows.map((x) => (
                <li key={x.key} data-report-review-row={x.key}>
                  <label class="rp-check">
                    <input
                      type="checkbox"
                      checked={!r.off.has(x.key)}
                      onChange={(e) => {
                        const n = new Set(r.off);
                        if ((e.currentTarget as HTMLInputElement).checked) n.delete(x.key);
                        else n.add(x.key);
                        r.onOff(n);
                      }}
                    />
                    <span class="rp-review-what">
                      <small>{x.group}</small>
                      {x.label}
                    </span>
                    <span class="rp-review-v">
                      {x.before} → <b>{x.after}</b>
                    </span>
                  </label>
                  {!r.off.has(x.key) ? (
                    <input type="text" class="rp-review-comment" value={r.comments[x.key] ?? ""} maxLength={REVIEW_COMMENT_MAX} autocomplete="off" placeholder="ひとこと（任意）" aria-label={`${x.label}のひとこと`} onInput={(e) => r.onComment(x.key, (e.currentTarget as HTMLInputElement).value)} />
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
          <label class="rp-row rp-wide">
            <span>担当FPから</span>
            <textarea rows={3} value={r.message} maxLength={REVIEW_MESSAGE_MAX} placeholder="お客さまへのひとこと（任意）" onInput={(e) => r.onMessage((e.currentTarget as HTMLTextAreaElement).value)} data-report-review-message />
          </label>
          <p class="rp-note">{r.saved === false ? "書いた文は PDF に載せるだけで、保存しません。" : "章の見出し・一言・ひとこと・載せない行・担当FPからは、この世帯に残します（控えごと。次に開いても同じ文が出ます）。"}</p>
        </>
      )}
    </fieldset>
  );
}
