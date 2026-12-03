// 動かす項目の部品（作業の層）: 「＋ 動かす項目を追加」のメニューと、足した項目のスライダー・数値の欄。
// 動かしている間（input）は画面側の先出し、指を離したら（change・pointerup・keyup）正の計算（0005 の5）。
// 値は案（作業中の案）にだけ入り、入力（現状）は変えない
import { useMemo, useRef, useState } from "preact/hooks";
import { Field } from "../input/FieldViews.tsx";
import { revealAdded } from "../../presentation/revealAdded.ts";
import type { WorkingHousehold } from "../input/household.ts";
import { normalizeNumberText, pctFromRate, rateFromPct, shiftDecimal } from "../input/units.ts";
import { cmpRate } from "./decimal.ts";
import { rangeText, rateInRange, type PctRange } from "../input/rateRanges.ts";
import { BUCKETS, bucketShares, mixFromBuckets, type MixPart } from "./allocation.ts";
import { pctText } from "./decimal.ts";
import { ageSliderBounds, AMOUNT_STEP, type Catalog, type ItemValue, type MovableItem, type RateShift, type WorkValue } from "./items.ts";
import { keptText } from "../input/estimateFocus.ts";

// ---- 金額の数値の欄（スライダーの横。万円で直接入れる。0.1万円＝1,000円単位に丸める。0272）----

/** 数値の欄で入れられる細かさ（1,000円＝0.1万円。0272。前は1万円で、毎月の生活費には粗すぎた） */
export const AMOUNT_INPUT_UNIT = 1_000;

/**
 * 万円の文字（全角・カンマも可）→ 円（1,000円単位に四捨五入。「25.5」は 255,000円、「25.35」は 254,000円）。読めない・マイナスは null。
 * 浮動小数点を使わず、10進の文字のまま小数点を動かして丸める（0002）
 */
export function parseManInput(text: string): number | null {
  const t = normalizeNumberText(text);
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  // 千円の単位にする（万円の小数1桁目までが整数の部分、残りは四捨五入）
  const [int = "0", frac = ""] = shiftDecimal(t, 1).split(".");
  const thousands = Number(int) + (frac !== "" && Number(frac[0]) >= 5 ? 1 : 0);
  return thousands * AMOUNT_INPUT_UNIT;
}

/** 円 → 欄に出す万円の文字（1万円の倍数でないときは小数1桁まで。1,000円未満は四捨五入） */
export function manInputText(yen: number): string {
  const m = yen / AMOUNT_STEP;
  return Number.isInteger(m) ? String(m) : String(Math.round(m * 10) / 10);
}

/**
 * 欄を離れたときに入れる額（円）。欄に出していた文字のまま（触っただけ）なら null で、何も変えない（0272: 1,000円未満の端数のある額
 * 〔内訳の合計など〕を、欄に入って出ただけで丸めないように）。読めない文字は undefined
 */
export function committedYen(text: string, shown: string): number | null | undefined {
  if (text === shown) return null;
  const v = parseManInput(text);
  return v === null ? undefined : v;
}

/**
 * 数値の欄（万円・%）のキーと離れたときの受け方: Enter は離れて確定、Esc は打ちかけを捨てて離れる（離れたときの確定で書かない）。
 * Esc で下書きを消しても、離れたとき（blur）の欄の文字はまだ打った値のままなので、cancelled の印で書かないようにする
 * （入力の画面の口座の名前の欄〔SavingsPanel.tsx〕と同じやり方。0275 の4）
 */
export function draftKeys(o: { cancelled: { current: boolean }; setDraft: (d: string | null) => void; commit: (text: string) => void }) {
  return {
    onBlur: (text: string) => {
      if (o.cancelled.current) {
        o.cancelled.current = false;
        o.setDraft(null);
        return;
      }
      o.commit(text);
    },
    onKeyDown: (key: string, blur: () => void) => {
      if (key === "Enter") blur();
      else if (key === "Escape") {
        o.cancelled.current = true;
        o.setDraft(null);
        blur();
      }
    },
  };
}

