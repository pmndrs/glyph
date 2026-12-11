/** `@pixi/react` 9.0.0 imports `react-reconciler/constants` without its extension, which only a bundler resolves. */
import { registerHooks } from 'node:module';

registerHooks({
  resolve: (specifier, context, next) =>
    next(specifier === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : specifier, context),
});
