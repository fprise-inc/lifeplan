// 0007: エンジン側の制度データの読み取り。部品は ctx.param を通してだけ使う（0006）
import { EngineError } from "../errors.ts";
import type { RoundingMode } from "../money/integer.ts";
import { rate, type Rate } from "../money/rate.ts";
import type { RoundingRule } from "../money/rounding.ts";
import { yen, type Yen } from "../money/yen.ts";
import type { Birth } from "../time/ageSwitch.ts";
import { normalizeBasis, type Basis } from "../time/basis.ts";
import { numTable, type NumTable } from "../engine/numTable.ts";
import { dateKey, daysInMonth, formatDate, parseDate, previousDay, type CivilDate } from "../time/civil.ts";
import { parseYm, type MonthIndex } from "../time/month.ts";
import { deepFreeze } from "../engine/freeze.ts";
import { isReadableFormat } from "./format.ts";
import { comparePackVersion } from "./versions.ts";
import { ENGINE_NO_FILL, enginePreset, type EngineNoFill } from "../sdk/estimates.ts";

/** このエンジンが理解する「無視できない」形式の機能（0007 の3）。まだ無い */
export const KNOWN_FEATURES: readonly string[] = [];

export type Json = null | boolean | number | string | readonly Json[] | { readonly [k: string]: Json };

export interface PackHeader {
  readonly packId: string;
  readonly formatVersion: string;
  readonly version: string;
  readonly features: readonly string[];
  readonly title: string;
  readonly fictional?: boolean;
  /** 架空のパックが、どの製品のパックの代わりか（テスト用。値ID の test. を外した ID で引ける。PR の提案） */
  readonly fictionalOf?: string;
  readonly requires: Readonly<Record<string, string>>;
}

export interface Condition {
  readonly key: string;
  readonly from?: string | number | null;
  readonly to?: string | number | null;
  readonly equals?: string;
}

export interface Entry {
  readonly rev: number;
  readonly appliesFrom: string;
  readonly appliesTo: string | null;
  /** 施行日。分からない行は null、「遅くともこの日には施行済み」だけが分かる行は {notAfter}（0007 の追記） */
  readonly enforcedOn: string | { readonly notAfter: string } | null;
  readonly status: "proposed" | "enacted";
  readonly scenarioId?: string;
  readonly jurisdiction: Json;
  readonly conditions: readonly Condition[];
  readonly value: Json;
  readonly sources: readonly Json[];
  readonly recordedIn: string;
  readonly supersededIn: string | null;
}

export interface ValueDef {
  readonly id: string;
  readonly title: string;
  readonly unit: string;
  readonly kind: string;
  readonly basis: Basis;
  readonly ageSwitch: string | null;
  readonly rounding: string | null;
  readonly linkage: string;
  readonly entries: readonly Entry[];
}

export interface PackJson {
  readonly format: "financia.regulationPack";
  readonly pack: PackHeader;
  readonly values: readonly ValueDef[];
  readonly digest: string;
}

export interface PackInfo {
  readonly packId: string;
  readonly formatVersion: string;
  readonly version: string;
  readonly asOf: string;
  readonly digest: string;
  readonly fictional: boolean;
  readonly fictionalOf?: string;
}

/** 管轄（0007 の6）。national 以外は {level, code} */
export type Jurisdiction = "national" | { readonly level: string; readonly code: string };

/** 選んだ1行と、その実際の適用終了日（null は終わりなし） */
export interface Selected {
  readonly def: ValueDef;
  readonly entry: Entry;
  /** 値の1行（<制度の値ID>@<rev>。0009 の追記）。引くたびに作らないよう選んだときに作る */
  readonly ref: string;
  readonly packVersion: string;
  readonly effectiveTo: string | null;
  /**
   * 延長の仮定（0007 の4・追記）: 適用終了の後の値がまだ分からないので、最後の行が続くとみなして選んだ。
   * 値を引いた日の年（見出しの notices に出す）
   */
  readonly extendedYear?: number;
  /**
   * さかのぼりの仮定（0099）: 引く日が、同じ条件・管轄の最初の行より前（制度データが持っている時期より前）なので、最初の行の値を使った。
   * 値を引いた日の年（見出しの notices に N_PARAM_BACKFILLED で出す）
   */
  readonly backfilledYear?: number;
  /** プランの dataSet の版ではこの値IDの行を1つも知らなかったので、最新の版の行を使った（PR の提案） */
  readonly recordedLater?: true;
}

/** 区間で選ぶ行（sel）、または延長の仮定で続くとみなす行・さかのぼりの仮定で前にもあるとみなす行（ext と back。引く年ごとに byYear） */
interface RegionHit {
  readonly def: ValueDef;
  readonly sel: Selected | null;
  readonly ext: Visible | null;
  /** ext が、さかのぼりの仮定（最初の行より前）で使う行か（0099） */
  readonly back: boolean;
  readonly byYear: Map<number, Selected>;
}

interface Visible {
  readonly entry: Entry;
  /** 管轄の比べ方の鍵（jurisdictionKey）。引くたびに作らないよう前もって作る */
  readonly jurisdiction: string;
  readonly fromKey: number;
  readonly toKey: number | null;
  readonly effectiveTo: string | null;
}

