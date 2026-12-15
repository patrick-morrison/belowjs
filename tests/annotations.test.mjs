import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';

import {
  normalizeAnnotationDocument,
  serializeAnnotationDocument
} from '../src/annotations/AnnotationCodec.js';
import { AnnotationStore } from '../src/annotations/AnnotationStore.js';
import { AnnotationSystem } from '../src/annotations/AnnotationSystem.js';
import { AnnotationDesktopLayer } from '../src/annotations/AnnotationDesktopLayer.js';
import { AnnotationXRLayer } from '../src/annotations/AnnotationXRLayer.js';
import { AnnotationXRAuthoring } from '../src/annotations/AnnotationXRAuthoring.js';
import { MeasurementSystem } from '../src/measurement/MeasurementSystem.js';
import { BelowViewer } from '../src/core/BelowViewer.js';

const fixture = {
  format: 'belowjs-annotations',
  version: 1,
  layer: { name: 'Survey', coordinate_space: 'model' },
  annotations: [
    { title: 'Bow', notes: 'Stem post', position: { x: 1, y: 2, z: 3 } },
    { title: 'Stern', notes: '', position: { x: 4, y: 5, z: 6 }, collapsed: true }
  ],
  scale_bars: [{ a: 0, b: 1 }]
};

test('XR authoring uses public commands for create, edit, move, delete, and scale bars', () => {
  const annotations = new Map([
    [1, { id: 1, title: 'Bow', notes: '', position: { x: 0, y: 0, z: 0 } }],
    [2, { id: 2, title: 'Stern', notes: '', position: { x: 1, y: 0, z: 0 } }]
  ]);
  const calls = [];
  const system = {
    readOnly: false,
    annotations,
    select: (ids) => calls.push(['select', ids]),
    beginXRCreateDraft: (position) => calls.push(['create-draft', position]),
    updateXRCreateDraft: (position, title) => calls.push(['create-preview', position, title]),
    endXRCreateDraft: () => calls.push(['create-end']),
    beginXREditDraft: (id) => calls.push(['edit-draft', id]),
    updateXREditDraft: (id, title, notes) => calls.push(['edit-preview', id, title, notes]),
    endXREditDraft: () => calls.push(['edit-end']),
    previewXRMove: (id, position) => calls.push(['move-preview', id, position]),
    setXRPanelFocus: (id, mode) => calls.push(['panel', id, mode]),
    create: (input) => ({ id: 3, ...input }),
    update: (id, patch) => ({ ...annotations.get(id), ...patch }),
    move: (id, position) => ({ ...annotations.get(id), position }),
    remove: (id) => calls.push(['remove', id]) || true,
    createScaleBar: (a, b) => calls.push(['scale', a, b]) || { a, b }
  };
  const authoring = new AnnotationXRAuthoring(system);

  assert.equal(authoring.beginCreate({ x: 2, y: 3, z: 4 }), true);
  authoring.inputKey('b');
  authoring.inputKey('o');
  authoring.inputKey('w');
  assert.equal(authoring.save(), true);
  assert.ok(calls.some((call) => call[0] === 'create-preview' && call[2] === 'Bow'));
  assert.ok(calls.some((call) => call[0] === 'panel' && call[1] === 3 && call[2] === 'view'));

  assert.equal(authoring.beginEdit(1), true);
  authoring.inputKey('BACKSPACE');
  assert.equal(authoring.save(), true);
  assert.ok(calls.some((call) => call[0] === 'edit-preview'));

  assert.equal(authoring.beginMove(1), true);
  authoring.previewMove({ x: 4, y: 5, z: 6 });
  assert.equal(authoring.commitMove(), true);

  assert.equal(authoring.beginMeasure(1), true);
  assert.equal(authoring.commitMeasure(2), true);
  assert.ok(calls.some((call) => call[0] === 'scale' && call[1] === 1 && call[2] === 2));
  assert.deepEqual(calls.at(-2), ['select', []]);
  assert.deepEqual(calls.at(-1), ['panel', null, undefined]);

  assert.equal(authoring.deleteNow(1), true);
  assert.ok(calls.some((call) => call[0] === 'remove' && call[1] === 1));
});

test('XR authoring disappears immediately when the layer becomes read-only', () => {
  const system = {
    readOnly: true,
    annotations: new Map([[1, { id: 1, title: 'Bow', position: { x: 0, y: 0, z: 0 } }]])
  };
  const authoring = new AnnotationXRAuthoring(system);
  assert.equal(authoring.beginCreate({ x: 0, y: 0, z: 0 }), false);
  assert.equal(authoring.beginEdit(1), false);
  assert.equal(authoring.beginMove(1), false);
  assert.equal(authoring.beginMeasure(1), false);
  assert.equal(authoring.deleteNow(1), false);
});

test('public annotation facade exposes commands without renderer internals', () => {
  const required = [
    'load', 'clear', 'getDocument', 'download', 'setMode', 'setVisible', 'setAdapter',
    'create', 'update', 'move', 'remove', 'createScaleBar', 'removeScaleBar', 'select',
    'setFollowedParticipant', 'dismissTransientUi', 'list', 'listScaleBars',
    'hitTest', 'project', 'captureScreenshot'
  ];
  for (const method of required) assert.equal(typeof AnnotationSystem.prototype[method], 'function', method);
  for (const internal of ['markers', 'panelEl', 'remoteFocus', 'scaleBars']) {
    assert.equal(Object.hasOwn(AnnotationSystem.prototype, internal), false, internal);
  }
});

test('version 1 annotation documents normalize and round-trip scale bars', () => {
  const { document, warnings } = normalizeAnnotationDocument(fixture);
  assert.deepEqual(warnings, []);
  assert.equal(document.annotations.length, 2);
  assert.deepEqual(document.scale_bars, [{ id: 1, a: 1, b: 2 }]);

  const output = serializeAnnotationDocument({
    layer: document.layer,
    annotations: document.annotations,
    scaleBars: document.scale_bars
  });
  assert.equal(output.format, 'belowjs-annotations');
  assert.equal(output.version, 1);
  assert.equal(output.layer.coordinate_space, 'model');
  assert.deepEqual(output.scale_bars, [{ a: 0, b: 1 }]);
});

test('legacy version 1 documents without metadata normalize as world space', () => {
  const legacy = structuredClone(fixture);
  delete legacy.layer.coordinate_space;
  assert.equal(normalizeAnnotationDocument(legacy).document.layer.coordinate_space, 'world');
});

test('malformed annotations are skipped without corrupting valid scale bars', () => {
  const { document, warnings } = normalizeAnnotationDocument({
    ...fixture,
    annotations: [fixture.annotations[0], { title: '', position: null }, fixture.annotations[1]],
    scale_bars: [{ a: 0, b: 2 }, { a: 0, b: 1 }]
  });
  assert.equal(document.annotations.length, 2);
  assert.deepEqual(document.scale_bars, [{ id: 1, a: 1, b: 2 }]);
  assert.equal(warnings.length, 2);
});

test('mixed and duplicate annotation ids receive stable unique ids', () => {
  const { document } = normalizeAnnotationDocument({
    ...fixture,
    annotations: [
      { ...fixture.annotations[0], id: 8 },
      { ...fixture.annotations[1], id: 8 },
      { ...fixture.annotations[0], title: 'Third' }
    ],
    scale_bars: [{ a: 0, b: 1 }, { a: 1, b: 2 }]
  });
  assert.equal(new Set(document.annotations.map(({ id }) => id)).size, 3);
  assert.equal(document.scale_bars.length, 2);
});

test('annotation store handles CRUD, selection, and scale-bar cleanup', () => {
  const store = new AnnotationStore();
  store.replace(normalizeAnnotationDocument(fixture).document);
  const created = store.create({ title: 'Mast', notes: '', position: { x: 7, y: 8, z: 9 } });
  assert.equal(store.annotations.size, 3);
  store.update(created.id, { notes: 'Standing structure' });
  assert.equal(store.annotations.get(created.id).notes, 'Standing structure');
  const bar = store.createScaleBar(1, created.id);
  assert.ok(bar);
  assert.deepEqual(store.select([1, created.id, 999]), [1, created.id]);
  store.remove(created.id);
  assert.equal(store.scaleBars.has(bar.id), false);
  assert.deepEqual(store.selection, [1]);
});

test('read limits and unsupported formats fail explicitly', () => {
  assert.throws(() => normalizeAnnotationDocument({ format: 'other', annotations: [] }), /Unsupported annotation format/);
  assert.throws(() => normalizeAnnotationDocument({
    format: 'belowjs-annotations',
    version: 1,
    annotations: Array.from({ length: 501 }, (_, index) => ({
      title: String(index),
      position: { x: index, y: 0, z: 0 }
    }))
  }), /500 annotation limit/);
});

test('read-only facade guards reject annotation mutations', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.readOnly = true;
  system.annotations = new Map([[1, fixture.annotations[0]]]);
  system.scaleBars = new Map([[1, { data: { id: 1, a: 1, b: 2 } }]]);
  assert.equal(system.create({ title: 'No', position: { x: 0, y: 0, z: 0 } }), null);
  assert.equal(system.update(1, { title: 'No' }), null);
  assert.equal(system.move(1, { x: 1, y: 1, z: 1 }), null);
  assert.equal(system.remove(1), false);
  assert.equal(system.createScaleBar(1, 2), null);
  assert.equal(system.removeScaleBar(1), false);
});

