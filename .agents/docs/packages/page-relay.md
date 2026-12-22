---
type: Workspace Package
title: '@pmndrs/page-relay'
description: Passes requests between an agent and an open page of a site, over HTTP, MCP and a WebSocket.
resource: ../../../apps/page-relay
workspace_package: '@pmndrs/page-relay'
documentation_type: reference
tags: [package, docs, mcp, cloudflare]
sources:
  - id: manifest
    resource: ../../../apps/page-relay/package.json
    title: Relay manifest
  - id: worker
    resource: ../../../apps/page-relay/src/index.ts
    title: Routes, MCP methods and which site an origin belongs to
  - id: screen
    resource: ../../../apps/page-relay/src/screen.ts
    title: The Durable Object that holds a page's socket
generated:
  by: process:docs-new
  at: '2026-12-22T16:01:33Z'
---

# Package reference: `@pmndrs/page-relay`

A Cloudflare Worker that lets an agent drive a page a person has open, such as the [documentation site](docs.md). The page
names the session, 128 random bits, and connects under it; the relay passes requests to it and its answers back unread.
It stores nothing about a site: the page answers `/<site>/s/<session>/…`, and the tools at `/<site>/mcp` are the ones the
site publishes in `agent/tools.json`.

`SITES` in `wrangler.jsonc` lists each site's addresses. The first is where links lead, with the path the site sits at;
the hosts of all of them may connect. The committed table serves this machine only, and there is no account, route or
deployment behind the file.

## Commands

```sh
mise exec -- pnpm --filter @pmndrs/page-relay check
mise exec -- pnpm --filter @pmndrs/page-relay start
mise exec -- pnpm --filter @pmndrs/page-relay e2e own
```

`e2e own` builds the site, serves it with a relay of its own and drives it with plain requests and the MCP client. It
needs Chrome and a GPU, so CI does not run it.
