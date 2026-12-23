//! Executes compiled GSUB and GPOS subtables. Matching, flag and attachment behaviour follows
//! HarfRust's `ot/contextual.rs`, `ot/gsub/*` and `ot/gpos/*`.

use super::buffer::HB_BUFFER_SCRATCH_FLAG_HAS_GPOS_ATTACHMENT;
use super::buffer::{hb_buffer_t, GlyphInfo, GlyphPosition, GlyphPropsFlags};
use super::face::hb_font_t;
use super::ot_layout::{TableIndex, MAX_NESTING_LEVEL};
use super::ot_layout_common::lookup_flags;
use super::ot_layout_gpos_table::attach_type;
use super::ot_layout_gsubgpos::OT::hb_ot_apply_context_t;
use super::ot_layout_gsubgpos::*;
use super::set_digest::hb_set_digest_t;
use crate::format::*;
use crate::types::GlyphId;
use crate::Direction;

/// A lookup of one layout table.
#[derive(Clone, Copy)]
pub struct Lookup {
    at: usize,
}

impl hb_font_t<'_> {
    #[inline]
    pub fn lookup(&self, table: TableIndex, index: u16) -> Option<Lookup> {
        let at = self.layout[table as usize].lookups;
        if index >= self.w(at) {
            return None;
        }
        let at = self.d(at + 1 + index as usize * 2);
        (at != 0).then_some(Lookup { at })
    }

    fn digest(&self, at: usize) -> hb_set_digest_t {
        hb_set_digest_t::from_words(|i| self.w(at + i))
    }
}

impl Lookup {
    #[inline]
    pub fn props(self, f: &hb_font_t) -> u32 {
        f.d(self.at) as u32
    }
    #[inline]
    pub fn is_reverse(self, f: &hb_font_t) -> bool {
        f.w(self.at + L_REVERSE) != 0
    }
    #[inline]
    pub fn digest(self, f: &hb_font_t) -> hb_set_digest_t {
        f.digest(self.at + L_DIGEST)
    }
    #[inline]
    pub fn dispatch(self, f: &hb_font_t) -> usize {
        f.d(self.at + L_DISPATCH)
    }

    fn list(self, f: &hb_font_t, index: u16) -> usize {
        let lists = f.d(self.at + L_LISTS);
        lists + f.d(lists + index as usize * 2)
    }

    /// Applies the first matching subtable that covers the current glyph.
    #[inline]
    pub fn apply(self, ctx: &mut hb_ot_apply_context_t) -> Option<()> {
        let f = ctx.face;
        let list = f.map(self.dispatch(f), ctx.buffer.cur(0).glyph_id);
        self.apply_list(ctx, list)
    }

    #[inline]
    pub fn apply_list(self, ctx: &mut hb_ot_apply_context_t, list: u16) -> Option<()> {
        if list == MISS {
            return None;
        }
        let f = ctx.face;
        let at = self.list(f, list);
        for i in 0..f.w(at) as usize {
            if apply_subtable(ctx, f.d(at + 1 + i * 2)).is_some() {
                return Some(());
            }
        }
        None
    }

    pub fn would_apply(self, f: &hb_font_t, ctx: &WouldApplyContext) -> bool {
        let list = f.map(self.dispatch(f), ctx.glyphs[0].to_u32());
        if list == MISS {
            return false;
        }
        let at = self.list(f, list);
        (0..f.w(at) as usize).any(|i| would_apply(f, f.d(at + 1 + i * 2), ctx))
    }
}

fn would_apply(f: &hb_font_t, at: usize, ctx: &WouldApplyContext) -> bool {
    let glyphs = ctx.glyphs;
    match f.w(at) {
        OP_SINGLE_DELTA | OP_SINGLE_MAP | OP_MULTIPLE | OP_ALTERNATE | OP_REVERSE => {
            glyphs.len() == 1
        }
        OP_LIGATURE => {
            let mut p = f.d(at + 15 + 2 * f.map(f.d(at + 1), glyphs[0].to_u32()) as usize);
            if p == 0 {
                return false;
            }
            for _ in 0..f.w(p) {
                let count = f.w(p + 2) as usize;
                if glyphs.len() == count + 1
                    && (0..count).all(|i| glyphs[i + 1].to_u32() == f.w(p + 3 + i) as u32)
                {
                    return true;
                }
                p += 2 + count;
            }
            false
        }
        op @ (OP_CONTEXT | OP_CHAIN) => {
            let Some(rules) = context_rules(f, at, glyphs[0].to_u32()) else {
                return false;
            };
            let input = Matcher::new(f, at, 4);
            if op == OP_CONTEXT && input.mode == MODE_COVERAGE {
                // HarfRust tests the coverages one glyph late here, so it needs one glyph more.
                return rules.into_iter().any(|r| {
                    glyphs.len() == r.input.len() + 2
                        && (1..glyphs.len())
                            .all(|i| input.matches(f, glyphs[i].to_u32(), i as u16 - 1))
                });
            }
            rules.into_iter().any(|r| {
                (op == OP_CONTEXT
                    || !ctx.zero_context
                    || (r.backtrack.is_empty() && r.lookahead.is_empty()))
                    && glyphs.len() == r.input.len() + 1
                    && r.input
                        .iter()
                        .enumerate()
                        .all(|(i, v)| input.matches(f, glyphs[i + 1].to_u32(), *v))
            })
        }
        _ => false,
    }
}

