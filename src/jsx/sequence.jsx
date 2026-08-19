// ─────────────────────────────────────────────────────────────────────────────
// sequence.jsx — batched figure construction.
//
// One osascript → do javascript round trip costs far more than the drawing itself,
// and setNoteMeta costs more again. Building a region one tool call per object is
// the wrong granularity: a twelve-object panel becomes twelve round trips when it
// could be one.
//
// Every op routes through the same tagging path as the individual tools, so
// batching never becomes a way to create untagged, unauditable objects.
//
// Requires common.jsx, sifm.jsx, connector.jsx, COLOR_HELPERS_JSX and
// FONT_HELPERS_JSX in scope. ES3 only.
// ─────────────────────────────────────────────────────────────────────────────

/** Resolve fill/stroke consistently with the single-object creation tools. */
function sifmApplyPaint(item, op, defaultStroked) {
  applyOptionalFill(item, op.fill);
  applyStroke(item, op.stroke, defaultStroked);
}

function sifmOpRectangle(op, layer, coordSystem, abRect) {
  var pos = webToAiPoint(op.x, op.y, coordSystem, abRect);
  var radius = op.corner_radius || 0;
  var item = radius > 0
    ? layer.pathItems.roundedRectangle(pos[1], pos[0], op.width, op.height, radius, radius)
    : layer.pathItems.rectangle(pos[1], pos[0], op.width, op.height);
  sifmApplyPaint(item, op, item.stroked);
  return item;
}

function sifmOpEllipse(op, layer, coordSystem, abRect) {
  var pos = webToAiPoint(op.x, op.y, coordSystem, abRect);
  var item = layer.pathItems.ellipse(pos[1], pos[0], op.width, op.height);
  sifmApplyPaint(item, op, item.stroked);
  return item;
}

function sifmOpLine(op, layer, coordSystem, abRect) {
  var a = webToAiPoint(op.x1, op.y1, coordSystem, abRect);
  var b = webToAiPoint(op.x2, op.y2, coordSystem, abRect);
  var item = layer.pathItems.add();
  item.setEntirePath([[a[0], a[1]], [b[0], b[1]]]);
  item.closed = false;
  item.filled = false;
  applyStroke(item, op.stroke, true);
  return item;
}

function sifmOpPath(op, layer, coordSystem, abRect) {
  var pts = [];
  for (var i = 0; i < op.points.length; i++) {
    var p = webToAiPoint(op.points[i].x, op.points[i].y, coordSystem, abRect);
    pts.push([p[0], p[1]]);
  }
  var item = layer.pathItems.add();
  item.setEntirePath(pts);
  item.closed = op.closed === true;
  sifmApplyPaint(item, op, item.stroked);
  return item;
}

function sifmOpText(op, layer, coordSystem, abRect) {
  var pos = webToAiPoint(op.x, op.y, coordSystem, abRect);
  var kind = op.kind || 'point';
  var item;

  if (kind === 'area') {
    var rectPath = layer.pathItems.rectangle(pos[1], pos[0], op.width || 100, op.height || 100);
    try {
      item = layer.textFrames.areaText(rectPath);
    } catch (eArea) {
      try { rectPath.remove(); } catch (ignored) {}
      throw eArea;
    }
  } else {
    item = layer.textFrames.pointText([pos[0], pos[1]]);
  }

  var raw = op.contents || '';
  // MCP clients may send a literal backslash-n; Illustrator wants CR.
  raw = raw.replace(/\\n/g, String.fromCharCode(10));
  item.contents = raw.split(String.fromCharCode(10)).join(String.fromCharCode(13));

  var attrs = item.textRange.characterAttributes;
  if (op.font_name) {
    try { attrs.textFont = app.textFonts.getByName(op.font_name); } catch (eFont) {}
  }
  if (typeof op.font_size === 'number') attrs.size = op.font_size;
  if (typeof op.fill !== 'undefined') attrs.fillColor = createColor(op.fill);

  return item;
}

/**
 * Run a batch of construction operations in a single round trip.
 *
 * @param {Object} params - { operations, coordinate_system, stop_on_error, layer_name }
 * @returns {Object} per-op results plus a summary
 */
