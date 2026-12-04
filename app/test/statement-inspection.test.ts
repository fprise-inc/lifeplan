// 明細から出す（0034）: 点検で見つかった画面の側の不具合の再現（0034 の 2026-12-05 の追記）。
// 期間の初期値・期間の短い口座の割り方・確認する行の重なり・取り消し・今の合計・閉じる前の確認・画面の言葉
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approvalTime } from "../src/workspace/hearing/sheet.ts";
import { fromRequest, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { withRefreshedEstimates } from "../src/workspace/input/estimates.ts";
import { addAccount, addImport, analyze, approve, beforeText, candidatesOf, decide, importPeriodProblem, logOf, otherReview, readFile, readingPeriod, shortAccountChoice, widenAccountPeriod, withLog, type ReadOk } from "../src/workspace/statement/model.ts";
import { APP_DIR } from "../scripts/lib.ts";
import { modelHousehold } from "./helpers.ts";

const AT = approvalTime(new Date(2026, 10, 2, 10, 0, 0));
let n = 0;
const seq = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const src = (...p: string[]) => readFileSync(join(APP_DIR, "src", ...p), "utf8");

const HEAD = "利用日,利用店名,利用金額";
const csv = (rows: string[]) => new TextEncoder().encode(`${HEAD}\n${rows.join("\n")}\n`);

async function readOk(rows: string[]): Promise<ReadOk> {
  const out = await readFile(csv(rows), "card", []);
  if (!out.ok) throw new Error(JSON.stringify(out.issues));
  return out;
}

function household(): { wh: WorkingHousehold; self: string } {
  const wh = withRefreshedEstimates(fromRequest(modelHousehold("salariedCoupleTwoKids")));
  const self = wh.request.input.household.members.find((m) => m.kind === "self")!.id;
  return { wh, self };
}

/** 12か月のカード（毎月15日に4万円）を取り込んだ世帯 */
async function yearCard(): Promise<{ wh: WorkingHousehold; self: string }> {
  const { wh, self } = household();
  let log = addAccount(logOf(wh), { kind: "card", label: "ご本人のカード", owner: self }, "acc-a");
  log = addAccount(log, { kind: "card", label: "配偶者のカード", owner: self }, "acc-b");
  const rows = Array.from({ length: 12 }, (_, k) => `2025/${String(k + 1).padStart(2, "0")}/15,ひかりスーパー,40000`);
  const r = addImport(log, await readOk(rows), { id: seq(), account: "acc-a", at: AT, period: { from: "2025-01-01", to: "2025-12-31" } });
  if (!r.ok) throw new Error(r.reason);
  return { wh: withLog(wh, r.log), self };
}

describe("期間の初期値と、期間の短い口座", () => {
  it("ほとんど使わないカード（2行）を取り込むときの期間の初期値は、ほかの口座の明細と同じ期間（使った日の数日で割らない）", async () => {
    const { wh } = await yearCard();
    const few = await readOk(["2025/06/01,ひかりスーパー,10000", "2025/06/11,ひかりスーパー,10000"]);
    const p = readingPeriod(logOf(wh), "acc-b", [few], few.rows.map((r) => r.date));
    expect(p).toMatchObject({ basis: "household", period: { from: "2025-01-01", to: "2025-12-31" } });
    // 同じ口座の続きの明細は、その口座の期間にしない（ほかの口座の明細だけを見る）
    expect(readingPeriod(logOf(wh), "acc-a", [few], few.rows.map((r) => r.date)).basis).toBe("usage");
  });

  it("あとから短い口座が入ったときは、結果で2つの割り方の月平均を見せ、「ほかの明細と同じ期間で割る」で期間を広げられる", async () => {
    const { wh } = await yearCard();
    const few = await readOk(["2025/06/01,ひかりスーパー,10000", "2025/06/11,ひかりスーパー,10000"]);
    const r = addImport(logOf(wh), few, { id: seq(), account: "acc-b", at: AT });
    if (!r.ok) throw new Error(r.reason);
    const wh2 = withLog(wh, r.log);
    const s = analyze(wh2, []).summary;
    expect(s.shortAccounts.map((a) => a.account)).toEqual(["acc-b"]);
    const ch = shortAccountChoice(wh2, [], "acc-b", { from: s.from!, to: s.to! });
    expect(ch.own).toBeGreaterThan(60000);
    expect(ch.wide).toBeLessThan(43000);
    const widened = widenAccountPeriod(r.log, "acc-b", { from: s.from!, to: s.to! });
    expect(analyze(withLog(wh, widened), []).summary.shortAccounts).toEqual([]);
  });
});

describe("書かれた期間の外の行（2回目の再点検）", () => {
  it("明細に書かれた期間の外の分割の行が1割以下なら、書かれた期間のまま取り込め、期間を直すときもその行は外のままでよい", async () => {
    const { wh, self } = household();
    const log = addAccount(logOf(wh), { kind: "card", label: "ご本人のカード", owner: self }, "acc-a");
    const rows = ["2025/03/10,あおばデンキ,5000", ...Array.from({ length: 30 }, (_, k) => `${new Date(Date.UTC(2025, 8, 16 + k)).toISOString().slice(0, 10).replace(/-/gu, "/")},ひかりスーパー,5000`)];
    const out = await readFile(new TextEncoder().encode(`ご利用期間,2025/09/16～2025/10/15\n${HEAD}\n${rows.join("\n")}\n`), "card", []);
    if (!out.ok) throw new Error(JSON.stringify(out.issues));
    const p = readingPeriod(log, "acc-a", [out], out.rows.map((r) => r.date));
    expect(p).toMatchObject({ basis: "statement", period: { from: "2025-09-16", to: "2025-10-15" } });
    const r = addImport(log, out, { id: seq(), account: "acc-a", at: AT, period: p.period });
    if (!r.ok) throw new Error(r.reason);
    const id = r.log.imports[0]!.id;
    expect(importPeriodProblem(r.log, id, { from: "2025-09-15", to: "2025-10-15" })).toBeNull();
    // 書かれた期間でない期間は、今までどおり使った日を含める
    expect(addImport(log, out, { id: seq(), account: "acc-a", at: AT, period: { from: "2025-09-17", to: "2025-10-15" } })).toEqual({ ok: false, reason: "period" });
  });
});

describe("確認する行・取り消し", () => {
  it("辞書で分からない店の行は、上のまとめで項目を決めるまで下の確認する行に出さない（同じ行が2か所に出ない）", async () => {
    const { wh, self } = household();
    const log = addAccount(logOf(wh), { kind: "card", label: "ご本人のカード", owner: self }, "acc-a");
    const r = addImport(log, await readOk(["2026/10/03,あおばの謎の店,180000", "2026/10/05,ひかりスーパー,3000"]), { id: seq(), account: "acc-a", at: AT });
    if (!r.ok) throw new Error(r.reason);
    const an = analyze(withLog(wh, r.log), []);
    // 分からない店で、1回だけの高額の支払いでもある行（2つの理由がある）
    expect(an.review.find((x) => x.merchant === "あおばの謎の店")?.reasons).toEqual(expect.arrayContaining(["unknownMerchant", "annualUnsure"]));
    expect(an.unknown.map((u) => u.label)).toEqual(["あおばの謎の店"]);
    expect(otherReview(an.review).map((x) => x.merchant)).not.toContain("あおばの謎の店");
  });

  it("決めた行を「取り消す」と、その決めたことで覚えた辞書の行も消す（辞書の項目に戻るだけで取り消せない、にしない）", async () => {
    const { wh, self } = household();
    const log = addAccount(logOf(wh), { kind: "card", label: "ご本人のカード", owner: self }, "acc-a");
    const r = addImport(log, await readOk(["2026/10/03,あおばの謎の店,3000"]), { id: seq(), account: "acc-a", at: AT });
    if (!r.ok) throw new Error(r.reason);
    const imp = r.log.imports[0]!;
    const row = imp.rows[0]!;
    const d1 = decide(r.log, [{ importId: imp.id, rowId: row.id, category: "food" }], [], AT);
    expect(d1.learn).toEqual([expect.objectContaining({ key: row.key, category: "food", at: AT })]);
    const later = approvalTime(new Date(2026, 10, 2, 10, 5, 0));
    const d2 = decide(d1.log, [{ importId: imp.id, rowId: row.id, category: null, bucket: null, share: null, owner: null }], d1.learn, later);
    expect(d2.learn).toEqual([expect.objectContaining({ key: row.key, removed: true, at: later })]);
  });
});

describe("生活費の候補（対策で入れた内訳の合計をそろえる月額）", () => {
  it("今の内訳の合計は、そろえる月額があればその額で見せ、承認すると、そろえる月額を外す（計算に使う合計が明細の額になる）", async () => {
    const { wh: base } = await yearCard();
    const hh = base.request.input.household;
    const living = hh.livingExpenses?.[0];
    if (living === undefined) throw new Error("生活費の行が無い");
    const box = (v: number) => ({ value: v, state: "confirmed" as const, origin: { kind: "manual" as const } });
    const withTotal = { ...living, mode: "byCategory" as const, categories: [{ category: "food" as const, monthly: box(100000) }], categoryTotal: box(280000) };
    const wh: WorkingHousehold = { ...base, request: { ...base.request, input: { ...base.request.input, household: { ...hh, livingExpenses: [withTotal, ...(hh.livingExpenses ?? []).slice(1)] } } } };
    const an = analyze(wh, []);
    const ref = "00000000-0000-4000-8000-0000000000c1";
    const list = candidatesOf(wh, an.summary, ref, seq);
    const c = list.find((x) => x.collection === "livingExpenses")!;
    expect(beforeText(c)).toBe("今の内訳の合計は 月280,000円");
    const next = approve(wh, [c], new Set([c.id]), an.summary, ref, AT);
    expect((next.request.input.household.livingExpenses?.[0] as { categoryTotal?: unknown }).categoryTotal).toBeUndefined();
  });
});

describe("画面（ソースの文字で見る）", () => {
  const st = src("workspace", "statement", "StatementPanel.tsx");

  it("読んだのに取り込んでいない明細があるときは、閉じる前に聞く（外側を押す・Esc・×・閉じる）。手順を切り替えても読んだ明細は残す", () => {
    expect(st).toContain("取り込んでいない明細があります。閉じると、読んだ明細と画像の横で直した行は消えます。閉じますか。");
    expect(st).toMatch(/<div class="scrim" onClick=\{close\}/);
    expect(st).toContain("<CloseX onClose={close} />");
    expect(st).toMatch(/useEscClose\(askClose \? \(\) => setAskClose\(false\) : close\)/);
    expect(st).toContain('<div hidden={step !== "import"}>');
  });

  it("画面に内部の言葉を出さない（推し量りました・事務所で覚えます・迷う行・指紋・金額の向き）。欄のエラーは大きな余白の .fatal を使わない", () => {
    const shown = st
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*\*|\{\/\*)/u.test(l))
      .join("\n");
    for (const w of ["推し量りました", "事務所で覚えます", "迷う行", "指紋", "金額の向き"]) expect(shown, w).not.toContain(w);
    expect(st).not.toContain('class="fatal"');
  });

  it("基本生活費の見出しの横の「明細から出す」には、別のパネルが開く印（↗）を付けない（今のパネルを閉じて入れ替わるリンク）", () => {
    const fv = src("workspace", "input", "FieldViews.tsx");
    expect(fv).toMatch(/data-section-link=\{section\.key\}>\s*\{link\.label\}\s*<\/button>/);
  });

  it("はじめて口座を登録したときも、取り込みの手順で最初の口座が選ばれている（再点検）", () => {
    expect(st).toContain("const acc = log.accounts.find((a) => a.id === account) ?? log.accounts[0] ?? null;");
  });

  it("取り込んでいない明細があるときは、承認してもパネルを閉じない（閉じるときに確認する。再点検）", () => {
    expect(st).toMatch(/onApprove\(next\);\s*\/\/[^\n]*\n\s*if \(pending\) \{\s*setMsg\(`\$\{n\}件を現状に入れました。取り込んでいない明細があるので、パネルを開いたままにしています/);
  });

  it("取り消しで辞書の行を消すかどうかに、保存した世帯の内部ID を渡す（ほかの世帯でも覚えた行は消さない。再点検）", () => {
    expect(st).toContain("decide(log, decisions, office.dictionary, at, householdId)");
  });

  it("承認して戻ったときの知らせに、現状に入れてあり「保存」が要らないことを書く", () => {
    expect(src("workspace", "input", "InputView.tsx")).toContain("明細から${approved}件を現状に入れました（推定の値として。このパネルの「保存」は要りません）");
  });
});
