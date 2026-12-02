//! Subsets a `CFF ` or `CFF2` outline table.
//!
//! skera 0.5.1 has no CFF subsetter, so preparation rewrites the table here. The rewrite moves whole objects: a kept
//! glyph's charstring and the subroutines it calls are copied, a dropped glyph's charstring becomes empty, and strings
//! keep their numbers (one nothing kept refers to becomes an empty object). Subroutines are renumbered so that only
//! the called ones are written, which changes nothing in a charstring but the operand of each call; the result is
//! then run through read-fonts' evaluator beside the source and kept only if every glyph draws the same commands and
//! hints. Otherwise, and for any charstring outside the plain grammar the renumbering reads, subroutines keep their
//! numbers too and no charstring byte changes. read-fonts parses the structures and evaluates the charstrings; this
//! module owns which objects stay and where they are written.

use core::cell::RefCell;
use std::borrow::Cow;

use read_fonts::{
    FontData, FontRead,
    ps::{
        cff::{blend::BlendState, charset::Charset, fd_select::FdSelect, index::Index},
        cs::{self, CharstringContext, CharstringKind, CommandSink},
        encoding::PredefinedEncoding,
        error::Error as CharstringError,
    },
    tables::{cff::Cff, cff2::Cff2, variations::ItemVariationStore},
    types::{Fixed, GlyphId},
};
use std::vec::Vec;

use crate::{BakeError, BakeErrorCode};

const CHARSET: &[u8] = &[15];
const ENCODING: &[u8] = &[16];
const CHARSTRINGS: &[u8] = &[17];
const PRIVATE: &[u8] = &[18];
const SUBRS: &[u8] = &[19];
const VSINDEX: &[u8] = &[22];
const VARIATION_STORE: &[u8] = &[24];
const ROS: &[u8] = &[12, 30];
const FD_ARRAY: &[u8] = &[12, 36];
const FD_SELECT: &[u8] = &[12, 37];
// Type 2 charstring operators.
const HSTEM: u8 = 1;
const VSTEM: u8 = 3;
const VMOVETO: u8 = 4;
const RLINETO: u8 = 5;
const HLINETO: u8 = 6;
const VLINETO: u8 = 7;
const RRCURVETO: u8 = 8;
const CALLSUBR: u8 = 10;
const RETURN: u8 = 11;
const ESCAPE: u8 = 12;
/// On its own, the whole charstring of a `CFF ` glyph that draws nothing.
const ENDCHAR: u8 = 14;
/// The charstring operator; a DICT's is [`VSINDEX`].
const CHARSTRING_VSINDEX: u8 = 15;
const HSTEMHM: u8 = 18;
const HINTMASK: u8 = 19;
const CNTRMASK: u8 = 20;
const RMOVETO: u8 = 21;
const HMOVETO: u8 = 22;
const VSTEMHM: u8 = 23;
const RCURVELINE: u8 = 24;
const RLINECURVE: u8 = 25;
const VVCURVETO: u8 = 26;
const HHCURVETO: u8 = 27;
const CALLGSUBR: u8 = 29;
const VHCURVETO: u8 = 30;
const HVCURVETO: u8 = 31;
// After `ESCAPE`.
const HFLEX: u8 = 34;
const FLEX: u8 = 35;
const HFLEX1: u8 = 36;
const FLEX1: u8 = 37;
/// An integer operand written in the five-byte form, so a DICT's length does not depend on the offsets it holds.
const OPERAND_BYTES: usize = 5;

/// One glyph of a subset table.
#[derive(Clone, Copy, Debug)]
pub(crate) struct GlyphSlot {
    /// The source glyph whose charset and font DICT entries this glyph takes.
    pub source: GlyphId,
    /// Whether the glyph keeps the source glyph's charstring. A glyph that does not draws nothing.
    pub outline: bool,
}

/// A parsed `CFF ` or `CFF2` table, borrowed from the source font.
pub(crate) struct PostScriptOutlines<'a> {
    cff2: bool,
    /// Everything before the Top DICT: the header, and in `CFF ` the Name INDEX.
    lead: &'a [u8],
    top_dict: &'a [u8],
    /// The String INDEX of a `CFF ` table; `CFF2` has none.
    strings: Option<StoredIndex<'a>>,
    global_subrs: StoredIndex<'a>,
    charstrings: Index<'a>,
    /// `CFF ` only: glyph to string ID, or to CID in a CID-keyed font.
    charset: Option<Charset<'a>>,
    cid_keyed: bool,
    fd_select: Option<FdSelect<'a>>,
    /// The Font DICTs of a CID-keyed or `CFF2` table; `None` for a name-keyed font, whose Top DICT names its one
    /// Private DICT.
    font_dicts: Option<Vec<&'a [u8]>>,
    /// One per Font DICT, or the name-keyed font's own.
    privates: Vec<PrivateDict<'a>>,
    /// The `CFF2` VariationStore with its length prefix, as stored.
    variation_store: Option<&'a [u8]>,
}

/// An INDEX whose objects are referred to by number: subroutines, or strings.
struct StoredIndex<'a> {
    stored: &'a [u8],
    index: Index<'a>,
}

/// The charstrings and subroutine INDEXes a subset writes.
struct Programs<'a> {
    charstrings: Vec<Cow<'a, [u8]>>,
    global_subrs: Vec<u8>,
    /// Indexed like `PostScriptOutlines::privates`; empty where the Private DICT names no subroutines.
    local_subrs: Vec<Vec<u8>>,
}

#[derive(Default)]
struct PrivateDict<'a> {
    dict: &'a [u8],
    subrs: Option<StoredIndex<'a>>,
    /// `CFF2`: the variation data the dict's `blend` operators and its charstrings start from.
    variation_index: u16,
}

impl PrivateDict<'_> {
    fn subroutine_count(&self) -> usize {
        self.subrs
            .as_ref()
            .map_or(0, |subrs| subrs.index.count() as usize)
    }
}

/// The subroutines the kept charstrings call.
struct SubroutineUse {
    global: Vec<bool>,
    /// Indexed like `PostScriptOutlines::privates`.
    local: Vec<Vec<bool>>,
}

#[derive(Default)]
struct Offsets {
    charset: usize,
    fd_select: usize,
    charstrings: usize,
    fd_array: usize,
    private: (usize, usize),
    variation_store: usize,
}

impl<'a> PostScriptOutlines<'a> {
    pub(crate) fn read(table: &'a [u8], cff2: bool) -> Result<Self, BakeError> {
        let Lead {
            lead,
            top_dict,
            strings,
            global_subrs,
        } = if cff2 {
            Lead::cff2(table)?
        } else {
            Lead::cff(table)?
        };
        let top = TopDict::read(top_dict, cff2)?;
        let charstrings = top
            .charstrings
            .ok_or_else(|| unsupported("the font has no charstrings"))?;
        let charstrings = Index::new(tail(table, charstrings)?, cff2).map_err(malformed)?;
        let charset = (!cff2)
            .then(|| Charset::new(FontData::new(table), top.charset, charstrings.count()))
            .transpose()
            .map_err(malformed)?;
        let fd_select = top
            .fd_select
            .map(|offset| FdSelect::read(FontData::new(tail(table, offset)?)).map_err(malformed))
            .transpose()?;
        let variation_store = top
            .variation_store
            .map(|offset| {
                let stored = tail(table, offset)?;
                let length = stored
                    .get(..2)
                    .map(|bytes| usize::from(u16::from_be_bytes([bytes[0], bytes[1]])))
                    .ok_or_else(|| unsupported("the VariationStore is truncated"))?;
                slice(stored, 0, 2 + length)
            })
            .transpose()?;
        let (font_dicts, privates) = match top.fd_array {
            Some(offset) => {
                let (font_dicts, privates) = font_dicts(table, offset, cff2)?;
                (Some(font_dicts), privates)
            }
            None if cff2 || top.cid_keyed => {
                return Err(unsupported("the font has no Font DICTs"));
            }
            None => (None, vec![private_dict(table, top.private, false)?]),
        };

        Ok(Self {
            cff2,
            lead,
            top_dict,
            strings,
            global_subrs,
            charstrings,
            charset,
            cid_keyed: top.cid_keyed,
            fd_select,
            font_dicts,
            privates,
            variation_store,
        })
    }

    /// The source glyphs that `glyphs` draw as the base or the accent of a `seac` composite, which a subset keeping
    /// those glyphs must keep too. skera's glyph closure does not look inside charstrings.
    pub(crate) fn accent_components(&self, glyphs: impl Iterator<Item = GlyphId>) -> Vec<GlyphId> {
        let mut usage = self.unused();
        let mut accents = Vec::new();
        for glyph in glyphs {
            // A charstring that does not evaluate draws nothing in the prepared font either.
            let _ = self.evaluate(glyph, &mut usage, &mut accents, &mut Trace::default());
        }
        accents.sort_unstable();
        accents.dedup();
        accents
    }

    /// The table holding `glyphs`, in that order.
    pub(crate) fn subset(&self, glyphs: &[GlyphSlot]) -> Result<Vec<u8>, BakeError> {
        if let Some(programs) = self.renumbered_programs(glyphs)? {
            let table = self.assemble(glyphs, &programs)?;
            if self.draws_alike(&table, glyphs) {
                return Ok(table);
            }
        }
        self.assemble(glyphs, &self.numbered_programs(glyphs)?)
    }

