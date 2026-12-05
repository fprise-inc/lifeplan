//! 事務所の前提条件の既定値と推定の値を AI接続口に渡すときの切り出し（get_office_estimates。0289）。読むだけで、何も書かない。
//!
//! 事務所データの `defaults`（アプリ本体が復号した物）から、次の欄だけを名前で選び、値の形を確認して写す（`office_read_of`）:
//! - 前提条件の既定値: `assumptions`（系列の名前 → 率の文字）・`realEstateValuation`（`landGrowth` は率の文字、`usefulLife` は構造 → 年の整数）・
//!   `assetReturns`（資産の種類 → 率の文字）
//! - 推定の値: `estimates.values`（値ID → 事務所の値 `value`・変えた日 `changedOn`・変えたときの公式の値の版 `officialRev` と値 `officialValue`）と、
//!   推定で埋めない入力欄 `estimates.noFill`
//!
//! 通すのは数・率の文字（10進の数字だけ）・日付・表の段（`upTo`・`amount`・`rate`）と、短い英数字の鍵だけ。人が書いた文章が入る経路を作らない:
//! - FP が書いた推定の根拠の文（`estimates.values.<値ID>.text`）は写さず、書いてあるかの印 `hasText` だけを付ける
//! - 変えたときの公式の出典（`officialSource`。題名の文字）も写さない（今の公式の出典は接続口が自分の写しから読む）
//! - FP顧問料の料金表（`fee`）・必要保障額の数え方・介護・相続の見込み・不動産の評価の割合・表の最後の年齢・資産配分・名前やロゴ・
//!   ヒアリングのひな形・見せ方の設定（`display::office_display_of` の欄）は、ここを通らない（知らない欄も通さない）
//!
//! 計算に添える事務所の推定の値（`registry` の `set_office_estimates`。0184）は別の道で、AI には見せない計算の中だけの値（こちらは根拠の文も持つ）。

use serde_json::{json, Map, Value};

/// 値ID・系列の名前・資産の種類などの鍵の上限（いちばん長い値ID でも 80 文字に満たない）
const MAX_KEY: usize = 120;
/// 率の文字・額の文字の上限
const MAX_NUMBER_TEXT: usize = 24;
/// 事務所の推定の値の数の上限（値ID は数百件）
const MAX_VALUES: usize = 2000;
/// 表の段の数の上限（年齢別の表でも 120 段に満たない）
const MAX_STEPS: usize = 300;
/// 推定で埋めない入力欄・前提条件の鍵の数の上限
const MAX_ITEMS: usize = 200;

/// 印字できる英数字・記号だけの短い鍵か（日本語・空白・改行を含む文字は通さない）
fn plain_key(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_KEY && s.bytes().all(|c| (0x21..=0x7e).contains(&c))
}

/// 10進の数の文字か（符号・数字・小数点だけ。例 "0.015"・"-0.01"）
fn decimal_text(s: &str) -> bool {
    let body = s.strip_prefix('-').unwrap_or(s);
    let mut parts = body.splitn(2, '.');
    let digits = |p: &str| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit());
    s.len() <= MAX_NUMBER_TEXT
        && parts.next().is_some_and(digits)
        && parts.next().is_none_or(digits)
}

/// 日付（YYYY-MM-DD）の形か
fn date_text(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
}

/// 表の段（`upTo` は数か null、`amount` は数、`rate` は10進の数の文字。ほかの欄は落とす）。`upTo` の無い段・形の違う段は None
fn step_of(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let up_to = o.get("upTo")?;
    if !(up_to.is_null() || up_to.is_number()) {
        return None;
    }
    let mut out = Map::new();
    out.insert("upTo".into(), up_to.clone());
    if let Some(a) = o.get("amount").filter(|a| a.is_number()) {
        out.insert("amount".into(), a.clone());
    }
    if let Some(r) = o
        .get("rate")
        .filter(|r| r.as_str().is_some_and(decimal_text))
    {
        out.insert("rate".into(), r.clone());
    }
    Some(Value::Object(out))
}

/// 推定の値の値（数・10進の数の文字・表の段の並び）。形の違う値は None（表は、形の違う段が1つでもあれば表ごと None）
fn estimate_value_of(v: &Value) -> Option<Value> {
    match v {
        Value::Number(_) => Some(v.clone()),
        Value::String(s) => decimal_text(s).then(|| v.clone()),
        Value::Array(a) if a.len() <= MAX_STEPS => a
            .iter()
            .map(step_of)
            .collect::<Option<Vec<Value>>>()
            .map(Value::Array),
        _ => None,
    }
}

