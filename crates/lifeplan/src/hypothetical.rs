//! 仮の制度の値（0291）。「基礎控除が○万円になったら」「厚生年金の料率が○%になったら」のように、制度の値を、効き始める日から先だけ
//! 仮の値に置き換えて計算する（calculate・compare・explain_value・chart・table の `hypothetical_regulation`）。
//!
//! - 仮の値は、計算の入力（世帯の入力）には入れず、計算エンジンの呼び出しの選択肢として渡す（engine.rs）。入力に入らないので、
//!   プランの候補・書類の候補・新しい世帯の候補・渡された世帯のどれにも持ち込まれない。アプリの画面・提案書・持ち帰り用のレポートの
//!   計算には入らない
//! - 置き換えられる値と形の確認は計算エンジンがする（engine/src/regulation/reader.ts）。ここでは、引数を選択肢の形に直し、エンジンが
//!   断ったときの理由の文を作り、答えに付ける印（どの値を・公式の値と仮の値・いつから）を作る
//! - 答えには、仮の値で計算したことを必ず付ける（`hypotheticalRegulation`）。法令で決まった値ではない

use crate::regulation;
use rmcp::schemars;
use serde::Deserialize;
use serde_json::{json, Map, Value};

/// 1回の計算で置き換えられる値の数（エンジンの上限と同じ）
pub const MAX_VALUES: usize = 50;

/// 入力（input）の中に書かれたときの欄の名前（エンジンの選択肢の名前。入力には書けない）
pub const INPUT_KEY: &str = "hypotheticalRegulation";

/// エンジンの見出しの知らせ（仮の制度の値で計算した。ids は値ID と効き始める日）
const NOTICE: &str = "N_REGULATION_HYPOTHETICAL";

/// 答えに付ける印の説明
pub const NOTE: &str = "仮の制度の値で計算しました。法令で決まった値ではありません（hypothetical_regulation で置き換えた値。values の official は、その日に当たる公式の値）。from より前の時期は公式の値のまま、from から先はずっと仮の値で計算しています。アプリの画面・提案書の数字には入りません。FP とお客さまに伝えるとき・資料に使うときは、仮の値による試算であること（どの値を・いくつに・いつから）を必ず添えてください。";

/// 仮の制度の値の1件
#[derive(Debug, Clone, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct HypotheticalArg {
    /// 制度の値ID（get_regulation_value で分かる。答えの hypothetical.replaceable が true の値だけ）
    pub id: String,
    /// 効き始める日（この日から先を仮の値で計算する。前の時期は公式の値のまま）。値を引く日の決まりにそろえる: 所得の年ごとの値は
    /// YYYY-01-01、年度ごとの値は年度の始まりの月の1日、月ごとの値は月の1日（get_regulation_value の hypothetical.from に書き方が出る）
    #[schemars(regex(pattern = r"^[0-9]{4}-[0-9]{2}-01$"))]
    pub from: String,
    /// 仮の値。公式の値（get_regulation_value の entries の value）と同じ形: 円・年数・月数・回数は0以上の整数、率は10進の文字（例 "0.2"）、
    /// 段階表は段の並び（段の数・upTo・段ごとの欄は公式の行のどれかと同じで、amount・rate だけを変える）
    pub value: Value,
}

/// 引数から作った、エンジンに渡す選択肢と、答えに付ける印の材料
#[derive(Debug, Clone, Default)]
pub struct Hypothetical {
    /// エンジンの選択肢 hypotheticalRegulation（値ID → { from, value }）。無ければ null
    pub options: Value,
}

impl Hypothetical {
    /// 仮の値が無い
    pub fn none() -> Self {
        Self {
            options: Value::Null,
        }
    }

    pub fn is_none(&self) -> bool {
        self.options.is_null()
    }
}

