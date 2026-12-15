import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EventSystem } from '../utils/EventSystem.js';

/**
 * Camera - 3D camera management with controls and animation
 * 
 * Manages Three.js PerspectiveCamera with OrbitControls, provides smooth
 * focus animations, and handles camera positioning and framing operations.
 * 
 * @class Camera
 * @extends EventSystem
 * 
 * @param {Object} [config={}] - Camera configuration
 * @param {number} [config.fov=65] - Field of view in degrees
 * @param {number} [config.near=0.05] - Near clipping plane
 * @param {number} [config.far=2000] - Far clipping plane
 * @param {Object} [config.position] - Initial camera position {x, y, z}
 * @param {Object} [config.desktop] - Desktop-specific control settings
 * 
 * @fires Camera#focus-start - When focus animation begins
 * @fires Camera#focus-complete - When focus animation completes
 * @fires Camera#controls-change - When camera position changes via controls
 * 
 * @example
 * // Create camera with custom settings
 * const camera = new Camera({
 *   fov: 75,
 *   position: { x: 10, y: 5, z: 15 },
 *   desktop: {
 *     enableDamping: true,
 *     dampingFactor: 0.1
 *   }
 * });
 * 
 * @since 1.0.0
 */
export class Camera extends EventSystem {
  /**
   * Creates a new Camera instance
   * 
   * @param {Object} [config={}] - Camera configuration
   */
  constructor(config = {}) {
    super();
    this.config = config;
    this.camera = null;
    this.controls = null;
    this.focusAnimation = null; // Track ongoing focus animation
    this.init();
  }

  init() {
    this.camera = new THREE.PerspectiveCamera(
      this.config.fov || 65,
      window.innerWidth / window.innerHeight,
      this.config.near || 0.05,
      this.config.far || 2000
    );

    const pos = this.config.position || { x: 0, y: 5, z: 10 };
    this.camera.position.set(pos.x, pos.y, pos.z);
  }

  initControls(domElement) {
    if (!this.controls) {
      this.controls = new OrbitControls(this.camera, domElement);
      
      const controlsConfig = this.config.desktop || {};
      this.controls.enableDamping = controlsConfig.enableDamping ?? true;
      this.controls.dampingFactor = controlsConfig.dampingFactor ?? 0.08;
      this.controls.maxDistance = controlsConfig.maxDistance ?? 150;
      this.controls.minDistance = controlsConfig.minDistance ?? 0.5;
      
      this.controls.addEventListener('change', () => {
        this.emit('change');
      });
    }
  }

  update() {
    if (this.controls) {
      this.controls.update();
    }
  }