fn apply_subtable(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    let f = ctx.face;
    let glyph = ctx.buffer.cur(0).glyph_id;
    match f.w(at) {
        OP_SINGLE_DELTA => {
            ctx.replace_glyph(GlyphId::from((glyph as u16).wrapping_add(f.w(at + 1))));
            Some(())
        }
        OP_SINGLE_MAP => {
            let subst = f.map(f.d(at + 1), glyph);
            if subst == MISS {
                return None;
            }
            ctx.replace_glyph(subst.into());
            Some(())
        }
        OP_MULTIPLE => multiple(ctx, set_offset(f, at + 1, at + 3, glyph)?),
        OP_ALTERNATE => alternate(ctx, set_offset(f, at + 1, at + 3, glyph)?),
        OP_LIGATURE => ligature(ctx, at, set_offset(f, at + 1, at + 15, glyph)?),
        OP_CONTEXT => context(ctx, at),
        OP_CHAIN => chain(ctx, at),
        OP_REVERSE => reverse_chain(ctx, at),
        OP_SINGLE_POS => {
            let format = f.w(at + 1);
            let index = f.map(f.d(at + 2), glyph) as usize;
            let idx = ctx.buffer.idx;
            apply_value(ctx, idx, at + 4 + index * value_words(format), format);
            ctx.buffer.idx += 1;
            Some(())
        }
        op @ (OP_PAIR_GLYPH | OP_PAIR_CLASS) => pair(ctx, at, op),
        OP_CURSIVE => cursive(ctx, at),
        OP_MARK_BASE => mark_base(ctx, at, false),
        OP_MARK_LIG => mark_base(ctx, at, true),
        OP_MARK_MARK => mark_mark(ctx, at),
        _ => None,
    }
}

/// Offset of the per-glyph set, or `None` when the glyph has none.
#[inline]
fn set_offset(f: &hb_font_t, map: usize, sets: usize, glyph: u32) -> Option<usize> {
    let index = f.map(f.d(map), glyph);
    if index == MISS {
        return None;
    }
    let at = f.d(sets + index as usize * 2);
    (at != 0).then_some(at)
}

fn multiple(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    let f = ctx.face;
    match f.w(at) {
        0 => ctx.buffer.delete_glyph(),
        1 => ctx.replace_glyph(f.w(at + 1).into()),
        n => {
            let class = if ctx.buffer.cur(0).is_ligature() {
                GlyphPropsFlags::BASE_GLYPH
            } else {
                GlyphPropsFlags::empty()
            };
            let lig_id = ctx.buffer.cur(0).lig_id();
            for i in 0..n as usize {
                // If is attached to a ligature, don't disturb that.
                // https://github.com/harfbuzz/harfbuzz/issues/3069
                if lig_id == 0 {
                    ctx.buffer.cur_mut(0).set_lig_props_for_component(i as u8);
                }
                ctx.output_glyph_for_component(f.w(at + 1 + i).into(), class);
            }
            ctx.buffer.skip_glyph();
        }
    }
    Some(())
}

fn alternate(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    let f = ctx.face;
    let len = f.w(at);
    if len == 0 {
        return None;
    }
    let glyph_mask = ctx.buffer.cur(0).mask;
    // Note: This breaks badly if two features enabled this lookup together.
    let shift = ctx.lookup_mask().trailing_zeros();
    #[cfg_attr(not(feature = "rand"), allow(unused_mut))]
    let mut alt_index = (ctx.lookup_mask() & glyph_mask) >> shift;
    // If alt_index is MAX_VALUE, randomize feature if it is the rand feature.
    #[cfg(feature = "rand")]
    if alt_index == super::ot_map::hb_ot_map_t::MAX_VALUE && ctx.random {
        // Maybe we can do better than unsafe-to-break all; but since we are
        // changing random state, it would be hard to track that.
        ctx.buffer.unsafe_to_break(Some(0), Some(ctx.buffer.len));
        alt_index = ctx.random_number() % u32::from(len) + 1;
    }
    if alt_index == 0 || alt_index > u32::from(len) {
        return None;
    }
    ctx.replace_glyph(f.w(at + alt_index as usize).into());
    Some(())
}

