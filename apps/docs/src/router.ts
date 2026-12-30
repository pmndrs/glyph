import { navigate } from 'wouter/use-browser-location';

import { HOME } from './home.js';
import { STOPS } from './islands/index.js';
import { actions, Edited, focused, places, shown, Stop, view, type Framework } from './world.js';

/** The place an address names, past where the site sits: `/type/text` is an exhibit, `/type` an island, `/` the whole page. */
export const idOf = (path: string): string | null => {
  const id = (path.startsWith(`${HOME}/`) ? path.slice(HOME.length) : path).replaceAll(/^\/+|\/+$/gu, '');
  return places.has(id) ? id : null;
};

const pack = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
const unpack = (text: string): string | undefined => {
  try {
    return new TextDecoder().decode(
      Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (letter) => letter.charCodeAt(0)),
    );
  } catch {
    return undefined;
  }
};

/** The address that opens a place just as it is now, changes and all. */
export function addressOf(id: string | null): string {
  if (id === null) return `${HOME}/`;
  const entity = places.get(id)!;
  const search = new URLSearchParams();
  if (view.framework !== 'three') search.set('in', view.framework);
  if (!entity.has(Stop)) return `${HOME}/${id}${search.size > 0 ? `?${search}` : ''}`;
  const { params } = entity.get(Stop)!.data;
  const { values, code } = entity.get(Edited)!;
  for (const param of params)
    if (values[param.name] !== param.value) search.set(param.name, shown(param, values[param.name]!));
  return `${HOME}/${id}${search.size > 0 ? `?${search}` : ''}${code === undefined ? '' : `#code=${pack(code)}`}`;
}

/** Puts the page in the state an address describes. */
export function apply(path: string, search: string, hash: string): string | null {
  const id = idOf(path);
  actions.focus(id);
  const asked = new URLSearchParams(search);
  const stop = id === null ? undefined : STOPS.get(id);
  const framework = asked.get('in') ?? 'three';
  if (stop === undefined) {
    actions.use(framework);
    again.dispatchEvent(new Event('change'));
    return id;
  }
  const values = Object.fromEntries(
    stop.exhibit.params.map(({ name, value }) => [
      name,
      asked.has(name) ? (typeof value === 'number' ? Number(asked.get(name)) : asked.get(name)) : value,
    ]),
  );
  // An address may be old or typed by hand: what no longer fits is left as it was.
  for (const [name, value] of Object.entries(values)) actions.set(stop.id, { [name]: value });
  const code = /[#&]code=([\w-]+)/u.exec(hash)?.[1];
  actions.write(stop.id, code === undefined ? undefined : unpack(code));
  // After the code, since writing it turns the board to Three.js.
  actions.use(framework);
  again.dispatchEvent(new Event('change'));
  return id;
}

let later: ReturnType<typeof setTimeout> | undefined;
/** Where a reader seems about to go, such as the link under the pointer: what stands there is made ready. */
export const hint: { id: string | null } = { id: null };
/** Tells the view to travel to the place it was last sent to, after a reader has wandered off. */
export const again = new EventTarget();
export function go(id: string | null): void {
  // What was changed here is written down before leaving, or it would call the reader back.
  if (later !== undefined) {
    clearTimeout(later);
    later = undefined;
    navigate(addressOf(focused()), { replace: true });
  }
  if (id === focused()) again.dispatchEvent(new Event('go'));
  const next = addressOf(id);
  if (next !== location.pathname + location.search + location.hash) navigate(next);
}
/** Shows the code for another library, without a step back for it. */
export function turn(framework: Framework): void {
  actions.use(framework);
  navigate(addressOf(focused()), { replace: true });
  again.dispatchEvent(new Event('change'));
}
/** Keeps the address in step with what is changed, without a step back for every nudge. */
export function record(id: string | null): void {
  clearTimeout(later);
  later = setTimeout(() => {
    later = undefined;
    navigate(addressOf(id), { replace: true });
    again.dispatchEvent(new Event('change'));
  }, 250);
}
