//! 入力のホームの入力項目の挿絵の差し替えの案（接続口の道具 `propose_illustration`・`propose_illustration_reset`。0285）。
//!
//! - AI が出した「この入力項目の挿絵をこの画像にする」「同梱の絵に戻す」の案を、アプリのメモリの中に承認待ちで置くだけ。事務所データは
//!   変えない。FP が「挿絵の差し替えの確認画面」で今の絵と案の絵を並べて見て、「反映する」を押したときだけ、アプリ本体が事務所データに書く
//!   （`household_store::illustrations`）。アプリを閉じる・AI接続をオフにすると、判断していない案は消える。
//! - ここでは形の外側を確認する: 絵の鍵（[`ARTS`]。画面の `Art` と同じ18件）・同じ鍵が2回無いこと・画像の種類（PNG・JPEG・WebP）と
//!   base64 の文字・大きさ（[`MAX_IMAGE_BYTES`]）・縦横の画素の範囲・種類の印が種類と合うこと・理由の長さ。画像を絵にできるかは、
//!   アプリ本体が反映する前に画像の部品で読んで確認する。
//! - 世帯を渡していなくてよい（事務所の見た目の設定で、世帯の中身ではない。AIに渡した記録にも残さない）。画像の中身は外に送らない。

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::households::clean_line;

/// 入力項目の絵の鍵と、その絵を使う入力項目の標準の名前（画面の `Art`。app/src/workspace/input/illustrations.ts の `ILLUSTRATIONS` と
/// 入力項目の名前〔stageOrder.ts の `STAGE_ORDER`〕と同じ。画面のテストで確認する）。名前は事務所が画面の文を変えていると違うことがある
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

/// 受け付ける画像の種類（SVG は中にスクリプトを持てるので受けない。0016）
pub const MIMES: [&str; 3] = ["image/png", "image/jpeg", "image/webp"];
/// 1枚の画像のバイトの上限（接続口が縮めた後の大きさ。household_store::illustrations::ILLUSTRATION_MAX_BYTES と同じ）
pub const MAX_IMAGE_BYTES: usize = 400 * 1024;
/// 縦・横の画素の上限と下限（household_store::illustrations と同じ）
pub const MAX_SIDE: u32 = 1600;
pub const MIN_SIDE: u32 = 16;
/// 承認待ちにしておける案の数（1枚ずつ届くので、18枚を一度に頼まれても置けるように）
pub const MAX_PENDING: usize = 20;
/// AI が書いた理由の長さの上限（文字）
pub const MAX_NOTE_CHARS: usize = 200;

/// 差し替える画像（AI接続口が縮めて整えた物）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IllustrationImage {
    pub mime: String,
    pub width: u32,
    pub height: u32,
    /// 画像のバイト（base64 の文字。画面へもこの形で渡す）
    pub data: String,
}

/// 1つの入力項目の絵の案
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IllustrationChange {
    /// 絵の鍵（[`ARTS`]）
    pub key: String,
    /// 差し替える画像。None なら同梱の絵に戻す
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<IllustrationImage>,
    /// AI が書いた理由（信用しない文章。画面は文字のまま出す）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// 承認待ちの案（1回に1つか何か所か）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IllustrationCandidate {
    pub candidate_id: String,
    pub received_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector: Option<String>,
    pub changes: Vec<IllustrationChange>,
}

/// 絵の鍵があるか
pub fn known_key(key: &str) -> bool {
    ARTS.iter().any(|(k, _)| *k == key)
}

/// 標準の名前（無ければ鍵のまま）
pub fn label_of(key: &str) -> &str {
    ARTS.iter()
        .find(|(k, _)| *k == key)
        .map(|(_, l)| *l)
        .unwrap_or(key)
}

/// 種類の印が種類と合うか（中身の見出しは本体が反映する前に確認する）
fn magic_matches(mime: &str, b: &[u8]) -> bool {
    match mime {
        "image/png" => b.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        "image/jpeg" => b.starts_with(&[0xff, 0xd8, 0xff]),
        "image/webp" => b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP",
        _ => false,
    }
}

fn image_of(v: &Value, key: &str) -> Result<IllustrationImage, String> {
    let Value::Object(m) = v else {
        return Err(format!(
            "{key} の image は物（mime・width・height・data）で書いてください。"
        ));
    };
    if let Some(k) = m
        .keys()
        .find(|k| !["mime", "width", "height", "data"].contains(&k.as_str()))
    {
        return Err(format!("{key} の image に知らない欄 {k} があります。"));
    }
    let mime = m.get("mime").and_then(Value::as_str).unwrap_or("");
    if !MIMES.contains(&mime) {
        return Err(format!(
            "{key} の画像の種類は PNG・JPEG・WebP だけです（SVG・GIF などは受けません）。"
        ));
    }
    let side = |n: &str| {
        m.get(n)
            .and_then(Value::as_u64)
            .and_then(|x| u32::try_from(x).ok())
            .filter(|x| (MIN_SIDE..=MAX_SIDE).contains(x))
    };
    let (Some(width), Some(height)) = (side("width"), side("height")) else {
        return Err(format!(
            "{key} の画像の縦横は {MIN_SIDE}〜{MAX_SIDE} 画素です。"
        ));
    };
    let data = m.get("data").and_then(Value::as_str).unwrap_or("");
    // base64 の文字の長さで先に大きさを見る（大きな文字を読み解かない）
    if data.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 + 4 {
        return Err(format!(
            "{key} の画像が大きすぎます（{}KB まで）。",
            MAX_IMAGE_BYTES / 1024
        ));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| format!("{key} の画像の data を base64 として読めません。"))?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err(format!(
            "{key} の画像が空か、大きすぎます（{}KB まで）。",
            MAX_IMAGE_BYTES / 1024
        ));
    }
    if !magic_matches(mime, &bytes) {
        return Err(format!("{key} の画像の中身が {mime} ではありません。"));
    }
    Ok(IllustrationImage {
        mime: mime.to_owned(),
        width,
        height,
        data: data.to_owned(),
    })
}