test('stale annotation URL loads are ignored after a newer document wins', async () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system._loadGeneration = 0;
  system._loadController = null;
  system._activeModelKey = 'wreck';
  system.loadStaticData = (document) => ({ document, warnings: [] });
  system.getDocument = () => fixture;
  system.clear = () => {};
  system.emit = () => {};
  let resolveOld;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise((resolve) => { resolveOld = resolve; });
  try {
    const oldLoad = system.load('/old.annotations.json');
    const newLoad = await system.load(fixture);
    resolveOld({ ok: true, json: async () => ({ ...fixture, layer: { name: 'Old' } }) });
    assert.equal(await oldLoad, null);
    assert.equal(newLoad.document.layer.name, 'Survey');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('per-model annotation fetch starts before model activation and stale generations never activate', async () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system._loadGeneration = 0;
  system._loadController = null;
  system.adapter = null;
  system.overlayEl = null;
  system.xrLayer = { attach: () => {} };
  system.setAnnotationsVisible = () => {};
  system.clear = () => {};
  system.emit = () => {};
  const loadedLayers = [];
  system.loadStaticData = (document) => {
    loadedLayers.push(document.layer.name);
    return { document, warnings: [] };
  };
  system.getDocument = () => fixture;
  let resolveFirst;
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => {
    fetchCalls += 1;
    return new Promise((resolve) => { resolveFirst = resolve; });
  };
  try {
    system.prepareModel('first', { annotations: '/first.annotations.json' });
    assert.equal(fetchCalls, 1, 'annotation fetch should begin during prepareModel');
    system.prepareModel('second', { annotations: { ...fixture, layer: { name: 'Second' } } });
    await system.activateModel('second', new THREE.Group(), {});
    resolveFirst({ ok: true, json: async () => ({ ...fixture, layer: { name: 'First' } }) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await system.activateModel('first', new THREE.Group(), {});
    assert.deepEqual(loadedLayers, ['Second']);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('failed stale per-model fetches settle without surfacing an annotation error', async () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system._loadGeneration = 0;
  system._loadController = null;
  system.adapter = null;
  system.overlayEl = null;
  const previousFetch = globalThis.fetch;
  let rejectFirst;
  globalThis.fetch = () => new Promise((_resolve, reject) => { rejectFirst = reject; });
  try {
    system.prepareModel('first', { annotations: '/slow.annotations.json' });
    const stalePending = system._pendingSource;
    system.prepareModel('second', { annotations: fixture });
    rejectFirst(new Error('late stale failure'));
    assert.deepEqual(await stalePending, { generation: 1, source: null, stale: true });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('adapter snapshots wait for the matching model generation', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const received = [];
  system._modelReady = false;
  system.applyState = (snapshot) => received.push(['snapshot', snapshot]);
  system.applyUpdate = (operation) => received.push(['operation', operation]);
  system.onServerError = (error) => received.push(['error', error]);
  system.handleAdapterEvent({ type: 'snapshot', snapshot: { annotations: [1] } });
  assert.deepEqual(received, []);
  system._modelReady = true;
  system.handleAdapterEvent({ type: 'snapshot', snapshot: { annotations: [2] } });
  system.handleAdapterEvent({ type: 'operation', operation: { action: 'remove', annotationId: 2 } });
  assert.deepEqual(received.map(([type]) => type), ['snapshot', 'operation']);
});

test('optimistic create errors roll back the matching temporary annotation', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.pendingCreates = new Map([['client-a', -1]]);
  const removed = [];
  system.removeAnnotationLocal = (id) => removed.push(id);
  system.renumberMarkers = () => {};
  system.showToast = () => {};
  system.emit = () => {};
  system.onServerError({ clientId: 'client-a', message: 'Denied' });
  assert.deepEqual(removed, [-1]);
  assert.equal(system.pendingCreates.has('client-a'), false);
});

test('optimistic create acknowledgement keeps the finished card and selection open', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const real = { id: 8, title: 'Frame', notes: '', position: { x: 1, y: 2, z: 3 } };
  let reopened = null;
  system.pendingOperations = new Map();
  system.pendingCreates = new Map([['create-a', -1]]);
  system.annotations = new Map([[-1, { ...real, id: -1, pending: true }]]);
  system.selection = [-1];
  system.openPanelFor = -1;
  system.panelEl = { dataset: { mode: 'view' } };
  system._xrPanelMode = 'view';
  system.getMessageParticipantId = () => 'local';
  system.getLocalParticipantId = () => 'local';
  system.removeAnnotationLocal = (id) => {
    system.annotations.delete(id);
    system.selection = system.selection.filter((selected) => selected !== id);
  };
  system.upsertAnnotation = (annotation) => system.annotations.set(annotation.id, annotation);
  system.select = (ids) => { system.selection = [...ids]; return system.selection; };
  system.openViewPanel = (id) => { reopened = id; };
  system.sendFocus = () => {};
  system.flashMarker = () => {};
  system.renumberMarkers = () => {};
  system.emit = () => {};

  system.applyUpdate({ action: 'create', clientId: 'create-a', annotation: real });

  assert.deepEqual(system.selection, [8]);
  assert.equal(system.openPanelFor, 8);
  assert.equal(reopened, 8);
});

test('an XR edit opened on an optimistic annotation follows it to the confirmed id', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const real = { id: 8, title: 'Frame', notes: '', position: { x: 1, y: 2, z: 3 } };
  system.readOnly = false;
  system.pendingOperations = new Map();
  system.pendingCreates = new Map([['create-a', -1]]);
  system.annotations = new Map([[-1, { ...real, id: -1, pending: true }]]);
  system.selection = [-1];
  system.openPanelFor = -1;
  system.panelEl = null;
  system.remoteEditorOf = () => null;
  system.getMessageParticipantId = () => 'local';
  system.getLocalParticipantId = () => 'local';
  system.removeAnnotationLocal = (id) => {
    system.annotations.delete(id);
    system.selection = system.selection.filter((selected) => selected !== id);
  };
  system.upsertAnnotation = (annotation) => system.annotations.set(annotation.id, annotation);
  system.select = (ids) => { system.selection = [...ids]; return system.selection; };
  system.sendFocus = () => {};
  system.flashMarker = () => {};
  system.renumberMarkers = () => {};
  system.emit = () => {};
  const authoring = new AnnotationXRAuthoring(system);
  system.xrLayer = { authoring };

  assert.equal(authoring.beginEdit(-1), true);
  authoring.setState({ ...authoring.state, title: 'Typed' });
  system.applyUpdate({ action: 'create', clientId: 'create-a', annotation: real });

  assert.equal(authoring.state.mode, 'edit');
  assert.equal(authoring.state.annotationId, 8);
  assert.equal(authoring.state.title, 'Typed');
  assert.equal(system._editingId, 8);
  assert.equal(system._xrPanelMode, 'edit');
  assert.equal(system.openPanelFor, 8);
});

test('optimistic edit errors restore the last committed annotation', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const committed = { id: 1, title: 'Committed', notes: '', position: { x: 0, y: 0, z: 0 } };
  const restored = [];
  system.pendingCreates = new Map();
  system.pendingOperations = new Map([['edit-a', { annotation: committed }]]);
  system.upsertAnnotation = (annotation) => restored.push(annotation);
  system.showToast = () => {};
  system.emit = () => {};
  system.onServerError({ clientId: 'edit-a', action: 'update', message: 'Denied' });
  assert.deepEqual(restored, [committed]);
  assert.equal(system.pendingOperations.has('edit-a'), false);
});

test('remote desktop move previews retain the committed point and carry transient VR presence', () => {
  const committedPosition = { x: 1, y: 2, z: 3 };
  const annotation = { id: 7, title: 'Frame', position: committedPosition };
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.pendingOperations = new Map();
  system.annotations = new Map([[annotation.id, annotation]]);
  system.lerping = new Set();
  system.adapter = { getCurrentParticipantId: () => 'local' };
  system.refreshBarsForAnnotation = () => {};

  system.applyUpdate({
    action: 'move', preview: true, annotationId: annotation.id,
    participantId: 'remote', avatarColor: '#ff8800',
    position: { x: 8, y: 9, z: 10 }
  });

  assert.equal(annotation.position, committedPosition, 'preview must not mutate the committed point');
  assert.deepEqual(annotation.livePosition, { x: 8, y: 9, z: 10 });
  assert.equal(annotation.liveParticipantId, 'remote');
  assert.equal(annotation.liveColor, '#ff8800');
  assert.equal(system.lerping.has(annotation.id), true);

  const xr = new AnnotationXRLayer({ annotations: system.annotations });
  assert.deepEqual(xr.collectPresenceEntries(), [{
    key: 'move:7', kind: 'move', position: committedPosition,
    title: 'Moving…', color: '#ff8800'
  }]);
});

test('follow-mode desktop cards stay pinned to the marker projection from the same frame', () => {
  const panel = {
    style: {},
    getBoundingClientRect: () => ({ width: 240, height: 120 })
  };
  const marker = { _bvVisible: true, _bvX: 100, _bvY: 80 };
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system._mirroredFocusUserId = 'vr-user';
  system.openPanelFor = 4;
  system.panelEl = panel;
  system.markers = new Map([[4, marker]]);

  system.updateMirroredPanelPosition({ width: 800, height: 600 });
  assert.equal(panel.style.left, '125px');
  assert.equal(panel.style.top, '79px');

  marker._bvX = 180;
  marker._bvY = 110;
  system.updateMirroredPanelPosition({ width: 800, height: 600 });
  assert.equal(panel.style.left, '205px');
  assert.equal(panel.style.top, '109px');
});

test('public collapsed updates send a protocol-neutral update operation', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.readOnly = false;
  system.annotations = new Map([[1, { id: 1, title: 'Bow', notes: '', collapsed: false, position: { x: 0, y: 0, z: 0 } }]]);
  system.pendingOperations = new Map();
  system.adapter = { send: (payload) => { system.sent = payload; return true; } };
  system.upsertAnnotation = (annotation) => system.annotations.set(annotation.id, annotation);
  system.emit = () => {};
  const updated = system.update(1, { collapsed: true });
  assert.equal(updated.collapsed, true);
  assert.deepEqual(system.sent, {
    action: 'update',
    annotationId: 1,
    clientId: system.sent.clientId,
    changes: { collapsed: true }
  });
  assert.match(system.sent.clientId, /^c\d+_/);
});

test('public export preserves version 1 scale-bar index references', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const normalized = normalizeAnnotationDocument(fixture).document;
  system.layer = normalized.layer;
  system.sortedAnnotations = () => normalized.annotations;
  system.scaleBars = new Map(normalized.scale_bars.map((data) => [data.id, { data }]));
  assert.deepEqual(system.getDocument().scale_bars, [{ a: 0, b: 1 }]);
});

test('model-local positions survive non-identity model transforms', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const model = new THREE.Group();
  model.position.set(8, -3, 4);
  model.rotation.set(0.2, -0.5, 0.1);
  model.scale.setScalar(2.5);
  model.updateMatrixWorld(true);
  system._activeModel = model;
  const local = { x: 1.25, y: -0.75, z: 2.5 };
  const world = system.modelPositionToWorld(local);
  const recovered = system.worldPositionToModel(world);
  assert.ok(Math.abs(recovered.x - local.x) < 1e-9);
  assert.ok(Math.abs(recovered.y - local.y) < 1e-9);
  assert.ok(Math.abs(recovered.z - local.z) < 1e-9);
});

test('world-space static documents convert to model-local positions after model activation', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const model = new THREE.Group();
  model.position.set(10, -4, 2);
  model.rotation.set(0, Math.PI / 2, 0);
  model.scale.setScalar(2);
  model.updateWorldMatrix(true, false);
  const local = new THREE.Vector3(3, 5, -7);
  const world = model.localToWorld(local.clone());
  const converted = system.convertDocumentToModelSpace({
    ...fixture,
    layer: { name: 'Legacy', coordinate_space: 'world' },
    annotations: [{ title: 'Legacy point', position: world }],
  }, model);
  assert.equal(converted.layer.coordinate_space, 'model');
  assert.ok(new THREE.Vector3(
    converted.annotations[0].position.x,
    converted.annotations[0].position.y,
    converted.annotations[0].position.z,
  ).distanceTo(local) < 1e-9);
});

