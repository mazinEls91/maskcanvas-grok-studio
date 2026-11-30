# PhotoBrief

Tell an image AI **exactly where** to edit a photo, then keep **only** those edits.

1. **Mark.** Paste a photo and draw over the areas you want changed (Apple Pencil, finger or mouse). Each area gets a
   number and a colour: 1 red, 2 blue, 3 green… Write what should happen in each one. Mark anything that must not
   change as **Keep**.
   **Two photos** (e.g. take your daughter's face and put it on a cartoon): add a second photo. Draw area 1 over
   her face on **Take from**, then area 1 over the cartoon's face on **Edit this**. The numbers always match because
   it's one area with a shape on each photo. Only **Edit this** ever changes. **Swap** flips the roles if you added
   them the other way round.
2. **Send.** Copy the clean photo, the numbered map and a short brief, then paste them into Grok (or ChatGPT, Gemini,
   any image AI). On iPad, **Share** sends the images straight to the app.
3. **Result.** Copy the image the AI returns and paste it back. PhotoBrief lines it up automatically, even if it came
   back a different size or slightly shifted. It takes new pixels **only inside your numbered areas**, with a soft
   edge. Everything else stays exactly as in your original. Compare before/after, turn individual areas off, then
   copy or save the final image.

It's a single static web page: no server, no account, no upload. Photos stay in your browser (saved locally so a
reload or a trip to another app doesn't lose your work).

## Use it

- **Online:** the GitHub Pages link for this repo (see *Deploy* below). Open it in Safari on iPad or Mac.
- **iPad:** Share → **Add to Home Screen** for a full-screen app that also works offline.

### Copy and paste

| | iPad | Mac |
|---|---|---|
| Photo in | **Paste photo** button (tap *Paste* in the bubble), **Choose photo**, or drag from Photos | ⌘V, drag a file, or **Choose photo** |
| To the AI | **Copy photo / Copy map / Copy brief**, or **Share images to an app…** | Same buttons, then ⌘V in the AI app |
| Result back | Long-press the AI's image → Copy, then **Paste result** | Right-click → Copy Image, then ⌘V |
| Final out | **Copy final image**, or **Save / Share** → Save Image | **Copy final image** or **Download** |

### Drawing

- **Brush / Lasso / Box** add to the selected area; **Erase** cuts from it. Tap **New area** before marking the next one.
- Apple Pencil uses pressure. The first Pencil touch turns on **Pencil only**: Pencil draws, one finger pans, two fingers zoom.
- Mac: trackpad pinch or ⌘-scroll to zoom, scroll to pan, Space-drag to pan. Keys: B/L/R tools, E erase, N new area,
  [ ] brush size, 0 fit, T switch photo, ⌘Z / ⇧⌘Z.
- Tap a number badge on the photo to select that area. Dictate notes with the keyboard's microphone.

### Tips for better AI results

- Keep each note to one concrete change ("short grey beard", "remove the bin"). Several small numbered areas beat
  one big vague one.
- **Photo + map** (the default) works best: the AI edits the clean photo and uses the map only to see where.
  With two photos you send three images: *take from*, *edit this*, and one map showing both side by side with
  matching numbers. Badges sit on the corner of each outline so they never cover a face.
- Two photos: say *how* to take it in the note ("her eyes, nose and smile, drawn in the cartoon's style"), and tap
  **+ Match the art style** for the overall rule.
- If the AI changes the framing a lot, open **Alignment** on the Result step: Auto-align again, or nudge by hand
  while viewing **Raw result**.
- Not happy with one area? Turn it off under **Use the result in**, then send just that area again.
  **Edit more from this result** makes the current final image the new starting point.

## Develop

```bash
npm ci
npm run dev        # http://localhost:5173 (also on your Wi-Fi for testing on iPad)
npm test           # unit tests: numbering, brief, blend mask, auto-align, Pencil
npm run build      # type-check + static build into dist/
```

| Where | What |
|---|---|
| `src/App.tsx` | The three steps, paste/drop handling, undo, autosave |
| `src/components/Editor.tsx` | Drawing canvas: Pencil pressure, palm rejection, pan/zoom |
| `src/components/Compare.tsx` | Before/after wipe with pinch zoom |
| `src/lib/regions.ts` | Areas, numbering, colours, rasterising |
| `src/lib/prompt.ts` | The brief |
| `src/lib/mask.ts` | Inward-feathered blend mask (nothing outside an area can change) |
| `src/lib/align.ts` | Coarse-to-fine scale + shift search on the unchanged parts of the photo |
| `src/lib/render.ts` | Marked map, final composite |
| `src/lib/clipboard.ts` | Clipboard, share sheet, download (Safari-first) |

## Deploy (GitHub Pages)

Pushing to `main` runs `.github/workflows/pages.yml`: tests, build, publish. One-time setup: repo **Settings → Pages →
Source: GitHub Actions**. GitHub Pages on a **private** repo needs a paid GitHub plan. On a free plan, make the repo
public (it contains no photos) or deploy `dist/` to any static host.

## Credits

Started as a fork of [MaskCanvas](https://github.com/983033995/MaskCanvas) (MIT). The numbering, Pencil and
compare code are adapted from it. Everything else was rebuilt as a static page.
