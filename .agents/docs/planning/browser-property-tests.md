---
type: Report
title: 'Browser property tests and the HarfBuzz line check'
description: 'What the random browser tests of 0.3.0 require of every frame, what was run on Three.js, TypeGPU and PixiJS 3D, the faults they found, and what they do not cover.'
status: draft
sources:
  - id: specification
    resource: ../../../benches/bombadil/glyph.spec.ts
    title: Bombadil specification
  - id: properties
    resource: ../../../benches/bombadil/properties.ts
    title: Rules and tolerances
  - id: page
    resource: ../../../benches/src/bombadil/page.ts
    title: Test page
  - id: wrapped-lines
    resource: ../../../benches/scripts/check-wrapped-lines.mts
    title: HarfBuzz check of wrapped lines
  - id: lines
    resource: ../../../benches/src/bombadil/lines.ts
    title: Questions about a single layout
  - id: known-faults
    resource: ../../../benches/src/bombadil/known-faults.ts
    title: Known faults
generated:
  by: process:browser-property-tests
  at: '2026-12-23T16:30:00Z'
---

# Browser property tests and the HarfBuzz line check

[Bombadil](https://github.com/antithesishq/bombadil) 0.9.0 drives a page of up to seven texts through random edits, and
after every frame the page compares its texts with new ones made from the same state. The page uses only the public API
of `@pmndrs/glyph`, so the same suite judges today's engine, the flat engine, the shaping VM and refactored renderers.

Three checks answer two questions, and a release needs all of them:

- **Is an edited text the same as a fresh one?** The browser suite answers that, together with drawing, carets, failures
  and release. **It cannot see a text that is wrong from the start:** both sides come from the same engine, so when both
  are wrong in the same way, it passes. A clean run does not say that the shaping is right.
- **Is a fresh text right?** `check-wrapped-lines.mts` lays texts out in Node and asks HarfBuzz 15.2.0 for the glyphs of
  every line. `check-lines.mts` asks each layout whether its lines break and stand where the rules say. The browser
  suite asks the same of its edited texts.

## Run it

| Command                                                               | Use                                                                                    |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `pnpm scripts run benchmark:bombadil`                                 | About a minute, for every change: Three.js on WebGPU and WebGL2, TypeGPU and PixiJS 3D |
| `pnpm scripts run benchmark:bombadil -- --mode=long --strict`         | For a release: seven setups of ten minutes each; `--minutes` changes that              |
| `pnpm scripts run benchmark:bombadil -- --mode=faults`                | Plants each fault and requires that its property breaks                                |
| `pnpm scripts run benchmark:bombadil-replay -- --log=<file> --shrink` | Repeats a failed run without Bombadil and shortens it                                  |
| `pnpm scripts run benchmark:wrapped-lines -- --bengali=<ttf>`         | Compares fresh wrapped lines with HarfBuzz; needs `hb-shape` 15.2.0 and no browser     |
| `pnpm scripts run benchmark:lines -- --texts=100000`                  | Asks fresh random layouts the questions below, and shortens what fails; no browser     |
| `pnpm scripts run benchmark:edits -- --texts=20000`                   | Compares randomly edited texts with fresh ones, about 6,000 edits a minute; no browser |

Build `@pmndrs/glyph` first. Each run writes a trace without screenshots, Bombadil's output, and the page's own log of
every operation, which is enough to repeat it.

`known-faults.ts` lists faults that are not fixed yet. A run avoids what triggers them, so that it can reach other
faults, and prints each one with how often it came up. `--strict` avoids nothing, and `--mode=long` refuses to start
without `--strict` or the names to avoid, as in `--known=word-over-box,exact-gap`. Such a run is
not a strict one, and the avoidance covers only that answer at that stop. An entry leaves the list together with its fix. Before a run,
the reduced test of each entry must fail by its assertion; if it passes, the run stops and names the entry. An entry without such a
test must come up at least once in a run that passes.

## Properties

| Name                                   | What must hold                                                                                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `layoutEqualsFresh`                    | After any actions, glyphs, clusters, lines and sizes equal those of a new text made from the same state, and positions differ by at most 0.001 px                                         |
| `pixelsEqualFresh`                     | The frame on screen equals the first frame of a new scene: exactly for Slug and bitmap, within 1 step of 255 for a run with MSDF                                                          |
| `caretAnswersAreValid`                 | A caret is accepted exactly on grapheme boundaries, except inside a Kannada or Punjabi conjunct, which stays whole; moving forward and back returns, and a hit on a caret finds its place |
| `lettersFindTheirFont`                 | A letter group that is drawn on its own is never the missing glyph in a longer text of the same fonts                                                                                     |
| `whiteSpaceIsAGap`                     | A tab, a space or another white space takes room and draws nothing                                                                                                                        |
| `selectionIsInsideText`                | The selection stays on boundaries inside the text                                                                                                                                         |
| `noErrors`, and four of Bombadil's own | No uncaught error, rejected promise, console error, failed request or GPU error                                                                                                           |
| `failuresAreReported`                  | A refused input, or a layout callback that throws, reaches the caller exactly once; the first two properties show that nothing else changed                                               |
| `idleDoesNothing`                      | Drawing an unchanged scene makes no engine call and no upload                                                                                                                             |
| `releaseReturnsEverything`             | After a handle is disposed, the count and bytes of GPU buffers and textures are at most what they were the first time                                                                     |
| Ten questions about one layout         | See the next section                                                                                                                                                                      |
| `framesFinish`, `pageStarts`           | The page finishes every frame within 20 s and starts within 60 s                                                                                                                          |

Pixels are compared in every frame while a run is at its normal pace. The MSDF tolerance exists because its atlas packs
glyphs in the order they first appear: after edits a glyph is sampled at another place than in a fresh atlas, and the
GPU rounds its filter differently. Giving a retained text the fresh atlas removed the difference. Without the
tolerance, 649 of 2,400 frames differed, each by exactly 1 step. It cannot hide a wrong position: a white letter moved by
1/512 px already differs by 2 steps on all five renderer and backend pairs.

## Questions about one layout

`src/bombadil/lines.ts` asks these without a second layout, so it finds what an edited and a fresh text get wrong alike.
The rules come from the decision register (D-043, D-187, D-189, D-257), UAX #14 and the public documentation, not from
the engine's code. Each is asked only where they leave one answer.

| Property                    | What must hold                                                                                                                                                                            | Not asked for                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `linesAreFull`              | What the next line starts with would not have fitted on this one                                                                                                                          | Justified text, columns of several widths, lines beside a box, and a word that would fit by less than 0.2 em |
| `linesFitTheirColumn`       | No line is wider than its column unless nothing in it can break                                                                                                                           | Lines beside a box, `wrap: 'none'`                                                                           |
| `lettersStayOutOfBoxes`     | No letter is in a box or its margin                                                                                                                                                       | Letters that cannot be parted from the one before, `wrap: 'none'`                                            |
| `wordsStayWhole`            | A word is broken inside only if it does not fit on a line                                                                                                                                 | `character` wrap, justified text                                                                             |
| `tornWordsFillLines`        | Where a long Latin word is torn, the next part would not fit any more, and the word is wider than a line; measured from the pen without a tolerance                                       |
| `linesStandAsHighAsTheyFit` | No line could start at the end of the line above or at the lower edge of a box                                                                                                            | Beside a box: lines of several heights, right-to-left text, and two boxes side by side                       |
| `linesAreAligned`           | A line stands where its alignment puts it; a justified one reaches both edges and widens all spaces alike; one that is too wide keeps its start at the start edge, whatever its alignment | Texts with an indent, lines beside a box                                                                     |
| `sizesAreTrue`              | Baselines, content size, line widths and ink boxes equal those of the lines and glyphs                                                                                                    |                                                                                                              |
| `selectionCoversLines`      | The selection of a line, and of its two halves, covers it once, without a gap or an overlap                                                                                               | Lines beside a box                                                                                           |
| `linesStayWithinLimit`      | No more lines than allowed; text is left out only there, `overflowed` says so, and an ellipsis stands exactly then and inside the column                                                  |                                                                                                              |
| `linesStartWithoutSpace`    | Only the first line of a paragraph starts with a space                                                                                                                                    |                                                                                                              |
| `lettersStandInOrder`       | The letters of a word stand from left to right, or from right to left in Arabic and Hebrew, whatever the engine says of their direction                                                   | A word broken at a box, texts with an override of the direction                                              |

A mark without a width of its own may be drawn beyond its letter and does not count for the width of a line. An Arabic font may
kern by drawing a letter beside its place, so there widths and selections may differ by what the font moves, at most 0.2 em; a
letter in a wrong place is found by the HarfBuzz check (`--plant=letter`). A no-break space joins two words into one.

Texts whose letters are set closer than a letter is wide have no left edge, width or order of letters. The questions about
those leave them out; `tornWordsFillLines` and the comparison with a fresh text do not.
`tornWordsFillLines` does not ask whether a word would fit where spacing makes an advance negative: such a line gets shorter
as letters are added. Example: "wow egq", 24 px wide, with -20 px behind the space and the "e". Chromium 149 with
`overflow-wrap: break-word` tears "egq" before the "g", as this engine does.

Polygons and drop caps are left out everywhere, and a line may end below its column. `sizesAreTrue` compares numbers; it does
not look at the picture.

## Each property can fail

`--mode=faults` plants 29 faults, one at a time, and each must break the property it is meant for.

| Planted fault                                                                                                         | Property that caught it       |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| A style change keeps the old size; an edit loses its last unit; a refused update changes the text                     | `layoutEqualsFresh`           |
| The frame is one pixel off; one MSDF letter is 1/64 px off; a removed text stays; a failing text moves its neighbours | `pixelsEqualFresh`            |
| A hit answers with the next grapheme                                                                                  | `caretAnswersAreValid`        |
| The first glyph of a text is reported missing                                                                         | `lettersFindTheirFont`        |
| A tab is drawn as a box                                                                                               | `whiteSpaceIsAGap`            |
| The caret lands one unit too far                                                                                      | `selectionIsInsideText`       |
| An uncaught error; a rejected promise; an invalid GPU call                                                            | `noErrors`                    |
| A refused input is reported as accepted                                                                               | `failuresAreReported`         |
| An idle frame restates a text                                                                                         | `idleDoesNothing`             |
| A handle is never disposed                                                                                            | `releaseReturnsEverything`    |
| The page stops finishing frames                                                                                       | `framesFinish`                |
| Letters or lines look narrower, shifted, lower or cut, one fault for each question about one layout                   | The property of that question |

## The HarfBuzz check

Each case is a random text of one font's scripts, or of all fonts in one stack, at a random width: left to right, right
to left or automatic direction, `word` or `character` wrap, spaces, doubled spaces and line breaks, with or without a
language. Each line is split into runs by script, level and font, and `hb-shape` gets the same script, direction and
language for each run. The check then requires:

| Kind       | What must hold                                                                               |
| ---------- | -------------------------------------------------------------------------------------------- |
| `glyphs`   | The glyph ids of the line equal HarfBuzz's, in the order they are drawn                      |
| `advances` | Each advance differs by at most 0.02 px; a space that hangs at the end of a line is left out |
| `places`   | Each glyph is where the advances and offsets before it put it, within 0.02 px                |
| `column`   | No visible glyph is outside the column, unless the line could not break                      |
| `text`     | The lines hold all of the text, in order                                                     |

`--plant=<kind>` spoils every tenth layout, and each kind is then reported. The scripts are Latin, Greek, Cyrillic,
Arabic, Devanagari, Bengali and Japanese, in Inter, Source Serif 4, Dancing Script, DotGothic16, Amiri and the Noto fonts
of the repository. The repository has no Bengali source font, so its path is an option.

Three things come from the engine and are not judged: which text a line holds, and the bidi level and the font of each
character. A line that breaks too early, a wrong direction or a wrong fallback font would pass.

One difference from HarfBuzz is deliberate and is counted, not reported as a fault. HarfBuzz numbers syllables 1 to 15 and
starts over. A mark without a letter exactly 15 syllables after the last such mark is taken for the same one and gets no
dotted circle; at 14 and 16 it gets one. Glyph on main has the same error in a fresh text, while an edited text may be
right, so the browser suite saw a difference and could not tell which side was wrong. Every such mark must have its
circle. The check has two extra sets of texts with marks 13 to 17 syllables apart, and accepts a circle that HarfBuzz
gives when each word is shaped alone.

## Faults found

| Fault                                                                                                                                                                                                                                                                                                                                           | Found by                                                                     | In 0.1.0           | State                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A text loses glyphs on screen when its placement buffer is replaced, as after many line breaks                                                                                                                                                                                                                                                  | Browser                                                                      | yes                | Fixed in `e5b87e105`                                                                                                                                                 |
| After an engine crash the next frame loses texts or keeps old styles                                                                                                                                                                                                                                                                            | Browser                                                                      | does not apply     | Fixed in `758659c20`                                                                                                                                                 |
| Three.js draws the last removed text once more when the page never calls `glyph.shape()`                                                                                                                                                                                                                                                        | Browser                                                                      | no                 | Fixed in `3ad2ef62a`                                                                                                                                                 |
| The caret skips the stop beside an invisible character                                                                                                                                                                                                                                                                                          | Browser                                                                      | no `caret()` there | Fixed in `f93ef392b`: every grapheme boundary is a stop, except inside Kannada and Punjabi conjuncts                                                                 |
| TypeGPU uploads 8 bytes in every idle frame                                                                                                                                                                                                                                                                                                     | Browser                                                                      | not checked        | Stays on main on purpose: harmless, and `spike/render-device` already has it right. The entry `viewport-upload` stays, and that branch must pass without avoiding it |
| Three.js on WebGL2 keeps textures of a disposed handle                                                                                                                                                                                                                                                                                          | Browser                                                                      | not checked        | Fixed in `1925f010d`                                                                                                                                                 |
| A step or a click misses the caret stop beside a mark without a letter, as in `"a\t\u0301"`                                                                                                                                                                                                                                                     | Browser                                                                      | no `caret()` there | Fixed in `f93ef392b`                                                                                                                                                 |
| A step or a click misses the caret stop of a joiner between an emoji and a CJK, Indic, Hangul or Thai letter, a lone mark or an icon, as in `"点\u200d👍"`                                                                                                                                                                                      | Browser                                                                      | no `caret()` there | Fixed in `f93ef392b`                                                                                                                                                 |
| A letter before a joiner and an emoji is drawn as the missing glyph, as in `"文\u200d👍"`                                                                                                                                                                                                                                                       | Pictures of the suite                                                        | not checked        | Fixed in `7a88297fe`                                                                                                                                                 |
| A line that wraps after a letter whose form depends on the next word keeps that form, as `)` in Inter's `(12) apples`                                                                                                                                                                                                                           | HarfBuzz check                                                               | not checked        | Known fault `unsafe-line-end`. It stays on main on purpose, because Chrome 159 draws the same; the flat engine is to follow HarfBuzz                                 |
| A right-to-left paragraph with a line break draws the glyphs at the start of a line twice                                                                                                                                                                                                                                                       | HarfBuzz check                                                               | not checked        | Fixed in `cd5e8813e`                                                                                                                                                 |
| With `character` wrap no line breaks before a letter group of several shaped clusters, as in `ककन्दी`                                                                                                                                                                                                                                           | HarfBuzz check                                                               | yes                | Fixed in `41a733987`                                                                                                                                                 |
| An edited line keeps the height of a word that left it                                                                                                                                                                                                                                                                                          | Tests of `fix/foundations`                                                   | not checked        | Fixed in `5fb238d01`; the browser suite finds it when the fix is left out                                                                                            |
| A word broken over several lines stays broken after a letter before it goes, in columns or beside a box                                                                                                                                                                                                                                         | Tests of `fix/foundations`, then browser                                     | not checked        | Fixed in `73daefdb0`                                                                                                                                                 |
| A line below a box stays at the wrong height when the size of its first word changed                                                                                                                                                                                                                                                            | Tests of `fix/foundations`, then browser                                     | not checked        | Fixed in `aa5487e38`                                                                                                                                                 |
| The space between two Korean words is 0.224 em wide, not 0.28                                                                                                                                                                                                                                                                                   | HarfBuzz check                                                               | not checked        | Fixed in `2ded67dec` for texts with a language                                                                                                                       |
| A right-to-left line does not break at a space whose neighbours were shaped together, as in `"ية كت"`, and leaves its column                                                                                                                                                                                                                    | HarfBuzz check                                                               | not checked        | Fixed in `35817ae11`; `rtl-space-break.test.mjs`                                                                                                                     |
| A tab is drawn as the missing glyph                                                                                                                                                                                                                                                                                                             | Pictures of the suite                                                        | not checked        | Fixed in `08a1a70c7`: a tab is laid out as a space                                                                                                                   |
| Under a box as wide as its column, a line stands at a multiple of its own height, not at the edge of the box, as at 38.4 px under a box of 10 px                                                                                                                                                                                                | A picture of the suite, now `linesStandAsHighAsTheyFit`                      | not checked        | Fixed in `7a41df854`                                                                                                                                                 |
| The space after a word that is wider than its line, or before a closing mark that may not start a line, goes to the next line, as in `aa WWWW bb`                                                                                                                                                                                               | `linesStartWithoutSpace`                                                     | not checked        | Fixed in `7fd0e2bc4`                                                                                                                                                 |
| The last line of a justified right-to-left paragraph stands at the left                                                                                                                                                                                                                                                                         | `linesAreAligned`                                                            | not checked        | Fixed in `25b990cf6`                                                                                                                                                 |
| The ellipsis of an indented first line ends outside the column, by up to the indent                                                                                                                                                                                                                                                             | `linesStayWithinLimit`                                                       | not checked        | Fixed in `2d52ff214`                                                                                                                                                 |
| A line limit leaves out an empty last line, and `overflowed` and `contentHeight` do not say so; an ellipsis does                                                                                                                                                                                                                                | `linesStayWithinLimit`                                                       | not checked        | Known fault `empty-line-left-out`                                                                                                                                    |
| A space with a mark on it, which draws, hangs outside the column                                                                                                                                                                                                                                                                                | `linesFitTheirColumn`                                                        | not checked        | Known fault `marked-space-hangs`                                                                                                                                     |
| A right-to-left mark after a space, without a glyph in its font, keeps the line from breaking at that space, and the word is broken inside                                                                                                                                                                                                      | `wordsStayWhole`                                                             | not checked        | Fixed in `7a88297fe`                                                                                                                                                 |
| Text in regions, without a width, is aligned to the widest place of all regions, so one column is drawn over the next                                                                                                                                                                                                                           | Browser, `linesFitTheirColumn`                                               | not checked        | Known fault `flow-without-width`; lines are to be aligned to their region                                                                                            |
| An invisible character takes letter spacing, as in `a\u200bb`; CSS Text 3 and Chrome give it none                                                                                                                                                                                                                                               | `sizesAreTrue`                                                               | not checked        | Fixed in `29feb4654`                                                                                                                                                 |
| A line does not go into a gap between two boxes that is exactly as high as the line, when the height is a number like 19.2                                                                                                                                                                                                                      | `linesStandAsHighAsTheyFit`                                                  | not checked        | Known fault `exact-gap`                                                                                                                                              |
| A right-to-left line that is too wide, as with `wrap: 'none'`, leaves its column at the right, where it starts, under every alignment; browsers let it leave at the left                                                                                                                                                                        | Boxes in the browser, now `linesAreAligned`                                  | not checked        | Fixed in `25b990cf6`                                                                                                                                                 |
| Beside a box a word that runs against its paragraph is drawn from its last letter, and a space at the end moves it into the box                                                                                                                                                                                                                 | `lettersStayOutOfBoxes`, now also `lettersStandInOrder`                      | not checked        | Fixed in `04e71d7a5`                                                                                                                                                 |
| After an indent wider than the place before a box, the first letter stands in the box or on the next letter                                                                                                                                                                                                                                     | `lettersStandInOrder`                                                        | not checked        | Fixed in `2d52ff214`                                                                                                                                                 |
| A word wider than every place beside a box stays there and runs over the box; it is to go below, as below a CSS float                                                                                                                                                                                                                           | `lettersStayOutOfBoxes`                                                      | not checked        | Known fault `word-over-box`                                                                                                                                          |
| An ideographic space (U+3000) takes room at the end of a line, and the word before it goes to the next line                                                                                                                                                                                                                                     | `linesAreFull`                                                               | not checked        | Fixed in `7fd0e2bc4`; see [the decision](decisions/spaces-hang-at-line-ends.md)                                                                                      |
| A line does not break between a space and a mark after it, as in `aaaa \u0301bbbbbb`, and breaks the word behind them inside; such a space is not widened in a justified line either. Chromium, Firefox and WebKit break there, as UAX #14 allows (LB10, LB18)                                                                                  | `wordsStayWhole`                                                             | not checked        | Known difference: a space and its mark are one character in Glyph. The question leaves these places out; `mark-after-space.test.mjs` records it                      |
| A tab or an ideographic space right after a space starts the next line where the line has no other place to break, as in `aaaaaa \t)`                                                                                                                                                                                                           | `linesStartWithoutSpace`                                                     | not checked        | Fixed in `ed8c1c508`                                                                                                                                                 |
| With character wrap a line does not break behind a space that the font kerns with the next letter, as in `e T` in Source Serif or `어 꼴`, and leaves its column                                                                                                                                                                                | HarfBuzz check, then `linesFitTheirColumn`                                   | not checked        | Fixed in `e9f609aa8`                                                                                                                                                 |
| A word whose letters the font kerns in pairs never breaks, in either wrap mode: "AVAVAV" is 121 px wide in a column of 50 px. Chrome (`break-all`) and the flat engine break it                                                                                                                                                                 | Flat against the retained engine                                             | flat is right      | Open, `kerned-word-never-breaks`; the rules still allow it, because every place in the word is unsafe to part                                                        |
| With natural line height, a line that takes letters from a second font is only as high as the first font asks: 38.7 px for Inter with Amiri at 32 px, 56 or 57 px in the browsers. With a line height of 1.2 all four give 38.4 px                                                                                                              | Looking for rules that follow a decision                                     | not checked        | Open question to D-351; no rule asks for it yet                                                                                                                      |
| In a paragraph that runs right to left and has only left-to-right letters, the space that ends a line hangs at the right, outside the column, and "a", a tab and "b" stand in the order of the text. UAX 9 (L1) gives both the direction of the paragraph, as Chromium, WebKit and the flat engine do; Firefox does as this engine              | `lettersStandInOrder`                                                        | not checked        | Fixed in `3f886e524`; `rtl-space-side.test.mjs`                                                                                                                      |
| Two characters in a row that draw nothing, such as direction controls, and then an edit that keeps the lines, as `wrap: 'character'` for `wrap: 'word'`: the engine refuses the frame with status 6 and the text is not drawn. A width that grows by 7 px is enough, and 5f54b399f does the same                                                | `noErrors`, `pixelsEqualFresh`                                               | not checked        | Fixed in `d4aef3db8`; `invisible-pair-error.test.mjs`                                                                                                                |
| A drop cap in a text that begins with a direction mark, a joiner or another character that draws nothing: the engine refuses the text with status 6, when the first font lacks that character and the letter behind it has another direction level. In 5f54b399f too                                                                            | `benchmark:edits`, `benchmark:lines`                                         | not checked        | Fixed in `c470bf4cf`; `drop-cap-refused.test.mjs`                                                                                                                    |
| From right to left in Amiri, a line that ends behind a tab stands away from its start edge, and says it is as much wider than its letters: "ة⇥كة⇥كة" at 27.5 px in 60 px ends at 53.29 px, in Chromium 149 at 60.00. New with `3f886e524`                                                                                                       | `linesAreAligned`, `sizesAreTrue`                                            | not checked        | Fixed in `7ad46c127`; `tab-line-offset.test.mjs`                                                                                                                     |
| A line does not break behind a space of a fixed width (U+1680, U+2000 to U+2006, U+2008 to U+200A, U+205F), a zero width space or a soft hyphen when shaping reaches across it: "(12) apples" with a thin space in Inter is torn inside "(12)". Behind U+0020 and U+3000 it breaks. Chromium 149 breaks behind each one tried. In 5f54b399f too | The check against HarfBuzz                                                   | not checked        | Fixed in `44962c94a`; `fixed-space-break.test.mjs`                                                                                                                   |
| A long text that shaping joins over more than 32 letters breaks at other places when it is laid out a second time than a new text does. New with `7ad46c127`, which was not released                                                                                                                                                            | `benchmark:edits`, texts that change their width and get the first one again | not checked        | Fixed in `9d93dde7b`                                                                                                                                                 |
| A line does not break between `!` and `(` behind an Arabic word: "بي!(abc)" at 20 px in 60 px, Inter first, is torn inside the brackets. Chromium, Firefox and WebKit break before `(`. In 5f54b399f                                                                                                                                            | Flat against today's engine                                                  | flat is right      | Fixed before `9d93dde7b`                                                                                                                                             |
| After an edit a glyph behind a character that draws nothing gives another first character than in a new text. Picture, caret and selection are equal. In 5f54b399f too                                                                                                                                                                          | `benchmark:edits`                                                            | not checked        | Known fault `invisible-names-cluster`                                                                                                                                |
| Where word spaces may shrink (`minWordSpaceRatio`), the last line of a justified paragraph takes a word that fits only with narrower spaces, and then keeps them wide and leaves its column                                                                                                                                                     | `linesFitTheirColumn`                                                        | not checked        | Fixed in `ca09448c3`                                                                                                                                                 |
| A mark after a tab has the cluster of the tab, though the caret stops between them                                                                                                                                                                                                                                                              | `whiteSpaceIsAGap`                                                           | not checked        | Fixed in `7a88297fe`                                                                                                                                                 |
| Without a language, the space between two Korean words is still 0.224 em wide                                                                                                                                                                                                                                                                   | HarfBuzz check                                                               | not checked        | Known, reported                                                                                                                                                      |
| The caret stops inside a Kannada or Punjabi conjunct                                                                                                                                                                                                                                                                                            | Decision on caret stops                                                      | no `caret()` there | Fixed in `f93ef392b`                                                                                                                                                 |

Both checks were also run on plain main (`7dd3586a0`), to show that they find faults first found in other ways: a dotted
circle that differs after an edit (browser), and Bengali conjuncts, letters missing at a line's edge and a last letter
outside the column (HarfBuzz). `fix/foundations` fixes these four in `eacc7ec3e`, `3edce02af`, `1768029ed` and
`ad33b0b53`. Reduced tests are in `benches/bombadil/faults`.

## The flat engine

`--engine=flat` runs the same page and model with the flat engine drawing. It needs a build with the `flat` feature of
the shaper. An edited flat text is compared with a fresh flat text, without a tolerance. `--fresh=retained` compares it
with today's engine instead, and then allows 8 steps of 255, because the two place glyphs a little differently (less than
1/512 px).

