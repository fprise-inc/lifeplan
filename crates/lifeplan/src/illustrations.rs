//! 入力のホームの入力項目の挿絵の差し替え（0285）: 一覧（list_illustrations）・差し替えの案（propose_illustration）・最初の絵に戻す案
//! （propose_illustration_reset）。
//!
//! - AI は絵を描かない。FP が用意した画像（ほかのサービスで作った物を含む）を、ファイルの場所（path）か base64 の文字（image_base64）で受ける。
//! - 受けるのは PNG・JPEG・WebP だけ（SVG は中にスクリプトを持てる・GIF は動く絵なので受けない）。元の画像は [`MAX_INPUT_BYTES`] まで。
//!   ここで中身を読んで絵にし（読めない物は断る）、写真の向きの印（EXIF）に合わせて回し、長い辺を [`MAX_SIDE`] 画素までに縮め、
//!   透明な所が無ければ JPEG（品質 85）、あれば WebP（可逆）に整え直す。整え直すので、位置情報などの付いた情報は残らない。
//!   400KB を超えるときは、もう少し縮める。
//! - 整えた画像は、アプリの「挿絵の差し替えの確認画面」に承認待ちで出すだけ（事務所データは変えない）。画像の中身はアプリ本体にだけ渡し、
//!   AI への答えには入れない（種類・縦横・大きさだけ）。ほかへは送らない。

use std::io::Cursor;
use std::path::PathBuf;

use base64::Engine as _;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ExtendedColorType, ImageDecoder, ImageFormat, ImageReader, Limits};
use rmcp::schemars;
use serde::Deserialize;
use serde_json::{json, Value};

/// 受け取る元の画像のバイトの上限（8MB。スマートフォンの写真がそのまま入る大きさ）
pub const MAX_INPUT_BYTES: u64 = 8 * 1024 * 1024;
/// 元の画像の縦・横の画素の上限（読むときのメモリを抑える）
pub const MAX_INPUT_SIDE: u32 = 8000;
/// 元の画像の縦・横の画素の下限
pub const MIN_INPUT_SIDE: u32 = 32;
/// 整えた画像の長い辺の画素（入力のホームの絵の所は、広い画面・文字を大きくしたときでも幅 600 画素ほど。高精細の画面の2倍で足りる）
pub const MAX_SIDE: u32 = 1200;
/// 整えた画像のバイトの上限（アプリ本体の上限と同じ）
pub const MAX_OUTPUT_BYTES: usize = 400 * 1024;

pub const NOT_RUNNING: &str = "アプリが起動していないか、AI接続がオフのため、挿絵の差し替えの確認画面に出せませんでした（何も変わっていません）。FP にアプリを起動して AI と接続してもらってから、もう一度出してください。";

/// 絵の鍵と標準の名前（アプリ本体の受け口 ai_share::illustrations::ARTS と同じ表。ai-share は接続口の依存に入れないので、同じ表をここにも
/// 置く。同じことは接続口のテストで、画面の `Art` と入力項目の名前と同じことは画面のテストで確認する）
pub const ARTS: [(&str, &str); 18] = [
    ("family", "家族"),
    ("work", "働き方と収入"),
    ("retirement", "退職金・企業年金"),
    ("pension", "年金"),
    ("living", "基本生活費"),
    ("education", "子ども・教育"),
    ("housing", "住まい・ローン"),
    ("insurance", "保険"),
    ("savings", "貯蓄・運用"),
    ("rental", "収益不動産"),
    ("events", "ライフイベント"),
    ("car", "車"),
    ("care", "介護・親"),
    ("inheritance", "相続・贈与"),
    ("fee", "FP顧問料"),
    ("assumptions", "前提条件"),
    ("pet", "ペット（前に足した項目）"),
    ("abroad", "海外（前に足した項目）"),
];

