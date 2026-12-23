import { Pixi3DRenderer, zeroAnchor } from './internal/renderer.js';
import { Pixi3DTextSnapshot } from './detached.js';
import type {
  BorrowedGlyphLayout,
  Constraints,
  Font,
  FontFace,
  FontFaceSelection,
  FontSelection,
  FontStack,
  GlyphHandleFonts,
  GlyphKey,
  LayoutBox,
  LayoutPoint,
  TextFlow,
  GlyphLayoutInspection,
  GlyphTextController,
  ParagraphLayout,
  ParagraphLayoutSummary,
  RasterFormatMetadata,
  RasterFormatRequest,
  TextCaret,
  TextDirection,
  TextMovement,
  TextPosition,
  TextRange,
  TextStyle,
  TextInput,
  TextUnit,
} from '../index.js';
import type { GlyphRootServices } from '../config/legacy-glyph.js';
import { TextFontFaceLeases, type FontFaceResolvedText } from '../config/font-face-leases.js';
import { resolveFontFace } from '../font-face.js';
import {
  immutableFontSelectionFonts,
  type FontFaceSelectionInput,
  type FontSelectionInputRaster,
} from '../loaded-font.js';
import { GlyphFontError } from '../loader.js';
import { bitmap } from '../raster/bitmap.js';
import { msdf } from '../raster/msdf.js';
import { slug } from '../raster/slug.js';
import { Box, Container3D, type Destroy3DOptions, Mesh3D } from '@pixi/3d';
import { createGlyphPlacements } from '../glyph-placement.js';
import { assertTextEffectsSupported } from '../engine-encoding.js';
import { GlyphInputError, glyphInputError, validatingInput } from '../glyph-error.js';
import type { RenderFailures } from '../render-failures.js';
import { replaceInText } from '../text-editing.js';

import type { Pixi3DBindings, Pixi3DRootBoundary } from './internal/bindings.js';
import { requestPublication } from './internal/publication.js';
import { isPixi3DTextMaterial, type Pixi3DTextMaterial } from './material.js';

type Pixi3DFontFace = FontFaceSelection<
  typeof bitmap | typeof msdf | typeof slug | RasterFormatRequest<typeof bitmap | typeof msdf | typeof slug> | undefined
>;
type Pixi3DRasterFormat = typeof bitmap | typeof msdf | typeof slug;
/** A FontFace selection, or a font stack mixing them with Fonts; each face resolves to a Font from the handle. */
export type Pixi3DFontSelection =
  | Pixi3DFontFace
  | FontStack<Pixi3DRasterFormat, Font<Pixi3DRasterFormat> | Pixi3DFontFace>;

/**
 * Every value a text's `font` takes, as `ThreeRoot.createText` takes them: a loaded `Font` or `FontStack`, which the
 * caller keeps owning; a FontFace selection, whose lease the text acquires and releases; or a FontFace family name.
 */
export type Pixi3DFontInput = FontSelection<RasterFormatMetadata> | Pixi3DFontSelection | string;

/** The raster format a font value draws with: a `Font`'s own, a stack's members', or a FontFace selection's. */
export type Pixi3DFontRasterOf<Selection> = FontSelectionInputRaster<Selection>;

/** What {@link Pixi3DText.font} reads back: the value given, with a family name read as the FontFace it named. */
export type Pixi3DTextFont<Selection> = Selection extends string ? FontFace : Selection;

