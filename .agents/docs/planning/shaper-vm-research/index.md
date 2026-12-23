# Shaper VM research

Sources gathered on 2026-12-22 for the [shaper VM](../shaper-vm-brief.md). Numbers from other fields choose experiments;
they are not evidence about text shaping. Tests tagged [LOCAL] ran on one Apple M4.

- [Report](report.md) — the techniques ranked, with evidence, risks and the test that would end each one.
- [Font engines and font bytecode](font-engines.md) — how shipping shapers and font VMs run, cache and compile large layout tables, and what blocks merging lookups.
- [Matching many rules at once](parallel-matching.md) — Regex, transducer, packet-classification and SIMD parsing methods judged for short runs of glyph classes.
- [Bytecode VM design](vm-design.md) — dispatch, pre-decoding, block opcodes, program shrinking and small runtimes, with measured effects.
- [Wasm SIMD and compact tables](wasm-simd-tables.md) — browser support, instruction costs, short-run tests and Unicode table encodings at the end of 2026.
- [Learning and checking behaviour from outside](indirect-observation.md) — automata learning, differential testing, probe fonts, hidden state and proofs of compiled rules.
- [Experiment log](experiments.md) — every idea tried on the VM, with its result, kept or dropped.
