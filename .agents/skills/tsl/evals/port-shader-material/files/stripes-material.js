import * as THREE from 'three';

// Full-screen pattern used behind the menu. Written for WebGLRenderer.
export function createStripesMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color('#ff8800') },
      uResolution: { value: new THREE.Vector2(64, 64) }, // drawing buffer size in pixels
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec2 uResolution;
      varying vec2 vUv;

      const mat2 SHEAR = mat2(1.0, 0.0, 0.5, 1.0);

      void main() {
        if (vUv.x > 0.9) discard;
        vec2 p = SHEAR * (vUv - 0.5);
        float stripe = step(0.0, p.x);
        float band = step(0.75, gl_FragCoord.y / uResolution.y);
        vec3 c = mix(uColor, vec3(0.0, 0.0, 1.0), stripe);
        c = mix(c, vec3(1.0), band);
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
}
