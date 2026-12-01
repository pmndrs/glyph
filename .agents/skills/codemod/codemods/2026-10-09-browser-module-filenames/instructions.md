# Browser module filename migration

This repository-only move changes the private source module and corresponding private distribution test imports. Public `fingerprint` symbols, JSON properties, headers, algorithms and persisted identities remain unchanged. Applications require no migration.

Run against packages/glyph with tsconfig.build.json. The transform is idempotent. Check for remaining `internal/fingerprint.js` and `internal/fingerprint.ts` imports and confirm they now resolve through `internal/content-digest`. Rebuild the distribution, then run the fingerprint vectors and the installed-package browser check with fingerprint URLs blocked. Do not edit generated distribution files.