| Fault or difference                                                                                                                                                                        | State                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| After a text changes its raster format, its next change fails with status 13 (font stack missing), or Three.js throws that a draw is missing its transform-index buffer                    | No longer happens in `26ff693f7` of `spike/flat-engine`                     |
| In `word` wrap flat does not break a word that is too long for its line between kerned letters: "AVAVAVAV" at 32 px in 50 px. Chromium has AV, AV, AV, AV; so has flat in `character` wrap | Open in `cd323f357`                                                         |
| Where a mark lies over a letter of the line above, the two engines can draw them in another order                                                                                          | Open. Seen only with `--fresh=retained`, and neither order is plainly wrong |

Missing before flat can pass the whole suite:

- Renderers: only Three.js draws it. TypeGPU and PixiJS 3D do not.
- The comparison with today's engine (`src/bombadil/flat.ts`) goes where flat answers `glyphs()` itself. Until then:
  - Every other text is kept free of the known faults of today's engine: no space with a mark, no word wider than its
    box, no wrap between any two characters.
  - Where today's engine may break a line at another place than it should, Chromium says where the lines end, with the
    same fonts, text and width. Today's engine draws the text with hard breaks there, and flat must draw the same pixels.
  - Left out are texts where a mark on a space hangs, where a shadow lies over letters of another font (today's engine
    draws font by font), where spacing makes an advance negative, and where Chromium has no source font to judge with,
    as for icons. So are lines that Chromium lets be up to 1/32 px too wide: Glyph does not, like Firefox.
    Also what is not decided: joined letters parted by a line end, letter spacing beside other scripts than Latin, tab stops, and a
    break between a space and a sign as in "aaa ، b", which UAX 14 forbids and Chromium, Firefox and WebKit allow.
  - Chromium is asked for the line ends of the other compared texts too. Where they differ from today's engine without a
    known reason, the run prints the text.
  - Each run prints how much was compared, and why the rest was not. `--engine=flat` alone leaves nothing out.
  - `--mode=faults --engine=flat --fresh=retained` shows that the comparison can fail.
