---
type: Log Entry
title: 'Vue Text props are type-checked in templates and TSX'
generated:
  by: process:docs-new
  at: '2026-12-07T13:14:20Z'
---

The Vue `Text` component in [packages/glyph/src/vue.ts](../../../packages/glyph/src/vue.ts) accepted any value for
every named prop in single-file-component templates and TSX: `<Text :text-style="42">` and `<Text :font="42">` compiled.
Published 0.1.0 behaved the same.

Cause: `TextComponent` built its props as `Omit<VueTextProps<…>, 'font'>`. `VueTextProps` carries a pass-through
`[name: string]: unknown` index signature, so `keyof` is `string` and `Omit` kept only the index signature. The
instance `$props`, which templates and TSX check against, also typed `font` as an unconstrained type parameter.

Change: the named props moved to an unexported `VueTextSharedProps` that `VueTextProps` extends, the element props
intersect it with `font` instead of using `Omit`, and the `Selection` type parameter is constrained to a font
selection. No exported name was added or removed.

Checked: `tests/types/vue-text-tsx.test.tsx` now holds six `@ts-expect-error` cases (a number and a non-font object
for `font`, a number and a wrong `fontSize` for `textStyle`, wrong `constraints` and `pixelSnapping`) beside an
accepted family name with pass-through `position` and `renderOrder`. Against the packed build, `vue-tsc` 3.4.1 on
`@tresjs/core` 5.8.3 and `vue` 3.5.46 rejects the same four wrong `font` and `text-style` values in a `.vue`
template and accepts the README sample.
