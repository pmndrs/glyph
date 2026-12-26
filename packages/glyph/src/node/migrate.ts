import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync, type Node } from 'oxc-parser';
import { walk } from 'oxc-walker';

/**
 * The 0.1 to 0.2 migration as data: what `glyph migrate` rewrites, what it can only point at, and the section of
 * `MIGRATION-0.2.md` that says what to do there. It needs no type information and no project configuration, so it
 * runs in any project that has the package installed.
 */

/** A rule's identifier, stable across releases so reports and scripts can filter on it. */
export type MigrationRule =
  | 'read-glyphs'
  | 'split'
  | 'order'
  | 'bake-yes'
  | 'editing-methods'
  | 'detached-indices'
  | 'render-errors'
  | 'input-errors'
  | 'custom-material'
  | 'empty-text-lines'
  | 'custom-wasm'
  | 'rebake-fonts'
  | 'typegpu-bitmap-sampler'
  | 'renderer-integration'
  | 'fiber-v10'
  | 'unparsed';

/** One place in the project the migration concerns. */
export interface MigrationFinding {
  readonly rule: MigrationRule;
  /** `fix`: rewritten by `--write`. `review`: needs a decision the tool cannot make; `instruction` says which. */
  readonly kind: 'fix' | 'review';
  /** Path relative to the migrated root, with `/` separators. */
  readonly file: string;
  /** 1-based line and column of the finding. */
  readonly line: number;
  readonly column: number;
  /** The source text the finding names. */
  readonly found: string;
  /** For a `fix`, the text that replaces `found` (empty when it is deleted). */
  readonly replacement?: string;
  readonly instruction: string;
  /** The guide section that covers this rule, as `MIGRATION-0.2.md#anchor`. */
  readonly guide: string;
}

/** A change that has no single place in source; the application's owner checks it once. */
export interface MigrationChecklistItem {
  readonly title: string;
  readonly instruction: string;
  readonly guide: string;
}

/** What `glyph migrate` found, and what it changed when asked to write. */
export interface MigrationReport {
  readonly from: '0.1';
  readonly to: '0.2';
  /** Absolute path of the migration guide in the installed package. */
  readonly guidePath: string;
  readonly root: string;
  readonly filesScanned: number;
  /** Whether `fix` findings were written to disk. */
  readonly written: boolean;
  readonly findings: readonly MigrationFinding[];
  readonly checklist: readonly MigrationChecklistItem[];
}

