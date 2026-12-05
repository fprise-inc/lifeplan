// AI接続口のプランの動かす項目（0195・0201）: 接続口に同梱する入口（src/connector/plan.ts）が、画面の結果のタブのプランと同じ関数で、
// プランの候補と同じ書き方（対象・入力項目ID・値）の変更を当て、画面でつまみを動かしたときと同じ計算の要求を作ること。
// 接続口のテスト（crates/lifeplan/tests/mcp_connector.rs の plan_changes_match_the_screen）は、ここで作る見本（変更と画面の数字・根拠）を、
// 本物の接続口に MCP で計算させて比較する。見本を作り直すときは LIFEPLAN_UPDATE_FIXTURES=1 で流す
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyPlan, listPlanItems, pickPlanItem } from "../src/connector/plan.ts";
import { forEngine } from "../src/engine/moneyRows.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import { candidateRows, itemName } from "../src/workspace/ai/model.ts";
import { demoHousehold } from "../src/workspace/catalog.ts";
import { buildEvidence } from "../src/workspace/evidence.ts";
import { fromRequest, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { AMOUNT_LIMITS, candidateRefOf, type CandidateRef } from "../src/workspace/plans/candidates.ts";
import { buildCatalog, type Catalog, type ItemValue } from "../src/workspace/plans/items.ts";
import { applyValues } from "../src/workspace/plans/plans.ts";
import { roles } from "../src/workspace/roles.ts";
import { full, modelHousehold, preview, screenTotals, screenYears } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..", "..");
const FIXTURE = join(REPO, "crates", "lifeplan", "tests", "fixtures", "plan", "expected.json");
const ALLOWLIST = (JSON.parse(readFileSync(join(REPO, "crates", "ai-share", "data", "reduced-allowlist.json"), "utf8")) as { items: string[] }).items;

interface Listed {
  target: string;
  item: string;
  at?: string[];
  lever?: string;
  place?: string;
  label: string;
  group: string;
  value: ItemValue;
  kind: string;
  min?: number;
  max?: number;
  proposable: boolean;
}
interface Row {
  target: string;
  item: string;
  label: string;
  place?: string;
  status: "applied" | "same" | "restored" | "replaced" | "rejected";
  reason?: string;
}

type Change = { target: string; item: string; at?: string[]; lever?: string; value: unknown };
const list = (req: EngineRequest, args: Record<string, unknown>) => JSON.parse(listPlanItems(JSON.stringify(req), JSON.stringify(args), "null")) as { status: string; items: Listed[]; total: number; count: number; unlisted: number };
/** 一覧の1件の選び方（対象・入力項目ID と、添えてあれば場所） */
const refOf = (x: Listed | CandidateRef & { item: string }): Omit<Change, "value"> => ({ target: x.target, item: x.item, ...(x.at !== undefined ? { at: [...x.at] } : {}), ...(x.lever !== undefined ? { lever: x.lever } : {}) });
const apply = (req: EngineRequest, changes: Change[], sampleId?: string) =>
  JSON.parse(applyPlan(JSON.stringify(req), JSON.stringify(changes), JSON.stringify({ args: sampleId !== undefined ? { sampleId } : {}, office: null }))) as { status: string; request?: EngineRequest; changes: Row[] };

/** 画面と同じく見本の世帯を開いたときの作業中の世帯と動かす項目の一覧（App.tsx の見本を開く所: 見本の定年後の働き方・目盛り） */
function screen(id: string): { req: EngineRequest; wh: WorkingHousehold; cat: Catalog } {
  const req = modelHousehold(id);
  const self = roles(req).find((r) => r.key === "self")!.member.id;
  const demo = demoHousehold(id) ?? null;
  const re = demo?.reemployment;
  const wh = fromRequest(req, re !== undefined ? { postRetirement: { [self]: { ...re, type: re.type as "contract" } } } : {});
  return { req, wh, cat: buildCatalog(wh, self, demo) };
}

/** 画面でつまみを動かしたときの要求（結果のタブの動かした値 → applyValues）と、接続口に渡す同じ変更（一覧の対象・入力項目ID） */
/** 世帯の要求の中の、元の世帯に無い ID（当てるときに新しく振る ID）を、現れる順の印に置き換える */
function freshIds(input: unknown, original: EngineRequest): unknown {
  const known = JSON.stringify(original);
  const seen = new Map<string, string>();
  const text = JSON.stringify(input).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
    if (known.includes(id)) return id;
    if (!seen.has(id)) seen.set(id, `new-${seen.size + 1}`);
    return seen.get(id) as string;
  });
  return JSON.parse(text) as unknown;
}

