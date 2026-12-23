//! Variable fonts made from static ones: every table that varies, filled from a seed. They reach
//! what few real fonts have, such as regions of odd shapes, `avar` 2 and required features that
//! change.

use super::support::{with_tables, Rng};
use read_fonts::tables::glyf::Glyph;
use read_fonts::types::GlyphId;
use read_fonts::{FontRef, TableProvider};

/// A table being written, big-endian.
#[derive(Default, Clone)]
struct Bytes(Vec<u8>);

impl Bytes {
    fn words(words: impl IntoIterator<Item = i32>) -> Self {
        let mut bytes = Self::default();
        bytes.all(words);
        bytes
    }
    fn word(&mut self, v: i32) {
        self.0.extend((v as u16).to_be_bytes());
    }
    fn long(&mut self, v: usize) {
        self.0.extend((v as u32).to_be_bytes());
    }
    fn all(&mut self, words: impl IntoIterator<Item = i32>) {
        words.into_iter().for_each(|v| self.word(v));
    }
    /// Appends a table and returns where it starts.
    fn table(&mut self, table: &Bytes) -> usize {
        let at = self.0.len();
        self.0.extend(&table.0);
        at
    }
    /// Appends a table that a word at `from` points to, counted from `base`.
    fn hang(&mut self, from: usize, base: usize, table: &Bytes) {
        let at = self.table(table) - base;
        let at = u16::try_from(at).unwrap();
        self.0[from..from + 2].copy_from_slice(&at.to_be_bytes());
    }
    fn hang_far(&mut self, from: usize, table: &Bytes) {
        let at = self.table(table) as u32;
        self.0[from..from + 4].copy_from_slice(&at.to_be_bytes());
    }
    /// The same for a pointer of three bytes.
    fn hang_near(&mut self, from: usize, table: &Bytes) {
        let at = self.table(table) as u32;
        self.0[from..from + 3].copy_from_slice(&at.to_be_bytes()[1..]);
    }
}

const ONE: i32 = 0x4000;

fn place(rng: &mut Rng) -> i32 {
    match rng.below(4) {
        0 => 0,
        1 => *rng.pick(&[-ONE, ONE]),
        _ => rng.below(2 * ONE as usize + 1) as i32 - ONE,
    }
}

/// Mostly tents on one side of zero, and some that the specification says to ignore.
fn tent(rng: &mut Rng) -> [i32; 3] {
    let mut tent = [0; 3].map(|_| place(rng));
    if rng.chance(85) {
        tent.sort();
        if tent[0] < 0 && tent[2] > 0 {
            tent = [0, tent[1].abs().min(tent[2]), tent[2]];
        }
    }
    tent
}

const OUTER: usize = 2;
const INNER: usize = 40;

/// An item variation store of `OUTER` by `INNER` rows.
fn store(rng: &mut Rng, axes: usize, most: i32) -> Bytes {
    let regions = 1 + rng.below(6);
    let mut list = Bytes::words([axes as i32, regions as i32]);
    for _ in 0..regions * axes {
        list.all(tent(rng));
    }
    let mut all = Bytes::words([1, 0, 0, OUTER as i32]);
    all.0.resize(8 + OUTER * 4, 0);
    all.hang_far(2, &list);
    for outer in 0..OUTER {
        let columns = 1 + rng.below(regions);
        let words = rng.below(columns + 1);
        let mut data = Bytes::words([INNER as i32, words as i32, columns as i32]);
        data.all((0..columns).map(|_| rng.below(regions) as i32));
        for _ in 0..INNER {
            for column in 0..columns {
                let difference = rng.below(2 * most as usize + 1) as i32 - most;
                match (column < words, rng.chance(20)) {
                    (true, is_zero) => data.word(if is_zero { 0 } else { difference }),
                    (false, _) => data.0.push(difference as u8),
                }
            }
        }
        all.hang_far(8 + outer * 4, &data);
    }
    all
}

