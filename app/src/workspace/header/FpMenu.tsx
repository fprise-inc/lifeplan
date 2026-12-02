// 上の帯の FP のメニュー（線のアイコン1つ）。顧客と一緒に見る画面に常に出す必要のない FP の操作を、ここにまとめる（0077 の追記）:
// 記録（メモ・面談の履歴。メモは前は上の帯のボタン。面談の履歴は 0182。0016 の追記）／控え（この時点を残す・控えの一覧）／面談の準備（世帯の中身の一覧・次の1年に起きること・前回から変わったこと）／情報を集める（事前ヒアリング〔0192〕と AI で書類を読み取る）／事務所の設定（今の保存先と事務所の共有の状態・既定値）／
// ファイナンシアへ（要望・不具合を送る。0087。入口はここだけ。お知らせの一覧には置かない。0245。下にお使いの版〔α版・β版〕を小さく添える。0009 の5 の追記 2026-12-01）。世帯を開いていないとき（読み込み中・開けなかったとき・選ぶ前）も出し、そのときは世帯が無くても開ける物〔事務所の設定・ファイナンシアへ〕だけを並べる（fpMenuWithoutHousehold。0245）。
// 見出しは小さめの灰色（太字にしない）、項目は見出しより一段右に下げ、まとまりの間に区切りの線を引く（見た目は styles/header.css の .fpm-*。0077 の追記）。
// 開いた一覧は帯の下に重ねて出す（画面は動かさない）。Esc・外を押すと閉じる。1つを押すと閉じて、その中身を開く
// （入力のホームの中身なら、親が入力のタブに切り替えて開く。どのタブでも帯は同じ）
import { useEffect, useRef, useState } from "preact/hooks";
import { useEscClose } from "../../presentation/CloseX.tsx";
import { PopIcon } from "../../presentation/icons.tsx";
import { HEARING_EXCEL_SHOWN } from "../hearing/excelSwitch.ts";
import { editionText } from "../notices/edition.ts";

/** メニューで押せる物 */
export type FpMenuAction = "memo" | "meetings" | "snapTake" | "snapList" | "contents" | "year" | "review" | "hearing" | "ai" | "storage" | "office" | "officeDefaults" | "feedback";

export interface FpMenuItem {
  action: FpMenuAction;
  label: string;
  /** 右に添える短い文（今の状態など） */
  note?: string;
  /** 押すと中央のパネル（別の画面）が開く */
  pop?: boolean;
}

export interface FpMenuGroup {
  id: "notes" | "snapshots" | "tools" | "imports" | "office" | "feedback";
  label: string;
  items: FpMenuItem[];
  /** まとまりの下に小さく添える文（押せない。「ファイナンシアへ」のお使いの版） */
  foot?: string;
}

export interface FpMenuInput {
  /**
   * メモの行の数と面談の履歴の件数・前回の面談の日（文）。省くと「記録」のまとまりを出さない（世帯を開いていないときなど）
   */
  notes?: { memo: number; meetings: number; last: string | null };
  /** 控えの件数 */
  snapshots: number;
  /** 最後の控えと次の見直しの目安（前回から変わったことの横に添える）。控えが無ければ null */
  review: { last: string; next: string } | null;
  /** 「情報を集める」の選択肢（事前ヒアリング・AI で書類を読み取る）。本体につながっていないときは null（出さない）。hearing は Web のヒアリングの届いた知らせ（0192） */
  imports: { ai: boolean; hearing?: string | null } | null;
  /** 事務所の設定（今の保存先と事務所の共有の状態）。本体につながっていないときは null（出さない） */
  office: { storage: string; share: string } | null;
}

/** メニューの中身（並びと文）。描画と切り離して確かめられるように、ここで決める */
export function fpMenuGroups(p: FpMenuInput): FpMenuGroup[] {
  const out: FpMenuGroup[] = [];
  if (p.notes !== undefined)
    out.push({
      id: "notes",
      label: "記録",
      items: [
        { action: "memo", label: "メモ", note: p.notes.memo > 0 ? `${p.notes.memo}件` : "まだありません" },
        { action: "meetings", label: `面談の履歴（${p.notes.meetings}件）`, ...(p.notes.last !== null ? { note: `前回 ${p.notes.last}` } : {}) },
      ],
    });
  out.push(
    {
      id: "snapshots",
      label: "控え",
      items: [
        { action: "snapTake", label: "この時点を残す" },
        { action: "snapList", label: `控えの一覧（${p.snapshots}件）` },
      ],
    },
    {
      id: "tools",
      label: "面談の準備",
      items: [
        { action: "contents", label: "世帯の中身の一覧" },
        { action: "year", label: "次の1年に起きること" },
        { action: "review", label: "前回から変わったこと", ...(p.review !== null ? { note: `最後の控え ${p.review.last}・次の目安 ${p.review.next}` } : {}) },
      ],
    },
  );
  if (p.imports !== null)
    out.push({
      id: "imports",
      label: "情報を集める",
      items: [{ action: "hearing", label: HEARING_EXCEL_SHOWN ? "事前ヒアリング（Excel・URL生成・取り込み）" : "事前ヒアリング（URL生成・取り込み）", ...(p.imports.hearing != null ? { note: p.imports.hearing } : {}) }, ...(p.imports.ai ? [{ action: "ai" as const, label: "AI で書類を読み取る", pop: true }] : [])],
    });
  if (p.office !== null) out.push(officeGroup(p.office));
  out.push(FEEDBACK_GROUP);
  return out;
}

