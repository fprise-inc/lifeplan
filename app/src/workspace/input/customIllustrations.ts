// 入力のホームの入力項目の挿絵の差し替え（0285）: FP の事務所で差し替えた絵（事務所データ。この PC の設定）を画面に配る。
// - 差し替えは AI接続口の案を、FP が「挿絵の差し替えの確認画面」で反映したときだけ（アプリの画面には差し替えの操作を置かない）
// - 本体から受けた画像（base64 の文字）は、URL（blob:・data: を含む）にせず、createImageBitmap でキャンバスに描く（CSP の img-src 'self' のまま。
//   事務所のロゴと同じ。0121 の4）
// - 読めない値・知らない絵の鍵は落とす（同梱の絵のまま）
import { useEffect, useState } from "preact/hooks";
import { ILLUSTRATIONS } from "./illustrations.ts";
import type { Art } from "./items.ts";

/** 差し替えた絵1枚 */
export interface CustomIllustration {
  /** image/png・image/jpeg・image/webp */
  mime: string;
  width: number;
  height: number;
  /** 画像のバイト（base64 の文字） */
  data: string;
  /** 差し替えた日時（UTC の ISO 8601） */
  updatedAt?: string;
}

export type CustomIllustrations = Partial<Record<Art, CustomIllustration>>;

/** 受け付ける画像の種類（本体と同じ。SVG は受けない） */
export const ILLUSTRATION_MIMES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];

/** 絵の鍵（同梱の絵と同じ18種類） */
export const ART_KEYS = Object.keys(ILLUSTRATIONS) as Art[];

export function isArt(k: string): k is Art {
  return (ART_KEYS as string[]).includes(k);
}

/** 画像1枚の形を確認する（合わなければ null） */
export function readIllustration(v: unknown): CustomIllustration | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const side = (x: unknown) => typeof x === "number" && Number.isInteger(x) && x >= 16 && x <= 1600;
  if (typeof o.mime !== "string" || !ILLUSTRATION_MIMES.includes(o.mime) || !side(o.width) || !side(o.height) || typeof o.data !== "string" || o.data === "") return null;
  return { mime: o.mime, width: o.width as number, height: o.height as number, data: o.data, ...(typeof o.updatedAt === "string" ? { updatedAt: o.updatedAt } : {}) };
}

/** 本体の office_illustrations_get の答えを読む（知らない鍵・合わない画像は落とす） */
export function readIllustrations(v: unknown): CustomIllustrations {
  const out: CustomIllustrations = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const img = readIllustration(x);
    if (isArt(k) && img !== null) out[k] = img;
  }
  return out;
}

let now: CustomIllustrations = {};
const listeners = new Set<() => void>();

/** 今の差し替えた絵 */
export const customIllustrationsNow = (): CustomIllustrations => now;

/** 差し替えた絵を入れ替える（起動したとき・反映した後に本体から読み直した値） */
export function setCustomIllustrations(v: CustomIllustrations): void {
  now = v;
  for (const f of [...listeners]) f();
}

/** その絵の鍵の差し替えた絵（無ければ undefined。入れ替わると描き直す） */
export function useCustomIllustration(art: Art): CustomIllustration | undefined {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  }, []);
  return now[art];
}

/** base64 の文字を絵にする（URL を作らない。読めなければ例外） */
export async function bitmapOf(img: { mime: string; data: string }): Promise<ImageBitmap> {
  const bin = atob(img.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return createImageBitmap(new Blob([bytes], { type: img.mime }));
}
