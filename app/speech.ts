/** Web Speech API dictation (SpeechRecognition / webkitSpeechRecognition), English + Arabic. */

export const SPEECH_LANGUAGES = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'ar-EG', label: 'العربية (مصر)' },
  { code: 'ar-AE', label: 'العربية (الإمارات)' },
  { code: 'ar-SA', label: 'العربية (السعودية)' },
] as const;

interface RecognitionResultLike { isFinal: boolean; 0: { transcript: string } }
interface RecognitionEventLike { resultIndex: number; results: ArrayLike<RecognitionResultLike> }
export interface RecognitionLike {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecognitionCtor = new () => RecognitionLike;

export function recognitionCtor(win: unknown = typeof window === 'undefined' ? undefined : window): RecognitionCtor | null {
  const w = win as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor } | undefined;
  return w?.SpeechRecognition ?? w?.webkitSpeechRecognition ?? null;
}

/** Join the text that was in the box with what has been dictated so far (final + live interim words). */
export function mergeTranscript(base: string, finalText: string, interim: string): string {
  const spoken = `${finalText}${finalText && interim ? ' ' : ''}${interim}`.replace(/\s+/g, ' ').trim();
  if (!spoken) return base;
  if (!base.trim()) return spoken;
  return /[\s\n]$/.test(base) ? `${base}${spoken}` : `${base} ${spoken}`;
}

export function describeSpeechError(code: string): string {
  switch (code) {
    case 'not-allowed': case 'service-not-allowed':
      return 'Microphone or speech recognition is blocked. Allow it in the browser (on iPad: Settings › Safari › Microphone, and Siri & Dictation must be on). Over Wi-Fi the page must be opened with https://.';
    case 'no-speech': return 'No speech heard. Tap the mic and speak again.';
    case 'audio-capture': return 'No microphone found.';
    case 'network': return 'Speech recognition needs an internet connection.';
    case 'language-not-supported': return 'This language isn’t supported for dictation in this browser. Try another language.';
    case 'aborted': return '';
    default: return `Dictation stopped (${code}).`;
  }
}

export interface DictationHandlers {
  onUpdate: (finalText: string, interim: string) => void;
  onEnd: (finalText: string) => void;
  onError: (message: string) => void;
  onStart?: () => void;
}

let active: { rec: RecognitionLike; stop: () => void } | null = null;

/** Start dictation; any other active dictation stops first. Returns a stop function. */
export function startDictation(lang: string, handlers: DictationHandlers, ctor: RecognitionCtor | null = recognitionCtor()): () => void {
  if (!ctor) { handlers.onError('Voice input isn’t supported in this browser. Use Safari or Chrome, or the keyboard’s 🎤 dictation key.'); return () => {}; }
  active?.stop();
  const rec = new ctor();
  rec.lang = lang; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
  let finalText = '';
  let ended = false;
  rec.onstart = () => handlers.onStart?.();
  rec.onresult = event => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const text = result[0]?.transcript ?? '';
      if (result.isFinal) finalText = `${finalText}${finalText ? ' ' : ''}${text.trim()}`;
      else interim += text;
    }
    handlers.onUpdate(finalText, interim.trim());
  };
  rec.onerror = event => { const message = describeSpeechError(event.error); if (message) handlers.onError(message); };
  rec.onend = () => { if (ended) return; ended = true; if (active?.rec === rec) active = null; handlers.onEnd(finalText); };
  const stop = () => { try { rec.stop(); } catch { /* already stopped */ } };
  active = { rec, stop };
  try { rec.start(); } catch (error) { active = null; handlers.onError(error instanceof Error ? error.message : 'Could not start dictation.'); }
  return stop;
}