/// Delta sets for some items, some of them none and some past the end of the store.
fn map(rng: &mut Rng, items: usize) -> Bytes {
    let count = 1 + rng.below(items);
    // Four bytes an entry, half of them the inner index.
    let mut map = Bytes::words([0x003F, count as i32]);
    for _ in 0..count {
        map.all(if rng.chance(8) {
            [0xFFFF; 2]
        } else {
            [rng.below(OUTER + 1) as i32, rng.below(INNER + 2) as i32]
        });
    }
    map
}

fn fvar(rng: &mut Rng, axes: usize) -> Bytes {
    let mut table = Bytes::words([1, 0, 16, 2, axes as i32, 20, 0, 4 + 4 * axes as i32]);
    for axis in 0..axes {
        table.0.extend([*b"wght", *b"wdth", *b"slnt"][axis]);
        let mut range = [0; 3].map(|_| (rng.below(2000 << 16) as i32) - (500 << 16));
        range.sort();
        if rng.chance(30) {
            range[1] = *rng.pick(&[range[0], range[2]]);
        }
        range.iter().for_each(|v| table.long(*v as usize));
        table.all([0, 256]);
    }
    table
}

fn avar(rng: &mut Rng, axes: usize) -> Bytes {
    let version = 1 + rng.below(2) as i32;
    let mut table = Bytes::words([version, 0, 0, axes as i32]);
    for _ in 0..axes {
        let mut from: Vec<i32> = (0..rng.below(4)).map(|_| place(rng)).collect();
        if rng.chance(80) {
            from.extend([-ONE, 0, ONE]);
        }
        from.sort();
        let mut to: Vec<i32> = from.iter().map(|_| place(rng)).collect();
        to.sort();
        table.word(from.len() as i32);
        table.all(from.into_iter().zip(to).flat_map(|(a, b)| [a, b]));
    }
    if version == 2 {
        let at = table.0.len();
        table.0.resize(at + 8, 0);
        if rng.chance(50) {
            let map = map(rng, axes);
            table.hang_far(at, &map);
        }
        let store = store(rng, axes, 6000);
        table.hang_far(at + 4, &store);
    }
    table
}

/// `HVAR`, or `VVAR` with one map more.
fn metrics(rng: &mut Rng, axes: usize, glyphs: usize, maps: usize) -> Bytes {
    let mut table = Bytes::words([1, 0]);
    table.0.resize(8 + maps * 4, 0);
    let store = store(rng, axes, 120);
    table.hang_far(4, &store);
    for i in 0..maps {
        if rng.chance(70) {
            let map = map(rng, glyphs);
            table.hang_far(8 + i * 4, &map);
        }
    }
    table
}

fn mvar(rng: &mut Rng, axes: usize) -> Bytes {
    let names: Vec<_> = [b"cpht", b"hasc", b"hdsc", b"hlgp", b"xhgt"]
        .into_iter()
        .filter(|_| rng.chance(80))
        .collect();
    let size = 12 + names.len() * 8;
    let mut table = Bytes::words([1, 0, 0, 8, names.len() as i32, size as i32]);
    for name in names {
        table.0.extend(name);
        table.all([rng.below(OUTER) as i32, rng.below(INNER) as i32]);
    }
    let store = store(rng, axes, 120);
    table.table(&store);
    table
}

