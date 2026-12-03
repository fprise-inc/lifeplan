//! 時計（期限の判定と記録の日時）。テストでは手で進める時計に差し替える。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

pub trait Clock: Send + Sync {
    /// 1970-01-01T00:00:00Z からのミリ秒
    fn now_ms(&self) -> u64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0)
    }
}

/// 手で進める時計（テスト用）
#[derive(Clone)]
pub struct ManualClock(Arc<AtomicU64>);

impl ManualClock {
    pub fn new(start_ms: u64) -> ManualClock {
        ManualClock(Arc::new(AtomicU64::new(start_ms)))
    }

    pub fn advance_ms(&self, ms: u64) {
        self.0.fetch_add(ms, Ordering::SeqCst);
    }
}

impl Clock for ManualClock {
    fn now_ms(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// 時差つきの ISO 8601（UTC の `Z`。0014 の `recordedAt` などと同じ形）
pub fn iso8601(ms: u64) -> String {
    let secs = ms / 1000;
    let days = i64::try_from(secs / 86_400).unwrap_or(0);
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// `YYYY-MM-DD` に日数を足した日（テストで、境目の日からの日付を作る。形が違えば None）
pub fn add_days(date: &str, days: i64) -> Option<String> {
    let mut it = date.split('-');
    let y: i64 = it.next()?.parse().ok()?;
    let m: i64 = it.next()?.parse().ok()?;
    let d: i64 = it.next()?.parse().ok()?;
    if it.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // 年月日 → 1970-01-01 からの日数（Howard Hinnant の方法）
    let yy = if m <= 2 { y - 1 } else { y };
    let era = yy.div_euclid(400);
    let yoe = yy.rem_euclid(400);
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let z = era * 146_097 + doe - 719_468 + days;
    let (y, m, d) = civil_from_days(z);
    Some(format!("{y:04}-{m:02}-{d:02}"))
}

/// 年月日 → 1970-01-01 からの日数（Howard Hinnant の方法）
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let yy = if m <= 2 { y - 1 } else { y };
    let era = yy.div_euclid(400);
    let yoe = yy.rem_euclid(400);
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// 時差つきの ISO 8601（`2026-11-05T18:00:00+09:00`・`2026-11-05T09:00:00Z`・`2026-11-05T09:00:00.123Z`）を、
/// 1970-01-01T00:00:00Z からのミリ秒にする（秒の小数は切り捨て）。形が違えば None。
/// 画面が書いた日時（ヒアリングの承認の日時・受け取った日時）と本体が書いた日時（同意の記録の日時）を比べるのに使う（0274）
pub fn parse_iso8601_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> {
        let t = s.get(r)?;
        t.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| t.parse().ok())
            .flatten()
    };
    let (y, mo, d, h, mi, se) = (
        num(0..4)?,
        num(5..7)?,
        num(8..10)?,
        num(11..13)?,
        num(14..16)?,
        num(17..19)?,
    );
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let mut rest = &s[19..];
    if let Some(frac) = rest.strip_prefix('.') {
        let n = frac.bytes().take_while(u8::is_ascii_digit).count();
        if n == 0 {
            return None;
        }
        rest = &frac[n..];
    }
    let offset_min = match rest {
        "Z" => 0,
        _ => {
            let ob = rest.as_bytes();
            if ob.len() != 6 || ob[3] != b':' || !(ob[0] == b'+' || ob[0] == b'-') {
                return None;
            }
            let oh: i64 = rest.get(1..3)?.parse().ok()?;
            let om: i64 = rest.get(4..6)?.parse().ok()?;
            if !rest[1..3].bytes().all(|c| c.is_ascii_digit())
                || !rest[4..6].bytes().all(|c| c.is_ascii_digit())
                || oh > 23
                || om > 59
            {
                return None;
            }
            let v = oh * 60 + om;
            if ob[0] == b'-' {
                -v
            } else {
                v
            }
        }
    };
    let days = days_from_civil(y, mo, d);
    let secs = days * 86_400 + h * 3600 + mi * 60 + se - offset_min * 60;
    Some(secs * 1000)
}

/// 1970-01-01 からの日数 → 年月日（Howard Hinnant の方法）
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = u32::try_from(doy - (153 * mp + 2) / 5 + 1).unwrap_or(1);
    let m = u32::try_from(if mp < 10 { mp + 3 } else { mp - 9 }).unwrap_or(1);
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_dates() {
        assert_eq!(iso8601(0), "1970-01-01T00:00:00Z");
        // 2026-10-17T01:02:03Z
        assert_eq!(iso8601(1_792_198_923_000), "2026-10-17T01:02:03Z");
        assert_eq!(iso8601(951_782_400_000), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn parses_times_with_offsets() {
        // 同じ時刻の書き方の違い（本体の UTC・画面の時差つき・ミリ秒つき）
        let z = parse_iso8601_ms("2026-10-17T01:02:03Z").unwrap();
        assert_eq!(z, 1_792_198_923_000);
        assert_eq!(parse_iso8601_ms("2026-10-17T10:02:03+09:00"), Some(z));
        assert_eq!(parse_iso8601_ms("2026-10-17T01:02:03.456Z"), Some(z));
        assert_eq!(parse_iso8601_ms("2026-10-16T20:02:03-05:00"), Some(z));
        assert_eq!(iso8601(u64::try_from(z).unwrap()), "2026-10-17T01:02:03Z");
        for bad in [
            "",
            "2026-10-17",
            "2026-10-17T01:02:03",
            "2026-13-17T01:02:03Z",
            "2026-10-17T01:02:03+0900",
            "2026/10/17T01:02:03Z",
            "2026-10-17T01:02:03.Z",
        ] {
            assert_eq!(parse_iso8601_ms(bad), None, "{bad}");
        }
    }

    #[test]
    fn adds_days() {
        assert_eq!(add_days("2026-11-23", 1).as_deref(), Some("2026-11-24"));
        assert_eq!(add_days("2026-12-31", 1).as_deref(), Some("2027-01-01"));
        assert_eq!(add_days("2028-03-01", -1).as_deref(), Some("2028-02-29"));
        assert_eq!(add_days("2026-11-23", 0).as_deref(), Some("2026-11-23"));
        assert_eq!(add_days("2026/11/23", 1), None);
    }
}