- Layout: one text in a root, always with a width. Alignment, line and height limits, columns, boxes, drop caps, indents
  and extra spacing are refused, so the page leaves them out.
- Answers: `measure()`, `glyphs()` and the caret still come from today's engine. On flat only drawing, errors, uploads
  and release are judged; the layout, caret and white space properties say nothing about it.
- The stand-in is switched on again after each engine restart, and reports every failure as status 11. The real status is
  in `pmndrs_glyph_flat_publish_status`.

## The shaping VM

Nothing in the suite has to change for it. The fonts do: on `spike/integration-0.3` the engine accepts only fonts that
hold a compiled shaping program, so the fixtures of both checks must be baked again once the baker writes programs.
Then the browser suite and the HarfBuzz check run as they are.

## Open question: letter spacing on joined letters

With letter spacing, Glyph keeps the `ffi` ligature of Amiri and puts all of the spacing after it, and it pulls joined Arabic
letters apart. The questions about one layout accept both ways. Measured at 40 px in Chromium 149, Firefox 151 and WebKit
26.5, with 8 px and with -3 px, which add the same number of gaps:

| Text                            | Chromium     | Firefox             | WebKit                    | Glyph                                  |
| ------------------------------- | ------------ | ------------------- | ------------------------- | -------------------------------------- |
| `ffi`, `fi` in Amiri            | No ligature  | No ligature         | No ligature               | Ligature, all gaps after it            |
| `->` in Fira Code               | No arrow     | Arrow in two pieces | Arrow in two pieces       | Not measured                           |
| Arabic, Mongolian, N'Ko         | No spacing   | No spacing          | Joined letters torn apart | Arabic torn apart, others not measured |
| `क्षत्रिय`, `नमस्ते`, `ক্ষেত্র` | 3, 4, 2 gaps | 3, 3, 2 gaps        | 4, 4, 3 gaps              | 3, 3, 2 gaps                           |

