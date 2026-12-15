import * as THREE from 'three';
import { AnnotationXRAuthoring } from './AnnotationXRAuthoring.js';

const PANEL_WIDTH = 1024;
const PANEL_INITIAL_HEIGHT = 220;
const PANEL_MIN_WIDTH = 420;
const PANEL_MAX_WIDTH = 920;
const PANEL_WORLD_SCALE = 1.2;
const DEFAULT_RAY_LENGTH = 6;
const MAX_RAY_LENGTH = 30;
const OCCLUDED_MARKER_OPACITY = 0.22;
const XR_DIVE_UNLIT_OPACITY = 0.055;
const OCCLUSION_EVERY_N_FRAMES = 3;   // recompute visibility every 3rd frame
const OCCLUSION_CONFIRMATIONS = 3;
const MARKER_ATLAS_CELL = 128;
const MARKER_ATLAS_COLUMNS = 32;
const PRESENCE_MAX_TITLE_LENGTH = 52;
const HOLD_ACTION_MS = 900;
const HOLD_INTENT_DELAY_MS = 260;
const GRAB_RADIUS = 0.085;
const TRACK_START_ANGLE = THREE.MathUtils.degToRad(10);
const TRACK_STOP_ANGLE = THREE.MathUtils.degToRad(1.5);
const TRACK_RESPONSE = 4.5;
const HEAD_SETTLE_DELAY = 0.14;
const HEAD_STILL_RATE = THREE.MathUtils.degToRad(20);
const CLOSE_DISTANCE = 2.4;
const FAR_DISTANCE = 6;
const VERY_FAR_DISTANCE = 12;
const DISTANCE_HYSTERESIS = 0.35;
const SIZE_RESPONSE = 5.5;
const CREATE_PANEL_DISTANCE = 0.9;
const CREATE_PANEL_REPOSITION_DISTANCE = 0.35;
// Each tier restores roughly a 3 degree readable footprint near the far edge
// of its range. The final tier prevents distant markers collapsing into a
// handful of Quest pixels without making nearer labels continuously breathe.
const MARKER_RADII = [0.06, 0.145, 0.3, 0.5];
const ATTACHED_LABEL_HEIGHTS = MARKER_RADII.map((radius) => radius * 2);
const CURSOR_HEIGHTS = [0.085, 0.17, 0.24, 0.4];

function wrapText(ctx, text, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fitCanvasText(ctx, text, maxWidth, keepTail = false) {
  const value = String(text || '');
  if (ctx.measureText(value).width <= maxWidth) return value;
  let visible = value;
  while (visible.length > 1) {
    visible = keepTail ? visible.slice(1) : visible.slice(0, -1);
    const candidate = keepTail ? `…${visible}` : `${visible}…`;
    if (ctx.measureText(candidate).width <= maxWidth) return candidate;
  }
  return '…';
}

// The XR markers/panels are painted from the same annotation theme tokens the
// desktop DOM layer uses (annotations.css :root --belowjs-annotation-*), so one
// stylesheet themes both surfaces. Falls back to the "Glass" defaults offline.
const ANNOTATION_THEME_FALLBACK = {
  accent: 'rgb(100, 181, 246)',
  panel: 'rgba(16, 20, 28, 0.9)',
  surface: 'rgba(13, 18, 26, 0.85)',
  text: 'rgba(255, 255, 255, 0.94)',
  muted: 'rgba(255, 255, 255, 0.7)'
};

function readAnnotationTheme() {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.documentElement) {
    return { ...ANNOTATION_THEME_FALLBACK };
  }
  const cs = window.getComputedStyle(document.documentElement);
  const pick = (name, fallback) => (cs.getPropertyValue(name).trim() || fallback);
  return {
    accent: pick('--belowjs-annotation-accent', ANNOTATION_THEME_FALLBACK.accent),
    panel: pick('--belowjs-annotation-panel', ANNOTATION_THEME_FALLBACK.panel),
    surface: pick('--belowjs-annotation-surface', ANNOTATION_THEME_FALLBACK.surface),
    text: pick('--belowjs-annotation-text', ANNOTATION_THEME_FALLBACK.text),
    muted: pick('--belowjs-annotation-muted', ANNOTATION_THEME_FALLBACK.muted)
  };
}

export class AnnotationXRLayer {
  constructor(system, options = {}) {
    this.system = system;
    this.enabled = options.enabled !== false;
    this.interaction = options.interaction || 'auto';
    this._hiddenOrbController = null;
    this.authoring = new AnnotationXRAuthoring(system, (state) => {
      if (this.panel) this.panel.userData.signature = '';
      this.syncNativeEditor(state);
      if (state?.mode === 'idle') this.restorePlacementOrb();
    });
    this.group = new THREE.Group();
    this.group.name = 'BelowJSAnnotationsXR';
    this.group.visible = false;
    this.markerMesh = null;
    this.markerHaloMesh = null;
    this.markerHitMesh = null;
    this.markerAtlasTexture = null;
    this.markerIds = [];
    this.signature = '';
    this.panel = null;
    this.nativeEditor = null;
    this._nativeKeyboardState = null;
    this.scaleBarVisuals = new Map();
    this.toolPreview = null;
    this.presenceSprites = new Map();
    this.controllers = [];
    this._raycaster = new THREE.Raycaster();
    this._matrix = new THREE.Matrix4();
    this._origin = new THREE.Vector3();
    this._direction = new THREE.Vector3();
    this._cameraWorldQuaternion = new THREE.Quaternion();
    this._cameraWorldScale = new THREE.Vector3(1, 1, 1);
    this._billboardWorldQuaternion = new THREE.Quaternion();
    this._targetBillboardQuaternion = new THREE.Quaternion();
    this._billboardInitialized = false;
    this._billboardFollowing = false;
    this._billboardRight = new THREE.Vector3(1, 0, 0);
    this._billboardUp = new THREE.Vector3(0, 1, 0);
    this._billboardNormal = new THREE.Vector3(0, 0, 1);
    this._hitPlaneNormal = new THREE.Vector3(0, 0, 1);
    this._cameraForward = new THREE.Vector3(0, 0, -1);
    this._toPoint = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._billboardMatrix = new THREE.Matrix4();
    this._cameraWorldPosition = new THREE.Vector3();
    this._parentWorldScale = new THREE.Vector3(1, 1, 1);
    this._worldPosition = new THREE.Vector3();
    this._liftDirection = new THREE.Vector3();
    this._localPosition = new THREE.Vector3();
    this._localScale = new THREE.Vector3();
    this._haloScale = new THREE.Vector3();
    this._panelWorldPosition = new THREE.Vector3();
    this._panelAttachedWorldPosition = new THREE.Vector3();
    this._creationPanelWorldPosition = new THREE.Vector3();
    this._creationPanelPlaced = false;
    this._creationPanelSettle = null;
    this._presenceWorldPosition = new THREE.Vector3();
    this._surfaceWorldPosition = new THREE.Vector3();
    this._rayHitWorldPosition = new THREE.Vector3();
    this._eyeWorldPosition = new THREE.Vector3();
    this._instanceMatrix = new THREE.Matrix4();
    this._identityQuaternion = new THREE.Quaternion();
    this.hoveredIds = new Set();
    this._theme = readAnnotationTheme();
    this._haloSelectedColor = new THREE.Color().setStyle(this._theme.accent);
    this._haloHoverColor = new THREE.Color(0xffffff);
    this._haloRemoteColor = new THREE.Color();
    this._remoteHighlightColors = new Map();
    // Per-instance opacity so occluded markers fade uniformly (drawn on top,
    // never clipped) instead of being hidden by the depth buffer.
    this._markerOpacity = null;        // Float32Array, smoothed + uploaded
    this._markerOpacityAttr = null;
    this._haloOpacityAttr = null;
    this._occluded = null;             // Uint8Array of last-computed visibility
    this._occlusionVotes = null;
    this._markerYaw = null;
    this._markerFollowing = null;
    this._markerRight = null;
    this._markerSize = null;
    this._markerSizeZone = null;
    this._markerInView = null;
    this._markerRightAttr = null;
    this._haloRightAttr = null;
    this._occTick = 0;
    this._occDir = new THREE.Vector3();
    this._occAnchorWorld = new THREE.Vector3();
    this._occSampleWorld = new THREE.Vector3();
    this._occRight = new THREE.Vector3();
    this._panelRight = new THREE.Vector3(1, 0, 0);
    this._panelYaw = Number.NaN;
    this._panelFollowing = false;
    this._panelWorldWidth = Number.NaN;
    this._panelSizeZone = -1;
    this._panelInView = false;
    this._trackingYaw = 0;
    this._trackingFollowing = false;
    this._rawHeadYaw = Number.NaN;
    this._settledHeadYaw = Number.NaN;
    this._headStillFor = 0;
    this._panelHoverAction = null;
    this._selectedScaleBarId = null;
    this._lastMovePreviewAt = 0;
  }

  get canAuthor() {
    return this.interaction !== 'select' && this.authoring.enabled && !this.isARSession();
  }

  /**
   * AR shows annotations read-only. Hand pinches there already drive model
   * placement, so annotation holds would compete with (and delete through)
   * the same gesture.
   */
  isARSession() {
    if (this.system.viewer?.belowViewer?.arManager?.isActive?.()) return true;
    const blendMode = this.system.getRenderer?.()?.xr?.getSession?.()?.environmentBlendMode;
    return blendMode === 'additive' || blendMode === 'alpha-blend';
  }

  hidePlacementOrb(controller) {
    if (!controller) return;
    if (this._hiddenOrbController && this._hiddenOrbController !== controller) {
      this.system.setVRPlacementOrbVisible?.(this._hiddenOrbController, true);
    }
    this._hiddenOrbController = controller;
    this.system.setVRPlacementOrbVisible?.(controller, false);
  }

  restorePlacementOrb() {
    if (!this._hiddenOrbController) return;
    this.system.setVRPlacementOrbVisible?.(this._hiddenOrbController, true);
    this._hiddenOrbController = null;
  }

  cancelAuthoring() {
    this.authoring.cancel();
    this.restorePlacementOrb();
    for (const record of this.controllers) {
      if (record.gripMove) this.system.setVRPlacementOrbVisible?.(record.controller, true);
      record.gripMove = false;
      record.press = null;
      record.lastMovePoint = null;
      record.pickupFrom = null;
      record.focusEditorOnSelect = null;
    }
    if (this.toolPreview) this.toolPreview.visible = false;
    this.disposeNativeEditor();
  }

  attach(model) {
    if (this.group.parent !== model) {
      this.group.removeFromParent();
      model?.add?.(this.group);
    }
    this.bindControllers();
    this.signature = '';
    this._billboardInitialized = false;
    this._billboardFollowing = false;
    this._rawHeadYaw = Number.NaN;
    this._settledHeadYaw = Number.NaN;
    this._headStillFor = 0;
  }

  bindControllers() {
    const renderer = this.system.getRenderer?.();
    if (!renderer?.xr || this.controllers.length) return;
    if (!this._onXRSessionChange && renderer.xr.addEventListener) {
      // Leaving the headset (or entering read-only AR) must not strand a
      // half-finished create, edit lock, move preview or hidden text field.
      this._xrSessionRenderer = renderer;
      this._onXRSessionChange = (event) => {
        if (event?.type === 'sessionend' || this.isARSession()) this.cancelAuthoring();
      };
      renderer.xr.addEventListener('sessionstart', this._onXRSessionChange);
      renderer.xr.addEventListener('sessionend', this._onXRSessionChange);
    }
    for (let index = 0; index < 2; index += 1) {
      const controller = renderer.xr.getController?.(index);
      if (!controller) continue;
      const ray = this.createControllerRay();
      const record = {
        controller,
        ray,
        connected: !!controller.userData?.initialised,
        inputSource: controller.userData?.inputSource || null,
        hoveredId: undefined,
        hoveredTarget: null,
        rayFade: 0,
        press: null,
        gripMove: false,
        pickupFrom: null,
        focusEditorOnSelect: null,
        onSelectStart: null,
        onSelectEnd: null,
        onSelect: null,
        onSqueezeStart: null,
        onSqueezeEnd: null,
        onConnected: null,
        onDisconnected: null
      };
      record.onSelectStart = (event) => this.onControllerSelectStart(record, event);
      record.onSelectEnd = (event) => this.onControllerSelectEnd(record, event);
      record.onSelect = (event) => this.onControllerSelect(record, event);
      record.onSqueezeStart = (event) => this.onControllerSqueezeStart(record, event);
      record.onSqueezeEnd = (event) => this.onControllerSqueezeEnd(record, event);
      record.onConnected = (event) => {
        record.connected = true;
        record.inputSource = event?.data || event?.inputSource || record.inputSource;
      };
      record.onDisconnected = () => {
        if (record.gripMove) this.system.setVRPlacementOrbVisible?.(record.controller, true);
        record.connected = false;
        record.inputSource = null;
        record.hoveredId = undefined;
        record.hoveredTarget = null;
        record.press = null;
        record.gripMove = false;
        record.pickupFrom = null;
        record.focusEditorOnSelect = null;
        record.rayFade = 0;
        ray.visible = false;
      };
      controller.add(ray);
      controller.addEventListener('connected', record.onConnected);
      controller.addEventListener('disconnected', record.onDisconnected);
      controller.addEventListener('selectstart', record.onSelectStart);
      controller.addEventListener('selectend', record.onSelectEnd);
      controller.addEventListener('select', record.onSelect);
      controller.addEventListener('squeezestart', record.onSqueezeStart);
      controller.addEventListener('squeezeend', record.onSqueezeEnd);
      this.controllers.push(record);
    }
  }

