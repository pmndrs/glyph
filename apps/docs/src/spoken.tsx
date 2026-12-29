import { Fragment, lazy, Suspense, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useLocation, useSearch } from 'wouter';

import microPictures from '../knowledge/micro-pictures.json' with { type: 'json' };
import pictures from '../knowledge/pictures.json' with { type: 'json' };
import { BAKER } from './baked.js';
import { HOME } from './home.js';
import { ISLANDS, LIVE, STOPS } from './islands/index.js';
import { SHADOW_STUDY } from './place.js';
import { addressOf, apply, go, idOf, record } from './router.js';
import {
  actions,
  Edited,
  focused,
  FRAMEWORKS,
  places,
  shown,
  sourceOf,
  view,
  world,
  writable,
  type Param,
  type Values,
} from './world.js';

/**
 * The page for those who hear it: one article for the place in view, in plain HTML, with a picture in words where
 * the drawing is. It is not drawn. A part of it is shown only while the keyboard is in it, so that whoever tabs into
 * a control sees which.
 */
const nameOf = (id: string | null): string =>
  id === null ? 'Glyph' : (STOPS.get(id)?.exhibit.title ?? ISLANDS.find(({ slug }) => slug === id)!.title);
const INTRO =
  'A typography engine for web graphics: text and vector shapes for Three.js, React, Vue, TypeGPU and PixiJS. This page is a map of it. Each section shows one part, with code you can change.';
const pictureOf: Record<string, string> = LIVE ? { ...pictures, ...microPictures } : pictures;
const describePicture = (id: string | null): string => pictureOf[id ?? 'home']!;

/** A link within the page, which an ordinary click follows without loading it again. */
function To({ id, children }: { id: string | null; children: ReactNode }) {
  return (
    <a
      href={addressOf(id)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        go(id);
      }}
    >
      {children}
    </a>
  );
}

/** Text with `code` and **weight** in it, as the facts are written. */
const set = (text: string): ReactNode[] =>
  text
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/u)
    .map((part, index) =>
      part.startsWith('`') ? (
        <code key={index}>{part.slice(1, -1)}</code>
      ) : part.startsWith('**') ? (
        <strong key={index}>{part.slice(2, -2)}</strong>
      ) : (
        part
      ),
    );

interface Facts {
  readonly id: string;
  readonly more: readonly string[];
  readonly read: readonly { readonly title: string; readonly url: string }[];
}
/** What the build wrote about a place, beyond what the page shows. */
async function factsOf(id: string): Promise<Facts | undefined> {
  const answer = await fetch(`${HOME}/agent/${id}.md`);
  if (!answer.ok || !(answer.headers.get('content-type') ?? '').includes('markdown')) return undefined;
  const parts = new Map((await answer.text()).split(/^## /mu).map((part) => [part.split('\n', 1)[0]!, part]));
  const items = (part: string): string[] =>
    (parts.get(part) ?? '')
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2));
  return {
    id,
    more: items('More'),
    read: items('Read on').map((line) => {
      const at = line.lastIndexOf(': http');
      return { title: line.slice(0, at), url: line.slice(at + 2) };
    }),
  };
}

function Value({ id, param, now, onTurn }: { id: string; param: Param; now: number | string; onTurn: () => void }) {
  const turn = (value: number | string): void => {
    onTurn();
    actions.set(id, { [param.name]: value });
    record(id);
  };
  return (
    <label>
      <span>{param.name}</span>
      {param.options === undefined ? (
        <input
          type="range"
          min={param.min}
          max={param.max}
          step={param.step}
          value={now}
          aria-valuetext={shown(param, now)}
          onChange={(event) => turn(event.target.valueAsNumber)}
        />
      ) : (
        <select value={now} onChange={(event) => turn(event.target.value)}>
          {param.options.map((one) => (
            <option key={one}>{one}</option>
          ))}
        </select>
      )}
      {param.options === undefined && <span aria-hidden="true">{shown(param, now)}</span>}
    </label>
  );
}

