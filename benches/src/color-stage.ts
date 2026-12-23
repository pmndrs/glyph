/** A renderer that draws glyphs into a target, reads them back, or times them until the GPU has finished. */
import * as THREE from 'three/webgpu';

export const median = (values: number[]): number => values.sort((left, right) => left - right)[values.length >> 1]!;

export class Stage {
  readonly #webgl: boolean;
  readonly renderer: THREE.WebGPURenderer;
  readonly scene: THREE.Scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera = new THREE.OrthographicCamera();

  constructor(webgl: boolean) {
    this.#webgl = webgl;
    this.renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: webgl });
  }

  async init(): Promise<void> {
    await this.renderer.init();
    this.renderer.setClearColor(0, 0);
  }

  look(width: number, height: number): void {
    if (!this.camera.isOrthographicCamera) return;
    Object.assign(this.camera, { left: 0, right: width, top: 0, bottom: -height, near: -10, far: 10 });
    this.camera.updateProjectionMatrix();
  }

  /** Resolves once the GPU has finished what it was given. */
  async settle(): Promise<void> {
    const { device, gl } = this.renderer.backend as unknown as { device?: GPUDevice; gl?: WebGL2RenderingContext };
    if (device !== undefined) return device.queue.onSubmittedWorkDone();
    gl!.readPixels(0, 0, 1, 1, gl!.RGBA, gl!.UNSIGNED_BYTE, new Uint8Array(4));
  }

  /** The median time of a pass until the GPU has finished it, `change` being part of what is timed. */
  async time(
    target: THREE.RenderTarget,
    samples: number,
    change: (pass: number) => void = () => {},
  ): Promise<{ call: number; done: number }> {
    let [pass, calls] = [0, 0];
    const run = async (passes: number) => {
      await this.settle();
      const start = performance.now();
      for (let index = 0; index < passes; index += 1) {
        change(pass);
        pass += 1;
        this.renderer.setRenderTarget(target);
        this.renderer.render(this.scene, this.camera);
      }
      calls = (performance.now() - start) / passes;
      await this.settle();
      return performance.now() - start;
    };
    await run(4);
    const passes = Math.min(Math.max(Math.ceil(40 / ((await run(8)) / 8)), 8), 100);
    const [done, call]: number[][] = [[], []];
    for (let sample = 0; sample < samples; sample += 1) {
      const long = await run(passes + 4);
      call!.push(calls);
      done!.push((long - (await run(4))) / passes);
    }
    this.renderer.setRenderTarget(null);
    return { call: median(call!), done: median(done!) };
  }

  /** What the scene shows, from the top row down, sRGB-encoded and multiplied by alpha. */
  async pixels(width: number, height: number): Promise<Uint8Array> {
    const target = new THREE.RenderTarget(width, height, { depthBuffer: false, type: THREE.HalfFloatType });
    this.look(width, height);
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
    const read = (await this.renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Uint16Array;
    this.renderer.setRenderTarget(null);
    target.dispose();
    const stride = read.length === width * height * 4 ? width * 4 : (Math.ceil((width * 8) / 256) * 256) / 2;
    const result = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      const from = (this.#webgl ? height - 1 - y : y) * stride;
      for (let x = 0; x < width; x += 1) {
        const [red, green, blue, alpha] = [0, 1, 2, 3].map((channel) =>
          THREE.DataUtils.fromHalfFloat(read[from + x * 4 + channel]!),
        ) as [number, number, number, number];
        const encoded = [red, green, blue].map((value) => {
          const linear = alpha === 0 ? 0 : value / alpha;
          return (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055) * alpha * 255;
        });
        result.set(
          [...encoded.map((value) => Math.round(Math.min(Math.max(value, 0), 255))), Math.round(alpha * 255)],
          (y * width + x) * 4,
        );
      }
    }
    return result;
  }
}
