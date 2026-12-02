//! 提案書の PDF の試験（0009 の「テストで確かめること」のうち、帳票の外側で付けるもの）。
//! 入力は架空のモデル世帯から作った帳票の入力（tests/fixtures。report/ で `npm run samples -- --fixture` が作る）
use report_pdf::{
    check_logo, extract_text, normalize, render_proposal, render_proposal_output, render_with_main,
    Internal, ReleaseStage, ReportBrand, ReportError, ReportFrame, Stamp, INPUT_VERSION,
    XMP_NAMESPACE,
};

const INPUT: &str = include_str!("fixtures/advisoryFeeProposal.input.json");

fn frame() -> ReportFrame {
    ReportFrame {
        stamp: Stamp {
            data_set_label: "2026.10-test".into(),
            base_month: "2026-10".into(),
        },
        notices: vec![
            "この提案書は試算です（試験の文）。".into(),
            "前提条件や計算方法の一部は担当FPが設定しています。".into(),
        ],
        internal: Internal {
            snapshot_id: Some("snap-test-1".into()),
            data_set_id: Some("ds-test".into()),
            custom_digests: vec![],
            release_stage: Some(ReleaseStage::Beta),
        },
        brand: None,
    }
}

/// 紙面に出してはいけない版の段階の印（PDF はお客さまに見せる。0009 の5 の追記 2026-12-01）
const STAGE_MARKS: &[&str] = &[
    "α",
    "β",
    "アルファ",
    "ベータ",
    "alpha",
    "beta",
    "Alpha",
    "Beta",
    "ALPHA",
    "BETA",
];

fn assert_no_stage_marks(pages: &[String]) {
    for (i, p) in pages.iter().enumerate() {
        let t = normalize(p);
        for m in STAGE_MARKS {
            assert!(
                !t.contains(&normalize(m)),
                "{}ページ目の紙面に版の段階の印（{m}）が出ている",
                i + 1
            );
        }
    }
}

/// PDF の生のバイトの中に文字列があるか（XMP は圧縮しない）
fn contains(pdf: &[u8], s: &str) -> bool {
    pdf.windows(s.len()).any(|w| w == s.as_bytes())
}

#[test]
fn renders_with_stamp_on_every_page() {
    let f = frame();
    let r = render_proposal(INPUT, &f).expect("PDF ができる");
    assert!(r.pages >= 8, "標準構成のページ数: {}", r.pages);
    assert!(!r.notices_page_added, "公式の帳票は必須の記載の欄を持つ");
    let pages = extract_text(&r.pdf).unwrap();
    assert_eq!(pages.len(), r.pages);
    let stamp = normalize(&f.stamp.text());
    for (i, p) in pages.iter().enumerate() {
        let t = normalize(p);
        assert!(t.contains(&stamp), "{}ページ目に刻印", i + 1);
    }
    // 透かし・帯の「β版・試算」は入れない（α・β の間も）
    assert_no_stage_marks(&pages);
    let all = normalize(&pages.join(""));
    for n in &f.notices {
        assert!(all.contains(&normalize(n)), "必須の記載: {n}");
    }
}

#[test]
fn same_input_gives_same_bytes() {
    let a = render_proposal(INPUT, &frame()).unwrap();
    let b = render_proposal(INPUT, &frame()).unwrap();
    assert_eq!(a.pdf, b.pdf, "同じ入力から同じ PDF（時計を使わない）");
}

#[test]
fn metadata_has_no_creator_and_internal_xmp() {
    let r = render_proposal(INPUT, &frame()).unwrap();
    let doc = lopdf::Document::load_mem(&r.pdf).unwrap();
    let info = doc
        .trailer
        .get(b"Info")
        .and_then(|o| o.as_reference())
        .and_then(|id| doc.get_dictionary(id))
        .ok();
    if let Some(info) = info {
        for k in [b"Creator".as_slice(), b"Producer".as_slice()] {
            if let Ok(v) = info.get(k) {
                let s = v.as_str().map(|b| b.to_vec()).unwrap_or_default();
                assert!(s.is_empty(), "{} は空", String::from_utf8_lossy(k));
            }
        }
    }
    assert!(contains(&r.pdf, XMP_NAMESPACE), "内部情報の名前空間");
    assert!(contains(&r.pdf, "<lp:snapshot>snap-test-1</lp:snapshot>"));
    assert!(contains(&r.pdf, "<lp:custom>false</lp:custom>"));
    for bad in ["Typst", "ファイナンシア", "Financia", "FPライズ", "FPRISE"] {
        assert!(
            !contains(&r.pdf, bad),
            "製品名・社名・作成ソフトが入らない: {bad}"
        );
    }
}

