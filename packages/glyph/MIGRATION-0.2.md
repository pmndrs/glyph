# Migrate from Glyph 0.1 to 0.2

Glyph 0.2 is a breaking release with no compatibility aliases. Work through the sections in order: deploy the new
binaries and rebake fonts, apply the renames, move error handling to where you render, then check the behaviour
changes that apply to your application. The last sections are for code that implements a renderer against
`@pmndrs/glyph/core` or the shader subpaths, and for results that change without a change to your code. The
[changelog](./CHANGELOG.md) lists every change.

## Deploy custom Wasm with the matching JavaScript

Skip this section if the application calls `glyph.init()` without `wasm` and its bundler or server delivers the
package's own files from the installed version: the default loader already reads the matching `text-shaper.wasm`.

If the application passes its own module to `glyph.init({ wasm })`, or serves, pins or caches any of the package's
`.wasm` files itself:

1. Take every `.wasm` file from the same installed 0.2 package as the JavaScript. The files and their export paths are
   unchanged from 0.1.0: `@pmndrs/glyph/text-shaper.wasm`, `@pmndrs/glyph/font-baker.wasm`,
   `@pmndrs/glyph/bitmap-baker.wasm`, `@pmndrs/glyph/mtsdf-baker.wasm` and `@pmndrs/glyph/slug-baker.wasm`.
2. Deploy them in the same release as the JavaScript. Change any cache key, content hash, CDN path or version pin that
   names a 0.1 binary, and discard any `WebAssembly.Module` compiled from one and kept in storage.
3. Load the application once and check that `await glyph.init({ wasm })` resolves.

A 0.1 text shaper module now fails initialization:

```text
TypeError: incompatible text shaper Wasm ABI: expected 3; unversioned legacy modules are unsupported
```

A module from a `0.1.0-canary` build made after the version export was added, or from an earlier `0.2.0-canary` build,
fails with `incompatible text shaper Wasm ABI: expected 3, received 1` (or `received 2`).

`glyph.initialized` stays `false`, and the promise you received stays rejected. Fix the deployment, then call
`glyph.init()` again: a call after a rejection starts a new attempt with its own options (calls made while an attempt is
in flight share it). Under React, `GlyphErrorBoundary`'s `reset` does this for Text that started the initialization
itself; with another error boundary, await `glyph.init()` and then remount the text. In Vue, mounted text appears once
`glyph.init()` succeeds.

### Why the shaper must match exactly

The JavaScript reads the shaper's records at fixed offsets. 0.2 grows the semantic query record from 76 to 84 bytes and
adds the editing queries and their result record, so a module from another version would be read at the wrong offsets.
Before it initializes a module, `glyph.init()` calls the module's `pmndrs_glyph_shaper_abi_version` export and accepts
only revision 3. 0.1.0 modules have no such export. There is no translation for older modules.

### What else changed, and what did not

- **Font baker.** Its ABI revision is still 0 and is not checked when the module loads. 0.2 adds three glyph-outline
  exports and an optional `layoutFeatures` field in the font selection. A 0.1 `font-baker.wasm` served with 0.2
  JavaScript is not rejected up front: loading a font baked with `--outlines` fails on the missing
  `pmndrs_font_baker_glyph_outline` export, and runtime bakes run the 0.1 baker rather than 0.2's layout-feature policy.
  Deploy it with the rest.
- **Raster bakers.** The Bitmap, MSDF and Slug bakers' ABI contracts and export names are unchanged from 0.1.0.
- **Font artifacts.** These are not Wasm and need no redeploy for this reason. `PMNDRS_font` is still format 0, and
  0.2 reads fonts baked by 0.1.0 without `--msdf` (one baked with it has to be baked again, as the next section
  says). The new `PMNDRS_font.layoutFeatures` record is an optional field that does not change the format. A font baked with `--outlines` is format 1, which 0.1.0 cannot read. Rebake for the layout-feature
  change described next, not for the shaper ABI.

## Rebake every font, and ask for the OpenType features your text uses

Every bake, with or without `--unicodes`, now keeps the common OpenType layout features: what shaping applies by
default (`liga`, `kern`, `calt`, `ccmp`, `locl`, `mark`, ...), `frac`/`numr`/`dnom`, and the vertical, direction and
complex-script features. Discretionary features such as `smcp`, `c2sc`, `onum`, `lnum`, `tnum`, `pnum`, `zero`,
`ssXX`, `cvXX`, `salt`, `swsh`, `dlig` and `case` are dropped unless the bake asks for them. In 0.1.0 a full bake kept
every feature and a `--unicodes` bake silently dropped them, so style `features` naming them did nothing on a subset.

Text whose style or span style enables a feature the bake dropped now throws `GlyphInputError` when the text is created
or updated:

```text
feature 'smcp' was not baked into Inter; bake with --layout-features smcp (layoutFeatures: ['smcp'])
```

Add the features your text enables, remove defaults you do not want, or keep everything:

```sh
glyph bake --input Inter-Regular.ttf --output inter-latin.font.glb --unicodes U+0020-007E --layout-features tnum,zero --msdf
glyph bake --input Inter-Regular.ttf --output inter.font.glb --layout-features '*,-ss01' --msdf
glyph bake --input Inter-Regular.ttf --output inter.font.glb --layout-features -liga --msdf
```

