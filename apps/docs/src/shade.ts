import { defineTextMaterial } from '@pmndrs/glyph/three';
import { defineShapeMaterial } from '@pmndrs/glyph/three/shape';
import * as TSL from 'three/tsl';
import { Color, type NodeMaterial } from 'three/webgpu';

import { open, SnippetError, type Scope } from './snippet.js';

/**
 * Lets a snippet write a material. What it writes is only ever a tree of the steps listed here: nothing of Three.js is
 * handed out, and the tree is built for real once, with its numbers and colours as uniforms, so dragging one of them
 * compiles nothing.
 */
const MATHS = `add sub mul div mod pow min max clamp dot distance lessThan greaterThan sin cos abs fract floor sqrt exp
length normalize negate oneMinus saturate dFdx dFdy`.split(/\s/u);
const MAKERS = ['float', 'vec2', 'vec3', 'color', 'mix', 'step', 'smoothstep', 'select', 'mx_noise_float'] as const;
const PARTS = ['x', 'y', 'z', 'xy', 'xz', 'yz', 'xyz', 'r', 'g', 'b'] as const;
/** How many steps one material may have, and how deep they may go. */
const MOST = 400;
const DEEPEST = 60;

const refuse = (why: string): never => {
  throw new SnippetError(why, 0);
};
class Term {
  readonly deep: number;
  readonly given: readonly (Term | number | string)[];
  constructor(
    readonly act: string,
    ...given: unknown[]
  ) {
    for (const one of given)
      if (!(one instanceof Term) && typeof one !== 'number' && typeof one !== 'string')
        refuse(`${act}() takes numbers, colours and nodes`);
    this.given = Object.freeze(given as (Term | number | string)[]);
    this.deep = 1 + this.given.reduce<number>((most, one) => Math.max(most, one instanceof Term ? one.deep : 0), 0);
    if (this.deep > DEEPEST || given.length > 8) refuse('this material is too long');
    Object.freeze(this);
  }
}
for (const name of MATHS)
  Object.defineProperty(Term.prototype, name, {
    value(this: Term, ...rest: unknown[]) {
      return new Term(name, this, ...rest);
    },
  });
for (const part of PARTS)
  Object.defineProperty(Term.prototype, part, {
    get(this: Term) {
      return new Term(`.${part}`, this);
    },
  });

const NODES = ['positionNode', 'colorNode', 'opacityNode'] as const;
const FLAGS = ['depthTest', 'depthWrite', 'transparent', 'alphaTest'] as const;
/** A material as a snippet left it: which of its nodes it wrote, and which of its switches it set. */
interface Plan {
  readonly nodes: readonly (readonly [string, number])[];
  readonly flags: readonly (readonly [string, unknown])[];
}
/** Steps in the order they are taken, each naming the ones before it by number. */
interface Recipe {
  readonly steps: { readonly act: string; readonly given: readonly number[] }[];
  readonly values: (number | string)[];
  readonly at: Map<Term, number>;
}
function note(recipe: Recipe, term: Term | number | string): number {
  if (!(term instanceof Term)) {
    recipe.steps.push({ act: typeof term === 'number' ? '#' : '$', given: [recipe.values.length] });
    recipe.values.push(term);
    return recipe.steps.length - 1;
  }
  const known = recipe.at.get(term);
  if (known !== undefined) return known;
  const given = term.given.map((one) => note(recipe, one));
  if (recipe.steps.length > MOST) refuse('this material is too long');
  recipe.steps.push({ act: term.act, given });
  recipe.at.set(term, recipe.steps.length - 1);
  return recipe.steps.length - 1;
}

const CASES = ['glyph pmndrs.slug', 'glyph pmndrs.msdf', 'glyph pmndrs.bitmap', 'decoration', 'shape'] as const;
const SHADED = ['color', 'opacity', 'coverage', 'fillCoverage', 'fillDistance', 'trueDistance', 'pixelRange'] as const;
const DRAWN = ['position', 'pathCoordinate', 'strokeDistance', 'color', 'opacity', 'alpha', 'coverage'] as const;
const PLACED = ['position', 'paragraphPosition', 'glyphIndex', 'glyphOrigin'] as const;
const leaves = (names: readonly string[], under = ''): Record<string, Term> =>
  Object.fromEntries(names.map((name) => [name, new Term(`@${under}${name}`)]));

type Uniform = { value: unknown };
interface Kept {
  readonly material: object;
  readonly uniforms: readonly Uniform[];
}

