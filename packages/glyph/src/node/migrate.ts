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
      'On React Three Fiber 10.0.0-alpha.6, import from @react-three/fiber (the root entry renders with WebGPURenderer) and take useRenderPipeline from @react-three/tsl. A Fiber 9 application changes nothing.',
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
  ['onError', 'render-errors'],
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

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue']);
/** Directories never read: dependencies and the conventional build outputs, by exact name at any depth. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'out', 'coverage']);
const PACKAGE = '@pmndrs/glyph';
const SETS_OR_UPDATES = /\.(?:set|update|createText|createTextGroup)\(|\.\w+\s*=(?!=)/;
/** Every module specifier a source names, however it is imported, without parsing. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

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
  const reach = glyphReach(files);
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
    const context: FileContext = { reachesGlyph: reach.has(fileName), projectUsesGlyph };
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
  /** Renamed member names this file declares itself, so its own calls are not Glyph's. */
  const declaredMembers = new Set<string>();
  let importsGlyph = false;
  let readsCommitState = false;
  /** Catch clauses of a `try` that assigns a member or calls `set`, `update` or `createText`. */
  const setterCatches: (readonly [start: number, end: number])[] = [];
  const guardsSetter = (node: Node) => setterCatches.some(([start, end]) => node.start >= start && node.end <= end);
  walk(parsed.program, {
    enter(node, parent) {
      switch (node.type) {
        case 'ImportDeclaration':
          if (!isGlyphSource(node.source.value)) break;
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
          if (node.source !== null && isGlyphSource(node.source.value)) importsGlyph = true;
          break;
        case 'ImportExpression':
          if (isGlyphLiteral(node.source)) importsGlyph = true;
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
          if (!node.computed && node.property.type === 'Identifier' && node.property.name === 'commitState') {
            readsCommitState = true;
          }
          break;
        case 'Property':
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

  /** `order`, `onError` and a `{ create }` material in an object literal handed to Glyph. */
  const scanTextProperties = (object: Node) => {
    if (object.type !== 'ObjectExpression') return;
    for (const property of object.properties) {
      if (property.type !== 'Property' || property.computed || property.key.type !== 'Identifier') continue;
      if (property.key.name === 'order') report('order', ...at(property));
      else if (property.key.name === 'onError') report('render-errors', ...at(property.key));
      else if (property.key.name === 'material' && declaresCreate(property.value)) {
        reportMaterial(property.value);
      }
    }
  };
  const scanJsxAttributes = (attributes: readonly Node[], component: string) => {
    for (const attribute of attributes) {
      if (attribute.type !== 'JSXAttribute' || attribute.name.type !== 'JSXIdentifier') continue;
      const [start, end] = at(attribute);
      if (attribute.name.name === 'order' && component === 'Text') {
        report('order', start, end, { range: removalRange(text, start, end), replacement: '' });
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
          if (isGlyphSource(moduleName)) {
            for (const specifier of node.specifiers) {
              if (specifier.type !== 'ImportSpecifier') continue;
              const rule = CHANGED_EXPORTS.get(moduleExportName(specifier.imported));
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
          if (node.source === null || !isGlyphSource(node.source.value)) break;
          for (const specifier of node.specifiers) {
            const rule = CHANGED_EXPORTS.get(moduleExportName(specifier.local));
            if (rule !== undefined) report(rule, ...at(specifier));
          }
          break;
        }
        case 'TSQualifiedName': {
          // `G.ThreeTextMaterial` in a type position, and `import('@pmndrs/glyph/three').GlyphCaret`.
          const rule = CHANGED_EXPORTS.get(node.right.name);
          if (rule !== undefined && importsGlyph) report(rule, ...at(node.right));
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
          if (changed !== undefined && importsGlyph) {
            report(changed, ...at(node.property));
            break;
          }
          if (!related) break;
          if (name === 'material' && parent?.type === 'AssignmentExpression' && parent.left === node) {
            if (declaresCreate(parent.right)) reportMaterial(parent.right);
            break;
          }
          const removed = REMOVED_MEMBERS.get(name);
          if (removed === undefined) break;
          // `onError` is everywhere in application code; only an assignment to it is the removed Glyph callback.
          if (name === 'onError' && !(parent?.type === 'AssignmentExpression' && parent.left === node)) break;
          report(removed, ...at(node.property));
          break;
        }
        case 'Property': {
          if (node.computed || node.key.type !== 'Identifier' || !related) break;
          const renamed = RENAMED_MEMBERS.get(node.key.name);
          if (renamed !== undefined && !node.shorthand) {
            // An object that implements or mocks the 0.1 controller, or a destructured 0.1 method.
            report(renamed.rule, ...at(node.key));
          } else if (parent?.type === 'ObjectPattern' && importsGlyph) {
            const changed = CHANGED_EXPORTS.get(node.key.name);
            if (changed !== undefined) report(changed, ...at(node.key));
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
          } else if (method === 'init' && callee.object.type === 'Identifier') {
            // `glyph.init({ wasm })` or `glyph.init(options)`: the application may supply the shaper module itself.
            if (glyphImports.get(callee.object.name) !== 'glyph') break;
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
            if (component === 'Text' || component === 'TextGroup') scanJsxAttributes(node.attributes, component);
          } else if (
            name.type === 'JSXMemberExpression' &&
            name.object.type === 'JSXIdentifier' &&
            glyphNamespaces.has(name.object.name) &&
            (name.property.name === 'Text' || name.property.name === 'TextGroup')
          ) {
            scanJsxAttributes(node.attributes, name.property.name);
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
          } else if (isEquality(node.operator)) {
            const sides = [node.left, node.right];
            if (readsCommitState && related && sides.some((side) => isLiteral(side, 'failed'))) {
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
          if (namesTextMaterial && declaresCreate(node)) reportMaterial(node);
          break;
        }
        case 'SwitchCase': {
          if (readsCommitState && related && node.test !== null && isLiteral(node.test, 'failed')) {
            report('render-errors', ...at(node.test));
          }
          break;
        }
        case 'Literal': {
          if (typeof node.value !== 'string') break;
          if (related && node.value === 'frame-rejected') report('render-errors', ...at(node));
          // An import, a `new URL(...)` or a bundler copy rule that names one of the package's binaries.
          else if (isGlyphSource(node.value) && /\.wasm(\?|$)/.test(node.value)) report('custom-wasm', ...at(node));
          break;
        }
        default:
          break;
      }
    },
  });
}

/** A Vue single-file component: every script block as a script, and the removed bindings on Glyph's components. */
function scanVue(fileName: string, text: string, context: FileContext, report: Report): void {
  // Blocks start and end at the start of a line, so a `</script>` inside a string does not end one.
  const blocks = [...text.matchAll(/^<script\b([^>]*)>([\s\S]*?)^<\/script>/gm)];
  const usesGlyph = context.reachesGlyph || blocks.some((block) => (block[2] ?? '').includes(PACKAGE));
  /** Tag names that are Glyph's components in this file: the exported names, their aliases, and kebab-case. */
  const components = new Set(['Text', 'TextGroup']);
  for (const block of blocks) {
    const [, attributes = '', source = ''] = block;
    const language = /\blang=["']?(tsx|ts|jsx)/.exec(attributes)?.[1] ?? 'js';
    // One block's import makes the whole component a Glyph file.
    scanScript(
      `${fileName}.${language}`,
      source,
      block.index + block[0].indexOf('>') + 1,
      text,
      { ...context, reachesGlyph: usesGlyph },
      report,
    );
    for (const imported of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@pmndrs\/glyph\/vue[^'"]*['"]/g)) {
      for (const specifier of (imported[1] ?? '').split(',')) {
        const alias = /^\s*(?:Text|TextGroup)\s+as\s+(\w+)\s*$/.exec(specifier)?.[1];
        if (alias !== undefined) components.add(alias);
      }
    }
  }
  if (!usesGlyph) return;
  for (const name of [...components]) components.add(name.replace(/(?<=[a-z0-9])([A-Z])/g, '-$1').toLowerCase());
  for (const tag of text.matchAll(/<([A-Za-z][\w-]*)\b[^>]*>/g)) {
    if (!components.has(tag[1] ?? '')) continue;
    for (const binding of tag[0].matchAll(/\s(@error|v-on:error|:order|v-bind:order|order)(?==)/g)) {
      const name = binding[1] ?? '';
      const start = tag.index + binding.index + 1;
      report(name.endsWith('order') ? 'order' : 'render-errors', start, start + name.length);
    }
  }
}

/**
 * `glyph bake` scripts: the removed `--yes` flag, and a reminder that every font is rebaked. The manifest is read
 * as source, not through `JSON.parse`, so each script's value is edited where it stands, escapes included.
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
function glyphReach(files: readonly SourceFile[]): ReadonlySet<string> {
  const known = new Set(files.map((file) => file.fileName));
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
