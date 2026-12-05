import { describe, expect, it } from 'vitest';

import { defineExplainerPage, type ExplainerPageDefinition } from './page';
import { ExplainerPageRegistry, explainerPageNames } from './page-registry';

const page = (): ExplainerPageDefinition => defineExplainerPage({}, () => null);

/** A loader whose fetches the test settles by hand, recording what was asked for. */
function controlledLoader(known: readonly string[]) {
  const requested: string[] = [];
  const settle = new Map<string, { resolve(definition: ExplainerPageDefinition): void; reject(error: Error): void }>();
  const load = (name: string) => {
    if (!known.includes(name)) return undefined;
    requested.push(name);
    return new Promise<ExplainerPageDefinition>((resolve, reject) => settle.set(name, { resolve, reject }));
  };
  return { load, requested, settle };
}

describe('explainer page registry', () => {
  it('splits a root attribute into the sections it names', () => {
    expect(explainerPageNames(' layout  styling ')).toEqual(['layout', 'styling']);
    expect(explainerPageNames(undefined)).toEqual([]);
  });

  it('fetches a section a root names after the first page was registered, and only that section', async () => {
    const registry = new ExplainerPageRegistry();
    const { load, requested, settle } = controlledLoader(['layout', 'styling', 'start']);
    registry.setLoader(load);
    const layout = page();
    registry.install(new Map([['layout', layout]]));

    // The reader navigates in-app from a layout page to a styling page: the new root names a section never loaded.
    expect(registry.has(['styling'])).toBe(false);
    let ready = false;
    const ensured = registry.ensure(['styling']).then(() => void (ready = true));
    await Promise.resolve();
    expect(ready).toBe(false);
    expect(requested).toEqual(['styling']);

    const styling = page();
    settle.get('styling')!.resolve(styling);
    await ensured;
    expect(registry.has(['styling'])).toBe(true);
    expect(registry.get('styling')).toBe(styling);
    expect(registry.get('layout')).toBe(layout);
    expect(requested).toEqual(['styling']);
  });

  it('fetches a section once however many roots ask while it is loading or after it has loaded', async () => {
    const registry = new ExplainerPageRegistry();
    const { load, requested, settle } = controlledLoader(['scene', 'fonts']);
    registry.setLoader(load);

    const first = registry.ensure(['scene', 'fonts']);
    const second = registry.ensure(['fonts']);
    settle.get('scene')!.resolve(page());
    settle.get('fonts')!.resolve(page());
    await Promise.all([first, second]);
    await registry.ensure(['scene']);

    expect(requested).toEqual(['scene', 'fonts']);
  });

  it('rejects a name no bundle carries without asking the loader again for the ones it has', async () => {
    const registry = new ExplainerPageRegistry();
    const { load, requested } = controlledLoader(['layout']);
    registry.setLoader(load);
    registry.install(new Map([['layout', page()]]));

    await expect(registry.ensure(['layout', 'nowhere'])).rejects.toThrow('Unknown docs explainer page: nowhere');
    expect(requested).toEqual([]);
  });

  it('forgets a failed fetch so the next root to ask tries again', async () => {
    const registry = new ExplainerPageRegistry();
    const { load, requested, settle } = controlledLoader(['motion']);
    registry.setLoader(load);

    const failed = registry.ensure(['motion']);
    settle.get('motion')!.reject(new Error('offline'));
    await expect(failed).rejects.toThrow('offline');
    expect(registry.has(['motion'])).toBe(false);

    const retried = registry.ensure(['motion']);
    settle.get('motion')!.resolve(page());
    await retried;
    expect(requested).toEqual(['motion', 'motion']);
    expect(registry.has(['motion'])).toBe(true);
  });
});