#[test]
fn release_stage_goes_to_xmp_only() {
    for (stage, value) in [
        (Some(ReleaseStage::Alpha), Some("alpha")),
        (Some(ReleaseStage::Beta), Some("beta")),
        (None, None),
    ] {
        let mut f = frame();
        f.internal.release_stage = stage;
        let r = render_proposal_output(INPUT, &f, Some("見本 花子")).unwrap();
        match value {
            Some(v) => assert!(
                contains(&r.pdf, &format!("<lp:stage>{v}</lp:stage>")),
                "版の段階は XMP に入る: {v}"
            ),
            None => assert!(!contains(&r.pdf, "<lp:stage>"), "正式版は段階を書かない"),
        }
        assert_no_stage_marks(&extract_text(&r.pdf).unwrap());
        // 画面の中の見本（PDF と同じ組版の結果）にも、透かしの図形が増えない: 段階の有無で紙面が変わらない
        let mut none = f.clone();
        none.internal.release_stage = None;
        let n = render_proposal_output(INPUT, &none, Some("見本 花子")).unwrap();
        assert_eq!(
            extract_text(&r.pdf).unwrap(),
            extract_text(&n.pdf).unwrap(),
            "版の段階で紙面の文字が変わらない"
        );
        assert_eq!(
            report_pdf::render_page_png(&r, 0, 0.3).unwrap(),
            report_pdf::render_page_png(&n, 0, 0.3).unwrap(),
            "版の段階で見本の画像が変わらない"
        );
    }
}

#[test]
fn old_frame_with_beta_flag_draws_no_watermark() {
    // 前の版の外枠（beta: true の欄がある）を読んでも、透かしを付けない
    let mut old = serde_json::to_value(frame()).unwrap();
    old.as_object_mut()
        .unwrap()
        .insert("beta".into(), serde_json::Value::Bool(true));
    let f: ReportFrame = serde_json::from_value(old).unwrap();
    let r = render_proposal(INPUT, &f).unwrap();
    assert_no_stage_marks(&extract_text(&r.pdf).unwrap());
}

#[test]
fn custom_digests_go_to_xmp_only() {
    let mut f = frame();
    f.internal.custom_digests = vec!["sha256:abc123".into()];
    let r = render_proposal(INPUT, &f).unwrap();
    assert!(contains(&r.pdf, "<lp:custom>true</lp:custom>"));
    assert!(contains(&r.pdf, "sha256:abc123"));
    let text = extract_text(&r.pdf).unwrap().join("");
    assert!(
        !text.contains("abc123"),
        "カスタムの印は紙面に出ない（0009 の7）"
    );
}

#[test]
fn declares_addressee_field_on_cover() {
    let r = render_proposal(INPUT, &frame()).unwrap();
    let a = r.addressee.expect("表紙の部品が宛名欄を宣言する");
    assert_eq!(a.page, 1);
    assert!(a.width > 100.0 && a.height > 10.0);
    assert!(r.report.typst == "0.15.1" && r.report.fonts.len() == 2);
    assert!(r
        .report
        .fonts
        .iter()
        .all(|f| f.digest.starts_with("sha256:")));
}

/// 必須の記載の欄を持たない独自帳票でも、アプリが「注意書き」のページを足す
#[test]
fn adds_notices_page_when_template_lacks_it() {
    let main =
        "#set text(font: \"BIZ UDGothic\")\n#set page(paper: \"a4\")\n= 独自の帳票\n本文だけ。\n";
    let f = frame();
    let r = render_with_main(main, INPUT, &f).unwrap();
    assert!(r.notices_page_added);
    assert_eq!(r.pages, 2);
    let pages = extract_text(&r.pdf).unwrap();
    for n in &f.notices {
        assert!(normalize(&pages[1]).contains(&normalize(n)));
    }
}

/// 帳票が刻印の帯に描いても、フッターを消そうとしても、刻印は残る（帳票を組んだ後に重ねるため）
#[test]
fn template_cannot_remove_stamp() {
    let main = "#set text(font: \"BIZ UDGothic\")\n#set page(paper: \"a4\", margin: 0pt, footer: none)\n#place(bottom + left, rect(width: 100%, height: 40pt, fill: black))\n#place(bottom + left, text(\"偽の刻印\"))\n本文\n";
    let f = frame();
    let r = render_with_main(main, INPUT, &f).unwrap();
    let pages = extract_text(&r.pdf).unwrap();
    assert!(normalize(&pages[0]).contains(&normalize(&f.stamp.text())));
}

#[test]
fn rejects_unbundled_font() {
    let main = "#set text(font: \"Arial\")\n本文\n";
    match render_with_main(main, INPUT, &frame()) {
        Err(ReportError::Font(_)) => {}
        other => panic!("同梱以外のフォントはエラー: {other:?}"),
    }
}