`font-variant-ligatures: common-ligatures contextual` does not bring the ligature back in any of them;
`font-feature-settings: "liga" 1, "calt" 1, "clig" 1` does in all three. CSS Text 3 asks to apply no optional ligatures (7.2),
and no spacing in cursive scripts whose joins it would break (7.2.1).

## Known gaps

- The browser suite shows that an edited text and a fresh one differ, not which of them is wrong. The dotted circle was
  first read the wrong way round for that reason.
- PixiJS 3D on WebGL2: its own buffers and uniform uploads cannot be told from Glyph's, so buffers and uniforms are not
  counted there. Elsewhere its own uniform writes and geometry atlas are left out by name.
- WebGL2 counts objects, not bytes. Wasm memory is reported and not judged.
- There is no colour emoji font and no Hebrew font, so emoji and Hebrew are drawn as missing glyphs.
- MSDF has no icon font, and its Arabic font holds only the letters the suite types: the whole one is larger than
  `glyph.fontFace()` loads. Japanese uses the showcase subset.
- A wrong choice of font is seen only when it gives a missing glyph (`lettersFindTheirFont`). A letter drawn with another
  font that also has it is not: the fresh copy makes the same choice, and the HarfBuzz check takes the font from the engine.
- Only Chromium on macOS was used.
- Until 2026-12-24 `benchmark:lines` counted a text that the engine refuses and passed all the same. Older runs of 100,000
  texts counted up to six; the six that were repeated are all the refused drop cap. A refusal fails both checks now.
