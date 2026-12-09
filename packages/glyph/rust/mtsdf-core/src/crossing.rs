//! Reduces an outline to the boundary of its non-zero fill.
//!
//! The distance kernel treats every edge as a boundary between inside and outside. An outline
//! is allowed to say more than that: contours overlap, cross themselves, lie on one another,
//! and all of it is filled by winding number. Wherever a stretch of the outline has the fill on
//! both sides, the kernel still measures distance to it, and the reconstruction pinches or opens
//! beside it.
//!
//! This pass splits the outline at every point where two of its strands meet, keeps the
//! stretches that have the fill on exactly one side, and joins them into loops that run with
//! the fill on their right, which is the side the kernel measures as inside. An outline that
//! is already such a boundary is left as drawn.

use alloc::vec::Vec;
use core::ops::Range;

#[cfg(not(feature = "std"))]
use core_maths::CoreFloat as _;

use crate::{
    distance::solve_cubic,
    math::{F64Point, Point},
    outline::{BuildFailure, Edge, OutlineStorage},
};

const NO_NODE: u32 = u32::MAX;
/// Start of a run that repeats an earlier one.
const DUPLICATE: u32 = u32::MAX - 1;
const VISITED: u32 = u32::MAX;
const UNCLAIMED: u32 = u32::MAX - 1;
/// Box-pair visits spent on one edge pair before the search gives up on it. Transversal pairs
/// need a few dozen; only curves that run along each other reach the bound.
const SEARCH_BUDGET: u32 = 2_048;
/// A cubic and a cubic meet in at most nine points.
const MAX_PAIR_CROSSINGS: usize = 9;
const POLISH_STEPS: usize = 8;
/// Sine of the smallest angle between two tangents at which Newton iteration finds their root.
const MIN_CROSSING_SINE: f64 = 1.0e-4;
/// Sine of the smallest angle between two straight edges that are not parallel.
const MIN_RAY_SINE: f64 = 1.0e-9;
/// Parameter span inside which two cuts at one point are one cut. A cubic that passes twice
/// through a point does so farther apart than this.
const SAME_CUT: f32 = 1.0 / 4_096.0;

type Curve = [F64Point; 4];

/// Lengths that decide what counts as one point, all proportional to the em.
#[derive(Clone, Copy)]
struct Tolerance {
    /// Box size at which the subdivision search hands over to Newton iteration, and the
    /// distance within which two runs between the same points are one stretch.
    leaf: f64,
    /// Residual below which two curve points are the same point, and the distance from an edge
    /// endpoint inside which a strand passes through the outline's own vertex.
    coincident: f64,
    /// How far from a curve the fill beside it is sampled: nearer than any sliver that
    /// single-precision coordinates can describe is wide.
    beside: f64,
    /// How near a ray a vertex may lie before the edges that meet there can no longer be
    /// counted across it.
    on_ray: f64,
    /// How far from a node the directions of the pieces that meet there are sampled: far
    /// enough for a piece that leaves along another to have left it.
    reach: f64,
    /// Mean width under which a loop bounds nothing: a sixteenth of a texel at the largest
    /// bake, 1024 texels to the em.
    sliver: f64,
}

impl Tolerance {
    fn new(units_per_em: f32) -> Self {
        let em = f64::from(units_per_em);
        Self {
            leaf: em / 1_048_576.0,
            coincident: em / 16_777_216.0,
            beside: em / 4_194_304.0,
            on_ray: em / 68_719_476_736.0,
            reach: em / 4_096.0,
            sliver: em / 16_384.0,
        }
    }
}

/// A point inside `edge` where another strand meets it.
#[derive(Clone, Copy)]
struct Cut {
    edge: u32,
    parameter: f32,
    point: Point,
    /// The point is a vertex of the outline, which other edges end on exactly.
    at_vertex: bool,
}

/// Where a piece lies on the edge it was split from.
#[derive(Clone, Copy)]
struct Span {
    edge: u32,
    from: f32,
    to: f32,
}

