import { describe, expect, it } from 'vitest';

import { createPackageSizeBaseline, parsePackageSizeBaseline } from './package-size-baseline';
import { packageSizeSurfaces } from './package-size-summary';

const report = {
  entries: packageSizeSurfaces.map(({ id }, index) => ({ id, status: 'measured', gzipBytes: 1_000 + index })),
};

const commit = '1'.repeat(40);

describe('package-size baseline artifact', () => {
  it('binds a report to one exact commit', () => {
    const artifact = createPackageSizeBaseline(commit, report);
    expect(parsePackageSizeBaseline(artifact, commit)).toEqual(artifact);
  });

  it('rejects a baseline from another commit', () => {
    const artifact = createPackageSizeBaseline(commit, report);
    expect(() => parsePackageSizeBaseline(artifact, '2'.repeat(40))).toThrow(/does not describe commit/);
  });

  it('accepts a base measured before a surface was added, but never creates one', () => {
    const older = { entries: report.entries.filter(({ id }) => id !== 'pixi3d-react-runtime-js') };
    const artifact = { schemaVersion: 1, commitSha: commit, report: older };
    expect(parsePackageSizeBaseline(artifact, commit)).toEqual(artifact);
    expect(() => createPackageSizeBaseline(commit, older)).toThrow(/pixi3d-react-runtime-js/);
  });

  it('rejects invalid measurement bytes from a downloaded report', () => {
    const invalid = structuredClone(report);
    const measurement = invalid.entries.find((entry) => entry.id === 'browser-core')!;
    measurement.gzipBytes = -1;
    expect(() => createPackageSizeBaseline(commit, invalid)).toThrow(/positive measured gzip/);
  });

  it('rejects malformed commit identities and reports', () => {
    expect(() => createPackageSizeBaseline('main', report)).toThrow(/invalid/);
    expect(() => createPackageSizeBaseline(commit, {})).toThrow(/report with entries/);
  });
});
