import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';

/** Mount the live piece under the still. The still gives way when the loading domain publishes `ready`. */
export function mount(container: HTMLElement): void {
  const root = createRoot(container, {
    // A text or a font that throws while rendering takes the canvas down. The still is still there, and says so.
    onUncaughtError: (error) => {
      document.documentElement.dataset.heroState = 'failed';
      console.error(error);
    },
  });
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

  // A `?probe` page hands the capture and profile scripts a handle. Nothing else loads it.
  if (new URLSearchParams(location.search).has('probe')) {
    void import('./probe').then(({ installProbe }) => installProbe());
  }
}