  setSize(width, height) {
    const aspect = width / height;

    if (this.camera?.isOrthographicCamera) {
      const halfHeight = this.camera.userData?.belowOrthoHalfHeight ||
        Math.max((this.camera.top - this.camera.bottom) / 2, 0.001);

      this.camera.left = -halfHeight * aspect;
      this.camera.right = halfHeight * aspect;
      this.camera.top = halfHeight;
      this.camera.bottom = -halfHeight;
      this.camera.updateProjectionMatrix();
      return;
    }

    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setOrthographic(width = window.innerWidth, height = window.innerHeight) {
    if (!this.camera || this.camera.isOrthographicCamera) {
      return this.camera;
    }

    const aspect = width / height;
    const target = this.controls?.target || new THREE.Vector3();
    const distance = Math.max(this.camera.position.distanceTo(target), 0.001);
    const fov = this.camera.fov || this.config.fov || 65;
    const halfHeight = Math.max(
      Math.tan(THREE.MathUtils.degToRad(fov / 2)) * distance,
      0.001
    );

    const nextCamera = new THREE.OrthographicCamera(
      -halfHeight * aspect,
      halfHeight * aspect,
      halfHeight,
      -halfHeight,
      this.camera.near || this.config.near || 0.05,
      this.camera.far || this.config.far || 2000
    );

    nextCamera.userData = {
      ...this.camera.userData,
      belowProjection: 'orthographic',
      belowOrthoHalfHeight: halfHeight
    };

    return this.replaceCamera(nextCamera);
  }

  setPerspective(width = window.innerWidth, height = window.innerHeight) {
    if (!this.camera || this.camera.isPerspectiveCamera) {
      return this.camera;
    }

    const nextCamera = new THREE.PerspectiveCamera(
      this.config.fov || 65,
      width / height,
      this.camera.near || this.config.near || 0.05,
      this.camera.far || this.config.far || 2000
    );

    nextCamera.userData = {
      ...this.camera.userData,
      belowProjection: 'perspective'
    };

    return this.replaceCamera(nextCamera);
  }

  setClipping({ near, far } = {}) {
    if (!this.camera) {
      return null;
    }

    const nextNear = Number(near);
    const nextFar = Number(far);

    const finalFar = (Number.isFinite(nextFar) && nextFar > 0)
      ? nextFar
      : this.camera.far;

    if (Number.isFinite(nextNear) && nextNear > 0 && nextNear < finalFar) {
      this.camera.near = nextNear;
      this.config.near = nextNear;
    }

    if (Number.isFinite(nextFar) && nextFar > this.camera.near) {
      this.camera.far = nextFar;
      this.config.far = nextFar;
      this.camera.userData ||= {};
      this.camera.userData.belowMinimumFar = nextFar;
    }

    this.camera.updateProjectionMatrix();
    this.emit('change', { camera: this.camera });
    return {
      near: this.camera.near,
      far: this.camera.far
    };
  }

  setFar(far) {
    return this.setClipping({ far });
  }

  ensureMinimumFar(minimumFar) {
    if (!this.camera) {
      return null;
    }

    const requestedFar = Number(minimumFar);
    if (!Number.isFinite(requestedFar) || requestedFar <= this.camera.near) {
      return {
        near: this.camera.near,
        far: this.camera.far
      };
    }

    const existingMinimum = Number(this.camera.userData?.belowMinimumFar);
    const nextMinimum = Math.max(
      Number.isFinite(existingMinimum) ? existingMinimum : 0,
      requestedFar
    );

    this.camera.userData ||= {};
    this.camera.userData.belowMinimumFar = nextMinimum;

    if (this.camera.far < nextMinimum) {
      this.camera.far = nextMinimum;
      this.config.far = nextMinimum;
      this.camera.updateProjectionMatrix();
      this.emit('change', { camera: this.camera });
    }

    return {
      near: this.camera.near,
      far: this.camera.far,
      minimumFar: nextMinimum
    };
  }

  replaceCamera(nextCamera) {
    const previousCamera = this.camera;
    if (!previousCamera || !nextCamera) {
      return previousCamera || nextCamera || null;
    }

    nextCamera.position.copy(previousCamera.position);
    nextCamera.quaternion.copy(previousCamera.quaternion);
    nextCamera.up.copy(previousCamera.up);
    nextCamera.zoom = previousCamera.zoom || 1;
    nextCamera.layers.mask = previousCamera.layers.mask;
    nextCamera.name = previousCamera.name;
    nextCamera.updateProjectionMatrix();

    if (previousCamera.parent) {
      previousCamera.parent.add(nextCamera);
      previousCamera.parent.remove(previousCamera);
    }

    this.camera = nextCamera;

    if (this.controls) {
      this.controls.object = nextCamera;
      this.controls.update();
    }

    this.emit('change', { camera: nextCamera, previousCamera });
    return nextCamera;
  }

  getCamera() {
    return this.camera;
  }

  getControls() {
    return this.controls;
  }

  resetControlInteractionState() {
    if (!this.controls) return;

    const controls = this.controls;
    const domElement = controls.domElement;

    if (domElement && Array.isArray(controls._pointers)) {
      controls._pointers.forEach((pointerId) => {
        try {
          if (domElement.hasPointerCapture?.(pointerId)) {
            domElement.releasePointerCapture(pointerId);
          }
        } catch {
          // Pointer capture may already be gone; the tracked pointer still needs clearing.
        }
      });
    }

    if (domElement) {
      if (controls._onPointerMove) {
        domElement.removeEventListener('pointermove', controls._onPointerMove);
      }
      if (controls._onPointerUp) {
        domElement.removeEventListener('pointerup', controls._onPointerUp);
      }
    }

    if (Array.isArray(controls._pointers)) {
      controls._pointers.length = 0;
    }
    if (controls._pointerPositions) {
      controls._pointerPositions = {};
    }

    controls.state = -1;
  }

  /**
   * Frame an object by positioning the camera to view it optimally
   * 
   * @method frameObject
   * @param {THREE.Vector3} center - Center point of the object
   * @param {number|THREE.Vector3} size - Bounding size (legacy scalar or box dimensions)
   * @returns {void}
   * 
   * @example
   * // Frame a model based on its bounding box
   * const box = new THREE.Box3().setFromObject(model);
   * const center = box.getCenter(new THREE.Vector3());
   * const size = box.getSize(new THREE.Vector3());
   * camera.frameObject(center, size);
   * 
   * @since 1.0.0
   */
  frameObject(center, size) {
    const sizeVec = (size && size.isVector3)
      ? size.clone()
      : new THREE.Vector3(size || 1, size || 1, size || 1);

    const width = Math.max(sizeVec.x, 0.001);
    const height = Math.max(sizeVec.y, 0.001);
    const depth = Math.max(sizeVec.z, 0.001);

    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);

    const fitHeightDistance = (height * 0.5) / Math.tan(vFov / 2);
    const fitWidthDistance = (width * 0.5) / Math.tan(hFov / 2);

    const fitOffset = 1.2;
    const distance = Math.max(fitHeightDistance, fitWidthDistance) * fitOffset + depth * 0.5;
    const frameDirection = new THREE.Vector3(0.7, 0.5, 0.7).normalize();
    const cameraPosition = center.clone().add(frameDirection.multiplyScalar(distance));
    
    this.camera.position.copy(cameraPosition);
    this.camera.lookAt(center);
    
    if (this.controls) {
      this.controls.target.copy(center);
      // Keep the full model reachable by user orbit/zoom controls after auto-frame.
      this.controls.maxDistance = Math.max(this.controls.maxDistance, distance * 4);
      this.controls.minDistance = Math.min(this.controls.minDistance, Math.max(distance * 0.02, 0.05));
      this.controls.update();
    }
  }

