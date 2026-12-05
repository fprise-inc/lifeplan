//! 事務所の前提条件の既定値と推定の値（`get_office_estimates`。0289）: 計算の結果に効く事務所の値のうち、前提条件の既定値（物価・賃金・利回り・
//! 不動産の評価・資産の種類ごとの利回り）と、推定の値（空欄・「わからない」を補う統計と目安）・推定で埋めない入力欄を返す（読むだけ）。
//!
//! - 一覧（id・画面と同じ名前・提供元の既定の値・公式の値と出典）は、同梱した画面の表（app/src/connector/officeEstimates.ts。explain.js）から
//!   その場で作る（別の一覧を持たない）。アプリが起動していなくても返せる
//! - 今の値は、アプリ本体が事務所データから名前で選んで切り出した物（数・率の文字・表の段だけ。crates/ai-share の office_read）を、
//!   画面と同じ読み方の関数で読む。接続口の側に読み方を書かない。FP が書いた推定の根拠の文は届かない（書いてあるかの印だけ）
//! - この接続口からは値を変えない（案を出す道具も無い）。FP顧問料の料金表・ほかの既定値は返さない

use crate::engine;
use serde_json::{json, Value};

/// アプリが起動していないときの説明
pub const NOT_RUNNING_NOTE: &str = "アプリが起動していないか、アプリの「AI接続口」がオフなので、事務所の今の値は返せません。一覧（提供元の既定の値・公式の値と出典）だけを返します。今の値は、アプリを起動して AI接続口をオンにしてから、もう一度呼んでください。";

/// アプリの事務所の値を読めたか
pub enum Office {
    /// アプリ本体が切り出した値（事務所データを読めなければ null）
    Running(Value),
    NotRunning,
    /// そのほかの失敗（説明）
    Failed(String),
}

/// 絞り方（道具の引数を確認した後の物）
pub struct Filter {
    pub ids: Vec<String>,
    pub group: Option<String>,
    pub query: Option<String>,
    pub changed_only: bool,
    pub limit: u32,
    pub offset: u32,
}

/// 一覧と今の値を、画面と同じ表・同じ読み方の関数で作る（重いので、呼ぶ側は spawn_blocking の中で）。
/// 戻り値は関数の答え（status: ok・unknownId・unknownGroup）。Err は実行環境の失敗のコード
pub fn read(office: &Office, f: &Filter) -> Result<Value, String> {
    let (running, raw) = match office {
        Office::Running(v) => (true, v.to_string()),
        _ => (false, "null".to_owned()),
    };
    let args = json!({
        "running": running,
        "ids": f.ids,
        "group": f.group,
        "query": f.query,
        "changedOnly": f.changed_only,
        "limit": f.limit,
        "offset": f.offset,
    });
    let out = engine::office_estimates(&raw, &args.to_string())?;
    serde_json::from_str(&out).map_err(|e| e.to_string())
}

/// 答えに、アプリから読めたかの説明を添える
pub fn answer(office: &Office, mut view: Value) -> Value {
    let app = match office {
        Office::Running(v) if v.is_null() => {
            json!({ "status": "running", "message": "アプリは起動していますが、事務所の既定値を読めませんでした（今の値は提供元の既定の値のまま見せます）。" })
        }
        Office::Running(_) => {
            json!({ "status": "running", "message": "アプリの事務所の今の値を、premises の current と estimates の office に入れています（事務所で変えていない推定の値には office がありません）。" })
        }
        Office::NotRunning => json!({ "status": "notRunning", "message": NOT_RUNNING_NOTE }),
        Office::Failed(m) => {
            json!({ "status": "error", "message": format!("アプリから事務所の値を読めませんでした: {m}。一覧（提供元の既定の値・公式の値と出典）だけを返します。") })
        }
    };
    if let Some(o) = view.as_object_mut() {
        o.remove("status");
        let mut out = serde_json::Map::new();
        out.insert("app".into(), app);
        out.append(o);
        return Value::Object(out);
    }
    view
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all() -> Filter {
        Filter {
            ids: vec![],
            group: None,
            query: None,
            changed_only: false,
            limit: 50,
            offset: 0,
        }
    }

    #[test]
    fn the_list_is_built_from_the_bundled_screen_tables() {
        let v = read(&Office::NotRunning, &all()).unwrap();
        assert_eq!(v["status"], "ok");
        let premises = v["premises"].as_array().unwrap();
        assert!(premises.len() >= 20, "{}", premises.len());
        let inflation = premises.iter().find(|p| p["id"] == "inflation").unwrap();
        assert_eq!(inflation["label"], "物価上昇率（年）");
        assert!(inflation.get("current").is_none());
        assert!(v["estimateGroups"].as_array().unwrap().len() >= 8);
        let a = answer(&Office::NotRunning, v);
        assert_eq!(a["app"]["status"], "notRunning");
        assert!(a.get("status").is_none());
        // 事務所の値: 起動していれば今の値が付く
        let office = Office::Running(json!({ "assumptions": { "inflation": "0.02" } }));
        let v = read(&office, &all()).unwrap();
        let inflation = v["premises"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == "inflation")
            .unwrap()
            .clone();
        assert_eq!(
            inflation["current"],
            json!({ "value": "0.02", "text": "2%", "decided": true })
        );
    }
}
