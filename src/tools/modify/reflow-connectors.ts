import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeJsxHeavy, loadJsxModule } from '../../executor/jsx-runner.js';
import { formatToolResult } from '../tool-executor.js';
import { resolveCoordinateSystem, coordinateSystemSchema } from '../session.js';
import { COLOR_HELPERS_JSX, WRITE_IDEMPOTENT_ANNOTATIONS } from './shared.js';

/**
 * reflow_connectors — re-solve connector geometry from current object bounds.
 *
 * This is the repair half of the connector emulation. Moving a bound object in
 * Illustrator leaves its arrows behind, so every move of a connected object must
 * be followed by a reflow; audit_figure's connector-detached finding is what
 * catches the omission.
 *
 * Idempotent: reflowing an already-correct connector rewrites it to the same
 * geometry and reports an endpoint shift of 0.
 */
const entryJsx = `
var preflight = preflightChecks();
if (preflight) {
  writeResultFile(RESULT_PATH, preflight);
} else {
  try {
    var params = readParamsFile(PARAMS_PATH);
    var coordSystem = params.coordinate_system || "artboard-web";
    var abRect = (coordSystem === "artboard-web") ? getActiveArtboardRect() : null;

    var records = sifmCollect(abRect, {});

    // Which connectors to reflow: the named subset, or every bound connector.
    var wanted = params.connectors;
    var targets = [];
    var i;
    for (i = 0; i < records.length; i++) {
      if (!records[i].isConnector) continue;
      if (wanted && wanted.length) {
        var match = false;
        for (var w = 0; w < wanted.length; w++) {
          var key = sifmTrim(wanted[w]);
          if (key && (records[i].id === key || records[i].uuid === key)) { match = true; break; }
        }
        if (!match) continue;
      }
      targets.push(records[i]);
    }

    var results = [];
    var reflowed = 0;
    var failed = 0;
    for (i = 0; i < targets.length; i++) {
      var outcome;
      try {
        outcome = sifmReflowConnector(targets[i], records, coordSystem, abRect);
      } catch (inner) {
        outcome = { id: targets[i].id, uuid: targets[i].uuid, reflowed: false, reason: "reflow threw: " + inner.message };
      }
      if (outcome.reflowed) reflowed++; else failed++;
      results.push(outcome);
    }

    var unmatched = [];
    if (wanted && wanted.length) {
      for (var u = 0; u < wanted.length; u++) {
        var wk = sifmTrim(wanted[u]);
        if (!wk) continue;
        var seen = false;
        for (i = 0; i < targets.length; i++) {
          if (targets[i].id === wk || targets[i].uuid === wk) { seen = true; break; }
        }
        if (!seen) unmatched.push(wk);
      }
    }

    writeResultFile(RESULT_PATH, {
      coordinateSystem: coordSystem,
      connectors_considered: targets.length,
      reflowed: reflowed,
      failed: failed,
      unmatched: unmatched,
      results: results
    });
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: "Failed to reflow connectors: " + e.message, line: e.line });
  }
}
`;

export function register(server: McpServer): void {
  server.registerTool(
    'reflow_connectors',
    {
      title: 'Reflow Connectors',
      description:
        'Re-solve connector endpoints from the current bounds of the objects they are bound to, and redraw ' +
        'their arrowheads. Run this after moving, resizing, or realigning any connected object — Illustrator ' +
        'connectors do not follow their objects, so the arrows are otherwise left behind. Reports the endpoint ' +
        'shift per connector, and names any binding that no longer resolves. Note: Illustrator will be ' +
        'activated during execution.',
      inputSchema: {
        connectors: z
          .array(z.string())
          .optional()
          .describe('Names or UUIDs of connectors to reflow. Omit to reflow every bound connector in the document.'),
        coordinate_system: coordinateSystemSchema,
      },
      annotations: WRITE_IDEMPOTENT_ANNOTATIONS,
    },
    async (params) => {
      const connectorModule = await loadJsxModule('connector');
      const resolved = {
        ...(params as Record<string, unknown>),
        coordinate_system: await resolveCoordinateSystem(
          (params as { coordinate_system?: 'artboard-web' | 'document' }).coordinate_system,
        ),
      };
      const jsx = `${COLOR_HELPERS_JSX}\n${connectorModule}\n${entryJsx}`;
      const result = await executeJsxHeavy(jsx, resolved);
      return formatToolResult(result);
    },
  );
}
