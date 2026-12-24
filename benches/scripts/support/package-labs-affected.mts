/**
 * Which installed-package bench files a change can affect, decided from the two packages Labs would measure. A bench is
 * affected when a file it can load from the candidate or the baseline differs between them, when a runtime dependency
 * it imports changes, or when its own code or fixtures changed in the checkout. Lockfile, toolchain, build-script,
 * comment and type-only changes therefore matter exactly when they change what ships.
 */
import { globSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

import { Node, Project, type SourceFile } from 'ts-morph';

const benchDirectory = 'benches/labs/';
const fixtureDirectory = 'benches/fixtures/';
const glyph = '@pmndrs/glyph';
const pathLike = /^[\w@./[\]-]{1,200}$/u;
/** The code that measures, beside the imports of these. A change here moves no package but can break a run. */
const runnerEntries = [
  'benches/scripts/run-package-labs.mts',
  'benches/scripts/select-package-labs-suite.mts',
  'benches/labs.config.ts',
];
/** Measurement configuration no import names: the job and the Labs version pin. */
const runnerFiles = /^(\.github\/workflows\/package-performance\.yml|benches\/package\.json)$/u;

export interface BenchmarkSources {
  /** Bench label relative to the Labs directory, to the repository files it runs and the package paths it names. */
  readonly benches: ReadonlyMap<string, { readonly files: ReadonlySet<string>; readonly entries: ReadonlySet<string> }>;
  readonly runner: ReadonlySet<string>;
}

export interface AffectedBenchmarks {
  /** Bench label to what selected it: a changed checkout path, `package:<file>` or `dependency:<name>`. */
  readonly selected: ReadonlyMap<string, readonly string[]>;
  /** Changed paths that alter how benches are measured. */
  readonly runner: readonly string[];
}

export function benchmarkSources(repositoryRoot: string): BenchmarkSources {
  const root = resolve(repositoryRoot);
  const parse = stringReader();
  const labs = resolve(root, benchDirectory);
  const benches = new Map(
    globSync('**/*.bench.ts', { cwd: labs })
      .map((label) => label.replaceAll('\\', '/'))
      .sort()
      .map((label) => {
        const files = new Set<string>();
        const entries = new Set<string>();
        const queue = [resolve(labs, label)];
        while (queue.length > 0) {
          const file = queue.pop()!;
          const path = repositoryPath(root, file);
          if (files.has(path)) continue;
          files.add(path);
          for (const value of parse(file)) {
            if (value === glyph || value.startsWith(`${glyph}/`) || /^dist\/.+\.js$/u.test(value)) {
              entries.add(value);
            } else if (value.startsWith('.') && pathLike.test(value)) {
              const target = resolve(dirname(file), value);
              const stats = statSync(target, { throwIfNoEntry: false });
              const inRepository = repositoryPath(root, target);
              if (stats?.isFile() && /\.[cm]?[tj]sx?$/u.test(target)) queue.push(target);
              // A fixture directory stands for every file in it, since names inside it can be built at run time.
              else if (inRepository.startsWith(fixtureDirectory)) {
                files.add(stats?.isDirectory() ? `${inRepository}/` : inRepository);
              }
            }
          }
        }
        return [label, { files, entries }] as const;
      }),
  );

  const runner = new Set<string>();
  const queue = runnerEntries.map((path) => resolve(root, path));
  while (queue.length > 0) {
    const file = queue.pop()!;
    const path = repositoryPath(root, file);
    if (runner.has(path)) continue;
    runner.add(path);
    // Only relative imports: the runner also names published packages in strings it hands to installers.
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\b[^;]*?from '(\.[^']+)';/gmu)) {
      queue.push(resolve(dirname(file), specifier!));
    }
  }
  return { benches, runner };
}

export function affectedBenchmarks(input: {
  readonly sources: BenchmarkSources;
  /** Extracted package directories: the ones holding each `package.json`. */
  readonly candidate: string;
  readonly baseline: string;
  /** Checkout paths the change touches. */
  readonly changedPaths: readonly string[];
}): AffectedBenchmarks {
  const { sources, changedPaths } = input;
  const candidate = builtPackage(input.candidate);
  const baseline = builtPackage(input.baseline);
  const dependencies = [...new Set([...candidate.dependencies.keys(), ...baseline.dependencies.keys()])].filter(
    (name) => candidate.dependencies.get(name) !== baseline.dependencies.get(name),
  );
  const differs = new Map<string, boolean>();
  const selected = new Map<string, readonly string[]>();

  for (const [label, bench] of sources.benches) {
    const reasons = changedPaths.filter(
      (path) => bench.files.has(path) || [...bench.files].some((file) => file.endsWith('/') && path.startsWith(file)),
    );
    const before = baseline.closure(bench.entries);
    const after = candidate.closure(bench.entries);
    // An entry the candidate lacks is one the bench can no longer load.
    for (const entry of bench.entries) {
      if (candidate.resolve(entry) !== baseline.resolve(entry) || candidate.resolve(entry) === undefined) {
        reasons.push(`package:${entry}`);
      }
    }
    for (const file of new Set([...after.files, ...before.files])) {
      let changed = differs.get(file);
      if (changed === undefined) {
        changed = !sameBytes(resolve(input.candidate, file), resolve(input.baseline, file));
        differs.set(file, changed);
      }
      if (changed) reasons.push(`package:${file}`);
    }
    for (const name of dependencies) {
      if (after.imports.has(name) || before.imports.has(name)) reasons.push(`dependency:${name}`);
    }
    if (reasons.length > 0) selected.set(label, reasons);
  }
  return { selected, runner: changedPaths.filter((path) => sources.runner.has(path) || runnerFiles.test(path)) };
}