fn ligature(ctx: &mut hb_ot_apply_context_t, at: usize, set: usize) -> Option<()> {
    let f = ctx.face;
    let count = f.w(set);
    let mut second = u32::MAX;
    let mut unsafe_to = 0;
    let slow_path = if count <= 1 {
        true
    } else {
        let mut iter = skipping_iterator_t::with_match_fn(ctx, true, Some(match_always));
        iter.reset(iter.buffer.idx);
        if !iter.next(Some(&mut unsafe_to)) {
            true
        } else {
            second = iter.buffer.info[iter.index()].glyph_id;
            unsafe_to = iter.index() + 1;
            // Can't use the fast path if eg. the next char is a default-ignorable
            // or other skippable.
            iter.may_skip(&iter.buffer.info[iter.index()]) != may_skip_t::SKIP_NO
        }
    };
    if !slow_path && !f.digest(at + 3).may_have(second) {
        return None;
    }
    let mut unsafe_to_concat = false;
    let mut p = set + 1;
    for _ in 0..count {
        let glyph = f.w(p);
        let comps = f.words(p + 2, f.w(p + 1) as usize);
        p += 2 + comps.len();
        if slow_path || comps.first().is_none_or(|c| *c as u32 == second) {
            if apply_ligature(ctx, glyph, comps).is_some() {
                if unsafe_to_concat {
                    ctx.buffer
                        .unsafe_to_concat(Some(ctx.buffer.idx), Some(unsafe_to));
                }
                return Some(());
            }
        } else {
            unsafe_to_concat = true;
        }
    }
    if unsafe_to_concat {
        ctx.buffer
            .unsafe_to_concat(Some(ctx.buffer.idx), Some(unsafe_to));
    }
    None
}

fn apply_ligature(ctx: &mut hb_ot_apply_context_t, glyph: u16, comps: &[u16]) -> Option<()> {
    // Special-case to make it in-place and not consider this
    // as a "ligated" substitution.
    if comps.is_empty() {
        ctx.replace_glyph(glyph.into());
        return Some(());
    }
    let mut match_end = 0;
    let mut total_component_count = 0;
    let matches = match_input(
        ctx,
        comps.len() as u16,
        |info: &mut GlyphInfo, i| info.glyph_id == comps[i as usize] as u32,
        &mut match_end,
        Some(&mut total_component_count),
    );
    if !matches {
        ctx.buffer
            .unsafe_to_concat(Some(ctx.buffer.idx), Some(match_end));
        return None;
    }
    ligate_input(
        ctx,
        comps.len() + 1,
        match_end,
        total_component_count,
        glyph.into(),
    );
    Some(())
}

/// How one sequence of a context rule compares its values with glyphs.
#[derive(Clone, Copy)]
struct Matcher {
    mode: u16,
    at: usize,
}

impl Matcher {
    #[inline]
    fn new(f: &hb_font_t, subtable: usize, field: usize) -> Self {
        Self {
            mode: f.w(subtable + 1),
            at: f.d(subtable + field),
        }
    }
    /// What a glyph or class rule's value has to equal to match a glyph, so that testing many
    /// rules looks the glyph up once.
    #[inline]
    fn key(self, f: &hb_font_t, glyph: u32) -> u16 {
        if self.mode == MODE_CLASS {
            f.class(self.at, glyph)
        } else {
            glyph as u16
        }
    }
    #[inline]
    fn matches(self, f: &hb_font_t, glyph: u32, value: u16) -> bool {
        match self.mode {
            MODE_GLYPH => glyph == value as u32,
            MODE_CLASS => f.class(self.at, glyph) == value,
            _ => f.map(f.d(self.at + value as usize * 2), glyph) != MISS,
        }
    }
}

#[derive(Clone, Copy)]
struct Rule<'a> {
    backtrack: &'a [u16],
    input: &'a [u16],
    lookahead: &'a [u16],
    records: &'a [u16],
}

#[derive(Clone, Copy)]
struct Rules<'a> {
    words: &'a [u16],
    left: u16,
}

impl<'a> Iterator for Rules<'a> {
    type Item = Rule<'a>;
    #[inline]
    fn next(&mut self) -> Option<Rule<'a>> {
        self.left = self.left.checked_sub(1)?;
        let (&head, mut rest) = self.words.split_first()?;
        let mut counts = [head & 15, (head >> 4) & 15, (head >> 8) & 15, head >> 12];
        if head == u16::MAX {
            let (wide, tail) = rest.split_at_checked(4)?;
            counts.copy_from_slice(wide);
            rest = tail;
        }
        let mut take = |n: usize| {
            let (a, b) = rest.split_at_checked(n)?;
            rest = b;
            Some(a)
        };
        let rule = Rule {
            backtrack: take(counts[0] as usize)?,
            input: take(counts[1] as usize)?,
            lookahead: take(counts[2] as usize)?,
            records: take(counts[3] as usize * 2)?,
        };
        self.words = rest;
        Some(rule)
    }
}

#[inline]
fn context_rules<'a>(f: &hb_font_t<'a>, at: usize, glyph: u32) -> Option<Rules<'a>> {
    let map = f.d(at + 2);
    let index = if map == 0 { 0 } else { f.map(map, glyph) };
    if index == MISS {
        return None;
    }
    let set = f.d(at + 10 + index as usize * 2);
    (set != 0).then(|| Rules {
        words: f.w.get(set + 1..).unwrap_or_default(),
        left: f.w(set),
    })
}

