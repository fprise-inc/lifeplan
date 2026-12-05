//! 入力のホームの入力項目の挿絵の差し替え（0285）: FP が用意した絵を、AI接続口から差し替えの案として受け、FP が「挿絵の差し替えの
//! 確認画面」で「反映する」を押したときだけ、ここに置く。
//!
//! - 事務所データ（暗号化。0011 の6）の任意の欄 `illustrations`（入力項目の絵の鍵 → 画像）に持つ。事務所で共有していても、この PC の
//!   設定（共有フォルダには置かない。事務所の見た目〔0121〕と同じ）。世帯には写さない。
//! - 画像は PNG・JPEG・WebP だけ（SVG は中にスクリプトを持てるので受けない。0016）。AI接続口が縮めて整えた物（長い辺 1200 画素まで）を
//!   受けるので、上限は [`ILLUSTRATION_MAX_BYTES`]・[`ILLUSTRATION_MAX_SIDE`]。ここでは見出しのバイト（種類の印と縦横の画素）を確認する。
//!   中身を絵にできるかは呼ぶ側（アプリ本体が画像の部品で読んでみる）が確認する。
//! - 画像のバイトは事務所データの JSON の中に base64 の文字で持つ。外に返すときも同じ形（画面は `img` の URL にせず、`createImageBitmap` で
//!   キャンバスに描く。CSP の `img-src 'self'` を変えない。ロゴと同じ）。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::branding::{jpeg_size, png_size};
use crate::StoreError;

/// 1枚の画像のバイトの上限（400KB。AI接続口が縮めた後の大きさ。18枚すべて差し替えても事務所データは 10MB に収まる）
pub const ILLUSTRATION_MAX_BYTES: usize = 400 * 1024;
/// 縦・横の画素の上限（AI接続口は長い辺を 1200 画素までに縮める。少し余裕を持たせる）と下限
pub const ILLUSTRATION_MAX_SIDE: u32 = 1600;
pub const ILLUSTRATION_MIN_SIDE: u32 = 16;
/// 差し替えておける絵の数の上限（今の絵の種類は18。足しても困らないよう少し多め）
pub const ILLUSTRATIONS_MAX: usize = 32;

/// 差し替えた絵（種類・縦横の画素・バイト・差し替えた日時）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Illustration {
    /// `image/png`・`image/jpeg`・`image/webp`
    pub mime: String,
    pub width: u32,
    pub height: u32,
    /// 画像のバイト（JSON では base64 の文字）
    #[serde(with = "crate::branding::b64")]
    pub data: Vec<u8>,
    /// 差し替えた日時（UTC の ISO 8601）
    pub updated_at: String,
}

/// 差し替えた絵の一覧（絵の鍵 → 絵）
pub type Illustrations = BTreeMap<String, Illustration>;

/// 画像の見出しを読んだ結果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageInfo {
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
}

/// 絵の鍵の形（画面の `Art`。英小文字で始まる英字だけ、24文字まで）。どの鍵があるかは画面と AI接続口の一覧が決める
pub fn valid_key(key: &str) -> bool {
    let mut cs = key.chars();
    matches!(cs.next(), Some(c) if c.is_ascii_lowercase())
        && key.len() <= 24
        && key.chars().all(|c| c.is_ascii_alphabetic())
}

/// 挿絵の画像を確認する（PNG・JPEG・WebP の見出し・大きさ・縦横の画素）。合わなければ `E_STORE_ILLUSTRATION`
/// （大きすぎるときは `E_STORE_ILLUSTRATION_TOO_LARGE`）
pub fn check_image(bytes: &[u8]) -> Result<ImageInfo, StoreError> {
    if bytes.len() > ILLUSTRATION_MAX_BYTES {
        return Err(StoreError::ILLUSTRATION_TOO_LARGE);
    }
    let (mime, width, height) = if let Some((w, h)) = png_size(bytes) {
        ("image/png", w, h)
    } else if let Some((w, h)) = jpeg_size(bytes) {
        ("image/jpeg", w, h)
    } else if let Some((w, h)) = webp_size(bytes) {
        ("image/webp", w, h)
    } else {
        return Err(StoreError::ILLUSTRATION);
    };
    if width < ILLUSTRATION_MIN_SIDE || height < ILLUSTRATION_MIN_SIDE {
        return Err(StoreError::ILLUSTRATION);
    }
    if width > ILLUSTRATION_MAX_SIDE || height > ILLUSTRATION_MAX_SIDE {
        return Err(StoreError::ILLUSTRATION_TOO_LARGE);
    }
    Ok(ImageInfo {
        mime,
        width,
        height,
    })
}

/// WebP の縦横（RIFF の見出しと最初の塊。VP8〔非可逆〕・VP8L〔可逆〕・VP8X〔拡張。動く絵は受けない〕）
pub fn webp_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 30 || &b[..4] != b"RIFF" || &b[8..12] != b"WEBP" {
        return None;
    }
    let le24 =
        |i: usize| u32::from(b[i]) | (u32::from(b[i + 1]) << 8) | (u32::from(b[i + 2]) << 16);
    match &b[12..16] {
        b"VP8 " => {
            // 3バイトの枠の印の後に、始まりの印 9d 01 2a と、14ビットずつの横・縦
            if b[23..26] != [0x9d, 0x01, 0x2a] {
                return None;
            }
            let w = u32::from(u16::from_le_bytes([b[26], b[27]]) & 0x3fff);
            let h = u32::from(u16::from_le_bytes([b[28], b[29]]) & 0x3fff);
            Some((w, h))
        }
        b"VP8L" => {
            if b[20] != 0x2f {
                return None;
            }
            let bits = u32::from_le_bytes([b[21], b[22], b[23], b[24]]);
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
        }
        b"VP8X" => {
            // 動く絵（アニメーションの印）は受けない
            if b[20] & 0x02 != 0 {
                return None;
            }
            Some((le24(24) + 1, le24(27) + 1))
        }
        _ => None,
    }
}

