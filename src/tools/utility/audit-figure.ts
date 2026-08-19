import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeJsxHeavy, loadJsxModule } from '../../executor/jsx-runner.js';
import { formatToolResult } from '../tool-executor.js';
import { READ_ANNOTATIONS } from '../modify/shared.js';

/**
 * audit_figure — deterministic figure-structure audit.
 *
 * The geometry channel of the validation loop. It proves internal correctness:
 * nothing clipped, nothing misaligned, no connector crossing an unrelated object,
 * no undeclared raster, no traced artwork. It deliberately says nothing about
 * whether the figure resembles the reference — that is judged by comparing the
 * exported PNG against the reference crop.
 *
 * Read-only: no document mutation, and `activate` is off so auditing never steals
 * focus mid-loop.
 *
 * The heavy lifting lives in src/jsx/audit.jsx (a real .jsx file, so it is
 * syntax-checked directly) and is loaded on demand rather than prepended to every
 * tool call.
 */
const entryJsx = `
var preflight = preflightChecks();
if (preflight) {
  writeResultFile(RESULT_PATH, preflight);
} else {
  try {
    var params = readParamsFile(PARAMS_PATH);
    writeResultFile(RESULT_PATH, sifmAuditFigure(params));
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: "Audit failed: " + e.message, line: e.line });
  }
}
`;

export function register(server: McpServer): void {
  server.registerTool(
    'audit_figure',
    {
      title: 'Audit Figure Structure',
      description:
        'Deterministically audit the structure of a scientific figure and return findings. Checks artboard ' +
        'containment, degenerate dimensions, duplicate semantic names, overset text, the five raster-gate ' +
        'declarations, connector geometry (arrowhead intrusion, routes through unrelated objects, crossings, ' +
        'and bindings that no longer match the drawn path), repeated-series alignment and spacing, and ' +
        'trace signatures (dense untagged paths that indicate Image Trace rather than reconstruction). ' +
        'Read-only. Every finding carries evidence, a correction, and an acceptance criterion. ' +
        'A passing audit proves internal correctness only — it does NOT mean the figure resembles the ' +
        'reference; export a PNG and compare it against the reference crop for that.',
      inputSchema: {
        artboard_index: z
          .number()
          .optional()
          .describe('Artboard to audit (0-based). Defaults to the active artboard.'),
        alignment_tolerance: z
          .number()
          .optional()
          .describe('Points of cross-axis drift tolerated in a repeated series, and of artboard overhang (default 1).'),
        endpoint_clearance: z
          .number()
          .optional()
          .describe('Points of inset used when testing connector intrusion and crossings (default 2).'),
        text_overflow_tolerance: z
          .number()
          .optional()
          .describe('Points a text frame may exceed its declared container by (default 2).'),
        large_raster_area_ratio: z
          .number()
          .optional()
          .describe('Artboard-area fraction above which a raster is flagged for review (default 0.08).'),
        trace_anchor_threshold: z
          .number()
          .optional()
          .describe('Anchor points above which an untagged path is treated as traced artwork (default 60).'),
        trace_group_child_threshold: z
          .number()
          .optional()
          .describe('Untagged paths inside one untagged group above which it is treated as traced or pasted artwork (default 8).'),
        binding_tolerance: z
          .number()
          .optional()
          .describe('Points a connector endpoint may sit from its declared binding site (default 2).'),
        declared_object_count: z
          .number()
          .optional()
          .describe('Objects your draw log says you created. Supplying it enables the bulk trace-signature check.'),
        max_findings: z
          .number()
          .optional()
          .describe('Cap on returned findings (default 300). Hitting the cap fails the audit, since unseen findings may remain.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    async (params) => {
      const auditModule = await loadJsxModule('audit');
      const result = await executeJsxHeavy(`${auditModule}\n${entryJsx}`, params ?? {});
      return formatToolResult(result);
    },
  );
}
