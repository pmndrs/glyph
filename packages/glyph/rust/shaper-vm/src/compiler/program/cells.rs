//! What numbers that vary come to at a position: sums of differences over the regions of a design,
//! and steps that combine them. Each is a cell of the program, made once however often it is asked
//! for, and at once where it does not vary.

use super::area::{Step, JOIN_ABOVE, JOIN_BELOW, JOIN_NEITHER, JOIN_SHARED};
use super::outline::{Form, Sum, Terms};
use super::{Out, Pool};
use crate::program::combine;
use crate::program::wire::*;
use std::collections::BTreeMap;
use std::f32::consts::PI;

/// Axis, start, peak and end.
type Tent = [i16; 4];

/// What the reach of a region is the product of.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Factor {
    Tent(Tent),
    /// All of it where a region before it is not reached at all, and else nothing.
    Without(usize),
}

/// Part of the design space. Without factors it is everywhere.
type Region = Vec<Factor>;

/// What a region adds to a number.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Added {
    region: usize,
    /// Whether it is added to those right before it first, and with them to the rest.
    joins: bool,
    /// The bits of a fraction.
    by: u32,
}

/// Regions and whether each joins those before.
type Columns = Vec<(usize, bool)>;

/// Rows by their columns, and whether those are summed in double precision.
type Blocks<'a> = BTreeMap<(Columns, bool), Vec<&'a [Added]>>;

#[derive(Clone, PartialEq, Eq, Hash)]
enum Cell {
    /// What regions add, in this order, and whether in double precision.
    Row(Vec<Added>, bool),
    /// A step and the cells it takes.
    Step(u32, Vec<usize>),
}

/// Left, right, bottom and top of a box, the right and the top negated, as cells.
pub type Bounds = [usize; 4];

/// Cell zero is nothing.
pub struct Cells {
    regions: Pool<Region>,
    all: Pool<Cell>,
}

impl Cells {
    pub fn new() -> Self {
        let mut all = Pool::new();
        all.add(Cell::Row(Vec::new(), false));
        Self {
            regions: Pool::new(),
            all,
        }
    }

    pub fn added(&mut self, tents: &[Tent], joins: bool, by: f32) -> Added {
        let region = tents.iter().map(|tent| Factor::Tent(*tent)).collect();
        self.added_in(region, joins, by)
    }

    fn added_in(&mut self, region: Region, joins: bool, by: f32) -> Added {
        Added {
            region: self.regions.add(region),
            joins,
            by: by.to_bits(),
        }
    }

    pub fn row(&mut self, row: Vec<Added>) -> usize {
        self.all.add(Cell::Row(row, false))
    }

    /// A number that does not vary.
    pub fn number(&mut self, number: f32) -> usize {
        if number == 0.0 {
            return 0;
        }
        let row = vec![self.added(&[], false, number)];
        self.row(row)
    }

    /// A place along an axis as a number, in the same order as places.
    pub fn along(place: i16) -> f32 {
        let whole = if place < 0 { 1 << 15 } else { i16::MAX as i32 };
        place as f32 / whole as f32
    }

    /// Where the font is along an axis, by `along`.
    pub fn coordinate(&mut self, axis: u16) -> usize {
        let axis = axis as i16;
        let above = self.added(&[[axis, 0, i16::MAX, i16::MAX]], false, 1.0);
        let below = self.added(&[[axis, i16::MIN, i16::MIN, 0]], false, -1.0);
        self.row(vec![above, below])
    }

    /// A number and what is added to it anywhere but at the default position, which is nowhere
    /// rounded.
    pub fn exact(&mut self, axes: usize, number: i16, terms: &[(Vec<Tent>, i32)]) -> usize {
        let mut row = vec![self.added(&[], false, number as f32)];
        for (tents, by) in terms {
            let mut region: Region = tents.iter().map(|tent| Factor::Tent(*tent)).collect();
            if region.is_empty() {
                region.push(self.away(axes));
            }
            // The part there is no room for in single precision is added on its own.
            let most = *by as f32;
            let rest = (*by as i64 - most as i64) as f32;
            for by in [most, rest].into_iter().filter(|by| *by != 0.0) {
                row.push(self.added_in(region.clone(), false, by));
            }
        }
        self.all.add(Cell::Row(row, true))
    }

    /// Everywhere but at the default position.
    fn away(&mut self, axes: usize) -> Factor {
        let mut at_rest = Vec::new();
        for axis in 0..axes {
            let moved = vec![Factor::Tent([axis as i16, 0, 0, 0])];
            at_rest.push(Factor::Without(self.regions.add(moved)));
        }
        Factor::Without(self.regions.add(at_rest))
    }