#[test]
fn rejects_other_input_version() {
    let bad = INPUT.replacen(
        &format!("\"version\": \"{INPUT_VERSION}\""),
        "\"version\": \"9.9.9\"",
        1,
    );
    assert_ne!(bad, INPUT);
    match render_proposal(&bad, &frame()) {
        Err(e) => assert_eq!(e.code(), "E_REPORT_INPUT"),
        Ok(_) => panic!("版の違う入力は受けない"),
    }
}

#[test]
fn template_cannot_read_files_or_clock() {
    for main in [
        "#read(\"/etc/passwd\")",
        "#datetime.today()",
        "#import \"@preview/cetz:0.3.0\": *",
    ] {
        let m = format!("#set text(font: \"BIZ UDGothic\")\n{main}\n");
        assert!(
            matches!(
                render_with_main(&m, INPUT, &frame()),
                Err(ReportError::Typst(_))
            ),
            "読めない: {main}"
        );
    }
}

#[test]
fn addressee_is_overlaid_only_on_output() {
    use report_pdf::render_proposal_output;
    let name = "見本 太郎";
    let r = render_proposal_output(INPUT, &frame(), Some(name)).expect("宛名つきの PDF");
    let pages = extract_text(&r.pdf).unwrap();
    let field = r.addressee.expect("宛名欄");
    let on = normalize(&pages[(field.page - 1) as usize]);
    assert!(on.contains(&normalize(name)), "宛名欄のページに宛名");
    for (i, p) in pages.iter().enumerate() {
        if i as u64 + 1 != field.page {
            assert!(
                !normalize(p).contains(&normalize(name)),
                "{}ページ目に宛名が無い",
                i + 1
            );
        }
    }
    // 内部情報（XMP は圧縮しない）に宛名を入れない
    assert!(!contains(&r.pdf, name), "宛名は XMP・文書の情報に入らない");
    // 宛名なしの PDF には宛名が無い
    let plain = render_proposal(INPUT, &frame()).unwrap();
    assert!(!normalize(&extract_text(&plain.pdf).unwrap().join("")).contains(&normalize(name)));
    assert_eq!(plain.pages, r.pages, "宛名を重ねてもページ数は同じ");
}

#[test]
fn addressee_is_checked() {
    use report_pdf::render_proposal_output;
    for bad in [
        "",
        "   ",
        "改行\nあり",
        &"長".repeat(report_pdf::ADDRESSEE_MAX_CHARS + 1),
    ] {
        let e = render_proposal_output(INPUT, &frame(), Some(bad)).unwrap_err();
        assert_eq!(e.code(), "E_REPORT_INPUT", "{bad:?}");
    }
    // Typst の記法として読まない（そのままの文字で出る）
    let r = render_proposal_output(INPUT, &frame(), Some("#read(\"/etc/hosts\") *様*")).unwrap();
    let all = normalize(&extract_text(&r.pdf).unwrap().join(""));
    assert!(all.contains(&normalize("#read(\"/etc/hosts\") *様*")));
}

#[test]
fn preview_pages_are_png_of_the_same_layout() {
    use report_pdf::render_page_png;
    let r = render_proposal(INPUT, &frame()).unwrap();
    assert_eq!(
        r.layout.pages().len(),
        r.pages,
        "見本と PDF は同じ組版の結果"
    );
    let png = render_page_png(&r, 0, 1.0).expect("1ページ目");
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    assert!(
        render_page_png(&r, r.pages, 1.0).is_none(),
        "無いページは None"
    );
}

#[test]
fn preview_svg_is_shapes_only() {
    use report_pdf::render_page_svg;
    let r = render_proposal_output(INPUT, &frame(), Some("見本 花子")).unwrap();
    for i in 0..r.pages {
        let svg = render_page_svg(&r, i).expect("ページ");
        assert!(svg.starts_with("<svg"), "{}ページ目", i + 1);
        // 文字は輪郭の図形になり、宛名・金額が文字列として入らない。スクリプト・外への参照・画像も無い
        for bad in [
            "<script",
            "<text",
            "<foreignObject",
            "<image",
            "href=\"http",
            "javascript:",
            "見本",
            "花子",
        ] {
            assert!(!svg.contains(bad), "{}ページ目に {bad}", i + 1);
        }
    }
    assert!(render_page_svg(&r, r.pages).is_none(), "無いページは None");
}

/// 帳票の入力の layout を差し替える
fn with_layout(orientation: &str, cashflow: &str) -> String {
    let mut v: serde_json::Value = serde_json::from_str(INPUT).unwrap();
    v["layout"] = serde_json::json!({ "orientation": orientation, "cashflow": cashflow });
    v.to_string()
}

