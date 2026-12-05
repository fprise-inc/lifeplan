// 前回からの変化（0286）: 前回の控えの現状と今の現状の主な数字・金融資産の推移・入力の変化を帳票の入力にし、表紙の次の章に載せる（表紙には一言を出さない）。章の見出しは FP が変えられる。
// 良し悪しの色を持たず、変化は言葉で書く。前回は今の計算の仕組みで計算し直した結果
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { buildProposalInput } from "../src/build.ts";
import { CHAPTERS, hasMaterial, selectChapters } from "../src/chapters.ts";
import type { ProposalInput } from "../src/input.ts";
import { renderAndExtract, reportPdfBin, sampleFrame } from "../scripts/reportPdf.ts";
import { reviewBundle } from "../scripts/sampleBundles.ts";
import { byYear, man, normalize } from "./helpers.ts";

const schema = JSON.parse(readFileSync(new URL("../schema/proposal-input.schema.json", import.meta.url), "utf8")) as object;
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

describe("前回からの変化の帳票の入力", () => {
  const bundle = reviewBundle();
  const input = buildProposalInput(bundle);
  const r = input.review!;

  it("スキーマに合う。章は表紙の次に並ぶ", () => {
    expect(validate(input), JSON.stringify(validate.errors)).toBe(true);
    expect(CHAPTERS.map((c) => c.id).slice(0, 3)).toEqual(["cover", "review", "assumptions"]);
    expect(input.chapters).toEqual(["cover", "review", "assumptions"]);
    expect(hasMaterial(input, "review")).toBe(true);
  });

  it("章を外すと材料も渡さない（前の版の入力は review が無くても読める）", () => {
    const off = selectChapters(input, ["cover", "assumptions"]);
    expect(off.review).toBeNull();
    expect(hasMaterial(off, "review")).toBe(false);
    const { review: _r, ...old } = input;
    void _r;
    expect(validate(old), JSON.stringify(validate.errors)).toBe(true);
  });

  it("目標の年齢（90歳）の金融資産: 前回と今回の計算の表から読み、差は今回−前回", () => {
    const fa = byYear(bundle.review!.previous.result, (c) => c.row === "cf.balance.financial");
    const fb = byYear(bundle.current.result, (c) => c.row === "cf.balance.financial");
    const m = r.metrics.find((x) => x.key === "target")!;
    const birth = Number(bundle.current.request.input.household.members.find((x) => x.kind === "self")!.birth.birthYearMonth.slice(0, 4));
    expect(m.label).toBe("ご本人90歳の時の金融資産");
    expect(m.before).toBe(fa.get(birth + 90));
    expect(m.after).toBe(fb.get(birth + 90));
    expect(m.diff).toBe((m.after ?? 0) - (m.before ?? 0));
    // 生活費を下げ積立を始めたので増える。言葉で書き、良し悪しの言葉（良く・悪く）は使わない
    expect(m.diff).toBeGreaterThan(0);
    expect(m.change).toBe(`${man(m.diff!)}万円増えました`);
    for (const x of r.metrics) expect(x.change).not.toMatch(/良く|悪く|改善|悪化/);
  });

  it("ピーク・退職後の最低・資金が尽きる年齢・必要保障額が並ぶ（前回も今回も0の人は省く）", () => {
    // 配偶者の必要保障額は前回も今回も0なので載せない
    expect(r.metrics.map((x) => x.key)).toEqual(["target", "peak", "retiredMin", "depletion", "protection:self"]);
    const peak = r.metrics.find((x) => x.key === "peak")!;
    const fb = byYear(bundle.current.result, (c) => c.row === "cf.balance.financial");
    expect(peak.after).toBe(Math.max(...[...fb.entries()].filter(([y]) => input.basis.years.includes(y)).map(([, v]) => v)));
    expect(peak.afterNote).toMatch(/^ご本人\d+歳（\d{4}年）$/);
    const dep = r.metrics.find((x) => x.key === "depletion")!;
    expect(dep.unit).toBe("age");
    const p = r.metrics.find((x) => x.key === "protection:self")!;
    // 計算基準年の翌年に亡くなった場合（提案書の万一のときと同じ年）
    const next = Number(bundle.current.request.input.baseMonth.slice(0, 4)) + 1;
    const first = bundle.review!.protection!.now.result.protection!.members.find((x) => x.member === bundle.current.request.input.household.members.find((y) => y.kind === "self")!.id)!.years.find((y) => y.year === next)!;
    expect(p.after).toBe(Math.max(0, first.needWithAssets));
    expect(p.afterNote).toBe(`${first.year}年に亡くなった場合`);
  });

  it("推移の図は今回の表の年のうち前回にもある年。表紙の一言は数字の変化から作る", () => {
    expect(r.years.length).toBeGreaterThan(10);
    expect(r.assets.now.length).toBe(r.years.length);
    expect(r.assets.previous.length).toBe(r.years.length);
    // 見本はどちらも資金が尽きる見通しで、尽きる年齢が変わった: その変化を一言にする
    const d = r.metrics.find((x) => x.key === "depletion")!;
    expect(d.before).not.toBeNull();
    expect(r.headline).toBe(`資金が尽きる年齢が、前回の${d.before}歳から${d.after}歳へ、${d.diff}年遅くなりました。`);
    expect(r.previousOn).toBe("2025-10-12");
    expect(r.changes[0]).toEqual({ group: "生活費", label: "毎月の生活費", before: "32万円", after: "30万円", comment: "通信費と保険の見直しで下がりました" });
    expect(r.changes[1]?.comment).toBeNull();
    expect(r.message).toBeNull();
  });

  it("FP が書いた一言・ひとことがあればそれを使う（前後の空白は除き、空は無いのと同じ）", () => {
    const own = buildProposalInput(reviewBundle({ headline: "  老後の資金に余裕ができました  ", message: " 次回は1年後に見直しましょう。 " })).review!;
    expect(own.headline).toBe("老後の資金に余裕ができました");
    // 章の見出しの既定と、FP が書いた見出し
    expect(r.title).toBe("前回からの変化");
    expect(buildProposalInput(reviewBundle({ title: " 1年間の歩み " })).review!.title).toBe("1年間の歩み");
    expect(buildProposalInput(reviewBundle({ title: "  " })).review!.title).toBe("前回からの変化");
    expect(own.message).toBe("次回は1年後に見直しましょう。");
    expect(buildProposalInput(reviewBundle({ headline: "   ", message: "  " })).review!.headline).toBe(r.headline);
  });

  it("資金が尽きる見通しが変わったときは、その変化を一言にする（悪い向きも同じ書き方で出す）", () => {
    const b = reviewBundle();
    // 前回と今回を入れ替える: 今回の方が少ない
    const swapped = { ...b, current: b.review!.previous, proposal: b.review!.previous, review: { ...b.review!, previous: b.current, protection: { previous: b.review!.protection!.now, now: b.review!.protection!.previous } } };
    const s = buildProposalInput(swapped).review!;
    const t = s.metrics.find((x) => x.key === "target")!;
    expect(t.diff).toBeLessThan(0);
    expect(t.change).toBe(`${man(-t.diff!)}万円減りました`);
    expect(s.headline).toContain("年早くなりました");
  });

  it("尽きるかどうか・尽きる年齢が変わらないときは、目標の年齢の金融資産の変化を一言にする", () => {
    const b = reviewBundle();
    const same = { ...b, review: { ...b.review!, previous: b.current } };
    const s = buildProposalInput(same).review!;
    expect(s.headline).toMatch(/^ご本人90歳の時の金融資産の見通しは、前回とほぼ変わりません（.+万円）。$/);
    const t = s.metrics.find((x) => x.key === "target")!;
    expect(t.change).toBe("変わりません");
  });
});

