// 版を入れ替えても、前の版で作ったファイルが読めること（0266）。α からは「新しい版を送る → 入れ直す」形で版が変わり、
// データフォルダと保管庫の親鍵はそのまま残る。前の版が書いたものを今の画面が読んで、値が1つも既定の値に戻らない・黙って落ちないことを確かめる。
//
// - 事務所データの見本（crates/household-store/tests/fixtures/data-folder/<事務所データの形式の版>/expected.json。暗号を外した中身。
//   データフォルダそのものは本体の試験 tests/data_folder_fixtures.rs が開く）: 事務所の既定値・事務所の見た目・世帯ファイルにまだ入っていない
//   Web のヒアリングの依頼を、今の画面の読み方で読む。読んだものは見本と同じ（どの欄も読み落とさない・既定の値に戻さない）
// - 世帯ファイルの過去のすべての形式の版の見本（household-format/<版>）を、今の本体の変換の段で今の版にした本文（UPGRADED_FIXTURES_DIR。
//   CI の app のジョブが `cargo run -p household-store --example upgrade_fixtures` で作る）を、今の画面で読み、今の計算エンジンで
//   現状とすべてのプランを計算できる。プランの差分は当て先を失わない。読んで書き戻しても、世帯の入力は変わらない
//
// 事務所データの見本の中身を作る（手で流す。事務所データの形式の版を上げたときだけ。続きは tests/data_folder_fixtures.rs の先頭）:
// `WRITE_OFFICE_FIXTURE_SOURCE=<出力先> npx vitest run test/upgrade-compat.test.ts`
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { forEngine } from "../src/engine/moneyRows.ts";
import { readOfficeHearing, type OfficeHearing } from "../src/workspace/hearing/aiHearing.ts";
import { templateSelection, type WebLogEntry } from "../src/workspace/hearing/web.ts";
import { withPremiseStart } from "../src/workspace/contingency/premiseChoice.ts";
import { blankHousehold } from "../src/workspace/input/household.ts";
import { readBranding, type OfficeBranding } from "../src/workspace/office/branding.ts";
import { applyDisplayValue } from "../src/workspace/office/displayProposals.ts";
import { EMPTY_ESTIMATES, withNoFill, withOfficeValue } from "../src/workspace/office/estimates.ts";
import { applyOfficeDefaults, DEFAULT_OFFICE_SETTINGS, isDefaultSettings, opensLast, readOfficeSettings, withEstimates, withHearingTemplates, withHearingTopics, withLivingLayout, withOfficeDisplay, type OfficeSettings } from "../src/workspace/office/settings.ts";
import { withStart } from "../src/workspace/plans/leverChoice.ts";
import { buildCatalog } from "../src/workspace/plans/items.ts";
import { applyPlan } from "../src/workspace/plans/plans.ts";
import { BODY_FORMAT_VERSION, bodyOf, fromBody } from "../src/workspace/store/body.ts";
import { REPO_DIR } from "../scripts/lib.ts";
import { preview } from "./helpers.ts";

const FIXTURES = join(REPO_DIR, "crates", "household-store", "tests", "fixtures");
const DATA_FOLDER = join(FIXTURES, "data-folder");
const HOUSEHOLD_FORMAT = join(FIXTURES, "household-format");
const isVersion = (v: string) => /^\d+\.\d+$/.test(v);
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v)) as unknown;

// ---- 事務所データ ----

/** 事務所の既定値の、任意の欄（どれも見本に入れる。足したら下の fullOfficeSettings と見本の作り直しで足す） */
const OPTIONAL_KEYS = ["realEstateValuation", "assetReturns", "assetMix", "endAge", "living", "estimates", "hearingTemplates", "hearingTopics", "displayHistory", "display", "openLast", "removedSamples"] as const;

/**
 * 事務所の既定値の形の版を上げたときに足した任意の欄と、その版（見本の版がこれより前なら、見本に欄は無く、読んでも無いまま＝既定）。
 * openLast（0270）: 起動したときに最後に開いた世帯を開く。無ければ開かない
 * removedSamples（0247 の 2026-12-03 の追記）: 削除したアプリの見本。無ければ何も削除していない（全部出す）
 */
const ADDED_IN: Readonly<Partial<Record<(typeof OPTIONAL_KEYS)[number], number>>> = { openLast: 6, removedSamples: 7 };