test('stationary DOM display positions follow later model transforms', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const model = new THREE.Group();
  const position = { x: 1, y: 2, z: -3 };
  system._activeModel = model;
  system.annotations = new Map([[1, { id: 1, position }]]);
  system.displayPositions = new Map([[1, { x: 1, y: 2, z: -3 }]]);
  system.lerping = new Set();
  system.dragState = null;

  model.position.set(6, -4, 2);
  model.rotation.set(0.1, 0.4, -0.2);
  model.scale.set(1.5, 2, 0.75);
  model.updateMatrixWorld(true);
  system.syncDisplayPositionsToModelTransform();

  const expected = new THREE.Vector3(position.x, position.y, position.z).applyMatrix4(model.matrixWorld);
  const actual = system.displayPositions.get(1);
  assert.ok(Math.abs(actual.x - expected.x) < 1e-9);
  assert.ok(Math.abs(actual.y - expected.y) < 1e-9);
  assert.ok(Math.abs(actual.z - expected.z) < 1e-9);
});

test('XR selected panels match far-label readability and open just above the point', () => {
  const annotation = { id: 1, title: 'Bow', notes: 'Panel', position: { x: 1, y: 0, z: 0 } };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 10);
  camera.rotation.set(-0.2, 0.7, 0.1);
  camera.updateMatrixWorld(true);
  const model = new THREE.Group();
  model.rotation.set(0.4, -0.6, 0.2);
  model.updateMatrixWorld(true);
  const system = {
    selection: [1],
    annotations: new Map([[1, annotation]]),
    getCamera: () => camera
  };
  const layer = new AnnotationXRLayer(system);
  model.add(layer.group);
  layer.panel = new THREE.Sprite(new THREE.SpriteMaterial());
  layer.panel.userData = { annotationId: 1, title: 'Bow', notes: 'Panel', offset: 0.45 };
  layer.updatePanel();
  model.updateMatrixWorld(true);
  const panelScale = layer.panel.getWorldScale(new THREE.Vector3());
  const panelWorld = layer.panel.getWorldPosition(new THREE.Vector3());
  const pointWorld = new THREE.Vector3(1, 0, 0).applyMatrix4(model.matrixWorld);
  const cameraUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
  assert.ok(panelScale.x > 2.3 && panelScale.x < 2.5,
    'far panel should scale 1.2x above its title-label tier');
  assert.ok(panelWorld.clone().sub(pointWorld).dot(cameraUp) > 0.05, 'panel should open above its point');
});

test('XR creation cards open once in stable gaze space while the point stays anchored', () => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.6, 0);
  camera.updateMatrixWorld(true);
  const system = {
    readOnly: false,
    selection: [],
    annotations: new Map(),
    getCamera: () => camera
  };
  const layer = new AnnotationXRLayer(system);
  const model = new THREE.Group();
  model.add(layer.group);
  layer.panel = new THREE.Sprite(new THREE.SpriteMaterial());
  layer.panel.userData = { annotationId: null, aspect: 0.5 };
  layer.authoring.state = {
    mode: 'create', position: { x: 4, y: -2, z: -8 }, title: '', notes: '', field: 'title'
  };

  layer.updateFacing(1 / 90);
  layer.updatePanel(1 / 90);
  model.updateMatrixWorld(true);
  const firstPosition = layer.panel.getWorldPosition(new THREE.Vector3());
  const fromHeadset = firstPosition.clone().sub(camera.position);
  assert.ok(Math.abs(fromHeadset.length() - 0.9) < 1e-6, 'creation card should be comfortably close');
  assert.ok(fromHeadset.normalize().dot(new THREE.Vector3(0, 0, -1)) > 0.999,
    'creation card should open directly along the current gaze');

  camera.rotation.y = Math.PI / 2;
  camera.updateMatrixWorld(true);
  layer.updateFacing(1 / 90);
  layer.updatePanel(1 / 90);
  model.updateMatrixWorld(true);
  assert.ok(layer.panel.getWorldPosition(new THREE.Vector3()).distanceTo(firstPosition) < 1e-9,
    'creation card should remain world-stable while the system keyboard is open');
  assert.deepEqual(layer.authoring.state.position, { x: 4, y: -2, z: -8 },
    'placing the card must not move the authored point');
});

test('XR creation uses a compact keyboard-confirmed title chip with no unreachable controls', () => {
  const drawnText = [];
  const context = {
    measureText: (value) => ({ width: String(value).length * 28 }),
    clearRect() {}, beginPath() {}, roundRect() {}, fill() {}, stroke() {},
    moveTo() {}, lineTo() {}, fillRect() {},
    fillText(value) { drawnText.push(String(value)); }
  };
  const canvas = { width: 1024, height: 220, getContext: () => context };
  const texture = { needsUpdate: false, dispose() {} };
  const layer = new AnnotationXRLayer({ readOnly: false });
  layer.createUiCanvasTexture = () => ({ needsUpdate: false, dispose() {} });
  layer.panel = {
    userData: { canvas, mode: null, annotationId: null, hoverAction: null },
    material: { uniforms: { panelMap: { value: texture } } }
  };

  layer.drawPanel({
    id: 'xr-create', title: 'Main mast step', notes: '', position: { x: 0, y: 0, z: 0 }
  }, 'create', 'create-title');

  assert.equal(canvas.height, 150);
  assert.deepEqual(drawnText, ['Main mast step']);
  assert.deepEqual(layer.panel.userData.hitRegions.map(({ action }) => action), ['noop']);

  drawnText.length = 0;
  layer.drawPanel({
    id: 4, title: 'Main mast step', notes: '', position: { x: 0, y: 0, z: 0 }, collapsed: false
  }, 'view', 'view-actions');
  assert.deepEqual(
    layer.panel.userData.hitRegions.map(({ action }) => action).filter((action) => action !== 'noop'),
    ['delete', 'measure', 'edit'],
    'collapse belongs to a scale bar, not an ordinary marker card'
  );

  drawnText.length = 0;
  const titleInput = {};
  layer.nativeEditor = { title: titleInput, notes: {} };
  layer._nativeKeyboardState = { input: titleInput, started: false };
  layer.authoring.state.field = 'title';
  layer.drawPanel({
    id: 4, title: 'Main mast step', notes: 'Frame', position: { x: 0, y: 0, z: 0 }
  }, 'edit', 'replace-fields');
  assert.ok(drawnText.includes('Replace annotation text'));
  assert.ok(drawnText.includes('REPLACE TITLE'));
  assert.ok(drawnText.includes('REPLACE NOTES'));
  assert.deepEqual(
    layer.panel.userData.hitRegions.map(({ action }) => action).filter((action) => action !== 'noop'),
    ['field-title', 'field-notes', 'cancel', 'save']
  );
});

test('XR completed creation cards stay put, then dismiss on deliberate locomotion', () => {
  const annotation = { id: 9, title: 'Frame', notes: '', position: { x: 0, y: 0, z: -4 } };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.6, 0);
  camera.updateMatrixWorld(true);
  let locomotionIntent = false;
  const system = {
    readOnly: false,
    selection: [annotation.id],
    annotations: new Map([[annotation.id, annotation]]),
    getCamera: () => camera,
    isVRLocomotionIntent: () => locomotionIntent,
    select(ids) { this.selection = [...ids]; },
    setXRPanelFocus: () => {}
  };
  const layer = new AnnotationXRLayer(system);
  const model = new THREE.Group();
  model.add(layer.group);
  layer.panel = new THREE.Sprite(new THREE.SpriteMaterial());
  layer.panel.userData = {
    annotationId: annotation.id,
    mode: 'view',
    aspect: 0.4,
    canvas: { width: 700 }
  };
  layer.panel.userData.signature = [
    'view', annotation.id, annotation.title, annotation.notes,
    annotation.created_by, annotation.created_at, layer.canAuthor,
    layer.authoring.state.field, layer.panel.userData.hoverAction, false, 0
  ].join('|');
  layer._panelWorldPosition.set(0, 1.6, -0.9);
  layer._cameraWorldPosition.copy(camera.position);
  layer._panelWorldWidth = 0.7;
  layer._panelWorldHeight = 0.5;
  layer.beginCreationPanelSettle(annotation, { snapToViewSize: true });
  const preserved = layer._panelWorldPosition.clone();

  camera.position.x = 0.5;
  camera.updateMatrixWorld(true);
  layer.updateFacing(1 / 90);
  layer.updatePanel(0.1);
  model.updateMatrixWorld(true);
  assert.ok(layer.panel.getWorldPosition(new THREE.Vector3()).distanceTo(preserved) < 1e-9,
    'room-scale tracking alone should not pull the card away');
  assert.ok(Math.abs(layer._panelWorldWidth - 0.7875) < 1e-9,
    'the finished card should open immediately at its real close-range size');

  locomotionIntent = true;
  layer.updatePanel(0.1);
  model.updateMatrixWorld(true);
  assert.equal(layer._creationPanelSettle, null);
  assert.equal(layer.panel.parent, null,
    'the confirmation card should dismiss instead of flying toward an off-screen marker');
  assert.deepEqual(system.selection, []);
});

test('XR marker and halo shaders use upright per-marker facing with stereo projection', () => {
  const layer = new AnnotationXRLayer({});
  const markerMaterial = layer.createMarkerMaterial(new THREE.Texture(), 1, 1);
  const haloMaterial = layer.createHaloMaterial();
  for (const material of [markerMaterial, haloMaterial]) {
    assert.match(material.vertexShader, /attribute vec3 annotationRight/);
    assert.match(material.vertexShader, /vec3\(0\.0, 1\.0, 0\.0\)/);
    assert.match(material.vertexShader, /projectionMatrix \* viewMatrix/);
    assert.match(material.vertexShader, /attribute float annotationOpacity/);
    assert.match(material.fragmentShader, /vAnnotationOpacity/);
    assert.equal(material.depthTest, false, 'XR labels should draw whole, then use opacity for occlusion');
  }
});

test('XR marker occlusion uses the shared triangle-grid hit and ignores its own surface', () => {
  const layer = new AnnotationXRLayer({
    raycastTriGrids: () => ({ x: 0, y: 0, z: -2 })
  });
  layer._cameraWorldPosition.set(0, 0, 0);
  assert.equal(layer.isPointOccluded(new THREE.Vector3(0, 0, -5)), true);

  layer.system.raycastTriGrids = () => ({ x: 0, y: 0, z: -4.99 });
  assert.equal(layer.isPointOccluded(new THREE.Vector3(0, 0, -5)), false);

  layer.system.raycastTriGrids = undefined;
  assert.equal(layer.isPointOccluded(new THREE.Vector3(0, 0, -5)), false);
});

test('XR triangle occlusion ignores thin edge hits but accepts broad blocking geometry', () => {
  let sample = 0;
  const layer = new AnnotationXRLayer({
    triRayBlocked: () => (sample++ % 5) < 3
  });
  layer._cameraWorldPosition.set(0, 0, 0);
  assert.equal(layer.isPointOccluded(new THREE.Vector3(0, 0, -5), 0.15), false);

  sample = 0;
  layer.system.triRayBlocked = () => (sample++ % 5) < 4;
  assert.equal(layer.isPointOccluded(new THREE.Vector3(0, 0, -5), 0.15), true);
});

