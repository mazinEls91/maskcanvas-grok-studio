import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);

// Offline support once installed to the Home Screen. Network-first, so a new deploy shows up on the next load.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => undefined); });
}

// iPad Safari: stop the page itself from pinch-zooming or bouncing while you draw.
document.addEventListener('gesturestart', e => e.preventDefault());