    /// The cell of a number that is added up as `sum` says.
    pub fn sum(&mut self, terms: &Terms, sum: &Sum) -> usize {
        match &sum.parts {
            None => self.form(terms, &sum.whole),
            Some(parts) => {
                let parts = parts.each_ref().map(|part| self.sum(terms, part));
                self.step(CELL_ADD, &parts)
            }
        }
    }

    fn form(&mut self, terms: &Terms, by: &Form) -> usize {
        let mut row = Vec::new();
        if by.base != 0.0 {
            row.push(self.added(&[], false, by.base));
        }
        let adds = |i: usize| by.by.get(i).is_some_and(|by| *by != 0.0);
        let last = by.by.iter().rposition(|by| *by != 0.0);
        let count = last.map_or(0, |last| last + 1);
        let late: Vec<usize> = (0..count)
            .filter(|i| adds(*i) && terms.all[*i].order.is_late)
            .collect();
        let can_meet = late.iter().enumerate().any(|(n, a)| {
            let mut after = late[n + 1..].iter();
            after.any(|b| terms.can_meet(*a, *b))
        });
        let mut varies = false;
        for (i, term) in terms.all.iter().enumerate().take(count) {
            // One that starts anew ends what came before it even where it adds nothing.
            let parts =
                !term.order.joins && terms.all.get(i + 1).is_some_and(|next| next.order.joins);
            if !(adds(i) || parts && varies) {
                continue;
            }
            varies = true;
            let by = by.by[i];
            if can_meet && term.order.is_late {
                self.late(&mut row, terms, &term.tents, by);
            } else {
                row.push(self.added(&term.tents, term.order.joins, by));
            }
        }
        self.row(row)
    }

    /// Adds a term that joins others only where one that is not late is reached too, even one that
    /// adds nothing: once for where it does, and once for where it does not.
    fn late(&mut self, row: &mut Vec<Added>, terms: &Terms, tents: &[Tent], by: f32) {
        let mut without = Vec::new();
        for early in terms.least_early() {
            let tents = terms.all[early].tents.iter();
            let region = tents.map(|tent| Factor::Tent(*tent)).collect();
            without.push(Factor::Without(self.regions.add(region)));
        }
        let own = || tents.iter().map(|tent| Factor::Tent(*tent));
        let apart = own().chain(without.iter().cloned()).collect();
        let without = Factor::Without(self.regions.add(without));
        row.push(self.added_in(own().chain([without]).collect(), true, by));
        row.push(self.added_in(apart, false, by));
    }

    /// What a row adds where the font has its default position.
    pub fn at_rest(&self, cell: usize) -> f32 {
        let Cell::Row(row, _) = &self.all.items[cell] else {
            return 0.0;
        };
        let everywhere = row
            .iter()
            .filter(|added| self.regions.items[added.region].is_empty());
        everywhere.fold(0.0, |sum, added| sum + f32::from_bits(added.by))
    }

    /// The number of a cell that does not vary.
    pub fn fixed(&self, cell: usize) -> Option<f32> {
        let Cell::Row(row, false) = &self.all.items[cell] else {
            return None;
        };
        let is_everywhere = |added: &Added| self.regions.items[added.region].is_empty();
        row.iter().all(is_everywhere).then(|| self.at_rest(cell))
    }

    /// The cell a step makes of others.
    pub fn step(&mut self, step: u32, of: &[usize]) -> usize {
        let known: Vec<Option<f32>> = of.iter().map(|cell| self.fixed(*cell)).collect();
        match (step, &known[..]) {
            (CELL_UNDER, [Some(a), Some(b), ..]) => return if a < b { of[2] } else { of[3] },
            (CELL_UNDER, _) if of[2] == of[3] => return of[2],
            (CELL_UNDER, _) => {}
            (_, [Some(a)]) => return self.number(combine(step, *a, 0.0)),
            (_, [Some(a), Some(b)]) => return self.number(combine(step, *a, *b)),
            (CELL_ADD, [Some(0.0), _]) | (CELL_MULTIPLY, [Some(1.0), _]) => return of[1],
            (CELL_ADD, [_, Some(0.0)]) | (CELL_MULTIPLY, [_, Some(1.0)]) => return of[0],
            (CELL_MULTIPLY, [Some(0.0), _] | [_, Some(0.0)]) => return 0,
            (CELL_LEAST, _) if of[0] == of[1] => return of[0],
            _ => {}
        }
        self.all.add(Cell::Step(step, of.to_vec()))
    }

