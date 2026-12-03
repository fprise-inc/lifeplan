// 合算BS の会社の数字も AI が読める世帯（0264）: 「この世帯をAIに渡す」の注意・共有中の画面・AI に渡す中身の確認画面に1文を出す。
// 出すかは画面が合算BS を出すのと同じ条件（今使える束に合算BS があり、会社の数字を入れた世帯）。共有の記録の項目の名前
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import type { AiHost, AiHouseholdView, AiNotesPreview, AiStatus, FeatureStatus } from "../src/engine/host.ts";
import { NotesPreviewList } from "../src/workspace/ai/AiNotesOptions.tsx";
import { AiSharePanel } from "../src/workspace/ai/AiSharePanel.tsx";
import { COMBINED_PREVIEW_NOTE, COMBINED_SHARE_NOTE, combinedBsShared, itemName } from "../src/workspace/ai/model.ts";
import { demoHousehold } from "../src/workspace/catalog.ts";
import { COMBINED_BS_EXTENSION, OFFICIAL_EXTENSIONS } from "../src/workspace/extensions/official.ts";
import { activeExtensions, demoExtValues } from "../src/workspace/extensions/run.ts";
import { NO_FEATURES } from "../src/workspace/office/featureCodes.ts";
import { DEFAULT_OFFICE_SETTINGS } from "../src/workspace/office/settings.ts";
import { modelHousehold } from "./helpers.ts";

const no = async (): Promise<never> => Promise.reject("E");
const host: AiHost = { status: no, setEnabled: no, copySetup: no, household: no, recordConsent: no, startShare: no, stopShare: no, decide: no, takeDocuments: no, householdCandidates: no, discardHouseholdCandidate: no, createFromCandidate: no, displayCandidates: no, takeDisplayChange: no, takeHouseholdDisplayChange: no, notesPreview: no, setNotesPolicy: no, setNotesDefault: no, setPrivacyPolicy: no };
const status: AiStatus = { enabled: true, running: true, problem: null, storeReady: true, connector: { found: true, version: "0.1.0", versionMatches: true }, shares: [], setup: [], durations: [60], dev: false };
const view = (over: Partial<AiHouseholdView> = {}): AiHouseholdView => ({ consentState: "given", consentDocuments: true, consents: [], explanation: "説明文（架空）", explanationRef: "sha256:00", share: null, records: [], candidates: [], allowlistVersion: "reduced@1", fields: [], saved: true, aiUse: "consent", aiNotesUse: "consent", consentNotes: true, notesCount: 0, ...over });
const panel = (v: AiHouseholdView, combinedBs?: boolean) =>
  renderToString(h(AiSharePanel, { ai: host, householdId: "h", customerNo: "A0001", status, view: v, onView: () => undefined, onOpenConnector: () => undefined, onClose: () => undefined, ...(combinedBs !== undefined ? { combinedBs } : {}) }));

const on: FeatureStatus = { ...NO_FEATURES, active: ["combinedBs"] };
const officeOn = { ...DEFAULT_OFFICE_SETTINGS.features, combinedBs: true };
const owner = modelHousehold("sampleOwnerCompany").input.household;
const values = demoExtValues(OFFICIAL_EXTENSIONS, demoHousehold("sampleOwnerCompany")!.extValues);

describe("合算BS の会社の数字も AI が読める世帯（0264）", () => {
  it("画面が合算BS を出すのと同じ条件: コードと印があり、役員として働く人がいて、会社の数字を入れた世帯だけ", () => {
    const act = (features: FeatureStatus, office: typeof officeOn, household = owner) => activeExtensions(OFFICIAL_EXTENSIONS, { features, office, household });
    expect(combinedBsShared(act(on, officeOn), values)).toBe(true);
    // コードが無い・印が無い・役員のいない世帯
    expect(combinedBsShared(act(NO_FEATURES, officeOn), values)).toBe(false);
    expect(combinedBsShared(act(on, DEFAULT_OFFICE_SETTINGS.features), values)).toBe(false);
    expect(combinedBsShared(act(on, officeOn, modelHousehold("salariedCoupleTwoKids").input.household), values)).toBe(false);
    // 会社の数字が空（無い・額がすべて0・基準日だけ）
    expect(combinedBsShared(act(on, officeOn), undefined)).toBe(false);
    expect(combinedBsShared(act(on, officeOn), { [COMBINED_BS_EXTENSION]: { amounts: { cash: 0 } } })).toBe(false);
    expect(combinedBsShared(act(on, officeOn), { [COMBINED_BS_EXTENSION]: { asOf: "2026-09" } })).toBe(false);
    // 剰余金だけ（マイナス）でも入れたとみる
    expect(combinedBsShared(act(on, officeOn), { [COMBINED_BS_EXTENSION]: { amounts: { retained: -1_000_000 } } })).toBe(true);
  });

  it("「この世帯をAIと共有する」の注意と共有中の画面に1文。読めない世帯には出さない", () => {
    const before = panel(view(), true);
    expect(before).toContain("data-ai-share-combined");
    expect(before).toContain(COMBINED_SHARE_NOTE);
    expect(COMBINED_SHARE_NOTE).toContain("会社の数字（合算BS）");
    for (const html of [panel(view()), panel(view(), false)]) {
      expect(html).not.toContain("data-ai-share-combined");
      expect(html).not.toContain("合算BS");
    }
    const sharing = view({ share: { shareId: "s1", alias: "共有中の世帯A", householdId: "h", customerNumber: "A0001", expiresInSec: 3000 } });
    expect(panel(sharing, true)).toContain("data-ai-sharing-combined");
    expect(panel(sharing, false)).not.toContain("合算BS");
    // コードのことは書かない（コードを持つ FP にだけ出る文でも、要らない言葉は足さない）
    expect(COMBINED_SHARE_NOTE).not.toContain("コード");
  });

  it("AI と共有する中身の確認画面: 合算BS の会社の数字も渡す世帯だけ1文（無い本体は出さない）", () => {
    const list: AiNotesPreview[] = [
      { id: "a", customerNo: "A0002", texts: [], suspects: [], combinedBs: true },
      { id: "b", customerNo: "A0001", texts: [], suspects: [], combinedBs: false },
      { id: "c", customerNo: "A0003", texts: [], suspects: [] },
    ];
    const html = renderToString(h(NotesPreviewList, { list, showNo: true }));
    expect(html.split(COMBINED_PREVIEW_NOTE).length - 1).toBe(1);
    expect(html.indexOf(COMBINED_PREVIEW_NOTE)).toBeGreaterThan(html.indexOf("A0002"));
    expect(html.indexOf(COMBINED_PREVIEW_NOTE)).toBeLessThan(html.indexOf("A0001"));
  });

  it("共有の記録の項目の名前", () => {
    expect(itemName("combinedBs.company")).toBe("会社の数字（合算BS）");
  });
});