/// 同じ絵を使うほかの入力項目（ピンで入力のホームに出した項目は、そのまとまりの絵を使う）
fn also_of(key: &str) -> Option<&'static str> {
    match key {
        "events" => {
            Some("ピンで入力のホームに出したライフイベント・介護の費用の項目も、この絵を使います")
        }
        "car" => Some("ピンで入力のホームに出した車の項目も、この絵を使います"),
        "fee" => Some("ピンで入力のホームに出した FP顧問料の項目も、この絵を使います"),
        "pet" | "abroad" => {
            Some("前の版のひな形で足した項目だけが使う絵です（今は新しく足せません）")
        }
        _ => None,
    }
}

pub fn label_of(key: &str) -> Option<&'static str> {
    ARTS.iter().find(|(k, _)| *k == key).map(|(_, l)| *l)
}

/// 知らない鍵のときの文（名前で書かれていれば、その鍵を「〜のことですか」で添える）
pub fn unknown_key_message(key: &str) -> String {
    let t = key.trim();
    let by_name: Vec<String> = ARTS
        .iter()
        .filter(|(k, l)| {
            !t.is_empty()
                && (l.contains(t)
                    || t.contains(l.split('・').next().unwrap_or(l))
                    || k.eq_ignore_ascii_case(t))
        })
        .map(|(k, l)| format!("{k}（{l}）"))
        .collect();
    let hint = if by_name.is_empty() {
        String::new()
    } else {
        format!("{}のことですか。", by_name.join("・"))
    };
    format!(
        "「{t}」は入力項目の絵の key ではありません。{hint}key は list_illustrations の key（例 housing＝住まい・ローン、family＝家族）から選んでください（何も出していません）。"
    )
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ProposeIllustrationArgs {
    /// 差し替える入力項目の絵の key（list_illustrations の key。例 housing＝住まい・ローン、family＝家族、savings＝貯蓄・運用）
    pub key: String,
    /// FP が用意した画像ファイルの場所（この PC の絶対パス。~/ から書いてもよい。例 ~/Desktop/sumai.png）。image_base64 とどちらか1つ
    pub path: Option<String>,
    /// 画像のバイトを base64 にした文字（小さな画像を、ファイルにせずに渡すとき。data: で始まる形でもよい）。path とどちらか1つ
    pub image_base64: Option<String>,
    /// 差し替える理由（FP の頼み方を短く。200文字まで。アプリの確認画面に「AIの理由」として出る）
    #[schemars(length(max = 200))]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ResetIllustrationArgs {
    /// 最初の絵（同梱の絵）に戻す入力項目の key の並び（list_illustrations で replaced が true の物）。all とどちらか1つ
    pub keys: Option<Vec<String>>,
    /// true なら、差し替えてある絵を全部、最初の絵に戻す。keys とどちらか1つ
    pub all: Option<bool>,
    /// 戻す理由（200文字まで。アプリの確認画面に「AIの理由」として出る）
    #[schemars(length(max = 200))]
    pub note: Option<String>,
}

/// 元の画像を読む（ファイルの場所か base64 の文字のどちらか1つ）
pub fn read_source(path: Option<&str>, b64: Option<&str>) -> Result<Vec<u8>, String> {
    match (path.map(str::trim).filter(|s| !s.is_empty()), b64.map(str::trim).filter(|s| !s.is_empty())) {
        (Some(p), None) => read_path(p),
        (None, Some(s)) => {
            let s = match s.split_once(";base64,") {
                Some((head, rest)) if head.starts_with("data:") => rest,
                _ => s,
            };
            // 大きな文字を読み解く前に、長さで見る
            if s.len() as u64 > MAX_INPUT_BYTES.div_ceil(3) * 4 + 4 {
                return Err(too_large());
            }
            let cleaned: String = s.chars().filter(|c| !c.is_whitespace()).collect();
            base64::engine::general_purpose::STANDARD
                .decode(cleaned.as_bytes())
                .map_err(|_| "image_base64 を base64 として読めません（画像のバイトを base64 にした文字を渡してください）。何も出していません。".to_owned())
        }
        _ => Err("path（画像ファイルの場所）と image_base64 のどちらか1つを書いてください（何も出していません）。".to_owned()),
    }
}

fn too_large() -> String {
    format!(
        "画像が大きすぎます（元の画像は {}MB まで）。FP に小さくした画像を用意してもらってください（何も出していません）。",
        MAX_INPUT_BYTES / 1024 / 1024
    )
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn read_path(p: &str) -> Result<Vec<u8>, String> {
    let lower = p.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Err("URL からは読みません。FP に画像を保存してもらい、この PC のファイルの場所を path に書いてください（何も出していません）。".to_owned());
    }
    let p = p.strip_prefix("file://").unwrap_or(p);
    let path = match p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        Some(rest) => match home_dir() {
            Some(h) => h.join(rest),
            None => PathBuf::from(p),
        },
        None => PathBuf::from(p),
    };
    if !path.is_absolute() {
        return Err("path はこの PC の絶対パス（/Users/… や C:\\Users\\…。~/ から書いてもよい）で書いてください（何も出していません）。".to_owned());
    }
    let meta = std::fs::metadata(&path).map_err(|_| {
        "そのファイルが見つからないか、読めません。FP にファイルの場所を確認してもらってください（何も出していません）。".to_owned()
    })?;
    if !meta.is_file() {
        return Err("path がファイルではありません（フォルダなど）。画像ファイルの場所を書いてください（何も出していません）。".to_owned());
    }
    if meta.len() > MAX_INPUT_BYTES {
        return Err(too_large());
    }
    std::fs::read(&path)
        .map_err(|_| "そのファイルを読めませんでした（何も出していません）。".to_owned())
}