    fn empty_charstring(&self) -> &'static [u8] {
        if self.cff2 { &[] } else { &[ENDCHAR] }
    }

    /// The subset's charstrings as stored, with every subroutine at its source number and the ones no kept charstring
    /// calls emptied.
    fn numbered_programs(&self, glyphs: &[GlyphSlot]) -> Result<Programs<'a>, BakeError> {
        let mut charstrings = Vec::new();
        charstrings
            .try_reserve_exact(glyphs.len())
            .map_err(|_| unsupported("the subset holds too many glyphs"))?;
        for glyph in glyphs {
            charstrings.push(Cow::Borrowed(if glyph.outline {
                self.charstring(glyph.source).map_err(malformed)?
            } else {
                self.empty_charstring()
            }));
        }
        let usage = self.subroutine_use(glyphs);
        let mut global_subrs = Vec::new();
        self.global_subrs.write(
            &mut global_subrs,
            usage.as_ref().map(|usage| &usage.global[..]),
            self.cff2,
        )?;
        let mut local_subrs = Vec::new();
        for (number, private) in self.privates.iter().enumerate() {
            let mut subrs = Vec::new();
            if let Some(source) = &private.subrs {
                let used = usage.as_ref().map(|usage| &usage.local[number][..]);
                // Nothing reads the subroutines of a Private DICT no kept glyph selects, or of one whose glyphs call
                // none.
                if used.is_none_or(|used| used.contains(&true)) {
                    source.write(&mut subrs, used, self.cff2)?;
                }
            }
            local_subrs.push(subrs);
        }
        Ok(Programs {
            charstrings,
            global_subrs,
            local_subrs,
        })
    }

    /// The calls of each kept charstring and of every subroutine they reach, or `None` when a charstring is outside
    /// what [`CallWalk`] reads.
    fn calls(&self, glyphs: &[GlyphSlot]) -> Result<Option<Calls>, BakeError> {
        let mut calls = Calls {
            glyphs: Vec::new(),
            global: vec![None; self.global_subrs.index.count() as usize],
            local: self
                .privates
                .iter()
                .map(|private| vec![None; private.subroutine_count()])
                .collect(),
        };
        for glyph in glyphs.iter().filter(|glyph| glyph.outline) {
            let private = self.font_dict_index(glyph.source);
            if private >= self.privates.len() {
                return Ok(None);
            }
            let mut walk = CallWalk {
                outlines: self,
                private,
                calls: &mut calls,
                stems: 0,
                operands: 0,
                ended: false,
            };
            let charstring = self.charstring(glyph.source).map_err(malformed)?;
            let Some(glyph_calls) = walk.program(charstring, 0, false) else {
                return Ok(None);
            };
            calls.glyphs.push(glyph_calls);
        }
        Ok(Some(calls))
    }

    /// The subset's charstrings with only the subroutines they call, renumbered in source order, or `None` when a
    /// kept charstring is outside what [`CallWalk`] reads.
    fn renumbered_programs(&self, glyphs: &[GlyphSlot]) -> Result<Option<Programs<'a>>, BakeError> {
        let Some(calls) = self.calls(glyphs)? else {
            return Ok(None);
        };
        let global = Numbering::of(&calls.global);
        let locals = calls
            .local
            .iter()
            .map(|calls| Numbering::of(calls))
            .collect::<Vec<_>>();
        let mut charstrings = Vec::new();
        let mut glyph_calls = calls.glyphs.iter();
        for glyph in glyphs {
            let calls = glyph.outline.then(|| glyph_calls.next()).flatten();
            charstrings.push(match calls {
                Some(calls) => Cow::Owned(renumber(
                    self.charstring(glyph.source).map_err(malformed)?,
                    calls,
                    &global,
                    &locals[self.font_dict_index(glyph.source)],
                )),
                None => Cow::Borrowed(self.empty_charstring()),
            });
        }
        // A global subroutine calls no local one (the walk refuses that), so the local numbering it is renumbered
        // with is never read.
        let mut global_subrs = Vec::new();
        self.global_subrs.write_renumbered(
            &mut global_subrs,
            &calls.global,
            &global,
            &global,
            self.cff2,
        )?;
        let mut local_subrs = Vec::new();
        for ((private, calls), numbering) in self.privates.iter().zip(&calls.local).zip(&locals) {
            let mut subrs = Vec::new();
            // A Private DICT whose glyphs call nothing names no subroutines.
            if let (Some(source), true) = (&private.subrs, calls.iter().any(Option::is_some)) {
                source.write_renumbered(&mut subrs, calls, &global, numbering, self.cff2)?;
            }
            local_subrs.push(subrs);
        }
        Ok(Some(Programs {
            charstrings,
            global_subrs,
            local_subrs,
        }))
    }

    /// Whether every kept glyph of `table`, a subset holding `glyphs`, evaluates to the commands, hints and width
    /// its source glyph does. Charstrings are programs from outside this package, so a rewrite of their calls is
    /// checked against the evaluator rather than trusted.
    fn draws_alike(&self, table: &[u8], glyphs: &[GlyphSlot]) -> bool {
        let Ok(subset) = PostScriptOutlines::read(table, self.cff2) else {
            return false;
        };
        let (mut source_use, mut subset_use) = (self.unused(), subset.unused());
        let mut accents = Vec::new();
        let (mut source_trace, mut subset_trace) = (Trace::default(), Trace::default());
        (0..)
            .zip(glyphs)
            .filter(|(_, glyph)| glyph.outline)
            .all(|(number, glyph)| {
                source_trace.0.clear();
                subset_trace.0.clear();
                self.evaluate(
                    glyph.source,
                    &mut source_use,
                    &mut accents,
                    &mut source_trace,
                )
                .is_ok()
                    && subset
                        .evaluate(
                            GlyphId::new(number),
                            &mut subset_use,
                            &mut accents,
                            &mut subset_trace,
                        )
                        .is_ok()
                    && source_trace == subset_trace
            })
    }

    fn charstring(&self, glyph: GlyphId) -> Result<&'a [u8], CharstringError> {
        self.charstrings.get(glyph.to_u32() as usize)
    }

    /// Lays `programs` out with the subset's charset, FDSelect, strings and DICTs.
    fn assemble(
        &self,
        glyphs: &[GlyphSlot],
        programs: &Programs<'_>,
    ) -> Result<Vec<u8>, BakeError> {
        let cff2 = self.cff2;
        let global_subrs = &programs.global_subrs;
        let charset = self
            .charset
            .as_ref()
            .map(|charset| encode_charset(charset, glyphs))
            .transpose()?;
        let fd_select = self
            .fd_select
            .as_ref()
            .map(|fd_select| encode_fd_select(fd_select, glyphs))
            .transpose()?;
        let mut charstring_index = Vec::new();
        write_index(
            &mut charstring_index,
            cff2,
            &programs
                .charstrings
                .iter()
                .map(|charstring| &charstring[..])
                .collect::<Vec<_>>(),
        )?;
        let mut strings = Vec::new();
        if let Some(source) = &self.strings {
            source.write(&mut strings, Some(&self.string_use(glyphs)?), false)?;
        }

        // Each Private DICT is followed by its local subroutines, so the dict's `Subrs` offset is its own length.
        let mut privates = Vec::new();
        for (private, subrs) in self.privates.iter().zip(&programs.local_subrs) {
            let subrs_offset = |offset| [(SUBRS, (!subrs.is_empty()).then(|| vec![offset]))];
            let length = rewrite_dict(private.dict, &subrs_offset(0))?.len();
            privates.push((rewrite_dict(private.dict, &subrs_offset(length))?, subrs));
        }

        // The operands are fixed-width, so a DICT sized with placeholder offsets has its final length.
        let mut offsets = Offsets::default();
        let mut at = self.lead.len() + self.top_dict(&offsets)?.len();
        at += strings.len() + global_subrs.len();
        offsets.charset = at;
        at += charset.as_ref().map_or(0, Vec::len);
        offsets.fd_select = at;
        at += fd_select.as_ref().map_or(0, Vec::len);
        offsets.charstrings = at;
        at += charstring_index.len();
        offsets.fd_array = at;
        let mut private_ranges = privates
            .iter()
            .map(|(dict, _)| (dict.len(), 0))
            .collect::<Vec<_>>();
        at += self.font_dict_array(&private_ranges)?.len();
        for (range, (dict, subrs)) in private_ranges.iter_mut().zip(&privates) {
            range.1 = at;
            at += dict.len() + subrs.len();
        }
        offsets.private = private_ranges.first().copied().unwrap_or_default();
        offsets.variation_store = at;

        let top_dict = self.top_dict(&offsets)?;
        let mut table = Vec::new();
        table
            .try_reserve_exact(at + self.variation_store.map_or(0, <[u8]>::len))
            .map_err(|_| unsupported("the subset table is too large"))?;
        table.extend_from_slice(self.lead);
        if cff2 {
            let length = u16::try_from(top_dict.len())
                .map_err(|_| unsupported("the Top DICT is too long"))?;
            // Header: major, minor, headerSize, then the Top DICT's length.
            table
                .get_mut(3..5)
                .ok_or_else(|| unsupported("the header is truncated"))?
                .copy_from_slice(&length.to_be_bytes());
        }
        table.extend_from_slice(&top_dict);
        table.extend_from_slice(&strings);
        table.extend_from_slice(global_subrs);
        table.extend_from_slice(charset.as_deref().unwrap_or_default());
        table.extend_from_slice(fd_select.as_deref().unwrap_or_default());
        table.extend_from_slice(&charstring_index);
        table.extend_from_slice(&self.font_dict_array(&private_ranges)?);
        for (dict, subrs) in &privates {
            table.extend_from_slice(dict);
            table.extend_from_slice(subrs);
        }
        table.extend_from_slice(self.variation_store.unwrap_or_default());
        Ok(table)
    }

    /// The Top DICT with the subset's offsets, as the table stores it: the one object of an INDEX in `CFF `, and as
    /// it is after the header in `CFF2`. `Encoding` is dropped, as an OpenType font maps characters through `cmap`.
    fn top_dict(&self, offsets: &Offsets) -> Result<Vec<u8>, BakeError> {
        let name_keyed_private = self.font_dicts.is_none()
            && self.privates.iter().any(|private| !private.dict.is_empty());
        let offset = |present: bool, offset: usize| present.then(|| vec![offset]);
        let dict = rewrite_dict(
            self.top_dict,
            &[
                (CHARSET, offset(self.charset.is_some(), offsets.charset)),
                (ENCODING, None),
                (CHARSTRINGS, offset(true, offsets.charstrings)),
                (
                    PRIVATE,
                    name_keyed_private.then(|| vec![offsets.private.0, offsets.private.1]),
                ),
                (
                    FD_ARRAY,
                    offset(self.font_dicts.is_some(), offsets.fd_array),
                ),
                (
                    FD_SELECT,
                    offset(self.fd_select.is_some(), offsets.fd_select),
                ),
                (
                    VARIATION_STORE,
                    offset(self.variation_store.is_some(), offsets.variation_store),
                ),
            ],
        )?;
        if self.cff2 {
            return Ok(dict);
        }
        let mut index = Vec::new();
        write_index(&mut index, false, &[&dict])?;
        Ok(index)
    }

    /// The FDArray, each Font DICT naming its Private DICT's length and offset; empty for a name-keyed font.
    fn font_dict_array(&self, private_ranges: &[(usize, usize)]) -> Result<Vec<u8>, BakeError> {
        let mut index = Vec::new();
        if let Some(font_dicts) = &self.font_dicts {
            let mut dicts = Vec::new();
            for (font_dict, &(length, offset)) in font_dicts.iter().zip(private_ranges) {
                dicts.push(rewrite_dict(
                    font_dict,
                    &[(PRIVATE, Some(vec![length, offset]))],
                )?);
            }
            write_index(
                &mut index,
                self.cff2,
                &dicts.iter().map(|dict| &dict[..]).collect::<Vec<_>>(),
            )?;
        }
        Ok(index)
    }

    fn unused(&self) -> SubroutineUse {
        SubroutineUse {
            global: vec![false; self.global_subrs.index.count() as usize],
            local: self
                .privates
                .iter()
                .map(|private| vec![false; private.subroutine_count()])
                .collect(),
        }
    }

    /// The strings the subset names: its glyphs' names, and whatever a Top DICT or Font DICT operand could refer to.
    /// Every integer operand in the custom string range counts, so no table of which operators take a string ID has
    /// to stay complete; the few numbers that are not string IDs keep a string too many.
    fn string_use(&self, glyphs: &[GlyphSlot]) -> Result<Vec<bool>, BakeError> {
        /// String IDs below this name the standard strings, which no font stores.
        const CUSTOM_STRINGS: usize = 391;
        let count = self
            .strings
            .as_ref()
            .map_or(0, |strings| strings.index.count());
        let mut used = vec![false; count as usize];
        let mut mark = |string_id: usize| {
            if let Some(used) = string_id
                .checked_sub(CUSTOM_STRINGS)
                .and_then(|custom| used.get_mut(custom))
            {
                *used = true;
            }
        };
        for dict in core::iter::once(self.top_dict).chain(self.font_dicts.iter().flatten().copied())
        {
            for entry in dict_entries(dict)? {
                for operand in entry.operands()?.into_iter().flatten() {
                    mark(usize::try_from(operand).unwrap_or_default());
                }
            }
        }
        // A CID-keyed font's charset holds CIDs, which name no string.
        if let (Some(charset), false) = (&self.charset, self.cid_keyed) {
            for glyph in glyphs.iter().filter(|glyph| glyph.outline) {
                mark(usize::from(
                    charset.string_id(glyph.source).map_err(malformed)?.to_u16(),
                ));
            }
        }
        Ok(used)
    }

    /// The subroutines the kept charstrings call, or `None` when one of them does not evaluate: then every subroutine
    /// stays, as nothing proves which ones it would have reached.
    fn subroutine_use(&self, glyphs: &[GlyphSlot]) -> Option<SubroutineUse> {
        let mut usage = self.unused();
        let mut accents = Vec::new();
        let mut trace = Trace::default();
        for glyph in glyphs.iter().filter(|glyph| glyph.outline) {
            trace.0.clear();
            self.evaluate(glyph.source, &mut usage, &mut accents, &mut trace)
                .ok()?;
        }
        Some(usage)
    }

    fn font_dict_index(&self, glyph: GlyphId) -> usize {
        self.fd_select
            .as_ref()
            .and_then(|fd_select| fd_select.font_index(glyph))
            .map_or(0, usize::from)
    }

    /// Runs `glyph`'s charstring with the evaluator the raster bakers and the runtime outline decoder draw with,
    /// recording the subroutines and `seac` components it reads.
    fn evaluate(
        &self,
        glyph: GlyphId,
        usage: &mut SubroutineUse,
        accents: &mut Vec<GlyphId>,
        trace: &mut Trace,
    ) -> Result<(), CharstringError> {
        let number = self.font_dict_index(glyph);
        let private = self
            .privates
            .get(number)
            .ok_or(CharstringError::MissingPrivateDict)?;
        let local = usage
            .local
            .get_mut(number)
            .ok_or(CharstringError::MissingPrivateDict)?;
        let recorder = Recorder {
            outlines: self,
            local_subrs: private.subrs.as_ref().map(|subrs| &subrs.index),
            global: RefCell::new(&mut usage.global),
            local: RefCell::new(local),
            accents: RefCell::new(accents),
        };
        let blend = self
            .variation_store
            .and_then(|stored| ItemVariationStore::read(FontData::new(stored.get(2..)?)).ok())
            .map(|store| BlendState::new(store, &[], private.variation_index))
            .transpose()?;
        let width = cs::evaluate(&recorder, blend, self.charstring(glyph)?, trace)?;
        trace
            .0
            .extend([i32::MIN, width.map_or(i32::MIN, Fixed::to_bits)]);
        Ok(())
    }

    fn seac_glyph(&self, code: i32) -> Result<GlyphId, CharstringError> {
        let invalid = || CharstringError::InvalidSeacCode(code);
        let code = u8::try_from(code).map_err(|_| invalid())?;
        let string_id = PredefinedEncoding::Standard.sid(code).ok_or_else(invalid)?;
        // read-fonts resolves `seac` in a CID-keyed font against the predefined charset, which a subset that renumbers
        // glyphs cannot keep true, so such a charstring counts as one that does not evaluate.
        match &self.charset {
            Some(charset) if !self.cid_keyed => charset.glyph_id(string_id).map_err(|_| invalid()),
            _ => Err(invalid()),
        }
    }
}

