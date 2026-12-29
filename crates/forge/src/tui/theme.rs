//! Colors that read well on a dark and on a light terminal: its own background and text, and few more, of middle light.

use std::{cell::Cell, env};

use ratatui::style::{Color, Modifier, Style};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Depth {
    None,
    Basic,
    Indexed,
    True,
}

thread_local! {
    static DEPTH: Cell<Depth> = const { Cell::new(Depth::True) };
}

pub fn choose(depth: Depth) {
    DEPTH.set(depth);
}

/// What the terminal says it can show.
pub fn of_terminal() -> Depth {
    let var = |name| env::var(name).unwrap_or_default();
    if !var("NO_COLOR").is_empty() {
        return Depth::None;
    }
    let (color, term) = (var("COLORTERM"), var("TERM"));
    if color == "truecolor" || color == "24bit" || !var("WT_SESSION").is_empty() || term.ends_with("-direct") {
        Depth::True
    } else if term.contains("256color") || cfg!(windows) {
        Depth::Indexed
    } else {
        Depth::Basic
    }
}

/// The same color for each kind of terminal.
fn color(rgb: (u8, u8, u8), indexed: u8, basic: Color) -> Style {
    let c = match DEPTH.get() {
        Depth::None => return Style::new(),
        Depth::Basic => basic,
        Depth::Indexed => Color::Indexed(indexed),
        Depth::True => Color::Rgb(rgb.0, rgb.1, rgb.2),
    };
    Style::new().fg(c)
}

const BLUE: (u8, u8, u8) = (0x25, 0x63, 0xeb);

pub fn plain() -> Style {
    Style::new()
}
/// The one accent, as text: a little lighter than the brand's, which is dark on black.
pub fn accent() -> Style {
    color((0x3b, 0x82, 0xf6), 33, Color::Blue)
}
pub fn dim() -> Style {
    Style::new().add_modifier(Modifier::DIM)
}
pub fn bold() -> Style {
    Style::new().add_modifier(Modifier::BOLD)
}
pub fn title() -> Style {
    accent().add_modifier(Modifier::BOLD)
}
pub fn warn() -> Style {
    color((0xd9, 0x77, 0x06), 172, Color::Yellow)
}
pub fn bad() -> Style {
    color((0xdc, 0x4c, 0x4c), 167, Color::Red)
}
pub fn good() -> Style {
    color((0x22, 0x9a, 0x55), 71, Color::Green)
}
/// What the cursor is on.
pub fn selected() -> Style {
    let style = Style::new().remove_modifier(Modifier::DIM);
    match DEPTH.get() {
        Depth::None => style.add_modifier(Modifier::REVERSED),
        Depth::Basic => style.bg(Color::Blue).fg(Color::White),
        Depth::Indexed => style.bg(Color::Indexed(26)).fg(Color::Indexed(231)),
        Depth::True => style
            .bg(Color::Rgb(BLUE.0, BLUE.1, BLUE.2))
            .fg(Color::Rgb(255, 255, 255)),
    }
}
