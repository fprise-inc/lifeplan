// 画面の大枠（作業の層）: 世帯を開き、案（現状＋帯に並べた案）を二本立てのエンジンで計算し、提示用の値を作って提示層の部品に渡す。
// 主画面の配置（2026-10-17 に決定）: 上から ① 案の帯 → ② グラフ（幅いっぱい・上下を大きく） → ③ 対策 → ④ 生涯キャッシュフロー表
import type { EngineRequest, PreviewResult } from "../engine/types.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { DualEngine, focusRequests } from "../engine/dual.ts";
import { devBrowserHost, isTauri, singleCompute, tauriHost, webEngine, type AiCandidate, type ForkInfo, type HostApi, type OfficeStatus, type PresenceView, type PreviousGeneration, type StorageNotice, type StoredHousehold, type StoredOpened, type StoreStatus, type WebEngine, type WebSession } from "../engine/host.ts";
import { isEngineError } from "../engine/types.ts";
import { ALL_ROWS, applyRowsView, forEngine, pickRow, type RowsView } from "../engine/moneyRows.ts";
import { CalcNotices } from "./CalcNotices.tsx";
import { noticeRows } from "./engineNotices.ts";
import { engineErrorText, HOST_BUSY_TEXT, isHostBusy } from "./engineErrors.ts";
import { CompareCard, CompareTable } from "../presentation/Compare.tsx";
import { EvidencePanel, type EvidenceState } from "../presentation/EvidencePanel.tsx";
import { multiOn, type ChartLayout, type ChartMode } from "../presentation/MainChart.tsx";
import { ChartPip, closePip, openPip } from "../presentation/ChartPip.tsx";
import { CashflowTable, FeeNote, PipResult, ResultCard, ResultVerdictView } from "../presentation/MainView.tsx";
import { MonteCarloView, type McViewModel } from "../presentation/MonteCarloView.tsx";
import type { McPath } from "../presentation/mcStats.ts";
import { cachedResult, defaultEnv, hasDirectAccounts, MC_PATHS, mcKey, mcOptions, runMonteCarlo, type McHandle, type McRawPath } from "./montecarlo/run.ts";
import { BigMoneyCard } from "./BigMoneyCard.tsx";
import { bigMoneyOf } from "./bigMoney.ts";
import { PlanBand } from "../presentation/PlanBand.tsx";
import { BalanceTab, type BsView } from "../presentation/BalanceTab.tsx";
import type { BsPlanModel, BsPrevModel } from "../presentation/model.ts";
import { balanceTabModel, bsPlan, bsPrev, defaultGuideBasis } from "./balanceTab.ts";
import { RentalTab } from "../presentation/RentalTab.tsx";
import { analysisOf, hasRentalProperty, recordSaleVariant, rentalPropertyName, rentalTabModel, resolveRentalView, salePlanName, saleVariantOf, useRentalSale, type RentalUi } from "./rentalTab.ts";
import { MONEY_THREE_NAME_CHOICES, moneyThreeModel } from "./moneyThree.ts";
import { TRIGGER_TEXT } from "./snapshots/snapshots.ts";
import { proseDateWritten } from "../dates.ts";
import { colorStyle, PLAN_COLORS } from "../presentation/planLines.tsx";
import { AiCandidates } from "./ai/AiCandidates.tsx";
import { AiConnectorPanel } from "./ai/AiConnectorPanel.tsx";
import { AiBulkShare } from "./ai/AiBulkShare.tsx";
import { AiShareBand } from "./ai/AiShareBand.tsx";
import { AiCodeCandidateBand } from "./ai/AiCodeCandidateBand.tsx";
import { AiDisplayCandidateBand } from "./ai/AiDisplayCandidateBand.tsx";
import { AiDisplayProposals } from "./ai/AiDisplayProposals.tsx";
import { withHouseholdValue } from "./ai/displayProposals.ts";
import { applyDisplayValue, restoreDisplayValue } from "./office/displayProposals.ts";
import { AiHouseholdCandidateBand, AiHouseholdCandidates } from "./ai/AiHouseholdCandidates.tsx";
import { AiHearingBand, AiHearingPanel } from "./ai/AiHearingIssued.tsx";
import { removeOnServerAll, unseenCount, type ServerHandle } from "./hearing/aiHearing.ts";
import { useAiHearing } from "./hearing/useAiHearing.ts";
import { AiHearingTemplateBand } from "./office/HearingTemplateProposals.tsx";
import { approvalAt, noteMemo, withAiOrigin, type HouseholdKind, type ReadHousehold } from "./ai/households.ts";
import { AiSharePanel } from "./ai/AiSharePanel.tsx";
import { acceptCandidate as acceptAiCandidate, aiMessage, candidatePlanName, candidateRows, candidateValues, combinedBsShared, remainingText, savedInputOf, shareState, unsavedForAi } from "./ai/model.ts";
import { AI_POLL_MS, useAi } from "./ai/useAi.ts";
import { demoHousehold, KNOWN_DEMOS, type DemoHousehold } from "./catalog.ts";
import { firstSampleId, SAMPLE_SETS, shownSampleSets } from "./samples/sets.ts";
import { seedDemo } from "./demoSeed.ts";
import { ContingencyEngine } from "./contingency/engine.ts";
import { ContingencyTab, type ContingencyUi } from "./contingency/ContingencyTab.tsx";
import { HearingTools } from "./hearing/HearingTools.tsx";
import { accepting, ARRIVAL_INTERVAL_MS, checkArrivals, listSummary, onArrivals, pendingCount, pendingMark, webLog } from "./hearing/web.ts";
import { askFocus, checkUnopened, HEARING_ARRIVAL_TODO, hearingBellItems, peekedLive, readPeeks, type PeekCache } from "./hearing/bell.ts";
import { ReportTab } from "./report/ReportTab.tsx";
import { runWireCheck } from "./report/wirecheck.ts";
import { DisplaySettingsPanel } from "./DisplaySettingsPanel.tsx";
import { buildEvidence } from "./evidence.ts";
import { explainModel } from "./explain.ts";
import type { Level } from "./input/form.ts";
import { blankHousehold, fromRequest, sampleRequest, withElementIds, type WorkingHousehold } from "./input/household.ts";
import { fillLivePremises } from "./input/premiseDefaults.ts";
import { InputView } from "./input/InputView.tsx";
import { settleBeforeLeave, settleInput } from "./input/pendingInput.ts";
import { withRefreshedEstimates } from "./input/estimates.ts";
import { withOfficeSources } from "./input/officeSource.ts";
import { applyLook, brandOf, EMPTY_BRANDING, readBranding, resolveMode, setBrandingNow, usesStandardColor, type Appearance, type OfficeBranding } from "./office/branding.ts";
import { applyOfficeDefaults, DEFAULT_OFFICE_SETTINGS, isRemovedSample, layoutOf, loadOfficeStart, opensLast, publishOfficeSettings, readOfficeSettings, storedOfficeSettings, unknownOfficeFields, withHearingTemplates, withOfficeItems, withRemovedSample, withRestoredSamples, showsMode, type OfficeSettings } from "./office/settings.ts";
import { checkBase } from "../presentation/theme.ts";
import { keepWebLog } from "./hearing/web.ts";
import { OfficeSettingsPanel } from "./office/OfficeSettingsPanel.tsx";
import { isOfficePage, type OfficePageId } from "./office/pages.ts";
import { NO_OFFICE_FIELDS, NO_OFFICE_NAMES, NO_OFFICE_TEXTS, officeFieldsFrom, officeTextsFrom, rowNamesOf } from "./office/customTexts.ts";
import { OfficeFieldsContext, OfficeNamesContext, OfficeTextsContext } from "./office/customTextsContext.ts";
import { wordingOf } from "./resultTexts.ts";
import { customCenterNotice, estimateCenterNotice } from "./office/customNotice.ts";
import { previewOfficeChange } from "./office/estimatePreview.ts";
import type { AiConsentInput, AiDisplayCandidate, AiHearingTemplateCandidate, AiHouseholdCandidate, AiIssueReportCandidate, CustomTextsStatus } from "../engine/host.ts";
import { TEMPLATE_MAX, templateForSave } from "./hearing/selection.ts";
import { OFFICIAL_EXTENSIONS } from "./extensions/official.ts";
import { activeExtensions, demoExtValues, extensionChapters, extensionFieldEdit, extensionViews, featureOf, fitsHousehold, hasValues } from "./extensions/run.ts";
import type { ExtValue } from "../../../report/src/index.ts";
import { combinedHiddenText, expiredFor, NO_FEATURES, type FeatureStatus } from "./office/featureCodes.ts";
import { FpTools } from "./tools/FpTools.tsx";
import { EndYearNote, Insights, useInheritanceFor } from "./tools/Insights.tsx";
import { pensionNotices } from "./input/stages/pension.ts";
import { withProvisionalHousing } from "./input/housingCredit.ts";
import { LeverCard, type FeeToggle, type LeverRow } from "./LeverPanel.tsx";
import { bandShown, donutPanes, donutShown, donutYear, investChart, investVerdict, lastsAge, STRESS_KEYS, stressSlots, type StressKey } from "./invest/present.ts";
import { InvestBar, DonutCard } from "./invest/InvestBar.tsx";
import { DrawdownCalc } from "./invest/DrawdownCalc.tsx";
import { advisoryFeeState, feeSummary, hasAdvisoryFee, LEVER_KEYS, livingLeverBlock, type LeverKey } from "./levers.ts";
import { MemoDrawer } from "./MemoDrawer.tsx";
import { MeetingTools } from "./meetings/MeetingTools.tsx";
import { latestMeeting, withMeetings, type Meeting } from "./meetings/meetings.ts";
import { mixFromBuckets } from "./plans/allocation.ts";
import { addToBand, assignColors, bandModel, cleanBand, CURRENT, hideFromBand, MAX_BAND, planLetters, planLinesModel, removeFromBand, unsavedRemoval, type UnsavedRemoval } from "./plans/band.ts";
import { BandDropDialog, type BandDropChoice } from "./plans/BandDropDialog.tsx";
import { DraftsLeaveDialog, type DraftsLeaveChoice } from "./plans/DraftsLeaveDialog.tsx";
import { overwriteDrafts, unsavedPlanNames } from "./plans/leaveDrafts.ts";
import { compareTable, metricsOf } from "./plans/compare.ts";
import { usePlanPensions } from "./input/pensionEstimate.ts";
import { dependentRefRequest, dependentRefRows } from "./resultRows.ts";
import { useRefResult } from "./useRefResult.ts";
import { addRate } from "./plans/decimal.ts";
import { ItemMenu, ItemRow } from "./plans/ItemControls.tsx";
import { leverView, visibleKeys } from "./plans/leverChoice.ts";
import { ageSliderBounds, amountRange, buildCatalog, leverSteps, type Catalog, type ItemValue, type MovableItem } from "./plans/items.ts";
import { PlanList } from "./plans/PlanList.tsx";
import { acknowledge, applyValues, backToCurrent, changesOf, changesOfValues, copyPlan, dropChange, effectiveValues, findPlan, headLetter, modernPlanName, movedValues, normalizeValues, overwritePlan, planLabel, planValueOf, reflectPlan, sameValues, savePlan, suggestName, valueOf, type Values } from "./plans/plans.ts";
import { cashflowTable, displayYears, eventsOf, firstAgeOf, toPresentation, withDiff } from "./present.ts";
import { withoutRemovedAssumptions } from "./surplus.ts";
import { roles } from "./roles.ts";
import { runContingencyCheck, runInputCheck, runPlansCheck, runSelfCheck } from "./selfcheck.ts";
import { ageMarkOf, DEFAULT_BALANCE_SETTINGS, DEFAULT_DISPLAY_SETTINGS, followsOffice, isOfficeDisplayId, METRIC_CHOICES, newHouseholdDisplay, officeDisplayOf, resolveDisplay, shows, STANDARD_DISPLAY, verdictMetrics, withFollowOffice, withOwnChange, type BalanceSettings, type DisplayPair, type DisplaySettings, type MetricKey, type OfficeDisplayId, type StoredDisplay } from "./settings.ts";
import { officeCurrent } from "../connector/display.ts";
import type { HouseholdProposableDisplayId } from "../connector/displayCatalog.ts";
import { checkDisplayValue } from "../connector/displayProposal.ts";
import { readItemChoice, setItemChoice } from "./input/itemChoice.ts";
import type { OfficeMarks } from "../presentation/OfficeMark.tsx";
import { Autosaver, saveBeforeLeave, type SaveState } from "./store/autosave.ts";
import { LeaveDialog, type LeaveDialogChoice } from "./store/LeaveDialog.tsx";
import { ClosedHousehold } from "./store/ClosedHousehold.tsx";
import { CLOSED_TITLE, closedText, startPick } from "./store/closing.ts";
import { bodyOf, EMPTY_CARRY, fromBody, summaryOf, type BodyState } from "./store/body.ts";
import { ForkPanel, type ForkChoiceUi } from "./store/ForkPanel.tsx";
import { dropNotesOnPersist, strippedForPersist, stripNotesBeforeSample } from "./store/sampleNotes.ts";
import { HouseholdPanel, storeMessage, openMessage, copyRequest, defaultCategory, APP_SAMPLE_MEMO_TEXT } from "./store/HouseholdPanel.tsx";
import { PreviousPanel, offersPrevious } from "./store/PreviousPanel.tsx";
import { editorsOf, mergeForkBodies, presenceText } from "./store/office.ts";
import { editedCountsOf, editedVersionOf, guessShape, reservedSampleNames, shapeText, shelfItemOf, shelfItems, type Category, type CategoryEdit, type CategorySettings, type SampleInfo, type SampleOrigin, type SampleRequest, type ShelfItem } from "./store/numbering.ts";
import { SAMPLE_STALE_TEXT, SampleBand, SampleExistsDialog, SampleResetDialog, SampleSetInitialDialog, type SampleExistsChoice, type SampleResetChoice, type SampleSetInitialChoice } from "./store/SampleDialogs.tsx";
import { OfficePanel } from "./store/OfficePanel.tsx";
import { RecoveryPanel, type RecoveryMode } from "./store/RecoveryPanel.tsx";
import { StoragePanel } from "./store/StoragePanel.tsx";
import { BackupPanel } from "./store/BackupPanel.tsx";
import { keepSnapshots, makeSnapshot, type Snapshot, type SnapshotDraft } from "./snapshots/snapshots.ts";
import { keepStatements, withLog } from "./statement/model.ts";
import { AiDocumentBand, DocumentEntry, DocumentReview, withSamples, type DocChange } from "./documents/DocumentReview.tsx";
import { keepDocuments, withDocumentLog } from "./documents/log.ts";
import { ingestAiProposals } from "./documents/ai.ts";
import { DocumentStart } from "./documents/DocumentStart.tsx";
import type { DocStart } from "./documents/start.ts";
import { StatementPanel } from "./statement/StatementPanel.tsx";
import type { StatementLog } from "../../../statement/src/index.ts";
import { SnapshotTools } from "./snapshots/SnapshotTools.tsx";
import { FpMenu, fpMenuGroups, fpMenuWithoutHousehold, officeShareText, storageText, type FpMenuAction } from "./header/FpMenu.tsx";
import { reviewTiming } from "./tools/FpTools.tsx";
import { formatYearMonth } from "./input/units.ts";
import { describeSnap, sameSnap, useHistoryBook, withoutInSnap, type AppSnap } from "./undo/appHistory.ts";
import { reopenHistory, sameBodyContent } from "./undo/reopen.ts";
import { version as APP_VERSION } from "../../package.json";
import { installUndo, undoController } from "./undo/controller.ts";
import { UndoButtons } from "./undo/UndoButtons.tsx";
import { HouseholdDrop } from "./header/HouseholdDrop.tsx";
import { BasisLine, HouseholdNow } from "./header/HouseholdNow.tsx";
import { barAlerts, barNotices, pendingSampleSaveText, saveText, unsavedNewHousehold, type AlertKind, type BarInputs, type NoticeTarget } from "./header/status.ts";
import { FEEDBACK_FORM } from "../generated/distribution.ts";
import { EMPTY_LOCAL, feedKey, householdKey, localDate, markRead, parseFeed, readLocal, visibleFeed, type CenterItem, type LocalState } from "./notices/center.ts";
import { FeedbackPanel } from "./notices/FeedbackPanel.tsx";
import { addReceipt, newReceiptCode, osName } from "./notices/receipts.ts";
import { AiIssueReportBand, ReportConfirm } from "./notices/ReportConfirm.tsx";
import { itemFromAi, sendReport, type ReportDraft } from "./notices/reportSend.ts";
import { PLACE_OF_TAB, recordError, setErrorPlace, setErrorSink, utcOffsetMinutes } from "./notices/errorLog.ts";
import { TopBar } from "./header/TopBar.tsx";

/** 機能を有効にするコードの状態を読み直す間隔（提供元が止めた・外したを、本体の裏の確かめのあとに画面へ出す） */
const FEATURE_POLL_MS = 60_000;

/** 見本の名前に使えない名前（アプリに入っているすべてのセットの見本の名前。本体が自分で作った見本の名前と重ならないよう確かめる。0247 の1） */
const RESERVED_SAMPLE_NAMES = reservedSampleNames(SAMPLE_SETS);

/** アプリに入っている見本（セットの見本）の、入っているセット（棚から外した見本・空の世帯は無い） */
const setOfSample = (id: string) => SAMPLE_SETS.find((set) => set.samples.some((d) => d.id === id));

/** 直した版を作れない・保存できない理由のうち、閲覧だけになるもの（変えても保存しない。離れるときに聞かない） */
const SAMPLE_BLOCKED_CODES = new Set(["E_OFFICE_VIEW_ONLY", "E_STORE_OFFICE_DATA_TOO_NEW", "E_STORE_READ_ONLY"]);

/** 複製するときに使えない名前（棚の見本の名前〔別の版などは本体の名前も〕と、アプリのセットの見本の名前） */
const copyTaken = (shelf: readonly ShelfItem[]) => [...shelf.flatMap((i) => [i.name, i.baseName ?? i.name]), ...RESERVED_SAMPLE_NAMES];

/** 「見本は直せるようになりました」の知らせを閉じた印（手元の既読の印。はじめて使う人には最初から付ける。0247 の4） */
const SAMPLE_EDITABLE_NOTICE_KEY = "app:sampleEditable";

type Tab = "input" | "main" | "balance" | "rental" | "contingency" | "report";
/** FP のメニューから開く、入力のホームの中身 */
type FpOpen = null | "snapTake" | "snapList" | "contents" | "year" | "review" | "imports" | "meetings";
export const TABS: { id: Tab; label: string }[] = [
  { id: "input", label: "入力" },
  { id: "main", label: "結果" },
  { id: "balance", label: "資産と負債" },
  // 収益不動産のある世帯（中身を持つ不動産の器がある）だけ出す（tabsFor）。0082
  { id: "rental", label: "収益不動産" },
  { id: "contingency", label: "万一のとき" },
  { id: "report", label: "提案書" },
];

/** 上のタブのうち、この世帯で出すもの（収益不動産のタブは物件のある世帯だけ） */
export function tabsFor(req: EngineRequest | null): { id: Tab; label: string }[] {
  const rental = req !== null && hasRentalProperty(req);
  return TABS.filter((t) => t.id !== "rental" || rental);
}

/** URL の # の値を読む（壊れた % の並びは、そのまま使う） */
function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

/** URL の # の後ろ（画面の確かめ用: #big・#household=…（blank は空の世帯）・#levers=65,65,30000,280000・#year=2047・#evidence=pension:self:2047・#selfcheck・#tab=input・#open=work（#stage=work も同じ）・#level=detail・#fee=off・#scenario=death:self・#memo・#snapshots（入力のホームで控えの一覧を開く）・#meetings（入力のホームで面談の履歴を開く）・#fpmenu（上の帯の FP のメニューを開く）・#choose（入力のホームの「入力項目を選ぶ」を開く）・#officedefaults（事務所の既定値のパネルを開く）・#premisemenu（万一のときの画面の想定の前提で「＋ 動かす項目を追加」の一覧を開く）・#notices（結果のタブの計算の知らせを開く）・#report=takeaway（提案書のタブを持ち帰り用のレポートで開く）・#cgplan=B（万一のときの画面で見るプランの帯の文字）・#find=留学（入力のホームの「探して開く」にこの言葉を入れて開く）・#chart=flows・#explain=2・
 * #items=loan,rate,shift,mix,surplus（開発用のサーバーだけ: 動かす項目を足す）・#seed=plans（開発用のサーバーだけ: 見本の案を5つ）・#seedopen・#addmenu・#save・#selfcheck=plans・
 * #sel=C・#base=B（帯の案の文字）・#diff（表に差を表示）・#settings（表示の設定を開く）・#metrics=assetsAtAge,takeHome・#age=90・#compare（比較の表を開く）・#list（案の一覧を開く）・#scroll=table・#layout=side（グラフを左右に並べる）・
 * #tab=rental（収益不動産のタブ。物件の無い世帯では結果のタブ）・#rental=total|2（見るもの: 全体か物件の番号）・#rentalyear=2034（指標の年）） */
export function parseHash(hash: string): {
  /** 文字を大きくした状態で開く */
  big: boolean;
  household?: string;
  levers?: number[];
  year?: number;
  evidence?: { row: string; year: number };
  selfcheck: boolean;
  /** #selfcheck=input: 入力の画面の自己確認 */
  selfcheckInput?: boolean;
  tab?: Tab;
  /** 入力のホームで開くパネル（項目の ID） */
  open?: string;
  level?: Level;
  /** メモの引き出しを開いて開く */
  memo?: boolean;
  /** #snapshots: 入力のホームで控えの一覧を開いて開く */
  snapshots?: boolean;
  /** #meetings: 入力のホームで面談の履歴を開いて開く（0182） */
  meetings?: boolean;
  /** #fpmenu: 上の帯の FP のメニューを開いて開く（画面の確かめ用） */
  fpMenu?: boolean;
  /** #choose: 入力のホームの「入力項目を選ぶ」を開いて開く（画面の確かめ用） */
  choose?: boolean;
  /** #premisemenu: 万一のタブの想定の前提の「＋ 動かす項目を追加」の一覧を開いて開く（画面の確かめ用） */
  premiseMenu?: boolean;
  /** #officedefaults: 事務所の既定値のパネルを開いて開く（画面の確かめ用。本体か開発用のサーバーがあるとき） */
  officeDefaults?: boolean | OfficePageId;
  /** 結果のタブの計算の知らせを開いた状態で開く（#notices） */
  notices?: boolean;
  /** #bell: 上の帯のお知らせの一覧を開いて開く（#bell=鍵 はその1件の詳しい中身。画面の確かめ用。0087） */
  bell?: string | null;
  /** #feedback: 「要望・不具合を送る」を開いて開く（画面の確かめ用） */
  feedback?: boolean;
  /** #documents=sample: 見本の世帯に架空の書類の見本を読み、書類の読み取りの確認画面を開いて開く（#documents は開くだけ。画面の確かめ用。0148） */
  documents?: "open" | "sample";
  /** #statement=review: 入力で明細のパネルをその手順で開く（閉じると基本生活費のパネルに戻る。0034。画面の確かめ用） */
  statement?: "accounts" | "import" | "review" | "result";
  /** #look=dark: 暗い画面で開く（画面の確かめ用。保存しない。画面には選ぶ所を出さない。0121） */
  look?: Appearance;
  /** #report=takeaway: 提案書のタブを「持ち帰り用のレポート」で開く（0030） */
  reportMode?: "pdf" | "takeaway";
  /** #cgplan=B: 万一のときの画面で見るプラン（帯の文字） */
  cgPlan?: string;
  /** #find=留学: 入力のホームの「探して開く」に入れておく言葉 */
  find?: string;
  /** #fee=off: FP顧問料を入れない提案で開く */
  feeOff?: boolean;
  /** #scenario=death:self: 万一の画面で開く想定 */
  scenario?: string;
  /** #selfcheck=contingency: 万一の画面の自己確認 */
  selfcheckContingency?: boolean;
  /** #selfcheck=plans: 案の帯・対策・グラフの切り替え・「順番に説明」・比較の表の自己確認 */
  selfcheckPlans?: boolean;
  /** #selfcheck=wire: 提案書の PDF とヒアリングシートの自己確認 */
  selfcheckWire?: boolean;
  /** 主画面のグラフ */
  chart?: ChartMode;
  /** 資産と負債のタブの見せ方（#bsview=three など）・年（#bsyear=2046）・カスタマイズで足した最初の見るもの（#bsopen=combined。足したものが無ければ家計のバランスシート）・表で見る（#bstable）・表示の設定を開く（#bssettings） */
  bsView?: BsView;
  bsYear?: number;
  bsOpen?: "combined";
  bsTable?: boolean;
  bsSettings?: boolean;
  /** #bsm3: 資産と負債のタブのお金の3つの分け方の区画へ移って開く（0032。画面の確かめ用） */
  bsM3?: boolean;
  /** #pip: 開いたタブのグラフを小窓で出した状態で開く（画面の確かめ用） */
  pip?: boolean;
  /** #stress: 相場が下がった場合を重ねて開く（0026） */
  stress?: boolean;
  /** #inv=breakdown,periods（口座の内訳・運用の期間の帯を出す）・#inv=noperiods（帯を外す）。画面の確かめ用 */
  inv?: string[];
  /** #mix=class: 資産の内訳を資産の種類ごとで開く */
  mix?: "class";
  /** #calc: 取り崩しの計算を開いて開く */
  calc?: boolean;
  /** 「順番に説明」を開いた状態（段の番号。0 から） */
  explain?: number;
  /** 対策に足す動かす項目（開発用のサーバーだけ） */
  items?: string[];
  /** 見本の案を作る（開発用のサーバーだけ） */
  seed?: boolean;
  /** 見本の案の2つ目を選んだ状態 */
  seedOpen?: boolean;
  addMenu?: boolean;
  save?: boolean;
  /** 選ぶ案・基準の案（帯の文字） */
  sel?: string;
  base?: string;
  diff?: boolean;
  settings?: boolean;
  metrics?: MetricKey[];
  age?: number;
  compare?: boolean;
  list?: boolean;
  scroll?: "table";
  /** グラフの比較の仕方 */
  layout?: ChartLayout;
  /** 収益不動産のタブの見るもの（"total" か物件の番号）と指標の年 */
  rental?: string;
  rentalYear?: number;
} {
  const out: ReturnType<typeof parseHash> = { big: false, selfcheck: false };
  for (const part of hash.replace(/^#/, "").split("&")) {
    const [k, v] = part.split("=") as [string, string | undefined];
    if (k === "big") out.big = true;
    else if (k === "memo") out.memo = true;
    else if (k === "snapshots") out.snapshots = true;
    else if (k === "meetings") out.meetings = true;
    else if (k === "fpmenu") out.fpMenu = true;
    else if (k === "choose") out.choose = true;
    else if (k === "officedefaults") out.officeDefaults = isOfficePage(v) ? v : true;
    else if (k === "premisemenu") out.premiseMenu = true;
    else if (k === "notices") out.notices = true;
    else if (k === "bell") out.bell = v !== undefined && v !== "" ? decodeURIComponent(v) : null;
    else if (k === "feedback") out.feedback = true;
    else if (k === "documents") out.documents = v === "sample" ? "sample" : "open";
    else if (k === "statement" && (v === "accounts" || v === "import" || v === "review" || v === "result")) out.statement = v;
    else if (k === "report" && (v === "takeaway" || v === "pdf")) out.reportMode = v;
    else if (k === "look" && (v === "dark" || v === "light" || v === "system")) out.look = v;
    else if (k === "selfcheck") {
      out.selfcheck = true;
      if (v === "input") out.selfcheckInput = true;
      if (v === "contingency") out.selfcheckContingency = true;
      if (v === "plans") out.selfcheckPlans = true;
      if (v === "wire") out.selfcheckWire = true;
    } else if (k === "chart" && (v === "flows" || v === "assets")) out.chart = v;
    else if (k === "chart" && v === "balance") out.tab = "balance";
    else if (k === "bsview" && (v === "one" || v === "three" || v === "plans" || v === "prev")) out.bsView = v;
    else if (k === "bsyear" && v !== undefined && /^\d{4}$/.test(v)) out.bsYear = Number(v);
    else if (k === "bsopen" && v === "combined") out.bsOpen = "combined";
    else if (k === "bstable") out.bsTable = true;
    else if (k === "bssettings") out.bsSettings = true;
    else if (k === "bsm3") out.bsM3 = true;
    else if (k === "pip") out.pip = true;
    else if (k === "explain" && v !== undefined && /^\d$/.test(v)) out.explain = Number(v);
    else if (k === "items" && v !== undefined) out.items = v.split(",").filter((x) => /^[a-z]+$/.test(x));
    else if (k === "seed" && v === "plans") out.seed = true;
    else if (k === "seedopen") out.seedOpen = true;
    else if (k === "addmenu") out.addMenu = true;
    else if (k === "save") out.save = true;
    else if (k === "fee" && v === "off") out.feeOff = true;
    else if (k === "find" && v !== undefined) out.find = safeDecode(v).slice(0, 40);
    else if (k === "scenario" && v !== undefined) out.scenario = v;
    else if (k === "household" && v !== undefined) out.household = v;
    else if (k === "tab" && TABS.some((t) => t.id === v)) out.tab = v as Tab;
    else if ((k === "open" || k === "stage") && v !== undefined && /^[A-Za-z0-9:-]+$/.test(v)) out.open = v;
    else if (k === "level" && (v === "simple" || v === "detail")) out.level = v;
    else if (k === "levers" && v !== undefined) out.levers = v.split(",").map(Number);
    else if (k === "year" && v !== undefined) out.year = Number(v);
    else if (k === "evidence" && v !== undefined) {
      const i = v.lastIndexOf(":");
      out.evidence = { row: v.slice(0, i), year: Number(v.slice(i + 1)) };
    } else if ((k === "sel" || k === "base") && v !== undefined && /^[A-Z]$/.test(v)) out[k] = v;
    else if (k === "cgplan" && v !== undefined && /^[A-Z]$/.test(v)) out.cgPlan = v;
    else if (k === "diff") out.diff = true;
    else if (k === "settings") out.settings = true;
    else if (k === "metrics" && v !== undefined) out.metrics = v.split(",").filter((x): x is MetricKey => METRIC_CHOICES.some((c) => c.key === x));
    else if (k === "age" && v !== undefined && /^\d{2,3}$/.test(v)) out.age = Number(v);
    else if (k === "compare") out.compare = true;
    else if (k === "list") out.list = true;
    else if (k === "scroll" && v === "table") out.scroll = "table";
    else if (k === "layout" && (v === "side" || v === "overlay" || v === "all")) out.layout = v;
    else if (k === "stress") out.stress = true;
    else if (k === "inv" && v !== undefined) out.inv = v.split(",").filter((x) => /^[a-z]+$/.test(x));
    else if (k === "mix" && v === "class") out.mix = "class";
    else if (k === "calc") out.calc = true;
    else if (k === "rental" && v !== undefined && /^(total|\d{1,3})$/.test(v)) out.rental = v;
    else if (k === "rentalyear" && v !== undefined && /^\d{4}$/.test(v)) out.rentalYear = Number(v);
  }
  return out;
}

const BLANK = "__blank__";

/** 小窓のうち、グラフの外の高さ（文字の大きさ 16px のとき。上の帯・凡例・余白） */
const MAIN_PIP_EXTRA = 92;

export { feeSummary };

export { leverSteps };

interface Opened {
  /** 見本の世帯（目盛り・最初の提案の既定）。空の世帯は null */
  demo: DemoHousehold | null;
  /** 画面の中で編集する世帯（現状と案） */
  wh: WorkingHousehold;
  selfId: string;
  /** 動かす項目の一覧（現状から作る。現状が変わったら作り直す） */
  catalog: Catalog;
}

/**
 * 開いた世帯・入れ直した現状から、画面の状態を作る。住宅ローン控除の条件が無い住宅ローンには、ここで仮の条件を置く
 * （「仮」の印つき。開いた世帯でも置く。0008 の 2026-10-25 の追記）
 */
function openedFrom(demo: DemoHousehold | null, wh0: WorkingHousehold): Opened | null {
  // 土地の割合・建物の残りの価値の下限・売却の費用の値が無い世帯（前の版で作った世帯・見本・AI の候補から作った世帯）には、今の事務所の値を写す
  // （計算に使う値は同じ。後で事務所の値を変えても黙って変わらないように。0218。値があれば同じもの）
  // 画面で新しく足した並びの要素に ID を振る（乱数。番号で当てないため。0035 の5）
  const wh1 = withProvisionalHousing(fillLivePremises(wh0));
  const request = withElementIds(wh1.request, true);
  const wh = request === wh1.request ? wh1 : { ...wh1, request };
  const self = roles(wh.request).find((r) => r.key === "self");
  if (self === undefined) return null;
  return { demo, wh, selfId: self.member.id, catalog: buildCatalog(wh, self.member.id, demo) };
}

/**
 * 主画面の作業の状態（0009 の1。画面の側の状態）: 帯に並べた案・基準の案・選んだ案と、案ごとの保存していない変更（動かした値の全部）。
 * 現状（A）は入力の値そのもので、主画面では動かさない
 */
export interface Work {
  band: string[];
  base: string;
  sel: string;
  drafts: Record<string, Values>;
}

const EMPTY_WORK: Work = { band: [], base: CURRENT, sel: CURRENT, drafts: {} };

/** 案の保存した中身（現状は空） */
export const savedValues = (wh: WorkingHousehold, id: string): Values => (id === CURRENT ? {} : effectiveValues(wh, id));
/** 案の今の中身（保存していない変更があればそれ） */
export const valuesOf = (wh: WorkingHousehold, w: Work, id: string): Values => w.drafts[id] ?? savedValues(wh, id);
/** 保存していない変更がある案 */
export function modifiedSet(wh: WorkingHousehold, cat: Catalog, w: Work): Set<string> {
  const out = new Set<string>();
  for (const [id, v] of Object.entries(w.drafts)) if (!sameValues(v, savedValues(wh, id), cat)) out.add(id);
  return out;
}

/** 選んだ案を動かせないときの理由（動かせるときは null） */
export function lockReason(w: Work, letter: (id: string) => string): string | null {
  if (w.sel === CURRENT) return `${planLabel(letter(CURRENT))}（現状）は入力の画面で直します。上の帯で別のプランを選ぶか、「＋ このプランを元に作る」で新しいプランを作ってから動かしてください。`;
  if (w.sel === w.base) return "基準のプランは動かせません。上の帯で別のプランを選ぶか、「＋ このプランを元に作る」で新しいプランを作ってから動かしてください。";
  return null;
}

/** 運用の期間の帯の切れ目を動かせないときの短い理由（グラフの上のつまみの札。動かせるときは null。lockReason と同じ決まり） */
export function bandLockNote(w: Work): string | null {
  if (w.sel === CURRENT) return "現状は入力の画面で直します。別のプランを選ぶか『＋ このプランを元に作る』で動かせます";
  if (w.sel === w.base) return "基準のプランは動かせません。別のプランを選ぶか『＋ このプランを元に作る』で動かせます";
  return null;
}

/** 帯の文字 → 枠（案の ID か現状） */
export const slotOfLetter = (letters: Map<string, { letter: string }>, slots: readonly string[], letter: string): string | undefined => slots.find((id) => letters.get(id)?.letter === letter);

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const nowIso = () => new Date().toISOString();
/** 配信元のお知らせの関係する画面の、開くボタンの名前（世帯・事務所の知らせのボタンと同じ呼び方） */
const SCREEN_LABEL: Record<"plans" | "work" | "family" | "living" | "storage" | "office" | "households" | "recovery", string> = { plans: "プランの一覧", work: "働き方と収入", family: "介護・親の項目", living: "基本生活費", storage: "保存先", office: "事務所の共有", households: "世帯の一覧", recovery: "復元キー" };

const codeOf = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "E_STORE");

