//! The small square images Forge keeps: a project's and the user's photo, WebP, 256 px.

use std::{fs, io::Cursor, path::Path};

use image::{ImageFormat, ImageReader, imageops::FilterType};

use crate::error::*;

const SIDE: u32 = 256;
const MAX: usize = 512 * 1024;
/// Larger than this is no photo: it would take the memory of the engine.
const PIXELS_MAX: u32 = 20_000;

/// One the app already made.
pub fn check(bytes: &[u8]) -> Result<()> {
    if bytes.len() > MAX || bytes.len() <= 12 || !bytes.starts_with(b"RIFF") || &bytes[8..12] != b"WEBP" {
        return invalid("the image must be a WebP under 512 KB");
    }
    Ok(())
}

/// The middle of an image of this machine, made small.
pub fn square(file: &Path) -> Result<Vec<u8>> {
    if !file.is_file() {
        return not_found(format!("no file at \"{}\"", file.display()));
    }
    let mut reader = ImageReader::new(Cursor::new(fs::read(file)?)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(PIXELS_MAX);
    limits.max_image_height = Some(PIXELS_MAX);
    reader.limits(limits);
    let Ok(picture) = reader.decode() else {
        return invalid("only PNG, JPEG, WebP or GIF images");
    };
    let mut out = Cursor::new(Vec::new());
    picture
        .resize_to_fill(SIDE, SIDE, FilterType::Lanczos3)
        .to_rgba8()
        .write_to(&mut out, ImageFormat::WebP)
        .map_err(|e| Error::new(Code::Invalid, format!("the image could not be made: {e}")))?;
    Ok(out.into_inner())
}
