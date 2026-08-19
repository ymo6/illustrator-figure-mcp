import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeJsx, loadJsxModule } from '../../executor/jsx-runner.js';
import { formatToolResult } from '../tool-executor.js';
import { resolveCoordinateSystem, coordinateSystemSchema } from '../session.js';
import { COLOR_HELPERS_JSX, WRITE_ANNOTATIONS, coerceBoolean, strokeSchema } from './shared.js';

/**
 * add_connector — create a connector bound to two objects.
 *
 * Illustrator has no connector primitive, so this creates a PathItem and records
 * the binding on it (see src/jsx/connector.jsx for the full emulation). The
 * binding is what makes the arrow repairable: reflow_connectors can re-solve the
 * geometry later, and audit_figure can prove the drawn path still agrees with it.
 */
const entryJsx = `
var preflight = preflightChecks();
if (preflight) {
  writeResultFile(RESULT_PATH, preflight);
} else {
  try {
    var params = readParamsFile(PARAMS_PATH);
    var doc = app.activeDocument;
    var coordSystem = params.coordinate_system || "artboard-web";
    var abRect = (coordSystem === "artboard-web") ? getActiveArtboardRect() : null;

    var records = sifmCollect(abRect, {});
    var sourceRec = sifmFindRecord(records, params.source);
    var targetRec = sifmFindRecord(records, params.target);

    if (!sourceRec) {
      writeResultFile(RESULT_PATH, { error: true, message: "Source '" + params.source + "' does not match any object name or UUID in the document." });
    } else if (!targetRec) {
      writeResultFile(RESULT_PATH, { error: true, message: "Target '" + params.target + "' does not match any object name or UUID in the document." });
    } else if (sourceRec.id === targetRec.id) {
      writeResultFile(RESULT_PATH, { error: true, message: "Source and target resolve to the same object ('" + sourceRec.id + "'). A connector needs two distinct objects." });
    } else {
      var solved = sifmSolveConnector(sourceRec.bounds, targetRec.bounds, params.source_site, params.target_site);
      var route = sifmConnectorRoute(solved, params.routing, params.waypoints);

      var targetLayer = resolveTargetLayer(doc, params.layer_name);
      var shaft = targetLayer.pathItems.add();
      shaft.setEntirePath(sifmRouteToDocPath(route, coordSystem, abRect));
      shaft.closed = false;
      shaft.filled = false;

      if (params.stroke) {
        applyStroke(shaft, params.stroke, true);
      } else {
        // A connector with no stroke is invisible; give it a sane default in the
        // document's own colour space.
        shaft.stroked = true;
        shaft.strokeWidth = 1;
        if (doc.documentColorSpace === DocumentColorSpace.CMYK) {
          shaft.strokeColor = createColor({ type: "cmyk", c: 0, m: 0, y: 0, k: 100 });
        } else {
          shaft.strokeColor = createColor({ type: "rgb", r: 0, g: 0, b: 0 });
        }
      }

      if (params.name) shaft.name = params.name;

      var arrowStart = params.arrow_start === true;
      var arrowEnd = params.arrow_end !== false; // default: arrow on the target end
      var arrowSize = (typeof params.arrow_size === "number") ? params.arrow_size : 8;

      // sifmTag first: it calls ensureUUID, which must precede any setNoteMeta so
      // the UUID stays pinned to the first 36 characters of note.
      var tangents = null;
      if (String(params.routing || "").toLowerCase() === "curved" && route.length === 2) {
        var controls = sifmCurveControls(route[0], route[1], solved.sourceSite, solved.targetSite, params.curvature);
        sifmApplyCurve(shaft, route[0], route[1], controls, coordSystem, abRect);
        tangents = { startFrom: controls.c1, endFrom: controls.c2 };
      }

      var uuid = sifmTag(shaft, "connector");
      sifmSetMeta(shaft, "sifmSource", sourceRec.id);
      sifmSetMeta(shaft, "sifmTarget", targetRec.id);
      sifmSetMeta(shaft, "sifmSourceSite", solved.sourceSite);
      sifmSetMeta(shaft, "sifmTargetSite", solved.targetSite);
      sifmSetMeta(shaft, "sifmRouting", String(params.routing || "straight"));
      sifmSetMeta(shaft, "sifmArrowStart", arrowStart ? "true" : "false");
      sifmSetMeta(shaft, "sifmArrowEnd", arrowEnd ? "true" : "false");
      sifmSetMeta(shaft, "sifmArrowSize", String(arrowSize));
      if (typeof params.curvature === "number") sifmSetMeta(shaft, "sifmCurvature", String(params.curvature));

      var heads = sifmSyncArrowheads(shaft, uuid, route, arrowStart, arrowEnd, arrowSize, coordSystem, abRect, tangents);

      writeResultFile(RESULT_PATH, {
        uuid: uuid,
        name: shaft.name || "",
        coordinateSystem: coordSystem,
        source: sourceRec.id,
        target: targetRec.id,
        source_site: solved.sourceSite,
        target_site: solved.targetSite,
        routing: String(params.routing || "straight"),
        arrowheads_drawn: heads,
        route: route,
        verified: verifyItem(shaft, coordSystem, abRect)
      });
    }
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: "Failed to add connector: " + e.message, line: e.line });
  }
}
`;

const siteSchema = z
  .enum(['auto', 'center', 'top', 'bottom', 'left', 'right'])
  .optional()
  .describe('Attachment site on the object. "auto" (default) picks the pair of facing edges.');

export function register(server: McpServer): void {
  server.registerTool(
    'add_connector',
    {
      title: 'Add Connector',
      description:
        'Create an arrow or line bound to two objects, addressed by object name or UUID. Illustrator has no ' +
        'connector primitive, so the binding is recorded on the path: reflow_connectors can re-solve its ' +
        'geometry after either object moves, and audit_figure reports connector-detached when the drawn path ' +
        'no longer agrees with the binding. Arrowheads are drawn as filled triangles because Illustrator ' +
        'exposes no arrowhead property to scripting. Note: Illustrator will be activated during execution.',
      inputSchema: {
        source: z.string().describe('Name or UUID of the object the connector starts at'),
        target: z.string().describe('Name or UUID of the object the connector ends at'),
        source_site: siteSchema,
        target_site: siteSchema,
        routing: z
          .enum(['straight', 'orthogonal', 'curved'])
          .optional()
          .default('straight')
          .describe('"straight" draws a direct line; "orthogonal" a right-angled elbow; "curved" a bezier that leaves and arrives perpendicular to the attachment edges (the usual pathway-diagram look).'),
        curvature: z
          .number()
          .optional()
          .describe('Curve strength 0..1 for routing "curved" (default 0.45)'),
        waypoints: z
          .array(z.object({ x: z.number(), y: z.number() }))
          .optional()
          .describe('Explicit intermediate points, to route around an obstruction. Overrides `routing`.'),
        arrow_start: coerceBoolean.optional().default(false).describe('Draw an arrowhead at the source end'),
        arrow_end: coerceBoolean.optional().default(true).describe('Draw an arrowhead at the target end'),
        arrow_size: z.number().optional().default(8).describe('Arrowhead length in points (default 8)'),
        stroke: strokeSchema.describe('Stroke settings. Defaults to a 1pt black line.'),
        layer_name: z.string().optional().describe('Target layer name'),
        name: z.string().optional().describe('Object name — the semantic id findings will refer to'),
        coordinate_system: coordinateSystemSchema,
      },
      annotations: WRITE_ANNOTATIONS,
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
      const result = await executeJsx(jsx, resolved, { activate: true });
      return formatToolResult(result);
    },
  );
}
