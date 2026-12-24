import { DRAWN } from '../src/agent/hand.js';
import { FRAME, GUIDES, WORDMARK } from '../src/wordmark.js';

/** One way to hand the page on, with `__O__` where the address this page was opened from goes and `__S__` for the session. */
export interface Offered {
  readonly label: string;
  readonly href?: string | undefined;
  readonly copy?: string | undefined;
  /** A second choice, listed under the first ones. */
  readonly second?: boolean | undefined;
  /** Needs a terminal or a desktop app, so a phone is not shown it. */
  readonly computer: boolean;
}

/**
 * The page a phone opens from the QR code, at /agent/open.html#s=<session>. It only fills in a prompt: the session's
 * name is in the address after the #, which no server is sent. On a phone it offers Claude, ChatGPT and copying the
 * prompt; on a computer the rest as well.
 */
export const connectPage = (offered: readonly Offered[]): string =>
  `<!doctype html>
<html lang="en">
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="robots" content="noindex,nofollow" />
<meta name="referrer" content="no-referrer" />
<meta name="theme-color" content="#000000" />
<title>Glyph: take the tour with your agent</title>
<style>
  @font-face { font-family: Inter; font-weight: 400; font-display: swap; src: url('text.ttf'); }
  * { box-sizing: border-box; }
  html { background: #000; }
  body { display: flex; flex-direction: column; max-width: 27rem; min-height: 100dvh; margin: 0 auto; padding: 0 1.25rem max(1.5rem, env(safe-area-inset-bottom)); font: 400 1rem/1.45 Inter, ui-sans-serif, system-ui, sans-serif; color: #b4b4b4; }
  #word { position: relative; margin: max(0.5rem, env(safe-area-inset-top)) -1.25rem 0; aspect-ratio: ${FRAME[2]} / ${FRAME[3]}; }
  #word svg, #word canvas { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
  #word svg { overflow: visible; fill: none; stroke: #d5dadf; stroke-width: 1; }
  #word path { vector-effect: non-scaling-stroke; }
  #word .guides { opacity: 0.35; }
  #word canvas { opacity: 0; touch-action: pan-y; cursor: grab; }
  [data-drawn] #word canvas { opacity: 1; }
  [data-drawn] #word svg { visibility: hidden; }
  h1 { margin: 0 0 0.5rem; font-size: 1.75rem; font-weight: 700; line-height: 1.12; letter-spacing: -0.025em; color: #fff; text-wrap: balance; }
  p { margin: 0 0 1.5rem; text-wrap: pretty; }
  a, button { display: flex; gap: 0.9rem; align-items: center; width: 100%; min-height: 3.5rem; padding: 0 1rem; margin: 0; font: inherit; font-size: 1.0625rem; font-weight: 600; color: #fff; text-align: left; text-decoration: none; cursor: pointer; background: none; border: 0; border-bottom: 1px solid #3a3a3a; border-radius: 0; -webkit-tap-highlight-color: transparent; }
  a:active, button:active { background: #1c1c1c; }
  #first > :first-child { color: #000; background: #fff; border: 0; }
  #first > :first-child:active { background: #d9d9d9; }
  a:focus-visible, button:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
  a svg, button svg { flex: none; width: 1.25rem; height: 1.25rem; fill: none; stroke: currentcolor; stroke-width: 1.3; }
  a span, button span { flex: 1; }
  h2 { margin: 2rem 1rem 0; font-size: 0.875rem; font-weight: 400; color: #9a9a9a; }
  #second a { min-height: 2.9rem; font-size: 1rem; font-weight: 400; }
</style>
<div id="word" role="img" aria-label="Glyph">
  <svg viewBox="${FRAME.join(' ')}" aria-hidden="true"><path class="guides" d="${GUIDES.map((y) => `M-400 ${y}H700`).join('')}"/>${WORDMARK.map(({ x, d }) => `<path transform="translate(${x})" d="${d}"/>`).join('')}</svg>
  <canvas aria-hidden="true"></canvas>
</div>
<main>
  <h1 id="title">Take the tour with your agent</h1>
  <p id="what">It drives the screen you just scanned. Ask it anything about Glyph and watch the page answer.</p>
  <div id="first"></div>
  <h2 id="or">On this computer</h2>
  <div id="second"></div>
</main>
<script>
  const offered = ${JSON.stringify(offered)};
  const drawn = ${JSON.stringify({ Claude: DRAWN['claude'], ChatGPT: DRAWN['chatgpt'], OpenCode: DRAWN['opencode'], 'Copy prompt': DRAWN['copy'] })};
  const session = (/(?:^#|&)s=([\\w-]{22})(?:&|$)/.exec(location.hash) || [])[1];
  const phone = matchMedia('(pointer: coarse) and (max-width: 760px)').matches;
  if (!session || phone) document.getElementById('or').remove();
  if (!session) {
    document.getElementById('title').textContent = 'Scan the code again';
    document.getElementById('what').textContent = 'This link has no screen to drive. Open the Glyph site on a computer and scan the code in its corner.';
  } else {
    for (const { label, href, copy, second, computer } of offered) {
      if (phone && computer) continue;
      const put = (text, encoded) => text.replaceAll('__O__', encoded ? encodeURIComponent(location.origin) : location.origin).replaceAll('__S__', session);
      const one = document.createElement(href ? 'a' : 'button');
      const says = copy ? (label.startsWith('Copy') ? label : 'Copy the ' + label + ' command') : 'Open in ' + label;
      if (drawn[label]) one.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + drawn[label] + '"/></svg>');
      const words = document.createElement('span');
      words.setAttribute('aria-live', 'polite');
      words.textContent = says;
      one.append(words);
      if (href) {
        one.href = put(href, true);
        one.rel = 'noopener noreferrer';
      } else {
        one.type = 'button';
        one.addEventListener('click', () =>
          navigator.clipboard.writeText(put(copy, false)).then(
            () => { words.textContent = 'Copied. Paste it to your agent'; setTimeout(() => { words.textContent = says; }, 4000); },
            () => { words.textContent = 'Could not copy from here'; },
          ));
      }
      document.getElementById(second ? 'second' : 'first').append(one);
    }
  }
</script>
<script type="module" src="connect.js"></script>
</html>
`;
