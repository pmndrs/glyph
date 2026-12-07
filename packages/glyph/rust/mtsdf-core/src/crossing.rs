//! Cuts an outline where its strands cross inside the fill.
//!
//! The distance kernel treats every edge as a boundary between inside and outside. Around a
//! point where two strands cross, whether of one contour or of two, the winding numbers of the
//! four sectors are `m - 1`, `m`, `m + 1`, `m`, with `m` on the two flanks. When `m` is zero all
//! four half-edges bound the non-zero fill and the kernel is right as it stands. Otherwise two
//! of them separate filled from filled: the kernel still measures distance to them, and the
//! reconstruction pinches or opens beside the crossing.
//!
//! Cutting at such a crossing and swapping the continuations yields closed loops whose winding
//! numbers sum to the original's, so the non-zero fill is the same whichever crossings are cut.
//! What cutting changes is what the loops are to the fill: once every such crossing is cut, no
//! loop bounds the fill in one place and lies inside it in another.

use alloc::vec::Vec;
use core::ops::Range;

#[cfg(not(feature = "std"))]
use core_maths::CoreFloat as _;

use crate::{
    distance::solve_cubic,
    math::{F64Point, Point},
    outline::{BuildFailure, Edge, OutlineStorage},
};

const NO_PIECE: u32 = u32::MAX;
const VISITED: u32 = u32::MAX;
/// Box-pair visits spent on one edge pair before the search gives up on it. Transversal pairs
/// need a few dozen; only edges that run along each other reach the bound.
const SEARCH_BUDGET: u32 = 2_048;
/// A cubic and a cubic meet in at most nine points.
const MAX_PAIR_CROSSINGS: usize = 9;
const POLISH_STEPS: usize = 8;
/// Sine of the smallest angle between two tangents at which Newton iteration finds their root.
const MIN_CROSSING_SINE: f64 = 1.0e-4;
/// Sine of the smallest angle between two sampled directions that are told apart. The samples
/// are exact to a few units in the last place of an `f64`.
const MIN_RAY_SINE: f64 = 1.0e-9;

type Curve = [F64Point; 4];

/// Lengths that decide what counts as one point, all proportional to the em.
#[derive(Clone, Copy)]
struct Tolerance {
    /// Box size at which the subdivision search hands over to Newton iteration.
    leaf: f64,
    /// Residual below which two curve points are the same point, and the distance from an edge
    /// endpoint inside which a strand passes through the outline's own vertex.
    coincident: f64,
    /// How far from a curve the fill beside it is sampled.
    beside: f64,
    /// How far from a crossing its strands and flanks are sampled: far enough for a strand
    /// that arrives along another to have left it, near enough to meet nothing else.
    reach: f64,
}

impl Tolerance {
    fn new(units_per_em: f32) -> Self {
        let em = f64::from(units_per_em);
        Self {
            leaf: em / 1_048_576.0,
            coincident: em / 16_777_216.0,
            beside: em / 65_536.0,
            reach: em / 4_096.0,
        }
    }
}

/// Where a strand passes a crossing: inside `edge` at `parameter`, or, when `parameter` is
/// `VERTEX`, through the vertex that ends `edge`.
#[derive(Clone, Copy, PartialEq)]
struct Passage {
    edge: u32,
    parameter: f32,
}

const VERTEX: f32 = 1.0;

#[derive(Clone, Copy)]
struct Cut {
    passage: Passage,
    node: u32,
}

/// One crossing between filled flanks: the point both strands pass through and the piece that
/// arrives there along each of them.
#[derive(Clone, Copy)]
struct Node {
    point: Point,
    passages: [Passage; 2],
    arrivals: [u32; 2],
    /// Both strands belong to one contour.
    within_contour: bool,
    /// Another node already takes one of this node's passages, so it stays a crossing.
    dropped: bool,
}

#[derive(Clone, Copy)]
struct Piece {
    edge: Edge,
    arrives_at_node: bool,
}

#[derive(Clone, Copy)]
struct Crossing {
    first_parameter: f64,
    second_parameter: f64,
    point: F64Point,
}

#[derive(Clone, Copy, Default)]
struct EdgeBox {
    min_x: f32,
    min_y: f32,
    max_x: f32,
    max_y: f32,
}

/// Which crossings a rewrite cuts.
#[derive(Clone, Copy, PartialEq)]
enum Scope {
    /// Every crossing, which makes the outline the boundary of its fill.
    Outline,
    /// Crossings of a contour with itself, which leaves contours overlapping one another.
    Contour,
}

/// What a loop is to the non-zero fill.
#[derive(Clone, Copy, PartialEq)]
enum LoopSide {
    /// The fill lies on one side along the whole loop.
    Boundary,
    /// The fill lies on both sides along the whole loop.
    Enclosed,
    /// Some pieces bound the fill and some do not, or a sample could not be decided.
    Mixed,
}

#[derive(Default)]
pub(crate) struct CrossingScratch {
    boxes: Vec<EdgeBox>,
    order: Vec<u32>,
    /// Contour of every edge.
    owners: Vec<u32>,
    cuts: Vec<Cut>,
    cut_order: Vec<u32>,
    sorted_cuts: Vec<Cut>,
    keys: Vec<f64>,
    nodes: Vec<Node>,
    pieces: Vec<Piece>,
    /// The piece that follows each piece; `VISITED` once a walk has taken it.
    successors: Vec<u32>,
    walk: Vec<Edge>,
    edges: Vec<Edge>,
    contours: Vec<Range<usize>>,
    enclosed_edges: Vec<Edge>,
    enclosed_contours: Vec<Range<usize>>,
}