    pub fn negated(&mut self, cell: usize) -> usize {
        // Twice is not at all.
        if let Cell::Step(CELL_MULTIPLY, of) = &self.all.items[cell] {
            let (first, second) = (of[0], of[1]);
            if self.fixed(second) == Some(-1.0) {
                return first;
            }
        }
        let back = self.number(-1.0);
        self.step(CELL_MULTIPLY, &[cell, back])
    }

    /// More than nothing where a box has width and height.
    pub fn is_there(&mut self, sides: &Bounds) -> usize {
        let one = self.number(1.0);
        let [right, top] = [1, 3].map(|side| self.negated(sides[side]));
        let is_tall = self.step(CELL_UNDER, &[sides[2], top, one, 0]);
        self.step(CELL_UNDER, &[sides[0], right, is_tall, 0])
    }

    /// Leaves one side of a box without end where the span is more than there are numbers for, so
    /// that it comes to the most there is.
    pub fn without_end(&mut self, [left, right, bottom, top]: Bounds) -> Bounds {
        let least = self.number(i32::MIN as f32);
        let mut end = |a: usize, b: usize| {
            let span = self.step(CELL_ADD, &[a, b]);
            self.step(CELL_UNDER, &[span, least, least, a])
        };
        [left, end(right, left), end(bottom, top), top]
    }

    /// The places cells are written at: rows over the same regions stand together, before steps.
    fn places(&self) -> (Vec<u32>, Blocks<'_>) {
        let mut blocks: BTreeMap<_, Vec<usize>> = BTreeMap::new();
        for (id, cell) in self.all.items.iter().enumerate().skip(1) {
            if let Cell::Row(row, is_fine) = cell {
                let columns = row.iter().map(|added| (added.region, added.joins));
                let columns: Columns = columns.collect();
                blocks.entry((columns, *is_fine)).or_default().push(id);
            }
        }
        let steps = self.all.items.iter().enumerate();
        let steps = steps.filter(|(_, cell)| matches!(cell, Cell::Step(..)));
        let order = blocks.values().flatten().copied();
        let mut places = vec![0; self.all.items.len()];
        for (place, id) in (1..).zip(order.chain(steps.map(|(id, _)| id))) {
            places[id] = place;
        }
        let row = |id: usize| match &self.all.items[id] {
            Cell::Row(row, _) => &row[..],
            Cell::Step(..) => &[],
        };
        let blocks = blocks
            .into_iter()
            .map(|(columns, ids)| (columns, ids.into_iter().map(row).collect()));
        (places, blocks.collect())
    }

    /// Writes regions, rows and steps, and returns the place of each cell.
    pub fn write(&self, axes: usize, out: &mut Out) -> Vec<u32> {
        let (places, blocks) = self.places();
        let regions = &self.regions.items;
        out.num(regions.len() as u32);
        for region in regions {
            out.num(region.len() as u32);
            for factor in region {
                match factor {
                    Factor::Tent([axis, sides @ ..]) => {
                        out.num(*axis as u16 as u32);
                        sides.iter().for_each(|side| out.signed(*side as i32));
                    }
                    Factor::Without(region) => out.num((axes + region) as u32),
                }
            }
        }
        out.num(blocks.len() as u32);
        for ((columns, is_fine), rows) in blocks {
            out.num(columns.len() as u32);
            out.num((rows.len() as u32) << 1 | if is_fine { FINE } else { 0 });
            for (i, (region, joins)) in columns.into_iter().enumerate() {
                let stands_alone = regions[region].is_empty() && !joins;
                let says = if joins { JOINS } else { 0 };
                let says = says | if stands_alone { STANDS_ALONE } else { 0 };
                out.num((region as u32) << 2 | says);
                out.fractions(rows.iter().map(|row| f32::from_bits(row[i].by)));
            }
        }
        let steps = self.all.items.iter().filter_map(|cell| match cell {
            Cell::Step(step, of) => Some((step, of)),
            Cell::Row(..) => None,
        });
        out.num(steps.clone().count() as u32);
        let here = places.len() - steps.clone().count();
        for (here, (step, of)) in (here as u32..).zip(steps) {
            // Those that take one name it twice.
            let second = of.get(1).unwrap_or(&of[0]);
            let of = [&of[0], second].into_iter().chain(of.iter().skip(2));
            out.num(*step);
            out.all(of.map(|cell| here - places[*cell]));
        }
        places
    }
}

