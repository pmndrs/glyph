import type { ExplainerPageDefinition } from './page';

/** Fetches one section's scene table, or returns `undefined` when no bundle carries that name. */
export type ExplainerPageLoader = (name: string) => Promise<ExplainerPageDefinition> | undefined;

/**
 * The sections a page has, and the ones it is fetching.
 *
 * A root names its sections and may connect at any time: on the first load, after a client-side navigation, or
 * when a page inserts it later. The registry fetches each named section once, however many roots ask and whenever
 * they ask, and a root renders only once every section it names is here.
 */
export class ExplainerPageRegistry {
  #definitions = new Map<string, ExplainerPageDefinition>();
  #pending = new Map<string, Promise<void>>();
  #load: ExplainerPageLoader | undefined;

  /** The function that fetches a section by name. Sections installed directly need none. */
  setLoader(load: ExplainerPageLoader): void {
    this.#load = load;
  }

  install(definitions: ReadonlyMap<string, ExplainerPageDefinition>): void {
    for (const [name, definition] of definitions) this.#definitions.set(name, definition);
  }

  get(name: string): ExplainerPageDefinition | undefined {
    return this.#definitions.get(name);
  }

  has(names: readonly string[]): boolean {
    return names.every((name) => this.#definitions.has(name));
  }

  /**
   * Resolves once every named section is installed, fetching the ones that are not. Rejects with a `TypeError`
   * when a name has no bundle and with the loader's own error when a fetch fails; a failed fetch is forgotten,
   * so a later request tries again.
   */
  ensure(names: readonly string[]): Promise<void> {
    return Promise.all(names.map((name) => this.#ensureOne(name))).then(() => undefined);
  }

  #ensureOne(name: string): Promise<void> {
    if (this.#definitions.has(name)) return Promise.resolve();
    const pending = this.#pending.get(name);
    if (pending !== undefined) return pending;
    const loading = this.#load?.(name);
    if (loading === undefined) return Promise.reject(new TypeError(`Unknown docs explainer page: ${name}`));
    const installed = loading.then(
      (definition) => {
        this.#definitions.set(name, definition);
        this.#pending.delete(name);
      },
      (error: unknown) => {
        this.#pending.delete(name);
        throw error;
      },
    );
    this.#pending.set(name, installed);
    return installed;
  }
}

/** The sections a root names: `data-explainer-page="layout styling"` is two. */
export function explainerPageNames(value: string | undefined): readonly string[] {
  return (value ?? '').split(/\s+/).filter((name) => name !== '');
}