/// Rewrites `storage` so that no two strands cross between filled flanks.
///
/// At every such crossing the two strands swap continuations. That keeps their directions, and
/// so the winding number of every point, and leaves loops that touch where they used to cross.
/// When every crossing of the outline is cut, each loop has the fill on one side along its
/// whole length or on both. The first kind is the boundary of the fill. The second kind moves
/// to the end of the outline as winding-only contours: they still count toward the non-zero
/// fill, but bound nothing a distance can be measured to.
///
/// A crossing that cannot be resolved, such as strands that run along each other, would leave a
/// loop that bounds the fill in one place and not in another. The rewrite then cuts only where
/// a contour crosses itself, and contours keep overlapping one another as drawn. An outline
/// without a crossing between filled flanks, or one that cutting would take past `max_edges`,
/// is left untouched.
pub(crate) fn cut_interior_crossings(
    storage: &mut OutlineStorage,
    scratch: &mut CrossingScratch,
    units_per_em: f32,
    max_edges: usize,
) -> Result<(), BuildFailure> {
    let tolerance = Tolerance::new(units_per_em);
    let mut resolved = find_cuts(storage, tolerance, scratch)?;
    if scratch.cuts.is_empty() {
        return Ok(());
    }
    // Along the outline: by edge, then by parameter, which is at most one.
    let cuts = &scratch.cuts;
    scratch.cut_order.clear();
    reserve(&mut scratch.cut_order, cuts.len())?;
    scratch.cut_order.extend(0..cuts.len() as u32);
    sort_by_key(&mut scratch.cut_order, &mut scratch.keys, |cut| {
        let passage = cuts[cut as usize].passage;
        f64::from(passage.edge) + f64::from(passage.parameter)
    })?;
    scratch.sorted_cuts.clear();
    reserve(&mut scratch.sorted_cuts, cuts.len())?;
    scratch
        .sorted_cuts
        .extend(scratch.cut_order.iter().map(|&cut| cuts[cut as usize]));
    core::mem::swap(&mut scratch.cuts, &mut scratch.sorted_cuts);
    resolved &= !drop_shared_passages(scratch);

    let rewritten = (resolved && rewrite(storage, scratch, tolerance, max_edges, Scope::Outline)?)
        || rewrite(storage, scratch, tolerance, max_edges, Scope::Contour)?;
    if rewritten {
        let visible_edges = scratch.edges.len();
        scratch.edges.extend_from_slice(&scratch.enclosed_edges);
        scratch.contours.extend(
            scratch
                .enclosed_contours
                .iter()
                .map(|contour| contour.start + visible_edges..contour.end + visible_edges),
        );
        storage.winding_only_contours = scratch.enclosed_contours.len();
        core::mem::swap(&mut storage.edges, &mut scratch.edges);
        core::mem::swap(&mut storage.contours, &mut scratch.contours);
    }
    Ok(())
}

/// Builds the loops left by cutting the nodes in `scope` into the scratch contours. Returns
/// whether they are to replace the outline: within the edge limit, with something cut, and for
/// `Scope::Outline` with no loop that is boundary in one place and enclosed in another.
fn rewrite(
    storage: &OutlineStorage,
    scratch: &mut CrossingScratch,
    tolerance: Tolerance,
    max_edges: usize,
    scope: Scope,
) -> Result<bool, BuildFailure> {
    let in_scope = |node: &Node| !node.dropped && (scope == Scope::Outline || node.within_contour);
    let cut_nodes = scratch.nodes.iter().filter(|node| in_scope(node)).count();
    // Each node cuts two strands, and a cut inside an edge adds one piece.
    let piece_count = storage.edges.len() + 2 * cut_nodes;
    if cut_nodes == 0 || piece_count > max_edges {
        return Ok(false);
    }
    scratch.pieces.clear();
    scratch.successors.clear();
    scratch.edges.clear();
    scratch.contours.clear();
    scratch.enclosed_edges.clear();
    scratch.enclosed_contours.clear();
    reserve(&mut scratch.pieces, piece_count)?;
    reserve(&mut scratch.successors, piece_count)?;
    reserve(&mut scratch.walk, piece_count)?;
    reserve(&mut scratch.edges, piece_count)?;
    reserve(&mut scratch.enclosed_edges, piece_count)?;
    // A loop holds at least one piece.
    reserve(&mut scratch.contours, piece_count)?;
    reserve(&mut scratch.enclosed_contours, piece_count)?;
    for node in &mut scratch.nodes {
        node.arrivals = [NO_PIECE; 2];
    }

    let mut next_cut = 0;
    for contour in &storage.contours {
        let first_piece = scratch.pieces.len();
        for edge_index in contour.clone() {
            let mut remaining = storage.edges[edge_index];
            let mut consumed = 0.0_f32;
            let mut arrives_at_node = false;
            while let Some(cut) = scratch.cuts.get(next_cut).copied()
                && cut.passage.edge as usize == edge_index
            {
                next_cut += 1;
                let node = &mut scratch.nodes[cut.node as usize];
                if !in_scope(node) {
                    continue;
                }
                let arrival = usize::from(node.arrivals[0] != NO_PIECE);
                // `piece_count` is bounded by the edge limit, far below `u32::MAX`.
                node.arrivals[arrival] = scratch.pieces.len() as u32;
                if cut.passage.parameter == VERTEX {
                    // The edge itself arrives; cuts are sorted, so this is its last one.
                    arrives_at_node = true;
                    continue;
                }
                let local = ((cut.passage.parameter - consumed) / (1.0 - consumed)).clamp(0.0, 1.0);
                let (mut head, mut tail) = remaining.split(local);
                // Both strands must pass through one identical point for the loops to close.
                head.set_end(node.point);
                tail.set_start(node.point);
                consumed = cut.passage.parameter;
                remaining = tail;
                scratch.pieces.push(Piece {
                    edge: head,
                    arrives_at_node: true,
                });
            }
            scratch.pieces.push(Piece {
                edge: remaining,
                arrives_at_node,
            });
        }
        let last_piece = scratch.pieces.len();
        scratch
            .successors
            .extend((first_piece + 1..last_piece).map(|piece| piece as u32));
        if last_piece > first_piece {
            scratch.successors.push(first_piece as u32);
        }
    }
    for node in &scratch.nodes {
        if in_scope(node) {
            // Each of the node's two cuts recorded its arrival while its edge was walked.
            let [first, second] = node.arrivals;
            scratch.successors.swap(first as usize, second as usize);
        }
    }

    for start in 0..scratch.pieces.len() {
        if scratch.successors[start] == VISITED {
            continue;
        }
        scratch.walk.clear();
        let mut passes_node = false;
        let mut piece = start;
        loop {
            let next = scratch.successors[piece] as usize;
            scratch.successors[piece] = VISITED;
            scratch.walk.push(scratch.pieces[piece].edge);
            passes_node |= scratch.pieces[piece].arrives_at_node;
            piece = next;
            if piece == start {
                break;
            }
        }
        // Without cuts between contours, a contour that was not cut is as it was drawn, and one
        // that was cut may still overlap another: only a loop that bounds nothing is set aside.
        let side = if scope == Scope::Outline || passes_node {
            loop_side(&scratch.walk, &storage.edges, tolerance)
        } else {
            LoopSide::Boundary
        };
        if scope == Scope::Outline && side == LoopSide::Mixed {
            return Ok(false);
        }
        let (edges, contours) = if side == LoopSide::Enclosed {
            (&mut scratch.enclosed_edges, &mut scratch.enclosed_contours)
        } else {
            (&mut scratch.edges, &mut scratch.contours)
        };
        let first_edge = edges.len();
        edges.extend_from_slice(&scratch.walk);
        contours.push(first_edge..edges.len());
    }
    Ok(true)
}