/** 見本の事務所の既定値: どの欄も提供元の既定と違う値（読み落とし・既定の値への戻りが分かるように） */
function fullOfficeSettings(): OfficeSettings {
  const AT = "2026-12-01T00:00:00.000Z";
  let s: OfficeSettings = {
    ...DEFAULT_OFFICE_SETTINGS,
    layout: { order: ["family", "living", "work"] },
    items: { hidden: ["car"], levels: { living: "detail" } },
    levers: withStart(withStart({}, "inv:monthly", true), "spouse:work", false),
    premises: withPremiseStart(withPremiseStart({}, "death:reserve", true), "death:living", false),
    scenes: { hidden: ["market"], open: "income" },
    protection: { horizon: { kind: "age", age: 80 }, protection: { method: "reverse", reverseUntilAge: 70 } },
    care: { selfAndSpouse: "fill" },
    inheritLikelihood: "uncertain",
    assumptions: { inflation: "0.015", wageGrowth: "0.012", investmentReturn: "0.025", depositReturn: "0.002", educationInflation: "0.01", pensionMacroSlide: "0.008", pensionMacroSlideEmployee: "0.006", heldEstateGrowth: "0.005" },
    realEstateValuation: { landGrowth: "0.005", usefulLife: { wood: 30 } },
    assetReturns: { "equity.global": "0.05" },
    assetMix: [
      { assetClass: "equity.global", share: "0.8" },
      { assetClass: "cash.deposit", share: "0.2" },
    ],
    realEstateRatio: "0.7",
    endAge: 95,
    fee: { oneTime: 55000, per: "month", amount: 22000, steps: [{ year: 2, amount: 16500 }], onContingency: "continue" },
    features: { combinedBs: true },
    changedOn: "2026-12-01",
    // 起動したときに最後に開いた世帯を開く（0270。既定は開かないので、見本は開く）
    openLast: true,
    // 削除したアプリの見本（0247 の 2026-12-03 の追記。既定は何も削除していないので、見本は1件削除）
    removedSamples: [{ set: "official.basic", id: "sampleCoupleNoKids" }],
  };
  s = withLivingLayout(s, {
    rows: [
      { kind: "one", category: "food", label: "食べ物" },
      { kind: "group", label: "固定費", categories: ["utilities", "communication"] },
      { kind: "one", category: "transit" },
      { kind: "one", category: "furniture" },
      { kind: "one", category: "clothing" },
      { kind: "split", category: "recreation", parts: [{ label: "旅行", share: 60 }, { label: "そのほかの趣味", share: 40 }] },
      { kind: "one", category: "pocketAndSocial" },
      { kind: "one", category: "other" },
    ],
  });
  s = withEstimates(s, withNoFill(withOfficeValue(EMPTY_ESTIMATES, "care.statistics.months", 60, "事務所の調べ", "2026-12-01"), "livingExpense.monthly", true));
  s = withHearingTemplates(s, [{ name: "詳細・子育て世帯", selection: templateSelection("detail", blankHousehold("2026-12")) }]);
  s = withHearingTopics(s, ["住宅の購入", "老後の資金", "事務所の独自の話題"]);
  s = applyDisplayValue(s, "contingency.openScene", "market", AT, "ai") ?? s;
  s = applyDisplayValue(s, "contingency.openScene", "illness:self", AT, "ai") ?? s;
  s = withOfficeDisplay(s, {
    result: { metrics: ["assetsAtAge", "minAssets"], atAge: 80, layout: "side", invBreakdown: true, invPeriods: false },
    balance: { health: false, guide: { basis: "living", months: [3, 9], risk: [5, 30], debt: 40 }, points: ["now", "age65", "age85"], columns: null, moneyThree: { months: 4, years: 7, wording: "time" } },
  });
  return s;
}

/** 世帯ファイルにまだ入っていない Web のヒアリングの依頼の見本（世帯ファイルの今の版の見本の依頼の記録を、世帯の決まっていない依頼にした物） */
function fullOfficeHearing(): OfficeHearing {
  const body = JSON.parse(readFileSync(join(HOUSEHOLD_FORMAT, BODY_FORMAT_VERSION, "body.json"), "utf8")) as { hearing: { web: WebLogEntry[] } };
  const entry = body.hearing.web[0]!;
  return {
    v: 1,
    requests: [{ entry, householdId: null, customerNo: null }],
    log: [{ requestId: entry.record.requestId, at: "2026-12-01T00:00:00.000Z", connector: "claude", household: "new", customerNo: null, review: false, name: "見本の依頼", selectedCount: 12, seen: false }],
  };
}

