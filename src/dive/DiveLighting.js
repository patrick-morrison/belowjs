import * as THREE from 'three';

export class DiveLighting {
  constructor(scene) {
    this.scene = scene;
    
    this.overheadLight = null;
    this.clearModeDirectionalLight = null;
    this.clearModeHemisphereLight = null;
    
    this.isTransitioning = false;
    this.currentMode = 'survey';
    this.pendingAnimations = new Set();
    this.isDisposed = false;
    this.shadowProfile = 'full';
    this._shadowBounds = null;
    
    this.initializeLighting();
  }
  
  initializeLighting() {
    if (this.isDisposed || !this.scene) {
      console.warn('Cannot initialize lighting: system disposed or no scene');
      return;
    }

    try {
      this.overheadLight = new THREE.AmbientLight(0xffffff, 0.5);
      
      this.currentMode = null;
    } catch (error) {
      console.error('Failed to initialize lighting system:', error);
    }
  }
  
  createSurveyModeLights() {
    if (this.isDisposed || !this.scene) {
      return;
    }

    try {
      if (!this.clearModeDirectionalLight) {
        this.clearModeDirectionalLight = new THREE.DirectionalLight(0xffffff, 1.32);
        this.clearModeDirectionalLight.position.set(50, 100, 50);
        this.clearModeDirectionalLight.castShadow = this.shadowProfile === 'full';

        this.clearModeDirectionalLight.shadow.mapSize.width = 2048;
        this.clearModeDirectionalLight.shadow.mapSize.height = 2048;
        this.clearModeDirectionalLight.shadow.bias = -0.0001;
        this.clearModeDirectionalLight.shadow.normalBias = 0.03;
        this.clearModeDirectionalLight.shadow.camera.near = 0.5;
        this.clearModeDirectionalLight.shadow.camera.far = 500;
        this.clearModeDirectionalLight.shadow.camera.left = -150;
        this.clearModeDirectionalLight.shadow.camera.right = 150;
        this.clearModeDirectionalLight.shadow.camera.top = 150;
        this.clearModeDirectionalLight.shadow.camera.bottom = -150;

        this.scene.add(this.clearModeDirectionalLight);
        this.fitShadowToBounds();
      }
      
      if (!this.clearModeHemisphereLight) {
        this.clearModeHemisphereLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.77);
        this.scene.add(this.clearModeHemisphereLight);
      }

      if (!this.fillLight) {
        this.fillLight = new THREE.DirectionalLight(0xffffff, 0.88);
        this.fillLight.position.set(-10, 10, -10);
        this.scene.add(this.fillLight);
      }


      if (!this.bottomLight) {
        this.bottomLight = new THREE.DirectionalLight(0xffffff, 0.33);
        this.bottomLight.position.set(0, -10, 0);
        this.scene.add(this.bottomLight);
      }
    } catch (error) {
      console.error('Failed to create survey mode lights:', error);
    }
  }
  
  enableDiveMode() {
    
    if (this.overheadLight && this.scene.children.includes(this.overheadLight)) {
      this.scene.remove(this.overheadLight);
    }
    
    if (this.clearModeDirectionalLight) {
      this.scene.remove(this.clearModeDirectionalLight);
      this.clearModeDirectionalLight = null;
    }
    
    if (this.clearModeHemisphereLight) {
      this.scene.remove(this.clearModeHemisphereLight);
      this.clearModeHemisphereLight = null;
    }

    if (this.fillLight) {
      this.scene.remove(this.fillLight);
      this.fillLight = null;
    }

    if (this.bottomLight) {
      this.scene.remove(this.bottomLight);
      this.bottomLight = null;
    }
    
    this.currentMode = 'dive';
  }
  
  enableSurveyMode() {
    
    if (this.overheadLight && !this.scene.children.includes(this.overheadLight)) {
      this.scene.add(this.overheadLight);
    }
    
    if (this.overheadLight) {
      this.overheadLight.intensity = 0.66;
      this.overheadLight.color.setHex(0xffffff);
    }
    
    this.createSurveyModeLights();
    
    this.currentMode = 'survey';
  }
  
  /**
   * Fit the survey sun's shadow camera to the given world-space bounds.
   *
   * A fixed +/-150 m shadow frustum gives every model the same coarse texel
   * (about 0.15 m) and a depth bias too small for it, so flat photogrammetry
   * under the low sun shadowed itself in fine stripes (shadow acne). Fitting
   * the frustum to the model's bounding sphere and sizing the biases in
   * shadow texels keeps the result consistent at every model size. The light
   * direction is preserved, so shading does not change.
   *
   * @param {THREE.Box3|null} [box] - World-space bounds of the loaded models.
   *   Omit to re-apply the last bounds (e.g. after the light is recreated).
   */
  fitShadowToBounds(box) {
    if (box && !box.isEmpty()) this._shadowBounds = box.clone();
    const light = this.clearModeDirectionalLight;
    if (!light || !this._shadowBounds) return;

    const sphere = this._shadowBounds.getBoundingSphere(new THREE.Sphere());
    if (!Number.isFinite(sphere.radius) || !sphere.center.toArray().every(Number.isFinite)) return;
    const radius = Math.max(sphere.radius, 0.01) * 1.05;
    const direction = new THREE.Vector3().subVectors(light.position, light.target.position);
    if (direction.lengthSq() === 0) direction.set(50, 100, 50);
    direction.normalize();

    light.target.position.copy(sphere.center);
    light.position.copy(sphere.center).addScaledVector(direction, 2 * radius);
    light.target.updateMatrixWorld();
    light.updateMatrixWorld();

    const shadow = light.shadow;
    const camera = shadow.camera;
    camera.left = -radius;
    camera.right = radius;
    camera.top = radius;
    camera.bottom = -radius;
    camera.near = radius;
    camera.far = 3 * radius;
    camera.updateProjectionMatrix();

    const texel = (2 * radius) / shadow.mapSize.width;
    shadow.normalBias = 2 * texel;
    shadow.bias = -0.5 / shadow.mapSize.width;
  }

  /**
   * Set shadow quality for the survey-mode directional light. Anything
   * below 'full' turns its shadow casting off — a 2048px map over a whole
   * tileset is too expensive to re-render on a standalone headset.
   *
   * @param {string} profile - 'full', 'reduced', or 'off'
   */
  setShadowQuality(profile = 'full') {
    this.shadowProfile = profile;
    if (this.clearModeDirectionalLight) {
      this.clearModeDirectionalLight.castShadow = profile === 'full';
    }
  }

  setVRDiveMode() {
    if (this.overheadLight && this.scene.children.includes(this.overheadLight)) {
      this.scene.remove(this.overheadLight);
    }
  }
  
  setDesktopDiveMode() {
    if (this.overheadLight && this.scene.children.includes(this.overheadLight)) {
      this.scene.remove(this.overheadLight);
    }
  }
  
  fadeLighting({target, fromIntensity, toIntensity, fromColor, toColor, duration = 500, onComplete}) {
    if (this.isDisposed || !target) {
      if (onComplete) onComplete();
      return;
    }

    const animationId = Symbol('fade-animation');
    this.pendingAnimations.add(animationId);

    const startTime = performance.now();
    const intensityDelta = toIntensity - fromIntensity;
    
    let colorFrom, colorTo;
    if (fromColor !== undefined && toColor !== undefined) {
      colorFrom = new THREE.Color(fromColor);
      colorTo = new THREE.Color(toColor);
    }
    
    const animate = (currentTime) => {
      if (!this.pendingAnimations.has(animationId) || this.isDisposed) {
        if (onComplete) onComplete();
        return;
      }

      try {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const eased = 1 - Math.pow(1 - progress, 3); // ease-out cubic
        
        if (!target || (this.scene && !this.scene.children.includes(target))) {
          this.pendingAnimations.delete(animationId);
          if (onComplete) onComplete();
          return;
        }
        
        target.intensity = fromIntensity + (intensityDelta * eased);
        
        if (colorFrom && colorTo && target.color) {
          target.color.lerpColors(colorFrom, colorTo, eased);
        }
        
        if (progress < 1) {
          requestAnimationFrame(animate);
        } else {
          this.pendingAnimations.delete(animationId);
          if (onComplete) onComplete();
        }
      } catch (error) {
        console.error('Error in lighting animation:', error);
        this.pendingAnimations.delete(animationId);
        if (onComplete) onComplete();
      }
    };
    
    requestAnimationFrame(animate);
  }

  cancelActiveAnimations() {
    this.pendingAnimations.clear();
  }

  safeRemoveFromScene(object) {
    if (this.scene && object && this.scene.children.includes(object)) {
      try {
        this.scene.remove(object);
      } catch (error) {
        console.error('Error removing object from scene:', error);
      }
    }
  }

  getCurrentMode() {
    return this.currentMode;
  }

  isTransitionInProgress() {
    return this.isTransitioning;
  }

  setSurveyBrightness(multiplier = 1.0) {
    // Clamp multiplier between 0.5 and 5.0
    const brightness = Math.max(0.5, Math.min(5.0, multiplier));

    // Update all survey mode lights with the brightness multiplier
    if (this.overheadLight) {
      this.overheadLight.intensity = 0.66 * brightness;
    }

    if (this.clearModeDirectionalLight) {
      this.clearModeDirectionalLight.intensity = 1.32 * brightness;
    }

    if (this.clearModeHemisphereLight) {
      this.clearModeHemisphereLight.intensity = 0.77 * brightness;
    }

    if (this.fillLight) {
      this.fillLight.intensity = 0.88 * brightness;
    }

    if (this.bottomLight) {
      this.bottomLight.intensity = 0.33 * brightness;
    }
  }
  
  dispose() {
    
    this.isDisposed = true;
    
    this.cancelActiveAnimations();
    
    requestAnimationFrame(() => {
      try {
        if (this.overheadLight) {
          this.safeRemoveFromScene(this.overheadLight);
          this.overheadLight = null;
        }
        
        if (this.clearModeDirectionalLight) {
          this.safeRemoveFromScene(this.clearModeDirectionalLight);
          this.clearModeDirectionalLight = null;
        }
        
        if (this.clearModeHemisphereLight) {
          this.safeRemoveFromScene(this.clearModeHemisphereLight);
          this.clearModeHemisphereLight = null;
        }
        
        this.scene = null;
        
      } catch (error) {
        console.error('Error during lighting system disposal:', error);
      }
    });
  }
}
