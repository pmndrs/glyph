import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';

import { refusal, type Wish } from './bake-file.js';
import { baked, forget, listen, tell } from './baked.js';
import './baker.css';

const size = (bytes: number): string =>
  bytes < 999_500 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
/** The baker itself, which is sent for when a bake begins. */
const baker = (): Promise<typeof import('./bake.js')> => import('./bake.js');
const RANGES = [
  ['U+0020-007E', 'English'],
  ['U+0020-007E, U+00A0-017F, U+2010-2026, U+20AC', 'European languages'],
  ['U+0020-007E, U+0600-06FF', 'English and Arabic'],
  ['U+0020-007E, U+0900-097F', 'English and Devanagari'],
] as const;

/** Bakes a font of the visitor's in the page: the file, what goes in, how far it is, and what came of it. */
export default function Baker({ plain }: { plain: boolean }) {
  const now = useSyncExternalStore(listen, baked);
  const [file, setFile] = useState<File>();
  const [wish, setWish] = useState<Wish>({
    slug: true,
    msdf: false,
    bitmap: false,
    sizes: '32, 64',
    ranges: '',
    features: '',
  });
  const [over, setOver] = useState(false);
  const [copied, setCopied] = useState<string>();
  const copy = async (command: string): Promise<void> => {
    await navigator.clipboard.writeText(command);
    setCopied(command);
  };
  const input = useRef<HTMLInputElement>(null);

  const choose = useEffectEvent(async (chosen: File | undefined) => {
    setOver(false);
    if (chosen === undefined) return;
    forget();
    setFile(undefined);
    const why = refusal(new Uint8Array(await chosen.slice(0, 4).arrayBuffer()));
    if (why === undefined) setFile(chosen);
    else tell({ at: 'failed', said: 'Not baked', why });
  });
  // Whoever leaves this place leaves the font too.
  useEffect(() => forget, []);
  // A font may be dropped anywhere on the page, which would otherwise leave it to open the file.
  useEffect(() => {
    const drag = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files') !== true) return;
      event.preventDefault();
      setOver(true);
    };
    const leave = (event: DragEvent): void => void (event.relatedTarget === null && setOver(false));
    const drop = (event: DragEvent): void => {
      event.preventDefault();
      void choose(event.dataTransfer?.files[0]);
    };
    addEventListener('dragover', drag);
    addEventListener('dragleave', leave);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragover', drag);
      removeEventListener('dragleave', leave);
      removeEventListener('drop', drop);
    };
  }, []);

  const begin = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (file === undefined) return;
    try {
      forget();
      tell({ at: 'baking', said: 'Starting the baker' });
      const { bake } = await baker();
      // Stopped, or another font chosen, while the baker was on its way.
      if (baked().at === 'baking') await bake(file, wish);
    } catch {
      tell({
        at: 'failed',
        said: 'Not baked',
        why: 'The baker could not be loaded. Check your connection and try again.',
      });
    }
  };
  const box = (name: 'slug' | 'msdf' | 'bitmap', label: string) => (
    <label>
      <input
        type="checkbox"
        checked={wish[name]}
        onChange={(event) => setWish({ ...wish, [name]: event.target.checked })}
      />
      {label}
    </label>
  );
  const line = (name: 'sizes' | 'ranges' | 'features', label: string, hint: string) => (
    <label>
      <span>{label}</span>
      <input
        type="text"
        value={wish[name]}
        placeholder={hint}
        list={name === 'ranges' ? 'ranges' : undefined}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        onChange={(event) => setWish({ ...wish, [name]: event.target.value })}
      />
    </label>
  );
  const { holds } = now.file ?? {};

  return (
    <section className="baker" aria-label="Bake a font" data-over={over || undefined}>
      <h2>Bake a font of yours</h2>
      <p className="file">
        <button type="button" onClick={() => input.current?.click()}>
          {file === undefined ? 'Choose a font' : 'Choose another'}
        </button>
        <span>{file === undefined ? 'or drop a TTF or OTF here' : `${file.name}, ${size(file.size)}`}</span>
      </p>
      <input
        ref={input}
        type="file"
        accept=".ttf,.otf"
        hidden
        onChange={(event) => {
          void choose(event.target.files?.[0]);
          // The same file may be chosen again after it was changed.
          event.target.value = '';
        }}
      />
      <p className="quiet">It is baked on your machine. The font is not sent anywhere.</p>
      <p role="alert">{now.why}</p>
      <p role="status">
        {now.at === 'ready' && `Ready, ${size(holds!.bytes)}${plain ? '' : ', and drawn on the page'}.`}
      </p>
      {now.at === 'baking' && (
        <p className="file">
          <progress aria-label="Bake" value={now.part} />
          <span>{now.said}</span>
          <button type="button" onClick={forget}>
            Stop
          </button>
        </p>
      )}
      {now.at === 'ready' && (
        <>
          <a className="take" href={now.file!.url} download={now.file!.name}>
            Download {now.file!.name}
          </a>
          <p>Ship this file with your app. Load only font files you baked yourself.</p>
          <p className="file">
            <span>Or bake the same file in your build, with @pmndrs/glyph installed:</span>
            <button type="button" onClick={() => void copy(now.file!.command)}>
              {copied === now.file!.command ? 'Copied' : 'Copy'}
            </button>
          </p>
          <pre>{now.file!.command}</pre>
          <label>
            <span>Text</span>
            <input
              type="text"
              dir="auto"
              value={now.text}
              maxLength={80}
              onChange={(event) => {
                const { value } = event.target;
                void baker().then(({ write }) => write(value));
              }}
            />
          </label>
          {now.missing > 0 && (
            <p className="warn">
              {now.missing === 1 ? '1 character of this text is' : `${now.missing} characters of this text are`} not in
              the font.
            </p>
          )}
          <ul>
            <li>{holds!.glyphs.toLocaleString('en')} glyphs</li>
            {holds!.parts.map(([name, bytes]) => (
              <li key={name}>
                {name} {size(bytes)}
              </li>
            ))}
          </ul>
          {holds!.dropped.length > 0 && (
            <details>
              <summary>{holds!.dropped.length} layout features left out</summary>
              <p>{holds!.dropped.join(', ')}. Name those you want under Features, and bake again.</p>
            </details>
          )}
        </>
      )}
      {file !== undefined && now.at !== 'baking' && (
        <details open={now.at !== 'ready'}>
          <summary>What goes in</summary>
          <form onSubmit={(event) => void begin(event)}>
            <fieldset>
              <legend>Formats</legend>
              {box('slug', 'Slug')}
              {box('msdf', 'MSDF')}
              {box('bitmap', 'Bitmap')}
            </fieldset>
            {wish.bitmap && line('sizes', 'Bitmap sizes', '16, 32')}
            {line('ranges', 'Characters', 'All, or U+0020-007E')}
            {line('features', 'Features', 'The usual, or smcp, -liga')}
            <datalist id="ranges">
              {RANGES.map(([range, name]) => (
                <option key={name} value={range}>
                  {name}
                </option>
              ))}
            </datalist>
            {wish.msdf && wish.ranges.trim() === '' && (
              <p className="warn">MSDF is slow and large for all characters of a font. Name the ones you need.</p>
            )}
            <button type="submit">{now.at === 'ready' ? 'Bake again' : 'Bake'}</button>
          </form>
        </details>
      )}
    </section>
  );
}