function both(id: string, moves: Record<string, (now: ItemValue) => ItemValue>) {
  const s = screen(id);
  const listed = list(s.req, { sampleId: id, fields: true }).items;
  const values: Record<string, ItemValue> = {};
  const changes: Change[] = [];
  for (const [key, f] of Object.entries(moves)) {
    // 物の ID の所は * で書く（例 loan:*:prepay）
    const re = new RegExp(`^${key.split("*").map((p) => p.replace(/[.:/]/g, "\\$&")).join("[^:]+")}$`);
    const it = s.cat.items.find((x) => re.test(x.key));
    expect(it, `${id} に ${key} がありません`).toBeDefined();
    const v = f(it!.read(s.wh));
    values[it!.key] = v;
    // 一覧の同じ項目の選び方（場所だけ違う項目は場所も。0201）で渡す
    const ref = candidateRefOf(it!, s.wh, s.cat);
    expect(ref, `${id} の ${it!.label} を選べません`).not.toBeNull();
    const l = listed.find((x) => JSON.stringify(refOf(x)) === JSON.stringify(refOf({ ...ref!, item: it!.item })));
    expect(l, `${id} の一覧に ${it!.label} がありません`).toBeDefined();
    expect(l!.label).toBe(it!.label);
    changes.push({ ...refOf(l!), value: v });
  }
  return { s, changes, screenRequest: applyValues(s.wh, values, s.cat) };
}



/** 渡された世帯の定年後の働き方の条件（60歳で定年・再雇用で年収300万円） */
const SHARED_POST = { fromAge: 60, type: "contract" as const, annualSalary: 3000000 };

/** 見本に入れる変更（世帯・動かす項目のキー → 値の作り方） */
const CASES: { name: string; sample: string; moves: Record<string, (now: ItemValue) => ItemValue>; ask?: { row: string; year: number } }[] = [
  { name: "働く最後の年齢を63歳に", sample: "salariedCoupleTwoKids", moves: { "lever:retireAge": () => 63 }, ask: { row: "salary:self", year: 2043 } },
  { name: "年金の受け取りを68歳から・生活費を月28万円・NISA を月3万円", sample: "salariedCoupleTwoKids", moves: { "lever:pensionAge": () => 68, "lever:livingMonthly": () => 280000, "lever:nisaMonthly": () => 30000 } },
  {
    name: "配偶者を正社員の年収300万円に・繰上返済300万円・変動金利を2030年から1%上げる",
    sample: "salariedCoupleTwoKids",
    moves: { "spouse:*:work": () => ({ type: "regular", annual: 3000000 }), "loan:*:prepay": () => 3000000, "rates:shift": () => ({ add: "0.01", from: "2030-01" }) },
  },
  { name: "物価上昇率を1.5%に（入力の欄から作った項目）", sample: "sampleSelfEmployedFamily", moves: { "field:assume/inflation": () => "0.015" } },
  // 対策「FP顧問料」（入れる・入れない）は 0288 でなくした。顧問料は入力の欄から作った項目で動かす
  { name: "FP顧問料の継続の顧問料を年18万円に（入力の欄から作った項目）", sample: "advisoryFeeProposal", moves: { "field:ev/fee/*/rec/annual": () => 180000 } },
  { name: "働く最後の年齢を65歳に（定年後の働き方のある見本）", sample: "reemployment", moves: { "lever:retireAge": () => 65 } },
  // ここから場所だけ違う項目（0201。場所 at か合成の対策 lever を添えて選ぶ）
  { name: "資産運用の毎月の積立額を月3万円・積立をやめる年齢を55歳に", sample: "salariedCoupleTwoKids", moves: { "inv:monthly": () => 30000, "inv:stop": () => 55 }, ask: { row: "financial", year: 2045 } },
  { name: "取り崩しを70歳から月10万円に", sample: "salariedCoupleTwoKids", moves: { "inv:wStart": () => 70, "inv:wAmt": () => 100000 } },
  { name: "黒字のうち貯まる割合を8割に", sample: "salariedCoupleTwoKids", moves: { "surplus:ratio": () => "0.8" } },
  { name: "第2子の大学の学費を年150万円・第1子の塾を月3万円に（教育の段階ごとの欄）", sample: "salariedCoupleTwoKids", moves: { "field:edu/*/stage/3/annual": () => 1500000, "field:edu/*/lesson/0/monthly": () => 30000 } },
  { name: "退職後の生活費の割合を0.65に・住宅ローンの金利の段階2を1.5%に", sample: "salariedCoupleTwoKids", moves: { "field:living/*/stage/1/ratio": () => "0.65", "field:housing/debt/*/rate/1/rate": () => "0.015" } },
  { name: "定年後の予定の定年を62歳に（働く最後の年齢とは別の欄）", sample: "salariedCoupleTwoKids", moves: { "field:work/*/mainEnd": () => 62 } },
  // 0203: 変動金利の見込み（入力の「金利の見込み」の欄と同じ型・同じ関数。合成の対策 loanRateOutlook の場所で選ぶ）
  { name: "変動金利の見込みを10年で2%上がるに（金利の見込みの欄と同じ型）", sample: "salariedCoupleTwoKids", moves: { "loan:*:outlook": () => ({ adds: ["0.01", "0.02"] }) }, ask: { row: "housing", year: 2040 } },
  { name: "変動金利の見込みを5年ごとに＋0.25%（15年まで）", sample: "protectionNeed", moves: { "loan:*:outlook": () => ({ adds: ["0.0025", "0.005", "0.0075"] }) } },
  // 0206: 前は要素の ID を持たなかった並びの要素（資産の配分の行・旧NISA の買付の年ごとの内訳・借り換えとその新しい金利）。場所 at に要素の ID
  { name: "資産の配分の1行目の割合を3割に（資産の配分の行）", sample: "dualAssetsTwoKids", moves: { "field:sav/*/mix/0/share": () => "0.3" } },
  { name: "旧NISA の買付の年1の時価を50万円に（買付の年ごとの内訳）", sample: "nisaWithdrawal", moves: { "field:sav/*/lot/0/value": () => 500000 } },
  { name: "借り換えの新しい金利を1.2%・費用を40万円に（借り換えとその新しい金利の段）", sample: "pairLoan", moves: { "field:housing/debt/*/refinance/0/rate": () => "0.012", "field:housing/debt/*/refinance/0/costs": () => 400000 } },
];

