import { bitmap, glyph, msdf, slug, span, txt, type RasterFormatMetadata } from '@pmndrs/glyph';
import { ThreeConfig, type Text } from '@pmndrs/glyph/three';
import {
  Color,
  Mesh,
  MeshBasicNodeMaterial,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Vector2,
  WebGPURenderer,
} from 'three/webgpu';

import iconFontUrl from '../assets/font-awesome-world.font.glb?url';
import latinFontUrl from '../assets/inter-latin.font.glb?url';
import {
  BUTTON,
  COLORS,
  RASTER_FORMATS,
  WORLD_ICON,
  buttonBackground,
  pillNode,
  type RasterFormatName,
} from './hello.js';

interface ThreeExampleState {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly format: RasterFormatName;
  readonly texts: Readonly<Record<RasterFormatName, Text<RasterFormatMetadata>>>;
}

let mountedState: (() => ThreeExampleState) | undefined;

/** Imperative twin of the R3F example, using only the public Glyph and Three APIs. */
export async function mountThreeExample(root: HTMLElement): Promise<() => void> {
  await glyph.init();

  const cleanup: (() => void)[] = [];
  const dispose = (): void => {
    mountedState = undefined;
    for (const undo of cleanup.splice(0).toReversed()) undo();
  };

  try {
    const renderer = new WebGPURenderer({ antialias: true });
    renderer.domElement.dataset.example = 'three';
    renderer.toneMapping = NoToneMapping;
    root.append(renderer.domElement);
    cleanup.push(() => {
      renderer.dispose();
      renderer.domElement.remove();
    });

    const scene = new Scene();
    scene.background = new Color('#07090f');
    // One world unit is one CSS pixel, with the origin in the middle of the canvas.
    const camera = new OrthographicCamera();
    camera.near = -1_000;
    camera.far = 1_000;
    camera.position.z = 10;

    const handle = glyph.handle('examples:three', ThreeConfig);
    cleanup.push(() => handle.dispose());

    // One baked file carries every raster format; each face selects one of them.
    const faces = (url: string) => ({
      bitmap: glyph.fontFace(url, { format: bitmap({ strikes: [32] }) }),
      msdf: glyph.fontFace(url, { format: msdf }),
      slug: glyph.fontFace(url, { format: slug }),
    });
    const latin = faces(latinFontUrl);
    const icons = faces(iconFontUrl);
    const loaded = [...Object.values(latin), ...Object.values(icons)];
    cleanup.push(() => {
      for (const face of loaded) face.dispose();
    });
    await Promise.all(loaded.map((face) => face.load()));

    // The greeting in each format, one of them visible. A span is an inline run with its own font and color.
    const greeting = (format: RasterFormatName): Text<RasterFormatMetadata> => {
      const text = handle.createText({
        font: latin[format],
        layout: { align: 'center', wrap: 'none' },
        style: { color: '#f4f7ff', fontSize: 64, lineHeight: 1 },
        text: txt`Hello world ${span(icons[format], { color: COLORS[format] })`${WORLD_ICON}`}`,
      });
      text.name = `font-${format}`;
      scene.add(text);
      cleanup.push(() => text.dispose());
      return text;
    };
    const texts = { bitmap: greeting('bitmap'), msdf: greeting('msdf'), slug: greeting('slug') };

    // A TextGroup hints that its labels should share a draw.
    const controls = handle.createTextGroup();
    controls.name = 'format-controls';
    scene.add(controls);
    cleanup.push(() => controls.dispose());
    const pill = new PlaneGeometry(BUTTON.width, BUTTON.height);
    cleanup.push(() => pill.dispose());
    const buttons = RASTER_FORMATS.map((format, index) => {
      const x = (index - (RASTER_FORMATS.length - 1) / 2) * BUTTON.gap;
      const material = new MeshBasicNodeMaterial({ alphaTest: 0.001, transparent: true });
      material.opacityNode = pillNode(BUTTON.width, BUTTON.height).mul(0.92);
      const mesh = new Mesh(pill, material);
      mesh.position.set(x, 0, -1);
      const label = handle.createText({
        constraints: { width: { mode: 'exact', size: BUTTON.width } },
        font: latin.slug,
        layout: { align: 'center', wrap: 'none' },
        style: {
          color: COLORS[format],
          fontSize: BUTTON.labelSize,
          letterSpacing: 0.8,
          lineHeight: BUTTON.height / BUTTON.labelSize,
        },
        text: format.toUpperCase(),
      });
      label.position.set(x - BUTTON.width / 2, BUTTON.height / 2, 0);
      controls.add(mesh, label);
      cleanup.push(() => {
        label.dispose();
        material.dispose();
      });
      return { format, material, mesh };
    });

    let active: RasterFormatName = 'msdf';
    let hovered: RasterFormatName | undefined;
    const paint = (): void => {
      for (const format of RASTER_FORMATS) texts[format].visible = format === active;
      for (const { format, material } of buttons) {
        material.color.set(buttonBackground(format === active, format === hovered));
      }
      renderer.domElement.style.cursor = hovered === undefined ? 'default' : 'pointer';
    };

    const raycaster = new Raycaster();
    const buttonAt = (event: PointerEvent): RasterFormatName | undefined => {
      const bounds = renderer.domElement.getBoundingClientRect();
      const x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      const y = 1 - ((event.clientY - bounds.top) / bounds.height) * 2;
      raycaster.setFromCamera(new Vector2(x, y), camera);
      return buttons.find(({ mesh }) => raycaster.intersectObject(mesh, false).length > 0)?.format;
    };
    renderer.domElement.addEventListener('pointermove', (event) => {
      hovered = buttonAt(event);
      paint();
    });
    renderer.domElement.addEventListener('pointerup', (event) => {
      active = buttonAt(event) ?? active;
      paint();
    });

    const resize = (): void => {
      const width = root.clientWidth;
      const height = root.clientHeight;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(width, height, false);
      camera.left = -width / 2;
      camera.right = width / 2;
      camera.top = height / 2;
      camera.bottom = -height / 2;
      camera.updateProjectionMatrix();
      for (const text of Object.values(texts)) {
        text.position.set(-width / 2, 32, 0);
        text.constraints = { width: { mode: 'exact', size: width } };
      }
      controls.position.set(0, height / 2 - BUTTON.padding, 0);
    };
    window.addEventListener('resize', resize);
    cleanup.push(() => window.removeEventListener('resize', resize));

    paint();
    resize();
    await renderer.init();
    // shape() lays out what changed since the last frame and hands the renderer its glyphs.
    await renderer.setAnimationLoop(() => {
      glyph.shape();
      renderer.render(scene, camera);
    });
    cleanup.push(() => void renderer.setAnimationLoop(null));
    mountedState = () => ({ renderer, scene, format: active, texts });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

/** Package-private browser probe surface; application code does not need renderer introspection. */
export function inspectThreeExample(): ThreeExampleState | undefined {
  return mountedState?.();
}