export interface Pixi3DTextOptions<Selection extends Pixi3DFontInput = Pixi3DFontInput> {
  readonly font: Selection;
  readonly text: TextInput<Pixi3DFontRasterOf<Selection>>;
  /**
   * Pixi3D shader bits and their independently mutable material data. Assigning another material, or `undefined` for
   * the default lit one, rebuilds this text's draws at the next publication without shaping it again.
   */
  readonly material?: Pixi3DTextMaterial;
  readonly style?: TextStyle;
  readonly layout?: ParagraphLayout;
  readonly constraints?: Constraints;
  readonly flow?: TextFlow | undefined;
  readonly rasterPixelRatio?: number;
  /**
   * Rounds each Bitmap glyph quad's corners, and the text's decorations, onto whole physical pixels after the camera
   * projection: sharp at rest, but animated motion moves in whole-pixel steps. MSDF and Slug glyphs ignore it. Off by
   * default; an unsnapped text compiles the materials it did before the option existed. Changing it rebuilds this
   * text's Bitmap and decoration draws at the next publication without shaping it again.
   */
  readonly pixelSnapping?: boolean;
  /**
   * Whether PixiJS 3D may skip this text's draws while they are outside the camera's view, as `Container.cullable`
   * does for a 2D node. On by default: each draw is culled by the quads it places, grown by what its format and
   * material can add. `false` submits every draw whatever the camera sees, and `View3D`'s own `cull: 'off'` does so
   * for a whole view.
   */
  readonly cullable?: boolean;
  /**
   * Whether shadows cast by other meshes darken this text, as `Mesh3D.receiveShadow` does. On by default, and it
   * shows only where PixiJS 3D draws shadows at all: on a lit material (the default one is) in a view with a
   * shadow-casting light. Text casts no shadow of its own.
   */
  readonly receiveShadow?: boolean;
}

/** Partial desired-state replacement accepted by {@link Pixi3DText.update}; an explicit `undefined` material restores the default. */
export type Pixi3DTextUpdate<Selection extends Pixi3DFontInput = Pixi3DFontInput> = Partial<
  Omit<Pixi3DTextOptions<Selection>, 'material'>
> & { readonly material?: Pixi3DTextMaterial | undefined };

/** One desired glyph in logical Text-local space (+X right, +Y down), including anchor placement. Native Container3D coordinates use +Y up. */
export interface Pixi3DGlyphMeasurement {
  readonly key: GlyphKey;
  readonly index: number;
  readonly cluster: number;
  readonly line: number;
  readonly x: number;
  readonly y: number;
  readonly advance: number;
  readonly ink: LayoutBox;
  readonly bounds: LayoutBox;
}

/**
 * One paragraph drawn as `Mesh3D` children: one per decoration layer, and one per font resource of its glyphs, which
 * reads every atlas page of the resource from one array texture. The children sit at the text's origin, where PixiJS 3D's back-to-front sort ties them, so they paint by
 * `renderOrder` 0, 1, 2… in CSS order: underlines and overlines, the glyphs in text order, then line-throughs. As with
 * Three's per-draw `renderOrder`, that order also ranks them against other blended meshes at any distance.
 */
export class Pixi3DText<Selection extends Pixi3DFontInput = Pixi3DFontInput> extends Container3D {
  /** Fonts leased from the handle for the FontFace selections this text names. */
  readonly #faces: TextFontFaceLeases;
  readonly #services: GlyphRootServices<Pixi3DBindings, void, Pixi3DRootBoundary>;
  #controller: GlyphTextController<Pixi3DFontRasterOf<Selection>, Pixi3DBindings['materialInput'], Pixi3DText>;
  #font: FontSelection<Pixi3DFontRasterOf<Selection>>;
  #content: FontFaceResolvedText<Pixi3DFontRasterOf<Selection>>;
  /** Counts changes to what this text's draws are built from besides its records: material, snapping, culling, shadows. */
  #presentationRevision = 0;
  #state: Pixi3DTextOptions<Selection>;
  #disposed = false;
  #preparedAnchor: LayoutPoint = zeroAnchor;
  #acceptedAnchor: LayoutPoint = zeroAnchor;
  /** The refusal this text last deferred to its root's next accepted `glyph.shape()`. */
  #deferredRefusal: unknown;

