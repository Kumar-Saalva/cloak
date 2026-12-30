/** The Web Speech API including its on-device additions, which TypeScript's DOM library lacks. */
interface SpeechAvailabilityOptions {
  langs: string[];
  processLocally: boolean;
  quality?: SpeechQuality;
}
type SpeechQuality = 'command' | 'dictation' | 'conversation';
interface CloakRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  quality?: SpeechQuality;
  /** Words to expect. Chrome's own list type takes a plain array. */
  phrases?: unknown;
  start(track?: MediaStreamTrack): void;
  abort(): void;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}
interface CloakRecognitionClass {
  new (): CloakRecognition;
  available?(
    o: SpeechAvailabilityOptions,
  ): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>;
  install?(o: SpeechAvailabilityOptions): Promise<boolean>;
}
