//! Proleptic Gregorian day numbers (days since 1970-01-01, UTC).
//!
//! Rewhats View stores a message date as a single `i32` day number so that a
//! 170k-message export stays cheap to keep in memory and to serialise to the
//! UI. The two routines below are Howard Hinnant's `days_from_civil` /
//! `civil_from_days`, which are exact for every date the UI can display.

/// Days since 1970-01-01 for a civil date. Out-of-range months and days are
/// normalised the same way `Date.UTC(y, m - 1, d)` normalises them.
pub fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    // normalise month into 1..=12, carrying into the year
    let y = year + (month - 1).div_euclid(12);
    let m = (month - 1).rem_euclid(12) + 1;
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400; // [0, 399]
    let mp = (m + 9) % 12; // [0, 11]
    let doy = (153 * mp + 2) / 5 + day - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    era * 146097 + doe - 719468
}

/// Inverse of [`days_from_civil`].
pub fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `YYYY-MM-DD` for a day number.
pub fn iso_day(days: i32) -> String {
    let (y, m, d) = civil_from_days(days as i64);
    let mut s = String::with_capacity(10);
    let sign = if y < 0 { Some('-') } else { None };
    if let Some(c) = sign {
        s.push(c);
    }
    let ay = y.abs();
    if ay < 1000 {
        s.push_str(&format!("{:04}", ay));
    } else {
        s.push_str(&ay.to_string());
    }
    s.push('-');
    s.push_str(&format!("{:02}-{:02}", m, d));
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epoch() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(civil_from_days(0), (1970, 1, 1));
    }

    #[test]
    fn known_dates() {
        assert_eq!(days_from_civil(2024, 2, 29), 19782);
        assert_eq!(civil_from_days(19782), (2024, 2, 29));
        assert_eq!(days_from_civil(1999, 12, 31), 10956);
        assert_eq!(civil_from_days(10956), (1999, 12, 31));
    }

    #[test]
    fn roundtrip_every_day() {
        for d in -20000..40000 {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d, "roundtrip failed for {d}");
        }
    }

    #[test]
    fn overflow_matches_js_date_utc() {
        // new Date(Date.UTC(2023, 0, 32)) === 2023-02-01
        assert_eq!(days_from_civil(2023, 1, 32), days_from_civil(2023, 2, 1));
        // month 13 rolls into the next year
        assert_eq!(days_from_civil(2023, 13, 1), days_from_civil(2024, 1, 1));
    }

    #[test]
    fn iso_formatting() {
        assert_eq!(iso_day(0), "1970-01-01");
        assert_eq!(iso_day(19782), "2024-02-29");
        assert_eq!(iso_day(-1), "1969-12-31");
    }
}
