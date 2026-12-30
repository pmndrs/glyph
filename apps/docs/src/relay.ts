import { answer, onUsed, type Ask } from './agent/door.js';
import { DRAWN, ways } from './agent/hand.js';
import { put, where, type Where } from './agent/ops.js';
import { keep, phoneLink, RELAY, session } from './agent/session.js';
import { again as navigation } from './router.js';
import './relay.css';

/**
 * The page's end of the bridge to an agent. Each open page has a session of its own from the moment it loads, and
 * holds a socket to a relay under that session's name. Whatever an agent asks arrives over the socket as the request
 * it made, and `agent/door.ts` answers it. Until an agent has called, a QR code and a row of links offer the way in;
 * after that they are gone, and nothing takes their place.
 */

// ---------------------------------------------------------------------------------------------------------------
// The socket.

interface Restore {
  readonly t: 'restore';
  readonly revision: number;
  readonly state?: string;
}
interface Snapshot {
  readonly used: boolean;
  readonly at: Where;
}
let socket: WebSocket | undefined;
let again: ReturnType<typeof setTimeout> | undefined;
let beat: ReturnType<typeof setInterval> | undefined;
let heard = 0;
let wait = 500;
let publish: (() => void) | undefined;
navigation.addEventListener('change', () => publish?.());

function connect(): void {
  clearTimeout(again);
  if (socket !== undefined) return;
  const made = new WebSocket(`${RELAY.replace(/^http/u, 'ws')}/ws?s=${session.id}&v=2`);
  socket = made;
  let ready = false;
  let answering = false;
  let last: string | undefined;
  let restoration = Promise.resolve();
  const tell = (message: unknown): void => {
    if (made.readyState === WebSocket.OPEN) made.send(JSON.stringify(message));
  };
  const state = (): string => {
    session.at = where();
    keep();
    return JSON.stringify({ used: session.used, at: session.at } satisfies Snapshot);
  };
  publish = () => {
    if (!ready || answering || !session.used || !document.documentElement.hasAttribute('data-ready')) return;
    const next = state();
    if (last === next) return;
    last = next;
    tell({ t: 'state', state: next });
  };
  made.addEventListener('open', () => {
    wait = 500;
    heard = performance.now();
    // A quiet line through a tunnel is dropped, and a dead one says nothing: so ask, and listen for the answer.
    beat = setInterval(() => {
      if (performance.now() - heard > 70_000) return made.close();
      made.send('ping');
    }, 25_000);
  });
  made.addEventListener('message', (event) => {
    heard = performance.now();
    if (event.data === 'pong' || typeof event.data !== 'string') return;
    const message = JSON.parse(event.data) as ({ t: 'req'; id: string } & Ask) | Restore;
    if (message.t === 'restore') {
      ready = false;
      restoration = restoration
        .then(async () => {
          if (made !== socket) return;
          const stored = message.state === undefined ? undefined : (JSON.parse(message.state) as Snapshot);
          const at = stored?.at ?? (session.used ? session.at : undefined);
          if (stored !== undefined) {
            session.used = stored.used;
            draw();
          }
          if (at !== undefined) {
            if (!(await put(at))) return made.close(1011, 'Could not restore this scene');
            if (made !== socket) return;
            session.at = where();
            keep();
          }
          last = message.state ?? (at === undefined ? undefined : state());
          ready = true;
          tell({ t: 'ready', revision: message.revision });
          if (message.state === undefined && last !== undefined) tell({ t: 'state', state: last });
          draw();
        })
        .catch(() => made.close(1011, 'Could not restore this scene'));
      return;
    }
    if (message.t !== 'req') return;
    const { id } = message;
    answering = true;
    void answer(message)
      .catch(() => ({ status: 500, type: 'text/plain; charset=utf-8', body: 'The page could not answer.\n' }))
      .then((out) => {
        answering = false;
        if (session.used) last = state();
        tell({ t: 'res', id, ...out, state: last });
      });
  });
  made.addEventListener('close', () => {
    clearInterval(beat);
    if (socket === made) {
      socket = undefined;
      publish = undefined;
    }
    again = setTimeout(connect, wait * (0.75 + Math.random() * 0.5));
    wait = Math.min(wait * 2, 8000);
  });
}
addEventListener('online', () => {
  wait = 500;
  connect();
});
document.addEventListener('visibilitychange', () => !document.hidden && connect());

// The page its person touched last is the one that answers for the session.
let stamped = -Infinity;
const active = (event: Event): void => {
  if (!event.isTrusted || performance.now() - stamped < 2000 || socket?.readyState !== WebSocket.OPEN) return;
  stamped = performance.now();
  socket.send(JSON.stringify({ t: 'active' }));
};
addEventListener('pointerdown', active, true);
addEventListener('keydown', active, true);

// ---------------------------------------------------------------------------------------------------------------
// The way in, as the visitor sees it.

const SVG = 'http://www.w3.org/2000/svg';
const box = document.createElement('aside');
box.id = 'relay';
box.setAttribute('aria-label', 'Hand this page to your agent');
let resting: ReturnType<typeof setTimeout> | undefined;

function drawn(d: string, box16 = '0 0 16 16'): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', box16);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function draw(): void {
  clearTimeout(resting);
  // Once an agent has called there is nothing to offer: it is taken away, from the keyboard and from readers too.
  if (session.used) return box.remove();
  const pair = Object.assign(document.createElement('a'), {
    className: 'phone-link',
    href: phoneLink,
    target: '_blank',
    rel: 'noopener',
    textContent: 'Connect from your phone',
  });

  const said = Object.assign(document.createElement('p'), { className: 'said' });
  said.setAttribute('aria-live', 'polite');
  const row = Object.assign(document.createElement('div'), { className: 'ways' });
  for (const way of ways(RELAY, session.id).filter(({ second }) => second !== true)) {
    const one =
      way.href === undefined
        ? Object.assign(document.createElement('button'), { type: 'button' })
        : Object.assign(document.createElement('a'), { href: way.href, target: '_blank', rel: 'noopener noreferrer' });
    one.title = way.hint;
    one.setAttribute('aria-label', way.hint);
    one.append(drawn(DRAWN[way.id]!));
    if (way.copy !== undefined)
      one.addEventListener('click', () => {
        void navigator.clipboard.writeText(way.copy!).then(
          () =>
            (said.textContent =
              way.id === 'copy' ? 'Prompt copied. Paste it to your agent.' : 'Command copied. Paste it in a terminal.'),
          () => (said.textContent = 'Could not copy from here.'),
        );
        setTimeout(() => (said.textContent = ''), 4000);
      });
    row.append(one);
  }
  box.classList.remove('rest');
  box.replaceChildren(said, pair, row);
  if (!box.isConnected) document.body.append(box);
  resting = setTimeout(() => box.classList.add('rest'), 30_000);
}

onUsed(draw);
draw();
connect();