const officeGroup = (o: NonNullable<FpMenuInput["office"]>): FpMenuGroup => ({
  id: "office",
  label: "事務所の設定",
  items: [
    { action: "storage", label: "保存先", note: o.storage, pop: true },
    { action: "office", label: "事務所の共有", note: o.share, pop: true },
    { action: "officeDefaults", label: "事務所の既定値", note: "新しい世帯に写す値・ホームの並び", pop: true },
  ],
});
const FEEDBACK_GROUP: FpMenuGroup = {
  id: "feedback",
  label: "ファイナンシアへ",
  items: [{ action: "feedback", label: "要望・不具合を送る", note: "受付番号を作ってフォームを開きます", pop: true }],
  // お使いの版（α版・β版）。FP のメニューは FP だけが見る所（0009 の5 の追記 2026-12-01）
  foot: `お使いの版: ${editionText()}`,
};

/**
 * 世帯を開いていないとき（読み込み中・開けなかったとき・選ぶ前）のメニュー（0245）: 世帯が無くても開ける物だけ。
 * 世帯が要る項目（記録・控え・面談の準備・情報を集める）は、押せない形で並べず、出さない
 */
export function fpMenuWithoutHousehold(office: FpMenuInput["office"]): FpMenuGroup[] {
  return [...(office !== null ? [officeGroup(office)] : []), FEEDBACK_GROUP];
}

/** 今の保存先の文（世帯の選択のメニューの「保存先」と同じ） */
export function storageText(officeState: string | undefined, personal: boolean): string {
  return officeState === undefined || officeState === "off" ? "このPCの中" : personal ? (officeState === "member" ? "同期フォルダ（2台のPC）" : "同期フォルダ（使えません）") : "事務所の共有フォルダ";
}

/** 事務所の共有の状態の文（世帯の選択のメニューの「事務所の共有」と同じ） */
export function officeShareText(officeState: string | undefined, personal: boolean): string {
  if (personal) return "オフ（同期フォルダで1人で使っています）";
  return officeState === "member" ? "オン" : officeState === "pending" ? "承認待ち" : officeState === "removed" ? "外されました" : officeState === "unavailable" ? "使えません" : "オフ（既定）";
}

export function FpMenu({ groups, onPick, initialOpen = false }: { groups: readonly FpMenuGroup[]; onPick: (a: FpMenuAction) => void; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEscClose(() => {
    setOpen(false);
    btn.current?.focus();
  }, open);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current !== null && e.target instanceof Node && !box.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  return (
    <div class="fpm" ref={box}>
      <button type="button" class="fpm-btn" ref={btn} aria-expanded={open} aria-haspopup="true" aria-label="FP のメニュー" title="FP のメニュー（記録・控え・面談の準備・情報を集める・事務所の設定・要望を送る）" onClick={() => setOpen(!open)} data-fp-menu>
        <svg class="fpm-ico" viewBox="0 0 20 20" aria-hidden="true">
          <rect x="2.5" y="6" width="15" height="10.5" rx="2" />
          <path d="M7 6V4.5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 13 4.5V6" />
          <path d="M2.5 10.5h15" />
        </svg>
      </button>
      {open ? (
        <div class="fpm-list" role="menu" aria-label="FP のメニュー" data-fp-menu-list>
          {groups.map((g) => (
            <div class="fpm-group" role="group" aria-label={g.label} key={g.id} data-fp-menu-group={g.id}>
              <span class="fpm-h">{g.label}</span>
              {g.items.map((i) => (
                <button
                  type="button"
                  role="menuitem"
                  class="fpm-item"
                  key={i.action}
                  onClick={() => {
                    setOpen(false);
                    onPick(i.action);
                  }}
                  data-fp-menu-item={i.action}
                >
                  <span class="fpm-label">
                    {i.label}
                    {i.pop === true ? <PopIcon /> : null}
                  </span>
                  {i.note !== undefined ? <span class="fpm-note">{i.note}</span> : null}
                </button>
              ))}
              {g.foot !== undefined ? (
                <span class="fpm-foot" data-fp-menu-edition>
                  {g.foot}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
