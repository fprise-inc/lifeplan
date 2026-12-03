// 毎日のバックアップから戻す（0279 の2）: 日付の一覧 → 毎日のバックアップから戻す確認画面（何が戻り、何が失われるか）→ 戻す。
// 事務所データが読めないときの案内（世帯の一覧）と、保存先のパネルから開ける
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import type { OfficeBackup, OfficeBackupPreview, OfficeHost, StoreStatus } from "../src/engine/host.ts";
import { BackupPanelView, previewLines, REVERTED_LABELS, type BackupPanelViewProps } from "../src/workspace/store/BackupPanel.tsx";
import { HouseholdPanel, storeMessage } from "../src/workspace/store/HouseholdPanel.tsx";
import { StoragePanel } from "../src/workspace/store/StoragePanel.tsx";

const noop = () => undefined;
const daily = (at: string, over: Partial<OfficeBackup> = {}): OfficeBackup => ({ id: at, kind: "daily", at, usable: true, households: 12, ...over });
const view = (over: Partial<BackupPanelViewProps>) => renderToString(h(BackupPanelView, { list: [], preview: null, done: null, busy: false, error: null, onPick: noop, onBack: noop, onRestore: noop, onClose: noop, ...over }));
const preview = (over: Partial<OfficeBackupPreview> = {}): OfficeBackupPreview => ({ backup: daily("2026-11-30"), currentReadable: true, householdsAdded: 0, householdsDeleted: 0, reverted: [], ...over });
/** 画面の文に使わない言葉 */
const AVOID = ["カード", "窓", "比べ", "札", "当て", "足元", "確かめ"];

describe("毎日のバックアップの一覧", () => {
  it("日付・種類・世帯の一覧の件数を新しい順に並べ、戻せない写しは押せない", () => {
    const html = view({
      list: [
        { id: "before-2026-12-01T101500Z", kind: "beforeRestore", at: "2026-12-01T10:15:00Z", usable: true, households: 11 },
        daily("2026-12-01"),
        daily("2026-11-30", { usable: false }),
        daily("2026-11-29", { households: null }),
      ],
    });
    expect(html).toContain("data-backup-list");
    expect(html).toContain("戻す前の状態");
    expect(html).toContain("2026/12/01");
    expect(html).toContain("12件");
    expect(html).toContain('data-backup-pick="2026-12-01"');
    expect(html).not.toContain('data-backup-pick="2026-11-30"');
    expect(html).toContain("開けないため戻せません");
    // 同期フォルダ・事務所の共有の写しは、世帯の一覧が事務所データに無い
    expect(html).toMatch(/data-backup-row="2026-11-29".*—/);
    expect(html).toContain("世帯の中身は戻しません");
  });

  it("写しが無いときは、そう出す", () => {
    expect(view({ list: [] })).toContain("data-backup-empty");
    expect(view({ list: null })).toContain("読み込んでいます");
  });
});

describe("毎日のバックアップから戻す確認画面", () => {
  it("今が読めるとき: 戻る設定の名前・写しの後に作った世帯・削除した世帯・今のまま残るものを出す", () => {
    const p = preview({ householdsAdded: 2, householdsDeleted: 1, reverted: ["defaults", "categories", "featureCodes"] });
    const l = previewLines(p);
    expect(l.back).toEqual(["世帯の一覧（12件。見本を含む）", "2026年11月30日より後に作った世帯 2件も、一覧に戻します"]);
    expect(l.lost[0]).toBe("2026年11月30日より後に削除した世帯 1件は、一覧に戻しません");
    expect(l.lost[1]).toContain("事務所の既定値・顧客番号の区分・機能を有効にするコード");
    expect(l.kept.join("")).toContain("世帯の中身");
    expect(l.kept.join("")).toContain("保存先・復元キーの保管の記録");
    const html = view({ preview: p });
    expect(html).toContain("data-backup-confirm");
    expect(html).toContain("2026年11月30日の状態に戻しますか");
    expect(html).toContain("data-backup-lost");
    expect(html).toContain("data-backup-restore");
    expect(html).toContain("やめる");
    expect(html).not.toContain("キャンセル");
    expect(html).toContain("戻す前の今の状態も、バックアップに残します");
  });

  it("設定が今と同じなら、失われる設定は出さない", () => {
    const l = previewLines(preview());
    expect(l.lost).toEqual([]);
    expect(l.kept).toContain("事務所の設定は今と同じです。");
  });

  it("今が読めないとき: 比較できないことと、戻らないものを出す", () => {
    const l = previewLines(preview({ currentReadable: false, backup: { id: "previous", kind: "previous", at: "2026-12-02T09:30:00Z", usable: true, households: 3 } }));
    expect(l.lost.join("")).toContain("比較できません");
    expect(l.lost.join("")).toContain("Web のヒアリングの依頼");
    expect(l.kept.join("")).not.toContain("保存先");
  });

  it("戻し終えたら、戻した日と、戻す前の状態に戻せることを出す", () => {
    const html = view({ done: daily("2026-11-30") });
    expect(html).toContain("2026年11月30日の状態に戻しました");
    expect(html).toContain("戻す前の状態");
  });

  it("画面の文に使わない言葉を使わない", () => {
    const all = [
      view({ list: [daily("2026-12-01")] }),
      view({ preview: preview({ householdsAdded: 1, householdsDeleted: 1, reverted: Object.keys(REVERTED_LABELS) }) }),
      view({ preview: preview({ currentReadable: false }) }),
      view({ done: daily("2026-11-30") }),
      storeMessage("E_STORE_OFFICE_DATA_CORRUPT"),
      storeMessage("E_STORE_NO_BACKUP"),
    ].join("");
    for (const w of AVOID) expect(all, w).not.toContain(w);
  });
});

describe("戻す画面への入口", () => {
  const ready: StoreStatus = { state: "ready", firstRun: false, recoveryAcknowledged: true, recoveryVerifiedAt: null, lastOpened: null, deletionsPending: 0, deletionsCompleted: 0 };
  const household = (over: Record<string, unknown>) =>
    renderToString(h(HouseholdPanel, { status: null, unavailable: null, error: null, list: [], currentId: null, categories: [], shelf: [], currentSample: null, currentMark: null, onOpen: noop, onNew: noop, onCreate: noop, onRename: noop, onRemove: noop, onRecovery: noop, onClose: noop, ...over } as never));

  it("事務所データが読めないときの案内（世帯の一覧）から開ける。ほかの理由のときは出さない", () => {
    const html = household({ unavailable: storeMessage("E_STORE_OFFICE_DATA_CORRUPT"), onBackups: noop });
    expect(html).toContain("事務所データ（世帯の一覧と事務所の設定）を読めませんでした");
    expect(html).toContain("data-hh-backups");
    expect(household({ unavailable: storeMessage("E_STORE_IO"), onBackups: null })).not.toContain("data-hh-backups");
  });

  it("保存先のパネルから開ける（読み込み中・このPCの中のどちらでも）", () => {
    const no = async () => Promise.reject("E");
    const office = { status: no, notices: async () => [] } as unknown as OfficeHost;
    const panel = (onBackups?: () => void) => renderToString(h(StoragePanel, { office, status: null, storeStatus: ready, notices: [], focus: null, onStatus: noop, onHouseholdsChanged: noop, onRecovery: noop, onOffice: noop, ...(onBackups !== undefined ? { onBackups } : {}), onClose: noop }));
    expect(panel(noop)).toContain("data-storage-backups");
    expect(panel()).not.toContain("data-storage-backups");
  });
});