/// Deltas for the four points after those of each outline, and for some of the points before.
fn gvar(rng: &mut Rng, font: &FontRef, axes: usize) -> Option<Bytes> {
    let (loca, glyf) = (font.loca(None).ok()?, font.glyf().ok()?);
    let glyphs = font.maxp().ok()?.num_glyphs() as usize;
    let mut offsets = vec![0];
    let mut body = Bytes::default();
    for glyph in 0..glyphs {
        let points = match loca.get_glyf(GlyphId::new(glyph as u32), &glyf).ok()? {
            None => 0,
            Some(Glyph::Simple(outline)) => outline.num_points(),
            Some(Glyph::Composite(outline)) => outline.components().count(),
        };
        if rng.chance(80) {
            let tuples = 1 + rng.below(3);
            let mut heads = Bytes::default();
            let mut data = Bytes::default();
            for _ in 0..tuples {
                let tents: Vec<_> = (0..axes).map(|_| tent(rng)).collect();
                let is_within = rng.chance(50);
                // Two bytes of count and run, then the first point and the steps to the others.
                let first = points.saturating_sub(rng.below(3));
                let count = points + 4 - first;
                let start = data.0.len();
                data.0.extend([count as u8, 0x80]);
                data.word(first as i32);
                data.0.push(count as u8 - 2);
                data.0.extend(vec![1; count - 1]);
                for _ in 0..2 {
                    data.0.push(0x40 | (count as u8 - 1));
                    data.all((0..count).map(|_| rng.below(301) as i32 - 150));
                }
                heads.word((data.0.len() - start) as i32);
                heads.word(0x8000 | 0x2000 | (is_within as i32) << 14);
                heads.all(tents.iter().map(|t| t[1]));
                if is_within {
                    heads.all(tents.iter().map(|t| t[0]));
                    heads.all(tents.iter().map(|t| t[2]));
                }
            }
            body.all([tuples as i32, 4 + heads.0.len() as i32]);
            body.table(&heads);
            body.table(&data);
        }
        offsets.push(body.0.len());
    }
    let mut table = Bytes::words([1, 0, axes as i32, 0, 0, 0, glyphs as i32, 1]);
    let start = 20 + offsets.len() * 4;
    table.0[8..12].copy_from_slice(&(start as u32).to_be_bytes());
    table.long(start);
    offsets.iter().for_each(|at| table.long(*at));
    table.table(&body);
    Some(table)
}

/// Features that stand in for others under conditions, and required ones, in a table of version
/// 1.0.
fn change_features(rng: &mut Rng, old: &[u8], axes: usize) -> Bytes {
    let word = |at: usize| u16::from_be_bytes([old[at], old[at + 1]]) as usize;
    let mut table = Bytes::words([1, 1]);
    table.all([4, 6, 8].map(|at| word(at) as i32 + 4));
    table.long(0);
    table.0.extend(&old[10..]);
    let features = word(word(6));
    let is_required = rng.chance(50);
    let scripts = word(4);
    for script in 0..word(scripts) {
        let script = scripts + word(scripts + 6 + script * 6);
        let languages = (0..word(script + 2)).map(|i| word(script + 8 + i * 6));
        for language in languages.chain([word(script)]).filter(|at| *at != 0) {
            if is_required && rng.chance(70) {
                let feature = rng.below(features) as u16;
                let at = script + language + 2 + 4;
                table.0[at..at + 2].copy_from_slice(&feature.to_be_bytes());
            }
        }
    }
    let lookups = word(word(8)) as i32;
    let cases = rng.below(4);
    let mut variations = Bytes::words([1, 0, 0, cases as i32]);
    variations.0.resize(8 + cases * 8, 0);
    for case in 0..cases {
        if rng.chance(90) {
            let count = rng.below(3);
            let mut set = Bytes::words([count as i32]);
            set.0.resize(2 + count * 4, 0);
            for i in 0..count {
                set.hang_far(2 + i * 4, &condition(rng, axes, 0));
            }
            variations.hang_far(8 + case * 8, &set);
        }
        let changed: Vec<_> = (0..features).filter(|_| rng.chance(40)).collect();
        let mut substitution = Bytes::words([1, 0, changed.len() as i32]);
        for feature in &changed {
            substitution.word(*feature as i32);
            substitution.long(0);
        }
        for i in 0..changed.len() {
            let count = rng.below(3) as i32;
            let mut feature = Bytes::words([0, count]);
            feature.all((0..count).map(|_| rng.below(lookups as usize) as i32));
            substitution.hang_far(6 + i * 6 + 2, &feature);
        }
        variations.hang_far(12 + case * 8, &substitution);
    }
    let changed: Vec<_> = (0..features).filter(|_| rng.chance(25)).take(2).collect();
    if rng.chance(50) && !changed.is_empty() {
        // Newer tables list lookups with conditions of their own after the records.
        let mut newer = Bytes(variations.0[..8 + cases * 8].to_vec());
        newer.0[3] = 1;
        newer.long(changed.len());
        let first = newer.0.len();
        newer.0.resize(first + changed.len() * 6, 0);
        let moved = newer.0.len() - (8 + cases * 8);
        for at in (8..8 + cases * 8).step_by(4) {
            let offset = u32::from_be_bytes(newer.0[at..at + 4].try_into().unwrap());
            if offset != 0 {
                newer.0[at..at + 4].copy_from_slice(&(offset + moved as u32).to_be_bytes());
            }
        }
        newer.0.extend(&variations.0[8 + cases * 8..]);
        for (i, feature) in changed.into_iter().enumerate() {
            let at = first + i * 6;
            newer.0[at..at + 2].copy_from_slice(&(feature as u16).to_be_bytes());
            let count = rng.below(3);
            let mut gains = Bytes::words([1, 0, rng.below(2) as i32]);
            gains.long(count);
            gains.0.resize(10 + count * 8, 0);
            for i in 0..count {
                if rng.chance(85) {
                    gains.hang_far(10 + i * 8, &condition(rng, axes, 0));
                }
                let count = rng.below(3) as i32;
                let mut list = Bytes::words([count]);
                list.all((0..count).map(|_| rng.below(lookups as usize) as i32));
                gains.hang_far(14 + i * 8, &list);
            }
            newer.hang_far(at + 2, &gains);
        }
        variations = newer;
    }
    table.hang_far(10, &variations);
    table
}

