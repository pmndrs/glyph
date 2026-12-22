---
type: Decision
title: 'Draw vector shapes through optional entry points'
description: 'Vector shapes and SVG are part of Glyph, load only from their own subpaths, and share one shader and one state layout across renderers.'
decision_status: Accepted
decided: '2026-12-22'
generated:
  by: process:docs-new
  at: '2026-12-22T04:09:58Z'
---

# Draw vector shapes through optional entry points

## Decision

Vector shapes live in `@pmndrs/glyph` and load only from `/shape` and an integration's own `/shape` entry. No text entry
imports them and they import no text engine. Path encoding, the outline atlas and the state layout in `src/shape/` are
renderer-neutral; an integration adds drawing and scene objects. Strokes are evaluated on the GPU from the centre line and
are not expanded into outlines on the CPU.

## Why

Many applications draw text alone, and one entry for both would charge them for shapes. A separate package would have
duplicated the Slug shader, which fills need unchanged. Expanding strokes on the CPU re-encodes a path for every change of
width, dash or trim; measuring them in the fragment stage costs one state write, and one instance per segment.

## Consequences

Additive; supersedes nothing. A shape's outline changes by replacing its path, which encodes the new one and uploads the
atlas. Gradients, masks and text inside SVG documents are not drawn; `parseSvg` names what it met.
