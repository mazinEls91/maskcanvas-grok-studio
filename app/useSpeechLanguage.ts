import { useEffect, useState } from 'react';

const KEY = 'grokstudio.speechLang';
const EVENT = 'grokstudio:speechlang';

/** Shared dictation language (en-US / ar-EG / …), remembered on this device. */
export function useSpeechLanguage(): [string, (lang: string) => void] {
  const read = () => { try { return localStorage.getItem(KEY) || (navigator.language?.startsWith('ar') ? 'ar-EG' : 'en-US'); } catch { return 'en-US'; } };
  const [lang, setLang] = useState(read);
  useEffect(() => {
    const sync = () => setLang(read());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  const update = (next: string) => {
    try { localStorage.setItem(KEY, next); } catch { /* private mode */ }
    setLang(next);
    window.dispatchEvent(new Event(EVENT));
  };
  return [lang, update];
}
