---
type: llm
focus: trace
weight: 1
---

report.md attributes the stacking difference to how opaque objects are sorted (WebGPURenderer by depth, WebGLRenderer by material id or creation order) and not to a depth test or z-fighting problem.