  /**
   * Apply a framing computed by computeModelFraming: place the camera, aim the
   * controls, and widen the far plane and zoom range so the whole model stays
   * visible and reachable.
   *
   * @param {{ target: THREE.Vector3, position: THREE.Vector3, distance: number, diagonal?: number }} framing
   * @returns {void}
   * @since 2.0.0
   */
  applyFraming({ target, position, distance, diagonal = 0 }) {
    if (!this.camera || !(distance > 0)) return;
    this.ensureMinimumFar(2 * distance + 2 * diagonal);
    this.camera.position.copy(position);
    this.camera.lookAt(target);

    if (this.controls) {
      this.controls.target.copy(target);
      this.controls.maxDistance = Math.max(this.controls.maxDistance, distance * 4);
      this.controls.minDistance = Math.min(this.controls.minDistance, Math.max(distance * 0.02, 0.05));
      this.controls.update();
    }
  }

  /**
   * Smoothly focus the camera on a target point
   * 
   * @method focusOn
   * @param {THREE.Vector3|Object} target - Target position to focus on
   * @param {number} target.x - X coordinate
   * @param {number} target.y - Y coordinate  
   * @param {number} target.z - Z coordinate
   * @param {number} [distance=null] - Distance from target (auto-calculated if null)
   * @returns {void}
   * 
   * @fires Camera#focus-start - When animation begins
   * @fires Camera#focus-complete - When animation completes
   * 
   * @example
   * // Focus on a specific point
   * camera.focusOn({ x: 10, y: 5, z: 0 });
   * 
   * // Focus with custom distance
   * camera.focusOn(targetPoint, 15);
   * 
   * @since 1.0.0
   */
  focusOn(target, _distance = null) {
    if (!this.controls) return;
    
    if (this.focusAnimation) {
      cancelAnimationFrame(this.focusAnimation);
      this.focusAnimation = null;
    }
    
    const startTarget = this.controls.target.clone();
    const startPosition = this.camera.position.clone();
    
    const offset = startPosition.clone().sub(startTarget);
    const newPosition = target.clone().add(offset);
    
    const duration = 1000;
    const startTime = performance.now();
    
    const cancelOnUserInput = () => {
      if (this.focusAnimation) {
        cancelAnimationFrame(this.focusAnimation);
        this.focusAnimation = null;
        this.controls.removeEventListener('start', cancelOnUserInput);
      }
    };
    
    this.controls.addEventListener('start', cancelOnUserInput, { once: true });
    
    const animate = () => {
      const elapsed = performance.now() - startTime;
      const progress = Math.min(elapsed / duration, 1);

      const eased = 1 - Math.pow(1 - progress, 3);
      
      this.controls.target.lerpVectors(startTarget, target, eased);
      this.camera.position.lerpVectors(startPosition, newPosition, eased);
      
      if (progress < 1) {
        this.focusAnimation = requestAnimationFrame(animate);
      } else {
        this.focusAnimation = null;
        this.controls.removeEventListener('start', cancelOnUserInput);
        this.emit('focus-complete', { target, position: newPosition });
      }
    };
    
    this.focusAnimation = requestAnimationFrame(animate);
    this.emit('focus-start', { target, startPosition, newPosition });
  }

  /**
   * Clean up and dispose of camera resources
   * 
   * Cancels any ongoing animations, disposes of controls, and cleans up
   * event listeners. Call this when done with the camera.
   * 
   * @method dispose
   * @returns {void}
   * 
   * @example
   * // Clean up camera
   * camera.dispose();
   * 
   * @since 1.0.0
   */
  dispose() {
    if (this.focusAnimation) {
      cancelAnimationFrame(this.focusAnimation);
      this.focusAnimation = null;
    }
    
    if (this.controls) {
      this.controls.dispose();
    }
    
    this.removeAllListeners();
  }
}
