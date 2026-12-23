//! How far a picture reaches that is put together from shapes: each is moved and turned by all it
//! is nested in, and cut by what is around it. The arithmetic is in single precision, in the order
//! that HarfBuzz has it, so that the same boxes come out.

use super::wire::*;
use alloc::vec::Vec;
use core::f32::consts::PI;

/// Left, bottom, right and top.
pub type Sides = [f32; 4];

/// One step of a picture. `V` is a number and `S` a shape.
#[derive(Clone, Copy)]
pub enum Step<V, S> {
    /// Moves, scales, turns or leans what comes until `Back`.
    Shift([V; 2]),
    Scale([V; 2]),
    ScaleAround([V; 4]),
    Turn([V; 1]),
    TurnAround([V; 3]),
    Lean([V; 2]),
    LeanAround([V; 4]),
    Matrix([V; 6]),
    Back,
    /// Until `Close`, only what is inside a shape is seen.
    Open(S),
    Close,
    /// Paints all that is seen.
    Fill,
    /// Paints apart from the rest until `Join`, which puts the two together in one of the ways
    /// `JOIN_OVER` and so on.
    Group,
    Join(u32),
}

#[derive(Clone, Copy)]
enum Area {
    Nothing,
    Within(Sides),
    Everything,
}

impl Area {
    fn new(sides: Sides) -> Self {
        let [left, bottom, right, top] = sides;
        if left < right && bottom < top {
            Self::Within(sides)
        } else {
            Self::Nothing
        }
    }

    fn and(self, other: Self) -> Self {
        match (self, other) {
            (Self::Nothing, _) | (_, Self::Nothing) => Self::Nothing,
            (Self::Everything, area) | (area, Self::Everything) => area,
            (Self::Within(a), Self::Within(b)) => Self::new([
                a[0].max(b[0]),
                a[1].max(b[1]),
                a[2].min(b[2]),
                a[3].min(b[3]),
            ]),
        }
    }

    fn or(self, other: Self) -> Self {
        match (self, other) {
            (Self::Everything, _) | (_, Self::Everything) => Self::Everything,
            (Self::Nothing, area) | (area, Self::Nothing) => area,
            (Self::Within(a), Self::Within(b)) => Self::Within([
                a[0].min(b[0]),
                a[1].min(b[1]),
                a[2].max(b[2]),
                a[3].max(b[3]),
            ]),
        }
    }
}

/// `x` goes to `x * m[0] + y * m[2] + m[4]`, and `y` to `x * m[1] + y * m[3] + m[5]`.
type Matrix = [f32; 6];

/// What `inner` does, then `outer`.
fn after(outer: Matrix, inner: Matrix) -> Matrix {
    let [a, b, c, d, e, f] = outer;
    let [xx, yx, xy, yy, x, y] = inner;
    [
        a * xx + c * yx,
        b * xx + d * yx,
        a * xy + c * yy,
        b * xy + d * yy,
        a * x + c * y + e,
        b * x + d * y + f,
    ]
}

fn moved([a, b, c, d, e, f]: Matrix, sides: Sides) -> Sides {
    let [left, bottom, right, top] = sides;
    let corners = [(left, bottom), (left, top), (right, bottom), (right, top)];
    let corners = corners.map(|(x, y)| (e + a * x + c * y, f + b * x + d * y));
    let nothing = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    corners.iter().fold(nothing, |all, (x, y)| {
        [
            all[0].min(*x),
            all[1].min(*y),
            all[2].max(*x),
            all[3].max(*y),
        ]
    })
}

/// Sine and cosine of up to a few turns, to far more than single precision.
fn sin_cos(angle: f32) -> (f64, f64) {
    use core::f64::consts::FRAC_PI_2;
    let angle = angle as f64;
    let quarters = angle / FRAC_PI_2;
    let quarter = (quarters + if quarters < 0.0 { -0.5 } else { 0.5 }) as i64;
    let x = angle - quarter as f64 * FRAC_PI_2;
    // Both series, term by term.
    let (mut sin, mut cos, mut term) = (0.0, 0.0, 1.0);
    for i in 1..18 {
        let sign = if (i - 1) & 2 == 0 { 1.0 } else { -1.0 };
        match i & 1 {
            1 => cos += sign * term,
            _ => sin += sign * term,
        }
        term *= x / i as f64;
    }
    match quarter & 3 {
        0 => (sin, cos),
        1 => (cos, -sin),
        2 => (-sin, -cos),
        _ => (-cos, sin),
    }
}

fn tan(angle: f32) -> f32 {
    let (sin, cos) = sin_cos(angle * PI);
    (sin / cos) as f32
}

fn turn(angle: f32) -> [f32; 2] {
    let (sin, cos) = sin_cos(angle * PI);
    [sin as f32, cos as f32]
}