/// `x` goes to `x * m[0] + y * m[2] + m[4]`, and `y` to `x * m[1] + y * m[3] + m[5]`.
type Matrix = [usize; 6];

#[derive(Clone, Copy)]
enum Area {
    Nothing,
    /// Where this is without width or height, it is nothing, with sides that no other lies within.
    Within(Bounds),
    Everything,
}

/// Follows a picture as `area::reach` does, but for positions that are not known yet.
pub struct Painted {
    at: Matrix,
    seen: Area,
    painted: Area,
    turns: Vec<Matrix>,
    opened: Vec<Area>,
    groups: Vec<Area>,
}

impl Painted {
    pub fn new(cells: &mut Cells) -> Self {
        let one = cells.number(1.0);
        Self {
            at: [one, 0, 0, one, 0, 0],
            seen: Area::Everything,
            painted: Area::Nothing,
            turns: Vec::new(),
            opened: Vec::new(),
            groups: Vec::new(),
        }
    }

    pub fn step(&mut self, cells: &mut Cells, step: Step<usize, Option<Bounds>>) {
        // Every step that begins something is ended by one more.
        match step {
            Step::Back => self.at = self.turns.pop().unwrap_or(self.at),
            Step::Open(shape) => {
                self.opened.push(self.seen);
                let shape = shape.map_or(Area::Nothing, |sides| cells.moved(&self.at, sides));
                self.seen = cells.and(self.seen, shape);
            }
            Step::Close => self.seen = self.opened.pop().unwrap_or(self.seen),
            Step::Fill => self.painted = cells.or(self.painted, self.seen),
            Step::Group => {
                let painted = std::mem::replace(&mut self.painted, Area::Nothing);
                self.groups.push(painted);
            }
            Step::Join(way) => {
                let (above, below) = (self.painted, self.groups.pop().unwrap_or(Area::Nothing));
                self.painted = match way {
                    JOIN_NEITHER => Area::Nothing,
                    JOIN_ABOVE => above,
                    JOIN_BELOW => below,
                    JOIN_SHARED => cells.and(below, above),
                    _ => cells.or(below, above),
                };
            }
            turn => {
                self.turns.push(self.at);
                if let Some(turn) = cells.matrix(turn) {
                    self.at = cells.after(self.at, turn);
                }
            }
        }
    }

    /// How far it reaches, or nothing for a picture that covers nothing or has no end.
    pub fn finish(self) -> Option<Bounds> {
        match self.painted {
            Area::Within(sides) => Some(sides),
            Area::Nothing | Area::Everything => None,
        }
    }
}

/// The arithmetic of `area`, step by step in the same order.
impl Cells {
    fn plus(&mut self, a: usize, b: usize) -> usize {
        self.step(CELL_ADD, &[a, b])
    }

    fn times(&mut self, a: usize, b: usize) -> usize {
        self.step(CELL_MULTIPLY, &[a, b])
    }

    fn after(&mut self, outer: Matrix, inner: Matrix) -> Matrix {
        let [a, b, c, d, e, f] = outer;
        let [xx, yx, xy, yy, x, y] = inner;
        let mut both = |(a, x), (c, y)| {
            let (a, c) = (self.times(a, x), self.times(c, y));
            self.plus(a, c)
        };
        let turned = [
            both((a, xx), (c, yx)),
            both((b, xx), (d, yx)),
            both((a, xy), (c, yy)),
            both((b, xy), (d, yy)),
        ];
        let moved = [both((a, x), (c, y)), both((b, x), (d, y))];
        let [xx, yx, xy, yy] = turned;
        let [x, y] = [self.plus(moved[0], e), self.plus(moved[1], f)];
        [xx, yx, xy, yy, x, y]
    }

    fn part(&mut self, v: usize) -> usize {
        let whole = self.number(1.0 / 16384.0);
        self.times(v, whole)
    }

    fn angle(&mut self, step: u32, v: usize) -> usize {
        let half = self.number(PI);
        let angle = self.times(v, half);
        self.step(step, &[angle])
    }

