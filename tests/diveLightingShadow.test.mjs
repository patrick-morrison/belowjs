import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { DiveLighting } from '../src/dive/DiveLighting.js';

const direction = (light) => new THREE.Vector3().subVectors(light.position, light.target.position).normalize();

test('survey sun shadow fits the model bounds and keeps the light direction', () => {
  const lighting = new DiveLighting(new THREE.Scene());
  lighting.enableSurveyMode();
  const light = lighting.clearModeDirectionalLight;
  const before = direction(light);

  const box = new THREE.Box3(new THREE.Vector3(-10, -2, -6), new THREE.Vector3(30, 4, 6));
  lighting.fitShadowToBounds(box);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = sphere.radius * 1.05;
  const camera = light.shadow.camera;

  assert.ok(direction(light).distanceTo(before) < 1e-9, 'light direction must not change');
  assert.ok(light.target.position.distanceTo(sphere.center) < 1e-9);
  assert.ok(Math.abs(light.position.distanceTo(sphere.center) - 2 * radius) < 1e-9);
  assert.ok(Math.abs(camera.right - radius) < 1e-9 && Math.abs(camera.left + radius) < 1e-9);
  assert.ok(Math.abs(camera.near - radius) < 1e-9 && Math.abs(camera.far - 3 * radius) < 1e-9);
  const texel = (2 * radius) / light.shadow.mapSize.width;
  assert.ok(Math.abs(light.shadow.normalBias - 2 * texel) < 1e-12, 'normal bias is two shadow texels');
  assert.equal(light.shadow.bias, -0.5 / light.shadow.mapSize.width);
});

test('recreated survey lights re-apply the last fitted bounds', () => {
  const lighting = new DiveLighting(new THREE.Scene());
  lighting.enableSurveyMode();
  lighting.fitShadowToBounds(new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)));
  const fitted = lighting.clearModeDirectionalLight.shadow.camera.right;
  lighting.enableDiveMode();
  lighting.enableSurveyMode();
  assert.equal(lighting.clearModeDirectionalLight.shadow.camera.right, fitted);
  assert.ok(fitted < 2, 'small model gets a small shadow frustum');
});

test('empty bounds leave the shadow camera unchanged', () => {
  const lighting = new DiveLighting(new THREE.Scene());
  lighting.enableSurveyMode();
  lighting.fitShadowToBounds(new THREE.Box3());
  assert.equal(lighting.clearModeDirectionalLight.shadow.camera.right, 150);
});