/// 整えた画像
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prepared {
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
    /// 元の画像の種類（PNG・JPEG・WebP）と縦横
    pub source: (&'static str, u32, u32),
}

fn looks_like_svg(b: &[u8]) -> bool {
    let head = String::from_utf8_lossy(&b[..b.len().min(512)]).to_ascii_lowercase();
    let t = head.trim_start_matches('\u{feff}').trim_start();
    t.starts_with("<svg") || t.starts_with("<?xml") || t.contains("<svg")
}

/// 元の画像を読んで整える（種類の確認・向き・縮める・整え直す）。断るときは AI に返してよい文
pub fn prepare(bytes: &[u8]) -> Result<Prepared, String> {
    if bytes.is_empty() {
        return Err("画像が空です（何も出していません）。".to_owned());
    }
    if bytes.len() as u64 > MAX_INPUT_BYTES {
        return Err(too_large());
    }
    if looks_like_svg(bytes) {
        return Err("SVG は受けません（中にスクリプトを持てるため）。PNG・JPEG・WebP にした画像を渡してください（何も出していません）。".to_owned());
    }
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| unreadable())?;
    let kind = match reader.format() {
        Some(ImageFormat::Png) => "PNG",
        Some(ImageFormat::Jpeg) => "JPEG",
        Some(ImageFormat::WebP) => "WebP",
        Some(ImageFormat::Gif) => {
            return Err("GIF は受けません。PNG・JPEG・WebP にした画像を渡してください（何も出していません）。".to_owned())
        }
        _ => {
            return Err("受けられるのは PNG・JPEG・WebP の画像だけです（SVG・GIF・HEIC・PDF などは受けません）。何も出していません。".to_owned())
        }
    };
    let mut reader = reader;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_INPUT_SIDE);
    limits.max_image_height = Some(MAX_INPUT_SIDE);
    limits.max_alloc = Some(320 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| decode_error(&e))?;
    let orientation = decoder.orientation().ok();
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| decode_error(&e))?;
    let (sw, sh) = (img.width(), img.height());
    if sw < MIN_INPUT_SIDE || sh < MIN_INPUT_SIDE {
        return Err(format!(
            "画像が小さすぎます（縦横 {MIN_INPUT_SIDE} 画素以上）。何も出していません。"
        ));
    }
    if let Some(o) = orientation {
        img.apply_orientation(o);
    }
    let alpha = img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p[3] < 255);
    let mut side = MAX_SIDE;
    loop {
        let fitted = if img.width() > side || img.height() > side {
            img.resize(side, side, FilterType::CatmullRom)
        } else {
            img.clone()
        };
        let (w, h) = (fitted.width().max(1), fitted.height().max(1));
        let mut out = Vec::new();
        let mime = if alpha {
            let rgba = fitted.to_rgba8();
            WebPEncoder::new_lossless(&mut out)
                .encode(rgba.as_raw(), w, h, ExtendedColorType::Rgba8)
                .map_err(|_| unreadable())?;
            "image/webp"
        } else {
            let rgb = fitted.to_rgb8();
            JpegEncoder::new_with_quality(&mut out, 85)
                .encode(rgb.as_raw(), w, h, ExtendedColorType::Rgb8)
                .map_err(|_| unreadable())?;
            "image/jpeg"
        };
        if out.len() <= MAX_OUTPUT_BYTES {
            if w < 16 || h < 16 {
                return Err("画像が細長すぎます（縮めると縦か横が 16 画素より小さくなります）。何も出していません。".to_owned());
            }
            return Ok(Prepared {
                mime,
                width: w,
                height: h,
                data: out,
                source: (kind, sw, sh),
            });
        }
        side = side * 4 / 5;
        if side < 240 {
            return Err("画像を縮めても 400KB に収まりませんでした。FP にもっと単純な画像を用意してもらってください（何も出していません）。".to_owned());
        }
    }
}