test('XR occlusion fades whole inactive markers while selected markers remain opaque', () => {
  const annotation = { id: 1, title: 'Frame', notes: '', position: { x: 0, y: 0, z: -5 } };
  const camera = new THREE.PerspectiveCamera();
  camera.updateMatrixWorld(true);
  const system = {
    selection: [annotation.id],
    annotations: new Map([[annotation.id, annotation]]),
    getCamera: () => camera,
    raycastTriGrids: () => ({ x: 0, y: 0, z: -2 })
  };
  const layer = new AnnotationXRLayer(system);
  const model = new THREE.Group();
  model.add(layer.group);
  model.updateMatrixWorld(true);
  layer.rebuildMarkers([annotation]);

  for (let index = 0; index < 12; index += 1) layer.updateMarkerTransforms([annotation], 1 / 60);
  assert.equal(layer._markerOpacity[0], 1, 'selection should override occlusion');

  system.selection = [];
  for (let index = 0; index < 90; index += 1) layer.updateMarkerTransforms([annotation], 1 / 60);
  assert.ok(layer._markerOpacity[0] < 0.23, 'inactive hidden marker should ease to the readable XR fade floor');
  assert.equal(layer.markerMesh.geometry.getAttribute('annotationOpacity').array, layer._markerOpacity);
  assert.equal(layer.markerHaloMesh.geometry.getAttribute('annotationOpacity').array, layer._markerOpacity);
});

test('XR dive mode suppresses unlit marker fields while active markers remain readable', () => {
  const annotation = { id: 12, title: 'Dark frame', notes: '', position: { x: 0, y: 0, z: 0 } };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 5);
  camera.updateMatrixWorld(true);
  const system = {
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    options: { diveLighting: true },
    getCamera: () => camera,
    getDiveLightState: () => ({ uniformDim: true }),
    computeLightFactor: AnnotationDesktopLayer.prototype.computeLightFactor
  };
  const layer = new AnnotationXRLayer(system);
  const model = new THREE.Group();
  model.add(layer.group);
  model.updateMatrixWorld(true);
  layer.rebuildMarkers([annotation]);

  for (let index = 0; index < 90; index += 1) layer.updateMarkerTransforms([annotation], 1 / 60);
  assert.ok(layer._markerOpacity[0] < 0.065, 'an inactive marker outside the torch should become quiet');

  system.selection = [annotation.id];
  for (let index = 0; index < 30; index += 1) layer.updateMarkerTransforms([annotation], 1 / 60);
  assert.ok(layer._markerOpacity[0] > 0.98, 'selection must override dive dimming for readable interaction');
});

test('XR facing waits for a head turn to settle and never inherits pitch or roll', () => {
  const baseCamera = new THREE.PerspectiveCamera();
  const eyeCamera = new THREE.PerspectiveCamera();
  const xrCamera = new THREE.ArrayCamera([eyeCamera]);
  const renderer = { xr: { isPresenting: true, getCamera: () => xrCamera } };
  const layer = new AnnotationXRLayer({ getCamera: () => baseCamera, getRenderer: () => renderer });

  eyeCamera.rotation.set(0, THREE.MathUtils.degToRad(12), 0.4);
  eyeCamera.updateMatrixWorld(true);
  layer.updateFacing();
  const expectedRight = new THREE.Vector3(1, 0, 0)
    .applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(12));
  assert.ok(layer._billboardRight.distanceTo(expectedRight) < 1e-9, 'ordinary head movement should remain face-on');

  eyeCamera.rotation.set(0, Math.PI / 2, 0.6);
  eyeCamera.updateMatrixWorld(true);
  layer.updateFacing(1 / 90);
  assert.ok(layer._billboardRight.distanceTo(expectedRight) < 1e-9, 'labels should hold still during a head turn');
  for (let frame = 0; frame < 14; frame += 1) layer.updateFacing(1 / 90);
  assert.ok(layer._billboardRight.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9, 'labels should retarget after the headset settles');
  assert.equal(layer._billboardFollowing, false);
  assert.ok(Math.abs(layer._billboardUp.y - 1) < 0.01, 'world-up locking should remove headset roll');
});

test('XR facing reads the parent-resolved eye matrix without destroying the rig transform', () => {
  const baseCamera = new THREE.PerspectiveCamera();
  const eyeCamera = new THREE.PerspectiveCamera();
  eyeCamera.matrix.identity();
  eyeCamera.matrixWorld.compose(
    new THREE.Vector3(7, 2, -3),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
    new THREE.Vector3(1, 1, 1)
  );
  const xrCamera = new THREE.ArrayCamera([eyeCamera]);
  const renderer = { xr: { isPresenting: true, getCamera: () => xrCamera } };
  const layer = new AnnotationXRLayer({ getCamera: () => baseCamera, getRenderer: () => renderer });

  layer.updateFacing();
  const position = layer.getHeadsetWorldPosition(new THREE.Vector3());

  assert.ok(layer._billboardRight.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9);
  assert.deepEqual(position.toArray(), [7, 2, -3]);
  assert.deepEqual(eyeCamera.matrix.elements, new THREE.Matrix4().elements, 'reading the pose must not rewrite the XR eye object');
});

test('XR markers snap face-on as they enter view even before head tracking settles', () => {
  const annotation = { id: 6, title: 'Frame', notes: '', position: { x: -3, y: 0, z: 0 } };
  const baseCamera = new THREE.PerspectiveCamera();
  const eyeCamera = new THREE.PerspectiveCamera();
  const xrCamera = new THREE.ArrayCamera([eyeCamera]);
  const renderer = { xr: { isPresenting: true, getCamera: () => xrCamera } };
  const layer = new AnnotationXRLayer({
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    getCamera: () => baseCamera,
    getRenderer: () => renderer
  });
  const model = new THREE.Group();
  model.add(layer.group);
  model.updateMatrixWorld(true);
  eyeCamera.updateMatrixWorld(true);
  layer.updateFacing(1 / 90);
  layer.rebuildMarkers([annotation]);
  layer.updateMarkerTransforms([annotation], 1 / 90);
  assert.equal(layer._markerInView[0], 0);

  eyeCamera.rotation.y = Math.PI / 2;
  eyeCamera.updateMatrixWorld(true);
  layer.updateFacing(1 / 90);
  layer.updateMarkerTransforms([annotation], 1 / 90);

  assert.equal(layer._markerInView[0], 1);
  assert.ok(Math.abs(layer._markerYaw[0] - Math.PI / 2) < 1e-6, 'view entry should use raw current yaw immediately');
});

test('XR spatial label tracking ignores small motion and takes the shortest turn without flipping', () => {
  const layer = new AnnotationXRLayer({});
  const start = THREE.MathUtils.degToRad(170);
  const insideDeadZone = THREE.MathUtils.degToRad(176);
  const acrossWrap = THREE.MathUtils.degToRad(-170);

  layer.stepTrackedYaw(start, insideDeadZone, false, 1 / 60);
  assert.ok(Math.abs(layer._trackingYaw - start) < 1e-12, 'minor motion should not animate labels');
  assert.equal(layer._trackingFollowing, false);

  layer.stepTrackedYaw(start, acrossWrap, false, 1 / 60);
  assert.equal(layer._trackingFollowing, true);
  assert.ok(layer._trackingYaw > start, 'the first step should follow the 20 degree route, not flip 340 degrees');
});

test('XR size bands stay stable within each range and use hysteresis at their edges', () => {
  const layer = new AnnotationXRLayer({});
  assert.equal(layer.distanceSizeZone(1, -1), 0);
  assert.equal(layer.distanceSizeZone(4, -1), 1);
  assert.equal(layer.distanceSizeZone(8, -1), 2);
  assert.equal(layer.distanceSizeZone(16, -1), 3);
  assert.equal(layer.distanceSizeZone(2.5, 0), 0, 'small movement should not leave the close band');
  assert.equal(layer.distanceSizeZone(2.8, 0), 1, 'crossing the hysteresis should start one transition');
  assert.equal(layer.distanceSizeZone(5.8, 2), 2, 'small movement should not leave the far band');
  assert.equal(layer.distanceSizeZone(5.6, 2), 1);
  assert.equal(layer.distanceSizeZone(12.2, 2), 2, 'small movement should not enter the very-far band');
  assert.equal(layer.distanceSizeZone(12.5, 2), 3);
  assert.equal(layer.distanceSizeZone(11.8, 3), 3, 'small movement should not leave the very-far band');
  assert.equal(layer.distanceSizeZone(11.5, 3), 2);
});

test('XR markers face the viewer position while remaining exactly world-upright', () => {
  const annotation = { id: 3, title: 'Frame', notes: '', position: { x: 1, y: -0.5, z: 2 } };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(6, 3, 9);
  camera.updateMatrixWorld(true);
  const model = new THREE.Group();
  model.rotation.set(0.35, -0.7, 0.2);
  model.scale.set(1.4, 0.8, 1.1);
  const layer = new AnnotationXRLayer({
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    getCamera: () => camera
  });
  model.add(layer.group);
  model.updateMatrixWorld(true);
  layer.rebuildMarkers([annotation]);
  layer.updateMarkerTransforms([annotation], 1 / 60);

  const rightAttr = layer.markerMesh.geometry.getAttribute('annotationRight');
  const right = new THREE.Vector3(rightAttr.getX(0), rightAttr.getY(0), rightAttr.getZ(0));
  const normal = right.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
  const pointWorld = new THREE.Vector3(1, -0.5, 2).applyMatrix4(model.matrixWorld);
  const toViewer = camera.position.clone().sub(pointWorld);
  toViewer.y = 0;
  toViewer.normalize();
  assert.ok(normal.dot(toViewer) > 0.999999, 'marker plane should face the viewer position');
  assert.equal(right.y, 0, 'marker plane may yaw but must never tilt or roll');
});

test('XR off-axis markers face the headset position instead of a shared head-forward plane', () => {
  const annotation = { id: 8, title: 'Frame', notes: '', position: { x: 3, y: 0, z: -4 } };
  const baseCamera = new THREE.PerspectiveCamera();
  const eyeCamera = new THREE.PerspectiveCamera();
  eyeCamera.position.set(0, 1.7, 0);
  eyeCamera.updateMatrixWorld(true);
  const renderer = {
    xr: { isPresenting: true, getCamera: () => new THREE.ArrayCamera([eyeCamera]) }
  };
  const layer = new AnnotationXRLayer({
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    getCamera: () => baseCamera,
    getRenderer: () => renderer
  });
  const model = new THREE.Group();
  model.add(layer.group);
  model.updateMatrixWorld(true);
  layer.updateFacing(1 / 90);
  layer.rebuildMarkers([annotation]);
  layer.updateMarkerTransforms([annotation], 1 / 90);

  const right = new THREE.Vector3(
    layer._markerRight[0], layer._markerRight[1], layer._markerRight[2]
  );
  const normal = right.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
  const toHeadset = eyeCamera.position.clone().sub(new THREE.Vector3(3, 0, -4));
  toHeadset.y = 0;
  toHeadset.normalize();
  assert.ok(normal.dot(toHeadset) > 0.999999, 'an off-axis marker must be face-on from its own anchor');
});

