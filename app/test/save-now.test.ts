// 「すぐ保存する」（Web のヒアリングの受け取り・発行・AI の書類の候補の取り込みの後。0125）: 世帯ファイルに書けたときだけ「書けた」と答える。
// 呼ぶ側は、書けてからサーバーの回答・書類を消す・依頼を事務所データから外す・書類の候補を承認待ちから外す、に進むので、
// 保存に失敗したのに「書けた」と答えると、お客さまの回答がどこにも残らないことがある（前は保存の失敗を拾わず、いつも「書けた」と答えた）
import { describe, expect, it } from "vitest";
import { Autosaver, saveNow } from "../src/workspace/store/autosave.ts";

const NOW = "2026-12-06T10:00:00.000Z";
const noTimers = { set: () => 0, clear: () => undefined };

/** 保存の関数（fail が符号の間は失敗する） */
function saver(fail: string | null = null) {
  const s = { fail, saved: [] as string[], calls: 0 };
  const a = new Autosaver(async (b) => {
    s.calls += 1;
    if (s.fail !== null) throw s.fail;
    s.saved.push(b);
    return NOW;
  }, () => undefined, 1500, noTimers);
  return { a, s };
}

describe("すぐ保存する: 世帯ファイルに書けたときだけ true", () => {
  it("保存できたら true（その本文が世帯ファイルに書かれている）", async () => {
    const { a, s } = saver();
    a.reset("A");
    expect(await saveNow(a, "受け取った回答つきの本文")).toBe(true);
    expect(s.saved).toEqual(["受け取った回答つきの本文"]);
    expect(a.unsaved).toBe(false);
  });

  it("本文が保存済みのものと同じなら、保存を呼ばずに true", async () => {
    const { a, s } = saver();
    a.reset("A");
    expect(await saveNow(a, "A")).toBe(true);
    expect(s.calls).toBe(0);
  });

  it("保存に失敗したら false（続けて保存できる失敗でも、直らない失敗でも）", async () => {
    for (const code of ["E_STORE_IO", "E_STORE_CONFLICT", "E_STORE_NOT_OPEN", "E_STORE_NO_KEY"]) {
      const { a, s } = saver(code);
      a.reset("A");
      expect(await saveNow(a, "B"), code).toBe(false);
      expect(s.saved, code).toEqual([]);
      expect(a.unsaved, code).toBe(true);
      expect(a.failure, code).toBe(code);
    }
  });

  it("直らない失敗で自動保存を止めた後は、保存を試さずに false（保存し直すまで）。保存し直して書けたら、次は true", async () => {
    const { a, s } = saver("E_STORE_CONFLICT");
    a.reset("A");
    expect(await saveNow(a, "B")).toBe(false);
    expect(s.calls).toBe(1);
    // 止めた後: 保存を呼ばない。書けていないので false
    expect(await saveNow(a, "C")).toBe(false);
    expect(s.calls).toBe(1);
    s.fail = null;
    await a.retry("C");
    expect(await saveNow(a, "C")).toBe(true);
    expect(s.saved).toEqual(["C"]);
  });

  it("続けて保存できる失敗（ディスクに書けないなど）の後は、次の「すぐ保存する」でもう一度試し、書けたら true", async () => {
    const { a, s } = saver("E_STORE_IO");
    a.reset("A");
    expect(await saveNow(a, "B")).toBe(false);
    s.fail = null;
    expect(await saveNow(a, "B")).toBe(true);
    expect(s.saved).toEqual(["B"]);
  });

  it("自動保存を止めている世帯（ほかのメンバーが開いている・保存しない世帯）は false", async () => {
    const { a, s } = saver();
    a.reset(null);
    expect(await saveNow(a, "B")).toBe(false);
    expect(s.calls).toBe(0);
  });

  it("保存の途中で本文が変わっても、渡した本文が書けていれば true（後の変更は自動保存が続けて書く）", async () => {
    let release: (() => void) | undefined;
    const saved: string[] = [];
    const a = new Autosaver(async (b) => {
      await new Promise<void>((r) => (release = r));
      saved.push(b);
      return NOW;
    }, () => undefined, 1500, noTimers);
    a.reset("A");
    const p = saveNow(a, "B");
    // 保存が始まるのを待ってから、本文を変える
    await Promise.resolve();
    await Promise.resolve();
    a.change("C");
    release?.();
    expect(await p).toBe(true);
    expect(saved[0]).toBe("B");
  });

  it("続けて2回呼ばれて後の本文だけが保存されたときも、どちらも true（後の本文に前の変更も入っている）。保存に失敗したら、どちらも false", async () => {
    const { a, s } = saver();
    a.reset("A");
    const [first, second] = await Promise.all([saveNow(a, "B"), saveNow(a, "C")]);
    expect([first, second]).toEqual([true, true]);
    expect(s.saved.at(-1)).toBe("C");
    const bad = saver("E_STORE_IO");
    bad.a.reset("A");
    expect(await Promise.all([saveNow(bad.a, "B"), saveNow(bad.a, "C")])).toEqual([false, false]);
  });

  it("自動保存が無い（開いていない）ときは false", async () => {
    expect(await saveNow(null, "B")).toBe(false);
  });
});