/// 届いた案の形の外側を確認して読む（`{ changes: [{ key, image?, reset?, note? }] }`）。理由は AI に返してよい文
pub fn validate(proposal: &Value) -> Result<Vec<IllustrationChange>, String> {
    let Some(list) = proposal.get("changes").and_then(Value::as_array) else {
        return Err("changes（差し替える入力項目の並び）がありません。".to_owned());
    };
    if list.is_empty() || list.len() > ARTS.len() {
        return Err(format!(
            "changes は1〜{}件です（何も出していません）。",
            ARTS.len()
        ));
    }
    let mut out: Vec<IllustrationChange> = Vec::new();
    for c in list {
        let Value::Object(m) = c else {
            return Err(
                "changes の1件は物（key・image か reset・note）で書いてください。".to_owned(),
            );
        };
        if let Some(k) = m
            .keys()
            .find(|k| !["key", "image", "reset", "note"].contains(&k.as_str()))
        {
            return Err(format!("changes に知らない欄 {k} があります。"));
        }
        let key = m.get("key").and_then(Value::as_str).unwrap_or("");
        if !known_key(key) {
            return Err(format!("知らない絵の鍵です: {key}"));
        }
        if out.iter().any(|x| x.key == key) {
            return Err(format!("同じ入力項目（{key}）が2回あります。"));
        }
        let reset = m.get("reset").and_then(Value::as_bool) == Some(true);
        let image = match (m.get("image"), reset) {
            (Some(v), false) => Some(image_of(v, key)?),
            (None, true) => None,
            _ => {
                return Err(format!(
                    "{key} は image（差し替える画像）か reset: true（同梱の絵に戻す）のどちらか1つを書いてください。"
                ))
            }
        };
        let note = match m.get("note") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => {
                let t = clean_line(s);
                if t.chars().count() > MAX_NOTE_CHARS {
                    return Err(format!("note は{MAX_NOTE_CHARS}文字までです。"));
                }
                (!t.is_empty()).then_some(t)
            }
            Some(_) => return Err("note は文字で書いてください。".to_owned()),
        };
        out.push(IllustrationChange {
            key: key.to_owned(),
            image,
            note,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn png() -> String {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        b.extend_from_slice(&[0; 40]);
        base64::engine::general_purpose::STANDARD.encode(b)
    }

    #[test]
    fn reads_images_and_resets() {
        let v = json!({ "changes": [
            { "key": "housing", "image": { "mime": "image/png", "width": 1200, "height": 800, "data": png() }, "note": " 事務所の写真\n" },
            { "key": "car", "reset": true },
        ]});
        let got = validate(&v).unwrap();
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].key, "housing");
        assert_eq!(got[0].note.as_deref(), Some("事務所の写真"));
        assert_eq!(got[0].image.as_ref().unwrap().width, 1200);
        assert_eq!(got[1].image, None);
    }

    #[test]
    fn refuses_outside_shapes() {
        let img = json!({ "mime": "image/png", "width": 100, "height": 100, "data": png() });
        let svg = base64::engine::general_purpose::STANDARD.encode(b"<svg/>");
        let big = base64::engine::general_purpose::STANDARD.encode(vec![0u8; MAX_IMAGE_BYTES + 1]);
        for (bad, want) in [
            (json!({}), "changes"),
            (json!({ "changes": [] }), "1〜18件"),
            (
                json!({ "changes": [{ "key": "house", "image": img }] }),
                "知らない絵の鍵",
            ),
            (
                json!({ "changes": [{ "key": "car", "reset": true }, { "key": "car", "reset": true }] }),
                "2回",
            ),
            (json!({ "changes": [{ "key": "car" }] }), "どちらか1つ"),
            (
                json!({ "changes": [{ "key": "car", "image": img, "reset": true }] }),
                "どちらか1つ",
            ),
            (
                json!({ "changes": [{ "key": "car", "image": img, "path": "/etc/passwd" }] }),
                "知らない欄 path",
            ),
            (
                json!({ "changes": [{ "key": "car", "image": { "mime": "image/svg+xml", "width": 100, "height": 100, "data": svg } }] }),
                "PNG・JPEG・WebP",
            ),
            (
                json!({ "changes": [{ "key": "car", "image": { "mime": "image/png", "width": 100, "height": 100, "data": svg } }] }),
                "image/png ではありません",
            ),
            (
                json!({ "changes": [{ "key": "car", "image": { "mime": "image/png", "width": 4000, "height": 100, "data": png() } }] }),
                "縦横",
            ),
            (
                json!({ "changes": [{ "key": "car", "image": { "mime": "image/png", "width": 100, "height": 100, "data": big } }] }),
                "大きすぎ",
            ),
            (
                json!({ "changes": [{ "key": "car", "image": { "mime": "image/png", "width": 100, "height": 100, "data": "%%%" } }] }),
                "base64",
            ),
            (
                json!({ "changes": [{ "key": "car", "reset": true, "note": "あ".repeat(201) }] }),
                "200文字",
            ),
        ] {
            let e = validate(&bad).unwrap_err();
            assert!(e.contains(want), "{bad}: {e}");
        }
    }

    #[test]
    fn limits_match_the_store() {
        assert_eq!(MAX_IMAGE_BYTES, 400 * 1024);
        assert_eq!((MIN_SIDE, MAX_SIDE), (16, 1600));
        assert_eq!(label_of("housing"), "住まい・ローン");
    }
}
