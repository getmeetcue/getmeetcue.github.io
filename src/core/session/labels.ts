/** Turns the numbers that speech recognition gives to voices into speakers of the session. */
export class SpeakerLabels {
  private readonly speakers = new Map<number, number>();
  private readonly taken = new Set<number>();

  resolve(label: number | null): number | null {
    if (label === null) return null;
    let id = this.speakers.get(label);
    if (id === undefined) {
      // The same number if it is free: the user may have made up a speaker with it.
      id = this.taken.has(label) ? this.free() : label;
      this.speakers.set(label, id);
      this.taken.add(id);
    }
    return id;
  }

  /** Someone whom speech recognition has not told apart. */
  newSpeaker(): number {
    const id = this.free();
    this.taken.add(id);
    return id;
  }

  /** A speaker met earlier in the session. */
  take(id: number): void {
    this.taken.add(id);
    if (![...this.speakers.values()].includes(id)) this.speakers.set(id, id);
  }

  private free(): number {
    let id = 0;
    while (this.taken.has(id)) id++;
    return id;
  }
}