/** 事務所の見た目の見本（8×8 の PNG のロゴ・名前・基調の色・暗い画面） */
const BRANDING: OfficeBranding = {
  name: "見本FP事務所",
  color: "#2a6f97",
  appearance: "dark",
  logo: { mime: "image/png", width: 8, height: 8, data: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGPQyp+OFTEMLQkAlztMAQDS5AIAAAAASUVORK5CYII=" },
};

/** 機能を有効にするコード（試験用の鍵 fc-test で署名した、期限のあるコードと期限のないコード。crates/feature-code/tests/feature_code.rs の固定のコード） */
const FEATURE_CODES = [
  "LPFC1-eyJ2IjoxLCJraWQiOiJmYy10ZXN0IiwiaWQiOiIwMDAxIiwibmFtZSI6Iuimi-acrCDoirHlrZAiLCJmZWF0dXJlcyI6WyJjb21iaW5lZEJzIl0sImlzc3VlZCI6IjIwMjYtMTEtMDQiLCJleHBpcmVzIjoiMjAyNy0wNS0zMSJ9.jMV3yH0hywzGck92pKMPGkNlAXB4K4pf7v3gCcZPFXWAWaL_CU8Jg4WmcVpXFd4DBEu88tsW_JCpWt3HJj2ODA",
  "LPFC1-eyJ2IjoyLCJraWQiOiJmYy10ZXN0IiwiaWQiOiIwMDAxIiwibmFtZSI6Iuimi-acrCDoirHlrZAiLCJmZWF0dXJlcyI6WyJjb21iaW5lZEJzIl0sImlzc3VlZCI6IjIwMjYtMTEtMDQifQ.JKhKdUrx-TdPrtmuNevAiTEZaASYzPLtGNDIvMMv0V3XTzGM8KlNUX5Ua6w_CXHllr2kO42CTQgzUwFhZY3RBg",
];

const SOURCE_OUT = process.env.WRITE_OFFICE_FIXTURE_SOURCE;

describe.skipIf(SOURCE_OUT === undefined || SOURCE_OUT === "")("事務所データの見本の中身を作る（手で流す）", () => {
  it("今の画面で作った事務所の既定値・見た目・ヒアリングの依頼を書き出す", () => {
    const settings = fullOfficeSettings();
    for (const k of OPTIONAL_KEYS) expect(settings[k], `見本の事務所の既定値に ${k} が無い`).toBeDefined();
    expect(readOfficeSettings(json(settings))).toEqual(settings);
    writeFileSync(SOURCE_OUT!, JSON.stringify({ officeDefaults: settings, branding: BRANDING, officeHearing: fullOfficeHearing(), featureCodes: FEATURE_CODES }, null, 2) + "\n");
  });
});

const officeVersions = existsSync(DATA_FOLDER) ? readdirSync(DATA_FOLDER).filter(isVersion) : [];

describe("前の版が書いた事務所データを、今の画面で読む（0266）", () => {
  it("事務所データの見本がある", () => {
    expect(officeVersions.length).toBeGreaterThan(0);
  });

  for (const v of officeVersions) {
    const exp = JSON.parse(readFileSync(join(DATA_FOLDER, v, "expected.json"), "utf8")) as { officeDefaults: unknown; branding: unknown; officeHearing: unknown };

    it(`${v}: 事務所の既定値を、どの欄も読み落とさず既定の値に戻さずに読む。読んで書き戻すと同じ`, () => {
      const written = exp.officeDefaults as { version: number };
      const s = readOfficeSettings(exp.officeDefaults);
      // 読むと今の形の版になる。形の版のほかは見本と同じ（見本の版より後に足した欄は、見本に無いので無いまま）
      expect(json(s)).toEqual({ ...written, version: DEFAULT_OFFICE_SETTINGS.version });
      // 読んだ物を書き戻して読み直しても同じ
      expect(readOfficeSettings(json(s))).toEqual(s);
      expect(isDefaultSettings(s)).toBe(false);
      // 見本はどの欄も提供元の既定と違う値（既定の値に戻ったら、上の比較で分かる）
      for (const k of OPTIONAL_KEYS) {
        const since = ADDED_IN[k];
        if (since !== undefined && written.version < since) expect(s[k], `${k}（形の版 ${since} で足した欄）`).toBeUndefined();
        else expect(s[k], k).toBeDefined();
      }
      // 形の版 6 より前の事務所の既定値には「起動したときに、最後に開いた世帯を開く」の印が無い＝開かない（0270）
      if (written.version < 6) expect(opensLast(s)).toBe(false);
      // 形の版 7 より前の事務所の既定値は、アプリの見本を何も削除していない（0247 の 2026-12-03 の追記）
      if (written.version < 7) expect(s.removedSamples).toBeUndefined();
      expect(s.features.combinedBs).toBe(true);
      // 新しい世帯に写して計算できる（入れ直した後に作る世帯）
      const wh = applyOfficeDefaults(blankHousehold("2027-01"), s);
      expect(wh.request.input.assumptions?.inflation?.default).toBe("0.015");
      expect(() => preview(forEngine(wh.request))).not.toThrow();
    });

    it(`${v}: 事務所の見た目と、世帯ファイルにまだ入っていない Web のヒアリングの依頼を、そのまま読む`, () => {
      expect(readBranding(exp.branding)).toEqual(exp.branding);
      const h = readOfficeHearing(exp.officeHearing);
      expect(json(h)).toEqual(exp.officeHearing);
      expect(h.requests).toHaveLength(1);
      expect(h.log).toHaveLength(1);
    });
  }
});

// ---- 世帯ファイル（今の本体で今の版へ変換した本文） ----

const UPGRADED = process.env.UPGRADED_FIXTURES_DIR;

/**
 * 計算に効かなくなったと分かっているプランの差分（見本の版 → 差分の ID → 要確認の状態）。どれも、その版の見本がわざと入れた物で、
 * 画面はプランの一覧で「要確認」と見せる（黙って落とさない）
 */
const KNOWN_REVIEWS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // 0.17 の見本: 読み替えられなかった差分（0035）
  "0.17": { "00000000-0000-4000-8000-0000000000f5": "unresolved" },
};

