---
type: Log Entry
title: 'Affected-benchmark selection and sharded release comparison'
generated:
  by: process:docs-new
  at: '2026-12-23T18:15:20Z'
---

A push to `main` measured `full` alone for 76 minutes (run of 21a3b0210), with no baseline, and the next merge usually
cancelled it. It is no longer measured. Release tags now compare `full` and `adapters` with the previous stable release
in parallel jobs, and pull requests measure the bench files a changed path can load. See CI routing in
[benchmarks](../packages/benchmarks.md). This departs from D-370's "pushes to `main` always run `full`".

"Affected" compares the packed candidate with the packed baseline instead of mapping changed source paths, which had
selected everything for lockfile, manifest and generator changes that ship no benchmarked difference. Evidence for
comparing bytes: the CI candidate of 5f54b399 and its published canary differ only in `package.json`, as do three pairs
of canaries across commits without source changes. Replaying eight such commits selects nothing but one runner `smoke`.

A slowdown beyond 10% warns and leaves the run green, on pull requests and releases alike; only something that was not
measured fails a run or a shard. The package ships without waiting for the report, so a red run there could only report,
not protect.

The first report on Labs 0.16 ended `incomplete`, with nothing slower and two of six benches unable to resolve less than
±5.5%. A bench without an answer is therefore named, and neither warns as a slowdown nor counts as neutral.

The first full run on Labs 0.16 (51651556550) measured every file but `adapters` at far above the Labs 0.9.0 table: a
full comparison takes about 98 minutes at its longest shard, on a release and with `benchmark:full`. Releases now use the
4 blocks pull requests use, the job limit is 150 minutes, and a test ties that limit to the measured estimates.

Splitting `full` with `--files` had dropped the check that all cases ran, releases included. The report job now counts
the cases across the shards of a full plan.