/// Keeps the first node on every passage and drops the others, which cutting would turn into
/// pieces of no length. Returns whether a node was dropped.
fn drop_shared_passages(scratch: &mut CrossingScratch) -> bool {
    let mut dropped = false;
    let mut kept: Option<Cut> = None;
    for cut in &scratch.cuts {
        if scratch.nodes[cut.node as usize].dropped {
            continue;
        }
        if let Some(previous) = kept
            && previous.passage.edge == cut.passage.edge
            && (previous.passage.parameter >= cut.passage.parameter
                || scratch.nodes[previous.node as usize].point
                    == scratch.nodes[cut.node as usize].point)
        {
            scratch.nodes[cut.node as usize].dropped = true;
            dropped = true;
            continue;
        }
        kept = Some(*cut);
    }
    dropped
}

/// Whether the outline's non-zero fill lies on one side of every piece of a loop, on both sides
/// of every piece, or neither.
fn loop_side(pieces: &[Edge], outline: &[Edge], tolerance: Tolerance) -> LoopSide {
    let mut side = None;
    for &piece in pieces {
        let curve = cubic_of(piece);
        let middle = curve_point(&curve, 0.5);
        let tangent = curve_tangent(&curve, 0.5);
        let length = tangent.length();
        if length == 0.0 {
            return LoopSide::Mixed;
        }
        let normal = F64Point {
            x: -tangent.y / length,
            y: tangent.x / length,
        };
        let piece_side = match (
            is_filled(outline, middle + normal * tolerance.beside, tolerance),
            is_filled(outline, middle + normal * -tolerance.beside, tolerance),
        ) {
            (Some(true), Some(true)) => LoopSide::Enclosed,
            (Some(left), Some(right)) if left != right => LoopSide::Boundary,
            _ => return LoopSide::Mixed,
        };
        if *side.get_or_insert(piece_side) != piece_side {
            return LoopSide::Mixed;
        }
    }
    side.unwrap_or(LoopSide::Mixed)
}

/// Sorts `items` by ascending key. One shell sort over plain numbers serves every ordering
/// here; the generic slice sorts cost several kilobytes of Wasm for each element type.
fn sort_by_key(
    items: &mut [u32],
    keys: &mut Vec<f64>,
    key: impl Fn(u32) -> f64,
) -> Result<(), BuildFailure> {
    keys.clear();
    reserve(keys, items.len())?;
    keys.extend(items.iter().map(|&item| key(item)));
    shell_sort(keys, items);
    Ok(())
}

fn shell_sort(keys: &mut [f64], items: &mut [u32]) {
    let mut gap = keys.len() / 2;
    while gap > 0 {
        for index in gap..keys.len() {
            let (key, item) = (keys[index], items[index]);
            let mut slot = index;
            while slot >= gap && keys[slot - gap] > key {
                keys[slot] = keys[slot - gap];
                items[slot] = items[slot - gap];
                slot -= gap;
            }
            keys[slot] = key;
            items[slot] = item;
        }
        gap /= 2;
    }
}

fn reserve<T>(vector: &mut Vec<T>, total: usize) -> Result<(), BuildFailure> {
    vector
        .try_reserve(total.saturating_sub(vector.len()))
        .map_err(|_| BuildFailure::Allocation)
}

/// Collects the crossings between filled flanks as nodes with two cuts each. Returns whether
/// every place where two strands meet was resolved into a crossing or a touch.
fn find_cuts(
    storage: &OutlineStorage,
    tolerance: Tolerance,
    scratch: &mut CrossingScratch,
) -> Result<bool, BuildFailure> {
    let edges = &storage.edges;
    scratch.cuts.clear();
    scratch.nodes.clear();
    scratch.boxes.clear();
    scratch.order.clear();
    scratch.owners.clear();
    reserve(&mut scratch.boxes, edges.len())?;
    reserve(&mut scratch.order, edges.len())?;
    reserve(&mut scratch.owners, edges.len())?;
    for (contour_index, contour) in storage.contours.iter().enumerate() {
        for edge_index in contour.clone() {
            scratch.boxes.push(edge_box(edges[edge_index]));
            // `OutlineSink` bounds the edge count far below `u32::MAX`.
            scratch.order.push(edge_index as u32);
            scratch.owners.push(contour_index as u32);
        }
    }
    let boxes = &scratch.boxes;
    sort_by_key(&mut scratch.order, &mut scratch.keys, |edge| {
        f64::from(boxes[edge as usize].min_x)
    })?;

    let mut resolved = true;
    // Sweep along x so that only edges whose boxes overlap are compared.
    for (position, &swept) in scratch.order.iter().enumerate() {
        let swept_box = boxes[swept as usize];
        for &candidate in &scratch.order[position + 1..] {
            let candidate_box = boxes[candidate as usize];
            if candidate_box.min_x > swept_box.max_x {
                break;
            }
            if candidate_box.min_y > swept_box.max_y || candidate_box.max_y < swept_box.min_y {
                continue;
            }
            let first = swept.min(candidate) as usize;
            let second = swept.max(candidate) as usize;
            let contours =
                [first, second].map(|edge| &storage.contours[scratch.owners[edge] as usize]);
            let within_contour = scratch.owners[first] == scratch.owners[second];
            let joined = within_contour
                && (second == first + 1
                    || (first == contours[0].start && second + 1 == contours[0].end));
            // Two straight edges that share a vertex meet nowhere else.
            if joined
                && matches!(edges[first], Edge::Line { .. })
                && matches!(edges[second], Edge::Line { .. })
            {
                continue;
            }
            let search = match (edges[first], edges[second]) {
                (Edge::Line { points: a, .. }, Edge::Line { points: b, .. }) => {
                    line_crossings(a.map(F64Point::from), b.map(F64Point::from), tolerance)
                }
                (a, b) => pair_crossings(&cubic_of(a), &cubic_of(b), tolerance),
            };
            resolved &= search.exhaustive;
            for crossing in &search.crossings[..search.count] {
                let strands = [
                    Strand::through(
                        edges,
                        contours[0],
                        first,
                        crossing.first_parameter,
                        crossing.point,
                        tolerance,
                    ),
                    Strand::through(
                        edges,
                        contours[1],
                        second,
                        crossing.second_parameter,
                        crossing.point,
                        tolerance,
                    ),
                ];
                // Consecutive edges meet at the vertex they share, which is one passage.
                if strands[0].passage == strands[1].passage {
                    continue;
                }
                let node_point = match strands.map(|strand| strand.vertex) {
                    [None, None] => Point::new(crossing.point.x as f32, crossing.point.y as f32),
                    [Some(vertex), None] | [None, Some(vertex)] => vertex,
                    [Some(first_vertex), Some(second_vertex)] if first_vertex == second_vertex => {
                        first_vertex
                    }
                    // Two vertices a hair apart: no single point closes both strands.
                    _ => {
                        resolved = false;
                        continue;
                    }
                };
                // A crossing through a vertex is found once from each edge that meets there.
                if strands.iter().any(|strand| strand.vertex.is_some())
                    && scratch.nodes.iter().any(|node| {
                        node.passages == [strands[0].passage, strands[1].passage]
                            || node.passages == [strands[1].passage, strands[0].passage]
                    })
                {
                    continue;
                }
                let flank = match Meeting::of(&strands[0], &strands[1], tolerance) {
                    Meeting::Crossing { flank } => flank,
                    Meeting::Touch => continue,
                    Meeting::Unclear => {
                        resolved = false;
                        continue;
                    }
                };
                // Both flanks carry the same winding number, so one sample decides.
                match is_filled(edges, F64Point::from(node_point) + flank, tolerance) {
                    Some(true) => {}
                    Some(false) => continue,
                    None => {
                        resolved = false;
                        continue;
                    }
                }
                scratch
                    .nodes
                    .try_reserve(1)
                    .map_err(|_| BuildFailure::Allocation)?;
                scratch
                    .cuts
                    .try_reserve(2)
                    .map_err(|_| BuildFailure::Allocation)?;
                let node =
                    u32::try_from(scratch.nodes.len()).map_err(|_| BuildFailure::EdgeLimit)?;
                scratch.nodes.push(Node {
                    point: node_point,
                    passages: [strands[0].passage, strands[1].passage],
                    arrivals: [NO_PIECE; 2],
                    within_contour,
                    dropped: false,
                });
                for strand in strands {
                    scratch.cuts.push(Cut {
                        passage: strand.passage,
                        node,
                    });
                }
            }
        }
    }
    Ok(resolved)
}