/** The import graph of one extracted package, over the files it ships. */
function builtPackage(packageRoot: string) {
  const root = resolve(packageRoot);
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    exports: Record<string, unknown>;
  };
  const parse = stringReader();
  const edges = new Map<string, readonly string[]>();

  /** The package file an export subpath or `dist` path names, as Node's `import` condition resolves it. */
  const resolveEntry = (entry: string): string | undefined => {
    let target: unknown = entry;
    if (entry === glyph || entry.startsWith(`${glyph}/`)) {
      const subpath = `.${entry.slice(glyph.length)}`;
      target = manifest.exports[subpath];
      for (const [key, value] of Object.entries(manifest.exports)) {
        const [head, tail] = key.split('*');
        if (target !== undefined || tail === undefined) continue;
        if (!subpath.startsWith(head!) || !subpath.endsWith(tail)) continue;
        const match = subpath.slice(head!.length, subpath.length - tail.length);
        target = JSON.parse(JSON.stringify(value).replaceAll('*', match));
      }
      while (typeof target === 'object' && target !== null) {
        const conditions = target as Record<string, unknown>;
        target = conditions.import ?? conditions.default;
      }
    }
    if (typeof target !== 'string') return undefined;
    const file = resolve(root, target);
    return statSync(file, { throwIfNoEntry: false })?.isFile() ? repositoryPath(root, file) : undefined;
  };

  return {
    dependencies: new Map(Object.entries(manifest.dependencies ?? {})),
    resolve: resolveEntry,
    /** Shipped files reachable from `entries`, and the packages those files import. */
    closure(entries: Iterable<string>) {
      const files = new Set<string>();
      const imports = new Set<string>();
      const queue = [...entries].flatMap((entry) => resolveEntry(entry) ?? []);
      while (queue.length > 0) {
        const path = queue.pop()!;
        if (files.has(path)) continue;
        files.add(path);
        if (!/\.[cm]?js$/u.test(path)) continue;
        const file = resolve(root, path);
        let values = edges.get(path);
        if (values === undefined) {
          values = parse(file);
          edges.set(path, values);
        }
        for (const value of values) {
          if (value === glyph || value.startsWith(`${glyph}/`)) {
            const own = resolveEntry(value);
            if (own !== undefined) queue.push(own);
            continue;
          }
          const bare = /^(@[a-z\d~][\w.-]*\/)?[a-z\d~][\w.-]*(?=\/|$)/u.exec(value)?.[0];
          if (bare !== undefined) imports.add(bare);
          // Module specifiers and `new URL` targets (Wasm, workers) are both relative to the file that names them.
          // Any string is a candidate, so skip the ones the filesystem would reject.
          if (!pathLike.test(value)) continue;
          const target = resolve(dirname(file), value);
          const inside = repositoryPath(root, target);
          // The manifest differs by version on every publish; its dependencies are compared as values.
          if (inside.startsWith('..') || inside === 'package.json') continue;
          if (statSync(target, { throwIfNoEntry: false })?.isFile()) queue.push(inside);
        }
      }
      return { files, imports };
    },
  };
}

/** String literals that survive type erasure: module specifiers, `new URL` targets and path arguments. */
function stringReader(): (file: string) => string[] {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  return (file) => {
    const source: SourceFile = project.createSourceFile(file, readFileSync(file, 'utf8'), { overwrite: true });
    const found: string[] = [];
    source.forEachDescendant((node, traversal) => {
      if (Node.isTypeNode(node) || Node.isInterfaceDeclaration(node) || Node.isTypeAliasDeclaration(node)) {
        traversal.skip();
      } else if (
        (Node.isImportDeclaration(node) || Node.isExportDeclaration(node)) &&
        (node.isTypeOnly() || isEveryBindingTypeOnly(node))
      ) {
        traversal.skip();
      } else if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
        found.push(node.getLiteralText());
      }
    });
    return found;
  };
}

function isEveryBindingTypeOnly(node: Node): boolean {
  if (Node.isImportDeclaration(node)) {
    const named = node.getNamedImports();
    return (
      node.getDefaultImport() === undefined &&
      node.getNamespaceImport() === undefined &&
      named.length > 0 &&
      named.every((binding) => binding.isTypeOnly())
    );
  }
  if (!Node.isExportDeclaration(node)) return false;
  const named = node.getNamedExports();
  return named.length > 0 && named.every((binding) => binding.isTypeOnly());
}

function sameBytes(left: string, right: string): boolean {
  try {
    return readFileSync(left).equals(readFileSync(right));
  } catch {
    return false;
  }
}

function repositoryPath(root: string, file: string): string {
  return relative(root, file).split(sep).join('/');
}
