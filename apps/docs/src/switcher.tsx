import { useEffect, useState } from 'react';
import { useLocation, useSearch } from 'wouter';

import { idOf, turn } from './router.js';
import { fileOf, FRAMEWORKS, frameworksOf, liveOf, view } from './world.js';

/** Which library the code is written for. It is there only where the code differs from one to the next. */
export function Switcher() {
  const [path] = useLocation();
  useSearch();
  const id = idOf(path);
  const has = id === null || !id.includes('/') ? [] : frameworksOf(id);
  const live = id === null ? undefined : liveOf(id);
  if (live !== undefined)
    return (
      <div className="switcher">
        <a href={live} target="_blank" rel="noopener">
          Run it in micro ↗
        </a>
      </div>
    );
  if (has.length === 0) return null;
  const options = FRAMEWORKS.filter((one) => has.includes(one.id));
  const selected = options.find((one) => one.id === view.framework);
  return (
    <div className="switcher" role="group" aria-label="Show the code for">
      <label className="framework-picker">
        <span aria-hidden="true">{selected?.title ?? 'Framework'}</span>
        <select
          aria-label="Code framework"
          onKeyDown={(event) => event.stopPropagation()}
          value={selected?.id ?? ''}
          onChange={(event) => {
            const framework = has.find((one) => one === event.currentTarget.value);
            if (framework !== undefined) turn(framework);
          }}
        >
          <option value="" disabled>
            Choose a framework
          </option>
          {options.map(({ id: framework, title }) => (
            <option key={framework} value={framework}>
              {title}
            </option>
          ))}
        </select>
      </label>
      {options.map(({ id: framework, title }) => (
        <button
          key={framework}
          type="button"
          aria-pressed={view.framework === framework}
          onClick={() => turn(framework)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}

/** Takes the whole file, imports and set-up included, of which the board shows the lines that matter. */
export function Copy() {
  const [path] = useLocation();
  const id = idOf(path);
  const [said, say] = useState<'copied' | 'refused'>();
  useEffect(() => {
    if (said === undefined) return undefined;
    const timer = setTimeout(() => say(undefined), 1600);
    return () => clearTimeout(timer);
  }, [said]);
  const label = said === 'copied' ? 'Copied' : said === 'refused' ? 'Not allowed to copy' : 'Copy the full code';
  if (id === null || !id.includes('/')) return null;
  return (
    <button
      id="copy"
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        navigator.clipboard.writeText(fileOf(id)).then(
          () => say('copied'),
          () => say('refused'),
        );
      }}
    >
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
        <path d={said === 'copied' ? 'M4 10.5 8.5 15 16 6' : 'M7 7V3h10v10h-4M3 7h10v10H3Z'} />
      </svg>
      <span role="status">{said === undefined ? '' : label}</span>
    </button>
  );
}
