import { Application } from '@pixi/react';
import type { Application as PixiApplication } from 'pixi.js';
import { useRef, useState } from 'react';

import { helloWorld } from './inspect.ts';
import { type Failure, type Greeting, type Raster, Scene } from './scene.tsx';

/** `?backend=webgl` draws through WebGL2; the default is WebGPU. */
const backend = new URLSearchParams(location.search).get('backend') === 'webgl' ? 'webgl' : 'webgpu';
const backends = [
  ['webgpu', 'WebGPU'],
  ['webgl', 'WebGL2'],
] as const;

export function App() {
  const specimen = useRef<HTMLElement>(null);
  const [renderer, setRenderer] = useState<string>();
  const [failure, setFailure] = useState<Failure>();
  const [greeting, setGreeting] = useState<Greeting>({
    message: 'Hello, PixiJS React',
    size: 0.5,
    color: '#ffffff',
    raster: 'msdf',
  });
  const edit = (change: Partial<Greeting>): void => setGreeting((current) => ({ ...current, ...change }));
  const initialized = (app: PixiApplication): void => {
    helloWorld.app = app;
    app.canvas.setAttribute('aria-label', 'GPU-rendered text');
    setRenderer(app.renderer.name);
  };

  return (
    <main>
      <header>
        <a href="https://github.com/pmndrs/glyph">pmndrs / glyph</a>
        <nav aria-label="Backend">
          {backends.map(([name, label]) => (
            <a key={name} href={`?backend=${name}`} aria-current={name === backend ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
      </header>
      <section className="intro">
        <p>
          This example writes a PixiJS 3D scene and its text as React components. The camera moves around the text, and
          the scene&rsquo;s lights shade it. <a href="https://react.pixijs.io">Read more about PixiJS React ↗</a>
        </p>
      </section>
      <section ref={specimen} className="specimen" aria-label="Live text rendering">
        <Application
          resizeTo={specimen}
          resolution={window.devicePixelRatio}
          autoDensity
          preference={backend}
          antialias
          background="#1b2040"
          onInit={initialized}
        >
          <Scene greeting={greeting} onFailure={setFailure} />
        </Application>
        {failure === undefined ? (
          <output id="status">
            {renderer === undefined ? 'Loading PixiJS…' : `${greeting.raster.toUpperCase()} · ${renderer}`}
          </output>
        ) : (
          <div id="status" role="alert">
            {failure.message}{' '}
            <button type="button" onClick={failure.retry}>
              Retry
            </button>
          </div>
        )}
      </section>
      <form onSubmit={(event) => event.preventDefault()}>
        <label className="message">
          Text
          <input
            id="message"
            value={greeting.message}
            maxLength={240}
            onChange={(event) => edit({ message: event.target.value })}
          />
        </label>
        <label>
          Size <span className="value">{greeting.size.toFixed(2)}</span>
          <input
            type="range"
            min="0.2"
            max="1.2"
            step="0.05"
            value={greeting.size}
            onChange={(event) => edit({ size: event.target.valueAsNumber })}
          />
        </label>
        <label>
          Raster
          <select
            id="raster"
            value={greeting.raster}
            onChange={(event) => edit({ raster: event.target.value as Raster })}
          >
            <option value="msdf">MSDF</option>
            <option value="bitmap">Bitmap</option>
            <option value="slug">Slug</option>
          </select>
        </label>
        <label>
          Color
          <input type="color" value={greeting.color} onChange={(event) => edit({ color: event.target.value })} />
        </label>
      </form>
      <footer>Size is in world units. Bitmap uses a baked 32 px strike.</footer>
    </main>
  );
}