/// A range of an axis, a number that varies, others joined or turned round, or an unknown kind.
fn condition(rng: &mut Rng, axes: usize, depth: usize) -> Bytes {
    let kinds = if depth < 3 { 100 } else { 60 };
    match rng.below(kinds) {
        0..35 => {
            let mut ends = [place(rng), place(rng)];
            ends.sort();
            Bytes::words([1, rng.below(axes) as i32, ends[0], ends[1]])
        }
        35..57 => {
            let number = *rng.pick(&[0, 1, -1, 100, -100, 32767, -32768]);
            let at = match rng.chance(80) {
                true => [rng.below(OUTER) as i32, rng.below(INNER) as i32],
                false => [-1; 2],
            };
            Bytes::words([2, number, at[0], at[1]])
        }
        57..60 => Bytes::words([9, 0, 0, 0]),
        kind @ 60..88 => {
            let count = rng.below(4);
            let mut all = Bytes::words([if kind < 74 { 3 } else { 4 }]);
            all.0.push(count as u8);
            all.0.resize(3 + count * 3, 0);
            for i in 0..count {
                if rng.chance(95) {
                    all.hang_near(3 + i * 3, &condition(rng, axes, depth + 1));
                }
            }
            all
        }
        _ => {
            let mut not = Bytes::words([5]);
            not.0.resize(5, 0);
            not.hang_near(2, &condition(rng, axes, depth + 1));
            not
        }
    }
}

fn varying(rng: &mut Rng) -> Bytes {
    Bytes::words([rng.below(OUTER) as i32, rng.below(INNER) as i32, 0x8000])
}

fn small(rng: &mut Rng) -> i32 {
    if rng.chance(30) {
        0
    } else {
        rng.below(401) as i32 - 200
    }
}

/// A point that varies one way, both ways or not at all.
fn anchor(rng: &mut Rng) -> Bytes {
    let mut anchor = Bytes::words([3, small(rng), small(rng), 0, 0]);
    for side in [6, 8] {
        if rng.chance(70) {
            anchor.hang(side, 0, &varying(rng));
        }
    }
    anchor
}

/// All eight fields of values, at the places their devices are to hang from.
fn values(rng: &mut Rng, table: &mut Bytes, count: usize) {
    let start = table.0.len();
    for _ in 0..count {
        table.all([0; 4].map(|_| small(rng)));
        table.all([0; 4]);
    }
    for value in 0..count {
        for side in 4..8 {
            if rng.chance(50) {
                table.hang(start + value * 16 + side * 2, 0, &varying(rng));
            }
        }
    }
}