struct Recorder<'s, 'a> {
    outlines: &'s PostScriptOutlines<'a>,
    local_subrs: Option<&'s Index<'a>>,
    global: RefCell<&'s mut Vec<bool>>,
    local: RefCell<&'s mut Vec<bool>>,
    accents: RefCell<&'s mut Vec<GlyphId>>,
}

impl CharstringContext for Recorder<'_, '_> {
    fn kind(&self) -> CharstringKind {
        CharstringKind::Type2
    }

    fn seac_components(
        &self,
        base_code: i32,
        accent_code: i32,
    ) -> Result<[&[u8]; 2], CharstringError> {
        let component = |code| {
            let glyph = self.outlines.seac_glyph(code)?;
            self.accents.borrow_mut().push(glyph);
            self.outlines.charstring(glyph)
        };
        Ok([component(base_code)?, component(accent_code)?])
    }

    fn global_subr(&self, index: i32) -> Result<&[u8], CharstringError> {
        called(&self.outlines.global_subrs.index, &self.global, index)
    }

    fn subr(&self, index: i32) -> Result<&[u8], CharstringError> {
        let subrs = self
            .local_subrs
            .ok_or(CharstringError::MissingSubroutines)?;
        called(subrs, &self.local, index)
    }
}

/// The subroutine a `callsubr` or `callgsubr` operand names, marked used.
fn called<'a>(
    subrs: &Index<'a>,
    used: &RefCell<&mut Vec<bool>>,
    operand: i32,
) -> Result<&'a [u8], CharstringError> {
    let number = usize::try_from(operand.saturating_add(subrs.subr_bias()))
        .map_err(|_| CharstringError::InvalidNumber)?;
    let subroutine = subrs.get(number)?;
    if let Some(used) = used.borrow_mut().get_mut(number) {
        *used = true;
    }
    Ok(subroutine)
}

/// Everything the evaluator reports for one charstring: path commands, stem hints, hint masks, and the width.
#[derive(Default, PartialEq)]
struct Trace(Vec<i32>);

impl Trace {
    fn record(&mut self, command: i32, values: &[Fixed]) {
        self.0.push(command);
        self.0.extend(values.iter().map(|value| value.to_bits()));
    }

    fn record_mask(&mut self, command: i32, mask: &[u8]) {
        self.0.push(command);
        self.0.extend(mask.iter().map(|byte| i32::from(*byte)));
    }
}

impl CommandSink for Trace {
    fn move_to(&mut self, x: Fixed, y: Fixed) {
        self.record(0, &[x, y]);
    }
    fn line_to(&mut self, x: Fixed, y: Fixed) {
        self.record(1, &[x, y]);
    }
    fn curve_to(&mut self, cx0: Fixed, cy0: Fixed, cx1: Fixed, cy1: Fixed, x: Fixed, y: Fixed) {
        self.record(2, &[cx0, cy0, cx1, cy1, x, y]);
    }
    fn close(&mut self) {
        self.record(3, &[]);
    }
    fn hstem(&mut self, y: Fixed, dy: Fixed) {
        self.record(4, &[y, dy]);
    }
    fn vstem(&mut self, x: Fixed, dx: Fixed) {
        self.record(5, &[x, dx]);
    }
    fn hint_mask(&mut self, mask: &[u8]) {
        self.record_mask(6, mask);
    }
    fn counter_mask(&mut self, mask: &[u8]) {
        self.record_mask(7, mask);
    }
}

