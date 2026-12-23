---
type: Plan
title: Flat engine features and proof
description: Which layout features the flat paragraph engine has, the test that proves each equals the retained engine, and where the two differ on purpose.
status: draft
sources:
  - id: flat-engine
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: The flat paragraph engine
  - id: flat-equals-cold
    resource: ../../../packages/glyph/rust/shaper/tests/flat_equals_cold.rs
    title: Seeded edits against the retained engine laid out cold
generated:
  by: process:flat-engine-lane
  at: '2026-12-23T00:00:00Z'
---

# Flat engine: features and proof

What the flat engine must do before the retained engine is deleted. A feature is **done** when a
paragraph edited step by step and a paragraph set at once both equal the retained engine laid out
cold, in Latin, Arabic, Devanagari, CJK and mixed text.

| Feature                                                                                              | Test                                                                                                                                                                                                                                                                                             | Status                                                                        |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Text edits, wrapping, letter and word spacing, resizing                                              | `flat_equals_cold.rs`: `seeded_edits_equal_a_cold_layout`                                                                                                                                                                                                                                        | done                                                                          |
| Line edges that shaping reaches across                                                               | same, and `corrected_edges_in_a_right_to_left_paragraph`                                                                                                                                                                                                                                         | done                                                                          |
| Bidi: levels, runs, reordering, base direction                                                       | same, and `seeded_fallback_edits_equal_a_cold_layout`; Arabic (Amiri), Hebrew, Latin with controls, isolates and mixed cases, each base direction                                                                                                                                                | done                                                                          |
| Styles: size, line height, spacing, baseline shift, direction, language, features, paint, font stack | `seeded_styled_edits_equal_a_cold_layout`, `seeded_styled_fallback_edits_equal_a_cold_layout`: nested spans that come, go and change between edits                                                                                                                                               | done                                                                          |
| Fallback fonts, several stacks, glyphs no font has                                                   | `seeded_fallback_edits_equal_a_cold_layout`: seven stacks over Latin, Arabic, Hebrew, Devanagari, Bengali, Thai, Hangul, Nastaliq, CJK and emoji                                                                                                                                                 | done                                                                          |
| Multi-page atlases, several resources and codec programs                                             | same: each font has three resources its glyphs take turns to read, and the fonts take turns at two programs; draws are compared glyph by glyph                                                                                                                                                   | done; Three draws it, a CJK paragraph over several pages is still to be drawn |
| Decorations                                                                                          | `seeded_styled_edits_equal_a_cold_layout`, `seeded_styled_fallback_edits_equal_a_cold_layout`: spans with any of the three lines, checked against the cold rows and in what a renderer holds; the picture check draws them in two fonts                                                          | done                                                                          |
| Alignment and justification                                                                          |                                                                                                                                                                                                                                                                                                  | not started; start aligned only                                               |
| Ellipsis and line limits                                                                             |                                                                                                                                                                                                                                                                                                  | not started                                                                   |
| Columns and regions                                                                                  |                                                                                                                                                                                                                                                                                                  | not started; one column only                                                  |
| Drop caps and first-line indent                                                                      |                                                                                                                                                                                                                                                                                                  | not started                                                                   |
| Exclusions                                                                                           |                                                                                                                                                                                                                                                                                                  | not started                                                                   |
| Inline objects                                                                                       |                                                                                                                                                                                                                                                                                                  | not started                                                                   |
| Caret, hit test, selection                                                                           |                                                                                                                                                                                                                                                                                                  | not started                                                                   |
| Measurement                                                                                          |                                                                                                                                                                                                                                                                                                  | not started                                                                   |
| Stable glyph ids                                                                                     | all seeded tests: a retained engine takes the same edits, and which ids each glyph and cluster kept are compared after every step; `a_letter_keeps_its_id_when_it_gains_a_mark`                                                                                                                  | done                                                                          |
| Publication: records, placements, draws, bounds, owner values                                        | all seeded tests: a stand-in renderer applies every publication, some of several edits, and must hold the paragraph's buffers, draws and bounds, as must one sent a checkpoint; `a_long_draw_goes_out_in_parts`, `an_owner_is_in_every_record`, `a_lost_publication_is_followed_by_a_checkpoint` | done; Three draws it                                                          |

Three of the fallback cases, and both cases for a legacy `kern` table, use fonts from the fetched adversarial set. They
run when `GLYPH_ADVERSARIAL_FONTS` names it, and otherwise print that they were skipped.