fn context(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    let f = ctx.face;
    let rules = context_rules(f, at, ctx.buffer.cur(0).glyph_id)?;
    let input = Matcher::new(f, at, 4);
    let apply = |ctx: &mut hb_ot_apply_context_t, rule: &Rule| -> Option<()> {
        let mut match_end = 0;
        let matches = match_input(
            ctx,
            rule.input.len() as u16,
            |info: &mut GlyphInfo, i| input.matches(f, info.glyph_id, rule.input[i as usize]),
            &mut match_end,
            None,
        );
        if matches {
            ctx.buffer
                .unsafe_to_break(Some(ctx.buffer.idx), Some(match_end));
            apply_lookup(ctx, rule.input.len(), match_end, rule.records);
            return Some(());
        }
        if input.mode == MODE_COVERAGE {
            ctx.buffer
                .unsafe_to_concat(Some(ctx.buffer.idx), Some(match_end));
        }
        None
    };
    if input.mode == MODE_COVERAGE {
        for rule in rules {
            apply(ctx, &rule)?;
        }
        return Some(());
    }
    filtered_rules(ctx, rules, &apply, input, None)
}

fn chain(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    let f = ctx.face;
    let rules = context_rules(f, at, ctx.buffer.cur(0).glyph_id)?;
    let input = Matcher::new(f, at, 4);
    let back = Matcher::new(f, at, 6);
    let ahead = Matcher::new(f, at, 8);
    let apply = |ctx: &mut hb_ot_apply_context_t, rule: &Rule| -> Option<()> {
        let mut end_index = ctx.buffer.idx;
        let mut match_end = 0;
        let input_matches = match_input(
            ctx,
            rule.input.len() as u16,
            |info: &mut GlyphInfo, i| input.matches(f, info.glyph_id, rule.input[i as usize]),
            &mut match_end,
            None,
        );
        if !input_matches {
            ctx.buffer
                .unsafe_to_concat(Some(ctx.buffer.idx), Some(end_index));
            return None;
        }
        end_index = match_end;
        if !match_lookahead(
            ctx,
            rule.lookahead.len() as u16,
            |info: &mut GlyphInfo, i| ahead.matches(f, info.glyph_id, rule.lookahead[i as usize]),
            match_end,
            &mut end_index,
        ) {
            ctx.buffer
                .unsafe_to_concat(Some(ctx.buffer.idx), Some(end_index));
            return None;
        }
        let mut start_index = ctx.buffer.out_len;
        if !match_backtrack(
            ctx,
            rule.backtrack.len() as u16,
            |info: &mut GlyphInfo, i| back.matches(f, info.glyph_id, rule.backtrack[i as usize]),
            &mut start_index,
        ) {
            ctx.buffer
                .unsafe_to_concat_from_outbuffer(Some(start_index), Some(end_index));
            return None;
        }
        ctx.buffer
            .unsafe_to_break_from_outbuffer(Some(start_index), Some(end_index));
        apply_lookup(ctx, rule.input.len(), match_end, rule.records);
        Some(())
    };
    // If the input skippy has non-auto joiners behavior (as in Indic shapers),
    // skip this fast path, as we don't distinguish between input & lookahead
    // matching in the fast path.
    if rules.left <= 4 {
        for rule in rules {
            if apply(ctx, &rule).is_some() {
                return Some(());
            }
        }
        return None;
    }
    filtered_rules(ctx, rules, &apply, input, Some(ahead))
}

