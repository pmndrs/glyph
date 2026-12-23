# Engine benches

[Labs](https://github.com/pmndrs/labs) benches for engine work that is not released: the shaping VM, the flat layout
engine and the renderer. They do not run in CI. They need a macOS machine with Rust, Zig 0.16, Clang and a directory of HarfBuzz source.

| File              | Question                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `shape.bench.ts`  | What does shaping cost, for an edit-sized piece (32 units) and a paragraph (512)?               |
| `load.bench.ts`   | What does it cost to go from a font's bytes to its first shaped line?                           |
| `axis.bench.ts`   | What does one step of an animated font axis cost, with the line shaped again?                   |
| `edit.bench.ts`   | What does an edit cost in the flat engine and in today's, down to published instances?          |
| `render.bench.ts` | What does a frame of 1,000 labels cost with TypeGPU and Three.js, on the processor and the GPU? |

The shapers are `vm` (a font compiled to a program), `shipped` (the vendored HarfRust with its shortcut for simple text,
as Glyph ships it), `harfrust` (its current release) and `harfbuzz`. Each is built for this machine and for Wasm behind one
C interface (`harness/`), and always reported both ways. HarfBuzz is built at `-O3`.

## Run

```sh
node build.mts --vm <revision> --harfbuzz <source> [--variable <font.ttf>] [--flat <built worktree>] [--name <name>]
pnpm exec labs @shape             # or @load, @axis, @edit; -F "Latin prose" narrows it
node build-renderer.mts <built worktree> [name]   # the renderer of a worktree, for @render
node compare.mts <name> <name> [@shape]           # two builds of the VM or the renderer, alternating in fresh processes
```

`build.mts` checks that every arm gives the glyphs, clusters, advances and offsets HarfBuzz gives for every text, and fails
when one does not. Run it again after a change to the VM.

## What makes a result count

- Close what else uses the processor. `compare.mts` puts both sides under the same load, but a busy machine still widens
  the smallest change it can see.
- Read the verdict, not two numbers from separate runs. Labs calls a change slower or faster only when eight fresh
  processes a side agree and the change is above 3%. `inconclusive` is not `neutral`.
- Compare two renderers from the same commit of main, or what else changed between them counts too. Each reads the font of
  its own worktree.
- Comparisons wait for each other, so one that seems to hang may have another in front of it.
- Texts come from a seed (`texts.ts`) and no long stretch repeats, so a cache cannot learn them.
- A bench returns the checksum of its output, so a build that shapes something else fails the comparison.
- `compare.mts` with the same name twice has to say `neutral` everywhere. Do that first on a new machine.
