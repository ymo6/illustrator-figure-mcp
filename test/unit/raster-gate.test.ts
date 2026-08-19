/**
 * ラスターゲートの検証ロジック。
 *
 * The gate is the only thing standing between "reconstruct the figure" and
 * "screenshot the figure", so its rejection cases matter more than its accept case.
 */
import { describe, expect, it } from 'vitest';
import { validateRasterDeclarations } from '../../src/tools/modify/raster-gate.js';

const VALID = {
  raster_reason: 'confocal micrograph of DAPI-stained nuclei — continuous-tone pixel data',
  source_is_tightly_cropped: true,
  atomic_raster_unit: true,
  contains_reconstructable_content: false,
  decomposition_note: 'Panel border, scale bar, and channel label rebuilt as editable objects.',
};

describe('validateRasterDeclarations', () => {
  it('accepts a fully declared, irreducible placement', () => {
    expect(validateRasterDeclarations(VALID)).toBeNull();
  });

  it('rejects an empty payload and explains every violation at once', () => {
    const refusal = validateRasterDeclarations({});
    expect(refusal).not.toBeNull();
    // All five are reported together so the agent can fix them in one round trip
    // rather than discovering them one rejection at a time.
    expect(refusal!.violations).toHaveLength(5);
    expect(refusal!.gate).toBe('raster');
  });

  it.each([
    ['image', 'vacuous one-word reason'],
    ['a picture', 'vacuous article form'],
    ['screenshot', 'vacuous medium name'],
    ['n/a', 'refusal to answer'],
    ['PNG', 'file format, not content'],
    ['short', 'too short to be specific'],
  ])('rejects the vacuous reason %j (%s)', (reason) => {
    const refusal = validateRasterDeclarations({ ...VALID, raster_reason: reason });
    expect(refusal).not.toBeNull();
    expect(refusal!.violations.join(' ')).toMatch(/raster_reason/);
  });

  it('rejects a non-atomic composite even when everything else is declared', () => {
    const refusal = validateRasterDeclarations({ ...VALID, atomic_raster_unit: false });
    expect(refusal!.violations.join(' ')).toMatch(/atomic_raster_unit/);
  });

  it('rejects an untrimmed source', () => {
    const refusal = validateRasterDeclarations({ ...VALID, source_is_tightly_cropped: false });
    expect(refusal!.violations.join(' ')).toMatch(/tightly_cropped/);
  });

  it('rejects content that admits it is reconstructable', () => {
    const refusal = validateRasterDeclarations({ ...VALID, contains_reconstructable_content: true });
    expect(refusal!.violations.join(' ')).toMatch(/reconstructable/);
  });

  it('treats a missing boolean as a failure, not as false', () => {
    // undefined must not read as "false" for contains_reconstructable_content —
    // silence is not a declaration.
    const { contains_reconstructable_content, ...rest } = VALID;
    void contains_reconstructable_content;
    const refusal = validateRasterDeclarations(rest);
    expect(refusal).not.toBeNull();
    expect(refusal!.violations.join(' ')).toMatch(/reconstructable/);
  });

  it('rejects a token decomposition note', () => {
    expect(validateRasterDeclarations({ ...VALID, decomposition_note: 'n/a' })).not.toBeNull();
    expect(validateRasterDeclarations({ ...VALID, decomposition_note: '       ' })).not.toBeNull();
  });

  it('points the agent at reconstruction rather than at a workaround', () => {
    const refusal = validateRasterDeclarations({});
    expect(refusal!.message).toMatch(/create_rectangle|create_path|create_text_frame/);
  });
});