const typing = document.querySelector<HTMLTextAreaElement>('#typing')!;
/** Bakes a font of the visitor's. Only the place it stands at sends for it. */
const Baker = lazy(() => import('./baker.js'));
/** Asks the page to open the code of the place in view for typing. */
export const OPEN = 'glyph:open';

export function Spoken({ plain }: { plain: boolean }) {
  const [path] = useLocation();
  useSearch();
  const id = idOf(path);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [said, say] = useState('');
  const [facts, setFacts] = useState<Facts>();
  const head = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const turned = useRef(false);
  const title = nameOf(id);

  // The first place is read from the top, as any page is. After that a reader is taken to each new one, unless they
  // are busy somewhere of their own, such as the code; then they are told.
  const first = useRef(true);
  useEffect(() => {
    document.title = id === null ? 'Glyph' : `${title} · Glyph`;
    // With no drawing there is nothing else that follows the address.
    if (plain) apply(location.pathname, location.search, location.hash);
    if (first.current) {
      first.current = false;
      return;
    }
    const at = document.activeElement;
    if (at === null || at === document.body || at === typing || at.closest('nav, main, .switcher, #copy') !== null) {
      say('');
      head.current?.focus({ preventScroll: true });
    } else say(`${title} is open.`);
  }, [id, plain, title]);

  useEffect(() => {
    let wanted = true;
    setFacts(undefined);
    if (id?.includes('/') === true)
      factsOf(id).then(
        (found) => wanted && setFacts(found),
        () => undefined,
      );
    return () => void (wanted = false);
  }, [id]);

  // What changes in the drawing is said once it has come to rest, whoever changed it.
  useEffect(() => {
    if (id === null || !STOPS.has(id)) return undefined;
    const entity = places.get(id)!;
    const { params } = STOPS.get(id)!.exhibit;
    let before = entity.get(Edited)!;
    let later: ReturnType<typeof setTimeout> | undefined;
    const tell = (): void => {
      const now = entity.get(Edited)!;
      const busy = document.activeElement === typing;
      const parts: string[] = [];
      // A control of our own says its value by itself.
      if (!turned.current)
        for (const param of params) {
          const value = now.values[param.name]!;
          if (value !== before.values[param.name]) parts.push(`${param.name} is ${shown(param, value)}.`);
        }
      if (now.code !== before.code && !busy)
        parts.push(now.code === undefined ? 'The code is as it was.' : 'The code was changed.');
      const { glyphSite } = window as unknown as { glyphSite?: { error(): { message: string } | undefined } };
      const fault = focused() === id ? glyphSite?.error() : undefined;
      if (fault !== undefined) parts.push(`The code does not run: ${fault.message}`);
      before = now;
      turned.current = false;
      if (parts.length > 0) say(parts.join(' '));
    };
    const stop = world.onChange(Edited, (changed) => {
      if (changed !== entity) return;
      redraw();
      clearTimeout(later);
      later = setTimeout(tell, document.activeElement === typing ? 1600 : 600);
    });
    return () => {
      stop();
      clearTimeout(later);
    };
  }, [id]);
  const { framework } = view;
  const library = FRAMEWORKS.find((one) => one.id === framework)!.title;
  const known = useRef(framework);
  useEffect(() => {
    if (known.current === framework) return;
    known.current = framework;
    if (document.activeElement?.closest('.switcher') == null) say(`The code is for ${library}.`);
  }, [framework, library]);
  // A message that is said twice has to go in between, or it is heard once.
  useEffect(() => {
    if (said === '') return undefined;
    const timer = setTimeout(() => say(''), 5000);
    return () => clearTimeout(timer);
  }, [said]);

  // Whoever went into the code from here comes back here.
  useEffect(() => {
    const back = (): void =>
      void requestAnimationFrame(() => {
        if (document.activeElement === document.body && opener.current?.dataset['used'] === 'true')
          opener.current.focus({ preventScroll: true });
        if (opener.current !== null) opener.current.dataset['used'] = 'false';
      });
    typing.addEventListener('blur', back);
    return () => typing.removeEventListener('blur', back);
  }, []);

  const island = ISLANDS.find(({ slug }) => slug === id);
  const stop = id === null ? undefined : STOPS.get(id);
  return (
    <>
      <main className="spoken">
        <h1 ref={head} tabIndex={-1}>
          {title}
        </h1>
        <p>{set(stop?.exhibit.summary ?? island?.about ?? INTRO)}</p>
        <div role="img" aria-label={describePicture(id)} />
        {id === null && (
          <p>
            <To id={SHADOW_STUDY}>Study light and shadow</To>
          </p>
        )}
        {id === null && (
          <section aria-label="Sections">
            <h2>Sections</h2>
            <ul>
              {ISLANDS.map(({ slug, title: name, about }) => (
                <li key={slug}>
                  <To id={slug}>{name}</To> <span>{set(about)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {island !== undefined && (
          <section aria-label={`In ${island.title}`}>
            <h2>In {island.title}</h2>
            <ul>
              {island.exhibits.map((one) => (
                <li key={one.slug}>
                  <To id={`${island.slug}/${one.slug}`}>{one.title}</To> <span>{set(one.summary)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {stop !== undefined && (
          <Exhibit
            key={stop.id}
            id={stop.id}
            library={library}
            facts={facts?.id === id ? facts : undefined}
            opener={opener}
            plain={plain}
            onTurn={() => (turned.current = true)}
          />
        )}
      </main>
      <p className="spoken" role="status">
        {said}
      </p>
    </>
  );
}

function Exhibit(props: {
  id: string;
  library: string;
  facts: Facts | undefined;
  opener: React.RefObject<HTMLButtonElement | null>;
  plain: boolean;
  onTurn: () => void;
}) {
  const { id, library, facts, opener, plain, onTurn } = props;
  const { exhibit, island } = STOPS.get(id)!;
  const { values, code }: { values: Values; code: string | undefined } = places.get(id)!.get(Edited)!;
  const ids = [...STOPS.keys()];
  const at = ids.indexOf(id);
  const around = [
    { label: 'Next', to: ids[(at + 1) % ids.length]! },
    { label: 'Previous', to: ids.at(at - 1)! },
    { label: 'Section', to: island.slug },
  ];
  return (
    <>
      <p>Good for: {set(exhibit.use)}</p>
      <p>Know first: {set(exhibit.note)}</p>
      {id === BAKER && (
        <Suspense>
          <Baker plain={plain} />
        </Suspense>
      )}
      {exhibit.params.length > 0 && code === undefined && (
        <section aria-label="Values">
          <h2>Values</h2>
          {exhibit.params.map((param) => (
            <Value key={param.name} id={id} param={param} now={values[param.name]!} onTurn={onTurn} />
          ))}
        </section>
      )}
      <section aria-label="Code">
        <h2>Code for {library}</h2>
        {/* Longer than its box, so a keyboard has to be able to scroll it. */}
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <pre tabIndex={0} role="region" aria-label={`Code for ${library}`}>
          <code>{sourceOf(id)}</code>
        </pre>
        {writable(id) && !plain && (
          <button
            ref={opener}
            type="button"
            onClick={(event) => {
              event.currentTarget.dataset['used'] = 'true';
              typing.dispatchEvent(new Event(OPEN));
            }}
          >
            Edit the code
          </button>
        )}
        {code !== undefined && (
          <button type="button" onClick={() => void (actions.write(id, undefined), record(id))}>
            Put the code back
          </button>
        )}
      </section>
      {facts !== undefined && facts.more.length > 0 && (
        <section aria-label="More">
          <h2>More</h2>
          <ul>
            {facts.more.map((one) => (
              <li key={one}>{set(one)}</li>
            ))}
          </ul>
        </section>
      )}
      {facts !== undefined && facts.read.length > 0 && (
        <section aria-label="Read on">
          <h2>Read on</h2>
          <ul>
            {facts.read.map(({ title, url }) => (
              <li key={url}>
                <a href={url}>{title}</a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Where next">
        <h2>Where next</h2>
        {around.map(({ label, to }, index) => (
          <Fragment key={label}>
            {index > 0 && ' '}
            <To id={to}>
              {label}: {nameOf(to)}
            </To>
          </Fragment>
        ))}
      </section>
    </>
  );
}