/// One call in a charstring or subroutine: the bytes of the operand that numbers the subroutine, and which one it is.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Call {
    at: usize,
    length: usize,
    global: bool,
    subroutine: usize,
}

/// The calls of the kept charstrings and of every subroutine they reach.
struct Calls {
    /// One per kept glyph, in subset order.
    glyphs: Vec<Vec<Call>>,
    /// By subroutine number; `None` for one no kept charstring reaches.
    global: Vec<Option<Vec<Call>>>,
    /// Indexed like `PostScriptOutlines::privates`.
    local: Vec<Vec<Option<Vec<Call>>>>,
}

/// Finds the subroutine calls of one glyph's charstring, following them in execution order.
///
/// A Type 2 charstring cannot be split into operators without running it this far: a `hintmask` is followed by one
/// bit per stem hint declared so far, and the hints are declared by operators that take however many operands are on
/// the stack, in the charstring or in a subroutine it called. So the walk counts operands and stems as the evaluator
/// does. It reads the grammar every OpenType font's charstrings use (operands, hint, path and flex operators, calls
/// whose subroutine number is the operand just before them) and gives up on anything else: arithmetic and storage
/// operators, `blend`, a computed subroutine number, a global subroutine calling a local one, or a subroutine that
/// splits differently under two callers.
struct CallWalk<'s, 'a> {
    outlines: &'s PostScriptOutlines<'a>,
    private: usize,
    calls: &'s mut Calls,
    stems: usize,
    operands: usize,
    ended: bool,
}

impl<'a> CallWalk<'_, 'a> {
    fn program(&mut self, program: &'a [u8], nesting: u32, in_global: bool) -> Option<Vec<Call>> {
        let mut calls = Vec::new();
        let mut at = 0;
        // The integer operand read just before the current byte: where it starts, its length, its value.
        let mut literal = None;
        while let (Some(&byte), false) = (program.get(at), self.ended) {
            if let Some((length, value)) = charstring_operand(program, at) {
                program.get(at..at + length)?;
                literal = value.map(|value| (at, length, value));
                self.operands += 1;
                at += length;
                continue;
            }
            at += 1;
            let preceding = literal.take();
            match byte {
                CALLSUBR | CALLGSUBR => {
                    calls.push(self.call(byte == CALLGSUBR, preceding?, nesting, in_global)?);
                }
                RETURN => break,
                ENDCHAR => self.ended = true,
                _ => at += self.operator(byte, program.get(at..)?)?,
            }
        }
        Some(calls)
    }

    /// Follows the call whose operand is `operand` (start, length, value) and records what the subroutine calls.
    fn call(
        &mut self,
        global: bool,
        (at, length, value): (usize, usize, i32),
        nesting: u32,
        in_global: bool,
    ) -> Option<Call> {
        if (in_global && !global) || nesting >= cs::NESTING_DEPTH_LIMIT {
            return None;
        }
        let subrs = if global {
            &self.outlines.global_subrs.index
        } else {
            &self
                .outlines
                .privates
                .get(self.private)?
                .subrs
                .as_ref()?
                .index
        };
        let subroutine = usize::try_from(value.checked_add(subrs.subr_bias())?).ok()?;
        let body = subrs.get(subroutine).ok()?;
        self.operands = self.operands.checked_sub(1)?;
        let nested = self.program(body, nesting + 1, in_global || global)?;
        let known = if global {
            self.calls.global.get_mut(subroutine)?
        } else {
            self.calls
                .local
                .get_mut(self.private)?
                .get_mut(subroutine)?
        };
        match known {
            Some(known) if *known != nested => return None,
            _ => *known = Some(nested),
        }
        Some(Call {
            at,
            length,
            global,
            subroutine,
        })
    }

    /// Applies an operator that is not a call, `return` or `endchar` to the operand and stem counts, and returns how
    /// many of the bytes after it (`rest`) belong to it.
    fn operator(&mut self, operator: u8, rest: &[u8]) -> Option<usize> {
        match operator {
            HSTEM | VSTEM | HSTEMHM | VSTEMHM => {
                self.declare_stems();
                Some(0)
            }
            HINTMASK | CNTRMASK => {
                // Operands left on the stack here are one more run of vertical stems.
                self.declare_stems();
                let mask = self.stems.div_ceil(8);
                (mask <= rest.len()).then_some(mask)
            }
            ESCAPE if matches!(rest.first()?, &(HFLEX | FLEX | HFLEX1 | FLEX1)) => {
                self.operands = 0;
                Some(1)
            }
            VMOVETO | RLINETO | HLINETO | VLINETO | RRCURVETO | RMOVETO | HMOVETO | RCURVELINE
            | RLINECURVE | VVCURVETO | HHCURVETO | VHCURVETO | HVCURVETO => {
                self.operands = 0;
                Some(0)
            }
            CHARSTRING_VSINDEX if self.outlines.cff2 => {
                self.operands = 0;
                Some(0)
            }
            _ => None,
        }
    }

    fn declare_stems(&mut self) {
        self.stems += self.operands / 2;
        self.operands = 0;
    }
}

/// The length and, when it is an integer, the value of the charstring operand at `at`; `None` at an operator.
fn charstring_operand(program: &[u8], at: usize) -> Option<(usize, Option<i32>)> {
    let byte = *program.get(at)?;
    Some(match byte {
        28 => (
            3,
            program
                .get(at + 1..at + 3)
                .map(|bytes| i32::from(i16::from_be_bytes([bytes[0], bytes[1]]))),
        ),
        32..=246 => (1, Some(i32::from(byte) - 139)),
        247..=254 => (
            2,
            program.get(at + 1).map(|&low| {
                let magnitude = (i32::from(byte) - 247) % 4 * 256 + i32::from(low) + 108;
                if byte < 251 { magnitude } else { -magnitude }
            }),
        ),
        // A 16.16 fixed-point number, which numbers no subroutine.
        255 => (5, None),
        _ => return None,
    })
}

/// Subroutine numbers after the unused ones are removed, and the bias their call operands are written with.
struct Numbering {
    renumbered: Vec<Option<usize>>,
    bias: i32,
}

impl Numbering {
    fn of(calls: &[Option<Vec<Call>>]) -> Self {
        let mut count = 0;
        let renumbered = calls
            .iter()
            .map(|calls| {
                calls.as_ref().map(|_| {
                    count += 1;
                    count - 1
                })
            })
            .collect();
        // A call's operand is the subroutine number less a bias that depends on how many the INDEX holds.
        let bias = match count {
            0..1_240 => 107,
            1_240..33_900 => 1_131,
            _ => 32_768,
        };
        Self { renumbered, bias }
    }
}

/// `program` with the operand of each call rewritten for the new numbering.
fn renumber(program: &[u8], calls: &[Call], global: &Numbering, local: &Numbering) -> Vec<u8> {
    let mut renumbered = Vec::with_capacity(program.len());
    let mut copied = 0;
    for call in calls {
        let numbering = if call.global { global } else { local };
        // The walk that found the call recorded the subroutine it names, so it has a number.
        let number = numbering.renumbered[call.subroutine].unwrap_or_default();
        renumbered.extend_from_slice(&program[copied..call.at]);
        // At most 65,535 subroutines, so the operand fits the 16-bit form.
        let operand = number as i32 - numbering.bias;
        match operand {
            -107..=107 => renumbered.push((operand + 139) as u8),
            108..=1_131 => {
                renumbered.push(((operand - 108) >> 8) as u8 + 247);
                renumbered.push((operand - 108) as u8);
            }
            -1_131..=-108 => {
                renumbered.push(((-operand - 108) >> 8) as u8 + 251);
                renumbered.push((-operand - 108) as u8);
            }
            _ => {
                renumbered.push(28);
                renumbered.extend_from_slice(&(operand as i16).to_be_bytes());
            }
        }
        copied = call.at + call.length;
    }
    renumbered.extend_from_slice(&program[copied..]);
    renumbered
}

impl StoredIndex<'_> {
    /// Writes the INDEX with the objects `used` marks; `None` writes it as stored.
    fn write(
        &self,
        output: &mut Vec<u8>,
        used: Option<&[bool]>,
        cff2: bool,
    ) -> Result<(), BakeError> {
        let Some(used) = used else {
            output.extend_from_slice(self.stored);
            return Ok(());
        };
        let mut objects = Vec::new();
        for (number, used) in used.iter().enumerate() {
            objects.push(if *used {
                self.index.get(number).map_err(malformed)?
            } else {
                &[]
            });
        }
        write_index(output, cff2, &objects)
    }

    /// Writes the INDEX with only the subroutines `calls` has an entry for, each call in them renumbered.
    fn write_renumbered(
        &self,
        output: &mut Vec<u8>,
        calls: &[Option<Vec<Call>>],
        global: &Numbering,
        local: &Numbering,
        cff2: bool,
    ) -> Result<(), BakeError> {
        let mut programs = Vec::new();
        for (number, calls) in calls.iter().enumerate() {
            if let Some(calls) = calls {
                let program = self.index.get(number).map_err(malformed)?;
                programs.push(renumber(program, calls, global, local));
            }
        }
        write_index(
            output,
            cff2,
            &programs
                .iter()
                .map(|program| &program[..])
                .collect::<Vec<_>>(),
        )
    }
}

