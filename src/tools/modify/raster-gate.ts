import { z } from 'zod';
import { coerceBoolean } from './shared.js';

/**
 * ラスター画像ゲート / the raster gate.
 *
 * Recreating a reference figure means rebuilding its structure as editable
 * objects. Dropping the reference in as a picture is the one move that always
 * "looks right" and always destroys the point, so every raster placement has to
 * pay a toll: five explicit declarations that a reviewer can check.
 *
 * This is enforced at the creation path (place_image, and every raster op inside
 * draw_sequence) rather than in the auditor. An auditor-only check would let the
 * agent place a bare image and simply never audit; enforcing here means the
 * un-declared placement cannot be made in the first place.
 */

export const RASTER_DECLARATION_SCHEMA = {
  raster_reason: z
    .string()
    .describe(
      'Why this content is irreducible to editable objects. Must be specific to this image ' +
        '(e.g. "confocal micrograph of DAPI-stained nuclei — continuous-tone pixel data"). ' +
        'Generic answers such as "it is an image" are rejected.',
    ),
  source_is_tightly_cropped: coerceBoolean.describe(
    'True only if every reconstructable border, label, arrow, legend, axis, title, and ' +
      'neighbouring panel has been cropped away, leaving only the atomic visual field.',
  ),
  atomic_raster_unit: coerceBoolean.describe(
    'True only if this is ONE indivisible datum — a single microscopy field, mask, ' +
      'heatmap, gel lane, or photograph. A grid, montage, or multi-panel image is not atomic.',
  ),
  contains_reconstructable_content: coerceBoolean.describe(
    'Must be false. True means the image still contains text, borders, arrows, legends, ' +
      'axes, tables, or regular plots that must be rebuilt as editable objects instead.',
  ),
  decomposition_note: z
    .string()
    .describe(
      'What was separated out and rebuilt as editable objects, or why no finer semantic ' +
        'split is possible. Minimum 8 characters — a reviewer must be able to verify the ' +
        'decomposition decision from this note alone.',
    ),
};

export interface RasterDeclarations {
  raster_reason?: unknown;
  source_is_tightly_cropped?: unknown;
  atomic_raster_unit?: unknown;
  contains_reconstructable_content?: unknown;
  decomposition_note?: unknown;
}

/** Reasons that are technically non-empty but carry no information. */
const VACUOUS_REASON = /^(?:it'?s?\s+)?(?:an?\s+)?(?:image|picture|photo|raster|png|jpe?g|tiff?|figure|reference|screenshot|n\/?a|none|unknown|-+|\.+)$/i;

export interface GateFailure {
  error: true;
  gate: 'raster';
  message: string;
  violations: string[];
  required: Record<string, string>;
}

/**
 * Validate the five declarations. Returns null when the placement is allowed.
 */
export function validateRasterDeclarations(params: RasterDeclarations): GateFailure | null {
  const violations: string[] = [];

  const reason = typeof params.raster_reason === 'string' ? params.raster_reason.trim() : '';
  if (!reason) {
    violations.push('raster_reason is missing or empty.');
  } else if (reason.length < 12 || VACUOUS_REASON.test(reason)) {
    violations.push(
      `raster_reason "${reason}" is vacuous — state what the pixel content actually is and why it cannot be redrawn.`,
    );
  }

  if (params.source_is_tightly_cropped !== true) {
    violations.push(
      'source_is_tightly_cropped is not true — crop away every border, label, arrow, legend, axis, ' +
        'title, and neighbouring panel before placing this image.',
    );
  }

  if (params.atomic_raster_unit !== true) {
    violations.push(
      'atomic_raster_unit is not true — split the source into one image per irreducible datum ' +
        'and place each separately.',
    );
  }

  if (params.contains_reconstructable_content !== false) {
    violations.push(
      'contains_reconstructable_content is not false — rebuild the remaining text, borders, arrows, ' +
        'legends, axes, tables, and plots as editable Illustrator objects first.',
    );
  }

  const note = typeof params.decomposition_note === 'string' ? params.decomposition_note.trim() : '';
  if (note.length < 8) {
    violations.push(
      'decomposition_note is shorter than 8 characters — state what was split out and rebuilt, ' +
        'or why no finer semantic split exists.',
    );
  }

  if (violations.length === 0) return null;

  return {
    error: true,
    gate: 'raster',
    message:
      'Raster placement refused: this server rebuilds reference figures as editable objects, so a ' +
      'raster may only be retained when it is provably irreducible. Satisfy every declaration below ' +
      'and call the tool again — or, better, reconstruct this content with create_rectangle / ' +
      'create_path / create_text_frame instead.',
    violations,
    required: {
      raster_reason: 'specific description of the irreducible pixel content',
      source_is_tightly_cropped: 'true',
      atomic_raster_unit: 'true',
      contains_reconstructable_content: 'false',
      decomposition_note: 'what was split out and rebuilt (>= 8 chars)',
    },
  };
}

/**
 * JSX that persists the declarations onto the item, so the auditor can re-check
 * them later against the object that actually exists in the document.
 *
 * Expects `params` and a variable named by `itemVar` to be in scope.
 * sifmTag() runs first: it calls ensureUUID(), which must precede any
 * setNoteMeta() so the UUID stays pinned to the first 36 chars of `note`.
 */
export function rasterMetaJsx(itemVar: string): string {
  return `
    sifmTag(${itemVar}, params.semantic_type || "raster");
    sifmSetMeta(${itemVar}, "sifmRasterReason", params.raster_reason || "");
    sifmSetMeta(${itemVar}, "sifmSourceTightlyCropped", params.source_is_tightly_cropped === true ? "true" : "false");
    sifmSetMeta(${itemVar}, "sifmAtomicRasterUnit", params.atomic_raster_unit === true ? "true" : "false");
    sifmSetMeta(${itemVar}, "sifmContainsReconstructable", params.contains_reconstructable_content === true ? "true" : "false");
    sifmSetMeta(${itemVar}, "sifmDecompositionNote", params.decomposition_note || "");
  `;
}