## Every public setting and text feature

Read from `text-properties.ts`, `formatted-text.ts`, `text-editing.ts`, `layout.ts` and `three/text.ts`. The state is
the flat engine's own:

- **done**: a test holds it equal to the retained engine.
- **refused**: flat lacks it, and the stand-in answers `FlatError::Unsupported(Setting(name))`, which fails the update.
- **missing**: flat lacks it and is not asked for it. The retained engine still answers.
- **ignored**: flat lacks it and draws as if it were not set. None is left. Until this list was made the stand-in
  ignored every setting that is now refused; it read only the width, the wrap mode and the flow thread.

| Setting or feature                                                                               | State                                         |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `text`, `replace()`                                                                              | done                                          |
| `font`: one font, a stack, a font on a span                                                      | done                                          |
| Nested spans                                                                                     | done                                          |
| `style.fontSize`, `lineHeight`, `letterSpacing`, `wordSpacing`                                   | done                                          |
| `style.language`, `direction`, `features`                                                        | done                                          |
| `style.color`, `opacity`, `outline`, `shadow`                                                    | done                                          |
| `style.decoration`: lines, colour, style, thickness, offset                                      | done                                          |
| `rasterPixelRatio`                                                                               | done                                          |
| `layout.wrap`: `none`, `word`, `character`                                                       | done; changing it makes the paragraph anew    |
| `layout.maxLines`                                                                                | refused                                       |
| `layout.overflow`: `clip`, `ellipsis`                                                            | refused                                       |
| `layout.align`: `center`, `end`, `justify`, with `justify` ratios and `lastLine`                 | refused                                       |
| `layout.firstLineIndent`, `spaceBefore`, `spaceAfter`                                            | refused                                       |
| `layout.columns`                                                                                 | refused                                       |
| `layout.dropCap`, with side, margins and contour                                                 | refused                                       |
| `constraints.width`: `exact`                                                                     | done                                          |
| `constraints.width`: none, `unconstrained`, `at-most`                                            | refused                                       |
| `constraints.height`: `exact`, `at-most`                                                         | refused                                       |
| `constraints.anchor`                                                                             | missing; the host applies it from `measure()` |
| `flow`: region shapes, clips, exclusions with wrap side and margins                              | refused                                       |
| `measure()`: box, ink bounds, baselines, line table, minimum and maximum content width, overflow | missing                                       |
| `glyphs()`, `readGlyphs()`, `measureGlyphs()`, `split()`                                         | missing, apart from the glyph ids             |
| `caret()`, `hitTest()`, `move()`, `boundary()`, `rangeRects()`                                   | missing                                       |
| The box after a letter that no font has                                                          | missing; the design is approved               |
| Several texts in a root, `order`, `TextGroup` and its batching and capacity                      | refused                                       |
| `material` on a text, a span or a group                                                          | done                                          |
| `pixelSnapping`, transforms, `renderOrder`                                                       | done by the host                              |

Two rows cost more than their place in the list says. A text without a `width` is the plainest use of the API, and is
refused. `measure()` is what React, Vue and `Text.boundingBox` ask for, so nothing replaces the retained engine before
flat answers it.

Vertical writing and objects in a line are in the engine's request format and not in the public API.

## Not yet exercised

- Glyphs that come out of cluster order throw `Unsupported::ClusterOrder`. No case has met one.

## How publication works

`flat/draws.rs` keeps the draw list, `flat/publisher.rs` turns it and the dirty rows into the plan that
renderers already read (`render_plan_wire.rs`).

- An edit works out again only the draws that hold segments it wrote. The parts of the draws around them
  stand, and keep their ids. A draw's material is part of what makes it one draw if the program says so.
- Dirty rows add up until a publication is sent, so several edits can go out as one. Ranges follow the
  codec's alignment, gap and fragmentation costs.
- A buffer that is too small gets a new generation of twice the rows. Tables and draws are named only when
  they changed, and `retained_host_topology` says when the objects made for the last ones still draw these.
- Bounds are the union of the boxes of a draw's segments, so an edit does not read every record. They are exact
  for a segment of one resource, and may be too large where segments mix resources.
- A record holds the glyph's index in its segment. The placement row holds how many glyphs come before the
  segment, and has four floats instead of two then. It does so only if a program reads the layout index.
