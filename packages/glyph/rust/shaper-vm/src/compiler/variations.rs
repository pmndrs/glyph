//! Variation regions, deltas and advance deltas.

use super::out::Out;
use super::Result;
use read_fonts::tables::gdef::Gdef;
use read_fonts::FontRef;

/// Delta rows used by positioning values. Row zero is no delta.
pub(super) struct Deltas {
    enabled: bool,
}

impl Deltas {
    pub fn new(_gdef: Option<&Gdef>, enabled: bool) -> Self {
        Self { enabled }
    }
    pub fn enabled(&self) -> bool {
        self.enabled
    }
    pub fn add(&mut self, _outer: u16, _inner: u16) -> Result<u16> {
        if self.enabled {
            return super::refuse("variations are not compiled yet");
        }
        Ok(0)
    }
    pub fn write(&self, _out: &mut Out) -> Result<u32> {
        super::refuse("variations are not compiled yet")
    }
}

pub(super) fn advances(_out: &mut Out, _font: &FontRef, _num_glyphs: u32) -> Result<u32> {
    Ok(0)
}