    fn matrix(&mut self, step: Step<usize, Option<Bounds>>) -> Option<Matrix> {
        let one = self.number(1.0);
        Some(match step {
            Step::Shift([x, y]) => [one, 0, 0, one, x, y],
            Step::Scale([x, y]) => [self.part(x), 0, 0, self.part(y), 0, 0],
            Step::ScaleAround([x, y, at_x, at_y]) => {
                let [x, y] = [x, y].map(|v| self.part(v));
                let mut around = |to: usize, by: usize| {
                    let by = self.negated(by);
                    let by = self.plus(one, by);
                    self.times(by, to)
                };
                let to = [around(at_x, x), around(at_y, y)];
                [x, 0, 0, y, to[0], to[1]]
            }
            Step::Turn([angle]) => self.turned([angle, 0, 0]),
            Step::TurnAround(by) => self.turned(by),
            Step::Lean([x, y]) => self.leaning([x, y, 0, 0]),
            Step::LeanAround(by) => self.leaning(by),
            Step::Matrix(m) => {
                let whole = self.number(1.0 / 65536.0);
                m.map(|v| self.times(v, whole))
            }
            _ => return None,
        })
    }

    fn turned(&mut self, [angle, x, y]: [usize; 3]) -> Matrix {
        let one = self.number(1.0);
        let angle = self.part(angle);
        let [sin, cos] = [CELL_SINE, CELL_COSINE].map(|step| self.angle(step, angle));
        let [back, rest] = [sin, cos].map(|v| self.negated(v));
        let rest = self.plus(one, rest);
        let (a, b) = (self.times(rest, x), self.times(sin, y));
        let (c, d) = (self.times(back, x), self.times(rest, y));
        [cos, sin, back, cos, self.plus(a, b), self.plus(c, d)]
    }

    fn leaning(&mut self, [x, y, at_x, at_y]: [usize; 4]) -> Matrix {
        let one = self.number(1.0);
        let [x, y] = [x, y].map(|v| self.part(v));
        let x = self.negated(x);
        let [x, y] = [x, y].map(|angle| self.angle(CELL_TANGENT, angle));
        let [back_x, back_y] = [x, y].map(|v| self.negated(v));
        let to = [self.times(back_x, at_y), self.times(back_y, at_x)];
        [one, y, x, one, to[0], to[1]]
    }

    /// What a box covers once it is moved, by its corners.
    fn moved(&mut self, m: &Matrix, [left, right, bottom, top]: Bounds) -> Area {
        let [a, b, c, d, e, f] = *m;
        let one = self.number(1.0);
        if (a, b, c, d) == (one, 0, 0, one) {
            // Sides that only move stay the first and the last.
            let [back_x, back_y] = [e, f].map(|v| self.negated(v));
            let sides = [
                self.plus(left, e),
                self.plus(right, back_x),
                self.plus(bottom, f),
                self.plus(top, back_y),
            ];
            return self.area(sides);
        }
        let across = [left, self.negated(right)];
        let up = [bottom, self.negated(top)];
        let mut ends = |[a, c, e]: [usize; 3]| {
            let mut least = [None; 2];
            for x in across {
                for y in up {
                    let (x, y) = (self.times(a, x), self.times(c, y));
                    let at = self.plus(e, x);
                    let at = self.plus(at, y);
                    for (least, at) in least.iter_mut().zip([at, self.negated(at)]) {
                        *least = Some(match *least {
                            Some(other) => self.step(CELL_LEAST, &[other, at]),
                            None => at,
                        });
                    }
                }
            }
            least.map(|least| least.unwrap_or(0))
        };
        let [left, right] = ends([a, c, e]);
        let [bottom, top] = ends([b, d, f]);
        self.area([left, right, bottom, top])
    }

    fn area(&mut self, sides: Bounds) -> Area {
        let is_there = self.is_there(&sides);
        let nowhere = self.number(f32::MAX);
        Area::Within(sides.map(|side| self.step(CELL_UNDER, &[0, is_there, side, nowhere])))
    }

    fn and(&mut self, a: Area, b: Area) -> Area {
        match (a, b) {
            (Area::Nothing, _) | (_, Area::Nothing) => Area::Nothing,
            (Area::Everything, area) | (area, Area::Everything) => area,
            (Area::Within(a), Area::Within(b)) => {
                let sides = core::array::from_fn(|side| {
                    let back = [a[side], b[side]].map(|v| self.negated(v));
                    let least = self.step(CELL_LEAST, &back);
                    self.negated(least)
                });
                self.area(sides)
            }
        }
    }

    fn or(&mut self, a: Area, b: Area) -> Area {
        match (a, b) {
            (Area::Everything, _) | (_, Area::Everything) => Area::Everything,
            (Area::Nothing, area) | (area, Area::Nothing) => area,
            (Area::Within(a), Area::Within(b)) => Area::Within(core::array::from_fn(|side| {
                self.step(CELL_LEAST, &[a[side], b[side]])
            })),
        }
    }
}
