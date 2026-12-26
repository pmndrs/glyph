import * as THREE from 'three';

// The HUD test scene. Draws one frame into a 64x64 canvas with WebGLRenderer.
export function renderScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(1);
  renderer.setSize(64, 64, false);
  renderer.setClearColor(0x000000, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 5;

  const flat = (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false });

  // Two HUD panels in the top half. They are drawn in creation order, so the badge ends up on top.
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.6), flat(0x00ff00));
  panel.position.set(-0.4, 0.5, 0);
  const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.6), flat(0xff0000));
  badge.position.set(-0.2, 0.4, 1);

  // A grey card in the bottom right.
  const card = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), flat(0x808080));
  card.position.set(0.5, -0.5, 0);

  // A glass strip across the bottom half, over the background and over the card.
  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 0.4),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.5,
      depthTest: false,
      depthWrite: false,
    }),
  );
  glass.position.set(0, -0.5, 2);

  scene.add(panel, badge, card, glass);
  renderer.render(scene, camera);
  return renderer;
}