export interface MatchContext {
  /** basis が birthDate、または条件 birthDate を使う値のための構成員の生年月 */
  readonly birth?: Birth;
  /** 全国以外の管轄の値を選ぶとき（協会けんぽの支部など）。省略は全国の値 */
  readonly jurisdiction?: Jurisdiction;
  /** 条件 sex を使う値のための構成員の性別 */
  readonly sex?: "female" | "male";
  /**
   * 延長の仮定・さかのぼりの仮定を使わない（値が無ければ E_PARAM_NO_VALUE）。改定率のように前提で延ばす値の有無や、
   * 制度が始まる前か（最初の行より前）を確かめるため
   */
  readonly noExtension?: boolean;
}

const jurisdictionKey = (j: Json | Jurisdiction | undefined): string =>
  j === undefined || j === "national" ? "national" : JSON.stringify([(j as { level: string }).level, (j as { code: string }).code]);

export class RegulationStore {
  private readonly defs = new Map<string, { def: ValueDef; pack: PackHeader; asOf: string }>();
  private readonly visible = new Map<string, readonly Visible[]>();
  private readonly infos: PackInfo[] = [];
  private readonly later = new Set<string>();
  /** 引いた結果（同じ値ID・引く日・条件なら同じ行。部品が同じ値を何度も引くので使い回す） */
  private readonly selected = new Map<string, NumTable<Selected | null>>();
  private readonly hints = new Map<string, { readonly keys: readonly number[]; readonly extendFrom: number | null }>();
  /** 引いた結果の、行が変わりうる日（boundaryHints の keys）で区切った区間ごとの使い回し（memo → 区間の番号。0005 の追記（2026-10-10）） */
  private readonly regions = new Map<string, NumTable<RegionHit>>();

  /** 0111: 事務所の推定の値（値ID → 条件の値〔条件の無い値は ""〕→ 値）。マスタデータ（master.*）の値だけ */
  private readonly overrides = new Map<string, Map<string, Json>>();
  /** 0111 の2回目: エンジンが引く目安（sdk/estimates.ts の一覧）の事務所の値（値ID → 値） */
  private readonly presets = new Map<string, number | string>();
  /** 0111 の2回目: 推定で埋めない、エンジンが引く統計の目安 */
  private readonly noFill: ReadonlySet<EngineNoFill>;
  /**
   * 0291: 仮の制度の値（値ID → 効き始める日の鍵と、その日から先に選ぶ行）。無ければ null（値を引く道はこれまでと同じ）。
   * 計算の呼び出しの選択肢（RunOptions.hypotheticalRegulation）からだけ入り、計算の要求・世帯ファイルには持たない
   */
  private readonly hypotheticals: Map<string, Hypothetical> | null;

  constructor(
    packs: readonly PackJson[],
    dataSet: Readonly<Record<string, string>> = {},
    estimateValues: Readonly<Record<string, Json>> = {},
    estimateNoFill: readonly string[] = [],
    hypotheticalRegulation: Readonly<Record<string, unknown>> = {},
  ) {
    for (const p of packs) {
      const h = p.pack;
      if (!isReadableFormat(h.formatVersion)) throw new EngineError("E_PACK_FORMAT_VERSION", [h.packId]);
      // 知らない機能を使うパックは使わずに保留する（ここではエラーにして止める）
      for (const f of h.features) if (!KNOWN_FEATURES.includes(f)) throw new EngineError("E_PACK_FEATURE", [h.packId, f]);
      if (this.infos.some((i) => i.packId === h.packId)) throw new EngineError("E_PACK_DUPLICATE", [h.packId]);
      const asOf = dataSet[h.packId] ?? h.version;
      if (comparePackVersion(asOf, h.version) > 0) throw new EngineError("E_PACK_FORMAT_VERSION", [h.packId, asOf]);
      this.infos.push({
        packId: h.packId,
        formatVersion: h.formatVersion,
        version: h.version,
        asOf,
        digest: p.digest,
        fictional: h.fictional === true,
        ...(h.fictionalOf !== undefined ? { fictionalOf: h.fictionalOf } : {}),
      });
      for (const raw of p.values) {
        // 架空のパックの test.<値ID> は、代わりをする製品のパックの <値ID> として引く
        const def = h.fictional === true && h.fictionalOf !== undefined ? { ...raw, id: raw.id.replace(/^test\./, "") } : raw;
        if (this.defs.has(def.id)) throw new EngineError("E_PACK_DUPLICATE", [def.id]);
        this.defs.set(def.id, { def, pack: h, asOf });
      }
    }
    for (const id of Object.keys(dataSet)) {
      if (!this.infos.some((i) => i.packId === id)) throw new EngineError("E_PACK_UNKNOWN", [id]);
    }
    for (const [key, value] of Object.entries(estimateValues)) this.addOverride(key, value);
    for (const k of estimateNoFill) if (!(ENGINE_NO_FILL as readonly string[]).includes(k)) throw new EngineError("E_ARGUMENT", ["estimateNoFill", k]);
    this.noFill = new Set(estimateNoFill as readonly EngineNoFill[]);
    const hypothetical = Object.entries(hypotheticalRegulation);
    if (hypothetical.length > HYPOTHETICAL_MAX) throw new EngineError("E_ARGUMENT", [HYPOTHETICAL, "", "tooMany"]);
    this.hypotheticals = hypothetical.length === 0 ? null : new Map(hypothetical.map(([id, raw]) => [id, this.hypotheticalOf(id, raw)]));
  }

