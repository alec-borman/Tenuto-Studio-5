export class MicroSynth {
  public readonly midiNote: number;
  public readonly frequency: number;

  constructor(midiNote: number) {
    this.midiNote = midiNote;
    this.frequency = 440.0 * Math.pow(2, (midiNote - 69) / 12);
  }

  generateBasicWaveform(): void {
    // Pure mathematical sine/triangle evaluation
  }
}
