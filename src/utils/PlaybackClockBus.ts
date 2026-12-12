export interface ClockFrame {
  isPlaying: boolean;
  currentQuarterBeat: number;
  totalQuarterBeats: number;
  currentTimeSec: number;
  totalDurationSec: number;
  currentTempoBpm: number;
}

export type ClockSubscriber = (frame: ClockFrame) => void;

/**
 * Zero-allocation 60–120Hz `requestAnimationFrame` clock bus that streams sub-millisecond
 * playhead positions directly to active visual surfaces (Piano Roll, Guitar Tab, Arrangement,
 * Karaoke Code Editor) without triggering top-level React component tree re-renders.
 */
class PlaybackClockBus {
  private subscribers = new Set<ClockSubscriber>();
  private currentFrame: ClockFrame = {
    isPlaying: false,
    currentQuarterBeat: 0,
    totalQuarterBeats: 0,
    currentTimeSec: 0,
    totalDurationSec: 0,
    currentTempoBpm: 120,
  };

  public publish(frame: ClockFrame): void {
    this.currentFrame = frame;
    if (this.subscribers.size === 0) return;
    for (const sub of this.subscribers) {
      sub(frame);
    }
  }

  public seekQuarterBeat(quarterBeat: number): void {
    this.currentFrame = {
      ...this.currentFrame,
      currentQuarterBeat: Math.max(0, quarterBeat),
    };
    for (const sub of this.subscribers) {
      sub(this.currentFrame);
    }
  }

  public getSnapshot(): ClockFrame {
    return this.currentFrame;
  }

  public subscribe(listener: ClockSubscriber): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }
}

export const playbackClockBus = new PlaybackClockBus();