/// Tries rules in order, rejecting most of them on the next one or two glyphs.
///
/// `ahead` is the lookahead matcher of a chained rule. The rules hold glyphs or classes, not
/// coverages: a coverage rule set has a single rule.
fn filtered_rules<'a>(
    ctx: &mut hb_ot_apply_context_t,
    mut rules: Rules<'a>,
    apply: &dyn Fn(&mut hb_ot_apply_context_t, &Rule<'a>) -> Option<()>,
    input: Matcher,
    ahead: Option<Matcher>,
) -> Option<()> {
    let mut iter = skipping_iterator_t::with_match_fn(ctx, true, Some(match_always));
    iter.reset(iter.buffer.idx);
    iter.set_glyph_data(0);

    let mut all = |ctx: &mut hb_ot_apply_context_t, only_alone: bool| {
        rules
            .by_ref()
            .filter(|r| {
                !only_alone || r.input.len() <= 1 && (ahead.is_none() || r.lookahead.is_empty())
            })
            .find_map(|r| apply(ctx, &r))
    };

    if !iter.next(None) {
        // Failed to match a next glyph. Only try applying rules that have
        // no further input.
        return all(ctx, true);
    }
    let first = iter.index();
    if iter.may_skip(&iter.buffer.info[first]) != may_skip_t::SKIP_NO {
        return all(ctx, false);
    }
    let second = iter.next(None).then(|| iter.index());
    if let Some(g2) = second {
        if iter.may_skip(&iter.buffer.info[g2]) != may_skip_t::SKIP_NO {
            return all(ctx, false);
        }
    }

    let f = ctx.face;
    let glyphs = [first, second.unwrap_or(first)].map(|at| ctx.buffer.info[at].glyph_id);
    // A glyph's input and lookahead values, looked up when a rule first asks for them.
    let mut keys = [[None; 2]; 2];
    let mut matches = |rule: &Rule, which: usize| {
        let (matcher, value, side) = match (rule.input.get(which), ahead) {
            // HarfRust leaves the last input glyph of an unchained rule to `match_input`.
            (Some(_), None) if rule.input.len() == which + 1 => return true,
            (Some(value), _) => (input, value, 0),
            (None, None) => return true,
            (None, Some(ahead)) => match rule.lookahead.get(which - rule.input.len()) {
                Some(value) => (ahead, value, 1),
                None => return true,
            },
        };
        *value == *keys[which][side].get_or_insert_with(|| matcher.key(f, glyphs[which]))
    };

    let mut unsafe_to = None;
    let mut rule = rules.next();
    while let Some(r) = rule {
        if matches(&r, 0) {
            if second.is_none() || matches(&r, 1) {
                if apply(ctx, &r).is_some() {
                    if let Some(unsafe_to) = unsafe_to {
                        ctx.buffer
                            .unsafe_to_concat(Some(ctx.buffer.idx), Some(unsafe_to));
                    }
                    return Some(());
                }
            } else {
                unsafe_to = second.map(|g2| g2 + 1);
            }
            rule = rules.next();
        } else {
            if unsafe_to.is_none() {
                unsafe_to = Some(first + 1);
            }
            // Skip ahead to next possible first glyph match.
            let value = r.input.first();
            rule = match value {
                Some(_) => rules.find(|next| next.input.first() != value),
                None => rules.next(),
            };
        }
    }
    if let Some(unsafe_to) = unsafe_to {
        ctx.buffer
            .unsafe_to_concat(Some(ctx.buffer.idx), Some(unsafe_to));
    }
    None
}

fn reverse_chain(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    // No chaining to this type.
    if ctx.nesting_level_left != MAX_NESTING_LEVEL {
        return None;
    }
    let f = ctx.face;
    let subst = f.map(f.d(at + 1), ctx.buffer.cur(0).glyph_id);
    if subst == MISS {
        return None;
    }
    let (backs, aheads) = (f.w(at + 3), f.w(at + 4));
    let back = at + 5;
    let ahead = back + backs as usize * 2;
    let covers = |base: usize| {
        move |info: &mut GlyphInfo, i: u32| f.map(f.d(base + i as usize * 2), info.glyph_id) != MISS
    };
    let mut start_index = 0;
    let mut end_index = 0;
    let next = ctx.buffer.idx + 1;
    if match_backtrack(ctx, backs, covers(back), &mut start_index)
        && match_lookahead(ctx, aheads, covers(ahead), next, &mut end_index)
    {
        ctx.buffer
            .unsafe_to_break_from_outbuffer(Some(start_index), Some(end_index));
        ctx.replace_glyph_inplace(subst.into());
        // Note: We DON'T decrease buffer.idx.  The main loop does it
        // for us.  This is useful for preventing surprises if someone
        // calls us through a Context lookup instead.
        return Some(());
    }
    ctx.buffer
        .unsafe_to_concat_from_outbuffer(Some(start_index), Some(end_index));
    None
}

#[inline]
fn value_words(format: u16) -> usize {
    format.count_ones() as usize
}

/// Adds a value record to a position. True when a value that applies in this direction is nonzero.
fn apply_value(ctx: &mut hb_ot_apply_context_t, idx: usize, mut at: usize, format: u16) -> bool {
    if format == 0 {
        return false;
    }
    let f = ctx.face;
    let horizontal = ctx.buffer.direction.is_horizontal();
    let pos = &mut ctx.buffer.pos[idx];
    let mut worked = false;
    let mut bits = format;
    while bits != 0 {
        let bit = bits & bits.wrapping_neg();
        bits ^= bit;
        let word = f.w(at);
        at += 1;
        // Nothing varies at the default instance.
        let column = if bit & V_VAR != 0 { bit >> 4 } else { bit };
        if (column == V_XA && !horizontal) || (column == V_YA && horizontal) {
            continue;
        }
        let value = if bit & V_VAR != 0 {
            let delta = f.delta(word);
            worked |= delta != 0.0;
            round(delta)
        } else {
            worked |= word != 0;
            word as i16 as i32
        };
        match column {
            V_XP => pos.x_offset += value,
            V_YP => pos.y_offset += value,
            V_XA => pos.x_advance += value,
            // y_advance values grow downward but font-space grows upward, hence negation
            _ => pos.y_advance -= value,
        }
    }
    worked
}

/// Rounds half away from zero, like `f32::round`.
#[inline]
pub(crate) fn round(x: f32) -> i32 {
    let whole = x as i32;
    let rest = x - whole as f32;
    whole + (rest >= 0.5) as i32 - (rest <= -0.5) as i32
}

