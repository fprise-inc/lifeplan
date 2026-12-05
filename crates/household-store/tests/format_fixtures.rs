// 過去のすべての形式の版の見本（0011 の5）: `tests/fixtures/household-format/<版>/` に、暗号化した世帯ファイル（household.lphf）・
// 試験用の鍵の作り方（key.txt）・暗号を外した本文（body.json）を置き、消さない。毎回すべての版を開いて今の版へ変換する。
//
// 試験用の鍵は秘密ではない（key.txt に書いた文字列の SHA-256）。架空の世帯（モデル世帯の写し）だけを入れる。
use std::path::PathBuf;

use household_store::container::{self, HouseholdHeader};
use household_store::{crypto, migrate};
use serde_json::Value;

fn base() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("household-format")
}

/// key.txt の1行目の文字列から試験用の鍵を作る
fn fixture_key(dir: &std::path::Path) -> [u8; 32] {
    let text = std::fs::read_to_string(dir.join("key.txt")).unwrap();
    let seed = text.lines().next().unwrap().trim();
    crypto::sha256(seed.as_bytes())
}

#[test]
fn every_format_version_has_a_fixture_and_opens() {
    let mut found: Vec<String> = std::fs::read_dir(base())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| migrate::parse(n).is_some())
        .collect();
    found.sort_by_key(|v| migrate::parse(v).unwrap());
    let known: Vec<String> = migrate::KNOWN.iter().map(|v| v.to_string()).collect();
    assert_eq!(
        found, known,
        "見本の版と、これまでの形式の版（migrate::KNOWN）がそろっている"
    );
    for v in &found {
        let dir = base().join(v);
        let key = fixture_key(&dir);
        let bytes = std::fs::read(dir.join("household.lphf")).unwrap();
        let (h, plain) =
            container::open_household(&bytes, &key).unwrap_or_else(|e| panic!("{v}: {e}"));
        assert_eq!(h.format_version, *v);
        assert_eq!(h.format, household_store::HOUSEHOLD_FORMAT);
        let body: serde_json::Value = serde_json::from_slice(&plain).unwrap();
        let expected: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join("body.json")).unwrap()).unwrap();
        assert_eq!(body, expected, "{v}: 暗号を外した本文が body.json と同じ");
        assert_eq!(migrate::access(v).unwrap(), migrate::Access::ReadWrite);
        let now = migrate::upgrade(v, body).unwrap();
        // 今の版の本文の区画がそろっている
        for k in [
            "meta",
            "household",
            "proposals",
            "workspace",
            "display",
            "extDefinitions",
            "ext",
        ] {
            assert!(now.get(k).is_some(), "{v}: 変換した本文に {k} が無い");
        }
        assert!(now["household"]["request"]["input"]["household"]["members"]
            .as_array()
            .is_some_and(|m| !m.is_empty()));
        // 0.2 から: 誰が直したかの記録（0023 の6。古い版は空で足される）
        assert!(now["meta"]["revisions"].is_array(), "{v}: meta.revisions");
        assert!(now["meta"]["editors"].is_object(), "{v}: meta.editors");
        // 0.3 から: 控えの区画（任意。あるなら配列で、中身は変換で変えない）
        if let Some(snaps) = now.get("snapshots") {
            assert!(
                migrate::parse(v).unwrap() >= (0, 3),
                "{v}: 0.3 より前の版に控えの区画は無い"
            );
            assert!(snaps.as_array().is_some_and(|a| !a.is_empty()));
            assert_eq!(snaps, &expected["snapshots"], "{v}: 控えの中身は変えない");
        }
        if *v == "0.4" {
            // 0.4 から: 持ち家の評価（任意。見本の世帯は持ち家の評価を持つ）
            let homes = now["household"]["request"]["input"]["household"]["residences"]
                .as_array()
                .unwrap();
            assert!(
                homes.iter().any(|r| r.get("valuation").is_some()),
                "0.4 の見本には持ち家の評価がある"
            );
        }
        if *v == "0.5" {
            // 0.5 から: 資産運用（0026）。見本の世帯は、積立の終わりが空の積立と、取り崩しの計画を持つ
            let accounts = now["household"]["request"]["input"]["household"]["accounts"]
                .as_array()
                .unwrap();
            assert!(
                accounts.iter().any(|a| a["contributions"]
                    .as_array()
                    .is_some_and(|cs| cs.iter().any(|c| c["to"].is_null()))),
                "0.5 の見本には積立の終わりが空の積立がある"
            );
            assert!(
                now["household"]["request"]["input"]["assumptions"]["investment"]["drawdown"]
                    .is_object(),
                "0.5 の見本には取り崩しの計画がある"
            );
        }
        if *v == "0.6" {
            // 0.6 から: 住まい以外の不動産の中身（土地と建物・家賃収入・経費・取得）と、その不動産のローン（0028）
            let hh = &now["household"]["request"]["input"]["household"];
            let accounts = hh["accounts"].as_array().unwrap();
            let condo = accounts
                .iter()
                .find(|a| a["kind"] == "realEstate" && a.get("property").is_some())
                .expect("0.6 の見本には中身を入れた不動産がある");
            assert!(condo["property"]["rental"]["monthly"].is_object());
            assert!(
                hh["debts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|d| d["property"] == condo["id"]),
                "0.6 の見本にはその不動産のローンがある"
            );
        }
        if *v == "0.7" || *v == "0.8" {
            // 0.7 から: 資産と負債のタブの並べる時点（既定の時点と、この世帯で選んだ時点。候補の鍵と決まった年）。
            // 0.8 から: 表示の設定はタブごとの区画（0.7 の見本は変換で区画へ移る）
            let d = &now["display"]["balance"];
            assert!(d["points"]
                .as_array()
                .is_some_and(|a| (2..=4).contains(&a.len())));
            let cols = d["columns"]
                .as_array()
                .expect("0.7 からの見本にはこの世帯で選んだ時点がある");
            assert!(cols.iter().any(|c| c.get("point").is_some()));
            assert!(cols.iter().any(|c| c["year"].is_u64()));
            assert!(d["guide"].is_object(), "{v}: 家計の体力の目安の幅");
        }
        // 0.8 から: 表示の設定はタブごとの区画。なくした「操作中はグラフを上に表示」（dock）は持たない
        if now
            .get("display")
            .is_some_and(|d| !d.as_object().unwrap().is_empty())
        {
            let d = &now["display"];
            assert!(d["result"].is_object(), "{v}: display.result");
            assert!(d["balance"].is_object(), "{v}: display.balance");
            assert!(d.get("dock").is_none(), "{v}: display.dock は持たない");
            assert!(d.get("metrics").is_none(), "{v}: 結果のタブの値は区画の中");
        }
        if *v == "0.49" {
            // 0.49 から: 子の貸与の奨学金の種類（第一種・無利子。0104 の追記）
            let h = &now["household"]["request"]["input"]["household"];
            assert!(
                h["goals"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|g| g["education"]["scholarships"].as_array())
                    .flatten()
                    .any(|s| s["type"] == "first" && s["rate"] == "0"),
                "{v}: 第一種の奨学金"
            );
        }
        // 0.51 から: 保険の種類の細目の三大疾病保険（0055 の追記 2026-11-02）
        let three_major = now["household"]["request"]["input"]["household"]["insuranceContracts"]
            .as_array()
            .map(|l| l.iter().any(|c| c["subtype"] == "threeMajor"))
            .unwrap_or(false);
        assert_eq!(
            three_major,
            migrate::parse(v).unwrap() >= (0, 51),
            "{v}: 三大疾病保険の契約は 0.51 からの見本"
        );
        // 0.69 から: 構成員の婚姻の状態（maritalStatus。0156）。変換で書き足さない（前の版の世帯は欄が無い＝婚姻していないとみなす）
        let marital = now["household"]["request"]["input"]["household"]["members"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["kind"] == "self")
            .and_then(|m| m.get("maritalStatus"))
            .cloned();
        if migrate::parse(v).unwrap() >= (0, 69) {
            assert_eq!(
                marital,
                Some(Value::from("divorced")),
                "{v}: ご本人の婚姻の状態は 0.69 からの見本"
            );
        } else {
            assert!(marital.is_none(), "{v}: 婚姻の状態は変換で書き足さない");
        }
        // 0.78 から: 画面の側の表を何歳まで見るかの決め方 household.endYearChoice（0070 の追記 2026-11-13）。変換で書き足さない
        // （前の版の世帯は欄が無い＝表の最後の年から読む）。0.78 の見本は「配偶者が95歳まで」を選んだ形
        let choice = now["household"].get("endYearChoice");
        if migrate::parse(v).unwrap() >= (0, 78) {
            assert_eq!(
                choice.and_then(|c| c.get("by")),
                Some(&Value::from("member")),
                "{v}: 0.78 からの見本は表を何歳まで見るかの決め方を持つ"
            );
            assert_eq!(
                now["household"]["request"]["input"]["endYear"],
                Value::from(1980 + 95),
                "{v}: 決め方の年（配偶者の95歳の年）"
            );
        } else {
            assert!(choice.is_none(), "{v}: 決め方は変換で書き足さない");
        }
        // 0.80 から: 事務所の既定値に従う表示の設定の印 display.followOffice（0213 の段C）。変換で書き足さない（前の版の世帯は欄が無い＝
        // どの設定もその世帯の値のまま）。0.80 の見本は比較の仕方・家計の体力の目安を表示するか・お金の3つの分け方の何年先までが従う形
        let follow = now["display"].get("followOffice");
        if migrate::parse(v).unwrap() >= (0, 80) {
            assert_eq!(
                follow,
                Some(&serde_json::json!([
                    "result.layout",
                    "balance.health",
                    "balance.moneyThree.years"
                ])),
                "{v}: 0.80 からの見本は事務所の既定値に従う印を持つ"
            );
        } else {
            assert!(follow.is_none(), "{v}: 印は変換で書き足さない");
        }
        // 0.82 から: 住宅購入の予定の火災保険・地震保険（0224）。変換で書き足さない（前の版の世帯は欄が無い＝計算に入らない）。
        // 0.82 の見本は中古の戸建ての購入に推定の5年分（東京都）と、注文住宅に1年分の保険の入力項目で入れた印
        let insured: Vec<&Value> = now["household"]["request"]["input"]["household"]["residences"]
            .as_array()
            .map(|rs| {
                rs.iter()
                    .filter_map(|r| r["purchase"].get("homeInsurance"))
                    .collect()
            })
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 82) {
            assert_eq!(
                insured.len(),
                2,
                "{v}: 0.82 からの見本は火災保険・地震保険を2件持つ"
            );
            assert_eq!(insured[0]["years"], 5);
            assert_eq!(insured[0]["prefecture"], "13");
            assert_eq!(insured[1]["countedInInsurance"], true);
        } else {
            assert!(
                insured.is_empty(),
                "{v}: 火災保険・地震保険は 0.82 から（変換の段では足さない）"
            );
        }
        // 0.83 から: 明細の行の読み取りが不確かの印 statements.imports[].rows[].readUncertain（0221）。変換で書き足さない（前の版の世帯は
        // 欄が無い＝どの行も印なし）。0.83 の見本は写真から読んだ取り込みを1つ持ち、2行のうち1行に印
        let unsure: Vec<&Value> = now["statements"]["imports"]
            .as_array()
            .map(|a| {
                a.iter()
                    .flat_map(|i| i["rows"].as_array().into_iter().flatten())
                    .filter(|r| r.get("readUncertain").is_some())
                    .collect()
            })
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 83) {
            assert_eq!(
                unsure.len(),
                1,
                "{v}: 0.83 からの見本は読み取りが不確かの印の行を持つ"
            );
            assert_eq!(unsure[0]["readUncertain"], serde_json::json!(true));
        } else {
            assert!(unsure.is_empty(), "{v}: 印は変換で書き足さない");
        }
        // 0.87 から: 見本の中身 meta.sample（見本では meta.customerNo が無い）と、本体が持つ区画 sampleInitial（自分で作った見本の
        // 最初の状態）（0247）。変換で書き足さない・中身を変えない。0.87 の見本はセットの見本を直した版（出どころつき）で、最初の状態を持つ。
        // 一覧を世帯ファイルから作り直すと見本として戻る。最初の状態は `{ meta: { formatVersion }, ...sections }` を本文として今の版へ変換できる
        // （これからの変換の段でも確かめ続ける）
        let (shown, label) = household_store::numbering::label_from_meta(Some(&expected["meta"]));
        if migrate::parse(v).unwrap() >= (0, 87) {
            assert!(
                now["meta"].get("customerNo").is_none(),
                "{v}: 見本は顧客番号を持たない"
            );
            assert_eq!(
                now["meta"]["sample"], expected["meta"]["sample"],
                "{v}: 見本の中身は変えない"
            );
            assert_eq!(
                now["sampleInitial"], expected["sampleInitial"],
                "{v}: 最初の状態は変換で変えない"
            );
            let info = label.sample.expect("一覧の作り直しで見本として戻る");
            assert_eq!((shown.as_str(), info.family, info.age), ("", 3, 6));
            // 0.93 から: 見本のグループ meta.sample.group（0247 の追記 2026-11-26）。0.93 の見本は自分で作った見本（出どころなし）で、
            // グループ「セミナー用」に入っている。一覧の作り直しでもグループごと戻る。前の版の見本は欄が無い（変換で書き足さない）
            if migrate::parse(v).unwrap() >= migrate::parse(migrate::SAMPLE_GROUP).unwrap() {
                assert!(now["meta"]["sample"].get("origin").is_none());
                assert_eq!(now["meta"]["sample"]["group"], "セミナー用");
                assert_eq!(info.group.as_deref(), Some("セミナー用"));
                assert!(info.origin.is_none());
            } else {
                assert_eq!(now["meta"]["sample"]["origin"]["set"], "official.basic");
                assert!(now["meta"]["sample"].get("group").is_none() && info.group.is_none());
            }
            let initial = &expected["sampleInitial"];
            let mut as_body = initial["sections"].clone();
            as_body["meta"] = serde_json::json!({ "formatVersion": initial["formatVersion"] });
            let up = migrate::upgrade(initial["formatVersion"].as_str().unwrap(), as_body).unwrap();
            assert_eq!(up["meta"]["formatVersion"], migrate::CURRENT);
            assert!(up["household"]["request"]["input"]["household"]["members"].is_array());
            // 最初の状態に戻しても、前提と推定の一覧の確かめた記録（0.92 で外した。0260）は残らない
            assert!(
                up["household"].get("agreed").is_none(),
                "{v}: 最初の状態に戻しても確かめた記録は残らない"
            );
        } else {
            assert!(
                now["meta"].get("sample").is_none() && now.get("sampleInitial").is_none(),
                "{v}: 見本の中身・最初の状態は変換で書き足さない"
            );
            assert!(
                !label.is_sample(),
                "{v}: 顧客の見本ファイル（A0001）は顧客として戻る"
            );
        }
        // 0.89 から: AI に渡した記録 aiShares[] の、メモと面談の履歴を止めた記録 notesPaused と渡し直した記録 notesResharedAfter（0249 の 11）。
        // 変換で書き足さない（前の版の記録は止めていない）。0.89 の見本は、メモを止めて取り消した共有と、見直して渡し直した共有の2件
        if migrate::parse(v).unwrap() >= (0, 89) {
            assert_eq!(
                now["aiShares"][0]["notesPaused"]["changed"],
                serde_json::json!(["memo"]),
                "{v}: 0.89 からの見本はメモを止めた記録を持つ"
            );
            assert_eq!(
                now["aiShares"][1]["notesResharedAfter"],
                now["aiShares"][0]["shareId"]
            );
        } else {
            assert!(
                now["aiShares"].as_array().is_none_or(|xs| xs
                    .iter()
                    .all(
                        |r| r.get("notesPaused").is_none() && r.get("notesResharedAfter").is_none()
                    )),
                "{v}: メモを止めた記録は変換で書き足さない"
            );
        }
        // 0.88 から: 遺産の分け方 inheritanceTax.division と土地を取得する人 lands[].primary.member・secondary.member（0251）。
        // 変換で書き足さない（前の版の世帯は法定相続分どおり）。0.88 の見本は配偶者60%・子1の割合70%と、二次の自宅・一次の物件の取得する子
        let tax88 = &now["household"]["request"]["input"]["inheritanceTax"];
        if migrate::parse(v).unwrap() >= (0, 88) {
            assert_eq!(
                tax88["division"]["spouseShare"], "0.6",
                "{v}: 0.88 からの見本は分け方を持つ"
            );
            assert_eq!(
                tax88["division"]["shares"].as_array().map(Vec::len),
                Some(1)
            );
            assert!(tax88["lands"][0]["secondary"]["member"].is_string());
            assert!(tax88["lands"][1]["primary"]["member"].is_string());
        } else {
            assert!(
                tax88.get("division").is_none()
                    && tax88["lands"]
                        .as_array()
                        .map(|xs| xs.iter().all(|l| l["primary"].get("member").is_none()
                            && l["secondary"].get("member").is_none()))
                        .unwrap_or(true),
                "{v}: 分け方・取得する人は変換で書き足さない"
            );
        }
        // 0.90 から: 資産配分の資産の種類ごとの信託報酬 allocation.fees と新興国の資産の種類（0252）。前の版の見本は配分全体の信託報酬
        // allocation.fee を持たないので、変換で fees を書き足さない（fee を持つ世帯の移し方は migrate の単体のテスト）
        let alloc =
            &now["household"]["request"]["input"]["assumptions"]["investment"]["allocation"];
        if migrate::parse(v).unwrap() >= (0, 90) {
            assert_eq!(
                alloc["fees"]["equity.emerging"], "0.002",
                "{v}: 種類ごとの信託報酬"
            );
            assert_eq!(alloc["mix"][1]["assetClass"], "equity.emerging");
            assert!(alloc.get("fee").is_none());
        } else {
            assert!(
                alloc.get("fees").is_none(),
                "{v}: 信託報酬の無い配分に fees を書き足さない"
            );
        }
        // 0.97 から: FP顧問料の契約は入れたら現状に入る（0288）。どの版の見本も、変換した後は契約に enabled を持たず、
        // プラン・候補に advisoryFee.enabled の差分が無い。0.97 の見本は本人が払う契約を1つ持つ
        let fees = now["household"]["request"]["input"]["household"]["advisoryFees"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert!(
            fees.iter().all(|c| c.get("enabled").is_none()),
            "{v}: 契約に enabled を残さない"
        );
        for k in ["proposals", "candidates"] {
            for x in now[k].as_array().into_iter().flatten() {
                for d in x["diffs"].as_array().into_iter().flatten() {
                    assert!(
                        d["item"] != "advisoryFee.enabled" && d["target"]["lever"] != "advisoryFee",
                        "{v}: 対策「FP顧問料」の差分を残さない"
                    );
                }
            }
        }
        if migrate::parse(v).unwrap() >= migrate::parse(migrate::FEE_ALWAYS_CURRENT).unwrap() {
            assert_eq!(fees.len(), 1, "{v}: 0.97 からの見本は FP顧問料の契約を持つ");
        }
        // 0.96 から: 構成員の付加年金 members[].additionalPension（0283）。変換で書き足さない（前の版の世帯は付加年金なし）。
        // 0.96 の見本は配偶者（自営業の期間がある）に、これまで60か月・これから納める
        let additional: Vec<&Value> = now["household"]["request"]["input"]["household"]["members"]
            .as_array()
            .map(|ms| {
                ms.iter()
                    .filter_map(|m| m.get("additionalPension"))
                    .collect::<Vec<&Value>>()
            })
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= migrate::parse(migrate::ADDITIONAL_PENSION).unwrap() {
            assert_eq!(additional.len(), 1, "{v}: 0.96 からの見本は付加年金を持つ");
            assert_eq!(
                *additional[0],
                serde_json::json!({"paidMonths": 60, "paying": true})
            );
        } else {
            assert!(additional.is_empty(), "{v}: 付加年金は変換で書き足さない");
        }
        // 0.95 から: 年金の保障の始まりの前の死亡給付金 insuranceContracts[].coverages[].deathBeforeStart（0281）。変換で書き足さない
        // （前の版の世帯は空欄＝個人年金保険は払った保険料の合計）。0.95 の見本は配偶者の個人年金保険に200万円
        let death_before: Vec<&Value> = now["household"]["request"]["input"]["household"]
            ["insuranceContracts"]
            .as_array()
            .map(|cs| {
                cs.iter()
                    .flat_map(|c| c["coverages"].as_array().into_iter().flatten())
                    .filter_map(|x| x.get("deathBeforeStart"))
                    .collect::<Vec<&Value>>()
            })
            .unwrap_or_default();
        if migrate::parse(v).unwrap()
            >= migrate::parse(migrate::ANNUITY_DEATH_BEFORE_START).unwrap()
        {
            assert_eq!(
                death_before.len(),
                1,
                "{v}: 0.95 からの見本は始まりの前の死亡給付金を持つ"
            );
            assert_eq!(death_before[0], 2_000_000);
        } else {
            assert!(
                death_before.is_empty(),
                "{v}: 始まりの前の死亡給付金は変換で書き足さない"
            );
        }
        // 0.94 から: 生活費の内訳の合計をそろえる月額 livingExpenses[].categoryTotal（0262）。変換で書き足さない（前の版の世帯は内訳の合計で計算）。
        // 0.94 の見本は内訳の行（内訳の合計 月33万円）を月30万円にそろえている
        let category_total = now["household"]["request"]["input"]["household"]["livingExpenses"]
            .as_array()
            .map(|xs| {
                xs.iter()
                    .filter_map(|l| l.get("categoryTotal"))
                    .collect::<Vec<&Value>>()
            })
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= migrate::parse(migrate::LIVING_CATEGORY_TOTAL).unwrap() {
            assert_eq!(
                category_total.len(),
                1,
                "{v}: 0.94 からの見本は内訳の合計をそろえる月額を持つ"
            );
            assert_eq!(category_total[0]["value"], 300_000);
        } else {
            assert!(
                category_total.is_empty(),
                "{v}: 内訳の合計をそろえる月額は変換で書き足さない"
            );
        }
        // 0.91 から: 口座の預金から移す行 accounts[].fromDeposit（0258）。変換で書き足さない（前の版の世帯は移す行なし）。
        // 0.91 の見本は課税口座に3行（今月・2年後・7年後）と NISA に1行
        let moves: Vec<&Value> = now["household"]["request"]["input"]["household"]["accounts"]
            .as_array()
            .map(|xs| xs.iter().filter_map(|a| a.get("fromDeposit")).collect())
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 91) {
            assert_eq!(moves.len(), 2, "{v}: 0.91 からの見本は預金から移す行を持つ");
            assert_eq!(moves[0].as_array().map(Vec::len), Some(1));
            assert_eq!(moves[1].as_array().map(Vec::len), Some(3));
            assert_eq!(moves[1][1]["at"]["at"], "2028-10");
            assert_eq!(moves[1][1]["amount"], 20_000_000);
        } else {
            assert!(moves.is_empty(), "{v}: 預金から移す行は変換で書き足さない");
        }
        // 0.86 から: 相続税の試算の設定 inheritanceTax.detailed・lands（0231）。変換で書き足さない（前の版の世帯は相続税も試算しない）。
        // 0.86 の見本は持ち家（路線価・二次の取得する人）と物件（倍率・貸家建付地・貸付の取得する人）の2件
        let tax = &now["household"]["request"]["input"]["inheritanceTax"];
        if migrate::parse(v).unwrap() >= (0, 86) {
            assert_eq!(
                tax["detailed"], true,
                "{v}: 0.86 からの見本は相続税も試算する"
            );
            assert_eq!(tax["lands"].as_array().map(Vec::len), Some(2));
            assert_eq!(tax["lands"][0]["method"], "routePrice");
            assert_eq!(tax["lands"][1]["primary"]["acquirer"], "successor");
        } else {
            assert!(
                tax.get("detailed").is_none() && tax.get("lands").is_none(),
                "{v}: 試算の設定は変換で書き足さない"
            );
        }
        // 0.84 から: Web のヒアリングの依頼の出どころ hearing.web[].origin（0222。AI から発行した依頼だけ）。変換で書き足さない
        // （前の版の依頼は FP の画面で発行した依頼）。0.84 の見本は1件目が AI の発行
        let origin = now["hearing"]["web"][0].get("origin");
        if migrate::parse(v).unwrap() >= (0, 84) {
            assert_eq!(
                origin.and_then(|o| o.get("kind")),
                Some(&serde_json::json!("ai")),
                "{v}: 0.84 からの見本は依頼の出どころを持つ"
            );
        } else {
            assert!(origin.is_none(), "{v}: 出どころは変換で書き足さない");
        }
        // 0.85 から: 収益不動産の建てる・買う予定 accounts[].property.planned（0232）。変換で書き足さない（前の版の世帯は予定の無い物件）。
        // 0.85 の見本は土地ごと買う予定の物件を1件持つ
        let planned: Vec<&Value> = now["household"]["request"]["input"]["household"]["accounts"]
            .as_array()
            .map(|xs| {
                xs.iter()
                    .filter_map(|a| a["property"].get("planned"))
                    .collect()
            })
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 85) {
            assert_eq!(
                planned.len(),
                1,
                "{v}: 0.85 からの見本は建てる・買う予定の物件を持つ"
            );
            assert_eq!(planned[0]["type"], "buy");
        } else {
            assert!(planned.is_empty(), "{v}: 予定は変換で書き足さない");
        }
        // 0.76 から: 資産の配分の行・旧NISA の買付の年ごとの内訳・借り換えとその新しい金利の段も要素の ID を持つ（0206）。前の版の見本は
        // 変換で、画面がその要素を指していた決まった ID（場所から作る）と同じ ID が付く。0.76 の見本は ID を書いた形で、借り換えも持つ
        let hh = &now["household"]["request"]["input"]["household"];
        let mid = |p: String| Value::String(household_store::readings::migration_id(&p));
        let mut mixes = 0;
        for a in hh["accounts"].as_array().into_iter().flatten() {
            let acc = a["id"].as_str().unwrap();
            for (i, m) in a["assetMix"].as_array().into_iter().flatten().enumerate() {
                mixes += 1;
                assert!(m["id"].is_string(), "{v}: 資産の配分の行の ID");
                if migrate::parse(v).unwrap() < (0, 76) {
                    let old = &expected["household"]["request"]["input"]["household"]["accounts"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|x| x["id"] == acc)
                        .unwrap()["assetMix"][i];
                    if old.get("id").is_none() {
                        assert_eq!(
                            m["id"],
                            mid(format!("{acc}/assetMix/{i}")),
                            "{v}: 決まった ID"
                        );
                    }
                }
            }
            for x in a["lots"].as_array().into_iter().flatten() {
                assert!(x["id"].is_string(), "{v}: 買付の年ごとの内訳の ID");
            }
            for st in a["returnStages"].as_array().into_iter().flatten() {
                for m in st["assetMix"].as_array().into_iter().flatten() {
                    assert!(
                        m["id"].is_string(),
                        "{v}: 利回りの段階の資産の配分の行の ID"
                    );
                }
            }
        }
        if migrate::parse(v).unwrap() >= (0, 16) {
            assert!(mixes > 0, "{v}: 見本は資産の配分の行を持つ");
        }
        let mut refis = 0;
        for d in hh["debts"].as_array().into_iter().flatten() {
            for r in d["refinance"].as_array().into_iter().flatten() {
                refis += 1;
                assert!(r["id"].is_string(), "{v}: 借り換えの ID");
                for x in r["rateSchedule"].as_array().into_iter().flatten() {
                    assert!(x["id"].is_string(), "{v}: 借り換えの金利の段の ID");
                }
            }
        }
        if migrate::parse(v).unwrap() >= (0, 76) {
            assert_eq!(refis, 1, "{v}: 0.76 の見本は借り換えを持つ");
            // 世帯の区画は変換しない（確かめた記録 agreed は 0.92 の段で外す。0260）
            let mut want = expected["household"].clone();
            if let Some(h) = want.as_object_mut() {
                h.remove("agreed");
            }
            assert_eq!(now["household"], want, "{v}: 今の版は変換しない");
        }
        // 0.75 から: 外から来た候補の変更の場所 at・lever（0201）。変換で中身を変えない。前の版の見本には候補の区画が無い。
        // 場所を添えない候補（前の版と同じ形）と、場所（lever・at）を添えた候補を持つ
        let candidates = now.get("candidates");
        if migrate::parse(v).unwrap() >= (0, 75) {
            let c = candidates.expect("0.75 からの見本には候補がある");
            assert_eq!(
                c, &expected["candidates"],
                "{v}: 候補の中身は変換で変えない"
            );
            let old = &c[0]["diffs"][0];
            assert!(
                old.get("at").is_none() && old.get("lever").is_none(),
                "{v}: 場所を添えない候補"
            );
            assert_eq!(
                c[1]["diffs"][0]["lever"], "investStopAge",
                "{v}: 合成の対策の名前"
            );
            assert!(c[1]["diffs"][1]["at"].is_array(), "{v}: 入力の欄の場所");
        } else {
            assert!(candidates.is_none(), "{v}: 候補は変換で書き足さない");
        }
        // 0.74 から: 面談の履歴（区画 meetings。0182）。変換で中身を変えない。前の版の見本には区画が無い（変換で書き足さない）。
        // お客さまと見てよい欄・FP だけの欄・保険の意向（両方の置き方）・つないだ控え・書いた人を持つ
        let meetings = now.get("meetings");
        if migrate::parse(v).unwrap() >= (0, 74) {
            let m = meetings.expect("0.74 からの見本には面談の履歴がある");
            assert_eq!(
                m, &expected["meetings"],
                "{v}: 面談の履歴の中身は変換で変えない"
            );
            let r = m["records"].as_array().unwrap();
            assert_eq!(r.len(), 2, "{v}: 面談の記録の数");
            assert!(
                r[0]["shared"]["insurance"]["initial"].is_string(),
                "{v}: お客さまと見てよい欄の保険の意向"
            );
            assert!(
                r[1]["fpOnly"]["insurance"]["initial"].is_string(),
                "{v}: FP だけの欄の保険の意向"
            );
            assert!(r[0]["by"].is_string(), "{v}: 書いた人");
            let snap = r[0]["snapshot"].as_str().unwrap();
            assert!(
                now["snapshots"]
                    .as_array()
                    .is_some_and(|l| l.iter().any(|s| s["id"] == snap)),
                "{v}: つないだ控えが本文の控えにある"
            );
            assert!(
                now["household"].get("meetings").is_none(),
                "{v}: household の区画には置かない"
            );
        } else {
            assert!(meetings.is_none(), "{v}: 面談の履歴は変換で書き足さない");
        }
        // 0.68 から: 書類の読み取りの記録（区画 documents。0148）。変換で中身を変えない。承認した値は承認の記録と確かさ「書類で確認」を持つ
        let documents = now
            .get("documents")
            .and_then(|d| d["readings"].as_array())
            .is_some_and(|l| l.iter().any(|r| r["kind"] == "document"));
        assert_eq!(
            documents,
            migrate::parse(v).unwrap() >= (0, 68),
            "{v}: 書類の読み取りの記録は 0.68 からの見本"
        );
        if documents {
            assert_eq!(
                now["documents"], expected["documents"],
                "{v}: 読み取りの記録の中身は変換で変えない"
            );
            let periods = now["household"]["request"]["input"]["household"]["employmentPeriods"]
                .as_array()
                .unwrap();
            assert!(
                periods
                    .iter()
                    .any(|p| p["salary"]["bonus"]["certainty"] == "document"
                        && p["salary"]["bonus"]["origin"]["kind"] == "import"
                        && p["salary"]["bonus"]["approval"]["by"] == "fp"),
                "{v}: 書類の値を承認した値の箱"
            );
        }
        // 0.56 から: 他のソフトからの移行の取り込みの記録（区画 migrations）と推定の出し方 migrated（0113 の7・10）
        let migrated = now
            .get("migrations")
            .and_then(|m| m["imports"].as_array())
            .is_some_and(|l| l.iter().any(|i| i["kind"] == "migration"));
        assert_eq!(
            migrated,
            migrate::parse(v).unwrap() >= (0, 56),
            "{v}: 移行の取り込みの記録は 0.56 からの見本"
        );
        if migrated {
            assert_eq!(
                now["migrations"], expected["migrations"],
                "{v}: 取り込みの記録の中身は変換で変えない"
            );
            let accounts = now["household"]["request"]["input"]["household"]["accounts"]
                .as_array()
                .unwrap();
            assert!(
                accounts
                    .iter()
                    .any(|a| a["marketValue"]["estimate"]["method"] == "migrated"),
                "{v}: 0.56 の見本には推定の出し方 migrated の値がある"
            );
        }
        // 0.53 から: 住宅の購入の種類（新築か中古か）と長期優良住宅か（0052 の追記 2026-11-03・0112）
        let typed = now["household"]["request"]["input"]["household"]["residences"]
            .as_array()
            .map(|l| l.iter().any(|r| r["purchase"]["newBuild"].is_boolean()))
            .unwrap_or(false);
        assert_eq!(
            typed,
            migrate::parse(v).unwrap() >= (0, 53),
            "{v}: 住宅の購入の種類は 0.53 からの見本"
        );
        // 0.54 から: 推定の元の印（事務所の推定の値から作った推定。0111 の追記 2026-11-03）。前の版の推定は印を持たない（公式の目安から作った推定）
        let marked = now["household"]["request"]["input"]["household"]["employmentPeriods"]
            .as_array()
            .map(|l| {
                l.iter().any(|p| {
                    p["salary"]["bonus"]["estimate"]["source"]["kind"] == "office"
                        && p["salary"]["bonus"]["estimate"]["source"]["values"]
                            .as_object()
                            .is_some_and(|m| !m.is_empty())
                })
            })
            .unwrap_or(false);
        assert_eq!(
            marked,
            migrate::parse(v).unwrap() >= (0, 54),
            "{v}: 推定の元の印は 0.54 からの見本"
        );
        // 0.55 から: 注文住宅の土地と引き渡しの前の支払い（0115）
        let custom = now["household"]["request"]["input"]["household"]["residences"]
            .as_array()
            .map(|l| l.iter().any(|r| r["purchase"]["land"].is_object()))
            .unwrap_or(false);
        assert_eq!(
            custom,
            migrate::parse(v).unwrap() >= (0, 55),
            "{v}: 注文住宅の土地は 0.55 からの見本"
        );
        // 0.52 から: 低解約返戻金型（払込中の率・年齢ごとの率の点）とアカウント型（積立の部分）。0055 の追記 2026-11-03
        let contracts = now["household"]["request"]["input"]["household"]["insuranceContracts"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let low = contracts.iter().any(|c| {
            c["subtype"] == "lowSurrender"
                && c["simple"]["returnRateDuring"].is_string()
                && c["simple"]["returnRatePoints"]
                    .as_array()
                    .is_some_and(|p| !p.is_empty() && p.iter().all(|x| x["id"].is_string()))
        });
        let account = contracts
            .iter()
            .any(|c| c["subtype"] == "account" && c["simple"]["account"]["after"].is_string());
        let since_052 = migrate::parse(v).unwrap() >= (0, 52);
        assert_eq!(
            low, since_052,
            "{v}: 低解約返戻金型の契約は 0.52 からの見本"
        );
        assert_eq!(
            account, since_052,
            "{v}: アカウント型の契約は 0.52 からの見本"
        );
        // 0.57 から: 世帯の区画には会社の入力を持たない（拡張領域へ移した。0114 の9）
        assert!(
            now["household"].get("companyBs").is_none(),
            "{v}: 世帯の区画には会社の入力を持たない"
        );
        if migrate::parse(v).unwrap() >= (0, 50) {
            // 0.50 から: 会社と合わせたバランスシートの入力（計算の要求の外。0107）。0.57 から拡張領域 ext.official.combinedBs（0114）
            let c = &now["ext"]["ext.official.combinedBs"];
            assert!(c["amounts"]["cash"].is_u64(), "{v}: 会社の現預金");
            assert_eq!(c["asOf"], "2026-09", "{v}: 会社の基準日");
            assert_eq!(
                now["extDefinitions"]["ext.official.combinedBs"]["by"], "ext.official.combinedBs",
                "{v}: 拡張項目の定義"
            );
            assert!(
                now["household"]["request"]["input"]
                    .get("companyBs")
                    .is_none(),
                "{v}: 計算の要求には入れない"
            );
            // 0.56 までの見本は変換の段が移し、引き継いだことを meta に記録する
            let moved = now["meta"]["extTransfers"]
                .as_array()
                .is_some_and(|l| l.iter().any(|r| r["to"] == "ext.official.combinedBs"));
            assert_eq!(
                moved,
                migrate::parse(v).unwrap() < (0, 57),
                "{v}: 引き継ぎの記録"
            );
        } else {
            assert!(
                now["ext"].get("ext.official.combinedBs").is_none(),
                "{v}: 前の版の世帯は会社の入力なし"
            );
        }
        if migrate::parse(v).unwrap() >= (0, 59) {
            // 0.59 から（0120）: その他の資産の中身の細目（表示だけ。計算には使わない）
            let h = &now["household"]["request"]["input"]["household"];
            let subs: Vec<&str> = h["accounts"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|a| a["subtype"].as_str())
                .collect();
            for s in [
                "preciousMetal",
                "art",
                "membership",
                "securityDeposit",
                "businessAsset",
            ] {
                assert!(subs.contains(&s), "{v}: その他の資産の中身の細目 {s}");
            }
            // 0.60 から（0122）: 暗号資産は器の種類。0.59 の見本の細目「暗号資産」は、変換の段が器の種類へ移す
            assert!(
                !subs.contains(&"cryptoAsset"),
                "{v}: その他の資産の細目に暗号資産は無い"
            );
            let crypto: Vec<&serde_json::Value> = h["accounts"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|a| a["kind"] == "cryptoAsset")
                .collect();
            assert_eq!(crypto.len(), 1, "{v}: 暗号資産の器");
            assert_eq!(
                crypto[0]["id"], "00000000-0000-4000-8000-000000005902",
                "{v}: 暗号資産の器の ID"
            );
            let moved = now["household"]["notices"]
                .as_array()
                .is_some_and(|l| l.iter().any(|n| n["kind"] == "cryptoAccounts"));
            assert_eq!(moved, *v == "0.59", "{v}: 暗号資産を移した知らせ");
            // 0.62 から（0124）: 暗号資産を2028年から取り崩す。前の版の暗号資産のある見本には、変換の段が知らせを足す
            let separate = now["household"]["notices"]
                .as_array()
                .is_some_and(|l| l.iter().any(|n| n["kind"] == "cryptoSeparateTax"));
            assert_eq!(
                separate,
                migrate::parse(v).unwrap() < (0, 62),
                "{v}: 暗号資産を2028年から取り崩す知らせ"
            );
            if migrate::parse(v).unwrap() >= (0, 62) {
                assert_eq!(
                    crypto[0]["cryptoTaxation"], "separate",
                    "{v}: 暗号資産を売ったときの税の扱い"
                );
                assert_eq!(
                    crypto[0]["costBasis"]["value"], 1200000,
                    "{v}: 暗号資産の取得価額"
                );
            }
        }
        // 0.63 から（0125）: Web のヒアリングの依頼の記録（取り込みの記録の区画 hearing.web）。変換で中身を変えない
        let web = now["hearing"]["web"].as_array();
        if migrate::parse(v).unwrap() >= (0, 63) {
            let w = web.expect("0.63 の見本に Web のヒアリングの依頼の記録がある");
            assert_eq!(
                w[0]["record"]["requestId"], "R-7K3P9Q",
                "{v}: Web の依頼番号"
            );
            assert_eq!(
                w[0]["files"][0]["mime"], "image/jpeg",
                "{v}: 受け取った書類"
            );
            // 0.70 から（0158）: 延長の上限・分岐の答え・受け取った書類の送りの記録。変換で書き足さない
            if migrate::parse(v).unwrap() >= (0, 70) {
                assert_eq!(
                    w[0]["record"]["limitAt"], "2027-02-03T09:00:00Z",
                    "{v}: 延長の上限"
                );
                assert_eq!(w[0]["received"]["gates"]["child"], 0, "{v}: 分岐の答え");
                assert_eq!(
                    w[0]["batches"].as_array().map(Vec::len),
                    Some(2),
                    "{v}: 受け取った書類の送りの記録"
                );
            } else {
                assert!(
                    w[0].get("batches").is_none() && w[0]["received"].get("gates").is_none(),
                    "{v}: 送りの記録と分岐の答えは変換で書き足さない"
                );
            }
            // 0.71 から（0190）: 書類の持ち主。変換で書き足さない
            let docs = w[0]["record"]["selection"]["documents"].as_array().unwrap();
            if migrate::parse(v).unwrap() >= (0, 71) {
                assert_eq!(docs[0]["owner"], "self", "{v}: 書類の持ち主");
                assert_eq!(docs[1]["owner"], "spouse", "{v}: 書類の持ち主");
                assert_eq!(docs[1]["kind"], "deposits", "{v}: 足した書類の種類");
            } else {
                assert!(
                    docs.iter().all(|d| d.get("owner").is_none()),
                    "{v}: 書類の持ち主は変換で書き足さない"
                );
            }
            // 0.72 から（0191）: 受け取った書類のファイルの見た・保存したの日時。変換で書き足さない
            if migrate::parse(v).unwrap() >= (0, 72) {
                assert_eq!(
                    w[0]["files"][0]["savedAt"], "2026-11-08T12:05:00Z",
                    "{v}: 保存したの日時"
                );
                assert_eq!(
                    w[0]["files"][1]["viewedAt"], "2026-11-08T12:10:00Z",
                    "{v}: 見たの日時"
                );
            } else {
                assert!(
                    w[0]["files"].as_array().is_some_and(|f| f
                        .iter()
                        .all(|x| x.get("viewedAt").is_none() && x.get("savedAt").is_none())),
                    "{v}: 見た・保存したの日時は変換で書き足さない"
                );
            }
            // 0.73 から（0192）: ご相談したいことの話題・ひな形の名前・独自の質問の答えの形・選んだ話題。変換で書き足さない
            let sel = &w[0]["record"]["selection"];
            if migrate::parse(v).unwrap() >= (0, 73) {
                assert_eq!(
                    sel["topics"][1], "老後のお金・年金",
                    "{v}: ご相談したいことの話題"
                );
                assert_eq!(sel["name"], "シンプル", "{v}: ひな形の名前");
                assert_eq!(
                    sel["custom"][0]["answer"], "yesNo",
                    "{v}: 独自の質問の答えの形"
                );
                assert_eq!(w[0]["received"]["topics"][0], "教育費", "{v}: 選んだ話題");
            } else {
                assert!(
                    sel.get("topics").is_none()
                        && sel.get("name").is_none()
                        && w[0]["received"].get("topics").is_none(),
                    "{v}: 話題・ひな形の名前は変換で書き足さない"
                );
            }
        } else {
            assert!(
                web.is_none(),
                "{v}: 0.63 より前の版に Web の依頼の記録は無い"
            );
        }
        if migrate::parse(v).unwrap() >= (0, 66) {
            // 0.66 から（0052・0025 の追記 2026-11-07）: 住まいを売ったときに住宅ローンを返すか・持ち家の評価の入れ方
            let residences = now["household"]["request"]["input"]["household"]["residences"]
                .as_array()
                .unwrap();
            assert!(
                residences
                    .iter()
                    .any(|r| r["sale"]["repayLoan"] == false && r["valuation"]["basis"] == "market"),
                "{v}: 売ったときに住宅ローンを返さない・今の時価で入れた持ち家"
            );
        } else {
            let residences = now["household"]["request"]["input"]["household"]["residences"]
                .as_array()
                .map(|a| a.to_vec())
                .unwrap_or_default();
            assert!(
                residences
                    .iter()
                    .all(|r| r["sale"].get("repayLoan").is_none()
                        && r["valuation"].get("basis").is_none()),
                "{v}: 0.66 より前の版に住まいの売却の返済・評価の入れ方は無い"
            );
        }
        // 0.67 から（0137）: 前提条件の預金の利回り。前の版の見本は変換の段で既定の値（0.1%）が入る。0.67 の見本は 0.2% と、取得の年月だけの取得
        let deposit = &now["household"]["request"]["input"]["assumptions"]["depositReturn"];
        if migrate::parse(v).unwrap() >= (0, 67) {
            assert_eq!(deposit["default"], "0.002", "{v}: 預金の利回り");
            let accounts = now["household"]["request"]["input"]["household"]["accounts"]
                .as_array()
                .unwrap();
            assert!(
                accounts
                    .iter()
                    .any(|a| a["property"]["acquisition"]["at"] == "2012-04"
                        && a["property"]["acquisition"].get("price").is_none()),
                "{v}: 取得の年月だけの取得"
            );
        } else if now["household"]["request"]["input"]["assumptions"].is_object() {
            assert_eq!(
                deposit["default"], "0.001",
                "{v}: 変換の段で預金の利回りの既定の値が入る"
            );
        }
        if migrate::parse(v).unwrap() >= (0, 65) {
            // 0.65 から（0126）: 収益不動産の家賃の入れ方（今の実際の家賃収入）と減価償却の引き継ぎ（確定申告の数字）
            let accounts = now["household"]["request"]["input"]["household"]["accounts"]
                .as_array()
                .unwrap();
            assert!(
                accounts
                    .iter()
                    .any(|a| a["property"]["rental"]["rentBy"] == "actual"
                        && a["property"]["depreciationCarryover"]["year"] == 2025
                        && a["property"]["depreciationCarryover"]["building"]["annual"] == 360000),
                "{v}: 今の実際の家賃収入で入れ、減価償却を引き継いだ物件"
            );
        } else {
            let accounts = now["household"]["request"]["input"]["household"]["accounts"]
                .as_array()
                .unwrap();
            assert!(
                accounts
                    .iter()
                    .all(|a| a["property"]["rental"].get("rentBy").is_none()
                        && a["property"].get("depreciationCarryover").is_none()),
                "{v}: 0.65 より前の版に家賃の入れ方・減価償却の引き継ぎは無い"
            );
        }
        if migrate::parse(v).unwrap() >= (0, 64) {
            // 0.64 から（0123 の追記 2026-11-05）: 貸していない不動産の持ち始める時点・建物が建った年と構造
            let accounts = now["household"]["request"]["input"]["household"]["accounts"]
                .as_array()
                .unwrap();
            assert!(
                accounts.iter().any(|a| a["subtype"] == "vacantHouse"
                    && a["holdFrom"]["at"].is_string()
                    && a["builtYear"].is_number()
                    && a["structure"] == "wood"),
                "{v}: 持ち始める時点のある空き家"
            );
        }
        if migrate::parse(v).unwrap() >= (0, 61) {
            // 0.61 から（0123）: 売る予定・取得の年月・貸していない不動産の細目・つながる毎年の費用の行
            let h = &now["household"]["request"]["input"]["household"];
            let accounts = h["accounts"].as_array().unwrap();
            assert!(
                accounts.iter().any(|a| a["subtype"] == "villa"
                    && a["sale"]["at"].is_object()
                    && a["acquiredAt"].is_string()),
                "{v}: 売る予定のある別荘"
            );
            assert!(
                accounts
                    .iter()
                    .any(|a| a["kind"] == "otherAsset" && a["sale"]["taxation"] == "nonTaxable"),
                "{v}: 税の扱いを選んだその他の資産の売る予定"
            );
            assert!(
                h["periodicExpenses"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|p| p["kind"] == "assetCost" && p["object"].is_string()),
                "{v}: つながる毎年の費用の行"
            );
        }
        if *v == "0.48" {
            // 0.48 から: 役員として働く人の家計の側（自社株〔出資額〕・会社への貸付金・会社からの借入金・会社の借入の連帯保証の額）と、
            // 家計の体力の目安の分母（0105）
            let h = &now["household"]["request"]["input"]["household"];
            let subs: Vec<&str> = h["accounts"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|a| a["subtype"].as_str())
                .collect();
            assert_eq!(
                subs,
                ["ownCompanyShares", "loanToCompany"],
                "{v}: その他の資産の細目"
            );
            assert!(
                h["debts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|d| d["subtype"] == "companyLoan" && d["kind"] == "other"),
                "{v}: 会社からの借入金"
            );
            assert!(
                h["members"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|m| m["companyGuarantee"]["value"].is_u64()),
                "{v}: 会社の借入の連帯保証の額"
            );
            assert_eq!(
                now["display"]["balance"]["guide"]["basis"], "livingLoan",
                "{v}: 体力の目安の分母"
            );
        }
        if *v == "0.47" {
            // 0.47 から: 奨学金を返す人・第一種の奨学金の返済・子の年齢で持つ成人式（0104）
            let h = &now["household"]["request"]["input"]["household"];
            let repaid: Vec<&serde_json::Value> = h["goals"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|g| g["education"]["scholarships"].as_array())
                .flatten()
                .map(|s| &s["repaidBy"])
                .collect();
            assert!(
                repaid.iter().any(|r| *r == "child"),
                "{v}: 子が返す奨学金がある"
            );
            assert!(
                repaid.iter().any(|r| *r == "household"),
                "{v}: 世帯で返す奨学金がある"
            );
            assert!(
                h["debts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|d| d["subtype"] == "scholarshipFree"),
                "{v}: 第一種の奨学金の返済がある"
            );
            assert!(
                h["periodicExpenses"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|p| p["from"]["memberAge"]["ageSwitch"] == "schoolYearJanuary"),
                "{v}: 子の年齢で持つ成人式の行がある"
            );
        }
        if migrate::parse(v).unwrap() < (0, 47) {
            // 前の版の奨学金は、変換の段で世帯で返す（前の計算のまま）
            for s in now["household"]["request"]["input"]["household"]["goals"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|g| g["education"]["scholarships"].as_array())
                .flatten()
            {
                assert_eq!(s["repaidBy"], "household", "{v}: 前の奨学金は世帯で返す");
            }
        }
        if *v == "0.46" {
            // 0.46 から: 夢プランの夢（種類 dream・順位・計算に入れるか・ひとことメモ）と子への援助の見込み（priority。0103）
            let h = &now["household"]["request"]["input"]["household"];
            let dreams: Vec<&serde_json::Value> = h["periodicExpenses"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|p| p["kind"] == "dream")
                .collect();
            assert_eq!(dreams.len(), 3, "{v}: 夢が3件");
            assert!(
                dreams.iter().any(|p| p["dream"]["include"] == false),
                "{v}: 計算に入れない夢がある"
            );
            assert!(
                dreams.iter().all(|p| p["dream"]["rank"].is_u64()),
                "{v}: 夢は順位を持つ"
            );
            let gifts: Vec<&serde_json::Value> = h["goals"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|g| g["education"]["gifts"].as_array())
                .flatten()
                .collect();
            assert!(
                gifts.iter().any(|x| x["priority"] == "want"),
                "{v}: 見込みが「不確実」（want）の子への援助がある"
            );
        }
        if *v == "0.45" {
            // 0.45 から: 車の買い替え（この1台だけ・○歳まで）とリース・長期レンタル（0101）
            let cars = now["household"]["request"]["input"]["household"]["cars"]
                .as_array()
                .unwrap();
            let kinds: Vec<&str> = cars
                .iter()
                .filter_map(|c| c["purchase"]["replace"]["kind"].as_str())
                .collect();
            assert_eq!(
                kinds.iter().filter(|k| **k == "none").count(),
                2,
                "{v}: 今の車に乗り続ける・この1台だけ"
            );
            assert!(kinds.contains(&"until"), "{v}: ○歳まで買い替える");
            let lease = cars
                .iter()
                .find(|c| c.get("lease").is_some())
                .expect("0.45 の見本にはリース・長期レンタルの車がある");
            assert!(
                lease.get("purchase").is_none(),
                "{v}: リースの車は購入を持たない"
            );
            assert_eq!(lease["lease"]["type"], "longRental");
        }
        if *v == "0.44" {
            // 0.44 から: 書類で確かめる欄（住民税の年税額）の「わからない」（書類待ち）は残る（0041 の追記 2026-10-31）
            let t = &now["household"]["request"]["input"]["household"]["residentTaxAssessments"][0];
            assert_eq!(t["amount"]["state"], "unknown", "{v}: 住民税の書類待ち");
        }
        if migrate::parse(v).unwrap() < (0, 44) {
            // 0.44 への変換の後は、書類で確かめる欄でない所に「わからない」が残らない（年収など）
            for p in now["household"]["request"]["input"]["household"]["employmentPeriods"]
                .as_array()
                .into_iter()
                .flatten()
            {
                assert_ne!(
                    p["salary"]["annual"]["state"], "unknown",
                    "{v}: 年収の「わからない」は推定に"
                );
            }
        }
        if *v == "0.43" {
            // 0.43 から: 基本生活費の新しい内訳と前の分け方の内訳（0100）
            let cats: Vec<&str> = now["household"]["request"]["input"]["household"]
                ["livingExpenses"][0]["categories"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|c| c["category"].as_str())
                .collect();
            for c in [
                "communication",
                "transit",
                "pocketAndSocial",
                "other",
                "transport",
            ] {
                assert!(cats.contains(&c), "{v}: 内訳 {c}");
            }
        }
        if *v == "0.42" {
            // 0.42 から: 高専と専門職大学院（法科大学院）の段（0090）
            let stages: Vec<&serde_json::Value> = now["household"]["request"]["input"]["household"]
                ["goals"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|g| g["education"]["stages"].as_array())
                .flatten()
                .collect();
            assert!(stages.iter().any(|s| s["stage"] == "kosen"));
            assert!(stages
                .iter()
                .any(|s| s["stage"] == "graduateProfessional" && s["field"] == "law"));
        }
        if *v == "0.41" {
            // 0.41 から: 大学院の段とインターナショナルスクール（0089）
            let stages: Vec<&serde_json::Value> = now["household"]["request"]["input"]["household"]
                ["goals"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|g| g["education"]["stages"].as_array())
                .flatten()
                .collect();
            assert!(stages.iter().any(|s| s["stage"] == "graduateMaster"));
            assert!(stages.iter().any(|s| s["sector"] == "international"));
        }
        if *v == "0.40" {
            // 0.40 から: 教育の目標の留学（0088）
            let goals = now["household"]["request"]["input"]["household"]["goals"]
                .as_array()
                .unwrap();
            let abroad: Vec<&serde_json::Value> = goals
                .iter()
                .filter_map(|g| g["education"]["abroad"].as_array())
                .flatten()
                .collect();
            assert!(abroad
                .iter()
                .any(|a| a["kind"] == "leave" && a["onContingency"]["mode"] == "stop"));
            assert!(abroad
                .iter()
                .any(|a| a["kind"] == "credit" && a["amount"].is_number()));
        }
        if *v == "0.39" {
            // 0.39 から: 教育の段の給食費の選び方・部活動などの費用・保育料とは別にかかるお金（0062・0029 の追記 2026-10-30）
            let goals = now["household"]["request"]["input"]["household"]["goals"]
                .as_array()
                .unwrap();
            let stages: Vec<&serde_json::Value> = goals
                .iter()
                .filter_map(|g| g["education"]["stages"].as_array())
                .flatten()
                .collect();
            assert!(stages.iter().any(|s| s["schoolLunch"] == "free"));
            assert!(stages.iter().any(|s| s["clubAnnual"].is_number()));
            assert!(stages
                .iter()
                .any(|s| s["stage"] == "nursery" && s["extraAnnual"].is_number()));
        }
        if *v == "0.9" {
            // 0.9 から: 教育の目標の保育所の段の保育の時間・自治体の水準の割合（月額は空）と、給食費の選び方（0029）
            let goals = now["household"]["request"]["input"]["household"]["goals"]
                .as_array()
                .unwrap();
            let stages: Vec<&serde_json::Value> = goals
                .iter()
                .filter_map(|g| g["education"]["stages"].as_array())
                .flatten()
                .collect();
            let nursery = stages
                .iter()
                .find(|s| s["stage"] == "nursery")
                .expect("0.9 の見本には保育所の段がある");
            assert_eq!(nursery["hours"], "short");
            assert!(nursery["feeRatio"].is_string());
            assert!(
                nursery.get("monthly").is_none(),
                "月額は空（収入から自動で計算）"
            );
            assert!(
                goals
                    .iter()
                    .any(|g| g["education"]["schoolLunch"] == "free"),
                "0.9 の見本には給食費の選び方がある"
            );
        }
        if *v == "0.10" {
            // 0.10 から: 持ち帰り用のレポートの書き出しの記録（きっかけ takeaway。パスワードの有無だけ。0030）
            let tk = now["snapshots"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["trigger"] == "takeaway")
                .expect("0.10 の見本には持ち帰り用のレポートの控えがある");
            assert_eq!(tk["takeaway"]["password"], true);
            assert!(tk["takeaway"].get("addressee").is_none());
        }
        if *v == "0.11" || *v == "0.12" {
            // 0.11 から: 黒字のうち貯まる割合（期間で変える組つき）（0031）
            let a = &now["household"]["request"]["input"]["assumptions"];
            assert_eq!(a["surplusSaving"]["ratio"], "0.6");
            assert!(a["surplusSaving"]["changes"]
                .as_array()
                .is_some_and(|c| !c.is_empty()));
            // 0.12 から: 生活防衛資金は持たない（0.11 の見本の値は変換の段で捨てる。0031 の追記）
            if *v == "0.11" {
                assert_eq!(
                    expected["household"]["request"]["input"]["assumptions"]["emergencyReserve"]
                        ["months"],
                    6
                );
            }
            assert!(
                a.get("emergencyReserve").is_none(),
                "{v}: 生活防衛資金は捨てる"
            );
        }
        if migrate::parse(v).unwrap() >= (0, 13) {
            // 0.13 から: 資産と負債のタブの表示の設定に、お金の3つの分け方（何か月分・何年先まで・呼び方。0032）
            let m = &now["display"]["balance"]["moneyThree"];
            assert_eq!(m["months"], 3);
            assert_eq!(m["years"], 15);
            assert_eq!(m["wording"], "time");
        } else {
            assert!(
                now["display"]["balance"].get("moneyThree").is_none(),
                "{v}: お金の3つの分け方の設定は 0.13 から（変換の段では足さない）"
            );
        }
        if migrate::parse(v).unwrap() >= (0, 77) {
            // 0.77 から: 家計の体力の目安を表示するか（0027 の 2026-11-13 の追記）。0.77 の見本は表示しない
            assert_eq!(now["display"]["balance"]["health"], false);
        } else {
            assert!(
                now["display"]["balance"].get("health").is_none(),
                "{v}: 家計の体力の目安を表示するかは 0.77 から（変換の段では足さない＝表示する）"
            );
        }
        // 0.79 から: 自営の働き方の期間の個人事業税の業種の区分（0155 の 2026-11-15 の追記）。0.79 の見本は配偶者の60歳からの自営に第3種
        let classes: Vec<&Value> = now["household"]["request"]["input"]["household"]
            ["employmentPeriods"]
            .as_array()
            .map(|ps| {
                ps.iter()
                    .filter_map(|p| p["business"].get("businessTaxClass"))
                    .collect()
            })
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 79) {
            assert_eq!(classes, vec![&Value::from("class3")]);
        } else {
            assert!(
                classes.is_empty(),
                "{v}: 個人事業税の業種の区分は 0.79 から（変換の段では足さない＝第1種）"
            );
        }
        // 0.81 から: 口座の名前（accounts[].label。0223）。0.81 の見本は預金・NISA・課税口座の3つに名前（2つは同じ金融機関）
        let labels: Vec<&Value> = now["household"]["request"]["input"]["household"]["accounts"]
            .as_array()
            .map(|xs| xs.iter().filter_map(|a| a.get("label")).collect())
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 81) {
            assert_eq!(
                labels,
                vec![
                    &Value::from("架空のさくら銀行（給与振込）"),
                    &Value::from("架空のみどり証券"),
                    &Value::from("架空のみどり証券")
                ]
            );
        } else {
            assert!(
                labels.is_empty(),
                "{v}: 口座の名前は 0.81 から（変換の段では足さない＝名前なし）"
            );
        }
        if *v == "0.3" {
            assert!(now.get("snapshots").is_some(), "0.3 の見本には控えがある");
        }
        // 0.14 から: 明細の取り込みの記録（任意。0034）。中身は変換で変えない。元のファイルは持たない（指紋と大きさだけ）
        if let Some(st) = now.get("statements") {
            assert!(
                migrate::parse(v).unwrap() >= (0, 14),
                "{v}: 0.14 より前の版に明細の取り込みの記録は無い"
            );
            assert_eq!(
                st, &expected["statements"],
                "{v}: 明細の取り込みの記録の中身は変えない"
            );
            let imp = &st["imports"][0];
            assert!(imp["file"]["sha256"]
                .as_str()
                .unwrap()
                .starts_with("sha256:"));
            assert!(imp["file"].get("bytes").is_some());
            assert_eq!(
                imp["file"].as_object().unwrap().len(),
                2,
                "{v}: 元のファイルの中身は持たない"
            );
            // 0.15 から: 確認シートの依頼の記録（任意。0034 の9）。シートの番号 → 行の対応と、ファイルの指紋と大きさだけ
            if let Some(reqs) = st.get("requests") {
                assert!(
                    migrate::parse(v).unwrap() >= (0, 15),
                    "{v}: 0.15 より前の版に確認シートの依頼の記録は無い"
                );
                let r = &reqs[0];
                assert!(r["id"].as_str().unwrap().starts_with("M-"));
                assert_eq!(r["file"].as_object().unwrap().len(), 2);
                assert!(r["rows"][0]["no"].is_u64());
                // 0.16 から: 店ごとにまとめたシートの1行は、同じ番号に複数の行（見本は 0.16 から持つ）
                let grouped = reqs.as_array().unwrap().iter().any(|q| {
                    let nos: Vec<u64> = q["rows"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|x| x["no"].as_u64().unwrap())
                        .collect();
                    let mut uniq = nos.clone();
                    uniq.sort_unstable();
                    uniq.dedup();
                    uniq.len() < nos.len()
                });
                assert_eq!(
                    grouped,
                    migrate::parse(v).unwrap() >= (0, 16),
                    "{v}: 店ごとにまとめた行の依頼の記録は 0.16 の見本から"
                );
            } else {
                assert!(
                    migrate::parse(v).unwrap() < (0, 15),
                    "{v}: 0.15 の見本には確認シートの依頼の記録がある"
                );
            }
        } else {
            assert!(
                migrate::parse(v).unwrap() < (0, 14),
                "{v}: 0.14 の見本には明細の取り込みの記録がある"
            );
        }
        // 0.17 から（0035・0036）: 贈与者は世帯の外の家族の構成員に、親・祖父母は世帯の外の家族の印を持ち、差分は当て先の形で、
        // 関係などの並びの要素は ID を持つ（古い版の見本は変換の段で）
        let hh = &now["household"]["request"]["input"]["household"];
        assert!(
            hh.get("donors").is_none(),
            "{v}: 贈与者は世帯の外の家族の構成員にする"
        );
        for m in hh["members"].as_array().unwrap() {
            if matches!(m["kind"].as_str(), Some("parent" | "grandparent")) {
                assert!(m["outside"].is_object(), "{v}: 親・祖父母は世帯の外の家族");
            }
        }
        for r in hh["relations"].as_array().unwrap() {
            assert!(r["id"].is_string(), "{v}: 関係は ID を持つ");
        }
        for p in now["proposals"].as_array().unwrap() {
            for d in p["diffs"].as_array().into_iter().flatten() {
                assert!(
                    d.get("key").is_none(),
                    "{v}: 差分に動かす項目のキーを書かない"
                );
                assert!(matches!(d["op"].as_str(), Some("set" | "add" | "remove")));
            }
        }
        // 0035 の12 の検査: valueStates の鍵の入力項目ID が登録簿にあり、同じ値を値の箱と行の両方に書かず、値の無い場所に行を書かない
        let problems =
            household_store::readings::value_state_problems(&now["household"]["request"]["input"]);
        assert!(problems.is_empty(), "{v}: {problems:?}");
        assert!(
            !now["workspace"]["shownItems"]
                .as_array()
                .unwrap()
                .iter()
                .any(Value::is_string),
            "{v}: 対策に足した項目は当て先で持つ"
        );
        if *v == "0.17" {
            // 0.17 の見本は、画面の中の形では作れない形も持つ（0035 の12）
            let spouses = hh["relations"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|r| r["type"] == "spouse")
                .count();
            assert_eq!(spouses, 2, "期間を分けた2本の配偶者の関係");
            assert!(hh["members"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["kind"] == "sibling" && m["outside"]["periods"][0]["living"] == true));
            assert!(hh["members"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["outside"].is_object() && m.get("birth").is_none()));
            assert_eq!(
                hh["debts"][0]["valueStates"]["debt.principal"]["state"],
                "unknown"
            );
            assert_eq!(now["household"]["notices"][0]["kind"], "outsideFamily");
            let ops: Vec<&str> = now["proposals"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|p| p["diffs"].as_array().unwrap().iter())
                .filter_map(|d| d["op"].as_str())
                .collect();
            assert!(ops.contains(&"add") && ops.contains(&"remove"));
            // 0.16 の鍵から読み替えた前提の差分（legacy つきで当て先に読めたもの）
            assert!(now["proposals"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|p| p["diffs"].as_array().unwrap().iter())
                .any(|d| d["target"]["plan"] == "assumptions"
                    && d["legacy"].is_object()
                    && d.get("unresolved").is_none()));
        }
        if migrate::parse(v).unwrap() >= (0, 18) {
            // 0.18 から（0040）: 段階・例外の年・器の利回りの段階・資産配分の段階・期間ごとの伸び（要素は ID を持つ）
            let pe = &hh["periodicExpenses"][0];
            assert!(
                pe["stages"][0]["id"].is_string() && pe["stages"][0]["rampYears"].is_u64(),
                "{v}: 周期的な支出の段階"
            );
            assert!(pe["exceptions"][0]["year"].is_u64(), "{v}: 例外の年");
            assert!(
                hh["residences"][0]["maintenance"]["stages"].is_array(),
                "{v}: 修繕費の段階"
            );
            assert!(
                hh["accounts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|a| a["returnStages"].is_array() && a["returnExceptions"].is_array()),
                "{v}: 器の利回りの段階と例外の年"
            );
            assert!(
                now["household"]["request"]["input"]["assumptions"]["investment"]["allocation"]
                    ["stages"]
                    .is_array(),
                "{v}: 資産配分の段階"
            );
            assert!(
                hh["employmentPeriods"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|p| p["salary"]["growth"]["rate"].is_string()),
                "{v}: 給与の増減率"
            );
        }
        // 0.19 から（0042）: 世帯の外の家族のお金（任意）。見本は親の預金・生活費・年金・一時の入金と、預金を変えるプランの差分を持つ
        let wallets: Vec<&Value> = hh["members"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m.get("wallet"))
            .collect();
        if migrate::parse(v).unwrap() >= (0, 19) {
            let w = wallets
                .first()
                .expect("0.19 の見本には世帯の外の家族のお金がある");
            assert!(w["balance"].is_object() && w["living"].is_object());
            assert!(w["lumpSums"][0]["id"].is_string());
            assert!(now["proposals"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|p| p["diffs"].as_array().unwrap().iter())
                .any(|d| d["item"] == "member.wallet" && d["at"][0] == "balance"));
        } else {
            assert!(
                wallets.is_empty(),
                "{v}: 0.19 より前の版に世帯の外の家族のお金は無い"
            );
        }
        // 0.20 から（0044）: お金の行（入るお金の行・出るお金の行に足した欄・口座の間の移し替え・受け継ぐ借金の欄。どれも任意）
        if migrate::parse(v).unwrap() >= (0, 20) {
            let incomes = hh["incomeFlows"]
                .as_array()
                .expect("0.20 の見本には入るお金の行がある");
            assert!(
                incomes
                    .iter()
                    .any(|f| f["likelihood"] == "uncertain" && f["kind"] == "inheritance"),
                "{v}: 不確かな相続"
            );
            assert!(
                incomes
                    .iter()
                    .any(|f| f["stages"][0]["id"].is_string() && f["cost"].is_object()),
                "{v}: 段階と必要経費"
            );
            assert!(
                hh["periodicExpenses"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|p| p["gift"]["purpose"] == "general" && p["payer"].is_string()),
                "{v}: あげる贈与"
            );
            assert!(
                hh["transfers"][0]["how"]["kind"] == "amount",
                "{v}: 口座の間の移し替え"
            );
            assert!(
                hh["debts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|d| d["inheritedFrom"].is_string()),
                "{v}: 受け継ぐ借金"
            );
            assert!(now["proposals"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|p| p["diffs"].as_array().unwrap().iter())
                .any(|d| d["item"] == "incomeFlow.includeInBase"));
        } else {
            assert!(
                hh.get("incomeFlows").is_none() && hh.get("transfers").is_none(),
                "{v}: 0.20 より前の版にお金の行は無い"
            );
        }
        // 0.21 から（0052・0053）: 住まいの建て方・譲渡所得の税の額・負債の名前と種類の細目・ローンの入れ方の区分（どれも任意）
        if migrate::parse(v).unwrap() >= (0, 21) {
            let homes = hh["residences"]
                .as_array()
                .expect("0.21 の見本には住まいがある");
            assert!(
                homes
                    .iter()
                    .any(|r| r["style"] == "condo" && r["sale"]["tax"]["value"].is_number()),
                "{v}: 建て方と譲渡所得の税の額"
            );
            assert!(
                hh["debts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|d| d["subtype"] == "cardLoan" && d["label"].is_string()),
                "{v}: ローンの名前と種類の細目"
            );
            assert!(
                now["household"]["loanEntry"].is_object(),
                "{v}: ローンの入れ方の区分"
            );
        } else {
            assert!(
                hh["residences"]
                    .as_array()
                    .map(|rs| rs.iter().all(|r| r.get("style").is_none()))
                    .unwrap_or(true),
                "{v}: 0.21 より前の版に建て方は無い"
            );
        }
        // 0.22 から（0057）: 退職給付の名前と学歴（どれも任意。計算には使わない）
        if migrate::parse(v).unwrap() >= (0, 22) {
            let list = hh["retirementBenefits"]
                .as_array()
                .expect("0.22 の見本には退職給付がある");
            assert!(
                list.iter()
                    .any(|b| b["kind"] == "db" && b["label"].is_string()),
                "{v}: 退職給付の名前"
            );
            // 0.58 から（0118）: 学歴は持たない。0.22〜0.57 の見本の学歴は、変換の段が外す
            let raw = expected["household"]["request"]["input"]["household"]["retirementBenefits"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            if migrate::parse(v).unwrap() >= (0, 58) {
                assert!(
                    raw.iter().all(|b| b.get("education").is_none()),
                    "{v}: 0.58 からの見本に学歴は無い"
                );
            } else {
                assert!(
                    raw.iter().any(|b| b["education"] == "highSchoolOffice"),
                    "{v}: 退職給付の学歴（見本）"
                );
            }
            assert!(
                list.iter().all(|b| b.get("education").is_none()),
                "{v}: 変換した退職給付に学歴は無い"
            );
        } else {
            assert!(
                hh["retirementBenefits"]
                    .as_array()
                    .map(|bs| bs.iter().all(|b| b.get("education").is_none()))
                    .unwrap_or(true),
                "{v}: 0.22 より前の版に学歴は無い"
            );
        }
        // 0.23 から（0063）: 教育の目標の学校外の費用の入れ方と、塾・習い事の行の種類（どれも任意）
        let goals = hh["goals"].as_array().cloned().unwrap_or_default();
        let rows_mode = goals
            .iter()
            .any(|g| g["education"]["outOfSchoolMode"] == "rows");
        let kinds = goals.iter().any(|g| {
            g["education"]["lessons"]
                .as_array()
                .map(|ls| ls.iter().any(|l| l["kind"] == "cram"))
                .unwrap_or(false)
        });
        if migrate::parse(v).unwrap() >= (0, 23) {
            assert!(rows_mode && kinds, "{v}: 学校外の費用の入れ方と行の種類");
        } else {
            assert!(
                !rows_mode && !kinds,
                "{v}: 0.23 より前の版に学校外の費用の入れ方は無い"
            );
        }
        // 0.24 から（0060・0061）: 計算の要求の入力の、相続税の目安の設定と遺したい額（どれも任意）
        let input = &now["household"]["request"]["input"];
        if migrate::parse(v).unwrap() >= (0, 24) {
            assert!(
                input["inheritanceTax"]["realEstateRatio"].is_string()
                    && input["inheritanceTax"].get("points").is_none(),
                "{v}: 相続税の目安の設定（時点は入れない）"
            );
            assert!(
                input["legacy"]["amount"]["value"].is_number(),
                "{v}: 遺したい額"
            );
        } else {
            assert!(
                input.get("legacy").is_none(),
                "{v}: 0.24 より前の版に遺したい額は無い"
            );
        }
        // 0.25 から（0054・0055）: 保険の種類の細目と名前・保障の行の被保険者と限度日数・円の目安の形・病気の想定（どれも任意）
        let contracts = hh["insuranceContracts"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 25) {
            assert!(
                contracts.iter().any(|c| c["subtype"] == "medical"
                    && c["label"].is_string()
                    && c["coverages"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|x| x["insured"].is_string())
                    && c["coverages"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|x| x["maxDays"].is_number())),
                "{v}: 種類の細目・名前・保障の行の被保険者と限度日数"
            );
            assert!(
                contracts.iter().any(|c| c["simple"]["estimate"] == true),
                "{v}: 円の目安の形"
            );
            assert!(
                now["household"]["contingency"]["illness"]["disease"].is_string(),
                "{v}: 病気の想定"
            );
        } else {
            assert!(
                contracts.iter().all(|c| c.get("subtype").is_none()),
                "{v}: 0.25 より前の版に保険の種類の細目は無い"
            );
        }
        // 0.26 から（0069）: 車の維持費の入れ方と内訳の名前つきの行（どれも任意）
        let cars = now["household"]["request"]["input"]["household"]["cars"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        if migrate::parse(v).unwrap() >= (0, 26) {
            assert!(
                cars.iter().any(|c| c["upkeepMode"] == "detail"
                    && c["upkeep"]["annual"].is_number()
                    && c["upkeepOther"].as_array().is_some_and(|o| o
                        .iter()
                        .all(|x| x["id"].is_string() && x["annual"].is_number()))),
                "{v}: 内訳で入れる車（合計の値も残す）と名前つきの行"
            );
            assert!(
                cars.iter().any(|c| c["upkeepMode"] == "total"),
                "{v}: 合計で入れる車"
            );
        } else {
            assert!(
                cars.iter()
                    .all(|c| c.get("upkeepMode").is_none() && c.get("upkeepOther").is_none()),
                "{v}: 0.26 より前の版に維持費の入れ方は無い"
            );
        }
        // 0.27 から（0070・0071）: 万一の前提の任意の欄・確かめた記録・万一の前提を上書きするプランの差分（どれも任意）
        let cg = &now["household"]["contingency"];
        if migrate::parse(v).unwrap() >= (0, 27) {
            assert!(
                cg["protection"]["method"] == "reverse"
                    && cg["incomeDrop"]["member"].is_string()
                    && cg["market"]["classes"].is_array()
                    && cg["stackMarket"] == true,
                "{v}: 万一の前提の任意の欄"
            );
            // 前提と推定の一覧の確かめた記録は 0.27〜0.91 の見本にあり、0.92（0260）の変換の段で外す
            if migrate::parse(v).unwrap() < migrate::parse(migrate::AGREED_DROPPED).unwrap() {
                assert!(
                    expected["household"]["agreed"]["current"].is_object(),
                    "{v}: 前提と推定の一覧の確かめた記録（見本の本文）"
                );
            } else {
                assert!(
                    expected["household"].get("agreed").is_none(),
                    "{v}: 0.92 からの見本に確かめた記録は無い"
                );
            }
            assert!(
                now["household"].get("agreed").is_none(),
                "{v}: 確かめた記録は今の版に残らない（0260）"
            );
            assert!(
                now["proposals"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .flat_map(|p| p["diffs"].as_array().cloned().unwrap_or_default())
                    .any(|d| d["target"]["plan"] == "contingency"
                        && d["item"] == "contingencyPremise.survivor"),
                "{v}: 万一の前提を上書きする差分"
            );
        } else {
            assert!(
                cg.get("incomeDrop").is_none() && now["household"].get("agreed").is_none(),
                "{v}: 0.27 より前の版に収入が減る場面の前提・確かめた記録は無い"
            );
        }
        // 0.28 から（0066・0067）: 受給中の遺族年金・障害年金の種類と、残した年金の記録（どれも任意）
        let flows = now["household"]["request"]["input"]["household"]["incomeFlows"].as_array();
        let typed = flows.is_some_and(|l| l.iter().any(|f| f["pensionType"].is_string()));
        if migrate::parse(v).unwrap() >= (0, 28) {
            assert!(typed, "{v}: 受給中の遺族年金・障害年金の種類");
            assert!(
                now["household"]["pensionKept"].is_object(),
                "{v}: 残した年金の記録"
            );
        } else {
            assert!(!typed, "{v}: 0.28 より前の版に受給中の年金の種類は無い");
        }
        // 0.29 から（0072）: 確かめの一覧の「次回確かめる」の印（任意）
        let marks = now["household"]["recheck"].as_array();
        if migrate::parse(v).unwrap() >= (0, 29) {
            assert!(
                marks.is_some_and(|l| !l.is_empty()
                    && l.iter().all(|m| m["id"].is_string() && m["on"].is_string())),
                "{v}: 次回確かめるの印"
            );
        } else {
            assert!(
                marks.is_none(),
                "{v}: 0.29 より前の版に次回確かめるの印は無い"
            );
        }
        // 0.30 から（0078）: 年金の記録が無い人（推計の区分）の受け取り開始（任意）
        let claimed = now["household"]["request"]["input"]["household"]["members"]
            .as_array()
            .is_some_and(|l| l.iter().any(|m| m["pensionClaim"]["basic"].is_object()));
        if migrate::parse(v).unwrap() >= (0, 30) {
            assert!(claimed, "{v}: 推計の区分の受け取り開始");
        } else {
            assert!(
                !claimed,
                "{v}: 0.30 より前の版に推計の区分の受け取り開始は無い"
            );
        }
        // 0.31 から（0079）: 収益不動産の物件を見分ける欄（任意。表示用）
        let named = now["household"]["request"]["input"]["household"]["accounts"]
            .as_array()
            .is_some_and(|l| {
                l.iter()
                    .any(|a| a["property"]["name"].is_string() && a["property"]["kind"].is_string())
            });
        if migrate::parse(v).unwrap() >= (0, 31) {
            assert!(named, "{v}: 収益不動産の物件名と種類");
        } else {
            assert!(!named, "{v}: 0.31 より前の版に物件名と種類は無い");
        }
        // 0.32 から（0080）: 収益不動産のお金の欄（取得の内訳・経費の費目・大きな修繕・民泊・宿。任意）
        let money = now["household"]["request"]["input"]["household"]["accounts"]
            .as_array()
            .is_some_and(|l| {
                l.iter().any(|a| {
                    a["property"]["acquisition"]["parts"].is_object()
                        && a["property"]["expenses"]["items"].is_object()
                        && a["property"]["repairs"].is_array()
                }) && l.iter().any(|a| a["property"]["lodging"].is_object())
            });
        if migrate::parse(v).unwrap() >= (0, 32) {
            assert!(money, "{v}: 収益不動産のお金の欄");
        } else {
            assert!(!money, "{v}: 0.32 より前の版に収益不動産のお金の欄は無い");
        }
        // 0.33 から（0081）: 税と出口の欄（売ったときにローンを返すか・民泊・宿の所得の区分・申告の仕方。任意）
        let exit = now["household"]["request"]["input"]["household"]["accounts"]
            .as_array()
            .is_some_and(|l| {
                l.iter()
                    .any(|a| a["property"]["sale"]["repayLoan"].is_boolean())
                    && l.iter()
                        .any(|a| a["property"]["lodging"]["incomeKind"].is_string())
            })
            && now["household"]["request"]["input"]["household"]["members"]
                .as_array()
                .is_some_and(|l| l.iter().any(|m| m["taxReturn"]["method"].is_string()));
        if migrate::parse(v).unwrap() >= (0, 33) {
            assert!(exit, "{v}: 収益不動産の税と出口の欄");
        } else {
            assert!(!exit, "{v}: 0.33 より前の版に税と出口の欄は無い");
        }
        // 0.34 から（0083）: 入力項目の選び方（任意）
        let choice = now["household"]["itemChoice"]["hidden"]
            .as_array()
            .is_some_and(|l| !l.is_empty() && l.iter().all(Value::is_string))
            && now["household"]["itemChoice"]["levels"].is_object();
        if migrate::parse(v).unwrap() >= (0, 34) {
            assert!(choice, "{v}: 入力項目の選び方");
        } else {
            assert!(
                now["household"]["itemChoice"].is_null(),
                "{v}: 0.34 より前の版に入力項目の選び方は無い"
            );
        }
        // 0.35 から（0041・0055）: 確かめの注意の「確認した」の印（任意）
        let acks = now["household"]["noticeAcks"].as_array().is_some_and(|l| {
            !l.is_empty()
                && l.iter().all(|a| {
                    a["id"].is_string()
                        && a["on"].is_string()
                        && a["of"]
                            .as_array()
                            .is_some_and(|o| !o.is_empty() && o.iter().all(Value::is_string))
                })
        });
        if migrate::parse(v).unwrap() >= (0, 35) {
            assert!(acks, "{v}: 確かめの注意の「確認した」の印");
        } else {
            assert!(
                now["household"]["noticeAcks"].is_null(),
                "{v}: 0.35 より前の版に「確認した」の印は無い"
            );
        }
        // 0.36 から（0085）: 就業不能・収入が減るの場面の配偶者の働き方（任意）
        let partner = now["household"]["contingency"]["partnerWork"]
            .as_object()
            .is_some_and(|scenes| {
                !scenes.is_empty()
                    && scenes.iter().all(|(k, v)| {
                        (k == "disability" || k == "income")
                            && v.as_object()
                                .is_some_and(|m| m.values().all(|w| w["type"].is_string()))
                    })
            });
        if migrate::parse(v).unwrap() >= (0, 36) {
            assert!(partner, "{v}: 就業不能・収入が減るの場面の配偶者の働き方");
        } else {
            assert!(
                now["household"]["contingency"]["partnerWork"].is_null(),
                "{v}: 0.36 より前の版に就業不能・収入が減るの配偶者の働き方は無い"
            );
        }
        // 0.37 から（0086）: 入るお金の行の表の行「雑所得」と、事業所得として扱う副業の行
        let rows: Vec<(String, String)> = now["household"]["request"]["input"]["household"]
            ["incomeFlows"]
            .as_array()
            .map(|l| {
                l.iter()
                    .filter(|f| f["kind"] == "sideJob")
                    .map(|f| {
                        (
                            f["row"].as_str().unwrap_or("").to_string(),
                            f["taxTreatment"].as_str().unwrap_or("").to_string(),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        let misc_row = rows
            .iter()
            .any(|(r, _)| r == "cf.income.other.miscellaneous");
        if migrate::parse(v).unwrap() >= (0, 37) {
            assert!(misc_row, "{v}: 表の行「雑所得」の副業の行");
            assert!(
                rows.iter()
                    .any(|(r, t)| r == "cf.income.business" && t == "business"),
                "{v}: 事業所得として扱う副業の行"
            );
        } else {
            assert!(!misc_row, "{v}: 0.37 より前の版に表の行「雑所得」は無い");
        }
        // 0.38 から（0047 の追記 2026-10-29 の2）: 給与からの推定のままの標準報酬月額は書かない（どの版も変換の後には無い）。
        // 0.38 の見本は、配偶者の働き方の期間を空欄（給与から毎年決め直す）にしている
        let periods = now["household"]["request"]["input"]["household"]["employmentPeriods"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let not_entered = |b: &serde_json::Value| {
            b.is_null()
                || (b["state"] == "estimated" && b["origin"]["kind"] == "auto")
                || (b["state"] == "unknown"
                    && b["substitute"]["origin"]["kind"] == "auto"
                    && b["substitute"]["estimate"]["method"] == "derived")
        };
        for p in &periods {
            let smr = &p["standardMonthlyRemuneration"];
            assert!(
                smr.is_null() || !(not_entered(&smr["health"]) && not_entered(&smr["pension"])),
                "{v}: 推定のままの標準報酬月額が残っている（{}）",
                p["id"]
            );
        }
        if migrate::parse(v).unwrap() >= (0, 38) {
            assert!(
                periods
                    .iter()
                    .any(|p| p.get("salary").is_some()
                        && p.get("standardMonthlyRemuneration").is_none()),
                "{v}: 標準報酬月額が空欄の給与の期間"
            );
        }
        // 鍵が違えば開かない
        let mut wrong = key;
        wrong[0] ^= 1;
        assert!(container::open_household(&bytes, &wrong).is_err());
    }
}

/// 今の版の見本を作る（手で流す。見本は消さない・作り直さない。新しい版を足すときだけ）:
/// `FIXTURE_SOURCE=<画面の本文の JSON> cargo test -p household-store --test format_fixtures -- --ignored regenerate_fixture`
/// 画面の本文は app/ で `WRITE_HOUSEHOLD_FIXTURE_SOURCE=<出力先> npx vitest run test/store.test.ts` で作る
#[test]
#[ignore]
fn regenerate_fixture() {
    let src = std::env::var("FIXTURE_SOURCE").expect("FIXTURE_SOURCE");
    let dir = base().join(migrate::CURRENT);
    assert!(
        !dir.join("household.lphf").exists(),
        "見本は消さない・作り直さない（{}）",
        dir.display()
    );
    std::fs::create_dir_all(&dir).unwrap();
    let seed = format!(
        "lifeplan household-format fixture {} (test key, not a secret)",
        migrate::CURRENT
    );
    std::fs::write(dir.join("key.txt"), format!("{seed}\n\n試験用の鍵は、1行目の文字列（UTF-8）の SHA-256。秘密ではない。中身は架空のモデル世帯。\n")).unwrap();
    let mut body: serde_json::Value = serde_json::from_slice(&std::fs::read(src).unwrap()).unwrap();
    // 誰が直したかの記録（0.2 から。0023 の6）と見本の中身（0.87 から。0247）は、元の本文の meta にあれば残す。
    // 見本の本文（meta.sample あり）は顧客番号を持たない
    let carried = body["meta"].clone();
    body["meta"] = serde_json::json!({
        "format": household_store::HOUSEHOLD_FORMAT,
        "formatVersion": migrate::CURRENT,
        "savedAt": "2026-10-18T00:00:00Z",
        "appVersion": "0.1.0",
    });
    if carried.get("sample").is_none() {
        body["meta"]["customerNo"] = "A0001".into();
    }
    for k in ["savedBy", "revisions", "editors", "sample"] {
        if let Some(v) = carried.get(k) {
            body["meta"][k] = v.clone();
        }
    }
    let plain = serde_json::to_vec(&body).unwrap();
    let header = HouseholdHeader {
        cipher: String::new(),
        compression: "none".into(),
        device_id: "00000000-0000-4000-8000-000000000001".into(),
        format: household_store::HOUSEHOLD_FORMAT.into(),
        format_version: migrate::CURRENT.into(),
        generation: 1,
        household_id: "00000000-0000-4000-8000-000000000002".into(),
        key_id: "00000000-0000-4000-8000-000000000003".into(),
        nonce: String::new(),
        parent_revision: None,
    };
    let key = crypto::sha256(seed.as_bytes());
    std::fs::write(
        dir.join("household.lphf"),
        container::seal_household(header, &key, &plain),
    )
    .unwrap();
    std::fs::write(
        dir.join("body.json"),
        serde_json::to_string_pretty(&body).unwrap() + "\n",
    )
    .unwrap();
}
