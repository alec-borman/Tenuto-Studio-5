import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SplitWorkspace from '../src/components/SplitWorkspace';
import '@testing-library/jest-dom';

vi.mock('../src/components/WebGPUCanvas', () => ({
  default: ({ onSelect }: any) => (
    <div data-testid="mock-canvas" onClick={() => onSelect({ type: 'PitchLit', duration: '1/8', velocity: 100, line: 2, col: 1 })}>
      Mock Canvas
    </div>
  )
}));

vi.mock('../src/components/Inspector', () => ({
  default: ({ selection }: any) => (
    <div data-testid="mock-inspector">
      {selection ? `Selected: ${selection.duration} at Line ${selection.line}` : 'No Selection'}
    </div>
  )
}));

vi.mock('react-resizable-panels', () => ({
  Group: ({ children, orientation }: any) => <div data-testid={`panel-group-${orientation}`}>{children}</div>,
  Panel: ({ children }: any) => <div data-testid="panel">{children}</div>,
  Separator: () => <div data-testid="resize-handle"></div>,
}));

describe('TDB-519: Global State & Context Inspector Binding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Must lift state from the Canvas and pass the selected AST node to the Inspector', () => {
    render(<SplitWorkspace />);
    
    expect(screen.getByTestId('mock-inspector')).toHaveTextContent('No Selection');
    
    fireEvent.click(screen.getByTestId('mock-canvas'));
    
    expect(screen.getByTestId('mock-inspector')).toHaveTextContent('Selected: 1/8 at Line 2');
  });
});
