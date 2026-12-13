import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SplitWorkspace from '../src/components/SplitWorkspace';
import { AudioContextManager } from '../src/audio/AudioContextManager';
import '@testing-library/jest-dom';

const mockInitialize = vi.fn().mockResolvedValue(undefined);
vi.mock('../src/audio/AudioContextManager', () => {
  return {
    AudioContextManager: vi.fn().mockImplementation(function() { return {
      initialize: mockInitialize,
      allocateSharedMemory: vi.fn()
    }})
  };
});

vi.mock('../src/components/WebGPUCanvas', () => ({ default: () => <div>Canvas</div> }));
vi.mock('../src/components/Inspector', () => ({ default: () => <div>Inspector</div> }));
vi.mock('../src/components/Mixer', () => ({ default: () => <div>Mixer</div> }));
vi.mock('../src/components/CodeEditor', () => ({ default: () => <div>CodeEditor</div> }));

vi.mock('react-resizable-panels', () => ({
  Group: ({ children, orientation }: any) => <div data-testid={`panel-group-${orientation}`}>{children}</div>,
  Panel: ({ children }: any) => <div data-testid="panel">{children}</div>,
  Separator: () => <div data-testid="resize-handle"></div>,
}));

describe('TDB-524: The Transport Matrix & Audio Context Binding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Must render the Transport bar and respond to the Spacebar toggle', async () => {
    render(<SplitWorkspace />);
    
    const playBtn = screen.getByRole('button', { name: /Play/i });
    expect(playBtn).toBeInTheDocument();

    fireEvent.keyDown(window, { code: 'Space' });

    await waitFor(() => {
      expect(mockInitialize).toHaveBeenCalled();
    });

    expect(screen.getByRole('button', { name: /Pause/i })).toBeInTheDocument();
  });
});
