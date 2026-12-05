import {
  explainerPageNames,
  installExplainerPages,
  preloadExplainerPages,
  setExplainerPageLoader,
  type ExplainerPageDefinition,
} from './explainer';

const pageModules = import.meta.glob<{ default: ExplainerPageDefinition }>('./pages/*/index.tsx');

// One bundle per section, fetched when a root that names it connects: on the first load, after the docs app
// navigates to another page, on back and forward, or when a root is added later.
setExplainerPageLoader((page) => pageModules[`./pages/${page}/index.tsx`]?.().then((module) => module.default));

function install() {
  // The elements are defined once the server-rendered page has loaded; fetching its sections need not wait.
  installExplainerPages();
}

preloadExplainerPages(
  [...document.querySelectorAll<HTMLElement>('[data-explainer-page]')].flatMap((element) =>
    explainerPageNames(element.dataset.explainerPage),
  ),
);
if (document.readyState === 'complete') install();
else window.addEventListener('load', install, { once: true });
