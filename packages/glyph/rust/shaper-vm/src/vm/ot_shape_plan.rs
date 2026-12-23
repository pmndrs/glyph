use alloc::boxed::Box;
use core::any::Any;
use smallvec::SmallVec;

#[cfg(feature = "aat")]
use super::aat::map::*;
use super::ot_map::*;
use super::ot_shape::*;
use super::ot_shaper::*;
use super::{hb_font_t, hb_mask_t, Direction, Feature, Language, Script};
use crate::types::Tag;

/// A reusable plan for shaping a text buffer.
pub struct hb_ot_shape_plan_t {
    pub(crate) direction: Direction,
    pub(crate) script: Option<Script>,
    pub(crate) language: Option<Language>,
    pub(crate) shaper: &'static hb_ot_shaper_t,
    pub(crate) ot_map: hb_ot_map_t,
    #[cfg(feature = "aat")]
    pub(crate) aat_map: AatMap,
    pub(crate) data: Option<Box<dyn Any + Send + Sync>>,

    pub(crate) frac_mask: hb_mask_t,
    pub(crate) numr_mask: hb_mask_t,
    pub(crate) dnom_mask: hb_mask_t,
    pub(crate) rtlm_mask: hb_mask_t,
    pub(crate) kern_mask: hb_mask_t,

    pub(crate) requested_kerning: bool,
    pub(crate) has_frac: bool,
    pub(crate) has_vert: bool,
    pub(crate) has_gpos_mark: bool,
    pub(crate) zero_marks: bool,
    pub(crate) fallback_glyph_classes: bool,
    pub(crate) fallback_mark_positioning: bool,
    pub(crate) adjust_mark_positioning_when_zeroing: bool,

    pub(crate) apply_gpos: bool,
    pub(crate) apply_fallback_kern: bool,
    pub(crate) apply_kern: bool,
    #[cfg_attr(not(feature = "aat"), allow(dead_code))]
    pub(crate) apply_kerx: bool,
    #[cfg_attr(not(feature = "aat"), allow(dead_code))]
    pub(crate) apply_morx: bool,
    #[cfg_attr(not(feature = "aat"), allow(dead_code))]
    pub(crate) apply_trak: bool,

    pub(crate) user_features: SmallVec<[Feature; 4]>,
}

impl hb_ot_shape_plan_t {
    /// Plans shaping for one direction, script, language and feature set. `language_tags` are the
    /// OpenType language system tags the caller resolved for the language. `None` when the script
    /// needs a shaper this build leaves out (feature `syllabic`).
    pub fn new(
        font: &hb_font_t,
        direction: Direction,
        script: Option<Script>,
        language: Option<&Language>,
        language_tags: &[Tag],
        user_features: &[Feature],
    ) -> Option<Self> {
        let mut planner =
            hb_ot_shape_planner_t::new(font, direction, script, language, Some(language_tags))?;
        planner.collect_features(user_features);
        Some(planner.compile(user_features))
    }

    pub(crate) fn data<T: 'static>(&self) -> &T {
        self.data.as_ref().unwrap().downcast_ref().unwrap()
    }

    /// The direction of the text.
    pub fn direction(&self) -> Direction {
        self.direction
    }

    /// The script of the text.
    pub fn script(&self) -> Option<Script> {
        self.script
    }

    /// The language of the text.
    pub fn language(&self) -> Option<&Language> {
        self.language.as_ref()
    }
}