  constructor(
    fonts: GlyphHandleFonts,
    services: GlyphRootServices<Pixi3DBindings, void, Pixi3DRootBoundary>,
    options: Pixi3DTextOptions<Selection>,
    private readonly releaseMembership?: () => void,
    private readonly presentationChanged?: () => void,
  ) {
    super({ label: 'Glyph Pixi3D Text', hitVolume: 'box' });
    assertTextOptions(options);
    this.#faces = new TextFontFaceLeases(fonts);
    this.#services = services;
    // A family name is resolved before validation, so a name nothing defines throws its own `GlyphFontError`.
    const selected = selectedFont(options.font);
    this.#state = selected === options.font ? options : { ...options, font: selected as Selection };
    try {
      this.#font = this.#faces.font(selected as FontFaceSelectionInput<RasterFormatMetadata>) as FontSelection<
        Pixi3DFontRasterOf<Selection>
      >;
      this.#content = this.#faces.text(this.#state.text);
      // The core validates style, layout, constraints, flow and text units together; a refusal names no one input.
      assertFormatEffects(this.#state.style, this.#font, this.#content);
      this.#controller = validatingInput([], () =>
        services.createText(this.#coreState(this.#state, this.#font, this.#content)),
      );
    } catch (error) {
      this.#faces.dispose();
      throw error;
    }
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /**
   * @internal Stage placement before renderer preparation; omitted anchors do not issue a query. A refusal not yet
   * deferred is handed to the root, which throws it once from its accepted publication.
   */
  preparePublication(failures: RenderFailures): void {
    const refusal = this.#controller.refusal;
    if (refusal !== this.#deferredRefusal) {
      this.#deferredRefusal = refusal;
      if (refusal !== undefined) failures.defer(refusal);
    }
    // A text the engine refused has no layout to anchor; it draws nothing until its input changes.
    this.#preparedAnchor =
      refusal !== undefined || this.#state.constraints?.anchor === undefined ? zeroAnchor : this.measure().anchorOffset;
  }
  /** @internal The renderer translates only its owned meshes using accepted placement. */
  get acceptedAnchor(): LayoutPoint {
    return this.#acceptedAnchor;
  }
  /** @internal Root acceptance moves the owned meshes to the prepared anchor without rebuilding them. */
  acceptPublication(): void {
    this.#acceptedAnchor = this.#preparedAnchor;
  }

  get material(): Pixi3DTextMaterial | undefined {
    return this.#state.material;
  }
  set material(value: Pixi3DTextMaterial | undefined) {
    this.update({ material: value });
  }
  /** Whether this text's Bitmap glyphs and decorations are rounded onto whole physical pixels. */
  get pixelSnapping(): boolean {
    return this.#state.pixelSnapping === true;
  }
  set pixelSnapping(value: boolean) {
    this.update({ pixelSnapping: value });
  }
  /** Whether PixiJS 3D may cull this text's draws outside the camera's view. */
  get cullable(): boolean {
    return this.#state.cullable !== false;
  }
  set cullable(value: boolean) {
    this.update({ cullable: value });
  }
  /** Whether shadows cast by other meshes darken this text. */
  get receiveShadow(): boolean {
    return this.#state.receiveShadow !== false;
  }
  set receiveShadow(value: boolean) {
    this.update({ receiveShadow: value });
  }
  /** @internal A draw built at another revision is rebuilt by the next publication. */
  get presentationRevision(): number {
    return this.#presentationRevision;
  }

  get text(): TextInput<Pixi3DFontRasterOf<Selection>> {
    return this.#state.text;
  }
  set text(value: TextInput<Pixi3DFontRasterOf<Selection>>) {
    this.update({ text: value });
  }
  /** The font as given: a `Font`, a `FontStack` or a FontFace selection. A family name reads as its FontFace. */
  get font(): Pixi3DTextFont<Selection> {
    return this.#state.font as Pixi3DTextFont<Selection>;
  }
  set font(value: Selection) {
    this.update({ font: value });
  }
  get style(): NonNullable<Pixi3DTextOptions<Selection>['style']> {
    return this.#state.style ?? {};
  }
  set style(value: NonNullable<Pixi3DTextOptions<Selection>['style']>) {
    this.update({ style: value });
  }
  get layout(): ParagraphLayout {
    return this.#state.layout ?? {};
  }
  set layout(value: ParagraphLayout) {
    this.update({ layout: value });
  }
  get constraints(): Constraints {
    return this.#state.constraints ?? {};
  }
  set constraints(value: Constraints) {
    this.update({ constraints: value });
  }
  get flow(): TextFlow | undefined {
    return this.#state.flow;
  }
  set flow(value: TextFlow | undefined) {
    this.update({ flow: value });
  }
  get rasterPixelRatio(): number {
    return this.#state.rasterPixelRatio ?? 1;
  }
  set rasterPixelRatio(value: number) {
    this.update({ rasterPixelRatio: value });
  }
  /** GPU geometry bytes referenced by this text; shared buffers count once within this text. */
  get gpuBytes(): number {
    const buffers = new Set<import('pixi.js').Buffer>();
    for (const child of this.children)
      if (child instanceof Mesh3D) {
        for (const attribute of Object.values(child.geometry.attributes)) buffers.add(attribute.buffer);
        if (child.geometry.indexBuffer !== undefined) buffers.add(child.geometry.indexBuffer);
      }
    return [...buffers].reduce((total, buffer) => total + buffer.data.byteLength, 0);
  }

  /** Every value an update refuses is a `GlyphInputError`; one the validators did not place names the property written. */
  update(update: Pixi3DTextUpdate<Selection>): void {
    try {
      this.#applyUpdate(update);
    } catch (error) {
      const keys = typeof update === 'object' && update !== null ? Object.keys(update) : [];
      throw glyphInputError(keys.length === 1 ? keys : [], error);
    }
  }

  #applyUpdate(update: Pixi3DTextUpdate<Selection>): void {
    this.#assertActive();
    if (typeof update !== 'object' || update === null || Array.isArray(update)) {
      throw new TypeError('Pixi3D text update must be an object');
    }
    // An explicit `undefined` material restores the default, which the options spell as the property left out.
    const { material, ...rest } = { ...this.#state, ...update };
    const stated: Pixi3DTextOptions<Selection> = material === undefined ? rest : { ...rest, material };
    assertTextOptions(stated);
    const selected = selectedFont(stated.font);
    const next = selected === stated.font ? stated : { ...stated, font: selected as Selection };
    try {
      const nextFont =
        next.font === this.#state.font
          ? this.#font
          : (this.#faces.font(next.font as FontFaceSelectionInput<RasterFormatMetadata>) as FontSelection<
              Pixi3DFontRasterOf<Selection>
            >);
      const nextContent = next.text === this.#state.text ? this.#content : this.#faces.text(next.text);
      assertFormatEffects(next.style, nextFont, nextContent);
      this.#controller.update(this.#coreState(next, nextFont, nextContent));
      this.#font = nextFont;
      this.#content = nextContent;
    } finally {
      // A lease outlives the update only while the text still names its Font, whether the update applied or not.
      this.#faces.retain(this.#font, typeof this.#content === 'string' ? [] : this.#content.spans);
    }
    const anchorChanged = next.constraints?.anchor !== this.#state.constraints?.anchor;
    const presentationChanged =
      next.material !== this.#state.material ||
      (next.pixelSnapping === true) !== (this.#state.pixelSnapping === true) ||
      (next.cullable !== false) !== (this.#state.cullable !== false) ||
      (next.receiveShadow !== false) !== (this.#state.receiveShadow !== false);
    this.#state = next;
    if (presentationChanged) {
      this.#presentationRevision += 1;
      this.presentationChanged?.();
    }
    if (anchorChanged || presentationChanged) {
      // Neither is engine state, so the planner reports no dirt for them: the root is asked to publish again.
      this.#services.invalidate();
      requestPublication();
    }
  }

  /** Allocation-light desired metrics in unanchored paragraph space (top-left, +X right, +Y down).
   * `anchorOffset` describes host placement; it does not shift these metrics or include native transforms.
   */
  measure(): ParagraphLayoutSummary {
    this.#assertActive();
    return this.#controller.measure();
  }

  /** Desired metrics with positioned ink bounds in unanchored paragraph space (+Y down). Positions glyphs for the query without publishing native meshes. */
  measureInk(): ParagraphLayoutSummary {
    this.#assertActive();
    return this.#controller.measureInk();
  }

  /** Desired anchored ink bounds in this Container3D's native local XY space (+X right, +Y up), before its transform or ancestors. Rejected draws may still show older accepted geometry. */
  computeBoundingBox(): Box {
    const measurement = this.measureInk();
    const ink = measurement.inkBounds;
    const offset = measurement.anchorOffset;
    const box = new Box();
    if (ink !== undefined) {
      box.min.set(ink.x + offset.x, -(ink.y + offset.y + ink.height), 0);
      box.max.set(ink.x + offset.x + ink.width, -(ink.y + offset.y), 0);
    }
    return box;
  }
  /** Copies desired glyph positions/boxes in anchored logical Text-local space (+X right, +Y down), before native transforms. Raw glyphs() stays paragraph-local. */
  measureGlyphs(): readonly Pixi3DGlyphMeasurement[] {
    const placements = this.#placements();
    const offset = placements.layout.anchorOffset;
    if (offset.x === 0 && offset.y === 0) return placements.glyphs;
    return Object.freeze(
      placements.glyphs.map((glyph) =>
        Object.freeze({
          ...glyph,
          x: glyph.x + offset.x,
          y: glyph.y + offset.y,
          ink: anchoredBox(glyph.ink, offset),
          bounds: anchoredBox(glyph.bounds, offset),
        }),
      ),
    );
  }
  /** Where the caret of a position is drawn, in anchored logical Text-local space (+Y down), before native transforms. Throws `TextOffsetError` for an offset that is not on a grapheme boundary of the text. */
  caret(position: TextPosition): TextCaret {
    this.#assertActive();
    return this.#controller.editing.caret(position);
  }
  /** The caret stop nearest a point in anchored logical Text-local space; the point may be between lines or outside the text. */
  hitTest(point: LayoutPoint): TextPosition {
    this.#assertActive();
    return this.#controller.editing.hitTest(point);
  }
  /** Moves a position one unit: `forward`/`backward` logically, `left`/`right` visually across bidi runs, `up`/`down` by line toward `goalX`. */
  move(position: TextPosition, direction: TextDirection, unit: TextUnit, goalX?: number): TextMovement {
    this.#assertActive();
    return this.#controller.editing.move(position, direction, unit, goalX);
  }
  /** The grapheme, word, sentence or line that contains a position. */
  boundary(position: TextPosition, unit: TextUnit): TextRange {
    this.#assertActive();
    return this.#controller.editing.boundary(position, unit);
  }
  /** The rectangles covering `[start, end)` in anchored logical Text-local space (+Y down), before native transforms. */
  rangeRects(start: number, end: number): readonly LayoutBox[] {
    this.#assertActive();
    return this.#controller.editing.rangeRects(start, end);
  }
  /**
   * Replaces UTF-16 code units `[start, end)` of the text with `insert`. Both offsets must be grapheme
   * boundaries of the current text, or `TextOffsetError` is thrown and nothing changes. Spans follow the edit:
   * inserted text takes the style of the grapheme before it.
   */
  replace(start: number, end: number, insert: string): void {
    this.#assertActive();
    if (typeof insert !== 'string') throw new GlyphInputError(['insert'], 'replace() insert must be a string');
    const range = this.#controller.editing.beginReplace(start, end, insert);
    const current = this.#state.text;
    const next =
      typeof current === 'string'
        ? replaceInText(current, [], range, insert)
        : replaceInText(current.text, current.spans, range, insert);
    this.update({
      text: (next.spans.length === 0 ? next.text : next) as TextInput<Pixi3DFontRasterOf<Selection>>,
    });
  }
  #placements() {
    const layout = this.glyphs();
    return createGlyphPlacements(layout, plainText(this.#state.text), layout.x, layout.y, []);
  }

  /** Copies desired glyph/line columns in unanchored paragraph space (top-left, +X right, +Y down); native draw acceptance and transforms do not affect the query. */
  glyphs(): GlyphLayoutInspection {
    this.#assertActive();
    return this.#controller.inspect();
  }

  /** Borrows desired unanchored paragraph columns (+X right, +Y down) for the callback, avoiding the full glyph-array copy; the view expires on return. */
  readGlyphs<Result>(read: (glyphs: BorrowedGlyphLayout) => Result): Result {
    this.#assertActive();
    return this.#controller.readGlyphs(read);
  }

  /** Copies drawable desired glyphs into independently transformable children plus a decoration snapshot.
   * Snapshot roots copy this object's local transform and origin; child positions include the captured anchor once.
   * Attach the roots to the same parent for an exact replacement, without adding the anchor again.
   * Each child uses native +Y up and starts at its anchored pen origin, so local rotation/scale pivots there.
   * Queries/copies reflect desired state even after a rejected draw. Resources survive later source edits/disposal;
   * splitting allocates separate meshes and can increase draws. Dispose both returned snapshots independently.
   */
  split(): readonly [glyphs: Pixi3DTextSnapshot, decorations: Pixi3DTextSnapshot | undefined] {
    this.#assertActive();
    const placements = this.#placements();
    const incomplete = new Set(placements.incomplete);
    const drawable = placements.glyphs.filter((glyph) => !incomplete.has(glyph.index));
    if (drawable.length === 0) throw new Error('cannot split text with no drawable glyphs');
    const glyphs = new Pixi3DTextSnapshot();
    const decorations = new Pixi3DTextSnapshot();
    this.updateLocalTransform();
    for (const snapshot of [glyphs, decorations]) {
      snapshot.position.copyFrom(this.position);
      snapshot.scale.copyFrom(this.scale);
      snapshot.rotation.copyFrom(this.rotation);
      snapshot.quaternion.copyFrom(this.quaternion);
      snapshot.origin.copyFrom(this.origin);
    }
    const copy = (
      target: Container3D,
      request: import('../config/legacy-glyph.js').GlyphCopyRequest,
      owner: Pixi3DTextSnapshot,
      offset: LayoutPoint = placements.layout.anchorOffset,
    ) => {
      const renderer = new Pixi3DRenderer(target, offset);
      try {
        owner.retain(this.#services.copy(this.#controller, request, { boundary: { name: undefined }, renderer }));
      } catch (error) {
        renderer.dispose();
        throw error;
      }
    };
    try {
      for (const glyph of drawable) {
        const target = new Container3D();
        const anchor = placements.layout.anchorOffset;
        target.position.set(glyph.x + anchor.x, -(glyph.y + anchor.y), 0);
        glyphs.addChild(target);
        copy(
          target,
          { kind: 'glyphs', stableIds: new Uint32Array([placements.layout.glyphStableIds[glyph.index]!]) },
          glyphs,
          // Copied geometry retains paragraph coordinates; make its pen the child's local zero.
          { x: -glyph.x, y: -glyph.y },
        );
      }
      copy(decorations, { kind: 'decorations' }, decorations);
      if (decorations.children.length === 0) {
        decorations.dispose();
        return Object.freeze([glyphs, undefined]);
      }
      return Object.freeze([glyphs, decorations]);
    } catch (error) {
      decorations.dispose();
      glyphs.dispose();
      throw error;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    // Core rejects disposal during publication before changing its controller or leases.
    this.#controller.dispose();
    this.#disposed = true;
    this.releaseMembership?.();
    this.#faces.dispose();
  }

  override destroy(options?: Destroy3DOptions): void {
    this.dispose();
    super.destroy(options);
  }

  #coreState(
    state: Pixi3DTextOptions<Selection>,
    font: FontSelection<Pixi3DFontRasterOf<Selection>>,
    content: FontFaceResolvedText<Pixi3DFontRasterOf<Selection>>,
  ) {
    return {
      font,
      text: content,
      transform: this,
      ...(state.style === undefined ? {} : { style: state.style }),
      ...(state.layout === undefined ? {} : { layout: state.layout }),
      ...(state.constraints === undefined ? {} : { constraints: state.constraints }),
      ...(state.flow === undefined ? {} : { flow: state.flow }),
      ...(state.rasterPixelRatio === undefined ? {} : { rasterPixelRatio: state.rasterPixelRatio }),
    };
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('Pixi3D text is disposed');
  }
}

/** Refuses options with the `GlyphInputError` path Three reports for the same input. */
function assertTextOptions<Selection extends Pixi3DFontInput>(options: Pixi3DTextOptions<Selection>): void {
  validatingInput([], () => {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new TypeError('Pixi3D text options must be an object');
    }
  });
  validatingInput(['text'], () => {
    if (typeof options.text === 'string') return;
    if (
      typeof options.text !== 'object' ||
      options.text === null ||
      typeof options.text.text !== 'string' ||
      !Array.isArray(options.text.spans)
    ) {
      throw new TypeError('Pixi3D text content must be a string or formatted text');
    }
  });
  validatingInput(['material'], () => {
    if (options.material !== undefined && !isPixi3DTextMaterial(options.material)) {
      throw new TypeError('Pixi3D text material must be a Pixi3DTextMaterial');
    }
  });
  validatingInput(['pixelSnapping'], () => {
    if (options.pixelSnapping !== undefined && typeof options.pixelSnapping !== 'boolean') {
      throw new TypeError('Pixi3D text pixelSnapping must be a boolean');
    }
  });
  validatingInput(['receiveShadow'], () => {
    if (options.receiveShadow !== undefined && typeof options.receiveShadow !== 'boolean') {
      throw new TypeError('Pixi3D text receiveShadow must be a boolean');
    }
  });
  validatingInput(['cullable'], () => {
    if (options.cullable !== undefined && typeof options.cullable !== 'boolean') {
      throw new TypeError('Pixi3D text cullable must be a boolean');
    }
  });
}

/** A family name as the FontFace it names, as `ThreeRoot.createText` resolves one; every other value as given. */
function selectedFont(font: Pixi3DFontInput): FontSelection<RasterFormatMetadata> | Pixi3DFontSelection {
  if (typeof font !== 'string') return font;
  const face = resolveFontFace(font);
  if (face === undefined) {
    throw new GlyphFontError('FONT_FACE_NOT_FOUND', `FontFace ${JSON.stringify(font)} is not defined`);
  }
  // A face of a format the handle does not draw is refused by the handle, naming the font.
  return face as Pixi3DFontSelection;
}

/**
 * Three's rule for a text's formats, with its errors: an outline or shadow in the text's style, or a span's, needs
 * every format of the fonts that style applies to, a stack's fallbacks included, to draw it.
 */
function assertFormatEffects(
  style: Pixi3DTextOptions['style'],
  font: FontSelection<RasterFormatMetadata>,
  content: FontFaceResolvedText<RasterFormatMetadata>,
): void {
  // A disposed Font is the caller's `font`, refused as Three refuses it.
  const rootFormats = validatingInput(['font'], () => immutableFontSelectionFonts(font)).map((member) => member.raster);
  const spans = typeof content === 'string' ? [] : content.spans;
  const formatsOf = (spanFont: FontSelection<RasterFormatMetadata> | undefined) =>
    spanFont === undefined ? rootFormats : immutableFontSelectionFonts(spanFont).map((member) => member.raster);
  const inherited = [...rootFormats, ...spans.flatMap((span) => (span.font === undefined ? [] : formatsOf(span.font)))];
  if (style !== undefined) validatingInput(['style'], () => assertTextEffectsSupported(style, inherited, 'Text style'));
  for (const [index, span] of spans.entries()) {
    const spanStyle = span.style;
    if (spanStyle === undefined) continue;
    validatingInput(['text', 'spans', index, 'style'], () =>
      assertTextEffectsSupported(spanStyle, formatsOf(span.font), `Text span ${index} style`),
    );
  }
}

function plainText(input: string | { readonly text: string }): string {
  return typeof input === 'string' ? input : input.text;
}

function anchoredBox(box: LayoutBox, offset: LayoutPoint): LayoutBox {
  if (offset.x === 0 && offset.y === 0) return box;
  return Object.freeze({ ...box, x: box.x + offset.x, y: box.y + offset.y });
}
