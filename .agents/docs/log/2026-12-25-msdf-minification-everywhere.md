---
type: Log Entry
title: 'Small MSDF text filter in every renderer'
generated:
  by: process:docs-new
  at: '2026-12-25T00:22:21Z'
---

`msdfMinification` on the Three, TypeGPU and PixiJS 3D configs, and `msdfMinifiedFragment` on `/shaders/typegpu`,
bring the filter of `msdfShader({ minification: true })` to every renderer. The filter is for small text that moves, where it shimmers less; still text
gets softer, so it stays opt-in, and an app that supersamples its scene does not need it. The TypeGPU-based paths take the rules from `shaders/typegpu/msdf/distance.ts`. The TSL shader
states them itself and shares only the tap constants, from `shaders/shared/msdf-minification.ts`. The atlas stays
level 0 only (D-108). Ownership and limits are in [the package concept](../packages/glyph.md). Off-option WGSL and GLSL equal the
previous programs. The `msdf-small` parity scenes hold 8 to 20 px fill and outline to Three with no pixel over the
existing tolerance.