fn stored_index(table: &[u8], offset: usize, cff2: bool) -> Result<StoredIndex<'_>, BakeError> {
    let data = tail(table, offset)?;
    let index = Index::new(data, cff2).map_err(malformed)?;
    // An INDEX with no objects is its count alone.
    let size = match index.count() {
        0 if cff2 => 4,
        0 => 2,
        _ => index.size_in_bytes().map_err(malformed)?,
    };
    Ok(StoredIndex {
        stored: slice(data, 0, size)?,
        index,
    })
}

/// What precedes the offsets of a table: its header, Top DICT, strings and global subroutines.
struct Lead<'a> {
    lead: &'a [u8],
    top_dict: &'a [u8],
    strings: Option<StoredIndex<'a>>,
    global_subrs: StoredIndex<'a>,
}

impl<'a> Lead<'a> {
    fn cff(table: &'a [u8]) -> Result<Self, BakeError> {
        let cff = Cff::read(FontData::new(table)).map_err(malformed)?;
        if cff.top_dicts().count() != 1 {
            return Err(unsupported("the table does not hold exactly one font"));
        }
        let top_dicts_start = usize::from(cff.header().hdr_size())
            + cff.names().size_in_bytes().map_err(malformed)?;
        let strings_start = top_dicts_start + cff.top_dicts().size_in_bytes().map_err(malformed)?;
        let strings = stored_index(table, strings_start, false)?;
        Ok(Self {
            lead: slice(table, 0, top_dicts_start)?,
            top_dict: cff.top_dicts().get(0).map_err(malformed)?,
            global_subrs: stored_index(table, strings_start + strings.stored.len(), false)?,
            strings: Some(strings),
        })
    }

    fn cff2(table: &'a [u8]) -> Result<Self, BakeError> {
        let header = Cff2::read(FontData::new(table)).map_err(malformed)?;
        let header_size = usize::from(header.header().header_size());
        let top_dict = header.top_dict_data();
        Ok(Self {
            lead: slice(table, 0, header_size)?,
            top_dict,
            strings: None,
            global_subrs: stored_index(table, header_size + top_dict.len(), true)?,
        })
    }
}

/// The offsets a Top DICT holds, each from the start of the table.
#[derive(Default)]
struct TopDict {
    charstrings: Option<usize>,
    /// 0, 1 and 2 name the predefined charsets; absent means 0.
    charset: usize,
    cid_keyed: bool,
    fd_array: Option<usize>,
    fd_select: Option<usize>,
    /// The length and offset of a name-keyed font's Private DICT.
    private: Option<(usize, usize)>,
    variation_store: Option<usize>,
}

impl TopDict {
    fn read(dict: &[u8], cff2: bool) -> Result<Self, BakeError> {
        let mut top = Self::default();
        for entry in dict_entries(dict)? {
            match entry.operator {
                CHARSTRINGS => top.charstrings = Some(entry.offset()?),
                CHARSET => top.charset = entry.offset()?,
                ROS => top.cid_keyed = true,
                FD_ARRAY => top.fd_array = Some(entry.offset()?),
                FD_SELECT => top.fd_select = Some(entry.offset()?),
                PRIVATE => top.private = Some(entry.range()?),
                VARIATION_STORE if cff2 => top.variation_store = Some(entry.offset()?),
                _ => {}
            }
        }
        Ok(top)
    }
}

/// The Font DICTs of the FDArray at `offset`, and the Private DICT each names.
fn font_dicts(
    table: &[u8],
    offset: usize,
    cff2: bool,
) -> Result<(Vec<&[u8]>, Vec<PrivateDict<'_>>), BakeError> {
    let index = Index::new(tail(table, offset)?, cff2).map_err(malformed)?;
    let mut font_dicts = Vec::new();
    let mut privates = Vec::new();
    for number in 0..index.count() as usize {
        let font_dict = index.get(number).map_err(malformed)?;
        let range = dict_entries(font_dict)?
            .iter()
            .rfind(|entry| entry.operator == PRIVATE)
            .map(DictEntry::range)
            .transpose()?;
        font_dicts.push(font_dict);
        privates.push(private_dict(table, range, cff2)?);
    }
    Ok((font_dicts, privates))
}

fn private_dict(
    table: &[u8],
    range: Option<(usize, usize)>,
    cff2: bool,
) -> Result<PrivateDict<'_>, BakeError> {
    let Some((length, offset)) = range else {
        return Ok(PrivateDict::default());
    };
    let dict = slice(table, offset, length)?;
    let mut private = PrivateDict {
        dict,
        ..PrivateDict::default()
    };
    for entry in dict_entries(dict)? {
        match entry.operator {
            // The offset is from the start of the Private DICT.
            SUBRS => {
                let subrs = offset
                    .checked_add(entry.offset()?)
                    .ok_or_else(|| unsupported("a subroutine offset overflows"))?;
                private.subrs = Some(stored_index(table, subrs, cff2)?);
            }
            VSINDEX if cff2 => {
                private.variation_index = u16::try_from(entry.offset()?)
                    .map_err(|_| unsupported("a variation index is out of range"))?;
            }
            _ => {}
        }
    }
    Ok(private)
}

/// One operator of a DICT with the operands before it, as stored.
struct DictEntry<'a> {
    operands: &'a [u8],
    operator: &'a [u8],
}

impl DictEntry<'_> {
    /// The entry's last operand, read as an offset.
    fn offset(&self) -> Result<usize, BakeError> {
        self.integers::<1>().map(|[offset]| offset)
    }

    /// The entry's last two operands, read as the length and offset of a Private DICT.
    fn range(&self) -> Result<(usize, usize), BakeError> {
        self.integers::<2>()
            .map(|[length, offset]| (length, offset))
    }

    fn integers<const N: usize>(&self) -> Result<[usize; N], BakeError> {
        let invalid = || unsupported("a DICT offset is not a non-negative integer");
        let operands = self.operands()?;
        let last = operands
            .len()
            .checked_sub(N)
            .and_then(|start| operands.get(start..))
            .ok_or_else(invalid)?;
        let mut integers = [0; N];
        for (integer, operand) in integers.iter_mut().zip(last) {
            *integer = operand
                .and_then(|operand| usize::try_from(operand).ok())
                .ok_or_else(invalid)?;
        }
        Ok(integers)
    }

    /// The entry's operands; a real number reads as `None`.
    fn operands(&self) -> Result<Vec<Option<i32>>, BakeError> {
        let mut operands = Vec::new();
        let mut at = 0;
        while let Some(&first) = self.operands.get(at) {
            let length = operand_length(self.operands, at)?;
            // `operand_length` proved the operand's bytes are present.
            let bytes = &self.operands[at..at + length];
            operands.push(match (first, bytes) {
                (32..=246, _) => Some(i32::from(first) - 139),
                (247..=250, [_, low]) => {
                    Some((i32::from(first) - 247) * 256 + i32::from(*low) + 108)
                }
                (251..=254, [_, low]) => {
                    Some(-(i32::from(first) - 251) * 256 - i32::from(*low) - 108)
                }
                (28, [_, high, low]) => Some(i32::from(i16::from_be_bytes([*high, *low]))),
                (29, [_, a, b, c, d]) => Some(i32::from_be_bytes([*a, *b, *c, *d])),
                _ => None,
            });
            at += length;
        }
        Ok(operands)
    }
}

/// The length of the DICT operand starting at `at`.
fn operand_length(data: &[u8], at: usize) -> Result<usize, BakeError> {
    let truncated = || unsupported("a DICT ends inside an operand");
    let length = match data.get(at).copied().ok_or_else(truncated)? {
        28 => 3,
        29 => 5,
        // A real number: packed nibbles up to the end nibble `f`.
        30 => {
            let digits = data.get(at + 1..).ok_or_else(truncated)?;
            let last = digits
                .iter()
                .position(|byte| byte & 0x0f == 0x0f || byte >> 4 == 0x0f)
                .ok_or_else(truncated)?;
            last + 2
        }
        247..=254 => 2,
        _ => 1,
    };
    if at + length > data.len() {
        return Err(truncated());
    }
    Ok(length)
}

/// Splits a DICT into its operators, each with the operands that precede it. The offsets a subset moves are rewritten
/// by dropping their entries and appending new ones, so every other entry is copied as stored.
fn dict_entries(dict: &[u8]) -> Result<Vec<DictEntry<'_>>, BakeError> {
    let mut entries = Vec::new();
    let mut operands = 0;
    let mut at = 0;
    while let Some(&byte) = dict.get(at) {
        if matches!(byte, 28..=30 | 32..=254) {
            at += operand_length(dict, at)?;
            continue;
        }
        let length = if byte == 12 { 2 } else { 1 };
        let operator = dict
            .get(at..at + length)
            .ok_or_else(|| unsupported("a DICT ends inside an operator"))?;
        entries.push(DictEntry {
            operands: &dict[operands..at],
            operator,
        });
        at += length;
        operands = at;
    }
    if operands != dict.len() {
        return Err(unsupported("a DICT ends with operands and no operator"));
    }
    Ok(entries)
}

/// `dict` with the entries of the operators in `replaced` rewritten: `Some(operands)` writes the entry with these
/// operands where the source has it, or at the end when the source has none; `None` drops it. Every other entry is
/// copied as stored, in its place.
fn rewrite_dict(
    dict: &[u8],
    replaced: &[(&[u8], Option<Vec<usize>>)],
) -> Result<Vec<u8>, BakeError> {
    let mut written = vec![false; replaced.len()];
    let mut rewritten = Vec::with_capacity(dict.len() + replaced.len() * (2 * OPERAND_BYTES + 2));
    for entry in dict_entries(dict)? {
        match replaced
            .iter()
            .position(|(operator, _)| *operator == entry.operator)
        {
            Some(number) => {
                if let (Some(operands), false) = (&replaced[number].1, written[number]) {
                    push_entry(&mut rewritten, operands, entry.operator)?;
                    written[number] = true;
                }
            }
            None => {
                rewritten.extend_from_slice(entry.operands);
                rewritten.extend_from_slice(entry.operator);
            }
        }
    }
    for ((operator, operands), written) in replaced.iter().zip(written) {
        if let (Some(operands), false) = (operands, written) {
            push_entry(&mut rewritten, operands, operator)?;
        }
    }
    Ok(rewritten)
}

