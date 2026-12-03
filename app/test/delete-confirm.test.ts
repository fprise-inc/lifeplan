// 世帯の一覧の削除の確認（顧客の世帯・見本で同じ。0013 の追記 2026-12-03）: 名前や顧客番号を打たせず、
// 「本当に削除してよろしいですか？」と「削除する」（危ない段）・「やめる」で確かめる。「削除する」を押すまで消さない
import { readFileSync } from "node:fs";
import { h, type VNode } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it, vi } from "vitest";
import { DELETE_QUESTION, DeleteConfirm, sampleDeleteName } from "../src/workspace/store/HouseholdPanel.tsx";

const PANEL = readFileSync(new URL("../src/workspace/store/HouseholdPanel.tsx", import.meta.url), "utf8");

/** 描いた物の中から、印の付いた要素を探す（DOM を使わずに押す操作を確かめる） */
const find = (node: unknown, attr: string): VNode<Record<string, unknown>> | null => {
  if (node === null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const f = find(n, attr);
      if (f !== null) return f;
    }
    return null;
  }
  const v = node as VNode<Record<string, unknown>>;
  if (v.props?.[attr] !== undefined) return v;
  return find(v.props?.children, attr);
};

describe("削除の確認", () => {
  it("問いと「削除する」（危ない段）・「やめる」だけ。名前や番号を打つ欄は無い", () => {
    const html = renderToString(h(DeleteConfirm, { busy: false, error: null, onGo: () => undefined, onCancel: () => undefined }, "元に戻せません。"));
    expect(DELETE_QUESTION).toBe("本当に削除してよろしいですか？");
    expect(html).toContain("本当に削除してよろしいですか？");
    expect(html).toMatch(/class="btn danger"[^>]*data-delete-go[^>]*>削除する</);
    expect(html).toMatch(/data-delete-cancel[^>]*>やめる</);
    expect(html).toContain("元に戻せません。");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("確認のため");
  });

  it("「削除する」を押すまで消さない。「やめる」では消さない", () => {
    const onGo = vi.fn();
    const onCancel = vi.fn();
    const tree = DeleteConfirm({ busy: false, error: null, onGo, onCancel });
    // 出しただけでは消さない
    expect(onGo).not.toHaveBeenCalled();
    (find(tree, "data-delete-cancel")?.props.onClick as () => void)();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onGo).not.toHaveBeenCalled();
    (find(tree, "data-delete-go")?.props.onClick as () => void)();
    expect(onGo).toHaveBeenCalledTimes(1);
  });

  it("消している間は「削除する」を押せない。失敗の文を出す", () => {
    const html = renderToString(h(DeleteConfirm, { busy: true, error: "削除できませんでした", onGo: () => undefined, onCancel: () => undefined }));
    expect(html).toMatch(/<button type="button" class="btn danger" disabled[^>]*data-delete-go/);
    expect(html).toContain("削除できませんでした");
  });

  it("顧客の世帯・見本のどちらも同じ確認を使い、本体へ渡す確かめは押した行の値（顧客番号・見本の本体の名前）", () => {
    expect(PANEL.match(/<DeleteConfirm\b/g)?.length).toBe(2);
    expect(PANEL).toContain("p.onDelete(h.id, h.customerNo)");
    expect(PANEL).toContain("p.onDelete(s.id, sampleDeleteName(s))");
    expect(PANEL).not.toContain("確認のため");
    expect(PANEL).not.toContain("完全に削除する");
    expect(sampleDeleteName({ name: "研修用（別の版）", baseName: "研修用" })).toBe("研修用");
    expect(sampleDeleteName({ name: "研修用" })).toBe("研修用");
  });

  it("画面の言葉は「削除」（「完全削除」と出さない）", () => {
    for (const f of ["store/HouseholdPanel.tsx", "store/StoragePanel.tsx", "store/OfficePanel.tsx", "ai/AiSharePanel.tsx"]) {
      const text = readFileSync(new URL(`../src/workspace/${f}`, import.meta.url), "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\/\*\*|\*)/.test(l))
        .join("\n");
      expect(text, f).not.toContain("完全削除");
    }
  });
});
