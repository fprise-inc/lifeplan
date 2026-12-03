//! 合算BS（経営者個人と会社のバランスシート）を AI接続口に渡すときの決まり（get_combined_bs。0264）。読むだけで、何も書かない。
//!
//! - 出す条件は画面と同じ（0107・0110・0114 の7）: 機能を有効にするコード（機能 `combinedBs`）が今使えて、事務所の設定の印
//!   （`defaults.features.combinedBs`）が付いていて、役員として働く人のいる世帯で、会社の数字を入れたときだけ。条件は、画面が出すかを
//!   決めるのと同じ順（コード → 印 → 世帯の条件 → 会社の数字）で見て、最初に満たさなかった理由を1つ返す
//! - コード・印の状態は、事務所の既定値の見せ方だけの欄（`display::office_display_of` の `features.combinedBs` と `featureCodes`）から読む
//! - 会社の数字は、世帯ファイルの拡張領域 `ext["ext.official.combinedBs"]` の値を、数・真偽・短い英数字の文字（基準日の年月・段階の鍵）と
//!   その入れ物だけにして持つ（人が書いた文章が入る経路を作らない）。科目の確認（束の宣言どおりか）は、接続口が画面と同じ関数で行う
//! - 会社の数字は世帯の物の ID を含まないので、仮の ID に置き換えるものは無い

use serde_json::{Map, Value};

/// 同梱の公式の拡張の入力欄の値の置き場所（束の `fields/company.json` の key。0114 の3）
pub const COMBINED_KEY: &str = "ext.official.combinedBs";

/// 機能を有効にするコードの機能の名前（束のマニフェストの `activation.feature`。0110）
pub const COMBINED_FEATURE: &str = "combinedBs";

/// 合算BS の読み取りで「AIと共有した記録」に残す項目（縮約版の項目の後ろに足す）
pub const COMBINED_FIELDS: [&str; 1] = ["combinedBs.company"];

/// 合算BS を読めるか・読めない理由
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CombinedState {
    /// 読める（会社の数字を渡す）
    Available,
    /// この事務所では使っていない（機能を有効にするコードが無い・期限切れ・止めた。コードを持たない FP に、コードのことは出さない）
    NotUsed,
    /// コードは使えるが、事務所の設定の印が付いていない
    OfficeOff,
    /// 役員として働く人のいない世帯
    NoExecutive,
    /// 会社の数字が入っていない
    NoCompany,
    /// 今は出す条件を満たすが、FP が世帯を AI に渡した時には満たしていなかった（渡した後に会社の数字を入れた・事務所の印を付けた）。
    /// FP が渡すときに「会社の数字も渡す」と知らされていないので、取り消して渡し直すまで読ませない（0274）
    ChangedAfterShare,
}

impl CombinedState {
    pub fn name(self) -> &'static str {
        match self {
            CombinedState::Available => "available",
            CombinedState::NotUsed => "notUsed",
            CombinedState::OfficeOff => "officeOff",
            CombinedState::NoExecutive => "noExecutive",
            CombinedState::NoCompany => "noCompany",
            CombinedState::ChangedAfterShare => "changedAfterShare",
        }
    }
}

/// 事務所の側の条件（コードと印）。`office` は事務所の既定値の見せ方だけの欄（`display::office_display_of` の答え。読めなければ null）
pub fn office_gate(office: &Value) -> CombinedState {
    let code = office["featureCodes"]
        .as_array()
        .is_some_and(|a| a.iter().any(|f| f.as_str() == Some(COMBINED_FEATURE)));
    if !code {
        return CombinedState::NotUsed;
    }
    if office["features"][COMBINED_FEATURE].as_bool() != Some(true) {
        return CombinedState::OfficeOff;
    }
    CombinedState::Available
}

/// 役員として働く人がいる世帯か（画面の `input/officer.ts` の hasExecutive と同じ: 働き方の期間の type が executive の、世帯の中の人）
pub fn has_executive(input: &Value) -> bool {
    let h = &input["household"];
    let ids: Vec<&str> = h["employmentPeriods"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["type"].as_str() == Some("executive"))
        .filter_map(|p| p["member"].as_str())
        .collect();
    h["members"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|m| m["outside"].is_null() && m["id"].as_str().is_some_and(|id| ids.contains(&id)))
}

/// 会社の数字を入れたか（科目の額が1つでも0でない。束の hasCompanyAmounts と同じ）
pub fn has_company_amounts(company: &Value) -> bool {
    company["amounts"]
        .as_object()
        .is_some_and(|m| m.values().any(|v| v.as_f64().is_some_and(|x| x != 0.0)))
}

/// 世帯の側まで含めた条件（事務所の条件 → 役員 → 会社の数字の順）
pub fn state_of(office: CombinedState, input: &Value, company: Option<&Value>) -> CombinedState {
    if office != CombinedState::Available {
        return office;
    }
    if !has_executive(input) {
        return CombinedState::NoExecutive;
    }
    if !company.is_some_and(has_company_amounts) {
        return CombinedState::NoCompany;
    }
    CombinedState::Available
}

/// 文字の上限（基準日の年月・段階の鍵だけ）
const MAX_TEXT: usize = 20;
const MAX_KEYS: usize = 60;
const MAX_DEPTH: usize = 3;

