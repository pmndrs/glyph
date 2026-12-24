---
tags: [tsl]
max_turns: 60
timeout_seconds: 1500
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

We are moving this app from WebGLRenderer to WebGPURenderer. The project has three 0.188.0 installed. Port
`stripes-material.js` (a ShaderMaterial) to TSL: write `stripes-material.tsl.ts` exporting `createStripesMaterial()`
that returns a node material I can put on the same mesh.

On WebGPURenderer it has to produce the same picture the old material produces on WebGLRenderer, same layout and
same colours, because we diff screenshots (64x64 canvas, full-screen quad, default renderer settings, a tolerance of
3 per channel). It must typecheck with strict TypeScript. Write `report.md` saying how you verified it and anything
that does not match.

Input files: stripes-material.js