fn pair(ctx: &mut hb_ot_apply_context_t, at: usize, op: u16) -> Option<()> {
    let f = ctx.face;
    let first_glyph = ctx.buffer.cur(0).glyph_id;
    let has_record2 = f.w(at + 3) != 0;

    let mut iter = skipping_iterator_t::new(ctx, false);
    iter.reset(iter.buffer.idx);
    let mut unsafe_to = 0;
    if !iter.next(Some(&mut unsafe_to)) {
        let start = Some(ctx.buffer.idx);
        if !has_record2 && unsafe_to == ctx.buffer.idx + 1 {
            ctx.buffer.unsafe_to_concat_pair(start, Some(unsafe_to));
        } else {
            ctx.buffer.unsafe_to_concat(start, Some(unsafe_to));
        }
        return None;
    }
    let second_index = iter.index();
    let second_glyph = iter.buffer.info[second_index].glyph_id;

    let (format1, format2) = (f.w(at + 1), f.w(at + 2));
    let size1 = value_words(format1);
    let size = size1 + value_words(format2);
    let record = if op == OP_PAIR_GLYPH {
        let set = set_offset(f, at + 4, at + 6, first_glyph)?;
        let count = f.w(set) as usize;
        let index = f
            .words(set + 1, count)
            .binary_search_by(|g| (*g as u32).cmp(&second_glyph))
            .ok()?;
        set + 1 + count + index * size
    } else {
        let row = f.map(f.d(at + 4), first_glyph) as usize;
        let column = f.class(f.d(at + 6), second_glyph) as usize;
        at + 9 + (row * f.w(at + 8) as usize + column) * size
    };
    let idx = ctx.buffer.idx;
    let worked1 = apply_value(ctx, idx, record, format1);
    let worked2 = apply_value(ctx, second_index, record + size1, format2);

    let (start, end) = (Some(idx), Some(second_index + 1));
    let simple = !has_record2 && second_index == idx + 1;
    match (worked1 || worked2, simple) {
        (true, true) => ctx.buffer.unsafe_to_break_pair(start, end),
        (true, false) => ctx.buffer.unsafe_to_break(start, end),
        (false, true) => ctx.buffer.unsafe_to_concat_pair(start, end),
        (false, false) => ctx.buffer.unsafe_to_concat(start, end),
    }
    let mut next = second_index;
    if has_record2 {
        next += 1;
        // https://github.com/harfbuzz/harfbuzz/issues/3824
        // https://github.com/harfbuzz/harfbuzz/issues/3888#issuecomment-1326781116
        ctx.buffer.unsafe_to_break(start, Some(next + 1));
    }
    ctx.buffer.idx = next;
    Some(())
}

fn cursive(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    let f = ctx.face;
    let map = f.d(at + 1);
    let anchors = |glyph: u32| at + 3 + f.map(map, glyph) as usize * 2;
    let entry_this = f.w(anchors(ctx.buffer.cur(0).glyph_id));
    if entry_this == 0 {
        return None;
    }

    let mut iter = skipping_iterator_t::new(ctx, false);
    iter.reset_fast(iter.buffer.idx);
    let mut unsafe_from = 0;
    if !iter.prev(Some(&mut unsafe_from)) {
        ctx.buffer
            .unsafe_to_concat_from_outbuffer(Some(unsafe_from), Some(ctx.buffer.idx + 1));
        return None;
    }
    let i = iter.index();
    let prev = ctx.buffer.info[i].glyph_id;
    if f.map(map, prev) == MISS {
        return None;
    }
    let exit_prev = f.w(anchors(prev) + 1);
    if exit_prev == 0 {
        ctx.buffer
            .unsafe_to_concat_from_outbuffer(Some(i), Some(ctx.buffer.idx + 1));
        return None;
    }
    let (exit_x, exit_y) = f.anchor(exit_prev);
    let (entry_x, entry_y) = f.anchor(entry_this);
    let (exit_x, exit_y) = (round(exit_x), round(exit_y));
    let (entry_x, entry_y) = (round(entry_x), round(entry_y));

    let direction = ctx.buffer.direction;
    let j = ctx.buffer.idx;
    ctx.buffer.unsafe_to_break(Some(i), Some(j + 1));

    let pos = &mut ctx.buffer.pos;
    match direction {
        Direction::LeftToRight => {
            pos[i].x_advance = exit_x + pos[i].x_offset;
            let d = entry_x + pos[j].x_offset;
            pos[j].x_advance -= d;
            pos[j].x_offset -= d;
        }
        Direction::RightToLeft => {
            let d = exit_x + pos[i].x_offset;
            pos[i].x_advance -= d;
            pos[i].x_offset -= d;
            pos[j].x_advance = entry_x + pos[j].x_offset;
        }
        Direction::TopToBottom => {
            pos[i].y_advance = exit_y + pos[i].y_offset;
            let d = entry_y + pos[j].y_offset;
            pos[j].y_advance -= d;
            pos[j].y_offset -= d;
        }
        Direction::BottomToTop => {
            let d = exit_y + pos[i].y_offset;
            pos[i].y_advance -= d;
            pos[i].y_offset -= d;
            pos[j].y_advance = entry_y;
        }
        Direction::Invalid => {}
    }

    // Cross-direction adjustment.
    // We attach child to parent (think graph theory and rooted trees whereas
    // the root stays on baseline and each node aligns itself against its parent).
    // Optimize things for the case of RightToLeft, as that's most common in Arabic.
    let mut child = i;
    let mut parent = j;
    let mut x_offset = entry_x - exit_x;
    let mut y_offset = entry_y - exit_y;
    // Low bits are lookup flags, so we want to truncate.
    if ctx.lookup_props as u16 & lookup_flags::RIGHT_TO_LEFT == 0 {
        core::mem::swap(&mut child, &mut parent);
        x_offset = -x_offset;
        y_offset = -y_offset;
    }

    // If child was already connected to someone else, walk through its old chain and reverse
    // the link direction, such that the whole tree of its previous connection now attaches to
    // new parent.  Watch out for case where new parent is on the path from old chain...
    reverse_cursive_minor_offset(pos, child, direction, parent);
    pos[child].set_attach_type(attach_type::CURSIVE);
    pos[child].set_attach_chain((parent as isize - child as isize) as i16);
    ctx.buffer.scratch_flags |= HB_BUFFER_SCRATCH_FLAG_HAS_GPOS_ATTACHMENT;
    if direction.is_horizontal() {
        pos[child].y_offset = y_offset;
    } else {
        pos[child].x_offset = x_offset;
    }

    // If parent was attached to child, separate them.
    // https://github.com/harfbuzz/harfbuzz/issues/2469
    if pos[parent].attach_chain() == -pos[child].attach_chain() {
        pos[parent].set_attach_chain(0);
        if direction.is_horizontal() {
            pos[parent].y_offset = 0;
        } else {
            pos[parent].x_offset = 0;
        }
    }
    ctx.buffer.idx += 1;
    Some(())
}

