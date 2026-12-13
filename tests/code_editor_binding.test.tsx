import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SplitWorkspace from '../src/components/SplitWorkspace';
import { CommandManager } from '../src/commands/CommandManager';
import '@testing-library/jest-dom';

vi.mock('@monaco-editor/react', () => {
  return {
    default: ({ value, onChange, defaultLanguage }: any) => (
      <textarea
        data-testid="monaco-mock"
        aria-label="Tenuto Source Editor"
        data-language={defaultLanguage}
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
      />
    )
  };
});

vi.mock('../src/components/WebGPUCanvas', () => ({ default: () => <div>Canvas</div> }));
vi.mock('../src/components/Inspector', () => ({ default: () => <div>Inspector</div> }));
vi.mock('../src/components/Mixer', () => ({ default: () => <div>Mixer</div> }));

vi.mock('react-resizable-panels', () => ({
  Group: ({ children, orientation }: any) => <div data-testid={`panel-group-${orientation}`}>{children}</div>,
  Panel: ({ children }: any) => <div data-testid="panel">{children}</div>,
  Separator: () => <div data-testid="resize-handle"></div>,
}));

describe('TDB-523: The Code Editor Matrix', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Must render the CodeEditor, accept typing mutations, and allow Undo/Redo traversal', () => {
    render(<SplitWorkspace />);
    
    expect(screen.queryByTestId('monaco-placeholder')).not.toBeInTheDocument();
    const editorInput = screen.getByRole('textbox', { name: /Tenuto Source Editor/i });
    expect(editorInput).toBeInTheDocument();
    
    expect(editorInput).toHaveValue('pno: c4:4');
    
    fireEvent.change(editorInput, { target: { value: 'pno: c4:8 d:8' } });
    expect(editorInput).toHaveValue('pno: c4:8 d:8');
    
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: false });
    expect(editorInput).toHaveValue('pno: c4:4'); 
    
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(editorInput).toHaveValue('pno: c4:8 d:8'); 
  });
});