/// Single, pair, cursive and mark positioning whose every number can vary, with the classes and
/// carets that go with it. Marks are the glyphs from `first_mark` on.
fn positioning(rng: &mut Rng, axes: usize, marks: &[u16], glyphs: usize) -> [Bytes; 2] {
    let cover = |glyphs: &[u16]| {
        let head = [1, glyphs.len() as i32];
        Bytes::words(head.into_iter().chain(glyphs.iter().map(|g| *g as i32)))
    };
    let bases: Vec<u16> = (1..glyphs as u16).filter(|g| !marks.contains(g)).collect();
    let some: Vec<u16> = bases.iter().copied().filter(|_| rng.chance(40)).collect();
    let few: Vec<u16> = bases
        .iter()
        .copied()
        .step_by(1 + bases.len() / 60)
        .collect();

    let mut single = Bytes::words([1, 0, 0xFF]);
    values(rng, &mut single, 1);
    single.hang(2, 0, &cover(&some));

    let mut pair = Bytes::words([2, 0, 0xFF, 0xFF, 0, 0, 2, 2]);
    values(rng, &mut pair, 8);
    let classes = |rng: &mut Rng| {
        let mut classes = Bytes::words([1, 0, glyphs as i32]);
        classes.all((0..glyphs).map(|_| rng.below(2) as i32));
        classes
    };
    let [first, second] = [classes(rng), classes(rng)];
    pair.hang(2, 0, &cover(&bases));
    pair.hang(8, 0, &first);
    pair.hang(10, 0, &second);

    let mut cursive = Bytes::words([1, 0, few.len() as i32]);
    cursive.all(vec![0; few.len() * 2]);
    for i in 0..few.len() * 2 {
        if rng.chance(80) {
            let anchor = anchor(rng);
            cursive.hang(6 + i * 2, 0, &anchor);
        }
    }
    cursive.hang(2, 0, &cover(&few));

    let mut array = Bytes::words([marks.len() as i32]);
    array.all(marks.iter().flat_map(|_| [0, 0]));
    for i in 0..marks.len() {
        let anchor = anchor(rng);
        array.hang(4 + i * 4, 0, &anchor);
    }
    let mut base = Bytes::words([few.len() as i32]);
    base.all(few.iter().map(|_| 0));
    for i in 0..few.len() {
        let anchor = anchor(rng);
        base.hang(2 + i * 2, 0, &anchor);
    }
    let mut attach = Bytes::words([1, 0, 0, 1, 0, 0]);
    attach.hang(2, 0, &cover(marks));
    attach.hang(4, 0, &cover(&few));
    attach.hang(8, 0, &array);
    attach.hang(10, 0, &base);

    let language = Bytes::words([4, 0, 0, 0xFFFF, 4, 0, 1, 2, 3]);
    let mut scripts = Bytes::words([1]);
    scripts.0.extend(b"DFLT");
    scripts.word(8);
    scripts.table(&language);
    let mut features = Bytes::words([4]);
    for (i, name) in [b"curs", b"dist", b"kern", b"mark"].into_iter().enumerate() {
        features.0.extend(name);
        features.word(26 + i as i32 * 6);
    }
    for lookup in [2, 0, 1, 3] {
        features.all([0, 1, lookup]);
    }
    let mut lookups = Bytes::words([4, 0, 0, 0, 0]);
    for (i, (kind, table)) in [(1, single), (2, pair), (3, cursive), (4, attach)]
        .into_iter()
        .enumerate()
    {
        let flag = if kind == 2 { 8 } else { 0 };
        let lookup = Bytes::words([kind, flag, 1, 8]).joined(table);
        lookups.hang(2 + i * 2, 0, &lookup);
    }
    let mut gpos = Bytes::words([1, 0, 0, 0, 0]);
    gpos.hang(4, 0, &scripts);
    gpos.hang(6, 0, &features);
    gpos.hang(8, 0, &lookups);

    let mut classes = Bytes::words([1, 0, glyphs as i32]);
    classes.all((0..glyphs as u16).map(|g| if marks.contains(&g) { 3 } else { 1 }));
    let mut carets = Bytes::words([0, few.len() as i32]);
    carets.all(few.iter().map(|_| 0));
    for i in 0..few.len() {
        let mut ligature = Bytes::words([2, 0, 0]);
        for caret in 0..2 {
            let device = varying(rng);
            let value = Bytes::words([3, small(rng), 6]).joined(device);
            ligature.hang(2 + caret * 2, 0, &value);
        }
        carets.hang(4 + i * 2, 0, &ligature);
    }
    carets.hang(0, 0, &cover(&few));
    let mut gdef = Bytes::words([1, 3, 0, 0, 0, 0, 0, 0, 0]);
    gdef.hang(4, 0, &classes);
    gdef.hang(8, 0, &carets);
    let store = store(rng, axes, 120);
    gdef.hang_far(14, &store);
    [gpos, gdef]
}