/// One strand at a crossing: where it passes, and where it is a short reach before and after,
/// relative to the crossing.
#[derive(Clone, Copy)]
struct Strand {
    passage: Passage,
    vertex: Option<Point>,
    behind: F64Point,
    ahead: F64Point,
}

impl Strand {
    fn through(
        edges: &[Edge],
        contour: &Range<usize>,
        edge: usize,
        parameter: f64,
        point: F64Point,
        tolerance: Tolerance,
    ) -> Self {
        let at = |vertex: Point| (F64Point::from(vertex) - point).length() <= tolerance.coincident;
        let arriving_edge = if at(edges[edge].end()) {
            Some(edge)
        } else if at(edges[edge].start()) {
            Some(if edge == contour.start {
                contour.end - 1
            } else {
                edge - 1
            })
        } else {
            None
        };
        if let Some(arriving_edge) = arriving_edge {
            let leaving_edge = if arriving_edge + 1 == contour.end {
                contour.start
            } else {
                arriving_edge + 1
            };
            Self {
                // `OutlineSink` bounds the edge count far below `u32::MAX`.
                passage: Passage {
                    edge: arriving_edge as u32,
                    parameter: VERTEX,
                },
                vertex: Some(edges[arriving_edge].end()),
                behind: offset_along(&cubic_of(edges[arriving_edge]), 1.0, 0.0, tolerance),
                ahead: offset_along(&cubic_of(edges[leaving_edge]), 0.0, 1.0, tolerance),
            }
        } else {
            let curve = cubic_of(edges[edge]);
            Self {
                passage: Passage {
                    edge: edge as u32,
                    // Strictly inside the edge even where rounding would reach its end.
                    parameter: (parameter as f32).clamp(f32::EPSILON, 1.0 - f32::EPSILON),
                },
                vertex: None,
                behind: offset_along(&curve, parameter, 0.0, tolerance),
                ahead: offset_along(&curve, parameter, 1.0, tolerance),
            }
        }
    }
}

/// From the curve's point at `from` to its point about one reach away towards the parameter
/// `towards`, or to that end of the curve when it is nearer.
fn offset_along(curve: &Curve, from: f64, towards: f64, tolerance: Tolerance) -> F64Point {
    let origin = curve_point(curve, from);
    let speed = curve_tangent(curve, from).length();
    let span = towards - from;
    let mut step = if speed * span.abs() > tolerance.reach {
        (tolerance.reach / speed).copysign(span)
    } else {
        span
    };
    let mut offset = curve_point(curve, from + step) - origin;
    // The speed at the crossing overshoots where the curve accelerates away from it.
    if offset.length() > tolerance.reach {
        step *= tolerance.reach / offset.length();
        offset = curve_point(curve, from + step) - origin;
    }
    offset
}

/// How two strands that pass through one point lie around it.
enum Meeting {
    /// They change sides. `flank` leads from the point into the wider of the two sectors that
    /// lie between both strands' ways in or both ways out.
    Crossing { flank: F64Point },
    /// Each stays on its side of the other.
    Touch,
    /// A way in or out of one runs along one of the other's.
    Unclear,
}

impl Meeting {
    fn of(first: &Strand, second: &Strand, tolerance: Tolerance) -> Self {
        // They cross when the second strand's two rays lie on opposite sides of the first's.
        let (Some(ahead_inside), Some(behind_inside)) = (
            in_wedge(first.ahead, first.behind, second.ahead),
            in_wedge(first.ahead, first.behind, second.behind),
        ) else {
            return Self::Unclear;
        };
        if ahead_inside == behind_inside {
            return Self::Touch;
        }
        // Counter-clockwise the rays then alternate between the strands, so each flank is the
        // wedge from one strand's ray to the other's with nothing in between.
        let (front, back) = if ahead_inside {
            ((first.ahead, second.ahead), (first.behind, second.behind))
        } else {
            ((second.ahead, first.ahead), (second.behind, first.behind))
        };
        let (front_angle, front_bisector) = wedge(front.0, front.1);
        let (back_angle, back_bisector) = wedge(back.0, back.1);
        let bisector = if front_angle >= back_angle {
            front_bisector
        } else {
            back_bisector
        };
        Self::Crossing {
            flank: bisector * tolerance.reach,
        }
    }
}

