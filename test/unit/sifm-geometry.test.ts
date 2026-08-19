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

describe('curved connector geometry', () => {
  it('points site normals out of the box', () => {
    expect(ctx.sifmSiteOutward('top')).toEqual({ x: 0, y: -1 });
    expect(ctx.sifmSiteOutward('bottom')).toEqual({ x: 0, y: 1 });
    expect(ctx.sifmSiteOutward('left')).toEqual({ x: -1, y: 0 });
    expect(ctx.sifmSiteOutward('right')).toEqual({ x: 1, y: 0 });
    expect(ctx.sifmSiteOutward('center')).toEqual({ x: 0, y: 0 });
  });

  it('places control points along the exit normals', () => {
    // A vertical run leaving a bottom edge and arriving at a top edge: both handles
    // extend along Y, which is what makes the arrowhead arrive square to the box.
    const c = ctx.sifmCurveControls({ x: 100, y: 0 }, { x: 300, y: 100 }, 'bottom', 'top', 0.5);
    const dist = Math.hypot(200, 100);
    expect(c.c1).toEqual({ x: 100, y: 0 + dist * 0.5 });
    expect(c.c2).toEqual({ x: 300, y: 100 - dist * 0.5 });
  });

  it('scales curvature with the run length', () => {
    const near = ctx.sifmCurveControls({ x: 0, y: 0 }, { x: 0, y: 10 }, 'bottom', 'top', 0.45);
    const far = ctx.sifmCurveControls({ x: 0, y: 0 }, { x: 0, y: 100 }, 'bottom', 'top', 0.45);
    expect(far.c1.y).toBeGreaterThan(near.c1.y);
  });

  it('defaults curvature when none is given', () => {
    const c = ctx.sifmCurveControls({ x: 0, y: 0 }, { x: 0, y: 100 }, 'bottom', 'top', undefined);
    expect(c.c1.y).toBeCloseTo(45);
  });
});

describe('sifmPathRoute', () => {
  // Minimal PathItem stand-in. Illustrator y is up, so web y is negated.
  const pathItem = (points: Array<{ a: number[]; l?: number[]; r?: number[] }>) => ({
    pathPoints: Object.assign(
      points.map((p) => ({ anchor: p.a, leftDirection: p.l ?? p.a, rightDirection: p.r ?? p.a })),
      { length: points.length },
    ),
  });

  it('returns the anchors for a straight segment', () => {
    const route = ctx.sifmPathRoute(pathItem([{ a: [0, 0] }, { a: [100, 0] }]), null);
    expect(route).toHaveLength(2);
    // toBeCloseTo, not toEqual: negating y to get web coordinates turns 0 into -0.
    expect(route[0].x).toBeCloseTo(0);
    expect(route[0].y).toBeCloseTo(0);
    expect(route[1].x).toBeCloseTo(100);
    expect(route[1].y).toBeCloseTo(0);
  });

  it('flattens a curved segment so the audit tests the drawn ink, not the chord', () => {
    // Handles pulled off the anchors: a real cubic that bulges away from the chord.
    const item = pathItem([
      { a: [0, 0], r: [50, 50] },
      { a: [100, 0], l: [50, 50] },
    ]);
    const route = ctx.sifmPathRoute(item, null, 8);
    expect(route).toHaveLength(9); // start + 8 samples
    // Midpoint of this cubic sits off the straight chord (y=0), which is the whole point.
    const mid = route[4];
    expect(Math.abs(mid.y)).toBeGreaterThan(1);
  });

  it('honours the sample count', () => {
    const item = pathItem([{ a: [0, 0], r: [10, 10] }, { a: [100, 0], l: [90, 10] }]);
    expect(ctx.sifmPathRoute(item, 0, 4)).toHaveLength(5);
    expect(ctx.sifmPathRoute(item, 0, 16)).toHaveLength(17);
  });

  it('survives an empty path', () => {
    expect(ctx.sifmPathRoute(pathItem([]), null)).toEqual([]);
  });
});

describe('sifmBestCrossAxisSpread', () => {
  const bar = (x: number, top: number, h: number) => ({ x, y: top, width: 40, height: h });

  it('accepts bar-chart columns, which share a baseline rather than tops', () => {
    // The regression this exists for: judging only the leading (top) edge flags
    // every histogram as misaligned, because the heights are the data.
    const bars = [bar(0, 100, 200), bar(50, 40, 260), bar(100, 170, 130)];
    const fit = ctx.sifmBestCrossAxisSpread(bars, false);
    expect(fit.edge).toBe('bottom');
    expect(fit.spread).toBeCloseTo(0);
  });

  it('accepts a top-aligned row', () => {
    const row = [bar(0, 50, 100), bar(50, 50, 140), bar(100, 50, 80)];
    const fit = ctx.sifmBestCrossAxisSpread(row, false);
    expect(fit.edge).toBe('top');
    expect(fit.spread).toBeCloseTo(0);
  });

  it('accepts a centre-aligned row', () => {
    const row = [bar(0, 50, 100), bar(50, 40, 120), bar(100, 30, 140)];
    const fit = ctx.sifmBestCrossAxisSpread(row, false);
    expect(fit.edge).toBe('centre');
    expect(fit.spread).toBeCloseTo(0);
  });

  it('still reports a row where no edge agrees', () => {
    const row = [bar(0, 50, 100), bar(50, 62, 130), bar(100, 80, 175)];
    const fit = ctx.sifmBestCrossAxisSpread(row, false);
    expect(fit.spread).toBeGreaterThan(1);
  });

  it('uses the x edges for a vertical series', () => {
    const col = [{ x: 20, y: 0, width: 100, height: 30 },
                 { x: 20, y: 50, width: 160, height: 30 },
                 { x: 20, y: 100, width: 80, height: 30 }];
    const fit = ctx.sifmBestCrossAxisSpread(col, true);
    expect(fit.edge).toBe('left');
    expect(fit.spread).toBeCloseTo(0);
  });

  it('handles an empty list without throwing', () => {
    expect(ctx.sifmBestCrossAxisSpread([], false).spread).toBe(0);
  });
});
