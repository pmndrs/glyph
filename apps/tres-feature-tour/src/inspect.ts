import type { MountedTour } from '@pmndrs/glyph-feature-tour-shared';

const mounted = Promise.withResolvers<MountedTour>();
/** Resolves once every text of the tour is mounted; the live check reads the tour through it. */
export const ready: Promise<MountedTour> = mounted.promise;
export const publish: (tour: MountedTour) => void = mounted.resolve;
