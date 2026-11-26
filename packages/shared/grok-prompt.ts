/** Use-case presets and the ready-to-paste Grok prompt. Shared by the browser (preview) and server (package). */

export interface GrokPreset { id: string; title: string; short: string; text: string }

export const GROK_PRESETS: GrokPreset[] = [
  {
    id: 'face-swap', title: 'Face swap: real person → cartoon', short: 'Face swap',
    text: 'Swap the face of the real person in the reference photo onto the cartoon character in the source image. Redraw it in the cartoon\u2019s own art style (line weight, shading, colour palette, proportions) while keeping the person instantly recognisable: face shape, eyes, eyebrows, nose, mouth, skin tone, hairline and distinctive marks. Match the head angle, expression and lighting of the cartoon. Leave everything outside the numbered regions untouched.',
  },
  {
    id: 'feature-transfer', title: 'Transfer facial features onto cartoon', short: 'Feature transfer',
    text: 'Transfer the specific real facial features I marked from the reference photo onto the cartoon character in the source image (for example eye shape, beard, glasses, hairstyle or smile). Keep the cartoon as the base: same pose, outfit, background and art style. Stylise each transferred feature so it blends naturally. Each numbered region says which feature goes where.',
  },
  {
    id: 'retouch', title: 'Targeted retouch', short: 'Retouch',
    text: 'Make photorealistic, subtle edits only inside the numbered regions, following each region\u2019s instruction. Keep lighting, colour, grain and perspective consistent with the rest of the photo so the edits are invisible. Do not change anything outside the regions.',
  },
  {
    id: 'cartoonify', title: 'Real photo → cartoon character', short: 'Cartoonify',
    text: 'Turn the person in the source photo into a cartoon character while keeping them recognisable. If a style reference is attached, match its art style exactly. Follow the numbered region notes for details to keep or exaggerate.',
  },
];

export function presetById(id: string | null | undefined): GrokPreset | null {
  return GROK_PRESETS.find(p => p.id === id) ?? null;
}

export interface PromptRegion {
  tag: string; kind: 'edit' | 'keep'; name: string; intent: string;
  bbox: { x: number; y: number; width: number; height: number } | null; areaPx: number; color?: string;
}
export interface PromptInput {
  width: number; height: number;
  globalInstructions: string; useCase: string | null;
  references: Array<{ file: string; role: 'face' | 'style' | 'other'; name: string }>;
  regions: PromptRegion[];
  files: { source: string; annotated: string; masksDir?: string };
}

function where(b: PromptRegion['bbox'], w: number, h: number): string {
  if (!b || !w || !h) return '';
  const cx = (b.x + b.width / 2) / w, cy = (b.y + b.height / 2) / h;
  const v = cy < 0.34 ? 'top' : cy > 0.66 ? 'bottom' : 'middle';
  const hz = cx < 0.34 ? 'left' : cx > 0.66 ? 'right' : 'centre';
  if (v === 'middle' && hz === 'centre') return 'centre of the image';
  return v === 'middle' ? `${hz} side of the image` : `${v}-${hz} of the image`;
}

const ROLE_TEXT = { face: 'the real person whose face/features to use', style: 'art-style reference', other: 'extra reference' } as const;

export function buildGrokPrompt(input: PromptInput): string {
  const { width: W, height: H } = input;
  const edits = input.regions.filter(r => r.kind === 'edit' && r.bbox);
  const keeps = input.regions.filter(r => r.kind === 'keep' && r.bbox);
  const lines: string[] = [];
  let n = 1;
  lines.push('I want you to edit a photo. Read the attached images in this order:');
  lines.push(`- Image ${n++} — ${input.files.annotated}: my photo with numbered regions drawn on top (${edits.map(r => r.tag).join(', ') || 'none'}${keeps.length ? `; keep areas ${keeps.map(r => r.tag).join(', ')}` : ''}). Use it only to see WHERE each edit goes.`);
  lines.push(`- Image ${n++} — ${input.files.source}: the clean original photo (${W}×${H} px). Apply the edits to this image.`);
  for (const ref of input.references) lines.push(`- Image ${n++} — ${ref.file}: reference photo "${ref.name}" (${ROLE_TEXT[ref.role]}).`);
  lines.push('');
  const preset = presetById(input.useCase);
  if (preset) lines.push(`Use case: ${preset.title}`, '');
  lines.push('Overall instructions:');
  lines.push(input.globalInstructions.trim() || '(none — follow the numbered region instructions)');
  lines.push('');
  if (edits.length) {
    lines.push('Numbered edits (pixel coordinates refer to the source photo, origin top-left):');
    for (const r of edits) {
      const b = r.bbox!;
      const pct = W && H && r.areaPx ? `, ≈${Math.max(0.1, (100 * r.areaPx) / (W * H)).toFixed(1)}% of the image` : '';
      lines.push(`${r.tag}${r.name.trim() ? ` "${r.name.trim()}"` : ''} — ${where(b, W, H)}; box x=${Math.round(b.x)}, y=${Math.round(b.y)}, w=${Math.round(b.width)}, h=${Math.round(b.height)}${pct}.`);
      lines.push(`   → ${r.intent.trim() || '(no specific note — apply the overall instructions here)'}`);
    }
    lines.push('');
  }
  if (keeps.length) {
    lines.push('Keep exactly as they are (protected):');
    for (const r of keeps) lines.push(`${r.tag}${r.name.trim() ? ` "${r.name.trim()}"` : ''} — box x=${Math.round(r.bbox!.x)}, y=${Math.round(r.bbox!.y)}, w=${Math.round(r.bbox!.width)}, h=${Math.round(r.bbox!.height)}${r.intent.trim() ? `; ${r.intent.trim()}` : ''}.`);
    lines.push('');
  }
  lines.push('Rules:');
  if (edits.length) lines.push('- Only change the numbered edit regions; keep everything else identical.');
  lines.push('- The coloured overlays, number badges, dashed boxes and labels are annotations only. Never draw them in the result.');
  lines.push(`- Keep the original framing, aspect ratio and resolution (${W}×${H}).`);
  if (input.files.masksDir) lines.push(`- Exact masks are in ${input.files.masksDir} (white = region), named by region number.`);
  lines.push('- Return the edited image, then one short line per region number confirming what you changed.');
  return lines.join('\n');
}
