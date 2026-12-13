import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import WebGPUCanvas from '../src/components/WebGPUCanvas';

const mockClear = vi.fn().mockReturnThis();
const mockAddChild = vi.fn();
const mockAddChildAt = vi.fn();
const mockRoundRect = vi.fn().mockReturnThis();
const mockFill = vi.fn().mockReturnThis();
const mockOn = vi.fn().mockReturnThis();
const mockMoveTo = vi.fn().mockReturnThis();
const mockLineTo = vi.fn().mockReturnThis();
const mockStroke = vi.fn().mockReturnThis();
const mockRect = vi.fn().mockReturnThis();

vi.mock('pixi.js', () => ({
  Application: vi.fn().mockImplementation(function() {
    return {
      init: vi.fn().mockResolvedValue(true),
      canvas: document.createElement('canvas'),
      stage: { removeChildren: vi.fn(), addChild: mockAddChild, addChildAt: mockAddChildAt },
      destroy: vi.fn(),
    }
  }),
  Graphics: vi.fn().mockImplementation(function() {
    return {
      roundRect: mockRoundRect,
      fill: mockFill,
      on: mockOn,
      clear: mockClear,
      moveTo: mockMoveTo,
      lineTo: mockLineTo,
      stroke: mockStroke,
      rect: mockRect,
      eventMode: 'none',
      cursor: 'default'
    }
  })
}));

describe('TDB-517: The Pixi.js Render Pipeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Must clear the GPU stage and map AST events to physical Pixi.js Graphics instructions', async () => {
    const mockEvents = [
      { 
        pitch: { midi: 60, frequency: 261.63 }, 
        duration: { numerator: 1, denominator: 4 }, 
        startTime: { numerator: 0, denominator: 4 } 
      }
    ];

    render(<WebGPUCanvas events={mockEvents} />);

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockRoundRect).toHaveBeenCalledWith(
      40,   // X: startTime 0 * 100 + pianoRollWidth
      670, // Y: (127 - 60) * 10
      25,  // Width: duration 1/4 * 100
      8, // Height
      4  // Border Radius
    );
    expect(mockFill).toHaveBeenCalled();
    expect(mockAddChild).toHaveBeenCalled();
  });
});

describe('TDB-702: WebGPU Canvas Grid & Piano Roll', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('MUST render the Cartesian grid and Piano Roll background geometry before events', async () => {
    render(<WebGPUCanvas events={[]} />);
    
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockMoveTo).toHaveBeenCalled();
    expect(mockLineTo).toHaveBeenCalled();
    
    expect(mockRect).toHaveBeenCalledWith(0, expect.any(Number), 40, expect.any(Number));
  });
});