/// Whether `ray` points into the wedge swept counter-clockwise from `from` to `to`. `None` when
/// it runs along either side, or when the wedge has no width.
fn in_wedge(from: F64Point, to: F64Point, ray: F64Point) -> Option<bool> {
    let along = |a: F64Point, b: F64Point| {
        a.cross(b).abs() <= MIN_RAY_SINE * a.length() * b.length() && a.dot(b) >= 0.0
    };
    if along(from, ray) || along(to, ray) || along(from, to) {
        return None;
    }
    let opening = from.cross(to);
    let past_from = from.cross(ray) > 0.0;
    let before_to = ray.cross(to) > 0.0;
    Some(if opening > 0.0 {
        past_from && before_to
    } else if opening < 0.0 {
        past_from || before_to
    } else {
        past_from
    })
}

/// Angle and unit bisector of the wedge swept counter-clockwise from `from` to `to`.
fn wedge(from: F64Point, to: F64Point) -> (f64, F64Point) {
    let mut angle = from.cross(to).atan2(from.dot(to));
    if angle <= 0.0 {
        angle += core::f64::consts::TAU;
    }
    let (sine, cosine) = (0.5 * angle).sin_cos();
    let unit = from * (1.0 / from.length());
    (
        angle,
        F64Point {
            x: unit.x * cosine - unit.y * sine,
            y: unit.x * sine + unit.y * cosine,
        },
    )
}

fn edge_box(edge: Edge) -> EdgeBox {
    let (points, count) = match edge {
        Edge::Line { points, .. } => ([points[0], points[1], points[1], points[1]], 2),
        Edge::Quadratic { points, .. } => ([points[0], points[1], points[2], points[2]], 3),
        Edge::Cubic { points, .. } => (points, 4),
    };
    let mut bounds = EdgeBox {
        min_x: points[0].x,
        min_y: points[0].y,
        max_x: points[0].x,
        max_y: points[0].y,
    };
    for point in &points[1..count] {
        bounds.min_x = bounds.min_x.min(point.x);
        bounds.min_y = bounds.min_y.min(point.y);
        bounds.max_x = bounds.max_x.max(point.x);
        bounds.max_y = bounds.max_y.max(point.y);
    }
    bounds
}

/// Every edge as a cubic, so one search serves all pairings of line, quadratic and cubic.
fn cubic_of(edge: Edge) -> Curve {
    match edge {
        Edge::Line { points, .. } => {
            let [start, end] = points.map(F64Point::from);
            let third = (end - start) * (1.0 / 3.0);
            [start, start + third, end - third, end]
        }
        Edge::Quadratic { points, .. } => {
            let [start, control, end] = points.map(F64Point::from);
            [
                start,
                start + (control - start) * (2.0 / 3.0),
                end + (control - end) * (2.0 / 3.0),
                end,
            ]
        }
        Edge::Cubic { points, .. } => points.map(F64Point::from),
    }
}

fn curve_point(curve: &Curve, t: f64) -> F64Point {
    let s = 1.0 - t;
    curve[0] * (s * s * s)
        + curve[1] * (3.0 * s * s * t)
        + curve[2] * (3.0 * s * t * t)
        + curve[3] * (t * t * t)
}

fn curve_tangent(curve: &Curve, t: f64) -> F64Point {
    let s = 1.0 - t;
    (curve[1] - curve[0]) * (3.0 * s * s)
        + (curve[2] - curve[1]) * (6.0 * s * t)
        + (curve[3] - curve[2]) * (3.0 * t * t)
}

fn halves(curve: &Curve) -> (Curve, Curve) {
    let mid = |a: F64Point, b: F64Point| (a + b) * 0.5;
    let a = mid(curve[0], curve[1]);
    let b = mid(curve[1], curve[2]);
    let c = mid(curve[2], curve[3]);
    let d = mid(a, b);
    let e = mid(b, c);
    let middle = mid(d, e);
    ([curve[0], a, d, middle], [middle, e, c, curve[3]])
}

/// Control-point box as `[min_x, min_y, max_x, max_y]`; a Bezier curve stays inside it.
fn curve_box(curve: &Curve) -> [f64; 4] {
    let mut bounds = [curve[0].x, curve[0].y, curve[0].x, curve[0].y];
    for point in &curve[1..] {
        bounds[0] = bounds[0].min(point.x);
        bounds[1] = bounds[1].min(point.y);
        bounds[2] = bounds[2].max(point.x);
        bounds[3] = bounds[3].max(point.y);
    }
    bounds
}

struct PairSearch<'curves> {
    first: &'curves Curve,
    second: &'curves Curve,
    tolerance: Tolerance,
    budget: u32,
    crossings: [Crossing; MAX_PAIR_CROSSINGS],
    count: usize,
}

struct PairCrossings {
    crossings: [Crossing; MAX_PAIR_CROSSINGS],
    count: usize,
    /// The search ran to its end, so no crossing at a workable angle is missing.
    exhaustive: bool,
}

fn pair_crossings(first: &Curve, second: &Curve, tolerance: Tolerance) -> PairCrossings {
    let mut search = PairSearch {
        first,
        second,
        tolerance,
        budget: SEARCH_BUDGET,
        crossings: [Crossing {
            first_parameter: 0.0,
            second_parameter: 0.0,
            point: F64Point { x: 0.0, y: 0.0 },
        }; MAX_PAIR_CROSSINGS],
        count: 0,
    };
    search.descend(first, [0.0, 1.0], second, [0.0, 1.0]);
    PairCrossings {
        crossings: search.crossings,
        count: search.count,
        exhaustive: search.budget > 0 && search.count < MAX_PAIR_CROSSINGS,
    }
}

