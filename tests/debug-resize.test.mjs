import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../src/core/Scene.js';
import { DebugCommands } from '../src/core/DebugCommands.js';
import { BelowViewer } from '../src/core/BelowViewer.js';
import { ModelViewer } from '../src/viewers/ModelViewer.js';

test('scene background helper updates and reports the live colour', () => {
  const previousWindow = globalThis.window;
  globalThis.window = {};

  try {
    const sceneManager = new Scene({ background: { type: 'color', value: '#001122' } });
    DebugCommands.init({ sceneManager });

    const changed = globalThis.window.scene.setBackground('#123456');
    assert.equal(changed.color, '#123456');
    assert.equal(sceneManager.scene.background.getHexString(), '123456');
    assert.equal(sceneManager.config.background.value, '#123456');

    const current = globalThis.window.scene.setBackground();
    assert.equal(current.color, '#123456');
  } finally {
    DebugCommands.cleanup();
    globalThis.window = previousWindow;
  }
});

test('camera stereo helper enables by default and has a separate status getter', () => {
  const previousWindow = globalThis.window;
  globalThis.window = {};

  try {
    const viewer = {
      stereoEnabled: false,
      stereoMode: 'sbs',
      stereoEyeSeparation: 0.064,
      setStereoEnabled(enabled) {
        this.stereoEnabled = enabled === true;
        return this.getStereoSettings();
      },
      setStereoEyeSeparation(value) {
        this.stereoEyeSeparation = value;
        return this.getStereoSettings();
      },
      getStereoSettings() {
        return {
          enabled: this.stereoEnabled,
          mode: this.stereoMode,
          eyeSeparation: this.stereoEyeSeparation
        };
      }
    };
    DebugCommands.init(viewer);

    assert.equal(globalThis.window.camera.setStereo().enabled, true);
    assert.equal(globalThis.window.camera.getStereo().enabled, true);
    assert.equal(globalThis.window.camera.setStereo(false).enabled, false);
  } finally {
    DebugCommands.cleanup();
    globalThis.window = previousWindow;
  }
});

test('BelowViewer stereo returns to perspective and publishes its shared state', () => {
  const viewer = Object.create(BelowViewer.prototype);
  viewer.events = {};
  viewer.stereoEnabled = false;
  viewer.stereoMode = 'sbs';
  viewer.stereoEyeSeparation = 0.064;
  viewer.cameraManager = { camera: { isOrthographicCamera: true } };
  viewer.setPerspectiveCamera = () => {
    viewer.cameraManager.camera = { isPerspectiveCamera: true };
    viewer.changedProjection = true;
  };
  viewer.initStereo = () => { viewer.initializedStereo = true; };

  let event = null;
  viewer.on('stereo-changed', (settings) => { event = settings; });
  const settings = viewer.setStereoEnabled(true);

  assert.equal(viewer.changedProjection, true);
  assert.equal(viewer.initializedStereo, true);
  assert.deepEqual(settings, { enabled: true, mode: 'sbs', eyeSeparation: 0.064 });
  assert.deepEqual(event, settings);
});

test('SBS stereo uses half of the base camera aspect for each eye', () => {
  const viewer = Object.create(BelowViewer.prototype);
  const baseCamera = {};
  const viewports = [];
  viewer.stereoCamera = {
    aspect: 1,
    cameraL: {},
    cameraR: {},
    update(camera) { this.updatedWith = camera; }
  };
  viewer.renderer = {
    getSize(target) { return target.set(1001, 500); },
    setScissorTest() {},
    setViewport(...args) { viewports.push(args); },
    setScissor() {},
    render() {}
  };
  viewer.sceneManager = { scene: {} };
  viewer.cameraManager = { camera: baseCamera };

  viewer.renderSbsStereo();

  assert.equal(viewer.stereoCamera.aspect, 500 / 1001);
  assert.equal(viewer.stereoCamera.updatedWith, baseCamera);
  assert.deepEqual(viewports[0], [0, 0, 500, 500]);
  assert.deepEqual(viewports[1], [500, 0, 501, 500]);
});

test('ModelViewer stereo pointer rays use the same half-width aspect multiplier', () => {
  const stereoCamera = {
    aspect: 1,
    cameraL: { name: 'left' },
    cameraR: { name: 'right' },
    update() {}
  };
  const viewer = Object.create(ModelViewer.prototype);
  viewer.belowViewer = {
    renderer: {
      xr: { isPresenting: false },
      domElement: {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 500 })
      }
    },
    cameraManager: { getCamera: () => ({}) },
    getStereoSettings: () => ({ enabled: true, mode: 'sbs' }),
    stereoCamera
  };

  const hit = viewer.getPointerRaycastInfo({ clientX: 750, clientY: 250 });
  assert.equal(stereoCamera.aspect, 0.5);
  assert.equal(hit.camera, stereoCamera.cameraR);
  assert.equal(hit.mouse.x, 0);
});

test('BelowViewer observes its container and resizes after layout changes', () => {
  const previousWindow = globalThis.window;
  const windowListeners = new Map();
  let observer = null;

  globalThis.window = {
    addEventListener(type, listener) { windowListeners.set(type, listener); },
    removeEventListener(type, listener) {
      if (windowListeners.get(type) === listener) windowListeners.delete(type);
    },
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.disconnected = false;
        observer = this;
      }
      observe(target) { this.target = target; }
      disconnect() { this.disconnected = true; }
    }
  };

  try {
    const viewer = Object.create(BelowViewer.prototype);
    viewer.container = { clientWidth: 640, clientHeight: 360 };
    viewer.isInitialized = true;
    viewer.renderer = {
      xr: { isPresenting: false },
      setSize(width, height) { this.size = [width, height]; }
    };
    viewer.cameraManager = {
      on() {},
      setSize(width, height) { this.size = [width, height]; }
    };
    viewer.tilesetLoader = { updateResolution() { this.updated = true; } };
    viewer.emit = (event, value) => { viewer.lastEvent = { event, value }; };
    viewer._boundOnWindowResize = null;
    viewer._containerResizeObserver = null;

    viewer.setupEventListeners();
    assert.equal(observer.target, viewer.container);

    viewer.container.clientWidth = 960;
    viewer.container.clientHeight = 540;
    observer.callback();

    assert.deepEqual(viewer.renderer.size, [960, 540]);
    assert.deepEqual(viewer.cameraManager.size, [960, 540]);
    assert.equal(viewer.tilesetLoader.updated, true);
    assert.deepEqual(viewer.lastEvent, {
      event: 'resize',
      value: { width: 960, height: 540 }
    });

    observer.disconnect();
    globalThis.window.removeEventListener('resize', viewer._boundOnWindowResize);
    assert.equal(observer.disconnected, true);
    assert.equal(windowListeners.has('resize'), false);
  } finally {
    globalThis.window = previousWindow;
  }
});
