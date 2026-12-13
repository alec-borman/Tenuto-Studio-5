import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import WebGPUCanvas from '../src/components/WebGPUCanvas';
import * as PIXI from 'pixi.js';

const mockOn = vi.fn();
const mockRoundRect = vi.fn().mockReturnThis();
const mockFill = vi.fn().mockReturnThis();

vi.mock('pixi.js', () => ({
  Application: vi.fn().mockImplementation(function() { return {
    init: vi.fn().mockResolvedValue(true),
    canvas: document.createElement('canvas'),
    stage: { removeChildren: vi.fn(), addChild: vi.fn(), addChildAt: vi.fn() },
    destroy: vi.fn(),
  }}),
  Graphics: vi.fn().mockImplementation(function() { return {
    roundRect: mockRoundRect,
    fill: mockFill,
    on: mockOn,
    clear: vi.fn().mockReturnThis(),
    moveTo: vi.fn().mockReturnThis(),
    lineTo: vi.fn().mockReturnThis(),
    stroke: vi.fn().mockReturnThis(),
    rect: vi.fn().mockReturnThis(),
    eventMode: 'none',
    cursor: 'default'
  }}),
}));

describe('TDB-518: Canvas Interaction & Topological Mutation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Must attach pointer interaction events to the projected AST graphics', async () => {
    const mockEvents = [
      { pitch: { midi: 60 }, duration: { numerator: 1, denominator: 4 }, startTime: { numerator: 0, denominator: 4 }, rawToken: 'c4:4' }
    ];
    
    render(<WebGPUCanvas events={mockEvents} onMutation={vi.fn()} />);

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mockOn).toHaveBeenCalledWith('pointerdown', expect.any(Function));
    expect(mockOn).toHaveBeenCalledWith('globalpointermove', expect.any(Function));
    expect(mockOn).toHaveBeenCalledWith('pointerup', expect.any(Function));
  });
});
