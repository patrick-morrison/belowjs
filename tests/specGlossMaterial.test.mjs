import assert from 'node:assert/strict';
import test from 'node:test';
import { specGlossToStandardParams } from '../src/models/specGlossMaterial.js';

test('spec-gloss with zero specular renders fully rough, whatever the glossiness', () => {
  // Ruins underwater at Hogholmen: vertex colours, no textures.
  const params = specGlossToStandardParams({
    diffuseFactor: [0.8, 0.8, 0.8, 1],
    specularFactor: [0, 0, 0],
    glossinessFactor: 1,
  });
  assert.deepEqual(params, { metalness: 0, color: [0.8, 0.8, 0.8], roughness: 1 });
  assert.equal(specGlossToStandardParams({ specularFactor: [0, 0, 0], glossinessFactor: 0.042 }).roughness, 1);
});

test('spec-gloss with specular maps glossiness to roughness', () => {
  assert.equal(specGlossToStandardParams({ specularFactor: [0.04, 0.04, 0.04], glossinessFactor: 0.75 }).roughness, 0.25);
  assert.equal(specGlossToStandardParams({ glossinessFactor: 0.4 }).roughness, 0.6);
});

test('a specular-glossiness texture keeps the glossiness mapping', () => {
  const params = specGlossToStandardParams({
    specularFactor: [0, 0, 0],
    glossinessFactor: 1,
    specularGlossinessTexture: { index: 0 },
  });
  assert.equal(params.roughness, 0);
});

test('spec-gloss without a glossiness factor keeps the loader default roughness', () => {
  const params = specGlossToStandardParams({ diffuseFactor: [1, 0, 0, 1] });
  assert.equal(Object.hasOwn(params, 'roughness'), false);
  assert.equal(params.metalness, 0);
});
