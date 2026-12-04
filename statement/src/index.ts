// 明細の取り込みと仕分けの部品の入口（0034）。アプリの画面からは、ここの関数だけを呼ぶ。
//   読む: readStatement … CSV・文字の入った PDF を「欄の表」にし、列の対応付けで明細の行にする（番号らしき数字は読んだ時点で消す）
//     写真・スクショ・画像だけの PDF は createImageReader・createPdfScanReader（文字を読む関数はアプリ本体の命令を外から渡す。0221）
//   記録: createImport・readLog … 世帯ファイルの本文の区画 statements に持つ形（元のファイルは持たない）
//   仕分け: classify … 辞書（同梱・事務所で覚えた）・世帯の決まり・働き方で、項目・区分・迷う印を付ける
//   数: summarize … 基本生活費の内訳ごとの月平均（使った日で数える）・一時的支出・参考の値・注意
//   候補: buildCandidates・applyCandidates … 0008 の候補の形にし、FP が承認したものを世帯に入れる
//   迷う行: reviewList・applyDecisions・learnFromDecisions・addRule
//   確認シート: createMarkSheet・readMarkSheet … 迷う行を表計算のファイルに書き出し（店単位で答えられる同じ店の行は planMarkSheet で1行にまとめる）、
//     お客さまが付けた印を決めたことの候補として読む
//     （土台はヒアリングシートと同じ xlsx/ の部品。依頼の記録は addRequest・addReceipt で区画 statements の requests に残す）
// ファイルを開くダイアログ・大きさの確かめ・事務所データ（覚えた辞書・覚えた形）の保存はアプリ本体が受け持つ
export { applyCandidates, buildCandidates, DURABLE_EVERY_YEARS, DURABLE_LABEL, LIVING_DROP_RATIO, type Box, type CandidateHousehold, type CandidateOptions, type LivingExpenseLike, type PeriodicExpenseLike, type StatementCandidate } from "./candidates.ts";
export { BUILTIN, BUILTIN_VERSION, CARD_ISSUERS, GENERIC_CARD_PAYMENT, type BuiltinEntry, type BuiltinFlag } from "./classify/builtin.ts";
export { CATEGORIES, CATEGORY_IDS, categoryInfo, isCategory, LEGACY_LIVING_SPLIT, LIVING_LABELS, LIVING_ORDER, periodicRowOf, UNKNOWN_LIVING, type CategoryInfo, type CurrentLivingCategory, type LegacyLivingCategory, type LivingCategory, type StatementCategory } from "./classify/categories.ts";
export { ACCOUNT_GAP_DAYS, ANNUAL_MIN, classify, countDays, DURABLE_MIN, periodGaps, YEAR_DAYS, FLAG_LABELS, HIGH_AMOUNT, includedImports, REFUND_WINDOW_DAYS, REVIEW_FLAGS, type AnnualInfo, type ClassifiedRow, type ClassifyContext, type Flag } from "./classify/classify.ts";
export { forgetEntry, keepEntry, learnEntry, lookup, lookupBuiltin, lookupSourceCategory, MAX_DICTIONARY, MAX_FROM, mergeEntries, officeIndex, readEntry, type DictionaryEntry, type Match } from "./classify/dictionary.ts";
export { BUCKET_LABELS, BUCKETS_BY_STYLE, bucketsOf, memberStyles, parseShare, splitByShare, WORK_STYLE_LABELS, workStyleAt, type Bucket, type HouseholdLike, type WorkStyle } from "./classify/work.ts";
export { issue, type Issue, type IssueCode, type IssueLevel } from "./issues.ts";
export {
  addReceipt,
  addRequest,
  createImport,
  defaultPeriod,
  estimatePeriod,
  outsideRows,
  periodDays,
  suggestImportPeriod,
  wholeMonths,
  type PeriodBasis,
  SAME_STATEMENT_MIN_ROWS,
  SAME_STATEMENT_RATIO,
  sameAsOtherAccount,
  type SameStatement,
  emptyLog,
  MAX_REQUEST_ENTRIES,
  MAX_REQUEST_ROWS,
  MAX_REQUESTS,
  MAX_ROWS_PER_HOUSEHOLD,
  readLog,
  STATEMENT_LOG_VERSION,
  type FileMark,
  type HouseholdRule,
  type StatementAccount,
  type StatementApplication,
  type StatementImport,
  type StatementLog,
  type StatementReceipt,
  type StatementRequest,
  type StatementRow,
} from "./log.ts";
export { displayMerchant, MAX_KEY, merchantKey } from "./merchant.ts";
export {
  boxesToItems,
  CONF_MIN,
  createEditedReader,
  createImageReader,
  createPdfScanReader,
  fixDigits,
  findTotals,
  imageType,
  lineUncertain,
  MAX_SCAN_PAGES,
  mergeDigits,
  OCR_MESSAGES,
  OcrFailure,
  ocrTable,
  planToText,
  sourceOf,
  totalCheck,
  twoLineRows,
  type EditedRow,
  type ImageSource,
  type ImageType,
  type OcrBox,
  type OcrFn,
  type OcrInfo,
  type OcrLayout,
  type OcrPage,
  type RasterizeFn,
} from "./ocr.ts";
export { assemble, assemblePages, estimateSkew, type CellMeta, type Layout, type LayoutItem } from "./layout.ts";
export { balanceCheck, balanceColumn } from "./balance.ts";
export { csvReader, DEFAULT_READERS, fallbackRows, fileDigest, findStatementPeriod, linesToTable, MAX_FILE_BYTES, pdfTextReader, readStatement, suggestYear, type ReadContext, type ReaderTable, type ReadOutcome, type StatementReader } from "./readers.ts";
export { addRule, applyDecisions, DecisionError, forgetFromDecisions, keepFromRows, learnFromDecisions, removeRule, reviewList, unknownMerchants, type ReviewItem, type RowDecision, type UnknownMerchant } from "./review.ts";
export { coveredDays, FULL_YEAR_DAYS, MIN_DAYS_FOR_CANDIDATE, monthlyAverage, monthsText, paymentSchedule, summarize, type AccountCoverage, type LivingLine, type OneOffItem, type StatementSummary, type StatementTally, type TallyLine } from "./summary.ts";
export { checkMapping, COLUMN_ROLES, columnShapes, DEPOSIT_MERCHANT, guessMapping, headerFingerprint, ROLE_LABELS, tableToRows, type ColumnMapping, type ColumnRole, type LearnedFormat, type ReadRow, type SourceKind, type Table } from "./table.ts";
export { categoryOfText, bucketOfText, HEADER_ROW as SHEET_HEADER_ROW, SHEET_BUCKET_LABELS, SHEET_FORMAT, SHEET_FORMAT_VERSION, SHEET_NAME, SHEET_REQUEST_ID, sheetRequestId } from "./sheet/layout.ts";
export { percentShare, readMarkSheet, type Mark, type MarkCandidate, type MarkMemo, type ReadMarkSheetOptions, type ReadMarkSheetResult } from "./sheet/read.ts";
export { groupable, planMarkSheet, SHOP_FLAGS, type SheetLine, type SheetPlan } from "./sheet/plan.ts";
export { createMarkSheet, markSheetWarnings, type MarkSheetOptions, type MarkSheetResult } from "./sheet/write.ts";
export { decodeText, type Decoded, type Encoding } from "./text/decode.ts";
export { MASK, maskCell, maskCellLoose, maskText } from "./text/mask.ts";
export { looseKey } from "./text/normalize.ts";
export { parseAmount, parseDate, parsePlan, parseUser, parseYearMonth, type PaymentPlan } from "./text/values.ts";
