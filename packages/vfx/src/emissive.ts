/**
 * Output colour multiplier (HDR): the scene target is linear rgba16float, so values above 1 are
 * kept (T406) and later picked up by bloom. 1 = the colour as authored (look unchanged).
 * Applied to rgb only, before alpha: it scales radiance, not coverage.
 */
export const EMISSIVE_PARAM = {
  name: 'emissive',
  doc: 'Colour multiplier (HDR, above 1 feeds bloom); 1 = the colour as authored.',
  unit: 'x',
  type: 'float',
  default: 1,
  min: 0,
  max: 64,
} as const;
