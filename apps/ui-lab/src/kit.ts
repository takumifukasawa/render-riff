/**
 * UL1: the real desktop kit, read only. ui-lab -> desktop kit is the only direction: nothing in
 * apps/desktop imports ui-lab (docs/architecture.md, Dependency direction).
 */
export * from '../../desktop/src/renderer/src/kit/index';
// UL1b: the fit helpers of the kit's overflow parts, for the lab's ChipRowNext (same measuring)
export { fitChips, type ChipFit } from '../../desktop/src/renderer/src/kit/tab-fit';
export { useFit } from '../../desktop/src/renderer/src/kit/use-fit';