fn plain(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|c| (0x21..=0x7e).contains(&c))
}

/// 値を、数・真偽・null・短い英数字の文字と入れ物だけにする（ほかは落とす。並びは持たない）
fn clean(v: &Value, depth: usize) -> Option<Value> {
    match v {
        Value::Null | Value::Bool(_) | Value::Number(_) => Some(v.clone()),
        Value::String(s) => plain(s, MAX_TEXT).then(|| v.clone()),
        Value::Object(m) if depth < MAX_DEPTH => Some(Value::Object(
            m.iter()
                .filter(|(k, _)| plain(k, 40))
                .take(MAX_KEYS)
                .filter_map(|(k, x)| clean(x, depth + 1).map(|x| (k.clone(), x)))
                .collect(),
        )),
        _ => None,
    }
}

/// 世帯ファイルの本文から、会社の数字（拡張領域の合算BS の値）を切り出す。無ければ None
pub fn company_of(body: &Map<String, Value>) -> Option<Value> {
    let v = body.get("ext")?.get(COMBINED_KEY)?;
    if !v.is_object() {
        return None;
    }
    clean(v, 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn office(codes: &[&str], on: bool) -> Value {
        json!({ "features": { "combinedBs": on }, "featureCodes": codes })
    }

    fn input(executive: bool, outside: bool) -> Value {
        let mut m = json!({ "id": "m1", "kind": "self" });
        if outside {
            m["outside"] = json!({ "kind": "parent" });
        }
        json!({ "household": {
            "members": [m],
            "employmentPeriods": [{ "member": "m1", "type": if executive { "executive" } else { "employee" } }],
        } })
    }

    #[test]
    fn office_gate_checks_the_code_before_the_mark() {
        assert_eq!(
            office_gate(&office(&["combinedBs"], true)),
            CombinedState::Available
        );
        assert_eq!(
            office_gate(&office(&["combinedBs"], false)),
            CombinedState::OfficeOff
        );
        // コードが無ければ、印が付いていても「使っていない」（コードのことは出さない）
        assert_eq!(office_gate(&office(&[], true)), CombinedState::NotUsed);
        assert_eq!(
            office_gate(&office(&["other"], true)),
            CombinedState::NotUsed
        );
        assert_eq!(office_gate(&Value::Null), CombinedState::NotUsed);
    }

    #[test]
    fn household_conditions_follow_the_screen() {
        let company = json!({ "amounts": { "cash": 1_000_000 } });
        let on = CombinedState::Available;
        assert_eq!(
            state_of(on, &input(true, false), Some(&company)),
            CombinedState::Available
        );
        assert_eq!(
            state_of(on, &input(false, false), Some(&company)),
            CombinedState::NoExecutive
        );
        // 世帯の外の人（親など）が役員でも、世帯の条件に当たらない
        assert_eq!(
            state_of(on, &input(true, true), Some(&company)),
            CombinedState::NoExecutive
        );
        assert_eq!(
            state_of(on, &input(true, false), None),
            CombinedState::NoCompany
        );
        // 額がすべて0・基準日だけ・段階だけは「入れていない」
        for c in [
            json!({ "amounts": { "cash": 0 } }),
            json!({ "asOf": "2026-09" }),
            json!({ "stage": "mature", "amounts": {} }),
        ] {
            assert_eq!(
                state_of(on, &input(true, false), Some(&c)),
                CombinedState::NoCompany,
                "{c}"
            );
        }
        // 剰余金だけ（マイナス）でも入れたとみる
        let neg = json!({ "amounts": { "retained": -3_000_000 } });
        assert_eq!(
            state_of(on, &input(true, false), Some(&neg)),
            CombinedState::Available
        );
        // 事務所の条件が先
        assert_eq!(
            state_of(CombinedState::NotUsed, &input(false, false), None),
            CombinedState::NotUsed
        );
        assert_eq!(
            state_of(
                CombinedState::OfficeOff,
                &input(true, false),
                Some(&company)
            ),
            CombinedState::OfficeOff
        );
    }

    #[test]
    fn company_keeps_only_numbers_and_short_codes() {
        let body = json!({ "ext": { COMBINED_KEY: {
            "asOf": "2026-09", "stage": "mature", "useRestated": true, "ownerMonthly": null,
            "amounts": { "cash": 67_000_000, "retained": -1, "memo": "会社のメモ" },
            "restated": { "land": 30_000_000 },
            "note": "社長の田中さんから聞いた",
            "list": [1, 2],
        }, "ext.other.x": { "a": 1 } } });
        let c = company_of(body.as_object().unwrap()).unwrap();
        assert_eq!(c["asOf"], "2026-09");
        assert_eq!(c["stage"], "mature");
        assert_eq!(c["amounts"], json!({ "cash": 67_000_000, "retained": -1 }));
        assert_eq!(c["restated"], json!({ "land": 30_000_000 }));
        assert!(c.get("note").is_none() && c.get("list").is_none());
        assert!(company_of(json!({}).as_object().unwrap()).is_none());
        assert!(company_of(json!({ "ext": { COMBINED_KEY: "x" } }).as_object().unwrap()).is_none());
    }
}