  /**
   * 0291: 仮の制度の値を1つ読む。置き換えられるのは、制度データ（regulation.* のパック）の定数・段階表で、条件ごとの行・全国以外の管轄の行・
   * 前提で延ばす値（連動の種類が none でない値）でないものだけ。値は公式の行のどれかと同じ形。効き始める日は、その値を引く日の決まり（basis）に
   * そろえる（所得の年は1月1日、年度は年度の始まりの月の1日、月は月の1日）。どれかに外れたら E_ARGUMENT（ids は欄の名前・値ID・理由）
   */
  private hypotheticalOf(id: string, raw: unknown): Hypothetical {
    const bad = (why: string) => new EngineError("E_ARGUMENT", [HYPOTHETICAL, id, why]);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw bad("shape");
    const { from, value: given, ...rest } = raw as { from?: unknown; value?: unknown };
    if (typeof from !== "string" || given === undefined || Object.keys(rest).length > 0) throw bad("shape");
    const d = this.defs.get(id);
    if (d === undefined) throw bad("unknown");
    if (!isRegulation(d.pack)) throw bad("notRegulation");
    if (d.def.kind !== "constant" && d.def.kind !== "bracketTable") throw bad("kind");
    if (d.def.linkage !== "none") throw bad("linkage");
    const rows = this.visibleOf(id);
    if (rows.some((v) => v.entry.conditions.length > 0)) throw bad("conditions");
    if (rows.some((v) => v.jurisdiction !== "national")) throw bad("jurisdiction");
    let date: CivilDate;
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new EngineError("E_ARGUMENT");
      date = parseDate(from);
    } catch {
      throw bad("from");
    }
    const basis = normalizeBasis(d.def.basis);
    const startMonth = basis.type === "incomeYear" ? 1 : basis.type === "priorYearIncome" ? basis.switchMonth : basis.type === "fiscalYear" ? basis.startMonth : null;
    if (date.year < 1900 || date.year > 2200 || date.day !== 1 || (startMonth !== null && date.month !== startMonth)) throw bad("from");
    // 値は写して凍結する（呼び出した側の物を凍結しない）
    const value = JSON.parse(JSON.stringify(given)) as Json;
    if (!rows.some((v) => hypotheticalShape(d.def.unit, v.entry.value, value))) throw bad("value");
    const entry: Entry = deepFreeze({
      rev: 0,
      appliesFrom: from,
      appliesTo: null,
      enforcedOn: null,
      status: "proposed" as const,
      scenarioId: HYPOTHETICAL,
      jurisdiction: "national",
      conditions: [],
      value,
      sources: [HYPOTHETICAL_SOURCE],
      recordedIn: d.pack.version,
      supersededIn: null,
    });
    return { fromKey: dateKey(date), from, sel: Object.freeze({ def: d.def, entry, ref: `${id}@0`, packVersion: d.pack.version, effectiveTo: null }) };
  }

  /** 0291: 仮の制度の値で計算したときの見出しの知らせ（値ID と効き始める日。値ID の順） */
  hypotheticalNotices(): readonly { readonly code: string; readonly ids: readonly string[] }[] {
    if (this.hypotheticals === null) return [];
    return [...this.hypotheticals.entries()].map(([id, h]) => ({ code: "N_REGULATION_HYPOTHETICAL", ids: [id, h.from] }));
  }

  /** 0111 の2回目: エンジンが引く目安の値（事務所の推定の値があればその値。知らない値ID は E_PARAM_UNKNOWN） */
  estimate(id: string): number | string {
    const o = this.presets.get(id);
    if (o !== undefined) return o;
    const d = enginePreset(id);
    if (d === undefined) throw new EngineError("E_PARAM_UNKNOWN", [id]);
    return d.value;
  }

  /** 0111 の2回目: エンジンが引く統計の目安で、世帯の空欄を埋めるか（事務所の既定値で「推定で埋めない」にした物は false） */
  fillsByEstimate(kind: EngineNoFill): boolean {
    return !this.noFill.has(kind);
  }

  /**
   * 0111: 事務所の推定の値を1つ足す。鍵は値ID か「<値ID>.<条件の値>」（条件ごとの行がある値。例 lifeTable.lifeExpectancy.male）。
   * マスタデータ（master.* のパック）の値だけ（制度データの値・知らない値ID・公式の値と形の違う値は E_ARGUMENT）
   */
  private addOverride(key: string, value: Json): void {
    const bad = () => new EngineError("E_ARGUMENT", ["estimateValues", key]);
    // エンジンが引く目安（マスタデータでない値ID のうち、置き換えてよい物の一覧。sdk/estimates.ts）
    const preset = enginePreset(key);
    if (preset !== undefined) {
      if (!sameShape(preset.value as Json, value)) throw bad();
      this.presets.set(key, value as number | string);
      return;
    }
    let id = key;
    let equals = "";
    if (!this.defs.has(id)) {
      const dot = key.lastIndexOf(".");
      if (dot <= 0) throw bad();
      id = key.slice(0, dot);
      equals = key.slice(dot + 1);
    }
    const d = this.defs.get(id);
    if (d === undefined || notMaster(d.pack)) throw bad();
    const latest = visibleEntries(d.def, d.pack.version)
      .filter((v) => (equals === "" ? v.entry.conditions.length === 0 : v.entry.conditions.some((c) => c.equals === equals)))
      .at(-1);
    if (latest === undefined || !sameShape(latest.entry.value, value)) throw bad();
    let m = this.overrides.get(id);
    if (m === undefined) {
      m = new Map();
      this.overrides.set(id, m);
    }
    m.set(equals, value);
  }

  /**
   * その値の、パックの版 asOf の時点で知っていた行（初めて使うときに作る。計算ごとに全部の値の行を作らないため）。
   * dataSet の版のときにはまだ無かった値ID（後の版で足した値）は、最新の版の行を使い、見出しで知らせる
   */
  private visibleOf(id: string): readonly Visible[] {
    const hit = this.visible.get(id);
    if (hit !== undefined) return hit;
    const d = this.defs.get(id);
    if (d === undefined) return [];
    // 部品は ctx.param の結果から値の行（entry・def）に触れられるので、書き換えられないように凍結する（カスタム部品が他の部品の値を変えないため）
    deepFreeze(d.def);
    let vis = visibleEntries(d.def, d.asOf);
    if (vis.length === 0 && d.asOf !== d.pack.version) {
      vis = visibleEntries(d.def, d.pack.version);
      if (vis.length > 0) this.later.add(id);
    }
    // 0111: 事務所の推定の値は、その値（条件ごとの行なら同じ条件の行）のどの時期の行の値も置き換える（出どころは事務所）
    const o = this.overrides.get(id);
    if (o !== undefined) vis = vis.map((v) => overridden(v, o));
    this.visible.set(id, vis);
    return vis;
  }

  packs(): readonly PackInfo[] {
    return this.infos;
  }

  definition(id: string): ValueDef {
    const d = this.defs.get(id);
    if (d === undefined) throw new EngineError("E_PARAM_UNKNOWN", [id]);
    return d.def;
  }

  packVersionOf(id: string): string {
    const d = this.defs.get(id);
    if (d === undefined) throw new EngineError("E_PARAM_UNKNOWN", [id]);
    return d.pack.version;
  }

  /** 値の ID が制度データにあるか */
  knows(id: string): boolean {
    return this.defs.has(id);
  }

  /**
   * 区間ごとの計算（ctx.segments）のための、値の行が変わりうる日の鍵（行の適用開始と、適用終了の翌日。条件・管轄を問わず全部）と、
   * 延長の仮定が始まりうる日の鍵（同じ条件・管轄の組の最後の行がどれも終わる組のうち、最も早く終わる組の終わりの翌日。無ければ null）
   */
  boundaryHints(id: string): { readonly keys: readonly number[]; readonly extendFrom: number | null } {
    const hit = this.hints.get(id);
    if (hit !== undefined) return hit;
    const keys = new Set<number>();
    const lastOf = new Map<string, number | null>();
    for (const v of this.visibleOf(id)) {
      keys.add(v.fromKey);
      if (v.toKey !== null) keys.add(v.toKey + 1);
      const g = `${JSON.stringify(v.entry.conditions)}|${v.jurisdiction}`;
      const cur = lastOf.get(g);
      if (cur === null) continue;
      lastOf.set(g, v.toKey === null ? null : cur === undefined || v.toKey > cur ? v.toKey : cur);
    }
    // 0291: 仮の制度の値が効き始める日でも行が変わる
    const hypothetical = this.hypotheticals?.get(id);
    if (hypothetical !== undefined) keys.add(hypothetical.fromKey);
    let extendFrom: number | null = null;
    for (const last of lastOf.values()) if (last !== null && (extendFrom === null || last + 1 < extendFrom)) extendFrom = last + 1;
    const out = { keys: [...keys].sort((a, b) => a - b), extendFrom };
    this.hints.set(id, out);
    return out;
  }

  /** 引く日（basis から決めたもの）の行を1つだけ選ぶ。値が無ければ E_PARAM_NO_VALUE（ID は値 ID と引く日。画面がどの時期の値が無いかを出すため） */
  select(id: string, date: CivilDate, mc: MatchContext = {}): Selected {
    const s = this.trySelect(id, date, mc);
    if (s === null) throw new EngineError("E_PARAM_NO_VALUE", [id, formatDate(date)]);
    return s;
  }

  /** select と同じ。値が無いときはエラーにせず null を返す（有無だけを見るときに、エラーを作る手間を省くため） */
  trySelect(id: string, date: CivilDate, mc: MatchContext = {}): Selected | null {
    const key = dateKey(date);
    const j = mc.jurisdiction;
    const want = j === undefined || j === "national" ? "national" : jurisdictionKey(j);
    // 0291: 仮の制度の値が効き始める日から先は、その値の行（公式の行は見ない）。前の日は、下の公式の行の選び方のまま
    if (this.hypotheticals !== null && want === "national") {
      const h = this.hypotheticals.get(id);
      if (h !== undefined && key >= h.fromKey) return h.sel;
    }
    // 鍵: 値ID と条件（管轄・生年月・性別・延長の有無）→ 引く日
    const memo =
      want === "national" && mc.birth === undefined && mc.sex === undefined && mc.noExtension !== true
        ? id
        : `${id}|${want}|${mc.birth === undefined ? "" : `${mc.birth.birthYearMonth}${mc.birth.bornOnFirst ? "+" : ""}`}|${mc.sex ?? ""}|${mc.noExtension === true ? "x" : ""}`;
    let byDate = this.selected.get(memo);
    if (byDate === undefined) {
      byDate = numTable<Selected | null>();
      this.selected.set(memo, byDate);
    }
    const hit = byDate[key];
    if (hit !== undefined) return hit;
    // 行が変わりうる日（どの条件・管轄の行の適用開始と適用終了の翌日。boundaryHints）の間（区間）では、引く日の範囲に入る行の組が同じなので、
    // 選ばれる行も同じ（延長の仮定は年だけが違う）。区間ごとに1回だけ行を探す（日ごとに探したときと同じ結果・同じ誤り）
    const keys = this.boundaryHints(id).keys;
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((keys[mid] as number) <= key) lo = mid + 1;
      else hi = mid;
    }
    let byRegion = this.regions.get(memo);
    if (byRegion === undefined) {
      byRegion = numTable<RegionHit>();
      this.regions.set(memo, byRegion);
    }
    let r = byRegion[lo];
    if (r === undefined) {
      r = this.regionHit(id, key, want, mc);
      byRegion[lo] = r;
    }
    let s: Selected | null;
    if (r.ext === null) s = r.sel;
    else {
      s = r.byYear.get(date.year) ?? null;
      if (s === null) {
        const ext = r.ext;
        s = Object.freeze({
          def: r.def,
          entry: ext.entry,
          ref: `${id}@${ext.entry.rev}`,
          packVersion: ext.entry.recordedIn,
          effectiveTo: ext.effectiveTo,
          ...(r.back ? { backfilledYear: date.year } : { extendedYear: date.year }),
          ...(this.later.has(id) ? { recordedLater: true as const } : {}),
        });
        r.byYear.set(date.year, s);
      }
    }
    byDate[key] = s;
    return s;
  }

  /** 引く日 key の区間で選ぶ行（延長の仮定なら、その行。値が無ければ sel も ext も null） */
  private regionHit(id: string, key: number, want: string, mc: MatchContext): RegionHit {
    const def = this.definition(id);
    const hits: Visible[] = [];
    for (const v of this.visibleOf(id)) {
      if (v.fromKey > key || (v.toKey !== null && v.toKey < key)) continue;
      if (v.jurisdiction !== want) continue;
      if (!matchConditions(v.entry.conditions, mc, id)) continue;
      hits.push(v);
    }
    if (hits.length === 0) {
      // 延長の仮定（0007 の追記）: 期限の後の値が分からない（同じ条件・管轄の最後の行が、引く日より前に終わる）ときは、
      // 計算を止めずに最後の行が続くとみなす。
      // さかのぼりの仮定（0099）: 引く日が同じ条件・管轄のどの行よりも前（制度データが持っている時期より前）なら、計算を止めずに
      // 最初の行の値を使う。行と行の間が空いている日は、データの誤りなので今までどおり止める
      if (mc.noExtension === true) return { def, sel: null, ext: null, back: false, byYear: new Map() };
      const ext = this.extension(id, key, want, mc);
      if (ext !== null) return { def, sel: null, ext, back: false, byYear: new Map() };
      const first = this.backfill(id, key, want, mc);
      return { def, sel: null, ext: first, back: first !== null, byYear: new Map() };
    }
    if (hits.length > 1) throw new EngineError("E_PARAM_AMBIGUOUS", [id]);
    const hit = hits[0] as Visible;
    const sel: Selected = Object.freeze({ def, entry: hit.entry, ref: `${id}@${hit.entry.rev}`, packVersion: hit.entry.recordedIn, effectiveTo: hit.effectiveTo, ...(this.later.has(id) ? { recordedLater: true as const } : {}) });
    return { def, sel, ext: null, back: false, byYear: new Map() };
  }

  /** 引く日より前に終わる行のうち最後のもの（その後に始まる行が無いときだけ）。同じ条件の組で1つに決まらなければエラー */
  private extension(id: string, key: number, want: string, mc: MatchContext): Visible | null {
    const groups = new Map<string, Visible>();
    for (const v of this.visibleOf(id)) {
      if (v.jurisdiction !== want) continue;
      if (!matchConditions(v.entry.conditions, mc, id)) continue;
      if (v.fromKey > key) return null;
      if (v.toKey === null) continue;
      const g = JSON.stringify(v.entry.conditions);
      const cur = groups.get(g);
      if (cur === undefined || (cur.toKey as number) < v.toKey) groups.set(g, v);
    }
    if (groups.size > 1) throw new EngineError("E_PARAM_AMBIGUOUS", [id]);
    return [...groups.values()][0] ?? null;
  }

  /**
   * さかのぼりの仮定（0099）で使う行: 同じ条件・管轄の行がどれも引く日より後に始まるとき、その最初の行。
   * 引く日より前に始まる行が1つでもあれば（行の間の空き）null。同じ条件の組で1つに決まらなければエラー
   */
  private backfill(id: string, key: number, want: string, mc: MatchContext): Visible | null {
    const groups = new Map<string, Visible>();
    for (const v of this.visibleOf(id)) {
      if (v.jurisdiction !== want) continue;
      if (!matchConditions(v.entry.conditions, mc, id)) continue;
      if (v.fromKey <= key) return null;
      const g = JSON.stringify(v.entry.conditions);
      const cur = groups.get(g);
      if (cur === undefined || cur.fromKey > v.fromKey) groups.set(g, v);
    }
    if (groups.size > 1) throw new EngineError("E_PARAM_AMBIGUOUS", [id]);
    return [...groups.values()][0] ?? null;
  }
}