/** スライダーの横の数値の欄。打って Enter か欄を離れたら確定（正の計算）。Esc は打ちかけを捨てる。per は「月」「年」 */
export function AmountInput({ value, onCommit, label, per, id, disabled }: { value: number; onCommit: (yen: number) => void; label: string; per: "月" | "年" | ""; id?: string; disabled?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  /** 使えない文字のまま離れたときの知らせ（前の値のままにしたこと） */
  const [rejected, setRejected] = useState<string | null>(null);
  const shown = manInputText(value);
  const bad = draft !== null && parseManInput(draft) === null;
  const reason = (t: string) => (normalizeNumberText(t) === "" ? "空にはできません。値を入れてください" : /^-/.test(normalizeNumberText(t)) ? "マイナスの額は入れられません" : "0 以上の数字（万円）で入れてください");
  const problem = bad ? reason(draft) : rejected;
  const commit = (t: string) => {
    const v = committedYen(t, shown);
    setDraft(null);
    if (v === undefined) setRejected(keptText(t, reason(t)));
    if (v != null && v !== value) onCommit(v);
  };
  const cancelled = useRef(false);
  const keys = draftKeys({ cancelled, setDraft, commit });
  return (
    <span class="amt-in">
      {per !== "" ? <span class="amt-per">{per}</span> : null}
      <input
        type="text"
        inputMode="decimal"
        class={`num${bad ? " bad" : ""}`}
        id={id}
        value={draft ?? shown}
        disabled={disabled === true}
        aria-label={`${label}（万円で入れる。0.1万円＝1,000円単位）`}
        aria-invalid={bad ? true : undefined}
        data-amount-input
        onFocus={() => setDraft(shown)}
        onInput={(e) => {
          setDraft((e.currentTarget as HTMLInputElement).value);
          setRejected(null);
        }}
        onBlur={(e) => keys.onBlur((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          const el = e.currentTarget as HTMLInputElement;
          keys.onKeyDown(e.key, () => el.blur());
        }}
      />
      <span class="amt-u">万円</span>
      {problem !== null ? (
        <span class="amt-bad" role="alert" data-amount-problem>
          {problem}
        </span>
      ) : null}
    </span>
  );
}

// ---- 率の数値の欄（スライダーの横。% で直接入れる。0272）----

/** 率の欄で入れられる小数の桁（% の小数3桁＝0.001%。スライダーの位置〔10万分の1〕と同じ細かさ） */
const PCT_DIGITS = 3;
/** 率の欄の範囲（項目に入れてよい範囲〔limit〕が無ければ 0%〜100%） */
const PCT_ANY: PctRange = { min: 0, max: 100 };

/**
 * % の文字（全角・「%」付きも可）→ 率（10進の文字列。スライダーの刻みに丸めない: 「0.475」は "0.00475"）。読めない・小数4桁以上・範囲の外は理由の文
 */
export function parsePctInput(text: string, limit: PctRange | undefined): { rate: string } | { problem: string } {
  const t = normalizeNumberText(text).replace(/[%％]$/, "");
  const r = limit ?? PCT_ANY;
  if (t === "") return { problem: "空にはできません。値を入れてください" };
  const rate = rateFromPct(t);
  if (rate === null) return { problem: "数字（%）で入れてください" };
  if ((t.split(".")[1] ?? "").length > PCT_DIGITS) return { problem: `小数${PCT_DIGITS}桁（0.001%）までで入れてください` };
  if (!rateInRange(rate, r)) return { problem: `${rangeText(r)}で入れてください` };
  return { rate };
}

/** 率 → 欄に出す % の文字（「0.475」。余分な0は付けない） */
export const pctInputText = (rate: string): string => pctFromRate(rate);

/** スライダーの横の率の数値の欄（%）。打って Enter か欄を離れたら確定。Esc は打ちかけを捨てる。欄に出していた文字のまま離れたら何も変えない */
export function RateInput({ value, onCommit, label, limit, disabled }: { value: string; onCommit: (rate: string) => void; label: string; limit?: PctRange; disabled?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const shown = pctInputText(value);
  const parsed = draft === null ? null : parsePctInput(draft, limit);
  const problem = parsed !== null && "problem" in parsed ? parsed.problem : rejected;
  const commit = (t: string) => {
    setDraft(null);
    if (t === shown) return;
    const p = parsePctInput(t, limit);
    if ("problem" in p) setRejected(keptText(t, p.problem));
    else if (cmpRate(p.rate, value) !== 0) onCommit(p.rate);
  };
  const cancelled = useRef(false);
  const keys = draftKeys({ cancelled, setDraft, commit });
  return (
    <span class="amt-in">
      <input
        type="text"
        inputMode="decimal"
        class={`num${parsed !== null && "problem" in parsed ? " bad" : ""}`}
        value={draft ?? shown}
        disabled={disabled === true}
        aria-label={`${label}（% で入れる）`}
        aria-invalid={parsed !== null && "problem" in parsed ? true : undefined}
        data-rate-input
        onFocus={() => setDraft(shown)}
        onInput={(e) => {
          setDraft((e.currentTarget as HTMLInputElement).value);
          setRejected(null);
        }}
        onBlur={(e) => keys.onBlur((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          const el = e.currentTarget as HTMLInputElement;
          keys.onKeyDown(e.key, () => el.blur());
        }}
      />
      <span class="amt-u">%</span>
      {problem !== null ? (
        <span class="amt-bad" role="alert" data-amount-problem>
          {problem}
        </span>
      ) : null}
    </span>
  );
}

/** 率の文字列 ⇔ 10万分の1の整数（スライダーの位置） */
const RATE_UNIT = 5;
const rateToInt = (r: string) => Math.round(Number(shiftDecimal(r, RATE_UNIT)));
const intToRate = (n: number) => shiftDecimal(String(n), -RATE_UNIT);

/**
 * 「＋ 動かす項目を追加」の一覧。fixed は対策に最初から出す項目（事務所の既定値。plans/leverChoice.ts）で、一覧に出さない。
 * 最初から出さない対策の固定の項目（事務所が外した物）は、見出し「対策」で一覧に出す
 */
export function ItemMenu({ catalog, shown, fixed, onPick, onClose }: { catalog: Catalog; shown: ReadonlySet<string>; fixed: ReadonlySet<string>; onPick: (key: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const m = new Map<string, MovableItem[]>();
    for (const it of catalog.items) {
      if (fixed.has(it.key)) continue;
      if (q !== "" && !it.label.includes(q) && !it.group.includes(q)) continue;
      const g = m.get(it.group) ?? [];
      g.push(it);
      m.set(it.group, g);
    }
    return [...m.entries()];
  }, [catalog, fixed, q]);
  return (
    <div class="item-menu" role="group" aria-label="動かす項目を選ぶ" data-item-menu>
      <div class="item-menu-h">
        <b>動かす項目を選ぶ</b>
        <button type="button" class="link-btn" onClick={onClose}>
          閉じる
        </button>
      </div>
      <input type="search" class="item-q" placeholder="項目の名前で探す（例: 金利・年収）" value={q} onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)} aria-label="項目の名前で探す" />
      <div class="item-menu-list">
        {groups.length === 0 ? <p class="in-note">該当する項目がありません</p> : null}
        {groups.map(([g, items]) => (
          <section key={g}>
            <h4>{g === "よく使う" ? "よく使う項目" : g === "対策" || g === "資産運用" || g === "貯まり方" ? g : `入力: ${g}`}</h4>
            {items.map((it) => (
              <button
                type="button"
                key={it.key}
                disabled={shown.has(it.key)}
                onClick={(e) => {
                  // 足した項目を見える所へ動かして光らせ、最初の欄に移る
                  revealAdded(e.currentTarget);
                  onPick(it.key);
                }}
                data-pick={it.key}
              >
                {it.label}
                {shown.has(it.key) ? <small>（出しています）</small> : null}
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

export interface ItemRowProps {
  item: MovableItem;
  value: ItemValue;
  /** 現状の値 */
  base: ItemValue;
  /** 現状の世帯（数値の欄の読み書きに使う） */
  wh: WorkingHousehold;
  /** 動かした（先出し） */
  onSlide: (key: string, v: ItemValue) => void;
  /** 指を離した・欄を確定した（正の計算） */
  onRelease: () => void;
  /** 外す（対策に最初から出す項目は外せないので null） */
  onRemove: ((key: string) => void) | null;
  /** 基準の値の札の見出し（例: 「基準（A）」）。省略は「現状」 */
  baseLabel?: string;
}

function RangeRow({ item, value, base, onSlide, onRelease, baseLabel = "現状" }: ItemRowProps & { item: MovableItem & { control: { kind: "range" } } }) {
  const c = item.control;
  const v = typeof value === "number" ? value : c.min;
  const b = typeof base === "number" ? base : c.min;
  // 直接入れた値が範囲の外でも、スライダーの範囲を広げて合わせる（刻みはそのまま。端は刻みの倍数）
  const min = Math.min(c.min, Math.floor(v / c.step) * c.step);
  const max = Math.max(c.max, Math.ceil(v / c.step) * c.step);
  return (
    <>
      <input
        type="range"
        min={min}
        max={max}
        step={c.step}
        value={v}
        data-item={item.key}
        aria-label={item.label}
        aria-valuetext={item.text(v)}
        onInput={(e) => onSlide(item.key, Number((e.currentTarget as HTMLInputElement).value))}
        onChange={onRelease}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
      />
      <div class="range-scale">
        <span>{c.tick(min)}</span>
        <span class="base-mark">
          {baseLabel} {item.text(b)}
        </span>
        <span>{c.tick(max)}</span>
      </div>
    </>
  );
}

/** 金額の欄のスライダー（月額は5,000円、年額・一時の額は1万円の刻み。0272）。数値の欄は入力の欄と同じ部品を下に置く */
function FieldAmountSlider({ item, value, onSlide, onRelease, slider }: ItemRowProps & { slider: { min: number; max: number; step: number; per: "月" | "年" | "" } }) {
  const v = typeof value === "number" ? value : 0;
  const min = Math.min(slider.min, Math.floor(v / slider.step) * slider.step);
  const max = Math.max(slider.max, Math.ceil(v / slider.step) * slider.step);
  const tick = (n: number) => `${slider.per}${(n / AMOUNT_STEP).toLocaleString("en-US")}万`;
  return (
    <>
      <input
        type="range"
        min={min}
        max={max}
        step={slider.step}
        value={v}
        data-item={item.key}
        aria-label={item.label}
        aria-valuetext={item.text(v)}
        onInput={(e) => onSlide(item.key, Number((e.currentTarget as HTMLInputElement).value))}
        onChange={onRelease}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
      />
      <div class="range-scale">
        <span>{tick(min)}</span>
        <span>{tick(max)}</span>
      </div>
    </>
  );
}

function RateRow({ item, value, base, onSlide, onRelease, baseLabel = "現状" }: ItemRowProps & { item: MovableItem & { control: { kind: "rate" } } }) {
  const c = item.control;
  const step = rateToInt(c.step);
  const v0 = typeof value === "string" ? rateToInt(value) : rateToInt(c.min);
  // 数値の欄で入れた値が範囲の外でも、スライダーの範囲を広げて合わせる（端は刻みの倍数）
  const min = Math.min(rateToInt(c.min), Math.floor(v0 / step) * step);
  const max = Math.max(rateToInt(c.max), Math.ceil(v0 / step) * step);
  const v = v0;
  const b = typeof base === "string" ? base : c.min;
  return (
    <>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={v}
        data-item={item.key}
        aria-label={item.label}
        aria-valuetext={item.text(intToRate(v))}
        onInput={(e) => onSlide(item.key, intToRate(Number((e.currentTarget as HTMLInputElement).value)))}
        onChange={onRelease}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
      />
      <div class="range-scale">
        <span>{pctText(intToRate(min))}</span>
        <span class="base-mark">
          {baseLabel} {pctText(b)}
        </span>
        <span>{pctText(intToRate(max))}</span>
      </div>
    </>
  );
}

function MixRow({ item, value, onSlide, onRelease }: ItemRowProps & { item: MovableItem & { control: { kind: "mix" } } }) {
  const mix = Array.isArray(value) ? (value as MixPart[]) : null;
  const sh = bucketShares(mix ?? undefined, item.control.accountKind);
  const room = 100 - sh.other;
  const set = (eq: number, bond: number) => onSlide(item.key, mixFromBuckets(mix ?? undefined, eq, bond));
  const row = (key: "equity" | "bond") => {
    const label = BUCKETS.find((x) => x.key === key)?.label ?? key;
    const cur = sh[key];
    const max = key === "equity" ? room : room - sh.equity;
    return (
      <label class="mix-row" key={key}>
        <span class="mix-l">{label}</span>
        <input
          type="range"
          min={0}
          max={Math.max(0, max)}
          // 5% ずつ（0272。前は10%）
          step={5}
          value={cur}
          data-item={`${item.key}:${key}`}
          aria-valuetext={`${label}${cur}%`}
          onInput={(e) => {
            const n = Number((e.currentTarget as HTMLInputElement).value);
            if (key === "equity") set(n, Math.min(sh.bond, room - n));
            else set(sh.equity, n);
          }}
          onChange={onRelease}
          onPointerUp={onRelease}
          onKeyUp={onRelease}
        />
        <span class="mix-v">{cur}%</span>
      </label>
    );
  };
  return (
    <div class="mix">
      {row("equity")}
      {row("bond")}
      <div class="mix-row ro">
        <span class="mix-l">預金</span>
        <span class="mix-rest">{sh.cash}%（残り）</span>
        {sh.other > 0 ? <span class="mix-rest">その他 {sh.other}%（今の配分のまま）</span> : null}
      </div>
    </div>
  );
}

function ShiftRow({ item, value, base, onSlide, onRelease, baseLabel = "現状" }: ItemRowProps & { item: MovableItem & { control: { kind: "shift" } } }) {
  const s = (value as RateShift | null) ?? { add: "0", from: `${item.control.years[2] ?? 2030}-01` };
  const add = Math.round(Number(shiftDecimal(s.add, 4)));

  return (
    <div class="shift">
      <input
        type="range"
        min={0}
        max={300}
        step={25}
        value={add}
        data-item={item.key}
        aria-label="上乗せの幅"
        aria-valuetext={item.text(s)}
        onInput={(e) => onSlide(item.key, { ...s, add: shiftDecimal(String(Number((e.currentTarget as HTMLInputElement).value)), -4) })}
        onChange={onRelease}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
      />
      <div class="range-scale">
        <span>0%</span>
        <span class="base-mark">
          {baseLabel}: {item.text(base)}
        </span>
        <span>+3%</span>
      </div>
      <label class="shift-from">
        上がり始める年
        <select value={s.from.slice(0, 4)} onChange={(e) => {
            onSlide(item.key, { ...s, from: `${(e.currentTarget as HTMLSelectElement).value}-01` });
            onRelease();
          }}>
          {item.control.years.map((y) => (
            <option key={y} value={String(y)}>
              {y}年
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/**
 * 変動金利の見込み（住宅ローン1本。入力の「金利の見込み（変動金利）」の欄と同じ型を選ぶ。0203）。型にない見込み（AI の候補で入った5年ごとの上乗せ・
 * 金利の段階で入れた見込み）は、その値を選べる行として残す（選び直すと型の値になる）
 */
function OutlookRow({ item, value, base, onSlide, onRelease, baseLabel = "現状" }: ItemRowProps & { item: MovableItem & { control: { kind: "outlook" } } }) {
  const c = item.control;
  const hit = c.presets.find((p) => item.same(value, { adds: p.adds }));
  const other = hit === undefined ? "other" : null;
  return (
    <div class="shift">
      <label class="shift-from">
        金利の上がり方
        <select
          value={hit?.value ?? "other"}
          data-item={item.key}
          onChange={(e) => {
            const p = c.presets.find((x) => x.value === (e.currentTarget as HTMLSelectElement).value);
            if (p === undefined) return;
            onSlide(item.key, { adds: [...p.adds] });
            onRelease();
          }}>
          {c.presets.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
          {other !== null ? <option value="other">{item.text(value)}</option> : null}
        </select>
      </label>
      <div class="range-scale">
        <span class="base-mark">
          {baseLabel}: {item.text(base)}
        </span>
      </div>
    </div>
  );
}

/**
 * 決まった選択肢から1つ選ぶ（子の進路の型。入力の欄から外した進路の型の定義と同じ型。0211）。今の値が選択肢に当たらないとき（入力で段階ごとに選んだ進路）は、
 * その値を選べる行として残す（選び直すと型の値になる）
 */
function ChoiceRow({ item, value, base, onSlide, onRelease, baseLabel = "現状" }: ItemRowProps & { item: MovableItem & { control: { kind: "choice" } } }) {
  const c = item.control;
  const hit = c.options.find((o) => o.value === value);
  return (
    <div class="shift">
      <label class="shift-from">
        {item.short}
        <select
          value={hit?.value ?? "other"}
          data-item={item.key}
          onChange={(e) => {
            const o = c.options.find((x) => x.value === (e.currentTarget as HTMLSelectElement).value);
            if (o === undefined) return;
            onSlide(item.key, o.value);
            onRelease();
          }}>
          {c.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          {hit === undefined ? <option value="other">{item.text(value)}</option> : null}
        </select>
      </label>
      <div class="range-scale">
        <span class="base-mark">
          {baseLabel}: {item.text(base)}
        </span>
      </div>
    </div>
  );
}

/** 年齢のスライダー（1歳ずつ。資産運用の積立をやめる年齢・取り崩しを始める年齢。0026） */
function AgeRow({ item, value, base, onSlide, onRelease, baseLabel = "現状" }: ItemRowProps & { item: MovableItem & { control: { kind: "age" } } }) {
  const c = item.control;
  const v = typeof value === "number" ? value : c.min;
  const b = typeof base === "number" ? base : c.min;
  // 上の端は今の値が外にあれば広げ、下の端は広げない（過ぎた年齢を選べないように）
  const { min, max } = ageSliderBounds(c, v);
  return (
    <>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={v}
        // 動かせる幅が無い（もう年金を受け取り始めている人の受け取り開始）ときは押せない形にする
        disabled={min >= max}
        data-item={item.key}
        aria-label={item.label}
        aria-valuetext={item.text(v)}
        onInput={(e) => onSlide(item.key, Number((e.currentTarget as HTMLInputElement).value))}
        onChange={onRelease}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
      />
      <div class="range-scale">
        <span>{c.tick(min)}歳</span>
        <span class="base-mark">
          {baseLabel} {item.text(b)}
        </span>
        <span>{c.tick(max)}歳</span>
      </div>
    </>
  );
}

/** 働き方と年収（配偶者の働き方と年収。0084）: 働き方を選び、年収を5万円の刻みのスライダーで動かす（0272。数値の欄は上の行。1,000円単位で入れられる） */
function WorkRow({ item, value, onSlide, onRelease }: ItemRowProps & { item: MovableItem & { control: { kind: "work" } } }) {
  const c = item.control;
  const v = (value as WorkValue | null) ?? { type: "unemployed", annual: 0 };
  const paid = v.type !== "unemployed" && v.type !== "leave";
  const max = Math.max(c.max, Math.ceil(v.annual / c.step) * c.step);
  return (
    <div class="work-lever">
      <label class="shift-from">
        働き方
        <select
          value={v.type}
          data-item={`${item.key}:type`}
          onChange={(e) => {
            const type = (e.currentTarget as HTMLSelectElement).value;
            // 種類を選び直したら、年収は働いていなかった・0円のときだけ、その種類の目安にする（入れていた年収は残す）
            const annual = type === "unemployed" ? 0 : v.annual > 0 ? v.annual : c.estimate(type);
            onSlide(item.key, { type, annual });
            onRelease();
          }}
        >
          {c.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {paid ? (
        <>
          <input
            type="range"
            min={0}
            max={max}
            step={c.step}
            value={v.annual}
            data-item={item.key}
            aria-label={`${item.label}（年収）`}
            aria-valuetext={item.text(v)}
            onInput={(e) => onSlide(item.key, { ...v, annual: Number((e.currentTarget as HTMLInputElement).value) })}
            onChange={onRelease}
            onPointerUp={onRelease}
            onKeyUp={onRelease}
          />
          <div class="range-scale">
            <span>0</span>
            <span>{(max / AMOUNT_STEP).toLocaleString("en-US")}万</span>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** 足した項目の1行（スライダーか数値の欄） */
export function ItemRow(props: ItemRowProps) {
  const { item, value, base, wh, onSlide, onRelease, onRemove, baseLabel = "現状" } = props;
  const changed = !item.same(value, base);
  const c = item.control;
  let control;
  if (c.kind === "range") control = <RangeRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "rate") control = <RateRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "mix") control = <MixRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "shift") control = <ShiftRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "outlook") control = <OutlookRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "choice") control = <ChoiceRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "age") control = <AgeRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "work") control = <WorkRow {...props} item={item as MovableItem & { control: typeof c }} />;
  else if (c.kind === "field") {
    // 入力の欄と同じ部品で、案の値を見せる（書いた値は案にだけ入る）
    const view = changed ? item.apply(wh, value) : wh;
    control = (
      <>
        {c.slider !== undefined ? <FieldAmountSlider {...props} slider={c.slider} /> : null}
        <Field f={c.field} wh={view} onEdit={(w) => {
            onSlide(item.key, c.field.get(w).value as ItemValue);
            onRelease();
          }} />
      </>
    );
  } else control = null;
  const note = item.note?.(value) ?? null;
  return (
    <div class={`lever added${changed ? " changed" : ""}`} data-added={item.key} data-reveal-item>
      <div class={`lever-head${item.where !== undefined ? " two-line" : ""}`}>
        {item.where !== undefined ? (
          // 入力の欄から足した項目: 上の段に物の名前（小さく薄く・1行で収まらなければ … と title）、下の段に欄の名前。読み上げは「物の名前: 欄の名前」のつないだ名前のまま
          <span class="lever-label">
            <span class="ll-where" title={item.where}>
              {item.where}
              <span class="vh">: </span>
            </span>
            <span class="ll-name">{item.short}</span>
          </span>
        ) : (
          <span class="lever-label">{item.label}</span>
        )}
        {onRemove !== null ? (
          <button type="button" class="link-btn" onClick={() => onRemove(item.key)} title="この項目を対策から外す（動かした値は現状に戻す）">
            外す
          </button>
        ) : null}
      </div>
      {c.kind === "range" ? (
        <div class="lever-val added-val amt-row">
          <span>{item.text(value)}</span>
          <AmountInput
            value={typeof value === "number" ? value : c.min}
            per={c.per ?? ""}
            label={item.label}
            onCommit={(n) => {
              onSlide(item.key, n);
              onRelease();
            }}
          />
        </div>
      ) : c.kind === "work" && value !== null && typeof value === "object" && "annual" in value && value.type !== "unemployed" && value.type !== "leave" ? (
        <div class="lever-val added-val amt-row">
          <span>{item.text(value)}</span>
          <AmountInput
            value={value.annual}
            per="年"
            label={item.label}
            onCommit={(n) => {
              onSlide(item.key, { ...(value as WorkValue), annual: n });
              onRelease();
            }}
          />
        </div>
      ) : c.kind === "rate" && typeof value === "string" ? (
        <div class="lever-val added-val amt-row">
          <span>{item.text(value)}</span>
          <RateInput
            value={value}
            label={item.label}
            {...(c.limit !== undefined ? { limit: c.limit } : {})}
            onCommit={(r) => {
              onSlide(item.key, r);
              onRelease();
            }}
          />
        </div>
      ) : c.kind !== "field" ? (
        <div class="lever-val added-val">{item.text(value)}</div>
      ) : null}
      {control}
      <div class="lever-note">
        {note !== null ? <span>{note}</span> : <span />}
        <span class="base-tag">
          {baseLabel}: {item.text(base)}
        </span>
      </div>
    </div>
  );
}
