import { requestedBackend, verifyMountedTour } from '@pmndrs/glyph-feature-tour-shared';
import { ready } from '/src/inspect.ts';

const report = await verifyMountedTour(await ready);
console.log(`tres-feature-tour-live-ok ${requestedBackend()}`, JSON.stringify(report));
export {};
