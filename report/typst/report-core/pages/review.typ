// 前回からの変化（0286）: 前回の控えの時点の見通しと、今回の見通しを並べる。表紙の次に載せる。章の見出しは FP が変えられる（data.review.title）。
// 良し悪しを色で決めつけない: 前回・今回の数字と線は事務所の基調の色と灰色だけで描き、変化は言葉（増えました・減りました…）で書く
#import "../parts/format.typ": *
#import "../parts/layout.typ": *

/// 章の頭の一言（基調の色の細い線を左に引いた帯。良し悪しの色は使わない）
#let review-headline(r) = block(width: 100%, inset: (x: 12pt, y: 10pt), radius: 3pt, fill: band, stroke: (left: 3pt + accent), {
  text(size: 8pt, fill: muted, "前回（" + date-ja(r.previousOn) + "）からの変化")
  v(3pt)
  text(size: 12.5pt, weight: "bold", fill: ink, r.headline)
})

/// 前回・今回の値の文字（金額は万円、年齢は「尽きない」か「○歳」）
#let review-value(m, v) = if m.unit == "age" { if v == none { "尽きない" } else { str(v) + "歳" } } else { man-unit(v) }

/// 主な数字の1つ: 名前、前回 → 今回 の大きな数字、時点、変化の言葉
#let review-figure(m) = block(width: 100%, inset: 9pt, radius: 3pt, stroke: 0.6pt + rule, breakable: false, {
  text(size: 8.5pt, weight: "bold", fill: ink, m.label)
  v(5pt)
  grid(
    columns: (1fr, auto, 1fr),
    column-gutter: 6pt,
    align: (left + bottom, center + horizon, left + bottom),
    {
      text(size: 7pt, fill: muted, "前回")
      linebreak()
      text(size: 13pt, weight: "bold", fill: muted, review-value(m, m.before))
      if m.beforeNote != none { linebreak(); text(size: 6.5pt, fill: muted, m.beforeNote) }
    },
    text(size: 14pt, fill: muted, "→"),
    {
      text(size: 7pt, fill: muted, "今回")
      linebreak()
      text(size: 17pt, weight: "bold", fill: ink, review-value(m, m.after))
      if m.afterNote != none { linebreak(); text(size: 6.5pt, fill: muted, m.afterNote) }
    },
  )
  v(5pt)
  block(width: 100%, inset: (x: 6pt, y: 4pt), radius: 2pt, fill: band, text(size: 9pt, weight: "bold", fill: ink, m.change))
})

#let review(data) = {
  let r = data.review
  chapter(r.title, sub: "前回（" + date-ja(r.previousOn) + "・" + r.previousBaseMonthLabel + "時点の入力）と今回（" + data.basis.baseMonthLabel + "時点の入力）の見通しを比較します。")
  review-headline(r)

  section("主な数字の変化")
  grid(
    columns: if is-land(data) { (1fr, 1fr, 1fr) } else { (1fr, 1fr) },
    column-gutter: 8pt,
    row-gutter: 8pt,
    ..r.metrics.map(review-figure),
  )

  if r.years.len() >= 2 {
    section("金融資産の残高の推移（前回と今回）")
    line-chart(r.years, (
      (label: "今回", values: r.assets.now, stroke: 1.8pt + accent),
      (label: "前回", values: r.assets.previous, stroke: (paint: muted, thickness: 1.2pt, dash: "dashed")),
    ), height: if is-land(data) { 160pt } else { 165pt }, between: (a: 0, b: 1, fill: accent.lighten(85%)))
    note("塗った所が、前回と今回の見通しの差です。")
  }

  if r.changes.len() > 0 {
    section("前回から変わったこと")
    let commented = r.changes.any(c => c.comment != none)
    let rows = r.changes.map(c => {
      let head = { text(size: 7pt, fill: muted, c.group); linebreak(); c.label }
      if commented { (head, c.before, c.after, if c.comment != none { c.comment } else { "" }) } else { (head, c.before, c.after) }
    })
    data-table(
      columns: if commented { (1.4fr, 1fr, 1fr, 1.4fr) } else { (1.6fr, 1fr, 1fr) },
      header: if commented { ("項目", "前回", "今回", "担当FPのひとこと") } else { ("項目", "前回", "今回") },
      align: (x, y) => left + horizon,
      rows.flatten(),
    )
  }

  if r.message != none {
    section("担当FPから")
    block(width: 100%, inset: 10pt, radius: 3pt, stroke: 0.8pt + rule, text(size: 9pt, r.message))
  }

  note("前回の数字は、前回の時点の入力を、今の計算の仕組みと制度データで計算し直したものです。前回お渡しした資料の数字と少し違うことがあります。")
}
