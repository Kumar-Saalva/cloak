import { AirStrings } from '../effects/air-strings/strings';
import { countOf, frequencyOf, midiOf, tuningOf } from '../effects/air-strings/scales';
import { renderPluck } from '../effects/air-strings/sound';
import type { SeenHand } from '../effects/pen';
import type { Params } from '../effects/types';
import type { MicPipeline } from './mic-pipeline';

/** How loud the user hears a string that they are stretching. */
const WHISPER = 0.12;

/** Joins the strings in the air to the sound that the others in the call hear. */
export class Instrument {
  readonly strings = new AirStrings();
  private tuned = '';
  private begun = '';

  constructor(private readonly mics: () => MicPipeline[]) {}

  begin(p: Params): void {
    const tuning = tuningOf(p);
    this.tuned = JSON.stringify(tuning);
    this.begun = String(p.begin);
    this.strings.restart(this.begun === 'harp', tuning);
    for (const m of this.mics()) m.prepareNotes();
  }

  /** What the hand model saw in the frame of time `t`, in seconds. */
  play(hands: SeenHand[], aspect: number, t: number, p: Params): void {
    const tuning = tuningOf(p);
    const tuned = JSON.stringify(tuning);
    // Asking for the harp while there is nothing to lose brings it at once.
    if (this.begun !== p.begin && !this.strings.strings.length) this.begin(p);
    this.begun = String(p.begin);
    if (tuned !== this.tuned) this.strings.retune(tuning);
    this.tuned = tuned;
    const mics = this.mics();
    const last = mics.at(-1);
    for (const e of this.strings.play(hands, aspect, t, tuning)) {
      if (!last) continue;
      if (e.type === 'mute') for (const m of mics) m.damp(e.id);
      else {
        const note = Math.min(countOf(tuning) - 1, e.note);
        const pluck = {
          frequency: frequencyOf(midiOf(note, tuning)),
          force: e.type === 'pluck' ? e.force : 0.3,
          where: e.type === 'pluck' ? e.where : 0.3,
          ...(e.type === 'preview' && { seconds: 0.25 }),
        };
        const samples = renderPluck(pluck, last.rate);
        if (e.type === 'preview') {
          if (p.hear === true) last.whisper(samples, WHISPER);
        }
        // Meet's preview and the call may both be open: the user hears one of them.
        else
          for (const m of mics)
            m.note(e.id, samples, e.delay, Number(p.volume), p.hear === true && m === last);
      }
    }
  }

  clear(): void {
    this.strings.clear();
    for (const m of this.mics()) m.stopNotes();
  }
}
