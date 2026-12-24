---
tags: [tsl]
max_turns: 60
timeout_seconds: 1500
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

`overlay-scene.js` is our HUD test scene on WebGLRenderer. When I swap in WebGPURenderer (three 0.188.0 is installed)
the picture changes: the panel stacking is different and the glass strip looks lighter.

Write `overlay-scene.webgpu.js` exporting `async function renderScene(canvas)` that draws the same frame with
WebGPURenderer on the WebGPU backend and resolves once the frame is drawn. The 64x64 canvas has to match the WebGL
picture within 3 per channel; we diff screenshots. Do not change what the scene is meant to look like. Write
`report.md` explaining what caused each difference, what you changed, how you verified it, and anything you could not
match.

Input files: overlay-scene.js