fn push_entry(dict: &mut Vec<u8>, operands: &[usize], operator: &[u8]) -> Result<(), BakeError> {
    for &operand in operands {
        let operand = i32::try_from(operand)
            .map_err(|_| unsupported("the subset table is too large for its offsets"))?;
        dict.push(29);
        dict.extend_from_slice(&operand.to_be_bytes());
    }
    dict.extend_from_slice(operator);
    Ok(())
}

/// Writes an INDEX: the object count, the offset width, one offset per object plus the end, then the objects.
fn write_index(output: &mut Vec<u8>, cff2: bool, objects: &[&[u8]]) -> Result<(), BakeError> {
    let too_large = || unsupported("an INDEX is too large");
    if cff2 {
        let count = u32::try_from(objects.len()).map_err(|_| too_large())?;
        output.extend_from_slice(&count.to_be_bytes());
    } else {
        let count = u16::try_from(objects.len()).map_err(|_| too_large())?;
        output.extend_from_slice(&count.to_be_bytes());
    }
    if objects.is_empty() {
        return Ok(());
    }
    let data = objects
        .iter()
        .try_fold(0usize, |total, object| total.checked_add(object.len()))
        .ok_or_else(too_large)?;
    // Offsets count from the byte before the data, so the first is 1 and the last is the data length plus one.
    let end = u32::try_from(data)
        .ok()
        .and_then(|data| data.checked_add(1))
        .ok_or_else(too_large)?;
    let width = match end {
        0..=0xff => 1,
        0x100..=0xffff => 2,
        0x1_0000..=0xff_ffff => 3,
        _ => 4,
    };
    output
        .try_reserve(1 + (objects.len() + 1) * width + data)
        .map_err(|_| too_large())?;
    output.push(width as u8);
    let mut offset = 1u32;
    output.extend_from_slice(&offset.to_be_bytes()[4 - width..]);
    for object in objects {
        // Bounded by `end`, which fits.
        offset += object.len() as u32;
        output.extend_from_slice(&offset.to_be_bytes()[4 - width..]);
    }
    for object in objects {
        output.extend_from_slice(object);
    }
    Ok(())
}

/// Maximal runs of glyphs whose values rise by one, as `(first value, glyph count)`.
fn runs(values: &[u16]) -> Vec<(u16, usize)> {
    let mut runs: Vec<(u16, usize)> = Vec::new();
    for &value in values {
        match runs.last_mut() {
            Some((first, count)) if usize::from(*first) + *count == usize::from(value) => {
                *count += 1;
            }
            _ => runs.push((value, 1)),
        }
    }
    runs
}

/// The charset of the subset glyphs: each one's source string ID or CID, in the smallest of the three formats.
fn encode_charset(source: &Charset<'_>, glyphs: &[GlyphSlot]) -> Result<Vec<u8>, BakeError> {
    // Glyph 0 is `.notdef` and has no entry.
    let mut values = Vec::new();
    for glyph in glyphs.iter().skip(1) {
        values.push(source.string_id(glyph.source).map_err(malformed)?.to_u16());
    }
    let runs = runs(&values);
    let ranges = |limit: usize| -> usize { runs.iter().map(|run| run.1.div_ceil(limit)).sum() };
    let sizes = [2 * values.len(), 3 * ranges(256), 4 * ranges(65_536)];
    let format = (0..3)
        .min_by_key(|&format| sizes[format])
        .unwrap_or_default();
    let mut charset = Vec::with_capacity(1 + sizes[format]);
    charset.push(format as u8);
    if format == 0 {
        for value in values {
            charset.extend_from_slice(&value.to_be_bytes());
        }
        return Ok(charset);
    }
    // Formats 1 and 2 hold ranges of a first value and the count of glyphs after it, one or two bytes wide.
    let limit = if format == 1 { 256 } else { 65_536 };
    for (first, count) in runs {
        let mut first = usize::from(first);
        let mut left = count;
        while left > 0 {
            let length = left.min(limit);
            charset.extend_from_slice(&(first as u16).to_be_bytes());
            if format == 1 {
                charset.push((length - 1) as u8);
            } else {
                charset.extend_from_slice(&((length - 1) as u16).to_be_bytes());
            }
            first += length;
            left -= length;
        }
    }
    Ok(charset)
}

/// The FDSelect of the subset glyphs: each one's source Font DICT, in the smaller of formats 0 and 3.
fn encode_fd_select(source: &FdSelect<'_>, glyphs: &[GlyphSlot]) -> Result<Vec<u8>, BakeError> {
    let mut font_dicts = Vec::new();
    for glyph in glyphs {
        let font_dict = source
            .font_index(glyph.source)
            .and_then(|font_dict| u8::try_from(font_dict).ok())
            .ok_or_else(|| unsupported("a glyph's Font DICT index does not fit FDSelect"))?;
        font_dicts.push(font_dict);
    }
    let count = u16::try_from(font_dicts.len())
        .map_err(|_| unsupported("FDSelect holds too many glyphs"))?;
    let mut ranges: Vec<(u16, u8)> = Vec::new();
    for (glyph, &font_dict) in (0..count).zip(&font_dicts) {
        if ranges.last().is_none_or(|range| range.1 != font_dict) {
            ranges.push((glyph, font_dict));
        }
    }
    let mut fd_select = Vec::new();
    if font_dicts.len() <= 4 + 3 * ranges.len() {
        fd_select.push(0);
        fd_select.extend_from_slice(&font_dicts);
        return Ok(fd_select);
    }
    // Format 3: ranges of a first glyph and its Font DICT, closed by the glyph count.
    fd_select.push(3);
    fd_select.extend_from_slice(&(ranges.len() as u16).to_be_bytes());
    for (first, font_dict) in ranges {
        fd_select.extend_from_slice(&first.to_be_bytes());
        fd_select.push(font_dict);
    }
    fd_select.extend_from_slice(&count.to_be_bytes());
    Ok(fd_select)
}

fn tail(table: &[u8], offset: usize) -> Result<&[u8], BakeError> {
    table
        .get(offset..)
        .ok_or_else(|| unsupported("an offset points outside the table"))
}

fn slice(table: &[u8], offset: usize, length: usize) -> Result<&[u8], BakeError> {
    offset
        .checked_add(length)
        .and_then(|end| table.get(offset..end))
        .ok_or_else(|| unsupported("an object extends outside the table"))
}

fn unsupported(reason: &str) -> BakeError {
    BakeError::new(
        BakeErrorCode::SubsettingFailed,
        format!("font subsetting failed: the CFF outlines cannot be subset: {reason}"),
    )
}

fn malformed(error: impl core::fmt::Display) -> BakeError {
    BakeError::new(
        BakeErrorCode::SubsettingFailed,
        format!("font subsetting failed: the CFF outlines cannot be read: {error}"),
    )
}

/// Minimal outline tables for the flavours no repository font has: a static `CFF2` table and a `CFF ` table that
/// draws a glyph with `seac`.
#[cfg(test)]
pub(crate) mod synthetic {
    use super::{
        CHARSET, CHARSTRINGS, FD_ARRAY, FD_SELECT, PRIVATE, SUBRS, push_entry, write_index,
    };
    use std::vec::Vec;

    fn number(charstring: &mut Vec<u8>, value: i16) {
        charstring.push(28);
        charstring.extend_from_slice(&value.to_be_bytes());
    }

    /// The Type 2 operand that calls subroutine `subroutine` of an INDEX with fewer than 1,240 objects.
    const BIAS: i16 = 107;
    const RMOVETO: u8 = 21;
    const HLINETO: u8 = 6;
    const VLINETO: u8 = 7;
    const CALLSUBR: u8 = 10;
    const CALLGSUBR: u8 = 29;

    /// Three sides of a square `size` units wide; the fill closes the fourth.
    fn square(size: i16) -> Vec<u8> {
        let mut subroutine = Vec::new();
        number(&mut subroutine, size);
        subroutine.push(HLINETO);
        number(&mut subroutine, size);
        subroutine.push(VLINETO);
        number(&mut subroutine, -size);
        subroutine.push(HLINETO);
        subroutine
    }

    /// A charstring that moves to `(glyph, 0)` and draws a square through a subroutine of its own: glyph `n` calls
    /// global or local subroutine `n % subroutines`, by its parity.
    fn charstring(glyph: u16, subroutines: u16) -> Vec<u8> {
        let mut charstring = Vec::new();
        number(&mut charstring, glyph as i16);
        number(&mut charstring, 0);
        charstring.push(RMOVETO);
        number(&mut charstring, (glyph % subroutines) as i16 - BIAS);
        charstring.push(if glyph.is_multiple_of(2) {
            CALLGSUBR
        } else {
            CALLSUBR
        });
        charstring
    }

    fn index(cff2: bool, objects: &[Vec<u8>]) -> Vec<u8> {
        let mut index = Vec::new();
        write_index(
            &mut index,
            cff2,
            &objects.iter().map(|object| &object[..]).collect::<Vec<_>>(),
        )
        .expect("INDEX");
        index
    }

    /// A Private DICT that holds only its local subroutines' offset, followed by them.
    fn private(cff2: bool, subroutines: &[Vec<u8>]) -> (usize, Vec<u8>) {
        let mut private = Vec::new();
        push_entry(&mut private, &[6], SUBRS).expect("Subrs");
        let length = private.len();
        private.extend_from_slice(&index(cff2, subroutines));
        (length, private)
    }

