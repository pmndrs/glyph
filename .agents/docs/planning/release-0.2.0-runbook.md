---
type: How-to guide
title: 'Release 0.2.0 runbook'
description: 'How to take @pmndrs/glyph from the merged 0.2.0 integration (#325) and a soaking canary to a tagged v0.2.0 on npm latest: the release-prep PR, canary checks, the remaining #253 evidence, tagging, npm and GitHub Release checks, and rollback.'
status: draft
generated:
  by: anthropic/claude-opus-5-5
  at: '2026-12-02T07:30:00Z'
---

# Release 0.2.0 runbook

Use this guide to publish `@pmndrs/glyph` 0.2.0. Run the steps in order; each names what must already be true, what to
run, and how to tell that it worked. Nothing here is automated beyond what `.github/workflows/release.yml` does.

## Where it starts (2026-12-02)

Since then step 1 is done: the release-prep pull request merged as #330 (`0ea9451e1`), so `main` says `"version":
"0.2.0"` and the changelog entry is still undated. Resume at step 2. The list below is the 2026-12-02 starting state.

- The integration branch is merged into `main` as #325 (merge commit `c40f9c55f`). `main`'s tree equals `sil-green-90`.
- `main` still says `"version": "0.1.0"`, so the canary published for that merge is
  `0.1.0-canary-c40f9c55-20261202` (`npm view @pmndrs/glyph dist-tags`: `latest` `0.1.0`, `canary` that version). It is
  the 0.2.0 code under a 0.1.0 prerelease name.
- The release-prep branch `experiments/sil-release` bumps `packages/glyph` to `0.2.0`, dates nothing, and corrects the
  changelog, migration guide, README and package docs. It is not pushed.
- Nothing is tagged. `latest` is `0.1.0`.

How `release.yml` names what it publishes:

| Trigger                                            | Version published                                                | npm dist-tag |
| -------------------------------------------------- | ---------------------------------------------------------------- | ------------ |
| push to `main`                                     | `<manifest version without prerelease>-canary-<sha8>-<yyyymmdd>` | `canary`     |
| push of tag `vX.Y.Z` equal to the manifest version | `X.Y.Z`                                                          | `latest`     |

A tag that does not equal `v` + `packages/glyph/package.json` `version` fails the job before publishing.

## 1. Land the release-prep pull request

**Precondition.** The owner has reviewed the `experiments/sil-release` commits locally.

```sh
git -C /Volumes/Depot/Developer/glyph-sil-release push -u origin experiments/sil-release
gh pr create --base main --head experiments/sil-release \
  --title 'chore(release): prepare @pmndrs/glyph 0.2.0' \
  --body-file <notes>   # what changed and the evidence; end with the repository's PR attribution line