/// 事務所の推定の値の1つ（値・変えた日・変えたときの公式の値の版と値・根拠の文があるかの印）。値の無い物・形の違う物は None
fn estimate_of(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let mut out = Map::new();
    out.insert("value".into(), estimate_value_of(o.get("value")?)?);
    if let Some(d) = o
        .get("changedOn")
        .filter(|d| d.as_str().is_some_and(date_text))
    {
        out.insert("changedOn".into(), d.clone());
    }
    if let Some(r) = o.get("officialRev").filter(|r| r.is_i64() || r.is_u64()) {
        out.insert("officialRev".into(), r.clone());
    }
    if let Some(x) = o.get("officialValue").and_then(estimate_value_of) {
        out.insert("officialValue".into(), x);
    }
    // FP が書いた根拠の文は写さない。書いてあるかだけ
    if o.get("text")
        .and_then(Value::as_str)
        .is_some_and(|t| !t.trim().is_empty())
    {
        out.insert("hasText".into(), json!(true));
    }
    Some(Value::Object(out))
}

/// 鍵 → 値の物から、短い英数字の鍵と、keep が通した値だけを写す
fn map_of(
    v: Option<&Value>,
    max: usize,
    keep: impl Fn(&Value) -> Option<Value>,
) -> Map<String, Value> {
    v.and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter(|(k, _)| plain_key(k))
                .filter_map(|(k, x)| keep(x).map(|x| (k.clone(), x)))
                .take(max)
                .collect()
        })
        .unwrap_or_default()
}

fn rate_of(v: &Value) -> Option<Value> {
    v.as_str().is_some_and(decimal_text).then(|| v.clone())
}