const bin = reportPdfBin();
describe.skipIf(bin === null)("前回からの変化の PDF", () => {
  it("表紙の次に章（見出し・一言・主な数字・推移の図・変わったこと・担当FPから）、その後に前提条件と注意書き。表紙には一言を出さない", () => {
    const bundle = reviewBundle({ message: "次回は1年後に見直しましょう。" });
    const input: ProposalInput = buildProposalInput(bundle);
    const res = renderAndExtract(bin as string, input, sampleFrame(bundle, input));
    const r = input.review!;
    const cover = normalize(res.pages[0] as string);
    expect(cover).toContain(normalize("前回からの変化"));
    expect(cover).not.toContain(normalize(r.headline));
    // 章（表紙の次から、前提条件と注意書きの前まで）
    const page = normalize(res.pages.slice(1).join("\n").split("前提条件と注意書き")[0] as string);
    expect(page).toContain(normalize(r.headline));
    for (const s of ["塗った所が、前回と今回の見通しの差です。", "主な数字の変化", "金融資産の残高の推移（前回と今回）", "前回から変わったこと", "担当FPのひとこと", "通信費と保険の見直しで下がりました", "担当FPから", "次回は1年後に見直しましょう。", "今の計算の仕組みと制度データで計算し直した"]) expect(page).toContain(normalize(s));
    for (const m of r.metrics) expect(page).toContain(normalize(m.change));
    expect(normalize(res.pages.join("\n"))).toContain(normalize("前提条件と注意書き"));
  });
});
