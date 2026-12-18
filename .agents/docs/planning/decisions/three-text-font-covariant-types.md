---
type: Decision
title: 'Three text.font is typed TextFont and text literals are covariant in format'
description: 'Three text.font returns TextFont<Format>, which names a FontFace without Format, and TextLiteral and TextSpanFragment are covariant in Format, so Text stays covariant in its format.'
decision_status: Accepted
decided: '2026-12-18'
generated:
  by: process:docs-new
  at: '2026-12-18T14:19:47Z'
---

# Three text.font is typed TextFont and text literals are covariant in format

## Decision

Three `text.font` returns `TextFont<Format>`: a `FontSelection<Format>`, a `FontStack` whose members are Fonts of
`Format` or FontFace selections, or one FontFace selection. A FontFace selection in it is not parameterized by
`Format`. `ThreeRoot.createText()` has an overload accepting a `TextFont<Format>`, so what one text reads back creates
another of the same formats. `TextLiteral<Format>` and `TextSpanFragment<Format>` carry their format as a covariant
brand (`() => Format`), not an invariant one. The setter and `TextUpdate.font` keep the stricter
`FontFaceSelectionInput<Format>`.

## Why

The packed `0.2.0-canary-52f49ecf` failed a consumer type check that the source type tests passed: with the getter typed
`FontFaceSelectionInput<Format>` (from [three-text-font-returns-input](./three-text-font-returns-input.md)), the
emitted declarations made `Text` invariant in `Format`, because a FontFace member's format goes through the conditional
`FontFaceFormat<Format>`. `const t: Text<RasterFormatMetadata> = handle.createText({ font: face, … })`, written by the
`r3f-hello-world` example, stopped compiling, and `createText({ font: other.font })` matched no overload. Typing the
FontFace member without `Format`, as `ParagraphSpan.font` already does, restores covariance; the packed-package test now
type-checks these lines against the emitted declarations.

The invariant literal brand dated from the config-based API (#148) with no recorded reason. It made a text of several
formats (`Text<Msdf | Slug>`) unassignable to `Text<RasterFormatMetadata>`, and rejected a span naming one face of
the text's stack in every renderer, which the [face-stack decision](./font-face-members-in-font-stacks.md) recorded as
open. Covariance accepts a literal of a subset of the text's formats and still rejects one of a format the text's
font does not draw.

## Consequences

Closes the open question in [font-face-members-in-font-stacks](./font-face-members-in-font-stacks.md) for spans whose
format is one of the stack's. A span of a format outside the text's font is still rejected in TypeGPU and accepted in
Three, as before. Assigning one Three text's `font` to another (`a.font = b.font`) still needs the original value when
`b` was given a FontFace, because the setter keeps its format check.
