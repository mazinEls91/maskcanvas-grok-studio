# Grok Studio (MaskCanvas fork)

iPad + Apple Pencil photo-editing workbench that prepares precise, numbered edit briefs for Grok.
Forked from [MaskCanvas](https://github.com/983033995/MaskCanvas) (original Chinese README: [docs/upstream-maskcanvas/maskcanvas-original-README.zh.md](docs/upstream-maskcanvas/maskcanvas-original-README.zh.md)).

**Flow:** open a photo → mark areas with Pencil / brush / magnetic lasso / polygon / rectangle / MobileSAM Suggest → each
area gets a number (`#1`, `#2`… for edit, `K1`… for keep/protect) → say or type what to do with each number (English or
Arabic) → add a reference face → **Send to Grok** → compare before/after with the wipe slider → accept or discard.

## Run

```bash
npm ci
npm run fetch:mobilesam   # optional: MobileSAM model + ONNX runtime for the "SAM (experimental)" suggest mode
npm run build
npm start                 # http://127.0.0.1:7317 (this machine only)
```

Dev mode with hot reload: `npm run dev` (app on :5173, API on :7317).

### iPad on the same Wi-Fi (Mac mini as the server)

```bash
npm run cert         # once: self-signed cert for localhost, the Mac's .local name and LAN IPs (certs/, git-ignored)
npm run start:lan    # binds 0.0.0.0; prints the LAN URLs
```

- `http://<mac-ip>:7317` works for drawing, but **voice dictation needs HTTPS** on iPad Safari: use
  `https://<mac-name>.local:7318` (or `https://<mac-ip>:7318`) and accept the certificate once.
- LAN mode only accepts private (RFC1918) addresses and `.local` names; every change still needs the per-session token.
- Add to Home Screen for a full-screen, no-zoom app.

### Apple Pencil

- Pencil strokes use pressure and tilt (`perfect-freehand`); the HUD shows live pressure/tilt.
- **Pencil only** (top bar) turns on palm rejection: the Pencil draws, fingers pan (one) and pinch-zoom (two).
  It switches on automatically the first time a Pencil touches the canvas.

## What's in the box

| Area | Where |
|---|---|
| English UI (all Chinese UI text translated) | `app/`, `scripts/i18n/` |
| Pencil pressure, tilt, palm rejection, pan/pinch | `app/pencil.ts`, `app/CanvasEditor.tsx` |
| Numbered badges on canvas + annotated PNG export | `packages/shared/region-numbers.ts`, `app/region-badges.ts`, `server/annotated.ts` |
| Annotation JSON: original-pixel shapes + `numberedRegions` (number, tag, intent, bbox) + instructions | `server/annotations.ts` |
| Reference photos per project (face / style / other) | `server/grok-store.ts`, `app/GrokPanel.tsx` |
| Voice dictation, English + Arabic (Web Speech API) | `app/speech.ts`, `app/MicButton.tsx` |
| Grok package + client interface + stub | `server/grok.ts`, `packages/shared/grok-prompt.ts`, `app/GrokSend.tsx` |

### Grok API (stubbed)

| Method | Path | |
|---|---|---|
| GET | `/api/grok/status` | `{ live:false, client:"stub" }` until a real client is configured |
| GET/PUT | `/api/projects/:id/grok-context` | global instructions, use case, dictation language, references |
| POST/GET/DELETE | `/api/projects/:id/references[/:refId]` | reference photos (normalised PNG) |
| GET | `/api/projects/:id/annotated.png` | numbered composite |
| POST | `/api/projects/:id/grok/submit` | `{ revision }` → builds the package, calls the client, imports a candidate |
| GET | `/api/projects/:id/grok/submissions[/:sid/<file>]` | history, package files and `.zip` |

Each send is stored in `projects/<projectId>/grok/submissions/<id>/` (or under `MASKCANVAS_DATA_DIR`): `source.png`, `annotated.png`,
`references/reference-N-<role>.png`, `masks/region-N.png` (+ `-keep`), `annotations.json`, `instructions.json`,
`prompt.txt`, `grok-response.txt`, `grok-candidate.png`, `submission.json` and a zip of all of it.
The returned image is composited by the store with edit/keep mask protection, so pixels outside the instructed edit
regions — and inside keep regions — never change. Edit regions without an instruction are skipped (reported back).

### Connecting the real Grok API (next)

`createGrokClient()` in `server/grok.ts` is the single switch point. A real client implements
`GrokClient.edit(pkg) → { image, text, model, live: true }` using the package already built (source, annotated,
references, masks, prompt). Keys will be read from the environment only (never stored in projects or sent to the browser).

## Checks

```bash
npm run typecheck
npm test
```

Further docs: [index](docs/README.md), upstream [running](docs/upstream-maskcanvas/running.md), [architecture](docs/upstream-maskcanvas/architecture.md), [selection tools](docs/upstream-maskcanvas/selection-tools.md); [design mockups](docs/design/); [QA notes](docs/qa/design-qa.md).
