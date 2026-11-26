import { useEffect, useRef, useState } from 'react';
import { Microphone, MicrophoneSlash, StopCircle } from '@phosphor-icons/react';
import { mergeTranscript, recognitionCtor, startDictation } from './speech';

export interface MicButtonProps {
  value: string;
  onChange: (value: string) => void;
  lang: string;
  label: string;
  disabled?: boolean;
  compact?: boolean;
}

/** Mic button with live interim dictation into a text box. One dictation runs at a time across the app. */
export function MicButton(props: MicButtonProps) {
  const supported = Boolean(recognitionCtor());
  const [listening, setListening] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const stopRef = useRef<(() => void) | null>(null);
  const baseRef = useRef('');
  const onChangeRef = useRef(props.onChange); onChangeRef.current = props.onChange;
  useEffect(() => () => stopRef.current?.(), []);

  const toggle = () => {
    if (listening) { stopRef.current?.(); return; }
    setError('');
    baseRef.current = props.value;
    setStatus('Starting…');
    stopRef.current = startDictation(props.lang, {
      onStart: () => { setListening(true); setStatus(props.lang.startsWith('ar') ? 'Listening… تكلم الآن' : 'Listening… speak now'); },
      onUpdate: (finalText, interim) => { onChangeRef.current(mergeTranscript(baseRef.current, finalText, interim)); setStatus(interim ? `“${interim}”` : 'Listening…'); },
      onEnd: finalText => { onChangeRef.current(mergeTranscript(baseRef.current, finalText, '')); setListening(false); setStatus(finalText ? 'Added from voice ✓' : ''); stopRef.current = null; },
      onError: message => { setError(message); setListening(false); setStatus(''); },
    });
  };

  const insecure = typeof window !== 'undefined' && !window.isSecureContext;
  return <div className={`mic-row ${props.compact ? 'compact' : ''}`}>
    <button type="button" className={`mic-button ${listening ? 'listening' : ''}`} onClick={toggle} disabled={props.disabled || !supported}
      aria-pressed={listening} aria-label={listening ? `Stop dictating ${props.label}` : `Dictate ${props.label}`}
      title={supported ? (listening ? 'Stop dictation' : `Dictate (${props.lang})`) : 'Voice input isn’t supported in this browser — use the keyboard’s 🎤 dictation key'}>
      {!supported ? <MicrophoneSlash size={16} /> : listening ? <StopCircle size={16} weight="fill" /> : <Microphone size={16} />}
      <span>{!supported ? 'Voice unavailable' : listening ? 'Stop' : 'Speak'}</span>
    </button>
    <span className="mic-status" role="status" aria-live="polite">{error || status || (!supported ? 'Use Safari/Chrome, or the keyboard 🎤 key.' : insecure ? 'Mic may need https:// on iPad.' : '')}</span>
  </div>;
}