test('XR panel hit testing cannot mutate marker autorotation state', () => {
  const layer = new AnnotationXRLayer({});
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
  panel.userData.right = new THREE.Vector3(0, 0, -1);
  panel.userData.canvas = { width: 100, height: 100 };
  panel.visible = true;
  layer.group.add(panel);
  panel.updateMatrixWorld(true);
  layer._billboardNormal.set(0.25, 0, 0.9682458366).normalize();
  const before = layer._billboardNormal.clone();
  layer._origin.set(0, 0, 1);
  layer._direction.set(0, 0, -1);

  layer.getBillboardHit(panel, [{ x: 0, y: 0, w: 100, h: 100, action: 'noop' }], 'panel');

  assert.ok(layer._billboardNormal.distanceTo(before) < 1e-12);
});

test('XR empty card chrome does not block a marker behind it', () => {
  const annotation = { id: 4, title: 'Frame', position: { x: 0, y: 0, z: -2 } };
  const layer = new AnnotationXRLayer({ annotations: new Map([[annotation.id, annotation]]) });
  layer.group.visible = true;
  layer.panel = new THREE.Object3D();
  layer.panel.visible = true;
  layer.panel.userData.hitRegions = [{ action: 'noop' }];
  layer.getBillboardHit = () => ({ type: 'panel', action: 'noop', distance: 1 });
  layer.markerIds = [annotation.id];
  layer.markerHitMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.2, 8, 6),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.markerHitMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -2));
  layer.group.add(layer.markerHitMesh);
  layer.group.updateMatrixWorld(true);
  const controller = new THREE.Object3D();
  controller.updateMatrixWorld(true);

  assert.deepEqual(
    layer.getControllerTarget(controller, false)?.annotationId,
    annotation.id,
    'only real card controls should win over a marker target'
  );
});

test('XR selecting another marker cancels the open edit just like desktop click-away', () => {
  const annotations = new Map([
    [1, { id: 1, title: 'Bow', notes: '', position: { x: 0, y: 0, z: 0 } }],
    [2, { id: 2, title: 'Stern', notes: '', position: { x: 1, y: 0, z: 0 } }]
  ]);
  let endedDrafts = 0;
  const system = {
    readOnly: false,
    selection: [1],
    annotations,
    remoteEditorOf: () => null,
    select(ids) { this.selection = [...ids]; },
    beginXREditDraft: () => {},
    endXREditDraft: () => { endedDrafts += 1; },
    setXRPanelFocus: () => {}
  };
  const layer = new AnnotationXRLayer(system);
  assert.equal(layer.authoring.beginEdit(1), true);
  const record = { controller: new THREE.Object3D(), inputSource: null };

  assert.equal(layer.activateTarget({ type: 'marker', annotationId: 2 }, record), true);
  assert.equal(endedDrafts, 1);
  assert.deepEqual(system.selection, [2]);
  assert.equal(layer.authoring.state.mode, 'idle');
});

test('XR scale bars select first and delete only through their explicit action', () => {
  const removed = [];
  const updated = [];
  const annotations = new Map([
    [1, { id: 1, title: 'A', collapsed: false }],
    [2, { id: 2, title: 'B', collapsed: false }]
  ]);
  const layer = new AnnotationXRLayer({
    readOnly: false,
    annotations,
    scaleBars: new Map([[12, { data: { a: 1, b: 2 } }]]),
    update(id, patch) {
      Object.assign(annotations.get(id), patch);
      updated.push([id, patch.collapsed]);
      return annotations.get(id);
    },
    removeScaleBar(id) { removed.push(id); return true; }
  });
  const record = { controller: new THREE.Object3D(), inputSource: null };

  assert.equal(layer.activateTarget({ type: 'scale-bar', scaleBarId: 12, action: 'select' }, record), true);
  assert.equal(layer._selectedScaleBarId, 12);
  assert.deepEqual(removed, []);

  assert.equal(layer.activateTarget({
    type: 'scale-bar', scaleBarId: 12, action: 'collapse-scale-bar-ends'
  }, record), true);
  assert.deepEqual(updated, [[1, true], [2, true]]);

  assert.equal(layer.activateTarget({
    type: 'scale-bar', scaleBarId: 12, action: 'delete-scale-bar'
  }, record), true);
  assert.deepEqual(removed, [12]);
  assert.equal(layer._selectedScaleBarId, null);
});

test('XR occlusion ignores the annotation surface clearance used by desktop markers', () => {
  let receivedDistance = 0;
  const layer = new AnnotationXRLayer({
    triRayBlocked(_point, _camera, distance) {
      receivedDistance = distance;
      return false;
    }
  });
  layer._cameraWorldPosition.set(0, 0, 0);
  assert.equal(layer.isPointOccluded(new THREE.Vector3(0, 0, -5)), false);
  assert.equal(receivedDistance, 5);
});

test('XR presence mirrors remote create cursors and live edit titles', () => {
  const annotation = { id: 8, title: 'Original', position: { x: 1, y: 2, z: 3 } };
  const system = {
    annotations: new Map([[8, annotation]]),
    userPings: new Map([['creator', 'ping_1']]),
    pings: new Map([['ping_1', {
      position: { x: 4, y: 5, z: 6 },
      title: 'New frame',
      titleEl: { textContent: 'New frame' },
      color: '#ff8800',
      leaving: false
    }]]),
    remoteFocus: new Map([['editor', {
      editing: 8,
      title: 'Updated title',
      color: '#00aaff'
    }]])
  };
  const layer = new AnnotationXRLayer(system);
  assert.deepEqual(layer.collectPresenceEntries(), [
    {
      key: 'create-cursor:creator',
      kind: 'create-cursor',
      position: { x: 4, y: 5, z: 6 },
      title: '',
      color: '#ff8800'
    },
    {
      key: 'create-title:creator',
      kind: 'create-title',
      position: { x: 4, y: 5, z: 6 },
      title: 'New frame',
      color: '#ff8800'
    },
    {
      key: 'edit:editor',
      kind: 'edit',
      position: annotation.position,
      title: 'Updated title',
      color: '#00aaff'
    }
  ]);
});

test('XR create presence clears stale streamed text when a remote draft becomes blank', () => {
  const layer = new AnnotationXRLayer({
    userPings: new Map([['creator', 'ping_1']]),
    pings: new Map([['ping_1', {
      position: { x: 0, y: 0, z: 0 },
      title: '',
      titleEl: { textContent: 'Stale title' },
      leaving: false
    }]])
  });
  assert.deepEqual(layer.collectPresenceEntries(), [{
    key: 'create-cursor:creator',
    kind: 'create-cursor',
    position: { x: 0, y: 0, z: 0 },
    title: '',
    color: layer._theme.accent
  }]);
});

test('XR controller hover exposes only the compact annotation title', () => {
  const annotation = { id: 5, title: 'Stern frame', notes: 'Longer notes stay closed', position: { x: 1, y: 2, z: 3 } };
  const layer = new AnnotationXRLayer({
    selection: [],
    annotations: new Map([[annotation.id, annotation]])
  });
  layer.hoveredIds.add(annotation.id);
  assert.deepEqual(layer.collectPresenceEntries(), [{
    key: 'hover:5',
    kind: 'hover',
    position: annotation.position,
    title: 'Stern frame',
    color: layer._theme.text
  }]);
});

test('XR remote selection uses the same participant highlight colour as desktop', () => {
  const annotation = { id: 4, title: 'Keel', notes: '', position: { x: 0, y: 0, z: 0 } };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 5);
  camera.updateMatrixWorld(true);
  const layer = new AnnotationXRLayer({
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    remoteFocus: new Map([['diver', { selected: [annotation.id], editing: null, color: '#ff6600' }]]),
    getCamera: () => camera
  });
  const model = new THREE.Group();
  model.add(layer.group);
  model.updateMatrixWorld(true);
  layer.rebuildMarkers([annotation]);
  layer.updateMarkerTransforms([annotation], 1 / 60);
  const actual = new THREE.Color();
  layer.markerHaloMesh.getColorAt(0, actual);
  assert.equal(actual.getHexString(), new THREE.Color('#ff6600').getHexString());
});

test('XR controller rays select a marker and trigger it again to close', () => {
  const annotation = { id: 7, title: 'Bow', notes: '', position: { x: 0, y: 0, z: -2 } };
  let pulseCount = 0;
  const system = {
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    select(ids) {
      this.selection = [...ids];
      return this.selection;
    }
  };
  const layer = new AnnotationXRLayer(system);
  layer.group.visible = true;
  layer.markerIds = [annotation.id];
  layer.markerMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.15, 8, 6),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.markerMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -2));
  layer.group.add(layer.markerMesh);
  layer.group.updateMatrixWorld(true);
  const controller = new THREE.Object3D();
  controller.updateMatrixWorld(true);
  const event = {
    inputSource: {
      gamepad: {
        hapticActuators: [{ pulse: () => { pulseCount += 1; return Promise.resolve(); } }]
      }
    }
  };

  assert.equal(layer.selectFromController(controller, event), true);
  assert.deepEqual(system.selection, [annotation.id]);
  assert.equal(controller.userData.belowjsAnnotationTrigger, true);
  assert.equal(layer.selectFromController(controller, event), true);
  assert.deepEqual(system.selection, []);
  assert.equal(pulseCount, 2);
});

test('XR annotation triggers do not also commit the measurement orb', () => {
  let measurementPlacements = 0;
  const controller = new THREE.Object3D();
  controller.userData.belowjsAnnotationTrigger = true;
  const measurement = Object.create(MeasurementSystem.prototype);
  measurement._vrDeleteStates = new Map();
  measurement.unifiedMeasurementPoints = [];
  measurement.measurementAvailable = true;
  measurement.measurementSystemEnabled = true;
  measurement._placeVRMeasurementPoint = () => { measurementPlacements += 1; };

  measurement._handleVRTriggerUp({ target: controller });
  assert.equal(measurementPlacements, 0);
  assert.equal(controller.userData.belowjsAnnotationTrigger, false);
});

test('XR panel Move arms the selected marker and only the nearby orb squeeze picks it up', () => {
  const annotation = { id: 5, title: 'Frame', notes: '', position: { x: 0, y: 0, z: 0 } };
  const controller = new THREE.Object3D();
  const system = {
    readOnly: false,
    selection: [annotation.id],
    annotations: new Map([[annotation.id, annotation]]),
    sortedAnnotations: () => [annotation],
    select(ids) { this.selection = [...ids]; },
    getVRPlacementPosition: (_controller, target) => target.set(0, 0, 0),
    setVRPlacementOrbVisible: () => true
  };
  const layer = new AnnotationXRLayer(system);
  const record = {
    controller, ray: layer.createControllerRay(), connected: true, rayFade: 0,
    gripMove: false, inputSource: null, lastMovePoint: null, press: null
  };

  assert.equal(layer.activatePanelAction('move', null), true);
  assert.equal(layer.authoring.state.mode, 'move');
  assert.equal(record.gripMove, false, 'panel action must not silently attach the marker to a ray controller');

  layer.onControllerSqueezeStart(record);
  assert.equal(record.gripMove, true, 'orb proximity plus squeeze should perform the pickup');
  assert.equal(layer._hiddenOrbController, controller);
});

