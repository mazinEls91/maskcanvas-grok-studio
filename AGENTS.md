# PhotoBrief: notes for coding agents

A single static web page (React + Vite, no server) for marking numbered edit areas on a photo, briefing an image AI,
and compositing the AI's result back into those areas only. Target: Safari on iPad and Mac. See `README.md`.

## Commands

- `npm test`: deterministic unit tests (`tests/*.test.ts`, Node + tsx).
- `npm run build`: type-check + production build. A passing typecheck alone doesn't prove the page starts.
- `npm run dev`: local dev server.

## Rules

1. **No server, no upload.** Photos never leave the browser. No backend, API keys or analytics. Keep deps minimal and
   pure JS (no native modules).
2. **Original-pixel coordinates** for every area, box and mask. Canvas zoom never changes stored geometry.
3. **Outside an area nothing changes.** The blend mask is feathered inward. Keep areas and everything outside edit
   areas must come out pixel-identical to the original. Tests guard this; don't weaken them.
4. **The AI only proposes.** Its image is always aligned and composited, never shown as the final as-is.
5. **Safari first.** Clipboard writes pass a Promise to `ClipboardItem`. Share/Save use pre-encoded files so the share
   sheet opens within the tap. Text inputs stay ≥16px. Canvases stay ≤16 MP.
6. **Browser checks:** front-end acceptance uses the user's own browser (ego-browser / Chrome on their machine).
   Don't use Playwright unless the user explicitly allows it.
7. User-facing text is plain English, short and specific.