fn reverse_cursive_minor_offset(
    pos: &mut [GlyphPosition],
    i: usize,
    direction: Direction,
    new_parent: usize,
) {
    let chain = pos[i].attach_chain();
    let attach_type = pos[i].attach_type();
    if chain == 0 || attach_type & attach_type::CURSIVE == 0 {
        return;
    }
    pos[i].set_attach_chain(0);
    // Stop if we see new parent in the chain.
    let j = (i as isize + isize::from(chain)) as _;
    if j == new_parent {
        return;
    }
    reverse_cursive_minor_offset(pos, j, direction, new_parent);
    if direction.is_horizontal() {
        pos[j].y_offset = -pos[i].y_offset;
    } else {
        pos[j].x_offset = -pos[i].x_offset;
    }
    pos[j].set_attach_chain(-chain);
    pos[j].set_attach_type(attach_type);
}

fn attach_mark(
    ctx: &mut hb_ot_apply_context_t,
    base: u16,
    mark: u16,
    glyph_pos: usize,
) -> Option<()> {
    if base == 0 || mark == 0 {
        return None;
    }
    let (base_x, base_y) = ctx.face.anchor(base);
    let (mark_x, mark_y) = ctx.face.anchor(mark);
    // If this subtable doesn't have an anchor for this base and this class,
    // return None such that the subsequent subtables have a chance at it.
    ctx.buffer
        .unsafe_to_break(Some(glyph_pos), Some(ctx.buffer.idx + 1));
    let idx = ctx.buffer.idx;
    let pos = ctx.buffer.cur_pos_mut();
    pos.x_offset = round(base_x - mark_x);
    pos.y_offset = round(base_y - mark_y);
    pos.set_attach_type(attach_type::MARK);
    pos.set_attach_chain((glyph_pos as isize - idx as isize) as i16);
    ctx.buffer.scratch_flags |= HB_BUFFER_SCRATCH_FLAG_HAS_GPOS_ATTACHMENT;
    ctx.buffer.idx += 1;
    Some(())
}

/// The mark's class and anchor, and the class count of the subtable.
#[inline]
fn mark_record(f: &hb_font_t, at: usize, glyph: u32) -> (usize, u16, usize) {
    let mark = f.d(at + 6) + f.map(f.d(at + 1), glyph) as usize * 2;
    (f.w(mark) as usize, f.w(mark + 1), f.w(at + 5) as usize)
}

