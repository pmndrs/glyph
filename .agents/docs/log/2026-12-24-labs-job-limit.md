---
type: Log Entry
title: 'Performance job limit is 30 minutes'
generated:
  by: process:docs-new
  at: '2026-12-24T22:52:49Z'
---

Baking each font once per installed package took most of the time out of a Labs case process, so the minute table
behind [Package Labs](../packages/benchmarks.md) was replaced with the slower side of each file in run 51677768347
(ubuntu-24.04, 4 blocks). A release's longest part is about 13 minutes of comparison instead of about 98, and the measure
job's limit drops from 150 to 30 minutes. The four parts, the 20-minute pull-request budget and the 4 blocks are
unchanged. The workflow test now also requires the limit to leave a quarter over a full pull-request budget.