test('XR squeeze directly picks up the pointed selected marker while its card is open', () => {
  const annotation = { id: 6, title: 'Frame', notes: '', position: { x: 0, y: 0, z: -3 } };
  const controller = new THREE.Object3D();
  const system = {
    readOnly: false,
    selection: [annotation.id],
    annotations: new Map([[annotation.id, annotation]]),
    sortedAnnotations: () => [annotation],
    select(ids) { this.selection = [...ids]; },
    getVRPlacementPosition: (_controller, target) => target.set(0, 0, -0.07),
    setVRPlacementOrbVisible: () => true
  };
  const layer = new AnnotationXRLayer(system);
  layer.getControllerTarget = () => ({ type: 'marker', annotationId: annotation.id });
  const record = {
    controller, ray: layer.createControllerRay(), connected: true, rayFade: 0,
    gripMove: false, inputSource: null, lastMovePoint: null, press: null
  };

  layer.onControllerSqueezeStart(record);

  assert.equal(record.gripMove, true);
  assert.equal(layer.authoring.state.mode, 'move');
  assert.deepEqual(record.pickupFrom, annotation.position);
});

test('XR hides the annotation card while its marker is being grabbed', () => {
  const annotation = { id: 6, title: 'Frame', notes: '', position: { x: 0, y: 0, z: -3 } };
  const system = {
    selection: [annotation.id],
    annotations: new Map([[annotation.id, annotation]])
  };
  const layer = new AnnotationXRLayer(system);
  const model = new THREE.Group();
  layer.panel = new THREE.Object3D();
  model.add(layer.group);
  layer.group.add(layer.panel);
  layer.controllers = [{ gripMove: true }];

  layer.updatePanel(1 / 90);

  assert.equal(layer.panel.parent, null,
    'the card should reopen once at the final point, not travel with the grabbed marker');
});

test('XR armed Move accepts a ray squeeze and eases the marker into the controller orb', () => {
  const annotation = { id: 15, title: 'Frame', notes: '', position: { x: 0, y: 0, z: -2 } };
  const controller = new THREE.Object3D();
  controller.updateMatrixWorld(true);
  const system = {
    readOnly: false,
    selection: [annotation.id],
    annotations: new Map([[annotation.id, annotation]]),
    sortedAnnotations: () => [annotation],
    select(ids) { this.selection = [...ids]; },
    getVRPlacementPosition: (_controller, target) => target.set(0, 0, -0.07),
    worldPositionToModel: (point) => ({ x: point.x, y: point.y, z: point.z }),
    setVRPlacementOrbVisible: () => true
  };
  const layer = new AnnotationXRLayer(system);
  layer.group.visible = true;
  layer.markerIds = [annotation.id];
  layer.markerHitMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.2, 8, 6),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.markerHitMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -2));
  layer.group.add(layer.markerHitMesh);
  layer.group.updateMatrixWorld(true);
  const record = {
    controller, ray: layer.createControllerRay(), connected: true, rayFade: 0,
    gripMove: false, inputSource: null, lastMovePoint: null, press: null
  };

  layer.activatePanelAction('move', null);
  layer.onControllerSqueezeStart(record);

  assert.equal(record.gripMove, true, 'explicit Move should permit the selected ray target at a distance');
  assert.deepEqual(record.pickupFrom, annotation.position);
  record.gripStartedAt = performance.now() - 110;
  layer.controllers = [record];
  layer.updateControllerInteractions();
  assert.ok(layer.authoring.state.previewPosition.z < -0.07);
  assert.ok(layer.authoring.state.previewPosition.z > -2, 'pickup should visibly travel toward the orb');
});

test('XR creation hold previews the next dense number at the placement orb', () => {
  const controller = new THREE.Object3D();
  const system = {
    readOnly: false,
    annotations: new Map([
      [1, { id: 1, title: 'Bow', collapsed: false, position: { x: 0, y: 0, z: 0 } }],
      [2, { id: 2, title: 'Hidden number', collapsed: true, position: { x: 1, y: 0, z: 0 } }]
    ]),
    sortedAnnotations() { return [...this.annotations.values()]; },
    getVRPlacementPosition: (_controller, target) => target.set(0.1, 0.2, 0.3),
    worldPositionToModel: (point) => ({ x: point.x, y: point.y, z: point.z })
  };
  const layer = new AnnotationXRLayer(system);
  let drawn = null;
  layer.toolPreview = new THREE.Object3D();
  layer.drawToolPreview = (_sprite, number, progress) => { drawn = { number, progress }; };
  layer.controllers = [{
    controller,
    hoveredTarget: null,
    press: { target: null, startedAt: performance.now() - 580, longFired: false }
  }];

  const previousDocument = globalThis.document;
  globalThis.document = {};
  try {
    layer.updateToolPreview();
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }

  assert.equal(drawn.number, 2, 'collapsed annotations must not consume the shared spoken marker number');
  assert.ok(drawn.progress > 0.4 && drawn.progress < 0.7);
  assert.deepEqual(layer.toolPreview.position.toArray(), [0.1, 0.2, 0.3]);
  assert.equal(layer.toolPreview.visible, true);
});

