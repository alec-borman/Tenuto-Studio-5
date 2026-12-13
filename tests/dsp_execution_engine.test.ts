import { describe, it, expect, vi, beforeEach } from 'vitest';

global.AudioWorkletProcessor = class AudioWorkletProcessor {
  port = { onmessage: null };
} as any;
global.registerProcessor = vi.fn();

describe('TDB-533: The DSP Execution Engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('MUST process audio via zero-allocation memory arrays and output valid mathematical waves', async () => {
    const { TenutoProcessor } = await import('../src/audio/TenutoProcessor');
    const processor = new TenutoProcessor();
    
    const sharedBuffer = new SharedArrayBuffer(1024);
    const view = new Float32Array(sharedBuffer);
    
    view[0] = 440.0; 

    if (processor.port.onmessage) {
      processor.port.onmessage({ data: { type: 'INIT_BUFFER', buffer: sharedBuffer } } as any);
    }

    const outputs = [[new Float32Array(128)]];
    const inputs = [[new Float32Array(128)]];
    const parameters = {};

    const isAlive = processor.process(inputs, outputs, parameters);

    expect(isAlive).toBe(true);

    const outputChannel = outputs[0][0];
    
    let hasSignal = false;
    for (let i = 0; i < outputChannel.length; i++) {
        if (outputChannel[i] !== 0) {
            hasSignal = true;
            break;
        }
    }

    expect(hasSignal).toBe(true);
    
    expect(outputChannel[9]).toBeGreaterThanOrEqual(-1.0);
    expect(outputChannel[9]).toBeLessThanOrEqual(1.0);
  });
});