fn unreadable() -> String {
    "画像を読めませんでした（壊れているか、PNG・JPEG・WebP ではありません）。何も出していません。"
        .to_owned()
}

fn decode_error(e: &image::ImageError) -> String {
    match e {
        image::ImageError::Limits(_) => {
            format!("画像が大きすぎます（縦横 {MAX_INPUT_SIDE} 画素まで）。何も出していません。")
        }
        _ => unreadable(),
    }
}

/// アプリへ渡す案の1件（画像）
pub fn image_change(key: &str, p: &Prepared, note: Option<&str>) -> Value {
    let mut v = json!({
        "key": key,
        "image": {
            "mime": p.mime,
            "width": p.width,
            "height": p.height,
            "data": base64::engine::general_purpose::STANDARD.encode(&p.data),
        },
    });
    if let Some(n) = note.map(str::trim).filter(|n| !n.is_empty()) {
        v["note"] = json!(n);
    }
    v
}

/// 一覧の答え（アプリから読めた差し替えの状態を添える。読めなければ replaced は null）
pub fn list_answer(app: Option<&Value>) -> Value {
    let office = app.and_then(|v| v.get("office")).filter(|v| v.is_object());
    let pending = app.and_then(|v| v.get("pending"));
    let items: Vec<Value> = ARTS
        .iter()
        .map(|(k, l)| {
            let mut v = json!({ "key": k, "name": l });
            match office {
                Some(o) => {
                    let got = o.get(*k);
                    v["replaced"] = json!(got.is_some());
                    if let Some(at) = got.and_then(|g| g.get("updatedAt")) {
                        v["replacedAt"] = at.clone();
                    }
                }
                None => v["replaced"] = Value::Null,
            }
            if let Some(n) = pending.and_then(|p| p.get(*k)).and_then(Value::as_u64) {
                v["pending"] = json!(n);
            }
            if let Some(a) = also_of(k) {
                v["also"] = json!(a);
            }
            v
        })
        .collect();
    let mut out = json!({
        "format": "illustrations@1",
        "items": items,
        "accepts": {
            "types": ["PNG", "JPEG", "WebP"],
            "maxBytes": MAX_INPUT_BYTES,
            "maxSide": MAX_INPUT_SIDE,
            "savedSide": MAX_SIDE,
            "note": "SVG・GIF は受けません。アプリに出す前に、長い辺 1200 画素までに縮め、JPEG（透明な所があれば WebP）に整え直します。絵の所は横長（だいたい 16:9〜3:2）で、はみ出す所は切れます。白い背景の絵は、入力項目の色が薄く重なって見えます",
        },
        "howToReplace": "FP に頼まれたときだけ、propose_illustration に key と画像（path＝この PC のファイルの場所、または image_base64）を渡すと、アプリの「挿絵の差し替えの確認画面」に案が出ます。FP が今の絵と並べて確認し、「反映する」を押したときだけ変わります。最初の絵に戻すときは propose_illustration_reset（keys か all）。アプリの画面には差し替えの操作はありません",
    });
    if office.is_none() {
        out["appNote"] = json!("アプリが起動していないか AI接続がオフのため、差し替えてあるかは分かりません（replaced は null）。");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage, Rgba, RgbaImage};

    fn png_of(img: &DynamicImage) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        img.write_to(&mut out, ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn shrinks_opaque_images_to_jpeg() {
        let img = DynamicImage::ImageRgb8(RgbImage::from_fn(1500, 900, |x, y| {
            Rgb([(x % 256) as u8, (y % 256) as u8, 120])
        }));
        let p = prepare(&png_of(&img)).unwrap();
        assert_eq!(p.mime, "image/jpeg");
        assert_eq!((p.width, p.height), (1200, 720));
        assert_eq!(p.source, ("PNG", 1500, 900));
        assert!(p.data.len() <= MAX_OUTPUT_BYTES);
        assert!(p.data.starts_with(&[0xff, 0xd8, 0xff]));
    }

    #[test]
    fn keeps_transparency_as_webp_and_does_not_enlarge() {
        let img = DynamicImage::ImageRgba8(RgbaImage::from_fn(300, 200, |x, _| {
            Rgba([200, 80, 40, if x < 150 { 0 } else { 255 }])
        }));
        let p = prepare(&png_of(&img)).unwrap();
        assert_eq!(p.mime, "image/webp");
        assert_eq!((p.width, p.height), (300, 200));
        assert_eq!(&p.data[..4], b"RIFF");
    }

    #[test]
    fn refuses_svg_gif_tiny_and_broken() {
        let svg = br#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#;
        assert!(prepare(svg).unwrap_err().contains("SVG"));
        assert!(prepare(b"GIF89a\x10\x00\x10\x00\x00\x00\x00")
            .unwrap_err()
            .contains("GIF"));
        let tiny = DynamicImage::ImageRgb8(RgbImage::new(20, 20));
        assert!(prepare(&png_of(&tiny)).unwrap_err().contains("小さすぎ"));
        let mut broken = png_of(&DynamicImage::ImageRgb8(RgbImage::new(64, 64)));
        broken.truncate(40);
        assert!(prepare(&broken).unwrap_err().contains("読めません"));
        assert!(prepare(b"%PDF-1.7")
            .unwrap_err()
            .contains("PNG・JPEG・WebP"));
    }

    #[test]
    fn reads_paths_and_base64() {
        let dir = std::env::temp_dir().join(format!("illust-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.png");
        let bytes = png_of(&DynamicImage::ImageRgb8(RgbImage::new(64, 48)));
        std::fs::write(&f, &bytes).unwrap();
        assert_eq!(read_source(Some(f.to_str().unwrap()), None).unwrap(), bytes);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        assert_eq!(read_source(None, Some(&b64)).unwrap(), bytes);
        assert_eq!(
            read_source(None, Some(&format!("data:image/png;base64,{b64}"))).unwrap(),
            bytes
        );
        assert!(read_source(Some("a.png"), None)
            .unwrap_err()
            .contains("絶対パス"));
        assert!(read_source(Some("https://example.com/a.png"), None)
            .unwrap_err()
            .contains("URL"));
        assert!(read_source(Some(dir.to_str().unwrap()), None)
            .unwrap_err()
            .contains("ファイルではありません"));
        assert!(read_source(Some(f.to_str().unwrap()), Some(&b64))
            .unwrap_err()
            .contains("どちらか1つ"));
        assert!(read_source(None, None).unwrap_err().contains("どちらか1つ"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unknown_keys_suggest_by_name() {
        let m = unknown_key_message("住まい");
        assert!(m.contains("housing（住まい・ローン）のことですか"), "{m}");
        assert!(unknown_key_message("xyz").contains("list_illustrations"));
    }
}
