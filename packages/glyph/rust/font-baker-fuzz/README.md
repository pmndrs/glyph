# Font baker coverage-guided fuzzing

This isolated workspace uses libFuzzer against package-owned Rust boundaries. `bake_font` exercises
the shaping-data baker, while `mtsdf_outline` exercises bounded contour streams through the candidate
generator's intersection cleanup and MTSDF generation. It is intentionally outside the product crate
workspaces: the product remains on stable Rust `1.97.1`, while this directory pins exact
`nightly-2026-06-01` / rustc commit `14210df0e` required by libFuzzer.

The nested mise configuration consumes this directory's `rust-toolchain.toml` and installs exact
`cargo-fuzz` 0.13.2. From the repository root:

```sh
pnpm scripts run font-baker:fuzz-rust
pnpm scripts run font-baker:fuzz-mtsdf
```

For a bounded verification run:

```sh
pnpm scripts run font-baker:fuzz-rust -- -runs=1000
pnpm scripts run font-baker:fuzz-mtsdf -- -runs=1000
```

The seed is fixed unless `-seed=<n>` is given. `.github/workflows/fuzz.yml` runs both targets and the artifact
validator weekly and on manual dispatch with a new seed each time, prints the seed and the command that repeats it,
and uploads the failing inputs. It never runs on pull requests.

The nightly exception is confined to this workspace and never builds the distributed Wasm or product crate. A compiler
or runner upgrade changes the exact pins, lockfile, drift test, package reference, and version contract in the same
atomic commit. The Rust check lane also runs rustfmt and Clippy over both targets with the product's stable toolchain,
so an API change that breaks one fails on its pull request. Minimized failures must be copied into the checked-in
malformed corpus and gain an ordinary stable-toolchain regression test before transient artifacts are cleared. The
evolving local libFuzzer corpus and crash artifacts live under ignored `target/`; valuable cases are promoted before
`cargo clean` removes that transient state.