/** 開いている保存した世帯（見本・保存していない世帯のときは null） */
interface StoredRef {
  id: string;
  customerNo: string;
  readOnly: boolean;
  /** 見本の世帯（自分で作った見本。0033） */
  sample?: SampleInfo;
  /** 架空の世帯（AIの候補から架空として作った世帯。一覧の札の印） */
  fictional?: boolean;
  /** 読んだ拡張領域（書き戻して失わない。0011 の4） */
  carry: BodyState["carry"];
}

/** 世帯ファイルの本文（0011 の2）: 現状・案・案の帯の並び・対策に足した項目・表示の設定（保存していない案の変更は入れない）。控え（0009）は区画 snapshots に置く */
function bodyFor(o: Opened, w: Work, shownKeys: string[], d: StoredDisplay, carry: BodyState["carry"]): string {
  return bodyOf({ wh: o.wh, workspace: { template: o.demo?.id ?? null, band: w.band, base: w.base, selected: w.sel, shownItems: shownKeys }, display: d, carry });
}

export function App() {
  const initial = useMemo(() => parseHash(typeof location === "undefined" ? "" : location.hash), []);
  const [host, setHost] = useState<HostApi | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [households, setHouseholds] = useState<DemoHousehold[]>([]);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [work, setWork] = useState<Work>(EMPTY_WORK);
  /** 対策に足した項目（固定の項目のほか）。並びは足した順 */
  const [shown, setShown] = useState<string[]>([]);
  const [menuOpen, setMenuOpen] = useState(initial.addMenu === true);
  const [selectedYear, setSelectedYear] = useState<number | null>(initial.year ?? null);
  /** 全部の案を色分けで重ねる表示で、凡例のクリックで一時的に隠している案（帯の文字。保存しない） */
  const [hiddenLines, setHiddenLines] = useState<string[]>([]);
  /** 全部のプランを色分けで重ねる表示の色の番号（プランの内部 ID → 番号）。ID は世帯をまたいでも重ならないので、アプリを開いている間持ち続ける */
  const colorMap = useRef<ReadonlyMap<string, number>>(new Map());
  const [scrollNonce, setScrollNonce] = useState(0);
  const [big, setBig] = useState(initial.big);
  const [tab, setTab] = useState<Tab>(initial.tab ?? "main");
  // エラーの記録（0234）の画面の名前（上のタブ）
  useEffect(() => setErrorPlace(PLACE_OF_TAB[tab] ?? "結果"), [tab]);
  const [chartMode, setChartMode] = useState<ChartMode>(initial.chart ?? "assets");
  /** 相場が下がった場合を重ねる（最初は出さない。保存しない）と、一時的に外した線 */
  const [stressOn, setStressOn] = useState(initial.stress === true);
  const stressRef = useRef(initial.stress === true);
  const [stressHidden, setStressHidden] = useState<string[]>([]);
  /** 資産の内訳のドーナツの分け方 */
  const [donutBy, setDonutBy] = useState<"account" | "class">(initial.mix === "class" ? "class" : "account");
  const [explainStep, setExplainStep] = useState<number | null>(initial.explain ?? null);
  const [tableKey, setTableKey] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(initial.diff === true);
  /**
   * 画面の確かめの URL で選んだ結果のタブの表示の設定（#metrics・#age・#layout・#inv）。新しく開く世帯で、この設定だけは事務所の既定値に従わず
   * この値にする（0213 の段C。ふだんは空）
   */
  const hashDisplay = useMemo((): { set: DisplayPair; ids: OfficeDisplayId[] } => {
    const result: DisplaySettings = { ...DEFAULT_DISPLAY_SETTINGS, ...(initial.metrics !== undefined ? { metrics: initial.metrics } : {}), ...(initial.age !== undefined ? { atAge: initial.age } : {}), ...(initial.layout !== undefined ? { layout: initial.layout } : {}), ...(initial.inv !== undefined ? { invBreakdown: initial.inv.includes("breakdown"), invPeriods: initial.inv.includes("periods") ? true : initial.inv.includes("noperiods") ? false : null } : {}) };
    const ids: OfficeDisplayId[] = [...(initial.metrics !== undefined ? (["result.metrics"] as const) : []), ...(initial.age !== undefined ? (["result.atAge"] as const) : []), ...(initial.layout !== undefined ? (["result.layout"] as const) : []), ...(initial.inv !== undefined ? (["result.invBreakdown", "result.invPeriods"] as const) : [])];
    return { set: { result, balance: DEFAULT_BALANCE_SETTINGS }, ids };
  }, [initial]);
  /**
   * 世帯の表示の設定（世帯ファイルの本文の display と同じ形。世帯の値と「事務所の既定値に従う」の印。0213 の段C）。画面に出す値（settings・bsSettings）は、
   * 印のある設定を事務所の既定値にした値（下の resolveDisplay）
   */
  const [disp, setDisp] = useState<StoredDisplay>(() => newHouseholdDisplay(STANDARD_DISPLAY, hashDisplay));
  const dispRef = useRef<StoredDisplay>(disp);
  const [settingsOpen, setSettingsOpen] = useState(initial.settings === true);
  const [panel, setPanel] = useState<null | "list" | "compare">(initial.compare === true ? "compare" : initial.list === true ? "list" : null);
  /** 知らせから開く入力のカード（n を変えると入力の画面を開き直す） */
  const [cardOpen, setCardOpen] = useState<{ id: string; n: number } | null>(null);
  /** 入力の画面でプランを直しているか（0036 の8）。直す対象は結果のタブで選んでいるプラン（work.sel）にそろえる。世帯を開いたときは現状 */
  const [inputPlanOn, setInputPlanOn] = useState(false);
  /** 画面下の知らせ。undo のときは「元に戻す」を添える（帯のカードの × でプランを外したときなど） */
  const [notice, setNotice] = useState<{ text: string; undo: boolean } | null>(null);
  // カードの入れ方の初め（#level=detail）。切り替えはカードごとに入力のホームの中で持つ（0077）
  const level: Level = initial.level ?? "simple";
  const [memoOpen, setMemoOpen] = useState(initial.memo === true);
  /** FP のメニュー（上の帯）から開いた、入力のホームの中身（控え・面談の準備・取り込む）。1つずつ開く */
  const [fpOpen, setFpOpen] = useState<FpOpen>(initial.snapshots === true ? "snapList" : initial.meetings === true ? "meetings" : null);
  /** 面談の履歴で開く記録（前回から変わったことから。n は押した回数。0182） */
  const [meetingFocus, setMeetingFocus] = useState<{ id: string; n: number } | null>(null);
  // 世帯の保存（0011・0013）
  const [storeStatus, setStoreStatus] = useState<StoreStatus | null>(null);
  /** 事務所データが新しい版か（世帯を閲覧だけで開いたときの理由に使う。0222） */
  const storeTooNewRef = useRef(false);
  storeTooNewRef.current = storeStatus?.officeTooNew === true;
  const [storeUnavailable, setStoreUnavailable] = useState<string | null>(null);
  /** 事務所データが壊れて保存の部品を使えない（毎日のバックアップから戻す案内を出す。0279 の2） */
  const [officeDataBroken, setOfficeDataBroken] = useState(false);
  /** 毎日のバックアップから戻す画面（0279 の2） */
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [storeChecked, setStoreChecked] = useState(false);
  const [storedList, setStoredList] = useState<StoredHousehold[]>([]);
  const [storedInfo, setStoredInfo] = useState<Omit<StoredRef, "carry"> | null>(null);
  /** 見本の帯を × で閉じた（見本を開くたびにまた出す。開くときの install で戻す。0247 の 2026-12-03 の追記） */
  const [sampleBandClosed, setSampleBandClosed] = useState(false);
  /** 区分の一覧と、自分で作った見本の棚（0033） */
  const [categories, setCategories] = useState<Category[]>([]);
  /** 区分を使うかを決めたか（まだなら世帯の一覧で1回だけ聞く。読む前は聞かない） */
  const [categoriesDecided, setCategoriesDecided] = useState(true);
  const applyCategories = useCallback((c: CategorySettings) => {
    setCategories(c.categories);
    setCategoriesDecided(c.decided);
  }, []);
  const [storedSamples, setStoredSamples] = useState<StoredHousehold[]>([]);
  /**
   * セットの見本（アプリの中の見本）を開いていて、まだ直した版を作っていない（0247 の5）: 最初に変えたときに直した版を作る。base は開いて
   * 入れ直しが済んだ後の本文（比較の基準。開いただけで直した版ができないように）
   */
  const pendingSample = useRef<{ demo: DemoHousehold; origin: SampleOrigin; base: string } | null>(null);
  /** 画面に出す、直した版をまだ作っていないセットの見本の状態（blocked は作れない理由〔閲覧だけ・事務所データが新しい版〕。変えても保存しない） */
  const [samplePending, setSamplePending] = useState<{ blocked: string | null } | null>(null);
  /** 見本を最初の状態に戻す確認画面（0247 の6） */
  const [sampleReset, setSampleReset] = useState<{ item: ShelfItem; busy: boolean; error: string | null } | null>(null);
  /** 自分で作った見本の「今の状態を最初の状態にする」確認画面（0247 の6） */
  const [sampleSetInitial, setSampleSetInitial] = useState<{ item: ShelfItem; busy: boolean; error: string | null } | null>(null);
  /** ほかの人が先にこの見本を直していたときに選ぶ画面（id は先にある版の内部ID） */
  const [sampleExists, setSampleExists] = useState<{ name: string; by: string | null; id: string | null; busy: boolean; error: string | null } | null>(null);
  /** 開いたときに見せる世帯の一覧のタブ */
  const [hhTab, setHhTab] = useState<"customers" | "samples">("customers");
  const [hhOpen, setHhOpen] = useState(false);
  /** 世帯を閉じた（0270）: 世帯を開いていない画面（世帯の一覧の入口だけ）。起動したときに世帯を開かない設定のときも。世帯を開くと外れる */
  const [closed, setClosed] = useState(false);
  const [hhError, setHhError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryMode | null>(null);
  /** AI接続口の中央のパネル（事務所の設定・世帯の同意と共有） */
  const [aiPanel, setAiPanel] = useState<null | "connector" | "share">(null);
  /** AIからの新しい世帯の候補の確認画面（開いているときは届いている候補。閉じているときは null） */
  const [hhCands, setHhCands] = useState<AiHouseholdCandidate[] | null>(null);
  /** AI が発行した URL の確認画面（Web のヒアリングの URL。0222） */
  const [hearingPanel, setHearingPanel] = useState(false);
  // 事務所での共有（0023）
  const [officeStatus, setOfficeStatus] = useState<OfficeStatus | null>(null);
  const [officeOpen, setOfficeOpen] = useState(false);
  /** 事務所の既定値（0073。事務所データから読む。新しい世帯に写す・ホームの並び） */
  const [officeSettings, setOfficeSettings] = useState<OfficeSettings>(DEFAULT_OFFICE_SETTINGS);
  const officeSettingsRef = useRef<OfficeSettings>(DEFAULT_OFFICE_SETTINGS);
  /** 読んだ事務所の既定値のうち、この版が知らない欄（新しい版のアプリが足した欄）。保存のときにそのまま書き戻す（0279 の3） */
  const officeUnknownRef = useRef<Record<string, unknown>>({});
  // 事務所の既定値の画面（true は前回の画面で開く。画面の id はその画面で開く。0261）
  const [officeSettingsOpen, setOfficeSettingsOpen] = useState<boolean | OfficePageId>(initial.officeDefaults ?? false);
  /** 結果のタブ・資産と負債のタブの表示の設定の事務所の既定値（0213 の段C。全部の欄を埋めた値） */
  const officeDisplayKey = JSON.stringify(officeSettings.display ?? null);
  const officeDisp = useMemo(() => officeDisplayOf(officeSettings.display), [officeDisplayKey]);
  const officeDispRef = useRef<DisplayPair>(officeDisp);
  officeDispRef.current = officeDisp;
  /** 画面に出す表示の設定（結果のタブ・資産と負債のタブ。事務所の既定値に従う印のある設定は事務所の今の既定値） */
  const shownDisplay = useMemo(() => resolveDisplay(disp, officeDisp), [disp, officeDisp]);
  const settings = shownDisplay.result;
  /** 資産と負債のタブの表示の設定（結果のタブの表示の設定とは別） */
  const bsSettings = shownDisplay.balance;
  /** 起動したときの事務所の既定値と機能のコードの状態を読み終わった（読めなかったときも。読み終わるまで既定値のパネルを出さない） */
  const [officeLoaded, setOfficeLoaded] = useState(false);
  /** 機能を有効にするコード（0110。本体が確かめた状態）。コードの入っていない機能は、設定の区画も画面も出さない */
  const [featureStatus, setFeatureStatus] = useState<FeatureStatus>(NO_FEATURES);
  const putFeatureStatus = (st: FeatureStatus) => setFeatureStatus(st);
  /**
   * 今出す見本のセットと、その中の見本（本体が持つモデル世帯だけ）。コードで出すセット（法人経営者の見本）は、合算BS が出るのと同じ条件のときだけ
   * （0247 の7。samples/sets.ts の sampleSetShown）。見本の棚（見出し・行・数）・棚から開く・起動のときの最初の見本は、これだけを使う。
   * 削除したアプリの見本（事務所の既定値の removedSamples。0247 の 2026-12-03 の追記）は入れない（その見本を直した版も、出していないセットと同じく出さない）
   */
  const shownSets = useMemo(
    () => shownSampleSets(SAMPLE_SETS, featureStatus, officeSettings.features).map((set) => ({ ...set, samples: set.samples.filter((d) => households.includes(d) && !isRemovedSample(officeSettings, set.id, d.id)) })),
    [featureStatus, officeSettings.features, officeSettings.removedSamples, households],
  );
  /** 削除したアプリの見本のうち、今出すセットにある物（世帯の一覧の「削除したファイナンシアの見本を戻す」の数。0247 の 2026-12-03 の追記） */
  const removedShown = useMemo(
    () => (officeSettings.removedSamples ?? []).filter((r) => shownSampleSets(SAMPLE_SETS, featureStatus, officeSettings.features).some((set) => set.id === r.set && set.samples.some((d) => d.id === r.id && households.includes(d)))),
    [featureStatus, officeSettings.features, officeSettings.removedSamples, households],
  );
  const shownDemos = useMemo(() => shownSets.flatMap((set) => set.samples), [shownSets]);
  /**
   * カスタム層の説明の文（0016 の追記 2026-11-02）: 本体が確かめた状態。画面に当てるのは、FP が承認した中身から本体が作った文だけ
   * （AI がカスタム層のファイルを書いても、承認するまでここには入らない）
   */
  const [customTexts, setCustomTexts] = useState<CustomTextsStatus | null>(null);
  const effectiveKey = JSON.stringify(customTexts?.effective ?? []);
  const officeTexts = useMemo(() => (customTexts === null || customTexts.effective.length === 0 ? NO_OFFICE_TEXTS : officeTextsFrom(customTexts.effective)), [effectiveKey]);
  /**
   * カスタム層の名前（settings/terms.json）と入力の欄の見せ方（settings/fields.json）。どちらも FP が承認した中身から本体が作った物だけ。
   * 表の行の名前（rowNames）は、結果の表・お客さまに見せる画面・提案書・持ち帰り用のレポートに同じ名前で当てる
   */
  const [customTerms, setCustomTerms] = useState<CustomTextsStatus | null>(null);
  const [customFields, setCustomFields] = useState<CustomTextsStatus | null>(null);
  const termsKey = JSON.stringify(customTerms?.effective ?? []);
  const fieldsKey = JSON.stringify(customFields?.effective ?? []);
  const officeNames = useMemo(() => (customTerms === null || customTerms.effective.length === 0 ? NO_OFFICE_NAMES : officeTextsFrom(customTerms.effective)), [termsKey]);
  const officeFields = useMemo(() => (customFields === null || customFields.effective.length === 0 ? NO_OFFICE_FIELDS : officeFieldsFrom(customFields.effective)), [fieldsKey]);
  const rowNames = useMemo(() => rowNamesOf(officeNames), [officeNames]);
  // 結果の画面の文（結論の1文・取り崩しの条件・グラフの注など。説明の一覧の result:…）に、承認した事務所の文を当てる（0212）
  const wording = useMemo(() => wordingOf(officeTexts), [officeTexts]);
  const putCustomStatus = (st: CustomTextsStatus) => (st.kind === "terms" ? setCustomTerms(st) : st.kind === "fields" ? setCustomFields(st) : setCustomTexts(st));
  // お知らせの一覧（0087）: 配信元のお知らせ（本体が確かめた一覧）と、手元の既読の印・受付番号（この PC のアプリのデータ。何も送り返さない）
  const [feedText, setFeedText] = useState<string | null>(null);
  const [noticeLocal, setNoticeLocal] = useState<LocalState>(EMPTY_LOCAL);
  /** 手元の既読の印を読み終わった（読む前は、1回だけの知らせを出すかを決めない） */
  const [noticeLocalLoaded, setNoticeLocalLoaded] = useState(false);
  const noticeLocalRef = useRef<LocalState>(EMPTY_LOCAL);
  const [noticeFocus, setNoticeFocus] = useState<{ key: string | null; n: number } | null>(initial.bell !== undefined ? { key: initial.bell, n: 1 } : null);
  const [feedbackOpen, setFeedbackOpen] = useState(initial.feedback === true);
  /** 書類の読み取りの確認画面（0148） */
  const [docsOpen, setDocsOpen] = useState(initial.documents !== undefined);
  /** 書類の読み取りの確認画面で初めに開く読み取りの記録（読んだばかりの書類〔XML の読み手。0153〕・AI から届いた帯から開くとき〔0151〕） */
  const [docsInitial, setDocsInitial] = useState<string | undefined>(undefined);
  /** 「この書類を読む」の入口（書類のお願いの1通・書類待ちの欄・入力項目の見出しから。0154 の3） */
  const [docStart, setDocStart] = useState<DocStart | null>(null);
  /** AI接続口から届いたが、読める候補が無いため取り込まなかった書類の候補の理由（帯に出す。0151） */
  const [aiDocFailed, setAiDocFailed] = useState<{ count: number; issues: string[] }>({ count: 0, issues: [] });
  const docsSeeded = useRef(false);
  // 事務所の見た目（0121）: 事務所の名前・ロゴ・基調の色と、この PC の画面の明るさ。事務所の既定値とは別の欄（本体が画像を確かめる）
  const [branding, setBranding] = useState<OfficeBranding>(initial.look !== undefined ? { appearance: initial.look } : EMPTY_BRANDING);
  const brandingRef = useRef<OfficeBranding>(branding);
  /** 事務所の既定値のパネルで変えている途中の見た目（保存するまでの見本。閉じると消す） */
  const [brandingPreview, setBrandingPreview] = useState<OfficeBranding | null>(null);
  const putBranding = (b: OfficeBranding) => {
    brandingRef.current = b;
    setBranding(b);
    setBrandingNow(b);
  };
  const look: OfficeBranding = { ...(brandingPreview ?? branding), ...(branding.appearance !== undefined ? { appearance: branding.appearance } : {}) };
  // 画面の明るさ: 標準は明るい画面だけ（OS の設定でも暗くしない）。暗い画面は個別のカスタマイズで dark を入れたときだけ（0121 の追記）
  const lookMode = resolveMode(branding.appearance);
  useLayoutEffect(() => {
    if (typeof document !== "undefined") applyLook(document.documentElement, look, lookMode);
  }, [look.color, lookMode]);
  const loadBranding = () => {
    if (host === null) return;
    void host.office.branding().then(
      (v) => {
        const b = readBranding(v);
        // 画面の確かめの #look は読み込んだ値より優先する（保存はしない）
        putBranding(initial.look !== undefined ? { ...b, appearance: initial.look } : b);
      },
      () => undefined,
    );
  };
  const putOfficeSettings = (v: OfficeSettings) => {
    officeSettingsRef.current = v;
    setOfficeSettings(v);
    publishOfficeSettings(v);
  };
  // 事務所の既定値は起動したときにも読む（見せ方だけの既定〔基本生活費の内訳の並べ方。0109〕を、世帯の一覧を開く前に開いた世帯にも当てる）。
  // 読めない（保存先がまだ無いなど）ときは何もしない（世帯の一覧を開いたときに読み直す）。起動したときに1回だけ
  // 事務所の既定値のパネルは、この2つを読み終わってから出す（officeLoaded。読み終わる前に出すと、パネルが既定の値で欄と印を作り、
  // 保存してある印〔合算BS を使う など〕が外れて見える）
  useEffect(() => {
    if (host === null) return;
    let live = true;
    loadBranding();
    void loadOfficeStart(host.office).then(({ settings, unknown, features }) => {
      if (!live) return;
      if (settings !== null) {
        officeUnknownRef.current = unknown;
        putOfficeSettings(settings);
      }
      if (features !== null) putFeatureStatus(features);
      setOfficeLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [host]);
  /** 明細のパネル（0034）を最初に開く手順（URL の #statement=review など。最初の1回だけ使う） */
  const statementStep = useRef(initial.statement);
  // 保存先（1人で2台の PC の同期フォルダ。0024）: パネル（"open" は2台目の PC として開く節を先に出す）と、保存先と同期の知らせ
  const [storageOpen, setStorageOpen] = useState<null | "default" | "open">(null);
  const [storageNotices, setStorageNotices] = useState<StorageNotice[]>([]);
  /** 開発用のビルドで、鍵をファイルに置いている（取り違えないよう札を出す） */
  const [devKeys, setDevKeys] = useState(false);
  /** 開いた世帯を、ほかのメンバーが開いている（自動保存を止めて開いている間） */
  const [presence, setPresence] = useState<PresenceView[] | null>(null);
  /** 開いている人がいるので自動保存を止めているときの、保存済みの本文 */
  const pausedBody = useRef<string | null>(null);
  /** 分岐を選ぶ画面 */
  const [fork, setFork] = useState<{ id: string; info: ForkInfo | null; busy: boolean; error: string | null } | null>(null);
  /** 世帯ファイルが開けなかったときの、直前の保存で開き直す画面（0011 の7） */
  const [prevOffer, setPrevOffer] = useState<{ id: string; code: string; info: PreviousGeneration; busy: boolean; error: string | null } | null>(null);
  /** 開いた世帯のメンバーの表示名（世帯ファイルの記録から。メモの書いた人の表示に使う） */
  const [fileEditors, setFileEditors] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });
  const storedRef = useRef<StoredRef | null>(null);
  const autosaver = useRef<Autosaver | null>(null);
  /**
   * 保存した世帯ごとの、最後に保存した（読んだ）本文（開き直したときに元に戻すの履歴を続けてよいかの目安。0097）。
   * 世帯を離れるときに画面の中身がこれと違えば（保存できなかった変更を捨てた・保存を止めて開いていた）、消して履歴を続けない
   */
  const savedBodies = useRef(new Map<string, string>());
  const shownRef = useRef<string[]>([]);
  const openedRef = useRef<Opened | null>(null);
  const workRef = useRef<Work>(work);
  workRef.current = work;
  const settingsRef = useRef<DisplaySettings>(settings);
  settingsRef.current = settings;
  const bsSettingsRef = useRef<BalanceSettings>(bsSettings);
  bsSettingsRef.current = bsSettings;
  const feeMetricRef = useRef(settings.metrics.includes("feeLine"));
  /** 世帯の表示の設定を入れる（画面に出す値の ref もすぐ入れ直す。続けて計算の要求を作る操作のため） */
  const putDisp = (d: StoredDisplay) => {
    dispRef.current = d;
    const r = resolveDisplay(d, officeDispRef.current);
    settingsRef.current = r.result;
    bsSettingsRef.current = r.balance;
    feeMetricRef.current = r.result.metrics.includes("feeLine");
    setDisp(d);
  };
  shownRef.current = shown;
  const [evidence, setEvidence] = useState<EvidenceState | null>(null);
  const [, setTick] = useState(0);
  const dual = useRef<DualEngine | null>(null);
  const session = useRef<WebSession | null>(null);
  /** 画面の側のエンジンとパック（万一のときの計算で、別のセッションを作るため） */
  const webRef = useRef<{ web: WebEngine | null; packs: string | null }>({ web: null, packs: null });
  /** 万一のときの計算（アプリの側で持ち続ける。タブを切り替えても結果を捨てない） */
  const cgEngine = useRef<ContingencyEngine | null>(null);
  const [cgUi, setCgUi] = useState<ContingencyUi>({ mode: "assets" });
  const compareTimings = useRef<{ ms: number; hostMs: number; slots: number }[]>([]);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---- 元に戻す・やり直す: 世帯データ・案・表示の設定を変える setter を history.track で包む（世帯ごとの履歴）----
  const history = useHistoryBook<AppSnap<Work>>({
    read: () => (openedRef.current === null ? null : { wh: openedRef.current.wh, work: workRef.current, settings: dispRef.current.result, bs: dispRef.current.balance, follow: dispRef.current.followOffice ?? [] }),
    same: sameSnap,
    describe: describeSnap,
    apply: (s) => restore(s),
  });

  /** グラフで年を固定する・外す（固定したら表の同じ年の列まで横に動かす） */
  const pinYear = useCallback((y: number | null) => {
    setSelectedYear(y);
    if (y !== null) setScrollNonce((n) => n + 1);
  }, []);
  const say = useCallback((msg: string, undo = false) => {
    setNotice({ text: msg, undo });
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), undo ? 6000 : 3200);
  }, []);
  useEffect(() => {
    undoController.notify = say;
    return installUndo(undoController);
  }, [say]);
  // 「元に戻す」を添えた知らせの後に別の変更が入ったら、「元に戻す」を引っ込める（その別の変更を戻してしまわない）
  useEffect(() => {
    if (notice?.undo !== true) return;
    return undoController.subscribe(() => setNotice((n) => (n !== null && n.undo ? { ...n, undo: false } : n)));
  }, [notice]);

  // 文字を大きくする: html の class の切り替えは上の帯（TopBar）が行う（切り替えた直後に帯の詰め方を測り直すため）

  // Web のヒアリングの届いた知らせ（0192。H-110）: 保存した世帯を開いている間、受け付けている依頼を開いたときと決まった間隔で確かめる。
  // 結果はアプリを開いている間だけ覚え（世帯ファイルに置かない）、FP のメニュー・入力のホーム・世帯の一覧の開いている行に出す
  const hearingWebHost = host?.hearingWeb;
  const openedId = storedInfo !== null && storedInfo.sample === undefined ? storedInfo.id : null;
  useEffect(() => {
    if (hearingWebHost === undefined || openedId === null) return;
    const run = () => {
      const o = openedRef.current;
      if (o !== null && storedRef.current?.id === openedId) void checkArrivals(o.wh, hearingWebHost.call, new Date(), openedId).catch(() => undefined);
    };
    run();
    const t = setInterval(run, ARRIVAL_INTERVAL_MS);
    return () => clearInterval(t);
  }, [hearingWebHost, openedId]);
  useEffect(() => onArrivals(() => setTick((n) => n + 1)), []);
  // 開いていない世帯の届いた知らせ（0192 の追記 2026-11-18）: 起動したとき（保存の準備ができたとき）と決まった間隔で、保存した世帯の一覧から
  // 受け付けている Web の依頼のある世帯だけをサーバーに確かめる。世帯は開かず、本体に依頼の欄だけを読んでもらう（一覧の更新日時が変わった世帯だけ。
  // 開いた印を変えない）。結果は上の帯のベルに出す（世帯ファイルには置かない）
  const peekCache = useRef<PeekCache>(new Map());
  const [peekList, setPeekList] = useState<StoredHousehold[]>([]);
  const storeReady = storeStatus?.state === "ready";
  useEffect(() => {
    const store = host?.store;
    if (hearingWebHost === undefined || store?.peekHearing === undefined || !storeReady) return;
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try {
        const list = await store.list();
        setPeekList(list);
        const cur = storedRef.current;
        await checkUnopened({ list, current: cur !== null && cur.sample === undefined ? cur.id : null, peek: (id) => store.peekHearing?.(id) ?? Promise.resolve([]), call: hearingWebHost.call, cache: peekCache.current });
      } catch {
        // 一覧を読めない: 次の確かめで取り直す
      } finally {
        busy = false;
      }
    };
    void run();
    const t = setInterval(() => void run(), ARRIVAL_INTERVAL_MS);
    return () => clearInterval(t);
  }, [host, hearingWebHost, storeReady]);

  // 起動: 本体（Tauri）か、開発用のサーバー（ブラウザでの確認）か
  useEffect(() => {
    void (async () => {
      try {
        const web = webEngine();
        const h = isTauri() ? tauriHost() : import.meta.env.DEV && web !== null ? devBrowserHost(web) : null;
        if (h === null) throw new Error("E_NO_HOST");
        const packs = await h.packs();
        webRef.current = { web, packs };
        if (web !== null) {
          const s = web.createSession(packs);
          // パックを読めなかったときは先出しを使わず、本体の計算だけにする
          session.current = s.status().startsWith('{"error"') ? null : s;
        }
        const ids = new Set(await h.listHouseholds());
        // 棚に出す見本と、棚から外した見本（開発用の入口 #household= で開く。棚に出すのは shownSets だけ）
        const list = KNOWN_DEMOS.filter((d) => ids.has(d.id));
        setHouseholds(list);
        // 世帯の保存: 初回はここで事務所の鍵と鍵置き場を作る（本体）
        try {
          const st = await h.store.status();
          setStoreStatus(st);
          if (st.state === "ready") {
            setStoredList(await h.store.list());
            void h.store.listSamples().then(setStoredSamples, () => undefined);
            void h.store.categories().then(applyCategories, () => undefined);
          }
          if (st.state === "needsRecovery") setRecovery("restore");
          else if (st.firstRun && !st.recoveryAcknowledged) setRecovery("first");
        } catch (e) {
          setStoreUnavailable(storeMessage(codeOf(e)));
          setOfficeDataBroken(codeOf(e) === "E_STORE_OFFICE_DATA_CORRUPT");
        }
        void h.office.status().then(setOfficeStatus, () => undefined);
        void h.office.notices().then(setStorageNotices, () => undefined);
        void h.notices.feed().then(setFeedText, () => undefined);
        void h.notices.local().then((v) => {
          noticeLocalRef.current = readLocal(v);
          setNoticeLocal(noticeLocalRef.current);
          setNoticeLocalLoaded(true);
        }, () => undefined);
        void h.store.devFileKeys().then((dev) => {
          setDevKeys(dev);
          // 取り違えないよう、窓の名前にも出す（上の帯には出さない）
          if (dev) document.title = "ファイナンシア（開発用・鍵はファイル）";
        }, () => undefined);
        autosaver.current = new Autosaver(async (body) => {
          const sr = storedRef.current;
          const o = openedRef.current;
          // セットの見本を最初に変えたとき: 直した版を作り、その世帯に切り替える（0247 の5）
          if (sr === null && o !== null && pendingSample.current !== null) return createEdited.current(body);
          if (sr === null || o === null) throw "E_STORE_NOT_OPEN";
          const r = await h.store.save(sr.id, body, listSummary(summaryOf(o.wh.request), o.wh));
          savedBodies.current.set(sr.id, body);
          // 見本: 保存した後に最初の状態から変わっているか（帯と一覧の「最初の状態に戻す」を出すか。0247 の6）
          if (r.sampleChanged !== undefined) sampleChangedRef.current(sr.id, r.sampleChanged);
          return r.savedAt;
        }, setSaveState);
        setStoreChecked(true);
        // エラーの記録（0234）: 起動の途中に覚えたエラーも、ここから本体に渡す
        const errors = h.errors;
        if (errors !== undefined) setErrorSink((r) => errors.add(r));
        setHost(h);
      } catch (e) {
        setFatal(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);

  /** 世帯を離れる前の確かめ（自動保存に失敗したまま、切り替える・閉じるとき。LeaveDialog）と、その答えを受け取る口 */
  const [leave, setLeave] = useState<{ code: string; action: "switch" | "close"; busy: boolean; error: string | null } | null>(null);
  const leaveAnswer = useRef<((c: LeaveDialogChoice) => void) | null>(null);
  /** 離れる前の、プランの保存していない変更の確かめ（DraftsLeaveDialog）と、その答えを受け取る口 */
  const [leaveDrafts, setLeaveDrafts] = useState<{ names: string[]; action: "switch" | "close" } | null>(null);
  const draftsAnswer = useRef<((c: DraftsLeaveChoice) => void) | null>(null);
  /** 離れる前に、保存していない変更でプランを上書きする（下で定める。setPlans を使う） */
  const overwriteOnLeave = useRef<(ids: string[]) => void>(() => undefined);
  /** 分岐を選ぶ画面を開く（下で定める openFork。離れる前の確かめから呼ぶ） */
  const openForkRef = useRef<(id: string) => void>(() => undefined);
  /**
   * 自動保存に渡す今の本文（保存した世帯か、直した版をまだ作っていないセットの見本。どちらでもない・閲覧だけなら null）。
   * 直した版をまだ作っていない見本は、開いた直後と中身が同じなら開いた直後の本文（欄の並びの違いだけで直した版を作らない。0247 の5）
   */
  const currentBody = useCallback((): string | null => {
    const o = openedRef.current;
    const sr = storedRef.current;
    if (o === null) return null;
    if (sr !== null) return sr.readOnly ? null : bodyFor(o, workRef.current, shownRef.current, dispRef.current, sr.carry);
    const p = pendingSample.current;
    if (p === null) return null;
    const b = bodyFor(o, workRef.current, shownRef.current, dispRef.current, EMPTY_CARRY);
    return sameBodyContent(b, p.base) ? p.base : b;
  }, []);
  /** 今の世帯を、自動保存に今すぐ渡す（打ちかけの値を決めた直後。描くのを待たずに、参照の今の値で） */
  const pushLatest = useCallback(() => {
    const b = currentBody();
    if (b !== null) autosaver.current?.change(b);
  }, [currentBody]);
  /** ほかの人が先に直していたときに選ぶ画面を開く（下で定める。離れる前の確かめから呼ぶ） */
  const openSampleExistsRef = useRef<() => void>(() => undefined);
  /**
   * 保存した見本の「最初の状態から変わっている」を、開いている世帯の情報と見本の棚の一覧に入れる（保存の答え・最初の状態に戻した・今の状態を
   * 最初の状態にした後。0247 の6）
   */
  const sampleChangedRef = useRef<(id: string, changed: boolean) => void>(() => undefined);
  sampleChangedRef.current = (id, changed) => {
    const sr = storedRef.current;
    if (sr !== null && sr.id === id && sr.sample !== undefined && sr.sample.changed !== changed) {
      const sample = { ...sr.sample, changed };
      storedRef.current = { ...sr, sample };
      setStoredInfo((i) => (i !== null && i.id === id ? { ...i, sample } : i));
    }
    setStoredSamples((l) => (l.some((e) => e.id === id && e.sample !== undefined && e.sample.changed !== changed) ? l.map((e) => (e.id === id && e.sample !== undefined ? { ...e, sample: { ...e.sample, changed } } : e)) : l));
  };
  /** 保存した世帯を開く（下で定める openStored。セットの見本を開くときに、直した版があれば開くため） */
  const openStoredRef = useRef<(id: string) => Promise<boolean>>(async () => false);
  /**
   * 世帯を離れる前（切り替える・アプリを閉じる）: 自動保存の残りを待たずに書く。保存できなかったら黙って捨てずに、
   * 保存し直す・変更を捨てて離れる・やめるを選ばせる。離れてよければ true。onAsk は初めて聞く前に呼ぶ（閉じるときは本体に待ってもらう）
   */
  const leaveCurrent = useCallback(async (action: "switch" | "close", onAsk?: () => Promise<void>): Promise<boolean> => {
    let asked = 0;
    let waited = false;
    const wait = async () => {
      if (waited) return;
      waited = true;
      await onAsk?.();
    };
    // 欄の打ちかけの値を先に決める（読めない打ち方・入力のパネルの保存していない変更があれば、そこで知らせて離れない。0131）
    const settled = settleBeforeLeave();
    if (!settled.go) {
      await wait();
      return false;
    }
    if (settled.committed) pushLatest();
    // プランの保存していない変更（結果のタブで動かした値）は世帯ファイルに入らない。保存する世帯なら、離れる前に確かめる（0096 の追記）
    const o0 = openedRef.current;
    const sr0 = storedRef.current;
    if (o0 !== null && sr0 !== null && !sr0.readOnly && pausedBody.current === null) {
      const modified = modifiedSet(o0.wh, o0.catalog, workRef.current);
      const names = unsavedPlanNames(o0.wh, modified);
      if (names.length > 0) {
        await wait();
        const c = await new Promise<DraftsLeaveChoice>((resolve) => {
          draftsAnswer.current = resolve;
          setLeaveDrafts({ names, action });
        });
        draftsAnswer.current = null;
        setLeaveDrafts(null);
        if (c === "cancel") return false;
        if (c === "overwrite") overwriteOnLeave.current([...modified]);
      }
    }
    const current = currentBody;
    try {
      return await saveBeforeLeave(
        autosaver.current,
        async (code) => {
          await wait();
          asked += 1;
          const c = await new Promise<LeaveDialogChoice>((resolve) => {
            leaveAnswer.current = resolve;
            setLeave({ code, action, busy: false, error: asked > 1 ? "もう一度保存しましたが、保存できませんでした。" : null });
          });
          leaveAnswer.current = null;
          if (c === "fork") {
            const sr = storedRef.current;
            if (sr !== null) openForkRef.current(sr.id);
            // 直した版を作れなかった見本（ほかの人が先に直していた）: 先にある版を開くか・複製するかを選ぶ画面
            else if (pendingSample.current !== null) openSampleExistsRef.current();
            return "cancel";
          }
          if (c === "retry") setLeave((l) => (l === null ? l : { ...l, busy: true }));
          return c;
        },
        current,
      );
    } finally {
      setLeave(null);
    }
  }, [currentBody]);

  // アプリを閉じる前に、自動保存の残りを書く（本体が閉じるときに呼ぶ。済んだら本体に知らせる）。
  // 保存できなかったら、本体に待ってもらって FP に聞く（「やめる」なら閉じない）
  useEffect(() => {
    if (host === null || host.kind !== "tauri") return;
    const w = window as unknown as { __financiaBeforeClose?: () => void };
    w.__financiaBeforeClose = () => {
      void (async () => {
        let ok = true;
        try {
          ok = await leaveCurrent("close", () => host.store.closeCancel());
        } finally {
          if (ok) await host.store.closeReady();
        }
      })();
    };
    const hide = () => {
      // ページを閉じる前に決めた打ちかけの値（beforeunload）も入れてから書く
      pushLatest();
      void autosaver.current?.flush();
    };
    window.addEventListener("pagehide", hide);
    return () => window.removeEventListener("pagehide", hide);
  }, [host, leaveCurrent, pushLatest]);

  // ページを閉じる・読み直す前: 欄の打ちかけの値を決める。読めない打ち方か、入力のパネルに保存していない変更があれば、
  // ブラウザの確かめを出す（黙って消さない。0131）
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      const s = settleBeforeLeave();
      if (s.committed) pushLatest();
      if (!s.go) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [pushLatest]);

  // ---- 計算の要求（枠: 現状・帯の案。表示の設定で FP顧問料の一文を出すときは、選んだ案の顧問料を入れ替えた枠 alt も）----
  const reqCache = useRef(new Map<string, EngineRequest>());
  /**
   * 結果の見方（保存しない自動の差分。0044 の追記）: 物ごとの入れ外しを当てた要求で、全部の枠を計算する。確実な物は外して見られ、
   * ふだんの計算に入れない物（見込みが「不確実」の物・入れない夢）は入れて見られる。入れ外しは、対策のすぐ下の区画「夢と予定」（BigMoneyCard）
   */
  const viewRef = useRef<RowsView>(ALL_ROWS);
  const [rowsView, setRowsView] = useState<RowsView>(ALL_ROWS);
  /** 見方を当てる前の要求（プランの値を当てた世帯。見方の一覧に使う） */
  const rawCache = useRef(new Map<string, EngineRequest>());
  const rawReqOf = useCallback((o: Opened, values: Values): EngineRequest => {
    const key = JSON.stringify(values);
    const hit = rawCache.current.get(key);
    if (hit !== undefined) return hit;
    const applied = applyValues(o.wh, values, o.catalog);
    if (rawCache.current.size > 64) rawCache.current.clear();
    rawCache.current.set(key, applied);
    return applied;
  }, []);
  const reqOf = useCallback(
    (o: Opened, values: Values): EngineRequest => {
      const key = `${JSON.stringify(viewRef.current)}:${JSON.stringify(values)}`;
      const hit = reqCache.current.get(key);
      if (hit !== undefined) return hit;
      const r = applyRowsView(rawReqOf(o, values), viewRef.current);
      if (reqCache.current.size > 64) reqCache.current.clear();
      reqCache.current.set(key, r);
      return r;
    },
    [rawReqOf],
  );
  /** 対策「FP顧問料」の値（true 入れる・false 入れない・null 今の契約だけ。0177） */
  const feeOf = (o: Opened, values: Values): boolean | null => (typeof values["lever:fee"] === "boolean" ? (values["lever:fee"] as boolean) : advisoryFeeState(o.wh.request));
  const altFor = useCallback(
    (o: Opened, w: Work, s: DisplaySettings): EngineRequest | null => {
      if (!shows(s, "feeLine") || !hasAdvisoryFee(o.wh.request) || w.sel === CURRENT) return null;
      const v = valuesOf(o.wh, w, w.sel);
      // 顧問料を入れている案（今の契約だけを含む）は入れない案と、入れない案は入れる案と比較する
      return reqOf(o, { ...v, "lever:fee": feeOf(o, v) === false });
    },
    [reqOf],
  );
  const requestsFor = useCallback(
    (o: Opened, w: Work, s: DisplaySettings): Record<string, EngineRequest> => {
      const out: Record<string, EngineRequest> = { [CURRENT]: applyRowsView(o.wh.request, viewRef.current) };
      for (const id of w.band) out[id] = reqOf(o, valuesOf(o.wh, w, id));
      const alt = altFor(o, w, s);
      if (alt !== null) out.alt = alt;
      // 相場が下がった場合（重ねているときだけ。選んだプランに3つの型を重ねた枠。0026）
      // 選んだプランが帯に無いときは重ねない（stressSlots が飛ばす）
      if (stressRef.current) Object.assign(out, stressSlots(out[w.sel]));
      return out;
    },
    [reqOf, altFor],
  );

  /** 作業の状態を置き直して計算する。slide: 選んだ案の1枠だけ先出し、release: 先出しのあと正の計算、set: 全部の枠（帯が変わったとき） */
  const putWorkRaw = useCallback(
    (w: Work, o: Opened | null = openedRef.current, mode: "slide" | "release" | "set" = "set") => {
      workRef.current = w;
      setWork(w);
      if (o === null || dual.current === null) return;
      const all = requestsFor(o, w, settingsRef.current);
      // 選んだプランの要求が無い（帯に無いプランを選んでいる）ときは、先出しせずに全部の枠を計算し直す
      const focus = mode === "set" ? null : focusRequests(all, w.sel);
      if (focus === null) {
        dual.current.retain(Object.keys(all));
        void dual.current.set(all);
        return;
      }
      dual.current.slide(w.sel, focus);
      if (mode === "release") void dual.current.release();
      // 相場が下がった場合の枠は、指を離してから計算し直す
      const stress = Object.entries(all).filter(([k]) => k.startsWith("stress:"));
      if (mode === "release" && stress.length > 0) void dual.current.set(Object.fromEntries(stress));
    },
    [requestsFor],
  );
  const putWork = useCallback(
    (w: Work, o: Opened | null = openedRef.current, mode: "slide" | "release" | "set" = "set") => history.track(() => putWorkRaw(w, o, mode)),
    [putWorkRaw, history],
  );

  const seedOnce = useRef(false);
  /**
   * 開いた世帯を画面に置き、計算する（見本・空・保存した世帯で共通）。履歴を続けないときに、前に開いていたときの履歴を捨てたら
   * resetNote を知らせる（元に戻すで前の操作に戻れないことが分かるように。0097）
   */
  const install = useCallback(
    async (o: Opened, w: Work, shownKeys: string[], historyKey: string, keepHistory: boolean, resetNote?: string) => {
      if (host === null) return;
      openedRef.current = o;
      workRef.current = w;
      shownRef.current = shownKeys;
      setClosed(false);
      // 見本を開くたびに、閉じた見本の帯をまた出す
      setSampleBandClosed(false);
      // 元に戻すの履歴はその世帯のもの。開いた直後の状態は履歴に積まない
      if (keepHistory) history.select(historyKey);
      else if (history.reset(historyKey) && resetNote !== undefined) say(resetNote);
      setOpened(o);
      setWork(w);
      setShown(shownKeys);
      setTableKey(null);
      setEvidence(null);
      dual.current = new DualEngine({ session: session.current, host, onChange: () => setTick((t) => t + 1) });
      // 万一のときの計算は世帯ごと（別の世帯を開いたら捨てて、万一のときのタブを開いたときに作る。同じ世帯の中ではタブを切り替えても持ち続ける）
      cgEngine.current = null;
      setCgUi({ mode: "assets" });
      // 速さの計測: 帯の案と現状の枠を、開いてから正の計算がそろうまで（5案の比較の目標 3秒）
      const t0 = performance.now();
      const all = requestsFor(o, w, settingsRef.current);
      await dual.current.set(all);
      const canon = dual.current.timings.filter((t) => t.kind === "canonical").at(-1);
      compareTimings.current.push({ ms: performance.now() - t0, hostMs: canon?.hostMs ?? 0, slots: Object.keys(all).length });
      setTick((t) => t + 1);
    },
    [host, requestsFor, history, say],
  );

  /** 世帯を離れる: 画面の中身が最後に保存した（読んだ）本文と違えば、その本文を忘れる（開き直しても、その世帯の履歴を続けない。0097） */
  const forgetUnsavedScreen = useCallback(() => {
    const sr = storedRef.current;
    const o = openedRef.current;
    if (sr === null || o === null) return;
    const last = savedBodies.current.get(sr.id);
    const now = bodyFor(o, workRef.current, shownRef.current, dispRef.current, sr.carry);
    if (last === undefined || !sameBodyContent(last, now)) savedBodies.current.delete(sr.id);
  }, []);

  /**
   * 見本・空の世帯を開く（まだ保存しない。空の世帯を保存するときは persistCurrent）。セットの見本は、最初に変えたときに直した版を作って
   * 保存を始める（0247 の5）。dev は開発用の入口で開いたとき（写しを作らない）。開いたら true（離れるのをやめた・開けなかったら false）
   */
  const open = useCallback(
    async (id: string, hashLevers?: number[], dev = false): Promise<boolean> => {
      if (host === null) return false;
      // セットの見本を直した版が棚にあれば、それを開く（起動のとき・完全削除の後に開く見本も。棚の一覧が古くても、ここで読み直して確かめる。0247 の5）
      const setOfId = id !== BLANK && !dev ? setOfSample(id) : undefined;
      if (setOfId !== undefined) {
        const list = await host.store.listSamples().catch(() => null);
        if (list !== null) {
          setStoredSamples(list);
          const edited = editedVersionOf(list, setOfId.id, id);
          if (edited !== undefined) return openStoredRef.current(edited.id);
        }
      }
      // 見本の中身を読み込み、プランを並べ終えてから前の世帯を離れる（途中で失敗したら、前の世帯を開いたまま・保存も続けたまま。0282 の1）
      let o: Opened | null;
      // 新しい世帯には事務所の既定値を写す（本人・配偶者の介護・前提条件の標準値・不動産の評価の割合。0073）
      if (id === BLANK) o = openedFrom(null, withOfficeSources(applyOfficeDefaults(withRefreshedEstimates(blankHousehold(thisMonth())), officeSettingsRef.current), null));
      else {
        const demo = demoHousehold(id);
        if (demo === undefined) return false;
        // 表の最後の年は標準（本人・配偶者のうち若い方が100歳になる年）にそろえて開く
        const base = sampleRequest(await host.openHousehold(id));
        const self = roles(base).find((r) => r.key === "self");
        if (self === undefined) return false;
        const re = demo.reemployment;
        const wh = fromRequest(base, { memo: demo.memo, ...(re !== undefined ? { postRetirement: { [self.member.id]: { ...re, type: re.type as "contract" } } } : {}) });
        // 見本に入れておいた束の入力欄の値（合算BS の会社の数字など。宣言で確かめて読む。0197）
        const ext = demoExtValues(OFFICIAL_EXTENSIONS, demo.extValues);
        if (ext !== undefined) wh.extValues = ext;
        o = openedFrom(demo, wh);
      }
      if (o === null) return false;
      // 最初の案（見本の世帯の既定・URL の #levers）を「B案」として帯に置く。FP顧問料は既定で入れる（#fee=off で入れない）
      const first: Values = {};
      const fp = o.demo?.firstProposal ?? {};
      LEVER_KEYS.forEach((k, i) => {
        const hv = hashLevers?.[i];
        const v = hv !== undefined && !Number.isNaN(hv) ? hv : fp[k];
        if (v !== undefined) first[`lever:${k}`] = v;
      });
      if (hasAdvisoryFee(o.wh.request)) first["lever:fee"] = initial.feeOff !== true;
      const values = normalizeValues(first, {}, o.wh, o.catalog);
      let band: string[] = [];
      let shownKeys: string[] = [];
      const seedNow = import.meta.env.DEV && initial.seed === true && !seedOnce.current;
      if (seedNow) {
        // 画面の確かめ用（開発用のサーバーだけ）: #seed=plans で見本の案を5つ作り、帯に並べる
        const seeded = seedPlans(o, values);
        o = { ...o, wh: seeded.wh };
        band = seeded.ids.slice(0, MAX_BAND);
        shownKeys = seeded.keys;
      } else if (o.demo !== null && (o.demo.plans !== undefined || o.demo.snapshots !== undefined)) {
        // 見本に入れておいたプラン（帯に並べる）と控え（前回と比較の見本）
        const seeded = await seedDemo(o.wh, o.catalog, o.demo, { now: nowIso(), appVersion: APP_VERSION });
        o = { ...o, wh: seeded.wh };
        band = seeded.band.slice(0, MAX_BAND);
      } else if (Object.keys(values).length > 0) {
        const r = savePlan(o.wh, o.catalog, { name: suggestName(o.wh.proposals, values, o.wh, o.catalog), base: null, values, now: nowIso() });
        o = { ...o, wh: r.wh };
        band = [r.id];
      }
      if (import.meta.env.DEV) shownKeys = [...new Set([...devItems(o.catalog, initial.items ?? []), ...shownKeys])];
      const letters = planLetters(o.wh.proposals);
      const slots = [CURRENT, ...band];
      const pickSel = initial.sel !== undefined ? slotOfLetter(letters, slots, initial.sel) : initial.seedOpen === true ? band[1] : band[0];
      const pickBase = initial.base !== undefined ? slotOfLetter(letters, slots, initial.base) : undefined;
      const w: Work = { band, base: pickBase ?? CURRENT, sel: pickSel ?? band[0] ?? CURRENT, drafts: {} };
      if (!(await leaveCurrent("switch"))) return false;
      forgetUnsavedScreen();
      setInputPlanOn(false);
      // 保存した世帯から離れる: 事務所で共有しているときの、自分の開いている印を消す（0023 の7）
      if (storedRef.current !== null) void host.store.leave().catch(() => undefined);
      storedRef.current = null;
      setStoredInfo(null);
      setPresence(null);
      pendingSample.current = null;
      setSamplePending(null);
      autosaver.current?.reset(null);
      if (seedNow) seedOnce.current = true;
      // 見本・空の世帯（保存すると新しい世帯になる）の表示の設定は、事務所の既定値に従う（0213 の段C。前に開いていた世帯の値を持ち越さない）
      putDisp(newHouseholdDisplay(officeDispRef.current, hashDisplay));
      reqCache.current.clear();
      rawCache.current.clear();
      // 別の世帯を開いたら、結果の見方はすべて入れるに戻す
      viewRef.current = ALL_ROWS;
      setRowsView(ALL_ROWS);
      // セットの見本は、最初に変えたときに直した版を作る（0247 の5）。比較の基準は、開いて入れ直し（推定の値・事務所の値の写し・要素の ID）が
      // 済んだ後の本文。開発用の入口で開いた見本・棚から外した見本・空の世帯は作らない（保存しない）
      const set = o.demo !== null && !dev ? setOfSample(o.demo.id) : undefined;
      if (o.demo !== null && set !== undefined) {
        const base = bodyFor(o, w, shownKeys, dispRef.current, EMPTY_CARRY);
        pendingSample.current = { demo: o.demo, origin: { set: set.id, id: o.demo.id, rev: o.demo.rev }, base };
        setSamplePending({ blocked: null });
        autosaver.current?.reset(base);
      }
      // まだ保存していない世帯は、開くたびに最初の中身から（前に動かした履歴は続けない）
      await install(o, w, shownKeys, id, false, "開き直したため、元に戻す（↶）の履歴はここから始めます");
      return true;
    },
    [host, install, initial, leaveCurrent, forgetUnsavedScreen],
  );

  /**
   * 本体が返した世帯を画面に入れる（開く・分岐を選んだ後）。`stored` を渡したときは、それを保存済みの本文として、
   * 画面の本文（r.body）との違いを自動保存で書く（分岐の「両方を残す」）
   */
  const loadStored = useCallback(
    async (r: StoredOpened, stored?: string) => {
      const st = fromBody(r.body);
      const demo = st.workspace.template !== null ? (demoHousehold(st.workspace.template) ?? null) : null;
      // 土地の割合など3つの前提条件の値が無い世帯は、開いたときに今の事務所の値を写し、自動保存で世帯に書く（0218。計算の結果は変わらない）
      const filled = fillLivePremises(st.wh);
      const o = openedFrom(demo, filled);
      if (o === null) throw new Error("E_BODY_SHAPE");
      // 前に開いていた、まだ保存していない見本の保存の状態は、読めると分かってから消す（読めなければ前の見本をそのまま続ける。0282 の1）
      pendingSample.current = null;
      setSamplePending(null);
      reqCache.current.clear();
      rawCache.current.clear();
      // 別の世帯を開いたら、結果の見方はすべて入れるに戻す
      viewRef.current = ALL_ROWS;
      setRowsView(ALL_ROWS);
      const live = new Set(o.wh.proposals.map((x) => x.id));
      const band = st.workspace.band.filter((x) => live.has(x)).slice(0, MAX_BAND);
      const inBand = (x: string) => x === CURRENT || band.includes(x);
      const w: Work = { band, base: inBand(st.workspace.base) ? st.workspace.base : CURRENT, sel: inBand(st.workspace.selected) ? st.workspace.selected : (band[0] ?? CURRENT), drafts: {} };
      const shownKeys = st.workspace.shownItems.filter((k) => o.catalog.byKey.has(k));
      const sample = r.sample;
      const fictional = r.fictional === true ? { fictional: true } : {};
      storedRef.current = { id: r.id, customerNo: r.customerNo, readOnly: r.readOnly, carry: st.carry, ...(sample !== undefined ? { sample } : {}), ...fictional };
      setStoredInfo({ id: r.id, customerNo: r.customerNo, readOnly: r.readOnly, ...(sample !== undefined ? { sample } : {}), ...fictional });
      setFileEditors(editorsOf(r.body));
      putDisp(st.display);
      const loaded = bodyFor(o, w, shownKeys, st.display, st.carry);
      // この画面で前に開いて保存したときと同じ中身なら、元に戻すの履歴を続きから使う（違えば空から）。
      // 本体は本文を読み直して書くので欄の並びが変わる。文字列ではなく中身で比較する（0097）
      const keep = reopenHistory(savedBodies.current.get(r.id), loaded) === "continue";
      savedBodies.current.set(r.id, loaded);
      // ほかのメンバーが開いているときは、自動保存を止めた状態で開く（「編集を始める」で始める。0023 の7）。見本も顧客の世帯と同じ（0247 の4）
      const others = r.othersOpen.length > 0 && !r.readOnly;
      setPresence(others ? r.othersOpen : null);
      pausedBody.current = others ? (stored ?? loaded) : null;
      // 写した値（0218）は、読んだ本文を保存済みとして、違いを自動保存で書く（書かないと、次に開いたときの事務所の値をまた写すことになる）
      const wrote = stored === undefined && filled !== st.wh ? r.body : undefined;
      autosaver.current?.reset(r.readOnly || others ? null : (stored ?? wrote ?? loaded));
      // 事務所データが新しい版のときは、その理由で閲覧だけ（0222）
      if (r.readOnly) setSaveState({ kind: "error", code: r.viewOnly === true ? (storeTooNewRef.current ? "E_STORE_OFFICE_DATA_TOO_NEW" : "E_OFFICE_VIEW_ONLY") : "E_STORE_READ_ONLY" });
      await install(o, w, shownKeys, `stored:${r.id}`, keep, "前にこの世帯を開いていたときと中身が違うため、元に戻す（↶）の履歴はここから始めます");
      if ((stored ?? wrote) !== undefined && (stored ?? wrote) !== loaded && !others) autosaver.current?.change(loaded);
    },
    [host, install],
  );

  /** 保存した世帯を開く（本体が復号して本文を返す）。開いたら true（離れるのをやめたら false） */
  const openStored = useCallback(
    async (id: string): Promise<boolean> => {
      if (host === null) return false;
      if (!(await leaveCurrent("switch"))) return false;
      forgetUnsavedScreen();
      let r: StoredOpened;
      try {
        r = await host.store.open(id);
      } catch (e) {
        // 壊れた・読めないときは、直前の保存（直前の世代）が開けるかを本体に聞き、開ければ開き直す画面を出す（0011 の7）
        const code = codeOf(e);
        if (offersPrevious(code)) {
          const info = await host.store.previousGeneration(id).catch(() => null);
          if (info !== null) setPrevOffer({ id, code, info, busy: false, error: null });
        }
        throw e;
      }
      await loadStored(r);
      return true;
    },
    [host, loadStored, leaveCurrent, forgetUnsavedScreen],
  );

  openStoredRef.current = openStored;
  /** 開けなかった世帯を、直前の保存で開き直す（開けなかったファイルは本体がこの PC の中に別名で残す。0011 の7） */
  const openPrevious = useCallback(async () => {
    if (host === null || prevOffer === null) return;
    const offer = prevOffer;
    setPrevOffer({ ...offer, busy: true, error: null });
    try {
      if (!(await leaveCurrent("switch"))) {
        setPrevOffer({ ...offer, busy: false });
        return;
      }
      forgetUnsavedScreen();
      await loadStored(await host.store.openPrevious(offer.id));
      setPrevOffer(null);
      setHhError(null);
      setHhOpen(false);
      setStoredList(await host.store.list());
      say("直前の保存の内容で開きました（開けなかったファイルは、このPCの中に別名で残しました）");
    } catch (e) {
      setPrevOffer({ ...offer, busy: false, error: openMessage(codeOf(e)) });
    }
  }, [host, prevOffer, leaveCurrent, forgetUnsavedScreen, loadStored, say]);

  /**
   * 見本を開く（0247 の4・5）: セットの見本は、直した版があればそれを（保存した世帯として）、無ければアプリの中の見本を開く。自分で作った見本は
   * 顧客の世帯と同じ道で開く。どの見本も、変えると自動で保存する
   */
  // セットの見本は、今出しているセットの物だけを開く（出していないセットの見本は棚に無いが、念のためここでも断る。0247 の7）
  const openSample = useCallback(
    async (item: ShelfItem) => (item.kind === "app" ? (item.edited !== undefined ? openStored(item.edited.id) : shownDemos.some((d) => d.id === item.id) && (await open(item.id))) : openStored(item.id)),
    [open, openStored, shownDemos],
  );

  /** ほかのメンバーが開いている世帯で「編集を始める」（自動保存を始める。分岐になりうることは帯に書いてある） */
  const startEditing = useCallback(() => {
    const o = openedRef.current;
    const sr = storedRef.current;
    const base = pausedBody.current;
    setPresence(null);
    pausedBody.current = null;
    if (o === null || sr === null || base === null) return;
    autosaver.current?.reset(base);
    autosaver.current?.change(bodyFor(o, workRef.current, shownRef.current, dispRef.current, sr.carry));
  }, []);

  /** 分岐を選ぶ画面を開く（保存のときに分岐を見つけた・同期の衝突の写しがある） */
  const openFork = useCallback(
    async (id: string) => {
      if (host === null) return;
      setFork({ id, info: null, busy: false, error: null });
      try {
        const info = await host.store.forkInfo(id);
        setFork({ id, info, busy: false, error: null });
      } catch (e) {
        setFork({ id, info: null, busy: false, error: storeMessage(codeOf(e)) });
      }
    },
    [host],
  );
  openForkRef.current = (id) => void openFork(id);
  const chooseFork = useCallback(
    async (c: ForkChoiceUi) => {
      if (host === null || fork === null) return;
      setFork({ ...fork, busy: true, error: null });
      try {
        const o = openedRef.current;
        const sr = storedRef.current;
        const ours = o !== null && sr !== null ? bodyFor(o, workRef.current, shownRef.current, dispRef.current, sr.carry) : null;
        const r = await host.store.resolveFork(fork.id, c === "ours");
        if (c === "both" && ours !== null) {
          const m = mergeForkBodies(r.body, ours, () => crypto.randomUUID());
          await loadStored({ ...r, body: m.body }, r.body);
          say(m.added > 0 ? `相手の内容に、こちらのプランを${m.added}件足しました` : "こちらにだけあるプランはありませんでした。相手の内容を開きました");
        } else {
          await loadStored(r);
          say(c === "ours" ? "こちらの内容で保存しました（相手の内容はこのPCの中に残しました）" : "相手の内容を開きました（こちらの内容はこのPCの中に残しました）");
        }
        setFork(null);
        setStoredList(await host.store.list());
      } catch (e) {
        setFork({ ...fork, busy: false, error: storeMessage(codeOf(e)) });
      }
    },
    [host, fork, loadStored, say],
  );
  const chooseSyncCopies = useCallback(
    async (adopt: boolean) => {
      if (host === null || fork === null) return;
      setFork({ ...fork, busy: true, error: null });
      try {
        await host.store.resolveSyncCopies(fork.id, adopt);
        if (storedRef.current?.id === fork.id) await loadStored(await host.store.open(fork.id));
        setFork(null);
        setStoredList(await host.store.list());
        say(adopt ? "同期の衝突の写しを今の内容にしました（前の内容はこのPCの中に残しました）" : "同期の衝突の写しを片付けました（このPCの中に残しました）");
      } catch (e) {
        setFork({ ...fork, busy: false, error: storeMessage(codeOf(e)) });
      }
    },
    [host, fork, loadStored, say],
  );
  // 保存のときに分岐を見つけたら、選ぶ画面を出す
  useEffect(() => {
    const sr = storedRef.current;
    if (saveState.kind === "error" && saveState.code === "E_STORE_CONFLICT" && sr !== null && fork === null) void openFork(sr.id);
  }, [saveState, openFork, fork]);

  /**
   * いま開いている世帯（保存していない世帯・見本）を、新しい世帯として保存する。category は区分の記号、sample があれば見本として作る（0033）。
   * 見本から作るときも元の見本は変わらない（今の画面の中身を写した新しい世帯を作る）
   */
  const persistCurrent = useCallback(
    async (category?: string, sample?: SampleRequest) => {
      const o0 = openedRef.current;
      if (host === null || o0 === null) return;
      await autosaver.current?.flush();
      // 見本として作るとき・セットの見本（アプリの中の見本と、それを直した版）から顧客を作るときは、メモ（見本のメモは例の文）と面談の履歴を
      // 写さない（0182 の追記・0247 の5）。画面の中身は、作った世帯に切り替えた後で外す（先に外すと、元の世帯の自動保存に外した中身が入る）
      const sr0 = storedRef.current;
      // 見本の複製では、お客さまから受け取った物の記録（Web のヒアリング・明細・読み取った書類）も写さない（0247 の6）
      const strip = dropNotesOnPersist({ toSample: sample !== undefined, setSample: sr0 === null ? o0.demo !== null : sr0.sample?.origin !== undefined }, o0.wh);
      const stripped = strip !== null;
      const o: Opened = stripped ? { ...o0, wh: strippedForPersist(strip, o0.wh) } : o0;
      const body = bodyFor(o, workRef.current, shownRef.current, dispRef.current, EMPTY_CARRY);
      if (storedRef.current !== null) void host.store.leave().catch(() => undefined);
      const r = await host.store.create(body, summaryOf(o.wh.request), { ...(category !== undefined ? { category } : {}), ...(sample !== undefined ? { sample, reservedNames: RESERVED_SAMPLE_NAMES } : {}) });
      const info = { id: r.id, customerNo: r.customerNo, readOnly: false, ...(r.sample !== undefined ? { sample: r.sample } : {}) };
      storedRef.current = { ...info, carry: EMPTY_CARRY };
      setStoredInfo(info);
      setPresence(null);
      pausedBody.current = null;
      pendingSample.current = null;
      setSamplePending(null);
      setSampleExists(null);
      if (stripped) {
        openedRef.current = o;
        setOpened(o);
      }
      savedBodies.current.set(r.id, body);
      // 元に戻すの履歴は、作った世帯の履歴として続ける（開き直したときに続きから使う。0097）
      history.rename(`stored:${r.id}`);
      if (stripped) history.rewrite(withoutInSnap((wh) => strippedForPersist(strip, wh)));
      autosaver.current?.reset(body, nowIso());
      setStoredList(await host.store.list());
      void host.store.listSamples().then(setStoredSamples, () => undefined);
      // 見本として作るのは、見本を複製するときだけ（見本に登録は別の命令。0244）
      say(r.sample !== undefined ? `見本「${r.sample.name}」として複製しました${stripped ? "（メモと面談の履歴・お客さまから受け取った物の記録は複製していません）" : ""}。手直しは自動で保存します` : `世帯 ${r.customerNo} として保存しました${stripped ? "（見本のメモは写していません）" : ""}。これからは自動で保存します`);
    },
    [host, say, history],
  );

  // 起動: 事務所の既定値で「起動したときに、最後に開いた世帯を開く」の印を付けているときは前回の世帯を開き（無ければ見本）、印が無い（既定）ときは
  // 世帯を開かずに世帯の一覧を出す（0270。事務所の既定値を読み終わるまで待つ）。初めて起動したとき・画面の確かめ用の # があるときは見本
  const initialOnce = useRef(false);
  useEffect(() => {
    if (host === null || households.length === 0 || !storeChecked || !officeLoaded || initialOnce.current) return;
    initialOnce.current = true;
    // 開発用の入口（#household=）は、出していないセットの見本も開く（保存しない。合算BS は activeExtensions の条件のまま）
    // 見本をすべて削除していれば（0247 の 2026-12-03 の追記）、見本を開かずに世帯の一覧を出す
    const id = initial.household === "blank" ? BLANK : initial.household !== undefined && households.some((h) => h.id === initial.household) ? initial.household : firstSampleId(shownDemos);
    // 開発用の入口で開いた見本は、変えても直した版を作らない（画面の確かめとテストの結果が、前に動かした中身に左右されないように。0247 の5）
    const dev = initial.household !== undefined || initial.selfcheck || initial.seed === true || initial.documents !== undefined;
    const ready = storeStatus?.state === "ready";
    const pick = startPick({ dev, lastOpened: ready ? storeStatus.lastOpened : null, openLast: opensLast(officeSettingsRef.current), firstRun: ready && storeStatus.firstRun });
    if (pick.kind === "closed" || (pick.kind === "sample" && id === undefined)) {
      setClosed(true);
      setHhTab("customers");
      void refreshStore();
      setHhOpen(true);
    } else if (pick.kind === "stored")
      void openStored(pick.id).catch((e: unknown) => {
        setHhError(openMessage(codeOf(e)));
        if (id !== undefined) void open(id, initial.levers);
      });
    else if (id !== undefined) void open(id, initial.levers, dev);
  }, [host, households, shownDemos, open, openStored, initial, storeChecked, storeStatus, officeLoaded]);

  // 自動保存: 保存した世帯の現状・案・帯の並び・足した項目・表示の設定が変わったら、少し待って保存する。直した版をまだ作っていないセットの見本は、
  // 開いた直後と変わったら直した版を作る（0247 の5。保存していないプランの変更〔つまみを動かしただけ〕は本文に入らないので作らない）
  useEffect(() => {
    const sr = storedRef.current;
    if (opened === null) return;
    if (sr === null) {
      const p = pendingSample.current;
      if (p === null) return;
      const b = bodyFor(opened, workRef.current, shown, disp, EMPTY_CARRY);
      autosaver.current?.change(sameBodyContent(b, p.base) ? p.base : b);
      return;
    }
    if (sr.readOnly) return;
    autosaver.current?.change(bodyFor(opened, workRef.current, shown, disp, sr.carry));
  }, [opened, work.band, work.base, work.sel, shown, disp]);

  /**
   * セットの見本を最初に変えたとき（自動保存から呼ぶ）: 直した版を作り、その場で保存した世帯に切り替える（画面は離れない・元に戻すの履歴は続ける。
   * 0247 の5）。作れなかったら例外（自動保存の失敗として残る。離れるときに確かめる。0096）。ほかの人が先に直していたら選ぶ画面を出す。
   * 閲覧だけなどで作れないときは、変えても保存しない見本として続ける
   */
  const createEdited = useRef<(body: string) => Promise<string>>(async () => {
    throw "E_STORE_NOT_OPEN";
  });
  createEdited.current = async (body: string): Promise<string> => {
    const p = pendingSample.current;
    const o = openedRef.current;
    if (host === null || p === null || o === null) throw "E_STORE_NOT_OPEN";
    const d = p.demo;
    let r: StoredOpened;
    try {
      r = await host.store.create(body, summaryOf(o.wh.request), { sample: { name: d.title, traits: [...d.traits], family: d.family, age: d.age, origin: p.origin } });
    } catch (e) {
      const code = codeOf(e);
      if (code === "E_STORE_SAMPLE_EXISTS") void showSampleExists(d.title, p.origin);
      else if (SAMPLE_BLOCKED_CODES.has(code) && pendingSample.current === p) {
        pendingSample.current = null;
        setSamplePending({ blocked: code });
        // 変えても保存しない見本にする（閲覧だけの世帯と同じく、離れるときに聞かない）。失敗の知らせを書いた後に止める
        setTimeout(() => autosaver.current?.reset(null), 0);
      }
      throw code;
    }
    void host.store.listSamples().then(setStoredSamples, () => undefined);
    // 作っている間に別の世帯へ移った（顧客を作った・複製した）ときは切り替えない（直した版は棚に残る）
    if (pendingSample.current !== p) return nowIso();
    pendingSample.current = null;
    setSamplePending(null);
    const info = { id: r.id, customerNo: r.customerNo, readOnly: false, ...(r.sample !== undefined ? { sample: r.sample } : {}) };
    storedRef.current = { ...info, carry: EMPTY_CARRY };
    setStoredInfo(info);
    savedBodies.current.set(r.id, body);
    // 元に戻すの履歴は、直した版の履歴として続ける（開き直したときに続きから使う。0097）
    history.rename(`stored:${r.id}`);
    return nowIso();
  };
  /** ほかの人が先にこの見本を直していた: 棚を読み直して先にある版を探し、選ぶ画面を出す */
  const showSampleExists = async (name: string, origin: SampleOrigin) => {
    if (host === null) return;
    const list = await host.store.listSamples().catch(() => null);
    if (list !== null) setStoredSamples(list);
    const first = editedVersionOf(list ?? [], origin.set, origin.id);
    setSampleExists({ name, by: first?.updatedBy ?? null, id: first?.id ?? null, busy: false, error: null });
  };
  openSampleExistsRef.current = () => {
    const p = pendingSample.current;
    if (p !== null) void showSampleExists(p.demo.title, p.origin);
  };
  /** ほかの人が先に直していたときに選ぶ: 先にある版を開く（この画面で変えた内容は捨てる）・今の中身を複製する・あとで選ぶ（変えた内容は残す） */
  const chooseSampleExists = async (c: SampleExistsChoice) => {
    const ex = sampleExists;
    const p = pendingSample.current;
    if (host === null || ex === null) return;
    if (c === "later") return setSampleExists(null);
    setSampleExists({ ...ex, busy: true, error: null });
    try {
      if (c === "open") {
        if (ex.id === null) throw "E_STORE_UNKNOWN_HOUSEHOLD";
        // FP が捨てると選んだので、離れる前の確かめを出さずに開く
        autosaver.current?.reset(null);
        await loadStored(await host.store.open(ex.id));
        say(`ほかの人が先に直した見本「${ex.name}」を開きました`);
      } else {
        const item: ShelfItem = p !== null ? { kind: "app", group: p.origin.set, id: p.demo.id, family: p.demo.family, age: p.demo.age, name: p.demo.title, traits: p.demo.traits } : { kind: "app", group: "", id: "", family: 3, age: 4, name: ex.name, traits: [] };
        const req = copyRequest(item, copyTaken(shelf));
        if (req === null) throw "E_STORE_SAMPLE_NAME";
        await persistCurrent(undefined, req);
      }
      setSampleExists(null);
    } catch (e) {
      setSampleExists({ ...ex, busy: false, error: storeMessage(codeOf(e)) });
    }
  };
  /**
   * 開いている保存した見本の、保存していない変更を先に保存して自動保存を止める（最初の状態に戻す・今の状態を最初の状態にするの前。0247 の6）。
   * 保存できなかったら止めずに例外（変更は残る。黙って捨てない。0096）。止めたら true
   */
  const saveAndPause = async (): Promise<boolean> => {
    const a = autosaver.current;
    if (a === null) return false;
    const b = currentBody();
    if (b !== null) a.change(b);
    await a.flush();
    if (a.unsaved) throw a.failure ?? "E_STORE";
    a.reset(null);
    return true;
  };
  /**
   * 見本を最初の状態に戻す（確認画面で「最初の状態に戻す」を選んだ。0247 の6）:
   * - セットの見本を直した版: 直した版を消す（本体が出どころのある見本だけを消す）。開いていたら、アプリの中の見本を開き直す
   * - 自分で作った見本: 本体が中身を最初の状態に置き換えて保存する。開いていたら、戻した後の中身で開き直す
   * どちらも、開いていれば保存していない変更を先に保存し、元に戻すの履歴は新しく始まる
   */
  const chooseSampleReset = async (c: SampleResetChoice) => {
    const rs = sampleReset;
    if (host === null || rs === null) return;
    if (c === "cancel") return setSampleReset(null);
    const id = rs.item.edited?.id ?? (rs.item.kind === "own" ? rs.item.id : null);
    if (id === null) return setSampleReset(null);
    setSampleReset({ ...rs, busy: true, error: null });
    const isOpen = storedRef.current?.id === id;
    let paused = false;
    try {
      // 待っている保存を先に済ませてから止める（戻した後に前の中身の保存が走らないように）
      if (isOpen) paused = await saveAndPause();
      const out = await host.store.sampleReset(id);
      savedBodies.current.delete(id);
      history.drop(`stored:${id}`);
      setSampleReset(null);
      if (out.kind === "restored") {
        if (isOpen) await loadStored(out.opened);
        else sampleChangedRef.current(id, false);
        setStoredSamples(await host.store.listSamples());
        say(`見本「${rs.item.name}」を最初の状態に戻しました。戻す前の中身は、直前の世代として1つだけ残っています`);
        return;
      }
      if (isOpen) {
        storedRef.current = null;
        setStoredInfo(null);
        if (rs.item.kind === "app") await open(rs.item.id);
      }
      setStoredSamples(await host.store.listSamples());
      say(`見本「${rs.item.name}」を最初の状態に戻しました`);
    } catch (e) {
      // 止めた自動保存を戻す（止める前に保存できなかったときは止めていないので、変更はそのまま残る）
      if (paused) {
        const b = currentBody();
        if (b !== null) autosaver.current?.reset(b);
      }
      setSampleReset({ ...rs, busy: false, error: storeMessage(codeOf(e)) });
    }
  };
  /**
   * 自分で作った見本の「今の状態を最初の状態にする」（確認画面で選んだ。0247 の6）: 開いていれば保存していない変更を先に保存してから、
   * 本体が今の中身で最初の状態を書き直す（中身は変えない。元に戻すの履歴も続ける）
   */
  const chooseSampleSetInitial = async (c: SampleSetInitialChoice) => {
    const st = sampleSetInitial;
    if (host === null || st === null) return;
    if (c === "cancel") return setSampleSetInitial(null);
    const id = st.item.id;
    setSampleSetInitial({ ...st, busy: true, error: null });
    const isOpen = storedRef.current?.id === id;
    let paused = false;
    try {
      if (isOpen) paused = await saveAndPause();
      const r = await host.store.sampleSetInitial(id);
      sampleChangedRef.current(id, r.sampleChanged ?? false);
      setSampleSetInitial(null);
      say(`見本「${st.item.name}」の今の状態を、最初の状態にしました`);
    } catch (e) {
      setSampleSetInitial({ ...st, busy: false, error: storeMessage(codeOf(e)) });
    } finally {
      // 自動保存を続ける（本体は中身を変えずに書き直し、保存の起点〔指紋・世代〕も本体の側でそろえてある。元に戻すの履歴も続く）
      if (paused) {
        const b = currentBody();
        if (b !== null) autosaver.current?.reset(b);
      }
    }
  };

  /**
   * アプリの見本（ファイナンシアの見本など）を削除する（世帯の一覧の見本の行の「削除」の確認で「削除する」を選んだ。0247 の 2026-12-03 の追記）:
   * 直した版があれば、最初の状態に戻すと同じ消し方で消す（変えた内容は消える）。それから事務所の既定値の removedSamples に足して、見本の棚・
   * 起動したときに開く見本から外す（この PC の設定。「削除したファイナンシアの見本を戻す」で最初の状態で戻る）。開いていたら、残りの最初の見本を開く
   * （残りが無ければ世帯を閉じる）。失敗したら知らせの文を返す
   */
  const removeAppSample = async (item: ShelfItem): Promise<string | null> => {
    if (host === null || item.kind !== "app") return null;
    const editedId = item.edited?.id ?? null;
    const isOpen = editedId !== null ? storedRef.current?.id === editedId : storedRef.current === null && openedRef.current?.demo?.id === item.id;
    try {
      if (isOpen) {
        // 消す見本の自動保存を止める（消した後に書かない・直した版を作らない）
        autosaver.current?.reset(null);
        pendingSample.current = null;
        setSamplePending(null);
      }
      if (editedId !== null) {
        await host.store.sampleReset(editedId);
        savedBodies.current.delete(editedId);
        history.drop(`stored:${editedId}`);
      }
      const next = withRemovedSample(officeSettingsRef.current, item.group, item.id);
      await host.office.putDefaults(storedOfficeSettings(next, officeUnknownRef.current));
      putOfficeSettings(next);
      setStoredSamples(await host.store.listSamples());
      if (isOpen) {
        storedRef.current = null;
        setStoredInfo(null);
        const first = firstSampleId(shownDemos.filter((d) => d.id !== item.id));
        if (first !== undefined) await open(first);
        else await closeOpened();
      }
      say(`見本「${item.baseName ?? item.name}」を削除しました。世帯の一覧の「見本」のタブの「削除したファイナンシアの見本を戻す」で、最初の状態で戻せます`);
      return null;
    } catch (e) {
      if (isOpen && storedRef.current !== null && openedRef.current !== null) autosaver.current?.reset(bodyFor(openedRef.current, workRef.current, shownRef.current, dispRef.current, storedRef.current.carry));
      return storeMessage(codeOf(e));
    }
  };
  /** 削除したアプリの見本（今出すセットにある物）を戻す（最初の状態で棚に戻る。0247 の 2026-12-03 の追記）。失敗したら知らせの文を返す */
  const restoreRemovedSamples = async (): Promise<string | null> => {
    if (host === null) return null;
    const n = removedShown.length;
    if (n === 0) return null;
    try {
      const next = withRestoredSamples(officeSettingsRef.current, (r) => removedShown.some((x) => x.set === r.set && x.id === r.id));
      await host.office.putDefaults(storedOfficeSettings(next, officeUnknownRef.current));
      putOfficeSettings(next);
      say(`削除したファイナンシアの見本を${n}件戻しました（最初の状態です）`);
      return null;
    } catch (e) {
      return storeMessage(codeOf(e));
    }
  };

  // ---- 世帯の一覧の操作 ----
  const refreshStore = useCallback(async () => {
    if (host === null) return;
    try {
      void host.office.status().then(setOfficeStatus, () => undefined);
      void host.office.notices().then(setStorageNotices, () => undefined);
      const st = await host.store.status();
      setStoreStatus(st);
      setStoredList(st.state === "ready" ? await host.store.list() : []);
      if (st.state === "ready") {
        void host.office.defaults().then((v) => {
          officeUnknownRef.current = unknownOfficeFields(v);
          putOfficeSettings(readOfficeSettings(v));
        }, () => undefined);
        void host.office.featureStatus().then(putFeatureStatus, () => undefined);
        loadBranding();
        setStoredSamples(await host.store.listSamples());
        applyCategories(await host.store.categories());
      }
      setStoreUnavailable(null);
      setOfficeDataBroken(false);
    } catch (e) {
      setStoreUnavailable(storeMessage(codeOf(e)));
      setOfficeDataBroken(codeOf(e) === "E_STORE_OFFICE_DATA_CORRUPT");
    }
  }, [host]);
  // 復元キー・事務所の共有・保存先の画面を閉じたら、保存先と同期の通知を取り直す（保管した・見た通知を上の帯の通知から消す）
  const panelsOpen = recovery !== null || officeOpen || storageOpen !== null;
  useEffect(() => {
    if (host !== null && !panelsOpen) void host.office.notices().then(setStorageNotices, () => undefined);
  }, [host, panelsOpen]);
  /** 世帯の一覧の操作の失敗を一覧に出す（`message` は文言の選び方。開く操作は開く操作の言葉で出す） */
  const guard = useCallback(
    async (fn: () => Promise<boolean | void>, message: (code: string) => string = storeMessage) => {
      setHhError(null);
      try {
        // 世帯を離れるのをやめたときは、世帯の一覧を開いたままにする
        if ((await fn()) === false) return;
        setHhOpen(false);
      } catch (e) {
        setHhError(message(codeOf(e)));
      }
    },
    [],
  );
  const renameStored = useCallback(
    async (id: string, customerNo: string): Promise<string | null> => {
      if (host === null) return null;
      try {
        const r = await host.store.rename(id, customerNo);
        const sr = storedRef.current;
        if (sr !== null && sr.id === id) {
          sr.customerNo = r.customerNo;
          setStoredInfo({ id, customerNo: r.customerNo, readOnly: sr.readOnly });
        }
        setStoredList(await host.store.list());
        if (r.duplicate) say(`顧客番号を ${r.customerNo} にしました（同じ番号の世帯がほかにもあります）`);
        return null;
      } catch (e) {
        return storeMessage(codeOf(e));
      }
    },
    [host, say],
  );
  /** 区分を変える・通し番号を付ける・見本に登録する（番号が変わったら、開いている世帯の札も直す。0033） */
  const numberOp = useCallback(
    async (id: string, fn: () => Promise<{ customerNo: string; duplicate: boolean }>, done: (no: string) => string): Promise<string | null> => {
      if (host === null) return null;
      try {
        const r = await fn();
        const sr = storedRef.current;
        if (sr !== null && sr.id === id) {
          sr.customerNo = r.customerNo;
          setStoredInfo({ id, customerNo: r.customerNo, readOnly: sr.readOnly });
        }
        await refreshStore();
        say(r.duplicate ? `${done(r.customerNo)}（同じ番号の世帯がほかにもあります）` : done(r.customerNo));
        return null;
      } catch (e) {
        return storeMessage(codeOf(e));
      }
    },
    [host, say, refreshStore],
  );
  /** 完全削除した世帯の Web のヒアリングの依頼を、事務所データの画面の側の値から外す（useAiHearing の forget。下で入れる。0273） */
  const forgetHearingRef = useRef<(id: string, fileRequestIds: readonly string[]) => Promise<ServerHandle[]>>(async () => []);
  const deleteStored = useCallback(
    async (id: string, confirm: string): Promise<string | null> => {
      if (host === null) return null;
      const isOpen = storedRef.current?.id === id;
      // 世帯ファイルにある、受け付け中かもしれない Web のヒアリングの依頼（消した後に受け付けのサーバーからも消すため。0273）
      const peeks = readPeeks(await host.store.peekHearing?.(id).catch(() => []));
      const o = openedRef.current;
      const live = isOpen && o !== null ? webLog(o.wh).filter((e) => e.state !== "cancelled" && e.closedAt === undefined) : [];
      try {
        if (isOpen) autosaver.current?.reset(null);
        await host.store.remove(id, confirm);
        // 世帯に結び付いた依頼を事務所データ（画面の側の値）から外し、受け付けのサーバーからも消す（取り消しと同じ仕組み。つながらなくても止めない）
        const fileIds = [...peeks.map((p) => p.requestId), ...live.map((e) => e.record.requestId)];
        void forgetHearingRef.current(id, fileIds)
          .catch(() => [] as ServerHandle[])
          .then((office) => {
            const servers = [...peeks, ...live.map((e) => ({ serverId: e.record.serverId, pickupToken: e.record.secrets.pickupToken })), ...office];
            if (servers.length > 0 && host.hearingWeb !== undefined) return removeOnServerAll(servers, host.hearingWeb.call);
          })
          .catch(() => undefined);
        savedBodies.current.delete(id);
        history.drop(`stored:${id}`);
        if (isOpen) {
          storedRef.current = null;
          setStoredInfo(null);
          const first = firstSampleId(shownDemos);
          if (first !== undefined) await open(first);
        }
        await refreshStore();
        say("削除しました。アプリのバックアップからも完全に読めなくなるのは30日後です");
        return null;
      } catch (e) {
        if (isOpen && storedRef.current !== null && opened !== null) autosaver.current?.reset(bodyFor(opened, workRef.current, shownRef.current, dispRef.current, storedRef.current.carry));
        return storeMessage(codeOf(e));
      }
    },
    [host, shownDemos, open, refreshStore, say, opened, history],
  );

  /** 作業の状態を新しい世帯（案の一覧）に合わせる: 消えた案を帯から外し、保存していない変更を整える */
  const fitWork = (o: Opened, w: Work): Work => {
    const band = cleanBand(w.band, o.wh.proposals);
    const live = new Set([CURRENT, ...o.wh.proposals.map((p) => p.id)]);
    const inBand = (id: string) => id === CURRENT || band.includes(id);
    const drafts: Record<string, Values> = {};
    for (const [id, v] of Object.entries(w.drafts)) {
      if (!live.has(id) || id === CURRENT) continue;
      const nv = normalizeValues(v, savedValues(o.wh, id), o.wh, o.catalog);
      if (!sameValues(nv, savedValues(o.wh, id), o.catalog)) drafts[id] = nv;
    }
    return { band, base: inBand(w.base) ? w.base : CURRENT, sel: inBand(w.sel) ? w.sel : (band[0] ?? CURRENT), drafts };
  };

  /** 現状（入力）を置き換える: 推定を入れ直し、動かす項目を作り直し、案を新しい現状に当て直して計算し直す */
  const replaceCurrent = useCallback(
    (next: WorkingHousehold, nextWork?: Work) =>
      history.track(() => {
        const o = openedRef.current;
        if (o === null || dual.current === null) return;
        // 推定を入れ直してから、推定の元の印を付ける（事務所の推定の値から作った推定か。0111 の追記 2026-11-03）
        const n = openedFrom(o.demo, withOfficeSources(withRefreshedEstimates(keepDocuments(keepStatements(keepSnapshots(next, o.wh), o.wh), o.wh)), o.wh));
        if (n === null) return;
        reqCache.current.clear();
        rawCache.current.clear();
        const w = fitWork(n, nextWork ?? workRef.current);
        openedRef.current = n;
        workRef.current = w;
        setOpened(n);
        setWork(w);
        const all = requestsFor(n, w, settingsRef.current);
        dual.current.retain(Object.keys(all));
        dual.current.slide(w.sel, all);
      }),
    [requestsFor, history],
  );
  /** 元に戻す・やり直す: 履歴の状態をそのまま入れる（推定は入れ直し済みの世帯なので、そのまま使う） */
  const restore = (s: AppSnap<Work>) => {
    const o = openedRef.current;
    if (o === null) return;
    // 控えは元に戻す・やり直すの対象にしない（作った後は変えない）。今の控えを持ち越す。
    // Web のヒアリングの依頼の記録（鍵・受け取った答えと書類）も持ち越す（サーバーの状態と食い違わないように。0125）
    const sw = keepDocuments(keepWebLog(keepStatements(keepSnapshots(s.wh, o.wh), o.wh), o.wh), o.wh);
    const n = sw === o.wh ? o : sw.request === o.wh.request ? { ...o, wh: sw } : openedFrom(o.demo, sw);
    if (n === null) return;
    reqCache.current.clear();
    rawCache.current.clear();
    openedRef.current = n;
    putDisp({ result: s.settings, balance: s.bs, followOffice: (s.follow ?? []).filter(isOfficeDisplayId) });
    setOpened(n);
    putWorkRaw(fitWork(n, s.work), n, "set");
  };
  /** 入力の画面で世帯（現状）を変えた */
  const edit = useCallback((next: WorkingHousehold) => replaceCurrent(next), [replaceCurrent]);
  /** 今の世帯をすぐ保存する（Web のヒアリングの受け取り・発行の後。保存した世帯でなければ false。0125） */
  const saveNow = useCallback(async (): Promise<boolean> => {
    const n = openedRef.current;
    const sr = storedRef.current;
    if (n === null || sr === null || sr.readOnly || autosaver.current === null) return false;
    try {
      autosaver.current.change(bodyFor(n, workRef.current, shownRef.current, dispRef.current, sr.carry));
      await autosaver.current.flush();
      return true;
    } catch {
      return false;
    }
  }, []);

  /** 控えを足す・外す（元に戻す・やり直すの履歴には積まない。作った後は変えない。保存した世帯なら自動保存で世帯ファイルに書く） */
  const putSnapshots = useCallback((f: (list: Snapshot[]) => Snapshot[]) => {
    const o = openedRef.current;
    if (o === null) return;
    const list = f(o.wh.snapshots ?? []);
    const { snapshots: _old, ...rest } = o.wh;
    void _old;
    const n: Opened = { ...o, wh: list.length > 0 ? { ...rest, snapshots: list } : rest };
    openedRef.current = n;
    setOpened(n);
  }, []);
  /** 明細の取り込みの記録を変える（元に戻す・やり直すの対象にしない。控えと同じ。0034） */
  const putStatements = useCallback((log: StatementLog | undefined) => {
    const o = openedRef.current;
    if (o === null) return;
    const { statements: _old, ...rest } = o.wh;
    void _old;
    const n: Opened = { ...o, wh: log !== undefined ? { ...rest, statements: log } : rest };
    openedRef.current = n;
    setOpened(n);
  }, []);
  /** Web のヒアリングで受け取った書類の印（見た・保存した）と消すことを入れる（元に戻す・やり直すの対象にしない。依頼の記録と同じ。0191） */
  const putWeb = useCallback((f: (wh: WorkingHousehold) => WorkingHousehold) => {
    const o = openedRef.current;
    if (o === null) return;
    const n: Opened = { ...o, wh: f(o.wh) };
    openedRef.current = n;
    setOpened(n);
  }, []);
  /** 書類の読み取りの記録を変える（元に戻す・やり直すの対象にしない。明細の取り込みの記録と同じ。0148） */
  const putDocuments = useCallback((log: WorkingHousehold["documents"]) => {
    const o = openedRef.current;
    if (o === null) return;
    const n: Opened = { ...o, wh: withDocumentLog(o.wh, log) };
    openedRef.current = n;
    setOpened(n);
  }, []);
  /** 書類の読み取りの確認画面の操作: 記録を先に入れ、現状の値は元に戻せる変更として入れる */
  const onDocChange = useCallback(
    (c: DocChange) => {
      putDocuments(c.log);
      if (c.wh !== undefined) edit(withDocumentLog(c.wh, c.log));
    },
    [putDocuments, edit],
  );
  /**
   * 拡張の束の入力欄の値を変える（0114 の4。世帯ファイルの拡張領域 ext["<key>"]。合算BS の会社の入力など。計算の要求の外なので計算し直さない。
   * 元に戻す・やり直すの履歴には積む。保存した世帯なら自動保存で世帯ファイルに書く）
   */
  const putExtValue = useCallback(
    (key: string, next: ExtValue | null) =>
      history.track(() => {
        const o = openedRef.current;
        if (o === null) return;
        const { extValues: old, ...rest } = o.wh;
        const { [key]: _prev, ...others } = old ?? {};
        void _prev;
        const values = next !== null ? { ...others, [key]: next } : others;
        const n: Opened = { ...o, wh: Object.keys(values).length > 0 ? { ...rest, extValues: values } : rest };
        openedRef.current = n;
        setOpened(n);
      }),
    [history],
  );
  /** 控えを作る（その時点の現状・プラン・保存していないプランの変更の写し。0009 の2）。作った控えの ID を返す（作らなかったら null） */
  const takeSnapshotId = useCallback(
    async (draft: SnapshotDraft): Promise<string | null> => {
      const o = openedRef.current;
      if (o === null) return null;
      const s = await makeSnapshot({ wh: o.wh, drafts: workRef.current.drafts, draft, appVersion: APP_VERSION });
      // 指紋を作っている間に別の世帯を開いたときは、残さない
      if (openedRef.current?.selfId !== o.selfId) return null;
      putSnapshots((l) => [...l, s]);
      return s.id;
    },
    [putSnapshots],
  );
  const takeSnapshot = useCallback(
    async (draft: SnapshotDraft): Promise<void> => {
      await takeSnapshotId(draft);
    },
    [takeSnapshotId],
  );
  /**
   * 面談の履歴を入れる（0182。計算の要求の外なので計算し直さない。元に戻す・やり直すの履歴には積む〔メモと同じ〕。保存した世帯なら
   * 自動保存で世帯ファイルの区画 meetings に書く）
   */
  const putMeetings = useCallback(
    (list: Meeting[]) =>
      history.track(() => {
        const o = openedRef.current;
        if (o === null) return;
        const n: Opened = { ...o, wh: withMeetings(o.wh, list) };
        openedRef.current = n;
        setOpened(n);
      }),
    [history],
  );

  /** 案の一覧だけを変えた（名前・印・保存・外す）。現状は同じ */
  const setPlans = useCallback(
    (next: WorkingHousehold, nextWork?: Work) =>
      history.track(() => {
        const o = openedRef.current;
        if (o === null) return;
        const n = { ...o, wh: withOfficeSources(keepDocuments(keepStatements(keepSnapshots(next, o.wh), o.wh), o.wh), o.wh) };
        reqCache.current.clear();
        rawCache.current.clear();
        openedRef.current = n;
        setOpened(n);
        putWork(fitWork(n, nextWork ?? workRef.current), n, "set");
      }),
    [putWork, history],
  );

  // 離れる前に「上書き保存して切り替える（閉じる）」: 保存していない変更で全部のプランを上書きし、待たずに保存する本文にする
  overwriteOnLeave.current = (ids) => {
    const o = openedRef.current;
    const w = workRef.current;
    if (o === null) return;
    const r = overwriteDrafts(o.wh, o.catalog, w.drafts, ids, nowIso());
    setPlans(r.wh, { ...w, drafts: r.drafts });
    const n = openedRef.current;
    const sr = storedRef.current;
    if (n !== null && sr !== null) autosaver.current?.change(bodyFor(n, workRef.current, shownRef.current, dispRef.current, sr.carry));
  };

  /** 対策に最初から出す項目（事務所の既定値。0084）。描くたびに入れ直す */
  const fixedRef = useRef<ReadonlySet<string>>(new Set());
  const setValue = useCallback(
    (key: string, v: ItemValue, mode: "slide" | "release" = "slide") => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null || lockReason(w, () => "A") !== null) return;
      const it = o.catalog.byKey.get(key);
      if (it === undefined) return;
      // 最初から出さない項目を動かしたら、足した項目にする（値が入っていて出していた項目を現状の値に戻しても、動かしている途中で消えないように）
      if (!fixedRef.current.has(key)) setShown((s) => (s.includes(key) ? s : [...s, key]));
      const cur = valuesOf(o.wh, w, w.sel);
      // 対策の固定の項目は、そのプランを反映した世帯の値と比較する（0262）
      const prev = planValueOf(it, cur, o.wh, o.catalog, it.phase === "lever" ? rawReqOf(o, cur) : undefined);
      if (it.same(prev, v) && mode === "slide") return;
      const saved = savedValues(o.wh, w.sel);
      const nv = normalizeValues({ ...cur, [key]: v }, saved, o.wh, o.catalog);
      const drafts = { ...w.drafts };
      if (sameValues(nv, saved, o.catalog)) delete drafts[w.sel];
      else drafts[w.sel] = nv;
      putWork({ ...w, drafts }, o, mode);
    },
    [putWork, rawReqOf],
  );

  const leverItemsOf = (o: Opened) => o.catalog.items.filter((it) => it.phase === "lever");
  /** 対策の固定の項目を動かした（v は値。目盛りのスライダーは目盛りの値、金額は円〔スライダーは5,000円の刻み、数値の欄は1,000円単位。0272〕） */
  const slide = useCallback(
    (key: LeverKey, v: number) => {
      const o = openedRef.current;
      const it = o?.catalog.byKey.get(`lever:${key}`);
      if (o === null || o === undefined || it === undefined || (it.control.kind !== "age" && it.control.kind !== "range")) return;
      // 選んだプランで生活費のつまみが効かない形なら、値を記録しない（押せない形にして理由を出している。0262 の A）
      const w = workRef.current;
      if (key === "livingMonthly" && w.sel !== CURRENT && livingLeverBlock(rawReqOf(o, valuesOf(o.wh, w, w.sel))) !== null) return;
      setValue(it.key, v);
    },
    [setValue, rawReqOf],
  );
  const release = useCallback(() => void dual.current?.release(), []);
  /** 運用の期間の帯の切れ目を動かした: 選んだプランの「積立をやめる年齢」「取り崩しを始める年齢」を動かす（対策に出す。0026） */
  const onBand = useCallback(
    (which: "stop" | "wd", age: number, phase: "slide" | "release") => {
      const key = which === "stop" ? "inv:stop" : "inv:wStart";
      setShown((s) => (s.includes(key) ? s : [...s, key]));
      setValue(key, age, phase);
      if (phase === "release") void dual.current?.release();
    },
    [setValue],
  );
  /** 結果の見方を変える（全部の枠の要求を入れ替えて計算し直す。保存しない） */
  const putRowsView = useCallback(
    (v: RowsView) => {
      viewRef.current = v;
      setRowsView(v);
      putWorkRaw(workRef.current, openedRef.current, "set");
    },
    [putWorkRaw],
  );
  /** 相場が下がった場合を重ねる・やめる（枠を足す・外す） */
  const toggleStress = useCallback(
    (on: boolean) => {
      stressRef.current = on;
      setStressOn(on);
      if (!on) setStressHidden([]);
      putWorkRaw(workRef.current, openedRef.current, "set");
    },
    [putWorkRaw],
  );
  /** 取り崩しの計算・前回の控えの1回（本体の正の計算。同時に頼まれても1つずつ・同じ要求は1回） */
  const computeOne = useMemo(() => (host === null ? async (): Promise<PreviewResult | null> => null : singleCompute(host)), [host]);
  /**
   * 表示の設定をその世帯で変える（元に戻すの履歴に入る）。値の変わった設定は「事務所の既定値に従う」の印を外し、この世帯だけの値にする（0213 の段C）
   */
  const putShown = useCallback(
    (next: (cur: DisplayPair) => DisplayPair) =>
      history.track(() => {
        const before = resolveDisplay(dispRef.current, officeDispRef.current);
        putDisp(withOwnChange(dispRef.current, before, next(before)));
      }),
    [history],
  );
  const putSettings = useCallback((patch: Partial<DisplaySettings>) => putShown((c) => ({ ...c, result: { ...c.result, ...patch } })), [putShown]);
  /** 資産と負債のタブの表示の設定を変える（元に戻すの履歴に入る） */
  const putBsSettings = useCallback((patch: Partial<BalanceSettings>) => putShown((c) => ({ ...c, balance: { ...c.balance, ...patch } })), [putShown]);
  /** 「事務所の既定値に戻す」（印を付け直し、事務所の今の既定値にする。元に戻すの履歴に入る） */
  const resetToOffice = useCallback(
    (ids: readonly string[]) =>
      history.track(() => {
        let d = dispRef.current;
        for (const id of ids) if (isOfficeDisplayId(id)) d = withFollowOffice(d, id, officeDispRef.current);
        putDisp(d);
        // FP顧問料の一文の枠（alt）を足す・外す
        if (ids.includes("result.metrics")) putWork(workRef.current, openedRef.current, "set");
      }),
    [history, putWork],
  );
  /** 表示の設定の画面の「事務所の既定値」「この世帯だけ」の印（事務所の今の既定値の言葉は、事務所の既定値が変わったときだけ作り直す） */
  const officeDisplayTexts = useMemo(() => officeCurrent({ display: officeSettings.display }), [officeDisplayKey]);
  const officeMarks: OfficeMarks = {
    follows: (id) => isOfficeDisplayId(id) && followsOffice(disp, id),
    officeText: (id) => officeDisplayTexts[id]?.text ?? "",
    onReset: resetToOffice,
  };
  // 事務所の既定値を変えて「FP顧問料の一文」を出す・出さないが変わったら（従う世帯だけ）、顧問料の枠を足す・外す
  const feeMetric = settings.metrics.includes("feeLine");
  useEffect(() => {
    if (feeMetricRef.current === feeMetric) return;
    feeMetricRef.current = feeMetric;
    if (openedRef.current !== null) putWorkRaw(workRef.current, openedRef.current, "set");
  }, [feeMetric]);
  const setFee = useCallback(
    (v: boolean | null) => {
      if (openedRef.current === null) return;
      setValue("lever:fee", v, "release");
    },
    [setValue],
  );

  // ---- 案の操作 ----
  const letters = useMemo(() => (opened === null ? new Map<string, { letter: string; name: string }>() : planLetters(opened.wh.proposals)), [opened]);
  const letterOf = (id: string) => letters.get(id)?.letter ?? "?";
  /** 万一のときの画面で見るプランの選択肢（現状と帯のプラン）と、その計算の要求（保存していない変更を含む今の中身） */
  const cgPlans = useMemo(
    () => [CURRENT, ...work.band].map((id) => ({ id, letter: letters.get(id)?.letter ?? (id === CURRENT ? "A" : "?"), name: id === CURRENT ? "現状" : (letters.get(id)?.name ?? "") })),
    [work.band.join(","), letters],
  );
  const cgRequestOf = useCallback(
    (id: string): EngineRequest => {
      if (opened === null) throw new Error("E_NOT_OPEN");
      return id === CURRENT ? opened.wh.request : reqOf(opened, valuesOf(opened.wh, work, id));
    },
    [opened, work, reqOf],
  );

  /** 帯のカードを押した: その案を選ぶ（グラフの実線・1文・対策・表がその案に替わる） */
  const select = useCallback(
    (letter: string) => {
      // プランを変える前に、欄の打ちかけの値を決める（0131）
      if (!settleInput().ok) return;
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      const id = slotOfLetter(planLetters(o.wh.proposals), [CURRENT, ...w.band], letter);
      if (id === undefined || id === w.sel) return;
      const v = valuesOf(o.wh, w, id);
      setShown((s) => [...new Set([...s, ...Object.keys(v).filter((k) => o.catalog.byKey.get(k)?.builtin === false)])]);
      setTableKey(null);
      putWork({ ...w, sel: id }, o, "set");
    },
    [putWork],
  );
  /** 結果のタブの対策で「変えたこと」を開いた回数（プランの一覧の要確認の吹き出しの「対策で確かめる」で増やす。0250） */
  const [leverReview, setLeverReview] = useState(0);
  /**
   * プランの一覧の要確認の吹き出しから: そのプランを選び（帯に無ければ足す）、一覧を閉じて、対策の「変えたこと」を開く（要確認の行が上に並び、
   * 「確認した（このまま）」「この差分を外す」で直せる。0250）
   */
  const showReview = useCallback(
    (id: string) => {
      if (!settleInput().ok) return;
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      if (id !== w.sel) {
        const r = addToBand(w.band, id, [w.sel, w.base]);
        const v = valuesOf(o.wh, w, id);
        setShown((s) => [...new Set([...s, ...Object.keys(v).filter((k) => o.catalog.byKey.get(k)?.builtin === false)])]);
        setTableKey(null);
        putWork({ ...w, band: r.band, sel: id }, o, "set");
        if (r.dropped !== null) say(`帯は${MAX_BAND}つまでのため、${planLabel(planLetters(o.wh.proposals).get(r.dropped)?.letter ?? "")}を帯から外しました（一覧に残っています）`);
      }
      setPanel(null);
      setLeverReview((n) => n + 1);
    },
    [putWork],
  );
  const setBase = useCallback(
    (letter: string) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      const id = slotOfLetter(planLetters(o.wh.proposals), [CURRENT, ...w.band], letter);
      if (id !== undefined) putWork({ ...w, base: id }, o, "set");
    },
    [putWork],
  );
  /** 新しい案を帯に足して選ぶ（帯がいっぱいなら、選んでいない・基準でない案を1つ帯から外す） */
  const placeNew = useCallback(
    (w: Work, wh: WorkingHousehold, id: string, drafts: Record<string, Values>, msg: string) => {
      const r = addToBand(w.band, id, [w.sel, w.base]);
      const ls = planLetters(wh.proposals);
      setPlans(wh, { ...w, band: r.band, sel: id, drafts });
      setTableKey(null);
      say(r.dropped !== null ? `${msg}（帯は${MAX_BAND}つまでのため、${planLabel(ls.get(r.dropped)?.letter ?? "")}を帯から外しました。一覧に残っています）` : msg);
    },
    [setPlans, say],
  );
  // ---- AI接続口（0014・0015）: 状態と世帯の記録は本体から読む。AIからの候補は FP が承認したときだけプランになる ----
  const ai = useAi(host?.ai ?? null, storeStatus?.state === "ready", storedInfo?.id ?? null);
  // AI 接続口から頼まれた Web のヒアリングの発行（0222）: 画面が FP の画面と同じ部品で発行し、開いている世帯か事務所データに置く。
  // 開いていない世帯の依頼は、その世帯を開いたときに世帯ファイルへ移す
  const aiHearing = useAiHearing({
    ai: host?.ai ?? null,
    office: host?.office ?? null,
    web: host?.hearingWeb ?? null,
    jobs: ai.status?.hearingJobs ?? 0,
    ready: storeStatus?.state === "ready",
    opened: () => {
      const o = openedRef.current;
      const sr = storedRef.current;
      return o !== null && sr !== null && sr.sample === undefined ? { id: sr.id, wh: o.wh, readOnly: sr.readOnly } : null;
    },
    openedId,
    edit,
    saveNow,
    look: { name: branding.name ?? "", color: usesStandardColor(branding) || branding.color === undefined ? null : checkBase(branding.color).light },
  });
  forgetHearingRef.current = aiHearing.forget;
  /** 「AI が発行した URL」を開く（上の帯の「確かめる」と、「発行した URL」の表の下・表の行の入口。まだ見ていない URL があれば見た印を付ける） */
  const openHearingPanel = () => {
    setHearingPanel(true);
    if (unseenCount(aiHearing.store) > 0) void aiHearing.seen().catch(() => undefined);
  };
  /** AIからの新しい世帯の候補の確認画面を開く（候補は本体から読む） */
  const openHouseholdCandidates = useCallback(async () => {
    if (host === null) return;
    try {
      setHhCands(await host.ai.householdCandidates());
    } catch (e) {
      say(aiMessage(codeOf(e)));
    }
  }, [host, say]);
  /** 候補の入力（番号らしい所を消した後）が、画面と同じ計算エンジンで計算できるか（できれば null） */
  const checkHouseholdCandidate = useCallback(
    async (c: ReadHousehold): Promise<string | null> => {
      if (host === null) return "アプリにつながっていません";
      const r = await host.compute([{ id: "aiHousehold", rev: 1, request: JSON.stringify({ trace: "none", input: c.input }) }]);
      const out = r.slots["aiHousehold"]?.result;
      if (out === undefined) return "計算の答えがありません";
      return isEngineError(out) ? `計算できませんでした: ${out.error.code}` : null;
    },
    [host],
  );
  /**
   * 候補から世帯を作る（FP が確かめて「世帯として作る」を押したときだけ）: 値の出どころを AI にし、FP の承認の記録を付け、推定したことを
   * FP のメモの1行にして本文を組み立て、本体に作ってもらう。本体が出どころの記録を書き、架空なら一覧の札に印を付ける。作った世帯を開く
   */
  const createFromCandidate = useCallback(
    async (c: ReadHousehold, kind: HouseholdKind): Promise<string | null> => {
      if (host === null) return "アプリにつながっていません";
      if (!(await leaveCurrent("switch"))) return null;
      forgetUnsavedScreen();
      const input = withAiOrigin(c.input, c.candidateId, c.connector, approvalAt());
      const o = openedFrom(null, fromRequest({ trace: "none", input }, { memo: noteMemo(c) }));
      if (o === null) return "ご本人のいない世帯は作れません";
      // 新しく作る世帯の表示の設定は事務所の既定値に従う（0213 の段C）
      const body = bodyFor(o, EMPTY_WORK, [], newHouseholdDisplay(officeDispRef.current), EMPTY_CARRY);
      try {
        if (storedRef.current !== null) void host.store.leave().catch(() => undefined);
        const r = await host.ai.createFromCandidate(c.candidateId, kind, body, summaryOf(o.wh.request));
        await loadStored(r);
        setStoredList(await host.store.list());
        setHhCands(null);
        void ai.refresh();
        say(kind === "fictional" ? `架空の世帯 ${r.customerNo} を作りました（同意の記録が無くても AI と共有できます）。これからは自動で保存します` : `世帯 ${r.customerNo} を作りました。AI と共有するときは、外部AIへの提供の同意を記録してください`);
        return null;
      } catch (e) {
        return aiMessage(codeOf(e));
      }
    },
    [host, leaveCurrent, forgetUnsavedScreen, loadStored, say, ai],
  );
  const discardHouseholdCandidate = useCallback(
    async (id: string): Promise<string | null> => {
      if (host === null) return null;
      try {
        const left = await host.ai.discardHouseholdCandidate(id);
        setHhCands(left.length > 0 ? left : null);
        void ai.refresh();
        say("新しい世帯の候補を捨てました（世帯は作っていません）");
        return null;
      } catch (e) {
        return aiMessage(codeOf(e));
      }
    },
    [host, say, ai],
  );
  /** 架空の世帯をお客さまの世帯にする（一方向）。開いている世帯なら、AIとの共有の見え方も読み直す */
  const makeClient = useCallback(
    async (id: string): Promise<string | null> => {
      if (host === null) return null;
      try {
        await host.store.makeClient(id);
        const sr = storedRef.current;
        if (sr !== null && sr.id === id) {
          delete sr.fictional;
          setStoredInfo((x) => (x !== null && x.id === id ? { id: x.id, customerNo: x.customerNo, readOnly: x.readOnly } : x));
        }
        await refreshStore();
        void ai.refresh();
        say("お客さまの世帯にしました。AI と共有するときは、外部AIへの提供の同意を記録してください");
        return null;
      } catch (e) {
        return storeMessage(codeOf(e));
      }
    },
    [host, say, refreshStore, ai],
  );
  // AI接続口から届いた書類の候補（0151）: 本体はメモリの中に置いているだけ。読み口（番号を落とす決まり）を通して読み取りの記録にし、
  // 世帯ファイルに書けてから本体の承認待ちから外す（書けなければ外さず、次の読み直しでもう一度。同じ候補は2回足さない）
  const docIngesting = useRef(false);
  const setAiView = ai.setView;
  useEffect(() => {
    const list = ai.view?.documentProposals ?? [];
    const sr = storedInfo;
    const o = openedRef.current;
    if (list.length === 0 || host === null || sr === null || sr.readOnly || o === null || docIngesting.current) return;
    const mine = list.filter((p) => p.householdId === sr.id);
    if (mine.length === 0) return;
    docIngesting.current = true;
    const res = ingestAiProposals(o.wh, mine);
    if (res.added.length > 0) putDocuments(res.log);
    if (res.failed.length > 0) setAiDocFailed((f) => ({ count: f.count + res.failed.length, issues: [...new Set([...f.issues, ...res.failed.flatMap((x) => x.issues)])] }));
    void (async () => {
      try {
        if (!(await saveNow())) return;
        let v = null;
        for (const id of res.taken) v = await host.ai.takeDocuments(sr.id, id);
        if (v !== null) setAiView(v);
      } catch {
        // 次の読み直しでもう一度
      } finally {
        docIngesting.current = false;
      }
    })();
  }, [ai.view, host, storedInfo, putDocuments, saveNow, setAiView]);
  // 機能を有効にするコード（0110 の追記）: 提供元が止めたかの確かめは本体の裏で行うので、状態を1分ごとに読み直す。
  // AIからコードの候補が届いた・減ったときもすぐ読み直す（候補の中身は featureStatus に入る）
  const codeCandidates = ai.status?.featureCodeCandidates ?? 0;
  useEffect(() => {
    if (host === null || storeStatus?.state !== "ready") return;
    void host.office.featureStatus().then(putFeatureStatus, () => undefined);
    const t = setInterval(() => void host.office.featureStatus().then(putFeatureStatus, () => undefined), FEATURE_POLL_MS);
    return () => clearInterval(t);
  }, [host, storeStatus?.state, codeCandidates]);
  // カスタム層の説明の文: 起動したとき・事務所の既定値の画面を開いたときと、1分ごとに読み直す（アプリの外でファイルが変わったら承認待ちを知らせる）
  useEffect(() => {
    const custom = host?.custom;
    if (custom === undefined || storeStatus?.state !== "ready") return;
    const load = () => {
      void custom.status().then(setCustomTexts, () => undefined);
      void custom.status("terms").then(setCustomTerms, () => undefined);
      void custom.status("fields").then(setCustomFields, () => undefined);
    };
    load();
    const t = setInterval(load, FEATURE_POLL_MS);
    return () => clearInterval(t);
  }, [host, storeStatus?.state, officeSettingsOpen]);
  // 「○分前から」（開いている人の表示）は描くときの時刻で書くので、出している間は AI の読み直しと同じ間隔で描き直す
  // （AI の状態は中身が変わらなければ置き直さず、画面全体を描き直さないので、それに頼らない）
  const [, setSinceClock] = useState(0);
  const showsSince = (presence !== null && storedInfo !== null) || hhOpen;
  useEffect(() => {
    if (!showsSince) return;
    const t = setInterval(() => setSinceClock((n) => n + 1), AI_POLL_MS);
    return () => clearInterval(t);
  }, [showsSince]);
  const acceptCandidate = useCallback(
    async (c: AiCandidate, name: string) => {
      const o = openedRef.current;
      const w = workRef.current;
      const sr = storedRef.current;
      if (host === null || o === null || sr === null || sr.readOnly) return;
      const values = candidateValues(candidateRows(c, o.wh, o.catalog));
      if (Object.keys(values).length === 0) return;
      const r = acceptAiCandidate(o.wh, o.catalog, c, values, name.trim() || candidatePlanName(o.wh, o.catalog, values), nowIso());
      try {
        // 先に本体へ判断を記録する（承認待ちの候補だけ・1回だけ）。記録できたときだけプランを入れる
        ai.setView(await host.ai.decide(sr.id, c.id, true, r.id));
      } catch (e) {
        say(aiMessage(codeOf(e)));
        return;
      }
      const l = planLetters(r.wh.proposals).get(r.id);
      placeNew(w, r.wh, r.id, w.drafts, `AIからの候補を ${planLabel(l?.letter ?? "")}「${l?.name ?? name}」として保存しました`);
    },
    [host, ai, placeNew, say],
  );
  const rejectCandidate = useCallback(
    async (c: AiCandidate) => {
      const sr = storedRef.current;
      if (host === null || sr === null) return;
      try {
        ai.setView(await host.ai.decide(sr.id, c.id, false, null));
        say("AIからの候補を捨てました（記録に残ります）");
      } catch (e) {
        say(aiMessage(codeOf(e)));
      }
    },
    [host, ai, say],
  );
  /**
   * AIからの、この世帯の表示の設定の案を反映する（0213 の段B の後半）: 確かめ直した値をその設定だけこの世帯に書き（この世帯だけの値。事務所の既定値に
   * 従う印を外す。元に戻すの履歴に入る）、承認待ちから外す。入力項目の選び方は、入力項目を選ぶと同じく世帯の入力項目の選び方を置き換える
   */
  const applyDisplayProposal = useCallback(
    async (candidate: string, id: HouseholdProposableDisplayId, value: unknown) => {
      const o = openedRef.current;
      const sr = storedRef.current;
      if (host === null || o === null || sr === null) throw "E_STORE_NOT_OPEN";
      if (sr.readOnly) throw "E_STORE_READ_ONLY";
      const r = checkDisplayValue(id, value);
      if (!r.ok) throw "E_DISPLAY_PROPOSAL_INVALID";
      if (id === "input.items") edit(setItemChoice(o.wh, readItemChoice(r.value)));
      else
        history.track(() => {
          putDisp(withHouseholdValue({ display: dispRef.current, itemChoice: undefined, office: officeDispRef.current }, id, r.value).display);
          // FP顧問料の一文の枠（alt）を足す・外す
          if (id === "result.metrics") putWork(workRef.current, openedRef.current, "set");
        });
      ai.setView(await host.ai.takeHouseholdDisplayChange(sr.id, candidate, id));
      void ai.refresh();
    },
    [host, ai, edit, history, putWork],
  );
  /** AIからの、この世帯の表示の設定の案を捨てる（設定は変えない） */
  const discardDisplayProposal = useCallback(
    async (candidate: string, id: string) => {
      const sr = storedRef.current;
      if (host === null || sr === null) throw "E_STORE_NOT_OPEN";
      ai.setView(await host.ai.takeHouseholdDisplayChange(sr.id, candidate, id));
      void ai.refresh();
    },
    [host, ai],
  );
  const stopShare = useCallback(
    async (householdId: string) => {
      if (host === null) return;
      try {
        await host.ai.stopShare(householdId);
        say("AIへの共有を取り消しました");
      } catch (e) {
        say(aiMessage(codeOf(e)));
      }
      await ai.refresh();
    },
    [host, ai, say],
  );
  const aiShare = shareState(ai.status, storedInfo !== null ? ai.view : null);
  // 開いている世帯が架空の世帯か（一覧の札が正。一覧にまだ無いときは開いたときの札）
  const listedNow = storedInfo !== null ? storedList.find((h) => h.id === storedInfo.id) : undefined;
  const currentFictional = storedInfo !== null && storedInfo.sample === undefined && (listedNow !== undefined ? listedNow.fictional === true : storedInfo.fictional === true);
  // 表示の設定の案（0215）: 届いた・減ったとき・事務所の既定値の画面を開いたときに読み直す（中身は事務所の既定値の画面に出す）
  const displayCandCount = ai.status?.displayCandidates ?? 0;
  const [displayCands, setDisplayCands] = useState<AiDisplayCandidate[]>([]);
  useEffect(() => {
    if (host === null || storeStatus?.state !== "ready") return;
    void host.ai.displayCandidates().then(setDisplayCands, () => undefined);
  }, [host, storeStatus?.state, displayCandCount, officeSettingsOpen]);
  // Web のヒアリングのひな形の案（0222）: 届いた・減ったとき・事務所の既定値の画面を開いたときに読み直す（中身は事務所の既定値の画面に出す）
  const hearingTemplateCount = ai.status?.hearingTemplateCandidates ?? 0;
  const [hearingTemplateCands, setHearingTemplateCands] = useState<AiHearingTemplateCandidate[]>([]);
  useEffect(() => {
    if (host === null || storeStatus?.state !== "ready" || host.ai.hearingTemplateCandidates === undefined) return;
    void host.ai.hearingTemplateCandidates().then(setHearingTemplateCands, () => undefined);
  }, [host, storeStatus?.state, hearingTemplateCount, officeSettingsOpen]);
  // AIがまとめた要望・不具合の報告（0259。接続口の propose_issue_report。1回に何件か）: 上の帯に数を出し、「送る報告の確認画面を開く」で最初の1回分を出す。
  // 「要望・不具合を送る」の「報告の文を書いて送る」も同じ確認画面を通る（FP が書く。via は付けない）
  const issueReportCount = ai.status?.issueReportCandidates ?? 0;
  const [reportConfirm, setReportConfirm] = useState<{ source: "fp"; code: string } | { source: "ai"; code: string; candidate: AiIssueReportCandidate } | null>(null);
  const openAiIssueReport = () => {
    if (host?.ai.issueReportCandidates === undefined) return;
    void host.ai.issueReportCandidates().then((l) => {
      const c = l[0];
      if (c !== undefined) setReportConfirm({ source: "ai", code: newReceiptCode(), candidate: c });
    }, () => undefined);
  };
  /** 送る（送り方は reportSend.ts の sendReport の1か所。文を写して、受付番号を覚えて、フォームを開く。AI の報告は承認待ちから外す） */
  const sendIssueReport = async (d: ReportDraft, candidateId: string | null) => {
    const res = await sendReport(d, {
      copy: async (t) => {
        if ((await host?.notices.copyReport?.(t).catch(() => false)) === true) return true;
        await navigator.clipboard.writeText(t);
        return true;
      },
      openForm: async (code, via) => {
        if (host === null) throw new Error("E_NO_HOST");
        await host.notices.openForm(code, via);
      },
      remember: (r) => updateLocal((st) => ({ ...st, receipts: addReceipt(st.receipts, r) })),
      today: localDate,
    });
    if (candidateId !== null) await host?.ai.takeIssueReport?.(candidateId).catch(() => undefined);
    return res;
  };
  // 新しい世帯の候補が届いた・減ったとき、AIからの新しい世帯の候補の確認画面を開いていれば読み直す
  const hhCandCount = ai.status?.householdCandidates ?? 0;
  useEffect(() => {
    if (host === null || hhCands === null) return;
    void host.ai.householdCandidates().then((l) => setHhCands(l.length > 0 ? l : null), () => undefined);
  }, [host, hhCandCount]);
  // この世帯をAIに渡していて、画面の現状の入力が保存した（AIに渡っている）入力と違うか（共有中の帯の一言。0184 の追記）。
  // 保存した本文は、保存した・開いたときに覚えている（savedBodies。保存の後は保存の状態が変わるので描き直る）
  const savedForAi = aiShare === "sharing" && storedInfo !== null ? savedBodies.current.get(storedInfo.id) : undefined;
  const savedInputForAi = useMemo(() => savedInputOf(savedForAi), [savedForAi]);
  const aiUnsaved = useMemo(() => unsavedForAi(aiShare === "sharing", savedInputForAi, opened?.wh.request.input), [aiShare, savedInputForAi, opened?.wh.request.input]);
  // まとめて渡す（0248）: 開いている世帯に保存していない入力の変更があるか（世帯の一覧を開いているときだけ数える。渡すのは保存した内容のまま）
  const savedForBulk = hhOpen && storedInfo !== null && storedInfo.sample === undefined ? savedBodies.current.get(storedInfo.id) : undefined;
  const savedInputForBulk = useMemo(() => savedInputOf(savedForBulk), [savedForBulk]);
  const bulkUnsaved = useMemo(() => unsavedForAi(savedForBulk !== undefined, savedInputForBulk, opened?.wh.request.input), [savedForBulk, savedInputForBulk, opened?.wh.request.input]);

  /** ＋ この案を元に作る: 選んでいる案（保存していない変更を含む）を写して新しい案を作り、そのまま選ぶ */
  const duplicate = useCallback(() => {
    const o = openedRef.current;
    const w = workRef.current;
    if (o === null) return;
    const src = w.sel;
    const srcLetter = planLetters(o.wh.proposals).get(src)?.letter ?? "A";
    const head = planLabel(headLetter(suggestName(o.wh.proposals, savedValues(o.wh, src), o.wh, o.catalog, src === CURRENT ? null : src)) ?? "");
    const r = savePlan(o.wh, o.catalog, { name: `${head} ${planLabel(srcLetter)}を元に`, base: src === CURRENT ? null : src, values: valuesOf(o.wh, w, src), now: nowIso() });
    const newLetter = planLetters(r.wh.proposals).get(r.id)?.letter ?? "";
    placeNew(w, r.wh, r.id, w.drafts, `${planLabel(srcLetter)}を写して ${planLabel(newLetter)} を作りました。下の対策で動かしてください`);
  }, [placeNew]);
  /**
   * 収益不動産のタブの「売る年を変えた比較」の行から: 帯の「＋ このプランを元に作る」と同じく見ているプランを写して新しいプランを作り、
   * そのプランに、その物件の売る年だけを変えた差分を入力画面でプランを直したときと同じ記録で足して、そのまま選ぶ（0128。現状は変えない）
   */
  const salePlan = useCallback(
    (object: string, key: string) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      const src = w.sel;
      const req = reqOf(o, valuesOf(o.wh, w, src));
      const v = saleVariantOf(req, object, key);
      if (v === null) return;
      const head = planLabel(headLetter(suggestName(o.wh.proposals, savedValues(o.wh, src), o.wh, o.catalog, src === CURRENT ? null : src)) ?? "");
      const name = salePlanName(head, rentalPropertyName(req, object), v);
      const r = savePlan(o.wh, o.catalog, { name, base: src === CURRENT ? null : src, values: valuesOf(o.wh, w, src), now: nowIso() });
      const wh = recordSaleVariant(r.wh, o.catalog, r.id, object, v);
      const srcLetter = planLetters(o.wh.proposals).get(src)?.letter ?? "A";
      const newLetter = planLetters(wh.proposals).get(r.id)?.letter ?? "";
      placeNew(w, wh, r.id, w.drafts, `${planLabel(srcLetter)}を元に ${planLabel(newLetter)}「${name.slice(head.length + 1)}」を作りました（現状の入力は変えていません）`);
    },
    [placeNew, reqOf],
  );
  /** 入力の画面の編集の対象を選ぶ（0036 の8）: プランを選ぶと、結果のタブでもそのプランを選ぶ（帯に無ければ足す）。現状を選ぶと現状 */
  const selectInputPlan = useCallback(
    (id: string | null) => {
      if (!settleInput().ok) return;
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      if (id === null) {
        setInputPlanOn(false);
        if (w.sel !== CURRENT) putWork({ ...w, sel: CURRENT }, o, "set");
        return;
      }
      const r = addToBand(w.band, id, [w.sel, w.base]);
      setInputPlanOn(true);
      putWork({ ...w, band: r.band, sel: id }, o, "set");
      if (r.dropped !== null) say(`帯は${MAX_BAND}つまでのため、${planLabel(planLetters(o.wh.proposals).get(r.dropped)?.letter ?? "")}を帯から外しました（一覧に残っています）`);
    },
    [putWork, say],
  );
  /** 入力の画面の「＋ 現状から新しいプラン」「このプランを土台に」「このプランを複製」: 作って、そのまま入力で直す */
  const newInputPlan = useCallback(
    (base: string | null, copyOf?: string) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      const ls = planLetters(o.wh.proposals);
      const head = suggestName(o.wh.proposals, {}, o.wh, o.catalog);
      const src = copyOf !== undefined ? findPlan(o.wh.proposals, copyOf) : undefined;
      const name = src !== undefined ? `${head} ${planLabel(ls.get(src.id)?.letter ?? "")}の複製` : base !== null ? `${head} ${planLabel(ls.get(base)?.letter ?? "")}を土台に` : head;
      const r = src !== undefined ? copyPlan(o.wh, src, name, nowIso()) : savePlan(o.wh, o.catalog, { name, base, values: {}, now: nowIso() });
      setInputPlanOn(true);
      const letter = planLetters(r.wh.proposals).get(r.id)?.letter ?? "";
      placeNew(w, r.wh, r.id, w.drafts, `${planLabel(letter)}を作りました。入力項目を開いて直すと、${planLabel(letter)}の差分になります`);
    },
    [placeNew],
  );
  /** 案として保存: 選んでいる案の今の中身を新しい案にする（元の案は保存した内容のまま残す） */
  const saveNew = useCallback(
    (name: string) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null || w.sel === CURRENT) return;
      const r = savePlan(o.wh, o.catalog, { name, base: w.sel, values: valuesOf(o.wh, w, w.sel), now: nowIso() });
      const drafts = { ...w.drafts };
      delete drafts[w.sel];
      const l = planLetters(r.wh.proposals).get(r.id);
      placeNew(w, r.wh, r.id, drafts, `${planLabel(l?.letter ?? "")}「${l?.name ?? name}」として保存しました`);
    },
    [placeNew],
  );
  const overwrite = useCallback(() => {
    const o = openedRef.current;
    const w = workRef.current;
    if (o === null || w.sel === CURRENT) return;
    const drafts = { ...w.drafts };
    delete drafts[w.sel];
    setPlans(overwritePlan(o.wh, o.catalog, w.sel, valuesOf(o.wh, w, w.sel), nowIso()), { ...w, drafts });
    say(`${planLabel(planLetters(o.wh.proposals).get(w.sel)?.letter ?? "")}を上書きしました`);
  }, [setPlans, say]);
  const resetDraft = useCallback(() => {
    const o = openedRef.current;
    const w = workRef.current;
    if (o === null) return;
    const drafts = { ...w.drafts };
    delete drafts[w.sel];
    putWork({ ...w, drafts }, o, "release");
  }, [putWork]);
  /** 帯から外す前の確かめ（外すプランに保存していない変更があるとき。BandDropDialog。0096 の追記） */
  const [bandDrop, setBandDrop] = useState<UnsavedRemoval | null>(null);
  /** 一覧で帯から外す（overwrite: 保存していない変更で上書きしてから外す。そうでなければ、その変更は捨てる） */
  const hidePlan = useCallback(
    (id: string, overwriteFirst: boolean) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      const label = planLabel(planLetters(o.wh.proposals).get(id)?.letter ?? "");
      const dropped = modifiedSet(o.wh, o.catalog, w).has(id);
      if (overwriteFirst) {
        setPlans(overwritePlan(o.wh, o.catalog, id, valuesOf(o.wh, w, id), nowIso()), hideFromBand(w, id));
        say(`${label}を上書きして、帯から外しました（一覧に残っています）`);
        return;
      }
      putWork(hideFromBand(w, id), o, "set");
      if (dropped) say(`${label}の保存していない変更を捨てて、帯から外しました（一覧に残っています）`, true);
    },
    [putWork, setPlans, say],
  );
  /** 案の一覧で、帯に出す・外す（保存していない変更があるプランを外すときは、先に確かめる） */
  const toggleBand = useCallback(
    (id: string, on: boolean) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      if (on) {
        if (w.band.length >= MAX_BAND) return;
        putWork({ ...w, band: [...w.band, id] }, o, "set");
        return;
      }
      const ask = unsavedRemoval(o.wh, w, modifiedSet(o.wh, o.catalog, w), id, "hide");
      if (ask !== null) setBandDrop(ask);
      else hidePlan(id, false);
    },
    [putWork, hidePlan],
  );
  /** 帯のカードの × でプランを外す（知らせの「元に戻す」か ⌘Z で戻す。表示していたら基準のプランに戻す）。overwrite は上書きしてから外す */
  const dropPlan = useCallback(
    (id: string, overwriteFirst: boolean) => {
      const o = openedRef.current;
      const w0 = workRef.current;
      if (o === null) return;
      const dropped = modifiedSet(o.wh, o.catalog, w0).has(id);
      const drafts = { ...w0.drafts };
      if (overwriteFirst) delete drafts[id];
      const w = { ...w0, drafts };
      const wh = overwriteFirst ? overwritePlan(o.wh, o.catalog, id, valuesOf(o.wh, w0, id), nowIso()) : o.wh;
      const r = removeFromBand(wh, w, id);
      if (r === null) return;
      if (r.sel !== w.sel) {
        const v = valuesOf(wh, w, r.sel);
        setShown((s) => [...new Set([...s, ...Object.keys(v).filter((k) => o.catalog.byKey.get(k)?.builtin === false)])]);
        setTableKey(null);
      }
      setPlans(r.wh, { ...w, band: r.band, sel: r.sel });
      say(overwriteFirst ? `上書きしてから${r.message}` : dropped ? `${r.message}（保存していない変更も捨てました）` : r.message, true);
    },
    [setPlans, say],
  );
  /** 帯のカードの × （保存していない変更があるプランは、先に確かめる） */
  const removePlan = useCallback(
    (letter: string) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      const id = slotOfLetter(planLetters(o.wh.proposals), [CURRENT, ...w.band], letter);
      if (id === undefined || removeFromBand(o.wh, w, id) === null) return;
      const ask = unsavedRemoval(o.wh, w, modifiedSet(o.wh, o.catalog, w), id, "delete");
      if (ask !== null) setBandDrop(ask);
      else dropPlan(id, false);
    },
    [dropPlan],
  );
  const chooseBandDrop = (c: BandDropChoice) => {
    const r = bandDrop;
    setBandDrop(null);
    if (r === null || c === "cancel") return;
    if (r.mode === "hide") hidePlan(r.id, c === "overwrite");
    else dropPlan(r.id, c === "overwrite");
  };
  const reflect = useCallback(
    (planId: string) => {
      const o = openedRef.current;
      const w = workRef.current;
      if (o === null) return;
      const draft = w.drafts[planId];
      const useDraft = draft !== undefined && !sameValues(draft, savedValues(o.wh, planId), o.catalog);
      const next = useDraft ? { ...o.wh, request: applyValues(o.wh, draft, o.catalog) } : reflectPlan(o.wh, o.catalog, planId, nowIso());
      const drafts = { ...w.drafts };
      delete drafts[planId];
      replaceCurrent(next, { ...w, drafts });
      void dual.current?.release();
    },
    [replaceCurrent],
  );

  // ---- 提示用の値 ----
  const slots = useMemo(() => [CURRENT, ...work.band], [work.band]);
  const views = new Map(slots.map((id) => [id, dual.current?.view(id) ?? null]));
  const resultOf = (id: string): PreviewResult | null => (views.get(id) ?? dual.current?.view(id) ?? null)?.result ?? null;
  const selRes = resultOf(work.sel);
  const baseRes = resultOf(work.base);
  const selView = views.get(work.sel) ?? null;
  const altRes = dual.current?.view("alt").result ?? null;
  const selValues = opened === null ? {} : valuesOf(opened.wh, work, work.sel);
  const selReq = useMemo(() => (opened === null ? null : reqOf(opened, valuesOf(opened.wh, work, work.sel))), [opened, work, reqOf, rowsView]);
  const baseReq = useMemo(() => (opened === null ? null : reqOf(opened, valuesOf(opened.wh, work, work.base))), [opened, work, reqOf, rowsView]);
  const feeState = opened !== null && hasAdvisoryFee(opened.wh.request) ? feeOf(opened, selValues) : false;
  const feeOn = feeState !== false;
  const names = { selected: planLabel(letterOf(work.sel)), base: planLabel(letterOf(work.base)), same: work.sel === work.base };
  const feeShown = opened !== null && shows(settings, "feeLine") && hasAdvisoryFee(opened.wh.request) && work.sel !== CURRENT;
  const provisional = selView?.source !== "canonical" || selView.stale;
  // 今の入力で計算できなかった（エラーの）プランは、前の計算の残りの結果で「足りる」「準備できています」を出さない（0169）
  const failedSlots = new Set(slots.filter((id) => views.get(id)?.error != null));
  const failed = failedSlots.has(work.sel) || failedSlots.has(work.base);
  const model = useMemo(() => {
    if (opened === null || selReq === null || selRes === null || baseRes === null) return null;
    const fee = feeShown ? { on: feeOn, alt: altRes } : undefined;
    const m = toPresentation({ base: opened.wh.request, proposal: selReq, current: baseRes, proposed: selRes, targetAge: settings.atAge, selectedYear, provisional, names, failed, ...(baseReq !== null ? { baseProposal: baseReq } : {}), ...(fee !== undefined ? { fee } : {}), ...(rowNames !== undefined ? { rowNames } : {}), wording });
    if (failed) return m;
    const extra = verdictMetrics(settings, { name: names.selected, m: metricsOf(opened.wh.request, selRes.table, settings.atAge) }, names.same ? null : { name: names.base, m: metricsOf(opened.wh.request, baseRes.table, settings.atAge) });
    return extra.length > 0 ? { ...m, result: { ...m.result, sub: [...m.result.sub, ...extra] } } : m;
  }, [opened, work, rawReqOf, selReq, baseReq, selRes, baseRes, altRes, feeOn, feeShown, selectedYear, provisional, failed, settings, names.selected, names.base, names.same, rowNames, wording]);
  /** 区画「夢と予定」（見方を当てる前の選んでいるプランから並べ、今の見方の答えで一行の結論を出す） */
  const bigMoney = useMemo(
    () => (opened === null || selReq === null || selRes === null ? null : bigMoneyOf(selReq, selRes.table, { raw: rawReqOf(opened, valuesOf(opened.wh, work, work.sel)), current: opened.wh.request, view: rowsView }, failed, wording)),
    [opened, work, rawReqOf, selReq, selRes, rowsView, failed, wording],
  );
  const explain = useMemo(
    () => (explainStep === null || opened === null || selReq === null || selRes === null ? null : explainModel(selReq, selRes, settings.atAge)),
    [explainStep !== null, opened, selReq, selRes, settings.atAge],
  );
  const modified = useMemo(() => (opened === null ? new Set<string>() : modifiedSet(opened.wh, opened.catalog, work)), [opened, work]);
  // 全部のプランを色分けで重ねる表示の色の番号: プランの内部 ID ごとに決めて持ち続ける（基準・帯の並びを変えても同じ色。band.ts の assignColors）
  const colors = useMemo(() => {
    const m = assignColors(colorMap.current, work.band, (id) => letters.get(id)?.letter, PLAN_COLORS);
    colorMap.current = m;
    return m;
  }, [work.band, letters]);
  const band = opened === null ? null : bandModel({ req: opened.wh.request, slots, letters, results: new Map(slots.map((id) => [id, resultOf(id)])), modified, base: work.base, selected: work.sel, settings, colors, failed: failedSlots });
  // 全部のプランを色分けで重ねる表示: 帯の全部のプランの線（プランの名前と色の番号と数字だけ）をグラフの値に足す
  const slotResults = slots.map((id) => resultOf(id));
  // 計算の知らせ（0064）: 帯の全部のプランの結果の知らせを、FP 向けの行にまとめる（結果のタブ）。現状の分は確かめの一覧にも出す
  const calcNotices = useMemo(
    () => (opened === null ? [] : noticeRows(opened.wh, slots.map((id, i) => ({ label: planLabel(letterOf(id)), result: slotResults[i] ?? null, ...(id === work.sel && selReq !== null ? { request: selReq } : {}) })), officeTexts)),
    [opened, selReq, work.sel, officeTexts, ...slots, ...slotResults],
  );
  // 気づき（0074）の相続税の目安: 結果のタブを見ている間だけ、選んでいるプランの要求で計算する
  const insightInheritance = useInheritanceFor(selReq, tab === "main", computeOne);
  const currentNotices = useMemo(() => (opened === null ? [] : noticeRows(opened.wh, [{ label: planLabel(letterOf(CURRENT)), result: resultOf(CURRENT) }], officeTexts)), [opened, officeTexts, resultOf(CURRENT)]);
  const openCard = (card: string) => {
    setTab("input");
    setCardOpen((c) => ({ id: card, n: (c?.n ?? 0) + 1 }));
  };
  // 資産と負債のタブ（家計のバランスシート。0027）: 帯の全部のプランの、今の年から表の最後の年までのバランスシート
  const bsPlans = useMemo(() => {
    if (tab !== "balance" || opened === null) return null;
    const out: BsPlanModel[] = [];
    slots.forEach((id, i) => {
      const r = slotResults[i];
      if (r == null) return;
      const req = id === work.sel ? selReq : id === work.base ? baseReq : reqOf(opened, valuesOf(opened.wh, work, id));
      if (req === null) return;
      const letter = letters.get(id)?.letter ?? "?";
      out.push(bsPlan({ key: letter, letter, name: planLabel(letter), title: id === CURRENT ? "現状" : (letters.get(id)?.name ?? ""), base: id === work.base, req, table: r.table }));
    });
    return out;
  }, [tab, opened, slots, work, letters, selReq, baseReq, reqOf, ...slotResults]);
  // 前回と比較: 控え（新しい順）。選んだ控えだけを、控えの現状の入力で計算する（結果は控えを選び直すまで持つ）
  const bsSnaps = useMemo(() => [...(opened?.wh.snapshots ?? [])].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)), [opened?.wh.snapshots]);
  const bsPrevChoices = bsSnaps.map((x, i) => ({ key: `p${i + 1}`, label: `${proseDateWritten(x.createdAt)}の控え（${TRIGGER_TEXT[x.trigger]}）` }));
  const [bsPrevRun, setBsPrevRun] = useState<{ key: string; id: string; result: PreviewResult | null | "loading" } | null>(null);
  const onBsPrev = useCallback(
    (key: string) => {
      const s = bsSnaps[Number(key.slice(1)) - 1];
      if (s === undefined) return;
      setBsPrevRun({ key, id: s.id, result: "loading" });
      void computeOne(withoutRemovedAssumptions(s.inputs.request)).then(
        (r) => setBsPrevRun((cur) => (cur !== null && cur.key === key && cur.id === s.id ? { ...cur, result: r } : cur)),
        () => setBsPrevRun((cur) => (cur !== null && cur.key === key && cur.id === s.id ? { ...cur, result: null } : cur)),
      );
    },
    [bsSnaps, computeOne],
  );
  const bsPrevModel = useMemo((): { status: "idle" | "loading" | "ready"; model: BsPrevModel | null } => {
    if (bsPrevRun === null || opened === null || bsPlans === null) return { status: "idle", model: null };
    const i = Number(bsPrevRun.key.slice(1)) - 1;
    const s = bsSnaps[i];
    const actual = bsPlans.find((p) => p.key === (letters.get(CURRENT)?.letter ?? "A"))?.years[0];
    if (s === undefined || s.id !== bsPrevRun.id || actual === undefined) return { status: "idle", model: null };
    if (bsPrevRun.result === "loading") return { status: "loading", model: null };
    const r = bsPrevRun.result;
    const snapshot = r === null ? { error: "この控えの内容は、今の計算エンジン・制度データでは計算できませんでした（控えの時点が古いなど）。" } : { req: withoutRemovedAssumptions(s.inputs.request), table: r.table };
    return { status: "ready", model: bsPrev({ key: bsPrevRun.key, label: bsPrevChoices[i]?.label ?? "控え", createdAt: s.createdAt, baseMonth: opened.wh.request.input.baseMonth, actual, snapshot }) };
  }, [bsPrevRun, opened, bsPlans, bsSnaps, letters]);
  // 拡張の束（0114）: 同梱の公式の拡張のうち、今使えるもの（合算BS は、コードで有効〔0110〕かつ事務所の設定の印かつ役員として働く人のいる世帯のときだけ。
  // 印は、コードが無い・切れたときも残すが、出さない）。家計の側は現状のプランの今の年（入力した値から出した事実）
  const household = opened?.wh.request.input.household ?? null;
  // 見本の世帯でも同じ条件（コードの無いときは見本でも出さない。見本の世帯でだけコードなしで見せる扱いは 0247 の7 で外した）
  const activeExts = useMemo(() => activeExtensions(OFFICIAL_EXTENSIONS, { features: featureStatus, office: officeSettings.features, household }), [featureStatus, officeSettings.features, household]);
  // コードの期限が切れた・止めた: 束の値の入っている世帯では、見られなくなった旨と入れ直せば戻ることを知らせる（データは消さない。0110 の3）
  const extHidden = (() => {
    if (household === null || opened === null) return null;
    for (const x of OFFICIAL_EXTENSIONS) {
      const f = featureOf(x);
      const expired = f === null ? null : expiredFor(featureStatus, f);
      if (f !== null && expired !== null && officeSettings.features[f] && fitsHousehold(x, household) && hasValues(x, opened.wh.extValues)) return combinedHiddenText(expired);
    }
    return null;
  })();
  const extViews = useMemo(() => {
    if (activeExts.length === 0 || opened === null || bsPlans === null) return [];
    const home = bsPlans.find((p) => p.key === (letters.get(CURRENT)?.letter ?? "A"))?.years[0];
    return extensionViews(activeExts, opened.wh.extValues, home);
  }, [activeExts, opened?.wh.extValues, bsPlans, letters]);
  const extChapters = useMemo(() => extensionChapters(activeExts), [activeExts]);
  const onCustomField = useCallback(
    (view: string, id: string, value: string): boolean => {
      const o = openedRef.current;
      if (o === null) return false;
      const next = extensionFieldEdit(activeExts, o.wh.extValues, view, id, value);
      if (next === undefined) return false;
      putExtValue(next.key, next.value);
      return true;
    },
    [activeExts, putExtValue],
  );
  // 資産運用（資産の推移のとき。0026）: 口座の内訳・運用の期間の帯・相場が下がった場合の線
  const stressRes = STRESS_KEYS.map((k) => (stressOn ? resultOf(`stress:${k}`) : null));
  const investModel = useMemo(() => {
    if (model === null || selReq === null || selRes === null || chartMode !== "assets") return null;
    const stress = stressOn ? (Object.fromEntries(STRESS_KEYS.map((k, i) => [k, stressRes[i] ?? null])) as Record<StressKey, PreviewResult | null>) : null;
    return investChart({ sel: { req: selReq, res: selRes }, years: model.chart.years, ages: model.chart.ages, stress, view: { breakdown: settings.invBreakdown, band: bandShown(settings.invPeriods, selReq), stressHidden }, wording });
  }, [model, selReq, selRes, chartMode, stressOn, settings.invBreakdown, settings.invPeriods, stressHidden, wording, ...stressRes]);
  const chartModel = useMemo(() => {
    if (model === null || opened === null) return model;
    const m = investModel === null ? model : { ...model, invest: investModel };
    if (settings.layout !== "all") return m;
    return { ...m, plans: planLinesModel({ req: opened.wh.request, slots, letters, results: new Map(slots.map((id, i) => [id, slotResults[i] ?? null])), base: work.base, selected: work.sel, colors }) };
  }, [model, investModel, opened, settings.layout, slots, letters, work.base, work.sel, colors, ...slotResults]);
  // 全部のプランを色分けで重ねる表示か（グラフと同じ決まり）。この表示では、グラフの上の資産運用の切り替え（口座の内訳・運用の期間・相場が下がった場合）と
  // 資産の内訳（ドーナツ）を出さない。グラフもこの表示では口座の内訳・運用の期間の帯・相場が下がった場合の線を描かない（表示の設定の値はそのまま覚えておく）
  const multiView = chartModel !== null && multiOn(settings.layout, explain, chartModel);

  // ---- 運用のばらつき（モンテカルロ。0287） ----
  // 「モンテカルロ」のボタンで開き、選んだプランの要求で1,000通りを Web Worker で計算する（同じ要求なら覚えた結果）。
  // 見る年齢（既定は表示の設定の「○歳時点」）と残したい額は、アプリを開いている間だけ世帯ごとに覚える（保存しない）
  const [mc, setMc] = useState<McViewModel | null>(null);
  const mcHandle = useRef<McHandle | null>(null);
  const mcPaths = useRef<McPath[]>([]);
  const mcFlush = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mcPrefs = useRef(new Map<string, { age: number; threshold: number }>());
  const mcPrefKey = storedInfo?.id ?? "(この世帯)";
  const [mcPick, setMcPick] = useState<{ age: number; threshold: number }>({ age: settings.atAge, threshold: 0 });
  const mcAvailable = selReq !== null && selRes !== null && model !== null && showsMode(officeSettings, "monteCarlo") && (selReq.input.household.accounts ?? []).some((a) => ["taxable", "nisa", "childNisa", "juniorNisa", "legacyNisa", "ideco", "corporateDc", "esop", "pooled"].includes(a.kind));
  const closeMonteCarlo = useCallback(() => {
    mcHandle.current?.cancel();
    mcHandle.current = null;
    if (mcFlush.current !== null) clearTimeout(mcFlush.current);
    mcFlush.current = null;
    setMc(null);
  }, []);
  useEffect(() => () => mcHandle.current?.cancel(), []);
  const putMcPick = (p: { age: number; threshold: number }) => {
    mcPrefs.current.set(mcPrefKey, p);
    setMcPick(p);
  };
  const openMonteCarlo = () => {
    if (selReq === null || selRes === null || model === null) return;
    const years = model.chart.years;
    const fin = new Map<number, number>();
    for (const c of selRes.table) if (c.row === "cf.balance.financial") fin.set(c.year, (fin.get(c.year) ?? 0) + c.amount);
    const requestJson = JSON.stringify(forEngine(selReq));
    const options = mcOptions(selReq);
    const env = defaultEnv(webRef.current.web);
    const at = (engineYears: readonly number[], r: McRawPath): McPath => {
      const idx = new Map(engineYears.map((y, i) => [y, i]));
      const shortYears = new Set(r.short.map((i) => engineYears[i]));
      return { fin: years.map((y) => r.fin[idx.get(y) ?? -1] ?? 0), short: years.flatMap((y, t) => (shortYears.has(y) ? [t] : [])) };
    };
    const hit = cachedResult(mcKey(requestJson, options));
    const base: McViewModel = {
      planName: names.selected,
      years,
      ages: model.chart.ages,
      det: years.map((y) => fin.get(y) ?? 0),
      detLasts: lastsAge(selReq, selRes.table, years),
      total: MC_PATHS,
      paths: hit === null ? [] : hit.paths.map((r) => at(hit.years, r)),
      status: hit === null ? "running" : "done",
      replay: hit !== null,
      ms: hit?.ms ?? null,
      workers: env.workers,
      error: null,
      directNote: hasDirectAccounts(selReq),
    };
    setMcPick(mcPrefs.current.get(mcPrefKey) ?? { age: settings.atAge, threshold: 0 });
    setMc(base);
    if (hit !== null) return;
    mcPaths.current = [];
    const flush = () => {
      mcFlush.current = null;
      const paths = [...mcPaths.current];
      setMc((m) => (m === null ? m : { ...m, paths }));
    };
    mcHandle.current = runMonteCarlo(requestJson, webRef.current.packs ?? "[]", options, {
      onPaths: (ys, raw) => {
        for (const r of raw) mcPaths.current.push(at(ys, r));
        if (mcFlush.current === null) mcFlush.current = setTimeout(flush, 70);
      },
      onDone: (r) => {
        if (mcFlush.current !== null) clearTimeout(mcFlush.current);
        mcFlush.current = null;
        // 計算の終わった順で描いた線はそのまま、数え直しは通りの番号の順（どちらも同じ1,000通り）
        const paths = [...mcPaths.current];
        setMc((m) => (m === null ? m : { ...m, paths, status: "done", ms: r.ms }));
        mcHandle.current = null;
      },
      onError: (code) => {
        setMc((m) => (m === null ? m : { ...m, status: "error", error: code }));
        mcHandle.current = null;
      },
    }, env);
  };
  /** 結論の1文: 資産の推移のときは「金融資産は○歳まで持ちます」（0026） */
  const verdictView = useMemo(() => {
    if (model === null) return null;
    if (chartMode !== "assets" || opened === null || selReq === null || selRes === null || baseRes === null || baseReq === null) return model.result;
    const v = investVerdict(names, { req: selReq, table: selRes.table }, names.same ? null : { req: baseReq, table: baseRes.table }, model.chart.years, wording);
    const extra = verdictMetrics(settings, { name: names.selected, m: metricsOf(opened.wh.request, selRes.table, settings.atAge) }, names.same ? null : { name: names.base, m: metricsOf(opened.wh.request, baseRes.table, settings.atAge) });
    return { ...v, sub: [...v.sub, ...extra] };
  }, [model, chartMode, opened, selReq, selRes, baseReq, baseRes, settings, names.selected, names.base, names.same, wording]);
  // 資産の内訳（ドーナツ）: 基準のプランと選んだプランを同じ年で（グラフで固定した年。固定していなければ取り崩しを始める年）。
  // グラフの上の「口座の内訳を表示」にチェックが入っているときだけ出す（既定は出さない）
  const donutOn = donutShown(settings.invBreakdown, investModel !== null && investModel.breakdown !== null, multiView);
  // お金の3つの分け方（説明用。0032）: 選んでいるプランの、今の時点。資産と負債のタブの区画で使う
  const m3Model = useMemo(() => {
    if (tab !== "balance" || selReq === null || selRes === null) return null;
    try {
      return moneyThreeModel({ req: selReq, table: selRes.table, settings: bsSettings.moneyThree });
    } catch {
      return null;
    }
  }, [tab, selReq, selRes, bsSettings.moneyThree]);
  const [m3Flash, setM3Flash] = useState(initial.bsM3 === true ? 1 : 0);
  useEffect(() => {
    if (tab !== "balance" && m3Flash !== 0) setM3Flash(0);
  }, [tab]);
  const donut = useMemo(() => {
    if (!donutOn || model === null || selReq === null || selRes === null || baseReq === null || baseRes === null || chartMode !== "assets") return null;
    const fixed = selectedYear !== null && model.chart.years.includes(selectedYear) && model.selectedYear === selectedYear ? selectedYear : null;
    const year = fixed ?? donutYear(selReq, model.chart.years);
    const age = model.chart.ages[model.chart.years.indexOf(year)] ?? null;
    const panes = donutPanes({ base: { name: names.base, req: baseReq, table: baseRes.table }, sel: { name: names.selected, req: selReq, table: selRes.table }, same: names.same, year, age, who: model.who, by: donutBy });
    return <DonutCard panes={panes} by={donutBy} onBy={setDonutBy} note={wording.note(fixed !== null ? "result:invest/donutPinned" : "result:invest/donutHint")} />;
  }, [donutOn, model, selReq, selRes, baseReq, baseRes, chartMode, selectedYear, names.base, names.selected, names.same, donutBy, wording]);
  // 収益不動産のタブ（0082）: 物件のある世帯だけ。見ているプランの結果の分析の数字と、見ている物件の売る年を変えた比較（写しの要求）
  const hasRental = opened !== null && hasRentalProperty(opened.wh.request);
  const shownTabs = useMemo(() => tabsFor(opened === null ? null : opened.wh.request), [opened]);
  useEffect(() => {
    if (tab === "rental" && opened !== null && !hasRental) setTab("main");
  }, [tab, opened, hasRental]);
  const [rentalUi, setRentalUi] = useState<RentalUi>({ view: initial.rental ?? null, year: initial.rentalYear ?? null });
  const rentalAnalysis = tab === "rental" ? analysisOf(selRes) : null;
  const rentalObject = rentalAnalysis === null ? null : ((v) => (v === "total" ? null : v))(resolveRentalView(rentalAnalysis, rentalUi.view));
  const rentalSale = useRentalSale(selReq, selRes, rentalObject, tab === "rental", computeOne);
  const rentalModel = useMemo(
    () => (tab !== "rental" || selReq === null || selRes === null ? null : rentalTabModel({ req: selReq, result: selRes, ui: rentalUi, sale: rentalSale, provisional })),
    [tab, selReq, selRes, rentalUi, rentalSale, provisional],
  );
  const multiHidden = { hidden: hiddenLines, onToggle: (k: string) => setHiddenLines((h) => (h.includes(k) ? h.filter((x) => x !== k) : [...h, k])) };

  // 表: 見る案（既定は選んだ案）と、基準との差
  const tKey = tableKey !== null && slots.includes(tableKey) ? tableKey : work.sel;
  const tRes = resultOf(tKey);
  const tReq = opened === null ? null : tKey === work.sel ? selReq : reqOf(opened, valuesOf(opened.wh, work, tKey));
  // 扶養の境目の参考の行（扶養していると入れた世帯の外の親・祖父母がいるときだけ、その人の年金を写しの要求で求める。0075）
  const depReq = useMemo(() => (tab === "main" && tReq !== null ? dependentRefRequest(tReq) : null), [tab, tReq]);
  const depRes = useRefResult(depReq, computeOne);
  const table = useMemo(() => {
    if (opened === null || model === null || tRes === null || tReq === null) return null;
    const years = displayYears(opened.wh.request);
    let t = tKey === work.sel ? model.table : cashflowTable(tReq, tRes.table, years, "生涯キャッシュフロー表", eventsOf(tReq, tRes.table, years, tRes.summary), rowNames);
    if (showDiff && tKey !== work.base && baseRes !== null) t = withDiff(tReq, t, tRes.table, baseRes.table, `差（${letterOf(tKey)}−${letterOf(work.base)}）`);
    if (depReq !== null && depRes !== null) t = { ...t, rows: [...t.rows, ...dependentRefRows(tReq, depRes.table, t.years)] };
    return t;
  }, [opened, model, tRes, tReq, tKey, work.sel, work.base, showDiff, baseRes, letters, depReq, depRes, rowNames]);

  const showEvidence = useCallback(
    async (rowKey: string, year: number) => {
      if (host === null || tReq === null) return;
      const req = { ...tReq, trace: "full" as const };
      setMemoOpen(false);
      setEvidence({ status: "loading", title: `${year}年` });
      try {
        const full = await host.evidence(JSON.stringify(forEngine(req)));
        if (isEngineError(full)) {
          recordError({ kind: "calc", action: "数字の根拠", message: full.error.code });
          return setEvidence({ status: "error", title: `${year}年`, code: full.error.code });
        }
        const view = buildEvidence(full, req, rowKey, year, rowNames);
        setEvidence(view === null ? { status: "error", title: `${year}年`, code: "E_NO_EVIDENCE" } : { status: "ready", view });
      } catch (e) {
        setEvidence({ status: "error", title: `${year}年`, code: typeof e === "string" ? e : "E_HOST" });
      }
    },
    [host, tReq, rowNames],
  );

  // 画面の確かめ用（URL の #evidence=…・#selfcheck・#scroll=table）。開発用のサーバーのときだけ
  const once = useRef(false);
  useEffect(() => {
    if (model === null || once.current) return;
    once.current = true;
    if (initial.evidence !== undefined) void showEvidence(initial.evidence.row, initial.evidence.year);
    if (initial.scroll === "table")
      setTimeout(() => {
        document.querySelector("[data-cf-card]")?.scrollIntoView({ block: "start" });
        setScrollNonce((n) => n + 1);
      }, 300);
    if (import.meta.env.DEV && initial.selfcheck && dual.current !== null) {
      if (initial.selfcheckInput === true) void runInputCheck(() => dual.current, host?.kind ?? "browser-dev");
      else if (initial.selfcheckContingency === true) void runContingencyCheck(host?.kind ?? "browser-dev");
      else if (initial.selfcheckWire === true) void runWireCheck(host?.kind ?? "browser-dev");
      else if (initial.selfcheckPlans === true) void runPlansCheck(() => dual.current, host?.kind ?? "browser-dev", () => compareTimings.current);
      else void runSelfCheck(dual.current, host?.kind ?? "browser-dev");
    }
  }, [model, initial, showEvidence, host]);

  if (import.meta.env.DEV && dual.current !== null) (globalThis as { __financia?: unknown }).__financia = { timings: dual.current.timings, mismatches: () => dual.current?.mismatches, compare: compareTimings.current };

  const locked = lockReason(work, letterOf);
  /** 固定した年（グラフの○と表の光る列）。表示する年の外の年は固定しない */
  const pinnedYear = selectedYear !== null && model?.selectedYear === selectedYear ? selectedYear : null;
  const baseValues = opened === null ? {} : valuesOf(opened.wh, work, work.base);
  // 対策に出す項目: 事務所の既定値で最初から出す項目・足した項目・選んだプランで値が入っている項目（0084）
  const levView = opened === null ? null : leverView(opened.catalog, officeSettings.levers, shown, work.sel === CURRENT ? {} : movedValues(selValues, opened.wh, opened.catalog));
  fixedRef.current = levView?.fixed ?? new Set<string>();
  const onTop = new Set((levView?.top ?? []).map((it) => it.key));
  const leverRows: LeverRow[] =
    opened === null
      ? []
      : leverItemsOf(opened).filter((it) => onTop.has(it.key)).flatMap((it): LeverRow[] => {
          const c = it.control;
          if (c.kind !== "age" && c.kind !== "range") return [];
          // 値・基準・下の文は、選んだプラン・基準のプランを反映した世帯から（0262）
          const selRaw = rawReqOf(opened, selValues);
          const v = planValueOf(it, selValues, opened.wh, opened.catalog, selRaw);
          const b = planValueOf(it, baseValues, opened.wh, opened.catalog, rawReqOf(opened, baseValues));
          const vn = typeof v === "number" ? v : undefined;
          const bn = typeof b === "number" ? b : undefined;
          const blocked = it.key === "lever:livingMonthly" && work.sel !== CURRENT ? livingLeverBlock(selRaw) : null;
          const common = { key: it.key.slice(6) as LeverKey, label: it.label, valueText: it.text(v), baseText: it.text(b), note: it.note?.(v, { view: { ...opened.wh, request: selRaw } }) ?? null, removable: levView?.fixed.has(it.key) !== true, blocked };
          if (c.kind === "age") {
            // 年齢: 1歳ずつ。今の値・基準の値が上の端より上なら広げる（入力で直接入れたとき）。下の端は広げない（過ぎた年齢を選べないように）
            const { min, max } = ageSliderBounds(c, vn, bn);
            return [{ ...common, slider: { kind: "age", min, max, value: vn ?? min, base: bn ?? min, ticks: c.ticks, stepText: c.tick } }];
          }
          // 金額: 月額は5,000円の刻み（0272）。今の値・基準の値が範囲の外なら範囲を広げる（数値の欄で直接入れたとき）
          const r = amountRange(c.min, c.max, vn, bn);
          return [{ ...common, slider: { kind: "amount", min: r.min, max: r.max, step: c.step, value: vn ?? r.min, base: bn ?? r.min, per: c.per ?? "", tick: c.tick } }];
        });
  const feeToggle: FeeToggle | null =
    opened !== null && hasAdvisoryFee(opened.wh.request) && onTop.has("lever:fee")
      ? { on: feeState, inBase: feeOf(opened, baseValues), mixed: advisoryFeeState(opened.wh.request) === null, note: feeSummary(opened.wh.request), onSet: setFee, onRemove: levView?.fixed.has("lever:fee") === true ? null : () => removeItem(opened, "lever:fee") }
      : null;

  const last = dual.current?.timings.filter((t) => t.kind === "preview").at(-1);
  const lastCanon = dual.current?.timings.filter((t) => t.kind === "canonical").at(-1);
  const errView = selView?.error != null ? selView : (views.get(work.base) ?? null);
  const error = errView?.error != null ? engineErrorText(errView.error, errView.errorIds, opened?.wh.request.input.baseMonth ?? null) : null;
  const busyError = isHostBusy(errView?.error);
  // エラーの記録（0234）: 計算できなかったときは、エラーの符号だけを残す（制度データに値が無いときは値の ID も。時期は世帯の生年月日などから決まるので残さない）
  const errCode = errView?.error ?? null;
  const errParam = errCode === "E_PARAM_NO_VALUE" ? (errView?.errorIds[0] ?? "") : "";
  useEffect(() => {
    if (errCode !== null) recordError({ kind: "calc", action: "計算", message: errParam === "" ? errCode : `${errCode} ${errParam}` });
  }, [errCode, errParam]);

  // 対策の「変えたこと」と保存の名前の例
  const planInfo = useMemo(() => {
    if (opened === null || work.sel === CURRENT) return { changes: [], suggested: "" };
    const v = valuesOf(opened.wh, work, work.sel);
    const changes = !modified.has(work.sel) ? changesOf(opened.wh.proposals, work.sel, opened.wh, opened.catalog) : changesOfValues(v, opened.wh, opened.catalog);
    return { changes, suggested: suggestName(opened.wh.proposals, v, opened.wh, opened.catalog, work.sel) };
  }, [opened, work, modified]);

  const shownSet = new Set(shown);
  const removeItem = (o: Opened, k: string) => {
    setShown((s) => s.filter((x) => x !== k));
    const w = workRef.current;
    const cur = valuesOf(o.wh, w, w.sel);
    if (lockReason(w, letterOf) !== null || !Object.hasOwn(cur, k)) return;
    const saved = savedValues(o.wh, w.sel);
    const nv = normalizeValues(backToCurrent(cur, k, o.wh, o.catalog), saved, o.wh, o.catalog);
    const drafts = { ...w.drafts };
    if (sameValues(nv, saved, o.catalog)) delete drafts[w.sel];
    else drafts[w.sel] = nv;
    putWork({ ...w, drafts }, o, "release");
  };
  // 最初から出す項目のうち対策の固定の項目でない物（外せない）と、足した項目・値が入っている項目（外せる）
  const itemRow = (o: Opened, it: MovableItem, removable: boolean) => (
    <ItemRow
      key={it.key}
      item={it}
      value={valueOf(it, selValues, o.wh)}
      base={valueOf(it, baseValues, o.wh)}
      baseLabel={`基準（${letterOf(work.base)}）`}
      wh={o.wh}
      onSlide={(k, v) => setValue(k, v)}
      onRelease={release}
      onRemove={removable ? (k) => removeItem(o, k) : null}
    />
  );
  const fixedRows = opened === null || levView === null ? [] : levView.top.filter((it) => it.phase === "field").map((it) => itemRow(opened, it, false));
  const addedRows = opened === null || levView === null ? [] : levView.added.map((it) => itemRow(opened, it, true));

  // 比較の表（現状と帯の案。基準の案との差）と、プランごとの年金の見込み（比較の表を開いている間だけ求める。0075）
  const compareResults = slots.map((id) => resultOf(id));
  const compareReqs = useMemo(() => (panel === "compare" && opened !== null ? slots.map((id) => cgRequestOf(id)) : null), [panel, opened, slots, cgRequestOf]);
  const planPensions = usePlanPensions(compareReqs, computeOne);
  const compareModel = useMemo(() => {
    if (panel !== "compare" || opened === null || compareResults.some((r) => r === null)) return null;
    return compareTable(
      opened.wh.request,
      slots.map((id, i) => ({ name: `${planLabel(letterOf(id))} ${letters.get(id)?.name ?? ""}`, table: (compareResults[i] as PreviewResult).table })),
      settings.atAge,
      Math.max(0, slots.indexOf(work.base)),
      planPensions,
    );
  }, [panel, opened, slots, work.base, settings.atAge, letters, planPensions, ...compareResults]);

  // 小窓はタブごと: 別のタブに移ったら閉じる（各タブのグラフの右上のボタンから出し直す。位置と大きさは覚えている）
  const pipFirst = useRef(initial.pip === true);
  useEffect(() => {
    if (pipFirst.current) {
      pipFirst.current = false;
      openPip();
    } else closePip();
  }, [tab]);

  // 見本の棚（今出すセットの見本〔本体が持つモデル世帯だけ〕と自分で作った見本。0247 の2・7）と、いま開いている見本（0033）
  // セットの見本を直した版は、アプリの見本の行に入る（出していないセットの直した版は出さない。0247 の5・7）
  const shelf = useMemo(() => shelfItems(shownSets, storedSamples, SAMPLE_SETS), [shownSets, storedSamples]);
  /**
   * コードで出すセットの見本を直した版の数（コードが切れた・止めた・印を外したときも消していないことを、事務所の既定値の知らせに足す。0247 の7）。
   * 印を外す前（保存の前）にも出せるよう、今出しているかによらず数える
   */
  const featureSetEdits = useMemo(() => editedCountsOf(SAMPLE_SETS.filter((set) => set.feature !== undefined), storedSamples), [storedSamples]);
  const storedSample = storedInfo?.sample;
  const sampleItem: ShelfItem | null =
    storedInfo !== null && storedSample !== undefined
      ? (shelfItemOf(shelf, storedInfo.id) ?? (storedSample.origin !== undefined ? (shelf.find((i) => i.kind === "app" && i.group === storedSample.origin?.set && i.id === storedSample.origin.id) ?? null) : null))
      : storedInfo === null && opened?.demo != null
        ? (shelf.find((i) => i.kind === "app" && i.id === opened.demo?.id) ?? null)
        : null;
  const currentSample = sampleItem?.id ?? (storedSample !== undefined ? (storedInfo?.id ?? null) : null);
  /** セットの見本を直した版を開いている（帯に「最初の状態に戻す」を出す。同じ出どころの2つ目の版・セットの定義に無い版は出さない。0247 の6） */
  const editedOpen = storedSample?.origin !== undefined && sampleItem?.versionOf === undefined;
  /** 自分で作った見本を開いていて、最初の状態から変わっている（帯に「最初の状態に戻す」「今の状態を最初の状態にする」を出す。0247 の6） */
  const ownChangedOpen = storedSample !== undefined && storedSample.origin === undefined && storedSample.changed === true;
  /** 直した版を作れない見本（閲覧だけなど。変えても保存しない） */
  const sampleBlocked = storedInfo === null ? (samplePending?.blocked ?? null) : null;
  /** 保存している世帯（保存した世帯。直した版をまだ作っていないセットの見本は、変えたら保存する） */
  const savingStored = storedInfo !== null;
  /** まだ世帯として保存していない新しい世帯（世帯の選択のメニューの「この世帯を保存して使う」と、入力のパネルの「保存」の後の知らせで同じ条件） */
  const unsavedNew = unsavedNewHousehold({ opened: opened !== null, stored: storedInfo !== null, sample: opened?.demo != null });
  const drawer = memoOpen || evidence !== null;
  // 事務所で共有しているときの自分と、メンバーの表示名（メモの行・面談の記録の書いた人。0023 の6・0182）
  const officeMe = storedInfo !== null && officeStatus?.state === "member" ? (officeStatus.members.find((m) => m.isMe)?.memberId ?? null) : null;
  const officeNamesOfMembers = { ...fileEditors, ...Object.fromEntries((officeStatus?.members ?? []).map((m) => [m.memberId, m.name])) };
  const ageMark = opened === null ? null : ageMarkOf(settings, opened.wh.request);
  // 上の帯の札と通知（ふだんは出さない。header/status.ts）
  const barIn: BarInputs = {
    opened: opened !== null,
    stored: savingStored || (storedInfo === null && samplePending !== null && samplePending.blocked === null),
    save: saveState,
    paused: presence !== null,
    aiSharing: aiShare === "sharing",
    storage: storageNotices,
    showing: { recovery: recovery !== null, office: officeOpen, storage: storageOpen !== null },
    presence: presence !== null ? presenceText(presence) : null,
    message: storeMessage,
    household: opened?.wh.notices ?? [],
  };
  /** 開いたときの知らせの「その画面を開く」: 扱う画面を開く（知らせは世帯から消さない。既読の印は手元に置く。0087 の4） */
  const openHouseholdNotice = (target: NoticeTarget) => {
    if (target === "family" || target === "work" || target === "living") {
      setTab("input");
      setCardOpen((c) => ({ id: target, n: (c?.n ?? 0) + 1 }));
    } else if (target === "plans") {
      setTab("main");
      setPanel("list");
    } else noticeActions[target]();
  };
  const toggleHousehold = () => {
    setHhError(null);
    // 自分で作った見本を開いているときは、見本の一覧から見せる（アプリの見本は起動したときにも開くので、顧客の一覧から）
    if (!hhOpen) setHhTab(storedInfo?.sample !== undefined ? "samples" : "customers");
    if (!hhOpen) void refreshStore();
    setHhOpen(!hhOpen);
  };
  const closeHousehold = () => setHhOpen(false);
  /**
   * 空の世帯を作って開く（世帯の一覧の「新規作成」と、世帯を開いていないときの画面の「新しい世帯を作る」。0270 の追記）。
   * fromClosed: 世帯を開いていないときの画面から。失敗の知らせは世帯の一覧に出すので、一覧を開いて見せる
   */
  const createBlank = (category: string | undefined, fromClosed = false) =>
    void guard(
      async () => {
        if (!(await open(BLANK))) return false;
        await persistCurrent(category);
      },
      fromClosed
        ? (code) => {
            setHhOpen(true);
            return storeMessage(code);
          }
        : undefined,
    );
  /**
   * 開いている世帯を閉じる（0270）: 離れる前の確認（保存できていない変更・保存していないプランの変更）は切り替えるときと同じ。保存は自動保存の
   * 残りを書いてから閉じる。閉じたら、画面に残る世帯の中身（世帯・作業の状態・計算と結果・元に戻すの履歴・前に保存した本文の控え・開いていた
   * パネル）を捨て、本体には開いている印・最後に開いた世帯・閉じた世帯の AI への共有を残させない。世帯を開いていない画面（世帯の一覧）になる
   */
  const closeOpened = async (): Promise<boolean> => {
    if (host === null || openedRef.current === null) return false;
    if (!(await leaveCurrent("close"))) return false;
    const o = openedRef.current;
    const sr = storedRef.current;
    const label = sr?.sample !== undefined ? `見本「${sr.sample.name}」` : sr !== null ? `世帯 ${sr.customerNo}` : o?.demo != null ? `見本「${o.demo.title}」` : "新しい世帯";
    // 先に自動保存を止める（閉じた後に書かない）
    autosaver.current?.reset(null);
    storedRef.current = null;
    pausedBody.current = null;
    pendingSample.current = null;
    let stopped = false;
    let forgot = true;
    try {
      stopped = await host.store.close(sr?.id ?? null);
    } catch {
      forgot = false;
    }
    // 世帯の中身と、それから作った物を捨てる
    openedRef.current = null;
    workRef.current = EMPTY_WORK;
    shownRef.current = [];
    dual.current = null;
    cgEngine.current = null;
    reqCache.current.clear();
    rawCache.current.clear();
    savedBodies.current.clear();
    history.clear();
    viewRef.current = ALL_ROWS;
    setRowsView(ALL_ROWS);
    setOpened(null);
    setWork(EMPTY_WORK);
    setShown([]);
    setStoredInfo(null);
    setPresence(null);
    setSamplePending(null);
    setSampleExists(null);
    setFileEditors({});
    putDisp(newHouseholdDisplay(officeDispRef.current, hashDisplay));
    setTableKey(null);
    setEvidence(null);
    setExplainStep(null);
    setSelectedYear(null);
    setCgUi({ mode: "assets" });
    setBsPrevRun(null);
    setRentalUi({ view: null, year: null });
    setBandDrop(null);
    setAiDocFailed({ count: 0, issues: [] });
    // 開いていたパネル・引き出し（世帯の中身を出す物）を閉じる
    setPanel(null);
    setCardOpen(null);
    setInputPlanOn(false);
    setMemoOpen(false);
    setFpOpen(null);
    setMeetingFocus(null);
    setDocsOpen(false);
    setDocsInitial(undefined);
    setDocStart(null);
    setSettingsOpen(false);
    setAiPanel(null);
    setTab("main");
    setClosed(true);
    // 世帯の一覧を出す（顧客のタブから）
    setHhError(null);
    setHhTab("customers");
    void refreshStore();
    setHhOpen(true);
    void ai.refresh();
    say(closedText(label, stopped, forgot));
    return true;
  };
  /** 世帯の選択のメニューを開いて、保存の状態の詳しい文を見せる */
  const showHousehold = () => {
    if (!hhOpen) toggleHousehold();
    window.scrollTo({ top: 0 });
  };
  const toPresence = () => document.querySelector("[data-presence-band]")?.scrollIntoView({ block: "center" });
  const openAiShare = () => {
    void ai.refresh();
    setAiPanel(storedInfo !== null ? "share" : "connector");
  };
  /** 「取り込む」の「AI で書類を読み取る」（FP のメニューも同じ）: AI と接続していれば同意と共有の画面、接続していなければ事務所の AI の接続の設定を開く */
  const openAiImport = () => {
    if (ai.status?.enabled === true) return openAiShare();
    void ai.refresh();
    setAiPanel("connector");
  };
  const openOffice = () => {
    void host?.office.status().then(setOfficeStatus, () => undefined);
    setOfficeOpen(true);
  };
  const barAlertList = barAlerts(barIn);
  /** 閲覧だけで開いている（上の帯の「閲覧だけ」の札と同じ条件。入力のパネルの「保存」の後に「保存しました」と言わない） */
  const viewOnly = barAlertList.some((a) => a.kind === "readOnly");
  const alertActions: Record<AlertKind, () => void> = { saveError: showHousehold, readOnly: showHousehold, paused: toPresence, aiSharing: openAiShare };
  const openStorage = () => {
    void host?.office.status().then(setOfficeStatus, () => undefined);
    setStorageOpen("default");
  };
  const noticeActions: Record<NoticeTarget, () => void> = { recovery: () => setRecovery("manage"), restore: () => setRecovery("restore"), storage: openStorage, office: openOffice, households: showHousehold, presence: toPresence, family: () => setTab("input"), work: () => setTab("input"), living: () => setTab("input"), input: () => setTab("input"), plans: () => setTab("main") };
  /** 手元の状態（既読の印・受付番号）を変えて、この PC のアプリのデータに書く（本体・開発用のサーバーが無いときは画面の中だけ） */
  const updateLocal = (f: (s: LocalState) => LocalState) => {
    const next = f(noticeLocalRef.current);
    if (next === noticeLocalRef.current) return;
    noticeLocalRef.current = next;
    setNoticeLocal(next);
    void host?.notices.putLocal(next).catch(() => undefined);
  };
  // 「見本は直せるようになりました」（0247 の4）: 前の版を使っていた人に、世帯の一覧の見本の所に1回だけ（閉じたら次からは出さない）。
  // 前の版を使っていたかは「この起動で事務所データを初めて作ったのではない」で見分ける。はじめて使う人には、初めての起動で閉じた印を付ける
  const firstRun = storeStatus?.firstRun === true;
  const sampleEditableNotice = noticeLocalLoaded && storeStatus?.state === "ready" && !firstRun && noticeLocal.read[SAMPLE_EDITABLE_NOTICE_KEY] === undefined;
  useEffect(() => {
    if (noticeLocalLoaded && firstRun && noticeLocalRef.current.read[SAMPLE_EDITABLE_NOTICE_KEY] === undefined) updateLocal((st) => markRead(st, [SAMPLE_EDITABLE_NOTICE_KEY], localDate()));
  }, [noticeLocalLoaded, firstRun]);
  // お知らせの一覧の中身: 事務所・世帯の知らせ（文と開く画面は前のまま）と、配信元のお知らせ（版の範囲・受付番号で絞る）
  const hhLabel = storedInfo !== null ? (storedInfo.sample !== undefined ? `見本「${storedInfo.sample.name}」` : storedInfo.customerNo) : opened?.demo != null ? `見本「${opened.demo.title}」` : "この世帯";
  const hhId = storedInfo?.id ?? opened?.demo?.id ?? "unsaved";
  const centerItems: CenterItem[] = [
    ...barNotices(barIn).map((n): CenterItem => {
      const key = n.category === "household" ? householdKey(hhId, n.id.slice("household:".length)) : `office:${n.id.replace(/:\d+$/, "")}:${n.text}`;
      return {
        key,
        category: n.category,
        urgency: n.urgency,
        date: null,
        title: n.title,
        body: n.text,
        household: n.category === "household" || n.target === "presence" ? hhLabel : null,
        receipts: [],
        action: { label: n.action, run: n.category === "household" ? () => openHouseholdNotice(n.target) : noticeActions[n.target] },
        todo: n.todo,
        read: noticeLocal.read[key] !== undefined,
      };
    }),
    ...[...[customTexts, customTerms, customFields].flatMap(customCenterNotice).map((n) => ({ n, page: "custom" as const })), ...estimateCenterNotice(officeSettings.estimates).map((n) => ({ n, page: "estimates" as const }))].map(({ n, page }): CenterItem => ({
      ...n,
      action: { label: "事務所の既定値", run: () => setOfficeSettingsOpen(page) },
      read: noticeLocal.read[n.key] !== undefined,
    })),
    // Web のヒアリングの届いた知らせ（0192 の追記 2026-11-18）: まだ受け取っていない答え・書類のある依頼ごとに1件（開いていない世帯も）。受け取れば消える
    ...hearingBellItems([...storedList, ...peekList], (hh, rid) => (opened !== null && hh === openedId ? webLog(opened.wh).some((e) => e.record.requestId === rid && accepting(e, new Date())) : peekedLive(peekCache.current, hh, rid, new Date()))).map(
      (n): CenterItem => ({
        key: n.key,
        category: "household",
        urgency: "normal",
        date: null,
        title: n.title,
        body: n.body,
        household: n.household,
        receipts: [],
        action: { label: "受け取る画面", run: () => openHearingRequest(n.householdId, n.requestId) },
        todo: HEARING_ARRIVAL_TODO,
        read: noticeLocal.read[n.key] !== undefined,
      }),
    ),
    ...visibleFeed(parseFeed(feedText), { appVersion: APP_VERSION, receipts: noticeLocal.receipts }).map((n): CenterItem => {
      const target = n.screen;
      return {
        key: feedKey(n.id),
        category: n.kind,
        urgency: n.urgency,
        date: n.date,
        title: n.title,
        body: n.body,
        household: null,
        receipts: n.matched,
        action: target === undefined ? null : { label: SCREEN_LABEL[target], run: target === "family" || target === "work" || target === "plans" ? () => openHouseholdNotice(target) : noticeActions[target] },
        // 配信元のお知らせは読むだけ（要対応にしない。0245）
        todo: false,
        read: noticeLocal.read[feedKey(n.id)] !== undefined,
      };
    }),
  ];
  const readNotices = (keys: string[]) => updateLocal((st) => markRead(st, keys, localDate()));
  /** ベルの届いた知らせの「受け取る画面を開く」: その世帯を開いて（開いていなければ）、事前ヒアリング・取り込むのその依頼の「受け取る」へ */
  function openHearingRequest(householdId: string, requestId: string) {
    const go = () => {
      askFocus(requestId);
      setFpOpen("imports");
      setTab("input");
      window.scrollTo({ top: 0 });
    };
    if (storedRef.current?.id === householdId && openedRef.current !== null) return go();
    void guard(async () => {
      const ok = await openStored(householdId);
      if (ok) go();
      return ok;
    }, openMessage);
  }
  // 重大なお知らせ（未読）は、上の帯の札でも出す。押すとお知らせの一覧でその1件を開く
  const criticalAlerts = centerItems
    .filter((i) => i.urgency === "critical" && !i.read)
    .map((i) => ({ id: `notice:${i.key}`, text: "重大なお知らせ", short: "重大", title: i.title, tone: "err" as const, onClick: () => setNoticeFocus((f) => ({ key: i.key, n: (f?.n ?? 0) + 1 })) }));
  /** 入力で直しているプラン（取り込みは現状に入るので、このときは取り込みの中身に「現状に切り替える」を出す） */
  const inputPlanSel = opened !== null && inputPlanOn && work.sel !== CURRENT && opened.wh.proposals.some((p) => p.id === work.sel) ? work.sel : null;
  // FP のメニューで押した物: 入力のホームの中身は、入力のタブに切り替えてホームの上部に開く（パネルの入力は閉じる）。事務所の設定・AI は中央のパネル
  /** FP のメニューの「事務所の設定」（本体につながっていないときは出さない） */
  const fpOffice = host !== null ? { storage: storageText(officeStatus?.state, officeStatus?.usage === "personal"), share: officeShareText(officeStatus?.state, officeStatus?.usage === "personal") } : null;
  const pickFpMenu = (a: FpMenuAction) => {
    const home: Partial<Record<FpMenuAction, FpOpen>> = { snapTake: "snapTake", snapList: "snapList", contents: "contents", year: "year", review: "review", hearing: "imports", meetings: "meetings" };
    // メモは右の端の引き出し（前は上の帯のボタン。根拠の引き出しとは同時に出さない）
    if (a === "memo") {
      setEvidence(null);
      return setMemoOpen(true);
    }
    if (a === "ai" && inputPlanSel === null) return openAiImport();
    if (a === "storage") return openStorage();
    if (a === "office") return openOffice();
    if (a === "officeDefaults") return setOfficeSettingsOpen(true);
    if (a === "feedback") return setFeedbackOpen(true);
    const to = home[a] ?? "imports";
    setFpOpen(to);
    if (tab !== "input") setTab("input");
    window.scrollTo({ top: 0 });
  };
  /**
   * 見本にする世帯（0033）から、メモと面談の履歴を外して世帯ファイルに書く（0182 の追記）。開いていない世帯は先に開く。
   * 外す物が無ければ何もしない。書けなかったら、見本にしない理由の文を返す（書けたら null）
   */
  const stripNotesForSample = (id: string): Promise<string | null> =>
    stripNotesBeforeSample({
      isOpen: () => storedRef.current?.id === id && openedRef.current !== null,
      open: () => openStored(id),
      current: () => openedRef.current?.wh ?? null,
      // 読むだけで開いている・ほかのメンバーが開いていて自動保存を止めているときは、外して書けない
      writable: () => storedRef.current !== null && !storedRef.current.readOnly && pausedBody.current === null,
      put: (wh) => {
        const o = openedRef.current;
        if (o === null) return;
        const n: Opened = { ...o, wh };
        openedRef.current = n;
        setOpened(n);
      },
      // 元に戻すの履歴の中の世帯からも外す（開き直したときに続きから使う履歴で、外した物が戻らないように。0275 の1）
      forget: (f) => history.rewrite(withoutInSnap(f)),
      save: saveNow,
      message: (e) => storeMessage(codeOf(e)),
    });
  const save = storedInfo === null && samplePending !== null ? pendingSampleSaveText(samplePending.blocked, saveState, storeMessage) : saveText(savingStored, saveState, storeMessage, presence !== null);
  /** 見本の世帯か（保存していない見本・保存した見本の棚の世帯）。架空の書類の見本はここでだけ読む（0148） */
  const sampleHousehold = opened !== null && ((storedInfo === null && opened.demo !== null) || storedInfo?.sample !== undefined);
  const loadDocSamples = () => {
    if (opened === null || !sampleHousehold) return;
    putDocuments(withSamples(opened.wh).log);
    setDocsOpen(true);
  };
  /** 照合だけの値と比較する計算の結果の額（現状の計算。その年・その人の分） */
  const docCalc = (row: string, year: number, member: string | null): number | null => {
    const r = resultOf(CURRENT);
    if (r === null) return null;
    const cells = r.table.filter((c) => c.row === row && c.year === year && (member === null || c.member === member));
    return cells.length === 0 ? null : cells.reduce((n, c) => n + c.amount, 0);
  };
  // #documents=sample（画面の確かめ用）: 見本の世帯に架空の書類の見本を1回だけ読む
  if (initial.documents === "sample" && !docsSeeded.current && opened !== null && sampleHousehold) {
    docsSeeded.current = true;
    queueMicrotask(() => {
      const o = openedRef.current;
      if (o !== null) putDocuments(withSamples(o.wh).log);
    });
  }
  const basis = model === null ? null : { members: model.members.map((m) => `${m.label} ${m.age}歳`).join("・"), asOf: model.asOf };
  return (
    <OfficeTextsContext.Provider value={officeTexts}>
    <OfficeNamesContext.Provider value={officeNames}>
    <OfficeFieldsContext.Provider value={officeFields}>
    <div class={`app${drawer ? " has-drawer" : ""}`}>
      <TopBar
        tabs={shownTabs}
        tab={tab}
        onTab={(t) => {
          // タブを変える前に、欄の打ちかけの値を決める（読めなければその欄に戻して変えない。0131）
          if (settleInput().ok) setTab(t);
        }}
        household={
          host !== null
            ? {
                no: closed && opened === null ? CLOSED_TITLE : storedInfo?.sample !== undefined ? `見本「${storedInfo.sample.name}」` : storedInfo !== null ? storedInfo.customerNo : opened?.demo != null ? `見本「${opened.demo.title}」` : "新しい世帯",
                sub: closed && opened === null ? "" : storedInfo?.sample !== undefined ? storedInfo.sample.name : storedInfo !== null ? (opened !== null ? summaryOf(opened.wh.request) : "") : (opened?.demo?.title ?? ""),
                open: hhOpen,
                onToggle: toggleHousehold,
                fictional: currentFictional,
              }
            : null
        }
        alerts={[...barAlertList.map((a) => ({ id: a.kind, text: a.text, short: a.short, title: a.title, tone: a.tone, onClick: alertActions[a.kind] })), ...criticalAlerts]}
        notices={{ items: centerItems, onRead: readNotices, focus: noticeFocus }}
        tools={
          opened !== null ? (
            <>
              <UndoButtons />
              <FpMenu
                groups={fpMenuGroups({
                  notes: { memo: opened.wh.memo.length, meetings: (opened.wh.meetings ?? []).length, last: ((m) => (m === null ? null : proseDateWritten(m.on)))(latestMeeting(opened.wh.meetings ?? [])) },
                  snapshots: (opened.wh.snapshots ?? []).length,
                  review: ((t) => (t === null ? null : { last: formatYearMonth(t.last), next: formatYearMonth(t.next) }))(reviewTiming(opened.wh.snapshots ?? [])),
                  imports: host !== null ? { ai: storedInfo !== null, hearing: ((p) => (p.arrived > 0 ? `回答が届いています ${p.arrived}件` : p.toImport > 0 ? `取り込み待ち ${p.toImport}件` : null))(pendingCount(opened.wh)) } : null,
                  office: fpOffice,
                })}
                onPick={pickFpMenu}
                {...(initial.fpMenu === true ? { initialOpen: true } : {})}
              />
            </>
          ) : (
            // 世帯を開いていないときも、世帯が無くても開ける物（事務所の設定・要望・不具合を送る）だけで出す（0245）
            <FpMenu groups={fpMenuWithoutHousehold(fpOffice)} onPick={pickFpMenu} {...(initial.fpMenu === true ? { initialOpen: true } : {})} />
          )
        }
        big={big}
        onBig={setBig}
        brand={brandOf(look)}
      />
      <AiShareBand shares={ai.status?.shares ?? []} detailed={tab === "input"} unsaved={aiUnsaved} paused={presence !== null && storedInfo !== null} onStop={(id) => void stopShare(id)} onOpen={() => setAiPanel("connector")} />
      <AiCodeCandidateBand count={officeSettingsOpen !== false ? 0 : (ai.status?.featureCodeCandidates ?? 0)} onOpen={() => setOfficeSettingsOpen("look")} />
      <AiHearingTemplateBand count={officeSettingsOpen !== false ? 0 : hearingTemplateCount} onOpen={() => setOfficeSettingsOpen("input")} />
      <AiIssueReportBand count={reportConfirm !== null ? 0 : issueReportCount} onOpen={openAiIssueReport} />
      <AiDisplayCandidateBand
        office={officeSettingsOpen !== false ? 0 : displayCandCount}
        households={ai.status?.householdDisplayCandidates ?? []}
        openedId={storedInfo?.id ?? null}
        detailed={tab === "input" || opened === null}
        openedShown={tab === "main" && (ai.view?.displayProposals ?? []).length > 0}
        onOpenOffice={() => setOfficeSettingsOpen("results")}
        onShowOpened={() => {
          setTab("main");
          requestAnimationFrame(() => document.querySelector("[data-ai-display-proposals]")?.scrollIntoView({ block: "start", behavior: "smooth" }));
        }}
        onOpenHousehold={(id) => void guard(() => openStored(id), openMessage)}
      />
      <AiHouseholdCandidateBand count={hhCands !== null ? 0 : hhCandCount} onOpen={() => void openHouseholdCandidates()} />
      <AiHearingBand count={hearingPanel ? 0 : unseenCount(aiHearing.store)} onOpen={openHearingPanel} />
      {opened !== null && !docsOpen ? (
        <AiDocumentBand
          wh={opened.wh}
          failed={aiDocFailed}
          onOpen={(id) => {
            setDocsInitial(id);
            setDocsOpen(true);
          }}
          onDismiss={() => setAiDocFailed({ count: 0, issues: [] })}
        />
      ) : null}
      <main class="wrap">
        {storeStatus?.officeTooNew === true ? (
          <div class="presence-band" role="status" data-office-too-new>
            <span>{storeMessage("E_STORE_OFFICE_DATA_TOO_NEW")}</span>
          </div>
        ) : null}
        {presence !== null && storedInfo !== null ? (
          <div class="presence-band" role="status" data-presence-band>
            <span>
              <b>{presenceText(presence, undefined, officeStatus?.usage === "personal")}</b>。見ることはできます。同時に直すと分岐になり、どちらを残すか選ぶことになります。
            </span>
            <button type="button" class="btn small" onClick={startEditing} data-start-editing>
              編集を始める
            </button>
            <span class="pl-sub">編集を始めるまで、この画面の変更は保存しません</span>
          </div>
        ) : null}
        {sampleItem !== null && opened !== null && host !== null && !sampleBandClosed ? (
          <SampleBand
            id={sampleItem.id}
            name={sampleItem.name}
            shape={shapeText(sampleItem.family, sampleItem.age)}
            edited={editedOpen}
            saves={sampleBlocked === null && storedInfo?.readOnly !== true}
            onReset={
              storeStatus?.state !== "ready" || storeUnavailable !== null
                ? null
                : editedOpen
                  ? () => setSampleReset({ item: storedInfo !== null ? { ...sampleItem, edited: { id: storedInfo.id, stale: sampleItem.edited?.stale ?? false } } : sampleItem, busy: false, error: null })
                  : ownChangedOpen && storedInfo !== null
                    ? () => setSampleReset({ item: { ...sampleItem, kind: "own", id: storedInfo.id, changed: true }, busy: false, error: null })
                    : null
            }
            onCreate={storeStatus?.state === "ready" && storeUnavailable === null ? () => void guard(() => persistCurrent(defaultCategory(categories))) : null}
            {...(sampleItem.kind === "app" ? { createTitle: APP_SAMPLE_MEMO_TEXT } : {})}
            onSetInitial={storeStatus?.state === "ready" && storeUnavailable === null && ownChangedOpen && storedInfo !== null ? () => setSampleSetInitial({ item: { ...sampleItem, kind: "own", id: storedInfo.id, changed: true }, busy: false, error: null }) : null}
            onClose={() => setSampleBandClosed(true)}
          >
            {sampleBlocked !== null ? (
              <span class="pl-sub sample-band-note" data-sample-band-blocked>
                {storeMessage(sampleBlocked)}。数字を変えても、この見本には残りません。
              </span>
            ) : storedInfo === null && samplePending !== null && saveState.kind === "error" ? (
              <span class="sample-band-note sample-band-error" data-sample-band-error>
                変えた内容を、この見本に保存できませんでした（{storeMessage(saveState.code)}）。このまま別の世帯を開くと、変えた内容はなくなります。
                {saveState.code !== "E_STORE_SAMPLE_EXISTS" ? (
                  <button type="button" class="link-btn" onClick={() => void autosaver.current?.retry(currentBody() ?? undefined)} data-band-retry>
                    保存し直す
                  </button>
                ) : (
                  <button type="button" class="link-btn" onClick={() => openSampleExistsRef.current()} data-band-exists>
                    どうするか選ぶ
                  </button>
                )}
              </span>
            ) : editedOpen && sampleItem.edited?.stale === true ? (
              <span class="pl-sub sample-band-note" data-sample-band-stale>
                {SAMPLE_STALE_TEXT}
              </span>
            ) : null}
          </SampleBand>
        ) : null}
        {host !== null ? (
          <HouseholdDrop open={hhOpen} onClose={closeHousehold}>
            <HouseholdPanel
              currentMark={opened !== null ? pendingMark(opened.wh) : null}
              now={
                opened !== null ? (
                  <HouseholdNow
                    title={storedInfo?.sample !== undefined ? `見本「${storedInfo.sample.name}」` : storedInfo !== null ? `顧客番号 ${storedInfo.customerNo}` : opened.demo !== null ? `見本「${opened.demo.title}」` : "新しい世帯"}
                    fictional={currentFictional}
                    members={model === null ? null : model.members.map((m) => `${m.label} ${m.age}歳`)}
                    asOf={basis?.asOf ?? null}
                    save={{ ...save, state: !savingStored ? (storedInfo === null && samplePending !== null && samplePending.blocked === null && saveState.kind !== "idle" ? saveState.kind : "unsaved") : presence !== null ? "paused" : saveState.kind }}
                    ai={ai.status?.enabled === true ? { state: aiShare, remaining: aiShare === "sharing" && storedInfo !== null && ai.view?.share != null ? remainingText(ai.view.share.expiresInSec) : null, onOpen: storedInfo !== null ? openAiShare : null } : null}
                    // 閉じても・やめても、世帯の一覧は開いたまま（閉じた後は、そこから次の世帯を選ぶ）
                    onClose={() =>
                      void guard(async () => {
                        await closeOpened();
                        return false;
                      })
                    }
                  />
                ) : null
              }
              status={storeStatus}
              unavailable={storeUnavailable}
              onBackups={officeDataBroken && host?.store.officeBackups !== undefined ? () => setBackupsOpen(true) : null}
              error={hhError}
              list={storedList}
              currentId={storedInfo?.id ?? null}
              categories={categories}
              categoriesDecided={categoriesDecided}
              shelf={shelf}
              currentSample={currentSample}
              currentShape={opened !== null ? guessShape(opened.wh.request) : null}
              unsavedTitle={unsavedNew ? "新しい世帯" : null}
              initialTab={hhTab}
              onOpen={(id) => void guard(() => openStored(id), openMessage)}
              onCreate={(category) => createBlank(category)}
              onSaveCurrent={(category) => void guard(() => persistCurrent(category))}
              onRename={renameStored}
              onMakeClient={makeClient}
              onSetCategory={(id, code) => numberOp(id, () => host.store.setCategory(id, code), (no) => `区分を変えました（${no}）`)}
              onAssignSerial={(id) => numberOp(id, () => host.store.assignSerial(id), (no) => `通し番号を付けました（${no}）`)}
              onMakeSample={async (id, req) => {
                // 見本にする前に、メモと面談の履歴を外して保存する（0182 の追記）。開いていない世帯は開いてから外す
                const strip = await stripNotesForSample(id);
                if (strip !== null) return strip;
                const err = await numberOp(id, () => host.store.makeSample(id, req, RESERVED_SAMPLE_NAMES), () => `見本「${req.name}」として見本の棚へ移しました`);
                // 開いている世帯を見本にしたときは、見本として開き直す（見本も変えると自動で保存する。0247 の4）
                if (err === null && storedRef.current?.id === id) await openStored(id).catch(() => undefined);
                return err;
              }}
              onSaveCategories={async (edits: CategoryEdit[]) => {
                try {
                  applyCategories(await host.store.setCategories(edits));
                  await refreshStore();
                  const sr = storedRef.current;
                  if (sr !== null) {
                    const now = (await host.store.list()).find((h) => h.id === sr.id);
                    if (now !== undefined && now.customerNo !== sr.customerNo) {
                      sr.customerNo = now.customerNo;
                      setStoredInfo({ id: sr.id, customerNo: now.customerNo, readOnly: sr.readOnly });
                    }
                  }
                  say("区分を保存しました");
                  return null;
                } catch (e) {
                  return storeMessage(codeOf(e));
                }
              }}
              onDelete={deleteStored}
              onOpenSample={(item) => void guard(() => openSample(item), openMessage)}
              onResetSample={(item) => setSampleReset({ item, busy: false, error: null })}
              onSetSampleInitial={(item) => setSampleSetInitial({ item, busy: false, error: null })}
              editableNotice={sampleEditableNotice ? () => updateLocal((st) => markRead(st, [SAMPLE_EDITABLE_NOTICE_KEY], localDate())) : null}
              onCustomerFromSample={(item, category) =>
                void guard(async () => {
                  if (!(await openSample(item))) return false;
                  await persistCurrent(category);
                })
              }
              onCopySample={(item) =>
                void guard(async () => {
                  const req = copyRequest(item, copyTaken(shelf));
                  if (req === null) return;
                  if (!(await openSample(item))) return false;
                  await persistCurrent(undefined, req);
                })
              }
              onRemoveSample={removeAppSample}
              removedCount={removedShown.length}
              onRestoreRemoved={restoreRemovedSamples}
              onUpdateSample={async (id, name, traits, family, age) => {
                try {
                  await host.store.updateSample(id, name, traits, family, age, RESERVED_SAMPLE_NAMES);
                  setStoredSamples(await host.store.listSamples());
                  const sr = storedRef.current;
                  if (sr !== null && sr.id === id && sr.sample !== undefined) {
                    sr.sample = { ...sr.sample, name, traits, family, age };
                    setStoredInfo({ id, customerNo: sr.customerNo, readOnly: sr.readOnly, sample: sr.sample });
                  }
                  return null;
                } catch (e) {
                  return storeMessage(codeOf(e));
                }
              }}
              onRecovery={() => setRecovery(storeStatus?.state === "needsRecovery" ? "restore" : "manage")}
              aiBulk={
                host.ai.bulkStart !== undefined
                  ? (shown) => <AiBulkShare ai={host.ai} status={ai.status} households={shown} currentId={storedInfo?.sample === undefined ? (storedInfo?.id ?? null) : null} currentUnsaved={bulkUnsaved} onChanged={() => void ai.refresh()} />
                  : undefined
              }
              onAiConnector={() => {
                void ai.refresh();
                setAiPanel("connector");
              }}
              onOfficeDefaults={() => setOfficeSettingsOpen(true)}
              aiEnabled={ai.status?.enabled === true}
              onOffice={() => {
                void host.office.status().then(setOfficeStatus, () => undefined);
                setOfficeOpen(true);
              }}
              officeState={officeStatus?.state ?? "off"}
              usage={officeStatus?.usage ?? null}
              storageNotices={storageNotices}
              onStorage={() => {
                void host.office.status().then(setOfficeStatus, () => undefined);
                setStorageOpen("default");
              }}
              onForks={(id) => void openFork(id)}
              onClose={closeHousehold}
            />
          </HouseholdDrop>
        ) : null}
        {fatal !== null ? <p class="fatal">起動できませんでした（{fatal}）</p> : null}
        {busyError ? (
          // 時間切れ（パソコンの負荷が高いとき）: 入力のせいではないので「今の入力では」と書かず、もう一度計算するボタンを出す（0180 の2）
          <p class="fatal" data-host-busy>
            {HOST_BUSY_TEXT}{" "}
            <button type="button" class="btn" onClick={() => void dual.current?.release()}>
              もう一度計算する
            </button>
          </p>
        ) : null}
        {error !== null && !busyError && tab !== "input" ? <p class="fatal">計算できませんでした{error}</p> : null}
        {closed && opened === null ? (
          // 世帯を閉じた後・起動したときに世帯を開かない設定のとき（0270）: 世帯の中身は出さない
          <ClosedHousehold
            onOpenList={() => (hhOpen ? undefined : toggleHousehold())}
            // 世帯の一覧の「新規作成」と同じ処理。区分を使うかまだ決めていないときは、一覧で答えてから作る（一覧と同じ）
            onCreate={host !== null && categoriesDecided ? (category) => createBlank(category, true) : null}
            categories={categories}
          />
        ) : tab === "input" && opened !== null ? (
          <>
            {error !== null && !busyError ? <p class="fatal">今の入力では計算できませんでした{error}</p> : null}
            <InputView
              onReadDoc={setDocStart}
              key={cardOpen?.n ?? 0}
              received={{ update: putWeb, ...(host?.hearingWeb !== undefined ? { host: host.hearingWeb } : {}) }}
              wh={opened.wh}
              onSave={edit}
              paused={presence !== null && storedInfo !== null}
              viewOnly={viewOnly || sampleBlocked !== null}
              unsaved={unsavedNew}
              calcNotices={currentNotices}
              layout={layoutOf(officeSettings)}
              plans={{
                list: opened.wh.proposals.map((p) => ({ id: p.id, label: planLabel(letters.get(p.id)?.letter ?? ""), name: modernPlanName(p.name), color: colorStyle(colors.get(p.id) ?? 1).color })),
                sel: inputPlanSel,
                onSelect: selectInputPlan,
                onNew: (base) => newInputPlan(base),
                onCopy: (id) => newInputPlan(null, id),
                cat: opened.catalog,
                onSavePlan: (next) => setPlans(next),
                lock: modified.has(work.sel) ? "結果のタブに、このプランの保存していない変更があります。結果のタブで「上書き保存」か「変更を取り消す」をしてから、入力で直してください（入力で直すのは保存したプランです）" : null,
                onResults: () => setTab("main"),
              }}
              computeOne={computeOne}
              level={level}
              chooseOpen={initial.choose === true}
              {...(initial.find !== undefined ? { findQuery: initial.find } : {})}
              {...(host !== null
                ? {
                    // 入力項目を選ぶの「この選び方を事務所の既定にする」（0091）: 事務所データの新しい世帯で出す入力項目と開いたときの入れ方だけを置き換える
                    officeItems: {
                      items: officeSettings.items,
                      onSave: async (items) => {
                        const next = withOfficeItems(officeSettingsRef.current, items);
                        await host.office.putDefaults(storedOfficeSettings(next, officeUnknownRef.current));
                        putOfficeSettings(next);
                      },
                    },
                  }
                : {})}
              {...(cardOpen !== null ? { initialOpen: cardOpen.id } : initial.open !== undefined ? { initialOpen: initial.open } : {})}
              {...(host !== null
                ? {
                    statement: {
                      initialOpen: initial.statement !== undefined,
                      render: (back: (approved?: number) => void) => (
                        <StatementPanel
                          wh={opened.wh}
                          host={host.statements}
                          {...(storedInfo !== null && storedInfo.sample === undefined ? { customerNo: storedInfo.customerNo } : {})}
                          {...(storedInfo !== null ? { householdId: storedInfo.id } : {})}
                          {...(statementStep.current !== undefined ? { initialStep: statementStep.current } : {})}
                          onLog={(log) => putStatements(withLog(opened.wh, log).statements)}
                          onApprove={(next) => {
                            // 取り込んだ記録（区画 statements）を先に入れ、現状の値は元に戻せる変更として入れる
                            putStatements(next.statements);
                            edit(next);
                          }}
                          onApproved={(n) => {
                            statementStep.current = undefined;
                            back(n);
                          }}
                          onClose={() => {
                            statementStep.current = undefined;
                            back();
                          }}
                        />
                      ),
                    },
                  }
                : {})}
              tools={
                <>
                  <SnapshotTools
                    list={opened.wh.snapshots ?? []}
                    stored={storedInfo !== null}
                    onTake={(memo) => takeSnapshot({ trigger: "manual", memo, plan: { id: work.sel, letter: letterOf(work.sel), name: work.sel === CURRENT ? "現状" : (letters.get(work.sel)?.name ?? "") } })}
                    onRemove={(id) => putSnapshots((l) => l.filter((x) => x.id !== id))}
                    bar={false}
                    mode={fpOpen === "snapTake" ? "take" : fpOpen === "snapList" ? "list" : null}
                    onMode={(m) => setFpOpen(m === "take" ? "snapTake" : m === "list" ? "snapList" : null)}
                  />
                  <FpTools
                    wh={opened.wh}
                    result={resultOf(CURRENT)}
                    computeOne={computeOne}
                    onOpen={openCard}
                    onSnapshot={(memo) => takeSnapshot({ trigger: "manual", memo, plan: { id: CURRENT, letter: letterOf(CURRENT), name: "現状" } })}
                    onBalance={() => setTab("balance")}
                    atAge={settings.atAge}
                    bar={false}
                    tool={fpOpen === "contents" || fpOpen === "year" || fpOpen === "review" ? fpOpen : null}
                    onTool={(t) => setFpOpen(t)}
                    onMeeting={(id) => {
                      setMeetingFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
                      setFpOpen("meetings");
                    }}
                  />
                  {fpOpen === "meetings" ? (
                    <MeetingTools
                      wh={opened.wh}
                      onSave={putMeetings}
                      onSnapshot={(memo) => takeSnapshotId({ trigger: "manual", memo, plan: { id: CURRENT, letter: letterOf(CURRENT), name: "現状" } })}
                      onClose={() => setFpOpen(null)}
                      result={resultOf(CURRENT)}
                      computeOne={computeOne}
                      onOpen={openCard}
                      atAge={settings.atAge}
                      me={officeMe}
                      names={officeNamesOfMembers}
                      stored={storedInfo !== null}
                      focus={meetingFocus}
                    />
                  ) : null}
                </>
              }
              hearingNote={((p) => (host?.hearingWeb === undefined || (p.arrived === 0 && p.toImport === 0) ? null : { text: p.arrived > 0 ? `URL の事前ヒアリングの回答が届いています（${p.arrived}件）` : `受け取った回答の取り込みがまだです（${p.toImport}件）`, onOpen: () => setFpOpen("imports") }))(pendingCount(opened.wh))}
              importsOpen={fpOpen === "imports"}
              onImportsOpen={(o) => setFpOpen(o ? "imports" : null)}
              {...(host !== null
                ? {
                    imports: (
                      <>
                        <HearingTools
                          wh={opened.wh}
                          sheets={host.sheets}
                          onSave={edit}
                          customerNo={storedInfo !== null && storedInfo.sample === undefined ? storedInfo.customerNo : null}
                          aiIssued={{ store: aiHearing.store, householdId: openedId, readOnly: storedInfo?.readOnly === true, onOpen: openHearingPanel }}
                          {...(storedInfo !== null && storedInfo.sample === undefined && !storedInfo.readOnly
                            ? {
                                // 外部AIへの提供に「同意しない」と答えた取り込みを承認した: 保存してから、正式の同意の記録に書く（0274）。
                                // 書けなくても、本体の判定は取り込んだ答えを見て渡さない（AI との共有の画面で記録し直せる）
                                onConsentRefused: (input: AiConsentInput) => {
                                  const id = storedInfo.id;
                                  void (async () => {
                                    try {
                                      if (!(await saveNow())) throw new Error("E_AI_NOT_SAVED");
                                      setAiView(await host.ai.recordConsent(id, input));
                                    } catch {
                                      say("外部AIへの提供に「同意しない」と答えたことを、同意の記録に書けませんでした。この世帯は AI と共有しません。AI との共有の画面の「同意しなかったことを記録する」で記録してください");
                                    }
                                  })();
                                },
                              }
                            : {})}
                          {...(host.hearingWeb !== undefined
                            ? {
                                webProps: {
                                  web: host.hearingWeb,
                                  office: { name: branding.name ?? "", color: usesStandardColor(branding) || branding.color === undefined ? null : checkBase(branding.color).light },
                                  templates: officeSettings.hearingTemplates ?? [],
                                  onTemplates: async (list) => {
                                    const next = withHearingTemplates(officeSettingsRef.current, list);
                                    await host.office.putDefaults(storedOfficeSettings(next, officeUnknownRef.current));
                                    putOfficeSettings(next);
                                  },
                                  persisted: storedInfo !== null && !storedInfo.readOnly,
                                  saveNow,
                                },
                              }
                            : {})}
                        />
                        <DocumentEntry
                          wh={opened.wh}
                          sample={sampleHousehold}
                          {...(storedInfo !== null ? { ai: { connected: ai.status?.enabled === true, onOpen: openAiImport } } : {})}
                          onOpen={() => {
                            setDocsInitial(undefined);
                            setDocsOpen(true);
                          }}
                          onSamples={loadDocSamples}
                        />
                      </>
                    ),
                  }
                : {})}
            />
          </>
        ) : tab === "contingency" && opened !== null ? (
          <>
            {basis !== null ? <BasisLine {...basis} /> : null}
            <ContingencyTab
              wh={opened.wh}
              host={host}
              engine={host === null ? null : (cgEngine.current ??= new ContingencyEngine({ host, web: webRef.current.web, packs: webRef.current.packs }))}
              targetAge={settings.atAge}
              onEdit={edit}
              ui={cgUi}
              onUi={setCgUi}
              {...(initial.scenario !== undefined ? { initialScenario: initial.scenario } : {})}
              office={{ premises: officeSettings.premises, scenes: officeSettings.scenes, protection: officeSettings.protection }}
              {...(initial.premiseMenu === true ? { initialPremiseMenu: true } : {})}
              plans={cgPlans}
              requestOf={cgRequestOf}
              {...(initial.cgPlan !== undefined ? { initialPlan: initial.cgPlan } : {})}
            />
          </>
        ) : tab === "report" && opened !== null && host !== null ? (
          <ReportTab
            host={host}
            wh={opened.wh}
            catalog={opened.catalog}
            band={work.band}
            base={work.base}
            selected={work.sel}
            modified={modified}
            valuesOf={(id) => valuesOf(opened.wh, work, id)}
            letterOf={(id) => ({ letter: letterOf(id), name: id === CURRENT ? "現状" : (letters.get(id)?.name ?? "") })}
            targetAge={settings.atAge}
            bsPoints={bsSettings.points}
            bsColumns={bsSettings.columns}
            moneyThree={bsSettings.moneyThree}
            extChapters={extChapters}
            extensions={activeExts}
            onSnapshot={takeSnapshot}
            {...(initial.reportMode !== undefined ? { initialMode: initial.reportMode } : {})}
          />
        ) : tab === "balance" && opened !== null ? (
          bsPlans === null || bsPlans.length === 0 || band === null || model === null ? (
            fatal === null ? <p class="loading">計算しています…</p> : null
          ) : (
            <>
              {basis !== null ? <BasisLine {...basis} /> : null}
              <BalanceTab
                model={balanceTabModel({
                  plans: bsPlans,
                  selected: letterOf(work.sel),
                  base: letterOf(work.base),
                  health: bsSettings.health,
                  guide: bsSettings.guide,
                  guideBasis: defaultGuideBasis(opened.wh.request),
                  pointDefaults: bsSettings.points,
                  columns: bsSettings.columns,
                  prevChoices: bsPrevChoices,
                  prev: bsPrevModel,
                  provisional: model.provisional,
                  who: model.who,
                  customViews: extViews,
                  ...(extHidden !== null ? { hiddenNote: extHidden } : {}),
                })}
                onCustomField={onCustomField}
                band={<PlanBand model={band} onSelect={select} onBase={setBase} onAdd={duplicate} onRemove={removePlan} />}
                onPrev={onBsPrev}
                onGuide={(g) => putBsSettings({ guide: g })}
                onHealth={(on) => putBsSettings({ health: on })}
                onColumns={(c) => putBsSettings({ columns: c })}
                onPointDefaults={(k) => putBsSettings({ points: k })}
                moneyThree={{ model: m3Model, onSettings: (x) => putBsSettings({ moneyThree: { ...bsSettingsRef.current.moneyThree, ...x } }), flash: m3Flash, nameChoices: MONEY_THREE_NAME_CHOICES }}
                officeMarks={officeMarks}
                initial={{ ...(initial.bsView !== undefined ? { view: initial.bsView } : {}), ...(initial.bsYear !== undefined ? { year: initial.bsYear } : {}), ...(initial.bsOpen !== undefined ? { open: initial.bsOpen } : {}), ...(initial.bsTable === true ? { table: true } : {}), ...(initial.bsSettings === true ? { settings: true } : {}) }}
              />
            </>
          )
        ) : tab === "rental" && opened !== null && hasRental ? (
          rentalModel === null || band === null ? (
            fatal === null ? <p class="loading">計算しています…</p> : null
          ) : (
            <>
              {basis !== null ? <BasisLine {...basis} /> : null}
              <RentalTab
                model={rentalModel}
                band={<PlanBand model={band} onSelect={select} onBase={setBase} onAdd={duplicate} onRemove={removePlan} />}
                onView={(view) => setRentalUi({ view, year: null })}
                onYear={(year) => setRentalUi((u) => ({ ...u, view: rentalModel.selected, year }))}
                onSalePlan={salePlan}
              />
            </>
          )
        ) : model === null || opened === null || band === null ? (
          fatal === null ? <p class="loading">計算しています…</p> : null
        ) : (
          <div class="main-stack">
            {basis !== null ? <BasisLine {...basis} /> : null}
            <ChartPip head={<ResultVerdictView model={verdictView ?? model.result} />} extra={MAIN_PIP_EXTRA}>
              {(height) => (
                <PipResult
                  model={chartModel ?? model}
                  multi={multiHidden}
                  provisional={model.provisional}
                  mode={chartMode}
                  layout={settings.layout}
                  explain={explain !== null && explainStep !== null ? { model: explain, step: explainStep } : null}
                  ageMark={ageMark}
                  pinnedYear={pinnedYear}
                  onSelectYear={pinYear}
                  height={height}
                />
              )}
            </ChartPip>
            {/* ① 案の帯 */}
            <PlanBand
              model={band}
              lineMarks={settings.layout === "all" && explainStep === null}
              onSelect={select}
              onBase={setBase}
              onAdd={duplicate}
              {...(explainStep === null ? { onRemove: removePlan } : {})}
              links={
                <span class="band-links">
                  <button type="button" class="link-btn" aria-expanded={panel === "list"} onClick={() => setPanel(panel === "list" ? null : "list")} data-open-list>
                    一覧から選ぶ（{opened.wh.proposals.length}）
                  </button>
                  <button type="button" class="link-btn" aria-expanded={panel === "compare"} onClick={() => setPanel(panel === "compare" ? null : "compare")} data-open-compare>
                    比較の表を見る
                  </button>
                </span>
              }
            />
            {storedInfo !== null && ai.view !== null ? <AiCandidates candidates={ai.view.candidates} wh={opened.wh} catalog={opened.catalog} onAccept={acceptCandidate} onReject={rejectCandidate} /> : null}
            {storedInfo !== null && ai.view !== null && (ai.view.displayProposals ?? []).length > 0 ? (
              <AiDisplayProposals
                candidates={ai.view.displayProposals ?? []}
                state={{ display: disp, itemChoice: opened.wh.itemChoice, office: officeDisp }}
                blocked={storedInfo.readOnly ? "この世帯は閲覧だけで開いているので、反映できません（捨てることはできます）。" : null}
                onApply={applyDisplayProposal}
                onDiscard={discardDisplayProposal}
              />
            ) : null}
            {panel === "list" ? <PlanList wh={opened.wh} catalog={opened.catalog} letters={letters} band={work.band} stored={storedInfo !== null} onBand={toggleBand} onEdit={(w) => setPlans(w)} onReflect={reflect}
                  onOpenInput={(id) => {
                    selectInputPlan(id);
                    setPanel(null);
                    setTab("input");
                  }}
                  onShowReview={showReview}
                  onClose={() => setPanel(null)}
                /> : null}
            {panel === "compare" ? (
              <CompareCard title={`プランの比較（${slots.length}つ。基準: ${planLabel(letterOf(work.base))}）`} note={compareModel === null ? "計算しています…" : "帯に並べたプランの主な数字。差はいつも「そのプラン−基準」"} onClose={() => setPanel(null)}>
                {compareModel !== null ? <CompareTable model={compareModel} /> : null}
              </CompareCard>
            ) : null}
            {/* ② グラフ */}
            <ResultCard
              model={chartModel ?? model}
              multi={multiHidden}
              verdict={verdictView ?? model.result}
              provisional={model.provisional}
              mode={chartMode}
              onMode={setChartMode}
              layout={settings.layout}
              explain={explain !== null && explainStep !== null ? { model: explain, step: explainStep } : null}
              onExplain={setExplainStep}
              showExplain={showsMode(officeSettings, "explain")}
              onMonteCarlo={mcAvailable ? openMonteCarlo : null}
              ageMark={ageMark}
              pinnedYear={pinnedYear}
              onSelectYear={pinYear}
              {...(locked === null ? { onBand } : { bandLock: bandLockNote(work) ?? locked })}
              {...(investModel !== null && explain === null && !multiView
                ? {
                    bar: (
                      <InvestBar
                        invest={investModel}
                        canBreakdown={investModel.breakdown !== null}
                        onBreakdown={(on) => putSettings({ invBreakdown: on })}
                        onPeriods={(on) => putSettings({ invPeriods: on })}
                        stressOn={stressOn}
                        onStress={toggleStress}
                        onStressLine={(k) => setStressHidden((h) => (h.includes(k) ? h.filter((x) => x !== k) : [...h, k]))}
                        stressNote={wording.note("result:invest/stressNote")}
                      />
                    ),
                    ...(donut !== null ? { after: donut } : {}),
                  }
                : {})}
              tools={
                <button type="button" class="set-btn" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)} data-settings-open>
                  表示の設定{settings.metrics.length > 0 ? <span class="memo-n">{settings.metrics.length}</span> : null}
                </button>
              }
              below={
                <>
                  {settingsOpen ? (
                    <DisplaySettingsPanel
                      value={settings}
                      feeAvailable={hasAdvisoryFee(opened.wh.request)}
                      firstAge={firstAgeOf(opened.wh.request)}
                      office={officeMarks}
                      onChange={(s) =>
                        history.track(() => {
                          putShown((c) => ({ ...c, result: s }));
                          // FP顧問料の一文の枠（alt）を足す・外す
                          putWork(workRef.current, openedRef.current, "set");
                        })
                      }
                      onClose={() => setSettingsOpen(false)}
                    />
                  ) : null}
                  {model.fee !== null ? <FeeNote model={model.fee} /> : null}
                  {pensionNotices(opened.wh).map((t) => (
                    <div class="fee-note input-notice" key={t} role="note" data-input-notice>
                      <span class="fee-tag">入力の確認</span>
                      <span>{t}</span>
                    </div>
                  ))}
                  <EndYearNote wh={opened.wh} onFix={edit} />
                  {/* 計算のお知らせとポイントは、閉じているとき控えめな1行に並べる（0064・0074 の追記） */}
                  <div class="result-quiet">
                    <CalcNotices rows={calcNotices} onOpenCard={openCard} {...(initial.notices === true ? { initialOpen: true } : {})} />
                    {selReq !== null ? <Insights req={selReq} result={selRes} months={bsSettings.moneyThree.months} inheritance={insightInheritance} computeOne={computeOne} onYear={pinYear} /> : null}
                  </div>
                </>
              }
            />
            {mc !== null ? <MonteCarloView model={mc} age={mcPick.age} threshold={mcPick.threshold} onAge={(age) => putMcPick({ ...mcPick, age })} onThreshold={(threshold) => putMcPick({ ...mcPick, threshold })} onClose={closeMonteCarlo} /> : null}
            {/* ③ 対策 */}
            <LeverCard
              selected={names.selected}
              baseLetter={letterOf(work.base)}
              locked={locked}
              modified={modified.has(work.sel)}
              levers={leverRows}
              fee={feeToggle}
              fixedRows={fixedRows}
              onSlide={slide}
              onRemove={(k) => removeItem(opened, `lever:${k}`)}
              onRelease={release}
              onReset={resetDraft}
              onOverwrite={work.sel !== CURRENT ? overwrite : null}
              onSaveNew={saveNew}
              onOpenInput={
                work.sel !== CURRENT
                  ? () => {
                      selectInputPlan(work.sel);
                      setTab("input");
                    }
                  : null
              }
              suggested={planInfo.suggested}
              changes={planInfo.changes}
              openChanges={leverReview}
              onAck={work.sel !== CURRENT && !modified.has(work.sel) ? (k) => setPlans(acknowledge(opened.wh, opened.catalog, work.sel, k)) : null}
              onDrop={work.sel !== CURRENT && !modified.has(work.sel) ? (k) => setPlans(dropChange(opened.wh, opened.catalog, work.sel, k)) : null}
              {...(initial.save === true ? { initialSave: true } : {})}
              {...(selReq !== null && model !== null && (selReq.input.household.accounts ?? []).length > 0
                ? {
                    extra: (
                      <DrawdownCalc
                        key={work.sel}
                        req={selReq}
                        years={model.chart.years}
                        compute={computeOne}
                        locked={locked !== null}
                        inPlan={(k) => shownSet.has(k)}
                        {...(initial.calc === true ? { initialOpen: true } : {})}
                        onUse={(d) => {
                          const key = d.method === "fixed" ? "inv:wAmt" : "inv:wRate";
                          setShown((s) => [...new Set([...s, key, "inv:wStart"])]);
                          setValue("inv:wStart", d.startAge, "slide");
                          setValue(key, d.value, "release");
                        }}
                      />
                    ),
                  }
                : {})}
              addRow={
                <div class="add-row">
                  {menuOpen ? (
                    <ItemMenu
                      catalog={opened.catalog}
                      shown={levView !== null ? visibleKeys(levView) : shownSet}
                      fixed={levView?.fixed ?? new Set<string>()}
                      onPick={(k) => {
                        setShown((s) => [...s, k]);
                        setMenuOpen(false);
                      }}
                      onClose={() => setMenuOpen(false)}
                    />
                  ) : (
                    <button type="button" class="add-item-btn" onClick={() => setMenuOpen(true)} data-add-item>
                      ＋ 動かす項目を追加
                    </button>
                  )}
                </div>
              }
            >
              {addedRows}
            </LeverCard>
            {/* 夢と予定（対策のすぐ下。夢・支払い・受け取りの予定と、1件ずつのチェックの入れ外し〔保存しない〕。0044・0103） */}
            {bigMoney !== null ? <BigMoneyCard model={bigMoney} notes={model.childRepaid} onPick={(r, inc) => putRowsView(pickRow(viewRef.current, r, inc))} /> : null}
            {/* ④ 生涯キャッシュフロー表 */}
            {table !== null ? (
              <CashflowTable
                model={table}
                selectedYear={pinnedYear}
                onSelectYear={setSelectedYear}
                onEvidence={(r, y) => void showEvidence(r, y)}
                corner={`${planLabel(letterOf(tKey))}「${letters.get(tKey)?.name ?? ""}」`}
                scrollNonce={scrollNonce}
                controls={{
                  plans: slots.map((id) => ({ key: letterOf(id), letter: letterOf(id) })),
                  shown: letterOf(tKey),
                  onShow: (l) => {
                    const id = slotOfLetter(letters, slots, l);
                    setTableKey(id === undefined || id === work.sel ? null : id);
                  },
                  diff: { on: showDiff, disabled: tKey === work.base, label: tKey === work.base ? "差を表示（基準のプランを表示中）" : `差を表示（${letterOf(tKey)}−${letterOf(work.base)}）` },
                  onDiff: setShowDiff,
                }}
              />
            ) : null}
            <div class="foot footnote">
              <span>{sampleHousehold ? "架空の見本の世帯を" : "入力した世帯を"}、ファイナンシアの計算エンジン（開発版）で計算した結果です。制度データには原本での確認待ちの行があります。</span>
              {import.meta.env.DEV ? (
                <span class="perf">
                  計算の速さ: 先出し {last !== undefined ? `${last.ms.toFixed(0)}ms` : "—"}／正の計算 {lastCanon !== undefined ? `${lastCanon.ms.toFixed(0)}ms（本体 ${lastCanon.hostMs?.toFixed(0) ?? "—"}ms）` : "—"}／{host?.kind}
                </span>
              ) : null}
            </div>
          </div>
        )}
      </main>
      {notice !== null ? (
        <div class="toast on" role="status">
          {notice.text}
          {notice.undo ? (
            <button type="button" class="toast-act" onClick={() => undoController.run("undo")} data-toast-undo>
              元に戻す
            </button>
          ) : null}
        </div>
      ) : null}
      {memoOpen && opened !== null ? (
        <MemoDrawer
          wh={opened.wh}
          onEdit={edit}
          onClose={() => setMemoOpen(false)}
          me={officeMe}
          names={officeNamesOfMembers}
        />
      ) : null}
      {evidence !== null ? <EvidencePanel state={evidence} onClose={() => setEvidence(null)} /> : null}
      {hearingPanel && host !== null ? (
        <AiHearingPanel
          store={aiHearing.store}
          web={host.hearingWeb ?? null}
          officeName={branding.name ?? ""}
          opened={storedInfo !== null && storedInfo.sample === undefined ? { id: storedInfo.id, customerNo: storedInfo.customerNo, readOnly: storedInfo.readOnly } : null}
          onEntry={aiHearing.putEntry}
          onAssignOpened={async (rid) => (storedInfo === null ? false : aiHearing.assign(rid, storedInfo.id, storedInfo.customerNo))}
          onCreate={async (rid) => {
            // 新しい世帯を作って開き、その世帯に結びつける（開いた世帯へ移る）。取り込みは、その世帯の「発行した URL」で
            if (!(await open(BLANK))) return "新しい世帯を作るのをやめました";
            await persistCurrent();
            const sr = storedRef.current;
            if (sr === null) return "新しい世帯を作れませんでした";
            const moved = await aiHearing.assign(rid, sr.id, sr.customerNo);
            setHearingPanel(false);
            setFpOpen("imports");
            return moved ? null : "新しい世帯を作りました。依頼は、世帯を保存できたら「発行した URL」に移ります";
          }}
          onOpenHousehold={(id) => {
            setHearingPanel(false);
            void guard(() => openStored(id), openMessage);
          }}
          onClose={() => setHearingPanel(false)}
        />
      ) : null}
      {hhCands !== null && host !== null ? <AiHouseholdCandidates candidates={hhCands} check={checkHouseholdCandidate} onCreate={createFromCandidate} onDiscard={discardHouseholdCandidate} onClose={() => setHhCands(null)} /> : null}
      {aiPanel === "connector" && host !== null ? <AiConnectorPanel ai={host.ai} status={ai.status} onStatus={ai.setStatus} onChanged={() => void ai.refresh()} onClose={() => setAiPanel(null)} /> : null}
      {aiPanel === "share" && host !== null && storedInfo !== null ? (
        <AiSharePanel
          ai={host.ai}
          householdId={storedInfo.id}
          customerNo={storedInfo.customerNo}
          status={ai.status}
          view={ai.view}
          onView={(v) => {
            ai.setView(v);
            void ai.refresh();
          }}
          onOpenConnector={() => setAiPanel("connector")}
          onClose={() => setAiPanel(null)}
          combinedBs={combinedBsShared(activeExts, opened?.wh.extValues)}
        />
      ) : null}
      {docsOpen && opened !== null ? <DocumentReview wh={opened.wh} calc={docCalc} onChange={onDocChange} onClose={() => setDocsOpen(false)} {...(docsInitial !== undefined ? { initial: docsInitial } : {})} /> : null}
      {docStart !== null && opened !== null ? (
        <DocumentStart
          wh={opened.wh}
          start={docStart}
          onReview={() => {
            setDocStart(null);
            setDocsInitial(undefined);
            setDocsOpen(true);
          }}
          {...(storedInfo !== null
            ? {
                ai: {
                  connected: ai.status?.enabled === true,
                  onOpen: () => {
                    setDocStart(null);
                    openAiImport();
                  },
                },
              }
            : {})}
          {...(sampleHousehold
            ? {
                onSamples: () => {
                  setDocStart(null);
                  loadDocSamples();
                },
              }
            : {})}
          onClose={() => setDocStart(null)}
        />
      ) : null}
      {feedbackOpen ? (
        <FeedbackPanel
          receipts={noticeLocal.receipts}
          template={FEEDBACK_FORM}
          appVersion={APP_VERSION}
          os={osName()}
          onSend={async (code) => {
            updateLocal((st) => ({ ...st, receipts: addReceipt(st.receipts, { code, on: localDate() }) }));
            if (host === null) throw "E_NO_HOST";
            await host.notices.openForm(code);
          }}
          onAdd={(code) => updateLocal((st) => ({ ...st, receipts: addReceipt(st.receipts, { code, on: localDate(), manual: true }) }))}
          onWrite={(code) => {
            setFeedbackOpen(false);
            setReportConfirm({ source: "fp", code });
          }}
          onCopy={host !== null ? (code) => host.notices.copy(code) : undefined}
          onClose={() => setFeedbackOpen(false)}
          errorLog={
            host?.errors !== undefined
              ? { load: () => host.errors!.get(utcOffsetMinutes()), clear: () => host.errors!.clear(), copy: host.kind === "tauri" ? () => host.errors!.copy() : undefined }
              : undefined
          }
        />
      ) : null}
      {reportConfirm !== null ? (
        <ReportConfirm
          key={reportConfirm.source === "ai" ? reportConfirm.candidate.candidateId : reportConfirm.code}
          source={reportConfirm.source}
          code={reportConfirm.code}
          appVersion={APP_VERSION}
          os={osName()}
          initialItems={reportConfirm.source === "ai" ? reportConfirm.candidate.items.map(itemFromAi) : [{ kind: "bug", screen: "その他・分からない", text: "" }]}
          connector={reportConfirm.source === "ai" ? (reportConfirm.candidate.connector ?? null) : null}
          receivedAt={reportConfirm.source === "ai" ? reportConfirm.candidate.receivedAt : undefined}
          onSend={(d) => sendIssueReport(d, reportConfirm.source === "ai" ? reportConfirm.candidate.candidateId : null)}
          onDiscard={
            reportConfirm.source === "ai" && host?.ai.takeIssueReport !== undefined
              ? async () => {
                  await host.ai.takeIssueReport!(reportConfirm.candidate.candidateId);
                }
              : undefined
          }
          onClose={() => setReportConfirm(null)}
        />
      ) : null}
      {officeSettingsOpen !== false && officeLoaded && host !== null ? (
        <OfficeSettingsPanel
          value={officeSettings}
          keptSamples={featureSetEdits}
          shared={officeStatus?.state === "member"}
          {...(typeof officeSettingsOpen === "string" ? { initialPage: officeSettingsOpen } : {})}
          onSave={async (draft) => {
            // 全部の画面をまとめて保存する（0261）。推定の値（0111）が変わったときは、推定の目安と計算の要求に入れて、開いている世帯を計算し直す。
            // 削除したアプリの見本（パネルの画面には無い欄。0247 の 2026-12-03 の追記）は、パネルを開いた後に変わっていても今の値を残す
            const { removedSamples: _drafted, ...rest } = draft;
            void _drafted;
            const removedNow = officeSettingsRef.current.removedSamples;
            const v: OfficeSettings = removedNow !== undefined ? { ...rest, removedSamples: removedNow } : rest;
            const estimatesChanged = JSON.stringify(v.estimates ?? null) !== JSON.stringify(officeSettingsRef.current.estimates ?? null);
            await host.office.putDefaults(storedOfficeSettings(v, officeUnknownRef.current));
            putOfficeSettings(v);
            if (estimatesChanged) {
              reqCache.current.clear();
              putWorkRaw(workRef.current, openedRef.current, "set");
            }
          }}
          onClose={() => {
            setOfficeSettingsOpen(false);
            setBrandingPreview(null);
          }}
          branding={{
            value: branding,
            onPreview: setBrandingPreview,
            onSave: async (b) => {
              // 画面の明るさ（個別のカスタマイズで入れた値）は今の値を持ち越す
              const { appearance: _a, ...rest } = b;
              void _a;
              const cur = brandingRef.current.appearance;
              const saved = readBranding(await host.office.putBranding({ ...rest, ...(cur !== undefined ? { appearance: cur } : {}) } as unknown as Record<string, unknown>));
              putBranding(saved);
              setBrandingPreview(null);
              return saved;
            },
            onPickLogo: async () => {
              const v = await host.office.pickLogo();
              return v === null ? null : (readBranding({ logo: v }).logo ?? null);
            },
          }}
          estimates={{
            preview: (before, after) =>
            previewOfficeChange(
              {
                open: (id) => host.openHousehold(id),
                compute: async (reqs) => {
                  const res = await host.compute(reqs.map((r, i) => ({ id: `preview${i}`, rev: 1, request: JSON.stringify(r) })));
                  return reqs.map((_, i) => {
                    const r = res.slots[`preview${i}`]?.result;
                    return r === undefined || isEngineError(r) ? null : r;
                  });
                },
              },
              before,
              after,
            ),
          }}
          {...(host.custom !== undefined ? { custom: { host: host.custom, status: customTexts, onStatus: setCustomTexts, terms: customTerms, fields: customFields, onKindStatus: putCustomStatus } } : {})}
          display={{
            candidates: displayCands,
            // 反映する（0215）: 確かめ直した値をその設定だけに書き、前の値を残して、すぐ事務所データに保存する。保存してから承認待ちから外す
            onApply: async (candidate, id, value) => {
              const next = applyDisplayValue(officeSettingsRef.current, id, value, new Date().toISOString(), "ai");
              if (next === null) throw "E_DISPLAY_PROPOSAL_INVALID";
              if (next !== officeSettingsRef.current) {
                await host.office.putDefaults(storedOfficeSettings(next, officeUnknownRef.current));
                putOfficeSettings(next);
              }
              setDisplayCands(await host.ai.takeDisplayChange(candidate, id));
              void ai.refresh();
              return next;
            },
            onDiscard: async (candidate, id) => {
              setDisplayCands(await host.ai.takeDisplayChange(candidate, id));
              void ai.refresh();
            },
            onRestore: async (id, index) => {
              const next = restoreDisplayValue(officeSettingsRef.current, id, index, new Date().toISOString());
              if (next === null) throw "E_DISPLAY_HISTORY_UNKNOWN";
              if (next !== officeSettingsRef.current) {
                await host.office.putDefaults(storedOfficeSettings(next, officeUnknownRef.current));
                putOfficeSettings(next);
              }
              return next;
            },
          }}
          hearingTemplates={{
            candidates: hearingTemplateCands,
            // ひな形として保存する（0222）: 事務所のひな形と同じ形（templateForSave）にそろえ、同じ名前は置き換えて、すぐ事務所データに保存する。保存してから承認待ちから外す
            onSave: async (candidate, name, sel) => {
              const cur = officeSettingsRef.current;
              const list = [...(cur.hearingTemplates ?? []).filter((t) => t.name !== name), { name, selection: templateForSave(sel, name) }];
              if (list.length > TEMPLATE_MAX) throw "E_HEARING_TEMPLATES_FULL";
              const next = withHearingTemplates(cur, list);
              await host.office.putDefaults(storedOfficeSettings(next, officeUnknownRef.current));
              putOfficeSettings(next);
              if (host.ai.takeHearingTemplate !== undefined) setHearingTemplateCands(await host.ai.takeHearingTemplate(candidate));
              void ai.refresh();
              return next;
            },
            onDiscard: async (candidate) => {
              if (host.ai.takeHearingTemplate !== undefined) setHearingTemplateCands(await host.ai.takeHearingTemplate(candidate));
              void ai.refresh();
            },
          }}
          features={featureStatus}
          onAddCode={async (code) => {
            const st = await host.office.addFeatureCode(code);
            putFeatureStatus(st);
            // 事務所の既定値の印（features.combinedBs）はここでは書かない。新しく使えるようになった機能は、パネルが下書きに印を付け、
            // FP が下の「保存」を押したときに事務所データに入る（0261 の追記 2026-11-30。前は入れたときに自動で保存していた）
            return st;
          }}
          onRemoveCode={async (ref) => {
            const st = await host.office.removeFeatureCode(ref);
            putFeatureStatus(st);
            return st;
          }}
          onDismissNotice={async (ref) => {
            const st = await host.office.dismissFeatureNotice(ref);
            putFeatureStatus(st);
            return st;
          }}
          onCheckCodes={async () => {
            const st = await host.office.checkFeatureCodes();
            putFeatureStatus(st);
            // 確かめは本体の裏で行う（結果は少しあとに読み直す）
            setTimeout(() => void host.office.featureStatus().then(putFeatureStatus, () => undefined), 3000);
            return st;
          }}
          onDecideCandidate={async (id, accept) => {
            const st = await host.office.decideFeatureCandidate(id, accept);
            putFeatureStatus(st);
            void ai.refresh();
            // AIからの候補を入れたときも、印は書かない（コードを入れ口から入れたときと同じ。下書きの印を「保存」で入れる）
            return st;
          }}
        />
      ) : null}
      {officeOpen && host !== null ? (
        <OfficePanel
          office={host.office}
          status={officeStatus}
          onStatus={setOfficeStatus}
          onHouseholdsChanged={() => {
            void refreshStore();
            // 世帯を共有フォルダへ移した: 開いていた世帯は、移した先から開き直す
            const sr = storedRef.current;
            if (sr !== null) void openStored(sr.id).catch((e: unknown) => setHhError(openMessage(codeOf(e))));
          }}
          onRecovery={() => setRecovery("first")}
          onStorage={() => {
            setOfficeOpen(false);
            setStorageOpen("default");
          }}
          onClose={() => {
            setOfficeOpen(false);
            void refreshStore();
          }}
        />
      ) : null}
      {storageOpen !== null && host !== null ? (
        <StoragePanel
          office={host.office}
          status={officeStatus}
          storeStatus={storeStatus}
          notices={storageNotices}
          focus={storageOpen === "open" ? "open" : null}
          onStatus={setOfficeStatus}
          onHouseholdsChanged={() => {
            void refreshStore();
            // 世帯を同期フォルダへ移した・この PC の中へ戻した: 開いていた世帯は、移した先から開き直す
            const sr = storedRef.current;
            if (sr !== null) void openStored(sr.id).catch((e: unknown) => setHhError(openMessage(codeOf(e))));
          }}
          onRecovery={() => setRecovery("manage")}
          onOffice={() => {
            setStorageOpen(null);
            setOfficeOpen(true);
          }}
          {...(host.store.officeBackups !== undefined
            ? {
                onBackups: () => {
                  setStorageOpen(null);
                  setBackupsOpen(true);
                },
              }
            : {})}
          onClose={() => {
            setStorageOpen(null);
            void refreshStore();
          }}
        />
      ) : null}
      {backupsOpen && host !== null ? (
        <BackupPanel
          store={host.store}
          onRestored={() => {
            // 事務所データを戻した: 世帯の一覧・事務所の既定値を読み直し、開いていた世帯は開き直す（本体は開いた状態を作り直す）
            void refreshStore();
            const sr = storedRef.current;
            if (sr !== null) void openStored(sr.id).catch((e: unknown) => setHhError(openMessage(codeOf(e))));
          }}
          onClose={() => {
            setBackupsOpen(false);
            void refreshStore();
          }}
        />
      ) : null}
      {fork !== null && host !== null ? (
        <ForkPanel
          customerNo={storedList.find((h) => h.id === fork.id)?.customerNo ?? storedInfo?.customerNo ?? ""}
          sampleName={storedSamples.find((h) => h.id === fork.id)?.sample?.name ?? (storedInfo?.id === fork.id ? storedInfo.sample?.name : undefined)}
          info={fork.info}
          busy={fork.busy}
          error={fork.error}
          onChoose={(c) => void chooseFork(c)}
          onSyncCopies={(adopt) => void chooseSyncCopies(adopt)}
          onClose={() => setFork(null)}
        />
      ) : null}
      {prevOffer !== null && host !== null ? (
        <PreviousPanel
          customerNo={storedList.find((h) => h.id === prevOffer.id)?.customerNo ?? ""}
          reason={openMessage(prevOffer.code)}
          info={prevOffer.info}
          busy={prevOffer.busy}
          error={prevOffer.error}
          onOpen={() => void openPrevious()}
          onClose={() => setPrevOffer(null)}
        />
      ) : null}
      {recovery !== null && host !== null ? (
        <RecoveryPanel
          mode={recovery}
          store={host.store}
          status={storeStatus}
          shared={officeStatus?.state === "member"}
          personal={officeStatus?.state === "member" && officeStatus.usage === "personal"}
          onOpenSync={() => {
            setRecovery(null);
            setStorageOpen("open");
          }}
          onStorage={() => {
            setRecovery(null);
            setStorageOpen("default");
          }}
          onOffice={() => {
            setRecovery(null);
            openOffice();
          }}
          onStatus={(st) => {
            setStoreStatus(st);
            // 事務所の復元キーを保管した・試して通った: 止めていた共有の操作の表示を戻す（0023 の5）
            void host.office.status().then(setOfficeStatus, () => undefined);
            if (recovery === "restore" && st.state === "ready") {
              setRecovery(null);
              void refreshStore();
            }
          }}
          onClose={() => setRecovery(null)}
        />
      ) : null}
      {bandDrop !== null ? <BandDropDialog removal={bandDrop} onChoose={chooseBandDrop} /> : null}
      {sampleReset !== null ? <SampleResetDialog name={sampleReset.item.name} own={sampleReset.item.kind === "own"} busy={sampleReset.busy} error={sampleReset.error} onChoose={(c) => void chooseSampleReset(c)} /> : null}
      {sampleSetInitial !== null ? <SampleSetInitialDialog name={sampleSetInitial.item.name} busy={sampleSetInitial.busy} error={sampleSetInitial.error} onChoose={(c) => void chooseSampleSetInitial(c)} /> : null}
      {sampleExists !== null ? <SampleExistsDialog name={sampleExists.name} by={sampleExists.by} busy={sampleExists.busy} error={sampleExists.error} onChoose={(c) => void chooseSampleExists(c)} /> : null}
      {leaveDrafts !== null ? <DraftsLeaveDialog names={leaveDrafts.names} action={leaveDrafts.action} onChoose={(c) => draftsAnswer.current?.(c)} /> : null}
      {leave !== null ? (
        <LeaveDialog
          customerNo={storedInfo?.customerNo ?? ""}
          {...(sampleItem !== null ? { label: `見本「${sampleItem.name}」` } : {})}
          {...(storedInfo === null && samplePending !== null ? { discardNote: "見本は元の中身のままです" } : {})}
          code={leave.code}
          action={leave.action}
          busy={leave.busy}
          error={leave.error}
          message={storeMessage}
          onChoose={(c) => leaveAnswer.current?.(c)}
        />
      ) : null}
      {devKeys ? (
        <span class="dev-keys" aria-label="開発用のビルドです。鍵を OS の保管庫ではなく、開発用のデータフォルダのファイルに置いています。本物の顧客データに使わないでください" data-keystore-dev>
          開発用・鍵はファイル
        </span>
      ) : null}
    </div>
    </OfficeFieldsContext.Provider>
    </OfficeNamesContext.Provider>
    </OfficeTextsContext.Provider>
  );
}