test('XR creation hold stays quiet through the intent delay', () => {
  const controller = new THREE.Object3D();
  const layer = new AnnotationXRLayer({
    readOnly: false,
    sortedAnnotations: () => [],
    getVRPlacementPosition: (_controller, target) => target.set(0, 0, -0.07),
    worldPositionToModel: (point) => ({ x: point.x, y: point.y, z: point.z })
  });
  layer.toolPreview = new THREE.Object3D();
  layer.toolPreview.visible = true;
  layer.controllers = [{
    controller,
    hoveredTarget: null,
    press: { target: null, startedAt: performance.now() - 100, longFired: false }
  }];
  const previousDocument = globalThis.document;
  globalThis.document = {};
  try {
    layer.updateToolPreview();
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
  assert.equal(layer.toolPreview.visible, false);
});

test('VR measurement-point deletion takes precedence over annotation creation hold', () => {
  const controller = new THREE.Object3D();
  let beganCreate = false;
  const layer = new AnnotationXRLayer({
    readOnly: false,
    isVRMeasurementTriggerActive: (received) => received === controller,
    getVRPlacementPosition: (_controller, target) => target.set(0, 0, -0.07),
    worldPositionToModel: (point) => ({ x: point.x, y: point.y, z: point.z })
  });
  layer.authoring.beginCreate = () => { beganCreate = true; return true; };
  const record = {
    controller,
    inputSource: null,
    press: {
      target: null, startedAt: performance.now() - 1200,
      longFired: false, tick: 0, progress: 0
    }
  };
  layer.controllers = [record];
  layer.toolPreview = new THREE.Object3D();
  layer.toolPreview.visible = true;

  layer.updateHeldAction(record, performance.now());

  const previousDocument = globalThis.document;
  globalThis.document = {};
  try {
    layer.updateToolPreview();
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }

  assert.equal(beganCreate, false);
  assert.equal(record.press.creationBlocked, true);
  assert.equal(record.press.progress, 0, 'annotation hold UI should also stay out of the way');
  assert.equal(layer.toolPreview.visible, false, 'annotation creation marker must stay hidden');
});

test('VR locomotion blocks drive-by annotation creation until a fresh trigger press', () => {
  const controller = new THREE.Object3D();
  let moving = true;
  let beganCreate = false;
  const layer = new AnnotationXRLayer({
    readOnly: false,
    isVRLocomotionIntent: () => moving,
    getVRPlacementPosition: (_controller, target) => target.set(0, 0, -0.07),
    worldPositionToModel: (point) => ({ x: point.x, y: point.y, z: point.z })
  });
  layer.authoring.beginCreate = () => { beganCreate = true; return true; };
  const record = {
    controller,
    inputSource: null,
    press: {
      target: null, startedAt: performance.now() - 1200,
      longFired: false, creationBlocked: false, tick: 0, progress: 0
    }
  };

  layer.updateHeldAction(record, performance.now());
  moving = false;
  layer.updateHeldAction(record, performance.now() + 1000);

  assert.equal(beganCreate, false);
  assert.equal(record.press.creationBlocked, true,
    'stopping while still held must not turn locomotion into a create gesture');
});

test('AR manipulation pinches cannot become annotation creation holds', () => {
  const controller = new THREE.Object3D();
  let beganCreate = false;
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.readOnly = false;
  system.viewer = {
    belowViewer: {
      arManager: {
        handTracking: {
          hand1: { userData: { pinch: true } },
          hand2: { userData: { pinch: false } },
          dragging: false,
          scaling: false,
          rotating: false
        }
      }
    }
  };
  system.getVRPlacementPosition = (_controller, target) => target.set(0, 0, -0.07);
  system.worldPositionToModel = (point) => ({ x: point.x, y: point.y, z: point.z });
  const layer = new AnnotationXRLayer(system);
  layer.authoring.beginCreate = () => { beganCreate = true; return true; };
  const record = {
    controller,
    inputSource: null,
    gripMove: false,
    press: {
      target: null, startedAt: performance.now() - 1200,
      longFired: false, creationBlocked: false, tick: 0, progress: 0
    }
  };

  layer.updateHeldAction(record, performance.now());
  system.viewer.belowViewer.arManager.handTracking.hand1.userData.pinch = false;
  layer.updateHeldAction(record, performance.now() + 1000);

  assert.equal(beganCreate, false);
  assert.equal(record.press.creationBlocked, true,
    'releasing an AR model grab must still require a fresh press before creating');
});

test('XR system keyboard focus is consumed once on trigger release', () => {
  const layer = new AnnotationXRLayer({});
  let focused = null;
  layer.focusNativeEditor = (field) => { focused = field; };
  const record = {
    controller: new THREE.Object3D(),
    inputSource: null,
    press: { longFired: true },
    focusEditorOnSelect: 'title'
  };

  layer.onControllerSelectEnd(record);
  assert.equal(focused, 'title', 'trigger release should open the populated native field');
  assert.equal(record.focusEditorOnSelect, null);
  focused = null;
  layer.onControllerSelect(record);
  assert.equal(focused, null, 'a later select callback must not reopen the keyboard');
});

test('XR Edit lets the user choose a field before opening the Quest keyboard', () => {
  const annotation = { id: 3, title: 'Main mast step', notes: 'Frame', position: { x: 0, y: 0, z: 0 } };
  const system = {
    readOnly: false,
    selection: [annotation.id],
    annotations: new Map([[annotation.id, annotation]]),
    remoteEditorOf: () => null,
    select(ids) { this.selection = [...ids]; },
    beginXREditDraft: () => {},
    endXREditDraft: () => {}
  };
  const layer = new AnnotationXRLayer(system);
  let focused = null;
  layer.focusNativeEditor = (field) => { focused = field; };
  const record = {
    controller: new THREE.Object3D(), inputSource: null, focusEditorOnSelect: null
  };

  assert.equal(layer.activatePanelAction('edit', null, record), true);
  assert.equal(layer.authoring.state.mode, 'edit');
  assert.equal(record.focusEditorOnSelect, 'title');
  assert.equal(focused, null);
  layer.focusPendingNativeEditor(record);
  assert.equal(focused, 'title');
  assert.equal(layer.activatePanelAction('field-notes', null, record), true);
  assert.equal(record.focusEditorOnSelect, 'notes');
  layer.focusPendingNativeEditor(record);
  assert.equal(focused, 'notes');
});

test('XR text focus selects the populated field for explicit Quest replacement', () => {
  let valueAtFocus = null;
  let selected = false;
  const title = {
    value: 'Main mast step',
    focus() { valueAtFocus = this.value; },
    select() { selected = true; }
  };
  const layer = new AnnotationXRLayer({});
  layer.nativeEditor = { title, notes: title };
  layer.syncNativeEditor = () => {};

  layer.focusNativeEditor('title');

  assert.equal(valueAtFocus, 'Main mast step', 'Quest keyboard should receive and display the existing title');
  assert.equal(title.value, 'Main mast step');
  assert.equal(selected, true, 'the whole value should visibly present as the replacement target');
});

test('XR finished creation cards use the explicit open-panel id when selection reconciles', () => {
  const annotation = {
    id: 12, title: 'Main mast step', notes: '', position: { x: 1, y: 2, z: 3 }
  };
  const layer = new AnnotationXRLayer({
    openPanelFor: annotation.id,
    selection: [],
    annotations: new Map([[annotation.id, annotation]])
  });

  assert.deepEqual(layer.panelState(), { mode: 'view', annotation });
});

test('XR system keyboard streams input and commits a titled draft when Done blurs it', async () => {
  const previousDocument = globalThis.document;
  const host = { appendChild: () => {} };
  const makeInput = () => ({
    style: {},
    value: '',
    listeners: new Map(),
    addEventListener(type, listener) { this.listeners.set(type, listener); },
    focus() { fakeDocument.activeElement = this; },
    select() {}
  });
  const title = makeInput();
  const notes = makeInput();
  const editor = {
    style: {},
    innerHTML: '',
    querySelector: (selector) => selector === 'input' ? title : notes,
    remove: () => {}
  };
  const fakeDocument = {
    activeElement: null,
    body: host,
    createElement: () => editor
  };
  globalThis.document = fakeDocument;
  const previews = [];
  let created = null;
  const system = {
    readOnly: false,
    container: host,
    selection: [],
    annotations: new Map(),
    select(ids) { this.selection = [...ids]; },
    updateXRCreateDraft: (position, value) => previews.push({ position, value }),
    endXRCreateDraft: () => {},
    create(input) { created = input; return { id: 9, ...input }; }
  };
  try {
    const layer = new AnnotationXRLayer(system);
    layer.updatePanel = () => {};
    layer.authoring.state = {
      mode: 'create', position: { x: 1, y: 2, z: 3 }, title: '', notes: '', field: 'title'
    };
    layer.createNativeEditor();
    fakeDocument.activeElement = title;
    title.value = 'Main mast step';
    title.listeners.get('input')({ currentTarget: title });
    assert.equal(previews.at(-1).value, 'Main mast step');

    fakeDocument.activeElement = null;
    title.listeners.get('blur')();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(created.title, 'Main mast step');
    assert.deepEqual(system.selection, [9]);
    assert.equal(layer.authoring.state.mode, 'idle');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('XR field replacement uses Quest values without touching the other field', () => {
  const previousDocument = globalThis.document;
  const host = { appendChild: () => {} };
  const makeInput = () => ({
    style: {},
    value: '',
    listeners: new Map(),
    selectionStart: 0,
    selectionEnd: 0,
    addEventListener(type, listener) { this.listeners.set(type, listener); },
    focus() { fakeDocument.activeElement = this; },
    blur() {
      if (fakeDocument.activeElement === this) fakeDocument.activeElement = null;
      this.listeners.get('blur')?.({ currentTarget: this });
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
  });
  const title = makeInput();
  const notes = makeInput();
  const editor = {
    style: {},
    innerHTML: '',
    querySelector: (selector) => selector === 'input' ? title : notes,
    remove: () => {}
  };
  const fakeDocument = {
    activeElement: null,
    body: host,
    createElement: () => editor
  };
  globalThis.document = fakeDocument;
  try {
    const annotation = {
      id: 4, title: 'Main mast step', notes: 'Old note', position: { x: 0, y: 0, z: 0 }
    };
    const system = {
      readOnly: false,
      container: host,
      selection: [annotation.id],
      annotations: new Map([[annotation.id, annotation]]),
      updateXREditDraft: () => {}
    };
    const layer = new AnnotationXRLayer(system);
    layer.updatePanel = () => {};
    layer.authoring.state = {
      mode: 'edit', annotationId: annotation.id,
      title: annotation.title, notes: annotation.notes, field: 'title'
    };
    layer.syncNativeEditor();
    fakeDocument.activeElement = title;
    title.value = '';

    layer.focusNativeEditor('notes');
    // Meta's first value is the replacement. BelowJS accepts it directly and
    // never lets the inactive title field contaminate Notes.
    notes.value = 'X';
    notes.listeners.get('input')({ currentTarget: notes });

    assert.equal(fakeDocument.activeElement, notes);
    assert.equal(layer.authoring.state.title, 'Main mast step');
    assert.equal(notes.value, 'X');
    assert.equal(layer.authoring.state.notes, 'X');
    notes.value = 'XY';
    notes.listeners.get('input')({ currentTarget: notes });
    assert.equal(notes.value, 'XY');
    assert.equal(layer.authoring.state.notes, 'XY');
    fakeDocument.activeElement = null;
    layer.syncNativeEditor();
    assert.equal(notes.value, 'XY',
      'render updates must not write into Meta\'s live keyboard field');

    layer.focusNativeEditor('title');
    title.value = '';
    title.listeners.get('input')({ currentTarget: title });
    assert.equal(layer.authoring.state.title, '',
      'Backspace on the selected value should clear it for replacement');
    assert.equal(title.value, '', 'BelowJS must not mutate the focused Quest field');
    layer.disposeNativeEditor();
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('XR annotation rays fade in only while a marker is targeted', () => {
  const annotation = { id: 3, title: 'Stern', notes: '', position: { x: 0, y: 0, z: -2 } };
  const system = { selection: [], annotations: new Map([[annotation.id, annotation]]) };
  const layer = new AnnotationXRLayer(system);
  layer.group.visible = true;
  layer.markerIds = [annotation.id];
  layer.markerMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.15, 8, 6),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.markerMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -2));
  layer.group.add(layer.markerMesh);
  layer.group.updateMatrixWorld(true);
  const controller = new THREE.Object3D();
  controller.updateMatrixWorld(true);
  const ray = layer.createControllerRay();
  layer.controllers = [{ controller, ray, connected: true, rayFade: 0 }];

  layer.updateControllerInteractions();
  assert.equal(ray.visible, true);
  assert.ok(ray.material.opacity > 0);
  assert.equal(ray.material.color.getHex(), 0xf4fbff);
  assert.equal(ray.userData.reticle.visible, true);
  assert.ok(ray.userData.reticle.material.opacity > ray.material.opacity);
  assert.deepEqual([...layer.hoveredIds], [annotation.id]);

  controller.rotation.y = Math.PI;
  controller.updateMatrixWorld(true);
  for (let index = 0; index < 24; index += 1) layer.updateControllerInteractions();
  assert.equal(ray.visible, false);
  assert.deepEqual([...layer.hoveredIds], []);
});

test('XR annotation targeting gives one light haptic tick per acquired marker', () => {
  const annotation = { id: 4, title: 'Frame', notes: '', position: { x: 0, y: 0, z: -2 } };
  let pulseCount = 0;
  const layer = new AnnotationXRLayer({ selection: [], annotations: new Map([[annotation.id, annotation]]) });
  layer.group.visible = true;
  layer.markerIds = [annotation.id];
  layer.markerHitMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.2, 8, 6),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.markerHitMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -2));
  layer.group.add(layer.markerHitMesh);
  layer.group.updateMatrixWorld(true);
  const controller = new THREE.Object3D();
  controller.updateMatrixWorld(true);
  const ray = layer.createControllerRay();
  layer.controllers = [{
    controller,
    ray,
    connected: true,
    hoveredId: undefined,
    rayFade: 0,
    inputSource: {
      gamepad: {
        hapticActuators: [{ pulse: () => { pulseCount += 1; return Promise.resolve(); } }]
      }
    }
  }];

  layer.updateControllerInteractions();
  layer.updateControllerInteractions();
  assert.equal(pulseCount, 1, 'holding on one marker should not buzz repeatedly');

  controller.rotation.y = Math.PI;
  controller.updateMatrixWorld(true);
  layer.updateControllerInteractions();
  controller.rotation.y = 0;
  controller.updateMatrixWorld(true);
  layer.updateControllerInteractions();
  assert.equal(pulseCount, 2, 'reacquiring the marker should give another light tick');
});

test('XR marker size stays readable under non-identity model scale', () => {
  const annotation = { id: 1, title: 'Keel', notes: '', position: { x: 0, y: 0, z: 0 } };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 10);
  camera.updateMatrixWorld(true);
  const model = new THREE.Group();
  model.scale.set(3, 2, 4);
  const system = {
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    getCamera: () => camera
  };
  const layer = new AnnotationXRLayer(system);
  model.add(layer.group);
  model.updateMatrixWorld(true);
  layer.markerMesh = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.markerHaloMesh = new THREE.InstancedMesh(
    new THREE.RingGeometry(1.08, 1.32, 16),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.group.add(layer.markerMesh, layer.markerHaloMesh);
  layer.updateMarkerTransforms([annotation]);

  const matrix = new THREE.Matrix4();
  const localScale = new THREE.Vector3();
  layer.markerMesh.getMatrixAt(0, matrix);
  matrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), localScale);
  assert.ok(Math.abs(localScale.x * 3 - 0.3) < 2e-8);
  assert.ok(Math.abs(localScale.y * 2 - 0.3) < 2e-8);
  assert.ok(Math.abs(localScale.z * 4 - 0.3) < 2e-8);
});

test('XR canvas labels replace resized GPU textures instead of retaining old-width pixels', () => {
  let disposed = false;
  const oldTexture = { dispose() { disposed = true; } };
  const replacement = { replacement: true };
  const layer = new AnnotationXRLayer({});
  layer.createUiCanvasTexture = () => replacement;
  const material = { uniforms: { presenceMap: { value: oldTexture } } };

  layer.updateUiCanvasTexture(material, 'presenceMap', { width: 200, height: 100 }, true);

  assert.equal(disposed, true);
  assert.equal(material.uniforms.presenceMap.value, replacement);
});

test('XR UI canvas textures keep small Quest text crisp without reduced mip levels', () => {
  const layer = new AnnotationXRLayer({});
  const texture = layer.createUiCanvasTexture({});
  assert.equal(texture.minFilter, THREE.LinearFilter);
  assert.equal(texture.generateMipmaps, false);
  texture.dispose();
});

