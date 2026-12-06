import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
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
      'Replace caretAt(x, y) with hitTest({ x, y }) then caret(position), selectionRects(a, b) with rangeRects(min, max), and caretForOffset(offset) with caret({ offset, affinity }). The new methods never return undefined and throw TextOffsetError for a reversed, out-of-range or mid-grapheme offset instead of snapping it.',
    anchor: 'move-caret-and-selection-reads-to-the-editing-methods',
  },
  'detached-indices': {
    instruction:
      'sourceIndex is removed. Index the object returned by split() with its own measurements; blank glyphs are absent from it.',
    anchor: 'rename-split-and-use-detached-indices',
  },
  'render-errors': {
    instruction:
      'Error callbacks, per-text error reads, the failed commit state and TextFrameError are removed. Catch around renderer.render() (TypeGPU: root.draw(); PixiJS 3D: glyph.shape()); in React wrap Text in GlyphErrorBoundary; in Vue use onErrorCaptured.',
    anchor: 'catch-failures-where-you-render',
  },
  'input-errors': {
    instruction:
      'If this guards a Glyph setter, createText or update, test instanceof GlyphInputError or error.code === "invalid-input" instead. Engine failures no longer throw from setters at all.',
    anchor: 'catch-failures-where-you-render',
  },
  'custom-material': {
    instruction:
      'A ThreeTextMaterial object literal no longer type-checks. Build it with defineTextMaterial(create, { boundsPadding }) and declare how far the vertex stage displaces, or pass frustumCulled: false.',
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
      'Rebake with 0.2. Discretionary OpenType features (smcp, onum, tnum, zero, ssXX, ...) are dropped unless the bake names them with --layout-features; text that enables a dropped feature throws GlyphInputError.',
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
    instruction: 'This file could not be parsed, so it was not checked. Search it for the 0.1 names by hand.',
    anchor: 'verify-the-migration',
  },
};

const CHECKLIST: readonly MigrationChecklistItem[] = [
  {
    title: 'Fixed-height text shows one more line',
    instruction:
      "With a fixed height and the default overflow, the line that straddles the box edge is now drawn. Use overflow: 'clip' to keep 0.1 drawing.",
    guide: guideLink('check-fixed-height-text-against-the-new-overflow-rule'),
  },
  {
    title: 'Layout runs when you read, not when you set',
    instruction:
      'Remove glyph.shape() or updateMatrixWorld() calls made only to make a read current; call glyph.prepare() before reading many texts; read boundingBox where you need it; skip the @pmndrs/glyph-prepare object if you index scene.children.',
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
      'Line breaks after opening quotes, anchors in boundingBox and split(), ellipsis direction and U+FFFD for lone surrogates. Re-check any stored layout expectation or screenshot.',
    guide: guideLink('expect-these-results-to-change'),
  },
  {
    title: 'Verify',
    instruction: 'Run the typecheck and tests, then run glyph migrate again: it should report no fix findings.',
    guide: guideLink('verify-the-migration'),
  },
];

/** Member names that exist only in 0.1 and whose 0.2 spelling is a pure rename. */
const RENAMED_MEMBERS: Readonly<Record<string, { readonly rule: MigrationRule; readonly to: string }>> = {
  withGlyphs: { rule: 'read-glyphs', to: 'readGlyphs' },
  breakApart: { rule: 'split', to: 'split' },
};

/** Member names removed in 0.2 whose replacement changes behaviour, so a person or agent rewrites the call. */
const REMOVED_MEMBERS: Readonly<Record<string, MigrationRule>> = {
  caretAt: 'editing-methods',
  caretForOffset: 'editing-methods',
  selectionRects: 'editing-methods',
  sourceIndex: 'detached-indices',
  onError: 'render-errors',
};

/** Exported names that no longer exist, or whose shape changed, keyed by what covers them. */
const CHANGED_EXPORTS: Readonly<Record<string, MigrationRule>> = {
  GlyphCaret: 'editing-methods',
  TextFrameError: 'render-errors',
  TextFrameRejection: 'render-errors',
  TextFrameSubject: 'render-errors',
  ThreeTextMaterial: 'custom-material',
  TypeGpuBitmapPageLayout: 'typegpu-bitmap-sampler',
  msdfSchema: 'renderer-integration',
  slugSchema: 'renderer-integration',
  TslSlugPageResources: 'renderer-integration',
  SlugShaderPage: 'renderer-integration',
  slugCurveTexelSlot: 'renderer-integration',
  slugCurveWidthAccessor: 'renderer-integration',
  slugReferenceTexelSlot: 'renderer-integration',
  slugReferenceWidthAccessor: 'renderer-integration',
};

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'out', 'coverage']);
const PACKAGE = '@pmndrs/glyph';

