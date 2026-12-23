#!/bin/sh
# Whether commits give the same output and refuse the same, on the requests frozen from HarfBuzz and
# on made up ones: same.sh <file with fonts, one a line> <cases a font> <seed> <commit> <commit>…
# Each is checked out in a worktree of its own under $LAB, with this version of the test.
crate=$(cd "$(dirname "$0")/.." && pwd); at=$(cd "$crate" && git rev-parse --show-prefix)
fonts=$(tr '\n' ':' < "$1" | sed 's/:$//'); cases=$2; seed=$3; shift 3
tree=$LAB/same-tree; first=
[ -d "$tree" ] || git -C "$crate" worktree add -q --detach "$tree" HEAD || exit 1
for commit in "$@"; do
  git -C "$tree" checkout -qf "$commit" || exit 1
  cp "$crate/tests/same.rs" "$tree/$at/tests/same.rs"
  grep -q '"same"' "$tree/$at/Cargo.toml" ||
    printf '\n[[test]]\nname = "same"\nrequired-features = ["oracle"]\n' >> "$tree/$at/Cargo.toml"
  [ -z "$PLANT" ] || (cd "$tree/$at" && patch -sp0 < "$PLANT") || exit 1
  out=$LAB/same-$commit.txt; rm -f "$out"
  (cd "$tree/$at" && GLYPH_VM_RECORD=$out GLYPH_VM_FONTS=$fonts GLYPH_VM_CASES=$cases GLYPH_VM_SEED=$seed \
    mise exec -- cargo test --release --features oracle --test same -- --nocapture > "$out.log" 2>&1)
  passed=$?
  grep -E '^error|^frozen|^made up|^font left|panicked|refused: ' "$out.log" | sed "s/^/$commit: /"
  [ $passed = 0 ] || { echo "$commit: FAILED, see $out.log"; exit 1; }
  if [ -z "$first" ]; then first=$out; else
    cmp "$first" "$out" && echo "$commit: same output for $(wc -l < "$out") requests"
  fi
done