/** 並びの順だけ違っても同じとみなす比較のため、ID を持つ要素の並びを ID の順にそろえる */
function sortedById(v: unknown): unknown {
  if (Array.isArray(v)) {
    const xs = v.map(sortedById);
    return xs.every((x) => typeof x === "object" && x !== null && typeof (x as { id?: unknown }).id === "string") ? [...xs].sort((a, b) => String((a as { id: string }).id).localeCompare(String((b as { id: string }).id))) : xs;
  }
  if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sortedById(x)]));
  return v;
}

describe.skipIf(UPGRADED === undefined || UPGRADED === "")("前の版の世帯ファイルを、今の本体で変換して今の画面と計算エンジンで開く（0266）", () => {
  it("過去のすべての形式の版の見本を変換した本文がそろっている", () => {
    const want = readdirSync(HOUSEHOLD_FORMAT).filter(isVersion).sort();
    const got = readdirSync(UPGRADED!).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -".json".length)).sort();
    expect(got).toEqual(want);
  });

  const versions = existsSync(UPGRADED ?? "") ? readdirSync(UPGRADED!).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -".json".length)) : [];
  for (const v of versions) {
    it(`${v}: 読める・現状とすべてのプランを計算できる・プランの差分が当て先を失わない・書き戻しても世帯の入力が変わらない`, () => {
      const text = readFileSync(join(UPGRADED!, `${v}.json`), "utf8");
      const orig = JSON.parse(text) as { meta: { formatVersion: string }; household: Record<string, unknown>; proposals: { id: string; title: string }[] };
      expect(orig.meta.formatVersion).toBe(BODY_FORMAT_VERSION);
      const s = fromBody(text);
      expect(s.wh.request.input.household.members.length).toBeGreaterThan(0);
      expect(() => preview(forEngine(s.wh.request)), "現状").not.toThrow();
      const self = s.wh.request.input.household.members.find((m) => m.kind === "self");
      expect(self).toBeDefined();
      const cat = buildCatalog(s.wh, self!.id, null);
      const reviews: Record<string, string> = {};
      for (const p of s.wh.proposals) {
        const a = applyPlan(s.wh, p.id, cat);
        for (const [id, r] of a.reviews) if (r.state !== "ok") reviews[id] = r.state;
        expect(() => preview(forEngine(a.request)), `プラン ${p.name}`).not.toThrow();
      }
      expect(reviews, "要確認になったプランの差分").toEqual(KNOWN_REVIEWS[v] ?? {});
      // 読んで書き戻す: プランはどれも残り、世帯の入力（計算の要求）は並びの順のほかは変わらない
      const again = JSON.parse(bodyOf(s)) as typeof orig;
      expect(again.proposals.map((p) => [p.id, p.title])).toEqual(orig.proposals.map((p) => [p.id, p.title]));
      expect(sortedById(again.household.request)).toEqual(sortedById(orig.household.request));
    });
  }
});