- The cluster id is the id of the first glyph the cluster owns.
- A draw of more than 32,768 rows goes out in parts, since its length is 16 bits on the wire.
- A publication that was prepared and not sent makes the next one a checkpoint. An invalid paragraph, or
  another codec than the one that wrote the records, is an error.

Open:

- One publisher holds one paragraph. Several texts under one root need shared lanes.
- `semanticId` is 0 for every draw. The retained engine names a cluster when a draw holds one alone.
- Text composited on its own (independent opacity) has no draw of its own.
- TypeGPU's `glyphInfo` and PixiJS 3D must add the placement row's base to a record's glyph index, as the
  Three `glyphIndex` node does.

### What Three draws

`benchmark:flat-draw` (`benches/scripts/run-flat-draw.mts`) draws the same scenes and edits with both engines
through the unmodified plan reader, and compares the frames: Latin, Arabic, Devanagari and CJK, in Bitmap, MSDF
and Slug, on WebGPU and WebGL2, painted plainly and by each glyph's index and origin. `flat/stand_in.rs` answers
updates with the flat engine's publications for it. HarfRust shapes for both engines.

- 348 frames: 328 are equal, and 20 are equal but for rounding (MSDF, Devanagari and CJK): at most 33 pixels
  that differ by one step of 255.
- The rounding is in the shader's sum of a glyph's offset and its placement. The engines measure from different
  origins, so in the first frame of these scenes the sums differ by up to 1/16384 pixel.
- Without the placement row's base, 27 of 58 frames differ for each raster on each backend.
- With the VM (core 3cefcd825) shaping for the flat engine, the counts are the same against the retained engine with
  the VM and against it with HarfRust. The VM module holds no HarfRust, and a font it refuses is an error.
- One text, one region and one constraint for each root; the stand-in throws for more.

## How fallback works

- A stretch of one script, level and layout style is shaped in the first font of its stack. The
  graphemes that font lacks go to the next, and every piece is shaped again without the text around
  it, until nothing moves. Each piece is a run.
- An edit inside a piece reshapes a window of it when the window's glyphs are all there and every
  font tried before the piece's own lacks all of them.
- An edit that reaches an edge between two pieces shapes the whole stretch again. The first font saw
  across that edge and can have merged the clusters beside it: in `"a\u{200d}😀"` the joiner goes to
  the emoji font with the emoji. Typing next to an emoji in a long paragraph therefore costs the
  stretch, up to the nearest hard break or change of script or style.
- A segment has one font. A record keeps no resource; consecutive segments that read one resource
  through one program are one draw.
- Each codec program has its own buffers. All have a row for every record of the paragraph, zero
  where another program draws, so a record's row is its place in the drawing order whatever draws it.
- The pages of a baked atlas are the layers of one array texture, and the record names the layer. A
  CJK paragraph whose glyphs lie on many pages is therefore one draw.

- A line edge inside a stretch is shaped with the text of the whole stretch around it, whichever font
  draws that text. No test proves this: limiting it to the piece breaks none. Line edges are only
  reshaped left to right, and HarfRust reads the text around an item only for scripts whose letters
  join. Only Mongolian and Phags-pa are both, and no fixture font has them.

## How glyph ids work

- Every cluster owns consecutive ids, one for each glyph it had when it was made. A glyph's id is its
  cluster's first id plus its place in the cluster in text order, so moving a record needs no lookup.
  A glyph a cluster gains later, for example at a line edge, gets its id from a small sorted table.
- A cluster keeps its ids while the character it starts with stays. Characters stay outside the part
  of a replacement that differs, and inside it where both texts have the same length and character.
- All paragraphs of an engine take ids from one counter. A failed update forgets a paragraph's ids.

## The edit window beside HarfBuzz's overlap mode

