// URL のヒアリングで外部 AI への提供に「同意しない」と答えた世帯（0274）: 取り込みを承認したら、答えを下書き（hearing.consents）に足すだけでなく、
// 正式の同意の記録に「同意しなかった」（取り方はヒアリングシートの同意欄）を書く。取り込みの画面にそのことを出す。
// AI との共有の画面には、ヒアリングで「同意しない」と答えたことを出す
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { handleApi } from "../../hearing/relay/handler.ts";
import { memoryStore } from "../../hearing/relay/store.ts";
import { answersOf, draftKey, initialDraft, openRequest, submitAnswers, type Draft, type RelayTransport } from "../../hearing/src/web/index.ts";
import { API_PREFIX } from "../../hearing/src/web/protocol.ts";
import { externalAiRefusal } from "../src/workspace/hearing/sheet.ts";
import { importWeb, issueWeb, officeFace, receiveWeb, templateSelection } from "../src/workspace/hearing/web.ts";
import { ReviewPanel } from "../src/workspace/hearing/HearingTools.tsx";
import { blankHousehold, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { withRefreshedEstimates } from "../src/workspace/input/estimates.ts";
import { AiSharePanel } from "../src/workspace/ai/AiSharePanel.tsx";
import type { AiConsentInput, AiHost, AiHouseholdView } from "../src/engine/host.ts";
import { renderPressing } from "./pressing.ts";

const OFFICE = officeFace({ name: "試しの事務所", color: null, purpose: "", privacyContact: "03-0000-0000" });
const NOW = new Date("2026-11-05T09:00:00Z");
let n = 0;
const seq = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const blank = (): WorkingHousehold => withRefreshedEstimates(blankHousehold("2026-11", seq));
const v = (text: string) => ({ status: "value" as const, raw: { kind: "text" as const, text } });
const ym = (y: number, m: number) => ({ status: "value" as const, raw: { kind: "text" as const, text: String(y) }, raw2: { kind: "number" as const, text: String(m) } });

function relay(): RelayTransport {
  const store = memoryStore();
  return async (r) => {
    const headers: Record<string, string> = {};
    if (r.token !== undefined) headers.authorization = `Bearer ${r.token}`;
    const res = await handleApi(new Request(`https://relay.test${API_PREFIX}${r.path}`, { method: r.method, headers, ...(r.body !== undefined ? { body: r.body } : {}) }), { store, now: () => NOW });
    return { status: res.status, body: await res.text() };
  };
}

/** 発行して、お客さまが外部 AI への提供に ai と答えて送り、受け取る */
async function receivedWith(ai: "given" | "refused" | null) {
  const t = relay();
  const wh = blank();
  const r = await issueWeb(wh, { selection: templateSelection("simple", wh), customerNo: "0001", office: OFFICE, pageUrl: "https://relay.test/h/", transport: t, now: NOW });
  const op = await openRequest(new URL(r.entry.record.url).hash, t);
  const d: Draft = {
    ...initialDraft(op.packet),
    gates: { spouse: 1, child: 0 },
    answers: { [draftKey("hs.consent.purpose")]: v("given"), ...(ai !== null ? { [draftKey("hs.consent.externalAi")]: v(ai) } : {}), [draftKey("hs.family.adult.birthYearMonth", 1)]: ym(1985, 6) },
  };
  await submitAnswers(op, answersOf(op.packet, d, NOW), t);
  const got = (await receiveWeb(r.wh, r.entry, t, NOW))!;
  return { got, view: importWeb(got.wh, got.entry, "0.1.0", seq) };
}

describe("取り込みの承認で、同意しなかったことを正式の同意の記録に書く（0274）", () => {
  it("「同意しない」の答えは、取り方がヒアリングシートの同意欄・送った日の「同意しなかった」の入力になる。答えが無い・同意するなら書かない", async () => {
    const { got, view } = await receivedWith("refused");
    const input = externalAiRefusal(view, got.entry.received?.submittedAt ?? null, NOW);
    expect(input).toEqual({ decision: "refused", obtainedOn: "2026-11-05", method: "hearingSheet", noTrainingConfirmed: false, fpConfirmed: true });
    expect(externalAiRefusal((await receivedWith("given")).view, null, NOW)).toBeNull();
    expect(externalAiRefusal((await receivedWith(null)).view, null, NOW)).toBeNull();
    // 日付は今日より後にしない・読めなければ今日
    expect(externalAiRefusal(view, "2030-01-01T00:00:00Z", NOW)?.obtainedOn).toBe("2026-11-05");
    expect(externalAiRefusal(view, "きのう", NOW)?.obtainedOn).toBe("2026-11-05");
  });

  it("承認を押すと、下書きに足すのに加えて、同意しなかった記録を書くよう呼ぶ。取り込みの画面に、そうなることを出す", async () => {
    const { got, view } = await receivedWith("refused");
    const calls: AiConsentInput[] = [];
    const saved: WorkingHousehold[] = [];
    const node = h(ReviewPanel, { wh: got.wh, view, onSave: (w: WorkingHousehold) => saved.push(w), onClose: () => undefined, sentAt: got.entry.received?.submittedAt ?? "", onConsentRefused: (i: AiConsentInput) => calls.push(i) });
    const before = renderToString(node);
    expect(before).toContain("data-hearing-ai-refused");
    expect(before).toContain("承認すると、同意しなかったことを同意の記録に書きます");
    renderPressing(node, "data-hearing-approve");
    expect(saved).toHaveLength(1);
    expect(saved[0]?.hearing?.consents.some((c) => c.kind === "externalAi" && c.decision === "refused")).toBe(true);
    expect(calls).toEqual([{ decision: "refused", obtainedOn: "2026-11-05", method: "hearingSheet", noTrainingConfirmed: false, fpConfirmed: true }]);
  });

  it("「同意する」の答えでは、正式の記録を書かない（下書きだけ。0172）。取り込みの画面にも出さない", async () => {
    const { got, view } = await receivedWith("given");
    const calls: AiConsentInput[] = [];
    const node = h(ReviewPanel, { wh: got.wh, view, onSave: () => undefined, onClose: () => undefined, onConsentRefused: (i: AiConsentInput) => calls.push(i) });
    expect(renderToString(node)).not.toContain("data-hearing-ai-refused");
    renderPressing(node, "data-hearing-approve");
    expect(calls).toEqual([]);
  });
});

describe("AI との共有の画面: ヒアリングで「同意しない」と答えた（0274）", () => {
  const base: AiHouseholdView = {
    consentState: "refused",
    consents: [],
    explanation: "説明",
    explanationRef: "sha256:x",
    share: null,
    records: [],
    candidates: [],
    allowlistVersion: "reduced@2",
    fields: [],
    saved: true,
    aiUse: "refused",
    aiDocumentsUse: "refused",
  };
  const panel = (view: AiHouseholdView) =>
    renderToString(
      h(AiSharePanel, {
        ai: {} as AiHost,
        householdId: "h1",
        customerNo: "0001",
        status: { enabled: true, shares: [], durations: [60] } as never,
        view,
        onView: () => undefined,
        onOpenConnector: () => undefined,
        onClose: () => undefined,
      }),
    );

  it("取り込んだ答え: 依頼番号と、事務所の設定にかかわらず渡せないことを出す（「まだ記録がありません」とは出さない）", () => {
    const html = panel({ ...base, hearingRefused: { decision: "refused", at: "2026-11-05T18:00:00+09:00", requestId: "R-7K3P9Q", pending: false } });
    expect(html).toContain("data-ai-consent-hearing-refused");
    expect(html).toContain("ヒアリングで、外部AIへの提供に「同意しない」と答えています");
    expect(html).toContain("R-7K3P9Q");
    expect(html).not.toContain("まだ記録がありません");
  });

  it("受け取っただけの答え: 取り込む前でも渡さないことを出す", () => {
    const html = panel({ ...base, hearingRefused: { decision: "refused", at: "2026-11-05T09:00:00Z", requestId: "R-4M8N2W", pending: true } });
    expect(html).toContain("受け取った回答（まだ取り込んでいません）");
  });
});