/** Scans `options.root`, and with `write` applies every mechanical rewrite. Throws only for a root it cannot read. */
export function migrateProject(options: MigrationOptions): MigrationReport {
  const root = resolve(options.root);
  if (!statSync(root).isDirectory()) throw new TypeError(`glyph migrate needs a directory: ${options.root}`);
  const findings: MigrationFinding[] = [];
  let filesScanned = 0;
  for (const fileName of projectFiles(root)) {
    filesScanned += 1;
    const text = readFileSync(fileName, 'utf8');
    const file = relative(root, fileName).split(sep).join('/');
    const edits: Edit[] = [];
    const report = (
      rule: MigrationRule,
      start: number,
      end: number,
      fix?: { readonly range?: readonly [start: number, end: number]; readonly replacement: string },
    ) => {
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
    if (fileName.endsWith('package.json')) scanManifest(text, report);
    else if (fileName.endsWith('.vue')) scanVue(fileName, text, report);
    else scanScript(fileName, text, 0, text, report);
    if (options.write && edits.length > 0) writeFileSync(fileName, applyEdits(text, edits));
  }
  findings.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.rule.localeCompare(b.rule),
  );
  return {
    from: '0.1',
    to: '0.2',
    guidePath: fileURLToPath(new URL('../../MIGRATION-0.2.md', import.meta.url)),
    root,
    filesScanned,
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
      ? `Rewrote ${fixes.length} place${plural(fixes.length)}:`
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
function scanScript(fileName: string, source: string, offset: number, text: string, report: Report): void {
  // A Vue script block has no extension of its own; its `lang` picks the grammar.
  const parsed = parseSync(fileName, source, { sourceType: 'unambiguous' });
  if (parsed.errors.some((error) => error.severity === 'Error')) {
    report('unparsed', offset, Math.min(text.length, offset + firstLine(source).length));
    return;
  }
  const at = (node: Node) => [node.start + offset, node.end + offset] as const;
  /** Local name to the name it was imported as, for names that come from this package. */
  const glyphImports = new Map<string, { readonly imported: string; readonly source: string }>();
  let usesGlyph = false;
  let readsCommitState = false;
  walk(parsed.program, {
    enter(node) {
      if (node.type === 'ImportDeclaration' && isGlyphSource(node.source.value)) {
        usesGlyph = true;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') continue;
          const imported =
            specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
          glyphImports.set(specifier.local.name, { imported, source: node.source.value });
        }
      } else if (node.type === 'ImportExpression' && node.source.type === 'Literal') {
        if (typeof node.source.value === 'string' && isGlyphSource(node.source.value)) usesGlyph = true;
      } else if (
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments[0]?.type === 'Literal' &&
        typeof node.arguments[0].value === 'string' &&
        isGlyphSource(node.arguments[0].value)
      ) {
        usesGlyph = true;
      } else if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
        if (node.property.name === 'commitState') readsCommitState = true;
      }
    },
  });

  walk(parsed.program, {
    enter(node, parent) {
      switch (node.type) {
        case 'ImportDeclaration': {
          const moduleName = node.source.value;
          if (isGlyphSource(moduleName)) {
            if (/\.wasm(\?|$)/.test(moduleName)) report('custom-wasm', ...at(node.source));
            for (const specifier of node.specifiers) {
              if (specifier.type !== 'ImportSpecifier') continue;
              const name =
                specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
              const rule = CHANGED_EXPORTS[name];
              if (rule !== undefined) report(rule, ...at(specifier));
            }
          } else if (usesGlyph && moduleName === '@react-three/fiber/webgpu') {
            report('fiber-v10', ...at(node.source));
          } else if (usesGlyph && moduleName === '@react-three/fiber') {
            for (const specifier of node.specifiers) {
              if (specifier.type === 'ImportSpecifier' && specifier.local.name === 'useRenderPipeline') {
                report('fiber-v10', ...at(specifier));
              }
            }
          }
          break;
        }
        case 'MemberExpression': {
          if (node.computed || node.property.type !== 'Identifier') break;
          const name = node.property.name;
          const renamed = RENAMED_MEMBERS[name];
          if (renamed !== undefined) {
            // Without types, a file that never names the package may own an unrelated method of the same name.
            if (usesGlyph) report(renamed.rule, ...at(node.property), { replacement: renamed.to });
            else report(renamed.rule, ...at(node.property));
            break;
          }
          const removed = REMOVED_MEMBERS[name];
          if (removed === undefined || !usesGlyph) break;
          // `onError` is everywhere in application code; only an assignment to it is the removed Glyph callback.
          if (name === 'onError' && !(parent?.type === 'AssignmentExpression' && parent.left === node)) break;
          report(removed, ...at(node.property));
          break;
        }
        case 'Property': {
          // An object that implements or mocks the 0.1 controller still declares the old member.
          if (node.computed || node.key.type !== 'Identifier' || !usesGlyph) break;
          const renamed = RENAMED_MEMBERS[node.key.name];
          if (renamed !== undefined && !node.shorthand) report(renamed.rule, ...at(node.key));
          break;
        }
        case 'CallExpression': {
          // `glyph.init({ wasm })`: the application supplies the shaper module itself.
          const [first] = node.arguments;
          if (
            usesGlyph &&
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed &&
            node.callee.property.type === 'Identifier' &&
            node.callee.property.name === 'init' &&
            first?.type === 'ObjectExpression'
          ) {
            for (const property of first.properties) {
              if (property.type === 'Property' && property.key.type === 'Identifier' && property.key.name === 'wasm') {
                report('custom-wasm', ...at(property));
              }
            }
          }
          break;
        }
        case 'MethodDefinition':
        case 'TSMethodSignature': {
          if (node.computed || node.key.type !== 'Identifier' || !usesGlyph) break;
          const renamed = RENAMED_MEMBERS[node.key.name];
          if (renamed !== undefined) report(renamed.rule, ...at(node.key));
          break;
        }
        case 'JSXOpeningElement': {
          if (node.name.type !== 'JSXIdentifier') break;
          const component = glyphImports.get(node.name.name);
          if (component === undefined || (component.imported !== 'Text' && component.imported !== 'TextGroup')) break;
          for (const attribute of node.attributes) {
            if (attribute.type !== 'JSXAttribute' || attribute.name.type !== 'JSXIdentifier') continue;
            const [start, end] = at(attribute);
            if (attribute.name.name === 'order' && component.imported === 'Text') {
              report('order', start, end, { range: removalRange(text, start, end), replacement: '' });
            } else if (attribute.name.name === 'onError') {
              report('render-errors', start, end);
            }
          }
          break;
        }
        case 'BinaryExpression': {
          if (!usesGlyph) break;
          if (
            node.operator === 'instanceof' &&
            node.right.type === 'Identifier' &&
            (node.right.name === 'TypeError' || node.right.name === 'RangeError')
          ) {
            report('input-errors', ...at(node));
          } else if (isEquality(node.operator)) {
            const sides = [node.left, node.right];
            if (readsCommitState && sides.some((side) => isLiteral(side, 'failed'))) {
              report('render-errors', ...at(node));
            } else if (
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
        case 'Literal': {
          if (usesGlyph && node.value === 'frame-rejected') report('render-errors', ...at(node));
          break;
        }
        default:
          break;
      }
    },
  });
}

/** A Vue single-file component: every script block as a script, and the removed bindings on Glyph's components. */
function scanVue(fileName: string, text: string, report: Report): void {
  let usesGlyph = false;
  for (const block of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const [, attributes = '', source = ''] = block;
    if (source.includes(PACKAGE)) usesGlyph = true;
    const language = /\blang=["']?(tsx|ts|jsx)/.exec(attributes)?.[1] ?? 'js';
    scanScript(`${fileName}.${language}`, source, block.index + block[0].indexOf(source), text, report);
  }
  if (!usesGlyph) return;
  for (const tag of text.matchAll(/<(?:Text|TextGroup|GlyphText)\b[^>]*>/g)) {
    for (const binding of tag[0].matchAll(/\s(@error|v-on:error|:order|order)(?==)/g)) {
      const start = tag.index + binding.index + 1;
      report(binding[1]!.endsWith('order') ? 'order' : 'render-errors', start, start + binding[1]!.length);
    }
  }
}

/** `glyph bake` scripts: the removed `--yes` flag, and a reminder that every font is rebaked. */
function scanManifest(text: string, report: Report): void {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    report('unparsed', 0, firstLine(text).length);
    return;
  }
  if (typeof manifest !== 'object' || manifest === null || !('scripts' in manifest)) return;
  const { scripts } = manifest;
  if (typeof scripts !== 'object' || scripts === null) return;
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== 'string' || !/\bglyph\s+bake\b/.test(command)) continue;
    // Scripts are located by their key: the same command text can appear under two names.
    const key = text.indexOf(JSON.stringify(name));
    const start = text.indexOf(JSON.stringify(command).slice(1, -1), key);
    if (key < 0 || start < 0) continue;
    report('rebake-fonts', start, start + JSON.stringify(command).length - 2);
    for (const flag of command.matchAll(/\s--yes\b/g)) {
      const flagStart = start + JSON.stringify(command.slice(0, flag.index)).length - 2;
      report('bake-yes', flagStart + 1, flagStart + flag[0].length, {
        range: [flagStart, flagStart + flag[0].length],
        replacement: '',
      });
    }
  }
}

function* projectFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.') && !SKIPPED_DIRECTORIES.has(entry.name)) yield* projectFiles(path);
    } else if (entry.isFile()) {
      if (entry.name === 'package.json') yield path;
      else if (SOURCE_EXTENSIONS.has(extname(entry.name)) && !/\.d\.[cm]?ts$/.test(entry.name)) yield path;
    }
  }
}

function applyEdits(text: string, edits: readonly Edit[]): string {
  let result = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  }
  return result;
}

function isGlyphSource(source: string): boolean {
  return source === PACKAGE || source.startsWith(`${PACKAGE}/`);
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