[harfbuzz/harfbuzz#7012](https://github.com/harfbuzz/harfbuzz/pull/7012) (open, read on 2026-12-23)
proposes a second meaning for unsafe-to-concat: when `[A | M | B]` and `[A' | M]` are both clear at
the boundaries shown and `M` is the same non-empty text, `[A' M B] = [A' | M] + [B]`. Flat splices at
one boundary that is clear in the old shape and in the fresh one. The fresh shape reaches four
clusters past it, and at least one unchanged cluster lies between it and the edit. This comparison
comes from reading both; it was not run.

| Case                                                                 | Flat, compared with the proposal                                                                                                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Boundaries needed                                                    | Looser: one, not two. This is sound only because our flag keeps HarfBuzz's default meaning, which allows any text on the other side.                                                        |
| A pair that is kerned, `GPOS` with an empty second value, or `kern`  | Looser: a boundary inside it will do when the clusters on both sides stand alone and are the same glyphs in both shapes. The proposal flags kerned pairs, and stays conservative on `kern`. |
| A pair lookup that fails or adjusts by zero, between adjacent glyphs | Same boundary allowed, but flat also asks that the next boundary on each side is free of anything but pairs.                                                                                |
| A ligature or context that starts to match and fails                 | Stricter: flat takes the default marking, which includes the glyph that did not match. The proposal leaves that glyph out.                                                                  |
| Joining scripts, marks, cursive attachment, `kerx`, `morx`           | Same: both keep the default marking.                                                                                                                                                        |

- The two cannot be mixed. With the proposal's flag, flat's single boundary would not be enough; it
  would have to check both sides of an overlap.
- The fourth row is where the proposal could help: it reports clear cluster starts in Noto Sans
  Devanagari rising from 5.9% to 85.2%, and in Amiri only from 0.1% to 2.1%. A shorter window for
  Devanagari is a speed matter, so it waits.
- Neither rule covers what depends on more than one shaping call or on a whole run: the edges between
  fallback pieces, and the serial numbers behind stray Devanagari marks. Flat handles both apart.

The shipped fork can lose unsafe-to-break flags after a lookup grows the text (reported by the
coordinating session, not checked here). If flat and the retained engine differ at a line edge near a
decomposed glyph, suspect that first.

## Where flat differs from the retained engine on purpose

- **Left-to-right lines of a right-to-left paragraph that holds a newline.** The newline has an odd
  level, which sends the retained engine down its reordering path. That path draws a line start
  that shaping reaches across twice, which pushes the rest out of the column (a glyph at 132 in a
  column 120 wide), and puts the space that ends a line on its other side. Flat draws such lines as
  it does without the newline. The test accepts this only when flat's rows equal the retained
  engine's rows for the same text in a left-to-right paragraph, each line moved to the right edge.
  `left_to_right_words_end_at_the_right_edge` checks flat against positions written by hand from
  UAX 9 and the column width.

  **`origin/main` has this bug, and 0.1.0 does not.** `origin/main` at `298181fad` shows it through
  `createText` and `Text.glyphs()`. The smallest text is `"A V\n"` in Source Serif 4 at 16 px, with
  `direction: 'rtl'`, `wrap: 'word'` and an exact width of 12: V is drawn at 1.216 and again at 12,
  outside the column. Without the newline it is drawn once, at 1.216. It needs a font whose
  kerning reaches across the space at the break: of 324 pairs of one-letter words, 68 fail in Source
  Serif 4 and 102 in Fredoka. No text tried in Inter fails. The published
  0.1.0 package drew all 864 cases tried in Source Serif 4 and Fredoka right.

- **Text the retained engine refuses.** With tight lines and a baseline shift of about the line
  height, for example `"\n\n"` at 9 px with line height 0.6 and a shift of -5, its layout returns
  `InvalidRequest`. Flat lays such text out. This stays as it is. The check that refuses it has not been found. The public
  TypeScript styles have no baseline shift, so no application can meet it today. The test counts and
  prints each case, and requires the same text without the shifts to be accepted.

- **Which glyph of a right-to-left cluster has which id.** The retained engine counts a cluster's
  glyphs in visual order, so in Arabic a mark typed on a letter takes the letter's id and the letter
  gets a new one. Flat counts in text order, and the letter keeps its id. This stays as it is. In left-to-right text the
  test compares glyph by glyph. Elsewhere it requires that flat keeps at least as many ids of each
  cluster, from the same clusters, and it leaves out clusters with glyphs that are not drawn.

## Where flat was made more exact

- **Stray Devanagari marks.** HarfBuzz puts a dotted circle before a syllable the script does not
  allow, except when the last such syllable has the same serial, and serials repeat every 15
  syllables. An edit between two of them can therefore add or drop a circle far away. An edit window
  cannot see that, and the retained engine gets it wrong. The first such syllable of a run always has
  its circle, so flat reshapes the whole run when the run or the window has one. The test no longer
  excuses any case. Other text pays one scan of the run's glyph ids.
- **Runs turned against their letters.** Latin text forced right to left joins its letters
  differently in a window than in the whole run, so such runs are shaped whole.

## Behaviour inherited from the retained engine

- A span with a direction at the start of the text turns the whole paragraph, because the paragraph
  takes its base direction from the first resolved style and not from the root. Decided on
  2026-12-23: kept as it is today.

## Open before the gate

- **Condition for the cuts:** with `wrap: 'character'` a grapheme of several clusters goes to the
  next line whole when it does not fit. `"ककन्दी"` in Noto Sans Devanagari at 16 px and width 20 has
  lines at 0, 1 and 2. The retained engine never breaks a line before such a grapheme, at any width: at
  13 not even the first cluster of `न्दी` in `"ककन्दीक"` fits, and it stays. HarfBuzz calls the place
  safe to break. 0.1.0 does the same. Test: `benches/bombadil/faults/character-wrap.test.mjs`.
- **Condition for the queries:** `move()` rests at every stop `caret()` accepts where the shaper
  joins a mark without a letter to its neighbour: `"a\t\u0301"` stop 2, `"\t\u064e"` stop 1 and
  `"\u094d\u200dकि"` stop 2. The same holds for `"点\u200d👍"` stop 2, where a joiner
  ends the letter's own grapheme. That one is missed after Han, Kana, Hangul, Thai, Devanagari and Bengali
  letters, a lone mark and a private-use icon, and right after Latin, Greek, Cyrillic, Arabic and Hebrew
  letters (one or two characters tried for each). The rule is in `flat-line-plan.md`. A conjunct still moves as one unit. Test:
  `benches/bombadil/faults/invisible-caret.test.mjs`.
- **Condition for the fonts of a stack:** the grapheme on each side of a joiner picks its own font.
  `"文\u200d👍"`, `"क\u200d👍"` and `"ب\u200d👍"` draw the letter as the missing glyph on main, although a
  font of the stack has it (glyphs 0,668 for 64,668), and so does `"文\u200d❤"`. `"文👍"`, `"文\u200d"`,
  `"👍\u200d文"` and `"文\u200d字"` are right. UAX #29 has a boundary before the emoji, because GB11 needs a
  pictograph before the joiner. The cause is not traced. Main keeps the fault as a known one. Test:
  `benches/bombadil/faults/joiner-emoji-font.test.mjs`, four cases.
- The Amiri width sweep takes 0.43 ms at 22,000 glyphs, and the retained engine reports 0.20. Find
  out whether that arm did the work (it reported no glyphs), then explain the difference.
- The TypeScript suite on this branch.

## For the speed stage

- **Small Amiri edits are about 25% slower since fallback fonts** (`f8df996bc` to `7468491df`). Lowest
  times in ms at 22,000 glyphs, HarfRust, on a busy machine. The cause has not been looked for.

  | Run | Insert         | Delete         | Paste          |
  | --- | -------------- | -------------- | -------------- |
  | 1   | 0.051 to 0.066 | 0.049 to 0.063 | 0.201 to 0.216 |
  | 2   | 0.051 to 0.062 | 0.048 to 0.062 | 0.197 to 0.211 |
  | 3   | 0.052 to 0.065 | 0.049 to 0.062 | 0.197 to 0.216 |

- Typing at an edge between two fallback pieces reshapes the whole stretch.

## Beyond today's engine

After parity. The retained engine cannot be the oracle here, so each row names what the expected
results come from. None is started.

| Feature                                                                                                                                                                           | Expected results from                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Vertical writing, `vertical-rl` and `vertical-lr`: line stacking, upright and sideways runs, vertical metrics, short horizontal runs in vertical text, caret, hit test, selection | UAX 50, CSS Writing Modes, browser output                    |
| CJK lines: characters that may not start or end a line, punctuation spacing, in both writing modes                                                                                | UAX 14, JLREQ and CLREQ, browser output                      |
| Emoji sequences as one cluster in breaking, caret, deletion and fallback; records of colour glyphs a renderer can tell apart                                                      | UTS 51 and its test file, browser output                     |
| Variable fonts: an axis change shapes and measures again in place, and records tell instances apart                                                                               | the same text set at once with a static instance of the font |

To need no second engine for vertical text, positions and line layout are written from now on in
inline and block directions. Mapping them to x and y belongs in the last step, where a record's
fields and a placement are written.