/// Consecutive kept pieces between two nodes, or a whole contour that meets nothing.
#[derive(Clone)]
struct Run {
    pieces: Range<usize>,
    /// Node the run leaves, `NO_NODE` for a whole contour, `DUPLICATE` for a repeated run.
    start: u32,
    end: u32,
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

/// Which side of a stretch of outline the fill lies on.
enum FillSide {
    Left,
    Right,
    /// Both sides or neither: the stretch bounds nothing.
    Neither,
}

#[derive(Default)]
pub(crate) struct CrossingScratch {
    boxes: Vec<EdgeBox>,
    order: Vec<u32>,
    keys: Vec<f64>,
    cuts: Vec<Cut>,
    /// The outline split at its cuts, contour by contour.
    pieces: Vec<Edge>,
    spans: Vec<Span>,
    piece_contours: Vec<Range<usize>>,
    /// Node at the start of every piece: the pieces that start at one point share it. A point
    /// where one piece starts is a plain vertex and has `NO_NODE`.
    nodes: Vec<u32>,
    kept: Vec<Edge>,
    runs: Vec<Run>,
    /// The run that follows each run; `VISITED` once a walk has taken it.
    successors: Vec<u32>,
    /// The run each run follows, to see that no run is followed twice.
    predecessors: Vec<u32>,
    edges: Vec<Edge>,
    contours: Vec<Range<usize>>,
}

/// Rewrites `storage` as the boundary of its non-zero fill.
///
/// The outline is split wherever two strands meet: where they cross, where a vertex of one lies
/// on the other, where straight edges share a stretch of one line, and where a cubic crosses
/// itself. Between two such points the fill beside the outline does not change, so one sample
/// on each side decides a whole stretch: fill on one side and it is boundary, on both or on
/// neither and it is dropped. Of stretches that lie on one another, one is kept. What is kept is
/// turned to run with the fill on its right and joined at every node to the next stretch
/// counter-clockwise, which closes one loop around each filled region the node touches.
///
/// The outline is left as drawn when every stretch of it bounds the fill on the same side, and
/// also when the result could not be trusted: two curves run a hair apart without lying on one
/// another, a sample has a vertex on its ray both ways, the stretches do not join into closed
/// loops, or splitting would pass `max_edges`. Returns whether `storage` is now known to be
/// the boundary of its fill, which it is not in those cases.
pub(crate) fn trace_fill_boundary(
    storage: &mut OutlineStorage,
    scratch: &mut CrossingScratch,
    units_per_em: f32,
    max_edges: usize,
) -> Result<bool, BuildFailure> {
    let tolerance = Tolerance::new(units_per_em);
    if !find_cuts(storage, tolerance, scratch)? {
        return Ok(false);
    }
    split_at_cuts(storage, scratch)?;
    if scratch.pieces.len() > max_edges {
        return Ok(false);
    }
    find_nodes(scratch)?;
    let Some(rewrite) = keep_boundary_runs(storage, scratch, tolerance)? else {
        return Ok(false);
    };
    if rewrite {
        if !join_runs(scratch, tolerance)? {
            return Ok(false);
        }
        core::mem::swap(&mut storage.edges, &mut scratch.edges);
        core::mem::swap(&mut storage.contours, &mut scratch.contours);
    }
    Ok(true)
}

/// Splits every edge at its cuts into `scratch.pieces`. Pieces that share a cut share its point
/// exactly, which is what lets them be joined afterwards.
fn split_at_cuts(
    storage: &OutlineStorage,
    scratch: &mut CrossingScratch,
) -> Result<(), BuildFailure> {
    let cuts = &scratch.cuts;
    scratch.order.clear();
    reserve(&mut scratch.order, cuts.len())?;
    scratch.order.extend(0..cuts.len() as u32);
    // Along the outline: by edge, then by parameter, which is below one.
    sort_by_key(&mut scratch.order, &mut scratch.keys, |cut| {
        let cut = cuts[cut as usize];
        f64::from(cut.edge) + f64::from(cut.parameter)
    })?;
    scratch.pieces.clear();
    scratch.spans.clear();
    scratch.piece_contours.clear();
    reserve(&mut scratch.pieces, storage.edges.len() + cuts.len())?;
    reserve(&mut scratch.spans, storage.edges.len() + cuts.len())?;
    reserve(&mut scratch.piece_contours, storage.contours.len())?;
    let mut next_cut = 0;
    for contour in &storage.contours {
        let first_piece = scratch.pieces.len();
        for edge_index in contour.clone() {
            let mut remaining = storage.edges[edge_index];
            let mut consumed = 0.0_f32;
            while let Some(&cut) = scratch.order.get(next_cut)
                && cuts[cut as usize].edge as usize == edge_index
            {
                next_cut += 1;
                let cut = cuts[cut as usize];
                // A meeting at a vertex is found from each edge that ends there.
                if (cut.point == remaining.start() && cut.parameter - consumed < SAME_CUT)
                    || (cut.point == remaining.end() && 1.0 - cut.parameter < SAME_CUT)
                {
                    continue;
                }
                let local = ((cut.parameter - consumed) / (1.0 - consumed)).clamp(0.0, 1.0);
                let (mut head, mut tail) = remaining.split(local);
                head.set_end(cut.point);
                tail.set_start(cut.point);
                scratch.pieces.push(head);
                scratch.spans.push(Span {
                    edge: edge_index as u32,
                    from: consumed,
                    to: cut.parameter,
                });
                consumed = cut.parameter;
                remaining = tail;
            }
            scratch.pieces.push(remaining);
            scratch.spans.push(Span {
                edge: edge_index as u32,
                from: consumed,
                to: 1.0,
            });
        }
        scratch
            .piece_contours
            .push(first_piece..scratch.pieces.len());
    }
    Ok(())
}

/// Numbers the points where more than one piece starts. Contours are closed, so as many pieces
/// end at a point as start there, and a point where two start is one where strands meet.
fn find_nodes(scratch: &mut CrossingScratch) -> Result<(), BuildFailure> {
    let pieces = &scratch.pieces;
    let start = |piece: u32| pieces[piece as usize].start();
    scratch.order.clear();
    reserve(&mut scratch.order, pieces.len())?;
    scratch.order.extend(0..pieces.len() as u32);
    sort_by_key(&mut scratch.order, &mut scratch.keys, |piece| {
        f64::from(start(piece).x)
    })?;
    scratch.nodes.clear();
    reserve(&mut scratch.nodes, pieces.len())?;
    scratch.nodes.resize(pieces.len(), NO_NODE);
    let mut column = 0;
    while column < pieces.len() {
        let x = start(scratch.order[column]).x;
        let mut column_end = column + 1;
        while column_end < pieces.len() && start(scratch.order[column_end]).x == x {
            column_end += 1;
        }
        let same_x = &mut scratch.order[column..column_end];
        sort_by_key(same_x, &mut scratch.keys, |piece| f64::from(start(piece).y))?;
        let mut first = 0;
        while first < same_x.len() {
            let y = start(same_x[first]).y;
            let mut end = first + 1;
            while end < same_x.len() && start(same_x[end]).y == y {
                end += 1;
            }
            if end - first > 1 {
                for &piece in &same_x[first..end] {
                    // Unique to the point: the position of its first piece in the order.
                    scratch.nodes[piece as usize] = (column + first) as u32;
                }
            }
            first = end;
        }
        column = column_end;
    }
    Ok(())
}

/// Collects the stretches that bound the fill into `scratch.runs`, each turned to have the fill
/// on its right. Returns whether the outline is to be rewritten from them, which it is when one
/// was dropped or they did not all have the fill on the same side, and `None` when the side of
/// a stretch could not be decided.
fn keep_boundary_runs(
    storage: &OutlineStorage,
    scratch: &mut CrossingScratch,
    tolerance: Tolerance,
) -> Result<Option<bool>, BuildFailure> {
    let pieces = &scratch.pieces;
    let nodes = &scratch.nodes;
    scratch.kept.clear();
    scratch.runs.clear();
    reserve(&mut scratch.kept, pieces.len())?;
    reserve(&mut scratch.runs, pieces.len())?;
    let mut dropped = false;
    let mut sides = [false; 2];
    for contour in &scratch.piece_contours {
        let length = contour.len();
        // A contour with a node is walked from one, so that no run wraps around its end.
        let offset = contour
            .clone()
            .position(|piece| nodes[piece] != NO_NODE)
            .unwrap_or(0);
        let piece_at = |step: usize| contour.start + (offset + step) % length;
        let mut step = 0;
        while step < length {
            let mut run_end = step + 1;
            while run_end < length && nodes[piece_at(run_end)] == NO_NODE {
                run_end += 1;
            }
            let side = fill_side(
                (step..run_end).map(|step| scratch.spans[piece_at(step)]),
                &storage.edges,
                tolerance,
            );
            let first_kept = scratch.kept.len();
            scratch
                .kept
                .extend((step..run_end).map(|step| pieces[piece_at(step)]));
            let start = nodes[piece_at(step)];
            let end = nodes[piece_at(run_end)];
            let run = &mut scratch.kept[first_kept..];
            match side {
                None => return Ok(None),
                Some(FillSide::Right) => {
                    sides[0] = true;
                    scratch.runs.push(Run {
                        pieces: first_kept..first_kept + run.len(),
                        start,
                        end,
                    });
                }
                Some(FillSide::Left) => {
                    sides[1] = true;
                    run.reverse();
                    for piece in &mut *run {
                        *piece = piece.reverse();
                    }
                    scratch.runs.push(Run {
                        pieces: first_kept..first_kept + run.len(),
                        start: end,
                        end: start,
                    });
                }
                Some(FillSide::Neither) => {
                    scratch.kept.truncate(first_kept);
                    dropped = true;
                }
            }
            step = run_end;
        }
    }
    // Stretches drawn on one another see the same fill, so they were turned the same way and
    // repeat each other piece for piece.
    for later in 1..scratch.runs.len() {
        let run = &scratch.runs[later];
        if run.start != NO_NODE
            && scratch.runs[..later].iter().any(|earlier| {
                earlier.start == run.start
                    && same_stretch(
                        &scratch.kept[earlier.pieces.clone()],
                        &scratch.kept[run.pieces.clone()],
                        tolerance,
                    )
            })
        {
            scratch.runs[later].start = DUPLICATE;
            dropped = true;
        }
    }
    // A whole contour that is a sliver is dropped where the loops are joined.
    dropped |= scratch
        .runs
        .iter()
        .any(|run| run.start == NO_NODE && is_sliver(&scratch.kept[run.pieces.clone()], tolerance));
    // Drawn the other way round throughout, an outline still bounds its fill consistently.
    Ok(Some(dropped || sides == [true; 2]))
}

/// Whether two runs that leave one node are one stretch drawn twice: each lies along the
/// other, to within a few times the distance the fill beside a run is sampled at. Pieces cut
/// from different curves that lie on one another agree only as far as their rounded control
/// points let them. Two strands that leave a crossing a hair from a corner enclose a sliver
/// that the samples beside them step over, so that both were found to bound the same fill,
/// which two runs between the same points and turned the same way cannot both do.
fn same_stretch(first: &[Edge], second: &[Edge], tolerance: Tolerance) -> bool {
    let lies_along = |run: &[Edge], other: &[Edge]| {
        run.iter().all(|&piece| {
            let piece = cubic_of(piece);
            [0.25, 0.5, 0.75, 1.0].into_iter().all(|t| {
                let point = curve_point(&piece, t);
                other
                    .iter()
                    .any(|&edge| parameter_at(&cubic_of(edge), point, tolerance.leaf).is_some())
            })
        })
    };
    first == second || lies_along(first, second) && lies_along(second, first)
}

/// Whether a loop is too thin to hold or to keep out anything a field can show: its mean
/// width, which is twice its area over its length, is under the sliver tolerance. A contour
/// that turns back on itself at a shallow angle leaves such a loop where its strands cross
/// again, and a field measured to it is drawn in towards a hole nothing can see.
fn is_sliver(edges: &[Edge], tolerance: Tolerance) -> bool {
    let (mut twice_area, mut length) = (0.0, 0.0);
    for &edge in edges {
        let curve = cubic_of(edge);
        let mut from = curve[0];
        for step in 1..=4 {
            let to = curve_point(&curve, 0.25 * f64::from(step));
            twice_area += from.cross(to);
            length += (to - from).length();
            from = to;
        }
    }
    twice_area.abs() < tolerance.sliver * length
}

/// Which side of a run the outline's non-zero fill lies on, sampled beside the middle of its
/// longest piece. The sample is taken on the edge as drawn, where it is exact, and not on the
/// piece, whose ends are rounded. `None` when a sample cannot be decided.
fn fill_side(
    run: impl Iterator<Item = Span>,
    outline: &[Edge],
    tolerance: Tolerance,
) -> Option<FillSide> {
    let mut length = 0.0;
    let mut middle = F64Point { x: 0.0, y: 0.0 };
    let mut tangent = middle;
    for span in run {
        let curve = cubic_of(outline[span.edge as usize]);
        let parameter = 0.5 * (f64::from(span.from) + f64::from(span.to));
        let span_tangent = curve_tangent(&curve, parameter) * f64::from(span.to - span.from);
        if span_tangent.length() > length {
            length = span_tangent.length();
            tangent = span_tangent;
            middle = curve_point(&curve, parameter);
        }
    }
    // A stretch of no length bounds nothing.
    if length == 0.0 {
        return Some(FillSide::Neither);
    }
    // Nearer than the piece is long, so a short piece is not sampled past its neighbours.
    let offset = tolerance.beside.min(0.25 * length) / length;
    let left = F64Point {
        x: -tangent.y * offset,
        y: tangent.x * offset,
    };
    Some(
        match (
            is_filled(outline, middle + left, tolerance)?,
            is_filled(outline, middle - left, tolerance)?,
        ) {
            (true, false) => FillSide::Left,
            (false, true) => FillSide::Right,
            _ => FillSide::Neither,
        },
    )
}

/// Joins the kept runs into closed loops in `scratch.edges`. Returns whether they closed.
fn join_runs(scratch: &mut CrossingScratch, tolerance: Tolerance) -> Result<bool, BuildFailure> {
    let runs = &scratch.runs;
    let kept = &scratch.kept;
    scratch.successors.clear();
    scratch.predecessors.clear();
    reserve(&mut scratch.successors, runs.len())?;
    reserve(&mut scratch.predecessors, runs.len())?;
    scratch.predecessors.resize(runs.len(), UNCLAIMED);
    for (index, run) in runs.iter().enumerate() {
        let mut successor = index;
        if run.start != DUPLICATE && run.start != NO_NODE {
            // The fill is on the right, so the region this run bounds continues along the
            // first run that leaves the node counter-clockwise of the way back.
            let back = offset_along(&cubic_of(kept[run.pieces.end - 1]), 1.0, 0.0, tolerance);
            let mut least_turn = f64::INFINITY;
            for (candidate_index, candidate) in runs.iter().enumerate() {
                if candidate.start != run.end {
                    continue;
                }
                let ahead =
                    offset_along(&cubic_of(kept[candidate.pieces.start]), 0.0, 1.0, tolerance);
                let turn = counter_clockwise_turn(back, ahead);
                if turn < least_turn {
                    least_turn = turn;
                    successor = candidate_index;
                }
            }
            if least_turn == f64::INFINITY || scratch.predecessors[successor] != UNCLAIMED {
                return Ok(false);
            }
            scratch.predecessors[successor] = index as u32;
        }
        scratch.successors.push(successor as u32);
    }

    scratch.edges.clear();
    scratch.contours.clear();
    reserve(&mut scratch.edges, kept.len())?;
    reserve(&mut scratch.contours, runs.len())?;
    for start in 0..runs.len() {
        if runs[start].start == DUPLICATE || scratch.successors[start] == VISITED {
            continue;
        }
        let first_edge = scratch.edges.len();
        let mut run = start;
        // Every run follows exactly one run, so the walk returns to where it began.
        while scratch.successors[run] != VISITED {
            scratch
                .edges
                .extend_from_slice(&kept[runs[run].pieces.clone()]);
            run = core::mem::replace(&mut scratch.successors[run], VISITED) as usize;
        }
        if is_sliver(&scratch.edges[first_edge..], tolerance) {
            scratch.edges.truncate(first_edge);
        } else {
            scratch.contours.push(first_edge..scratch.edges.len());
        }
    }
    Ok(true)
}

/// How far `ahead` lies counter-clockwise of `back`, as a number that grows with the angle from just
/// above zero to four for a full turn.
fn counter_clockwise_turn(back: F64Point, ahead: F64Point) -> f64 {
    let cosine = back.dot(ahead) / (back.length() * ahead.length());
    if back.cross(ahead) > 0.0 {
        1.0 - cosine
    } else {
        3.0 + cosine
    }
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

/// Collects every point where a strand meets the inside of an edge. Returns whether the search
/// accounted for every pair of edges.
fn find_cuts(
    storage: &OutlineStorage,
    tolerance: Tolerance,
    scratch: &mut CrossingScratch,
) -> Result<bool, BuildFailure> {
    let edges = &storage.edges;
    scratch.cuts.clear();
    scratch.boxes.clear();
    scratch.order.clear();
    reserve(&mut scratch.boxes, edges.len())?;
    reserve(&mut scratch.order, edges.len())?;
    for (index, &edge) in edges.iter().enumerate() {
        scratch.boxes.push(edge_box(edge));
        // `OutlineSink` bounds the edge count far below `u32::MAX`.
        scratch.order.push(index as u32);
        if let Edge::Cubic { points, .. } = edge
            && let Some(crossing) = self_crossing(&points.map(F64Point::from), tolerance)
        {
            let point = round(crossing.point);
            push_cut(
                &mut scratch.cuts,
                index,
                crossing.first_parameter,
                point,
                false,
            )?;
            push_cut(
                &mut scratch.cuts,
                index,
                crossing.second_parameter,
                point,
                false,
            )?;
        }
    }
    let boxes = &scratch.boxes;
    sort_by_key(&mut scratch.order, &mut scratch.keys, |edge| {
        f64::from(boxes[edge as usize].min_x)
    })?;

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
            let pair = [swept as usize, candidate as usize];
            let [first, second] = pair.map(|edge| edges[edge]);
            // One drawn on the other: they split nowhere and are told apart as whole pieces.
            if first == second || first == second.reverse() {
                continue;
            }
            let search = match (first, second) {
                (Edge::Line { points: a, .. }, Edge::Line { points: b, .. }) => {
                    line_crossings(a.map(F64Point::from), b.map(F64Point::from), tolerance)
                }
                (a, b) => {
                    let (a, b) = (cubic_of(a), cubic_of(b));
                    let search = pair_crossings(&a, &b, tolerance);
                    if search.exhaustive {
                        search
                    } else {
                        shared_stretch(&a, &b, tolerance)
                    }
                }
            };
            if !search.exhaustive {
                return Ok(false);
            }
            for crossing in &search.crossings[..search.count] {
                let vertex = |edge: Edge| {
                    [edge.start(), edge.end()].into_iter().find(|&vertex| {
                        (F64Point::from(vertex) - crossing.point).length() <= tolerance.coincident
                    })
                };
                // A meeting at a vertex takes the vertex as its point, so that the edge that
                // is cut there joins the edges that end there.
                let (point, cut) = match (vertex(first), vertex(second)) {
                    (None, None) => (round(crossing.point), [true, true]),
                    (Some(vertex), None) => (vertex, [false, true]),
                    (None, Some(vertex)) => (vertex, [true, false]),
                    (Some(first_vertex), Some(second_vertex)) if first_vertex == second_vertex => {
                        continue;
                    }
                    // Two vertices a hair apart: no single point joins both strands.
                    _ => return Ok(false),
                };
                let parameters = [crossing.first_parameter, crossing.second_parameter];
                for side in 0..2 {
                    if cut[side] {
                        let at_vertex = cut != [true; 2];
                        push_cut(
                            &mut scratch.cuts,
                            pair[side],
                            parameters[side],
                            point,
                            at_vertex,
                        )?;
                    }
                }
            }
            // A vertex of one that the other only touches: the strands do not cross there, so
            // the search above, which keeps transversal roots, does not see it, and the fill
            // beside the touched edge still changes at that point.
            if !matches!((first, second), (Edge::Line { .. }, Edge::Line { .. })) {
                for side in 0..2 {
                    let (touched, other) = (pair[side], [second, first][side]);
                    let (edge, bounds) = (edges[touched], boxes[touched]);
                    for vertex in [other.start(), other.end()] {
                        if vertex == edge.start()
                            || vertex == edge.end()
                            || vertex.x < bounds.min_x
                            || vertex.x > bounds.max_x
                            || vertex.y < bounds.min_y
                            || vertex.y > bounds.max_y
                        {
                            continue;
                        }
                        let slack = f64::from(SAME_CUT);
                        if let Some(parameter) =
                            parameter_at(&cubic_of(edge), vertex.into(), tolerance.coincident)
                            && slack < parameter
                            && parameter < 1.0 - slack
                        {
                            push_cut(&mut scratch.cuts, touched, parameter, vertex, true)?;
                        }
                    }
                }
            }
        }
    }
    merge_cuts(scratch, tolerance)?;
    Ok(true)
}