/** 事務所の推定の値を置けないパック（マスタデータでない。架空のパックは代わりをする製品のパックで見る） */
const notMaster = (h: PackHeader): boolean => !(h.fictional === true && h.fictionalOf !== undefined ? h.fictionalOf : h.packId).startsWith("master.");

/** 仮の制度の値を置けるパック（制度データ。架空のパックは代わりをする製品のパックで見る） */
const isRegulation = (h: PackHeader): boolean => (h.fictional === true && h.fictionalOf !== undefined ? h.fictionalOf : h.packId).startsWith("regulation.");

/** 0291: 仮の制度の値の欄の名前（計算の呼び出しの選択肢・誤りの ids・行の scenarioId） */
const HYPOTHETICAL = "hypotheticalRegulation";
/** 0291: 1回の計算で置き換えられる値の数 */
export const HYPOTHETICAL_MAX = 50;
/** 0291: 仮の制度の値の出どころ（根拠の記録の出典に出る） */
export const HYPOTHETICAL_SOURCE = Object.freeze({ type: "hypothetical", locator: "仮の制度の値（法令で決まった値ではありません）" });

/** 0291: 仮の制度の値1つ（効き始める日の鍵と日・その日から先に選ぶ行） */
interface Hypothetical {
  readonly fromKey: number;
  readonly from: string;
  readonly sel: Selected;
}

