/**
 * Clipboard, share sheet and download helpers, written for Safari on iPad/Mac first.
 *
 * Safari only allows clipboard access inside a tap/click. For images we pass a Promise to ClipboardItem so the
 * PNG can be encoded after the tap without losing permission.
 */

export class ClipboardError extends Error {}

export async function readClipboardImage(): Promise<Blob> {
  if (!navigator.clipboard?.read) throw new ClipboardError('This browser can’t read images from the clipboard. Use “Choose photo”, drag a file in, or press ⌘V.');
  let items: ClipboardItems;
  try { items = await navigator.clipboard.read(); }
  catch (error) {
    const name = (error as DOMException)?.name;
    if (name === 'NotAllowedError') throw new ClipboardError('Paste was blocked. Tap Paste again and choose “Paste” in the little bubble that appears.');
    throw new ClipboardError('Couldn’t read the clipboard.');
  }
  for (const item of items) {
    const type = item.types.find(t => t.startsWith('image/'));
    if (type) return item.getType(type);
  }
  throw new ClipboardError('There’s no image on the clipboard. Copy a photo first (long-press → Copy on iPad, ⌘C on Mac).');
}

export function imageFromDataTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  for (const file of Array.from(dt.files)) if (file.type.startsWith('image/')) return file;
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) { const f = item.getAsFile(); if (f) return f; }
  }
  return null;
}

export async function copyImage(png: Promise<Blob>): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new ClipboardError('This browser can’t copy images. Use Share or Save instead.');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

export async function copyText(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new ClipboardError('This browser blocked copying text.');
  await navigator.clipboard.writeText(text);
}

export function canShareFiles(files: File[]): boolean {
  try { return Boolean(navigator.canShare?.({ files })); } catch { return false; }
}

/** Opens the share sheet. Resolves false if the person closed it. */
export async function shareFiles(files: File[], text?: string): Promise<boolean> {
  try { await navigator.share(text ? { files, text } : { files }); return true; }
  catch (error) {
    if ((error as DOMException)?.name === 'AbortError') return false;
    throw error;
  }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
