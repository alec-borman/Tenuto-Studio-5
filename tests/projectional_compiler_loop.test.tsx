import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SplitWorkspace from '../src/components/SplitWorkspace';
import { ASTSerializer } from '../src/parser/ASTSerializer';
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

vi.mock('../src/components/WebGPUCanvas', () => ({
  default: ({ events }: any) => (
    <div data-testid="mock-canvas">
      Canvas Event Count: {events?.length || 0}
    </div>
  )
}));
vi.mock('../src/components/Inspector', () => ({ default: () => <div>Inspector</div> }));
vi.mock('../src/components/Mixer', () => ({ default: () => <div>Mixer</div> }));
vi.mock('../src/components/Transport', () => ({ default: () => <div>Transport</div> }));

vi.mock('react-resizable-panels', () => ({
  Group: ({ children, orientation }: any) => <div data-testid={`panel-group-${orientation}`}>{children}</div>,
  Panel: ({ children }: any) => <div data-testid="panel">{children}</div>,
  Separator: () => <div data-testid="resize-handle"></div>,
}));

describe('TDB-526: The Projectional Compiler Loop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Must continuously compile source text into AST events and pipe them to the Canvas', async () => {
    render(<SplitWorkspace />);
    
    const editorInput = screen.getByRole('textbox', { name: /Tenuto Source Editor/i });
    const canvasStatus = screen.getByTestId('mock-canvas');

    await waitFor(() => {
      expect(canvasStatus).toHaveTextContent('Canvas Event Count: 1');
    });

    fireEvent.change(editorInput, { target: { value: 'pno: c4:4 d:8 e:8' } });

    await waitFor(() => {
      expect(canvasStatus).toHaveTextContent('Canvas Event Count: 3');
    });

    fireEvent.change(editorInput, { target: { value: 'pno: c4:4 d:8 e:8 f:' } });

    await new Promise(resolve => setTimeout(resolve, 100)); // Allow render cycle
    expect(canvasStatus).toHaveTextContent('Canvas Event Count: 3');
  });
});
