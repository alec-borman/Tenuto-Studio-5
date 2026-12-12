import React, { useEffect, useRef, useMemo, useState, useCallback } from 'react';
import * as PIXI from 'pixi.js';
import { isMidiInScale, parseKeyRootSemitone } from '../parser/PitchEngine';
import AutomationLaneEditor from './AutomationLaneEditor';
import { AutomationLane, AutomationCurveType } from '../audio/AutomationEngine';
import { MidiTransformType, MidiGeneratorType } from '../mutator/MidiTransformAndGeneratorEngine';
import { usePlaybackAutoHideTopBar } from '../utils/usePlaybackAutoHideTopBar';
import { IntervalTimeIndex, PlayheadBus, PlayheadSnapshot } from '../utils/IntervalTimeIndex';

export function calculateProjectionCoordinates(
  event: any,
  startTime: { numerator: number; denominator: number },
  zScale: number,
  rowHeight: number
) {
  const startFraction = startTime.numerator / startTime.denominator;
  const durationFraction = event.duration.numerator / event.duration.denominator;

  return {
    x: startFraction * zScale,
    y: (127 - event.pitch.midi) * rowHeight,
    width: durationFraction * zScale,
  };
}

const TRACK_COLORS: Record<string, string> = {
  pno: '#3B82F6',
  harp: '#38BDF8',
  arp: '#06B6D4',
  fl: '#2DD4BF',
  lead: '#A855F7',
  vln1: '#8B5CF6',
  vln2: '#6366F1',
  vla: '#14B8A6',
  vc: '#F59E0B',
  cb: '#D97706',
  bass: '#F97316',
  pad: '#10B981',
  strings: '#10B981',
  hn: '#EAB308',
  brass: '#F59E0B',
  choir: '#EC4899',
  vox: '#F472B6',
  drums: '#EF4444',
  perc: '#FB7185',
  timp: '#E11D48',
};

const FALLBACK_PALETTE = [
  '#3B82F6',
  '#A855F7',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#06B6D4',
  '#8B5CF6',
  '#EAB308',
  '#14B8A6',
  '#F97316',
];

