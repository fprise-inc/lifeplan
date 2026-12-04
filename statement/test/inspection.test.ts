// 点検で見つかった、誤った数字・個人の名前が残る・分かりにくい知らせの再現（0034 の 2026-12-05 の追記）。
// 明細は架空（店・人・会社の名前は作ったもの）。見出しの言葉と列の並びは、各社の書き出しの公開の情報（変換の道具の列名など）に合わせたもの
import { describe, expect, it } from "vitest";
import {
  applyCandidates,
  buildCandidates,
  classify,
  createImport,
  emptyLog,
  estimatePeriod,
  fallbackRows,
  findStatementPeriod,
  forgetFromDecisions,
  linesToTable,
  lookupBuiltin,
  merchantKey,
  parseDate,
  readStatement,
  reviewList,
  suggestImportPeriod,
  summarize,
  unknownMerchants,
  applyDecisions,
  type CandidateHousehold,
  type ReadOutcome,
  type SourceKind,
  type StatementAccount,
  type StatementLog,
  type StatementReader,
} from "../src/index.ts";
import { BASE_MONTH, HOUSEHOLD, ids, SELF, SPOUSE } from "./helpers.ts";

const enc = new TextEncoder();
const csv = (rows: readonly (readonly string[])[]) => enc.encode(rows.map((r) => r.map((c) => (/[",\n]/u.test(c) ? `"${c.replace(/"/gu, '""')}"` : c)).join(",")).join("\r\n"));

async function readCsv(rows: readonly (readonly string[])[], kind: SourceKind): Promise<Extract<ReadOutcome, { ok: true }>> {
  const r = await readStatement(csv(rows), { kind, fileName: "x.csv" });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r;
}

const classified = (log: StatementLog) => classify({ log, household: HOUSEHOLD, baseMonth: BASE_MONTH, office: [] });
const summaryOf = (log: StatementLog) => summarize(log, classified(log));

let seq = 0;
/** 読んだ明細をその口座に取り込む（期間は初期値のまま） */
function take(log: StatementLog, out: Extract<ReadOutcome, { ok: true }>, account: StatementAccount, period?: { from: string; to: string }): StatementLog {
  const base = log.accounts.some((a) => a.id === account.id) ? log : { ...log, accounts: [...log.accounts, account] };
  seq++;
  const imp = createImport(base, out, { id: `imp-${seq}`, account: account.id, at: `2026-11-01T10:00:${String(seq % 60).padStart(2, "0")}+09:00`, ...(period !== undefined ? { period } : {}) });
  if (imp === null) throw new Error("同じファイル");
  return { ...base, imports: [...base.imports, imp] };
}

const CARD: StatementAccount = { id: "card", kind: "card", label: "ご本人のカード", owner: SELF };
const CARD2: StatementAccount = { id: "card2", kind: "card", label: "配偶者のカード", owner: SPOUSE };
const BANK: StatementAccount = { id: "bank", kind: "bank", label: "給与口座", owner: SELF };
const APP: StatementAccount = { id: "app", kind: "app", label: "家計簿アプリ", owner: SELF };

const pad = (n: number) => String(n).padStart(2, "0");
const ym = (k: number) => ({ y: 2025 + Math.floor(k / 12), m: (k % 12) + 1 });
const within = (v: number, want: number, ratio: number) => Math.abs(v - want) <= want * ratio;

describe("明細の期間（月ごとの明細・1か月分の明細・ほとんど使わないカード）", () => {
  it("月ごとの明細を12個取り込んでも、月平均は多く出ない（同じ口座の明細の間の空きはつなげる）。12か月に足りない注意も出ない", async () => {
    let log = emptyLog();
    for (let k = 0; k < 12; k++) {
      const { y, m } = ym(k);
      // 毎月 5・12・20・26 日に1万円（本当は月4万円）
      const out = await readCsv([["利用日", "利用店名", "利用金額"], ...[5, 12, 20, 26].map((d) => [`${y}/${pad(m)}/${pad(d)}`, "ひかりスーパー みなみ店", "10,000"])], "card");
      log = take(log, out, CARD);
    }
    const s = summaryOf(log);
    expect(within(s.livingTotal, 40000, 0.03)).toBe(true);
    expect(s.notices.map((n) => n.code)).not.toContain("S_SHORT_PERIOD");
  });

  it("1か月分の明細（10/3〜10/25 に使った）は、使った日の最初と最後で割らず、月の中に見積もった期間で割る", async () => {
    const out = await readCsv([["利用日", "利用店名", "利用金額"], ...[3, 7, 11, 15, 20, 25].map((d) => [`2026/10/${pad(d)}`, "ひかりスーパー みなみ店", "11,000"])], "card");
    const log = take(emptyLog(), out, CARD);
    expect(log.imports[0]?.period).toEqual({ from: "2026-10-01", to: "2026-10-29" });
    // 本当は月 66,000円。使った日の最初と最後（23日）で割ると 87,000円を超える
    expect(within(summaryOf(log).livingTotal, 66000, 0.1)).toBe(true);
  });

  it("期間の見積もり: 使った日が1日だけならその月、平均の間隔を前後に足すが月の初日・末日を超えない", () => {
    expect(estimatePeriod(["2026-06-11"])).toEqual({ from: "2026-06-01", to: "2026-06-30" });
    expect(estimatePeriod(["2026-06-02", "2026-06-12"])).toEqual({ from: "2026-06-01", to: "2026-06-22" });
    expect(estimatePeriod([])).toBeNull();
  });

  it("明細に書かれた期間（ご利用期間）があれば、それを期間の初期値にする（CSV の見出しの前の行・PDF の見出しの部分）", async () => {
    const out = await readCsv([["ご利用期間", "2026/09/16～2026/10/15"], [], ["利用日", "利用店名", "利用金額"], ["2026/09/20", "ひかりスーパー", "3,000"], ["2026/10/10", "ひかりスーパー", "4,000"]], "card");
    expect(out.statementPeriod).toEqual({ from: "2026-09-16", to: "2026-10-15" });
    expect(take(emptyLog(), out, CARD).imports[0]?.period).toEqual({ from: "2026-09-16", to: "2026-10-15" });
    expect(findStatementPeriod([["ご利用期間 2026年9月16日〜2026年10月15日"]])).toEqual({ from: "2026-09-16", to: "2026-10-15" });
    // 期間の言葉の無い行・日付が1つの行は使わない
    expect(findStatementPeriod([["2026年10月10日お支払い分"]])).toBeUndefined();
  });

  it("1か月分抜けている所はつなげず、知らせる（その間は期間に入れない）", async () => {
    let log = emptyLog();
    for (const m of [1, 3]) {
      const out = await readCsv([["利用日", "利用店名", "利用金額"], ...[5, 12, 20, 26].map((d) => [`2026/${pad(m)}/${pad(d)}`, "ひかりスーパー", "10,000"])], "card");
      log = take(log, out, CARD);
    }
    const s = summaryOf(log);
    expect(within(s.livingTotal, 40000, 0.05)).toBe(true);
    expect(s.notices.map((n) => n.code)).toContain("S_ACCOUNT_GAP");
  });

  it("ほとんど使わないカード（12か月の中の2行だけ）は、取り込むときの期間の初期値をほかの明細と同じ期間にする（その数日で割って膨らませない）", async () => {
    let log = emptyLog();
    const year = await readCsv([["利用日", "利用店名", "利用金額"], ...Array.from({ length: 12 }, (_, k) => [`${ym(k + 6).y}/${pad(ym(k + 6).m)}/15`, "ひかりスーパー", "40,000"])], "card");
    log = take(log, year, CARD, { from: "2025-07-01", to: "2026-06-30" });
    const few = await readCsv([["利用日", "利用店名", "利用金額"], ["2026/06/01", "ひかりスーパー", "10,000"], ["2026/06/11", "ひかりスーパー", "10,000"]], "card");
    const sug = suggestImportPeriod(log, CARD2.id, few.rows);
    expect(sug).toMatchObject({ basis: "household", period: { from: "2025-07-01", to: "2026-06-30" }, usage: { from: "2026-06-01", to: "2026-06-11" } });
    log = take(log, few, CARD2, sug.period);
    const s = summaryOf(log);
    // 本当は 40,000 ＋ 20,000÷12 ≒ 41,700円（前は 96,000円を超えた）
    expect(within(s.livingTotal, 41700, 0.02)).toBe(true);
    // 同じ口座の続きの明細・ほかの明細が無いときは、ほかの期間にしない
    expect(suggestImportPeriod(emptyLog(), CARD2.id, few.rows).basis).toBe("usage");
  });
});

describe("数えない行（カードの引き落とし・入金）の扱いと文", () => {
  it("銀行だけ取り込んだとき、カード会社への引き落としは生活費の「その他」に入れ、知らせの文と合う（前は消えていた）", async () => {
    const out = await readCsv([["日付", "摘要", "お引出し", "お預入れ", "残高"], ["2026/09/27", "ミツイスミトモカード", "120,000", "", "500,000"], ["2026/09/28", "ATM", "30,000", "", "470,000"]], "bank");
    const log = take(emptyLog(), out, BANK, { from: "2026-09-01", to: "2026-09-30" });
    const s = summaryOf(log);
    const other = s.living.find((l) => l.category === "other");
    expect(other?.detail.find((d) => d.category === "transfer")?.monthly).toBeGreaterThan(100000);
    expect(s.notices.find((n) => n.code === "S_CARD_PAYMENT_KEPT")?.message).toContain("「その他」に入れています");
    expect(s.tally.living.total).toBe(150000);
  });

  it("銀行の入金（辞書に無い会社・人の名前）は数えず、「その他」から差し引かない。返品の知らせも出さない", async () => {
    const out = await readCsv(
      [
        ["日付", "内容", "出金金額(円)", "入金金額(円)", "残高(円)", "メモ"],
        ["2026/09/10", "ミドリデンキ", "8,000", "", "1,000,000", "-"],
        ["2026/09/20", "スーパーひかり", "30,000", "", "970,000", "-"],
        ["2026/09/25", "カ）アオバシヨウジ", "", "300,000", "1,270,000", "-"],
        ["2026/09/26", "振込＊ヤマダ　タロウ", "", "50,000", "1,320,000", "-"],
      ],
      "bank",
    );
    const log = take(emptyLog(), out, BANK, { from: "2026-09-01", to: "2026-09-30" });
    const s = summaryOf(log);
    expect(s.livingTotal).toBeGreaterThan(30000);
    expect(s.notices.map((n) => n.code)).not.toContain("S_NEGATIVE_LIVING");
    expect(s.tally.deposit).toEqual({ rows: 2, total: 350000 });
    // 入金の行の相手の名前は残さない
    expect(log.imports[0]?.rows.filter((r) => r.amount < 0).map((r) => r.merchant)).toEqual(["入金（相手の名前は残しません）", "振込（相手の名前は残しません）"]);
    expect(JSON.stringify(log)).not.toContain("ヤマダ");
    expect(JSON.stringify(log)).not.toContain("アオバ");
  });

  it("家計簿アプリの給与の行（収入の負の行）は、元の見つからない返品にしない", async () => {
    const out = await readCsv([["日付", "内容", "金額", "大項目"], ["2026/09/02", "ひかりスーパー", "-3,000", "食費"], ["2026/09/25", "給与 カ)アオバショウジ", "280,000", "収入"]], "app");
    const rows = classified(take(emptyLog(), out, APP));
    const pay = rows.find((r) => r.row.amount < 0);
    expect(pay?.flags).not.toContain("refundUnmatched");
    expect(pay?.review).toBe(false);
  });

  it("どの会社か分からない「カード」だけの行は、カードの引き落としと決めない（ATM の引き出しのことがある）", () => {
    expect(lookupBuiltin(merchantKey("カード"), true)).toBeNull();
    expect(lookupBuiltin(merchantKey("カード ミツイスミトモカード"), true)?.issuer).toBe("smbc");
  });

  it("長音を全角のハイフンで書いた引き落とし・カード会社の名前が後ろにある引き落としも見分ける", () => {
    expect(lookupBuiltin(merchantKey("ＳＭＢＣ（ミツイスミトモカ－ド"), true)?.issuer).toBe("smbc");
    expect(lookupBuiltin(merchantKey("ラクテンカ－ドサ－ビス"), true)?.issuer).toBe("rakuten");
    expect(lookupBuiltin(merchantKey("口座振替　ＪＣＢ"), true)?.issuer).toBe("jcb");
    // 店のイオンより、カード会社のイオンカードを先に（銀行の明細だけ）
    expect(lookupBuiltin(merchantKey("イオンカード"), true)?.issuer).toBe("aeon");
    expect(lookupBuiltin(merchantKey("イオン"), true)?.category).toBe("food");
  });

  it("カード会社を選んでいないカードの明細で外した、別の会社とも読める引き落としは、迷う行にして知らせる", async () => {
    const card = await readCsv([["利用日", "利用店名", "利用金額"], ["2026/08/10", "ひかりスーパー", "20,000"], ["2026/09/10", "ひかりスーパー", "20,000"]], "card");
    const bank = await readCsv([["日付", "摘要", "お引出し", "お預入れ"], ["2026/09/27", "ミツイスミトモカード", "20,000", ""], ["2026/09/27", "ラクテンカード", "28,563", ""]], "bank");
    let log = take(emptyLog(), card, CARD);
    log = take(log, bank, BANK);
    const rows = classified(log);
    const r = rows.find((x) => x.row.merchant === "ラクテンカード");
    expect(r?.flags).toContain("cardPaymentUnsure");
    expect(r?.review).toBe(true);
    expect(summaryOf(log).notices.map((n) => n.code)).toContain("S_CARD_PAYMENT_UNSURE");
    // カード会社を選べば、選んだ会社の引き落としだけを外す
    const withIssuer = { ...log, accounts: log.accounts.map((a) => (a.id === CARD.id ? { ...a, issuer: "smbc" } : a)) };
    const r2 = classified(withIssuer);
    expect(r2.find((x) => x.row.merchant === "ミツイスミトモカード")?.flags).toEqual(["cardPaymentExcluded"]);
    expect(r2.find((x) => x.row.merchant === "ラクテンカード")?.flags).toContain("cardPaymentKept");
  });

  it("結果に、数えたもの・数えなかったものの合計を出す（一時的支出・二重の行も）", async () => {
    const out = await readCsv(
      [
        ["利用日", "利用店名", "利用金額"],
        ["2026/09/02", "ひかりスーパー", "5,000"],
        ["2026/09/05", "あおばホテル", "60,000"],
        ["2026/09/06", "ひかりスーパー", "-5,000"],
      ],
      "card",
    );
    const s = summaryOf(take(emptyLog(), out, CARD, { from: "2026-09-01", to: "2026-09-30" }));
    expect(s.tally.oneOff).toEqual({ rows: 1, total: 60000 });
    expect(s.tally.duplicate).toEqual({ rows: 2, total: 0 });
    expect(s.tally.living.rows).toBe(0);
  });
});

describe("銀行・カード・家計簿アプリの書き出しの見出し", () => {
  // 確認した所: 各社の書き出しの見出しは、公開されている変換の道具・見本（列の名前）と、公式の案内（楽天銀行の法人向け・マネーフォワード ME）に合わせた。
  // 明細の行はすべて架空。見出しが2つの形（新旧）の会社は新しい形を使う
  const expense = (out: Extract<ReadOutcome, { ok: true }>) => out.rows.filter((r) => r.amount > 0);
  const deposits = (out: Extract<ReadOutcome, { ok: true }>) => out.rows.filter((r) => r.amount < 0);

  it("三菱UFJ銀行（日付,摘要,摘要内容,支払い金額,預かり金額,差引残高,…）: 預かり金額は入金。摘要と摘要内容をつなげ、振込の相手の名前は残さない", async () => {
    const out = await readCsv(
      [
        ["日付", "摘要", "摘要内容", "支払い金額", "預かり金額", "差引残高", "メモ", "未資金化区分", "入払区分"],
        ["2026/10/01", "振込", "カ）アオバシヨウジ", "", "352,000", "1,352,000", "", "", "振替入金"],
        ["2026/10/05", "口座振替", "ミツイスミトモカード", "48,000", "", "1,304,000", "", "", "振替支払"],
        ["2026/10/10", "振込", "ヤマダ　ハナコ", "20,000", "", "1,284,000", "", "", "支払い"],
        ["2026/10/12", "カード", "", "30,000", "", "1,254,000", "", "", "支払い"],
      ],
      "bank",
    );
    expect(deposits(out).map((r) => r.amount)).toEqual([-352000]);
    expect(expense(out).map((r) => [r.merchant, r.amount])).toEqual([
      ["口座振替 ミツイスミトモカード", 48000],
      ["振込（相手の名前は残しません）", 20000],
      ["カード", 30000],
    ]);
    expect(JSON.stringify(out.rows)).not.toContain("ハナコ");
  });

  it("三井住友銀行（年月日,お引出し,お預入れ,お取り扱い内容,残高,メモ,ラベル）", async () => {
    const out = await readCsv([["年月日", "お引出し", "お預入れ", "お取り扱い内容", "残高", "メモ", "ラベル"], ["2026/10/01", "", "300000", "給与 アオバシヨウジ", "800000", "", ""], ["2026/10/03", "8000", "", "ミドリデンキ", "792000", "", ""]], "bank");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["給与（相手の名前は残しません）", -300000],
      ["ミドリデンキ", 8000],
    ]);
  });

  it("みずほ銀行（前置きの行の後に 明細通番,日付,お引出金額,お預入金額,残高,お取引内容）", async () => {
    const out = await readCsv([["口座", "普通"], ["照会期間", "2026.10.01", "2026.10.31"], [], ["明細通番", "日付", "お引出金額", "お預入金額", "残高", "お取引内容"], ["1", "2026.10.03", "8000", "", "492000", "ミドリデンキ"], ["2", "2026.10.25", "", "300000", "792000", "フリコミ アオバ"]], "bank");
    expect(out.rows.map((r) => r.amount)).toEqual([8000, -300000]);
    expect(out.statementPeriod).toEqual({ from: "2026-10-01", to: "2026-10-31" });
  });

  it("ゆうちょ銀行（取引日,入出金明細ＩＤ,受入金額（円）,払出金額（円）,詳細１,詳細２,現在（貸付）高）: ID の列を出金にしない", async () => {
    const out = await readCsv(
      [
        ["お客さま口座情報"],
        ["現在高：", "123,456", "円"],
        ["取引日", "入出金明細ＩＤ", "受入金額（円）", "払出金額（円）", "詳細１", "詳細２", "現在（貸付）高", ""],
        ["20261003", "1", "", "8000", "カード", "ミドリデンキ", "492000", ""],
        ["20261025", "2", "300000", "", "振込", "アオバ　タロウ", "792000", ""],
      ],
      "bank",
    );
    expect(out.mapping.columns.withdrawal).toBe(3);
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["カード ミドリデンキ", 8000],
      ["振込（相手の名前は残しません）", -300000],
    ]);
  });

  it("楽天銀行（取引日,入出金(円),取引後残高(円),入出金内容）: 1つの欄の符号つき。出金が負の数", async () => {
    const out = await readCsv([["取引日", "入出金(円)", "取引後残高(円)", "入出金内容"], ["20261003", "-98000", "402000", "ヤチン アオバフドウサン"], ["20261025", "352000", "754000", "給与 アオバシヨウジ"]], "bank");
    expect(out.mapping).toMatchObject({ columns: { amount: 1, merchant: 3 }, sign: "expenseNegative" });
    expect(out.rows.map((r) => r.amount)).toEqual([98000, -352000]);
    const s = summaryOf(take(emptyLog(), out, BANK, { from: "2026-10-01", to: "2026-10-31" }));
    expect(s.livingTotal).toBeGreaterThan(0);
  });

  it("住信SBIネット銀行（日付,内容,出金金額(円),入金金額(円),残高(円),メモ）", async () => {
    const out = await readCsv([["日付", "内容", "出金金額(円)", "入金金額(円)", "残高(円)", "メモ"], ["2026/10/03", "ミドリデンキ", "8,000", "", "492,000", "-"], ["2026/10/26", "振込＊ヤマダ　タロウ", "", "50,000", "542,000", "-"]], "bank");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["ミドリデンキ", 8000],
      ["振込（相手の名前は残しません）", -50000],
    ]);
  });

  it("PayPay銀行（操作日(年),操作日(月),操作日(日),…,摘要,お支払金額,お預り金額,残高,メモ）: 年・月・日の3つの欄の日付をつなげて読む", async () => {
    const out = await readCsv([["操作日(年)", "操作日(月)", "操作日(日)", "操作時刻(時)", "操作時刻(分)", "操作時刻(秒)", "取引順番号", "摘要", "お支払金額", "お預り金額", "残高", "メモ"], ["2026", "10", "03", "10", "00", "00", "1", "ミドリデンキ", "8000", "", "492000", ""], ["2026", "10", "25", "10", "00", "00", "2", "給与 アオバ", "", "300000", "792000", ""]], "bank");
    expect(out.mapping.columns).toMatchObject({ date: 0, merchant: 7, withdrawal: 8, deposit: 9 });
    expect(out.rows.map((r) => [r.date, r.amount])).toEqual([
      ["2026-10-03", 8000],
      ["2026-10-25", -300000],
    ]);
  });

  it("ソニー銀行（取引日,摘要,参考情報,通貨,預入額,引出額,差引残高）", async () => {
    const out = await readCsv([["取引日", "摘要", "参考情報", "通貨", "預入額", "引出額", "差引残高"], ["2026年10月03日", "デビット", "ミドリデンキ", "JPY", "", "8000", "492000"], ["2026年10月25日", "給与", "アオバシヨウジ", "JPY", "300000", "", "792000"]], "bank");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["デビット ミドリデンキ", 8000],
      ["給与（相手の名前は残しません）", -300000],
    ]);
  });

  it("イオン銀行（日付,お取引内容,お引出し,お預入れ,残高（お借入れはマイナス表示））", async () => {
    const out = await readCsv([["日付", "お取引内容", "お引出し", "お預入れ", "残高（お借入れはマイナス表示）"], ["2026/10/03", "ミドリデンキ", "8,000", "", "492,000"], ["2026/10/25", "給与", "", "300,000", "792,000"]], "bank");
    expect(out.rows.map((r) => r.amount)).toEqual([8000, -300000]);
  });

  it("りそな銀行（マイゲートの形。年・月・日が別の欄、取引名が入金・支払、金額はいつも正の数）: 取扱日付をつなげ、取引名で向きを決める", async () => {
    const out = await readCsv(
      [
        ["レコード区分", "年", "月", "日", "時", "分", "連絡先名", "金融機関名", "支店名", "口座番号区分", "口座種別", "口座番号", "再送表示", "取引名", "取扱日付　年", "取扱日付　月", "取扱日付　日", "金額", "取引後残高", "摘要", "コメント"],
        ["明細", "2026", "10", "31", "9", "0", "", "架空銀行", "架空支店", "", "普通", "", "", "支払", "2026", "10", "03", "8000", "492000", "ミドリデンキ", ""],
        ["明細", "2026", "10", "31", "9", "0", "", "架空銀行", "架空支店", "", "普通", "", "", "入金", "2026", "10", "25", "300000", "792000", "キユウヨ アオバ", ""],
        ["合計", "2026", "10", "31", "9", "0", "", "架空銀行", "架空支店", "", "普通", "", "", "", "", "", "", "308000", "", "", ""],
      ],
      "bank",
    );
    expect(out.rows.map((r) => r.date)).toEqual(["2026-10-03", "2026-10-25"]);
    expect(out.rows.map((r) => r.amount)).toEqual([8000, -300000]);
  });

  it("楽天カード（利用日,利用店名・商品名,利用者,支払方法,利用金額,手数料/利息,支払総額,{N}月支払金額,…）", async () => {
    const out = await readCsv([["利用日", "利用店名・商品名", "利用者", "支払方法", "利用金額", "手数料/利息", "支払総額", "10月支払金額", "当月請求額", "11月繰越残高", "新規サイン"], ["2026/09/03", "ひかりスーパー", "本人", "1回払い", "3,000", "0", "3,000", "3,000", "3,000", "0", "*"], ["2026/09/10", "あおばデンキ", "家族", "3回払い", "60,000", "0", "60,000", "20,000", "20,000", "40,000", ""]], "card");
    expect(out.mapping.columns).toMatchObject({ date: 0, merchant: 1, user: 2, plan: 3, amount: 4 });
    expect(out.rows.map((r) => [r.merchant, r.amount, r.cardUser])).toEqual([
      ["ひかりスーパー", 3000, "self"],
      ["あおばデンキ", 60000, "family"],
    ]);
  });

  it("三井住友カード（Vpass。見出しの無い7列・最後に合計の行）", async () => {
    const out = await readCsv(
      [
        ["アオバ　タロウ　様", "4980-00**-****-****", "架空カード"],
        ["2026/10/03", "ひかりスーパー", "3000", "１", "１", "3000", ""],
        ["2026/10/05", "あおばデンキ", "60000", "３", "１", "20000", ""],
        ["2026/10/08", "あおばドラッグ", "1980", "１", "１", "1980", ""],
        ["2026/10/12", "ひかりスーパー", "4200", "１", "１", "4200", ""],
        ["", "", "", "", "", "29180", ""],
      ],
      "card",
    );
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["ひかりスーパー", 3000],
      ["あおばデンキ", 60000],
      ["あおばドラッグ", 1980],
      ["ひかりスーパー", 4200],
    ]);
    expect(JSON.stringify(out.rows)).not.toContain("4980");
  });

  it("JCB（前置きの行の後に ご利用者,カテゴリ,ご利用日,ご利用先など,ご利用金額(￥),…,摘要,備考）: 中身が空の「摘要」を店の名前にしない", async () => {
    const out = await readCsv(
      [
        ["", "", "今回のお支払日", "2026/11/10"],
        ["【ご利用明細】"],
        ["ご利用者", "カテゴリ", "ご利用日", "ご利用先など", "ご利用金額(￥)", "支払区分", "今回回数", "訂正サイン", "お支払い金額(￥)", "国内／海外", "摘要", "備考"],
        ["本人", "ショッピング", " 2026/10/03", "ひかりスーパー", "3,000", "１回払い", "", "", "3,000", "国内", "", ""],
        ["本人", "ショッピング", " 2026/10/05", "あおばドラッグ", "1,980", "１回払い", "", "", "1,980", "国内", "", ""],
      ],
      "card",
    );
    expect(out.mapping.columns.merchant).toBe(3);
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["ひかりスーパー", 3000],
      ["あおばドラッグ", 1980],
    ]);
  });

  it("イオンカード（ご利用日,利用者区分,ご利用先,支払方法,,,ご利用金額,備考。日付は260120 の6桁）", async () => {
    const out = await readCsv([["ご利用明細"], ["ご利用日", "利用者区分", "ご利用先", "支払方法", "", "", "ご利用金額", "備考", ""], ["261003", "本人", "ひかりスーパー", "１回", "", "", "3,000", "", ""]], "card");
    expect(out.rows.map((r) => [r.date, r.merchant, r.amount])).toEqual([["2026-10-03", "ひかりスーパー", 3000]]);
  });

  it("au PAY カード（ご利用者,支払区分,利用日,利用店名,利用金額,摘要）", async () => {
    const out = await readCsv([["ご利用者", "支払区分", "利用日", "利用店名", "利用金額", "摘要"], ["本人(0000)", "1回払い", "2026/10/03", "ひかりスーパー", "3000", ""]], "card");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([["ひかりスーパー", 3000]]);
  });

  it("PayPayカード（利用日/キャンセル日,利用店名・商品名,利用者,決済方法,支払区分,利用金額,…）: キャンセルは負の数", async () => {
    const out = await readCsv([["利用日/キャンセル日", "利用店名・商品名", "利用者", "決済方法", "支払区分", "利用金額", "手数料", "支払総額", "当月支払金額", "翌月以降繰越金額", "調整額", "当月お支払日"], ["2026/10/03", "ひかりスーパー", "本人*", "カード", "1回", "3000", "0", "3000", "3000", "0", "0", "2026/11/27"], ["2026/10/04", "ひかりスーパー", "本人*", "カード", "1回", "-3000", "0", "-3000", "-3000", "0", "0", "2026/11/27"]], "card");
    expect(out.rows.map((r) => r.amount)).toEqual([3000, -3000]);
  });

  it("セゾンカード（前置きの行の後に 利用日,ご利用店名及び商品名,本人・家族区分,支払区分名称,締前入金区分,利用金額,備考）", async () => {
    const out = await readCsv([["カード名称", "架空カード"], ["お支払日", "2026/11/04"], [], ["利用日", "ご利用店名及び商品名", "本人・家族区分", "支払区分名称", "締前入金区分", "利用金額", "備考"], ["2026/10/03", "ひかりスーパー", "本人", "1回", "", "3000", ""]], "card");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([["ひかりスーパー", 3000]]);
  });

  it("ビューカード（ご利用年月日,ご利用箇所,ご利用額,払戻額,ご請求額（うち手数料・利息）,…）", async () => {
    const out = await readCsv([["お支払日", "2026年11月04日"], [], ["ご利用年月日", "ご利用箇所", "ご利用額", "払戻額", "ご請求額（うち手数料・利息）", "支払区分（回数）", "今回回数", "今回ご請求額・弁済金（うち手数料・利息）", "現地通貨額", "通貨略称", "換算レート"], ["2026/10/03", "ひかりスーパー", "3,000", "", "3,000", "1回", "", "3,000", "", "", ""]], "card");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([["ひかりスーパー", 3000]]);
  });

  it("アメリカン・エキスプレス（ご利用日,データ処理日,ご利用内容,金額,…。並びは確認しきれていない）", async () => {
    const out = await readCsv([["ご利用日", "データ処理日", "ご利用内容", "金額", "海外通貨利用金額", "換算レート"], ["2026/10/03", "2026/10/05", "ひかりスーパー", "3,000", "", ""]], "card");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([["ひかりスーパー", 3000]]);
  });

  it("マネーフォワード ME（計算対象,日付,内容,金額（円）,保有金融機関,大項目,中項目,メモ,振替,ID）: 計算対象が 0 の行は数えない", async () => {
    const out = await readCsv(
      [
        ["計算対象", "日付", "内容", "金額（円）", "保有金融機関", "大項目", "中項目", "メモ", "振替", "ID"],
        ["1", "2026/10/03", "ひかりスーパー", "-3000", "架空カード", "食費", "食料品", "", "0", "abc"],
        ["0", "2026/10/03", "ひかりスーパー", "-3000", "架空銀行", "食費", "食料品", "", "0", "abd"],
        ["1", "2026/10/25", "給与 カ)アオバショウジ", "280000", "架空銀行", "収入", "給与", "", "0", "abe"],
      ],
      "app",
    );
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["ひかりスーパー", 3000],
      ["給与（相手の名前は残しません）", -280000],
    ]);
    expect(out.issues.map((i) => i.code)).toContain("S_ROW_NOT_COUNTED");
  });

  it("Zaim（日付,方法,カテゴリ,カテゴリの内訳,支払元,入金先,品目,メモ,お店,通貨,収入,支出,振替,…）: お店を店の名前に、収入は入金、0円の振替の行は読まない", async () => {
    const out = await readCsv(
      [
        ["日付", "方法", "カテゴリ", "カテゴリの内訳", "支払元", "入金先", "品目", "メモ", "お店", "通貨", "収入", "支出", "振替", "残高調整", "通貨変換前の金額", "集計の設定"],
        ["2026-10-03", "payment", "食費", "食料品", "財布", "", "おにぎり", "", "ひかりスーパー", "JPY", "0", "3000", "0", "0", "0", "常に含める"],
        ["2026-10-25", "income", "給与", "-", "", "架空銀行", "", "", "", "JPY", "280000", "0", "0", "0", "0", "常に含める"],
        ["2026-10-26", "transfer", "-", "-", "架空銀行", "財布", "", "", "", "JPY", "0", "0", "20000", "0", "0", "常に含める"],
      ],
      "app",
    );
    expect(out.needsMapping).toBe(true);
    expect(out.mapping.columns.merchant).toBe(8);
    expect(out.mapping.columns.deposit).toBe(10);
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["ひかりスーパー", 3000],
      ["入金（相手の名前は残しません）", -280000],
    ]);
  });
});

describe("値の読み方", () => {
  it("2桁の年で、西暦として読むと10年より前になる年は令和の年として読む（「08-01-05」→ 2026年）", () => {
    expect(parseDate("08-01-05")).toEqual({ date: "2026-01-05", yearGuessed: false, reiwa: true });
    expect(parseDate("26/10/03")?.date).toBe("2026-10-03");
  });

  it("見出しの無い銀行の PDF: 行の最後の金額は残高。入金か出金かは残高の差で決める", async () => {
    const lines = [
      ["2026/01/04", "前月繰越", "358,000"],
      ["2026/01/05", "デンキ", "8,000", "350,000"],
      ["2026/01/25", "キユウヨ", "300,000", "650,000"],
    ];
    expect(fallbackRows(lines, "bank").cells.map((r) => r[3])).toEqual(["358,000", "8,000", "-300000"]);
    const reader: StatementReader = { id: "t", version: 1, label: "t", accepts: () => 1, table: async () => linesToTable(lines, { kind: "bank" }) };
    const out = await readStatement(enc.encode("x"), { kind: "bank", readers: [reader] });
    if (!out.ok) throw new Error("読めない");
    expect(out.rows.filter((r) => r.date !== "2026-01-04").map((r) => r.amount)).toEqual([8000, -300000]);
  });

  it("表計算のファイル（.xlsx）は、CSV で保存し直すよう案内する", async () => {
    const r = await readStatement(Uint8Array.of(0x50, 0x4b, 3, 4, 0, 1), { kind: "card" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues[0]?.message).toContain("CSV");
    expect(!r.ok && r.issues[0]?.message).toContain(".xlsx");
  });
});

describe("迷う行・取り消し", () => {
  it("辞書で分からない店で項目を決めて覚えた後に取り消すと、覚えた辞書の行も消す（消さないと辞書の項目に戻るだけで取り消せない）", async () => {
    const out = await readCsv([["利用日", "利用店名", "利用金額"], ["2026/10/03", "あおばの謎の店", "3,000"]], "card");
    const log = take(emptyLog(), out, CARD);
    const imp = log.imports[0] as StatementLog["imports"][number];
    const row = imp.rows[0] as StatementLog["imports"][number]["rows"][number];
    const at = "2026-11-02T10:00:00+09:00";
    const decided = applyDecisions(log, [{ importId: imp.id, rowId: row.id, category: "food" }], at);
    const office = [{ key: row.key, category: "food" as const, at }];
    const forget = forgetFromDecisions(decided, [{ importId: imp.id, rowId: row.id, category: null, bucket: null, share: null, owner: null }], office, "2026-11-02T10:05:00+09:00");
    expect(forget).toEqual([{ key: row.key, category: "otherLiving", at: "2026-11-02T10:05:00+09:00", removed: true }]);
    // ほかの日時に覚えた行（ほかの世帯・前に覚えたもの）は消さない
    expect(forgetFromDecisions(decided, [{ importId: imp.id, rowId: row.id, category: null }], [{ key: row.key, category: "food", at: "2026-01-01T00:00:00+09:00" }], at)).toEqual([]);
  });

  it("店の名前が空の行は、分からない店として1つにまとめない（項目を押すと全部に入ってしまう）", async () => {
    // 中身の空の列は店の名前に推し量らない（列を選んでもらう）。FP が選んでも、空の行が多ければ知らせる
    const guessed = await readStatement(csv([["利用日", "利用店名", "利用金額"], ["2026/10/03", "", "3,000"], ["2026/10/04", "", "4,000"]]), { kind: "card", fileName: "x.csv" });
    expect(guessed.ok && guessed.mapping.columns.merchant).toBeUndefined();
    const out = await readStatement(csv([["利用日", "利用店名", "利用金額"], ["2026/10/03", "", "3,000"], ["2026/10/04", "", "4,000"]]), { kind: "card", fileName: "x.csv", mapping: { headerRow: 0, columns: { date: 0, merchant: 1, amount: 2 }, sign: "expensePositive" } });
    if (!out.ok) throw new Error("読めない");
    expect(out.needsMapping).toBe(true);
    expect(out.issues.map((i) => i.code)).toContain("S_ROW_NO_MERCHANT");
    const rows = classified(take(emptyLog(), out, CARD));
    expect(unknownMerchants(rows)).toEqual([]);
    expect(reviewList(rows)).toHaveLength(2);
  });
});

describe("生活費の候補", () => {
  const yearLog = () => {
    const rows = Array.from({ length: 12 }, (_, k) => ({ date: `${ym(k).y}-${pad(ym(k).m)}-15`, merchant: "ひかりスーパー", amount: 120000 }));
    const log: StatementLog = {
      ...emptyLog(),
      accounts: [CARD],
      imports: [
        {
          id: "i",
          kind: "statement",
          at: "2026-11-01T10:00:00+09:00",
          account: CARD.id,
          file: { sha256: "sha256:x", bytes: 1 },
          reader: { id: "csv", version: 1 },
          format: { fingerprint: "sha256:f", mapping: { headerRow: 0, columns: { date: 0, merchant: 1, amount: 2 }, sign: "expensePositive" }, source: "fp" },
          period: { from: "2025-01-01", to: "2025-12-31" },
          rows: rows.map((r, i) => ({ ...r, line: i + 2, id: `r${i + 2}`, key: merchantKey(r.merchant) })),
          include: true,
        },
      ],
    };
    return log;
  };
  const box = (v: number) => ({ value: v, state: "confirmed" as const, origin: { kind: "manual" } });

  it("内訳を置き換える候補を承認すると、対策で入れた内訳の合計をそろえる月額を外す（残すと計算に使う合計が変わらない）。今の合計はその額で見せる", () => {
    const s = summaryOf(yearLog());
    const h: CandidateHousehold = { livingExpenses: [{ id: "le", mode: "byCategory", categories: [{ category: "food", monthly: box(100000) }], categoryTotal: box(280000) }] };
    const c = buildCandidates(s, h, { ref: "r", baseMonth: BASE_MONTH, newId: ids() })[0];
    expect(c?.beforeTotal).toBe(280000);
    expect(c?.note).toContain("そろえる額は外し");
    expect(c?.compare).toEqual([{ label: "食費", before: 100000, after: 120100 }]);
    const next = applyCandidates(h, [c as NonNullable<typeof c>], new Set([c?.id as string]), "2026-11-02T10:00:00+09:00");
    expect(next.livingExpenses?.[0]?.categoryTotal).toBeUndefined();
  });

  it("合計で入れている世帯で、今の値より3割以上少なくなる候補は要確認にし、抜けの注意を書く。確定の値が推定に置き換わることも書く", () => {
    const s = summaryOf(yearLog());
    const h: CandidateHousehold = { livingExpenses: [{ id: "le", mode: "total", monthly: box(270000) }] };
    const c = buildCandidates(s, h, { ref: "r", baseMonth: BASE_MONTH, newId: ids() })[0];
    expect(c?.status).toBe("needsReview");
    expect(c?.note).toContain("3割以上少ない");
    expect(c?.note).toContain("確定の値");
    expect(c?.compare).toEqual([{ label: "月の合計", before: 270000, after: 120100 }]);
  });

  it("生活費の行が2つ以上あるときは、どの行を置き換えるかを見出しと説明に書く", () => {
    const s = summaryOf(yearLog());
    const h: CandidateHousehold = { livingExpenses: [{ id: "a", mode: "total", monthly: box(120000) }, { id: "b", mode: "total", monthly: box(100000) }] };
    const c = buildCandidates(s, h, { ref: "r", baseMonth: BASE_MONTH, newId: ids() })[0];
    expect(c?.title).toContain("いちばん上");
    expect(c?.note).toContain("生活費の行が 2 行");
  });
});

describe("再点検で見つかった、直しで新しく出た誤り", () => {
  const H = ["利用日", "利用店名", "利用金額"];
  const BH = ["日付", "内容", "出金金額(円)", "入金金額(円)", "残高(円)", "メモ"];
  const CARD_J: StatementAccount = { id: "cardj", kind: "card", label: "JCB のカード", owner: SELF, issuer: "jcb" };

  it("銀行12か月＋そのカード会社のカード3か月: 覆っていない月の引き落としを「その他」に足さない（カードは自分の期間の月平均で1年を代表する）", async () => {
    const bankRows: string[][] = [BH];
    for (let m = 1; m <= 12; m++) bankRows.push([`2025/${pad(m)}/10`, "JCB", "100,000", "", "1", ""], [`2025/${pad(m)}/27`, "デンキリヨウキン", "8,000", "", "1", ""]);
    const cardRows: string[][] = [H];
    for (const m of [10, 11, 12]) for (const d of [1, 8, 15, 22, 28]) cardRows.push([`2025/${pad(m)}/${pad(d)}`, "ひかりスーパー", "20,000"]);
    const base = take(emptyLog(), await readCsv(bankRows, "bank"), BANK);
    for (const acc of [CARD_J, CARD]) {
      const log = take(base, await readCsv(cardRows, "card"), acc);
      const s = summaryOf(log);
      // 本当は 月 約108,000円（カード 10万＋電気 8千）。前は 18万円を超えた
      expect(within(s.livingTotal, 108000, 0.05), acc.id).toBe(true);
      expect(s.notices.map((n) => n.code)).toContain("S_CARD_PAYMENT_OUTSIDE");
      expect(s.notices.map((n) => n.code)).not.toContain("S_CARD_PAYMENT_KEPT");
    }
  });

  it("銀行12か月の後に主に使うカードの1か月分（30行）を取り込むとき、期間の初期値をほかの口座と同じ1年にしない（12分の1にしない）", async () => {
    const bankRows: string[][] = [BH];
    for (let m = 1; m <= 12; m++) bankRows.push([`2025/${pad(m)}/27`, "デンキリヨウキン", "8,000", "", "1", ""], [`2025/${pad(m)}/05`, "スイドウ", "4,000", "", "1", ""]);
    const log = take(emptyLog(), await readCsv(bankRows, "bank"), BANK);
    const cardRows: string[][] = [H];
    for (let d = 1; d <= 30; d++) cardRows.push([`2025/11/${pad(d)}`, "ひかりスーパー", "5,000"]);
    const out = await readCsv(cardRows, "card");
    expect(suggestImportPeriod(log, CARD.id, out.rows).basis).toBe("usage");
    const s = summaryOf(take(log, out, CARD, suggestImportPeriod(log, CARD.id, out.rows).period));
    expect(within(s.livingTotal, 162000, 0.05)).toBe(true);
  });

  it("使った日の幅が期間の3分の1に満たない口座は知らせる（ほかの明細と同じ期間に広げた口座の見落としに気づけるように）", async () => {
    let log = emptyLog();
    log = take(log, await readCsv([H, ["2025/06/01", "ひかりスーパー", "10,000"], ["2025/06/11", "ひかりスーパー", "10,000"]], "card"), CARD, { from: "2025-01-01", to: "2025-12-31" });
    expect(summaryOf(log).notices.map((n) => n.code)).toContain("S_SPARSE_ACCOUNT");
  });

  it("長音を外す照合は、長音つきで当たらず4文字以上の言葉のときだけ。「カド」「マト」「スパ」などを読み違えない", () => {
    const at = (t: string, bank = true) => lookupBuiltin(merchantKey(t), bank);
    for (const t of ["デビット カドヤ", "ミカドシヨクヒン", "カドカワ", "ナカドオリ シヨクドウ"]) expect(at(t), t).toBeNull();
    expect(at("ヤマト運輸", false)).toBeNull();
    expect(at("トマト銀行", false)).toBeNull();
    expect(at("スパ ラクーア", false)).toBeNull();
    // 「ジーユー」「コーナン」の長音を外した「ジユ」「コナン」では決めない（書店・ドラッグは別の言葉で決まる）
    expect(at("ジュンク堂書店", false)?.category).toBe("recreation");
    expect(at("ジユウガオカ デンタル", false)?.category).not.toBe("clothing");
    expect(at("コナンドラッグ", false)?.category).toBe("dailyGoods");
    expect(at("コナン", false)).toBeNull();
    // 長音を全角のハイフンで書いた引き落としは今までどおり見分ける
    expect(at("ＳＭＢＣ（ミツイスミトモカ－ド")?.issuer).toBe("smbc");
    expect(at("ラクテンカ－ドサ－ビス")?.issuer).toBe("rakuten");
    expect(at("ｾﾌﾞﾝｲﾚﾌﾞﾝ", false)?.category).toBe("food");
  });

  it("カード会社の短い名前は、ほかの言葉の一部では引き落としとみなさない（GOLDカード・オリコン・ニコスマイル）", () => {
    const at = (t: string) => lookupBuiltin(merchantKey(t), true);
    expect(at("GOLDカード")?.issuer).not.toBe("dcard");
    expect(at("オリコン")?.issuer).toBeUndefined();
    expect(at("ニコスマイル")?.issuer).toBeUndefined();
    expect(at("口座振替 JCB")?.issuer).toBe("jcb");
    expect(at("JCB")?.issuer).toBe("jcb");
    expect(at("オリコ")?.issuer).toBe("orico");
    expect(at("Dカード")?.issuer).toBe("dcard");
  });

  it("出ていく振込・送金の相手の名前は、言葉が前にあればどんな形でも残さない（振込手数料は残す）。入金の1語の行も名前を残さない", async () => {
    const out = await readCsv(
      [
        ["日付", "摘要", "摘要内容", "支払い金額", "預かり金額", "差引残高"],
        ["2026/1/5", "振込ＩＢ１", "ヤマダ タロウ", "50,000", "", "1"],
        ["2026/1/6", "振込１", "スズキ ハナコ", "30,000", "", "1"],
        ["2026/1/9", "ことら送金", "タナカ イチロウ", "5,000", "", "1"],
        ["2026/1/10", "ネット振込", "ヤマダ タロウ", "10,000", "", "1"],
        ["2026/1/13", "振込手数料", "", "220", "", "1"],
        ["2026/1/14", "給与ヤマダショウジ", "", "", "250,000", "1"],
        ["2026/1/15", "イオン ハナコ", "", "", "10,000", "1"],
      ],
      "bank",
    );
    const text = JSON.stringify(out.rows);
    for (const name of ["ヤマダ", "スズキ", "タナカ", "ハナコ"]) expect(text, name).not.toContain(name);
    expect(out.rows.find((r) => r.amount === 220)?.merchant).toBe("振込手数料");
  });

  it("家計簿アプリで収入も支出も正の数の書き出しは、支出を負にしない", async () => {
    const out = await readCsv([["日付", "内容", "金額", "カテゴリ"], ["2026/1/5", "ひかりスーパー", "3000", "食費"], ["2026/1/6", "でんき", "8000", "水道・光熱費"], ["2026/1/25", "給与", "300000", "収入"]], "app");
    expect(out.rows.find((r) => r.merchant === "ひかりスーパー")?.amount).toBe(3000);
  });

  it("銀行で「摘要内容」だけ（「摘要」なし）の見出しも、店の名前として読む", async () => {
    const out = await readCsv([["日付", "摘要内容", "お支払金額", "お預り金額", "残高"], ["2026/1/5", "デンキ", "8,000", "", "1"], ["2026/1/6", "ガス", "3,000", "", "1"]], "bank");
    expect(out.rows.map((r) => [r.merchant, r.amount])).toEqual([
      ["デンキ", 8000],
      ["ガス", 3000],
    ]);
  });

  it("取り消し: 項目の後に区分を決めても、取り消すと覚えた辞書の行を消す。ほかの世帯でも覚えた行は消さない", async () => {
    const out = await readCsv([H, ["2026/10/03", "あおばの謎の店", "3,000"]], "card");
    const log = take(emptyLog(), out, CARD);
    const imp = log.imports[0] as StatementLog["imports"][number];
    const row = imp.rows[0] as StatementLog["imports"][number]["rows"][number];
    const t1 = "2026-11-02T10:00:00+09:00";
    const d1 = applyDecisions(log, [{ importId: imp.id, rowId: row.id, category: "food" }], t1);
    const d2 = applyDecisions(d1, [{ importId: imp.id, rowId: row.id, bucket: "household" }], "2026-11-02T10:03:00+09:00");
    const me = "00000000-0000-4000-8000-0000000000f1";
    const other = "00000000-0000-4000-8000-0000000000f2";
    const cancel = [{ importId: imp.id, rowId: row.id, category: null, bucket: null, share: null, owner: null }];
    const later = "2026-11-02T10:05:00+09:00";
    expect(forgetFromDecisions(d2, cancel, [{ key: row.key, category: "food", at: t1, from: [me] }], later, undefined, me)).toEqual([{ key: row.key, category: "otherLiving", at: later, removed: true }]);
    expect(forgetFromDecisions(d2, cancel, [{ key: row.key, category: "food", at: t1, from: [me, other] }], later, undefined, me)).toEqual([]);
  });

  it("明細に書かれた期間より使った日がずっと短いときは知らせる。書かれた期間から少し外れた行が1割以下なら、書かれた期間を使う", async () => {
    const rows = [["照会期間", "2025/01/01", "2025/12/31"], H];
    for (const m of [10, 11, 12]) for (const d of [5, 15, 25]) rows.push([`2025/${pad(m)}/${pad(d)}`, "ひかりスーパー", "10,000"]);
    const out = await readCsv(rows, "card");
    expect(out.issues.map((i) => i.code)).toContain("S_PERIOD_LONGER");
    const rows2 = [["ご利用期間", "2025/09/16～2025/10/15"], H, ["2025/09/14", "ひかりスーパー", "1,000"]];
    for (let d = 16; d <= 30; d += 2) rows2.push([`2025/09/${pad(d)}`, "ひかりスーパー", "1,000"]);
    for (let d = 1; d <= 15; d += 2) rows2.push([`2025/10/${pad(d)}`, "ひかりスーパー", "1,000"]);
    const out2 = await readCsv(rows2, "card");
    // 2回目の再点検: 外れた行の分だけ広げず、書かれた期間をそのまま使う（外れた行は知らせる）
    expect(take(emptyLog(), out2, CARD).imports[0]?.period).toEqual({ from: "2025-09-16", to: "2025-10-15" });
  });

  it("入払区分の「購入」を入金と読まない", async () => {
    const out = await readCsv([["取引日", "取引区分", "摘要", "金額", "残高"], ["2026/1/5", "購入", "ひかりスーパー", "3,000", "1"], ["2026/1/6", "振込入金", "キユウヨ", "300,000", "1"]], "bank");
    expect(out.rows.map((r) => r.amount)).toEqual([3000, -300000]);
  });
});

describe("2回目の再点検", () => {
  it("短い名前のカード会社の引き落としを、半角カナの長音・切れた「（カ」・「○ガツブン」が付いても見分ける。ほかの言葉の一部では決めないまま", () => {
    const at = (t: string) => lookupBuiltin(merchantKey(t), true)?.issuer;
    expect(at("JCBｶ-ﾄﾞ")).toBe("jcb");
    expect(at("ｴﾎﾟｽｶ-ﾄﾞ")).toBe("epos");
    expect(at("JCB（カ")).toBe("jcb");
    expect(at("オリコ（カ")).toBe("orico");
    expect(at("JCB 12ガツブン")).toBe("jcb");
    expect(at("JCB 12月分")).toBe("jcb");
    expect(at("GOLDカード")).toBeUndefined();
    expect(at("オリコン")).toBeUndefined();
    expect(at("ニコスマイル")).toBeUndefined();
  });

  it("書かれた期間の外の分割の行が1つあっても、期間を広げない（月平均が7分の1にならない）。期間の外の行は知らせる", async () => {
    const rows: string[][] = [["ご利用期間", "2025/09/16～2025/10/15"], ["利用日", "利用店名", "利用金額"], ["2025/03/10", "あおばデンキ", "5,000"]];
    for (let k = 0; k < 30; k++) {
      const d = new Date(Date.UTC(2025, 8, 16 + k)).toISOString().slice(0, 10).replace(/-/gu, "/");
      rows.push([d, "ひかりスーパー", "5,000"]);
    }
    const out = await readCsv(rows, "card");
    const log = take(emptyLog(), out, CARD);
    expect(log.imports[0]?.period).toEqual({ from: "2025-09-16", to: "2025-10-15" });
    const s = summaryOf(log);
    expect(within(s.livingTotal, 155000, 0.05)).toBe(true);
    expect(s.notices.map((n) => n.code)).toContain("S_ROWS_OUTSIDE_PERIOD");
  });

  it("家計簿アプリの符号: 収入でない行の符号が同数でも、収入の行の符号で決める", async () => {
    const out = await readCsv([["日付", "内容", "金額", "カテゴリ"], ["2026/1/5", "ひかりスーパー", "-3000", "食費"], ["2026/1/25", "給与", "300000", "収入"], ["2026/1/26", "あおばの店", "5000", "未分類"]], "app");
    expect(out.mapping.sign).toBe("expenseNegative");
    expect(out.rows.find((r) => r.merchant === "ひかりスーパー")?.amount).toBe(3000);
  });
});
