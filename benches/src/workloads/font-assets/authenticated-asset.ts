import type { AuthenticatedArtifactSize } from './contracts';

export async function fetchAuthenticatedAsset(
  url: string,
  expected: AuthenticatedArtifactSize,
  label: string,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url, signal === undefined ? undefined : { signal });
  if (!response.ok) throw new Error(`Unable to load ${label} (${response.status})`);
  const artifact = new Uint8Array(await response.arrayBuffer());
  signal?.throwIfAborted();
  if (artifact.byteLength !== expected.bytes) {
    throw new Error(`${label} fixture has ${String(artifact.byteLength)} bytes; expected ${String(expected.bytes)}`);
  }
  const digest = await crypto.subtle.digest('SHA-256', artifact);
  const hash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
  if (hash !== expected.sha256) throw new Error(`${label} fixture failed SHA-256`);
  signal?.throwIfAborted();
  return artifact;
}
