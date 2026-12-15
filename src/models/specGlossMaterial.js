/** Specular strength below which a spec-gloss surface counts as non-reflective. */
export const NO_SPECULAR_THRESHOLD = 0.01;

/**
 * Maps the scalar parts of KHR_materials_pbrSpecularGlossiness onto
 * MeshStandardMaterial parameters. Textures are handled by the loader plugin.
 *
 * MeshStandardMaterial has no specular colour, so the workflow is approximated
 * as a non-metal. A specular factor of (about) zero means the surface reflects
 * nothing, so glossiness has no visible effect and the result is fully rough.
 * Mapping glossiness alone would turn specular 0 / glossiness 1 (common in
 * vertex-coloured photogrammetry exports) into a mirror-smooth plastic.
 *
 * @param {object} ext The material's KHR_materials_pbrSpecularGlossiness object.
 * @returns {{ color?: number[], roughness?: number, metalness: number }}
 *   roughness is omitted when the material sets no glossinessFactor and has
 *   specular, so the loader keeps its existing default.
 */
export function specGlossToStandardParams(ext = {}) {
  const params = { metalness: 0 };
  if (Array.isArray(ext.diffuseFactor)) params.color = ext.diffuseFactor.slice(0, 3);

  // The extension's default specularFactor is [1, 1, 1].
  const specular = Array.isArray(ext.specularFactor) ? ext.specularFactor : [1, 1, 1];
  const strength = Math.max(...specular.map((value) => (Number.isFinite(value) ? value : 0)));
  const noSpecular = ext.specularGlossinessTexture === undefined && strength < NO_SPECULAR_THRESHOLD;

  if (noSpecular) {
    params.roughness = 1;
  } else if (Number.isFinite(ext.glossinessFactor)) {
    params.roughness = Math.min(1, Math.max(0, 1 - ext.glossinessFactor));
  }
  return params;
}