`--layout-features` (`layoutFeatures` in `bakeFont()` and a runtime-baked `loadFont` request) takes comma-separated
tokens: `*` (first only) starts from every feature, `tag` or `+tag` adds, `-tag` removes. Features script shaping needs
(`ccmp`, `locl`, `rvrn`, `mark`, `mkmk`, `curs`, `rlig`, `rclt`, the direction and complex-script features) cannot be
removed. A tag the font never had is ignored and listed in the bake report, and `{ tag, value: 0 }` never throws.
Fonts baked before this change carry no record of dropped features and never throw. Rebaked fonts are smaller where
they used to carry alternates no text asked for. A full bake of a face too large for the subsetter to prepare (Noto
Sans CJK) keeps every feature and reports a `LAYOUT_FEATURES_KEPT` warning. Every bake also keeps the font's `.notdef`
glyph, so a `--unicodes` subset draws the font's box for a missing character (it drew nothing) and grows by that glyph's
rasters.

`--layout-features` is a direct-bake option. A discovery bake (`glyph bake` with no `--input`) has no equivalent:
`glyph bake --project-root . --layout-features smcp` fails with `direct font options cannot be mixed with project
discovery`, `glyph.fontFace()` has no layout-feature setting, and discovery always keeps the default set. For a font
whose text enables a discretionary feature, bake it directly to its own `.font.glb` with `--input`, `--output` and
`--layout-features`, and name that file in `glyph.fontFace()`. Discovery skips a `glyph.fontFace()` whose source is a
`.glb`, so it leaves that file alone. Do not bake directly over the file discovery writes for a `.ttf` or `.otf`
source: the next discovery bake replaces it with the default set.

`--unicodes` now works on CFF and CFF2 (`.otf`) fonts, which 0.1.0 could not rasterize as a subset. The subset holds only
the glyphs its code points reach and numbers them from zero, as a TrueType subset does, so a glyph ID read from one bake
of a font (`glyphs().glyphIds`, a raster `coverage.glyphIds` list) does not name the same glyph in another bake of it.
A subset of a font that kerns through the legacy `kern` table keeps source glyph IDs instead. Do not persist glyph IDs
across bakes; key cached shapes by the bake you read them from.

A font baked by 0.1 with `--msdf` does not load in 0.2, in any format: the MSDF generator changed, and loading a font
reads every format its file holds. Whichever format is requested, loading rejects with a `GlyphFontError` whose
message ends `a font baked by an earlier Glyph has to be baked again`. Rebake it
with the 0.2 CLI.