    pub(crate) const SUBROUTINES: u16 = 8;

    /// A static `CFF2` table of `glyphs` squares in two Font DICTs (glyphs alternate in runs of three), each glyph
    /// drawing through one of eight global or eight local subroutines of a different size.
    pub(crate) fn cff2(glyphs: u16) -> Vec<u8> {
        let global = (0..SUBROUTINES)
            .map(|n| square(100 + n as i16))
            .collect::<Vec<_>>();
        let locals = [200, 300].map(|base| {
            (0..SUBROUTINES)
                .map(|n| square(base + n as i16))
                .collect::<Vec<_>>()
        });
        let charstrings = (0..glyphs)
            .map(|glyph| charstring(glyph, SUBROUTINES))
            .collect::<Vec<_>>();
        let mut fd_select = vec![0];
        fd_select.extend((0..glyphs).map(|glyph| (glyph / 3 % 2) as u8));

        let global = index(true, &global);
        let charstrings = index(true, &charstrings);
        let privates = locals.map(|subroutines| private(true, &subroutines));
        // header, then a Top DICT of three one-operand entries
        let top_dict_length = 6 + 7 + 7;
        let fd_select_offset = 5 + top_dict_length + global.len();
        let charstrings_offset = fd_select_offset + fd_select.len();
        let fd_array_offset = charstrings_offset + charstrings.len();
        let font_dicts = |offsets: [usize; 2]| {
            let dicts = [0, 1].map(|number| {
                let mut dict = Vec::new();
                push_entry(&mut dict, &[privates[number].0, offsets[number]], PRIVATE)
                    .expect("Private");
                dict
            });
            index(true, &dicts)
        };
        let first_private = fd_array_offset + font_dicts([0, 0]).len();
        let fd_array = font_dicts([first_private, first_private + privates[0].1.len()]);

        let mut table = vec![2, 0, 5];
        table.extend_from_slice(&(top_dict_length as u16).to_be_bytes());
        push_entry(&mut table, &[charstrings_offset], CHARSTRINGS).expect("CharStrings");
        push_entry(&mut table, &[fd_array_offset], FD_ARRAY).expect("FDArray");
        push_entry(&mut table, &[fd_select_offset], FD_SELECT).expect("FDSelect");
        for part in [&global, &fd_select, &charstrings, &fd_array] {
            table.extend_from_slice(part);
        }
        for (_, private) in &privates {
            table.extend_from_slice(private);
        }
        table
    }

    /// The Type 2 `endchar` operator.
    const ENDCHAR: u8 = 14;

    /// A name-keyed `CFF ` table of `string_ids.len() + 1` glyphs, glyph `n + 1` named by `string_ids[n]`. Every
    /// glyph is a square drawn through a subroutine, except `composite`, which `seac` builds from the glyphs the
    /// standard encoding gives the codes `base` and `accent`.
    pub(crate) fn cff_with_seac(
        string_ids: &[u16],
        composite: u16,
        base: u8,
        accent: u8,
    ) -> Vec<u8> {
        cff(string_ids, Some((composite, base, accent)), false)
    }

    /// The same table without a composite, every charstring starting with the deprecated `dotsection` operator.
    pub(crate) fn cff_with_dotsection(string_ids: &[u16]) -> Vec<u8> {
        cff(string_ids, None, true)
    }