export interface MigrationOptions {
  /** Directory to migrate. */
  readonly root: string;
  /** Apply every `fix` finding. Without it nothing is written. */
  readonly write: boolean;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

interface RuleText {
  readonly instruction: string;
  readonly anchor: string;
}

const RULES: Readonly<Record<MigrationRule, RuleText>> = {
  'read-glyphs': {
    instruction: 'Rename withGlyphs to readGlyphs. The callback contract is unchanged.',
    anchor: 'rename-borrowed-reads',
  },
  split: {
    instruction:
      'Rename breakApart() to split(). Detached indices are now dense over drawable glyphs: do not reuse them with text.glyphs().',
    anchor: 'rename-split-and-use-detached-indices',
  },
  order: {
    instruction: 'Delete order. It was never read; Three paints in scene order with renderOrder.',
    anchor: 'remove-order',
  },
  'bake-yes': {
    instruction: 'Delete --yes from glyph bake. The CLI never prompted.',
    anchor: 'rebake-every-font-and-ask-for-the-opentype-features-your-text-uses',
  },
  'editing-methods': {
    instruction:
      'Replace caretAt(x, y) with hitTest({ x, y }) then caret(position), selectionRects(a, b) with rangeRects(min, max), and caretForOffset(offset) with caret({ offset, affinity }). The new methods never return undefined and throw TextOffsetError (import it from @pmndrs/glyph) for a reversed, out-of-range or mid-grapheme offset instead of snapping it.',
    anchor: 'move-caret-and-selection-reads-to-the-editing-methods',
  },
  'detached-indices': {
    instruction:
      'sourceIndex is removed. 0.2 has no source index. Index the object returned by split() with its own measurements; blank glyphs are absent from it, and fontHandle and glyphId identify a glyph.',
    anchor: 'rename-split-and-use-detached-indices',
  },
  'render-errors': {
    instruction:
      'Error callbacks (in Vue also the onError prop, which no longer fires), per-text error reads, the failed commit state and TextFrameError are removed; a refused text now stays pending. Catch around renderer.render() (TypeGPU: root.draw(); PixiJS 3D: glyph.shape()); in React wrap Text in GlyphErrorBoundary from @pmndrs/glyph/react; in Vue use onErrorCaptured in a component inside the canvas: an error thrown inside a TresCanvas reaches neither an onErrorCaptured outside it nor app.config.errorHandler.',
    anchor: 'catch-failures-where-you-render',
  },
  'input-errors': {
    instruction:
      'If this guards a Glyph setter, createText or update, test instanceof GlyphInputError (import it from @pmndrs/glyph) or error.code === "invalid-input" instead. Engine failures no longer throw from setters at all.',
    anchor: 'catch-failures-where-you-render',
  },
  'custom-material': {
    instruction:
      'A ThreeTextMaterial object literal no longer type-checks, and one passed from JavaScript is culled with no padding. Build it with defineTextMaterial(create, { boundsPadding }) from @pmndrs/glyph/three and declare how far the vertex stage displaces, or pass frustumCulled: false.',
    anchor: 'build-custom-materials-with-definetextmaterial',
  },
  'empty-text-lines': {
    instruction:
      'Empty and newline-only text now measure 1, 2 and 3 lines instead of none. Test the text itself to detect "empty".',
    anchor: 'expect-these-results-to-change',
  },
  'custom-wasm': {
    instruction:
      'This application supplies or serves Glyph Wasm itself. Deploy every .wasm from the same 0.2 package as the JavaScript and change any cache key or pin that names a 0.1 binary; a 0.1 text shaper fails glyph.init().',
    anchor: 'deploy-custom-wasm-with-the-matching-javascript',
  },
  'rebake-fonts': {
    instruction:
      'Rebake with 0.2. Discretionary OpenType features (smcp, onum, tnum, zero, ssXX, ...) are dropped unless the bake names them with --layout-features; text that enables a dropped feature throws GlyphInputError. This finding stays after you rebake; it is a reminder, not an error.',
    anchor: 'rebake-every-font-and-ask-for-the-opentype-features-your-text-uses',
  },
  'typegpu-bitmap-sampler': {
    instruction:
      'A bind group for TypeGpuBitmapPageLayout now needs a sampler: root.createBindGroup(TypeGpuBitmapPageLayout, { page, sampler }).',
    anchor: 'bind-a-sampler-with-the-typegpu-bitmap-page',
  },
  'renderer-integration': {
    instruction:
      'This name was removed or reshaped for renderer integrations. Instances now carry a glyph index and shaders read a per-glyph table.',
    anchor: 'update-a-renderer-integration',
  },
  'fiber-v10': {
    instruction:
      'Install Fiber 10.0.0-alpha.6 with Glyph 0.2 (npm refuses an earlier v10 prerelease). On it, import from @react-three/fiber (the root entry renders with WebGPURenderer) and take useRenderPipeline from @react-three/tsl. A Fiber 9 application changes nothing.',
    anchor: 'move-a-react-three-fiber-v10-application-to-1000-alpha6',
  },
  unparsed: {
    instruction:
      'This file or directory could not be read as UTF-8 or parsed, so it was not checked and is never rewritten. Search it for the 0.1 names by hand.',
    anchor: 'verify-the-migration',
  },
};

const CHECKLIST: readonly MigrationChecklistItem[] = [
  {
    title: 'Rebake and redeploy every font',
    instruction:
      '0.2 reads a 0.1 bake, but rebake every font with the 0.2 CLI and name the OpenType features your text enables with --layout-features. A subset now numbers its glyphs from zero, so do not keep a glyph ID from an earlier bake.',
    guide: guideLink('rebake-every-font-and-ask-for-the-opentype-features-your-text-uses'),
  },
  {
    title: 'Fixed-height text shows one more line',
    instruction:
      "With a fixed height and the default overflow, the line that straddles the box edge is now drawn. Use overflow: 'clip' to keep 0.1 drawing.",
    guide: guideLink('check-fixed-height-text-against-the-new-overflow-rule'),
  },
  {
    title: 'Layout runs when you read, not when you set',
    instruction:
      'Remove glyph.shape() or updateMatrixWorld() calls made only to make a read current; call glyph.prepare() before reading many texts; read boundingBox where you need it; skip the @pmndrs/glyph-prepare object if you index scene.children. A set() that changes nothing no longer runs layout or marks the text dirty.',
    guide: guideLink('expect-layout-when-you-read-not-when-you-set'),
  },
  {
    title: 'Batching and culling defaults changed',
    instruction:
      "Top-level TextGroups batch per group ('auto') and built-in draws are frustum culled. Use batching: 'shared' or frustumCulled = false where the application depended on the 0.1 behaviour.",
    guide: guideLink('choose-batching-and-visibility-deliberately'),
  },
  {
    title: 'Ligatures are off by default',
    instruction:
      "A font joins letters and signs (fi, or -> in a coding font) only where a style says ligatures: 'normal'. Spans inherit it. Set it for fonts that turn a typed name such as home into an icon, such as Material Icons; for Korean set language: 'ko' or ligatures: 'normal'. Joins that Arabic, Syriac and Khmer need stay without it; the guide names the scripts and handwriting fonts that need it.",
    guide: guideLink('ask-for-ligatures'),
  },
  {
    title: 'Results that change without a code change',
    instruction:
      'Empty text now measures one line (lineCount 1, not 0), so test the text itself to detect "empty". Line breaks after opening quotes, anchors in boundingBox and split(), ellipsis direction and U+FFFD for lone surrogates also change. Re-check any stored layout expectation or screenshot.',
    guide: guideLink('expect-these-results-to-change'),
  },
  {
    title: 'Search for what this command cannot see',
    instruction:
      "It has no type information. It misses a 0.1 name behind a computed key or in a string, on a value that reaches a file through a package other than Glyph, in a Vue v-bind of an object it cannot read, and an error or onError read from a value it cannot tell is a Glyph text. Where no type checker will find these, search the source for: withGlyphs, breakApart, caretAt, caretForOffset, selectionRects, sourceIndex, onError, on-error, .error, .rejection, TextFrameError, 'failed', 'frame-rejected', order, lineCount and text-shaper.wasm.",
    guide: guideLink('verify-the-migration'),
  },
  {
    title: 'Verify',
    instruction: 'Run the typecheck and tests, then run glyph migrate again: it should report no fix findings.',
    guide: guideLink('verify-the-migration'),
  },
];

/** Member names that exist only in 0.1 and whose 0.2 spelling is a pure rename. */
const RENAMED_MEMBERS: ReadonlyMap<string, { readonly rule: MigrationRule; readonly to: string }> = new Map([
  ['withGlyphs', { rule: 'read-glyphs', to: 'readGlyphs' }],
  ['breakApart', { rule: 'split', to: 'split' }],
]);

/** Member names removed in 0.2 whose replacement changes behaviour, so a person or agent rewrites the call. */
const REMOVED_MEMBERS: ReadonlyMap<string, MigrationRule> = new Map<string, MigrationRule>([
  ['caretAt', 'editing-methods'],
  ['caretForOffset', 'editing-methods'],
  ['selectionRects', 'editing-methods'],
  ['sourceIndex', 'detached-indices'],
]);

/** Exported names that no longer exist, or whose shape changed, keyed by what covers them. */
const CHANGED_EXPORTS: ReadonlyMap<string, MigrationRule> = new Map<string, MigrationRule>([
  ['GlyphCaret', 'editing-methods'],
  ['TextFrameError', 'render-errors'],
  ['TextFrameRejection', 'render-errors'],
  ['TextFrameSubject', 'render-errors'],
  ['TypeGpuBitmapPageLayout', 'typegpu-bitmap-sampler'],
  ['GlyphRootShapeHooks', 'renderer-integration'],
  ['msdfSchema', 'renderer-integration'],
  ['slugSchema', 'renderer-integration'],
  ['TslSlugPageResources', 'renderer-integration'],
  ['SlugShaderPage', 'renderer-integration'],
  ['slugCurveTexelSlot', 'renderer-integration'],
  ['slugCurveWidthAccessor', 'renderer-integration'],
  ['slugReferenceTexelSlot', 'renderer-integration'],
  ['slugReferenceWidthAccessor', 'renderer-integration'],
]);

/** Members only a Glyph text has: a receiver of one is a text, so its `error` and `onError` are the removed ones. */
const TEXT_MEMBERS = new Set([
  'withGlyphs',
  'readGlyphs',
  'breakApart',
  'caretAt',
  'caretForOffset',
  'selectionRects',
  'rangeRects',
  'measureGlyphs',
  'commitState',
]);
/** Calls and reads that return a text, a group or a commit state, each of which had an `error` in 0.1. */
const ERROR_OWNER_SOURCES = new Set(['createText', 'createTextGroup', 'commitState', 'textGroup']);

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue']);
/** Directories never read: dependencies and the conventional build outputs, by exact name at any depth. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'out', 'coverage']);
const PACKAGE = '@pmndrs/glyph';
const SETS_OR_UPDATES = /\.(?:set|update|createText|createTextGroup)\(|\.\w+\s*=(?!=)/;
/** Every module specifier a source names, however it is imported, without parsing. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;
/** `export * from`, `export * as name from` and `export { a, b as c } from`, without parsing. */
const REEXPORT = /\bexport\s+(?:\*(?:\s+as\s+([\w$]+))?|\{([^}]*)\})\s*from\s*(['"])([^'"\n]+)\3/g;
/** A path to one of the package's binaries, as a copy script or a bundler copy rule names it. */
const PACKAGE_WASM = /@pmndrs\/glyph\/[\w./-]*\.wasm(?![\w-])/g;
/** In {@link Reexports}: every name of an entry point as a key, a whole entry point as a value. */
const ALL = '*';

/**
 * What a project module re-exports from the package: each exported name to the package's name for it. `export *`
 * is `ALL` to `ALL`, and `export * as name` is `name` to `ALL`.
 */
type Reexports = ReadonlyMap<string, string>;

interface SourceFile {
  readonly fileName: string;
  /** Path relative to the migrated root, with `/` separators. */
  readonly file: string;
  /** The decoded text, or `undefined` when the file is unreadable or is not UTF-8. */
  readonly text: string | undefined;
}

/** What the rest of the project tells a scan about one file. */
interface FileContext {
  /** The file imports the package, or reaches a file that does through relative imports. */
  readonly reachesGlyph: boolean;
  /** Some file in the project imports the package. */
  readonly projectUsesGlyph: boolean;
  /** What the project module a relative specifier names re-exports from the package, if anything. */
  readonly reexports: (specifier: string) => Reexports | undefined;
  /** The source is part of a file that names the package elsewhere: a Vue template beside its script. */
  readonly namesGlyph?: boolean;
}

/**
 * Scans `options.root`, and with `write` applies every mechanical rewrite. Every file is scanned before any is
 * written, so a failure leaves the project as it was. Throws only for a root that is not a readable directory.
 */
export function migrateProject(options: MigrationOptions): MigrationReport {
  const root = resolve(options.root);
  let isDirectory = false;
  try {
    isDirectory = statSync(root).isDirectory();
  } catch {
    // Reported below with the path the caller gave.
  }
  if (!isDirectory) throw new TypeError(`glyph migrate needs a directory: ${options.root}`);

  const findings: MigrationFinding[] = [];
  const unreadable = (file: string) => {
    findings.push({
      rule: 'unparsed',
      kind: 'review',
      file,
      line: 1,
      column: 1,
      found: '',
      instruction: RULES.unparsed.instruction,
      guide: guideLink(RULES.unparsed.anchor),
    });
  };
  const files: SourceFile[] = [];
  for (const fileName of projectFiles(root, (directory) => unreadable(relativePath(root, directory)))) {
    files.push({ fileName, file: relativePath(root, fileName), text: readUtf8(fileName) });
  }
  const known = new Set(files.map((file) => file.fileName));
  const reach = glyphReach(files, known);
  const barrels = glyphBarrels(files, known);
  const projectUsesGlyph = reach.size > 0;

  const rewrites: { readonly fileName: string; readonly text: string }[] = [];
  for (const { fileName, file, text } of files) {
    if (text === undefined) {
      unreadable(file);
      continue;
    }
    const edits: Edit[] = [];
    const report: Report = (rule, start, end, fix) => {
      const { line, column } = position(text, start);
      findings.push({
        rule,
        kind: fix === undefined ? 'review' : 'fix',
        file,
        line,
        column,
        found: text.slice(start, end),
        ...(fix === undefined ? {} : { replacement: fix.replacement }),
        instruction: RULES[rule].instruction,
        guide: guideLink(RULES[rule].anchor),
      });
      if (fix !== undefined) {
        const [editStart, editEnd] = fix.range ?? [start, end];
        edits.push({ start: editStart, end: editEnd, replacement: fix.replacement });
      }
    };
    const context: FileContext = {
      reachesGlyph: reach.has(fileName),
      projectUsesGlyph,
      reexports: (specifier) =>
        specifier.startsWith('.') ? barrels.get(resolveRelative(fileName, specifier, known) ?? '') : undefined,
    };
    if (fileName.endsWith('package.json')) scanManifest(text, report);
    else if (fileName.endsWith('.vue')) scanVue(fileName, text, context, report);
    else scanScript(fileName, text, 0, text, context, report);
    if (edits.length > 0) rewrites.push({ fileName, text: applyEdits(text, edits) });
  }
  if (options.write) for (const rewrite of rewrites) writeFileSync(rewrite.fileName, rewrite.text);

  findings.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.rule.localeCompare(b.rule),
  );
  return {
    from: '0.1',
    to: '0.2',
    guidePath: fileURLToPath(new URL('../../MIGRATION-0.2.md', import.meta.url)),
    root,
    filesScanned: files.length,
    written: options.write,
    findings,
    checklist: CHECKLIST,
  };
}

/** Renders a report for a terminal. `--json` prints the report itself. */
export function formatMigrationReport(report: MigrationReport): string {
  const fixes = report.findings.filter((finding) => finding.kind === 'fix');
  const reviews = report.findings.filter((finding) => finding.kind === 'review');
  const lines: string[] = [`Glyph 0.1 to 0.2: scanned ${report.filesScanned} files under ${report.root}`, ''];
  const section = (title: string, findings: readonly MigrationFinding[]) => {
    if (findings.length === 0) return;
    lines.push(title);
    let rule: MigrationRule | undefined;
    for (const finding of [...findings].sort((a, b) => a.rule.localeCompare(b.rule))) {
      if (finding.rule !== rule) {
        rule = finding.rule;
        lines.push('', `  ${rule}: ${finding.instruction}`, `  ${finding.guide}`);
      }
      const change = finding.replacement === undefined ? '' : ` -> ${finding.replacement || '(deleted)'}`;
      lines.push(`    ${finding.file}:${finding.line}:${finding.column}  ${firstLine(finding.found)}${change}`);
    }
    lines.push('');
  };
  section(
    report.written
      ? `Rewrote ${fixes.length} place${plural(fixes.length)}; read the diff before you commit it:`
      : `${fixes.length} place${plural(fixes.length)} can be rewritten (run again with --write):`,
    fixes,
  );
  section(`${reviews.length} place${plural(reviews.length)} to review by hand or with a coding agent:`, reviews);
  lines.push('Check once for the whole application:');
  for (const item of report.checklist) lines.push(`  - ${item.title}. ${item.instruction}`, `    ${item.guide}`);
  lines.push('', `Guide: ${report.guidePath}`, '');
  return lines.join('\n');
}

type Report = (
  rule: MigrationRule,
  start: number,
  end: number,
  fix?: { readonly range?: readonly [start: number, end: number]; readonly replacement: string },
) => void;

/**
 * Checks one JavaScript or TypeScript source. `offset` is where `source` begins inside the file's `text`, so a Vue
 * script block reports positions in its file.
 */
function scanScript(
  fileName: string,
  source: string,
  offset: number,
  text: string,
  context: FileContext,
  report: Report,
): void {
  let parsed = parseSync(fileName, source, { sourceType: 'unambiguous' });
  // JSX in a `.js` file is common in React projects and is not an error there.
  if (hasErrors(parsed) && /\.[cm]?js$/.test(fileName)) {
    parsed = parseSync(fileName, source, { sourceType: 'unambiguous', lang: 'jsx' });
  }
  if (hasErrors(parsed)) {
    const start = offset + (source.length - source.trimStart().length);
    report('unparsed', start, start + firstLine(source).length);
    return;
  }
  const at = (node: Node) => [node.start + offset, node.end + offset] as const;
  /** Local name to the name it was imported as, for names that come from this package. */
  const glyphImports = new Map<string, string>();
  /** Local names bound to a whole entry point of this package: `import * as G from '@pmndrs/glyph/three'`. */
  const glyphNamespaces = new Set<string>();
  /** The names in `glyphImports` and `glyphNamespaces` that come through a project module, read without parsing. */
  const barrelImports = new Set<string>();
  /** Renamed member names this file declares itself, so its own calls are not Glyph's. */
  const declaredMembers = new Set<string>();
  /** Local names destructured from a removed export: `const { TextFrameError } = GlyphThree`. */
  const removedLocals = new Map<string, MigrationRule>();
  /** Receivers known to be a text, a group or a commit state, as {@link receiverKey} spells them. */
  const errorOwners = new Set<string>();
  /** Object literals by the one variable each initialises; a name declared twice is in neither. */
  const objects = new Map<string, Node | undefined>();
  let importsGlyph = context.namesGlyph ?? false;
  let readsCommitState = false;
  const ownsError = (node: Node | null | undefined) => {
    const key = node == null ? undefined : receiverKey(node);
    if (key !== undefined) errorOwners.add(key);
  };
  /** Records what an import or re-export of a project module takes from the package. */
  const importBarrel = (specifier: string, specifiers: readonly Node[]) => {
    const barrel = context.reexports(specifier);
    if (barrel === undefined) return;
    importsGlyph = true;
    for (const imported of specifiers) {
      // A default import is the module's own value, not one of the package's names.
      if (imported.type !== 'ImportNamespaceSpecifier' && imported.type !== 'ImportSpecifier') continue;
      const original =
        imported.type === 'ImportSpecifier' ? reexported(barrel, moduleExportName(imported.imported)) : ALL;
      if (original === undefined) continue;
      barrelImports.add(imported.local.name);
      if (original === ALL) glyphNamespaces.add(imported.local.name);
      else glyphImports.set(imported.local.name, original);
    }
  };
  /** Catch clauses of a `try` that assigns a member or calls `set`, `update` or `createText`. */
  const setterCatches: (readonly [start: number, end: number])[] = [];
  const guardsSetter = (node: Node) => setterCatches.some(([start, end]) => node.start >= start && node.end <= end);
  walk(parsed.program, {
    enter(node, parent) {
      switch (node.type) {
        case 'ImportDeclaration':
          if (!isGlyphSource(node.source.value)) {
            importBarrel(node.source.value, node.specifiers);
            break;
          }
          importsGlyph = true;
          for (const specifier of node.specifiers) {
            if (specifier.type === 'ImportNamespaceSpecifier') glyphNamespaces.add(specifier.local.name);
            else if (specifier.type === 'ImportSpecifier') {
              glyphImports.set(specifier.local.name, moduleExportName(specifier.imported));
            }
          }
          break;
        case 'ExportNamedDeclaration':
        case 'ExportAllDeclaration':
          if (node.source === null) break;
          if (isGlyphSource(node.source.value)) importsGlyph = true;
          else importBarrel(node.source.value, []);
          break;
        case 'ImportExpression':
          if (isGlyphLiteral(node.source)) importsGlyph = true;
          else if (node.source.type === 'Literal' && typeof node.source.value === 'string') {
            importBarrel(node.source.value, []);
          }
          break;
        case 'TSImportType':
          if (isGlyphSource(node.source.value)) importsGlyph = true;
          break;
        case 'CallExpression':
          if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
            const [first] = node.arguments;
            if (first !== undefined && isGlyphLiteral(first)) importsGlyph = true;
          }
          break;
        case 'TryStatement':
          // A catch whose try sets a property or calls an update may guard a Glyph setter.
          if (node.handler !== null && SETS_OR_UPDATES.test(source.slice(node.block.start, node.block.end))) {
            setterCatches.push([node.handler.start, node.handler.end]);
          }
          break;
        case 'MemberExpression':
          if (node.computed || node.property.type !== 'Identifier') break;
          if (node.property.name === 'commitState') readsCommitState = true;
          if (TEXT_MEMBERS.has(node.property.name)) ownsError(node.object);
          break;
        case 'VariableDeclarator':
          if (node.id.type !== 'Identifier') break;
          if (node.init?.type === 'ObjectExpression') {
            objects.set(node.id.name, objects.has(node.id.name) ? undefined : node.init);
          } else if (returnsErrorOwner(node.init)) ownsError(node.id);
          break;
        case 'AssignmentExpression':
          if (returnsErrorOwner(node.right)) ownsError(node.left);
          // `text.onError = handler` is only ever written to a text or a group.
          else if (node.left.type === 'MemberExpression' && memberName(node.left) === 'onError') {
            ownsError(node.left.object);
          }
          break;
        case 'Property':
          if (parent?.type === 'ObjectPattern' && !node.computed && node.key.type === 'Identifier') {
            const rule = CHANGED_EXPORTS.get(node.key.name);
            const local = node.value.type === 'AssignmentPattern' ? node.value.left : node.value;
            if (rule !== undefined && local.type === 'Identifier') removedLocals.set(local.name, rule);
          }
          if (parent?.type !== 'ObjectExpression' || node.shorthand) break;
        // An object literal's own method or value, like a class member, declares the name.
        // eslint-disable-next-line no-fallthrough
        case 'MethodDefinition':
        case 'PropertyDefinition':
        case 'TSMethodSignature':
        case 'TSPropertySignature':
          if (!node.computed && node.key.type === 'Identifier' && RENAMED_MEMBERS.has(node.key.name)) {
            declaredMembers.add(node.key.name);
          }
          break;
        default:
          break;
      }
    },
  });
  /** The type still exists in 0.2; what no longer type-checks is an object literal written to satisfy it. */
  const namesTextMaterial = importsGlyph && source.includes('ThreeTextMaterial');
  const materials = new Set<Node>();
  const reportMaterial = (node: Node) => {
    if (materials.has(node)) return;
    materials.add(node);
    report('custom-material', ...at(node));
  };
  /** The file is about Glyph: it imports the package or builds on a file that does. */
  const related = importsGlyph || context.reachesGlyph;

  /** The object literal a value is: written in place, or the one a variable of this file was initialised with. */
  const objectLiteral = (node: Node): Node | undefined =>
    node.type === 'ObjectExpression' ? node : node.type === 'Identifier' ? objects.get(node.name) : undefined;
  const reportMaterialValue = (value: Node) => {
    const material = objectLiteral(value);
    if (material !== undefined && declaresCreate(material)) reportMaterial(material);
  };
  /** `order`, `onError` and a `{ create }` material in an object literal handed to Glyph. */
  const scanTextProperties = (options: Node) => {
    const object = objectLiteral(options);
    if (object?.type !== 'ObjectExpression') return;
    for (const property of object.properties) {
      if (property.type !== 'Property' || property.computed || property.key.type !== 'Identifier') continue;
      if (property.key.name === 'order') report('order', ...at(property));
      else if (property.key.name === 'onError') report('render-errors', ...at(property.key));
      else if (property.key.name === 'material') reportMaterialValue(property.value);
    }
  };
  /** `certain`: the component is imported from the package itself, so its `order` is Glyph's to delete. */
  const scanJsxAttributes = (attributes: readonly Node[], component: string, certain: boolean) => {
    for (const attribute of attributes) {
      if (attribute.type !== 'JSXAttribute' || attribute.name.type !== 'JSXIdentifier') continue;
      const [start, end] = at(attribute);
      if (attribute.name.name === 'order' && component === 'Text') {
        if (certain) report('order', start, end, { range: removalRange(text, start, end), replacement: '' });
        else report('order', start, end);
      } else if (attribute.name.name === 'onError') {
        report('render-errors', start, end);
      }
    }
  };

  walk(parsed.program, {
    enter(node, parent) {
      switch (node.type) {
        case 'ImportDeclaration': {
          const moduleName = node.source.value;
          const barrel = context.reexports(moduleName);
          if (isGlyphSource(moduleName) || barrel !== undefined) {
            for (const specifier of node.specifiers) {
              if (specifier.type !== 'ImportSpecifier') continue;
              const name = moduleExportName(specifier.imported);
              const rule = CHANGED_EXPORTS.get(barrel === undefined ? name : (reexported(barrel, name) ?? ''));
              if (rule !== undefined) report(rule, ...at(specifier));
            }
          } else if (context.projectUsesGlyph && moduleName === '@react-three/fiber/webgpu') {
            report('fiber-v10', ...at(node.source));
          } else if (context.projectUsesGlyph && moduleName === '@react-three/fiber') {
            for (const specifier of node.specifiers) {
              if (specifier.type === 'ImportSpecifier' && specifier.local.name === 'useRenderPipeline') {
                report('fiber-v10', ...at(specifier));
              }
            }
          }
          break;
        }
        case 'ExportNamedDeclaration': {
          if (node.source === null) break;
          const barrel = context.reexports(node.source.value);
          if (!isGlyphSource(node.source.value) && barrel === undefined) break;
          for (const specifier of node.specifiers) {
            const name = moduleExportName(specifier.local);
            const rule = CHANGED_EXPORTS.get(barrel === undefined ? name : (reexported(barrel, name) ?? ''));
            if (rule !== undefined) report(rule, ...at(specifier));
          }
          break;
        }
        case 'TSQualifiedName': {
          // `G.ThreeTextMaterial` in a type position, and `import('@pmndrs/glyph/three').GlyphCaret`.
          const rule = CHANGED_EXPORTS.get(node.right.name);
          if (rule !== undefined && related) report(rule, ...at(node.right));
          break;
        }
        case 'TSImportType': {
          const qualifier = node.qualifier;
          if (qualifier?.type !== 'Identifier' || !isGlyphSource(node.source.value)) break;
          const rule = CHANGED_EXPORTS.get(qualifier.name);
          if (rule !== undefined) report(rule, ...at(qualifier));
          break;
        }
        case 'MemberExpression': {
          if (node.computed || node.property.type !== 'Identifier') break;
          const name = node.property.name;
          const renamed = RENAMED_MEMBERS.get(name);
          if (renamed !== undefined) {
            // Without types the receiver is unknown. A file that never reaches the package, declares the member
            // itself, or calls it on `this` may own an unrelated method of the same name.
            const own = declaredMembers.has(name) || node.object.type === 'ThisExpression';
            if (related && !own) report(renamed.rule, ...at(node.property), { replacement: renamed.to });
            else report(renamed.rule, ...at(node.property));
            break;
          }
          // A removed export reached through a namespace, a dynamic import or `require`.
          const changed = CHANGED_EXPORTS.get(name);
          if (changed !== undefined && related) {
            report(changed, ...at(node.property));
            break;
          }
          if (!related) break;
          const assigned = parent?.type === 'AssignmentExpression' && parent.left === node;
          if (name === 'material' && assigned) {
            reportMaterialValue(parent.right);
            break;
          }
          // `error` and `onError` are everywhere in application code. They are the removed ones where a handler is
          // assigned, and on a receiver this file shows to be a text, a group or a commit state.
          if (name === 'error' || name === 'onError') {
            const owner = unwrapChain(node.object);
            const owned = errorOwners.has(receiverKey(owner) ?? '') || returnsErrorOwner(owner);
            if (name === 'onError' ? assigned || owned : owned && !assigned) {
              report('render-errors', ...at(node.property));
            }
            break;
          }
          // Only `TextFrameError` had a `rejection`.
          if (name === 'rejection' && importsGlyph) {
            report('render-errors', ...at(node.property));
            break;
          }
          const removed = REMOVED_MEMBERS.get(name);
          if (removed !== undefined) report(removed, ...at(node.property));
          break;
        }
        case 'Property': {
          if (node.computed || node.key.type !== 'Identifier') break;
          const name = node.key.name;
          const destructured = parent?.type === 'ObjectPattern';
          const renamed = RENAMED_MEMBERS.get(name);
          if (renamed !== undefined) {
            // An object that implements or mocks the 0.1 controller, or a destructured 0.1 method. Like a call, a
            // destructured method is reported in a file that never reaches the package too.
            if (destructured || (related && !node.shorthand)) report(renamed.rule, ...at(node.key));
          } else if (destructured && related) {
            const removed = CHANGED_EXPORTS.get(name) ?? REMOVED_MEMBERS.get(name);
            if (removed !== undefined) report(removed, ...at(node.key));
            else if (name === 'rejection' && importsGlyph) report('render-errors', ...at(node.key));
          }
          break;
        }
        case 'VariableDeclarator': {
          // `const { error, onError } = text`, where this file shows `text` to be one.
          if (node.id.type !== 'ObjectPattern' || node.init === null || !related) break;
          if (!errorOwners.has(receiverKey(node.init) ?? '')) break;
          for (const property of node.id.properties) {
            if (property.type !== 'Property' || property.computed || property.key.type !== 'Identifier') continue;
            if (property.key.name === 'error' || property.key.name === 'onError') {
              report('render-errors', ...at(property.key));
            }
          }
          break;
        }
        case 'MethodDefinition':
        case 'PropertyDefinition':
        case 'TSMethodSignature':
        case 'TSPropertySignature': {
          if (node.computed || node.key.type !== 'Identifier' || !related) break;
          const renamed = RENAMED_MEMBERS.get(node.key.name);
          if (renamed !== undefined) report(renamed.rule, ...at(node.key));
          break;
        }
        case 'CallExpression': {
          const callee = node.callee;
          const [first] = node.arguments;
          if (callee.type === 'Identifier') {
            if (glyphImports.get(callee.name) === 'bakeFont') report('rebake-fonts', ...at(callee));
            break;
          }
          if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') break;
          const method = callee.property.name;
          if (!related || first === undefined) break;
          if (method === 'createText' || method === 'createTextGroup' || method === 'set') {
            scanTextProperties(first);
          } else if (method === 'init') {
            // `glyph.init({ wasm })` or `glyph.init(options)`: the application may supply the shaper module itself.
            // The engine is the imported `glyph`, or `glyph` on a namespace: `Glyph.glyph.init(...)`.
            const engine = callee.object;
            const isEngine =
              engine.type === 'Identifier'
                ? glyphImports.get(engine.name) === 'glyph'
                : importsGlyph && memberName(engine) === 'glyph';
            if (!isEngine) break;
            if (first.type !== 'ObjectExpression') report('custom-wasm', ...at(first));
            else {
              for (const property of first.properties) {
                if (property.type !== 'Property' || property.key.type !== 'Identifier') continue;
                if (property.key.name === 'wasm') report('custom-wasm', ...at(property));
              }
            }
          }
          break;
        }
        case 'JSXOpeningElement': {
          const name = node.name;
          if (name.type === 'JSXIdentifier') {
            const component = glyphImports.get(name.name);
            if (component === 'Text' || component === 'TextGroup') {
              scanJsxAttributes(node.attributes, component, !barrelImports.has(name.name));
            }
          } else if (
            name.type === 'JSXMemberExpression' &&
            name.object.type === 'JSXIdentifier' &&
            glyphNamespaces.has(name.object.name) &&
            (name.property.name === 'Text' || name.property.name === 'TextGroup')
          ) {
            scanJsxAttributes(node.attributes, name.property.name, !barrelImports.has(name.object.name));
          }
          break;
        }
        case 'BinaryExpression': {
          if (!related) break;
          if (
            // In a file that only builds on Glyph, a TypeError check is Glyph's only where it guards a setter.
            (importsGlyph || guardsSetter(node)) &&
            node.operator === 'instanceof' &&
            node.right.type === 'Identifier' &&
            (node.right.name === 'TypeError' || node.right.name === 'RangeError')
          ) {
            report('input-errors', ...at(node));
          } else if (node.operator === 'instanceof' && node.right.type === 'Identifier') {
            // Undefined in 0.2, where `instanceof` then throws instead of answering.
            const rule = removedLocals.get(node.right.name);
            if (rule !== undefined) report(rule, ...at(node.right));
          } else if (isEquality(node.operator)) {
            const sides = [node.left, node.right];
            if (readsCommitState && sides.some(isChangedCommitStatus)) {
              report('render-errors', ...at(node));
            } else if (
              importsGlyph &&
              sides.some((side) => isLiteral(side, 0)) &&
              sides.some(
                (side) =>
                  side.type === 'MemberExpression' &&
                  !side.computed &&
                  side.property.type === 'Identifier' &&
                  side.property.name === 'lineCount',
              )
            ) {
              report('empty-text-lines', ...at(node));
            }
          }
          break;
        }
        case 'ObjectExpression': {
          // A renderer integration's `root: { create(context) }` and the options of a material class have the same
          // shape, so a member's value and a constructor's argument are not one.
          const standsAlone = parent?.type !== 'Property' && parent?.type !== 'NewExpression';
          if (namesTextMaterial ? declaresCreate(node) : importsGlyph && standsAlone && isMaterialFactory(node)) {
            reportMaterial(node);
          }
          break;
        }
        case 'SwitchCase': {
          if (readsCommitState && related && node.test !== null && isChangedCommitStatus(node.test)) {
            report('render-errors', ...at(node.test));
          }
          break;
        }
        case 'Literal': {
          if (typeof node.value !== 'string') break;
          if (related && node.value === 'frame-rejected') report('render-errors', ...at(node));
          // An import, a `new URL(...)` or a bundler copy rule that names one of the package's binaries.
          else if (node.value.search(PACKAGE_WASM) >= 0) report('custom-wasm', ...at(node));
          break;
        }
        default:
          break;
      }
    },
  });
}

