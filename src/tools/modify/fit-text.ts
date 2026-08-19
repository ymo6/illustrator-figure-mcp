import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeToolJsx } from '../tool-executor.js';
import { coordinateSystemSchema } from '../session.js';
import { WRITE_ANNOTATIONS } from './shared.js';

/**
 * fit_text — resolve overset area text.
 *
 * Illustrator has no `overset` property and, more awkwardly, no obvious repair:
 * resizing the text frame as an object does NOT reflow area text, so the generic
 * modify_object size path cannot clear a text-overflow finding. Measured on
 * Illustrator 30.3: widening a frame from 90pt to 200pt left the same 39
 * characters overset on a single line, while dropping the font size from 10pt to
 * 6pt cleared it, and resizing textPath directly also worked.
 *
 * Without this tool the validate-and-repair loop stalls: the auditor reports
 * text-overflow as a hard failure and the corrector has no operation that fixes
 * it. Every hard finding needs a closed repair path or the loop cannot converge.
 *
 * Grows the text path first (preserving type size, which is usually the design
 * intent), then reduces the font size only if growing is not allowed or not enough.
 */
const jsxCode = `
var preflight = preflightChecks();
if (preflight) {
  writeResultFile(RESULT_PATH, preflight);
} else {
  try {
    var params = readParamsFile(PARAMS_PATH);
    var coordSystem = params.coordinate_system || "artboard-web";
    var abRect = (coordSystem === "artboard-web") ? getActiveArtboardRect() : null;

    var records = sifmCollect(abRect, {});
    var rec = sifmFindRecord(records, params.target);

    if (!rec) {
      writeResultFile(RESULT_PATH, { error: true, message: "Target '" + params.target + "' does not match any object name or UUID." });
    } else if (rec.kind !== "text") {
      writeResultFile(RESULT_PATH, { error: true, message: "Target '" + rec.id + "' is a " + rec.kind + ", not a text frame." });
    } else {
      var tf = rec.item;
      var kind = getTextKind(tf);

      if (kind !== "area") {
        writeResultFile(RESULT_PATH, {
          target: rec.id,
          kind: kind,
          overset_before: 0,
          overset_after: 0,
          resolved: true,
          message: "Point text cannot be overset — it grows to fit its contents. Nothing to do."
        });
      } else {
        var strategy = params.strategy || "auto";
        var maxWidth = (typeof params.max_width === "number") ? params.max_width : 0;
        var maxHeight = (typeof params.max_height === "number") ? params.max_height : 0;
        var minFont = (typeof params.min_font_size === "number") ? params.min_font_size : 5;
        var step = (typeof params.step === "number" && params.step > 0) ? params.step : 0.5;

        var before = sifmAreaTextOverset(tf, 0);
        var startFont = tf.textRange.characterAttributes.size;
        var log = [];
        var guard = 0;

        var mayGrow = (strategy === "auto" || strategy === "grow_frame");
        var mayShrink = (strategy === "auto" || strategy === "shrink_text");

        // Grow the container first: keeping the planned type size is normally the
        // design intent, and a larger frame is a layout decision the auditor can
        // still check against the artboard.
        while (mayGrow && sifmAreaTextOverset(tf, 0) && guard < 60) {
          guard++;
          var tp = tf.textPath;
          var curW = tp.width;
          var curH = tp.height;
          var grew = false;

          if (maxHeight > 0 && curH < maxHeight) {
            tp.height = Math.min(maxHeight, curH + Math.max(step, curH * 0.15));
            grew = true;
          } else if (maxWidth > 0 && curW < maxWidth) {
            tp.width = Math.min(maxWidth, curW + Math.max(step, curW * 0.15));
            grew = true;
          } else if (maxHeight <= 0 && maxWidth <= 0) {
            // No explicit ceiling: grow the height, which reflows without
            // changing the column measure the design chose.
            tp.height = curH + Math.max(step, curH * 0.15);
            grew = true;
          }

          if (!grew) break;
          app.redraw();
          log.push("grow textPath -> " + sifmRound2(tp.width) + "x" + sifmRound2(tp.height));
        }

        // Still overset: reduce the type size down to the floor.
        guard = 0;
        while (mayShrink && sifmAreaTextOverset(tf, 0) && guard < 200) {
          guard++;
          var size = tf.textRange.characterAttributes.size;
          if (size - step < minFont) break;
          tf.textRange.characterAttributes.size = size - step;
          app.redraw();
          log.push("font size -> " + sifmRound2(size - step));
        }

        var after = sifmAreaTextOverset(tf, 0);
        writeResultFile(RESULT_PATH, {
          target: rec.id,
          kind: kind,
          overset_before: before ? before.hidden : 0,
          overset_after: after ? after.hidden : 0,
          resolved: !after,
          font_size_before: startFont,
          font_size_after: tf.textRange.characterAttributes.size,
          operations: log,
          verified: verifyItem(tf, coordSystem, abRect),
          message: after
            ? "Still overset after exhausting the allowed frame growth and the font floor. Shorten the text, raise max_width/max_height, or lower min_font_size."
            : "Text now lays out completely."
        });
      }
    }
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: "Failed to fit text: " + e.message, line: e.line });
  }
}
`;

export function register(server: McpServer): void {
  server.registerTool(
    'fit_text',
    {
      title: 'Fit Text',
      description:
        'Resolve overset (hidden, clipped) area text so it lays out completely. Use this to repair an ' +
        'audit_figure text-overflow finding: resizing a text frame with modify_object does NOT reflow area ' +
        'text, so it cannot clear the finding. Grows the text path first to preserve the planned type size, ' +
        'then reduces the font size toward min_font_size only if needed. Never outline or rasterize text to ' +
        'hide an overflow. Note: Illustrator will be activated during execution.',
      inputSchema: {
        target: z.string().describe('Name or UUID of the text frame'),
        strategy: z
          .enum(['auto', 'grow_frame', 'shrink_text'])
          .optional()
          .default('auto')
          .describe('"auto" grows the frame then shrinks the type; the others do only one.'),
        max_width: z.number().optional().describe('Ceiling for text-path width in points. Omit to leave the column measure unchanged.'),
        max_height: z.number().optional().describe('Ceiling for text-path height in points. With neither max set, height grows freely.'),
        min_font_size: z.number().optional().default(5).describe('Font-size floor in points (default 5) — below this the text stops being readable.'),
        step: z.number().optional().default(0.5).describe('Font-size decrement, and minimum growth increment, in points (default 0.5)'),
        coordinate_system: coordinateSystemSchema,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async (params) => {
      return executeToolJsx(jsxCode, params, { activate: true, heavy: true, resolveCoordinate: true });
    },
  );
}