impl<V: Copy, S: Copy> Step<V, S> {
    /// The same with other numbers and shapes.
    pub fn with<W, T>(
        self,
        mut number: impl FnMut(V) -> W,
        mut shape: impl FnMut(S) -> T,
    ) -> Step<W, T> {
        let number = &mut number;
        match self {
            Self::Shift(v) => Step::Shift(v.map(number)),
            Self::Scale(v) => Step::Scale(v.map(number)),
            Self::ScaleAround(v) => Step::ScaleAround(v.map(number)),
            Self::Turn(v) => Step::Turn(v.map(number)),
            Self::TurnAround(v) => Step::TurnAround(v.map(number)),
            Self::Lean(v) => Step::Lean(v.map(number)),
            Self::LeanAround(v) => Step::LeanAround(v.map(number)),
            Self::Matrix(v) => Step::Matrix(v.map(number)),
            Self::Back => Step::Back,
            Self::Open(s) => Step::Open(shape(s)),
            Self::Close => Step::Close,
            Self::Fill => Step::Fill,
            Self::Group => Step::Group,
            Self::Join(way) => Step::Join(way),
        }
    }
}

impl Step<f32, Option<Sides>> {
    /// Factors and angles are in 16384ths, angles of half a turn, and those of matrices are in
    /// 65536ths.
    fn matrix(self) -> Option<Matrix> {
        let part = |v: f32| v / 16384.0;
        let around = |to: f32, by: f32| if to == 0.0 { 0.0 } else { by * to };
        Some(match self {
            Self::Shift([x, y]) => [1.0, 0.0, 0.0, 1.0, x, y],
            Self::Scale([x, y]) => [part(x), 0.0, 0.0, part(y), 0.0, 0.0],
            Self::ScaleAround([x, y, at_x, at_y]) => {
                let [x, y] = [x, y].map(part);
                let to = [around(at_x, 1.0 - x), around(at_y, 1.0 - y)];
                [x, 0.0, 0.0, y, to[0], to[1]]
            }
            Self::Turn([angle]) => {
                let [sin, cos] = turn(part(angle));
                [cos, sin, -sin, cos, 0.0, 0.0]
            }
            Self::TurnAround([angle, x, y]) => {
                let [sin, cos] = turn(part(angle));
                let to = [(1.0 - cos) * x + sin * y, -sin * x + (1.0 - cos) * y];
                [cos, sin, -sin, cos, to[0], to[1]]
            }
            Self::Lean([x, y]) => [1.0, tan(part(y)), tan(-part(x)), 1.0, 0.0, 0.0],
            Self::LeanAround([x, y, at_x, at_y]) => {
                let (x, y) = (tan(-part(x)), tan(part(y)));
                [1.0, y, x, 1.0, around(at_y, -x), around(at_x, -y)]
            }
            Self::Matrix(m) => m.map(|v| v / 65536.0),
            _ => return None,
        })
    }
}

/// How far a picture reaches, or nothing for one that covers nothing or has no end.
pub fn reach(steps: impl Iterator<Item = Step<f32, Option<Sides>>>) -> Option<Sides> {
    let mut at = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut seen = Area::Everything;
    let mut painted = Area::Nothing;
    let (mut turns, mut opened, mut groups) = (Vec::new(), Vec::new(), Vec::new());
    for step in steps {
        match step {
            Step::Back => at = turns.pop()?,
            Step::Open(shape) => {
                opened.push(seen);
                let shape = shape.map_or(Area::Nothing, |sides| Area::new(moved(at, sides)));
                seen = seen.and(shape);
            }
            Step::Close => seen = opened.pop()?,
            Step::Fill => painted = painted.or(seen),
            Step::Group => groups.push(core::mem::replace(&mut painted, Area::Nothing)),
            Step::Join(way) => {
                let (above, below) = (painted, groups.pop()?);
                painted = match way {
                    JOIN_NEITHER => Area::Nothing,
                    JOIN_ABOVE => above,
                    JOIN_BELOW => below,
                    JOIN_SHARED => below.and(above),
                    _ => below.or(above),
                };
            }
            turn => {
                turns.push(at);
                at = after(at, turn.matrix()?);
            }
        }
    }
    match painted {
        Area::Within(sides) => Some(sides),
        Area::Nothing | Area::Everything => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn angles_agree_with_the_standard_library() {
        for i in -40_000..40_000 {
            let angle = i as f32 / 16384.0 * PI;
            let (sin, cos) = sin_cos(angle);
            let expected = (angle as f64).sin_cos();
            let is_close = |a: f64, b: f64| (a - b).abs() < 1e-13;
            assert!(
                is_close(sin, expected.0) && is_close(cos, expected.1),
                "{angle}"
            );
        }
    }
}
