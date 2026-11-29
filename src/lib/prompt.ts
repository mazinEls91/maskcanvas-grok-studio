/**
 * The text brief you paste next to the images in your AI image editor (Grok Imagine, ChatGPT, Gemini…).
 * Short, numbered and explicit about what must NOT change: that is what keeps the generator from drifting.
 *
 * Adapted from the earlier Grok prompt builder; tool-neutral now.
 */
import type { NumberedRegion } from './regions';

export type AttachMode = 'clean+marked' | 'marked-only';

export interface BriefInput {
  width: number;
  height: number;
  regions: NumberedRegion[];
  overall: string;
  attach: AttachMode;
  reference: boolean;
}

/** Quick-insert phrases for the overall note. */
export const QUICK_NOTES = [
  'Photorealistic and invisible: match the lighting, colour, grain and perspective of the photo.',
  'Keep every face and identity exactly as it is.',
  'Use the face and features of the person in the reference photo.',
  'Redraw it in a clean cartoon style while keeping the person recognisable.',
];

function where(b: NonNullable<NumberedRegion['bbox']>, w: number, h: number): string {
  const cx = (b.x + b.width / 2) / w, cy = (b.y + b.height / 2) / h;
  const v = cy < 0.34 ? 'top' : cy > 0.66 ? 'bottom' : 'middle';
  const hz = cx < 0.34 ? 'left' : cx > 0.66 ? 'right' : 'centre';
  if (v === 'middle' && hz === 'centre') return 'centre';
  return v === 'middle' ? `${hz} side` : `${v} ${hz}`;
}

function span(b: NonNullable<NumberedRegion['bbox']>, w: number, h: number): string {
  const p = (v: number) => Math.max(0, Math.min(100, Math.round(v * 100)));
  return `x ${p(b.x / w)}–${p((b.x + b.width) / w)}%, y ${p(b.y / h)}–${p((b.y + b.height) / h)}%`;
}

function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a; }
export function aspectLabel(w: number, h: number): string {
  const g = gcd(Math.round(w), Math.round(h)) || 1;
  const a = Math.round(w) / g, b = Math.round(h) / g;
  return a <= 32 && b <= 32 ? `${a}:${b}` : `${(w / h).toFixed(2)}:1`;
}

export function buildBrief(input: BriefInput): string {
  const { width: W, height: H } = input;
  const edits = input.regions.filter(r => r.kind === 'edit' && r.bbox && r.note.trim());
  const keeps = input.regions.filter(r => r.kind === 'keep' && r.bbox);
  const lines: string[] = [];

  if (input.attach === 'clean+marked') {
    lines.push('Edit my photo. Attached images:');
    lines.push('- Image 1: the photo to edit.');
    lines.push('- Image 2: the same photo with numbered, coloured outlines. It is only a map of WHERE each change goes.');
    if (input.reference) lines.push('- Image 3: a reference photo.');
  } else {
    lines.push(`Edit this photo. The numbered, coloured outlines on it only mark WHERE each change goes.${input.reference ? ' The second image is a reference photo.' : ''}`);
  }
  lines.push('');

  if (edits.length) {
    lines.push('Changes:');
    for (const r of edits) {
      const b = r.bbox!;
      lines.push(`${r.tag}. (${r.colorName} outline, ${where(b, W, H)}, ${span(b, W, H)}): ${r.note.trim()}`);
    }
    lines.push('');
  }
  if (keeps.length) {
    lines.push('Do not touch:');
    for (const r of keeps) lines.push(`${r.tag}. (${r.colorName}, ${where(r.bbox!, W, H)})${r.note.trim() ? `: ${r.note.trim()}` : ''}`);
    lines.push('');
  }
  if (input.overall.trim()) {
    lines.push(`Overall: ${input.overall.trim()}`);
    lines.push('');
  }

  lines.push('Rules:');
  lines.push(`- Change only ${edits.length === 1 ? `area ${edits[0].tag}` : 'the numbered areas'}. Everything else stays exactly the same: people, faces, pose, background, colours and lighting.`);
  lines.push(input.attach === 'clean+marked'
    ? '- Never draw the outlines, numbers or tints from Image 2 in the result.'
    : '- Remove every outline, number and tint from the result. The result is the clean photo with only the changes.');
  lines.push(`- Same framing and aspect ratio (${aspectLabel(W, H)}). Do not crop, zoom, rotate or add borders.`);
  lines.push('- Return one edited image.');
  return lines.join('\n');
}

/** Edit areas that have no note yet: the brief skips them, so the UI warns. */
export function missingNotes(regions: NumberedRegion[]): string[] {
  return regions.filter(r => r.kind === 'edit' && r.bbox && !r.note.trim()).map(r => r.tag);
}
