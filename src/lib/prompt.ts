/**
 * The text brief you paste next to the images in your AI image editor (Grok Imagine, ChatGPT, Gemini…).
 * Short, numbered and explicit about what must NOT change: that is what keeps the generator from drifting.
 *
 * Two-photo mode: area N on the "take from" photo pairs with area N on the photo being edited.
 */
import type { NumberedRegion } from './regions';

export type AttachMode = 'clean+marked' | 'marked-only';

export interface BriefInput {
  /** The photo being edited. */
  width: number;
  height: number;
  regions: NumberedRegion[];
  /** Two-photo mode: the same areas measured on the take-from photo. */
  from?: { width: number; height: number; regions: NumberedRegion[] } | null;
  overall: string;
  attach: AttachMode;
}

/** Quick-insert phrases for the overall note. */
export const QUICK_NOTES: Array<{ label: string; text: string }> = [
  { label: 'Photoreal', text: 'Photorealistic and invisible: match the lighting, colour, grain and perspective of the photo.' },
  { label: 'Match the art style', text: 'Redraw what you take in the edited image’s own art style (line weight, shading, colours, proportions) while keeping the person recognisable.' },
  { label: 'Keep faces', text: 'Keep every face and identity exactly as it is.' },
  { label: 'Keep pose', text: 'Keep the same expression, pose and head angle.' },
];

type Box = NonNullable<NumberedRegion['bbox']>;

function where(b: Box, w: number, h: number): string {
  const cx = (b.x + b.width / 2) / w, cy = (b.y + b.height / 2) / h;
  const v = cy < 0.34 ? 'top' : cy > 0.66 ? 'bottom' : 'middle';
  const hz = cx < 0.34 ? 'left' : cx > 0.66 ? 'right' : 'centre';
  if (v === 'middle' && hz === 'centre') return 'centre';
  return v === 'middle' ? `${hz} side` : `${v} ${hz}`;
}

function span(b: Box, w: number, h: number): string {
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
  const { width: W, height: H, from } = input;
  const edits = input.regions.filter(r => r.kind === 'edit' && r.bbox && r.note.trim());
  const keeps = input.regions.filter(r => r.kind === 'keep' && r.bbox);
  const fromBox = (id: string) => from?.regions.find(r => r.regionId === id)?.bbox ?? null;
  const two = Boolean(from);
  const target = two ? 'Image 2' : 'the photo';
  const lines: string[] = [];

  if (two) {
    if (input.attach === 'clean+marked') {
      lines.push('Edit Image 2 using parts of Image 1. Attached images:');
      lines.push('- Image 1: the photo to take features from.');
      lines.push('- Image 2: the photo to edit.');
      lines.push('- Image 3: a map with both photos side by side (left = Image 1, right = Image 2). Matching numbers show what goes where. It is only a map.');
    } else {
      lines.push('Edit Image 2 using parts of Image 1. Numbered, coloured outlines on both only mark areas; matching numbers show what goes where.');
      lines.push('- Image 1: the photo to take features from.');
      lines.push('- Image 2: the photo to edit.');
    }
  } else if (input.attach === 'clean+marked') {
    lines.push('Edit my photo. Attached images:');
    lines.push('- Image 1: the photo to edit.');
    lines.push('- Image 2: the same photo with numbered, coloured outlines. It is only a map of WHERE each change goes.');
  } else {
    lines.push('Edit this photo. The numbered, coloured outlines on it only mark WHERE each change goes.');
  }
  lines.push('');

  if (edits.length) {
    lines.push('Changes:');
    for (const r of edits) {
      const b = r.bbox!, fb = fromBox(r.regionId);
      if (fb && from) {
        lines.push(`${r.tag}. (${r.colorName}) Take area ${r.tag} of Image 1 (${where(fb, from.width, from.height)}) → put it into area ${r.tag} of Image 2 (${where(b, W, H)}, ${span(b, W, H)}): ${r.note.trim()}`);
      } else {
        lines.push(`${r.tag}. (${r.colorName} outline, ${two ? 'Image 2, ' : ''}${where(b, W, H)}, ${span(b, W, H)}): ${r.note.trim()}`);
      }
    }
    lines.push('');
  }
  if (keeps.length) {
    lines.push(two ? 'Do not touch in Image 2:' : 'Do not touch:');
    for (const r of keeps) lines.push(`${r.tag}. (${r.colorName}, ${where(r.bbox!, W, H)})${r.note.trim() ? `: ${r.note.trim()}` : ''}`);
    lines.push('');
  }
  if (input.overall.trim()) {
    lines.push(`Overall: ${input.overall.trim()}`);
    lines.push('');
  }

  lines.push('Rules:');
  lines.push(`- Change only ${edits.length === 1 ? `area ${edits[0].tag}` : 'the numbered areas'}${two ? ' of Image 2' : ''}. Everything else ${two ? 'in Image 2 ' : ''}stays exactly the same: people, faces, pose, background, colours and lighting.`);
  if (two && edits.some(r => fromBox(r.regionId))) {
    lines.push('- From Image 1 take only what is inside its numbered areas. Do not copy its background, clothes, lighting or framing.');
  }
  lines.push(input.attach === 'clean+marked'
    ? `- Never draw the outlines, numbers or tints from the map in the result.`
    : `- Remove every outline, number and tint from the result. The result is the clean ${two ? 'Image 2' : 'photo'} with only the changes.`);
  lines.push(`- Same framing and aspect ratio as ${target} (${aspectLabel(W, H)}). Do not crop, zoom, rotate or add borders.`);
  lines.push(two ? '- Return one image: the edited Image 2.' : '- Return one edited image.');
  return lines.join('\n');
}

/** Edit areas that have no note yet: the brief skips them, so the UI warns. */
export function missingNotes(regions: NumberedRegion[]): string[] {
  return regions.filter(r => r.kind === 'edit' && r.bbox && !r.note.trim()).map(r => r.tag);
}

/** Areas marked on the take-from photo but not yet on the photo being edited. */
export function unplaced(regions: NumberedRegion[], fromRegions: NumberedRegion[]): string[] {
  return fromRegions.filter(f => f.bbox && !regions.find(r => r.regionId === f.regionId)?.bbox).map(f => f.tag);
}
