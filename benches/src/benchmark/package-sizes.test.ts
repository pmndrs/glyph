import { describe, expect, it } from 'vitest';
import snapshot from '../generated/package-sizes.json' with { type: 'json' };
import {
  formatCompactSizeLimitMarkdown,
  packageSizeSurfaces,
  sizeLimitRows,
  summarizePackageSizes,
} from './package-size-summary';

/** Every surface the pull-request report shows. The committed snapshot may predate the newest of them. */
const report = {
  entries: packageSizeSurfaces.map(({ id }, index) => ({ id, status: 'measured', gzipBytes: 1_000 + index })),
};

describe('independent package-size report', () => {
  it('identifies every measured payload by SHA-256', () => {
    expect(snapshot.schemaVersion).toBe(1);
    for (const entry of snapshot.entries) {
      if (entry.status !== 'measured') continue;
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('contains nonzero public core, baker JavaScript, and baker Wasm measurements', () => {
    for (const id of [
      'browser-core',
      'font-validator-js',
      'runtime-baker-host-js',
      'runtime-baker-worker-js',
      'text-shaper-wasm',
      'three-runtime-js',
      'react-runtime-js',
      'vue-runtime-js',
      'r3f-hello-world-production-js',
      'tres-playground-production-js',
      'three-typegpu-runtime-js',
      'typegpu-direct-renderer-js',
      'bitmap-runtime-js',
      'mtsdf-runtime-js',
      'slug-runtime-js',
      'bitmap-baker-js',
      'bitmap-baker-wasm',
      'mtsdf-generator-js',
      'mtsdf-generator-wasm',
      'mtsdf-baker-js',
      'mtsdf-baker-wasm',
      'slug-baker-js',
      'slug-baker-wasm',
      'portable-baker-js',
      'portable-baker-wasm',
    ]) {
      const entry = snapshot.entries.find((candidate) => candidate.id === id);
      expect(entry?.status).toBe('measured');
      if (entry?.status !== 'measured') throw new Error(`Missing measured size entry: ${id}`);
      expect(entry.rawBytes).toBeGreaterThan(0);
      expect(entry.minifiedBytes).toBeGreaterThan(0);
      expect(entry.gzipBytes).toBeGreaterThan(0);
      expect(entry.brotliBytes).toBeGreaterThan(0);
    }
  });

  it('projects the useful gzip measurements for people and pull requests', () => {
    const summary = summarizePackageSizes(report);
    expect(summary.map(({ label }) => label)).toEqual([
      'Core JS',
      'Shaper Wasm',
      'Zstandard decoder Wasm',
      'Three.js adapter JS',
      'React adapter JS',
      'Vue adapter JS',
      'PixiJS 3D adapter JS',
      '@pixi/react adapter JS',
      'R3F hello-world app JS',
      'Tres hello-world app JS',
      'Inter font · Bitmap',
      'Inter font · MTSDF',
      'Inter font · Slug',
      'Font Awesome icons · Bitmap',
      'Font Awesome icons · MTSDF',
      'Font Awesome icons · Slug',
      'Font validator JS',
      'Runtime bake host JS',
      'Runtime bake Worker JS',
      'Font baker JS',
      'Font baker Wasm',
      'Bitmap baker JS',
      'Bitmap baker Wasm',
      'MTSDF baker JS',
      'MTSDF baker Wasm',
      'Slug baker JS',
      'Slug baker Wasm',
    ]);
    expect(sizeLimitRows(report)).toEqual(
      summary.map(({ label, gzipBytes }) => ({ name: `${label} (gzip)`, size: gzipBytes })),
    );
  });

  it('rejects incomplete package-size summaries instead of publishing misleading rows', () => {
    const incomplete = structuredClone(report);
    incomplete.entries = incomplete.entries.filter(({ id }) => id !== 'text-shaper-wasm');
    expect(() => summarizePackageSizes(incomplete)).toThrow(/text-shaper-wasm/);
  });

  it('marks increases and decreases without disguising sub-rounding changes as unchanged', () => {
    const rows = sizeLimitRows(report).map((row) => ({ ...row, size: 100_000 }));
    const names = rows.slice(0, 6).map(({ name }) => name);
    const sizes = [110_000, 90_000, 100_000, 100_001, 99_999, 100_000];
    const current = rows.map((row) => ({ ...row, size: sizes[names.indexOf(row.name)] ?? row.size }));
    const base = rows.filter(({ name }) => name !== names[5]);
    const iconBaseUrl =
      'https://media.githubusercontent.com/media/contributor/glyph/abc123/.github/assets/package-size';
    const markdown = formatCompactSizeLimitMarkdown(base, current, iconBaseUrl);
    const up = `<img src="${iconBaseUrl}/increase.svg" width="12" height="12" alt="Size increase" />`;
    const down = `<img src="${iconBaseUrl}/decrease.svg" width="12" height="12" alt="Size decrease" />`;
    expect(markdown).toContain(`(+10% ${up})`);
    expect(markdown).toContain(`(-10% ${down})`);
    expect(markdown).toContain('(0%)');
    expect(markdown).toContain(`(<0.01% ${up})`);
    expect(markdown).toContain(`(<0.01% ${down})`);
    expect(markdown).toContain('(new)');
  });

  it('presents every measured surface once in balanced compact columns', () => {
    const current = sizeLimitRows(report);
    const base = current.map((row) => ({ ...row, size: row.size - 1 }));
    const markdown = formatCompactSizeLimitMarkdown(base, current);
    expect(markdown.split('\n')[0]).toBe('| Surface | gzip | Surface | gzip |');
    expect(markdown.split('\n')).toHaveLength(16);
    for (const { label } of summarizePackageSizes(report)) {
      expect(markdown.split(label)).toHaveLength(2);
    }
  });
});
