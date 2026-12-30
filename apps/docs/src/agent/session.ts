import { HOME } from '../home.js';
import type { Where } from './ops.js';

/**
 * The session this page is on, kept with the tab: its name, and where an agent left the page. The relay holds none
 * of this. A reload finds it here again; a duplicated tab copies it, and so shares the session.
 */
export interface Session {
  /** 128 random bits. Whoever has it can drive this page, so it goes nowhere but the link the person hands on. */
  id: string;
  /** Whether an agent has made a real call, after which the page no longer offers the way in. */
  used: boolean;
  /** Counts answers, so no two carry the same addresses. */
  step: number;
  /** Where the agent last left the page. */
  at?: Where;
}

/** Where the relay is reached, with this site's name in it. It may be on another domain. */
export const RELAY: string = (import.meta.env['VITE_RELAY'] as string | undefined) ?? `${location.origin}/glyph`;
const KEPT = 'glyph.agent';
export const SHAPE = /^[\w-]{22}$/u;
const newId = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');

function begin(): Session {
  let stored: Session | undefined;
  try {
    const found = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Session | null;
    if (found !== null && typeof found.id === 'string' && SHAPE.test(found.id)) stored = found;
  } catch {
    // A page that may keep nothing starts anew each time.
  }
  // A link an agent handed over names the session to join. It is taken out of the address at once.
  const asked = /(?:^#|&)s=([^&]*)/u.exec(location.hash)?.[1];
  if (asked !== undefined) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  if (asked !== undefined && SHAPE.test(asked) && asked !== stored?.id) return { id: asked, used: false, step: 0 };
  return stored ?? { id: newId(), used: false, step: 0 };
}

export const session: Session = begin();
export const phoneLink = `${location.origin}${HOME}/agent/open.html#s=${session.id}`;
export function keep(): void {
  try {
    sessionStorage.setItem(KEPT, JSON.stringify(session));
  } catch {
    // As above.
  }
}
keep();
