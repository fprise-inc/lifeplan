// 前回の面談からの変化（0286）: 前回の控えの時点の見通しと、今回の見通しを並べる。2回目以降の面談で、表紙の次に載せる。
// 良し悪しを色で決めつけない: 前回・今回の線と数字は事務所の基調の色と灰色だけで描き、変化は言葉（増えました・減りました…）で書く
#import "../parts/format.typ": *
#import "../parts/layout.typ": *

/// 表紙と章の頭に出す一言（基調の色の細い線を左に引いた帯。良し悪しの色は使わない）
#let review-headline(r, size: 12.5pt) = block(width: 100%, inset: (x: 12pt, y: 10pt), radius: 3pt, fill: band, stroke: (left: 3pt + accent), {
  text(size: 8pt, fill: muted, "前回の面談（" + date-ja(r.previousOn) + "）からの変化")
  v(3pt)
  text(size: size, weight: "bold", fill: ink, r.headline)
})

/// 前回・今回の値の文字（金額は万円、年齢は「尽きない」か「○歳」）
#let review-value(m, v) = if m.unit == "age" { if v == none { "尽きない" } else { str(v) + "歳" } } else { man-unit(v) }

#let review-cell(m, v, note) = {
  text(weight: "bold", review-value(m, v))
  if note != none {
    linebreak()
    text(size: 7pt, fill: muted, note)
  }
}

#let review(data) = {
  let r = data.review
  chapter("前回の面談からの変化", sub: "前回（" + date-ja(r.previousOn) + "・" + r.previousBaseMonthLabel + "時点の入力）と今回（" + data.basis.baseMonthLabel + "時点の入力）の見通しを比較します。")
  review-headline(r)

  section("主な数字の変化")
  data-table(
    columns: (1.6fr, 1fr, auto, 1fr, 1.1fr),
    header: ("", "前回", "", "今回", "変化"),
    align: (x, y) => if x == 0 { left + horizon } else if x == 2 { center + horizon } else if x == 4 { left + horizon } else { right + horizon },
    r.metrics.map(m => (
      m.label,
      review-cell(m, m.before, m.beforeNote),
      text(fill: muted, "→"),
      review-cell(m, m.after, m.afterNote),
      m.change,
    )).flatten(),
  )

  if r.years.len() >= 2 {
    section("金融資産の残高の推移（前回と今回）")
    line-chart(r.years, (
      (label: "今回", values: r.assets.now, stroke: 1.8pt + accent),
      (label: "前回", values: r.assets.previous, stroke: (paint: muted, thickness: 1.2pt, dash: "dashed")),
    ), height: if is-land(data) { 160pt } else { 165pt })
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

  note("前回の数字は、前回の面談のときの入力を、今の計算の仕組みと制度データで計算し直したものです。前回お渡しした資料の数字と少し違うことがあります。")
}