/** The names a snippet writes a material with. Each stage keeps what it built, so running the code again reuses it. */
export class Shades {
  readonly #kept = new Map<string, Kept>();
  #run = 0;
  readonly names: Scope = {
    ...Object.fromEntries(
      [...MATHS, ...MAKERS].map((name) => [name, (...given: unknown[]) => new Term(name, ...given)]),
    ),
    positionLocal: new Term('=positionLocal'),
    defineTextMaterial: (create: unknown, options?: unknown) => this.#define(create, options, false),
    defineShapeMaterial: (create: unknown, options?: unknown) => this.#define(create, options, true),
  };
  static readonly time = new Term('=time');

  /** Starts a run of the code: the same material asked for twice in one run is two. */
  start(): void {
    this.#run = 0;
  }

  #define(create: unknown, options: unknown, shape: boolean): object {
    if (typeof create !== 'function') refuse('a material needs a function that makes it');
    const recipe: Recipe = { steps: [], values: [], at: new Map() };
    const plans: Record<string, Plan | string> = {};
    for (const one of CASES) {
      if (shape !== (one === 'shape')) continue;
      const [kind, format] = one.split(' ');
      const material: Record<string, unknown> = {};
      for (const name of [...NODES, ...FLAGS]) material[name] = undefined;
      open.add(material);
      const context = {
        kind,
        format,
        ...(shape ? {} : leaves(PLACED)),
        shader: leaves(shape ? DRAWN : SHADED, 'shader.'),
        createDefaultMaterial: () => material,
      };
      if ((create as (given: unknown) => unknown)(context) !== material)
        refuse('return the material createDefaultMaterial() gave you');
      plans[one] = {
        nodes: NODES.filter((name) => material[name] !== undefined).map((name) => {
          const node = material[name];
          return [name, note(recipe, node instanceof Term ? node : refuse(`${name} takes a node`))];
        }),
        flags: FLAGS.filter((name) => material[name] !== undefined).map((name) => [name, Number(material[name])]),
      };
    }
    const { frustumCulled = true, boundsPadding = 0 } = (options ?? {}) as Record<string, unknown>;
    const how = { frustumCulled: frustumCulled === true, boundsPadding: Math.max(0, Number(boundsPadding) || 0) };
    const { steps, values } = recipe;
    const key = `${(this.#run += 1)} ${JSON.stringify([shape, steps, plans, how])}`;
    let kept = this.#kept.get(key);
    if (kept === undefined) {
      const uniforms = values.map((value) =>
        typeof value === 'number' ? TSL.uniform(value) : TSL.uniform(new Color(value)),
      );
      const make = (context: Record<string, unknown> & { createDefaultMaterial(): NodeMaterial }): NodeMaterial => {
        const which = shape
          ? 'shape'
          : context['kind'] === 'glyph'
            ? `glyph ${String(context['format'])}`
            : 'decoration';
        const plan = plans[which] as Plan;
        const made = context.createDefaultMaterial();
        const built = plan.nodes.length === 0 ? [] : build(steps, uniforms, context);
        for (const [name, at] of plan.nodes)
          if (built[at] !== undefined) (made as unknown as Record<string, unknown>)[name] = built[at];
        for (const [name, value] of plan.flags)
          (made as unknown as Record<string, unknown>)[name] = name === 'alphaTest' ? value : value === 1;
        return made;
      };
      const material = shape ? defineShapeMaterial(make as never, how) : defineTextMaterial(make as never, how);
      this.#kept.set(key, (kept = { material, uniforms }));
    }
    values.forEach((value, index) => {
      const { [index]: uniform } = kept.uniforms;
      if (typeof value === 'number') uniform!.value = value;
      else (uniform!.value as Color).set(value);
    });
    return kept.material;
  }
}

/** Takes the steps for real. One that reads what this kind of text does not have comes to nothing, as does what needs it. */
function build(steps: Recipe['steps'], uniforms: readonly unknown[], context: Record<string, unknown>): unknown[] {
  const done: unknown[] = [];
  const all = TSL as unknown as Record<string, unknown>;
  for (const { act, given } of steps) {
    if (act === '#' || act === '$') done.push(uniforms[given[0]!]);
    else if (act.startsWith('=')) done.push(all[act.slice(1)]);
    else if (act.startsWith('@')) {
      const [first, second] = act.slice(1).split('.');
      let found = context[first!];
      if (second !== undefined) found = (found as Record<string, unknown> | undefined)?.[second];
      // A shape's own place is under `shader`, and a glyph's number is whole.
      done.push(first === 'glyphIndex' && found !== undefined ? TSL.float(found as never) : found);
    } else {
      const parts = given.map((one) => done[one]);
      if (parts.includes(undefined)) done.push(undefined);
      else if (act === 'color' && parts.length === 1) done.push(parts[0]);
      else if (act.startsWith('.')) done.push((parts[0] as Record<string, unknown>)[act.slice(1)]);
      else done.push((all[act] as (...all: unknown[]) => unknown)(...parts));
    }
  }
  return done;
}
