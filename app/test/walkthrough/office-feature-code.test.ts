// 機能を有効にするコードを入れた後の保存（0261 の追記 2026-11-30）を、見えないブラウザで人と同じ操作で確かめる:
// コードを入れる → 「合算BS を使う」の印は下書きで付くだけ（事務所の既定値には書かない）→ 下の「保存」が押せる →
// 保存しないで閉じようとすると、保存していない変更の確認が出る → 変更を捨てて閉じると合算BS・法人経営者の見本は出ない →
// コードを入れ直して「保存」を押すと、事務所の既定値に入って見本の棚に法人経営者の見本が出る。
// コードはこのテストの中で作った鍵で署名する（開発用のサーバーの代わりが FINANCIA_DEV_FEATURE_TEST_KEYS の鍵を受け付ける）。
// 流すのは FINANCIA_WALKTHROUGH=1 のときだけ（browser.ts）。WALKTHROUGH_SHOTS があれば、コードを入れた直後と保存の後の写真を置く
import { generateKeyPairSync, sign } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserPath, start, type Session } from "./browser.ts";
import { WALKTHROUGH } from "./fieldEffect.ts";
import { openPicker } from "./households.ts";

const RUN = WALKTHROUGH && browserPath() !== null;
const SHOTS = process.env.WALKTHROUGH_SHOTS;

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const KID = "walkthrough-1";
/** 期限なしの合算BS のコード（中身の形の版 2。名前は架空） */
function issue(): string {
  const payload = Buffer.from(JSON.stringify({ v: 2, kid: KID, id: "9001", name: "見本 事務所", features: ["combinedBs"], issued: "2026-11-01" }), "utf8");
  const sig = sign(null, Buffer.concat([Buffer.from("lifeplan-feature-code/1\0", "utf8"), payload]), privateKey);
  return `LPFC1-${payload.toString("base64url")}.${sig.toString("base64url")}`;
}

describe.runIf(RUN)("機能を有効にするコードを入れた後の保存", () => {
  let s: Session;
  const reopen = async () => {
    await s.page.eval(`location.hash = "officedefaults=look"; location.reload(); return true`).catch(() => undefined);
    await s.page.until(`document.querySelector("[data-office-settings]")`, "事務所の既定値のパネルが出る", 60_000);
    await s.page.settle();
    if (await s.page.eval<boolean>(`return w.all("button").some((b) => w.txt(b) === "あとで保管する")`)) await s.page.click("あとで保管する");
  };
  const open = () => s.page.eval<boolean>(`return document.querySelector("[data-office-settings]") !== null`);
  const foot = () => s.page.eval<string>(`return w.txt(document.querySelector("[data-office-foot]"))`);
  const msg = () => s.page.eval<string>(`return w.txt(document.querySelector("[data-feature-code-msg]"))`);
  const marked = () => s.page.eval<boolean | null>(`const el = document.querySelector('[data-office-feature="combinedBs"]'); return el === null ? null : el.checked`);
  const saveEnabled = () => s.page.eval<boolean>(`const b = document.querySelector("[data-office-settings-save]"); return b !== null && !b.disabled`);
  /** 開発用のサーバーの事務所の既定値に保存してある印 */
  const savedMark = () => s.page.eval<boolean>(`const v = await (await fetch("/__dev/office/defaultsGet", { method: "POST", body: "{}" })).json(); return v?.features?.combinedBs === true`);
  /** 世帯を選ぶの見本の棚に、法人経営者の見本のセットが出ているか（見て閉じる） */
  const corpShelf = async () => {
    await openPicker(s.page);
    await s.page.click("見本（", { within: "dialog" });
    const shelf = await s.page.eval<string>(`return w.txt(w.dialog())`);
    // 写真では、棚のいちばん下（法人経営者の見本のセットが出る所）を見せる
    await s.page.eval(`const r = w.all("[data-shelf-heading]").pop(); r?.scrollIntoView({ block: "start" }); return true`);
    await s.page.shot(SHOTS, shelf.includes("法人経営者の見本") ? "保存の後_見本の棚" : "保存の前_見本の棚");
    await s.page.escape();
    await s.page.until("!w.dialog()", "世帯を選ぶが閉じる");
    return shelf.includes("法人経営者の見本");
  };
  const addCode = async () => {
    await s.page.click("機能を有効にするコードを入れる", { within: "panel", exact: true });
    await s.page.type("機能を有効にするコード", issue());
    await s.page.click("確認して入れる", { within: "panel", exact: true });
    await s.page.until(`document.querySelector("[data-feature-code-msg]")`, "コードを入れた知らせが出る");
  };

  beforeAll(async () => {
    const raw = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("base64url");
    process.env.FINANCIA_DEV_FEATURE_TEST_KEYS = `${KID}:${raw}`;
    s = await start();
    await reopen();
  }, 240_000);
  afterAll(async () => {
    await s?.close();
    delete process.env.FINANCIA_DEV_FEATURE_TEST_KEYS;
  });

  it("コードを入れると印は下書きで付くだけ。「保存」が押せて、保存しないで閉じると確認が出て、捨てると効かない", async () => {
    expect(await savedMark()).toBe(false);
    await addCode();
    expect(await msg()).toBe("コードを入れました（コードは保存しました）。「合算BS（経営者個人と会社のバランスシート）を使う」に印を付けました。下の「保存」を押すと使えるようになります。");
    expect(await marked()).toBe(true);
    expect(await saveEnabled()).toBe(true);
    expect(await foot()).toContain("保存していない変更: 事務所の見た目と機能（1か所）");
    expect(await s.page.panelText()).toContain("印はまだ保存していません。下の「保存」を押すと、役員として働く人のいる世帯に出ます。");
    // 事務所の既定値にはまだ書いていない
    expect(await savedMark()).toBe(false);
    await s.page.shot(SHOTS, "コードを入れた直後");
    // 保存しないで閉じる → 確認 → 変更を捨てて閉じる
    await s.page.click("事務所の既定値を閉じる（Esc）", { within: "panel" });
    expect(await open()).toBe(true);
    expect(await foot()).toContain("保存していない変更があります（事務所の見た目と機能（1か所））。閉じると、この変更は消えます。");
    await s.page.click("変更を捨てて閉じる", { within: "panel" });
    expect(await open()).toBe(false);
    expect(await savedMark()).toBe(false);
    expect(await corpShelf()).toBe(false);
    // 開き直すと、コードは残っていて区画は出るが、印は付いていない
    await reopen();
    expect(await marked()).toBe(false);
    expect(await saveEnabled()).toBe(false);
  });

  it("コードを入れ直して「保存」を押すと効く（事務所の既定値に入り、見本の棚に法人経営者の見本が出る）", async () => {
    await s.page.click("コードを外す", { within: "panel", exact: true });
    await s.page.click("外す", { within: "panel", exact: true });
    expect(await marked()).toBeNull();
    await addCode();
    expect(await marked()).toBe(true);
    expect(await saveEnabled()).toBe(true);
    await s.page.click("保存", { within: "panel", exact: true });
    expect(await foot()).toContain("保存しました");
    expect(await saveEnabled()).toBe(false);
    expect(await savedMark()).toBe(true);
    expect(await s.page.panelText()).not.toContain("印はまだ保存していません");
    // 「保存を押すと使える」の知らせは、保存したら消える
    expect(await s.page.panelText()).not.toContain("下の「保存」を押すと使えるようになります");
    await s.page.shot(SHOTS, "保存の後");
    await s.page.click("閉じる", { within: "panel", exact: true });
    expect(await open()).toBe(false);
    expect(await corpShelf()).toBe(true);
  });
});
