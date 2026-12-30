/** Where the site sits on its host, with no slash at the end: `/docs`, or nothing at the root. */
export const HOME: string = (import.meta.env?.BASE_URL ?? '/').replace(/\/$/u, '');

export const SITE_SUMMARY = 'A typography engine for all your web graphics.';
