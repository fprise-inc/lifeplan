// 入力項目の挿絵（入力のホームの .ih-ill と、入力項目のパネルの見出しの小さい絵 .ip-thumb。0285）: 差し替えた絵があればキャンバスに描き、
// 無ければ同梱の絵（img。ビルドでアプリに埋め込んだ物）を出す。
// - 差し替えた絵は URL（blob:・data:）にしない: createImageBitmap で絵にしてキャンバスに描く（CSP の img-src 'self' のまま。0016・0121 の4）。
//   キャンバスは画像の画素の大きさで描き、表示の大きさと切り方は CSS（object-fit: cover。同梱の絵の img と同じ）に任せる
// - 読めない絵は同梱の絵に戻して出す（入力のホームから絵が消えないように）
import { useEffect, useRef, useState } from "preact/hooks";
import { bitmapOf, useCustomIllustration, type CustomIllustration } from "./customIllustrations.ts";
import { ILLUSTRATIONS } from "./illustrations.ts";
import type { Art } from "./items.ts";

/** 画像をキャンバスに描く（読めなければ onError） */
export function ImageCanvas({ image, class: cls, art, onError }: { image: CustomIllustration; class?: string; art?: Art; onError?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null || typeof createImageBitmap !== "function") return;
    let live = true;
    void (async () => {
      try {
        const bmp = await bitmapOf(image);
        if (!live) return bmp.close();
        el.width = bmp.width;
        el.height = bmp.height;
        const ctx = el.getContext("2d");
        if (ctx === null) return bmp.close();
        ctx.clearRect(0, 0, el.width, el.height);
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
      } catch {
        if (live) onError?.();
      }
    })();
    return () => {
      live = false;
    };
  }, [image.data, image.mime]);
  return <canvas ref={ref} class={cls} width={image.width} height={image.height} {...(art !== undefined ? { "data-ill-custom": art } : {})} />;
}

/** 入力項目の挿絵（差し替えた絵か同梱の絵） */
export function IllustrationArt({ art }: { art: Art }) {
  const custom = useCustomIllustration(art);
  const [failed, setFailed] = useState<string | null>(null);
  if (custom !== undefined && failed !== custom.data) {
    return <ImageCanvas image={custom} class="ill-custom" art={art} onError={() => setFailed(custom.data)} />;
  }
  return <img src={ILLUSTRATIONS[art]} alt="" data-ill={art} />;
}