function sifmRunSequence(params) {
  var doc = app.activeDocument;
  var coordSystem = params.coordinate_system || 'artboard-web';
  var abRect = (coordSystem === 'artboard-web') ? getActiveArtboardRect() : null;
  var ops = params.operations || [];
  var stopOnError = params.stop_on_error !== false;

  var results = [];
  var createdCount = 0;
  var failedCount = 0;
  var aborted = false;

  // Connector ops need current bounds; refresh only when something has changed.
  var records = null;
  var recordsStale = true;

  for (var i = 0; i < ops.length; i++) {
    var op = ops[i] || {};
    var kind = String(op.op || '');
    var entry = { index: i, op: kind, name: op.name || '' };

    try {
      var layer = resolveTargetLayer(doc, op.layer_name || params.layer_name);
      var item = null;

      if (kind === 'rectangle') {
        item = sifmOpRectangle(op, layer, coordSystem, abRect);
      } else if (kind === 'ellipse') {
        item = sifmOpEllipse(op, layer, coordSystem, abRect);
      } else if (kind === 'line') {
        item = sifmOpLine(op, layer, coordSystem, abRect);
      } else if (kind === 'path') {
        item = sifmOpPath(op, layer, coordSystem, abRect);
      } else if (kind === 'text') {
        item = sifmOpText(op, layer, coordSystem, abRect);
      } else if (kind === 'connector') {
        if (recordsStale || records === null) {
          records = sifmCollect(abRect, {});
          recordsStale = false;
        }
        var sourceRec = sifmFindRecord(records, op.source);
        var targetRec = sifmFindRecord(records, op.target);
        if (!sourceRec) throw new Error("connector source '" + op.source + "' does not resolve to any object");
        if (!targetRec) throw new Error("connector target '" + op.target + "' does not resolve to any object");
        if (sourceRec.id === targetRec.id) throw new Error("connector source and target resolve to the same object '" + sourceRec.id + "'");

        var solved = sifmSolveConnector(sourceRec.bounds, targetRec.bounds, op.source_site, op.target_site);
        var route = sifmConnectorRoute(solved, op.routing, op.waypoints);

        item = layer.pathItems.add();
        item.setEntirePath(sifmRouteToDocPath(route, coordSystem, abRect));
        item.closed = false;
        item.filled = false;
        if (op.stroke) {
          applyStroke(item, op.stroke, true);
        } else {
          item.stroked = true;
          item.strokeWidth = 1;
          item.strokeColor = (doc.documentColorSpace === DocumentColorSpace.CMYK)
            ? createColor({ type: 'cmyk', c: 0, m: 0, y: 0, k: 100 })
            : createColor({ type: 'rgb', r: 0, g: 0, b: 0 });
        }
        if (op.name) item.name = op.name;

        var arrowStart = op.arrow_start === true;
        var arrowEnd = op.arrow_end !== false;
        var arrowSize = (typeof op.arrow_size === 'number') ? op.arrow_size : 8;

        var tangents = null;
        if (String(op.routing || '').toLowerCase() === 'curved' && route.length === 2) {
          var controls = sifmCurveControls(route[0], route[1], solved.sourceSite, solved.targetSite, op.curvature);
          sifmApplyCurve(item, route[0], route[1], controls, coordSystem, abRect);
          tangents = { startFrom: controls.c1, endFrom: controls.c2 };
        }

        var connUuid = sifmTag(item, 'connector');
        sifmSetMeta(item, 'sifmSource', sourceRec.id);
        sifmSetMeta(item, 'sifmTarget', targetRec.id);
        sifmSetMeta(item, 'sifmSourceSite', solved.sourceSite);
        sifmSetMeta(item, 'sifmTargetSite', solved.targetSite);
        sifmSetMeta(item, 'sifmRouting', String(op.routing || 'straight'));
        sifmSetMeta(item, 'sifmArrowStart', arrowStart ? 'true' : 'false');
        sifmSetMeta(item, 'sifmArrowEnd', arrowEnd ? 'true' : 'false');
        sifmSetMeta(item, 'sifmArrowSize', String(arrowSize));
        if (typeof op.curvature === 'number') sifmSetMeta(item, 'sifmCurvature', String(op.curvature));
        sifmSyncArrowheads(item, connUuid, route, arrowStart, arrowEnd, arrowSize, coordSystem, abRect, tangents);

        entry.uuid = connUuid;
        entry.source = sourceRec.id;
        entry.target = targetRec.id;
        entry.source_site = solved.sourceSite;
        entry.target_site = solved.targetSite;
        entry.bounds = getBoundsWebCoord(item, abRect);
        results.push(entry);
        createdCount++;
        recordsStale = true;
        continue;
      } else {
        throw new Error("unknown op '" + kind + "'");
      }

      if (op.name) item.name = op.name;
      // sifmTag before any other metadata: ensureUUID must own note[0..35].
      entry.uuid = sifmTag(item, op.semantic_type || kind);
      entry.bounds = getBoundsWebCoord(item, abRect);
      results.push(entry);
      createdCount++;
      recordsStale = true;

    } catch (e) {
      entry.error = true;
      entry.message = e.message;
      if (e.line) entry.line = e.line;
      results.push(entry);
      failedCount++;
      if (stopOnError) { aborted = true; break; }
    }
  }

  return {
    coordinateSystem: coordSystem,
    operations_requested: ops.length,
    created: createdCount,
    failed: failedCount,
    aborted: aborted,
    results: results
  };
}