/// 引数を、エンジンに渡す選択肢の形に直す。空の並び・省略は「仮の値なし」。同じ値ID が2つ・多すぎるときは理由の文
pub fn parse(args: Option<&[HypotheticalArg]>) -> Result<Hypothetical, String> {
    let list = args.unwrap_or(&[]);
    if list.is_empty() {
        return Ok(Hypothetical::none());
    }
    if list.len() > MAX_VALUES {
        return Err(format!(
            "hypothetical_regulation は1回に{MAX_VALUES}件までです。"
        ));
    }
    let mut m = Map::new();
    for a in list {
        if m.contains_key(&a.id) {
            return Err(format!(
                "hypothetical_regulation に同じ値ID（{}）が2つあります。1つの値に書ける仮の値は1つです。",
                a.id
            ));
        }
        m.insert(a.id.clone(), json!({ "from": a.from, "value": a.value }));
    }
    Ok(Hypothetical {
        options: Value::Object(m),
    })
}

/// 入力（changes を反映した後）に仮の制度の値の欄が書かれていたら、理由の文（入力には書けない。道具の引数で渡す）
pub fn in_input(input: &Value) -> Option<String> {
    input.get(INPUT_KEY).map(|_| {
        "input（と changes）の中に hypotheticalRegulation は書けません。仮の制度の値は、道具の引数 hypothetical_regulation（calculate・compare・explain_value・chart・table）で渡してください。世帯の入力には入れられません（アプリの画面・保存する世帯・候補には持ち込めません）。".to_owned()
    })
}

/// エンジンが仮の制度の値を断ったとき（E_ARGUMENT。ids は欄の名前・値ID・理由）の理由の文。ほかの誤りは None
pub fn engine_refusal(code: &str, ids: &Value) -> Option<String> {
    if code != "E_ARGUMENT" || ids[0] != INPUT_KEY {
        return None;
    }
    let id = ids[1].as_str().unwrap_or("");
    let why = ids[2].as_str().unwrap_or("");
    let def = regulation::definition(id);
    let title = def
        .and_then(|d| d["title"].as_str())
        .map_or_else(String::new, |t| format!("（{t}）"));
    let head = format!("仮の制度の値 {id}{title} は計算に使えません: ");
    let body = match why {
        "from" => format!(
            "from を、この値を引く日の決まりにそろえてください。書き方は {} です。",
            def.map_or_else(
                || "YYYY-MM-01".to_owned(),
                regulation::hypothetical_from
            )
        ),
        "value" => "value の形が公式の値と違います。get_regulation_value の entries の value と同じ形にしてください（円・年数・月数・回数は0以上の整数、率は10進の文字〔例 \"0.2\"〕、段階表は段の数・upTo・段ごとの欄を公式の行のどれかと同じにして amount・rate だけを変える）。".to_owned(),
        "shape" => "id・from・value の3つを書いてください。".to_owned(),
        "tooMany" => format!("1回に置き換えられる値は{MAX_VALUES}件までです。"),
        other => format!("{}。", regulation::hypothetical_refusal_text(other)),
    };
    Some(format!(
        "{head}{body}置き換えられる値かどうかと書き方は、get_regulation_value の答えの hypothetical で分かります。計算はしていません。"
    ))
}

