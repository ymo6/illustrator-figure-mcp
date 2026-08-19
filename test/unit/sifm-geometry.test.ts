/**
 * フォーク固有 JSX の構文チェックと純粋関数のユニットテスト。
 *
 * The ported geometry in sifm.jsx / connector.jsx / audit.jsx is pure ES3 with no
 * Illustrator dependency at the top level, so it can be loaded into a VM context
 * and exercised directly. That means the Liang–Barsky and segment-crossing maths —
 * the part an auditor is only as good as — is covered on any platform, not just on
 * a Mac with Illustrator installed.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const JSX_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/jsx');
const FILES = ['helpers/common.jsx', 'helpers/sifm.jsx', 'connector.jsx', 'audit.jsx', 'sequence.jsx'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ctx: any;

beforeAll(() => {
  ctx = vm.createContext({
    // ExtendScript host globals referenced inside function bodies.
    TextType: { POINTTEXT: 'point', AREATEXT: 'area', PATHTEXT: 'path' },
    app: undefined,
    $: { writeln: () => {} },
  });
  for (const file of FILES) {
    const code = readFileSync(join(JSX_DIR, file), 'utf8');
    // Throws on a syntax error, which is the point: these files are never
    // type-checked by tsc and never parsed by the embedded-JSX test.
    vm.runInContext(code, ctx, { filename: file });
  }
});

describe('fork JSX loads', () => {
  for (const file of FILES) {
    it(`parses and evaluates: ${file}`, () => {
      expect(() => vm.runInContext(readFileSync(join(JSX_DIR, file), 'utf8'), ctx)).not.toThrow();
    });
  }

  it('exposes the audit entry point, connector emulation, and batch runner', () => {
    expect(typeof ctx.sifmAuditFigure).toBe('function');
    expect(typeof ctx.sifmReflowConnector).toBe('function');
    expect(typeof ctx.sifmSolveConnector).toBe('function');
    expect(typeof ctx.sifmRunSequence).toBe('function');
  });
});

describe('string helpers', () => {
  it('trims ASCII and ideographic space', () => {
    expect(ctx.sifmTrim('  a b  ')).toBe('a b');
    expect(ctx.sifmTrim('　x　')).toBe('x');
    expect(ctx.sifmTrim(null)).toBe('');
  });

  it('reads declaration booleans case-insensitively', () => {
    expect(ctx.sifmIsTrue('TRUE')).toBe(true);
    expect(ctx.sifmIsTrue('false')).toBe(false);
    expect(ctx.sifmIsTrue('')).toBe(false);
    expect(ctx.sifmIsFalse('False')).toBe(true);
    // Absent is neither true nor false — both raster checks must fire.
    expect(ctx.sifmIsTrue('')).toBe(false);
    expect(ctx.sifmIsFalse('')).toBe(false);
  });
});

describe('metadata encoding', () => {
  it('survives values containing the :: delimiter', () => {
    // note is "UUID::key=value::key=value", so an unsanitised "::" in free text
    // would truncate the value — and silently pass a raster declaration.
    const item = { note: '0123abcd-4567-4890-8bcd-ef0123456789' };
    ctx.sifmSetMeta(item, 'sifmDecompositionNote', 'split panels::rebuilt labels');
    const read = ctx.getNoteMeta(item.note, 'sifmDecompositionNote');
    expect(read).toBe('split panels:rebuilt labels');
  });

  it('flattens newlines so later keys stay readable', () => {
    const item = { note: '0123abcd-4567-4890-8bcd-ef0123456789' };
    ctx.sifmSetMeta(item, 'a', 'one\ntwo');
    ctx.sifmSetMeta(item, 'b', 'second');
    expect(ctx.getNoteMeta(item.note, 'a')).toBe('one two');
    expect(ctx.getNoteMeta(item.note, 'b')).toBe('second');
  });

  it('keeps the UUID pinned to the first 36 characters', () => {
    const uuid = '0123abcd-4567-4890-8bcd-ef0123456789';
    const item = { note: uuid };
    ctx.sifmSetMeta(item, 'sifmType', 'box');
    expect(ctx.extractUUIDFromNote(item.note)).toBe(uuid);
  });
});

describe('sifmSegmentIntersectsRect (Liang–Barsky)', () => {
  const rect = { x: 100, y: 100, width: 100, height: 100 };

  it('detects a segment passing clean through', () => {
    expect(ctx.sifmSegmentIntersectsRect({ x: 0, y: 150 }, { x: 300, y: 150 }, rect, 0)).toBe(true);
  });

  it('ignores a segment that misses entirely', () => {
    expect(ctx.sifmSegmentIntersectsRect({ x: 0, y: 50 }, { x: 300, y: 50 }, rect, 0)).toBe(false);
  });

  it('treats an edge-tangent segment as touching at inset 0, but not at the default clearance', () => {
    // A run exactly along the boundary counts as contact when no inset is applied
    // (matching the draw.io reference implementation), but the 2pt default
    // endpoint_clearance the auditor uses shrinks the rect and lets it pass. This is
    // why the clearance exists: connectors legitimately run flush against objects.
    const alongTopEdge = [{ x: 0, y: 100 }, { x: 300, y: 100 }] as const;
    expect(ctx.sifmSegmentIntersectsRect(alongTopEdge[0], alongTopEdge[1], rect, 0)).toBe(true);
    expect(ctx.sifmSegmentIntersectsRect(alongTopEdge[0], alongTopEdge[1], rect, 2)).toBe(false);
  });

  it('detects a segment with an endpoint inside', () => {
    expect(ctx.sifmSegmentIntersectsRect({ x: 150, y: 150 }, { x: 400, y: 150 }, rect, 0)).toBe(true);
  });

  it('honours the inset', () => {
    // 5pt inside the left edge: ignored at inset 10, caught at inset 0.
    const a = { x: 104, y: 150 };
    const b = { x: 104, y: 400 };
    expect(ctx.sifmSegmentIntersectsRect(a, b, rect, 10)).toBe(false);
    expect(ctx.sifmSegmentIntersectsRect(a, b, rect, 0)).toBe(true);
  });

  it('drops the inset rather than collapsing a thin rect', () => {
    const thin = { x: 100, y: 100, width: 4, height: 100 };
    expect(ctx.sifmSegmentIntersectsRect({ x: 0, y: 150 }, { x: 300, y: 150 }, thin, 10)).toBe(true);
  });
});

describe('sifmStrictSegmentCrossing', () => {
  it('finds a true crossing at the expected point', () => {
    const c = ctx.sifmStrictSegmentCrossing(
      { x: 0, y: 50 }, { x: 100, y: 50 },
      { x: 50, y: 0 }, { x: 50, y: 100 }, 2);
    expect(c).not.toBeNull();
    expect(c.x).toBeCloseTo(50);
    expect(c.y).toBeCloseTo(50);
  });

  it('returns null for parallel segments', () => {
    expect(ctx.sifmStrictSegmentCrossing(
      { x: 0, y: 0 }, { x: 100, y: 0 },
      { x: 0, y: 10 }, { x: 100, y: 10 }, 2)).toBeNull();
  });

  it('ignores meetings near an endpoint', () => {
    // Two connectors joining at a shared point meet; they do not "cross".
    expect(ctx.sifmStrictSegmentCrossing(
      { x: 0, y: 0 }, { x: 100, y: 0 },
      { x: 99, y: -10 }, { x: 99, y: 10 }, 5)).toBeNull();
  });

  it('still reports a crossing beyond the clearance', () => {
    expect(ctx.sifmStrictSegmentCrossing(
      { x: 0, y: 0 }, { x: 100, y: 0 },
      { x: 50, y: -10 }, { x: 50, y: 10 }, 5)).not.toBeNull();
  });
});

describe('connector site solving', () => {
  const left = { x: 0, y: 0, width: 50, height: 50 };
  const right = { x: 200, y: 0, width: 50, height: 50 };
  const below = { x: 0, y: 200, width: 50, height: 50 };

  it('picks facing edges on the dominant axis', () => {
    expect(ctx.sifmAutoSites(left, right)).toEqual(['right', 'left']);
    expect(ctx.sifmAutoSites(right, left)).toEqual(['left', 'right']);
    expect(ctx.sifmAutoSites(left, below)).toEqual(['bottom', 'top']);
    expect(ctx.sifmAutoSites(below, left)).toEqual(['top', 'bottom']);
  });

  it('computes site points on the boundary', () => {
    expect(ctx.sifmSitePoint(left, 'right')).toEqual({ x: 50, y: 25 });
    expect(ctx.sifmSitePoint(left, 'top')).toEqual({ x: 25, y: 0 });
    expect(ctx.sifmSitePoint(left, 'center')).toEqual({ x: 25, y: 25 });
    // Unknown site falls back to the centre rather than throwing mid-draw.
    expect(ctx.sifmSitePoint(left, 'nonsense')).toEqual({ x: 25, y: 25 });
  });

  it('resolves auto sites into concrete endpoints', () => {
    const solved = ctx.sifmSolveConnector(left, right, 'auto', 'auto');
    expect(solved.sourceSite).toBe('right');
    expect(solved.targetSite).toBe('left');
    expect(solved.start).toEqual({ x: 50, y: 25 });
    expect(solved.end).toEqual({ x: 200, y: 25 });
  });

  it('respects explicit sites', () => {
    const solved = ctx.sifmSolveConnector(left, right, 'top', 'bottom');
    expect(solved.sourceSite).toBe('top');
    expect(solved.targetSite).toBe('bottom');
  });
});

describe('sifmConnectorRoute', () => {
  const solved = {
    start: { x: 50, y: 25 },
    end: { x: 200, y: 125 },
    sourceSite: 'right',
    targetSite: 'left',
  };

  it('draws a straight run as two points', () => {
    expect(ctx.sifmConnectorRoute(solved, 'straight', null)).toEqual([solved.start, solved.end]);
  });

  it('elbows horizontally when leaving a side edge', () => {
    const route = ctx.sifmConnectorRoute(solved, 'orthogonal', null);
    expect(route).toHaveLength(4);
    expect(route[1]).toEqual({ x: 125, y: 25 });
    expect(route[2]).toEqual({ x: 125, y: 125 });
  });

  it('elbows vertically when leaving a top or bottom edge', () => {
    const v = { ...solved, sourceSite: 'bottom', targetSite: 'top' };
    const route = ctx.sifmConnectorRoute(v, 'orthogonal', null);
    expect(route[1]).toEqual({ x: 50, y: 75 });
    expect(route[2]).toEqual({ x: 200, y: 75 });
  });

  it('lets explicit waypoints override routing', () => {
    const route = ctx.sifmConnectorRoute(solved, 'orthogonal', [{ x: 90, y: 300 }]);
    expect(route).toEqual([solved.start, { x: 90, y: 300 }, solved.end]);
  });
});

describe('sifmAreaTextOverset', () => {
  const frame = (kind: string, contents: string, renderedPerLine: number[]) => ({
    kind,
    contents,
    characters: { length: contents.length },
    lines: renderedPerLine.map((n) => ({ characters: { length: n } })),
  });

  it('ignores point text, which cannot be overset', () => {
    expect(ctx.sifmAreaTextOverset(frame('point', 'hello', [5]), 0)).toBeNull();
  });

  it('passes area text that lays out completely', () => {
    expect(ctx.sifmAreaTextOverset(frame('area', 'abcdef', [6]), 0)).toBeNull();
  });

  it('credits hard line breaks rather than reporting them as hidden', () => {
    // "abc\ndef": lines cover 3+3, the break itself is never in a line.
    expect(ctx.sifmAreaTextOverset(frame('area', 'abc\ndef', [3, 3]), 0)).toBeNull();
  });

  it('reports characters that never laid out', () => {
    const overset = ctx.sifmAreaTextOverset(frame('area', 'abcdefghij', [4]), 0);
    expect(overset).not.toBeNull();
    expect(overset.total).toBe(10);
    expect(overset.rendered).toBe(4);
    expect(overset.hidden).toBe(6);
  });

  it('honours a tolerance', () => {
    expect(ctx.sifmAreaTextOverset(frame('area', 'abcdef', [4]), 5)).toBeNull();
  });
});