/// 事務所データの `defaults` から、前提条件の既定値と推定の値だけを切り出す。
/// 答えは `{ assumptions, realEstateValuation: { landGrowth?, usefulLife }, assetReturns, estimates: { values, noFill } }`（無い欄は空の物）
pub fn office_read_of(defaults: &Value) -> Value {
    let valuation = defaults.get("realEstateValuation");
    let mut real_estate = Map::new();
    if let Some(g) = valuation
        .and_then(|v| v.get("landGrowth"))
        .and_then(rate_of)
    {
        real_estate.insert("landGrowth".into(), g);
    }
    real_estate.insert(
        "usefulLife".into(),
        Value::Object(map_of(
            valuation.and_then(|v| v.get("usefulLife")),
            MAX_ITEMS,
            |x| (x.is_i64() || x.is_u64()).then(|| x.clone()),
        )),
    );
    let estimates = defaults.get("estimates");
    let no_fill: Vec<Value> = estimates
        .and_then(|e| e.get("noFill"))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .filter(|s| plain_key(s))
                .take(MAX_ITEMS)
                .map(|s| json!(s))
                .collect()
        })
        .unwrap_or_default();
    json!({
        "assumptions": map_of(defaults.get("assumptions"), MAX_ITEMS, rate_of),
        "realEstateValuation": real_estate,
        "assetReturns": map_of(defaults.get("assetReturns"), MAX_ITEMS, rate_of),
        "estimates": {
            "values": map_of(estimates.and_then(|e| e.get("values")), MAX_VALUES, estimate_of),
            "noFill": no_fill,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_read_cuts_only_the_premises_and_the_estimates() {
        let defaults = json!({
            "version": 7,
            "assumptions": { "inflation": "0.02", "heldEstateGrowth": "-0.01", "wageGrowth": 0.01, "メモ": "0.01", "note": "年2%で見る" },
            "realEstateValuation": { "landGrowth": "0.005", "usefulLife": { "wood": 30, "rc": 47.5, "steel": "34" }, "memo": "自由な文" },
            "assetReturns": { "equity.global": "0.06", "bond.domestic": "高め" },
            "estimates": {
                "values": {
                    "care.statistics.months": {
                        "value": 60, "text": "当事務所のお客さまの平均（2026年調べ）", "changedOn": "2026-11-02", "officialRev": 2, "officialValue": 55,
                        "officialSource": { "title": "介護の期間の平均", "retrievedAt": "2026-10-09", "reviewed": true }, "memo": "自由な文"
                    },
                    "living.statistics.basicMonthly": {
                        "value": [{ "upTo": 1, "amount": 170000, "note": "自由な文" }, { "upTo": null, "amount": 300000 }],
                        "changedOn": "2026-11-10", "officialRev": 3, "officialValue": [{ "upTo": 1, "amount": 169547 }, { "upTo": null, "amount": 290000 }]
                    },
                    "housing.statistics.mortgageRate.variable": { "value": "0.008", "text": "  ", "changedOn": "2026年11月", "officialRev": "1", "officialValue": "0.006" },
                    "preset.x": { "value": "自由な文", "changedOn": "2026-11-02", "officialRev": 1, "officialValue": 1 },
                    "preset.y": { "value": [{ "upTo": 1, "amount": 1 }, { "amount": 2 }], "changedOn": "2026-11-02" },
                    "値ID": { "value": 1 },
                },
                "noFill": ["livingExpense.monthly", "基本生活費", 3, "engine.care"],
                "memo": "自由な文",
            },
            // 計算の結果を変えるほかの既定値・料金表・見せ方・名前・ヒアリングは通さない
            "protection": { "horizon": { "kind": "age", "age": 90 } },
            "care": { "selfAndSpouse": "fill" }, "inheritLikelihood": "uncertain", "realEstateRatio": "0.7", "endAge": 95,
            "assetMix": [{ "assetClass": "equity.global", "share": "1" }],
            "fee": { "oneTime": 123456, "per": "month", "amount": 9999 },
            "levers": { "shown": ["lever:nisaMonthly"] }, "display": { "result": { "atAge": 90 } }, "features": { "combinedBs": true },
            "branding": { "name": "事務所" }, "hearingTemplates": [{ "name": "x" }], "hearingTopics": ["相談"], "changedOn": "2026-11-01",
            "future": { "x": 1 },
        });
        let v = office_read_of(&defaults);
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(
            keys,
            [
                "assetReturns",
                "assumptions",
                "estimates",
                "realEstateValuation"
            ]
        );
        // 前提条件: 率の文字と年の整数だけ
        assert_eq!(
            v["assumptions"],
            json!({ "inflation": "0.02", "heldEstateGrowth": "-0.01" })
        );
        assert_eq!(
            v["realEstateValuation"],
            json!({ "landGrowth": "0.005", "usefulLife": { "wood": 30 } })
        );
        assert_eq!(v["assetReturns"], json!({ "equity.global": "0.06" }));
        // 推定の値: 値・変えた日・公式の版と値と、根拠の文があるかの印だけ（文・出典の題名・知らない欄は写さない）
        assert_eq!(
            v["estimates"]["values"]["care.statistics.months"],
            json!({ "value": 60, "changedOn": "2026-11-02", "officialRev": 2, "officialValue": 55, "hasText": true })
        );
        assert_eq!(
            v["estimates"]["values"]["living.statistics.basicMonthly"],
            json!({
                "value": [{ "upTo": 1, "amount": 170000 }, { "upTo": null, "amount": 300000 }],
                "changedOn": "2026-11-10", "officialRev": 3,
                "officialValue": [{ "upTo": 1, "amount": 169547 }, { "upTo": null, "amount": 290000 }]
            })
        );
        // 形の違う日付・版は写さない（接続口の読み方が、画面と同じくその値を読まない）。空白だけの文は書いていない扱い
        assert_eq!(
            v["estimates"]["values"]["housing.statistics.mortgageRate.variable"],
            json!({ "value": "0.008", "officialValue": "0.006" })
        );
        // 文字の値・段の形の違う表・日本語の鍵は落とす
        let values = v["estimates"]["values"].as_object().unwrap();
        assert_eq!(values.len(), 3, "{values:?}");
        assert_eq!(
            v["estimates"]["noFill"],
            json!(["livingExpense.monthly", "engine.care"])
        );
        let text = v.to_string();
        for leaked in [
            "当事務所",
            "自由な文",
            "介護の期間の平均",
            "年2%",
            "高め",
            "123456",
            "9999",
            "事務所",
            "相談",
            "uncertain",
            "lever:",
            "combinedBs",
            "future",
            "0.7",
        ] {
            assert!(!text.contains(leaked), "{leaked}: {text}");
        }
    }

    #[test]
    fn office_read_of_empty_or_broken_defaults_is_empty() {
        let empty = json!({
            "assumptions": {}, "realEstateValuation": { "usefulLife": {} }, "assetReturns": {},
            "estimates": { "values": {}, "noFill": [] },
        });
        assert_eq!(office_read_of(&json!({})), empty);
        assert_eq!(office_read_of(&Value::Null), empty);
        assert_eq!(
            office_read_of(&json!({
                "assumptions": "x", "realEstateValuation": [1], "assetReturns": 3,
                "estimates": { "values": [1, 2], "noFill": "livingExpense.monthly" },
            })),
            empty
        );
    }

    #[test]
    fn number_texts_are_digits_only() {
        for ok in ["0", "0.02", "-0.01", "12", "100.5"] {
            assert!(decimal_text(ok), "{ok}");
        }
        for bad in [
            "",
            "-",
            ".",
            "1.",
            ".5",
            "1e3",
            "0x10",
            " 0.1",
            "0.1 ",
            "1.2.3",
            "--1",
            "１",
            "0.0000000000000000000000001",
        ] {
            assert!(!decimal_text(bad), "{bad}");
        }
        assert!(date_text("2026-11-02"));
        for bad in ["2026-11-2", "2026/11/02", "2026-11-02T00", "abcd-ef-gh"] {
            assert!(!date_text(bad), "{bad}");
        }
    }
}