impl Bytes {
    fn joined(mut self, other: Bytes) -> Self {
        self.0.extend(other.0);
        self
    }
}

/// The font as one that varies in everything, by a seed.
pub fn varied(font: &FontRef, seed: u64) -> Vec<u8> {
    let rng = &mut Rng(seed);
    let glyphs = font.maxp().unwrap().num_glyphs() as usize;
    let axes = 1 + rng.below(3);
    let mut tables: Vec<([u8; 4], Vec<u8>)> = vec![(*b"fvar", fvar(rng, axes).0)];
    if rng.chance(70) {
        tables.push((*b"avar", avar(rng, axes).0));
    }
    let table = |name: &[u8; 4]| {
        let data = font.table_data(read_fonts::types::Tag::new(name));
        data.map(|data| data.as_bytes().to_vec())
    };
    if rng.chance(50) {
        let charmap = font.cmap().unwrap();
        let mut marks: Vec<u16> = (0x300..0x330u32)
            .filter_map(|c| Some(charmap.map_codepoint(c)?.to_u32() as u16))
            .collect();
        marks.sort();
        marks.dedup();
        let [gpos, gdef] = positioning(rng, axes, &marks, glyphs);
        tables.extend([(*b"GPOS", gpos.0), (*b"GDEF", gdef.0)]);
    }
    for name in [b"GSUB", b"GPOS"] {
        let made = tables.iter().position(|t| t.0 == *name);
        let old = made.map(|i| tables[i].1.clone()).or_else(|| table(name));
        if let Some(old) = old.filter(|old| old[..4] == [0, 1, 0, 0]) {
            tables.retain(|t| t.0 != *name);
            tables.push((*name, change_features(rng, &old, axes).0));
        }
    }
    if rng.chance(60) {
        tables.push((*b"HVAR", metrics(rng, axes, glyphs, 3).0));
    }
    if rng.chance(70) {
        if let Some(gvar) = gvar(rng, font, axes) {
            tables.push((*b"gvar", gvar.0));
        }
    }
    if rng.chance(60) {
        tables.push((*b"MVAR", mvar(rng, axes).0));
    }
    if rng.chance(70) {
        let long = glyphs / 2;
        let mut vhea = Bytes::words([1, 0, 500, -500]);
        vhea.0.resize(34, 0);
        vhea.word(long as i32);
        let mut vmtx = Bytes::default();
        vmtx.all((0..long).flat_map(|_| [800 + rng.below(400) as i32, small(rng)]));
        vmtx.all((long..glyphs).map(|_| small(rng)));
        tables.extend([(*b"vhea", vhea.0), (*b"vmtx", vmtx.0)]);
    }
    if rng.chance(60) {
        tables.push((*b"VVAR", metrics(rng, axes, glyphs, 4).0));
    }
    if rng.chance(30) {
        let mut vorg = Bytes::words([1, 0, 880, glyphs as i32 / 3]);
        vorg.all((0..glyphs as i32 / 3).flat_map(|g| [g * 2, 700 + rng.below(300) as i32]));
        tables.push((*b"VORG", vorg.0));
    }
    let tables: Vec<_> = tables
        .iter()
        .map(|(name, data)| (*name, &data[..]))
        .collect();
    with_tables(font, &tables)
}
