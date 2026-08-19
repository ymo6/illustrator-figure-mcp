import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeJsxHeavy, loadJsxModule } from '../../executor/jsx-runner.js';
import { formatToolResult } from '../tool-executor.js';
import { resolveCoordinateSystem, coordinateSystemSchema } from '../session.js';
import {
  COLOR_HELPERS_JSX,
  FONT_HELPERS_JSX,
  WRITE_ANNOTATIONS,
  coerceBoolean,
  colorSchema,
  strokeSchema,
} from './shared.js';

/**
 * draw_sequence — build a whole region in one round trip, and optionally audit it.
 *
 * ExtendScript round trips dominate the cost of figure construction, so one tool
 * call per object is the wrong granularity. Batching a region also makes the
 * validate-and-repair loop cheap: with audit_after, "draw the panel and tell me
 * what is wrong with it" is a single call.
 *
 * Every op goes through the same tagging path as the individual create_* tools, so
 * batching is not a route to untagged, unauditable objects. Raster placement is
 * deliberately NOT available here — it stays in place_image behind the gate.
 */
const entryJsx = `
var preflight = preflightChecks();
if (preflight) {
  writeResultFile(RESULT_PATH, preflight);
} else {
  try {
    var params = readParamsFile(PARAMS_PATH);
    var out = sifmRunSequence(params);
    if (params.audit_after === true) {
      // Same round trip: draw, then prove.
      out.audit = sifmAuditFigure(params.audit_options || {});
    }
    writeResultFile(RESULT_PATH, out);
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: "draw_sequence failed: " + e.message, line: e.line });
  }
}
`;

const point = z.object({ x: z.number(), y: z.number() });

const operationSchema = z
  .object({
    op: z
      .enum(['rectangle', 'ellipse', 'line', 'path', 'text', 'connector'])
      .describe('Which object to create'),
    name: z
      .string()
      .optional()
      .describe('Object name — the semantic id findings and connectors refer to. Use box-1, box-2 for a repeated series.'),
    semantic_type: z
      .string()
      .optional()
      .describe('Semantic figure role (default: the op name). e.g. box, panel, label, axis.'),
    layer_name: z.string().optional().describe('Target layer for this op'),

    // rectangle / ellipse / text(area)
    x: z.number().optional().describe('Top-left X (rectangle, ellipse, text)'),
    y: z.number().optional().describe('Top-left Y (rectangle, ellipse, text)'),
    width: z.number().optional().describe('Width (rectangle, ellipse, area text)'),
    height: z.number().optional().describe('Height (rectangle, ellipse, area text)'),
    corner_radius: z.number().optional().describe('Corner radius (rectangle)'),

    // line
    x1: z.number().optional().describe('Start X (line)'),
    y1: z.number().optional().describe('Start Y (line)'),
    x2: z.number().optional().describe('End X (line)'),
    y2: z.number().optional().describe('End Y (line)'),

    // path
    points: z.array(point).optional().describe('Vertices (path)'),
    closed: coerceBoolean.optional().describe('Close the path (path)'),

    // text
    contents: z.string().optional().describe('Text contents (text)'),
    kind: z.enum(['point', 'area']).optional().describe('Text frame type (text). Area text can be overset; the auditor checks it.'),
    font_name: z.string().optional().describe('Font name (text)'),
    font_size: z.number().optional().describe('Font size in points (text)'),

    // connector
    source: z.string().optional().describe('Source object name or UUID (connector)'),
    target: z.string().optional().describe('Target object name or UUID (connector)'),
    source_site: z.enum(['auto', 'center', 'top', 'bottom', 'left', 'right']).optional().describe('Source attachment site (connector)'),
    target_site: z.enum(['auto', 'center', 'top', 'bottom', 'left', 'right']).optional().describe('Target attachment site (connector)'),
    routing: z.enum(['straight', 'orthogonal', 'curved']).optional().describe('Connector routing (connector). "curved" leaves and arrives perpendicular to the attachment edges — the usual look for pathway diagrams.'),
    curvature: z.number().optional().describe('Curve strength 0..1 for routing "curved" (default 0.45)'),
    waypoints: z.array(point).optional().describe('Explicit intermediate points (connector)'),
    arrow_start: coerceBoolean.optional().describe('Arrowhead at the source end (connector)'),
    arrow_end: coerceBoolean.optional().describe('Arrowhead at the target end (connector), default true'),
    arrow_size: z.number().optional().describe('Arrowhead length in points (connector)'),

    fill: colorSchema.describe('Fill colour'),
    stroke: strokeSchema.describe('Stroke settings'),
  })
  .describe('One construction operation');

export function register(server: McpServer): void {
  server.registerTool(
    'draw_sequence',
    {
      title: 'Draw Sequence',
      description:
        'Create many figure objects in a single round trip, in order, back to front. Strongly preferred over ' +
        'one create_* call per object: the round trip dominates the cost, so batching a region is far faster. ' +
        'Connectors may reference objects created earlier in the same sequence by name. Set audit_after to run ' +
        'the structure audit in the same call and get the findings back with the draw log. Raster placement is ' +
        'not available here — use place_image, which is gated. Note: Illustrator will be activated during execution.',
      inputSchema: {
        operations: z.array(operationSchema).describe('Operations to run in order, back to front'),
        stop_on_error: coerceBoolean
          .optional()
          .default(true)
          .describe('Stop at the first failing op (default true), since later ops usually depend on earlier ones.'),
        audit_after: coerceBoolean
          .optional()
          .default(false)
          .describe('Run audit_figure in the same round trip and return its report as `audit`.'),
        audit_options: z
          .record(z.string(), z.number())
          .optional()
          .describe('Threshold overrides passed to the audit when audit_after is true (same keys as audit_figure).'),
        layer_name: z.string().optional().describe('Default target layer for ops that do not name one'),
        coordinate_system: coordinateSystemSchema,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async (params) => {
      const [connectorModule, sequenceModule, auditModule] = await Promise.all([
        loadJsxModule('connector'),
        loadJsxModule('sequence'),
        loadJsxModule('audit'),
      ]);
      const resolved = {
        ...(params as Record<string, unknown>),
        coordinate_system: await resolveCoordinateSystem(
          (params as { coordinate_system?: 'artboard-web' | 'document' }).coordinate_system,
        ),
      };
      const jsx = [
        COLOR_HELPERS_JSX,
        FONT_HELPERS_JSX,
        connectorModule,
        auditModule,
        sequenceModule,
        entryJsx,
      ].join('\n');
      const result = await executeJsxHeavy(jsx, resolved);
      return formatToolResult(result);
    },
  );
}
