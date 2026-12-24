#!/bin/sh
# Cargo runs this in place of rustc (RUSTC_WRAPPER) as `<this> <rustc> <arguments>`.
#
# rustc orders a module's code by crate ID, which it derives from Cargo's `-C metadata`. Cargo hashes two things into that
# value which differ between machines: the absolute path of a path dependency outside the crate's own folder, and the host
# triple of every procedural macro, which each crate that uses one inherits. A Wasm crate gets an ID from its package,
# version and features instead, so one source gives the same bytes in any folder and on any host.
rustc=$1
shift
wasm=
identity="$CARGO_PKG_NAME $CARGO_PKG_VERSION"
for argument do
  case $argument in
    wasm32-unknown-unknown) wasm=1 ;;
    # The standard library may link the same version of a crate that the module does.
    feature=* | *force-unstable-if-unmarked) identity="$identity $argument" ;;
  esac
done
for argument do
  shift
  case $wasm$argument in
    1metadata=*) argument="metadata=$identity" ;;
  esac
  set -- "$@" "$argument"
done
exec "$rustc" "$@"
