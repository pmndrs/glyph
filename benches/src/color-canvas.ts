/** Draws a color glyph's description with Canvas 2D, which shares no code with Glyph. */
import type { ColorGlyphDescription, ColorPaint, ColorStop } from '@pmndrs/glyph/color';

import { OUTLINES } from './color-fixtures.ts';

const BLENDS: Readonly<Record<string, GlobalCompositeOperation>> = { source: 'copy', plus: 'lighter' };

/** The glyph over nothing, `size` pixels to the em box, with `text` as its text color. */
export function drawWithCanvas(glyph: ColorGlyphDescription, size: number, text = '0 0 0'): OffscreenCanvas {
  const [xMin, yMin, xMax, yMax] = glyph.bounds;
  const scale = size / (xMax - xMin);
  const layer = () => {
    const context = new OffscreenCanvas(size, size).getContext('2d')!;
    context.setTransform(scale, 0, 0, -scale, -xMin * scale, yMax * scale);
    return context;
  };
  interface Open {
    readonly below: OffscreenCanvasRenderingContext2D;
    readonly mode?: GlobalCompositeOperation;
    readonly clip?: { readonly outline: Path2D; readonly evenOdd: boolean };
  }
  const open: Open[] = [];
  let context = layer();
  for (const command of glyph.commands) {
    if (command.do === 'pop') {
      const { below, mode, clip } = open.pop()!;
      if (clip !== undefined) {
        context.globalCompositeOperation = 'destination-in';
        context.fillStyle = '#000';
        context.fill(clip.outline, clip.evenOdd ? 'evenodd' : 'nonzero');
      }
      below.save();
      below.resetTransform();
      below.globalCompositeOperation = mode ?? 'source-over';
      below.drawImage(context.canvas, 0, 0);
      below.restore();
      context = below;
    } else if (command.do === 'group') {
      const name = command.mode;
      open.push({ below: context, mode: BLENDS[name] ?? (name as GlobalCompositeOperation) });
      context = layer();
    } else {
      const outline = new Path2D();
      const shape =
        command.outline === undefined
          ? new Path2D(`M${xMin} ${yMin}H${xMax}V${yMax}H${xMin}Z`)
          : new Path2D(OUTLINES[command.outline]);
      outline.addPath(shape, new DOMMatrix((command.transform as number[] | undefined) ?? [1, 0, 0, 1, 0, 0]));
      if (command.do === 'clip') {
        open.push({ below: context, clip: { outline, evenOdd: command.evenOdd === true } });
        context = layer();
      } else {
        context.save();
        context.clip(outline, command.evenOdd === true ? 'evenodd' : 'nonzero');
        paint(context, command.paint, text);
        context.restore();
      }
    }
  }
  return context.canvas;
}

function paint(context: OffscreenCanvasRenderingContext2D, value: ColorPaint, text: string): void {
  const css = (color: ColorStop['color']) =>
    'text' in color
      ? `rgb(${text} / ${color.text})`
      : `rgb(${color
          .slice(0, 3)
          .map((channel) => channel * 255)
          .join(' ')} / ${color[3]})`;
  if (value.kind === 'solid') context.fillStyle = css(value.color);
  else {
    if (value.extend !== undefined && value.extend !== 'pad') throw new Error('Canvas 2D gradients only pad');
    if (value.transform !== undefined) context.transform(...value.transform);
    const [a, b, c, d, e, f] = value.geometry as [number, number, number, number, number, number];
    let place = (offset: number) => offset;
    let gradient: CanvasGradient;
    if (value.kind === 'radial') gradient = context.createRadialGradient(a, b, c, d, e, f);
    else if (value.kind === 'sweep') {
      gradient = context.createConicGradient(0, a, b);
      place = (offset) => c + offset * (d - c);
    } else {
      // Canvas has no third point: end the line where it meets, at a right angle, the line of the last color.
      const [px, py] = [f - b, a - e];
      const along = ((c - a) * px + (d - b) * py) / (px * px + py * py);
      gradient = context.createLinearGradient(a, b, a + px * along, b + py * along);
    }
    for (const { offset, color } of value.stops) gradient.addColorStop(place(offset), css(color));
    context.fillStyle = gradient;
  }
  context.fillRect(-1e5, -1e5, 2e5, 2e5);
}
