//! Dates in the user's time zone, written the way the files already have them.

use std::{
    fs::Metadata,
    sync::atomic::{AtomicI64, Ordering},
    time::UNIX_EPOCH,
};

use jiff::{Timestamp, ToSpan, ZonedDateTime, civil::Date};

/// Days between the real date and the one `now` tells: always 0 outside the tests.
static AWAY: AtomicI64 = AtomicI64::new(0);

pub fn now() -> ZonedDateTime {
    let real = ZonedDateTime::now();
    match AWAY.load(Ordering::Relaxed) {
        0 => real,
        days => real.checked_add(days.days()).unwrap_or(real),
    }
}

/// For tests with recorded answers, which count days: from here on this program is on that day, at the real time of it.
#[doc(hidden)]
pub fn stay_on(day: Date) {
    AWAY.store(days_between(ZonedDateTime::now().date(), day), Ordering::Relaxed);
}

/// `2026-12-28T20:45:10-03:00`
pub fn iso_local(at: &ZonedDateTime) -> String {
    at.strftime("%Y-%m-%dT%H:%M:%S%:z").to_string()
}

/// `2026-12-28T23:45:10.123Z`
pub fn iso_utc(at: Timestamp) -> String {
    at.strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

pub fn day(at: &ZonedDateTime) -> String {
    at.strftime("%Y-%m-%d").to_string()
}

pub fn is_day(s: &str) -> bool {
    crate::re!(r"^\d{4}-\d{2}-\d{2}$").is_match(s)
}

/// Milliseconds since 1970, for whatever a file may say: a day alone is UTC, a time without a zone is local.
pub fn parse(s: &str) -> Option<i64> {
    let s = s.trim();
    if is_day(s) {
        return s
            .parse::<Date>()
            .ok()?
            .to_zoned_datetime(jiff::tz::TimeZone::UTC)
            .ok()
            .map(|z| z.timestamp().as_millisecond());
    }
    if let Ok(at) = s.parse::<Timestamp>() {
        return Some(at.as_millisecond());
    }
    let at = s.parse::<jiff::civil::DateTime>().ok()?;
    at.to_zoned_datetime(jiff::tz::TimeZone::system())
        .ok()
        .map(|z| z.timestamp().as_millisecond())
}

pub fn local(ms: i64) -> Option<ZonedDateTime> {
    Some(
        Timestamp::from_millisecond(ms)
            .ok()?
            .to_zoned_datetime(jiff::tz::TimeZone::system()),
    )
}

/// Calendar days from one date to the other, each in the user's time zone.
pub fn days_between(from: Date, to: Date) -> i64 {
    from.until(to).map_or(0, |span| i64::from(span.get_days()))
}

/// When a file changed, in milliseconds with their fraction: what the page sends back to say what it had read.
pub fn mtime(meta: &Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6)
}