/// エンジンの出力の見出しから、仮の制度の値で計算した知らせを取り出して外し、答えに付ける印（値ごとの並び）を作る。
/// 知らせはアプリの画面には出ない物なので、計算のお知らせ（画面と同じ文の行）には入れず、印として別に付ける。
/// 渡した選択肢（h）とエンジンの知らせが食い違えば Err（仮の値で計算したはずの答えを、印なしで返さない）
pub fn take_stamp(out: &mut Value, h: &Hypothetical) -> Result<Value, String> {
    let mut seen: Vec<(String, String)> = Vec::new();
    if let Some(notices) = out["header"]["notices"].as_array_mut() {
        notices.retain(|n| {
            if n["code"] != NOTICE {
                return true;
            }
            seen.push((
                n["ids"][0].as_str().unwrap_or("").to_owned(),
                n["ids"][1].as_str().unwrap_or("").to_owned(),
            ));
            false
        });
    }
    let asked: Vec<(String, String)> = h
        .options
        .as_object()
        .map(|m| {
            m.iter()
                .map(|(id, v)| (id.clone(), v["from"].as_str().unwrap_or("").to_owned()))
                .collect()
        })
        .unwrap_or_default();
    let sorted = |mut v: Vec<(String, String)>| {
        v.sort();
        v
    };
    if sorted(seen) != sorted(asked.clone()) {
        return Err("hypothetical".to_owned());
    }
    if asked.is_empty() {
        return Ok(Value::Null);
    }
    Ok(Value::Array(
        asked
            .iter()
            .map(|(id, from)| value_stamp(id, from, &h.options[id]["value"]))
            .collect(),
    ))
}

/// 印の1件（値ID・名前・単位・いつから・仮の値・その日に当たる公式の値）
fn value_stamp(id: &str, from: &str, value: &Value) -> Value {
    let def = regulation::definition(id);
    let mut m = Map::new();
    m.insert("id".into(), json!(id));
    if let Some(d) = def {
        m.insert("title".into(), d["title"].clone());
        m.insert("unit".into(), d["unit"].clone());
    }
    m.insert("from".into(), json!(from));
    m.insert("value".into(), value.clone());
    m.insert(
        "official".into(),
        regulation::official_on(id, from).unwrap_or(Value::Null),
    );
    Value::Object(m)
}

/// 計算の答えに付ける印（説明つき。calculate・explain_value）
pub fn stamp(values: &Value) -> Value {
    json!({ "note": NOTE, "values": values })
}

/// 選択肢から印を作る（エンジンの出力を読まない道。数字の根拠は出力が大きいので、渡した選択肢から作る）
pub fn stamp_of(h: &Hypothetical) -> Value {
    Value::Array(
        h.options
            .as_object()
            .into_iter()
            .flatten()
            .map(|(id, v)| value_stamp(id, v["from"].as_str().unwrap_or(""), &v["value"]))
            .collect(),
    )
}

