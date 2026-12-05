//! 制度の値の参照（`get_regulation_value`）。埋め込んだ制度データのパック（engine/dist/regulation）から、
//! 値・出典・適用期間を返す。計算エンジンの行の選び方（0007 の8: 最新の版で知っている決定済みの行・`appliesTo: null` は同じ条件の次の行の前日まで）に合わせる。
//! 制度の改正案（proposed）の行は返さない。

use crate::engine::assets::PACKS;
use serde_json::{json, Value};
use std::sync::OnceLock;

struct Entry {
    pack_id: String,
    pack_version: String,
    def: Value,
}

fn values() -> &'static Vec<Entry> {
    static V: OnceLock<Vec<Entry>> = OnceLock::new();
    V.get_or_init(|| {
        let mut out = Vec::new();
        for p in PACKS {
            let Ok(pack) = serde_json::from_str::<Value>(p) else {
                continue;
            };
            let pack_id = pack["pack"]["packId"].as_str().unwrap_or("").to_owned();
            let pack_version = pack["pack"]["version"].as_str().unwrap_or("").to_owned();
            for v in pack["values"].as_array().into_iter().flatten() {
                out.push(Entry {
                    pack_id: pack_id.clone(),
                    pack_version: pack_version.clone(),
                    def: v.clone(),
                });
            }
        }
        out
    })
}

/// 前日（YYYY-MM-DD）
fn previous_day(date: &str) -> Option<String> {
    let mut it = date.split('-').map(|s| s.parse::<i64>().ok());
    let (y, m, d) = (it.next()??, it.next()??, it.next()??);
    if d > 1 {
        return Some(format!("{y:04}-{m:02}-{:02}", d - 1));
    }
    let (y2, m2) = if m == 1 { (y - 1, 12) } else { (y, m - 1) };
    let leap = (y2 % 4 == 0 && y2 % 100 != 0) || y2 % 400 == 0;
    let last = match m2 {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    Some(format!("{y2:04}-{m2:02}-{last:02}"))
}

/// その日に当たる行（条件・管轄の組ごとに1つ）
fn entries_on(def: &Value, as_of: &str) -> Vec<Value> {
    let known: Vec<&Value> = def["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|e| e["status"] == "enacted" && e["supersededIn"].is_null())
        .collect();
    let group = |e: &Value| format!("{}|{}", e["conditions"], e["jurisdiction"]);
    let mut out = Vec::new();
    for e in &known {
        let from = e["appliesFrom"].as_str().unwrap_or("");
        let to = match e["appliesTo"].as_str() {
            Some(t) => Some(t.to_owned()),
            None => known
                .iter()
                .filter(|o| group(o) == group(e))
                .filter_map(|o| o["appliesFrom"].as_str())
                .filter(|f| *f > from)
                .min()
                .and_then(previous_day),
        };
        if from <= as_of && to.as_deref().is_none_or(|t| as_of <= t) {
            let sources: Vec<Value> = e["sources"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|s| {
                    json!({
                        "type": s["type"],
                        "url": s.get("url"),
                        "locator": s.get("locator"),
                        "lawNumber": s.get("lawNumber"),
                        "quote": s.get("quote"),
                        "retrievedAt": s.get("retrievedAt"),
                    })
                })
                .collect();
            out.push(json!({
                "value": e["value"],
                "appliesFrom": from,
                "appliesTo": to,
                "conditions": e["conditions"],
                "jurisdiction": e["jurisdiction"],
                "enforcedOn": e.get("enforcedOn"),
                "checked": e["approval"]["method"],
                "sources": sources,
            }));
        }
    }
    out
}

/// IDで1つ引く。無ければ None
pub fn lookup(id: &str, as_of: &str) -> Option<Value> {
    let e = values().iter().find(|e| e.def["id"] == id)?;
    let d = &e.def;
    Some(json!({
        "id": id,
        "title": d["title"],
        "kind": d["kind"],
        "unit": d.get("unit"),
        "rounding": d.get("rounding"),
        "asOf": as_of,
        "pack": { "packId": e.pack_id, "version": e.pack_version },
        "entries": entries_on(d, as_of),
        "hypothetical": hypothetical_hint(&e.pack_id, d),
        "note": "entries はその日に当たる行（条件・管轄ごと）。checked が reviewed なら原本で確認した値、それ以外は確認待ち。値の単位は unit、率は10進の文字列。hypothetical は、calculate・compare・explain_value の hypothetical_regulation（仮の制度の値）でこの値を置き換えられるかと、from の書き方。",
    }))
}

/// 値の定義（題名・単位・基準・行）。無ければ None（仮の制度の値の印と、断る理由の文に使う。0291）
pub fn definition(id: &str) -> Option<&'static Value> {
    values().iter().find(|e| e.def["id"] == id).map(|e| &e.def)
}

/// その日に当たる、条件なし・全国の行の値と適用期間（仮の制度の値の印に添える公式の値。0291）。無ければ None
pub fn official_on(id: &str, date: &str) -> Option<Value> {
    let rows = entries_on(definition(id)?, date);
    let r = rows.first()?;
    Some(
        json!({ "value": r["value"], "appliesFrom": r["appliesFrom"], "appliesTo": r["appliesTo"] }),
    )
}

/// 今の版で知っている決定済みの行
fn known(def: &Value) -> impl Iterator<Item = &Value> {
    def["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|e| e["status"] == "enacted" && e["supersededIn"].is_null())
}

/// 仮の制度の値（0291）で置き換えられない理由（エンジンの誤りの理由と同じ鍵。置き換えられるなら None）。
/// 決まりはエンジン（engine/src/regulation/reader.ts の hypotheticalOf）と同じで、計算するときはエンジンがもう一度確認する
pub fn hypothetical_refusal(pack_id: &str, def: &Value) -> Option<&'static str> {
    if !pack_id.starts_with("regulation.") {
        return Some("notRegulation");
    }
    if def["kind"] != "constant" && def["kind"] != "bracketTable" {
        return Some("kind");
    }
    if def["linkage"] != "none" {
        return Some("linkage");
    }
    if known(def).any(|e| e["conditions"].as_array().is_some_and(|c| !c.is_empty())) {
        return Some("conditions");
    }
    if known(def).any(|e| e["jurisdiction"] != "national") {
        return Some("jurisdiction");
    }
    None
}

/// 仮の制度の値の効き始める日（from）の書き方（値を引く日の決まり basis にそろえる）
pub fn hypothetical_from(def: &Value) -> String {
    let b = &def["basis"];
    let month = |k: &str, dflt: u64| b[k].as_u64().unwrap_or(dflt);
    match b["type"].as_str().unwrap_or("") {
        "incomeYear" => "YYYY-01-01（その年分から。所得の年ごとに引く値）".to_owned(),
        "priorYearIncome" => {
            let m = month("switchMonth", 6);
            format!("YYYY-{m:02}-01（その年度から。{m}月に切り替わる、前の年の所得で決まる値）")
        }
        "fiscalYear" => {
            let m = month("startMonth", 4);
            format!("YYYY-{m:02}-01（その年度から。{m}月に始まる年度ごとに引く値）")
        }
        _ => "YYYY-MM-01（その月から。月ごとに引く値）".to_owned(),
    }
}

/// 仮の制度の値で置き換えられない理由の文
pub fn hypothetical_refusal_text(why: &str) -> &'static str {
    match why {
        "unknown" => "その ID の制度の値はありません（get_regulation_value の query で探せます）",
        "notRegulation" => "制度データ（法令で決まる値）ではありません（統計の目安は、FP の事務所が既定値の画面の「事務所の推定の値」で変えます）",
        "kind" => "定数・段階表でない値（等級表・端数処理・期間の表）は、まだ置き換えられません",
        "linkage" => "賃金・物価の前提で先の年の値を延ばす値（年金額・国民年金保険料など）は、まだ置き換えられません（前提条件の賃金上昇率・物価上昇率を changes で変えて試算してください）",
        "conditions" => "生年月日・性別などの条件ごとに行のある値は、まだ置き換えられません",
        "jurisdiction" => "都道府県・支部ごとの値は、まだ置き換えられません",
        _ => "置き換えられません",
    }
}