/// Mark to base and mark to ligature attachment.
fn mark_base(ctx: &mut hb_ot_apply_context_t, at: usize, ligature: bool) -> Option<()> {
    let f = ctx.face;
    let bases = f.d(at + 3);
    let last_base_until = ctx.last_base_until;
    let mut last_base = ctx.last_base;
    if ctx.last_base_until > ctx.buffer.idx as u32 {
        ctx.last_base_until = 0;
        ctx.last_base = -1;
    }
    // The base search of a ligature subtable starts from the reset values and that of a base
    // subtable from the values before the reset, as in HarfRust.
    let last_base_until = if ligature {
        last_base = ctx.last_base;
        ctx.last_base_until
    } else {
        last_base_until
    };

    // Now we search backwards for a non-mark glyph
    let mut iter = skipping_iterator_t::new(ctx, false);
    iter.set_lookup_props(u32::from(lookup_flags::IGNORE_MARKS));
    let mut j = iter.buffer.idx;
    while j > last_base_until as usize {
        if iter.match_at(j - 1, MatchSource::Info) == match_t::MATCH
            && (ligature
                || accept(iter.buffer, j - 1)
                || f.map(bases, iter.buffer.info[j - 1].glyph_id) != MISS)
        {
            last_base = j as i32 - 1;
            break;
        }
        j -= 1;
    }
    ctx.last_base_until = ctx.buffer.idx as u32;
    ctx.last_base = last_base;

    let concat_from = |ctx: &mut hb_ot_apply_context_t, from: usize| {
        ctx.buffer
            .unsafe_to_concat_from_outbuffer(Some(from), Some(ctx.buffer.idx + 1));
        None
    };
    if last_base == -1 {
        return concat_from(ctx, 0);
    }
    let idx = last_base as u32 as usize;
    let base = f.map(bases, ctx.buffer.info[idx].glyph_id);
    if base == MISS {
        return concat_from(ctx, idx);
    }
    let (class, mark_anchor, classes) = mark_record(f, at, ctx.buffer.cur(0).glyph_id);
    let mut row = f.d(at + 8);
    if ligature {
        row = f.d(row + base as usize * 2);
        if row == 0 {
            return None;
        }
        let comp_count = f.w(row);
        if comp_count == 0 {
            return concat_from(ctx, idx);
        }
        // We must now check whether the ligature ID of the current mark glyph
        // is identical to the ligature ID of the found ligature.  If yes, we
        // can directly use the component index.  If not, we attach the mark
        // glyph to the last component of the ligature.
        let lig_id = ctx.buffer.info[idx].lig_id();
        let mark_id = ctx.buffer.cur(0).lig_id();
        let mark_comp = u16::from(ctx.buffer.cur(0).lig_comp());
        let comp = if lig_id != 0 && lig_id == mark_id && mark_comp > 0 {
            mark_comp.min(comp_count)
        } else {
            comp_count
        };
        row += 1 + (comp as usize - 1) * classes;
    } else {
        row += base as usize * classes;
    }
    if class >= classes {
        return None;
    }
    attach_mark(ctx, f.w(row + class), mark_anchor, idx)
}

fn accept(buffer: &hb_buffer_t, idx: usize) -> bool {
    /* We only want to attach to the first of a MultipleSubst sequence.
     * https://github.com/harfbuzz/harfbuzz/issues/740
     * Reject others...
     * ...but stop if we find a mark in the MultipleSubst sequence:
     * https://github.com/harfbuzz/harfbuzz/issues/1020 */
    let info = &buffer.info;
    !info[idx].multiplied()
        || 0 == info[idx].lig_comp()
        || (idx == 0
            || info[idx - 1].is_mark()
            || !info[idx - 1].multiplied()
            || info[idx].lig_id() != info[idx - 1].lig_id()
            || info[idx].lig_comp() != info[idx - 1].lig_comp() + 1)
}

fn mark_mark(ctx: &mut hb_ot_apply_context_t, at: usize) -> Option<()> {
    let f = ctx.face;
    let lookup_props = ctx.lookup_props;
    // Now we search backwards for a suitable mark glyph until a non-mark glyph
    let mut iter = skipping_iterator_t::new(ctx, false);
    iter.reset_fast(iter.buffer.idx);
    iter.set_lookup_props(lookup_props & !u32::from(lookup_flags::IGNORE_FLAGS));
    let mut unsafe_from = 0;
    let found = iter.prev(Some(&mut unsafe_from));
    let i = iter.index();
    let concat_from = |ctx: &mut hb_ot_apply_context_t, from: usize| {
        ctx.buffer
            .unsafe_to_concat_from_outbuffer(Some(from), Some(ctx.buffer.idx + 1));
        None
    };
    if !found {
        return concat_from(ctx, unsafe_from);
    }
    if !ctx.buffer.info[i].is_mark() {
        return concat_from(ctx, i);
    }
    let id1 = ctx.buffer.cur(0).lig_id();
    let id2 = ctx.buffer.info[i].lig_id();
    let comp1 = ctx.buffer.cur(0).lig_comp();
    let comp2 = ctx.buffer.info[i].lig_comp();
    let matches = if id1 == id2 {
        // Marks belonging to the same base
        // or marks belonging to the same ligature component.
        id1 == 0 || comp1 == comp2
    } else {
        // If ligature ids don't match, it may be the case that one of the marks
        // itself is a ligature.  In which case match.
        (id1 > 0 && comp1 == 0) || (id2 > 0 && comp2 == 0)
    };
    if !matches {
        return concat_from(ctx, i);
    }
    let base = f.map(f.d(at + 3), ctx.buffer.info[i].glyph_id);
    if base == MISS {
        return None;
    }
    let (class, mark_anchor, classes) = mark_record(f, at, ctx.buffer.cur(0).glyph_id);
    if class >= classes {
        return None;
    }
    attach_mark(
        ctx,
        f.w(f.d(at + 8) + base as usize * classes + class),
        mark_anchor,
        i,
    )
}
