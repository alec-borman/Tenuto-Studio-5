import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Mixer from '../src/components/Mixer';
import '@testing-library/jest-dom';

describe('TDB-531: Debounced Commits & Optimistic UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('MUST NOT flood the history stack on continuous fader drags and MUST commit atomically onMouseUp', () => {
    const mockOnUpdate = vi.fn();
    const astState = { tracks: [{ id: 'vox', volume: 80, fx: [] }], meta: { sidechain: null } };
    
    render(<Mixer astState={astState} onUpdateAST={mockOnUpdate} />);
    
    const fader = screen.getByRole('slider');
    
    fireEvent.change(fader, { target: { value: '85' } });
    fireEvent.change(fader, { target: { value: '90' } });
    fireEvent.change(fader, { target: { value: '95' } });
    
    expect(fader).toHaveValue('95');
    
    expect(mockOnUpdate).not.toHaveBeenCalled();
    
    fireEvent.mouseUp(fader);
    
    expect(mockOnUpdate).toHaveBeenCalledTimes(1);
    
    const updatePayload = mockOnUpdate.mock.calls;
    expect(JSON.stringify(updatePayload)).toContain('95');
  });
});