/** 見本の棚の世帯（data/modelHouseholds の全部） */
const MODEL_IDS = readdirSync(join(REPO, "data", "modelHouseholds"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.slice(0, -5));
/** 既定の一覧の「働く最後の年齢」の項目の数 */
const levers = (items: Listed[]) => items.filter((x) => x.label.includes("働く最後の年齢")).length;
/** 見本の世帯ごとの、既定の一覧の「働く最後の年齢」の項目の数（世帯ごとの1件が入れ、まとめの1件が合計を見る） */
const leverCounts = new Map<string, number>();

describe("AI接続口のプランの動かす項目（0195）", () => {
  // 見本の世帯ごとに1件ずつ（1件にまとめると見本が増えるたびに長くなり、重い実行機で時間の上限に当たっていた）。確かめる中身は前と同じ
  it.each(MODEL_IDS)("どの見本の世帯でも、一覧の項目をそのまま当てはめると同じ項目に当たり、入力項目は縮約版で AI に渡る項目（%s）", (id) => {
    const req = modelHousehold(id);
    const got = list(req, { sampleId: id, fields: true });
    expect(got.status, id).toBe("ok");
    expect(got.count, id).toBe(got.total);
    // 場所だけ違う項目も、場所を添えてすべて出す（0201）
    expect(got.unlisted, id).toBe(0);
    // 世帯のデータに書かれている要素の ID（項目ごとに作り直さない。世帯ごとに1回）
    const saved = JSON.stringify(fromRequest(req).request.input);
    for (const it of got.items) {
      expect(ALLOWLIST, `${id} ${it.label}`).toContain(it.item);
      // 場所を添えた項目は、人が読める区別も添える。場所は at か lever のどちらか1つ。プランの候補に出せないのは、場所に世帯のデータに
      // 書かれていない要素の ID（ID を持たない並びの要素に場所から振る ID）がある項目だけ（渡された世帯では元の ID に戻せない）
      expect(it.at !== undefined && it.lever !== undefined, `${id} ${it.label}`).toBe(false);
      expect(it.place !== undefined, `${id} ${it.label}`).toBe(it.at !== undefined || it.lever !== undefined);
      // 資産の配分の行・旧NISA の買付の年ごとの内訳・借り換えとその金利の段も要素の ID を持つので（0206）、見本の世帯ではどの項目もプランの候補に出せる
      const derived = (it.at ?? []).some((a) => /^[0-9a-f-]{36}$/.test(a) && !saved.includes(`"${a}"`));
      expect(derived, `${id} ${it.label}`).toBe(false);
      expect(it.proposable, `${id} ${it.label}`).toBe(true);
      // 今の値のまま当てると「今と同じ値」で、要求は変わらない
      if (it.value === null) continue;
      const r = apply(req, [{ ...refOf(it), value: it.value }], id);
      expect(r.status, `${id} ${it.label} ${JSON.stringify(r.changes)}`).toBe("ok");
      expect(r.changes[0]!.label, `${id}`).toBe(it.label);
      expect(r.changes[0]!.status, `${id} ${it.label}`).toBe("same");
      expect(r.request, `${id} ${it.label}`).toEqual(req);
    }
    // 場所を添えた項目を、場所を外した今までの書き方で渡すと、今までどおり（1つに決まらず当てないか、同じ入力項目ID の対策の固定の項目に
    // 当たる）。同じ項目に当たるのは、前提を対象にする前提条件でない入力項目（プランの候補に出せるよう場所を添えた物）だけ
    for (const it of got.items.filter((x) => x.at !== undefined || x.lever !== undefined)) {
      if (it.value === null) continue;
      const r = apply(req, [{ target: it.target, item: it.item, value: it.value }], id);
      if (r.status === "ok" && r.changes[0]!.label === it.label) expect(it.target === "assumptions" && !it.item.startsWith("assumptions."), `${id} ${it.label}`).toBe(true);
    }
    // 既定の一覧は対策・資産運用・貯まり方・よく使う項目だけ
    const short = list(req, { sampleId: id });
    expect(short.items.every((x) => ["対策", "資産運用", "貯まり方", "よく使う"].includes(x.group)), id).toBe(true);
    leverCounts.set(id, levers(short.items));
  });

  it("どの見本の世帯でも（まとめ）: 見本の世帯は40件より多く、既定の一覧の「働く最後の年齢」は合わせて30件より多い", () => {
    expect(MODEL_IDS.length).toBeGreaterThan(40);
    // 上の世帯ごとの1件が数えた数を使う（その1件を流していない〔名前で絞って流した〕世帯は、ここで数える）
    const total = MODEL_IDS.reduce((a, id) => a + (leverCounts.get(id) ?? levers(list(modelHousehold(id), { sampleId: id }).items)), 0);
    expect(total).toBeGreaterThan(30);
  });

  it("画面でつまみを動かしたときと同じ計算の要求を作り、関係する欄も一緒に動く", () => {
    for (const c of CASES) {
      const { s, changes, screenRequest } = both(c.sample, c.moves);
      const got = apply(s.req, changes, c.sample);
      expect(got.status, `${c.name} ${JSON.stringify(got.changes)}`).toBe("ok");
      expect(got.changes.every((r) => r.status === "applied"), c.name).toBe(true);
      // 当てるときに新しく振る ID（金利の見込みの段など。0203）は、現れる順の印にして比較する（ID は計算に使わない）
      expect(freshIds(got.request!.input, s.req), c.name).toEqual(freshIds(screenRequest.input, s.req));
      expect(got.request!.trace).toBe(s.req.trace);
    }
    // 働く最後の年齢: 雇用の終わりだけでなく、生活費の退職の段階・積立の終わりも動く（欄を1つだけ動かす JSON Pointer の変更とは違う）
    const { s, changes } = both("salariedCoupleTwoKids", { "lever:retireAge": () => 63 });
    const out = apply(s.req, changes, "salariedCoupleTwoKids").request!.input.household;
    const before = s.req.input.household;
    const stage = (h: typeof before) => (h.livingExpenses ?? [])[0]!.stages!.map((x) => JSON.stringify(x.at));
    expect(stage(out)).not.toEqual(stage(before));
    expect(JSON.stringify(out.accounts)).not.toBe(JSON.stringify(before.accounts));
  });

  it("当てはまらない変更（対象・入力項目ID の違い・値の形・範囲の外）があれば、何も当てずに理由を返す", () => {
    const S = "salariedCoupleTwoKids";
    const req = modelHousehold(S);
    const items = list(req, { sampleId: S }).items;
    const retire = items.find((x) => x.label.includes("働く最後の年齢"))!;
    const ok = { target: retire.target, item: retire.item, value: 63 };
    for (const bad of [
      { target: retire.target, item: retire.item, value: 40 },
      { target: retire.target, item: retire.item, value: "六十三" },
      { target: "00000000-0000-4000-8000-000000000000", item: retire.item, value: 63 },
      { target: retire.target, item: "member.sex", value: "male" },
    ]) {
      const r = apply(req, [ok, bad], S);
      expect(r.status, JSON.stringify(bad)).toBe("rejected");
      expect(r.request).toBeUndefined();
      expect(r.changes[0]!.status).toBe("applied");
      expect(r.changes[1]!.status).toBe("rejected");
      expect(r.changes[1]!.reason).toBeTruthy();
    }
    // 本人のいない入力
    const none = { ...req, input: { ...req.input, household: { ...req.input.household, members: [] } } } as EngineRequest;
    expect(apply(none, [ok]).status).toBe("noSelf");
    expect(list(none, {}).status).toBe("noSelf");
    // 画面の部品が読めない形の入力
    for (const input of [{}, { household: "x" }]) {
      const bad = { trace: "none", input } as unknown as EngineRequest;
      expect(apply(bad, [ok]).status).toBe("badInput");
      expect(list(bad, {}).status).toBe("badInput");
    }
  });

  it("金額の上の端: 円と万円の取り違え・桁の誤り（月1兆円の生活費など）は、範囲を添えて取り込まない（独立した点検の見本）", () => {
    const S = "salariedCoupleTwoKids";
    const req = modelHousehold(S);
    const items = list(req, { sampleId: S }).items;
    const living = items.find((x) => x.item === "livingExpense.monthly")!;
    const at = (value: number) => apply(req, [{ target: living.target, item: living.item, value }], S);
    // 上の端（月1億円）ちょうどまでは当てる
    expect(at(AMOUNT_LIMITS.monthly).status).toBe("ok");
    for (const value of [1_000_000_000_000, AMOUNT_LIMITS.monthly + 10_000]) {
      const r = at(value);
      expect(r.status, String(value)).toBe("rejected");
      expect(r.changes[0]!.reason).toContain("月1億円まで");
    }
    // 入力の欄から作った金額の項目（年額・一時の額）も同じ
    const all = list(req, { sampleId: S, fields: true }).items;
    let checked = 0;
    for (const [unit, limit, text] of [
      [/年額/, AMOUNT_LIMITS.annual, "年10億円まで"],
      [/1回の額|（額・/, AMOUNT_LIMITS.once, "（100億円まで）"],
    ] as const) {
      const it = all.find((x) => x.kind === "amount" && unit.test((x as { unit?: string }).unit ?? "") && typeof x.value === "number" && x.value < limit);
      expect(it, String(unit)).toBeDefined();
      if (it === undefined) continue;
      checked += 1;
      const ref = { target: it.target, item: it.item, ...(it.at !== undefined ? { at: it.at } : {}), ...(it.lever !== undefined ? { lever: it.lever } : {}) };
      const r = apply(req, [{ ...ref, value: limit * 10 }], S);
      expect(r.status, it.label).toBe("rejected");
      expect(r.changes[0]!.reason, it.label).toContain(text);
    }
    expect(checked).toBe(2);
  });

  it("画面の「AIからの候補」も同じ当てはめ: 対策の固定の項目（働く最後の年齢など）に当たり、範囲の外の年齢は取り込まない", () => {
    const s = screen("salariedCoupleTwoKids");
    const self = roles(s.req).find((r) => r.key === "self")!.member.id;
    const rows = candidateRows(
      {
        diffs: [
          { id: "d1", target: { object: self }, item: "employment.to", value: 63, note: null },
          { id: "d2", target: { object: self }, item: "employment.to", value: 40, note: null },
          { id: "d3", target: { object: self }, item: "pensionRecord.claim", value: 70, note: null },
        ],
      },
      s.wh,
      s.cat,
    );
    expect(rows.map((r) => r.key)).toEqual(["lever:retireAge", null, "lever:pensionAge"]);
    expect(rows[1]!.reason).toContain("範囲");
  });

  it("同じ項目を2回動かすと後の値が勝つ: 後の値が今の値と同じなら、前の変更を取り消して今の値のまま（場所を添えた項目・並びの要素の ID・一緒に動く欄も）", () => {
    // 独立した点検で見つかった不具合: 後の値が今の値と同じ行を飛ばすだけで、前の変更のまま要求を作っていた
    for (const [sample, moves] of [
      ["salariedCoupleTwoKids", { "lever:livingMonthly": () => 310000 }],
      // 働く最後の年齢は、生活費の退職後の段階・積立の終わりも一緒に動かす（戻せば、どれも動かない）
      ["salariedCoupleTwoKids", { "lever:retireAge": () => 65 }],
      // 場所を添えた項目（at・lever。0201）
      ["salariedCoupleTwoKids", { "inv:monthly": () => 30000, "field:living/*/stage/1/ratio": () => "0.65" }],
      // 並びの要素の ID を場所に持つ項目（0206）
      ["dualAssetsTwoKids", { "field:sav/*/mix/0/share": () => "0.3" }],
    ] as const) {
      const { s, changes } = both(sample, moves);
      const restore = both(sample, Object.fromEntries(Object.keys(moves).map((k) => [k, (now: ItemValue) => now]))).changes;
      const got = apply(s.req, [...changes, ...restore], sample);
      const what = `${sample} ${Object.keys(moves).join("・")}`;
      expect(got.status, `${what} ${JSON.stringify(got.changes)}`).toBe("ok");
      expect(got.request!.input, what).toEqual(s.req.input);
      expect(got.changes.map((r) => r.status), what).toEqual([...changes.map(() => "replaced"), ...restore.map(() => "restored")]);
      const n = changes.length;
      restore.forEach((_, i) => expect(got.changes[n + i]!.reason, what).toContain(`${i + 1}件目の変更（`));
      expect(got.changes[0]!.reason, what).toContain(`${n + 1}件目の変更が同じ項目を動かす`);
    }
    // 後の値が今と違えば後の値（前の値に戻す・今の値を挟むも同じ）。前に同じ項目の変更が無い今と同じ値は same のまま
    const S = "salariedCoupleTwoKids";
    const v = (x: number) => both(S, { "lever:livingMonthly": () => x }).changes[0]!;
    const s = screen(S);
    const once = apply(s.req, [v(290000)], S);
    const twice = apply(s.req, [v(310000), v(300000), v(290000)], S);
    expect(twice.request!.input).toEqual(once.request!.input);
    expect(twice.changes.map((r) => r.status)).toEqual(["replaced", "replaced", "applied"]);
    expect(apply(s.req, [v(300000)], S).changes[0]!.status).toBe("same");
    expect(apply(s.req, [v(300000), v(300000)], S).changes.map((r) => r.status)).toEqual(["replaced", "same"]);
  });

  it("場所だけ違う項目（0201）: 場所を添えた候補は、画面の「AIからの候補」でもその項目に当たり、場所の無い前の版の候補は今までどおり", () => {
    const s = screen("salariedCoupleTwoKids");
    const self = roles(s.req).find((r) => r.key === "self")!.member.id;
    const pick = (pattern: RegExp) => s.cat.items.find((x) => pattern.test(x.key))!;
    const items = [pick(/^inv:stop$/), pick(/^field:edu\/.+\/stage\/3\/annual$/), pick(/^field:work\/.+\/mainEnd$/), pick(/^field:housing\/debt\/.+\/rate\/1\/rate$/)];
    const values: ItemValue[] = [55, 1500000, 62, "0.015"];
    const diffs = items.map((it, i) => {
      const ref = candidateRefOf(it, s.wh, s.cat)!;
      expect(ref.at !== undefined || ref.lever !== undefined, it.label).toBe(true);
      return { id: `p${i}`, ...refOf({ ...ref, item: it.item }), target: ref.target === "assumptions" ? { plan: "assumptions" as const } : { object: ref.target }, value: values[i], note: null };
    });
    const rows = candidateRows({ diffs }, s.wh, s.cat);
    expect(rows.map((r) => r.key)).toEqual(items.map((it) => it.key));
    expect(rows.every((r) => r.reason === null && r.place !== null)).toBe(true);
    expect(rows[1]!.place).toContain("第2子");
    // 前の版の候補（場所が無い）: 働く最後の年齢は今までどおり対策の固定の項目に、場所だけ違う項目は1つに決まらず取り込まない
    const old = candidateRows(
      {
        diffs: [
          { id: "o1", target: { object: self }, item: "employment.to", value: 63, note: null },
          { id: "o2", target: { plan: "assumptions" }, item: "account.contributions", value: 55, note: null },
          { id: "o3", target: { object: self }, item: "employment.to", lever: "nope", value: 63, note: null },
        ],
      },
      s.wh,
      s.cat,
    );
    expect(old.map((r) => r.key)).toEqual(["lever:retireAge", null, null]);
    expect(old[0]!.place).toBeNull();
    expect(old[1]!.reason).toContain("複数");
    // 場所は at か lever の片方だけ（接続口の計算）
    const both = apply(s.req, [{ target: self, item: "employment.to", at: [], lever: "mainEndAge", value: 62 }], "salariedCoupleTwoKids");
    expect(both.status).toBe("rejected");
    expect(both.changes[0]!.reason).toContain("どちらか1つ");
  });

  it("感度・境目探しの振る項目（0204）: 一覧の書き方（場所を添えた項目は場所も）で選ぶと一覧と同じ項目、場所の要る項目に場所が無ければ選べる場所を返す", () => {
    type Picked = { status: string; item?: Listed; reason?: string; places?: { at?: string[]; lever?: string; place: string; label: string }[] };
    const pick = (req: EngineRequest, p: Omit<Change, "value">, sampleId: string) => JSON.parse(pickPlanItem(JSON.stringify(req), JSON.stringify(p), JSON.stringify({ args: { sampleId }, office: null }))) as Picked;
    for (const id of ["salariedCoupleTwoKids", "reemployment", "sampleSelfEmployedFamily"]) {
      const req = modelHousehold(id);
      const items = list(req, { sampleId: id, fields: true }).items;
      for (const it of items) {
        const got = pick(req, refOf(it), id);
        expect(got.status, `${id} ${it.label} ${JSON.stringify(got)}`).toBe("ok");
        expect(got.item, `${id} ${it.label}`).toEqual(it);
        // 場所の要る項目は、場所を外すとその項目を選ばない: 同じ入力項目ID の場所の要らない項目（定年後の予定の定年なら、対策の働く最後の
        // 年齢）に当たるか、同じ対象・同じ入力項目ID の選べる場所（一覧と同じ at か lever・place・label）を返す
        if (it.at === undefined && it.lever === undefined) continue;
        const bare = pick(req, { target: it.target, item: it.item }, id);
        if (bare.status === "ok") {
          expect(bare.item!.at === undefined && bare.item!.lever === undefined && bare.item!.label !== it.label, `${id} ${it.label}`).toBe(true);
          continue;
        }
        expect(bare.status, `${id} ${it.label}`).toBe("rejected");
        expect(bare.reason, `${id} ${it.label}`).toBeUndefined();
        const same = items.filter((x) => x.target === it.target && x.item === it.item && (x.at !== undefined || x.lever !== undefined));
        expect(bare.places, `${id} ${it.label}`).toEqual(same.map((x) => ({ ...(x.at !== undefined ? { at: x.at } : {}), ...(x.lever !== undefined ? { lever: x.lever } : {}), place: x.place, label: x.label })));
      }
    }
    // 当てはまらない場所・両方の場所は plan_changes と同じ理由
    const S = "salariedCoupleTwoKids";
    const req = modelHousehold(S);
    const monthly = list(req, { sampleId: S }).items.find((x) => x.lever === "investMonthly")!;
    const wrong = pick(req, { target: monthly.target, item: monthly.item, lever: "nope" }, S);
    const r = apply(req, [{ target: monthly.target, item: monthly.item, lever: "nope", value: 1 }], S);
    expect(wrong.reason).toBe(r.changes[0]!.reason);
    expect(wrong.places!.map((p) => p.lever)).toContain("investMonthly");
    const both = pick(req, { target: monthly.target, item: monthly.item, lever: "investMonthly", at: [] }, S);
    expect(both.reason).toBe(apply(req, [{ target: monthly.target, item: monthly.item, lever: "investMonthly", at: [], value: 1 }], S).changes[0]!.reason);
    expect(pick(req, { target: "nope", item: "employment.to" }, S)).toEqual({ status: "rejected", reason: apply(req, [{ target: "nope", item: "employment.to", value: 63 }], S).changes[0]!.reason, places: [] });
  });

  it("渡された世帯の定年後の働き方の条件（縮約版）を、画面で保存した世帯を開いたときと同じくそのまま使う", () => {
    const S = "salariedCoupleTwoKids";
    const req = modelHousehold(S);
    const self = roles(req).find((r) => r.key === "self")!.member.id;
    // 画面: 保存した世帯を開くと、保存した条件をそのまま使う（store/body.ts の fromBody）
    const screenWh = { ...fromRequest(req), postRetirement: { [self]: SHARED_POST } };
    const cat = buildCatalog(screenWh, self, null);
    const screenReq = applyValues(screenWh, { "lever:retireAge": 65 }, cat);
    const withPost = (post: unknown) => JSON.parse(applyPlan(JSON.stringify(req), JSON.stringify([{ target: self, item: "employment.to", value: 65 }]), JSON.stringify({ args: { postRetirement: post }, office: null }))) as { status: string; request: EngineRequest };
    const got = withPost({ [self]: SHARED_POST });
    expect(got.status).toBe("ok");
    expect(got.request.input).toEqual(screenReq.input);
    // 条件が無い（{}）ときは、入力の働き方の期間から推し量らない（画面で条件の無い保存した世帯を開いたときと同じ）
    const none = withPost({});
    const screenNone = { ...fromRequest(req), postRetirement: {} };
    expect(none.request.input).toEqual(applyValues(screenNone, { "lever:retireAge": 65 }, buildCatalog(screenNone, self, null)).input);
    expect(none.request.input).not.toEqual(got.request.input);
    // 共有の画面・記録の「渡す項目」の名前
    expect(itemName("postRetirement")).toBe("定年後の働き方の条件");
    // 一覧の補足も同じ条件で書く
    const items = JSON.parse(listPlanItems(JSON.stringify(req), JSON.stringify({ postRetirement: { [self]: SHARED_POST } }), "null")) as { items: { label: string; note?: string }[] };
    expect(items.items.find((x) => x.label.includes("働く最後の年齢"))!.note).toContain("300万円");
  });

  it("接続口のテストの見本（変更と画面の数字・根拠）が今の答えと同じ", () => {
    const cases = CASES.map((c) => {
      const { changes, screenRequest } = both(c.sample, c.moves);
      const sent = forEngine(screenRequest);
      const r = preview(sent);
      // 場所だけ違う項目の変更は、どれも数字を動かす（動かない変更では、画面と同じことを確かめられない。0201）
      if (changes.some((x) => x.at !== undefined || x.lever !== undefined)) expect(r.table, c.name).not.toEqual(preview(forEngine(modelHousehold(c.sample))).table);
      const out: Record<string, unknown> = { name: c.name, sample: c.sample, changes, screen: { years: screenYears(r, screenRequest), totals: screenTotals(r, screenRequest) } };
      if (c.ask !== undefined) {
        // 画面の根拠のパネル: 根拠の記録「全部」で計算するのは前処理の後の要求、読み方に渡すのは前の要求（プランを当てた要求）
        const fullReq = { ...screenRequest, trace: "full" as const };
        const view = buildEvidence(full(forEngine(fullReq)), fullReq, c.ask.row, c.ask.year);
        expect(view, c.name).not.toBeNull();
        out.evidence = { ...c.ask, evidence: view };
      }
      return out;
    });
    // 渡された世帯の定年後の働き方の条件（接続口のテストは、この条件を持つ世帯を渡し、縮約版を通して計算させる）
    const S = "salariedCoupleTwoKids";
    const req = modelHousehold(S);
    const self = roles(req).find((r) => r.key === "self")!.member.id;
    const wh = { ...fromRequest(req), postRetirement: { [self]: SHARED_POST } };
    const sharedReq = applyValues(wh, { "lever:retireAge": 65 }, buildCatalog(wh, self, null));
    const sr = preview(forEngine(sharedReq));
    // 場所を添えたプランの候補（0201）: 接続口のテストは、渡された世帯の一覧（共有の仮の ID）から同じ名前と区別の項目を選んで
    // propose_scenario に出し、アプリ本体が元の ID に戻した変更（diff）がこれと同じことを確かめる。この変更が画面の「AIからの候補」で
    // その項目に当たることは、ここで確かめる
    const scat = buildCatalog(wh, self, null);
    const picks: [RegExp, ItemValue][] = [
      [/^inv:stop$/, 55],
      [/^field:edu\/.+\/stage\/3\/annual$/, 1500000],
      [/^field:work\/.+\/mainEnd$/, 62],
      [/^field:housing\/debt\/.+\/rate\/1\/rate$/, "0.015"],
      // 0206: 資産の配分の行（前は要素の ID が無く、渡された世帯では元の ID に戻せなかった）
      [/^field:sav\/.+\/mix\/0\/share$/, "0.5"],
    ];
    const proposal = picks.map(([re, value]) => {
      const it = scat.items.find((x) => re.test(x.key))!;
      const ref = candidateRefOf(it, wh, scat)!;
      const diff = { ...refOf({ ...ref, item: it.item }), target: ref.target === "assumptions" ? { plan: "assumptions" } : { object: ref.target }, value };
      const row = candidateRows({ diffs: [{ id: "x", ...diff, note: null } as never] }, wh, scat)[0]!;
      expect(row.key, it.label).toBe(it.key);
      expect(row.reason, it.label).toBeNull();
      return { label: it.label, place: row.place, value, diff };
    });
    // 渡す世帯は、画面で保存した世帯と同じく並びの要素の ID を持つ（世帯ファイルの本文。store/body.ts）
    const savedInput = wh.request.input;
    const shared = { sample: S, postRetirement: { [self]: SHARED_POST }, retireAge: 65, screen: { years: screenYears(sr, sharedReq), totals: screenTotals(sr, sharedReq) }, proposal, savedInput };
    const text = `${JSON.stringify({ cases, shared }, null, 2)}\n`;
    if (process.env.LIFEPLAN_UPDATE_FIXTURES !== undefined) {
      mkdirSync(dirname(FIXTURE), { recursive: true });
      writeFileSync(FIXTURE, text);
    }
    expect(readFileSync(FIXTURE, "utf8"), "画面の数字か根拠が変わりました。LIFEPLAN_UPDATE_FIXTURES=1 で見本を作り直し、接続口のテスト（cargo test -p lifeplan）も流してください").toBe(text);
  });
});
