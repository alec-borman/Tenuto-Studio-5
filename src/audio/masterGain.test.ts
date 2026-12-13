import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MASTER_VOLUME_PERCENT,
  DEFAULT_MASTER_VOLUME_SCALAR,
  MASTER_GAIN_BASE,
  clampMasterVolumeScalar,
  computeMasterGainValue,
} from './masterGain';

test('default master volume starts at 100% with healthy playback gain', () => {
  assert.equal(DEFAULT_MASTER_VOLUME_PERCENT, 100);
  assert.equal(DEFAULT_MASTER_VOLUME_SCALAR, 1.0);
  const defaultGain = computeMasterGainValue(DEFAULT_MASTER_VOLUME_SCALAR);
  assert.equal(defaultGain, MASTER_GAIN_BASE);
  // Previously 0.48 * 0.8 = 0.384; default gain must be significantly louder (~3x / +9.5dB)
  assert.ok(defaultGain >= 1.1, `Expected default master gain >= 1.1, got ${defaultGain}`);
});

test('master gain scales monotonically and clamps safely', () => {
  assert.equal(computeMasterGainValue(0), 0);
  assert.equal(computeMasterGainValue(-0.5), 0);
  assert.ok(computeMasterGainValue(0.5) < computeMasterGainValue(1.0));
  assert.ok(computeMasterGainValue(1.0) < computeMasterGainValue(2.0));
  assert.equal(clampMasterVolumeScalar(5.0), 2.5);
  assert.equal(clampMasterVolumeScalar(Number.NaN), DEFAULT_MASTER_VOLUME_SCALAR);
});