/// get_regulation_value の答えに添える、仮の制度の値の案内
fn hypothetical_hint(pack_id: &str, def: &Value) -> Value {
    match hypothetical_refusal(pack_id, def) {
        Some(why) => json!({ "replaceable": false, "reason": hypothetical_refusal_text(why) }),
        None => json!({
            "replaceable": true,
            "from": hypothetical_from(def),
            "value": if def["kind"] == "bracketTable" {
                "entries の value と同じ形（段の数・upTo・段ごとの欄は、公式の行のどれかと同じ。変えるのは amount〔円の整数〕・rate〔10進の文字〕だけ）"
            } else if def["unit"] == "rate" {
                "10進の文字（例 \"0.2\"）"
            } else {
                "0以上の整数（円・年数・月数・回数）"
            },
        }),
    }
}

/// 名前か ID に語を含む値の一覧（名前の短いものから。最大 limit 件）
pub fn search(query: &str, limit: usize) -> Vec<Value> {
    let q = crate::fold::fold(query);
    let mut found: Vec<&Entry> = values()
        .iter()
        .filter(|e| {
            let id = crate::fold::fold(e.def["id"].as_str().unwrap_or(""));
            let title = crate::fold::fold(e.def["title"].as_str().unwrap_or(""));
            q.split_whitespace()
                .all(|w| id.contains(w) || title.contains(w))
        })
        .collect();
    found.sort_by_key(|e| {
        e.def["title"]
            .as_str()
            .map_or(usize::MAX, |t| t.chars().count())
    });
    found
        .into_iter()
        .take(limit)
        .map(|e| json!({ "id": e.def["id"], "title": e.def["title"], "kind": e.def["kind"], "pack": e.pack_id }))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previous_day_works() {
        assert_eq!(previous_day("2026-03-01").as_deref(), Some("2026-02-28"));
        assert_eq!(previous_day("2028-03-01").as_deref(), Some("2028-02-29"));
        assert_eq!(previous_day("2026-01-01").as_deref(), Some("2025-12-31"));
        assert_eq!(previous_day("2026-06-15").as_deref(), Some("2026-06-14"));
    }

    #[test]
    fn finds_values_with_sources() {
        let v = lookup("forestEnvironmentTax.amount", "2026-10-01").unwrap();
        assert_eq!(v["entries"][0]["value"], 1000);
        assert!(v["entries"][0]["sources"]
            .as_array()
            .is_some_and(|s| !s.is_empty()));
        assert!(lookup("no.such.value", "2026-10-01").is_none());
        assert!(!search("森林環境税", 10).is_empty());
    }
}
