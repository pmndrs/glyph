export const STAGE_CHARCOAL = '#414448';
export const STAGE_BACKGROUND = '#111214';
export const STAGE_WHITE = '#fef8f4';
export const STAGE_MUTED = '#c4c7cd';

// The pmndrs design-system accent seeds. Keep the type neutral and use these in the scene's art.
export const ACCENTS = {
  lime: '#caf543',
  teal: '#00f7a3',
  cyan: '#2bdcf6',
  purple: '#d855f9',
  red: '#ff4980',
  orange: '#ffc043',
  yellow: '#ebff0f',
} as const;

const SECTION_ACCENT: Readonly<Record<string, keyof typeof ACCENTS>> = {
  type: 'cyan',
  paragraph: 'teal',
  flow: 'purple',
  scripts: 'cyan',
  editing: 'lime',
  anatomy: 'red',
  ink: 'orange',
  scale: 'yellow',
  space: 'cyan',
  motion: 'purple',
  shapes: 'red',
  fonts: 'teal',
  frameworks: 'cyan',
  engine: 'purple',
  errors: 'red',
  project: 'lime',
};

export const accentOf = (section: string): string => ACCENTS[SECTION_ACCENT[section] ?? 'cyan'];
