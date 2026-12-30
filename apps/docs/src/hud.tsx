import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';

import { ISLANDS } from './islands/index.js';
import { addressOf, go, hint, idOf } from './router.js';
import { motion } from './motion.js';
import { findDocs, loadSearch, type SearchIndex } from './search.js';
import { stats } from './stats.js';
import { islandOf } from './world.js';

/** The first two things a keyboard comes to. They are seen only while it is on them. */
export function Skip({ plain, onPlain }: { plain: boolean; onPlain: ((plain: boolean) => void) | undefined }) {
  return (
    <div className="skip">
      <button type="button" onClick={() => document.querySelector<HTMLElement>('main h1')!.focus()}>
        Skip the contents
      </button>
      {onPlain !== undefined && (
        <button type="button" aria-pressed={plain} onClick={() => onPlain(!plain)}>
          Read as a plain page
        </button>
      )}
    </div>
  );
}

const COMPACT_CONTENTS = '(width <= 1000px), (orientation: portrait), (height <= 520px) and (pointer: coarse)';
const compactContents = (): boolean => matchMedia(COMPACT_CONTENTS).matches;

/** A plain table of contents over the page. The agent does most of the travelling; this is for hands. */
export function Contents() {
  const [path] = useLocation();
  const here = idOf(path);
  const [open, setOpen] = useState(() => !compactContents());
  useEffect(() => {
    const media = matchMedia(COMPACT_CONTENTS);
    const resized = ({ matches }: MediaQueryListEvent): void => setOpen(!matches);
    media.addEventListener('change', resized);
    return () => media.removeEventListener('change', resized);
  }, []);
  const [shown, show] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<SearchIndex | 'unavailable'>();
  const searching = query.trim() !== '';
  const results = searching && index !== undefined && index !== 'unavailable' ? findDocs(index, query, 'place', 7) : [];
  useEffect(() => {
    if (!searching) return;
    let current = true;
    void loadSearch().then(
      (ready) => {
        if (current) setIndex(ready);
      },
      () => {
        if (current) setIndex('unavailable');
      },
    );
    return () => {
      current = false;
    };
  }, [searching]);

  const current = here === null ? null : islandOf(here);
  const unfolded = shown ?? current;
  useEffect(() => show(null), [current]);
  const list = useRef<HTMLOListElement>(null);
  // The list may be longer than the window; where the reader is stays in it.
  useEffect(() => {
    const at = list.current?.querySelector('[aria-current]');
    (at?.nextElementSibling ?? at)?.scrollIntoView({ block: 'nearest' });
    at?.scrollIntoView({ block: 'nearest' });
  }, [here, unfolded, open]);
  const link = (id: string, title: string, mark: string, about: string) => (
    <>
      <a
        aria-describedby={`about-${id}`}
        href={addressOf(id)}
        aria-current={here === id ? 'page' : undefined}
        data-mark={mark}
        onPointerEnter={() => void (hint.id = id)}
        onFocus={() => void (hint.id = id)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey) return;
          event.preventDefault();
          go(id);
          setQuery('');
          if (!id.includes('/')) show(unfolded === id && here === id ? '' : id);
          else if (compactContents()) setOpen(false);
        }}
      >
        {title}
      </a>
      <span id={`about-${id}`} hidden>
        {about.replaceAll('`', '')}
      </span>
    </>
  );
  return (
    <nav aria-label="Contents">
      <header>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          Contents
        </button>
        <a
          className="home"
          href={addressOf(null)}
          aria-label="Home"
          title="Home"
          aria-current={path === '/' ? 'page' : undefined}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            go(null);
          }}
        >
          <svg viewBox="1.75 1.75 16.5 16.5" width="17" height="17" aria-hidden="true">
            <path d="M2.5 9.5 10 3l7.5 6.5M4.75 8v9h10.5V8M8.25 17v-5h3.5v5" />
          </svg>
        </a>
      </header>
      {open && (
        <input
          className="contents-search"
          type="search"
          aria-label="Search Glyph documentation"
          placeholder="Search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => event.stopPropagation()}
        />
      )}
      {open && searching && (
        <ol aria-label="Search results">
          {results.map(([, id, title, summary]) => (
            <li key={id}>{link(id, title, islandOf(id), summary)}</li>
          ))}
          {results.length === 0 && (
            <li role="status">
              {index === 'unavailable'
                ? 'Search is unavailable.'
                : index === undefined
                  ? 'Searching…'
                  : 'No matching exhibits.'}
            </li>
          )}
        </ol>
      )}
      {open && !searching && (
        <ol ref={list}>
          {ISLANDS.map(({ slug, title, about, exhibits }, index) => (
            <li key={slug}>
              {link(slug, title, String(index + 1), about)}
              {unfolded === slug && (
                <ol>
                  {exhibits.map((exhibit, at) => (
                    <li key={exhibit.slug}>
                      {link(`${slug}/${exhibit.slug}`, exhibit.title, `${index + 1}.${at + 1}`, exhibit.summary)}
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ol>
      )}
    </nav>
  );
}

/** What a frame costs, four times a second, and the way to hold everything still. */
export function Meter() {
  const box = useRef<HTMLDListElement>(null);
  const [still, hold] = useState(motion.still);
  useEffect(() => {
    const cells = [...box.current!.querySelectorAll('dd')];
    const timer = setInterval(() => {
      const said = [
        Math.round(1000 / stats.frame).toString(),
        stats.frame.toFixed(1),
        stats.cpu.toFixed(1),
        String(stats.draws),
        `${stats.width}×${stats.height}`,
      ];
      for (const [index, cell] of cells.entries())
        if (cell.textContent !== said[index]) cell.textContent = said[index]!;
      box.current!.dataset['slow'] = String(stats.frame > 20);
    }, 250);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="corner">
      <button
        type="button"
        aria-label="Pause motion"
        title={still ? 'Let it move' : 'Pause motion'}
        aria-pressed={still}
        onClick={() => hold((motion.still = !still))}
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d={still ? 'M3 1.5 10 6 3 10.5Z' : 'M2.5 1.5h2.4v9H2.5ZM7.1 1.5h2.4v9H7.1Z'} />
        </svg>
      </button>
      <dl ref={box} className="meter" aria-label="Frame cost">
        {['fps', 'frame ms', 'cpu ms', 'draws', 'pixels'].map((name) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>–</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