test('BelowViewer resolves XR camera, then updates integrations before projecting UI', () => {
  const calls = [];
  let animate;
  const camera = new THREE.PerspectiveCamera();
  const viewer = Object.create(BelowViewer.prototype);
  viewer.renderer = {
    xr: {
      isPresenting: true,
      cameraAutoUpdate: true,
      updateCamera(received) {
        assert.equal(received, camera);
        calls.push('xr-camera');
      },
      getSession: () => null
    },
    setAnimationLoop(callback) { animate = callback; },
    render() { calls.push('render'); }
  };
  viewer.sceneManager = { scene: new THREE.Scene() };
  viewer.cameraManager = { camera, update() { calls.push('camera-manager'); } };
  viewer.emit = (event) => {
    if (event === 'before-render' || event === 'before-render-ui') calls.push(event);
  };
  viewer.skipRenderDuringLoad = false;
  viewer.stereoEnabled = false;
  viewer.tilesetLoader = null;
  viewer.vrManager = null;
  viewer.arManager = null;
  viewer.perfMonitor = null;

  viewer.startRenderLoop();
  animate(16);

  assert.deepEqual(calls, ['camera-manager', 'xr-camera', 'before-render', 'before-render-ui', 'render']);
});

test('XR marker transforms use the live headset camera and lift targets off the model surface', () => {
  const annotation = { id: 1, title: 'Frame', notes: '', position: { x: 0, y: 0, z: 0 } };
  const baseCamera = new THREE.PerspectiveCamera();
  baseCamera.position.set(0, 0, -10);
  baseCamera.updateMatrixWorld(true);
  const headsetCamera = new THREE.PerspectiveCamera();
  headsetCamera.position.set(0, 0, 10);
  headsetCamera.rotation.set(0.15, -0.25, 0.05);
  headsetCamera.updateMatrixWorld(true);
  const system = {
    selection: [],
    annotations: new Map([[annotation.id, annotation]]),
    getCamera: () => baseCamera,
    getRenderer: () => ({
      xr: { isPresenting: true, getCamera: () => headsetCamera }
    })
  };
  const layer = new AnnotationXRLayer(system);
  const model = new THREE.Group();
  model.add(layer.group);
  layer.markerMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial(), 1);
  layer.markerHaloMesh = new THREE.InstancedMesh(new THREE.RingGeometry(1, 1.2, 12), new THREE.MeshBasicMaterial(), 1);
  layer.markerHitMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial(), 1);
  layer.group.add(layer.markerMesh, layer.markerHaloMesh, layer.markerHitMesh);
  model.updateMatrixWorld(true);

  layer.updateMarkerTransforms([annotation]);

  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const markerScale = new THREE.Vector3();
  layer.markerMesh.getMatrixAt(0, matrix);
  matrix.decompose(position, quaternion, markerScale);
  assert.ok(position.z > 0.05, 'marker should lift toward the live headset camera');
  assert.ok(1 - Math.abs(quaternion.dot(new THREE.Quaternion())) < 1e-9, 'shader owns per-eye billboard rotation');
  layer.markerHitMesh.getMatrixAt(0, matrix);
  const hitScale = new THREE.Vector3();
  matrix.decompose(position, quaternion, hitScale);
  assert.ok(position.z > 0.05, 'controller target should follow the lifted marker');
  assert.ok(Math.abs(hitScale.x / markerScale.x - 1.5) < 1e-5,
    'controller target should be exactly 1.5x the visible marker');
});

test('XR marker sync refreshes transforms before controller hit-testing', () => {
  const system = {
    annotationsVisible: true,
    annotations: new Map(),
    sortedAnnotations: () => [],
    getRenderer: () => ({ xr: { isPresenting: true } }),
    getModelRoot: () => model
  };
  const model = new THREE.Group();
  const layer = new AnnotationXRLayer(system);
  layer.attach = () => { layer.group.parent = model; };
  layer.group.parent = model;
  const calls = [];
  layer.updateMarkerTransforms = () => calls.push('transforms');
  layer.updateControllerInteractions = () => calls.push('interactions');
  layer.updatePanel = () => calls.push('panel');
  layer.sync();
  assert.deepEqual(calls, ['transforms', 'interactions', 'panel']);
});

test('XR controller interaction remains active when it bound after the controller connected', () => {
  const annotation = { id: 9, title: 'Late controller', notes: '', position: { x: 0, y: 0, z: -2 } };
  const layer = new AnnotationXRLayer({ selection: [], annotations: new Map([[annotation.id, annotation]]) });
  layer.group.visible = true;
  layer.markerIds = [annotation.id];
  layer.markerHitMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.22, 8, 6),
    new THREE.MeshBasicMaterial(),
    1
  );
  layer.markerHitMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -2));
  layer.group.add(layer.markerHitMesh);
  layer.group.updateMatrixWorld(true);
  const controller = new THREE.Object3D();
  controller.visible = true;
  controller.updateMatrixWorld(true);
  const ray = layer.createControllerRay();
  layer.controllers = [{ controller, ray, connected: false, rayFade: 0 }];

  layer.updateControllerInteractions();

  assert.equal(ray.visible, true);
  assert.deepEqual([...layer.hoveredIds], [annotation.id]);
});

test('legacy documents without coordinate_space convert from world space on load', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  const model = new THREE.Group();
  model.position.set(10, 0, 0);
  model.updateWorldMatrix(true, false);
  const converted = system.convertDocumentToModelSpace({
    format: 'belowjs-annotations',
    version: 1,
    layer: { name: 'Legacy' },
    annotations: [{ title: 'Old point', position: { x: 10, y: 0, z: 0 } }],
  }, model);
  assert.equal(converted.layer.coordinate_space, 'model');
  assert.deepEqual(converted.annotations[0].position, { x: 0, y: 0, z: 0 });
});

test('a late annotation source for a previous model never clears the current model', async () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system._loadGeneration = 0;
  system.adapter = null;
  system.overlayEl = null;
  system.xrLayer = { attach: () => {}, cancelAuthoring: () => {} };
  system.setAnnotationsVisible = () => {};
  let clears = 0;
  system.clear = () => { clears += 1; };
  system.emit = () => {};
  system.loadStaticData = (document) => ({ document, warnings: [] });
  system.getDocument = () => fixture;
  let resolveFirst;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise((resolve) => { resolveFirst = resolve; });
  try {
    system.prepareModel('first', { annotations: '/first.annotations.json' });
    const firstActivation = system.activateModel('first', new THREE.Group(), {});
    system.prepareModel('second', { annotations: { ...fixture, layer: { name: 'Second' } } });
    await system.activateModel('second', new THREE.Group(), {});
    resolveFirst({ ok: true, json: async () => fixture });
    await firstActivation;
    assert.equal(clears, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('reloading the same model keeps in-memory annotation edits', async () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system._loadGeneration = 0;
  system.adapter = null;
  system.overlayEl = null;
  system.scaleBars = new Map();
  system.xrLayer = { attach: () => {}, cancelAuthoring: () => {} };
  system.setAnnotationsVisible = () => {};
  system.clear = () => {};
  system.emit = () => {};
  const edited = { ...fixture, layer: { name: 'Edited', coordinate_space: 'model' } };
  system.sortedAnnotations = () => edited.annotations;
  system.getDocument = () => edited;
  const loaded = [];
  system.loadStaticData = (document) => { loaded.push(document.layer.name); return { document, warnings: [] }; };
  system._activeModelKey = 'wreck';
  system._activeModelUrl = '/wreck.glb';
  system._modelReady = true;
  system.prepareModel('wreck', { url: '/wreck.glb', annotations: { ...fixture, layer: { name: 'Original' } } });
  await system.activateModel('wreck', new THREE.Group(), {});
  assert.deepEqual(loaded, ['Edited']);

  system._modelReady = true;
  system.prepareModel('wreck', { url: '/other.glb' });
  await system.activateModel('wreck', new THREE.Group(), {});
  assert.deepEqual(loaded, ['Edited'], 'a different model under the same key starts empty');
});

test('AR sessions show annotations read-only', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.readOnly = false;
  system.viewer = { belowViewer: { arManager: { isActive: () => true } } };
  const layer = new AnnotationXRLayer(system);
  assert.equal(layer.canAuthor, false);
  system.viewer.belowViewer.arManager.isActive = () => false;
  assert.equal(layer.canAuthor, true);
});

test('ending the XR session cancels in-progress authoring', () => {
  const listeners = {};
  const renderer = {
    xr: {
      addEventListener: (type, fn) => { listeners[type] = fn; },
      removeEventListener: () => {},
      getController: () => null,
      getSession: () => null,
    },
  };
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.readOnly = false;
  system.getRenderer = () => renderer;
  const layer = new AnnotationXRLayer(system);
  let cancelled = 0;
  layer.cancelAuthoring = () => { cancelled += 1; };
  layer.bindControllers();
  listeners.sessionstart({ type: 'sessionstart' });
  assert.equal(cancelled, 0, 'entering VR keeps authoring available');
  listeners.sessionend({ type: 'sessionend' });
  assert.equal(cancelled, 1);
});

test('built-in UI edits emit annotation-changed without an adapter', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.adapter = null;
  system.readOnly = false;
  system.annotations = new Map([[1, { id: 1, title: 'Bow', position: { x: 0, y: 0, z: 0 } }]]);
  system.upsertAnnotation = (annotation) => system.annotations.set(annotation.id, annotation);
  const events = [];
  system.emit = (name, data) => events.push([name, data.action]);
  system.sendOperation({ action: 'update', annotationId: 1, changes: { title: 'Stem' } });
  system.sendOperation({ action: 'move', annotationId: 1, position: { x: 1, y: 0, z: 0 }, preview: true });
  system.sendOperation({ action: 'move', annotationId: 1, position: { x: 1, y: 0, z: 0 }, preview: false });
  system.sendOperation({ action: 'ping', position: { x: 0, y: 0, z: 0 } }, { quiet: true });
  assert.deepEqual(events, [['annotation-changed', 'update'], ['annotation-changed', 'move']]);
});

test('public update with a position keeps the other changed fields', () => {
  const system = Object.create(AnnotationDesktopLayer.prototype);
  system.readOnly = false;
  system.annotations = new Map([[1, { id: 1, title: 'Bow', notes: '', position: { x: 0, y: 0, z: 0 } }]]);
  system.pendingOperations = new Map();
  const sent = [];
  system.adapter = { send: (payload) => { sent.push(payload); return true; } };
  system.upsertAnnotation = (annotation) => system.annotations.set(annotation.id, annotation);
  system.emit = () => {};
  const updated = system.update(1, { title: 'Stern', notes: 'Rudder post', position: { x: 2, y: 1, z: 0 } });
  assert.equal(updated.title, 'Stern');
  assert.equal(updated.notes, 'Rudder post');
  assert.deepEqual(updated.position, { x: 2, y: 1, z: 0 });
  assert.deepEqual(system.annotations.get(1), updated);
  assert.deepEqual(sent.map((op) => op.action), ['move', 'update']);
  assert.deepEqual(sent[1].changes, { title: 'Stern', notes: 'Rudder post' });
  assert.equal(system.update(1, { title: 'Nope', position: { x: Number.NaN, y: 0, z: 0 } }), null);
  assert.equal(system.annotations.get(1).title, 'Stern');
});
