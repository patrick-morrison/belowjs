import * as THREE from 'three';

export class Scene {
  constructor(config = {}) {
    this.config = config;
    this.scene = new THREE.Scene();
    this.init();
  }

  init() {
    let backgroundColor = '#001122'; // Default color
    if (this.config.background) {
      if (typeof this.config.background === 'object' && this.config.background.value) {
        backgroundColor = this.config.background.value;
      } else if (typeof this.config.background === 'string') {
        backgroundColor = this.config.background;
      }
    }
    this.scene.background = new THREE.Color(backgroundColor);
  }

  add(object) {
    this.scene.add(object);
  }

  remove(object) {
    this.scene.remove(object);
  }

  getScene() {
    return this.scene;
  }

  setBackground(value) {
    const background = value?.isColor ? value.clone() : new THREE.Color(value);
    this.scene.background = background;

    const normalizedValue = `#${background.getHexString()}`;
    this.config.background = (this.config.background && typeof this.config.background === 'object')
      ? { ...this.config.background, type: 'color', value: normalizedValue }
      : normalizedValue;

    return background;
  }

  dispose() {
    this.scene.clear();
  }
}
