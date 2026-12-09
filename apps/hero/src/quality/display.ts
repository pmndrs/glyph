/** A display nobody could measure is taken to be an ordinary one. */
const ASSUMED_MS = 1000 / 60;

/**
 * The display's refresh interval: the middle gap between animation frames over a few of them. A busy page
 * lengthens some gaps and a browser with no display behind it delivers frames unevenly, so the middle one is the
 * estimate that errs toward a slower display, which only costs a fast display its halved pace. A page that is not
 * being shown gets no frames at all, and is answered with the ordinary interval when it has waited long enough.
 */
export function measureDisplay(frames = 30, patienceMs = 1200): Promise<number> {
  return new Promise((resolve) => {
    const gaps: number[] = [];
    let previous = -1;
    const answer = () => {
      gaps.sort((left, right) => left - right);
      resolve(gaps[gaps.length >> 1] ?? ASSUMED_MS);
    };
    const timer = setTimeout(answer, patienceMs);
    const next = (now: number) => {
      // A gap under four milliseconds is two callbacks of one frame, not a display.
      if (previous >= 0 && now - previous > 4) gaps.push(now - previous);

      previous = now;

      if (gaps.length < frames) {
        requestAnimationFrame(next);

        return;
      }

      clearTimeout(timer);
      answer();
    };
    requestAnimationFrame(next);
  });
}
