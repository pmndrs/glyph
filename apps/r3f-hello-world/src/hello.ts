import { float, fwidth, smoothstep, uv, vec2 } from 'three/tsl';

/** What the React Three Fiber and Three.js versions of the hello world share. */
export type RasterFormatName = 'bitmap' | 'msdf' | 'slug';

export const RASTER_FORMATS = ['bitmap', 'msdf', 'slug'] as const;
export const COLORS = { bitmap: '#f59e0b', msdf: '#fb7185', slug: '#ff4dc4' } as const;
/** Font Awesome "globe" (U+F0AC). */
export const WORLD_ICON = '\uf0ac';
export const BUTTON = { gap: 128, height: 44, labelSize: 16, padding: 48, width: 112 } as const;

export function buttonBackground(active: boolean, hovered: boolean): string {
  return active ? '#1a3a56' : hovered ? '#172536' : '#101621';
}

/** Pill TSL shader node for pill button meshes */
export function pillNode(width: number, height: number) {
  const point = uv().sub(0.5).mul(vec2(width, height));
  const distance = vec2(
    point.x
      .abs()
      .sub((width - height) / 2)
      .max(0),
    point.y,
  )
    .length()
    .sub(height / 2);
  const edge = fwidth(distance);
  return float(1).sub(smoothstep(edge.negate(), edge, distance));
}