fn orientations(r: &report_pdf::Rendered) -> String {
    r.layout
        .pages()
        .iter()
        .map(|p| {
            let s = p.frame.size();
            if s.x > s.y {
                'L'
            } else {
                'P'
            }
        })
        .collect()
}

#[test]
fn orientation_is_uniform_when_aligned() {
    for cashflow in ["summary", "excerpt", "full"] {
        let p = render_proposal(&with_layout("portrait", cashflow), &frame()).unwrap();
        assert!(
            orientations(&p).chars().all(|c| c == 'P'),
            "縦にそろえる・{cashflow}: {}",
            orientations(&p)
        );
        let l = render_proposal(&with_layout("landscape", cashflow), &frame()).unwrap();
        assert!(
            orientations(&l).chars().all(|c| c == 'L'),
            "横にそろえる・{cashflow}: {}",
            orientations(&l)
        );
        // 刻印は向きによらず全ページに入る（render_proposal が出力の後に確かめている）
        assert_eq!(l.pages, extract_text(&l.pdf).unwrap().len());
    }
    let m = render_proposal(&with_layout("mixed", "full"), &frame()).unwrap();
    let o = orientations(&m);
    assert!(
        o.contains('L') && o.contains('P'),
        "以前の形はキャッシュフロー表だけ横: {o}"
    );
}

const LOGO: &[u8] = include_bytes!("fixtures/logo-test.png");

/// 事務所の見た目（0121）: 表紙に事務所の名前とロゴ、見出しのアクセントの色。無いときは今までと同じ PDF
#[test]
fn brand_puts_office_name_and_logo_on_cover() {
    let plain = render_proposal(INPUT, &frame()).unwrap();
    let mut f = frame();
    f.brand = Some(ReportBrand {
        accent: Some("#2f6b4f".into()),
        office: Some("みどりFP事務所".into()),
        logo: Some(LOGO.to_vec()),
    });
    let r = render_proposal(INPUT, &f).expect("事務所の見た目を当てても PDF ができる");
    let pages = extract_text(&r.pdf).unwrap();
    assert!(
        normalize(&pages[0]).contains("みどりFP事務所"),
        "表紙に事務所の名前: {}",
        pages[0]
    );
    assert!(
        !pages.iter().skip(1).any(|p| p.contains("みどりFP事務所")),
        "名前は表紙だけ"
    );
    assert_eq!(r.pages, plain.pages, "ページ数は変わらない");
    assert_ne!(r.pdf, plain.pdf);
    // 空の見た目は標準と同じバイト
    let mut e = frame();
    e.brand = Some(ReportBrand::default());
    assert_eq!(render_proposal(INPUT, &e).unwrap().pdf, plain.pdf);
    // 形の合わない色は標準の色のまま（組めなくならない）
    let mut bad = frame();
    bad.brand = Some(ReportBrand {
        accent: Some("red; #set".into()),
        ..Default::default()
    });
    assert_eq!(render_proposal(INPUT, &bad).unwrap().pdf, plain.pdf);
}

#[test]
fn accent_changes_only_the_accent_color() {
    let mut f = frame();
    f.brand = Some(ReportBrand {
        accent: Some("#7b2d3b".into()),
        ..Default::default()
    });
    let r = render_proposal(INPUT, &f).unwrap();
    let plain = render_proposal(INPUT, &frame()).unwrap();
    assert_eq!(
        extract_text(&r.pdf).unwrap(),
        extract_text(&plain.pdf).unwrap(),
        "文字は同じ"
    );
    assert_ne!(r.pdf, plain.pdf, "色が変わる");
}

#[test]
fn checks_logo_can_be_drawn() {
    check_logo(LOGO).expect("PNG は描ける");
    // 見出しだけ PNG で中身が壊れている画像は描けない
    let mut broken = LOGO[..33].to_vec();
    broken.extend_from_slice(b"\0\0\0\x10IDATxxxxxxxxxxxxxxxx");
    assert!(check_logo(&broken).is_err());
    assert!(check_logo(b"<svg xmlns='http://www.w3.org/2000/svg'/>").is_err());
}

#[test]
fn brand_round_trips_in_frame_json() {
    let mut f = frame();
    f.brand = Some(ReportBrand {
        accent: Some("#2f6b4f".into()),
        office: None,
        logo: Some(vec![1, 2, 3]),
    });
    let j = serde_json::to_value(&f).unwrap();
    assert_eq!(j["brand"]["logo"], "AQID");
    let back: ReportFrame = serde_json::from_value(j).unwrap();
    assert_eq!(back, f);
    // brand の無い古い外枠の値も読める
    let mut old = serde_json::to_value(frame()).unwrap();
    old.as_object_mut().unwrap().remove("brand");
    assert_eq!(serde_json::from_value::<ReportFrame>(old).unwrap(), frame());
}