  createControllerRay() {
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -1)
    ]);
    const material = new THREE.LineBasicMaterial({
      color: 0xf4fbff,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
      depthWrite: false
    });
    const ray = new THREE.Line(geometry, material);
    ray.name = 'BelowJSAnnotationControllerRay';
    ray.scale.z = DEFAULT_RAY_LENGTH;
    ray.renderOrder = 1000;
    ray.visible = false;
    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.66, 1, 28),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false
      })
    );
    reticle.name = 'BelowJSAnnotationControllerReticle';
    reticle.position.z = -1;
    reticle.renderOrder = 1001;
    reticle.visible = false;
    const holdArc = new THREE.Mesh(
      new THREE.RingGeometry(0.66, 1, 48),
      new THREE.ShaderMaterial({
        uniforms: {
          progress: { value: 0 },
          arcColor: { value: new THREE.Color(0x64b5f6) },
          arcOpacity: { value: 0 }
        },
        vertexShader: `
          varying vec2 vArcUv;
          void main() {
            vArcUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          varying vec2 vArcUv;
          uniform float progress;
          uniform vec3 arcColor;
          uniform float arcOpacity;
          void main() {
            float angle = atan(vArcUv.x - 0.5, vArcUv.y - 0.5);
            float amount = (angle + 3.14159265) / 6.2831853;
            if (amount > progress || progress <= 0.0) discard;
            gl_FragColor = vec4(arcColor, arcOpacity);
          }
        `,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false
      })
    );
    holdArc.position.z = 0.001;
    holdArc.renderOrder = 1002;
    reticle.add(holdArc);
    reticle.userData.holdArc = holdArc;
    ray.add(reticle);
    ray.userData.reticle = reticle;
    return ray;
  }

  pulseHaptics(gamepad, intensity, duration) {
    const actuator = gamepad?.hapticActuators?.[0] || gamepad?.vibrationActuator;
    try {
      actuator?.pulse?.(intensity, duration)?.catch?.(() => {});
    } catch {
      // Haptics are optional and must never interrupt annotation input.
    }
  }

  setControllerRay(controller) {
    controller.updateWorldMatrix?.(true, false);
    this._matrix.identity().extractRotation(controller.matrixWorld);
    this._origin.setFromMatrixPosition(controller.matrixWorld);
    this._direction.set(0, 0, -1).applyMatrix4(this._matrix).normalize();
    this._raycaster.set(this._origin, this._direction);
    this._raycaster.far = MAX_RAY_LENGTH;
  }

  getControllerHit(controller) {
    const hitTarget = this.markerHitMesh || this.markerMesh;
    if (!this.group.visible || !hitTarget) return;
    hitTarget.updateWorldMatrix?.(true, false);
    this.setControllerRay(controller);
    return this._raycaster.intersectObject(hitTarget, false)[0] || null;
  }

  getBillboardHit(mesh, regions, type) {
    if (!mesh?.parent || !mesh.visible || !regions?.length) return null;
    mesh.getWorldPosition(this._rayHitWorldPosition);
    const right = mesh.userData.right || this._panelRight;
    // Hit testing must not overwrite the facing state consumed later in the
    // same XR frame. A panel may intentionally use a different yaw from the
    // resting markers while it follows the reader immediately.
    this._hitPlaneNormal.crossVectors(right, this._worldUp).normalize();
    const denominator = this._direction.dot(this._hitPlaneNormal);
    if (Math.abs(denominator) < 1e-5) return null;
    this._toPoint.copy(this._rayHitWorldPosition).sub(this._origin);
    const distance = this._toPoint.dot(this._hitPlaneNormal) / denominator;
    if (distance < 0.02 || distance > MAX_RAY_LENGTH) return null;
    this._worldPosition.copy(this._direction).multiplyScalar(distance).add(this._origin);
    this._toPoint.copy(this._worldPosition).sub(this._rayHitWorldPosition);
    mesh.getWorldScale(this._localScale);
    const width = Math.abs(this._localScale.x);
    const height = Math.abs(this._localScale.y);
    if (width < 1e-6 || height < 1e-6) return null;
    const nx = this._toPoint.dot(right) / width + 0.5;
    const ny = 0.5 - this._toPoint.dot(this._worldUp) / height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
    const canvas = mesh.userData.canvas;
    const px = nx * (canvas?.width || 1);
    const py = ny * (canvas?.height || 1);
    const region = regions.find((item) => px >= item.x && px <= item.x + item.w &&
      py >= item.y && py <= item.y + item.h);
    return region ? { type, distance, point: this._worldPosition.clone(), ...region } : null;
  }

  isAnnotationObject(object) {
    let node = object;
    while (node) {
      if (node === this.group) return true;
      node = node.parent;
    }
    return false;
  }

  getSurfaceHit(controller, rayIsSet = false) {
    if (!rayIsSet) this.setControllerRay(controller);
    const hit = this.system.raycastTriGrids?.(this._origin, this._direction);
    if (hit) {
      this._surfaceWorldPosition.set(hit.x, hit.y, hit.z);
      return {
        type: 'surface',
        distance: this._surfaceWorldPosition.distanceTo(this._origin),
        point: this._surfaceWorldPosition.clone()
      };
    }
    const root = this.system._activeModel || this.system.getModelRoot?.();
    if (!root) return null;
    root.updateWorldMatrix?.(true, false);
    const surface = this._raycaster.intersectObject(root, true).find((item) =>
      item.object?.isMesh && item.object.visible && !this.isAnnotationObject(item.object));
    return surface ? { type: 'surface', distance: surface.distance, point: surface.point.clone() } : null;
  }

  getControllerTarget(controller, includeSurface = false) {
    this.setControllerRay(controller);
    const candidates = [];
    const panelHit = this.getBillboardHit(this.panel, this.panel?.userData?.hitRegions, 'panel');
    if (panelHit) candidates.push(panelHit);
    for (const [scaleBarId, visual] of this.scaleBarVisuals) {
      const scaleHit = this.getBillboardHit(visual.label, visual.label?.userData?.hitRegions, 'scale-bar');
      if (scaleHit) candidates.push({ ...scaleHit, scaleBarId });
    }
    const markerTarget = this.markerHitMesh || this.markerMesh;
    let markerCandidate = null;
    if (markerTarget) {
      markerTarget.updateWorldMatrix?.(true, false);
      const markerHit = this._raycaster.intersectObject(markerTarget, false)[0];
      const annotationId = markerHit?.instanceId === undefined ? undefined : this.markerIds[markerHit.instanceId];
      if (annotationId !== undefined) markerCandidate = {
        type: 'marker', annotationId, instanceId: markerHit.instanceId,
        distance: markerHit.distance, point: markerHit.point
      };
      if (markerCandidate) candidates.push(markerCandidate);
    }
    if (includeSurface) {
      const surface = this.getSurfaceHit(controller, true);
      if (surface) candidates.push(surface);
    }
    // Empty card chrome should never make another annotation unreachable.
    // Real actions/fields retain normal nearest-hit priority.
    const reachable = markerCandidate
      ? candidates.filter((candidate) => !(candidate.type === 'panel' && candidate.action === 'noop'))
      : candidates;
    reachable.sort((a, b) => a.distance - b.distance);
    return reachable[0] || null;
  }

  inputSourceFor(record, event = null) {
    return event?.data || event?.inputSource || record.inputSource ||
      record.controller.userData?.inputSource || null;
  }

  claimAnnotationTrigger(record) {
    record.controller.userData.belowjsAnnotationTrigger = true;
    this.system.cancelVRTriggerAction?.(record.controller);
  }

  onControllerSelectStart(record, event = null) {
    record.inputSource = this.inputSourceFor(record, event);
    const target = this.getControllerTarget(record.controller, false);
    record.press = {
      target,
      startedAt: performance.now(),
      longFired: false,
      creationBlocked: !target && !!this.system.isVRLocomotionIntent?.(),
      tick: 0,
      progress: 0
    };
    if (target && target.type !== 'surface') this.claimAnnotationTrigger(record);
    if (this.authoring.state.mode !== 'idle') this.claimAnnotationTrigger(record);
  }

  onControllerSelectEnd(record, event = null) {
    record.inputSource = this.inputSourceFor(record, event);
    const press = record.press;
    record.press = null;
    if (!press) return;
    if (press.longFired) {
      this.focusPendingNativeEditor(record);
      return;
    }
    const target = this.getControllerTarget(record.controller, false);
    this.activateTarget(target || press.target, record, event);
    this.focusPendingNativeEditor(record);
  }

  onControllerSelect(record, event = null) {
    record.inputSource = this.inputSourceFor(record, event);
    // Fallback for runtimes which emit their completed select callback after
    // selectend. The normal Quest path consumes focus on trigger release.
    this.focusPendingNativeEditor(record);
  }

  focusPendingNativeEditor(record) {
    const field = record.focusEditorOnSelect;
    record.focusEditorOnSelect = null;
    if (!field) return false;
    this.focusNativeEditor(field);
    return true;
  }

  onControllerSqueezeStart(record, event = null) {
    if (!this.canAuthor || record.gripMove) return;
    if (this.authoring.state.mode !== 'idle' && this.authoring.state.mode !== 'move') return;
    record.inputSource = this.inputSourceFor(record, event);
    const armedId = this.authoring.state.mode === 'move'
      ? this.authoring.state.annotationId
      : null;
    const selectedId = armedId === null && this.system.selection?.length === 1
      ? this.system.selection[0]
      : null;
    const nearbyId = this.getNearbyMarker(record.controller);
    const rayTarget = armedId !== null || selectedId !== null
      ? this.getControllerTarget(record.controller, false)
      : null;
    const rayId = rayTarget?.type === 'marker' ? rayTarget.annotationId : null;
    const pointedSelectedId = selectedId !== null && rayId === selectedId ? selectedId : null;
    const annotationId = armedId !== null && rayId === armedId
      ? armedId
      : pointedSelectedId ?? nearbyId;
    if (annotationId === null || (armedId !== null && annotationId !== armedId)) return;
    const movingAnnotation = this.system.annotations.get(annotationId);
    if (!movingAnnotation) return;
    if (armedId === null && !this.authoring.beginMove(annotationId)) return;
    // A squeeze/grab owns this input until release. If the runtime also emits
    // a select press for the same hand/controller, it must never mature into
    // an annotation-creation hold after the marker leaves the pointing ray.
    if (record.press) record.press.creationBlocked = true;
    record.gripMove = true;
    record.gripStartedAt = performance.now();
    record.pickupFrom = { ...movingAnnotation.position };
    record.lastMovePoint = null;
    this.hidePlacementOrb(record.controller);
    if (this.panel) this.panel.userData.signature = '';
    this.pulseHaptics(record.inputSource?.gamepad, 0.28, 34);
  }

  onControllerSqueezeEnd(record, event = null) {
    if (!record.gripMove) return;
    record.inputSource = this.inputSourceFor(record, event);
    record.gripMove = false;
    this.restorePlacementOrb();
    const committed = !!(record.lastMovePoint && this.authoring.commitMove(record.lastMovePoint));
    if (!committed) this.authoring.cancel();
    this.pulseHaptics(record.inputSource?.gamepad, committed ? 0.48 : 0.16, committed ? 45 : 25);
    record.lastMovePoint = null;
    record.pickupFrom = null;
    if (this.panel) this.panel.userData.signature = '';
  }

  getNearbyMarker(controller) {
    const orbPoint = this.system.getVRPlacementPosition?.(controller, this._surfaceWorldPosition);
    if (!orbPoint) return null;
    this.group.updateWorldMatrix?.(true, false);
    let nearestId = null;
    let nearestDistance = GRAB_RADIUS;
    for (const annotation of this.system.sortedAnnotations?.() || []) {
      const position = annotation.position;
      this._worldPosition.set(
        position.x, position.y, position.z
      ).applyMatrix4(this.group.matrixWorld);
      const distance = orbPoint.distanceTo(this._worldPosition);
      if (distance <= nearestDistance) {
        nearestDistance = distance;
        nearestId = annotation.id;
      }
    }
    return nearestId;
  }

  activateTarget(target, record, event = null) {
    if (!target) {
      if (this.authoring.state.mode === 'idle' && this.system.selection?.length) {
        this.system.select([]);
        this.system.setXRPanelFocus?.(null);
      }
      return false;
    }
    const gamepad = this.inputSourceFor(record, event)?.gamepad;
    if (target.type === 'panel') {
      this.claimAnnotationTrigger(record);
      return this.activatePanelAction(target.action, gamepad, record);
    }
    if (target.type === 'scale-bar') {
      this.claimAnnotationTrigger(record);
      if (target.action === 'delete-scale-bar') {
        const removed = !!(this.canAuthor && this.system.removeScaleBar?.(target.scaleBarId));
        if (removed) {
          this._selectedScaleBarId = null;
          this.pulseHaptics(gamepad, 0.7, 75);
        }
        return removed;
      }
      if (target.action === 'collapse-scale-bar-ends') {
        const bar = this.system.scaleBars?.get(target.scaleBarId);
        const data = bar?.data || bar;
        const endpointIds = [data?.a, data?.b].filter((id) => this.system.annotations?.has(id));
        const allCollapsed = endpointIds.length > 0 && endpointIds.every(
          (id) => this.system.annotations.get(id)?.collapsed
        );
        let changed = false;
        for (const id of endpointIds) {
          changed = !!this.system.update?.(id, { collapsed: !allCollapsed }) || changed;
        }
        if (changed) this.pulseHaptics(gamepad, 0.35, 40);
        return changed;
      }
      this._selectedScaleBarId = this._selectedScaleBarId === target.scaleBarId ? null : target.scaleBarId;
      this.pulseHaptics(gamepad, 0.28, 30);
      return true;
    }
    if (target.type === 'marker') {
      this.claimAnnotationTrigger(record);
      if (this.authoring.state.mode === 'measure') {
        const measured = this.authoring.commitMeasure(target.annotationId);
        if (measured) this.pulseHaptics(gamepad, 0.5, 50);
        return measured;
      }
      if (this.authoring.state.mode !== 'idle') this.authoring.cancel();
      const alreadySelected = this.system.selection?.length === 1 &&
        this.system.selection[0] === target.annotationId;
      this.system.select(alreadySelected ? [] : [target.annotationId]);
      this.system.setXRPanelFocus?.(alreadySelected ? null : target.annotationId, 'view');
      this.pulseHaptics(gamepad, 0.35, 35);
      return true;
    }
    return false;
  }

  activatePanelAction(action, gamepad, record = null) {
    const selectedId = this.system.selection?.[0];
    let result = false;
    if (action === 'close' || action === 'cancel') {
      result = this.authoring.cancel() || true;
      if (action === 'close') {
        this.system.select([]);
        this.system.setXRPanelFocus?.(null);
      }
    } else if (action === 'edit') {
      result = this.authoring.beginEdit(selectedId);
      if (result) {
        if (record) record.focusEditorOnSelect = 'title';
        else this.focusNativeEditor('title');
      }
    }
    else if (action === 'move') {
      result = this.authoring.beginMove(selectedId);
    }
    else if (action === 'measure') result = this.authoring.beginMeasure(selectedId);
    else if (action === 'delete') result = this.authoring.requestDelete(selectedId);
    else if (action === 'confirm-delete') result = this.authoring.deleteNow(selectedId);
    else if (action === 'save') result = this.authoring.save();
    else if (action === 'field-title' || action === 'field-notes') {
      this.authoring.state.field = action === 'field-title' ? 'title' : 'notes';
      this.authoring.onChange?.(this.authoring.state);
      if (record) record.focusEditorOnSelect = this.authoring.state.field;
      else this.focusNativeEditor(this.authoring.state.field);
      result = true;
    }
    if (result) this.pulseHaptics(
      gamepad,
      action === 'confirm-delete' ? 0.7 : 0.26,
      action === 'confirm-delete' ? 75 : 30
    );
    return result;
  }

  updateHeldAction(record, now) {
    const press = record.press;
    if (!press || press.longFired || !this.canAuthor) return;
    // Existing measurement points own their orb-proximity deletion hold. The
    // measurement system has already performed that proximity test on trigger
    // down, so this is a constant-time ownership check rather than a second hit.
    if (!press.target && (
      record.gripMove ||
      this.authoring.state.mode === 'move' ||
      this.system.isVRMeasurementTriggerActive?.(record.controller) ||
      this.system.isVRLocomotionIntent?.()
    )) {
      // Once a press has driven another action it cannot quietly become a
      // create hold when that action stops. Require a fresh, stationary press.
      press.creationBlocked = true;
    }
    if (press.creationBlocked) return;
    // Scale bars use an explicit selected-state Delete button. Do not turn a
    // slightly long selection press into a destructive gesture.
    if (press.target?.type === 'scale-bar') return;
    const elapsed = now - press.startedAt;
    if (elapsed < HOLD_INTENT_DELAY_MS) return;
    const liveTarget = this.getControllerTarget(record.controller, false);
    if (press.target?.type === 'marker' && liveTarget?.type !== 'marker') return;
    const progress = THREE.MathUtils.clamp(
      (elapsed - HOLD_INTENT_DELAY_MS) / (HOLD_ACTION_MS - HOLD_INTENT_DELAY_MS), 0, 1
    );
    press.progress = progress;
    const tick = Math.floor(progress * 4);
    if (tick > press.tick && tick < 4) {
      press.tick = tick;
      this.pulseHaptics(record.inputSource?.gamepad, 0.08 + tick * 0.05, 14 + tick * 3);
    }
    if (elapsed < HOLD_ACTION_MS) return;
    if (press.target?.type === 'marker') {
      press.longFired = this.authoring.deleteNow(press.target.annotationId);
    } else if (!press.target && !liveTarget) {
      const orbPoint = this.system.getVRPlacementPosition?.(record.controller, this._surfaceWorldPosition);
      const position = orbPoint && this.system.worldPositionToModel?.(orbPoint);
      press.longFired = !!(position && this.authoring.beginCreate(position));
      if (press.longFired) {
        this.hidePlacementOrb(record.controller);
        // Meta Browser's system keyboard must be focused after the complete
        // select lifecycle. Focusing while held can suppress selectend/select.
        record.focusEditorOnSelect = 'title';
      }
    }
    if (press.longFired) {
      this.claimAnnotationTrigger(record);
      this.pulseHaptics(record.inputSource?.gamepad, 0.68, 72);
    }
  }

  selectFromController(controller, event = null) {
    const hit = this.getControllerHit(controller);
    controller.userData.belowjsAnnotationTrigger = !!(hit && hit.instanceId !== undefined);
    if (!hit || hit.instanceId === undefined) {
      if (this.system.selection?.length) this.system.select([]);
      return false;
    }
    const annotationId = this.markerIds[hit.instanceId];
    if (annotationId === undefined) return false;
    const alreadySelected = this.system.selection?.length === 1 && this.system.selection[0] === annotationId;
    this.system.select(alreadySelected ? [] : [annotationId]);
    const gamepad = event?.data?.gamepad || event?.inputSource?.gamepad;
    this.pulseHaptics(gamepad, 0.35, 35);
    return true;
  }

  sync(dt = 0.016) {
    if (!this.enabled) return;
    const renderer = this.system.getRenderer?.();
    const presenting = !!renderer?.xr?.isPresenting;
    const model = this.system._activeModel || this.system.getModelRoot?.();
    if (model && this.group.parent !== model) this.attach(model);
    this.group.visible = presenting && this.system.annotationsVisible;
    if (!this.group.visible || !model) {
      this._billboardInitialized = false;
      this._billboardFollowing = false;
      this.setControllerRaysVisible(false);
      return;
    }

    const annotations = this.system.sortedAnnotations();
    const signature = annotations.map((annotation) => [
      annotation.id,
      annotation.position.x,
      annotation.position.y,
      annotation.position.z,
      annotation.collapsed ? 1 : 0
    ].join(':')).join('|');
    if (signature !== this.signature) {
      this.signature = signature;
      this.rebuildMarkers(annotations);
    }
    this._theme = readAnnotationTheme();
    this._haloSelectedColor.setStyle(this._theme.accent);
    this.updateFacing(dt);
    this.updateMarkerTransforms(annotations, dt);
    this.updateControllerInteractions();
    this.syncPresence(dt);
    this.syncScaleBars(dt);
    this.updateToolPreview(dt);
    this.updatePanel(dt);
  }

  disposeMarkerMeshes() {
    if (this.markerMesh) {
      this.markerMesh.removeFromParent();
      this.markerMesh.geometry.dispose();
      this.markerMesh.material.dispose();
    }
    if (this.markerHaloMesh) {
      this.markerHaloMesh.removeFromParent();
      this.markerHaloMesh.geometry.dispose();
      this.markerHaloMesh.material.dispose();
    }
    if (this.markerHitMesh) {
      this.markerHitMesh.removeFromParent();
      this.markerHitMesh.geometry.dispose();
      this.markerHitMesh.material.dispose();
    }
    this.markerMesh = null;
    this.markerHaloMesh = null;
    this.markerHitMesh = null;
    this._markerOpacity = null;
    this._markerOpacityAttr = null;
    this._haloOpacityAttr = null;
    this._occluded = null;
    this._occlusionVotes = null;
    this._markerYaw = null;
    this._markerFollowing = null;
    this._markerRight = null;
    this._markerSize = null;
    this._markerSizeZone = null;
    this._markerInView = null;
    this._markerRightAttr = null;
    this._haloRightAttr = null;
    this.markerAtlasTexture?.dispose();
    this.markerAtlasTexture = null;
  }

  createMarkerAtlas(annotationsOrCount) {
    if (typeof document === 'undefined') return null;
    const annotations = Array.isArray(annotationsOrCount)
      ? annotationsOrCount
      : Array.from({ length: Number(annotationsOrCount) || 0 }, () => ({ collapsed: false }));
    const count = annotations.length;
    const columns = Math.min(MARKER_ATLAS_COLUMNS, Math.max(1, count));
    const rows = Math.max(1, Math.ceil(count / columns));
    const canvas = document.createElement('canvas');
    canvas.width = columns * MARKER_ATLAS_CELL;
    canvas.height = rows * MARKER_ATLAS_CELL;
    const ctx = canvas.getContext('2d');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let displayNumber = 0;
    for (let index = 0; index < count; index += 1) {
      const collapsed = !!annotations[index]?.collapsed;
      if (!collapsed) displayNumber += 1;
      const column = index % columns;
      const row = Math.floor(index / columns);
      const x = column * MARKER_ATLAS_CELL + MARKER_ATLAS_CELL / 2;
      const y = row * MARKER_ATLAS_CELL + MARKER_ATLAS_CELL / 2;
      // Glass marker: a quiet dark glassy disc with a hairline white edge and a
      // soft (not glowing) drop shadow. The accent lives on the selection halo,
      // not the face, so an unselected marker never shouts.
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
      ctx.shadowBlur = 12;
      ctx.fillStyle = 'rgba(16, 22, 32, 0.92)';
      ctx.beginPath();
      ctx.arc(x, y, 44, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(x, y, 44, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
      const digits = String(displayNumber).length;
      ctx.font = `700 ${digits > 2 ? 36 : 44}px -apple-system, sans-serif`;
      if (!collapsed) ctx.fillText(String(displayNumber), x, y + 2);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = Math.min(8, this.system.getRenderer?.()?.capabilities?.getMaxAnisotropy?.() || 1);
    return { texture, columns, rows };
  }

  createMarkerMaterial(atlas, columns, rows) {
    return new THREE.ShaderMaterial({
      uniforms: {
        markerAtlas: { value: atlas },
        atlasScale: { value: new THREE.Vector2(1 / columns, 1 / rows) }
      },
      vertexShader: `
        attribute vec2 annotationUvOffset;
        attribute float annotationOpacity;
        attribute vec3 annotationRight;
        varying vec2 vAnnotationUv;
        varying float vAnnotationOpacity;
        uniform vec2 atlasScale;
        void main() {
          vAnnotationUv = uv * atlasScale + annotationUvOffset;
          vAnnotationOpacity = annotationOpacity;
          mat4 instanceModel = modelMatrix * instanceMatrix;
          vec4 worldCenter = instanceModel * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 billboardScale = vec2(
            length(instanceModel[0].xyz),
            length(instanceModel[1].xyz)
          );
          vec3 billboardPosition = worldCenter.xyz
            + annotationRight * position.x * billboardScale.x
            + vec3(0.0, 1.0, 0.0) * position.y * billboardScale.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(billboardPosition, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D markerAtlas;
        varying vec2 vAnnotationUv;
        varying float vAnnotationOpacity;
        void main() {
          vec4 marker = texture2D(markerAtlas, vAnnotationUv);
          if (marker.a < 0.08) discard;
          gl_FragColor = vec4(marker.rgb, marker.a * vAnnotationOpacity);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
  }

  createHaloMaterial() {
    return new THREE.ShaderMaterial({
      vertexShader: `
        attribute float annotationOpacity;
        attribute vec3 annotationRight;
        varying vec3 vInstanceColor;
        varying float vAnnotationOpacity;
        void main() {
          vInstanceColor = instanceColor;
          vAnnotationOpacity = annotationOpacity;
          mat4 instanceModel = modelMatrix * instanceMatrix;
          vec4 worldCenter = instanceModel * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 billboardScale = vec2(
            length(instanceModel[0].xyz),
            length(instanceModel[1].xyz)
          );
          vec3 billboardPosition = worldCenter.xyz
            + annotationRight * position.x * billboardScale.x
            + vec3(0.0, 1.0, 0.0) * position.y * billboardScale.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(billboardPosition, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vInstanceColor;
        varying float vAnnotationOpacity;
        void main() {
          gl_FragColor = vec4(vInstanceColor, 0.42 * vAnnotationOpacity);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
  }

  rebuildMarkers(annotations) {
    this.disposeMarkerMeshes();
    this.markerIds = annotations.map((annotation) => annotation.id);
    if (!annotations.length) {
      return;
    }
    const atlas = this.createMarkerAtlas(annotations);
    const geometry = new THREE.PlaneGeometry(2, 2);
    const offsets = new Float32Array(annotations.length * 2);
    const columns = atlas?.columns || 1;
    const rows = atlas?.rows || 1;
    annotations.forEach((_annotation, index) => {
      offsets[index * 2] = (index % columns) / columns;
      offsets[index * 2 + 1] = (rows - 1 - Math.floor(index / columns)) / rows;
    });
    geometry.setAttribute('annotationUvOffset', new THREE.InstancedBufferAttribute(offsets, 2));
    // Shared per-instance opacity, written each frame from the occlusion test.
    this._markerOpacity = new Float32Array(annotations.length).fill(1);
    this._occluded = new Uint8Array(annotations.length);
    this._occlusionVotes = new Uint8Array(annotations.length);
    this._occTick = 0;
    this._markerOpacityAttr = new THREE.InstancedBufferAttribute(this._markerOpacity, 1);
    this._markerOpacityAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('annotationOpacity', this._markerOpacityAttr);
    this._markerYaw = new Float32Array(annotations.length).fill(Number.NaN);
    this._markerFollowing = new Uint8Array(annotations.length);
    this._markerSize = new Float32Array(annotations.length).fill(Number.NaN);
    this._markerSizeZone = new Int8Array(annotations.length).fill(-1);
    this._markerInView = new Uint8Array(annotations.length);
    this._markerRight = new Float32Array(annotations.length * 3);
    for (let index = 0; index < annotations.length; index += 1) this._markerRight[index * 3] = 1;
    this._markerRightAttr = new THREE.InstancedBufferAttribute(this._markerRight, 3);
    this._markerRightAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('annotationRight', this._markerRightAttr);
    this.markerAtlasTexture = atlas?.texture || null;
    const material = atlas
      ? this.createMarkerMaterial(atlas.texture, columns, rows)
      : new THREE.MeshBasicMaterial({ color: 0x185f87, depthTest: true, side: THREE.DoubleSide });
    const mesh = new THREE.InstancedMesh(geometry, material, annotations.length);
    mesh.name = 'BelowJSAnnotationMarkersXR';
    mesh.frustumCulled = false;
    // The atlas disc occupies about 69% of its plane radius. Keep the active
    // outline tucked onto that edge, matching the desktop marker, while the
    // much larger controller target remains invisible and forgiving.
    const haloGeometry = new THREE.RingGeometry(0.73, 0.8, 32);
    this._haloOpacityAttr = new THREE.InstancedBufferAttribute(this._markerOpacity, 1);
    this._haloOpacityAttr.setUsage(THREE.DynamicDrawUsage);
    haloGeometry.setAttribute('annotationOpacity', this._haloOpacityAttr);
    this._haloRightAttr = new THREE.InstancedBufferAttribute(this._markerRight, 3);
    this._haloRightAttr.setUsage(THREE.DynamicDrawUsage);
    haloGeometry.setAttribute('annotationRight', this._haloRightAttr);
    const haloMaterial = this.createHaloMaterial();
    const haloMesh = new THREE.InstancedMesh(haloGeometry, haloMaterial, annotations.length);
    haloMesh.name = 'BelowJSAnnotationMarkerHalosXR';
    haloMesh.frustumCulled = false;
    haloMesh.renderOrder = 1;
    const hitGeometry = new THREE.SphereGeometry(1, 12, 8);
    const hitMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthTest: false,
      depthWrite: false,
      colorWrite: false
    });
    const hitMesh = new THREE.InstancedMesh(hitGeometry, hitMaterial, annotations.length);
    hitMesh.name = 'BelowJSAnnotationMarkerTargetsXR';
    hitMesh.frustumCulled = false;
    this.markerMesh = mesh;
    this.markerHaloMesh = haloMesh;
    this.markerHitMesh = hitMesh;
    this.group.add(mesh);
    this.group.add(haloMesh);
    this.group.add(hitMesh);
    this.updateMarkerTransforms(annotations);
  }

  getViewCamera() {
    const camera = this.system.getCamera?.();
    const renderer = this.system.getRenderer?.();
    if (!camera || !renderer?.xr?.isPresenting) return camera;
    return renderer.xr.getCamera?.(camera) || camera;
  }

  getHeadPoseCamera() {
    const camera = this.getViewCamera();
    return camera?.isArrayCamera && camera.cameras?.length ? camera.cameras[0] : camera;
  }

  getHeadsetWorldPosition(target) {
    const camera = this.getViewCamera();
    if (!camera) return target.set(0, 0, 0);
    if (camera.isArrayCamera && camera.cameras?.length) {
      target.set(0, 0, 0);
      for (const eye of camera.cameras) {
        // WebXRManager resolves the eye against the user's camera rig into
        // matrixWorld without parenting the eye Object3D itself. Calling
        // getWorldPosition() would rebuild that matrix and lose the rig.
        this._eyeWorldPosition.setFromMatrixPosition(eye.matrixWorld);
        target.add(this._eyeWorldPosition);
      }
      return target.multiplyScalar(1 / camera.cameras.length);
    }
    return target.setFromMatrixPosition(camera.matrixWorld);
  }

  updateFacing(dt = 0.016) {
    const camera = this.getHeadPoseCamera();
    if (!camera) return;
    // The current XR eye matrix is already resolved against the camera rig by
    // BelowViewer's XR tick. Do not use getWorldQuaternion() here: XR eyes are
    // deliberately not Object3D children of the rig, so that helper replaces
    // the correct matrixWorld with an unparented one.
    camera.matrixWorld.decompose(
      this._eyeWorldPosition,
      this._cameraWorldQuaternion,
      this._cameraWorldScale
    );
    // Comfort-style cylindrical tag-along: keep labels vertical, wait for the
    // wearer's turn to settle, then ease them onto the current view plane.
    // This makes a head turn in place readable without making labels twitch
    // with every small movement of the headset.
    this._billboardNormal.set(0, 0, 1).applyQuaternion(this._cameraWorldQuaternion);
    this._billboardNormal.y = 0;
    if (this._billboardNormal.lengthSq() < 1e-6) this._billboardNormal.set(0, 0, 1);
    this._billboardNormal.normalize();
    const rawYaw = Math.atan2(this._billboardNormal.x, this._billboardNormal.z);
    const frameDt = Math.max(1 / 240, Math.min(0.1, dt || 0.016));
    if (!Number.isFinite(this._rawHeadYaw)) {
      this._rawHeadYaw = rawYaw;
      this._settledHeadYaw = rawYaw;
      this._headStillFor = HEAD_SETTLE_DELAY;
    } else {
      const headDelta = Math.atan2(
        Math.sin(rawYaw - this._rawHeadYaw),
        Math.cos(rawYaw - this._rawHeadYaw)
      );
      const headRate = Math.abs(headDelta) / frameDt;
      this._headStillFor = headRate <= HEAD_STILL_RATE
        ? Math.min(HEAD_SETTLE_DELAY, this._headStillFor + frameDt)
        : 0;
      this._rawHeadYaw = rawYaw;
      if (this._headStillFor >= HEAD_SETTLE_DELAY) this._settledHeadYaw = rawYaw;
    }
    const settledYaw = Number.isFinite(this._settledHeadYaw) ? this._settledHeadYaw : rawYaw;
    this._cameraForward.set(0, 0, -1).applyQuaternion(this._cameraWorldQuaternion).normalize();
    this._billboardNormal.set(Math.sin(settledYaw), 0, Math.cos(settledYaw));
    this._billboardRight.crossVectors(this._worldUp, this._billboardNormal);
    this._billboardRight.normalize();
    this._billboardUp.copy(this._worldUp);
    this._billboardMatrix.makeBasis(this._billboardRight, this._billboardUp, this._billboardNormal);
    this._targetBillboardQuaternion.setFromRotationMatrix(this._billboardMatrix);
    this._billboardWorldQuaternion.copy(this._targetBillboardQuaternion);
    this._billboardInitialized = true;
    this._billboardFollowing = false;
    this._billboardRight.set(1, 0, 0).applyQuaternion(this._billboardWorldQuaternion).normalize();
    this._billboardUp.set(0, 1, 0).applyQuaternion(this._billboardWorldQuaternion).normalize();
  }

  targetYawForPoint(worldPoint) {
    // Cylindrical point-to-viewer facing is the stable answer for world labels:
    // each marker stays vertical but is actually face-on at its own position.
    // Head-forward yaw alone leaves off-axis labels visibly skewed.
    this._liftDirection.copy(this._cameraWorldPosition).sub(worldPoint);
    this._liftDirection.y = 0;
    if (this._liftDirection.lengthSq() < 1e-8) {
      return Math.atan2(this._billboardNormal.x, this._billboardNormal.z);
    }
    this._liftDirection.normalize();
    return Math.atan2(this._liftDirection.x, this._liftDirection.z);
  }

  pointIsInView(worldPoint) {
    this._toPoint.copy(worldPoint).sub(this._cameraWorldPosition);
    if (this._toPoint.lengthSq() < 1e-8) return true;
    return this._toPoint.normalize().dot(this._cameraForward) > 0.12;
  }

  stepTrackedYaw(currentYaw, targetYaw, following, dt = 0.016) {
    let yaw = currentYaw;
    let isFollowing = !!following;
    if (!Number.isFinite(yaw)) {
      yaw = targetYaw;
      isFollowing = false;
    } else {
      const delta = Math.atan2(Math.sin(targetYaw - yaw), Math.cos(targetYaw - yaw));
      const error = Math.abs(delta);
      if (isFollowing) {
        if (error <= TRACK_STOP_ANGLE) isFollowing = false;
      } else if (error >= TRACK_START_ANGLE) {
        isFollowing = true;
      }
      if (isFollowing) {
        const follow = 1 - Math.exp(-TRACK_RESPONSE * Math.max(0, Math.min(0.1, dt)));
        yaw += delta * follow;
        yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      }
    }
    this._trackingYaw = yaw;
    this._trackingFollowing = isFollowing;
    return yaw;
  }

  distanceSizeZone(distance, currentZone = -1) {
    if (currentZone === 0) return distance > CLOSE_DISTANCE + DISTANCE_HYSTERESIS ? 1 : 0;
    if (currentZone === 1) {
      if (distance < CLOSE_DISTANCE - DISTANCE_HYSTERESIS) return 0;
      if (distance > FAR_DISTANCE + DISTANCE_HYSTERESIS) return 2;
      return 1;
    }
    if (currentZone === 2) {
      if (distance < FAR_DISTANCE - DISTANCE_HYSTERESIS) return 1;
      if (distance > VERY_FAR_DISTANCE + DISTANCE_HYSTERESIS) return 3;
      return 2;
    }
    if (currentZone === 3) {
      return distance < VERY_FAR_DISTANCE - DISTANCE_HYSTERESIS ? 2 : 3;
    }
    if (distance < CLOSE_DISTANCE) return 0;
    if (distance < FAR_DISTANCE) return 1;
    if (distance < VERY_FAR_DISTANCE) return 2;
    return 3;
  }

  stepSize(current, target, dt = 0.016) {
    if (!Number.isFinite(current)) return target;
    const ease = 1 - Math.exp(-SIZE_RESPONSE * Math.max(0, Math.min(0.1, dt)));
    return current + (target - current) * ease;
  }

  updateMarkerTransforms(annotations, dt = 0.016) {
    if (!this.markerMesh || !this.markerHaloMesh) return;
    const camera = this.getViewCamera();
    this.group.updateWorldMatrix?.(true, false);
    this.group.getWorldScale(this._parentWorldScale);
    if (camera) this.getHeadsetWorldPosition(this._cameraWorldPosition);
    const sx = Math.max(1e-6, Math.abs(this._parentWorldScale.x));
    const sy = Math.max(1e-6, Math.abs(this._parentWorldScale.y));
    const sz = Math.max(1e-6, Math.abs(this._parentWorldScale.z));
    // Occlusion visibility is refreshed every few frames (the exact tri-grid
    // raycast is cheap but need not run every frame); opacity eases each frame.
    const refreshOcclusion = camera && (this._occTick++ % OCCLUSION_EVERY_N_FRAMES === 0);
    const opacityEase = 1 - Math.exp(-8 * Math.max(0, Math.min(0.1, dt)));
    const lightState = this.system.options?.diveLighting !== false
      ? this.system.getDiveLightState?.()
      : null;
    this._remoteHighlightColors.clear();
    for (const focus of this.system.remoteFocus?.values?.() || []) {
      const highlighted = [...(focus.selected || [])];
      if (focus.editing !== null && focus.editing !== undefined) highlighted.push(focus.editing);
      for (const id of highlighted) {
        if (!this._remoteHighlightColors.has(id)) this._remoteHighlightColors.set(id, focus.color || this._theme.accent);
      }
    }
    // Visible marker planes billboard per eye in their vertex shaders. Keep
    // instance matrices rotation-free so stereo rendering never inherits a
    // stale mono/headset quaternion from the CPU frame lifecycle.
    this._identityQuaternion.identity();
    annotations.forEach((annotation, index) => {
      const position = annotation.position;
      this._localPosition.set(position.x, position.y, position.z);
      this._worldPosition.copy(this._localPosition).applyMatrix4(this.group.matrixWorld);
      this._occAnchorWorld.copy(this._worldPosition); // surface point, before the camera-ward lift
      const distance = camera ? this._cameraWorldPosition.distanceTo(this._worldPosition) : 4;
      if (camera && this._markerYaw && this._markerRight) {
        const targetYaw = this.targetYawForPoint(this._worldPosition);
        const inView = this.pointIsInView(this._worldPosition);
        const enteredView = inView && !this._markerInView[index];
        const yaw = enteredView
          ? targetYaw
          : this.stepTrackedYaw(
            this._markerYaw[index],
            targetYaw,
            this._markerFollowing[index],
            dt
          );
        this._markerInView[index] = inView ? 1 : 0;
        this._markerYaw[index] = yaw;
        this._markerFollowing[index] = enteredView ? 0 : (this._trackingFollowing ? 1 : 0);
        this._markerRight[index * 3] = Math.cos(yaw);
        this._markerRight[index * 3 + 1] = 0;
        this._markerRight[index * 3 + 2] = -Math.sin(yaw);
      }
      const sizeZone = this.distanceSizeZone(distance, this._markerSizeZone?.[index] ?? -1);
      if (this._markerSizeZone) this._markerSizeZone[index] = sizeZone;
      let worldRadius = this.stepSize(this._markerSize?.[index], MARKER_RADII[sizeZone], dt);
      if (this._markerSize) this._markerSize[index] = worldRadius;
      if (annotation.collapsed) worldRadius *= 0.42;
      if (camera) {
        this._liftDirection.copy(this._cameraWorldPosition).sub(this._worldPosition);
        if (this._liftDirection.lengthSq() > 1e-10) {
          this._liftDirection.normalize();
          this._worldPosition.addScaledVector(this._liftDirection, Math.max(0.006, worldRadius * 0.55));
          this._localPosition.copy(this._worldPosition);
          this.group.worldToLocal(this._localPosition);
        }
      }
      this._localScale.set(worldRadius / sx, worldRadius / sy, worldRadius / sz);
      this._instanceMatrix.compose(this._localPosition, this._identityQuaternion, this._localScale);
      this.markerMesh.setMatrixAt(index, this._instanceMatrix);
      const selected = this.system.selection?.includes(annotation.id);
      const hovered = this.hoveredIds.has(annotation.id);
      const beingCarried = this.authoring.state.mode === 'move' &&
        this.authoring.state.annotationId === annotation.id;
      const movingRemotely = !!(annotation.livePosition &&
        performance.now() <= (annotation.liveUntil || 0));
      const remoteColor = this._remoteHighlightColors.get(annotation.id) ||
        (movingRemotely ? (annotation.liveColor || this._theme.accent) : null);
      const active = selected || hovered || !!remoteColor || !!this.system.markerShouldStayOpaque?.(annotation.id);
      // Uniform occlusion fade (like the desktop markers): the whole marker
      // dims to a still-legible XR floor when the model hides it, never a half-covered clip. A
      // selected/hovered marker stays fully opaque so its panel reads clearly.
      if (this._markerOpacity) {
        if (refreshOcclusion) {
          if (active) {
            this._occlusionVotes[index] = 0;
            this._occluded[index] = 0;
          } else {
            this._occRight.set(
              this._markerRight[index * 3],
              0,
              this._markerRight[index * 3 + 2]
            );
            const blocked = this.isPointOccluded(this._occAnchorWorld, worldRadius, this._occRight);
            this._occlusionVotes[index] = blocked
              ? Math.min(OCCLUSION_CONFIRMATIONS, this._occlusionVotes[index] + 1)
              : 0;
            this._occluded[index] = this._occlusionVotes[index] >= OCCLUSION_CONFIRMATIONS ? 1 : 0;
          }
        }
        let target = (active || !this._occluded[index]) ? 1 : OCCLUDED_MARKER_OPACITY;
        if (!active && lightState) {
          const lightFactor = this.system.computeLightFactor?.(
            this._occAnchorWorld,
            lightState,
            XR_DIVE_UNLIT_OPACITY
          );
          if (Number.isFinite(lightFactor)) target *= lightFactor;
        }
        if (beingCarried) target = 0.14;
        const ease = target === 1
          ? 1 - Math.exp(-18 * Math.max(0, Math.min(0.1, dt)))
          : opacityEase;
        this._markerOpacity[index] += (target - this._markerOpacity[index]) * ease;
      }
      // Ring only appears while hovered (white) or selected (accent); otherwise
      // it is scaled to nothing so the resting marker is just the disc.
      if (remoteColor && !hovered && !selected) this._haloRemoteColor.setStyle(remoteColor);
      this.markerHaloMesh.setColorAt(
        index,
        hovered ? this._haloHoverColor : (remoteColor && !selected ? this._haloRemoteColor : this._haloSelectedColor)
      );
      this._haloScale.copy(this._localScale).multiplyScalar(active && !beingCarried ? 1 : 0.00001);
      this._instanceMatrix.compose(this._localPosition, this._identityQuaternion, this._haloScale);
      this.markerHaloMesh.setMatrixAt(index, this._instanceMatrix);
      if (this.markerHitMesh) {
        this._haloScale.copy(this._localScale).multiplyScalar(1.5);
        this._instanceMatrix.compose(this._localPosition, this._identityQuaternion, this._haloScale);
        this.markerHitMesh.setMatrixAt(index, this._instanceMatrix);
      }
    });
    this.markerMesh.instanceMatrix.needsUpdate = true;
    this.markerHaloMesh.instanceMatrix.needsUpdate = true;
    if (this.markerHitMesh) this.markerHitMesh.instanceMatrix.needsUpdate = true;
    if (this.markerHaloMesh.instanceColor) this.markerHaloMesh.instanceColor.needsUpdate = true;
    if (this._markerOpacityAttr) this._markerOpacityAttr.needsUpdate = true;
    if (this._haloOpacityAttr) this._haloOpacityAttr.needsUpdate = true;
    if (this._markerRightAttr) this._markerRightAttr.needsUpdate = true;
    if (this._haloRightAttr) this._haloRightAttr.needsUpdate = true;
  }

  // Is the model between the headset and this world point? Uses the desktop
  // layer's triangle-grid raycaster (DDA-accelerated) when it is available;
  // if the grid has not been built the marker simply stays fully visible.
  isPointOccluded(worldPoint, markerRadius = 0, right = this._billboardRight) {
    const dist = worldPoint.distanceTo(this._cameraWorldPosition);
    if (dist < 1e-4) return false;
    // Reuse the desktop layer's segment test when available. It deliberately
    // clears about 35 cm at the annotation end, so the rough photogrammetry
    // surface holding a marker cannot be mistaken for foreground geometry.
    if (typeof this.system?.triRayBlocked === 'function') {
      const sampleRadius = Math.max(0.001, markerRadius * 0.42);
      let blocked = 0;
      for (let index = 0; index < 5; index += 1) {
        this._occSampleWorld.copy(worldPoint);
        if (index === 1) this._occSampleWorld.addScaledVector(right, sampleRadius);
        if (index === 2) this._occSampleWorld.addScaledVector(right, -sampleRadius);
        if (index === 3) this._occSampleWorld.addScaledVector(this._worldUp, sampleRadius);
        if (index === 4) this._occSampleWorld.addScaledVector(this._worldUp, -sampleRadius);
        if (this.system.triRayBlocked(this._occSampleWorld, this._cameraWorldPosition, dist)) blocked += 1;
      }
      // A thin edge crossing the marker is not enough to wash it out.
      return blocked >= 4;
    }
    const raycast = this.system?.raycastTriGrids;
    if (typeof raycast !== 'function') return false;
    this._occDir.copy(worldPoint).sub(this._cameraWorldPosition);
    this._occDir.multiplyScalar(1 / dist);
    const hit = raycast.call(this.system, this._cameraWorldPosition, this._occDir);
    if (!hit) return false;
    const dx = hit.x - this._cameraWorldPosition.x;
    const dy = hit.y - this._cameraWorldPosition.y;
    const dz = hit.z - this._cameraWorldPosition.z;
    const near = dist - Math.min(0.35, dist * 0.45);
    return (dx * dx + dy * dy + dz * dz) < near * near;
  }

  setControllerRaysVisible(visible) {
    if (!visible) {
      for (const record of this.controllers) {
        record.rayFade = 0;
        record.ray.visible = false;
      }
    }
  }

  updateControllerInteractions() {
    this.hoveredIds.clear();
    this._panelHoverAction = null;
    const now = performance.now();
    for (const record of this.controllers) {
      const active = this.group.visible && (record.connected || record.controller.visible !== false);
      const target = active ? this.getControllerTarget(record.controller, false) : null;
      const annotationId = target?.type === 'marker' ? target.annotationId : undefined;
      if (annotationId !== undefined && annotationId !== record.hoveredId) {
        this.pulseHaptics(record.inputSource?.gamepad, 0.12, 18);
      }
      record.hoveredId = annotationId;
      record.hoveredTarget = target;
      if (target?.type === 'panel') this._panelHoverAction = target.action;
      if (this.authoring.state.mode === 'measure') this.authoring.setMeasureHover(annotationId);
      this.updateHeldAction(record, now);

      if (record.gripMove && this.authoring.state.mode === 'move') {
        const orbPoint = this.system.getVRPlacementPosition?.(record.controller, this._surfaceWorldPosition);
        const modelPoint = orbPoint && this.system.worldPositionToModel?.(orbPoint);
        if (modelPoint) {
          record.lastMovePoint = { ...modelPoint };
          const elapsed = Math.max(0, now - (record.gripStartedAt || now));
          const t = THREE.MathUtils.clamp(elapsed / 220, 0, 1);
          const eased = 1 - Math.pow(1 - t, 3);
          const from = record.pickupFrom || modelPoint;
          const previewPoint = {
            x: THREE.MathUtils.lerp(from.x, modelPoint.x, eased),
            y: THREE.MathUtils.lerp(from.y, modelPoint.y, eased),
            z: THREE.MathUtils.lerp(from.z, modelPoint.z, eased)
          };
          this.authoring.state.previewPosition = previewPoint;
          if (now - this._lastMovePreviewAt >= 66) {
            this._lastMovePreviewAt = now;
            this.system.previewXRMove?.(this.authoring.state.annotationId, previewPoint);
          }
        }
      }

      const targetFade = target ? 1 : 0;
      record.rayFade += (targetFade - record.rayFade) * 0.34;
      if (target) {
        const hitDistance = target.distance || DEFAULT_RAY_LENGTH;
        if (annotationId !== undefined) this.hoveredIds.add(annotationId);
        record.ray.scale.z = THREE.MathUtils.clamp(hitDistance, 0.05, MAX_RAY_LENGTH);
      }
      record.ray.visible = record.rayFade > 0.025;
      record.ray.material.color.set(0xf4fbff);
      record.ray.material.opacity = 0.76 * record.rayFade;
      const reticle = record.ray.userData.reticle;
      if (reticle) {
        const hitDistance = target?.distance;
        const reticleSize = hitDistance
          ? THREE.MathUtils.clamp(hitDistance * 0.006, 0.014, 0.045)
          : 0.014;
        const holdProgress = record.press?.progress || 0;
        reticle.scale.setScalar(reticleSize * (1 + holdProgress * 0.12));
        reticle.material.color.set(holdProgress
          ? (record.press?.target?.type === 'marker' || record.press?.target?.type === 'scale-bar'
            ? 0xff755c : 0x64b5f6)
          : 0xffffff);
        reticle.material.opacity = 0.94 * record.rayFade;
        reticle.visible = record.ray.visible;
        const holdArc = reticle.userData.holdArc;
        if (holdArc) {
          holdArc.material.uniforms.progress.value = holdProgress;
          holdArc.material.uniforms.arcOpacity.value = holdProgress ? 0.98 : 0;
          holdArc.material.uniforms.arcColor.value.set(
            record.press?.target?.type === 'marker' || record.press?.target?.type === 'scale-bar'
              ? 0xff755c : 0x64b5f6
          );
        }
      }
    }
    if (this.panel && this.panel.userData.hoverAction !== this._panelHoverAction) {
      this.panel.userData.hoverAction = this._panelHoverAction;
      this.panel.userData.signature = '';
    }
  }

  collectPresenceEntries() {
    const entries = [];
    for (const [participantId, pingKey] of this.system.userPings || []) {
      const ping = this.system.pings?.get(pingKey);
      if (!ping || ping.leaving || !ping.position) continue;
      const title = String(ping.title ?? ping.titleEl?.textContent ?? '');
      const color = ping.color || this._theme.accent;
      entries.push({
        key: `create-cursor:${participantId}`,
        kind: 'create-cursor',
        position: ping.position,
        title: '',
        color
      });
      // Desktop keeps the future marker point still and streams a separate
      // italic title chip beside it. Keep the two XR surfaces independent too,
      // so changing text can never stretch or replace the cursor itself.
      if (title.trim()) {
        entries.push({
          key: `create-title:${participantId}`,
          kind: 'create-title',
          position: ping.position,
          title,
          color
        });
      }
    }
    for (const annotation of this.system.annotations?.values?.() || []) {
      if (!annotation.livePosition || performance.now() > (annotation.liveUntil || 0)) continue;
      entries.push({
        key: `move:${annotation.id}`,
        kind: 'move',
        position: annotation.position,
        title: 'Moving…',
        color: annotation.liveColor || this._theme.accent
      });
    }
    for (const [participantId, focus] of this.system.remoteFocus || []) {
      if (focus?.editing === null || focus?.editing === undefined) continue;
      const annotation = this.system.annotations?.get(focus.editing);
      if (!annotation?.position) continue;
      entries.push({
        key: `edit:${participantId}`,
        kind: 'edit',
        position: annotation.position,
        title: String(focus.title || annotation.title || ''),
        color: focus.color || this._theme.accent
      });
    }
    for (const annotationId of this.hoveredIds) {
      if (this.system.selection?.includes(annotationId)) continue;
      const annotation = this.system.annotations?.get(annotationId);
      if (!annotation?.position) continue;
      entries.push({
        key: `hover:${annotationId}`,
        kind: 'hover',
        position: annotation.position,
        title: String(annotation.title || 'Annotation'),
        color: this._theme.text
      });
    }
    return entries;
  }

  createUiCanvasTexture(canvas) {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    // These surfaces remain nearly face-on in XR. Direct linear sampling is
    // crisper on Quest than selecting a reduced mip for small text.
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.anisotropy = Math.min(8, this.system.getRenderer?.()?.capabilities?.getMaxAnisotropy?.() || 1);
    return texture;
  }

  updateUiCanvasTexture(material, uniformName, canvas, resized) {
    if (resized) {
      const previous = material.uniforms[uniformName].value;
      material.uniforms[uniformName].value = this.createUiCanvasTexture(canvas);
      previous?.dispose?.();
    } else {
      material.uniforms[uniformName].value.needsUpdate = true;
    }
  }

  createPresenceSprite() {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 160;
    const texture = this.createUiCanvasTexture(canvas);
    const right = new THREE.Vector3(1, 0, 0);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        presenceMap: { value: texture },
        billboardRight: { value: right }
      },
      vertexShader: `
        varying vec2 vPresenceUv;
        uniform vec3 billboardRight;
        void main() {
          vPresenceUv = uv;
          vec4 worldCenter = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 billboardScale = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
          vec3 billboardPosition = worldCenter.xyz
            + billboardRight * position.x * billboardScale.x
            + vec3(0.0, 1.0, 0.0) * position.y * billboardScale.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(billboardPosition, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vPresenceUv;
        uniform sampler2D presenceMap;
        void main() {
          vec4 label = texture2D(presenceMap, vPresenceUv);
          if (label.a < 0.02) discard;
          gl_FragColor = label;
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    const sprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    sprite.renderOrder = 1002;
    sprite.userData.canvas = canvas;
    sprite.userData.signature = '';
    sprite.userData.aspect = 1;
    sprite.userData.right = right;
    sprite.userData.yaw = Number.NaN;
    sprite.userData.following = false;
    sprite.userData.worldHeight = Number.NaN;
    sprite.userData.sizeZone = -1;
    sprite.userData.inView = false;
    this.group.add(sprite);
    return sprite;
  }

  drawPresenceSprite(sprite, entry) {
    const canvas = sprite.userData.canvas;
    const previousWidth = canvas.width;
    const previousHeight = canvas.height;
    const rawTitle = String(entry.title || '').trim();
    const title = rawTitle.length > PRESENCE_MAX_TITLE_LENGTH
      ? `${rawTitle.slice(0, PRESENCE_MAX_TITLE_LENGTH - 1)}…`
      : rawTitle;
    const signature = `${entry.kind}|${entry.color}|${title}`;
    if (signature === sprite.userData.signature) return;
    const color = entry.color || this._theme.accent;
    let ctx = canvas.getContext('2d');
    if (!title) {
      canvas.width = 160;
      canvas.height = 160;
      ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, 160, 160);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
      ctx.shadowBlur = 18;
      ctx.globalAlpha = 0.58;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(80, 80, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(80, 80, 32, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const hover = entry.kind === 'hover';
      const editing = entry.kind === 'edit' || entry.kind === 'move';
      ctx.font = `${hover ? '' : 'italic '}${hover ? 650 : 600} ${hover ? 48 : 46}px -apple-system, BlinkMacSystemFont, sans-serif`;
      const textWidth = ctx.measureText(title).width;
      const horizontalPadding = hover ? 80 : 100;
      canvas.width = Math.ceil(THREE.MathUtils.clamp(textWidth + horizontalPadding, hover ? 260 : 320, 1024));
      canvas.height = hover ? 128 : 150;
      ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = this._theme.surface;
      ctx.strokeStyle = editing ? color : 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = editing ? 5 : 3;
      ctx.beginPath();
      ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 40);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = this._theme.text;
      ctx.font = `${hover ? 650 : 600} ${hover ? 48 : 46}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      if (hover) {
        ctx.fillText(title, 40, 65);
      } else {
        ctx.fillStyle = this._theme.text;
        ctx.font = 'italic 600 46px -apple-system, BlinkMacSystemFont, sans-serif';
        const textX = 38;
        ctx.fillText(title, textX, 76);
        const caretX = Math.min(canvas.width - 30, textX + ctx.measureText(title).width + 12);
        ctx.fillStyle = color;
        ctx.fillRect(caretX, 43, 4, 66);
      }
    }
    sprite.userData.aspect = canvas.width / canvas.height;
    sprite.userData.signature = signature;
    this.updateUiCanvasTexture(
      sprite.material,
      'presenceMap',
      canvas,
      canvas.width !== previousWidth || canvas.height !== previousHeight
    );
  }

  disposePresenceSprite(sprite) {
    sprite.removeFromParent();
    sprite.material?.uniforms?.presenceMap?.value?.dispose();
    sprite.geometry?.dispose();
    sprite.material?.dispose();
  }

  syncPresence(dt = 0.016) {
    if (typeof document === 'undefined') return;
    const entries = this.collectPresenceEntries();
    const activeKeys = new Set(entries.map((entry) => entry.key));
    for (const [key, sprite] of this.presenceSprites) {
      if (activeKeys.has(key)) continue;
      this.disposePresenceSprite(sprite);
      this.presenceSprites.delete(key);
    }
    if (!entries.length) return;
    const camera = this.getViewCamera();
    if (!camera) return;
    this.group.updateWorldMatrix?.(true, false);
    this.group.getWorldScale(this._parentWorldScale);
    this.getHeadsetWorldPosition(this._cameraWorldPosition);
    const sx = Math.max(1e-6, Math.abs(this._parentWorldScale.x));
    const sy = Math.max(1e-6, Math.abs(this._parentWorldScale.y));
    for (const entry of entries) {
      let sprite = this.presenceSprites.get(entry.key);
      if (!sprite) {
        sprite = this.createPresenceSprite();
        this.presenceSprites.set(entry.key, sprite);
      }
      this.drawPresenceSprite(sprite, entry);
      this._presenceWorldPosition
        .set(entry.position.x, entry.position.y, entry.position.z)
        .applyMatrix4(this.group.matrixWorld);
      const distance = this._cameraWorldPosition.distanceTo(this._presenceWorldPosition);
      const settledTargetYaw = this.targetYawForPoint(this._presenceWorldPosition);
      const inView = this.pointIsInView(this._presenceWorldPosition);
      const enteredView = inView && !sprite.userData.inView;
      const yaw = (enteredView || !Number.isFinite(sprite.userData.yaw))
        ? settledTargetYaw
        : this.stepTrackedYaw(
          sprite.userData.yaw,
          settledTargetYaw,
          sprite.userData.following,
          dt
        );
      sprite.userData.inView = inView;
      sprite.userData.yaw = yaw;
      sprite.userData.following = enteredView ? false : this._trackingFollowing;
      sprite.userData.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      const attachedToMarker = entry.kind === 'hover' || entry.kind === 'edit' ||
        entry.kind === 'move' || entry.kind === 'create-title';
      const sizeZone = this.distanceSizeZone(distance, sprite.userData.sizeZone);
      sprite.userData.sizeZone = sizeZone;
      const targetHeights = !entry.title
        ? CURSOR_HEIGHTS
        : ATTACHED_LABEL_HEIGHTS;
      const sizedWorldHeight = this.stepSize(
        sprite.userData.worldHeight,
        targetHeights[sizeZone],
        dt
      );
      sprite.userData.worldHeight = sizedWorldHeight;
      this._liftDirection.copy(this._cameraWorldPosition).sub(this._presenceWorldPosition);
      if (this._liftDirection.lengthSq() > 1e-10) {
        this._presenceWorldPosition.addScaledVector(this._liftDirection.normalize(), Math.max(0.008, sizedWorldHeight * 0.18));
      }
      const worldWidth = sizedWorldHeight * sprite.userData.aspect;
      if (attachedToMarker) {
        const anchorRadius = entry.kind === 'create-title'
          ? CURSOR_HEIGHTS[sizeZone] * 0.5
          : MARKER_RADII[sizeZone];
        this._presenceWorldPosition.addScaledVector(sprite.userData.right, anchorRadius * 0.82 + worldWidth * 0.5 + 0.008);
      }
      sprite.position.copy(this.group.worldToLocal(this._presenceWorldPosition));
      sprite.scale.set(worldWidth / sx, sizedWorldHeight / sy, 1);
    }
  }

  createToolPreview() {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const texture = this.createUiCanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({
      map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false
    });
    const sprite = new THREE.Sprite(material);
    sprite.name = 'BelowJSAnnotationXRPickup';
    sprite.renderOrder = 1005;
    sprite.visible = false;
    sprite.userData.canvas = canvas;
    sprite.userData.signature = '__unset__';
    this.group.add(sprite);
    return sprite;
  }

  drawToolPreview(sprite, number, holdProgress = null) {
    const progressStep = holdProgress === null ? -1 : Math.round(holdProgress * 48);
    const signature = `${number ?? ''}|${progressStep}`;
    if (sprite.userData.signature === signature) return;
    const canvas = sprite.userData.canvas;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
    ctx.shadowBlur = 20;
    ctx.fillStyle = holdProgress === null ? 'rgba(16, 22, 32, 0.96)' : 'rgba(16, 22, 32, 0.76)';
    ctx.beginPath(); ctx.arc(128, 128, 82, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = holdProgress === null ? this._theme.accent : 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 12;
    ctx.beginPath(); ctx.arc(128, 128, 86, 0, Math.PI * 2); ctx.stroke();
    if (holdProgress !== null && holdProgress > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.98)';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(128, 128, 86, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * holdProgress);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(128, 128, 76, 0, Math.PI * 2); ctx.stroke();
    if (number !== null && number !== undefined) {
      ctx.fillStyle = this._theme.text;
      ctx.font = `700 ${String(number).length > 2 ? 68 : 82}px -apple-system, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(number), 128, 132);
    }
    sprite.material.map.needsUpdate = true;
    sprite.userData.signature = signature;
  }

  updateToolPreview() {
    if (typeof document === 'undefined') return;
    const state = this.authoring.state;
    let position = null;
    let diameter = 0.02;
    let annotationId = null;
    let holdProgress = null;
    if (state.mode === 'move' && state.previewPosition) {
      position = state.previewPosition;
      annotationId = state.annotationId;
      const carrier = this.controllers.find((record) => record.gripMove);
      const pickupAge = carrier?.gripStartedAt
        ? Math.max(0, performance.now() - carrier.gripStartedAt)
        : 180;
      const morph = 1 - Math.exp(-pickupAge / 75);
      diameter = THREE.MathUtils.lerp(0.02, 0.07, morph);
    } else if (state.mode === 'create') {
      position = state.position;
      diameter = 0.055;
    } else if (state.mode === 'idle') {
      const creator = this.controllers.find((record) =>
        record.press && !record.press.target && !record.press.longFired &&
        !record.press.creationBlocked && !record.hoveredTarget &&
        !this.system.isVRMeasurementTriggerActive?.(record.controller) &&
        !this.system.isVRLocomotionIntent?.()
      );
      if (creator) {
        const elapsed = Math.max(0, performance.now() - creator.press.startedAt);
        if (elapsed < HOLD_INTENT_DELAY_MS) {
          if (this.toolPreview) this.toolPreview.visible = false;
          return;
        }
        const orbPoint = this.system.getVRPlacementPosition?.(creator.controller, this._surfaceWorldPosition);
        position = orbPoint && this.system.worldPositionToModel?.(orbPoint);
        holdProgress = THREE.MathUtils.clamp(
          (elapsed - HOLD_INTENT_DELAY_MS) / (HOLD_ACTION_MS - HOLD_INTENT_DELAY_MS), 0, 1
        );
        diameter = THREE.MathUtils.lerp(0.03, 0.055, holdProgress);
      }
    }
    if (!position) {
      if (this.toolPreview) this.toolPreview.visible = false;
      return;
    }
    if (!this.toolPreview) this.toolPreview = this.createToolPreview();
    const ordered = this.system.sortedAnnotations?.() || [];
    let displayNumber = 0;
    let previewNumber = null;
    for (const annotation of ordered) {
      if (!annotation.collapsed) displayNumber += 1;
      if (annotation.id === annotationId) {
        previewNumber = annotation.collapsed ? null : displayNumber;
        break;
      }
    }
    if (annotationId === null) previewNumber = displayNumber + 1;
    this.drawToolPreview(this.toolPreview, previewNumber, holdProgress);
    this.toolPreview.position.set(position.x, position.y, position.z);
    this.group.getWorldScale(this._parentWorldScale);
    this.toolPreview.scale.set(
      diameter / Math.max(1e-6, Math.abs(this._parentWorldScale.x)),
      diameter / Math.max(1e-6, Math.abs(this._parentWorldScale.y)),
      1
    );
    this.toolPreview.visible = true;
  }

  createScaleBarVisual() {
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(), new THREE.Vector3(0, 1, 0)
    ]);
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.18,
      depthTest: false, depthWrite: false, toneMapped: false
    }));
    line.renderOrder = 999;
    const canvas = document.createElement('canvas');
    canvas.width = 420;
    canvas.height = 116;
    const texture = this.createUiCanvasTexture(canvas);
    const right = new THREE.Vector3(1, 0, 0);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        labelMap: { value: texture },
        labelOpacity: { value: 1 },
        billboardRight: { value: right }
      },
      vertexShader: `
        varying vec2 vScaleUv;
        uniform vec3 billboardRight;
        void main() {
          vScaleUv = uv;
          vec4 center = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 size = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
          vec3 p = center.xyz + billboardRight * position.x * size.x
            + vec3(0.0, 1.0, 0.0) * position.y * size.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vScaleUv;
        uniform sampler2D labelMap;
        uniform float labelOpacity;
        void main() {
          vec4 c = texture2D(labelMap, vScaleUv);
          if (c.a < 0.02) discard;
          gl_FragColor = vec4(c.rgb, c.a * labelOpacity);
        }
      `,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false
    });
    const label = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    label.renderOrder = 1003;
    label.userData = {
      canvas, right, hitRegions: [{ x: 0, y: 0, w: 420, h: 116, action: 'select' }],
      signature: '', sizeZone: -1, worldHeight: Number.NaN,
      yaw: Number.NaN, following: false, inView: false
    };
    this.group.add(line, label);
    return { line, label };
  }

  disposeScaleBarVisual(visual) {
    visual.line.removeFromParent();
    visual.line.geometry.dispose();
    visual.line.material.dispose();
    visual.label.removeFromParent();
    visual.label.material.uniforms.labelMap.value.dispose();
    visual.label.geometry.dispose();
    visual.label.material.dispose();
  }

  scaleBarEntries() {
    const entries = [];
    for (const [id, bar] of this.system.scaleBars || []) {
      const data = bar?.data || bar;
      if (data?.a !== undefined && data?.b !== undefined) entries.push({ id, data, preview: false });
    }
    const state = this.authoring.state;
    if (state.mode === 'measure' && state.hoverId !== null && state.hoverId !== undefined) {
      entries.push({ id: 'xr-measure-preview', data: { a: state.annotationId, b: state.hoverId }, preview: true });
    }
    return entries;
  }

  drawScaleLabel(visual, text, active, preview, endpointsCollapsed = false) {
    const canManage = active && !preview && this.canAuthor;
    const signature = `${text}|${active}|${preview}|${canManage}|${endpointsCollapsed}`;
    if (visual.label.userData.signature === signature) return;
    const canvas = visual.label.userData.canvas;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = active || preview ? 'rgba(16, 22, 32, 0.94)' : 'rgba(16, 22, 32, 0.76)';
    ctx.strokeStyle = active || preview ? this._theme.accent : 'rgba(255,255,255,0.18)';
    ctx.lineWidth = active || preview ? 5 : 2;
    ctx.beginPath(); ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 36); ctx.fill(); ctx.stroke();
    ctx.fillStyle = this._theme.text;
    ctx.font = '650 45px -apple-system, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (canManage) {
      const collapseX = 170;
      const deleteX = 315;
      ctx.fillText(text, collapseX / 2, canvas.height / 2 + 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      for (const x of [collapseX, deleteX]) {
        ctx.beginPath(); ctx.moveTo(x, 18); ctx.lineTo(x, canvas.height - 18); ctx.stroke();
      }
      ctx.fillStyle = this._theme.text;
      ctx.font = '650 27px -apple-system, sans-serif';
      ctx.fillText(endpointsCollapsed ? 'Expand' : 'Collapse', collapseX + (deleteX - collapseX) / 2,
        canvas.height / 2 + 2);
      ctx.fillStyle = 'rgba(255, 184, 170, 0.98)';
      ctx.font = '650 27px -apple-system, sans-serif';
      ctx.fillText('Delete', deleteX + (canvas.width - deleteX) / 2, canvas.height / 2 + 2);
      visual.label.userData.hitRegions = [
        { x: 0, y: 0, w: collapseX, h: canvas.height, action: 'select' },
        { x: collapseX, y: 0, w: deleteX - collapseX, h: canvas.height,
          action: 'collapse-scale-bar-ends' },
        { x: deleteX, y: 0, w: canvas.width - deleteX, h: canvas.height, action: 'delete-scale-bar' }
      ];
    } else {
      ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
      visual.label.userData.hitRegions = [
        { x: 0, y: 0, w: canvas.width, h: canvas.height, action: 'select' }
      ];
    }
    visual.label.material.uniforms.labelMap.value.needsUpdate = true;
    visual.label.userData.signature = signature;
  }

  syncScaleBars(dt = 0.016) {
    if (typeof document === 'undefined') return;
    const entries = this.scaleBarEntries();
    const active = new Set(entries.map((entry) => String(entry.id)));
    for (const [id, visual] of this.scaleBarVisuals) {
      if (active.has(String(id))) continue;
      this.disposeScaleBarVisual(visual);
      this.scaleBarVisuals.delete(id);
      if (this._selectedScaleBarId === id) this._selectedScaleBarId = null;
    }
    this.group.getWorldScale(this._parentWorldScale);
    const sx = Math.max(1e-6, Math.abs(this._parentWorldScale.x));
    const sy = Math.max(1e-6, Math.abs(this._parentWorldScale.y));
    const lightState = this.system.options?.diveLighting !== false
      ? this.system.getDiveLightState?.()
      : null;
    for (const entry of entries) {
      const a = this.system.annotations.get(entry.data.a)?.position;
      const b = this.system.annotations.get(entry.data.b)?.position;
      if (!a || !b) continue;
      let visual = this.scaleBarVisuals.get(entry.id);
      if (!visual) {
        visual = this.createScaleBarVisual();
        this.scaleBarVisuals.set(entry.id, visual);
      }
      const points = visual.line.geometry.attributes.position;
      points.setXYZ(0, a.x, a.y, a.z);
      points.setXYZ(1, b.x, b.y, b.z);
      points.needsUpdate = true;
      const selected = entry.preview || this._selectedScaleBarId === entry.id;
      visual.line.material.color.set(selected ? this._theme.accent : 0xffffff);
      // Measured in world units, as the desktop layer does: the endpoints sit in the model's
      // frame, and a model loaded with a scale (or calibrated by a measurement) must read the same.
      this._barStart ??= new THREE.Vector3();
      this._barEnd ??= new THREE.Vector3();
      const distance = this.group.localToWorld(this._barStart.set(a.x, a.y, a.z))
        .distanceTo(this.group.localToWorld(this._barEnd.set(b.x, b.y, b.z)));
      const endpointsCollapsed = [entry.data.a, entry.data.b].every(
        (id) => this.system.annotations.get(id)?.collapsed
      );
      this.drawScaleLabel(visual, `${distance.toFixed(2)} m`, selected, entry.preview, endpointsCollapsed);
      visual.label.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      visual.label.getWorldPosition(this._worldPosition);
      const targetYaw = this.targetYawForPoint(this._worldPosition);
      const inView = this.pointIsInView(this._worldPosition);
      const enteredView = inView && !visual.label.userData.inView;
      visual.label.userData.yaw = (enteredView || !Number.isFinite(visual.label.userData.yaw))
        ? targetYaw
        : this.stepTrackedYaw(
          visual.label.userData.yaw,
          targetYaw,
          visual.label.userData.following,
          dt
        );
      visual.label.userData.following = enteredView ? false : this._trackingFollowing;
      visual.label.userData.inView = inView;
      visual.label.userData.right.set(
        Math.cos(visual.label.userData.yaw),
        0,
        -Math.sin(visual.label.userData.yaw)
      );
      const lightFactor = selected || !lightState
        ? 1
        : (this.system.computeLightFactor?.(
          this._worldPosition,
          lightState,
          XR_DIVE_UNLIT_OPACITY
        ) ?? 1);
      visual.line.material.opacity = (selected ? 0.92 : 0.16) * lightFactor;
      visual.label.material.uniforms.labelOpacity.value = lightFactor;
      const viewerDistance = this._cameraWorldPosition.distanceTo(this._worldPosition);
      const zone = this.distanceSizeZone(viewerDistance, visual.label.userData.sizeZone);
      visual.label.userData.sizeZone = zone;
      const height = this.stepSize(
        visual.label.userData.worldHeight,
        ATTACHED_LABEL_HEIGHTS[zone] * 0.78,
        dt
      );
      visual.label.userData.worldHeight = height;
      visual.label.scale.set(height * (visual.label.userData.canvas.width / 116) / sx, height / sy, 1);
    }
  }

  createNativeEditor() {
    const host = this.system.container || this.system.viewer?.container || document.body;
    const editor = document.createElement('div');
    editor.className = 'bv-annotation-xr-native-editor';
    // Meta's WebXR keyboard reads a real DOM text field. Keep it inside the
    // viewport and focusable (not display:none/off-screen), but visually
    // negligible because the matching field is rendered on the spatial card.
    editor.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'width:2px', 'height:2px',
      'opacity:0.001', 'overflow:hidden', 'z-index:2147483646', 'pointer-events:none'
    ].join(';');
    editor.innerHTML = `
      <input type="text" inputmode="text" enterkeyhint="done" autocomplete="off"
        autocapitalize="sentences" spellcheck="true" maxlength="120" aria-label="Annotation title">
      <textarea inputmode="text" enterkeyhint="done" autocapitalize="sentences"
        spellcheck="true" maxlength="4000" aria-label="Annotation notes"></textarea>
    `;
    const title = editor.querySelector('input');
    const notes = editor.querySelector('textarea');
    let blurTimer = null;
    const syncFromDom = (event = null) => {
      const state = this.authoring.state;
      if (state.mode !== 'create' && state.mode !== 'edit') return;
      const source = event?.currentTarget || document.activeElement;
      // Only the native field which emitted this event owns that value. This
      // prevents an inactive field from overwriting the one being replaced.
      if (this._nativeKeyboardState?.input === source) {
        this._nativeKeyboardState.started = true;
      }
      if (source === title) {
        state.title = title.value.slice(0, 120);
      } else if (source === notes) {
        state.notes = notes.value.slice(0, 4000);
      }
      else {
        state.title = title.value.slice(0, 120);
        state.notes = notes.value.slice(0, 4000);
      }
      this.authoring.syncDraft();
      this.authoring.onChange?.(state);
      // XR rendering may be throttled while the system keyboard owns focus;
      // update the canvas now so its next compositor frame has current text.
      this.updatePanel(0);
    };
    const commitAfterKeyboardDismiss = (event = null) => {
      if (this._nativeKeyboardState?.input === event?.currentTarget) {
        this._nativeKeyboardState = null;
      }
      clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (document.activeElement === title || document.activeElement === notes) return;
        const state = this.authoring.state;
        // Creation is intentionally one-step: Quest Done creates the point.
        // Existing annotations keep their desktop-style two-field form open
        // after Done so Notes can be edited and Save explicitly commits both.
        if (state.mode === 'create') {
          if (String(state.title || '').trim()) this.authoring.save();
          else this.authoring.cancel();
        }
      }, 0);
    };
    for (const input of [title, notes]) {
      input.style.cssText = [
        'display:block', 'position:absolute', 'left:0', 'top:0',
        'width:2px', 'height:2px', 'border:0', 'padding:0',
        'font-size:16px', 'pointer-events:auto'
      ].join(';');
      input.addEventListener('input', syncFromDom);
      input.addEventListener('blur', commitAfterKeyboardDismiss);
      // Physical keyboards still expose key events. Quest's system keyboard
      // does not, so blur above is the authoritative Done path.
      input.addEventListener('keydown', (event) => {
        // Keep text-editing keys inside the native field. In particular,
        // Backspace must edit the title/notes rather than reaching viewer or
        // host shortcuts while Meta's keyboard owns focus.
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          this.authoring.cancel();
        } else if (event.key === 'Enter' && input === title) {
          event.preventDefault();
          this.authoring.save();
        } else if (event.key === 'Enter' && input === notes && !event.shiftKey) {
          event.preventDefault();
          this.authoring.save();
        }
      });
    }
    host.appendChild(editor);
    this.nativeEditor = {
      root: editor,
      title,
      notes,
      syncFromDom,
      cancelPendingBlur: () => {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
    };
    return this.nativeEditor;
  }

  syncNativeEditor(state = this.authoring.state) {
    if (typeof document === 'undefined') return;
    const editing = state?.mode === 'create' || state?.mode === 'edit';
    if (!editing) {
      this.disposeNativeEditor();
      return;
    }
    const editor = this.nativeEditor || this.createNativeEditor();
    const keyboardInput = this._nativeKeyboardState?.input;
    if (document.activeElement !== editor.title && keyboardInput !== editor.title) {
      editor.title.value = state.title || '';
    }
    if (document.activeElement !== editor.notes && keyboardInput !== editor.notes) {
      editor.notes.value = state.notes || '';
    }
  }

  focusNativeEditor(field = 'title') {
    this.syncNativeEditor();
    const input = field === 'notes' ? this.nativeEditor?.notes : this.nativeEditor?.title;
    if (!input) return;
    // Plain focus() is the documented Meta Browser trigger for the WebXR
    // system keyboard. It must be populated before focus, but after focus its
    // value belongs entirely to Meta's replacement session. Deliberately
    // select the whole populated field: Quest's documented first-key replace
    // behaviour is the operation the UI promises, not something to disguise.
    this._nativeKeyboardState = { input, started: false };
    const otherInput = input === this.nativeEditor?.title
      ? this.nativeEditor?.notes
      : this.nativeEditor?.title;
    if (typeof document !== 'undefined' && document.activeElement === otherInput) {
      otherInput.blur?.();
    }
    input.focus?.();
    input.select?.();
    if (this.panel) this.panel.userData.signature = '';
  }

  disposeNativeEditor() {
    this._nativeKeyboardState = null;
    this.nativeEditor?.cancelPendingBlur?.();
    this.nativeEditor?.root?.remove();
    this.nativeEditor = null;
  }

  panelState() {
    const state = this.authoring.state;
    if (state.mode === 'create') {
      return {
        mode: 'create',
        annotation: {
          id: 'xr-create', title: state.title, notes: state.notes,
          position: state.position
        }
      };
    }
    // `openPanelFor` survives the optimistic temporary-id -> server-id
    // reconciliation. Selection can be momentarily empty during that swap, so
    // it cannot be the sole source of truth for a card that was explicitly
    // asked to remain open after creation.
    const annotationId = state.annotationId ?? this.system.openPanelFor ?? this.system.selection?.[0];
    const source = this.system.annotations.get(annotationId);
    if (!source) return null;
    if (state.mode === 'edit') {
      return { mode: 'edit', annotation: { ...source, title: state.title, notes: state.notes } };
    }
    return { mode: state.mode === 'idle' ? 'view' : state.mode, annotation: source };
  }

  beginCreationPanelSettle(annotation, { snapToViewSize = false } = {}) {
    this._creationPanelSettle = {
      from: this._panelWorldPosition.clone(),
      headsetOrigin: this._cameraWorldPosition.clone(),
      annotationPosition: { ...annotation.position },
      snapToViewSize,
      locomotionSeen: false
    };
  }

  creationPanelSettleMatches(annotation) {
    const saved = this._creationPanelSettle?.annotationPosition;
    const current = annotation?.position;
    if (!saved || !current) return false;
    return Math.abs(saved.x - current.x) < 1e-6 &&
      Math.abs(saved.y - current.y) < 1e-6 &&
      Math.abs(saved.z - current.z) < 1e-6;
  }

  updateCreationPanelSettle() {
    const settle = this._creationPanelSettle;
    if (!settle) return false;
    if (this.system.isVRLocomotionIntent?.()) settle.locomotionSeen = true;
    if (settle.locomotionSeen &&
        this._cameraWorldPosition.distanceTo(settle.headsetOrigin) >= CREATE_PANEL_REPOSITION_DISTANCE) {
      // The saved card has served its confirmation purpose. Dismiss it after
      // deliberate locomotion instead of animating a large spatial surface
      // across the user's view toward a marker which may now be off-screen.
      this._creationPanelSettle = null;
      this.system.setXRPanelFocus?.(null);
      this.system.select?.([]);
      this.panel?.removeFromParent();
      return true;
    }
    this._panelWorldPosition.copy(settle.from);
    return true;
  }

  updatePanel(dt = 0.016) {
    const panelState = this.panelState();
    const annotation = panelState?.annotation;
    if (!annotation) {
      this.panel?.removeFromParent();
      this._panelYaw = Number.NaN;
      this._panelFollowing = false;
      this._panelWorldWidth = Number.NaN;
      this._panelSizeZone = -1;
      this._panelInView = false;
      this._creationPanelPlaced = false;
      this._creationPanelSettle = null;
      return;
    }
    if (this.controllers.some((record) => record.gripMove)) {
      // The numbered marker already becomes the placement orb during a grab.
      // Keep the large card out of that manipulation and reopen it once at
      // the committed point instead of letting it fly through the scene.
      this.panel?.removeFromParent();
      return;
    }
    if (!this.panel) this.panel = this.createPanel();
    const signature = [panelState.mode, annotation.id, annotation.title, annotation.notes,
      annotation.created_by, annotation.created_at, this.canAuthor,
      this.authoring.state.field, this.panel.userData.hoverAction,
      this.controllers.some((record) => record.gripMove),
      this._nativeKeyboardState?.started ? 1 : 0].join('|');
    if (this.panel.userData.canvas && signature !== this.panel.userData.signature) {
      this.drawPanel(annotation, panelState.mode, signature);
    }
    if (this.panel.parent !== this.group) this.group.add(this.panel);
    const camera = this.getViewCamera();
    if (camera) {
      this.group.updateWorldMatrix?.(true, false);
      this.getHeadsetWorldPosition(this._cameraWorldPosition);
      this.group.getWorldScale(this._parentWorldScale);
      const annotationPosition = annotation.position;
      this._worldPosition
        .set(annotationPosition.x, annotationPosition.y, annotationPosition.z)
        .applyMatrix4(this.group.matrixWorld);
      const creating = panelState.mode === 'create';
      if (creating && !this._creationPanelPlaced) {
        // Quest's system keyboard restricts movement. Place the creation card
        // once in guaranteed readable gaze space, while leaving the numbered
        // point at the measurement orb where it will actually be saved.
        this._liftDirection.copy(this._cameraForward);
        if (this._liftDirection.lengthSq() < 1e-8) this._liftDirection.set(0, 0, -1);
        this._liftDirection.normalize();
        this._creationPanelWorldPosition
          .copy(this._cameraWorldPosition)
          .addScaledVector(this._liftDirection, CREATE_PANEL_DISTANCE);
        this._creationPanelPlaced = true;
      } else if (!creating) {
        this._creationPanelPlaced = false;
      }
      const settlingCreate = !creating && !!this._creationPanelSettle;
      const panelAnchor = creating
        ? this._creationPanelWorldPosition
        : settlingCreate
          ? this._panelWorldPosition
          : this._worldPosition;
      const distance = this._cameraWorldPosition.distanceTo(panelAnchor);
      // The entire card is one spatial surface: background, text, fields and
      // hit regions share the marker's quiet dead-zone/eased yaw. It catches
      // up immediately only when newly opened or entering view.
      const targetYaw = this.targetYawForPoint(panelAnchor);
      const inView = this.pointIsInView(panelAnchor);
      const enteredView = inView && !this._panelInView;
      this._panelYaw = (enteredView || !Number.isFinite(this._panelYaw))
        ? targetYaw
        : this.stepTrackedYaw(this._panelYaw, targetYaw, this._panelFollowing, dt);
      this._panelFollowing = enteredView ? false : this._trackingFollowing;
      this._panelInView = inView;
      this._panelRight.set(Math.cos(this._panelYaw), 0, -Math.sin(this._panelYaw));
      const canvas = this.panel.userData.canvas;
      const canvasWidth = canvas?.width || PANEL_MIN_WIDTH;
      this._panelSizeZone = this.distanceSizeZone(distance, this._panelSizeZone);
      // Use the same world-units-per-texture-pixel as the attached title chip.
      // This preserves its readable angular text size through all four bands;
      // a single global width cap made distant panels progressively tiny.
      const panelTargets = ATTACHED_LABEL_HEIGHTS.map((height) =>
        canvasWidth * height / 128 * PANEL_WORLD_SCALE
      );
      const panelTargetWidth = panelTargets[this._panelSizeZone];
      // The compact creation chip and finished annotation card have very
      // different canvas widths. On confirmation, open the finished card at
      // its real readable size on the exact same spatial centre; easing from
      // the chip width made the first frames look narrow, stretched and as if
      // the card had jumped away from where the user was typing.
      if (this._creationPanelSettle?.snapToViewSize) {
        this._panelWorldWidth = panelTargetWidth;
        this._creationPanelSettle.snapToViewSize = false;
      } else {
        this._panelWorldWidth = this.stepSize(
          this._panelWorldWidth,
          panelTargetWidth,
          dt
        );
      }
      const worldWidth = this._panelWorldWidth;
      const worldHeight = worldWidth *
        (this.panel.userData.aspect || (PANEL_INITIAL_HEIGHT / PANEL_WIDTH));
      const markerRadius = MARKER_RADII[this._panelSizeZone] || MARKER_RADII[0];
      if (creating) {
        this._panelWorldPosition.copy(this._creationPanelWorldPosition);
      } else {
        this._panelAttachedWorldPosition
          .copy(this._worldPosition)
          .addScaledVector(this._worldUp, worldHeight * 0.5 + markerRadius * 0.65 + 0.02);
        if (!this.updateCreationPanelSettle()) {
          this._panelWorldPosition.copy(this._panelAttachedWorldPosition);
        }
      }
      this.panel.position.copy(this.group.worldToLocal(this._panelWorldPosition));
      this.panel.scale.set(
        worldWidth / Math.max(1e-6, Math.abs(this._parentWorldScale.x)),
        worldHeight / Math.max(1e-6, Math.abs(this._parentWorldScale.y)),
        1
      );
      this.panel.userData.right = this._panelRight;
    }
  }

  createPanel() {
    const canvas = document.createElement('canvas');
    canvas.width = PANEL_WIDTH;
    canvas.height = PANEL_INITIAL_HEIGHT;
    const texture = this.createUiCanvasTexture(canvas);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        panelMap: { value: texture },
        billboardRight: { value: this._panelRight },
        billboardUp: { value: this._worldUp }
      },
      vertexShader: `
        varying vec2 vPanelUv;
        uniform vec3 billboardRight;
        uniform vec3 billboardUp;
        void main() {
          vPanelUv = uv;
          vec4 worldCenter = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 panelScale = vec2(
            length(modelMatrix[0].xyz),
            length(modelMatrix[1].xyz)
          );
          vec3 panelPosition = worldCenter.xyz
            + billboardRight * position.x * panelScale.x
            + billboardUp * position.y * panelScale.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(panelPosition, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vPanelUv;
        uniform sampler2D panelMap;
        void main() {
          vec4 panel = texture2D(panelMap, vPanelUv);
          if (panel.a < 0.02) discard;
          gl_FragColor = panel;
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    panel.scale.set(1, PANEL_INITIAL_HEIGHT / PANEL_WIDTH, 1);
    panel.userData.canvas = canvas;
    panel.userData.aspect = PANEL_INITIAL_HEIGHT / PANEL_WIDTH;
    panel.renderOrder = 1001;
    return panel;
  }

  drawPanelButton(ctx, region, label, danger = false, disabled = false, primary = false) {
    const hovered = !disabled && this.panel.userData.hoverAction === region.action;
    ctx.fillStyle = disabled
      ? 'rgba(255, 255, 255, 0.025)'
      : hovered
        ? (danger ? 'rgba(255, 117, 92, 0.28)' : 'rgba(100, 181, 246, 0.27)')
        : primary
          ? 'rgba(72, 154, 218, 0.25)'
          : 'rgba(255, 255, 255, 0.055)';
    ctx.strokeStyle = disabled
      ? 'rgba(255, 255, 255, 0.09)'
      : hovered
        ? (danger ? 'rgba(255, 135, 112, 0.9)' : this._theme.accent)
        : primary
          ? this._theme.accent
          : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = hovered ? 4 : 2;
    ctx.beginPath();
    ctx.roundRect(region.x, region.y, region.w, region.h, 18);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = disabled
      ? 'rgba(255, 255, 255, 0.34)'
      : (danger ? 'rgba(255, 184, 170, 0.98)' : this._theme.text);
    ctx.font = '650 32px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, region.x + region.w / 2, region.y + region.h / 2 + 1);
  }

  drawPanel(annotation, mode = 'view', signature = '') {
    const canvas = this.panel.userData.canvas;
    const previousWidth = canvas.width;
    const previousHeight = canvas.height;
    const theme = this._theme || readAnnotationTheme();
    let ctx = canvas.getContext('2d');
    const changedAnnotation = this.panel.userData.annotationId !== annotation.id;
    const completingCreate = changedAnnotation && this.panel.userData.mode === 'create' &&
      mode === 'view' && this._creationPanelPlaced;
    const continuingCreateSettle = changedAnnotation && mode === 'view' &&
      this.creationPanelSettleMatches(annotation);
    const creating = mode === 'create';
    const editing = mode === 'edit';
    const title = String(annotation.title || (creating ? 'Title' : 'Annotation'));
    const notes = String(annotation.notes || '').trim();
    const metaParts = [];
    if (annotation.created_by) metaParts.push(String(annotation.created_by));
    if (annotation.created_at) {
      const date = new Date(annotation.created_at);
      if (!Number.isNaN(date.getTime())) metaParts.push(date.toLocaleDateString());
    }
    const meta = metaParts.join(' · ');
    ctx.font = '650 58px -apple-system, BlinkMacSystemFont, sans-serif';
    const titleWidth = ctx.measureText(title).width;
    ctx.font = '400 40px -apple-system, BlinkMacSystemFont, sans-serif';
    const notesWidth = notes ? ctx.measureText(notes).width : 0;
    ctx.font = '500 34px -apple-system, BlinkMacSystemFont, sans-serif';
    const metaWidth = meta ? ctx.measureText(meta).width : 0;
    const authoringCardMinWidth = this.canAuthor && !creating ? 700 : 0;
    canvas.width = Math.ceil(THREE.MathUtils.clamp(
      Math.max(
        titleWidth + (creating ? 100 : 84),
        creating ? 0 : notesWidth + 84,
        creating ? 0 : metaWidth + 84,
        editing ? 760 : authoringCardMinWidth
      ),
      PANEL_MIN_WIDTH, PANEL_MAX_WIDTH
    ));
    ctx = canvas.getContext('2d');
    ctx.font = '650 58px -apple-system, BlinkMacSystemFont, sans-serif';
    const titleLines = wrapText(ctx, title, canvas.width - 84).slice(0, 2);
    ctx.font = '400 40px -apple-system, BlinkMacSystemFont, sans-serif';
    const notesLines = notes ? wrapText(ctx, notes, canvas.width - 84).slice(0, 4) : [];
    const titleHeight = Math.max(1, titleLines.length) * 64;
    const notesHeight = notesLines.length ? (18 + notesLines.length * 48) : 0;
    const metaHeight = meta ? 52 : 0;
    const footerHeight = creating ? 0 : (this.canAuthor || mode !== 'view' ? 106 : 0);
    const editHeight = editing ? 260 : 0;
    const instructionHeight = mode === 'move' || mode === 'measure' ? 72 : 0;
    canvas.height = creating
      ? 150
      : THREE.MathUtils.clamp(
        34 + (editing ? 62 : titleHeight + notesHeight + metaHeight) +
          editHeight + instructionHeight + footerHeight + 28,
        150, editing ? 590 : 540
      );
    this.panel.userData.aspect = canvas.height / canvas.width;
    if (completingCreate) {
      this.beginCreationPanelSettle(annotation, { snapToViewSize: true });
    } else if (changedAnnotation && !continuingCreateSettle) {
      this._creationPanelSettle = null;
      this._panelYaw = Number.NaN;
      this._panelFollowing = false;
      this._panelWorldWidth = Number.NaN;
      this._panelSizeZone = -1;
      this._panelInView = false;
    }
    ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Glass surface: translucent charcoal, hairline white border, and a faint
    // top-edge sheen — no thick saturated frame to shimmer in the lenses.
    ctx.fillStyle = theme.panel;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 24);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(28, 7); ctx.lineTo(canvas.width - 28, 7); ctx.stroke();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    let cursorY = 34;
    const regions = [];
    if (creating) {
      // Quest's system keyboard owns input while this is visible, so render
      // the same compact streamed-title language collaborators see. Done is
      // the confirmation; there are deliberately no unreachable XR buttons.
      const value = String(annotation.title || '');
      ctx.fillStyle = value ? theme.text : 'rgba(255,255,255,0.38)';
      ctx.font = `${value ? 'italic ' : ''}600 46px -apple-system, BlinkMacSystemFont, sans-serif`;
      const shown = fitCanvasText(ctx, value || 'Title', canvas.width - 100, !!value);
      ctx.fillText(shown, 42, 91);
      const caretX = value
        ? Math.min(canvas.width - 42, 42 + ctx.measureText(shown).width + 12)
        : 42;
      ctx.fillStyle = theme.accent;
      ctx.fillRect(caretX, 47, 4, 66);
      cursorY = 116;
    } else if (editing) {
      ctx.fillStyle = theme.text;
      ctx.font = '650 48px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('Replace annotation text', 42, 74);
      cursorY = 102;
      const fieldWidth = canvas.width - 84;
      const fields = [
        { action: 'field-title', y: cursorY, h: 82, placeholder: 'Title', value: annotation.title },
        { action: 'field-notes', y: cursorY + 98, h: 116, placeholder: 'Notes (optional)', value: annotation.notes }
      ];
      for (const field of fields) {
        const fieldName = field.action === 'field-title' ? 'title' : 'notes';
        const active = this.authoring.state.field === fieldName;
        const nativeInput = fieldName === 'title' ? this.nativeEditor?.title : this.nativeEditor?.notes;
        const replacing = active && !!field.value &&
          this._nativeKeyboardState?.input === nativeInput &&
          !this._nativeKeyboardState.started;
        ctx.fillStyle = active ? 'rgba(100, 181, 246, 0.12)' : 'rgba(255, 255, 255, 0.045)';
        ctx.strokeStyle = active ? theme.accent : 'rgba(255, 255, 255, 0.18)';
        ctx.lineWidth = active ? 4 : 2;
        ctx.beginPath(); ctx.roundRect(42, field.y, fieldWidth, field.h, 18); ctx.fill(); ctx.stroke();
        ctx.fillStyle = active ? theme.accent : theme.muted;
        ctx.font = '650 18px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(`REPLACE ${fieldName.toUpperCase()}`, 62, field.y + 26);
        ctx.fillStyle = field.value ? theme.text : 'rgba(255,255,255,0.38)';
        ctx.font = '500 34px -apple-system, BlinkMacSystemFont, sans-serif';
        const display = String(field.value || field.placeholder).replace(/\n/g, ' ');
        const shown = fitCanvasText(ctx, display, fieldWidth - 48);
        const baseline = field.y + 66;
        if (replacing) {
          const selectionWidth = Math.min(fieldWidth - 28, ctx.measureText(shown).width + 18);
          ctx.fillStyle = 'rgba(100, 181, 246, 0.42)';
          ctx.beginPath();
          ctx.roundRect(54, baseline - 38, selectionWidth, 49, 7);
          ctx.fill();
          ctx.fillStyle = theme.text;
        }
        ctx.fillText(shown, 62, baseline);
        regions.push({ x: 42, y: field.y, w: fieldWidth, h: field.h, action: field.action });
      }
      cursorY += 232;
    } else {
      ctx.fillStyle = theme.text;
      ctx.font = '650 58px -apple-system, BlinkMacSystemFont, sans-serif';
      titleLines.forEach((line, index) => ctx.fillText(line, 42, 80 + index * 64));
      cursorY = 34 + titleHeight;
      if (notesLines.length) {
        cursorY += 18;
        ctx.fillStyle = theme.text;
        ctx.font = '400 40px -apple-system, BlinkMacSystemFont, sans-serif';
        notesLines.forEach((line, index) => ctx.fillText(line, 42, cursorY + 40 + index * 48));
        cursorY += notesLines.length * 48;
      }
      if (meta) {
        cursorY += 22;
        ctx.fillStyle = theme.muted;
        ctx.font = '500 34px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(meta, 42, cursorY + 34);
        cursorY += 44;
      }
      if (mode === 'move' || mode === 'measure') {
        cursorY += 18;
        ctx.fillStyle = theme.muted;
        ctx.font = '500 31px -apple-system, BlinkMacSystemFont, sans-serif';
        const instruction = mode === 'move'
          ? (this.controllers.some((record) => record.gripMove)
            ? 'Release grip to place'
            : 'Point + squeeze, or grab it with the orb')
          : mode === 'measure'
            ? 'Point and trigger another marker'
            : '';
        ctx.fillText(instruction, 42, cursorY + 36);
        cursorY += 58;
      }
    }

    const actionRows = [];
    if (editing) actionRows.push([
      ['cancel', 'Cancel'],
      ['save', 'Save', false, !String(annotation.title || '').trim(), true]
    ]);
    else if (mode === 'move' || mode === 'measure') actionRows.push([['cancel', 'Cancel']]);
    else if (!creating && this.canAuthor) {
      actionRows.push([
        mode === 'delete' ? ['confirm-delete', 'Confirm?', true] : ['delete', 'Delete', true],
        ['measure', 'Measure'], ['edit', 'Edit', false, false, true]
      ]);
    }
    if (actionRows.length) {
      const gap = 14;
      const x0 = 42;
      const firstY = canvas.height - (actionRows.length === 2 ? 156 : 86);
      actionRows.forEach((actions, rowIndex) => {
        const y = firstY + rowIndex * 70;
        const buttonWidth = (canvas.width - 84 - gap * (actions.length - 1)) / actions.length;
        actions.forEach(([action, label, danger, disabled, primary], index) => {
          const region = {
            x: x0 + index * (buttonWidth + gap), y, w: buttonWidth, h: 58,
            action: disabled ? 'noop' : action
          };
          regions.push({
            ...region,
            x: region.x - 3,
            y: region.y - 4,
            w: region.w + 6,
            h: region.h + 8
          });
          this.drawPanelButton(ctx, region, label, danger, disabled, primary);
        });
      });
    }
    // The card itself blocks through-targeting and empty-space create holds;
    // action regions stay first so their more specific hit wins.
    regions.push({ x: 0, y: 0, w: canvas.width, h: canvas.height, action: 'noop' });
    this.updateUiCanvasTexture(
      this.panel.material,
      'panelMap',
      canvas,
      canvas.width !== previousWidth || canvas.height !== previousHeight
    );
    this.panel.userData.annotationId = annotation.id;
    this.panel.userData.title = annotation.title;
    this.panel.userData.notes = annotation.notes;
    this.panel.userData.createdBy = annotation.created_by;
    this.panel.userData.createdAt = annotation.created_at;
    this.panel.userData.mode = mode;
    this.panel.userData.hitRegions = regions;
    this.panel.userData.signature = signature;
  }

  dispose() {
    this.cancelAuthoring();
    for (const record of this.controllers) {
      const {
        controller, onSelectStart, onSelectEnd, onSelect, onSqueezeStart, onSqueezeEnd,
        onConnected, onDisconnected, ray
      } = record;
      controller.removeEventListener('selectstart', onSelectStart);
      controller.removeEventListener('selectend', onSelectEnd);
      controller.removeEventListener('select', onSelect);
      controller.removeEventListener('squeezestart', onSqueezeStart);
      controller.removeEventListener('squeezeend', onSqueezeEnd);
      controller.removeEventListener('connected', onConnected);
      controller.removeEventListener('disconnected', onDisconnected);
      ray.removeFromParent();
      ray.userData.reticle?.userData?.holdArc?.geometry?.dispose();
      ray.userData.reticle?.userData?.holdArc?.material?.dispose();
      ray.userData.reticle?.geometry?.dispose();
      ray.userData.reticle?.material?.dispose();
      ray.geometry.dispose();
      ray.material.dispose();
    }
    this.controllers = [];
    if (this._onXRSessionChange) {
      this._xrSessionRenderer?.xr?.removeEventListener?.('sessionstart', this._onXRSessionChange);
      this._xrSessionRenderer?.xr?.removeEventListener?.('sessionend', this._onXRSessionChange);
      this._onXRSessionChange = null;
      this._xrSessionRenderer = null;
    }
    this.disposeMarkerMeshes();
    for (const sprite of this.presenceSprites.values()) this.disposePresenceSprite(sprite);
    this.presenceSprites.clear();
    this.panel?.material?.uniforms?.panelMap?.value?.dispose();
    this.panel?.geometry?.dispose();
    this.panel?.material?.dispose();
    this.disposeNativeEditor();
    this.toolPreview?.material?.map?.dispose();
    this.toolPreview?.geometry?.dispose();
    this.toolPreview?.material?.dispose();
    for (const visual of this.scaleBarVisuals.values()) this.disposeScaleBarVisual(visual);
    this.scaleBarVisuals.clear();
    this.group.removeFromParent();
    this.group.clear();
  }
}