```

Wait for CI (`Static checks`, `Docs report`, `Package size report`, `Check`, `Package performance report`) on the PR, then merge
it with a merge commit, as #325 was.

**Verify.**

- The PR's size comment shows only documentation and the version string changing (no `dist` byte change beyond
  `package.json`).
- After the merge, the `Release` run for the merge commit succeeds and
  `npm view @pmndrs/glyph dist-tags --json` shows `"canary": "0.2.0-canary-<sha8>-<yyyymmdd>"` with the merge commit's
  first eight characters. From here on every `main` canary is named `0.2.0-canary-…`.

## 2. Check the canary

**Precondition.** A `0.2.0-canary-…` version is on the `canary` tag.

In an empty directory outside any workspace:

```sh
npm init -y >/dev/null && npm pkg set type=module
npm install @pmndrs/glyph@canary three react@19.2   # see the note on react below
npx glyph --version                                 # @pmndrs/glyph 0.2.0-canary-…
npx glyph bake --input Inter-Regular.ttf --output inter.font.glb --unicodes U+0020-007E --msdf
```

Then, from the repository:

```sh
mise exec -- pnpm scripts run glyph:peer-check -- --browser            # Fiber 9.7.0 / React 19.0.0, real WebGPU
mise exec -- pnpm scripts run glyph:peer-check -- --browser --fiber 10.0.0-alpha.6
```

**Verify.**

- Every documented entry imports (`@pmndrs/glyph`, `/core`, `/three`, `/three/typegpu`, `/typegpu`, `/pixi3d`, `/react`,
  `/vue`, `/vue/bitmap|msdf|slug`, `/shaders/tsl`, `/shaders/typegpu`, `/bake`, `/baker`, `/runtime-bake`,
  `/bakers/*`) and the five `.wasm` subpaths resolve.
- The bake prints one `-> inter.font.glb` line and `Baked 1 font`.
- Both peer checks pass, including the browser part CI does not run.
- An application that stays on `0.1.0` can still load, with the canary, its existing `.font.glb` files baked without
  `--msdf` (format 0 is unchanged); one baked with `--msdf` rejects in every format with a `GlyphFontError` saying to
  bake it again. A `--unicodes` bake of a CFF font (`.otf`) succeeds.

**Install without a React pin.** `npm install @pmndrs/glyph three` failed with `ERESOLVE` for 0.1.0 because the
`suspend-react` dependency's `react` peer makes npm install the newest React (19.3.1), outside 0.1.0's optional `react`
peer range `>=19.0.0 <19.3`. 0.2.0 declares `>=19.0.0 <20`; confirm the bare install resolves from the canary.

## 3. Collect the remaining #253 evidence

**Precondition.** Step 1 is merged, so the CI candidate built from `main` is the 0.2.0 artifact.

Already recorded: CI `publication`, `reflow` and `edit` suites against `main` (canary `e4e265b7`), in the build log entry
"CI performance against `main`". Still open:

1. **The remaining Labs suites against published 0.1.0**, one per run (the `full` suite does not finish in CI's 90
   minutes):

   ```sh
   for suite in smoke layout measure glyphs spans batch style stress cold edit-sized multi-owner assignment prepare-spans adapters publication reflow edit; do
     gh workflow run ci.yml --ref main -f suite="$suite" -f baseline_version=0.1.0
   done
   ```

   Verify each run's `Package performance report` job summary: a comparison table with no correctness errors. If a
   suite stops because 0.1.0 lacks outline identities, run it locally with
   `--baseline-availability published-no-outlines` (next item).

2. **The quiet-machine comparison (#324)** against both controls, alone on an idle machine:

   ```sh
   mise exec -- pnpm scripts run benchmark:labs-package -- \
     --baseline @pmndrs/glyph@0.1.0 --candidate @pmndrs/glyph@<0.2.0-canary version> \
     --suite <suite> --baseline-availability published-no-outlines --output .cache/labs-0.1.0-<suite>
   ```

   Repeat with `--baseline @pmndrs/glyph@0.1.0-canary-e4e265b7-20261201` (pre-merge `main`). Rows to read first: Latin
   15k sweep, ASCII frame, width sweeps, Geeza Pro edits (deliberately slower), "type one character … and measure"
   (explained at `sil-green-90`), the browser headline.

3. **A hardware MSDF proof**, since CI's software GPU cannot see a trim error under 23/255:
   `mise exec -- pnpm scripts run benchmark:v1-bitmap` on a machine with a real GPU.

Post the results on #253. The owner decides from them whether to tag or fix first.

## 4. Decide what ships

Owner decisions to settle before the tag:

- The changelog date (step 5) and whether the canary soak is long enough.

## 5. Date the changelog

**Precondition.** Steps 2–4 done; the tag date is chosen.

Replace `YYYY-MM-DD` in `packages/glyph/CHANGELOG.md` (`## 0.2.0 — YYYY-MM-DD`) with the release date, in a one-commit PR
(`docs(glyph): date the 0.2.0 changelog entry`), and merge it.

**Verify.** `grep -n 'YYYY-MM-DD' packages/glyph/CHANGELOG.md` prints nothing on `main`; the `CI` and `Release` runs for
that merge commit are green (it publishes one more canary, which is expected).

## 6. Tag v0.2.0

**Precondition.** `main`'s head is the dated commit, its `CI` run is green, and `packages/glyph/package.json` on it says
`"version": "0.2.0"`.

```sh
git fetch origin
git show origin/main:packages/glyph/package.json | grep '"version"'   # "version": "0.2.0"
git tag -a v0.2.0 origin/main -m 'v0.2.0'
git push origin v0.2.0
```

Pushing the tag runs only `release.yml` (`ci.yml` runs for branches, not tags); the job builds and runs
`pnpm --filter @pmndrs/glyph check` before publishing.

**Verify.**

- `gh run list --workflow release.yml --limit 1` shows the `v0.2.0` run succeeded, and its summary says
  `Published @pmndrs/glyph@0.2.0 with the latest tag.`
- If the run failed at "Select release version and npm tag", the tag and the manifest disagree: delete the tag
  (`git push origin :refs/tags/v0.2.0`, `git tag -d v0.2.0`), fix, and tag again. Nothing was published.

## 7. Verify npm

```sh
npm view @pmndrs/glyph dist-tags --json   # "latest": "0.2.0"; "canary": the last 0.2.0-canary-… (unchanged by the tag)
npm view @pmndrs/glyph@0.2.0 version dist.fileCount dist.unpackedSize dist.integrity
```

Then repeat step 2's clean install with `@pmndrs/glyph@0.2.0` (and with `@pmndrs/glyph` alone, which now means
`latest`).

**Expect.** About 1,416 files and 12.8 MB unpacked (0.1.0: 764 files, 7.4 MB); the difference is mostly the hidden
source maps (4.0 MB) and the added docs.

The `canary` tag keeps pointing at a `0.2.0-canary-…` version, and later pushes to `main` keep publishing
`0.2.0-canary-…` versions, which sort below `0.2.0`. Bump `main` to the next target (for example `0.3.0`) in the first
PR after the release so canaries sort above `latest` again.

## 8. Publish the GitHub Release

```sh
gh release create v0.2.0 --verify-tag --title 'v0.2.0' --notes-file .github/release-notes/0.2.0.md
```

Write `.github/release-notes/0.2.0.md` from the changelog entry, in this order:

1. One sentence: 0.2.0 is a breaking release with no compatibility aliases; link
   `https://github.com/pmndrs/glyph/blob/v0.2.0/packages/glyph/MIGRATION-0.2.md`.
2. **Breaking changes**, as the changelog groups them (deployment and fonts, errors, when layout runs, renamed and
   removed, drawing, renderer integrations, results that change), each linking its migration section.
3. **Added**, **Changed**, **Fixed**: the headline items, then a link to
   `https://github.com/pmndrs/glyph/blob/v0.2.0/packages/glyph/CHANGELOG.md` for the rest.
4. Install: `npm install @pmndrs/glyph@0.2.0`; supported peers as in `package.json`.

**Verify.** `gh release view v0.2.0` shows the notes, the release is marked latest, and the migration link opens.
Close #253 and the 0.2.0 milestone, naming the release.

## 9. Roll back a bad publish

A published version cannot be overwritten or republished under the same number. Choose by severity; each needs an npm
owner logged in with 2FA (the workflow's trusted publisher only publishes).

- **Point `latest` back** (immediate, reversible):
  `npm dist-tag add @pmndrs/glyph@0.1.0 latest`. Verify with `npm view @pmndrs/glyph dist-tags`.
- **Deprecate** so installs warn (reversible with an empty message):
  `npm deprecate @pmndrs/glyph@0.2.0 "<what is wrong>; use 0.1.0 or 0.2.1"`.
- **Fix forward** (normal path): a PR that fixes the defect and sets `version` to `0.2.1` with a changelog entry, then
  steps 5–8 with `v0.2.1`; afterwards `npm dist-tag add @pmndrs/glyph@0.2.1 latest` if you moved `latest` back.
- **Unpublish** only for a leaked secret or a broken tarball, within 72 hours and only if nothing depends on it:
  `npm unpublish @pmndrs/glyph@0.2.0`. The number `0.2.0` can never be used again.

On GitHub, edit the release notes to say which version replaces it rather than deleting the release or the tag.