/// Gives cuts within a hair of one another one point. A strand that crosses two edges where
/// they meet or lie on one another is cut once for each, at points found separately that differ
/// in their last bits, and pieces join only at points that are equal. A cut at a vertex keeps
/// its point, since the edges that end there cannot move.
fn merge_cuts(scratch: &mut CrossingScratch, tolerance: Tolerance) -> Result<(), BuildFailure> {
    let cuts = &mut scratch.cuts;
    scratch.order.clear();
    reserve(&mut scratch.order, cuts.len())?;
    scratch.order.extend(0..cuts.len() as u32);
    sort_by_key(&mut scratch.order, &mut scratch.keys, |cut| {
        f64::from(cuts[cut as usize].point.x)
    })?;
    let order = &scratch.order;
    // Vertices first, so that a cut beside both a vertex and another cut goes to the vertex.
    for to_vertex in [true, false] {
        for position in 0..order.len() {
            let anchor = cuts[order[position] as usize];
            if anchor.at_vertex != to_vertex {
                continue;
            }
            // Whether the cut at `index` is still within reach along x, after taking the
            // anchor's point if it is within reach altogether.
            let mut merge = |index: usize| {
                let other = &mut cuts[order[index] as usize];
                let gap = F64Point::from(other.point) - F64Point::from(anchor.point);
                if !other.at_vertex && gap.length() <= tolerance.coincident {
                    other.point = anchor.point;
                    other.at_vertex = to_vertex;
                }
                gap.x.abs() <= tolerance.coincident
            };
            let mut index = position;
            while index > 0 && merge(index - 1) {
                index -= 1;
            }
            index = position + 1;
            while index < order.len() && merge(index) {
                index += 1;
            }
        }
    }
    Ok(())
}