/// 差し替える絵を確認して、保存する形にする（見出しを読み直して種類・縦横を付け直す）
pub fn make(data: Vec<u8>, updated_at: String) -> Result<Illustration, StoreError> {
    let info = check_image(&data)?;
    Ok(Illustration {
        mime: info.mime.to_owned(),
        width: info.width,
        height: info.height,
        data,
        updated_at,
    })
}

/// 読んだ一覧を確認する（鍵の形・画像の見出しが合わない物は落とす。壊れた1枚のために全部を読めなくしない）
pub fn sanitize(list: Illustrations) -> Illustrations {
    list.into_iter()
        .filter(|(k, v)| valid_key(k) && check_image(&v.data).is_ok())
        .take(ILLUSTRATIONS_MAX)
        .map(|(k, v)| {
            let info = check_image(&v.data).expect("確認した");
            (
                k,
                Illustration {
                    mime: info.mime.to_owned(),
                    width: info.width,
                    height: info.height,
                    ..v
                },
            )
        })
        .collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// 試験用の小さな PNG の見出し（中身は読まない。見出しだけ）
    pub fn png_head(w: u32, h: u32) -> Vec<u8> {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        b
    }

    fn webp_lossless(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0".to_vec();
        b.push(0x2f);
        let bits = (w - 1) | ((h - 1) << 14);
        b.extend_from_slice(&bits.to_le_bytes());
        b.extend_from_slice(&[0; 8]);
        b
    }

    fn webp_lossy(w: u16, h: u16) -> Vec<u8> {
        let mut b = b"RIFF\0\0\0\0WEBPVP8 \0\0\0\0".to_vec();
        b.extend_from_slice(&[0, 0, 0, 0x9d, 0x01, 0x2a]);
        b.extend_from_slice(&w.to_le_bytes());
        b.extend_from_slice(&h.to_le_bytes());
        b.extend_from_slice(&[0; 4]);
        b
    }

    fn webp_extended(w: u32, h: u32, flags: u8) -> Vec<u8> {
        let mut b = b"RIFF\0\0\0\0WEBPVP8X\0\0\0\0".to_vec();
        b.extend_from_slice(&[flags, 0, 0, 0]);
        b.extend_from_slice(&(w - 1).to_le_bytes()[..3]);
        b.extend_from_slice(&(h - 1).to_le_bytes()[..3]);
        b.extend_from_slice(&[0; 4]);
        b
    }

    #[test]
    fn reads_png_jpeg_and_webp_heads() {
        assert_eq!(check_image(&png_head(840, 560)).unwrap().mime, "image/png");
        let lossless = check_image(&webp_lossless(1200, 800)).unwrap();
        assert_eq!(
            (lossless.mime, lossless.width, lossless.height),
            ("image/webp", 1200, 800)
        );
        let lossy = check_image(&webp_lossy(840, 560)).unwrap();
        assert_eq!((lossy.width, lossy.height), (840, 560));
        let ext = check_image(&webp_extended(300, 200, 0x10)).unwrap();
        assert_eq!((ext.width, ext.height), (300, 200));
        // JPEG: SOI・APP0・SOF0（縦 100・横 150）
        let mut j = vec![
            0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 100, 0, 150, 3,
        ];
        j.extend_from_slice(&[0; 8]);
        let jpeg = check_image(&j).unwrap();
        assert_eq!(
            (jpeg.mime, jpeg.width, jpeg.height),
            ("image/jpeg", 150, 100)
        );
    }

    #[test]
    fn refuses_svg_gif_animation_and_sizes() {
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#;
        assert_eq!(check_image(svg), Err(StoreError::ILLUSTRATION));
        assert_eq!(
            check_image(b"GIF89a\x10\x00\x10\x00"),
            Err(StoreError::ILLUSTRATION)
        );
        assert_eq!(
            check_image(&webp_extended(300, 200, 0x02)),
            Err(StoreError::ILLUSTRATION)
        );
        assert_eq!(
            check_image(&png_head(15, 300)),
            Err(StoreError::ILLUSTRATION)
        );
        assert!(check_image(&png_head(16, 16)).is_ok());
        assert!(check_image(&png_head(1600, 1600)).is_ok());
        assert_eq!(
            check_image(&png_head(1601, 300)),
            Err(StoreError::ILLUSTRATION_TOO_LARGE)
        );
        let mut big = png_head(400, 300);
        big.resize(ILLUSTRATION_MAX_BYTES, 0);
        assert!(check_image(&big).is_ok());
        big.push(0);
        assert_eq!(check_image(&big), Err(StoreError::ILLUSTRATION_TOO_LARGE));
    }

    #[test]
    fn keys_are_short_ascii_words() {
        for k in ["family", "housing", "pet", "abroad", "assumptions"] {
            assert!(valid_key(k), "{k}");
        }
        for k in ["", "Housing", "../x", "a b", "家族", "x1", &"a".repeat(25)] {
            assert!(!valid_key(k), "{k}");
        }
    }

    #[test]
    fn sanitize_drops_broken_entries() {
        let good = make(png_head(840, 560), "2026-12-04T00:00:00Z".into()).unwrap();
        let mut list = Illustrations::new();
        list.insert("housing".into(), good.clone());
        list.insert("bad key".into(), good.clone());
        list.insert(
            "car".into(),
            Illustration {
                data: b"<svg/>".to_vec(),
                ..good.clone()
            },
        );
        let out = sanitize(list);
        assert_eq!(out.keys().collect::<Vec<_>>(), vec!["housing"]);
    }
}
