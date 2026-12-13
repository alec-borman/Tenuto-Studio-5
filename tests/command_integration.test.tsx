import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SplitWorkspace from '../src/components/SplitWorkspace';
import '@testing-library/jest-dom';

vi.mock('../src/components/WebGPUCanvas', () => ({
  default: () => <div data-testid="mock-canvas">Mock Canvas</div>
}));
vi.mock('../src/components/Inspector', () => ({
  default: () => <div data-testid="mock-inspector">Mock Inspector</div>
}));
vi.mock('../src/components/Mixer', () => ({
  default: ({ astState, onUpdateAST }: any) => (
    <button 
      data-testid="mock-mixer-mutate" 
      onClick={() => onUpdateAST({ tracks: [{ id: 'mutated_track', volume: 50, fx: [] }], meta: { sidechain: null } })}
    >
      {astState?.tracks?.[0]?.id || 'default'}
    </button>
  )
}));

vi.mock('react-resizable-panels', () => ({
  Group: ({ children, orientation }: any) => <div data-testid={`panel-group-${orientation}`}>{children}</div>,
  Panel: ({ children }: any) => <div data-testid="panel">{children}</div>,
  Separator: () => <div data-testid="resize-handle"></div>,
}));

describe('TDB-522: Global Command Integration (Undo/Redo)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Must execute an AST mutation, then successfully Undo and Redo via keyboard shortcuts', () => {
    render(<SplitWorkspace />);
    
    const mutateBtn = screen.getByTestId('mock-mixer-mutate');
    
    expect(mutateBtn).toHaveTextContent('vox');
    
    fireEvent.click(mutateBtn);
    expect(mutateBtn).toHaveTextContent('mutated_track');
    
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: false });
    expect(mutateBtn).toHaveTextContent('vox'); // Should revert to original
    
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(mutateBtn).toHaveTextContent('mutated_track'); // Should re-apply mutation
  });
});