/// グラフ・表の注に書く短い文（「基礎控除を2029年1月から・厚生年金保険料率を2030年4月から」。値は図の注には書かず、答えの印で見る）
pub fn short_text(values: &Value) -> Option<String> {
    let list = values.as_array()?;
    if list.is_empty() {
        return None;
    }
    let one = |v: &Value| {
        let name = v["title"]
            .as_str()
            .or_else(|| v["id"].as_str())
            .unwrap_or("");
        // 題名の後ろの括弧の注は省く（注は短く）
        let name = name.split('（').next().unwrap_or(name);
        let from = v["from"].as_str().unwrap_or("");
        let (y, m) = (
            from.get(0..4).unwrap_or(""),
            from.get(5..7).and_then(|m| m.parse::<u32>().ok()),
        );
        match m {
            Some(m) => format!("{name}（{y}年{m}月から）"),
            None => name.to_owned(),
        }
    };
    let shown: Vec<String> = list.iter().take(3).map(one).collect();
    let more = list.len().saturating_sub(3);
    Some(if more > 0 {
        format!("{}・ほか{more}件", shown.join("・"))
    } else {
        shown.join("・")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arg(id: &str, from: &str, value: Value) -> HypotheticalArg {
        HypotheticalArg {
            id: id.to_owned(),
            from: from.to_owned(),
            value,
        }
    }

    #[test]
    fn parses_the_arguments_into_engine_options() {
        assert!(parse(None).unwrap().is_none());
        assert!(parse(Some(&[])).unwrap().is_none());
        let h = parse(Some(&[arg(
            "socialInsurance.pension.rate",
            "2030-04-01",
            json!("0.2"),
        )]))
        .unwrap();
        assert_eq!(
            h.options,
            json!({ "socialInsurance.pension.rate": { "from": "2030-04-01", "value": "0.2" } })
        );
        let twice = [
            arg("socialInsurance.pension.rate", "2030-04-01", json!("0.2")),
            arg("socialInsurance.pension.rate", "2031-04-01", json!("0.21")),
        ];
        assert!(parse(Some(&twice)).unwrap_err().contains("同じ値ID"));
        let many: Vec<HypotheticalArg> = (0..=MAX_VALUES)
            .map(|i| arg(&format!("x.v{i}"), "2030-01-01", json!(1)))
            .collect();
        assert!(parse(Some(&many)).unwrap_err().contains("50件まで"));
    }

    #[test]
    fn the_stamp_comes_from_the_engine_notices() {
        let h = parse(Some(&[arg(
            "socialInsurance.pension.rate",
            "2030-04-01",
            json!("0.2"),
        )]))
        .unwrap();
        let mut out = json!({ "header": { "notices": [
            { "code": "N_NOT_SUPPORTED", "ids": ["x"] },
            { "code": NOTICE, "ids": ["socialInsurance.pension.rate", "2030-04-01"] },
        ] } });
        let s = take_stamp(&mut out, &h).unwrap();
        // 仮の値の知らせは見出しから外す（画面と同じ文の行に混ぜない）
        assert_eq!(
            out["header"]["notices"],
            json!([{ "code": "N_NOT_SUPPORTED", "ids": ["x"] }])
        );
        assert_eq!(s[0]["id"], "socialInsurance.pension.rate");
        assert_eq!(s[0]["from"], "2030-04-01");
        assert_eq!(s[0]["value"], "0.2");
        assert_eq!(s[0]["official"]["value"], "0.183");
        assert_eq!(s[0]["unit"], "rate");
        assert_eq!(
            short_text(&s).as_deref(),
            Some("厚生年金保険料率（2030年4月から）")
        );
        // エンジンの知らせと渡した選択肢が食い違えば、印なしの答えを返さない
        let mut bare = json!({ "header": { "notices": [] } });
        assert!(take_stamp(&mut bare, &h).is_err());
        let mut extra =
            json!({ "header": { "notices": [{ "code": NOTICE, "ids": ["a.b", "2030-01-01"] }] } });
        assert!(take_stamp(&mut extra, &Hypothetical::none()).is_err());
        // 仮の値なしの計算は、印なし（null）
        let mut plain =
            json!({ "header": { "notices": [{ "code": "N_NOT_SUPPORTED", "ids": ["x"] }] } });
        assert!(take_stamp(&mut plain, &Hypothetical::none())
            .unwrap()
            .is_null());
    }

    #[test]
    fn engine_refusals_become_reasons() {
        let m = engine_refusal(
            "E_ARGUMENT",
            &json!(["hypotheticalRegulation", "incomeTax.basicDeduction", "from"]),
        )
        .unwrap();
        assert!(m.contains("YYYY-01-01"), "{m}");
        assert!(m.contains("基礎控除"), "{m}");
        let m = engine_refusal(
            "E_ARGUMENT",
            &json!([
                "hypotheticalRegulation",
                "socialInsurance.nationalPension.premium",
                "linkage"
            ]),
        )
        .unwrap();
        assert!(m.contains("賃金・物価の前提"), "{m}");
        assert!(engine_refusal("E_ARGUMENT", &json!(["baseMonth"])).is_none());
        assert!(engine_refusal("E_INPUT_SCHEMA", &json!(["hypotheticalRegulation"])).is_none());
    }

    #[test]
    fn the_input_cannot_carry_hypothetical_values() {
        assert!(in_input(&json!({ "baseMonth": "2026-10" })).is_none());
        assert!(in_input(&json!({ "hypotheticalRegulation": {} }))
            .unwrap()
            .contains("引数 hypothetical_regulation"));
    }
}
