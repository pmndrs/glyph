import { ISLANDS, STOPS } from './islands/index.js';
import { addressOf } from './router.js';
import {
  boardOf,
  Edited,
  fileOf,
  fill,
  focused,
  frameworksOf,
  liveOf,
  places,
  runs,
  sourceOf,
  view,
  type Framework,
} from './world.js';

/** What an agent is told: a little about everything, or all of one place. */
export function describe(id: string | null = null, framework: Framework = view.framework): unknown {
  if (id === null)
    return {
      focus: focused(),
      islands: ISLANDS.map(({ slug, title, about, exhibits }) => ({
        id: slug,
        title,
        about,
        exhibits: exhibits.length,
      })),
    };
  const island = ISLANDS.find(({ slug }) => slug === id);
  if (island !== undefined)
    return {
      id,
      title: island.title,
      about: island.about,
      exhibits: island.exhibits.map(({ slug, title, summary }) => ({ id: `${id}/${slug}`, title, summary })),
    };
  const stop = STOPS.get(id);
  if (stop === undefined) return { problem: `there is no place "${id}"` };
  const { title, summary, use, note, params, covers } = stop.exhibit;
  const { values, rev, code } = places.get(id)!.get(Edited)!;
  return {
    id,
    title,
    summary,
    use,
    note,
    address: addressOf(id),
    /** The real thing running on its own, where the board only stands for it. */
    live: liveOf(id),
    rev,
    edited: code !== undefined,
    writable: runs(id),
    framework: view.framework,
    frameworks: frameworksOf(id),
    params: params.map((param) => ({ ...param, value: values[param.name], default: param.value })),
    code: sourceOf(id, 'code', framework),
    /** The lines the visitor sees, and a file that runs. */
    excerpt: fill(boardOf(id, framework, false).code, params, values),
    file: fileOf(id, framework),
    documents: covers.split(' ').filter((one) => one !== ''),
  };
}