Serve each rebaked font from a new file name, such as `inter-latin.v2.font.glb` or a bundler's content-hashed URL
(Vite's `import fontUrl from './inter-latin.font.glb?url'`). A browser, CDN or service worker that cached the 0.1 file
under its old URL can keep serving it after the deploy, and that font fails to load. Fonts that 0.2 bakes at runtime
need nothing: its runtime cache never returns a 0.1 bake.

`glyph bake --yes` is removed (the CLI never prompts): delete it from scripts. `glyph bake --check` against a missing
output now fails with `STALE_OUTPUT` instead of a Node `ENOENT` stack.

Bakes also compress the MSDF, Slug, and Bitmap rasters by default, so fonts baked by 0.2 need 0.2 to load. Pass
`--compression=none` (`compression: 'none'`) to write them uncompressed, for example when a host serves `.glb` with
Brotli and the Bitmap or Slug download is smaller that way, or `--compression=zstd` for smaller files.

## Run `glyph migrate`

The 0.2 package ships its own migration command. After installing 0.2, run it in the project:

```sh
npx glyph migrate          # report only; changes nothing
npx glyph migrate --write  # apply the mechanical rewrites
npx glyph migrate --json   # the same report as data, for scripts and coding agents
```

It also runs before you install, from the project still on 0.1:

```sh
npx -p @pmndrs/glyph@0.2 glyph migrate
```

It reads the JavaScript, TypeScript, JSX and Vue files, the expressions in Vue templates included, and the
`package.json` scripts under the directory you give it (default: the current one). It skips dot-directories and
directories named `node_modules`, `dist`, `build`, `out` or `coverage`. It needs no `tsconfig.json`, no type information
and no Glyph source checkout. Every finding names a file, line and column, says what to do, and links the section of
this guide that covers it:

- **fix**: a rename or deletion with no decision in it. `--write` applies these: `withGlyphs` to `readGlyphs`,
  `breakApart()` to `split()`, the `order` prop on React `<Text>`, and `--yes` in `glyph bake` scripts.
- **review**: a removed or changed API whose replacement depends on the application, such as an `onError` handler in
  any of its spellings (`:on-error`, `:onError`, `@error` and `v-bind="{ onError }"` in a Vue template), a `caretAt`
  call, a `ThreeTextMaterial` literal, a lone `{ create }` material literal in JavaScript, a `glyph.init({ wasm })`,
  or a script or string that names one of the package's `.wasm` files. The command points at each one; you or your
  agent rewrite it by following the linked section.

`--write` scans every file before it writes one, so a failure leaves the project unchanged. Read the diff before you
commit it. The command has no type information, so it limits what it rewrites:

- A rename is a fix only in a file that imports `@pmndrs/glyph`, or that imports such a file through relative imports.
  A project module that re-exports the package is followed like the package. In any other file the same member name
  is a review.
- A rename in a Vue template and a destructured method (`const { withGlyphs } = text`) are always reviews.
- A member the file declares itself (`withGlyphs() { … }`) and a call on `this` are reviews, not fixes.
- `--yes` is removed only from the `glyph bake` command it follows, not from another command in the same script.
- A file that is not UTF-8 or does not parse is reported as `unparsed` and is never written.

The command does not see a 0.1 name behind a computed key, in a string, on a value that reaches the file through a
package other than Glyph, or in a Vue `v-bind` of an object held in a variable. It reports a read of `.error` or
`.onError` only when the same file shows that the receiver is a text, a group or a commit state; a read from a value
it cannot identify is not reported. Finish with the typecheck and tests of the project. The report ends with a
checklist of changes that have no single place in source: rebaking fonts, overflow, when layout runs, batching, ligatures and
results that change. Its last item before "Verify", "Search for what this command cannot see", lists the 0.1 names to
search for by hand. The command exits 0 when the scan completes, whatever it finds.

With a coding agent, give it this and the path the report prints as `guidePath`:

```text
Run `npx glyph migrate --write`, then `npx glyph migrate --json`. For each finding of kind "review", open the file at
the given line, read the section of the guide named in "guide", and make the change it describes. Then work through
"checklist". Run the typecheck and tests, and run `npx glyph migrate` again until it reports no fix.
```

## Rename borrowed reads

Rename `withGlyphs` to `readGlyphs` across core, Three, and TypeGPU call sites:

```ts
// 0.1
const glyphId = text.withGlyphs((glyphs) => glyphs.glyphAt(0).glyphId);

// 0.2
const glyphId = text.readGlyphs((glyphs) => glyphs.glyphAt(0).glyphId);
```

The callback still runs synchronously and returns its result unchanged. Exceptions still propagate, and the borrowed
view still expires when the callback returns or throws. Keep `glyphs()` for an owned full-layout copy; do not turn a
selected borrowed read into a full per-glyph scan merely because the method name changed.

## Rename split and use detached indices

Rename Three's `breakApart()` to `split()`:

```ts
// 0.1
const [glyphs, decorations] = text.breakApart();

// 0.2
const [glyphs, decorations] = text.split();
```

The tuple is still synchronous and independently owned, the source `Text` stays live, and callers still own attachment,
visibility, transforms, and disposal. `split()` queries current desired layout, including before the first render or
after an edit. It does not publish the source or unrelated labels; the returned copies own their realized data.

In 0.2, every `Glyphs` index is dense over drawable records. Spaces and other blank layout glyphs remain in
`text.glyphs()` but are absent from the detached object, so `glyphs.count` can be smaller than
`text.glyphs().glyphCount`. Do not zip or reuse indices between those two collections. `DetachedGlyph.sourceIndex` and
`ThreeGlyphMeasurement.sourceIndex` are no longer public. Use the detached object's own measurements to keep transforms
aligned:

```ts
const [glyphs, decorations] = text.split();

for (let index = 0; index < glyphs.count; index += 1) {
  const glyph = glyphs.glyphAt(index);
  const matrix = glyphs.measurements[index]!.originalMatrix.clone();

  matrix.elements[13] += Math.sin(index * 0.5) * glyph.fontSize * 0.1;
  glyphs.setMatrixAt(index, matrix);

  const outlineCacheKey = `${glyph.fontHandle}:${glyph.glyphId}`;
  // Equal keys describe the same shape; `glyph.key` still identifies the occurrence across reflow.
  void outlineCacheKey;
}

glyphs.dispose();
decorations?.dispose();
```

`fontHandle` is a non-owning plain number and `glyphId` is the glyph index in that font. Equal pairs identify an equal
outline. `glyphAt`, `outlineAt`, and the local/world matrix methods throw `RangeError` for non-integer or out-of-range
indices instead of returning a partial result.

For per-letter motion or colour that does not need independent objects, a material can read each glyph's index and
origin instead of splitting: see `glyphInfo` in the [changelog](./CHANGELOG.md).

## Move caret and selection reads to the editing methods

Three's `caretAt` and `selectionRects` and the `GlyphCaret` type are replaced by editing methods on Three `Text`,
TypeGPU text and `Pixi3DText`:

```ts
// 0.1
const hit = text.caretAt(x, y); // GlyphCaret | undefined
const rects = text.selectionRects(start, end) ?? [];

// 0.2
const position = text.hitTest({ x, y }); // TextPosition: { offset, affinity }
const caret = text.caret(position); // TextCaret: { rect, line, level, secondary, clipped }
const selection = text.rangeRects(Math.min(start, end), Math.max(start, end));
```

Code written against a `0.1.0-canary` that called `caretForOffset(offset)` uses `text.caret({ offset, affinity })`.

What changes in behaviour, not only in name:

- **Nothing is snapped or clipped.** `selectionRects` swapped a reversed range and clipped one that ran past the text.
  Every editing method now throws `TextOffsetError` for an offset that is not a whole number, is out of range, ends a
  reversed range, or is inside a grapheme. The error carries `method`, `argument`, the `offset` as given, `reason`,
  `textLength`, and the nearest valid boundaries `before` and `after`. Import `TextOffsetError` from `@pmndrs/glyph`.
- **A position has a side.** `GlyphCaret.leading` is replaced by `affinity`: `'downstream'` (the caret belongs to the
  grapheme that starts at the offset) or `'upstream'` (to the one that ends there). They differ at a soft wrap, where
  `upstream` is the end of the earlier line, and at a bidi boundary, where `caret().secondary` is the other caret.
- **Boundaries are graphemes, not shaping clusters, and they are the engine's.** A caret can stand inside a ligature,
  placed by the font's ligature carets when it has them. A conjunct, an emoji sequence, a flag and a combining sequence
  are one unit. `Intl.Segmenter` is not consulted and may disagree.
- **The methods never return `undefined`.** They prepare the text if a setter left it dirty, as `measure()` does.

`move(position, direction, unit, goalX?)`, `boundary(position, unit)` and `replace(start, end, insert)` are new; with
them an application builds its own editable field. Offsets are UTF-16 code units of `text.text`, and coordinates are
logical Text-local, +X right and +Y down, anchor included.

## Catch failures where you render

0.2 has no error callback and no per-text error read. Remove these, which no longer exist: `Text.onError`,
`TextGroup.onError`, the React `<Text onError>` and `<TextGroup onError>` props, the `onError` prop of the Vue `Text`
and `TextGroup` (written `:on-error`, `:onError` or `@error`), `Text.error`, `TextGroup.error`, the `failed` status of
`commitState()`, and `TextFrameError`, `TextFrameRejection`, `TextFrameSubject` and the `'frame-rejected'` error code.

**A failure found while rendering is thrown from the render.** A paragraph the engine refused, a publication the
renderer rejected, an engine restart, a fixed capacity exceeded and an exception from your own `onLayout` are thrown
from `renderer.render(scene, camera)` (TypeGPU: from the root's `draw()`), after the
frame was drawn and once per failure: the same standing failure is not thrown again on later frames, and the failed
text draws nothing until its input changes while its siblings draw. Catch it where you render, or let it reach your
global error handler:

```ts
try {
  renderer.render(scene, camera);
} catch (error) {
  report(error); // e.g. 'Glyph text "Hello" was not drawn: …' (the engine's error is `cause`)
}
```

In React, Vue and PixiJS 3D the framework calls the render and a throw would end its loop, so Glyph reports the failure
as an uncaught error and drawing goes on. Error reporters receive it, and so does a listener of your own:

```ts
window.addEventListener('error', ({ error }) => report(error));
```

The message quotes the first 40 UTF-16 units of the failed text, so a console or error report alone finds it; a refused
text's `commitState()` is `pending`. A publication the renderer rejected keeps the last accepted draw state and is not
retried by unchanged traversals: after repairing the cause, assign the material or other renderer-relevant state to
request a new attempt. GPU errors that Three only logs (a shader that does not compile, a lost device) are still only
logged. Engine traps no longer take a root down: the engine instance is replaced, every text restates itself, and the
next frame retries; an input that always traps is refused alone.

**Invalid input throws `GlyphInputError` from the call that gave it.** `createText`, setters and updates throw
`GlyphInputError` (`code: 'invalid-input'`, a `path` to the offending value, the original error as `cause`) instead of
`TypeError` or `RangeError`, and the previous value stays. Replace `instanceof TypeError` or `RangeError` checks around
setters with `instanceof GlyphInputError` or `error.code === 'invalid-input'`. Import `GlyphInputError` from
`@pmndrs/glyph`, and `GlyphErrorBoundary` from `@pmndrs/glyph/react`. A text longer than `maxTextUnits` UTF-16
units (default 65,536) is invalid input; raise it with `defineThreeConfig({ maxTextUnits })` if you hold longer
paragraphs. Lone surrogates no longer throw: they draw as U+FFFD.

**React.** An invalid prop reaches the nearest error boundary, on the first mount as on any update; without one inside
the canvas, the canvas unmounts. Wrap Text in `GlyphErrorBoundary`, from `@pmndrs/glyph/react`, inside the canvas:

```tsx
<Canvas>
  <GlyphErrorBoundary fallback={(error, reset) => null} onError={(error) => report(error)}>
    <Text font="Inter">Hello</Text>
  </GlyphErrorBoundary>
</Canvas>
```

**Vue.** Delete every `:on-error`, `:onError` and `@error` on `<Text>` and `<TextGroup>` by hand. 0.2 declares no
such prop, so a leftover one still compiles, is passed through as an attribute, and is never called.

An invalid prop and a FontFace that fails to load are thrown inside the canvas, and the component keeps its previous
value; one that has none yet draws nothing until the prop is corrected. TresJS renders the children of `<TresCanvas>`
through its own renderer, so only an `onErrorCaptured` in a component rendered inside the canvas receives these errors.
An `onErrorCaptured` outside the canvas and `app.config.errorHandler` never see them. With no handler inside the canvas,
a development build of Vue rethrows them as unhandled promise rejections and a production build only logs them to the
console. Wrap the text in a component of your own:

```vue
<!-- GlyphErrors.vue -->
<script setup lang="ts">
import { onErrorCaptured } from 'vue';

onErrorCaptured((error) => {
  report(error);
  return false; // handled here; otherwise Vue goes on to rethrow or log it
});
</script>

<template>
  <slot />
</template>
```

```vue
<TresCanvas>
  <GlyphErrors>
    <Text font="Inter">Hello</Text>
  </GlyphErrors>
</TresCanvas>
```

A failure found while rendering does not reach `onErrorCaptured`: it goes to the window's `error` event, as above, and
the TresJS loop goes on.

## Expect layout when you read, not when you set

A setter validates and records its value and marks the text dirty; it no longer lays the text out. A read (`measure`,
`glyphs`, `readGlyphs`, `boundingBox`, the editing methods, `split`) prepares that text first, and `glyph.shape()`
prepares every dirty text in one engine call before it publishes.

- Remove any `glyph.shape()` or `updateMatrixWorld()` you called only to make a read current.
- Before reading many texts between frames, call the new `glyph.prepare()`: it prepares every dirty text in one call and
  publishes nothing. A loop of reads without it costs one engine call per dirty text.
- Where 0.1.0 code read `measure()` after a frame to size something else, use `onLayout` (`text.onLayout`,
  `<Text onLayout>`, Vue `@layout`): it receives what `measure()` returns, before the frame that draws it. Writing a
  layout input of any text inside it throws `GlyphLayoutPhaseError`.
- `commitState()` `pending` now also covers "not prepared yet" and "held for its layout callback"; do not read it as
  "laid out but not drawn".
- `Text.boundingBox` is kept current only after it has been read once; `measure()` and `glyphs()` no longer refresh it.
  Read `text.boundingBox` (or call `computeBoundingBox()`) where you need the box. `boundingBox`, `measureGlyphs` and
  `split()` now include the anchor.
- A Three root keeps a private object, `@pmndrs/glyph-prepare`, as its Scene's first child. Code that walks
  `scene.children` by index or assumes the first child is its own must skip it. `root.attach(scene)` names the Scene
  before the first traversal; React and Vue call it for you.

## Choose batching and visibility deliberately

Top-level `TextGroup`s now use an automatic batch boundary. Keep the default `batching: 'auto'` when independently
hiding a group should skip its owned draws. Use `batching: 'shared'` to retain 0.1-style cross-group coalescing, or
`batching: 'group'` to force a nested boundary.

Frustum culling is on by default for every built-in draw: each draw is culled by a bound computed from the records it
draws. Set `frustumCulled = false` on a `Text`, an enclosing `TextGroup` or a `Glyphs` to submit every draw. Hiding a
group with `group.visible` still skips its owned draws under `batching: 'auto'`.

Equivalent `Text.set()` state is now a no-op. Assign `font` or `material` explicitly when the application needs resource
restaging.

## Build custom materials with `defineTextMaterial`

`ThreeTextMaterial` has two new required fields, `frustumCulled` and `boundsPadding`, so an object literal with only
`create` no longer type-checks, and draws of custom materials are now culled (0.1.0 computed no bound for them):

```ts
// 0.1
const wave: ThreeTextMaterial = { create: (context) => createWaveMaterial(context) };

// 0.2
const wave = defineTextMaterial((context) => createWaveMaterial(context), { boundsPadding: 0.25 });
```

`boundsPadding` (default `0`) is the furthest the vertex stage moves any vertex along any axis, in the units of
`context.position`. A material that displaces vertices must declare it, or pass `frustumCulled: false`, or its glyphs can
be culled while on screen. Every built-in material context now also carries `position` (the final draw-local position
the default material assigns to `positionNode`) and `paragraphPosition` (the unanchored paragraph-local position, +X
right and +Y up); both are safe in a vertex or a fragment node. A displacement assigns `material.positionNode` from
`position`.

JavaScript has no type check to stop the 0.1 literal. 0.2 still accepts `{ create }` at run time and culls its draws
with a `boundsPadding` of `0`, so a material that moves vertices can lose glyphs near the edges of the view without an
error. Find each literal by searching for `create:` and build it with `defineTextMaterial`.

## Check fixed-height text against the new overflow rule

`layout.overflow` applies when text does not fit a fixed `height` (in the last column with `columns`, or the last
region of a `flow`). Lines are judged by their line box, not their ink: a line that ends at or above the box's block
end fits, a line that starts inside the box and ends past it straddles the edge, and a line that starts at or below
the block end is outside.

| mode                  | 0.1.0 laid out and drew                                            | 0.2 lays out and draws                                                 |
| --------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `'visible'` (default) | lines that fit                                                     | lines that fit and the straddling line                                 |
| `'clip'`              | drew lines that fit; layout reads reported every line past the box | lines that fit                                                         |
| `'ellipsis'`          | lines that fit, the last ending in an ellipsis                     | the same lines; the ellipsis line fits its slot, so it can end earlier |

So a default paragraph with a fixed height now shows one more line, spilling over the box's edge, whenever its text does
not fit. Use `overflow: 'clip'` to keep 0.1.0's drawing. If you read `measure().lines` or `glyphs()` of a `'clip'`
paragraph to find the text past the box, measure it with an unconstrained `height` instead; no mode lays out lines
wholly outside the box. An `'ellipsis'` paragraph keeps the same lines, but its last line can keep fewer characters: see
[Expect these results to change](#expect-these-results-to-change). `measure().overflowed` and `contentHeight` are
unchanged. With an `at-most` height, the measured `height` follows the lines laid out: it can grow under `'visible'`
(the straddling line, capped at the limit) and shrink under `'clip'` (no longer capped by lines past the box).
Integrations that read `primitive.clip` or a draw's `clip` now always see `undefined`: no overflow mode draws outside
its box, so nothing needs a clip boundary.

## Remove `order`

Three `Text` properties no longer accept `order` (`createText({ order })`, `text.set({ order })`): it was typed but
never read, and Three paints in scene order with `renderOrder`. Delete it. The R3F `Text` props never declared it, and
the Vue `Text` took it only as a pass-through attribute; delete it there too.

## Bind a sampler with the TypeGPU Bitmap page

Only hosts that compose `@pmndrs/glyph/shaders/typegpu` themselves and bind `TypeGpuBitmapPageLayout` are affected;
`@pmndrs/glyph/typegpu` and `@pmndrs/glyph/three/typegpu` need no change. The canonical Bitmap fragment now samples its
page with filtering, as `/three` always has, instead of loading the nearest texel, so the layout carries the sampler:

```ts
// 0.1.0
root.createBindGroup(TypeGpuBitmapPageLayout, { page });

// 0.2.0
const sampler = root.createSampler({ magFilter: 'linear', minFilter: 'linear' });
root.createBindGroup(TypeGpuBitmapPageLayout, { page, sampler });
```

A host that replaces `bitmapCoverageSlot` owns its own read and changes nothing.

The sampler is the host's choice of filter: bind `root.createSampler({ magFilter: 'nearest', minFilter: 'nearest' })`
to read the nearest texel of a pixel-art strike, as the integrations do under `bitmapFilter: 'nearest'`. The WGSL is the
same either way. The integrations take that choice per handle, through `defineThreeConfig`, `defineTypeGpuConfig` or
`definePixi3DConfig({ bitmapFilter: 'nearest' })`; `'linear'` is the default and the 0.1.0 `/three` read.

## Read glyph counts and ink bounds after `measure()` deliberately

`measure()` returns every `ParagraphLayoutSummary` field it returned in 0.1.0, but some of their values change. In
0.1.0, until a read such as `glyphs()` had positioned the text's glyphs, `measure()` returned `inkBounds: undefined`
and, for each line, `glyphStart: 0`, `glyphCount: 0` and `inkBounds: undefined`. In 0.2 those fields hold the ink
boxes and glyph ranges from the first `measure()`. Code that read `inkBounds === undefined` or a line's
`glyphCount === 0` as "not positioned yet" must stop relying on it.

A read that only needs the paragraph's box, lines and baselines no longer positions glyphs: `glyphCount`,
`missingGlyphCount`, `inkBounds` and each line's `glyphStart`, `glyphCount` and `inkBounds` are computed the first time
you read one of them. They describe the text as it was when `measure()` returned, even if you edit it before reading
them. Reading them right after `measure()` can cost a second engine call the first time; once a text's caller reads
them, its next `measure()` answers them in the same call, and a short single-line label always does. Read only the
fields you use in hot paths such as a resize loop.

## Update a React Three Fiber v10 application

Install Fiber 10.0.0-beta.1 with Glyph 0.2 if your application uses Fiber v10. The beta accepts React and React DOM
19.0 through 19.3. Glyph's v10 peer range starts at 10.0.0-alpha.6. Fiber 9.7 and later stay supported.

```sh
npm install @pmndrs/glyph@0.2 @react-three/fiber@10.0.0-beta.1
```

Update these parts of a v10 scene that uses Glyph (Fiber's
[v10 migration guide](https://r3f.docs.pmnd.rs/next/migration/v10) and
[breaking changes](https://r3f.docs.pmnd.rs/next/migration/breaking-changes) cover the rest):

- **Import from `@react-three/fiber`.** The root entry now renders with `WebGPURenderer`, which Glyph's node materials
  need. Beta.1 removes the `@react-three/fiber/webgpu` and `@react-three/test-renderer/webgpu` entries. Use their
  package roots. The Fiber `/legacy` entry uses `WebGLRenderer`, which cannot draw Glyph's node materials.
- **Pass a custom renderer through `renderer`.** Read the renderer from `state.renderer`. Fiber v9 applications
  continue to pass an initialized `WebGPURenderer` through the async `gl` factory.
- **Import `useRenderPipeline` from `@react-three/tsl`** to post-process a scene with Glyph text. Fiber no longer
  exports it.
- **Animate text outside the `physics` phase.** `physics` now runs on a fixed 1/60 s step: a
  `useFrame(callback, { phase: 'physics' })` runs zero or several times per rendered frame, each with
  `delta === 1/60`, so text it moves or edits holds still on some frames and is laid out more than once on others.
  Use the default `update` phase for per-frame text changes.

## Update TypeGPU to 0.12.10

Only applications that install `typegpu` are affected. The `typegpu` peer range starts at 0.12.10 (0.1 accepted
0.12.5) and `@typegpu/gl` at 0.12.9 (0.1 accepted 0.12.4), so npm warns about an older install. Each `@typegpu/gl`
release requires one exact `typegpu` version, so update the two together; `@typegpu/three` 0.12.1 is still accepted.

From 0.12.10 `root.createCommandEncoder()` is stable. Replace `root['~unstable'].createCommandEncoder()` with it; the
`~unstable` spelling is deprecated.

## Opt in to glyph outlines

Outlines are new and optional. Bake with `glyph bake --outlines` to retain outlines for any raster format. The three
read paths have different ownership:

- `text.readGlyphs((glyphs) => glyphs.outlineAt(index, target?))` returns typed-array views valid only inside the
  callback. Copy the arrays before retaining them.
- `text.glyphs().outlineAt(index)` returns owned contours indexed by the complete layout, including blank glyphs.
- `glyphs.outlineAt(index)` on the object returned by `split()` returns owned contours at the same dense drawable index
  used by `glyphAt`, `measurements`, and the matrix methods.

Outlines use em units with y down and the pen position as their origin. A detached matrix uses Three's y-up local space,
so scale outline coordinates by `glyph.fontSize`, negate y, and place them through that glyph's matrix.

Glyph 0.2 supports the static TrueType and CFF outline sources accepted by the baker. Outline-format metadata, CFF2, and
variable-font axes are deferred; 0.2 does not ship that support. Consume the named 0.2 fields and tolerate future extra
metadata rather than inventing a `format` discriminator.

## Update a renderer integration

Skip this section unless you implement a renderer against `@pmndrs/glyph/core`, `@pmndrs/glyph/shaders/tsl` or
`@pmndrs/glyph/shaders/typegpu`.

**Instances carry a glyph index.** An MSDF or Slug instance no longer carries its atlas rectangle or band tables; the
shader reads the per-glyph record from a `glyphs` table (`MSDF_GLYPH_TABLE_STRIDE`, `MSDF_GLYPH_TABLE_LAYER_STEP`,
`SLUG_GLYPH_TABLE_STRIDE`).

| Item                        | 0.1.0                                                                                                  | 0.2                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `msdfSchema` buffers        | `rect`, `uvRect`, `uvBounds`, `color`, `effectColor`, `page` (`x, y, z, page`)                         | `rect`, `color`, `effectColor`, `effect` (`shadowX, shadowY, outlineWidth, glyph`)                                                                  |
| `msdfSchema` glyph record   | f32 `bearingX … uvMaxY` (10 lanes); u32 `page`                                                         | f32 `bearingX, bearingY, width, height`; u32 `glyph`                                                                                                |
| MSDF `atlas` resource group | `texture` (`texture-array`, `rgba8unorm`), `pixelRange`, `effectScale`                                 | `pages` (a buffer holding an in-process token; resolve it with `msdfBakedPages`), `pixelRange`, `effectScale`, `glyphs` (a buffer: the glyph table) |
| `slugSchema` buffers        | `rect`, `color`, `planeRect`, `bandTransform`, `inverseFontSize`, `tableStarts`, `bandCounts`          | `rect`, `color`, `glyph` (u32 lanes `glyph, unused1`)                                                                                               |
| `slugSchema` glyph record   | f32 8 lanes, u32 6 lanes                                                                               | f32 `bearingX, bearingY, width, height`; u32 `glyph`                                                                                                |
| Slug `page` group           | `curves` (texture `rgba16float`), `headers` (texture `r32uint`), `references` (texture `r32uint`)      | `headers` (texture `r32uint`), `curves` (buffer), `references` (buffer), `glyphs` (buffer)                                                          |
| tsl `TslSlugPageResources`  | `headerTexture, headerWidth, curveTexture, curveWidth, referenceTexture, referenceWidth`               | `headerTexture, headerWidth, bandCurveTexture, bandCurveWidth` (one `rgba32uint` texel per band entry)                                              |
| typegpu shader slots        | `slugCurveTexelSlot`, `slugCurveWidthAccessor`, `slugReferenceTexelSlot`, `slugReferenceWidthAccessor` | `slugBandCurveTexelSlot`, `slugBandCurveWidthAccessor`; the reference pair is removed                                                               |
| typegpu `SlugShaderPage`    | `loadHeader, headerWidth, loadCurve, curveWidth, loadReference, referenceWidth`                        | `loadHeader, headerWidth, loadBandCurve, bandCurveWidth`                                                                                            |
| `decorationSchema` buffers  | no baseline                                                                                            | adds `baseline`, one float per decoration row, read only by a pixel-snapped decoration                                                              |

The MSDF atlas is no longer one texture the package uploads whole: `msdfBakedPages(pages)` returns the baked pages, and
the renderer makes resident only the cells of glyphs it draws, before the frame that draws them. MSDF quads are trimmed
to the ink. Slug curve pages are sized to the rows they hold, so do not assume a power-of-two height or a 4,096-texel
width.

**Root hooks and the text controller.** `GlyphRootShapeHooks` gains `prepared()` (after the batch preparation, before
staging), `layout()` (run layout callbacks; every root is prepared, none is published), `unchanged()` (the root settled
without a publication) and `invalidated()` (a setter left the root needing a frame). An integration that resolved
anchors or read measurements inside a setter does it in `prepared()` now. `controller.update()` no longer enters the
engine and no longer throws engine status errors, and while `layout()` hooks run it throws `GlyphLayoutPhaseError` for a
change to a layout input. `GlyphTextController.editing` carries the editing queries.

**Behaviour to handle.** Three materials survive instance-buffer growth: the material is kept and pointed at the new
buffers, so a material factory with side effects per call sees fewer calls. The first frame that shows a new MSDF effect
combination compiles a material (Three) or pipeline (TypeGPU) for it. TypeGPU `createText` writes the unanchored
`position`; the anchored position is written when `glyph.shape()` accepts the text. The `typegpu` peer reads
`process.env.NODE_ENV` unguarded, so loading `/typegpu` or `/three/typegpu` as unbundled browser ESM needs a bundler or
a `process` shim.

## Ask for ligatures

0.1 let a font join letters and signs in every text: `fi` in a book face, `->` and `!=` in a coding font. 0.2 draws them
apart unless a style asks for them. No error tells you where a text needs them. Most text only looks plainer and can be
a little wider or narrower, but an icon font used by name shows the name instead of the icon.

```ts
// 0.1: joined without asking
three.createText({ font: serif, text: 'office', style: { fontSize: 24 } });

// 0.2: the same picture
three.createText({ font: serif, text: 'office', style: { fontSize: 24, ligatures: 'normal' } });
```

- `'normal'` turns the OpenType features `liga`, `clig` and `calt` on. `'none'` is the default and turns them off again
  inside a text that has them.
- A span inherits the setting like the font size, and apart from `features`: a span that sets only `features` keeps the
  ligatures around it, and a span that sets only `ligatures` keeps the features around it.
- A tag named in `features` wins for its text or range: `{ tag: 'liga' }` joins without the setting, and
  `{ tag: 'liga', value: 0 }` parts the letters with it.
- **Arabic, Syriac and Khmer need no change.** Their required joins, such as Arabic lam-alef, are drawn either way.
- **Icon fonts used by name need it.** Fonts that turn a typed name into an icon through ligatures, such as Material Icons,
  draw the letters of `home` without it. Set `ligatures: 'normal'` on the icon's text or span.
- **Korean in Noto Sans CJK** has narrower spaces between words without it, unless the style names the language. Set
  `language: 'ko'`, or `ligatures: 'normal'`.
- Some fonts keep a few forms of a script in these features: the joined shape of Bangla রু, some Gurmukhi syllables, a
  Balinese letter with its tedung, the place of Modi vowel signs. Some handwriting fonts, such as Dancing Script, join
  pairs like `br` and `or` with them. Set `ligatures: 'normal'` for text in these scripts and fonts.

## Expect these results to change

0.2 produces these without a change to your code, so tests or snapshots that pinned 0.1.0 output will move. One of
them does need a code change: a check for `lineCount === 0`, which empty text no longer satisfies.

- Empty and newline-only text have lines: `""`, `"\n"` and `"\n\n"` measure 1, 2 and 3 lines (they had none), and an
  empty paragraph reports a known, empty ink box. Code that treated `lineCount === 0` as "empty" must test the text.
- Word wrapping at boundaries that need local reshaping (Arabic, Devanagari, CJK, contextual Latin) keeps shaping
  context, so those line breaks, measurements and glyph positions differ from 0.1.0's incorrect output. Line breaks
  after opening quotation marks follow UAX #14 rule LB15a.
- An ellipsis line fits its slot, so it can keep fewer characters than 0.1.0 kept. In a 160-unit-wide paragraph of
  16 px Inter, the line 0.1.0 ended `jumps over the lazy…` now ends `jumps over the laz…`, and `measure()` reports
  one glyph fewer.
- An ellipsis sits at the end side of a right-to-left line, and right-to-left lines fill exclusion slots in reading
  order.
- The OpenType `rand` feature is no longer applied by default. In 0.1, text in a font with a `rand` lookup had
  each covered glyph replaced by a pseudo-randomly chosen alternate, the same sequence on every run, unless it
  set `{ tag: 'rand', value: 0 }`. In 0.2 that text shapes with the font's default glyphs, so its glyph ids and
  advances can change. Enabling `rand` explicitly still selects the first alternate, or the nth with `value: n`,
  as in 0.1; no value selects a random one.
- TypeGPU Bitmap text is filtered like `/three` Bitmap text, so a strike drawn off its pixel grid is no longer aliased.
- Slug glyphs with a curve ending on a curve-page row end (16 glyphs of full Inter, 19 of Dancing Script) draw whole.
- Text with a lone surrogate no longer throws `RangeError` when it is created or set. It lays out and draws U+FFFD in
  place of each one, and `text.text` returns the string as assigned.
- Fixed-height text lays out different lines under `overflow: 'visible'` and `'clip'`: the default shows one more
  line, and `'clip'` reads report fewer. See
  [the overflow rule](#check-fixed-height-text-against-the-new-overflow-rule).
- `measure()` reports `inkBounds` and each line's `glyphStart`, `glyphCount` and `inkBounds` from the first read,
  where 0.1.0 reported `undefined`, `0`, `0` and `undefined` until the glyphs had been positioned. See
  [Read glyph counts and ink bounds](#read-glyph-counts-and-ink-bounds-after-measure-deliberately).

## Verify the migration

At minimum, verify:

- `npx glyph migrate` reporting nothing left to rewrite;
- `glyph.init()` resolving with the deployed binaries if the application passes `wasm` or hosts the `.wasm` files;
- every font rebaked, and no `GlyphInputError` naming a dropped layout feature;
- callback return inference, exception propagation, and borrowed-view lifetime for `readGlyphs`;
- first-render and edited-copy parity, tuple ownership, source independence, and disposal for `split`;
- blank-containing text, detached counts, detached measurement alignment, and `RangeError` handling;
- caret, hit-test and selection code against `TextOffsetError` for reversed or out-of-range input;
- a `try`/`catch` (or error boundary) around rendering, and no remaining `onError` or `error` reads;
- the intended draw count and manual visibility behavior for each `TextGroup` batching mode;
- custom materials that move vertices declare `boundsPadding` and stay visible at the screen edges;
- fixed-height text under the default `overflow: 'visible'`;
- outline absence errors and outline placement if the application uses `--outlines`.

### Without a type checker

A JavaScript project has no typecheck to find a 0.1 name that `glyph migrate` did not see, and 0.2 reports only some
of them at run time. A removed export fails when the module is linked (Node:
`SyntaxError: The requested module '@pmndrs/glyph/three' does not provide an export named 'TextFrameError'`), and a
removed method throws when it is called (`TypeError: text.withGlyphs is not a function`). The others are accepted and
do nothing. Search the source, templates and `package.json` scripts for the names that the report's "Search for what
this command cannot see" item prints:

| Search for                                                | In 0.2 it                                                 | Do this                                                                     |
| --------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------- |
| `withGlyphs`                                              | throws when called                                        | rename to `readGlyphs`                                                      |
| `breakApart`                                              | throws when called                                        | rename to `split`, and index the result by its own `measurements`           |
| `caretAt`, `caretForOffset`, `selectionRects`             | throws when called                                        | use `hitTest`, `caret` and `rangeRects`                                     |
| `sourceIndex`                                             | reads `undefined`                                         | index the object `split()` returns by its own `measurements`                |
| `onError`, `on-error`, `@error`                           | is accepted and never called                              | delete it and [catch where you render](#catch-failures-where-you-render)    |
| `.error` on a text, a group or a commit state             | reads `undefined`                                         | delete the read                                                             |
| `TextFrameError` and the `.rejection` read from one       | fails the import                                          | delete the import and the code that used it                                 |
| `'failed'` compared with a `commitState()` status         | never matches                                             | delete the branch; a text that is not drawn as authored is `pending`        |
| `'frame-rejected'` compared with an error code            | never matches                                             | delete the branch                                                           |
| `order` in `createText`, `set` or a `<Text>`              | is accepted and ignored                                   | delete it                                                                   |
| `lineCount` compared with `0`                             | is false for empty text, which has one line               | test the text                                                               |
| `text-shaper.wasm` in a script, a config or a `new URL()` | must be the 0.2 file: `glyph.init()` rejects a 0.1 shaper | [deploy the 0.2 binaries](#deploy-custom-wasm-with-the-matching-javascript) |

Three more have no name in that list. Search for `create:` to find a material literal, which 0.2 accepts and culls
with no padding ([build it with `defineTextMaterial`](#build-custom-materials-with-definetextmaterial)); for
`instanceof TypeError` and `instanceof RangeError` around `createText`, a setter or an update, which never match
because the error is now a `GlyphInputError`; and for `--yes` after `glyph bake`, which fails with
`Unknown argument: --yes`.
