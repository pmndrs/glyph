/** How long the button says it copied. */
const HELD_MS = 1600;

/**
 * Give the install button in the document its one behaviour: a press copies the command and says so. The button
 * and the command are markup, so they are there before this runs and without it.
 */
export function installCopy(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-copy]');
  const status = document.querySelector<HTMLElement>('[data-copy-status]');

  if (button === null) return;

  let timer: ReturnType<typeof setTimeout> | undefined;

  button.addEventListener('click', () => {
    // A refused clipboard leaves the command where it was: on the button, to be selected by hand.
    void navigator.clipboard?.writeText(button.dataset.copy ?? '').then(
      () => {
        button.dataset.copied = 'true';

        if (status !== null) status.textContent = 'Install command copied';

        clearTimeout(timer);
        timer = setTimeout(() => {
          delete button.dataset.copied;

          if (status !== null) status.textContent = '';
        }, HELD_MS);
      },
      () => undefined,
    );
  });
}