- An edit that moves a line and keeps its letters was common, and yet the status 6 error came up once in all runs until
  2026-12-24: the texts hardly ever held two characters in a row that draw nothing. They do now, half of the widths are
  any whole number of pixels, and `nudge` changes one setting a little. On 756e94aa0 `benchmark:edits` then finds the error three times in 11,989 edits.

## What Bombadil could not do

- It has no seed for its own choices. The page therefore logs every operation, and a failure is repeated from that log.
- An action of the page takes no arguments chosen by Bombadil, so the page chooses them from its own seed.
- Its replay repeats the inputs, not their timing. The page's own replay does not depend on it.
- A property has to answer quickly, so the page judges each frame itself and the specification reads the result.

## Results

All on 23 December 2026, on `fix/foundations` at `1925f010d` (main `5f54b399f` and eight fixes), in Chromium 149 on macOS.

### The long run

Ten minutes for each setup, seed 20261223, and 20261224 for TypeGPU. **It was not a strict run:** it avoided four known
faults, and `viewport-upload` on TypeGPU. No property broke.

| Setup                      | Actions    | Frames compared | Carets asked | Failures provoked |
| -------------------------- | ---------- | --------------- | ------------ | ----------------- |
| Three.js, WebGPU           | 15,035     | 17,691          | 101,976      | 852               |
| Three.js, WebGL2           | 8,889      | 8,965           | 51,972       | 507               |
| Three.js, render-only loop | 12,644     | 14,846          | 85,146       | 634               |
| Three.js, WebGPU, MSDF too | 13,064     | 15,371          | 88,182       | 731               |
| TypeGPU, WebGPU            | 17,695     | 20,864          | 120,696      | 986               |
| PixiJS 3D, WebGPU          | 10,837     | 12,963          | 74,430       | 366               |
| PixiJS 3D, WebGL2          | 13,195     | 15,718          | 90,288       | 450               |
| **All**                    | **91,359** | **106,418**     | **612,690**  | **4,526**         |

