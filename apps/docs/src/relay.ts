import { answer, onUsed, type Ask } from './agent/door.js';
import { DRAWN, ways } from './agent/hand.js';
import { put, type Where } from './agent/ops.js';
import { keep, RELAY, session } from './agent/session.js';
import { HOME } from './home.js';
import { qr } from './qr.js';
import './relay.css';

/**
 * The page's end of the bridge to an agent. Each open page has a session of its own from the moment it loads, and
 * holds a socket to a relay under that session's name. Whatever an agent asks arrives over the socket as the request
 * it made, and `agent/door.ts` answers it. Until an agent has called, a QR code and a row of links offer the way in;
 * after that they are gone, and nothing takes their place.
 */

// ---------------------------------------------------------------------------------------------------------------
// The socket.

interface Peer {
  readonly t: 'peer';
  readonly kind: 'hello' | 'state';
  readonly step?: number;
  readonly used?: boolean;
  readonly at?: Where;
}
let socket: WebSocket | undefined;
let again: ReturnType<typeof setTimeout> | undefined;
let beat: ReturnType<typeof setInterval> | undefined;
let heard = 0;
let wait = 500;

function connect(): void {
  clearTimeout(again);
  if (socket !== undefined) return;
  const made = new WebSocket(`${RELAY.replace(/^http/u, 'ws')}/ws?s=${session.id}`);
  socket = made;
  const tell = (message: unknown): void => {
    if (made.readyState === WebSocket.OPEN) made.send(JSON.stringify(message));
  };
  made.addEventListener('open', () => {
    wait = 500;
    heard = performance.now();
    // Pages already on this session are asked where the agent left them.
    tell({ t: 'peer', kind: 'hello' } satisfies Peer);
    // A quiet line through a tunnel is dropped, and a dead one says nothing: so ask, and listen for the answer.
    beat = setInterval(() => {
      if (performance.now() - heard > 70_000) return made.close();
      made.send('ping');
    }, 25_000);
  });
  made.addEventListener('message', (event) => {
    heard = performance.now();
    if (event.data === 'pong' || typeof event.data !== 'string') return;
    const message = JSON.parse(event.data) as ({ t: 'req'; id: string } & Ask) | Peer;
    if (message.t === 'req') {
      const { id, answer: mine } = message;
      void answer(message)
        .catch(() => ({ status: 500, type: 'text/plain; charset=utf-8', body: 'The page could not answer.\n' }))
        .then((out) => mine && tell({ t: 'res', id, ...out }));
    } else if (message.kind === 'hello') {
      if (session.used)
        tell({
          t: 'peer',
          kind: 'state',
          step: session.step,
          used: true,
          ...(session.at === undefined ? {} : { at: session.at }),
        } satisfies Peer);
    } else if (
      message.kind === 'state' &&
      typeof message.step === 'number' &&
      (message.step > session.step || !session.used)
    ) {
      // Another page on this session is further along: this one is put the same way.
      session.step = message.step;
      session.used = true;
      if (message.at !== undefined) void put((session.at = message.at));
      keep();
      draw();
    }
  });
  made.addEventListener('close', () => {
    clearInterval(beat);
    if (socket === made) socket = undefined;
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
  // Once an agent has called there is nothing to offer: it is taken away, from the keyboard and from readers too.
  if (session.used) return box.remove();
  const origin = `${location.origin}${HOME}`;
  const open = `${origin}/agent/open.html#s=${session.id}`;
  const { size, rows } = qr(open);
  const code = document.createElementNS(SVG, 'svg');
  code.setAttribute('viewBox', `-3 -3 ${size + 6} ${size + 6}`);
  code.setAttribute('role', 'img');
  code.setAttribute('aria-label', 'QR code: hand this page to the agent on your phone');
  const modules = document.createElementNS(SVG, 'path');
  modules.setAttribute('d', rows.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join(''));
  // Light on dark, like the sheet. Readers of QR codes take either way round.
  modules.setAttribute('fill', '#fef8f4');
  code.append(modules);
  const scan = Object.assign(document.createElement('a'), {
    className: 'qr',
    href: open,
    target: '_blank',
    rel: 'noopener',
  });
  scan.title = 'Scan it, or open it, to hand this page to your agent';
  scan.append(code);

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
    one.append(drawn(DRAWN[way.id]!), way.label);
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
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Connect an agent';
  const panel = Object.assign(document.createElement('div'), { className: 'relay-panel' });
  panel.append(row, scan, said);
  details.append(summary, panel);
  details.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !details.open) return;
    event.stopPropagation();
    details.open = false;
    summary.focus();
  });
  box.replaceChildren(details);
  if (!box.isConnected) document.body.append(box);
}

onUsed(draw);
draw();
connect();
// A page that reloads is put back where the agent left it.
if (session.at !== undefined) void put(session.at);
