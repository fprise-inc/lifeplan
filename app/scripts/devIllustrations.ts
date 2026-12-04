// 開発用のサーバーの、入力項目の挿絵の差し替え（本体の office_illustrations_get・ai_illustration_* の代わり。0285。メモリの中だけ）と、
// 画面の確認・テストに使う見本の画像（コードで作る PNG。ライセンスのある画像を同梱しない）。
// `/__dev/ai/simulate?kind=illustration` で、AI から差し替えの案（見本: 色付きの背景の写真ふうの絵を「住まい・ローン」に・透明な背景の絵を「家族」に・
// 白い背景の絵を「貯蓄・運用」に）が届いたことにする。差し替えてある絵があれば、代わりにそれを全部最初の絵に戻す案が届いたことにする
import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = (CRC_TABLE[(c ^ x) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** RGBA の PNG を作る（pixel は 0〜255 の [r, g, b, a]） */
export function pngOf(w: number, h: number, pixel: (x: number, y: number) => readonly [number, number, number, number]): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = pixel(x, y);
      const i = y * (w * 4 + 1) + 1 + x * 4;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
      raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]);
}

const inTri = (x: number, y: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
  const d = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const s = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / d;
  const t = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / d;
  return s >= 0 && t >= 0 && s + t <= 1;
};

/** 色付きの背景（空の青から薄い緑）に家の形（写真ふうの絵の代わり。背景が透明でない） */
export function sampleHouse(w = 960, h = 640): Buffer {
  return pngOf(w, h, (x, y) => {
    const fx = x / w;
    const fy = y / h;
    if (fx > 0.3 && fx < 0.7 && fy > 0.45 && fy < 0.85) return fx > 0.45 && fx < 0.55 && fy > 0.62 ? [90, 60, 40, 255] : [240, 228, 200, 255];
    if (inTri(fx, fy, 0.25, 0.47, 0.75, 0.47, 0.5, 0.2)) return [170, 60, 50, 255];
    if (fy > 0.85) return [110, 160, 90, 255];
    return [Math.round(120 + 80 * fy), Math.round(170 + 50 * fy), 230, 255];
  });
}

/** 透明な背景に、人の形の丸（色付き） */
export function sampleFamilyClear(w = 800, h = 560): Buffer {
  const people = [
    { cx: 0.3, cy: 0.45, r: 0.13, c: [60, 110, 190] },
    { cx: 0.55, cy: 0.5, r: 0.11, c: [210, 100, 90] },
    { cx: 0.75, cy: 0.62, r: 0.08, c: [240, 170, 60] },
  ] as const;
  return pngOf(w, h, (x, y) => {
    const fx = x / w;
    const fy = y / h;
    for (const p of people) {
      const dx = (fx - p.cx) * (w / h);
      const dy = fy - p.cy;
      if (dx * dx + dy * dy < p.r * p.r) return [p.c[0], p.c[1], p.c[2], 255];
      const by = fy - (p.cy + p.r * 2.2);
      if (Math.abs(dx) < p.r * 1.1 && by < 0 && by > -p.r * 1.0) return [p.c[0], p.c[1], p.c[2], 220];
    }
    return [0, 0, 0, 0];
  });
}

/** 白い背景に、線の絵（同梱の絵と同じ作り方の絵の代わり） */
export function sampleWhiteBg(w = 900, h = 600): Buffer {
  return pngOf(w, h, (x, y) => {
    const fx = x / w;
    const fy = y / h;
    const dx = fx - 0.5;
    const dy = (fy - 0.55) * (h / w) * 1.5;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (Math.abs(d - 0.18) < 0.012) return [60, 60, 60, 255];
    if (d < 0.18) return [245, 205, 90, 255];
    return [255, 255, 255, 255];
  });
}

/** 縦横を PNG の見出しから読む */
export function pngSize(b: Buffer): { width: number; height: number } {
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

export interface DevIllustration {
  mime: string;
  width: number;
  height: number;
  data: string;
  updatedAt: string;
}
type Change = { key: string; image?: Omit<DevIllustration, "updatedAt"> | null; note?: string };
export interface DevIllustrationState {
  office: Record<string, DevIllustration>;
  candidates: { candidateId: string; receivedAt: string; connector: string | null; changes: Change[] }[];
}

export const devIllustrationState = (): DevIllustrationState => ({ office: {}, candidates: [] });

const imageOf = (b: Buffer) => ({ mime: "image/png", ...pngSize(b), data: b.toString("base64") });

/** 開発用のサーバーの操作（本体の命令の代わり。形の外側の確認は本体と同じくらいにする） */
export function devIllustrationOp(st: DevIllustrationState, op: string, a: Record<string, unknown>, now: string, enabled: boolean): { ok: true; value?: unknown } | { ok: false; code: string } {
  switch (op) {
    case "illustrationsGet":
      return { ok: true, value: st.office };
    case "illustrationCandidates":
      return { ok: true, value: st.candidates };
    case "applyIllustration":
    case "takeIllustration": {
      const c = st.candidates.find((x) => x.candidateId === a.candidate);
      const ch = c?.changes.find((x) => x.key === a.art);
      if (c === undefined || ch === undefined) return { ok: false, code: "E_AI_CANDIDATE_UNKNOWN" };
      if (op === "applyIllustration") {
        if (ch.image !== undefined && ch.image !== null) st.office[ch.key] = { ...ch.image, updatedAt: now };
        else delete st.office[ch.key];
      }
      c.changes = c.changes.filter((x) => x !== ch);
      st.candidates = st.candidates.filter((x) => x.changes.length > 0);
      return { ok: true, value: op === "applyIllustration" ? st.office : st.candidates };
    }
    case "simulateIllustration": {
      if (!enabled) return { ok: false, code: "E_AI_OFF" };
      // 差し替えてある絵があれば、それを全部最初の絵に戻す案。無ければ見本の3枚の差し替えの案
      const replaced = Object.keys(st.office);
      const changes: Change[] =
        replaced.length > 0
          ? replaced.map((key) => ({ key, image: null, note: "最初の絵に戻して" }))
          : [
              { key: "housing", image: imageOf(sampleHouse()), note: "事務所の近くで撮った家の写真（色付きの背景）" },
              { key: "family", image: imageOf(sampleFamilyClear()), note: "透明な背景の絵" },
              { key: "savings", image: imageOf(sampleWhiteBg()), note: "白い背景の絵" },
            ];
      st.candidates.push({ candidateId: crypto.randomUUID(), receivedAt: now, connector: "dev-client 1.0", changes });
      return { ok: true };
    }
  }
  return { ok: false, code: "E_DEV_AI_OP" };
}
