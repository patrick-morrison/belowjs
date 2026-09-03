import * as THREE from 'three';

const PANEL_WIDTH = 1024;
const PANEL_INITIAL_HEIGHT = 220;
const PANEL_MIN_WIDTH = 420;
const PANEL_MAX_WIDTH = 920;
const DEFAULT_RAY_LENGTH = 6;
const MAX_RAY_LENGTH = 30;
const OCCLUDED_MARKER_OPACITY = 0.22;
const OCCLUSION_EVERY_N_FRAMES = 3;   // recompute visibility every 3rd frame
const OCCLUSION_CONFIRMATIONS = 3;
const MARKER_ATLAS_CELL = 128;
const MARKER_ATLAS_COLUMNS = 32;
const PRESENCE_MAX_TITLE_LENGTH = 52;
const TRACK_START_ANGLE = THREE.MathUtils.degToRad(10);
const TRACK_STOP_ANGLE = THREE.MathUtils.degToRad(1.5);
const TRACK_RESPONSE = 4.5;
const HEAD_SETTLE_DELAY = 0.14;
const HEAD_STILL_RATE = THREE.MathUtils.degToRad(20);
const CLOSE_DISTANCE = 2.4;
const FAR_DISTANCE = 6;
const DISTANCE_HYSTERESIS = 0.35;
const SIZE_RESPONSE = 5.5;
const MARKER_RADII = [0.06, 0.145, 0.3];
const ATTACHED_LABEL_HEIGHTS = MARKER_RADII.map((radius) => radius * 2);
const CREATE_LABEL_HEIGHTS = [0.15, 0.3, 0.6];
const CURSOR_HEIGHTS = [0.085, 0.17, 0.24];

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
    this.interaction = options.interaction || 'select';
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
    this._presenceWorldPosition = new THREE.Vector3();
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
    this._markerTint = null;
    this._markerTintAmount = null;
    this._markerSize = null;
    this._markerSizeZone = null;
    this._markerInView = null;
    this._markerRightAttr = null;
    this._haloRightAttr = null;
    this._markerTintAttr = null;
    this._markerTintAmountAttr = null;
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
        rayFade: 0,
        onSelect: null,
        onConnected: null,
        onDisconnected: null
      };
      record.onSelect = (event) => this.selectFromController(controller, event);
      record.onConnected = (event) => {
        record.connected = true;
        record.inputSource = event?.data || event?.inputSource || record.inputSource;
      };
      record.onDisconnected = () => {
        record.connected = false;
        record.inputSource = null;
        record.hoveredId = undefined;
        record.rayFade = 0;
        ray.visible = false;
      };
      controller.add(ray);
      controller.addEventListener('connected', record.onConnected);
      controller.addEventListener('disconnected', record.onDisconnected);
      const onSelect = record.onSelect;
      controller.addEventListener('selectstart', onSelect);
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

  getControllerHit(controller) {
    const hitTarget = this.markerHitMesh || this.markerMesh;
    if (!this.group.visible || !hitTarget || this.interaction !== 'select') return;
    controller.updateWorldMatrix?.(true, false);
    hitTarget.updateWorldMatrix?.(true, false);
    this._matrix.identity().extractRotation(controller.matrixWorld);
    this._origin.setFromMatrixPosition(controller.matrixWorld);
    this._direction.set(0, 0, -1).applyMatrix4(this._matrix).normalize();
    this._raycaster.set(this._origin, this._direction);
    this._raycaster.far = MAX_RAY_LENGTH;
    return this._raycaster.intersectObject(hitTarget, false)[0] || null;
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
    this._markerTint = null;
    this._markerTintAmount = null;
    this._markerSize = null;
    this._markerSizeZone = null;
    this._markerInView = null;
    this._markerRightAttr = null;
    this._haloRightAttr = null;
    this._markerTintAttr = null;
    this._markerTintAmountAttr = null;
    this.markerAtlasTexture?.dispose();
    this.markerAtlasTexture = null;
  }

  createMarkerAtlas(count) {
    if (typeof document === 'undefined') return null;
    const columns = Math.min(MARKER_ATLAS_COLUMNS, Math.max(1, count));
    const rows = Math.max(1, Math.ceil(count / columns));
    const canvas = document.createElement('canvas');
    canvas.width = columns * MARKER_ATLAS_CELL;
    canvas.height = rows * MARKER_ATLAS_CELL;
    const ctx = canvas.getContext('2d');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let index = 0; index < count; index += 1) {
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
      const digits = String(index + 1).length;
      ctx.font = `700 ${digits > 2 ? 36 : 44}px -apple-system, sans-serif`;
      ctx.fillText(String(index + 1), x, y + 2);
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
        attribute vec3 annotationTint;
        attribute float annotationTintAmount;
        varying vec2 vAnnotationUv;
        varying float vAnnotationOpacity;
        varying vec3 vAnnotationTint;
        varying float vAnnotationTintAmount;
        uniform vec2 atlasScale;
        void main() {
          vAnnotationUv = uv * atlasScale + annotationUvOffset;
          vAnnotationOpacity = annotationOpacity;
          vAnnotationTint = annotationTint;
          vAnnotationTintAmount = annotationTintAmount;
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
        varying vec3 vAnnotationTint;
        varying float vAnnotationTintAmount;
        void main() {
          vec4 marker = texture2D(markerAtlas, vAnnotationUv);
          if (marker.a < 0.08) discard;
          float paleInk = smoothstep(0.5, 0.86, max(marker.r, max(marker.g, marker.b)));
          marker.rgb = mix(marker.rgb, vAnnotationTint, vAnnotationTintAmount * (1.0 - paleInk));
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
    const atlas = this.createMarkerAtlas(annotations.length);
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
    this._markerTint = new Float32Array(annotations.length * 3);
    this._markerTintAmount = new Float32Array(annotations.length);
    this._markerTintAttr = new THREE.InstancedBufferAttribute(this._markerTint, 3);
    this._markerTintAmountAttr = new THREE.InstancedBufferAttribute(this._markerTintAmount, 1);
    this._markerTintAttr.setUsage(THREE.DynamicDrawUsage);
    this._markerTintAmountAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('annotationTint', this._markerTintAttr);
    geometry.setAttribute('annotationTintAmount', this._markerTintAmountAttr);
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
    // Once XR supplies a settled headset yaw all labels share that view plane.
    // Fall back to the viewer position for non-XR tests and the first frame.
    if (Number.isFinite(this._settledHeadYaw)) return this._settledHeadYaw;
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

  immediateHeadYaw(fallback) {
    return Number.isFinite(this._rawHeadYaw) ? this._rawHeadYaw : fallback;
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
    if (currentZone === 2) return distance < FAR_DISTANCE - DISTANCE_HYSTERESIS ? 1 : 2;
    if (currentZone === 1) {
      if (distance < CLOSE_DISTANCE - DISTANCE_HYSTERESIS) return 0;
      if (distance > FAR_DISTANCE + DISTANCE_HYSTERESIS) return 2;
      return 1;
    }
    if (distance < CLOSE_DISTANCE) return 0;
    if (distance > FAR_DISTANCE) return 2;
    return 1;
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
      this._localPosition.set(annotation.position.x, annotation.position.y, annotation.position.z);
      this._worldPosition.copy(this._localPosition).applyMatrix4(this.group.matrixWorld);
      this._occAnchorWorld.copy(this._worldPosition); // surface point, before the camera-ward lift
      const distance = camera ? this._cameraWorldPosition.distanceTo(this._worldPosition) : 4;
      if (camera && this._markerYaw && this._markerRight) {
        const targetYaw = this.targetYawForPoint(this._worldPosition);
        const inView = this.pointIsInView(this._worldPosition);
        const enteredView = inView && !this._markerInView[index];
        const yaw = enteredView
          ? this.immediateHeadYaw(targetYaw)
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
      if (annotation.collapsed) worldRadius *= 0.55;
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
      const remoteColor = this._remoteHighlightColors.get(annotation.id);
      const active = selected || hovered || !!remoteColor || !!this.system.markerShouldStayOpaque?.(annotation.id);
      if (this._markerTint && this._markerTintAmount) {
        const tint = selected || hovered ? this._haloSelectedColor : this._haloHoverColor;
        this._markerTint[index * 3] = tint.r;
        this._markerTint[index * 3 + 1] = tint.g;
        this._markerTint[index * 3 + 2] = tint.b;
        this._markerTintAmount[index] = hovered ? 0.62 : (selected ? 0.46 : 0);
      }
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
        const target = (active || !this._occluded[index]) ? 1 : OCCLUDED_MARKER_OPACITY;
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
      this._haloScale.copy(this._localScale).multiplyScalar(active ? 1 : 0.00001);
      this._instanceMatrix.compose(this._localPosition, this._identityQuaternion, this._haloScale);
      this.markerHaloMesh.setMatrixAt(index, this._instanceMatrix);
      if (this.markerHitMesh) {
        this._haloScale.copy(this._localScale).multiplyScalar(2.15);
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
    if (this._markerTintAttr) this._markerTintAttr.needsUpdate = true;
    if (this._markerTintAmountAttr) this._markerTintAmountAttr.needsUpdate = true;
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
    for (const record of this.controllers) {
      const active = this.group.visible && (record.connected || record.controller.visible !== false);
      const hit = active ? this.getControllerHit(record.controller) : null;
      const annotationId = hit?.instanceId === undefined ? undefined : this.markerIds[hit.instanceId];
      if (annotationId !== undefined && annotationId !== record.hoveredId) {
        this.pulseHaptics(record.inputSource?.gamepad, 0.12, 18);
      }
      record.hoveredId = annotationId;
      const targetFade = annotationId === undefined ? 0 : 1;
      record.rayFade += (targetFade - record.rayFade) * 0.34;
      if (annotationId !== undefined) {
        this.hoveredIds.add(annotationId);
        record.ray.scale.z = THREE.MathUtils.clamp(hit.distance, 0.05, MAX_RAY_LENGTH);
      }
      record.ray.visible = record.rayFade > 0.025;
      record.ray.material.color.set(0xf4fbff);
      record.ray.material.opacity = 0.76 * record.rayFade;
      const reticle = record.ray.userData.reticle;
      if (reticle) {
        const reticleSize = hit
          ? THREE.MathUtils.clamp(hit.distance * 0.006, 0.014, 0.045)
          : 0.014;
        reticle.scale.setScalar(reticleSize);
        reticle.material.opacity = 0.94 * record.rayFade;
        reticle.visible = record.ray.visible;
      }
    }
  }

  collectPresenceEntries() {
    const entries = [];
    for (const [participantId, pingKey] of this.system.userPings || []) {
      const ping = this.system.pings?.get(pingKey);
      if (!ping || ping.leaving || !ping.position) continue;
      entries.push({
        key: `create:${participantId}`,
        kind: 'create',
        position: ping.position,
        title: String(ping.title ?? ping.titleEl?.textContent ?? ''),
        color: ping.color || this._theme.accent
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
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(80, 80, 27, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(80, 80, 36, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const hover = entry.kind === 'hover';
      const editing = entry.kind === 'edit';
      const creating = entry.kind === 'create';
      ctx.font = `${hover ? '' : 'italic '}${hover ? 650 : 600} ${hover ? 48 : 46}px -apple-system, BlinkMacSystemFont, sans-serif`;
      const textWidth = ctx.measureText(title).width;
      const horizontalPadding = hover ? 80 : (editing ? 100 : 150);
      canvas.width = Math.ceil(THREE.MathUtils.clamp(textWidth + horizontalPadding, hover ? 260 : 320, 1024));
      canvas.height = hover ? 128 : 150;
      ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = this._theme.surface;
      ctx.strokeStyle = editing ? color : 'rgba(255, 255, 255, 0.2)';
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
        if (creating) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(52, 75, 18, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = this._theme.text;
        ctx.font = 'italic 600 46px -apple-system, BlinkMacSystemFont, sans-serif';
        const textX = creating ? 88 : 38;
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
      const targetYaw = Number.isFinite(sprite.userData.yaw)
        ? settledTargetYaw
        : this.immediateHeadYaw(settledTargetYaw);
      const yaw = this.stepTrackedYaw(
        sprite.userData.yaw,
        targetYaw,
        sprite.userData.following,
        dt
      );
      sprite.userData.yaw = yaw;
      sprite.userData.following = this._trackingFollowing;
      sprite.userData.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      const attachedToMarker = entry.kind === 'hover' || entry.kind === 'edit';
      const sizeZone = this.distanceSizeZone(distance, sprite.userData.sizeZone);
      sprite.userData.sizeZone = sizeZone;
      const targetHeights = !entry.title
        ? CURSOR_HEIGHTS
        : (attachedToMarker ? ATTACHED_LABEL_HEIGHTS : CREATE_LABEL_HEIGHTS);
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
        const markerRadius = MARKER_RADII[sizeZone];
        this._presenceWorldPosition.addScaledVector(sprite.userData.right, markerRadius * 0.82 + worldWidth * 0.5 + 0.008);
      } else if (entry.title) {
        this._presenceWorldPosition.addScaledVector(this._worldUp, sizedWorldHeight * 0.92);
      }
      sprite.position.copy(this.group.worldToLocal(this._presenceWorldPosition));
      sprite.scale.set(worldWidth / sx, sizedWorldHeight / sy, 1);
    }
  }

  updatePanel(dt = 0.016) {
    const annotationId = this.system.selection?.[0];
    const annotation = this.system.annotations.get(annotationId);
    if (!annotation) {
      this.panel?.removeFromParent();
      this._panelYaw = Number.NaN;
      this._panelFollowing = false;
      this._panelWorldWidth = Number.NaN;
      this._panelSizeZone = -1;
      this._panelInView = false;
      return;
    }
    if (!this.panel) this.panel = this.createPanel();
    if (this.panel.userData.annotationId !== annotationId ||
        this.panel.userData.title !== annotation.title ||
        this.panel.userData.notes !== annotation.notes ||
        this.panel.userData.createdBy !== annotation.created_by ||
        this.panel.userData.createdAt !== annotation.created_at) {
      this.drawPanel(annotation);
    }
    if (this.panel.parent !== this.group) this.group.add(this.panel);
    const camera = this.getViewCamera();
    if (camera) {
      this.group.updateWorldMatrix?.(true, false);
      this.getHeadsetWorldPosition(this._cameraWorldPosition);
      this.group.getWorldScale(this._parentWorldScale);
      this._worldPosition
        .set(annotation.position.x, annotation.position.y, annotation.position.z)
        .applyMatrix4(this.group.matrixWorld);
      const distance = this._cameraWorldPosition.distanceTo(this._worldPosition);
      const settledTargetYaw = this.targetYawForPoint(this._worldPosition);
      const panelInView = this.pointIsInView(this._worldPosition);
      const enteredView = panelInView && !this._panelInView;
      if (enteredView || !Number.isFinite(this._panelYaw)) {
        this._panelYaw = this.immediateHeadYaw(settledTargetYaw);
        this._panelFollowing = false;
      } else {
        this._panelYaw = this.stepTrackedYaw(this._panelYaw, settledTargetYaw, this._panelFollowing, dt);
        this._panelFollowing = this._trackingFollowing;
      }
      this._panelInView = panelInView;
      this._panelRight.set(Math.cos(this._panelYaw), 0, -Math.sin(this._panelYaw));
      const canvas = this.panel.userData.canvas;
      const canvasWidth = canvas?.width || PANEL_MIN_WIDTH;
      this._panelSizeZone = this.distanceSizeZone(distance, this._panelSizeZone);
      const panelTargets = [0.00095, 0.0014, 0.0028].map((scale) => THREE.MathUtils.clamp(
        canvasWidth * scale,
        0.4,
        1.45
      ));
      this._panelWorldWidth = this.stepSize(
        this._panelWorldWidth,
        panelTargets[this._panelSizeZone],
        dt
      );
      const worldWidth = this._panelWorldWidth;
      const worldHeight = worldWidth * (this.panel.userData.aspect || (PANEL_INITIAL_HEIGHT / PANEL_WIDTH));
      this._panelWorldPosition
        .copy(this._worldPosition)
        .addScaledVector(this._worldUp, worldHeight * 0.72 + 0.05);
      this.panel.position.copy(this.group.worldToLocal(this._panelWorldPosition));
      this.panel.scale.set(
        worldWidth / Math.max(1e-6, Math.abs(this._parentWorldScale.x)),
        worldHeight / Math.max(1e-6, Math.abs(this._parentWorldScale.y)),
        1
      );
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

  drawPanel(annotation) {
    const canvas = this.panel.userData.canvas;
    const previousWidth = canvas.width;
    const previousHeight = canvas.height;
    const theme = this._theme || readAnnotationTheme();
    let ctx = canvas.getContext('2d');
    const changedAnnotation = this.panel.userData.annotationId !== annotation.id;
    const title = String(annotation.title || 'Annotation');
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
    canvas.width = Math.ceil(THREE.MathUtils.clamp(
      Math.max(titleWidth + 84, notesWidth + 84, metaWidth + 84),
      PANEL_MIN_WIDTH,
      PANEL_MAX_WIDTH
    ));
    ctx = canvas.getContext('2d');
    ctx.font = '650 58px -apple-system, BlinkMacSystemFont, sans-serif';
    const titleLines = wrapText(ctx, title, canvas.width - 84).slice(0, 2);
    ctx.font = '400 40px -apple-system, BlinkMacSystemFont, sans-serif';
    const notesLines = notes ? wrapText(ctx, notes, canvas.width - 84).slice(0, 4) : [];
    const titleHeight = Math.max(1, titleLines.length) * 64;
    const notesHeight = notesLines.length ? (18 + notesLines.length * 48) : 0;
    const metaHeight = meta ? 52 : 0;
    canvas.height = THREE.MathUtils.clamp(34 + titleHeight + notesHeight + metaHeight + 28, 150, 430);
    this.panel.userData.aspect = canvas.height / canvas.width;
    if (changedAnnotation) {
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
    ctx.fillStyle = theme.text;
    ctx.font = '650 58px -apple-system, BlinkMacSystemFont, sans-serif';
    titleLines.forEach((line, index) => ctx.fillText(line, 42, 80 + index * 64));
    let cursorY = 34 + titleHeight;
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
    }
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
  }

  dispose() {
    for (const record of this.controllers) {
      const { controller, onSelect, onConnected, onDisconnected, ray } = record;
      controller.removeEventListener('selectstart', onSelect);
      controller.removeEventListener('connected', onConnected);
      controller.removeEventListener('disconnected', onDisconnected);
      ray.removeFromParent();
      ray.userData.reticle?.geometry?.dispose();
      ray.userData.reticle?.material?.dispose();
      ray.geometry.dispose();
      ray.material.dispose();
    }
    this.controllers = [];
    this.disposeMarkerMeshes();
    for (const sprite of this.presenceSprites.values()) this.disposePresenceSprite(sprite);
    this.presenceSprites.clear();
    this.panel?.material?.uniforms?.panelMap?.value?.dispose();
    this.panel?.geometry?.dispose();
    this.panel?.material?.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}