function getTrackColor(trackId?: string, style?: string, trackIndex: number = 0): string {
  if (trackId) {
    const key = trackId.toLowerCase();
    if (TRACK_COLORS[key]) return TRACK_COLORS[key];
  }
  if (style === 'grid') return '#EF4444';
  if (style === 'synth') return FALLBACK_PALETTE[(trackIndex + 1) % FALLBACK_PALETTE.length];
  return FALLBACK_PALETTE[trackIndex % FALLBACK_PALETTE.length];
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function isGraphicsUsable(g: any): boolean {
  if (!g) return false;
  if (g.destroyed) return false;
  if ('_context' in g && g._context === null) return false;
  return true;
}

const PIXI_SHADOW_EVENT_LIMIT = 256;
const CULL_OVERSCAN_PX = 200;
const SCROLL_HYSTERESIS_PX = 100;
const JSDOM_FALLBACK_VIEWPORT_W = 1200;
const MAX_MOUNTED_SVG_NOTES = 380;
const MAX_ACTIVE_OVERLAY_RECTS = 64;
const SVG_NS = 'http://www.w3.org/2000/svg';
const ACTIVE_POINT_QUERY_OPTS = { inclusiveEnd: true, startEps: 0, endEps: 0 } as const;

interface IndexedPianoRollNote {
  ev: any;
  idx: number;
  midi: number;
  startWhole: number;
  durWhole: number;
  endWhole: number;
  trackId: string;
}

const WebGPUCanvas = React.memo(function WebGPUCanvas({
  events = [],
  playheadBeat = 0,
  isPlaying = false,
  playheadBus,
  isActiveView = true,
  rootKey,
  scaleName,
  automationLanes = [],
  onMutation,
  onSelect,
  onCommitAutomation,
  onApplyMidiTransform,
  onGenerateMidiPattern,
}: {
  events?: any[];
  playheadBeat?: number;
  isPlaying?: boolean;
  playheadBus?: PlayheadBus;
  isActiveView?: boolean;
  rootKey?: string;
  scaleName?: string;
  automationLanes?: AutomationLane[];
  onMutation?: (
    eventData: any,
    deltaX: number,
    semitoneDelta?: number,
    zScale?: number
  ) => void;
  onSelect?: (nodeData: any) => void;
  onCommitAutomation?: (
    trackId: string,
    measureNumber: number,
    param: string,
    values: number[],
    curve: AutomationCurveType
  ) => void;
  onApplyMidiTransform?: (transform: MidiTransformType, trackId?: string | null) => void;
  onGenerateMidiPattern?: (generator: MidiGeneratorType, trackId?: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const trackPillsRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<PIXI.Application | null>(null);
  const poolRef = useRef<PIXI.Graphics[]>([]);
  const gridRef = useRef<PIXI.Graphics | null>(null);
  const eventsRef = useRef<any[]>(events);
  eventsRef.current = events;
  const isMountedRef = useRef<boolean>(false);
  const pixiInitStartedRef = useRef<boolean>(false);
  const pixiInitPromiseRef = useRef<Promise<void> | null>(null);
  const onMutationRef = useRef(onMutation);
  const onSelectRef = useRef(onSelect);
  const playheadGroupRef = useRef<SVGGElement>(null);
  const activeNotesGroupRef = useRef<SVGGElement>(null);
  const activeQueryBufRef = useRef<IndexedPianoRollNote[]>([]);
  const activeOverlayPoolRef = useRef<SVGRectElement[]>([]);
  const lastActiveHashRef = useRef<number>(-1);

  const [cullWindow, setCullWindow] = useState<{ scrollLeft: number; viewportW: number }>({
    scrollLeft: 0,
    viewportW: JSDOM_FALLBACK_VIEWPORT_W,
  });
  const cachedViewportWRef = useRef<number>(JSDOM_FALLBACK_VIEWPORT_W);
  const scrollRafIdRef = useRef<number | null>(null);

  const [zoomLevel, setZoomLevel] = useState<number>(1.0);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [isClipEnvelopeOpen, setIsClipEnvelopeOpen] = useState<boolean>(false);
  const [isMidiToolsOpen, setIsMidiToolsOpen] = useState<boolean>(false);
  const [dragState, setDragState] = useState<{
    eventIndex: number;
    event: any;
    mode: 'move' | 'resize';
    isBeatWide?: boolean;
    beatStartWhole?: number;
    startClientX: number;
    startClientY: number;
    semitoneDelta: number;
    deltaWidthPx: number;
  } | null>(null);
  const [selectedBeatWhole, setSelectedBeatWhole] = useState<number | null>(null);
  const [selectedBeatAnchorMidi, setSelectedBeatAnchorMidi] = useState<number | null>(null);
  const { isTopBarHidden, revealTopBar } = usePlaybackAutoHideTopBar(Boolean(isPlaying));
  const [isImmersive, setIsImmersive] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem('tenuto_viewport_iphone15pro_v1') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const syncImmersive = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail && typeof detail.isIphonePortrait === 'boolean') {
        setIsImmersive(detail.isIphonePortrait);
      } else {
        try {
          setIsImmersive(
            window.localStorage?.getItem('tenuto_viewport_iphone15pro_v1') === 'true' ||
              Boolean(document.fullscreenElement)
          );
        } catch {
          // Ignore errors
        }
      }
    };
    const onExitFs = () => setIsImmersive(false);
    window.addEventListener('tenuto:iphone-viewport-change', syncImmersive);
    window.addEventListener('tenuto:exit-fullscreen', onExitFs);
    document.addEventListener('fullscreenchange', syncImmersive);
    return () => {
      window.removeEventListener('tenuto:iphone-viewport-change', syncImmersive);
      window.removeEventListener('tenuto:exit-fullscreen', onExitFs);
      document.removeEventListener('fullscreenchange', syncImmersive);
    };
  }, []);

  useEffect(() => {
    onMutationRef.current = onMutation;
    onSelectRef.current = onSelect;
  }, [onMutation, onSelect]);

  // Extract distinct instrument tracks present in the compiled events
  const availableTracks = useMemo(() => {
    const map = new Map<string, { id: string; count: number; style?: string; color: string }>();
    events.forEach((ev) => {
      const id = ev.trackId || 'pno';
      const existing = map.get(id);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(id, {
          id,
          count: 1,
          style: ev.style,
          color: getTrackColor(id, ev.style, map.size),
        });
      }
    });
    return Array.from(map.values());
  }, [events]);

  // Reset selectedTrackId if the score changes and no longer contains that track
  useEffect(() => {
    if (selectedTrackId && !availableTracks.some((t) => t.id === selectedTrackId)) {
      setSelectedTrackId(null);
    }
  }, [availableTracks, selectedTrackId]);

  // Filter events by selected instrument track (or show all if null)
  const visibleEvents = useMemo(() => {
    if (!selectedTrackId) return events;
    return events.filter((ev) => (ev.trackId || 'pno') === selectedTrackId);
  }, [events, selectedTrackId]);

  // Native macOS trackpad pinch-to-zoom AND mobile two-finger touch pinch-to-zoom handler
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;

    let initialPinchDistance: number | null = null;
    let initialPinchZoom: number = 1.0;

    const getTouchDistance = (touches: TouchList): number => {
      if (touches.length < 2) return 0;
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.hypot(dx, dy);
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
        setZoomLevel((prev) => Math.max(0.2, Math.min(3.0, Number((prev * zoomFactor).toFixed(2)))));
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches && e.touches.length === 2) {
        const dist = getTouchDistance(e.touches);
        if (dist > 8) {
          initialPinchDistance = dist;
          setZoomLevel((currentZoom) => {
            initialPinchZoom = currentZoom;
            return currentZoom;
          });
        }
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches && e.touches.length === 2 && initialPinchDistance !== null && initialPinchDistance > 8) {
        if (e.cancelable) e.preventDefault();
        const currentDist = getTouchDistance(e.touches);
        if (currentDist > 8) {
          const ratio = currentDist / initialPinchDistance;
          const nextZoom = Math.max(0.2, Math.min(3.0, Number((initialPinchZoom * ratio).toFixed(2))));
          setZoomLevel(nextZoom);
        }
      }
    };

    const handleTouchEnd = () => {
      initialPinchDistance = null;
    };

    viewport.addEventListener('wheel', handleWheel, { passive: false });
    viewport.addEventListener('touchstart', handleTouchStart, { passive: true });
    viewport.addEventListener('touchmove', handleTouchMove, { passive: false });
    viewport.addEventListener('touchend', handleTouchEnd);
    viewport.addEventListener('touchcancel', handleTouchEnd);
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
      viewport.removeEventListener('touchstart', handleTouchStart);
      viewport.removeEventListener('touchmove', handleTouchMove);
      viewport.removeEventListener('touchend', handleTouchEnd);
      viewport.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, []);

  const commitViewportMetrics = useCallback(
    (rawScrollLeft: number, rawClientWidth: number, force: boolean = false) => {
      const nextW = rawClientWidth > 0 ? rawClientWidth : JSDOM_FALLBACK_VIEWPORT_W;
      cachedViewportWRef.current = nextW;
      const safeScroll = rawScrollLeft > 0 ? rawScrollLeft : 0;
      const qScroll =
        safeScroll <= 0
          ? 0
          : Math.floor(safeScroll / SCROLL_HYSTERESIS_PX) * SCROLL_HYSTERESIS_PX;

      setCullWindow((prev) => {
        const widthChanged = Math.abs(nextW - prev.viewportW) >= 16;
        const scrollReset = safeScroll === 0 && prev.scrollLeft !== 0;
        const scrollMoved = Math.abs(safeScroll - prev.scrollLeft) >= SCROLL_HYSTERESIS_PX;
        if (!force && !widthChanged && !scrollReset && !scrollMoved) {
          return prev;
        }
        if (prev.scrollLeft === qScroll && prev.viewportW === nextW) {
          return prev;
        }
        return { scrollLeft: qScroll, viewportW: nextW };
      });
    },
    []
  );

  // Quantized horizontal scroll listener & ResizeObserver for SVG frustum culling
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;

    commitViewportMetrics(viewport.scrollLeft, viewport.clientWidth, true);

    const handleScroll = () => {
      if (scrollRafIdRef.current !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        scrollRafIdRef.current = requestAnimationFrame(() => {
          scrollRafIdRef.current = null;
          const el = scrollViewportRef.current;
          if (!el) return;
          commitViewportMetrics(el.scrollLeft, cachedViewportWRef.current);
        });
      } else {
        commitViewportMetrics(viewport.scrollLeft, cachedViewportWRef.current);
      }
    };

    viewport.addEventListener('scroll', handleScroll, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      try {
        resizeObserver = new ResizeObserver((entries) => {
          const entry = entries[0];
          const w = entry?.contentRect?.width || viewport.clientWidth;
          commitViewportMetrics(viewport.scrollLeft, w, true);
        });
        resizeObserver.observe(viewport);
      } catch {
        resizeObserver = null;
      }
    }

    return () => {
      viewport.removeEventListener('scroll', handleScroll);
      if (scrollRafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafIdRef.current);
        scrollRafIdRef.current = null;
      }
      resizeObserver?.disconnect();
    };
  }, [commitViewportMetrics]);

  const initPixiApp = useCallback(() => {
    if (pixiInitStartedRef.current || !isMountedRef.current) return;
    pixiInitStartedRef.current = true;
    const app = new PIXI.Application();
    appRef.current = app;
    gridRef.current = null;
    poolRef.current = [];

    const initPromise = app
      .init({
        background: '#0B0F19',
        preference: 'webgpu',
        autoStart: false,
      })
      .catch((e) => {
        console.error(e);
      });

    pixiInitPromiseRef.current = initPromise;

    initPromise
      .then(() => {
        (app as any).ticker?.stop?.();
        (app as any).render = () => {};
        if (!isMountedRef.current || appRef.current !== app) {
          try {
            app.stage?.removeChildren?.();
            if (app.canvas && app.canvas.parentNode) {
              app.canvas.parentNode.removeChild(app.canvas);
            }
          } catch {
            // Ignore cleanup error in tests
          }
          return;
        }
        try {
          if (containerRef.current && app.canvas) {
            app.canvas.style.position = 'absolute';
            app.canvas.style.opacity = '0.01';
            app.canvas.style.pointerEvents = 'none';
            containerRef.current.appendChild(app.canvas);
          }
        } catch {
          // Ignore uninitialized canvas getter in headless JSDOM
        }
        renderEvents();
      })
      .catch(console.error);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    if (eventsRef.current.length <= PIXI_SHADOW_EVENT_LIMIT) {
      initPixiApp();
    }

    return () => {
      isMountedRef.current = false;
      pixiInitStartedRef.current = false;
      const app = appRef.current;
      const initPromise = pixiInitPromiseRef.current;
      appRef.current = null;
      gridRef.current = null;
      poolRef.current = [];
      pixiInitPromiseRef.current = null;

      if (app && initPromise) {
        initPromise.then(() => {
          try {
            (app as any).ticker?.stop?.();
            (app as any).render = () => {};
            app.stage?.removeChildren?.();
            if (app.canvas && app.canvas.parentNode) {
              app.canvas.parentNode.removeChild(app.canvas);
            }
          } catch {
            // Ignore cleanup error in tests
          }
        });
      }
    };
  }, [initPixiApp]);

  useEffect(() => {
    if (events.length <= PIXI_SHADOW_EVENT_LIMIT && !pixiInitStartedRef.current && isMountedRef.current) {
      initPixiApp();
      return;
    }
    if (appRef.current && appRef.current.stage) {
      renderEvents();
    }
  }, [events, initPixiApp]);

  function bindGraphicEvents(g: PIXI.Graphics) {
    g.eventMode = 'dynamic';
    g.cursor = 'col-resize';

    g.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      (g as any)._dragging = true;
      (g as any)._startX = e.global.x;
    });

    g.on('globalpointermove', () => {
      if (!(g as any)._dragging) return;
    });

    g.on('pointerup', (e: PIXI.FederatedPointerEvent) => {
      if (!(g as any)._dragging) return;
      (g as any)._dragging = false;

      const deltaX = e.global.x - (g as any)._startX;
      if (deltaX !== 0 && onMutationRef.current) {
        onMutationRef.current((g as any).linkedEvent, deltaX);
      }
    });

    g.on('pointertap', () => {
      if (onSelectRef.current) {
        onSelectRef.current((g as any).linkedEvent);
      }
    });
  }

  function renderEvents() {
    try {
      const app = appRef.current;
      if (!app || !app.stage) return;

      const currentEvents = eventsRef.current;
      if (currentEvents.length > PIXI_SHADOW_EVENT_LIMIT) {
        if (isGraphicsUsable(gridRef.current)) {
          gridRef.current!.visible = false;
          gridRef.current!.renderable = false;
        }
        const pool = poolRef.current;
        for (let i = 0; i < pool.length; i++) {
          if (isGraphicsUsable(pool[i])) {
            pool[i].visible = false;
            pool[i].renderable = false;
          }
        }
        return;
      }

      const zScale = 100;
      const rowHeight = 10;
      const pianoRollWidth = 40;

      if (!isGraphicsUsable(gridRef.current)) {
        gridRef.current = new PIXI.Graphics();
        if (app.stage.addChildAt) {
          app.stage.addChildAt(gridRef.current, 0);
        } else {
          app.stage.addChild(gridRef.current);
        }
      }

      const grid = gridRef.current!;
      grid.visible = true;
      grid.renderable = true;
      grid.clear();

      const maxX = 2000;
      const maxY = 128 * rowHeight;

      for (let x = pianoRollWidth; x < maxX; x += zScale) {
        grid.moveTo(x, 0);
        grid.lineTo(x, maxY);
        grid.stroke({ color: 0x334155, alpha: 0.5, width: 1 });
      }

      for (let y = 0; y < maxY; y += rowHeight) {
        grid.moveTo(pianoRollWidth, y);
        grid.lineTo(maxX, y);
        grid.stroke({ color: 0x334155, alpha: 0.2, width: 1 });
      }

      const accidentals = new Set([1, 3, 6, 8, 10]);
      for (let i = 0; i < 128; i++) {
        const isAccidental = accidentals.has(i % 12);
        grid.rect(0, (127 - i) * rowHeight, pianoRollWidth, rowHeight);
        grid.fill({ color: isAccidental ? 0x0f172a : 0x1e293b });
      }

      const pool = poolRef.current;

      currentEvents.forEach((event, index) => {
        const startTime = event.startTime || { numerator: 0, denominator: 1 };
        const { x, y, width } = calculateProjectionCoordinates(event, startTime, zScale, rowHeight);

        let g: PIXI.Graphics;

        if (index < pool.length && isGraphicsUsable(pool[index])) {
          g = pool[index];
          g.clear();
          g.visible = true;
          g.renderable = true;
        } else {
          g = new PIXI.Graphics();
          bindGraphicEvents(g);
          if (index < pool.length) {
            pool[index] = g;
          } else {
            pool.push(g);
          }
          app.stage.addChild(g);
        }

        (g as any).linkedEvent = event;
        g.roundRect(x + pianoRollWidth, y, width, 8, 4);

        const isSynth = event.style === 'synth';
        const color = isSynth ? 0x10b981 : 0x3b82f6;
        g.fill({ color });
      });

      for (let i = currentEvents.length; i < pool.length; i++) {
        if (isGraphicsUsable(pool[i])) {
          pool[i].visible = false;
          pool[i].renderable = false;
        }
      }
    } catch (err) {
      console.warn('WebGPUCanvas background render skipped:', err);
    }
  }

  // Single-pass pitch range, measure span, and O(log N + K) IntervalTimeIndex over visible events
  const { minMidi, maxMidi, maxEndWhole, noteIndex, indexedByOrigIdx } = useMemo(() => {
    if (!visibleEvents || visibleEvents.length === 0) {
      return {
        minMidi: 36,
        maxMidi: 84,
        maxEndWhole: 4,
        noteIndex: IntervalTimeIndex.empty<IndexedPianoRollNote>(),
        indexedByOrigIdx: new Map<number, IndexedPianoRollNote>(),
      };
    }
    let min = 127;
    let max = 0;
    let maxWhole = 1;
    const entries: IndexedPianoRollNote[] = [];
    const byIdx = new Map<number, IndexedPianoRollNote>();

    for (let idx = 0; idx < visibleEvents.length; idx++) {
      const ev = visibleEvents[idx];
      const m = ev.pitch?.midi ?? 60;
      const st = ev.startTime
        ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
        : 0;
      const dur = ev.duration
        ? ev.duration.numerator / Math.max(1, ev.duration.denominator)
        : 0.25;
      const endW = st + dur;
      if (endW > maxWhole) maxWhole = endW;
      if (m > 0) {
        if (m < min) min = m;
        if (m > max) max = m;
        const entry: IndexedPianoRollNote = {
          ev,
          idx,
          midi: m,
          startWhole: st,
          durWhole: dur,
          endWhole: endW,
          trackId: ev.trackId || 'pno',
        };
        entries.push(entry);
        byIdx.set(idx, entry);
      }
    }

    if (min > max) {
      min = 48;
      max = 72;
    }

    const centerMidi = Math.round((min + max) / 2);
    const minSpan = selectedTrackId ? 28 : 36;
    const halfSpan = Math.max(Math.ceil((max - min) / 2) + 6, Math.floor(minSpan / 2));
    const paddedMin = Math.max(12, centerMidi - halfSpan);
    const paddedMax = Math.min(108, Math.max(paddedMin + minSpan, centerMidi + halfSpan));
    return {
      minMidi: paddedMin,
      maxMidi: paddedMax,
      maxEndWhole: Math.max(4, maxWhole),
      noteIndex: new IntervalTimeIndex(
        entries,
        (n) => n.startWhole,
        (n) => n.endWhole
      ),
      indexedByOrigIdx: byIdx,
    };
  }, [visibleEvents, selectedTrackId]);

  const keyWidth = 52;
  const rowH = Math.max(8, Math.round(20 * zoomLevel));
  const wholeNoteScale = Math.max(48, Math.round(260 * zoomLevel));
  const numRows = maxMidi - minMidi + 1;
  const svgHeight = numRows * rowH;
  const totalWidthPx = Math.max(760, Math.ceil(maxEndWhole * wholeNoteScale) + keyWidth + 24);
  const playheadX = keyWidth + (playheadBeat / 4) * wholeNoteScale;

  const handleFitAll = useCallback(() => {
    const viewport = scrollViewportRef.current;
    const availW = (viewport?.clientWidth || 720) - keyWidth - 40;
    const availH = (viewport?.clientHeight || 500) - 20;

    const idealHorizontalZoom = availW / Math.max(1, maxEndWhole * 260);
    const idealVerticalZoom = availH / Math.max(1, numRows * 20);
    const fitted = Math.max(0.2, Math.min(2.5, Math.min(idealHorizontalZoom, idealVerticalZoom)));
    setZoomLevel(Number(fitted.toFixed(2)));
    if (viewport) {
      viewport.scrollLeft = 0;
      viewport.scrollTop = 0;
    }
  }, [maxEndWhole, numRows]);

  useEffect(() => {
    if (!dragState) return;

    const stepPx = Math.max(4, wholeNoteScale / 16);

    const handleMouseMove = (e: MouseEvent) => {
      const rawDeltaX = e.clientX - dragState.startClientX;
      const rawDeltaY = e.clientY - dragState.startClientY;

      if (dragState.mode === 'resize') {
        const snappedDeltaX = Math.round(rawDeltaX / stepPx) * stepPx;
        setDragState((prev) =>
          prev ? { ...prev, deltaWidthPx: snappedDeltaX, semitoneDelta: 0 } : null
        );
      } else {
        const semiDelta = Math.round(-rawDeltaY / rowH);
        const snappedDeltaX =
          semiDelta === 0 && Math.abs(rawDeltaX) >= stepPx
            ? Math.round(rawDeltaX / stepPx) * stepPx
            : 0;
        setDragState((prev) =>
          prev
            ? { ...prev, semitoneDelta: semiDelta, deltaWidthPx: snappedDeltaX }
            : null
        );
      }
    };

    const handleMouseUp = () => {
      if (dragState.semitoneDelta !== 0 || dragState.deltaWidthPx !== 0) {
        const payload = dragState.isBeatWide
          ? {
              ...dragState.event,
              isBeatWideMutation: true,
              beatStartWhole: dragState.beatStartWhole ?? 0,
            }
          : dragState.event;
        onMutationRef.current?.(
          payload,
          dragState.deltaWidthPx,
          dragState.semitoneDelta,
          wholeNoteScale
        );
      }
      setDragState(null);
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!e.touches || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const rawDeltaX = touch.clientX - dragState.startClientX;
      const rawDeltaY = touch.clientY - dragState.startClientY;

      if (dragState.mode === 'resize') {
        const snappedDeltaX = Math.round(rawDeltaX / stepPx) * stepPx;
        setDragState((prev) =>
          prev ? { ...prev, deltaWidthPx: snappedDeltaX, semitoneDelta: 0 } : null
        );
      } else {
        const semiDelta = Math.round(-rawDeltaY / rowH);
        const snappedDeltaX =
          semiDelta === 0 && Math.abs(rawDeltaX) >= stepPx
            ? Math.round(rawDeltaX / stepPx) * stepPx
            : 0;
        setDragState((prev) =>
          prev
            ? { ...prev, semitoneDelta: semiDelta, deltaWidthPx: snappedDeltaX }
            : null
        );
      }
    };

    const handleTouchEnd = () => {
      handleMouseUp();
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', handleTouchEnd);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    };
  }, [dragState, rowH, wholeNoteScale]);

  const handleShiftRepitchBeatToMidi = useCallback(
    (targetMidi: number, clientX?: number, svgElement?: SVGSVGElement | null) => {
      const melodicEvents = visibleEvents.filter(
        (ev) =>
          ev?.pitch &&
          !ev.pitch.isRest &&
          !ev.pitch.isSpacer &&
          !ev.pitch.gridKey &&
          ev.style !== 'grid' &&
          ev.pitch.midi > 0
      );
      if (melodicEvents.length === 0) return;

      let beatWhole = selectedBeatWhole;
      let anchorMidi = selectedBeatAnchorMidi;

      // If a click X coordinate on the grid is provided, resolve the beat column under the cursor
      if (clientX !== undefined && clientX > 0) {
        const rect = svgElement?.getBoundingClientRect?.();
        const scrollLeft = scrollViewportRef.current?.scrollLeft || 0;
        const relX =
          rect && rect.width > 0 ? clientX - rect.left + scrollLeft : clientX;
        if (relX > keyWidth) {
          const clickedWhole = Math.max(0, (relX - keyWidth) / wholeNoteScale);
          // Find note covering clickedWhole, or nearest note onset
          let bestEv = melodicEvents[0];
          let minDist = Infinity;
          for (const ev of melodicEvents) {
            const st = ev.startTime
              ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
              : 0;
            const dur = ev.duration
              ? ev.duration.numerator / Math.max(1, ev.duration.denominator)
              : 0.25;
            if (clickedWhole >= st - 1e-3 && clickedWhole <= st + dur + 1e-3) {
              bestEv = ev;
              minDist = 0;
              break;
            }
            const dist = Math.abs(clickedWhole - st);
            if (dist < minDist) {
              minDist = dist;
              bestEv = ev;
            }
          }
          beatWhole = bestEv.startTime
            ? bestEv.startTime.numerator / Math.max(1, bestEv.startTime.denominator)
            : 0;
          const beatNotes = melodicEvents.filter((ev) => {
            const st = ev.startTime
              ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
              : 0;
            return Math.abs(st - beatWhole!) < 1e-4;
          });
          // Use the selected anchor note if on the same beat, otherwise use the first/root note on that beat
          if (
            selectedBeatWhole === null ||
            Math.abs(selectedBeatWhole - beatWhole) > 1e-4 ||
            anchorMidi === null
          ) {
            anchorMidi = beatNotes[0]?.pitch?.midi ?? bestEv.pitch.midi;
          }
        }
      }

      if (beatWhole === null) {
        const firstEv = melodicEvents[0];
        beatWhole = firstEv.startTime
          ? firstEv.startTime.numerator / Math.max(1, firstEv.startTime.denominator)
          : 0;
        anchorMidi = firstEv.pitch.midi;
      }

      const beatNotes = melodicEvents.filter((ev) => {
        const st = ev.startTime
          ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
          : 0;
        return Math.abs(st - beatWhole!) < 1e-4;
      });
      if (beatNotes.length === 0) return;

      const refMidi = anchorMidi ?? beatNotes[0].pitch.midi;
      const semitoneDelta = Math.round(targetMidi - refMidi);
      if (semitoneDelta === 0) return;

      setSelectedBeatWhole(beatWhole);
      setSelectedBeatAnchorMidi(targetMidi);

      onMutationRef.current?.(
        {
          ...beatNotes[0],
          isBeatWideMutation: true,
          beatStartWhole: beatWhole,
        },
        0,
        semitoneDelta,
        wholeNoteScale
      );
    },
    [visibleEvents, selectedBeatWhole, selectedBeatAnchorMidi, wholeNoteScale]
  );

  // Smoothly auto-scroll container horizontally in prop-driven fallback mode (`!playheadBus`)
  useEffect(() => {
    if (playheadBus) return;
    const el = scrollViewportRef.current;
    if (!el) return;
    if (!isPlaying && playheadBeat === 0) {
      if (el.scrollLeft !== 0) {
        el.scrollLeft = 0;
        commitViewportMetrics(0, cachedViewportWRef.current);
      }
      return;
    }
    if (isPlaying) {
      const viewportW = cachedViewportWRef.current || 600;
      const targetScroll = Math.max(0, playheadX - viewportW * 0.35);
      if (Math.abs(el.scrollLeft - targetScroll) > 0.25) {
        el.scrollLeft = targetScroll;
        commitViewportMetrics(targetScroll, viewportW);
      }
    }
  }, [playheadBus, playheadX, isPlaying, playheadBeat, commitViewportMetrics]);

  // Refs synced for zero-allocation imperative PlayheadBus updates (60-240 Hz, 0 React re-renders)
  const wholeNoteScaleRef = useRef(wholeNoteScale);
  wholeNoteScaleRef.current = wholeNoteScale;
  const rowHRef = useRef(rowH);
  rowHRef.current = rowH;
  const minMidiRef = useRef(minMidi);
  minMidiRef.current = minMidi;
  const maxMidiRef = useRef(maxMidi);
  maxMidiRef.current = maxMidi;
  const noteIndexRef = useRef(noteIndex);
  noteIndexRef.current = noteIndex;

  useEffect(() => {
    if (!playheadBus || !isActiveView) {
      return;
    }

    lastActiveHashRef.current = -1;

    const updateFromSnapshot = (snap: Readonly<PlayheadSnapshot>) => {
      const wScale = wholeNoteScaleRef.current;
      const x = keyWidth + snap.wholeNote * wScale;
      const visible = snap.isPlaying || snap.quarterBeat > 0;

      const phGroup = playheadGroupRef.current;
      if (phGroup) {
        phGroup.setAttribute('transform', `translate(${x}, 0)`);
        phGroup.style.display = visible ? '' : 'none';
      }

      const scrollEl = scrollViewportRef.current;
      if (scrollEl) {
        if (!snap.isPlaying && snap.quarterBeat === 0) {
          if (scrollEl.scrollLeft !== 0) {
            scrollEl.scrollLeft = 0;
            commitViewportMetrics(0, cachedViewportWRef.current);
          }
        } else if (snap.isPlaying) {
          const vw = cachedViewportWRef.current;
          const targetScroll = Math.max(0, x - vw * 0.35);
          if (Math.abs(scrollEl.scrollLeft - targetScroll) > 0.25) {
            scrollEl.scrollLeft = targetScroll;
            commitViewportMetrics(targetScroll, vw);
          }
        }
      }

      const overlayGroup = activeNotesGroupRef.current;
      if (!overlayGroup) return;

      if (!visible) {
        if (lastActiveHashRef.current !== 0) {
          overlayGroup.style.display = 'none';
          lastActiveHashRef.current = 0;
        }
        return;
      }

      const buf = activeQueryBufRef.current;
      const count = noteIndexRef.current.queryPointInto(
        snap.wholeNote,
        buf,
        ACTIVE_POINT_QUERY_OPTS
      );

      // 32-bit FNV-1a hash over (count, idx list, scale, rowH, minMidi, maxMidi)
      let hash = 2166136261;
      hash = Math.imul(hash ^ count, 16777619);
      hash = Math.imul(hash ^ wScale, 16777619);
      hash = Math.imul(hash ^ rowHRef.current, 16777619);
      const visibleCount = Math.min(count, MAX_ACTIVE_OVERLAY_RECTS);
      for (let i = 0; i < visibleCount; i++) {
        hash = Math.imul(hash ^ buf[i].idx, 16777619);
      }
      hash = hash >>> 0;

      if (hash === lastActiveHashRef.current) {
        return;
      }
      lastActiveHashRef.current = hash;

      if (visibleCount === 0) {
        overlayGroup.style.display = 'none';
        return;
      }

      overlayGroup.style.display = '';
      const pool = activeOverlayPoolRef.current;
      const curRowH = rowHRef.current;
      const curMinMidi = minMidiRef.current;
      const curMaxMidi = maxMidiRef.current;
      const noteH = Math.max(5, curRowH - 3);
      const rxStr = String(Math.min(4, Math.max(2, curRowH / 4)));
      const noteHStr = String(noteH);

      while (pool.length < visibleCount) {
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('fill', '#34D399');
        rect.setAttribute('fill-opacity', '0.85');
        rect.setAttribute('stroke', '#FFFFFF');
        rect.setAttribute('stroke-width', '1.5');
        overlayGroup.appendChild(rect);
        pool.push(rect);
      }

      for (let i = 0; i < visibleCount; i++) {
        const entry = buf[i];
        const rect = pool[i];
        const nx = keyWidth + entry.startWhole * wScale;
        const nw = Math.max(4, entry.durWhole * wScale - 1.5);
        const clampedMidi = Math.max(curMinMidi, Math.min(curMaxMidi, entry.midi));
        const ny = (curMaxMidi - clampedMidi) * curRowH + 1.5;
        rect.setAttribute('x', String(nx));
        rect.setAttribute('y', String(ny));
        rect.setAttribute('width', String(nw));
        rect.setAttribute('height', noteHStr);
        rect.setAttribute('rx', rxStr);
        rect.style.display = '';
      }

      for (let i = visibleCount; i < pool.length; i++) {
        pool[i].style.display = 'none';
      }
    };

    const unsub = playheadBus.subscribeFrame(updateFromSnapshot, true);
    return () => {
      unsub();
      const pool = activeOverlayPoolRef.current;
      for (let i = 0; i < pool.length; i++) {
        pool[i].remove();
      }
      pool.length = 0;
      lastActiveHashRef.current = -1;
    };
  }, [playheadBus, isActiveView, noteIndex, wholeNoteScale, rowH, minMidi, maxMidi, commitViewportMetrics]);

  const trackIndexMap = useMemo(() => {
    const m = new Map<string, number>();
    availableTracks.forEach((t, i) => m.set(t.id, i));
    return m;
  }, [availableTracks]);

  const pinnedDragEventIndex = dragState ? dragState.eventIndex : null;

  // Horizontal viewport frustum culling `[scrollLeft - 200, scrollLeft + viewportW + 200]`
  const { cullMinX, cullMaxX, culledNotes } = useMemo(() => {
    const minX = Math.max(0, cullWindow.scrollLeft - CULL_OVERSCAN_PX);
    const maxX = cullWindow.scrollLeft + cullWindow.viewportW + CULL_OVERSCAN_PX;
    const minWhole = Math.max(0, (minX - keyWidth) / wholeNoteScale);
    const maxWhole = Math.max(0, (maxX - keyWidth) / wholeNoteScale);

    const rawVisible = noteIndex.queryRange(minWhole, maxWhole);
    let selected: IndexedPianoRollNote[];

    if (rawVisible.length <= MAX_MOUNTED_SVG_NOTES) {
      selected = rawVisible;
    } else {
      selected = new Array<IndexedPianoRollNote>(MAX_MOUNTED_SVG_NOTES);
      const ratio = rawVisible.length / MAX_MOUNTED_SVG_NOTES;
      for (let k = 0; k < MAX_MOUNTED_SVG_NOTES; k++) {
        selected[k] = rawVisible[Math.floor(k * ratio)];
      }
    }

    if (pinnedDragEventIndex !== null) {
      const pinned = indexedByOrigIdx.get(pinnedDragEventIndex);
      if (pinned && !selected.some((n) => n.idx === pinnedDragEventIndex)) {
        selected = [...selected, pinned];
      }
    }

    return { cullMinX: minX, cullMaxX: maxX, culledNotes: selected };
  }, [cullWindow, wholeNoteScale, noteIndex, indexedByOrigIdx, pinnedDragEventIndex]);

  // Memoize static culled grid & note blocks (decoupled from `dragState` mousemove & 60 FPS playhead!)
  const staticPianoRollContent = useMemo(() => {
    const { rootSemitone } = parseKeyRootSemitone(rootKey || 'C');
    const beatStep = wholeNoteScale / 4;
    const totalBeats = Math.ceil((totalWidthPx - keyWidth) / beatStep);
    const firstBeat = Math.max(0, Math.floor((cullMinX - keyWidth) / beatStep));
    const lastBeat = Math.min(totalBeats - 1, Math.ceil((cullMaxX - keyWidth) / beatStep));
    const culledBeats: number[] = [];
    for (let bIdx = firstBeat; bIdx <= lastBeat; bIdx++) {
      const isMeasureStart = bIdx % 4 === 0;
      if (!isMeasureStart && wholeNoteScale < 90) continue;
      culledBeats.push(bIdx);
    }

    return (
      <>
        {/* Horizontal Pitch Rows & Left Piano Keys */}
        {Array.from({ length: numRows }).map((_, idx) => {
          const midi = maxMidi - idx;
          const y = idx * rowH;
          const noteMod = midi % 12;
          const isBlackKey = [1, 3, 6, 8, 10].includes(noteMod);
          const isC = noteMod === 0;
          const octave = Math.floor(midi / 12) - 1;
          const noteLabel = `${NOTE_NAMES[noteMod]}${octave}`;

          const isRootRow = Boolean(rootKey) && noteMod === rootSemitone;
          const inScale = isMidiInScale(midi, rootKey || 'C', scaleName || 'chromatic');
          const rowFill = isRootRow
            ? '#172554'
            : scaleName && scaleName !== 'chromatic' && !inScale
              ? '#060911'
              : isBlackKey
                ? '#090D16'
                : '#0F172A';

          return (
            <g key={midi}>
              <rect
                data-testid={`piano-roll-row-${midi}`}
                x={keyWidth}
                y={y}
                width={totalWidthPx - keyWidth}
                height={rowH}
                fill={rowFill}
                stroke={isC ? '#334155' : '#1E293B'}
                strokeWidth={isC ? 1 : 0.5}
                className="cursor-pointer"
                onClick={(e) => {
                  if (e.shiftKey || selectedBeatWhole !== null) {
                    handleShiftRepitchBeatToMidi(
                      midi,
                      e.clientX,
                      e.currentTarget.ownerSVGElement
                    );
                  }
                }}
              />
              <rect
                data-testid={`piano-key-${midi}`}
                x={0}
                y={y}
                width={keyWidth}
                height={rowH}
                fill={isBlackKey ? '#0F172A' : '#1E293B'}
                stroke="#334155"
                strokeWidth={0.5}
                className="cursor-pointer"
                onClick={(e) => {
                  if (e.shiftKey || selectedBeatWhole !== null) {
                    handleShiftRepitchBeatToMidi(midi);
                  }
                }}
              />
              {(isC || (rowH >= 14 && (noteMod === 5 || noteMod === 9))) && (
                <text
                  x={keyWidth - 6}
                  y={y + Math.max(9, rowH - 5)}
                  textAnchor="end"
                  className="fill-slate-400 font-mono text-[10px]"
                >
                  {noteLabel}
                </text>
              )}
            </g>
          );
        })}

        {/* Culled Vertical Beat & Measure Grid Lines */}
        {culledBeats.map((bIdx) => {
          const x = keyWidth + bIdx * beatStep;
          const isMeasureStart = bIdx % 4 === 0;
          return (
            <g key={bIdx}>
              <line
                x1={x}
                y1={0}
                x2={x}
                y2={svgHeight}
                stroke={isMeasureStart ? '#475569' : '#1E293B'}
                strokeWidth={isMeasureStart ? 1.2 : 0.6}
              />
              {isMeasureStart && (
                <text x={x + 4} y={12} className="fill-slate-400 font-mono text-[10px] font-semibold">
                  M{Math.floor(bIdx / 4) + 1}
                </text>
              )}
            </g>
          );
        })}

        {/* Frustum-Culled Projected Note Blocks (Original visibleEvents `idx` preserved) */}
        {culledNotes.map((entry) => {
          const { ev, idx, midi: baseMidi, startWhole, durWhole, trackId: tId } = entry;
          const isBeatLocked =
            selectedBeatWhole !== null &&
            Math.abs(startWhole - selectedBeatWhole) < 1e-4 &&
            ev.style !== 'grid' &&
            !ev.pitch?.gridKey;

          const x = keyWidth + startWhole * wholeNoteScale;
          const w = Math.max(6, Math.max(4, durWhole * wholeNoteScale - 1.5));
          const clampedMidi = Math.max(minMidi, Math.min(maxMidi, baseMidi));
          const y = (maxMidi - clampedMidi) * rowH + 1.5;
          const baseColor = getTrackColor(tId, ev.style, trackIndexMap.get(tId) ?? 0);
          const swell = ev.physics?.swell;
          const noteH = Math.max(5, rowH - 3);
          const badge =
            ev.physics?.trill
              ? ' tr~'
              : ev.physics?.vibrato
                ? ' ~'
                : ev.physics?.pizz
                  ? ' pizz'
                  : ev.physics?.fermata
                    ? ' 𝄐'
                    : swell === 'crescendo'
                      ? ' <'
                      : swell === 'diminuendo'
                        ? ' >'
                        : '';
          const pitchName =
            ev.pitch?.noteName ||
            `${NOTE_NAMES[baseMidi % 12]}${Math.floor(baseMidi / 12) - 1}`;
          const lyricText = ev.physics?.lyric ? `"${ev.physics.lyric}" ` : '';
          const label = `${lyricText}${pitchName}${badge}`;

          const orn = ev.physics?.trill
            ? 'trill'
            : ev.physics?.tremolo || (ev.physics?.roll && ev.physics.roll > 1)
              ? 'trem'
              : ev.physics?.vibrato === true
                ? 'vib'
                : ev.physics?.mordent
                  ? 'mordent'
                  : ev.physics?.arp
                    ? 'arp'
                    : ev.physics?.pedal
                      ? 'ped'
                      : ev.physics?.fermata
                        ? 'fermata'
                        : ev.physics?.portamento
                          ? 'portamento'
                          : '';

          const selectPayload = {
            type: 'PitchLit',
            duration: `${ev.duration?.numerator || 1}/${ev.duration?.denominator || 4}`,
            velocity: ev.physics?.velocity ?? 80,
            articulation: ev.physics?.articulation || '',
            mute: ev.physics?.mute && ev.physics.mute !== 'none' ? ev.physics.mute : '',
            bowTechnique:
              ev.physics?.bowTechnique && ev.physics.bowTechnique !== 'arco'
                ? ev.physics.bowTechnique
                : '',
            dynamicAccent:
              ev.physics?.dynamicAccent && ev.physics.dynamicAccent !== 'none'
                ? ev.physics.dynamicAccent
                : '',
            vibratoMode: ev.physics?.vibratoMode || 'auto',
            niente: Boolean(ev.physics?.niente),
            flutterTongue: Boolean(ev.physics?.flutterTongue),
            harmonics: Boolean(ev.physics?.harmonics),
            portamento: Boolean(ev.physics?.portamento),
            fromMacro: ev.fromMacro,
            chance: ev.physics?.chance ?? 100,
            pan: ev.physics?.pan ?? 0,
            lyric: ev.physics?.lyric || '',
            swell: ev.physics?.swell || '',
            ornament: orn,
            pullMs: ev.physics?.pullMs ?? (ev.physics?.pushMs ? -ev.physics.pushMs : 0),
            detune: ev.physics?.detune ?? 0,
            line: ev.line ?? 1,
            col: ev.col ?? 1,
            rawToken: ev.rawToken,
            trackId: ev.trackId,
            sourceStartOffset: ev.sourceStartOffset,
            sourceEndOffset: ev.sourceEndOffset,
          };

          return (
            <g
              key={idx}
              data-testid={`piano-roll-note-${idx}`}
              className="cursor-grab active:cursor-grabbing transition-opacity"
              onClick={() => onSelectRef.current?.(selectPayload)}
              onMouseDown={(e) => {
                e.stopPropagation();
                onSelectRef.current?.(selectPayload);
                if (e.shiftKey) {
                  setSelectedBeatWhole(startWhole);
                  setSelectedBeatAnchorMidi(baseMidi);
                } else {
                  setSelectedBeatWhole(null);
                  setSelectedBeatAnchorMidi(null);
                }
                setDragState({
                  eventIndex: idx,
                  event: ev,
                  mode: 'move',
                  isBeatWide: Boolean(e.shiftKey),
                  beatStartWhole: startWhole,
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  semitoneDelta: 0,
                  deltaWidthPx: 0,
                });
              }}
              onTouchStart={(e) => {
                if (!e.touches || e.touches.length !== 1) return;
                e.stopPropagation();
                const touch = e.touches[0];
                onSelectRef.current?.(selectPayload);
                setDragState({
                  eventIndex: idx,
                  event: ev,
                  mode: 'move',
                  isBeatWide: false,
                  beatStartWhole: startWhole,
                  startClientX: touch.clientX,
                  startClientY: touch.clientY,
                  semitoneDelta: 0,
                  deltaWidthPx: 0,
                });
              }}
            >
              <rect
                x={x}
                y={y}
                width={w}
                height={noteH}
                rx={Math.min(4, Math.max(2, rowH / 4))}
                fill={baseColor}
                fillOpacity={swell ? 0.65 : 1}
                stroke={isBeatLocked ? '#FBBF24' : '#F8FAFC'}
                strokeOpacity={isBeatLocked ? 1 : 0.35}
                strokeWidth={isBeatLocked ? 1.8 : 0.8}
              />
              {swell === 'crescendo' && w > 12 && (
                <polygon
                  points={`${x + 2},${y + noteH / 2} ${x + w - 2},${y + 1.5} ${x + w - 2},${y + noteH - 1.5}`}
                  fill="#F8FAFC"
                  fillOpacity={0.32}
                  className="pointer-events-none"
                />
              )}
              {swell === 'diminuendo' && w > 12 && (
                <polygon
                  points={`${x + 2},${y + 1.5} ${x + 2},${y + noteH - 1.5} ${x + w - 2},${y + noteH / 2}`}
                  fill="#F8FAFC"
                  fillOpacity={0.32}
                  className="pointer-events-none"
                />
              )}
              {ev.physics?.mpe && w > 12 && (
                <polyline
                  data-testid={`mpe-curve-${idx}`}
                  fill="none"
                  stroke="#22D3EE"
                  strokeWidth={1.8}
                  points={`${x + 2},${y + noteH * 0.7} ${x + w * 0.5},${y + noteH * 0.2} ${x + w - 2},${y + noteH * 0.65}`}
                  className="pointer-events-none"
                />
              )}
              {w > 26 && rowH >= 14 && (
                <text
                  x={x + 5}
                  y={y + rowH - 5}
                  className="fill-white font-mono text-[10px] font-semibold pointer-events-none"
                >
                  {label}
                </text>
              )}
              {/* Right-Edge Duration Resize Handle */}
              <rect
                data-testid={`note-resize-handle-${idx}`}
                x={x + Math.max(2, w - 6)}
                y={y}
                width={6}
                height={noteH}
                fill="transparent"
                className="cursor-col-resize"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  onSelectRef.current?.(selectPayload);
                  setDragState({
                    eventIndex: idx,
                    event: ev,
                    mode: 'resize',
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    semitoneDelta: 0,
                    deltaWidthPx: 0,
                  });
                }}
                onTouchStart={(e) => {
                  if (!e.touches || e.touches.length !== 1) return;
                  e.stopPropagation();
                  const touch = e.touches[0];
                  onSelectRef.current?.(selectPayload);
                  setDragState({
                    eventIndex: idx,
                    event: ev,
                    mode: 'resize',
                    startClientX: touch.clientX,
                    startClientY: touch.clientY,
                    semitoneDelta: 0,
                    deltaWidthPx: 0,
                  });
                }}
              />
            </g>
          );
        })}
      </>
    );
  }, [
    culledNotes,
    cullMinX,
    cullMaxX,
    minMidi,
    maxMidi,
    totalWidthPx,
    numRows,
    svgHeight,
    rowH,
    wholeNoteScale,
    trackIndexMap,
    rootKey,
    scaleName,
    pinnedDragEventIndex,
    selectedBeatWhole,
    handleShiftRepitchBeatToMidi,
  ]);

  // Isolated lightweight drag preview overlay (diffs only 1-12 dragged notes instead of entire SVG)
  const dragPreviewOverlay = useMemo(() => {
    if (!dragState) return null;
    const targets: IndexedPianoRollNote[] = [];

    if (dragState.isBeatWide && dragState.beatStartWhole !== undefined) {
      const bWhole = dragState.beatStartWhole;
      const nearby = noteIndex.queryRange(bWhole - 1e-4, bWhole + 1e-4);
      for (let i = 0; i < nearby.length; i++) {
        const n = nearby[i];
        if (
          Math.abs(n.startWhole - bWhole) < 1e-4 &&
          n.ev.style !== 'grid' &&
          !n.ev.pitch?.gridKey
        ) {
          targets.push(n);
        }
      }
    } else {
      const pinned = indexedByOrigIdx.get(dragState.eventIndex);
      if (pinned) {
        targets.push(pinned);
      } else if (dragState.event) {
        const ev = dragState.event;
        const st = ev.startTime
          ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
          : 0;
        const dur = ev.duration
          ? ev.duration.numerator / Math.max(1, ev.duration.denominator)
          : 0.25;
        targets.push({
          ev,
          idx: dragState.eventIndex,
          midi: ev.pitch?.midi ?? 60,
          startWhole: st,
          durWhole: dur,
          endWhole: st + dur,
          trackId: ev.trackId || 'pno',
        });
      }
    }

    if (targets.length === 0) return null;
    const noteH = Math.max(5, rowH - 3);
    const rx = Math.min(4, Math.max(2, rowH / 4));

    return (
      <g data-testid="drag-preview-overlay" className="pointer-events-none">
        {targets.map((entry) => {
          const effectiveMidi = Math.max(12, Math.min(108, entry.midi + dragState.semitoneDelta));
          const x = keyWidth + entry.startWhole * wholeNoteScale;
          const baseW = Math.max(4, entry.durWhole * wholeNoteScale - 1.5);
          const w = Math.max(
            6,
            baseW + (dragState.eventIndex === entry.idx ? dragState.deltaWidthPx : 0)
          );
          const clampedMidi = Math.max(minMidi, Math.min(maxMidi, effectiveMidi));
          const y = (maxMidi - clampedMidi) * rowH + 1.5;
          const pitchName = `${NOTE_NAMES[effectiveMidi % 12]}${Math.floor(effectiveMidi / 12) - 1}`;

          return (
            <g key={`preview-${entry.idx}`}>
              <rect
                x={x}
                y={y}
                width={w}
                height={noteH}
                rx={rx}
                fill="#38BDF8"
                fillOpacity={0.92}
                stroke="#FFFFFF"
                strokeWidth={1.8}
              />
              {w > 26 && rowH >= 14 && (
                <text
                  x={x + 5}
                  y={y + rowH - 5}
                  className="fill-white font-mono text-[10px] font-semibold pointer-events-none"
                >
                  {pitchName}
                </text>
              )}
            </g>
          );
        })}
      </g>
    );
  }, [dragState, noteIndex, indexedByOrigIdx, wholeNoteScale, rowH, minMidi, maxMidi]);

  const currentWholeTime = playheadBeat / 4;
  const activeNotesAtPlayhead = useMemo(() => {
    if (playheadBus) return [];
    if (!isPlaying && playheadBeat <= 0) return [];
    return noteIndex.queryPoint(currentWholeTime, ACTIVE_POINT_QUERY_OPTS);
  }, [playheadBus, noteIndex, isPlaying, playheadBeat, currentWholeTime]);

  return (
    <div
      ref={containerRef}
      data-topbar-hidden={isTopBarHidden ? 'true' : 'false'}
      onWheel={revealTopBar}
      className="w-full h-full bg-slate-950 flex flex-col overflow-hidden relative select-none"
      data-testid="webgpu-canvas-container"
    >
      {/* Top Instrument Filter & Zoom Control Bar (Collapsed in Portrait/Fullscreen; Locked in Desktop Mode) */}
      <div
        onMouseEnter={revealTopBar}
        onMouseMove={revealTopBar}
        className={
          isImmersive
            ? 'sr-only'
            : 'bg-slate-900/95 border-b border-slate-800 px-3 py-1.5 flex items-center justify-between gap-2 shrink-0 z-10'
        }
      >
        {/* Instrument Track Navigator: Quick Dropdown + Scrollable Track Pills */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            aria-label="Show All Instruments"
            onClick={() => setSelectedTrackId(null)}
            className={`px-2.5 py-1 rounded text-[11px] font-mono font-semibold transition-colors cursor-pointer shrink-0 border ${
              selectedTrackId === null
                ? 'bg-blue-600 text-white border-blue-500 shadow-sm'
                : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
            }`}
          >
            All Instruments ({availableTracks.length || 1})
          </button>

          {availableTracks.length > 1 && (
            <select
              aria-label="Select Instrument Track"
              value={selectedTrackId || ''}
              onChange={(e) => {
                const val = e.target.value || null;
                setSelectedTrackId(val);
                if (val) setZoomLevel((z) => (z < 0.8 ? 1.0 : z));
              }}
              className="bg-slate-950 border border-slate-700 text-amber-300 text-[11px] font-mono rounded px-1.5 py-1 outline-none cursor-pointer shrink-0"
              title="Jump directly to any instrument track"
            >
              <option value="">Jump to Track ({availableTracks.length})...</option>
              {availableTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} ({t.count} notes)
                </option>
              ))}
            </select>
          )}

          {availableTracks.length > 3 && (
            <button
              type="button"
              aria-label="Scroll Tracks Left"
              onClick={() => {
                if (trackPillsRef.current) {
                  trackPillsRef.current.scrollBy({ left: -180, behavior: 'smooth' });
                }
              }}
              className="px-1.5 py-1 rounded bg-slate-950 border border-slate-800 text-slate-400 hover:text-white text-[10px] font-mono cursor-pointer shrink-0"
              title="Scroll instrument list left"
            >
              ◀
            </button>
          )}

          <div
            ref={trackPillsRef}
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 min-w-0"
          >
            {availableTracks.map((track) => {
              const isSelected = selectedTrackId === track.id;
              return (
                <button
                  key={track.id}
                  type="button"
                  aria-label={`Isolate track ${track.id}`}
                  onClick={() => {
                    if (isSelected) {
                      setSelectedTrackId(null);
                    } else {
                      setSelectedTrackId(track.id);
                      setZoomLevel((z) => (z < 0.8 ? 1.0 : z));
                    }
                  }}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer shrink-0 border ${
                    isSelected
                      ? 'bg-slate-800 text-white border-slate-500 font-bold shadow-sm'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:bg-slate-900 hover:text-slate-200'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: track.color }}
                  />
                  <span>{track.id}</span>
                  <span className="text-[10px] text-slate-500">({track.count})</span>
                </button>
              );
            })}
          </div>

          {availableTracks.length > 3 && (
            <button
              type="button"
              aria-label="Scroll Tracks Right"
              onClick={() => {
                if (trackPillsRef.current) {
                  trackPillsRef.current.scrollBy({ left: 180, behavior: 'smooth' });
                }
              }}
              className="px-1.5 py-1 rounded bg-slate-950 border border-slate-800 text-slate-400 hover:text-white text-[10px] font-mono cursor-pointer shrink-0"
              title="Scroll instrument list right"
            >
              ▶
            </button>
          )}
        </div>

        {/* Pinch-to-Zoom & Fit-All Controls */}
        <div className="flex items-center gap-1 shrink-0 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5">
          <button
            type="button"
            aria-label="Zoom Out"
            onClick={() => setZoomLevel((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
            className="text-slate-400 hover:text-white px-1.5 py-0.5 text-xs font-mono font-bold cursor-pointer"
            title="Zoom Out (or Pinch In on Trackpad)"
          >
            -
          </button>
          <button
            type="button"
            aria-label="Reset Zoom"
            onClick={() => setZoomLevel(1.0)}
            className="text-slate-300 hover:text-white px-1.5 py-0.5 text-[11px] font-mono cursor-pointer min-w-[44px] text-center"
            title="Reset Zoom to 100%"
          >
            {Math.round(zoomLevel * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom In"
            onClick={() => setZoomLevel((z) => Math.min(3.0, Number((z + 0.15).toFixed(2))))}
            className="text-slate-400 hover:text-white px-1.5 py-0.5 text-xs font-mono font-bold cursor-pointer"
            title="Zoom In (or Pinch Out on Trackpad)"
          >
            +
          </button>
          <div className="w-px h-3.5 bg-slate-800 mx-0.5" />
          <button
            type="button"
            aria-label="Fit All"
            onClick={handleFitAll}
            className="text-emerald-400 hover:text-emerald-300 px-1.5 py-0.5 text-[11px] font-mono font-semibold cursor-pointer"
            title="Fit entire score into view"
          >
            Fit All
          </button>
          <div className="w-px h-3.5 bg-slate-800 mx-0.5" />
          <button
            type="button"
            aria-label="Toggle Clip Envelope Editor"
            onClick={() => setIsClipEnvelopeOpen((prev) => !prev)}
            className={`px-1.5 py-0.5 text-[11px] font-mono font-semibold rounded cursor-pointer ${
              isClipEnvelopeOpen
                ? 'bg-cyan-600 text-white'
                : 'text-cyan-400 hover:text-cyan-300'
            }`}
            title="Show/Hide Clip Automation Envelope Lane"
          >
            Clip Env
          </button>
          <div className="w-px h-3.5 bg-slate-800 mx-0.5" />
          <button
            type="button"
            aria-label="Toggle MIDI Tools"
            onClick={() => setIsMidiToolsOpen((prev) => !prev)}
            className={`px-1.5 py-0.5 text-[11px] font-mono font-semibold rounded cursor-pointer ${
              isMidiToolsOpen
                ? 'bg-purple-600 text-white'
                : 'text-purple-400 hover:text-purple-300'
            }`}
            title="Show/Hide Studio MIDI Transformations & Generators"
          >
            MIDI Tools
          </button>
        </div>
      </div>

      {isMidiToolsOpen && (
        <div
          data-testid="midi-tools-bar"
          className="bg-slate-900 border-b border-slate-800 px-3 py-1.5 flex items-center justify-between gap-2 flex-wrap text-[10px] font-mono shrink-0 z-10"
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-purple-300 font-bold uppercase tracking-wider mr-1">
              Transform:
            </span>
            {(
              [
                { id: 'arpeggiate', label: 'Arpeggiate' },
                { id: 'strum', label: 'Strum (.arp)' },
                { id: 'connect_legato', label: 'Connect (.legato)' },
                { id: 'ornament', label: 'Ornament (.vib)' },
                { id: 'humanize', label: 'Humanize Vel' },
                { id: 'negative_harmony', label: 'Negative Harmony (.neg_harm)' },
                { id: 'vip_fakeout', label: 'VIP Fakeout' },
                { id: 'triplet_groove', label: 'Triplet Groove' },
                { id: 'double_time_drums', label: '2x Time Drums' },
              ] as const
            ).map((tr) => (
              <button
                key={tr.id}
                type="button"
                aria-label={`MIDI Transform ${tr.label}`}
                onClick={() => onApplyMidiTransform?.(tr.id, selectedTrackId)}
                className="px-2 py-0.5 rounded bg-slate-950 hover:bg-purple-600/30 border border-slate-800 hover:border-purple-500/50 text-slate-300 hover:text-white cursor-pointer transition-colors"
              >
                {tr.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-emerald-300 font-bold uppercase tracking-wider mr-1">
              Generate ({rootKey || 'C'} {scaleName || 'minor'}):
            </span>
            {(
              [
                { id: 'stacks', label: '+ Gen Stacks' },
                { id: 'seed_melody', label: '+ Gen Seed Melody' },
                { id: 'rhythm_groove', label: '+ Gen Rhythm' },
                { id: 'krell_patch', label: '+ Gen Krell' },
                { id: 'dubstep_brostep', label: '+ Gen Brostep' },
                { id: 'dubstep_riddim', label: '+ Gen Riddim' },
                { id: 'dubstep_tearout', label: '+ Gen Tearout' },
                { id: 'dubstep_color_bass', label: '+ Gen Color Bass' },
              ] as const
            ).map((gen) => (
              <button
                key={gen.id}
                type="button"
                aria-label={`MIDI Generator ${gen.label}`}
                onClick={() => onGenerateMidiPattern?.(gen.id, selectedTrackId)}
                className="px-2 py-0.5 rounded bg-emerald-950/60 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-300 cursor-pointer font-semibold transition-colors"
              >
                {gen.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Scrollable & Pinch-Zoomable Piano Roll Viewport */}
      <div
        ref={scrollViewportRef}
        data-testid="piano-roll-scroll-viewport"
        className="flex-1 w-full overflow-auto relative touch-pan-x touch-pan-y no-scrollbar [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]"
      >
        <svg
          width={totalWidthPx}
          height={Math.max(320, svgHeight)}
          className="block min-w-full"
          aria-label="Tenuto Piano Roll"
        >
          {staticPianoRollContent}
          {dragPreviewOverlay}

          {playheadBus ? (
            <g
              key="bus-active"
              ref={activeNotesGroupRef}
              data-testid="active-notes-overlay"
              className="pointer-events-none"
              style={{ display: 'none' }}
            />
          ) : (
            activeNotesAtPlayhead.length > 0 && (
              <g key="prop-active" data-testid="active-notes-overlay" className="pointer-events-none">
                {activeNotesAtPlayhead.map((entry) => {
                  const x = keyWidth + entry.startWhole * wholeNoteScale;
                  const w = Math.max(4, entry.durWhole * wholeNoteScale - 1.5);
                  const clampedMidi = Math.max(minMidi, Math.min(maxMidi, entry.midi));
                  const y = (maxMidi - clampedMidi) * rowH + 1.5;
                  const noteH = Math.max(5, rowH - 3);
                  return (
                    <rect
                      key={entry.idx}
                      x={x}
                      y={y}
                      width={w}
                      height={noteH}
                      rx={Math.min(4, Math.max(2, rowH / 4))}
                      fill="#34D399"
                      fillOpacity={0.85}
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  );
                })}
              </g>
            )
          )}

          {/* Glowing Scrolling Playhead (always-mounted local origin for imperative 60-240 Hz transform) */}
          <g
            ref={playheadGroupRef}
            data-testid="piano-roll-playhead"
            transform={`translate(${playheadX}, 0)`}
            style={{ display: isPlaying || playheadBeat > 0 ? undefined : 'none' }}
            className="pointer-events-none"
          >
            <line x1={0} y1={0} x2={0} y2={svgHeight} stroke="#10B981" strokeWidth={2.5} />
            <polygon points="-6,0 6,0 0,8" fill="#10B981" />
          </g>
        </svg>
      </div>

      {isClipEnvelopeOpen && (
        <AutomationLaneEditor
          trackId={selectedTrackId || availableTracks[0]?.id || 'pno'}
          measureNumber={1}
          lanes={automationLanes}
          onCommitAutomation={onCommitAutomation}
        />
      )}
    </div>
  );
});

export default WebGPUCanvas;
