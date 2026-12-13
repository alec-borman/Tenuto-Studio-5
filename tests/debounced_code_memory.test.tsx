import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DebouncedCodeMemory,
  TENUTO_CODE_STORAGE_KEY,
} from '../src/utils/DebouncedCodeMemory';
import SplitWorkspace from '../src/components/SplitWorkspace';
import '@testing-library/jest-dom';

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange, defaultLanguage }: any) => (
    <textarea
      data-testid="monaco-mock"
      aria-label="Tenuto Source Editor"
      data-language={defaultLanguage}
      value={value || ''}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

HTMLCanvasElement.prototype.getContext = vi.fn();

describe('TDB-732: Debounced Code Memory & Auto-Restore Across Refreshes', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it('debounces rapid code edits and writes to localStorage only once after 500ms of idle time', () => {
    const memory = new DebouncedCodeMemory(TENUTO_CODE_STORAGE_KEY, 500);
    const onSaved = vi.fn();

    memory.scheduleSave('pno: c4:4 d4:4', onSaved);
    vi.advanceTimersByTime(250);
    expect(window.localStorage.getItem(TENUTO_CODE_STORAGE_KEY)).toBeNull();

    memory.scheduleSave('pno: c4:4 d4:4 e4:2', onSaved);
    vi.advanceTimersByTime(300);
    expect(window.localStorage.getItem(TENUTO_CODE_STORAGE_KEY)).toBeNull();

    vi.advanceTimersByTime(200);
    expect(window.localStorage.getItem(TENUTO_CODE_STORAGE_KEY)).toBe('pno: c4:4 d4:4 e4:2');
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith('pno: c4:4 d4:4 e4:2');
  });

  it('flushes pending debounced edits immediately on window beforeunload (fast refresh)', () => {
    const memory = new DebouncedCodeMemory(TENUTO_CODE_STORAGE_KEY, 500);
    memory.scheduleSave('saws: [d3 a3 d4 f#4]:1');
    expect(memory.hasPendingSave()).toBe(true);
    expect(window.localStorage.getItem(TENUTO_CODE_STORAGE_KEY)).toBeNull();

    memory.flush();
    expect(memory.hasPendingSave()).toBe(false);
    expect(window.localStorage.getItem(TENUTO_CODE_STORAGE_KEY)).toBe('saws: [d3 a3 d4 f#4]:1');
  });

  it('restores saved code across SplitWorkspace remounts (page refresh) and resets via Reset Memory button', () => {
    const { unmount } = render(<SplitWorkspace />);
    const editor = screen.getByTestId('monaco-mock') as HTMLTextAreaElement;
    expect(editor.value).toBe('pno: c4:4');

    fireEvent.change(editor, {
      target: { value: 'lead: a4:4 c5:4 e5:2' },
    });
    expect(screen.getByTestId('code-memory-status')).toHaveTextContent(/Saving/i);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByTestId('code-memory-status')).toHaveTextContent(/Saved/i);
    expect(window.localStorage.getItem(TENUTO_CODE_STORAGE_KEY)).toBe('lead: a4:4 c5:4 e5:2');

    unmount();
    render(<SplitWorkspace />);
    const refreshedEditor = screen.getByTestId('monaco-mock') as HTMLTextAreaElement;
    expect(refreshedEditor.value).toBe('lead: a4:4 c5:4 e5:2');

    fireEvent.click(screen.getByRole('button', { name: /Reset Code Memory/i }));
    expect(refreshedEditor.value).toBe('pno: c4:4');
    expect(window.localStorage.getItem(TENUTO_CODE_STORAGE_KEY)).toBeNull();
  });
});
