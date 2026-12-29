//! Names nobody else has: tasks, comments, what waits in the trash.

use std::sync::atomic::{AtomicU64, Ordering};

use crate::clock;

/// `t` and when it was made, in base 36, with four characters that no other of the same moment has.
pub fn new_id(prefix: char) -> String {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let base36 = |mut n: u64, width: usize| {
        let mut out = Vec::new();
        while n > 0 || out.len() < width {
            out.push(char::from_digit((n % 36) as u32, 36).expect("below 36"));
            n /= 36;
        }
        out.into_iter().rev().collect::<String>()
    };
    let now = clock::now().timestamp();
    // spread the process and the nanoseconds over the four characters; the counter keeps two in a row apart
    let salt = (now.as_nanosecond() as u64 ^ u64::from(std::process::id()) << 20)
        .wrapping_add(LAST.fetch_add(1, Ordering::Relaxed))
        .wrapping_mul(0x9e37_79b9_7f4a_7c15)
        >> 24;
    format!(
        "{prefix}{}{}",
        base36(now.as_millisecond() as u64, 1),
        base36(salt % 36u64.pow(4), 4)
    )
}

/// The folder of the trash for what is deleted now.
pub fn stamp() -> String {
    new_id('x').split_off(1)
}