/// Where two straight edges meet, solved exactly: most outlines are largely straight, and
/// edges that lie along each other would otherwise cost the whole search budget.
fn line_crossings(
    first: [F64Point; 2],
    second: [F64Point; 2],
    tolerance: Tolerance,
) -> PairCrossings {
    let mut found = PairCrossings {
        crossings: [Crossing {
            first_parameter: 0.0,
            second_parameter: 0.0,
            point: F64Point { x: 0.0, y: 0.0 },
        }; MAX_PAIR_CROSSINGS],
        count: 0,
        exhaustive: true,
    };
    let first_direction = first[1] - first[0];
    let second_direction = second[1] - second[0];
    let (first_length, second_length) = (first_direction.length(), second_direction.length());
    if first_length == 0.0 || second_length == 0.0 {
        return found;
    }
    let gap = second[0] - first[0];
    let determinant = first_direction.cross(second_direction);
    if determinant.abs() <= MIN_RAY_SINE * first_length * second_length {
        // Parallel. On one line they are unresolved wherever they share a stretch of it.
        if gap.cross(first_direction).abs() <= tolerance.coincident * first_length {
            let along = |point: F64Point| (point - first[0]).dot(first_direction) / first_length;
            let (start, end) = (along(second[0]), along(second[1]));
            let shared = start.max(end).min(first_length) - start.min(end).max(0.0);
            found.exhaustive = shared <= tolerance.coincident;
        }
        return found;
    }
    let first_parameter = gap.cross(second_direction) / determinant;
    let second_parameter = gap.cross(first_direction) / determinant;
    // An end that lies on the other edge counts as on it.
    let on_edge = |parameter: f64, length: f64| {
        let slack = tolerance.coincident / length;
        (-slack..=1.0 + slack).contains(&parameter)
    };
    if on_edge(first_parameter, first_length) && on_edge(second_parameter, second_length) {
        let first_parameter = first_parameter.clamp(0.0, 1.0);
        found.crossings[0] = Crossing {
            first_parameter,
            second_parameter: second_parameter.clamp(0.0, 1.0),
            point: first[0] + first_direction * first_parameter,
        };
        found.count = 1;
    }
    found
}

impl PairSearch<'_> {
    /// Halves whichever piece is larger until both fit in a leaf box, discarding pairs whose
    /// boxes are apart. The depth is bounded by the bits between the em and the leaf size.
    fn descend(
        &mut self,
        first: &Curve,
        first_span: [f64; 2],
        second: &Curve,
        second_span: [f64; 2],
    ) {
        if self.budget == 0 || self.count == MAX_PAIR_CROSSINGS {
            return;
        }
        self.budget -= 1;
        let a = curve_box(first);
        let b = curve_box(second);
        if a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3] {
            return;
        }
        let first_size = (a[2] - a[0]).max(a[3] - a[1]);
        let second_size = (b[2] - b[0]).max(b[3] - b[1]);
        if first_size <= self.tolerance.leaf && second_size <= self.tolerance.leaf {
            self.polish(
                0.5 * (first_span[0] + first_span[1]),
                0.5 * (second_span[0] + second_span[1]),
            );
        } else if first_size >= second_size {
            let (low, high) = halves(first);
            let middle = 0.5 * (first_span[0] + first_span[1]);
            self.descend(&low, [first_span[0], middle], second, second_span);
            self.descend(&high, [middle, first_span[1]], second, second_span);
        } else {
            let (low, high) = halves(second);
            let middle = 0.5 * (second_span[0] + second_span[1]);
            self.descend(first, first_span, &low, [second_span[0], middle]);
            self.descend(first, first_span, &high, [middle, second_span[1]]);
        }
    }

    /// Newton iteration on `first(t) - second(u)` from a leaf, keeping transversal roots only.
    fn polish(&mut self, mut t: f64, mut u: f64) {
        for _ in 0..POLISH_STEPS {
            let gap = curve_point(self.first, t) - curve_point(self.second, u);
            let first_tangent = curve_tangent(self.first, t);
            let second_tangent = curve_tangent(self.second, u);
            let determinant = first_tangent.cross(second_tangent);
            if determinant.abs()
                <= MIN_CROSSING_SINE * first_tangent.length() * second_tangent.length()
            {
                return;
            }
            t = (t - gap.cross(second_tangent) / determinant).clamp(0.0, 1.0);
            u = (u + first_tangent.cross(gap) / determinant).clamp(0.0, 1.0);
        }
        let point = curve_point(self.first, t);
        if (point - curve_point(self.second, u)).length() > self.tolerance.coincident {
            return;
        }
        // Neighbouring leaves converge on the same root.
        if self.crossings[..self.count]
            .iter()
            .any(|known| (known.point - point).length() <= self.tolerance.leaf)
        {
            return;
        }
        self.crossings[self.count] = Crossing {
            first_parameter: t,
            second_parameter: u,
            point,
        };
        self.count += 1;
    }
}

/// Whether the outline's non-zero fill covers `point`. `None` when a vertex sits on both rays
/// through it, so that neither can be counted.
fn is_filled(edges: &[Edge], point: F64Point, tolerance: Tolerance) -> Option<bool> {
    [false, true]
        .into_iter()
        .find_map(|transposed| winding_number(edges, point, transposed, tolerance))
        .map(|winding| winding != 0)
}

/// Winding number of the whole outline about `point`, counted along a ray with exact curve
/// roots so that a sample a hair away from a curve lands on the right side of it. `transposed`
/// casts the ray along the other axis, which mirrors the sign and nothing else. Returns `None`
/// when a vertex sits on the ray, where a crossing could be counted twice or not at all.
fn winding_number(
    edges: &[Edge],
    point: F64Point,
    transposed: bool,
    tolerance: Tolerance,
) -> Option<i32> {
    let read = |value: Point| {
        if transposed {
            (f64::from(value.y), f64::from(value.x))
        } else {
            (f64::from(value.x), f64::from(value.y))
        }
    };
    let (ray_origin, ray_level) = if transposed {
        (point.y, point.x)
    } else {
        (point.x, point.y)
    };
    let mut winding = 0;
    for edge in edges {
        // Power-basis coefficients of the edge along and across the ray, highest degree first.
        let (along, across) = match *edge {
            Edge::Line { points, .. } => {
                let [(x0, y0), (x1, y1)] = points.map(read);
                ([0.0, 0.0, x1 - x0, x0], [0.0, 0.0, y1 - y0, y0])
            }
            Edge::Quadratic { points, .. } => {
                let [(x0, y0), (x1, y1), (x2, y2)] = points.map(read);
                (
                    [0.0, x0 - 2.0 * x1 + x2, 2.0 * (x1 - x0), x0],
                    [0.0, y0 - 2.0 * y1 + y2, 2.0 * (y1 - y0), y0],
                )
            }
            Edge::Cubic { points, .. } => {
                let [(x0, y0), (x1, y1), (x2, y2), (x3, y3)] = points.map(read);
                (
                    [
                        x3 - x0 + 3.0 * (x1 - x2),
                        3.0 * (x0 - 2.0 * x1 + x2),
                        3.0 * (x1 - x0),
                        x0,
                    ],
                    [
                        y3 - y0 + 3.0 * (y1 - y2),
                        3.0 * (y0 - 2.0 * y1 + y2),
                        3.0 * (y1 - y0),
                        y0,
                    ],
                )
            }
        };
        // Contours are closed, so every vertex starts exactly one edge.
        if (across[3] - ray_level).abs() <= tolerance.coincident {
            return None;
        }
        for t in solve_cubic(across[0], across[1], across[2], across[3] - ray_level)
            .into_iter()
            .flatten()
        {
            if !(0.0 < t && t < 1.0) {
                continue;
            }
            let position = ((along[0] * t + along[1]) * t + along[2]) * t + along[3];
            if position <= ray_origin {
                continue;
            }
            let slope = (3.0 * across[0] * t + 2.0 * across[1]) * t + across[2];
            if slope > 0.0 {
                winding += 1;
            } else if slope < 0.0 {
                winding -= 1;
            }
        }
    }
    Some(winding)
}