const DECIMAL = /^-?\d+(\.\d+)?$/;
const isRecord = (v: Json): v is { readonly [k: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * 0111: 事務所の値が公式の値と同じ形か。定数は同じ種類（額・月数は0以上の数〔公式が整数なら整数〕、率は10進の文字）。
 * 段階表は段の数と upTo が同じで、額の表は額（0以上の整数）、率の表は率（10進の文字）。公式に値の無い段は、事務所の値を入れても入れなくてもよい
 */
function sameShape(official: Json, v: Json): boolean {
  if (typeof official === "number") return typeof v === "number" && Number.isFinite(v) && v >= 0 && (!Number.isInteger(official) || Number.isInteger(v));
  if (typeof official === "string") return typeof v === "string" && DECIMAL.test(official) && DECIMAL.test(v);
  if (!Array.isArray(official) || !Array.isArray(v) || official.length !== v.length) return false;
  const rows = official as readonly Json[];
  const kind = rows.some((r) => isRecord(r) && r.amount !== undefined) ? "amount" : rows.some((r) => isRecord(r) && r.rate !== undefined) ? "rate" : null;
  if (kind === null) return false;
  return rows.every((r, i) => {
    const x = (v as readonly Json[])[i] as Json;
    if (!isRecord(r) || !isRecord(x) || r.upTo !== x.upTo) return false;
    if (Object.keys(x).some((k) => k !== "upTo" && k !== kind)) return false;
    const val = x[kind];
    if (val === undefined) return true;
    return kind === "amount" ? typeof val === "number" && Number.isInteger(val) && val >= 0 : typeof val === "string" && DECIMAL.test(val);
  });
}

/**
 * 0291: 仮の制度の値が、公式の行の値（official）と同じ形か。定数は単位ごと（円・回数・年数・月数は0以上の整数、率は読める10進の文字）。
 * 段階表は段の数・upTo・段ごとの欄（amount・rate）が同じで、額は0以上の整数、率は読める10進の文字。制度が無い行（notApplicable）とは比較しない
 */
function hypotheticalShape(unit: string, official: Json, v: Json): boolean {
  const amountOk = (x: Json | undefined): boolean => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  const rateOk = (x: Json | undefined): boolean => {
    if (typeof x !== "string" || !DECIMAL.test(x)) return false;
    try {
      rate(x);
      return true;
    } catch {
      return false;
    }
  };
  if (typeof official === "number") return unit !== "rate" && amountOk(v);
  if (typeof official === "string") return official !== "notApplicable" && unit === "rate" && rateOk(v);
  if (!Array.isArray(official) || !Array.isArray(v) || official.length !== v.length) return false;
  return (official as readonly Json[]).every((r, i) => {
    const x = (v as readonly Json[])[i] as Json;
    if (!isRecord(r) || !isRecord(x) || r.upTo !== x.upTo) return false;
    const keys = Object.keys(r).sort();
    if (keys.join() !== Object.keys(x).sort().join()) return false;
    return keys.every((k) => (k === "upTo" ? true : k === "amount" ? amountOk(x.amount) : k === "rate" ? rateOk(x.rate) : false));
  });
}

/** 事務所の推定の値の出どころ（根拠の記録の出典に出る） */
export const OFFICE_SOURCE = Object.freeze({ type: "office", locator: "事務所の推定の値（事務所の既定値）" });

/** 事務所の推定の値に置き換えた行（その行の条件の値の事務所の値が無ければ、そのまま） */
function overridden(v: Visible, o: ReadonlyMap<string, Json>): Visible {
  const c = v.entry.conditions;
  const value = c.length === 0 ? o.get("") : c.map((x) => (x.equals === undefined ? undefined : o.get(x.equals))).find((x) => x !== undefined);
  if (value === undefined) return v;
  return { ...v, entry: deepFreeze({ ...v.entry, value, sources: [OFFICE_SOURCE] }) };
}

/**
 * 0007 の8: パックの版 asOf の時点で知っていた行（recordedIn ≦ asOf、まだ訂正されていない）。
 * 案（proposed）はまだ使わない（シナリオの選び方は次の作業）
 */
function visibleEntries(def: ValueDef, asOf: string): Visible[] {
  const known = def.entries.filter(
    (e) =>
      comparePackVersion(e.recordedIn, asOf) <= 0 &&
      (e.supersededIn === null || comparePackVersion(e.supersededIn, asOf) > 0) &&
      e.status === "enacted",
  );
  // 適用終了が null の行は「同じ条件・管轄の次の行の適用開始の前日まで」
  // 組の鍵は行ごとに1回だけ作る（行どうしを比べるたびに作らない。0005 の追記（2026-10-10））
  const groups = known.map((e) => `${JSON.stringify(e.conditions)}|${jurisdictionKey(e.jurisdiction)}`);
  const out: Visible[] = [];
  for (let i = 0; i < known.length; i++) {
    const e = known[i] as Entry;
    let effectiveTo = e.appliesTo;
    if (effectiveTo === null) {
      const sameGroup = groups[i];
      let next: string | null = null;
      for (let k = 0; k < known.length; k++) {
        const o = known[k] as Entry;
        if (o === e || groups[k] !== sameGroup) continue;
        if (o.appliesFrom > e.appliesFrom && (next === null || o.appliesFrom < next)) next = o.appliesFrom;
      }
      if (next !== null) effectiveTo = formatDate(previousDay(parseDate(next)));
    }
    out.push({
      entry: e,
      jurisdiction: jurisdictionKey(e.jurisdiction),
      fromKey: dateKey(parseDate(e.appliesFrom)),
      toKey: effectiveTo === null ? null : dateKey(parseDate(effectiveTo)),
      effectiveTo,
    });
  }
  return out;
}

function matchConditions(conditions: readonly Condition[], mc: MatchContext, id: string): boolean {
  for (const c of conditions) {
    if (c.key === "sex") {
      if (mc.sex === undefined) throw new EngineError("E_ARGUMENT", [id, "sex"]);
      if (c.equals !== mc.sex) return false;
      continue;
    }
    if (c.key !== "birthDate") throw new EngineError("E_PARAM_UNSUPPORTED", [id, `condition.${c.key}`]);
    if (mc.birth === undefined) throw new EngineError("E_ARGUMENT", [id, "birth"]);
    const r = matchBirthDate(mc.birth, c);
    if (r === "ambiguous") throw new EngineError("E_PARAM_AMBIGUOUS", [id, "birthDate"]);
    if (!r) return false;
  }
  return true;
}

/** 生年月＋1日生まれか（0012）で、生年月日の範囲の条件に当たるか。月の途中の境目では決まらないことがある */
function matchBirthDate(birth: Birth, c: Condition): boolean | "ambiguous" {
  const [y, m] = birth.birthYearMonth.split("-").map(Number) as [number, number];
  const lo = dateKey({ year: y, month: m, day: birth.bornOnFirst ? 1 : 2 });
  const hi = dateKey({ year: y, month: m, day: birth.bornOnFirst ? 1 : daysInMonth(y, m) });
  const from = typeof c.from === "string" ? dateKey(parseDate(c.from)) : null;
  const to = typeof c.to === "string" ? dateKey(parseDate(c.to)) : null;
  const allIn = (from === null || lo >= from) && (to === null || hi <= to);
  const allOut = (from !== null && hi < from) || (to !== null && lo > to);
  if (allIn) return true;
  if (allOut) return false;
  return "ambiguous";
}

// 値の種類ごとの取り出し（constant・rounding・bracketTable・gradeTable）。選んだ行（Selected）は使い回すので、取り出した形も行ごとに使い回す
// 取り出した形は値の行（entry）ごとに同じなので、行で使い回す（取り出した形は undefined にならない）
const CONVERTED = new WeakMap<Entry, unknown>();
function converted<T>(s: Selected, make: () => T): T {
  const hit = CONVERTED.get(s.entry);
  if (hit !== undefined) return hit as T;
  const v = make();
  CONVERTED.set(s.entry, v);
  return v;
}

export function asYen(s: Selected): Yen | null {
  if (s.def.kind !== "constant" || s.def.unit !== "JPY") throw new EngineError("E_PARAM_KIND", [s.def.id]);
  return s.entry.value === "notApplicable" ? null : yen(s.entry.value as number);
}

export function asRate(s: Selected): Rate | null {
  if (s.def.kind !== "constant" || s.def.unit !== "rate") throw new EngineError("E_PARAM_KIND", [s.def.id]);
  return s.entry.value === "notApplicable" ? null : converted(s, () => rate(s.entry.value as string));
}

/** 回数・年齢などの整数（unit: count・years・months） */
export function asCount(s: Selected): number | null {
  if (s.def.kind !== "constant" || !["count", "years", "months"].includes(s.def.unit)) throw new EngineError("E_PARAM_KIND", [s.def.id]);
  return s.entry.value === "notApplicable" ? null : (s.entry.value as number);
}

export function asRoundingRule(s: Selected): RoundingRule {
  if (s.def.kind !== "rounding") throw new EngineError("E_PARAM_KIND", [s.def.id]);
  return converted(s, () => {
    const v = s.entry.value as { mode: RoundingMode; unit: number };
    return Object.freeze({ mode: v.mode, unit: v.unit });
  });
}

export interface Bracket {
  readonly upTo: Yen | null;
  readonly amount?: Yen;
  readonly rate?: Rate;
}

export function asBrackets(s: Selected): readonly Bracket[] | null {
  if (s.def.kind !== "bracketTable") throw new EngineError("E_PARAM_KIND", [s.def.id]);
  if (s.entry.value === "notApplicable") return null;
  return converted(s, () =>
    Object.freeze(
      (s.entry.value as readonly { upTo: number | null; amount?: number; rate?: string }[]).map((b) =>
        Object.freeze({
          upTo: b.upTo === null ? null : yen(b.upTo),
          ...(b.amount !== undefined ? { amount: yen(b.amount) } : {}),
          ...(b.rate !== undefined ? { rate: rate(b.rate) } : {}),
        }),
      ),
    ),
  );
}

/** 段階表で x が当たる段（upTo 以下の最初の段） */
export function bracketFor(brackets: readonly Bracket[], x: Yen): Bracket {
  for (const b of brackets) if (b.upTo === null || x <= b.upTo) return b;
  throw new EngineError("E_ARGUMENT", ["bracket"]);
}

/** 0007 の追記: 等級表の1行。報酬月額 from 以上 below 未満（below が null は上限なし）で、その等級の額が amount */
export interface Grade {
  readonly grade: number;
  readonly amount: Yen;
  readonly from: Yen;
  readonly below: Yen | null;
}

export function asGrades(s: Selected): readonly Grade[] | null {
  if (s.def.kind !== "gradeTable") throw new EngineError("E_PARAM_KIND", [s.def.id]);
  if (s.entry.value === "notApplicable") return null;
  return converted(s, () =>
    Object.freeze(
      (s.entry.value as readonly { grade: number; amount: number; from: number; below: number | null }[]).map((g) =>
        Object.freeze({
          grade: g.grade,
          amount: yen(g.amount),
          from: yen(g.from),
          below: g.below === null ? null : yen(g.below),
        }),
      ),
    ),
  );
}

/** 0007 の追記（2回目の見直し）: 期間の表の1行。月が from〜to（両端を含む。to が null は上限なし）なら率 rate */
export interface PeriodRate {
  readonly from: MonthIndex;
  readonly to: MonthIndex | null;
  readonly rate: Rate;
}

export function asPeriodRates(s: Selected): readonly PeriodRate[] | null {
  if (s.def.kind !== "periodTable") throw new EngineError("E_PARAM_KIND", [s.def.id]);
  if (s.entry.value === "notApplicable") return null;
  return converted(s, () =>
    Object.freeze(
      (s.entry.value as readonly { from: string; to: string | null; rate: string }[]).map((p) =>
        Object.freeze({ from: parseYm(p.from), to: p.to === null ? null : parseYm(p.to), rate: rate(p.rate) }),
      ),
    ),
  );
}

/** 期間の表で月 m が当たる行（無ければ null。二分探索） */
export function periodRateFor(rows: readonly PeriodRate[], m: MonthIndex): PeriodRate | null {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((rows[mid] as PeriodRate).from <= m) lo = mid + 1;
    else hi = mid;
  }
  const r = rows[lo - 1];
  return r !== undefined && (r.to === null || m <= r.to) ? r : null;
}

/** 等級表で x が当たる行 */
export function gradeFor(grades: readonly Grade[], x: Yen): Grade {
  for (const g of grades) if (x >= g.from && (g.below === null || x < g.below)) return g;
  throw new EngineError("E_ARGUMENT", ["grade"]);
}
