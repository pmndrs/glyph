//! The two font scalar types the shaping code uses, without a font parser.

/// A four-byte OpenType tag.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Tag([u8; 4]);

impl Tag {
    pub const fn new(bytes: &[u8; 4]) -> Self {
        Self(*bytes)
    }
    pub const fn from_be_bytes(bytes: [u8; 4]) -> Self {
        Self(bytes)
    }
    pub const fn from_u32(value: u32) -> Self {
        Self(value.to_be_bytes())
    }
    pub const fn to_be_bytes(self) -> [u8; 4] {
        self.0
    }
}

impl core::fmt::Debug for Tag {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        self.0.fmt(f)
    }
}

/// A glyph index.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Debug)]
pub struct GlyphId(u32);

impl GlyphId {
    pub const NOTDEF: Self = Self(0);
    pub const fn new(value: u32) -> Self {
        Self(value)
    }
    pub const fn to_u32(self) -> u32 {
        self.0
    }
}
impl From<u32> for GlyphId {
    fn from(value: u32) -> Self {
        Self(value)
    }
}
impl From<u16> for GlyphId {
    fn from(value: u16) -> Self {
        Self(value.into())
    }
}
impl From<GlyphId> for u32 {
    fn from(value: GlyphId) -> Self {
        value.0
    }
}