Every Slug and bitmap frame was equal to the fresh one. With MSDF, 2,103 of 15,371 frames were not, by 1 step of 255 at
most. There were 26,601 idle checks and 1,432 release checks.

What the avoiding hid, in times met:

| Setup                      | `invisible-caret` and `joiner-emoji-caret` | `joined-caret` | `joiner-emoji-font` |
| -------------------------- | ------------------------------------------ | -------------- | ------------------- |
| Three.js, WebGPU           | 44 (29 and 15)                             | 5              | 13                  |
| Three.js, WebGL2           | 20                                         | 0              | 0                   |
| Three.js, render-only loop | 31                                         | 0              | 0                   |
| Three.js, WebGPU, MSDF too | 39                                         | 0              | 64                  |
| TypeGPU, WebGPU            | 67 (46 and 21)                             | 4              | 0                   |
| PixiJS 3D, WebGPU          | 35                                         | 0              | 0                   |
| PixiJS 3D, WebGL2          | 38                                         | 0              | 23                  |

During the run the suite counted both caret faults of the second column as `invisible-caret`. It now tells them apart,
and the two splits come from replaying those logs, which was clean as well. A letter lost to `joiner-emoji-font` is
counted in every frame it stays on the page. Without avoiding, TypeGPU stopped after 3 actions: each of its idle frames
uploads 8 bytes (5,216 of 5,216).

### The other checks

| Check          | What ran                                                                   | Result                                                                                                                 |
| -------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Planted faults | 17 in the browser suite; 5 in the HarfBuzz check, on Inter                 | All 22 were caught                                                                                                     |
| Short runs     | 20 s each, seed 1101                                                       | Six setups passed; TypeGPU stopped on its idle upload, which that run did not avoid                                    |
| HarfBuzz check | 43,210 layouts, 159,448 lines and 694,892 glyphs in 8 fonts, seed 20261223 | No unexplained difference                                                                                              |
| Known faults   | The same HarfBuzz run                                                      | `wide-letter-group` 145, `rtl-line-start-twice` 52, `unsafe-line-end` 16; the deliberate difference 2                  |
| Reduced tests  | `benches/bombadil/faults`, in Node                                         | The tests of the fixed faults pass; those of `invisible-caret`, `joiner-emoji-font` and `wide-letter-group` still fail |

The two `character` wrap cases that still fail are `ककन्दी`, which must start lines at 0, 1 and 2, and `कहिन्दीक`, at 0, 1, 3
and 7. Both are `wide-letter-group`, not the last-letter fault that `ad33b0b53` fixed.