#[cfg(test)]
mod tests {
    use alloc::vec::Vec;

    use super::*;
    use crate::outline::OutlineSink;

    const EM: f32 = 1_000.0;
    const MAX_EDGES: usize = 1_024;
    /// Control-point offset that makes a cubic quarter arc of a unit circle.
    const ARC: f32 = 0.552_284_8;

    fn outline(draw: impl FnOnce(&mut OutlineSink<'_>)) -> OutlineStorage {
        let mut storage = OutlineStorage::default();
        let mut sink = OutlineSink::new(&mut storage, MAX_EDGES);
        draw(&mut sink);
        sink.finish().expect("outline");
        storage
    }

    fn polygon(sink: &mut OutlineSink<'_>, points: &[(f32, f32)]) {
        sink.move_to(points[0].0, points[0].1);
        for point in &points[1..] {
            sink.line_to(point.0, point.1);
        }
        sink.close();
    }

    /// A counter-clockwise disc of four quadratic arcs, or a clockwise one for a negative radius.
    fn quadratic_disc(sink: &mut OutlineSink<'_>, x: f32, y: f32, radius: f32) {
        let r = radius.abs();
        let s = radius.signum();
        sink.move_to(x + r, y);
        sink.quad_to(x + r, y + s * r, x, y + s * r);
        sink.quad_to(x - r, y + s * r, x - r, y);
        sink.quad_to(x - r, y - s * r, x, y - s * r);
        sink.quad_to(x + r, y - s * r, x + r, y);
        sink.close();
    }

    fn cubic_disc(sink: &mut OutlineSink<'_>, x: f32, y: f32, r: f32) {
        let k = ARC * r;
        sink.move_to(x + r, y);
        sink.cubic_to(x + r, y + k, x + k, y + r, x, y + r);
        sink.cubic_to(x - k, y + r, x - r, y + k, x - r, y);
        sink.cubic_to(x - r, y - k, x - k, y - r, x, y - r);
        sink.cubic_to(x + k, y - r, x + r, y - k, x + r, y);
        sink.close();
    }

    struct Cut {
        before: Vec<Edge>,
        after: OutlineStorage,
    }

    impl Cut {
        fn of(draw: impl FnOnce(&mut OutlineSink<'_>)) -> Self {
            let mut after = outline(draw);
            let before = after.edges.clone();
            cut_interior_crossings(&mut after, &mut CrossingScratch::default(), EM, MAX_EDGES)
                .expect("cut");
            Self { before, after }
        }

        fn bounding_contours(&self) -> usize {
            self.after.contours.len() - self.after.winding_only_contours
        }

        fn vertices(&self, contour: usize) -> Vec<(f32, f32)> {
            self.after.edges[self.after.contours[contour].clone()]
                .iter()
                .map(|edge| (edge.start().x, edge.start().y))
                .collect()
        }

        /// The three properties the kernel relies on: every loop is closed, every point keeps its
        /// winding number, and no crossing between filled flanks is left.
        fn assert_same_fill_without_interior_crossings(&self) {
            for contour in &self.after.contours {
                let edges = &self.after.edges[contour.clone()];
                for (index, edge) in edges.iter().enumerate() {
                    assert_eq!(edge.end(), edges[(index + 1) % edges.len()].start());
                }
            }
            let tolerance = Tolerance::new(EM);
            // Off the integer grid every fixture is drawn on, so no vertex meets a ray.
            for row in 0..64 {
                for column in 0..64 {
                    let point = F64Point {
                        x: -20.37 + 5.13 * f64::from(column),
                        y: -20.61 + 5.13 * f64::from(row),
                    };
                    assert_eq!(
                        winding_number(&self.before, point, false, tolerance).expect("ray"),
                        winding_number(&self.after.edges, point, false, tolerance).expect("ray"),
                        "winding number at ({}, {})",
                        point.x,
                        point.y
                    );
                }
            }
            let mut scratch = CrossingScratch::default();
            find_cuts(&self.after, tolerance, &mut scratch).expect("search");
            assert!(scratch.cuts.is_empty());
        }
    }

    #[test]
    fn outlines_whose_crossings_have_unfilled_flanks_are_left_as_drawn() {
        let drawings: [fn(&mut OutlineSink<'_>); 3] = [
            // A counter inside its outline: no crossing at all.
            |sink| {
                polygon(
                    sink,
                    &[(0.0, 0.0), (200.0, 0.0), (200.0, 200.0), (0.0, 200.0)],
                );
                polygon(
                    sink,
                    &[(50.0, 50.0), (50.0, 150.0), (150.0, 150.0), (150.0, 50.0)],
                );
            },
            // A bowtie: both lobes are filled and all four half-edges at the crossing bound them.
            |sink| {
                polygon(
                    sink,
                    &[(0.0, 0.0), (200.0, 200.0), (200.0, 0.0), (0.0, 200.0)],
                )
            },
            // A clockwise contour straddling a counter-clockwise one: what it shares with the
            // other is a hole, what it does not is filled.
            |sink| {
                polygon(
                    sink,
                    &[(0.0, 0.0), (200.0, 0.0), (200.0, 200.0), (0.0, 200.0)],
                );
                polygon(
                    sink,
                    &[
                        (100.0, 100.0),
                        (100.0, 300.0),
                        (300.0, 300.0),
                        (300.0, 100.0),
                    ],
                );
            },
        ];
        for draw in drawings {
            let cut = Cut::of(draw);
            assert_eq!(cut.after.edges, cut.before);
            assert_eq!(cut.after.winding_only_contours, 0);
        }
    }

    #[test]
    fn a_contour_crossing_itself_in_the_fill_keeps_only_the_fill_boundary() {
        // A diagonal stroke overshoots into the bar it stands on and doubles back.
        let cut = Cut::of(|sink| {
            polygon(
                sink,
                &[
                    (100.0, 0.0),
                    (100.0, 110.0),
                    (410.0, 640.0),
                    (590.0, 640.0),
                    (220.0, 85.0),
                    (205.0, 115.0),
                    (650.0, 115.0),
                    (650.0, 0.0),
                ],
            );
        });
        cut.assert_same_fill_without_interior_crossings();
        assert_eq!(cut.bounding_contours(), 1);
        assert_eq!(
            cut.vertices(0),
            [
                (100.0, 0.0),
                (100.0, 110.0),
                (410.0, 640.0),
                (590.0, 640.0),
                (240.0, 115.0),
                (650.0, 115.0),
                (650.0, 0.0),
            ]
        );
        assert_eq!(cut.after.winding_only_contours, 1);
        assert_eq!(
            cut.vertices(1),
            [(240.0, 115.0), (220.0, 85.0), (205.0, 115.0)]
        );
    }

    #[test]
    fn overlapping_contours_become_the_boundary_of_their_union() {
        let cut = Cut::of(|sink| {
            polygon(
                sink,
                &[(0.0, 0.0), (200.0, 0.0), (200.0, 200.0), (0.0, 200.0)],
            );
            polygon(
                sink,
                &[
                    (100.0, 100.0),
                    (300.0, 100.0),
                    (300.0, 300.0),
                    (100.0, 300.0),
                ],
            );
        });
        cut.assert_same_fill_without_interior_crossings();
        assert_eq!(cut.bounding_contours(), 1);
        assert_eq!(
            cut.vertices(0),
            [
                (0.0, 0.0),
                (200.0, 0.0),
                (200.0, 100.0),
                (300.0, 100.0),
                (300.0, 300.0),
                (100.0, 300.0),
                (100.0, 200.0),
                (0.0, 200.0),
            ]
        );
        assert_eq!(cut.after.winding_only_contours, 1);
        assert_eq!(
            cut.vertices(1),
            [
                (200.0, 100.0),
                (200.0, 200.0),
                (100.0, 200.0),
                (100.0, 100.0)
            ]
        );
    }

    #[test]
    fn a_strand_crossing_at_its_own_vertex_is_cut_there() {
        // The second contour leaves the square through (200, 100), a vertex of its own that
        // lies on the square's edge. It arrives there once straight and once along that edge.
        let arrivals: [fn(&mut OutlineSink<'_>); 2] = [
            |sink| {
                sink.move_to(150.0, 150.0);
                sink.line_to(200.0, 100.0);
            },
            |sink| {
                sink.move_to(160.0, 40.0);
                sink.quad_to(200.0, 80.0, 200.0, 100.0);
            },
        ];
        for arrive in arrivals {
            let cut = Cut::of(|sink| {
                polygon(
                    sink,
                    &[(0.0, 0.0), (200.0, 0.0), (200.0, 200.0), (0.0, 200.0)],
                );
                arrive(sink);
                sink.line_to(300.0, 100.0);
                sink.line_to(300.0, 300.0);
                sink.line_to(150.0, 300.0);
                sink.close();
            });
            cut.assert_same_fill_without_interior_crossings();
            assert_eq!(cut.bounding_contours(), 1);
            assert_eq!(
                cut.vertices(0)[..6],
                [
                    (0.0, 0.0),
                    (200.0, 0.0),
                    (200.0, 100.0),
                    (300.0, 100.0),
                    (300.0, 300.0),
                    (150.0, 300.0),
                ]
            );
            assert_eq!(cut.after.winding_only_contours, 1);
        }
    }

    #[test]
    fn contours_that_run_along_each_other_keep_overlapping_as_drawn() {
        // The second rectangle crosses the first at (200, 50), but its top edge lies on the
        // first's. Cutting the one crossing would join them into a loop that bounds the fill
        // along its outside and lies inside it between (100, 50) and (200, 50).
        let cut = Cut::of(|sink| {
            polygon(
                sink,
                &[(0.0, 0.0), (200.0, 0.0), (200.0, 100.0), (0.0, 100.0)],
            );
            polygon(
                sink,
                &[(100.0, 50.0), (300.0, 50.0), (300.0, 100.0), (100.0, 100.0)],
            );
        });
        assert_eq!(cut.after.edges, cut.before);
        assert_eq!(cut.after.winding_only_contours, 0);
    }

    #[test]
    fn a_bar_through_a_quadratic_ring_is_cut_where_lines_meet_curves() {
        // The shape of a slashed "O": the bar crosses the ring's outline and its counter twice each.
        let cut = Cut::of(|sink| {
            quadratic_disc(sink, 150.0, 150.0, 140.0);
            quadratic_disc(sink, 150.0, 150.0, -90.0);
            polygon(
                sink,
                &[(-10.0, 20.0), (30.0, -10.0), (290.0, 280.0), (250.0, 310.0)],
            );
        });
        cut.assert_same_fill_without_interior_crossings();
        // The outer boundary and the two halves of the counter; the bar's two passages through
        // the ring are inside the fill.
        assert_eq!(cut.bounding_contours(), 3);
        assert_eq!(cut.after.winding_only_contours, 2);
    }

    #[test]
    fn overlapping_cubic_discs_are_cut_where_cubics_meet() {
        let cut = Cut::of(|sink| {
            cubic_disc(sink, 100.0, 150.0, 90.0);
            cubic_disc(sink, 190.0, 150.0, 90.0);
        });
        cut.assert_same_fill_without_interior_crossings();
        assert_eq!(cut.bounding_contours(), 1);
        assert_eq!(cut.after.winding_only_contours, 1);
    }

    #[test]
    fn a_loop_turning_against_its_counter_inside_the_fill_stops_bounding() {
        // The counter runs clockwise and crosses itself at (140, 60); the loop it sheds runs
        // counter-clockwise inside the surrounding fill, where the winding number is two.
        let cut = Cut::of(|sink| {
            polygon(
                sink,
                &[(0.0, 0.0), (200.0, 0.0), (200.0, 200.0), (0.0, 200.0)],
            );
            polygon(
                sink,
                &[
                    (60.0, 60.0),
                    (60.0, 140.0),
                    (140.0, 140.0),
                    (140.0, 50.0),
                    (150.0, 60.0),
                ],
            );
        });
        cut.assert_same_fill_without_interior_crossings();
        assert_eq!(cut.bounding_contours(), 2);
        assert_eq!(
            cut.vertices(1),
            [(60.0, 60.0), (60.0, 140.0), (140.0, 140.0), (140.0, 60.0)]
        );
        assert_eq!(cut.after.winding_only_contours, 1);
        assert_eq!(
            cut.vertices(2),
            [(140.0, 60.0), (140.0, 50.0), (150.0, 60.0)]
        );
    }
}