/** 画面の確かめ用（開発用のサーバーだけ）: #items=loan,rate,shift,mix,surplus で、よく使う項目を対策に足す */
function devItems(cat: Catalog, kinds: string[]): string[] {
  const out: string[] = [];
  for (const k of kinds) {
    const it = cat.items.find((x) => (k === "loan" ? /^loan:.*:(principal|prepay)$/.test(x.key) : k === "rate" ? /^loan:.*:rate$/.test(x.key) : k === "shift" ? x.key === "rates:shift" : k === "mix" ? x.key.startsWith("mix:") && x.control.kind === "mix" && x.control.accountKind !== "deposit" : k === "surplus" ? x.key === "surplus:ratio" : false));
    if (it !== undefined) out.push(it.key);
  }
  return out;
}

/** 画面の確かめ用（開発用のサーバーだけ。#seed=plans）: 見本の案を5つ作る（借入・金利・配分・働き方・金利の上昇） */
function seedPlans(o: Opened, first: Values): { wh: WorkingHousehold; ids: string[]; keys: string[] } {
  const cat = o.catalog;
  const find = (re: RegExp) => cat.items.find((x) => re.test(x.key));
  const loan = find(/^loan:.*:(principal|prepay)$/);
  const rate = find(/^loan:.*:rate$/);
  const shift = cat.byKey.get("rates:shift");
  const mix = cat.items.find((x) => x.key.startsWith("mix:") && x.control.kind === "mix" && x.control.accountKind !== "deposit") ?? cat.items.find((x) => x.key.startsWith("mix:"));
  let wh = o.wh;
  const ids: string[] = [];
  const save = (name: string, values: Values, base: string | null, tags: string[]) => {
    const r = savePlan(wh, cat, { name, tags, base, values: normalizeValues(values, base === null ? {} : effectiveValues(wh, base), wh, cat), now: nowIso() });
    wh = r.wh;
    ids.push(r.id);
    return r.id;
  };
  const loanValue = loan === undefined ? {} : { [loan.key]: loan.key.endsWith(":prepay") ? 5_000_000 : (loan.read(wh) as number) - 5_000_000 };
  const b = save("プランB 借入を500万円減らす", { ...first, ...loanValue }, null, ["住宅"]);
  const r0 = rate?.read(wh);
  save("プランC プランB＋金利が0.5%上がる", { ...first, ...loanValue, ...(rate !== undefined && typeof r0 === "string" ? { [rate.key]: addRate(r0, "0.005") } : {}) }, b, ["住宅"]);
  save("プランD NISAを株式80%で", { ...first, ...(mix !== undefined ? { [mix.key]: mixFromBuckets(undefined, 80, 10) } : {}) }, null, ["運用"]);
  save("プランE 70歳まで働く", { ...first, "lever:retireAge": 70, "lever:pensionAge": 70 }, null, ["老後"]);
  save("プランF 変動金利が2030年から1%上がる", { ...first, ...(shift !== undefined ? { [shift.key]: { add: "0.01", from: "2030-01" } } : {}) }, null, ["住宅"]);
  return { wh, ids, keys: [loan?.key, rate?.key, shift?.key, mix?.key].filter((x): x is string => x !== undefined) };
}