    fn cff(string_ids: &[u16], composite: Option<(u16, u8, u8)>, dotsection: bool) -> Vec<u8> {
        let glyphs = string_ids.len() as u16 + 1;
        let subroutines = (0..SUBROUTINES)
            .map(|n| {
                let mut subroutine = square(100 + n as i16);
                subroutine.push(11); // return
                subroutine
            })
            .collect::<Vec<_>>();
        let charstrings = (0..glyphs)
            .map(|glyph| {
                let mut charstring = Vec::new();
                if dotsection {
                    charstring.extend_from_slice(&[12, 0]);
                }
                match composite {
                    // adx ady bchar achar endchar
                    Some((composite, base, accent)) if glyph == composite => {
                        for operand in [300, 400, i16::from(base), i16::from(accent)] {
                            number(&mut charstring, operand);
                        }
                    }
                    _ => charstring.extend_from_slice(&self::charstring(glyph, SUBROUTINES)),
                }
                charstring.push(ENDCHAR);
                charstring
            })
            .collect::<Vec<_>>();
        let mut charset = vec![0];
        for string_id in string_ids {
            charset.extend_from_slice(&string_id.to_be_bytes());
        }

        let names = index(false, &[b"Synthetic".to_vec()]);
        let strings = index(false, &[]);
        let global = index(false, &subroutines);
        let charstrings = index(false, &charstrings);
        let (private_length, private) = private(false, &subroutines);
        let top_dict = |offsets: [usize; 3]| {
            let mut dict = Vec::new();
            push_entry(&mut dict, &[offsets[0]], CHARSET).expect("charset");
            push_entry(&mut dict, &[offsets[1]], CHARSTRINGS).expect("CharStrings");
            push_entry(&mut dict, &[private_length, offsets[2]], PRIVATE).expect("Private");
            index(false, &[dict])
        };
        let charset_offset =
            4 + names.len() + top_dict([0; 3]).len() + strings.len() + global.len();
        let charstrings_offset = charset_offset + charset.len();
        let private_offset = charstrings_offset + charstrings.len();

        let mut table = vec![1, 0, 4, 4];
        for part in [
            &names,
            &top_dict([charset_offset, charstrings_offset, private_offset]),
            &strings,
            &global,
            &charset,
            &charstrings,
            &private,
        ] {
            table.extend_from_slice(part);
        }
        table
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use read_fonts::{FontRef, TableProvider, TopLevelTable, types::Tag};
    use skrifa::{
        MetadataProvider,
        instance::{LocationRef, Size},
        outline::{DrawSettings, OutlinePen},
    };
    use std::string::String;
    use write_fonts::FontBuilder;

    const DANCING_SCRIPT: &[u8] = include_bytes!(
        "../../../../../benches/fixtures/fonts/dancing-script-3.000/DancingScript-Regular.otf"
    );
    const NOTO_SANS_CJK_JP: &[u8] = include_bytes!(
        "../../../../../benches/fixtures/fonts/noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf"
    );
    const INTER: &[u8] =
        include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");

    /// The outline commands of a glyph, as text.
    #[derive(Default)]
    pub(crate) struct Commands(pub String);

    impl OutlinePen for Commands {
        fn move_to(&mut self, x: f32, y: f32) {
            self.0.push_str(&format!("M{x},{y} "));
        }
        fn line_to(&mut self, x: f32, y: f32) {
            self.0.push_str(&format!("L{x},{y} "));
        }
        fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
            self.0.push_str(&format!("Q{cx0},{cy0},{x},{y} "));
        }
        fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
            self.0
                .push_str(&format!("C{cx0},{cy0},{cx1},{cy1},{x},{y} "));
        }
        fn close(&mut self) {
            self.0.push('Z');
        }
    }

    pub(crate) fn outline(font: &FontRef<'_>, glyph: GlyphId) -> String {
        let outline = font.outline_glyphs().get(glyph).expect("outline glyph");
        let mut commands = Commands::default();
        outline
            .draw(
                DrawSettings::unhinted(Size::unscaled(), LocationRef::default()),
                &mut commands,
            )
            .expect("draw outline");
        commands.0
    }

    /// `source` with its outline table replaced by `table`.
    fn with_outlines(source: &FontRef<'_>, tag: Tag, table: Vec<u8>) -> Vec<u8> {
        let mut builder = FontBuilder::new();
        builder.add_raw(tag, table);
        builder.copy_missing_tables(source.clone()).build()
    }

    /// Inter's tables around a synthetic `CFF2` table, as a static CFF2 font is built.
    pub(crate) fn synthetic_cff2_font() -> Vec<u8> {
        let inter = FontRef::new(INTER).expect("Inter");
        let glyphs = inter.maxp().expect("maxp").num_glyphs();
        let mut builder = FontBuilder::new();
        builder.add_raw(Cff2::TAG, synthetic::cff2(glyphs));
        for record in inter.table_directory().table_records() {
            let tag = record.tag();
            if ![&b"glyf"[..], b"loca", b"cvt ", b"fpgm", b"prep", b"gasp"]
                .contains(&&tag.to_be_bytes()[..])
            {
                builder.add_raw(tag, inter.table_data(tag).expect("table").as_bytes());
            }
        }
        builder.build()
    }

    /// Subsets keep source glyph IDs here, so every glyph of the result can be compared with the same glyph of the
    /// source: a kept one draws the same commands, a dropped one draws nothing.
    fn assert_retained_subset(name: &str, source: &[u8], tag: Tag, kept: &dyn Fn(u32) -> bool) {
        let font = FontRef::new(source).expect("source font");
        let table = font.table_data(tag).expect("outline table");
        let outlines = PostScriptOutlines::read(table.as_bytes(), tag == Cff2::TAG).expect("read");
        let count = u32::from(font.maxp().expect("maxp").num_glyphs());
        let glyphs = (0..count)
            .map(|glyph| GlyphSlot {
                source: GlyphId::new(glyph),
                outline: kept(glyph),
            })
            .collect::<Vec<_>>();
        let subset = outlines.subset(&glyphs).expect("subset");
        assert!(
            subset.len() < table.len(),
            "{name}: {} of {}",
            subset.len(),
            table.len()
        );
        let bytes = with_outlines(&font, tag, subset);
        let subset = FontRef::new(&bytes).expect("subset font");
        let mut drawn = 0;
        for glyph in (0..count).map(GlyphId::new) {
            if kept(glyph.to_u32()) {
                let commands = outline(&font, glyph);
                drawn += usize::from(!commands.is_empty());
                assert_eq!(outline(&subset, glyph), commands, "{name} glyph {glyph}");
            } else {
                assert_eq!(outline(&subset, glyph), "", "{name} glyph {glyph} is empty");
            }
        }
        assert!(drawn > 0, "{name} keeps glyphs that draw");
    }

    #[test]
    fn a_subset_draws_kept_glyphs_like_the_source_and_empties_the_rest() {
        // Sparse, clustered and single-glyph selections, so subroutine, string and Font DICT use all vary.
        let selections: [&dyn Fn(u32) -> bool; 3] = [
            &|glyph| glyph % 97 == 0,
            &|glyph| (1_000..1_200).contains(&glyph) || glyph == 0,
            &|glyph| glyph == 0,
        ];
        for kept in selections {
            assert_retained_subset("name-keyed CFF", DANCING_SCRIPT, Cff::TAG, kept);
            assert_retained_subset("CID-keyed CFF", NOTO_SANS_CJK_JP, Cff::TAG, kept);
            assert_retained_subset("CFF2", &synthetic_cff2_font(), Cff2::TAG, kept);
        }
    }

    fn kept(index: &StoredIndex<'_>) -> Vec<bool> {
        (0..index.index.count() as usize)
            .map(|number| !index.index.get(number).expect("object").is_empty())
            .collect()
    }

    #[test]
    fn a_subset_keeps_only_the_subroutines_and_strings_its_glyphs_use() {
        // Synthetic glyph `n` calls subroutine `n % 8`, global when `n` is even and local otherwise, and glyphs 0-2
        // select the first Font DICT: global subroutines 0 and 2 and the first Font DICT's local subroutine 1.
        let font = synthetic_cff2_font();
        let font = FontRef::new(&font).expect("font");
        let table = font.table_data(Cff2::TAG).expect("CFF2");
        let outlines = PostScriptOutlines::read(table.as_bytes(), true).expect("read");
        let glyphs = [0, 1, 2].map(|glyph| GlyphSlot {
            source: GlyphId::new(glyph),
            outline: true,
        });
        let subset = outlines.subset(&glyphs).expect("subset");
        assert!(outlines.draws_alike(&subset, &glyphs));
        let subset = PostScriptOutlines::read(&subset, true).expect("read subset");
        assert_eq!(kept(&subset.global_subrs), [true, true]);
        let first = subset.privates[0]
            .subrs
            .as_ref()
            .expect("local subroutines");
        assert_eq!(kept(first), [true]);
        assert!(
            subset.privates[1].subrs.is_none(),
            "a Font DICT no glyph selects loses its subroutines"
        );

        // DancingScript names 794 custom strings; a subset of `.notdef` and one glyph keeps the font's own names and
        // that glyph's.
        let font = FontRef::new(DANCING_SCRIPT).expect("font");
        let table = font.table_data(Cff::TAG).expect("CFF");
        let outlines = PostScriptOutlines::read(table.as_bytes(), false).expect("read");
        let glyphs = [0, 40].map(|glyph| GlyphSlot {
            source: GlyphId::new(glyph),
            outline: true,
        });
        let subset = outlines.subset(&glyphs).expect("subset");
        let bytes = with_outlines(&font, Cff::TAG, subset);
        let subset_font = FontRef::new(&bytes).expect("subset font");
        let name = |font: &FontRef<'_>, glyph: u32| {
            font.glyph_names()
                .get(GlyphId::new(glyph))
                .map(|name| name.as_str().to_string())
        };
        assert_eq!(name(&subset_font, 1), name(&font, 40));
        let subset = PostScriptOutlines::read(
            subset_font.table_data(Cff::TAG).expect("CFF").as_bytes(),
            false,
        )
        .expect("read subset");
        let strings = subset.strings.as_ref().expect("strings");
        let named = kept(strings).iter().filter(|kept| **kept).count();
        assert_eq!(strings.index.count(), 794, "strings keep their numbers");
        assert!(
            (1..10).contains(&named),
            "{named} of 794 strings keep their text"
        );
    }

    #[test]
    fn a_renumbered_call_reads_back_as_its_subroutine() {
        // 1,240 and 33,900 subroutines are where a call's bias changes, and the operand's encoded length with it.
        for (count, bias) in [
            (1, 107),
            (215, 107),
            (1_239, 107),
            (1_240, 1_131),
            (33_899, 1_131),
            (33_900, 32_768),
            (65_535, 32_768),
        ] {
            let numbering = Numbering::of(&vec![Some(Vec::new()); count]);
            assert_eq!(numbering.bias, bias, "{count} subroutines");
            let unused = Numbering::of(&[]);
            for subroutine in [
                0,
                214,
                215,
                1_238,
                1_239,
                2_262,
                2_263,
                count / 2,
                count - 1,
            ] {
                if subroutine >= count {
                    continue;
                }
                // `callsubr` alone, given the operand that numbers `subroutine`.
                let call = Call {
                    at: 0,
                    length: 0,
                    global: false,
                    subroutine,
                };
                let program = renumber(&[CALLSUBR], &[call], &unused, &numbering);
                let (length, value) = charstring_operand(&program, 0).expect("operand");
                assert_eq!(program.len(), length + 1, "{count} {subroutine}");
                assert_eq!(program[length], CALLSUBR);
                assert_eq!(
                    value.map(|value| value + bias),
                    i32::try_from(subroutine).ok(),
                    "{count} subroutines, number {subroutine}"
                );
            }
        }
    }

    #[test]
    fn a_charstring_outside_the_renumbering_grammar_keeps_every_byte_and_subroutine_number() {
        // `dotsection` is deprecated, still evaluates, and is not an operator the call walk reads.
        let string_ids = (0..40).map(|id| 1_000 + id).collect::<Vec<_>>();
        let table = synthetic::cff_with_dotsection(&string_ids);
        let outlines = PostScriptOutlines::read(&table, false).expect("read");
        let glyphs = [0, 3, 12].map(|glyph| GlyphSlot {
            source: GlyphId::new(glyph),
            outline: true,
        });
        assert!(
            outlines
                .renumbered_programs(&glyphs)
                .expect("programs")
                .is_none()
        );
        let subset = outlines.subset(&glyphs).expect("subset");
        assert!(outlines.draws_alike(&subset, &glyphs));
        let subset = PostScriptOutlines::read(&subset, false).expect("read subset");
        for (number, glyph) in (0..).zip(&glyphs) {
            assert_eq!(
                subset.charstring(GlyphId::new(number)).expect("charstring"),
                outlines.charstring(glyph.source).expect("charstring")
            );
        }
        // Glyph `n` calls subroutine `n % 8`: 0 and 12 the global ones 0 and 4, 3 the local one 3.
        let (yes, no) = (true, false);
        assert_eq!(
            kept(&subset.global_subrs),
            [yes, no, no, no, yes, no, no, no]
        );
        let local = subset.privates[0]
            .subrs
            .as_ref()
            .expect("local subroutines");
        assert_eq!(kept(local), [no, no, no, yes, no, no, no, no]);
    }

    #[test]
    fn corrupted_tables_subset_or_fail_without_panicking() {
        // Deterministic corruption of every structure the subsetter reads: one to four bytes of a table replaced,
        // weighted towards the header, DICTs and INDEX offsets at its start and the Private DICTs at its end.
        let dancing_script = FontRef::new(DANCING_SCRIPT).expect("font");
        let string_ids = (0..40).map(|id| 1_000 + id).collect::<Vec<_>>();
        let tables = [
            (
                dancing_script
                    .table_data(Cff::TAG)
                    .expect("CFF")
                    .as_bytes()
                    .to_vec(),
                false,
            ),
            (synthetic::cff_with_seac(&string_ids, 7, 65, 194), false),
            (synthetic::cff2(64), true),
        ];
        let mut state = 0x9e37_79b9_7f4a_7c15_u64;
        let mut next = |bound: usize| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) as usize % bound
        };
        let mut subset = 0;
        for round in 0..6_000 {
            let (table, cff2) = &tables[round % tables.len()];
            let mut corrupted = table.clone();
            for _ in 0..=next(4) {
                let at = match next(3) {
                    0 => next(corrupted.len().min(256)),
                    1 => corrupted.len() - 1 - next(corrupted.len().min(2_048)),
                    _ => next(corrupted.len()),
                };
                corrupted[at] = next(256) as u8;
            }
            let Ok(outlines) = PostScriptOutlines::read(&corrupted, *cff2) else {
                continue;
            };
            let glyphs = [0, 1, 7, 12, 33].map(|glyph| GlyphSlot {
                source: GlyphId::new(glyph),
                outline: glyph != 12,
            });
            outlines.accent_components(glyphs.iter().map(|glyph| glyph.source));
            if let Ok(table) = outlines.subset(&glyphs) {
                // Whatever was written reads back.
                subset += usize::from(PostScriptOutlines::read(&table, *cff2).is_ok());
            }
        }
        assert!(subset > 1_000, "{subset} corrupted tables still subset");
    }

    #[test]
    fn a_table_this_subsetter_cannot_read_is_a_subsetting_failure() {
        let font = FontRef::new(DANCING_SCRIPT).expect("font");
        let table = font.table_data(Cff::TAG).expect("CFF").as_bytes();
        let error = PostScriptOutlines::read(&table[..table.len() / 2], false)
            .and_then(|outlines| {
                outlines.subset(&[GlyphSlot {
                    source: GlyphId::new(900),
                    outline: true,
                }])
            })
            .expect_err("truncated table");
        assert_eq!(error.code, BakeErrorCode::SubsettingFailed);
    }
}