fn push_cut(
    cuts: &mut Vec<Cut>,
    edge: usize,
    parameter: f64,
    point: Point,
    at_vertex: bool,
) -> Result<(), BuildFailure> {
    cuts.try_reserve(1).map_err(|_| BuildFailure::Allocation)?;
    cuts.push(Cut {
        edge: edge as u32,
        // Strictly inside the edge even where rounding would reach its end.
        parameter: (parameter as f32).clamp(f32::EPSILON, 1.0 - f32::EPSILON),
        point,
        at_vertex,
    });
    Ok(())
}

fn round(point: F64Point) -> Point {
    Point::new(point.x as f32, point.y as f32)
}

/// Where a cubic passes twice through one point, if it does so inside itself.
///
/// With the curve as `a t^3 + b t^2 + c t + d`, two parameters that give one point have the sum
/// `(c x a) / (a x b)` and, with `u = (b x c) / (a x b)`, the product `sum^2 - u`.
fn self_crossing(curve: &Curve, tolerance: Tolerance) -> Option<Crossing> {
    let a = curve[3] - curve[0] + (curve[1] - curve[2]) * 3.0;
    let b = (curve[0] - curve[1] * 2.0 + curve[2]) * 3.0;
    let c = (curve[1] - curve[0]) * 3.0;
    let turn = a.cross(b);
    if turn == 0.0 {
        return None;
    }
    let sum = c.cross(a) / turn;
    let product = sum * sum - b.cross(c) / turn;
    let discriminant = sum * sum - 4.0 * product;
    if discriminant.is_nan() || discriminant <= 0.0 {
        return None;
    }
    let first_parameter = 0.5 * (sum - discriminant.sqrt());
    let second_parameter = 0.5 * (sum + discriminant.sqrt());
    let point = curve_point(curve, first_parameter);
    (first_parameter >= 0.0
        && second_parameter <= 1.0
        && (curve_point(curve, second_parameter) - point).length() <= tolerance.leaf)
        .then_some(Crossing {
            first_parameter,
            second_parameter,
            point,
        })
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

/// Whether `other` lies wholly to one side of the strip along `curve`'s chord that holds
/// `curve`. Boxes alone cannot part two curves that leave a point at a shallow angle until
/// they are far smaller than the gap between them.
fn beside_strip(curve: &Curve, other: &Curve) -> bool {
    let chord = curve[3] - curve[0];
    let across = |point: F64Point| chord.cross(point - curve[0]);
    let [first, second] = [across(curve[1]), across(curve[2])];
    let (low, high) = (first.min(second).min(0.0), first.max(second).max(0.0));
    let sides = other.map(across);
    sides.iter().all(|&side| side > high) || sides.iter().all(|&side| side < low)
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

/// Where two curves meet that lie on one another for a stretch, which the search cannot end on:
/// every box along the stretch holds both.
///
/// Two polynomial curves share a stretch only as parts of one curve, with their parameters in
/// a linear relation. The stretch ends where one of the curves does, so each end of one is
/// looked for on the other, and two ends found give the relation, which is then checked in
/// between. The curves meet at those ends, as two straight edges on one line do, and wherever
/// what is left of one crosses what is left of the other. Not exhaustive when the curves share
/// no stretch, so that the pair is one the search gave up on for another reason.
fn shared_stretch(first: &Curve, second: &Curve, tolerance: Tolerance) -> PairCrossings {
    let mut found = PairCrossings {
        crossings: [Crossing {
            first_parameter: 0.0,
            second_parameter: 0.0,
            point: F64Point { x: 0.0, y: 0.0 },
        }; MAX_PAIR_CROSSINGS],
        count: 0,
        exhaustive: false,
    };
    for (index, end) in [0.0, 1.0].into_iter().enumerate() {
        let point = second[3 * index];
        if let Some(first_parameter) = parameter_at(first, point, tolerance.coincident) {
            found.crossings[found.count] = Crossing {
                first_parameter,
                second_parameter: end,
                point,
            };
            found.count += 1;
        }
        let point = first[3 * index];
        if let Some(second_parameter) = parameter_at(second, point, tolerance.coincident) {
            found.crossings[found.count] = Crossing {
                first_parameter: end,
                second_parameter,
                point,
            };
            found.count += 1;
        }
    }
    let ends = &found.crossings[..found.count];
    let by_first = |a: &&Crossing, b: &&Crossing| a.first_parameter.total_cmp(&b.first_parameter);
    let (Some(&from), Some(&to)) = (ends.iter().min_by(by_first), ends.iter().max_by(by_first))
    else {
        return found;
    };
    let first_span = to.first_parameter - from.first_parameter;
    let second_span = to.second_parameter - from.second_parameter;
    if first_span <= f64::from(SAME_CUT)
        || second_span.abs() <= f64::from(SAME_CUT)
        || [0.25, 0.5, 0.75].into_iter().any(|step| {
            (curve_point(first, from.first_parameter + step * first_span)
                - curve_point(second, from.second_parameter + step * second_span))
            .length()
                > tolerance.coincident
        })
    {
        return found;
    }
    found.exhaustive = true;
    let second_ends = [
        from.second_parameter.min(to.second_parameter),
        from.second_parameter.max(to.second_parameter),
    ];
    let outside = |low: f64, high: f64| [[0.0, low], [high, 1.0]];
    for first_rest in outside(from.first_parameter, to.first_parameter) {
        for second_rest in outside(second_ends[0], second_ends[1]) {
            if first_rest[1] - first_rest[0] <= f64::from(SAME_CUT)
                || second_rest[1] - second_rest[0] <= f64::from(SAME_CUT)
            {
                continue;
            }
            let search = pair_crossings(
                &part(first, first_rest),
                &part(second, second_rest),
                tolerance,
            );
            found.exhaustive &=
                search.exhaustive && found.count + search.count <= MAX_PAIR_CROSSINGS;
            if !found.exhaustive {
                return found;
            }
            for crossing in &search.crossings[..search.count] {
                found.crossings[found.count] = Crossing {
                    first_parameter: first_rest[0]
                        + crossing.first_parameter * (first_rest[1] - first_rest[0]),
                    second_parameter: second_rest[0]
                        + crossing.second_parameter * (second_rest[1] - second_rest[0]),
                    point: crossing.point,
                };
                found.count += 1;
            }
        }
    }
    found
}

/// The parameter at which `curve` passes `point` no farther than `within`, if it does: a root
/// of either coordinate, or failing those the middle, brought onto the nearest point of the
/// curve.
fn parameter_at(curve: &Curve, point: F64Point, within: f64) -> Option<f64> {
    let a = curve[3] - curve[0] + (curve[1] - curve[2]) * 3.0;
    let b = (curve[0] - curve[1] * 2.0 + curve[2]) * 3.0;
    let c = (curve[1] - curve[0]) * 3.0;
    let d = curve[0] - point;
    let roots = solve_cubic(a.x, b.x, c.x, d.x)
        .into_iter()
        .chain(solve_cubic(a.y, b.y, c.y, d.y))
        .chain([Some(0.5)]);
    for mut t in roots.flatten() {
        for _ in 0..2 {
            let tangent = curve_tangent(curve, t);
            let speed = tangent.dot(tangent);
            if speed > 0.0 {
                t -= (curve_point(curve, t) - point).dot(tangent) / speed;
            }
        }
        let t = t.clamp(0.0, 1.0);
        if (curve_point(curve, t) - point).length() <= within {
            return Some(t);
        }
    }
    None
}

/// The stretch of `curve` between two parameters, as a curve of its own.
fn part(curve: &Curve, [from, to]: [f64; 2]) -> Curve {
    let split = |curve: &Curve, t: f64| {
        let mix = |a: F64Point, b: F64Point| a + (b - a) * t;
        let a = mix(curve[0], curve[1]);
        let b = mix(curve[1], curve[2]);
        let c = mix(curve[2], curve[3]);
        let d = mix(a, b);
        let e = mix(b, c);
        let middle = mix(d, e);
        ([curve[0], a, d, middle], [middle, e, c, curve[3]])
    };
    let head = if to < 1.0 { split(curve, to).0 } else { *curve };
    if from > 0.0 {
        split(&head, from / to).1
    } else {
        head
    }
}

/// Where two straight edges meet, solved exactly: most outlines are largely straight, and
/// edges that lie along each other would otherwise cost the whole search budget. Edges on one
/// line meet at each end of one that lies inside the other.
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
    // An end that lies on the other edge's end counts as that end.
    let inside = |parameter: f64, length: f64| {
        let slack = tolerance.coincident / length;
        slack < parameter && parameter < 1.0 - slack
    };
    if determinant.abs() <= MIN_RAY_SINE * first_length * second_length {
        if gap.cross(first_direction).abs() <= tolerance.coincident * first_length {
            for end in 0..2 {
                let on_first =
                    (second[end] - first[0]).dot(first_direction) / (first_length * first_length);
                if inside(on_first, first_length) {
                    found.crossings[found.count] = Crossing {
                        first_parameter: on_first,
                        second_parameter: end as f64,
                        point: second[end],
                    };
                    found.count += 1;
                }
                let on_second = (first[end] - second[0]).dot(second_direction)
                    / (second_length * second_length);
                if inside(on_second, second_length) {
                    found.crossings[found.count] = Crossing {
                        first_parameter: end as f64,
                        second_parameter: on_second,
                        point: first[end],
                    };
                    found.count += 1;
                }
            }
        }
        return found;
    }
    let first_parameter = gap.cross(second_direction) / determinant;
    let second_parameter = gap.cross(first_direction) / determinant;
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
        if a[0] > b[2]
            || b[0] > a[2]
            || a[1] > b[3]
            || b[1] > a[3]
            || beside_strip(first, second)
            || beside_strip(second, first)
        {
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
        if (across[3] - ray_level).abs() <= tolerance.on_ray {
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

    fn square(sink: &mut OutlineSink<'_>, x: f32, y: f32, size: f32) {
        polygon(
            sink,
            &[(x, y), (x + size, y), (x + size, y + size), (x, y + size)],
        );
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

    struct Traced {
        before: Vec<Edge>,
        after: OutlineStorage,
        resolved: bool,
    }

    impl Traced {
        fn of(draw: impl FnOnce(&mut OutlineSink<'_>)) -> Self {
            let mut after = outline(draw);
            let before = after.edges.clone();
            let resolved =
                trace_fill_boundary(&mut after, &mut CrossingScratch::default(), EM, MAX_EDGES)
                    .expect("trace");
            Self {
                before,
                after,
                resolved,
            }
        }

        fn is_as_drawn(&self) -> bool {
            self.after.edges == self.before
        }

        /// The vertices of every loop, each loop from its lowest-then-leftmost vertex and the
        /// loops in that order too, so that where a walk happened to start does not matter.
        fn loops(&self) -> Vec<Vec<(f32, f32)>> {
            let mut loops: Vec<Vec<(f32, f32)>> = self
                .after
                .contours
                .iter()
                .map(|contour| {
                    let mut vertices: Vec<(f32, f32)> = self.after.edges[contour.clone()]
                        .iter()
                        .map(|edge| (edge.start().x, edge.start().y))
                        .collect();
                    let first = (0..vertices.len())
                        .min_by(|&a, &b| {
                            (vertices[a].1, vertices[a].0)
                                .partial_cmp(&(vertices[b].1, vertices[b].0))
                                .expect("finite")
                        })
                        .expect("vertex");
                    vertices.rotate_left(first);
                    vertices
                })
                .collect();
            loops.sort_by(|a, b| {
                (a[0].1, a[0].0)
                    .partial_cmp(&(b[0].1, b[0].0))
                    .expect("finite")
            });
            loops
        }

        /// What the kernel relies on: every loop is closed, the fill is the one that was drawn,
        /// every point of it is wound once clockwise, and tracing the result again changes nothing.
        fn assert_bounds_the_drawn_fill(&self) {
            for contour in &self.after.contours {
                let edges = &self.after.edges[contour.clone()];
                for (index, edge) in edges.iter().enumerate() {
                    assert_eq!(edge.end(), edges[(index + 1) % edges.len()].start());
                }
            }
            let tolerance = Tolerance::new(EM);
            // Off the integer grid every fixture is drawn on, so no vertex meets a ray.
            for row in 0..96 {
                for column in 0..96 {
                    let point = F64Point {
                        x: -20.37 + 5.13 * f64::from(column),
                        y: -20.61 + 5.13 * f64::from(row),
                    };
                    let drawn = winding_number(&self.before, point, false, tolerance).expect("ray");
                    let traced =
                        winding_number(&self.after.edges, point, false, tolerance).expect("ray");
                    assert_eq!(
                        -i32::from(drawn != 0),
                        traced,
                        "winding number at ({}, {})",
                        point.x,
                        point.y
                    );
                }
            }
            let mut again = OutlineStorage {
                edges: self.after.edges.clone(),
                contours: self.after.contours.clone(),
            };
            trace_fill_boundary(&mut again, &mut CrossingScratch::default(), EM, MAX_EDGES)
                .expect("trace");
            assert_eq!(again.edges, self.after.edges);
        }
    }

    #[test]
    fn an_outline_that_bounds_its_fill_on_one_side_is_left_as_drawn() {
        let drawings: [fn(&mut OutlineSink<'_>); 2] = [
            // A counter inside its outline.
            |sink| {
                square(sink, 0.0, 0.0, 200.0);
                polygon(
                    sink,
                    &[(50.0, 50.0), (50.0, 150.0), (150.0, 150.0), (150.0, 50.0)],
                );
            },
            // Two squares that touch at a corner.
            |sink| {
                square(sink, 0.0, 0.0, 100.0);
                square(sink, 100.0, 100.0, 100.0);
            },
        ];
        for draw in drawings {
            assert!(Traced::of(draw).is_as_drawn());
        }
    }

    #[test]
    fn contours_drawn_opposite_ways_are_turned_the_same_way() {
        // Apart, and both filled: the kernel takes the side of an edge for inside or outside,
        // so it needs the fill on one side of all of them.
        let apart = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 100.0);
            polygon(
                sink,
                &[(200.0, 0.0), (200.0, 100.0), (300.0, 100.0), (300.0, 0.0)],
            );
        });
        apart.assert_bounds_the_drawn_fill();
        assert_eq!(
            apart.loops(),
            [
                alloc::vec![(0.0, 0.0), (0.0, 100.0), (100.0, 100.0), (100.0, 0.0)],
                alloc::vec![(200.0, 0.0), (200.0, 100.0), (300.0, 100.0), (300.0, 0.0)],
            ]
        );

        // A clockwise square straddling a counter-clockwise one: what they share is a hole, what
        // they do not is filled, and all four half-edges at each crossing bound the fill.
        let straddling = Traced::of(|sink| {
            polygon(
                sink,
                &[(0.0, 0.0), (0.0, 200.0), (200.0, 200.0), (200.0, 0.0)],
            );
            square(sink, 100.0, 100.0, 200.0);
        });
        straddling.assert_bounds_the_drawn_fill();
        assert_eq!(straddling.after.contours.len(), 2);

        // A bowtie: its lobes turn opposite ways and become two loops that touch.
        let bowtie = Traced::of(|sink| {
            polygon(
                sink,
                &[(0.0, 0.0), (200.0, 200.0), (200.0, 0.0), (0.0, 200.0)],
            )
        });
        bowtie.assert_bounds_the_drawn_fill();
        assert_eq!(
            bowtie.loops(),
            [
                alloc::vec![(0.0, 0.0), (0.0, 200.0), (100.0, 100.0)],
                alloc::vec![(200.0, 0.0), (100.0, 100.0), (200.0, 200.0)],
            ]
        );
    }

    #[test]
    fn a_contour_crossing_itself_in_the_fill_sheds_the_loop() {
        // A diagonal stroke overshoots into the bar it stands on and doubles back.
        let traced = Traced::of(|sink| {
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
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(
            traced.loops(),
            [[
                (100.0, 0.0),
                (100.0, 110.0),
                (410.0, 640.0),
                (590.0, 640.0),
                (240.0, 115.0),
                (650.0, 115.0),
                (650.0, 0.0)
            ]]
        );
    }

    #[test]
    fn overlapping_contours_become_the_boundary_of_their_union() {
        let traced = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 200.0);
            square(sink, 100.0, 100.0, 200.0);
        });
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(
            traced.loops(),
            [[
                (0.0, 0.0),
                (0.0, 200.0),
                (100.0, 200.0),
                (100.0, 300.0),
                (300.0, 300.0),
                (300.0, 100.0),
                (200.0, 100.0),
                (200.0, 0.0)
            ]]
        );
    }

    #[test]
    fn a_contour_inside_the_fill_is_dropped() {
        let traced = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 200.0);
            square(sink, 50.0, 50.0, 100.0);
        });
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(
            traced.loops(),
            [[(0.0, 0.0), (0.0, 200.0), (200.0, 200.0), (200.0, 0.0)]]
        );
    }

    #[test]
    fn a_strand_crossing_at_its_own_vertex_is_joined_there() {
        // The second contour leaves the square through (200, 100), a vertex of its own that
        // lies on the square's edge. It arrives there once straight and once along a curve
        // that ends tangent to that edge.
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
            let traced = Traced::of(|sink| {
                square(sink, 0.0, 0.0, 200.0);
                arrive(sink);
                sink.line_to(300.0, 100.0);
                sink.line_to(300.0, 300.0);
                sink.line_to(150.0, 300.0);
                sink.close();
            });
            traced.assert_bounds_the_drawn_fill();
            let loops = traced.loops();
            assert_eq!(loops.len(), 1);
            assert_eq!(
                loops[0][loops[0].len() - 5..],
                [
                    (150.0, 300.0),
                    (300.0, 300.0),
                    (300.0, 100.0),
                    (200.0, 100.0),
                    (200.0, 0.0),
                ]
            );
        }
    }

    #[test]
    fn contours_that_share_a_stretch_of_one_line_are_joined_along_it() {
        // Abutting: the shared side has the fill on both sides and goes.
        let abutting = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 100.0);
            polygon(
                sink,
                &[(100.0, 0.0), (300.0, 0.0), (300.0, 50.0), (100.0, 50.0)],
            );
        });
        abutting.assert_bounds_the_drawn_fill();
        assert_eq!(
            abutting.loops(),
            [[
                (0.0, 0.0),
                (0.0, 100.0),
                (100.0, 100.0),
                (100.0, 50.0),
                (300.0, 50.0),
                (300.0, 0.0),
                (100.0, 0.0)
            ]]
        );

        // Overlapping with their top sides on one line: where both run, one is kept.
        let overlapping = Traced::of(|sink| {
            polygon(
                sink,
                &[(0.0, 0.0), (200.0, 0.0), (200.0, 100.0), (0.0, 100.0)],
            );
            polygon(
                sink,
                &[(100.0, 50.0), (300.0, 50.0), (300.0, 100.0), (100.0, 100.0)],
            );
        });
        overlapping.assert_bounds_the_drawn_fill();
        assert_eq!(
            overlapping.loops(),
            [[
                (0.0, 0.0),
                (0.0, 100.0),
                (100.0, 100.0),
                (200.0, 100.0),
                (300.0, 100.0),
                (300.0, 50.0),
                (200.0, 50.0),
                (200.0, 0.0)
            ]]
        );
    }

    #[test]
    fn a_contour_drawn_twice_is_kept_once() {
        let traced = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 200.0);
            polygon(
                sink,
                &[(200.0, 0.0), (200.0, 200.0), (0.0, 200.0), (0.0, 0.0)],
            );
        });
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(
            traced.loops(),
            [[(0.0, 0.0), (0.0, 200.0), (200.0, 200.0), (200.0, 0.0)]]
        );
    }

    #[test]
    fn a_bar_through_a_quadratic_ring_is_joined_where_lines_meet_curves() {
        // The shape of a slashed "O": the bar crosses the ring's outline and its counter twice each.
        let traced = Traced::of(|sink| {
            quadratic_disc(sink, 150.0, 150.0, 140.0);
            quadratic_disc(sink, 150.0, 150.0, -90.0);
            polygon(
                sink,
                &[(-10.0, 20.0), (30.0, -10.0), (290.0, 280.0), (250.0, 310.0)],
            );
        });
        traced.assert_bounds_the_drawn_fill();
        // The outer boundary and the two halves of the counter.
        assert_eq!(traced.after.contours.len(), 3);
    }

    #[test]
    fn overlapping_cubic_discs_are_joined_where_cubics_meet() {
        let traced = Traced::of(|sink| {
            cubic_disc(sink, 100.0, 150.0, 90.0);
            cubic_disc(sink, 190.0, 150.0, 90.0);
        });
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(traced.after.contours.len(), 1);
    }

    #[test]
    fn a_loop_turning_against_its_counter_inside_the_fill_is_dropped() {
        // The counter runs clockwise and crosses itself at (140, 60); the loop it sheds runs
        // counter-clockwise inside the surrounding fill, where the winding number is two.
        let traced = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 200.0);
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
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(
            traced.loops(),
            [
                alloc::vec![(0.0, 0.0), (0.0, 200.0), (200.0, 200.0), (200.0, 0.0)],
                alloc::vec![(60.0, 60.0), (140.0, 60.0), (140.0, 140.0), (60.0, 140.0)],
            ]
        );
    }

    #[test]
    fn a_cubic_that_crosses_itself_inside_the_fill_sheds_its_loop() {
        // The cubic is symmetric about x = 500 and crosses itself there; the box covers the
        // crossing and the loop above it only in part, so the loop's upper arc still bounds the
        // fill.
        let cubic: fn(&mut OutlineSink<'_>) = |sink| {
            sink.move_to(100.0, 100.0);
            sink.cubic_to(1300.0, 900.0, -300.0, 900.0, 900.0, 100.0);
            sink.close();
        };
        let crossing = self_crossing(&cubic_of(outline(cubic).edges[0]), Tolerance::new(EM))
            .expect("the cubic crosses itself");
        assert!((crossing.point.x - 500.0).abs() < 1.0e-6);
        assert!((crossing.first_parameter + crossing.second_parameter - 1.0).abs() < 1.0e-9);
        assert!(crossing.first_parameter > 0.0 && crossing.first_parameter < 0.5);

        // Alone, the loop and the body are both filled, and turn opposite ways.
        let alone = Traced::of(cubic);
        alone.assert_bounds_the_drawn_fill();
        assert_eq!(alone.after.contours.len(), 2);

        let traced = Traced::of(|sink| {
            cubic(sink);
            polygon(
                sink,
                &[(300.0, 50.0), (700.0, 50.0), (700.0, 450.0), (300.0, 450.0)],
            );
        });
        assert!(!traced.is_as_drawn());
        traced.assert_bounds_the_drawn_fill();
    }

    #[test]
    fn contours_that_share_a_stretch_of_one_curve_are_joined_along_it() {
        // The quadratic from (0, 0) around (400, 0) to (400, 400) and its second half, which
        // starts at (300, 100): one curve, drawn in part twice.
        let whole: fn(&mut OutlineSink<'_>) = |sink| {
            sink.move_to(0.0, 0.0);
            sink.quad_to(400.0, 0.0, 400.0, 400.0);
            sink.line_to(0.0, 400.0);
            sink.close();
        };

        // Abutting across the curve: the shared half has the fill on both sides and goes.
        let abutting = Traced::of(|sink| {
            whole(sink);
            sink.move_to(300.0, 100.0);
            sink.quad_to(400.0, 200.0, 400.0, 400.0);
            sink.line_to(600.0, 400.0);
            sink.line_to(600.0, 100.0);
            sink.close();
        });
        assert!(abutting.resolved);
        abutting.assert_bounds_the_drawn_fill();
        assert_eq!(
            abutting.loops(),
            [[
                (0.0, 0.0),
                (0.0, 400.0),
                (400.0, 400.0),
                (600.0, 400.0),
                (600.0, 100.0),
                (300.0, 100.0)
            ]]
        );

        // Inside, drawn the same way and then the other way: of the shared half one is kept,
        // or the part cuts a hole whose edge it is.
        let inside = Traced::of(|sink| {
            whole(sink);
            sink.move_to(300.0, 100.0);
            sink.quad_to(400.0, 200.0, 400.0, 400.0);
            sink.line_to(100.0, 300.0);
            sink.close();
        });
        assert!(inside.resolved);
        inside.assert_bounds_the_drawn_fill();
        assert_eq!(
            inside.loops(),
            [[(0.0, 0.0), (0.0, 400.0), (400.0, 400.0), (300.0, 100.0)]]
        );
        let hole = Traced::of(|sink| {
            whole(sink);
            sink.move_to(400.0, 400.0);
            sink.quad_to(400.0, 200.0, 300.0, 100.0);
            sink.line_to(100.0, 300.0);
            sink.close();
        });
        assert!(hole.resolved);
        hole.assert_bounds_the_drawn_fill();
        assert_eq!(
            hole.loops(),
            [[
                (0.0, 0.0),
                (0.0, 400.0),
                (400.0, 400.0),
                (100.0, 300.0),
                (300.0, 100.0)
            ]]
        );

        // A cubic and a part of it that overhangs neither end, and the same part as the
        // cubic a quadratic is when its degree is raised.
        let cubic = Traced::of(|sink| {
            sink.move_to(0.0, 0.0);
            sink.cubic_to(160.0, 0.0, 320.0, 160.0, 320.0, 480.0);
            sink.line_to(0.0, 480.0);
            sink.close();
            sink.move_to(220.0, 120.0);
            sink.cubic_to(280.0, 200.0, 320.0, 320.0, 320.0, 480.0);
            sink.line_to(600.0, 480.0);
            sink.line_to(600.0, 120.0);
            sink.close();
        });
        assert!(cubic.resolved);
        cubic.assert_bounds_the_drawn_fill();
        assert_eq!(cubic.after.contours.len(), 1);
        assert_eq!(cubic.after.edges.len(), 6);
        let raised = Traced::of(|sink| {
            sink.move_to(0.0, 0.0);
            sink.quad_to(480.0, 0.0, 480.0, 480.0);
            sink.line_to(0.0, 480.0);
            sink.close();
            sink.move_to(360.0, 120.0);
            sink.cubic_to(440.0, 200.0, 480.0, 320.0, 480.0, 480.0);
            sink.line_to(720.0, 480.0);
            sink.line_to(720.0, 120.0);
            sink.close();
        });
        assert!(raised.resolved);
        raised.assert_bounds_the_drawn_fill();
        assert_eq!(raised.after.contours.len(), 1);
    }

    #[test]
    fn curves_a_hair_apart_are_left_as_drawn_and_said_to_be() {
        // Two curves between the same ends whose controls differ by a thousandth of a unit:
        // not one curve, and nowhere far enough apart to be told from one.
        let traced = Traced::of(|sink| {
            sink.move_to(0.0, 0.0);
            sink.quad_to(400.0, 0.0, 400.0, 400.0);
            sink.line_to(0.0, 400.0);
            sink.close();
            sink.move_to(0.0, 0.0);
            sink.quad_to(400.0, 0.001, 400.0, 400.0);
            sink.line_to(600.0, 400.0);
            sink.line_to(600.0, 0.0);
            sink.close();
        });
        assert!(!traced.resolved);
        assert!(traced.is_as_drawn());
        assert!(Traced::of(|sink| square(sink, 0.0, 0.0, 100.0)).resolved);
    }

    #[test]
    fn a_sliver_between_strands_that_part_at_a_shallow_angle_is_dropped() {
        // Source Serif's variable breve: the contour runs out to a point, back along a line to
        // (309, 720) and leaves it on a curve under two degrees off that line, which it crosses
        // again four units on. The lens between them is three hundredths of a unit wide.
        let traced = Traced::of(|sink| {
            square(sink, 0.0, 500.0, 500.0);
            sink.move_to(293.0, 681.0);
            sink.line_to(244.0, 718.0);
            sink.line_to(309.0, 720.0);
            sink.quad_to(286.0, 720.0, 264.0, 704.0);
            sink.quad_to(242.0, 688.0, 228.0, 662.0);
            sink.close();
        });
        assert!(traced.resolved);
        traced.assert_bounds_the_drawn_fill();
        let tolerance = Tolerance::new(EM);
        for contour in &traced.after.contours {
            assert!(!is_sliver(&traced.after.edges[contour.clone()], tolerance));
        }
        // A contour that is a sliver as drawn goes too, and a thin one that is not stays.
        let drawn = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 100.0);
            polygon(sink, &[(200.0, 0.0), (300.0, 0.03), (400.0, 0.0)]);
            polygon(sink, &[(200.0, 50.0), (300.0, 51.0), (400.0, 50.0)]);
        });
        assert!(drawn.resolved);
        assert_eq!(drawn.after.contours.len(), 2);
    }

    #[test]
    fn a_strand_through_two_edges_on_one_line_is_cut_at_one_point() {
        // Two boxes whose lower sides overlap along y = 0, and a disc through that overlap:
        // its arc crosses both sides at one place, found once for each.
        let traced = Traced::of(|sink| {
            square(sink, 0.0, 0.0, 300.0);
            square(sink, 260.0, 0.0, 300.0);
            quadratic_disc(sink, 250.0, 7.0, 31.0);
            cubic_disc(sink, 250.0, 290.0, 37.0);
        });
        assert!(traced.resolved);
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(traced.after.contours.len(), 1);
    }

    #[test]
    fn strands_that_enclose_less_than_a_sample_reaches_are_one_stretch() {
        // Roboto's variable Oslash: a curve leaves (579, 1082) on the top of a box level and
        // crosses the box's side a unit on, half a thousandth of a unit under the corner. The
        // corner and the curve run between that crossing and (579, 1082) together.
        let traced = Traced::of(|sink| {
            polygon(
                sink,
                &[
                    (578.0, 900.0),
                    (1148.0, 900.0),
                    (1148.0, 1082.0),
                    (578.0, 1082.0),
                ],
            );
            sink.move_to(579.0, 1082.0);
            sink.quad_to(500.0, 1082.0, 421.0, 1070.0);
            sink.line_to(421.0, 950.0);
            sink.line_to(579.0, 950.0);
            sink.close();
        });
        assert!(traced.resolved);
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(traced.after.contours.len(), 1);
    }

    #[test]
    fn an_edge_is_cut_where_a_vertex_of_a_curve_touches_it() {
        // M PLUS 1's variable semi-voiced marks: a ring sits on a bar so that its counter
        // touches the bar's top at the counter's lowest vertex, without crossing it. Above
        // the bar's top there is the ring's stroke to either side of that point and the
        // counter at it, and the middle of that side is a sixth of a unit from it.
        let traced = Traced::of(|sink| {
            polygon(
                sink,
                &[
                    (730.0, 580.0),
                    (910.34, 580.0),
                    (910.34, 600.0),
                    (730.0, 600.0),
                ],
            );
            quadratic_disc(sink, 820.0, 690.0, 95.0);
            quadratic_disc(sink, 820.0, 690.0, -90.0);
        });
        assert!(traced.resolved);
        traced.assert_bounds_the_drawn_fill();
        assert_eq!(traced.after.contours.len(), 2);
    }
}