/**
 * A Vue single-file component: every script block as a script, the template's expressions as one more, and the
 * removed bindings on Glyph's components.
 */
function scanVue(fileName: string, text: string, context: FileContext, report: Report): void {
  // Blocks start and end at the start of a line, so a `</script>` inside a string does not end one.
  const blocks = [...text.matchAll(/^<script\b([^>]*)>([\s\S]*?)^<\/script>/gm)];
  const namesGlyph = blocks.some((block) => (block[2] ?? '').includes(PACKAGE));
  const usesGlyph = context.reachesGlyph || namesGlyph;
  /** Tag names that are Glyph's components in this file: the exported names, their aliases, and kebab-case. */
  const components = new Set(['Text', 'TextGroup']);
  /** The file with every script blanked, so markup is read at its own offsets and script is never read as markup. */
  let markup = text;
  for (const block of blocks) {
    const [, attributes = '', source = ''] = block;
    const language = /\blang=["']?(tsx|ts|jsx)/.exec(attributes)?.[1] ?? 'js';
    const start = block.index + block[0].indexOf('>') + 1;
    // One block's import makes the whole component a Glyph file.
    scanScript(`${fileName}.${language}`, source, start, text, { ...context, reachesGlyph: usesGlyph }, report);
    markup = markup.slice(0, start) + blank(source) + markup.slice(start + source.length);
    for (const imported of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@pmndrs\/glyph\/vue[^'"]*['"]/g)) {
      for (const specifier of (imported[1] ?? '').split(',')) {
        const alias = /^\s*(?:Text|TextGroup)\s+as\s+(\w+)\s*$/.exec(specifier)?.[1];
        if (alias !== undefined) components.add(alias);
      }
    }
  }
  if (!usesGlyph) return;
  for (const name of [...components]) components.add(name.replace(/(?<=[a-z0-9])([A-Z])/g, '-$1').toLowerCase());

  /**
   * The template's expressions where they stand and nothing else, so one parse reads them all and a receiver one
   * expression shows to be a text is known in the next. Each is `;(expression)` over its own delimiters.
   */
  let expressions = blank(text);
  const embed = (start: number, end: number) => {
    const expression = text.slice(start, end);
    // An event handler may be statements. What is neither, such as a slot's parameters, has no reads to report.
    const [open, close] = parses(`(${expression})`) ? '()' : parses(`{${expression}}`) ? '{}' : '';
    if (open === undefined || close === undefined) return;
    expressions = `${expressions.slice(0, start - 2)};${open}${expression}${close}${expressions.slice(end + 1)}`;
  };
  // A quoted value may hold `>`, as an arrow function does.
  for (const tag of markup.matchAll(/<([A-Za-z][\w-]*)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/g)) {
    const isGlyph = components.has(tag[1] ?? '');
    for (const attribute of tag[0].matchAll(/\s([^\s=>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
      const [whole, name = '', double, single, bare] = attribute;
      const quoted = double ?? single;
      const value = quoted ?? bare ?? '';
      const start = tag.index + attribute.index + 1;
      const valueStart = start - 1 + whole.length - value.length - (quoted === undefined ? 0 : 1);
      const bound = /^(?:[:@#]|v-)/.test(name);
      if (bound && value.trim() !== '') embed(valueStart, valueStart + value.length);
      if (!isGlyph) continue;
      // `:on-error.camel` and `@error.once` name `on-error` and `error`.
      const [binding = ''] = name.split('.');
      if (binding === 'v-bind' || binding === 'v-on') {
        // `v-bind="{ onError }"` and `v-on="{ error: handler }"`. An object held in a variable is not read.
        for (const [key, keyStart, keyEnd] of objectKeys(value)) {
          const rule = removedVueBinding(binding === 'v-on' ? `@${key}` : key);
          if (rule !== undefined) report(rule, valueStart + keyStart, valueStart + keyEnd);
        }
        continue;
      }
      const rule = removedVueBinding(binding);
      if (rule !== undefined) report(rule, start, start + binding.length);
    }
  }
  for (const interpolation of markup.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
    const start = interpolation.index + 2;
    embed(start, start + (interpolation[1] ?? '').length);
  }
  // Nothing proves what a template's receiver is, so a rename there is pointed at, not made.
  scanScript(
    `${fileName}.ts`,
    expressions,
    0,
    text,
    { ...context, reachesGlyph: true, namesGlyph },
    (rule, start, end) => {
      if (rule !== 'unparsed') report(rule, start, end);
    },
  );
}

/**
 * The rule for a binding on one of Glyph's Vue components, however it is spelled: `@error` and `v-on:error`, the
 * `onError` prop that 0.1 also declared (`:on-error`, `:onError`, `v-bind:on-error`), and `order`.
 */
function removedVueBinding(binding: string): MigrationRule | undefined {
  const event = /^(?:@|v-on:)(.+)$/.exec(binding)?.[1];
  if (event !== undefined) return event === 'error' ? 'render-errors' : undefined;
  const prop = binding.replace(/^(?::|v-bind:)/, '').replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
  return prop === 'onError' ? 'render-errors' : prop === 'order' ? 'order' : undefined;
}

/** The keys of an object literal written as `source`, with where each stands in it. */
function objectKeys(source: string): (readonly [key: string, start: number, end: number])[] {
  const parsed = parseSync('object.ts', `(${source})`, { sourceType: 'unambiguous' });
  const [statement] = parsed.program.body;
  const object = statement?.type === 'ExpressionStatement' ? unwrapParentheses(statement.expression) : undefined;
  if (hasErrors(parsed) || object?.type !== 'ObjectExpression') return [];
  const keys: (readonly [string, number, number])[] = [];
  for (const property of object.properties) {
    if (property.type !== 'Property' || property.computed) continue;
    const { key } = property;
    const name = key.type === 'Identifier' ? key.name : key.type === 'Literal' ? key.value : undefined;
    if (typeof name === 'string') keys.push([name, key.start - 1, key.end - 1]);
  }
  return keys;
}

function parses(source: string): boolean {
  return !hasErrors(parseSync('expression.ts', source, { sourceType: 'unambiguous' }));
}

/** `source` with everything but its line breaks replaced by spaces, so offsets and lines in it stay true. */
function blank(source: string): string {
  return source.replace(/[^\r\n]/g, ' ');
}

/**
 * `glyph bake` scripts: the removed `--yes` flag, and a reminder that every font is rebaked. A script that names one
 * of the package's binaries copies it to where the application serves it. The manifest is read as source, not
 * through `JSON.parse`, so each script's value is edited where it stands, escapes included.
 */
function scanManifest(text: string, report: Report): void {
  const bom = text.startsWith('﻿') ? 1 : 0;
  const offset = bom - 1;
  const parsed = parseSync('package.json.js', `(${text.slice(bom)})`, { sourceType: 'script' });
  const [statement] = parsed.program.body;
  const manifest = statement?.type === 'ExpressionStatement' ? unwrapParentheses(statement.expression) : undefined;
  if (hasErrors(parsed) || manifest?.type !== 'ObjectExpression') {
    report('unparsed', bom, bom + firstLine(text.slice(bom)).length);
    return;
  }
  const scripts = manifest.properties.find(
    (property) => property.type === 'Property' && property.key.type === 'Literal' && property.key.value === 'scripts',
  );
  if (scripts?.type !== 'Property' || scripts.value.type !== 'ObjectExpression') return;
  for (const script of scripts.value.properties) {
    if (script.type !== 'Property' || script.value.type !== 'Literal' || typeof script.value.value !== 'string') {
      continue;
    }
    // The script as written, between its quotes. Offsets in it are offsets in the file.
    const start = script.value.start + offset + 1;
    const raw = text.slice(start, script.value.end + offset - 1);
    for (const binary of raw.matchAll(PACKAGE_WASM)) {
      // The whole path as the script writes it: `node_modules/@pmndrs/glyph/dist/text-shaper.wasm`.
      let from = binary.index;
      while (from > 0 && /[\w./-]/.test(raw[from - 1] ?? '')) from -= 1;
      report('custom-wasm', start + from, start + binary.index + binary[0].length);
    }
    let reported = false;
    // One command of a chain at a time: a `--yes` after `&&` or before `glyph bake` belongs to something else.
    for (const command of raw.matchAll(/[^&|;]+/g)) {
      const bake = /\bglyph\s+bake\b/.exec(command[0]);
      if (bake === null) continue;
      // Names the command, not the whole script, so the report reads the same before and after `--write`.
      const bakeStart = start + command.index + bake.index;
      if (!reported) report('rebake-fonts', bakeStart, bakeStart + bake[0].length);
      reported = true;
      const from = bake.index + bake[0].length;
      for (const flag of command[0].slice(from).matchAll(/( *)--yes(?![\w-])/g)) {
        const flagStart = start + command.index + from + flag.index;
        const end = flagStart + flag[0].length;
        report('bake-yes', flagStart + (flag[1] ?? '').length, end, { range: [flagStart, end], replacement: '' });
      }
    }
  }
}

function* projectFiles(directory: string, unreadable: (directory: string) => void): Generator<string> {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    unreadable(directory);
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.') && !SKIPPED_DIRECTORIES.has(entry.name)) yield* projectFiles(path, unreadable);
    } else if (entry.isFile()) {
      if (entry.name === 'package.json') yield path;
      else if (SOURCE_EXTENSIONS.has(extname(entry.name)) && !/\.d\.[cm]?ts$/.test(entry.name)) yield path;
    }
  }
}

/** The file's text, or `undefined` when it cannot be read or is not UTF-8 (rewriting it would corrupt it). */
function readUtf8(fileName: string): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(fileName));
  } catch {
    return undefined;
  }
}

/**
 * The files that import the package or reach a file that does through relative imports. A helper module that wraps
 * Glyph makes its callers Glyph files too, even though they never name the package.
 */
function glyphReach(files: readonly SourceFile[], known: ReadonlySet<string>): ReadonlySet<string> {
  const importers = new Map<string, string[]>();
  const reached = new Set<string>();
  for (const { fileName, text } of files) {
    if (text === undefined || fileName.endsWith('package.json')) continue;
    for (const match of text.matchAll(SPECIFIER)) {
      const specifier = match[2] ?? '';
      if (isGlyphSource(specifier)) reached.add(fileName);
      else if (specifier.startsWith('.')) {
        const target = resolveRelative(fileName, specifier, known);
        if (target !== undefined) importers.set(target, [...(importers.get(target) ?? []), fileName]);
      }
    }
  }
  const pending = [...reached];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    for (const importer of importers.get(file) ?? []) {
      if (reached.has(importer)) continue;
      reached.add(importer);
      pending.push(importer);
    }
  }
  return reached;
}

/**
 * The project modules that re-export the package, directly or through each other. A file that imports from one
 * imports the package's own names, so every rule applies to it as if it named the package.
 */
function glyphBarrels(files: readonly SourceFile[], known: ReadonlySet<string>): ReadonlyMap<string, Reexports> {
  const edges: {
    readonly from: string;
    readonly exported: string;
    readonly imported: string;
    /** The project module the names come from, or `undefined` for the package itself. */
    readonly target: string | undefined;
  }[] = [];
  for (const { fileName, text } of files) {
    if (text === undefined || fileName.endsWith('package.json')) continue;
    for (const [, namespace, names, , specifier = ''] of text.matchAll(REEXPORT)) {
      const target = specifier.startsWith('.') ? resolveRelative(fileName, specifier, known) : undefined;
      if (target === undefined && !isGlyphSource(specifier)) continue;
      if (names === undefined) {
        edges.push({ from: fileName, exported: namespace ?? ALL, imported: ALL, target });
        continue;
      }
      for (const name of names.split(',')) {
        const [, imported, exported = imported] = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(name) ?? [];
        if (imported !== undefined && exported !== undefined)
          edges.push({ from: fileName, exported, imported, target });
      }
    }
  }
  const barrels = new Map<string, Map<string, string>>();
  const add = (fileName: string, exported: string, original: string): boolean => {
    const barrel = barrels.get(fileName) ?? new Map<string, string>();
    if (barrel.has(exported)) return false;
    barrels.set(fileName, barrel.set(exported, original));
    return true;
  };
  // A name is added once and never changed, so this ends.
  for (let changed = true; changed; ) {
    changed = false;
    for (const { from, exported, imported, target } of edges) {
      const source = target === undefined ? undefined : barrels.get(target);
      if (target === undefined) changed = add(from, exported, imported) || changed;
      else if (source === undefined) continue;
      else if (imported !== ALL) {
        const original = reexported(source, imported);
        if (original !== undefined) changed = add(from, exported, original) || changed;
      } else if (exported !== ALL) changed = add(from, exported, ALL) || changed;
      else for (const [name, original] of source) changed = add(from, name, original) || changed;
    }
  }
  return barrels;
}

/** The package's name for `name` as a barrel exports it, or `ALL` when `name` is a whole entry point. */
function reexported(barrel: Reexports, name: string): string | undefined {
  return barrel.get(name) ?? (barrel.has(ALL) ? name : undefined);
}

/** The project file a relative specifier names, trying the extensions and index files bundlers accept. */
function resolveRelative(importer: string, specifier: string, known: ReadonlySet<string>): string | undefined {
  const base = resolve(dirname(importer), specifier);
  const stem = base.replace(/\.[cm]?jsx?$/, '');
  const candidates = [base];
  for (const extension of SOURCE_EXTENSIONS) candidates.push(stem + extension, join(base, `index${extension}`));
  return candidates.find((candidate) => known.has(candidate));
}

/** Applies edits from the end of the text backwards. An edit that overlaps an earlier-applied one is dropped. */
function applyEdits(text: string, edits: readonly Edit[]): string {
  let result = text;
  let limit = text.length;
  for (const edit of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    if (edit.end > limit) continue;
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    limit = edit.start;
  }
  return result;
}

function relativePath(root: string, path: string): string {
  return relative(root, path).split(sep).join('/') || '.';
}

function hasErrors(parsed: { readonly errors: readonly { readonly severity: string }[] }): boolean {
  return parsed.errors.some((error) => error.severity === 'Error');
}

function isGlyphSource(source: string): boolean {
  return source === PACKAGE || source.startsWith(`${PACKAGE}/`);
}

function isGlyphLiteral(node: Node): boolean {
  return node.type === 'Literal' && typeof node.value === 'string' && isGlyphSource(node.value);
}

/** The exported name of an import or export specifier, which is an identifier or a string. */
function moduleExportName(name: Node): string {
  if (name.type === 'Identifier') return name.name;
  return name.type === 'Literal' && typeof name.value === 'string' ? name.value : '';
}

/** Whether `node` is an object literal with a `create` member: a 0.1 `ThreeTextMaterial` written by hand. */
function declaresCreate(node: Node): boolean {
  return (
    node.type === 'ObjectExpression' &&
    node.properties.some(
      (property) =>
        property.type === 'Property' && property.key.type === 'Identifier' && property.key.name === 'create',
    )
  );
}

/**
 * Whether `node` is an object literal with nothing but a `create` that takes the material context. A file that never
 * names `ThreeTextMaterial`, as plain JavaScript does not, still writes a 0.1 material this way.
 */
function isMaterialFactory(node: Node): boolean {
  if (node.type !== 'ObjectExpression' || node.properties.length !== 1) return false;
  const [property] = node.properties;
  return (
    property?.type === 'Property' &&
    property.key.type === 'Identifier' &&
    property.key.name === 'create' &&
    (property.value.type === 'ArrowFunctionExpression' || property.value.type === 'FunctionExpression') &&
    property.value.params.length === 1
  );
}

/** `a?.b` and `a!` are `a.b` and `a` to every rule that asks what a value is. */
function unwrapChain(node: Node): Node {
  if (node.type === 'ChainExpression' || node.type === 'TSNonNullExpression') return unwrapChain(node.expression);
  return node.type === 'ParenthesizedExpression' ? unwrapChain(node.expression) : node;
}

/** The name of a member read by a plain name, `a.name` or `a?.name`. */
function memberName(node: Node): string | undefined {
  const member = unwrapChain(node);
  if (member.type !== 'MemberExpression' || member.computed || member.property.type !== 'Identifier') return undefined;
  return member.property.name;
}

/** How a file spells a value it reads by name, `label` or `ref.current`, with `?.` and `!` removed. */
function receiverKey(node: Node): string | undefined {
  const receiver = unwrapChain(node);
  if (receiver.type === 'Identifier') return receiver.name;
  if (receiver.type === 'ThisExpression') return 'this';
  const name = memberName(receiver);
  const object = name === undefined || receiver.type !== 'MemberExpression' ? undefined : receiverKey(receiver.object);
  return object === undefined ? undefined : `${object}.${name}`;
}

/** Whether `node` is a call or a read that gives a text, a group or a commit state. */
function returnsErrorOwner(node: Node | null | undefined): boolean {
  if (node == null) return false;
  const value = unwrapChain(node);
  const name = memberName(value.type === 'CallExpression' ? value.callee : value);
  if (name === undefined || !ERROR_OWNER_SOURCES.has(name)) return false;
  return (name === 'textGroup') !== (value.type === 'CallExpression');
}

/** `'failed'` no longer exists, and `'pending'` is now also the state of a text the engine refused. */
function isChangedCommitStatus(node: Node): boolean {
  return isLiteral(node, 'failed') || isLiteral(node, 'pending');
}

function unwrapParentheses(node: Node): Node {
  return node.type === 'ParenthesizedExpression' ? unwrapParentheses(node.expression) : node;
}

function isEquality(operator: string): boolean {
  return operator === '===' || operator === '==' || operator === '!==' || operator === '!=';
}

function isLiteral(node: Node, value: string | number): boolean {
  return node.type === 'Literal' && node.value === value;
}

/**
 * What to delete so a removed JSX attribute leaves no trace: the whole line when the attribute is alone on it,
 * otherwise the attribute and the spaces before it.
 */
function removalRange(text: string, start: number, end: number): readonly [number, number] {
  let from = start;
  while (from > 0 && (text[from - 1] === ' ' || text[from - 1] === '\t')) from -= 1;
  const lineEnd = text.startsWith('\r\n', end) ? end + 2 : text[end] === '\n' ? end + 1 : undefined;
  return lineEnd !== undefined && (from === 0 || text[from - 1] === '\n') ? [from, lineEnd] : [from, end];
}

function position(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let next = text.indexOf('\n'); next >= 0 && next < index; next = text.indexOf('\n', next + 1)) {
    line += 1;
    lineStart = next + 1;
  }
  return { line, column: index - lineStart + 1 };
}

function firstLine(text: string): string {
  const line = text.trimStart().split('\n', 1)[0] ?? '';
  return line.length > 100 ? `${line.slice(0, 97)}...` : line;
}

function guideLink(anchor: string): string {
  return `MIGRATION-0.2.md#${anchor}`;
}

function plural(count: number): string {
  return count === 1 ? '' : 's';
}
