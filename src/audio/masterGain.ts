export const DEFAULT_MASTER_VOLUME_PERCENT = 100;
export const DEFAULT_MASTER_VOLUME_SCALAR = DEFAULT_MASTER_VOLUME_PERCENT / 100;
export const MASTER_GAIN_BASE = 1.15;
export const MIN_MASTER_VOLUME_SCALAR = 0;
export const MAX_MASTER_VOLUME_SCALAR = 2.5;

export function clampMasterVolumeScalar(scalar: number): number {
  if (!Number.isFinite(scalar)) return DEFAULT_MASTER_VOLUME_SCALAR;
  return Math.max(MIN_MASTER_VOLUME_SCALAR, Math.min(MAX_MASTER_VOLUME_SCALAR, scalar));
}

export function computeMasterGainValue(scalar: number): number {
  return MASTER_GAIN_BASE * clampMasterVolumeScalar(scalar);
}
