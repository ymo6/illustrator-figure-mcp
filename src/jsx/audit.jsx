// ─────────────────────────────────────────────────────────────────────────────
// audit.jsx — deterministic, read-only figure-structure audit.
//
// This is the geometry channel of the two-channel validation loop: it proves
// internal correctness (nothing clipped, nothing misaligned, no connector
// crossing an unrelated object, no undeclared raster, no traced artwork). It
// says nothing about whether the figure resembles the reference — that is the
// renderer channel, judged by the model against the reference crop.
//
// Ported from scientific-illustrator's live-server.mjs auditFigure(); the maths
// is backend-neutral, the object model is not. draw.io hands you vertices and
// edges with real ids; Illustrator hands you PageItems, so semantic identity
// comes from item.name and bindings come from note metadata (see sifm.jsx).
//
// Loaded on demand by src/tools/utility/audit-figure.ts, after common.jsx and
// sifm.jsx. ES3 only — see the header of sifm.jsx.
// ─────────────────────────────────────────────────────────────────────────────

// Names that denote a backdrop rather than a figure object. Connectors are
// allowed to cross these, and they are never treated as intrusion targets.
var SIFM_CONTAINER_NAME = /(^|[-_ ])(panel|background|bg|container|region|frame|artboard|group)([-_ ]|$)/i;

// The model's own words used against it: a raster described as a grid/montage/
// panel/stack is by definition not one atomic raster unit.
var SIFM_COMPOSITE_HINT = /(grid|montage|panel|comparison|stack|matrix|multi[- ]?image|multiple images|rows? of|columns? of)/i;

/**
 * @param {Object} a - thresholds; see audit-figure.ts for defaults
 * @returns {Object} audit report
 */
function sifmAuditFigure(a) {
  a = a || {};
  var alignTol = Number(a.alignment_tolerance === void 0 ? 1 : a.alignment_tolerance);
  var endpointClearance = Number(a.endpoint_clearance === void 0 ? 2 : a.endpoint_clearance);
  var textTol = Number(a.text_overflow_tolerance === void 0 ? 2 : a.text_overflow_tolerance);
  var largeRasterRatio = Number(a.large_raster_area_ratio === void 0 ? 0.08 : a.large_raster_area_ratio);
  var maxFindings = Number(a.max_findings === void 0 ? 300 : a.max_findings);
  var traceAnchorThreshold = Number(a.trace_anchor_threshold === void 0 ? 60 : a.trace_anchor_threshold);
  var bindingTol = Number(a.binding_tolerance === void 0 ? 2 : a.binding_tolerance);
  var traceGroupChildThreshold = Number(a.trace_group_child_threshold === void 0 ? 8 : a.trace_group_child_threshold);
  var declaredObjectCount = (a.declared_object_count === void 0 || a.declared_object_count === null)
    ? -1 : Number(a.declared_object_count);

  var doc = app.activeDocument;
  var artboardCount = doc.artboards.length;
  var abIdx = (a.artboard_index === void 0 || a.artboard_index === null)
    ? doc.artboards.getActiveArtboardIndex()
    : Number(a.artboard_index);
  if (abIdx < 0 || abIdx >= artboardCount) {
    return { error: true, message: 'artboard_index ' + abIdx + ' is out of range (document has ' + artboardCount + ' artboard(s)).' };
  }

  var abRect = doc.artboards[abIdx].artboardRect; // [left, top, right, bottom]
  var abW = abRect[2] - abRect[0];
  var abH = abRect[1] - abRect[3];
  var abArea = Math.max(1, abW * abH);

  // --- findings ------------------------------------------------------------

  var findings = [];
  var truncated = false;

  function addFinding(category, severity, objects, evidence, correction, acceptance) {
    if (findings.length >= maxFindings) { truncated = true; return; }
    var objs = [];
    for (var i = 0; i < objects.length; i++) objs.push(String(objects[i]));
    findings.push({
      category: category,
      severity: severity,
      objects: objs,
      evidence: evidence,
      correction: correction,
      acceptance: acceptance
    });
  }

  function fmtRect(b) {
    return '[' + sifmRound2(b.x) + ',' + sifmRound2(b.y) + ',' + sifmRound2(b.width) + ',' + sifmRound2(b.height) + ']';
  }

  // --- collection ----------------------------------------------------------

  var records = sifmCollect(abRect, {});
  var connectors = [];
  var vertices = [];
  var rasters = [];
  var texts = [];
  var i, j, k, rec, b;

  for (i = 0; i < records.length; i++) {
    rec = records[i];
    if (rec.isConnector) { connectors.push(rec); continue; }
    vertices.push(rec);
    if (rec.isRaster) rasters.push(rec);
    if (rec.kind === 'text') texts.push(rec);
  }

  // ─── 1. bounds, dimensions, duplicate names ──────────────────────────────

  var nameCounts = {};
  for (i = 0; i < records.length; i++) {
    rec = records[i];
    b = rec.bounds;

    // A closed shape needs extent on both axes. An open path — a straight
    // connector, a rule, an axis line — has a zero-extent axis by construction,
    // so it is only degenerate when it has no extent at all.
    var openPath = (rec.kind === 'path' || rec.kind === 'compound-path') && !rec.closed;
    var degenerate = openPath
      ? (b.width <= 0 && b.height <= 0)
      : (b.width <= 0 || b.height <= 0);

    if (degenerate) {
      addFinding('non-positive-dimensions', 'hard', [rec.id],
        "'" + rec.id + "' has bounds " + fmtRect(b) + (openPath
          ? ' — the path has no extent on either axis, so it draws nothing.'
          : ' — width or height is zero or negative.'),
        'Recreate the object with a positive size, or remove it if it was created in error.',
        'Every closed object has positive width and height; every path has extent on at least one axis.');
    }

    // Artboard containment. Fully outside is only unambiguously wrong in a
    // single-artboard document; with several artboards the object may simply
    // belong to another one.
    var fullyOutside = (b.x + b.width) <= 0 || b.x >= abW || (b.y + b.height) <= 0 || b.y >= abH;
    var partlyOutside = b.x < -alignTol || b.y < -alignTol ||
                        (b.x + b.width) > abW + alignTol || (b.y + b.height) > abH + alignTol;

    if (fullyOutside) {
      if (artboardCount === 1) {
        addFinding('outside-artboard', 'hard', [rec.id],
          "'" + rec.id + "' at " + fmtRect(b) + ' lies entirely outside the ' + sifmRound2(abW) + ' x ' + sifmRound2(abH) + ' pt artboard, so it will not appear in the export.',
          'Move the object onto the artboard. Remember artboard-web coordinates put (0,0) at the top-left with Y increasing downward.',
          'Every object intended to be visible lies inside the artboard.');
      } else {
        addFinding('outside-artboard', 'warning', [rec.id],
          "'" + rec.id + "' at " + fmtRect(b) + ' lies entirely outside artboard ' + abIdx + '. The document has ' + artboardCount + ' artboards, so this may be intentional.',
          'Confirm the object belongs to a different artboard, or move it onto this one.',
          'Every object is on its intended artboard.');
      }
    } else if (partlyOutside) {
      addFinding('outside-artboard', 'hard', [rec.id],
        "'" + rec.id + "' at " + fmtRect(b) + ' extends beyond the ' + sifmRound2(abW) + ' x ' + sifmRound2(abH) + ' pt artboard and will be clipped in the export.',
        'Move or resize the object to sit inside the artboard, or deliberately enlarge the artboard.',
        'No visible object is clipped by the artboard edge.');
    }

    if (rec.name) {
      // ExtendScript objects inherit Object.prototype keys; prefix to stay clear of them.
      var key = '@' + rec.name;
      if (nameCounts[key] === void 0) nameCounts[key] = [];
      nameCounts[key].push(rec);
    }
  }

  for (var nameKey in nameCounts) {
    if (!nameCounts.hasOwnProperty(nameKey)) continue;
    var dupes = nameCounts[nameKey];
    if (dupes.length < 2) continue;
    var dupeIds = [];
    for (i = 0; i < dupes.length; i++) dupeIds.push(dupes[i].uuid || dupes[i].id);
    addFinding('duplicate-semantic-name', 'hard', dupeIds,
      dupes.length + " objects share the name '" + nameKey.substring(1) + "'. Names are the semantic identity the auditor and every correction operation address objects by, so duplicates make findings ambiguous.",
      'Rename each object to a unique semantic name (e.g. append -1, -2 for members of a repeated series).',
      'Every named object has a unique name.');
  }

  // ─── 2. text fit ─────────────────────────────────────────────────────────

  for (i = 0; i < texts.length; i++) {
    rec = texts[i];

    var overset = sifmAreaTextOverset(rec.item, 0);
    if (overset) {
      addFinding('text-overflow', 'hard', [rec.id],
        "Area text '" + rec.id + "' holds " + overset.total + ' characters but lays out only ' + overset.rendered + '; roughly ' + overset.hidden + ' are overset and invisible in the export.',
        'Enlarge the text frame, reduce the font size, or shorten the copy. Keep the text as live text — do not outline it to hide the overflow.',
        'Every text frame renders its complete contents with nothing overset.');
    }

    // Optional declared containment: a label that must sit inside its box.
    var containerKey = sifmGet(rec.item, 'sifmContainer');
    if (containerKey) {
      var container = sifmFindRecord(records, containerKey);
      if (!container) {
        addFinding('text-container-unresolved', 'warning', [rec.id],
          "Text '" + rec.id + "' declares container '" + containerKey + "', which does not resolve to any object in the document.",
          'Update the sifmContainer binding to a live object name or UUID, or clear it.',
          'Every declared container binding resolves.');
      } else {
        var tb = rec.bounds;
        var cb = container.bounds;
        if (tb.x < cb.x - textTol || tb.y < cb.y - textTol ||
            (tb.x + tb.width) > (cb.x + cb.width) + textTol ||
            (tb.y + tb.height) > (cb.y + cb.height) + textTol) {
          addFinding('text-exceeds-container', 'hard', [rec.id, container.id],
            "Text '" + rec.id + "' at " + fmtRect(tb) + " extends outside its declared container '" + container.id + "' at " + fmtRect(cb) + '.',
            'Shrink the text, enlarge the container, or re-centre the label inside it.',
            'Every label fits inside the object it labels.');
        }
      }
    }
  }

  // ─── 3. raster gate re-verification ─────────────────────────────────────

  var pictureAudit = [];
  for (i = 0; i < rasters.length; i++) {
    rec = rasters[i];
    b = rec.bounds;

    var reason = sifmGet(rec.item, 'sifmRasterReason');
    var tight = sifmGet(rec.item, 'sifmSourceTightlyCropped');
    var atomic = sifmGet(rec.item, 'sifmAtomicRasterUnit');
    var reconstructable = sifmGet(rec.item, 'sifmContainsReconstructable');
    var decomposition = sifmGet(rec.item, 'sifmDecompositionNote');
    var areaRatio = (b.width * b.height) / abArea;

    pictureAudit.push({
      id: rec.id,
      uuid: rec.uuid,
      area_ratio: Math.round(areaRatio * 10000) / 10000,
      raster_reason: reason,
      source_is_tightly_cropped: tight,
      atomic_raster_unit: atomic,
      contains_reconstructable_content: reconstructable,
      decomposition_note: decomposition
    });

    if (!sifmTrim(reason)) {
      addFinding('raster-missing-reason', 'hard', [rec.id],
        "Image '" + rec.id + "' carries no irreducibility reason. It was placed outside the raster gate (place_image records one on every accepted placement).",
        'Remove the image and rebuild the content as editable objects, or re-place it through place_image with a specific raster_reason.',
        'Every retained image carries a specific irreducibility reason.');
    }
    if (!sifmIsTrue(tight)) {
      addFinding('raster-not-tight', 'hard', [rec.id],
        "Image '" + rec.id + "' has source_is_tightly_cropped = '" + tight + "'.",
        'Crop away every reconstructable border, label, arrow, legend, axis, title, and neighbouring image, then re-place it.',
        'Every image contains only its atomic visual field.');
    }
    if (!sifmIsTrue(atomic)) {
      addFinding('raster-not-atomic', 'hard', [rec.id],
        "Image '" + rec.id + "' has atomic_raster_unit = '" + atomic + "'.",
        'Split the source into one image per microscopy field, mask, heatmap, gel lane, or photograph and place each separately.',
        'Every retained image is one indivisible raster unit.');
    }
    if (!sifmIsFalse(reconstructable)) {
      addFinding('raster-contains-reconstructable-content', 'hard', [rec.id],
        "Image '" + rec.id + "' has contains_reconstructable_content = '" + reconstructable + "'.",
        'Rebuild the text, borders, arrows, legends, axes, tables, and regular plots inside it as editable Illustrator objects.',
        'No retained image contains a reconstructable drawing primitive.');
    }
    if (sifmTrim(decomposition).length < 8) {
      addFinding('raster-missing-decomposition-note', 'hard', [rec.id],
        "Image '" + rec.id + "' carries no useful decomposition note.",
        'State what was separated out and rebuilt as editable objects, or why no finer semantic split is possible.',
        'A reviewer can verify the atomic decomposition decision from the note alone.');
    }
    if (areaRatio > largeRasterRatio) {
      addFinding('large-raster-surface', 'warning', [rec.id],
        "Image '" + rec.id + "' covers " + (Math.round(areaRatio * 1000) / 10) + '% of the artboard, above the review threshold of ' + (largeRasterRatio * 100) + '%.',
        'Inspect the source at full resolution and split out any independent subimage or reconstructable overlay.',
        'The reviewer confirms the large image is still one atomic raster field.');
    }

    var compositeText = rec.id + ' ' + reason + ' ' + decomposition;
    if (SIFM_COMPOSITE_HINT.test(compositeText)) {
      addFinding('possible-composite-raster', 'hard', [rec.id],
        "The name, reason, or decomposition note of '" + rec.id + "' describes a composite raster: '" + sifmTrim(compositeText) + "'.",
        'Split each independent image, mask, heatmap, or error map into its own placement, and rebuild the headings, grid, borders, and legend as editable objects.',
        'No image name or audit note describes a grid, montage, stack, panel, comparison, matrix, or multiple-image region.');
    }
  }

  // ─── 4. connector geometry ───────────────────────────────────────────────

  // Objects a connector must not run through. Backdrops and large containers are
  // excluded: a connector crossing the panel it lives in is normal.
  var candidates = [];
  for (i = 0; i < vertices.length; i++) {
    rec = vertices[i];
    b = rec.bounds;
    if (SIFM_CONTAINER_NAME.test(rec.id)) continue;
    if (rec.kind === 'group') continue;
    if (rec.sifmType === 'panel' || rec.sifmType === 'container' || rec.sifmType === 'background') continue;
    // Illustrator has no arrowhead property, so add_connector draws arrowheads as
    // separate filled triangles at the shaft tip. They are part of the connector,
    // not obstacles in its way.
    if (rec.sifmType === 'arrowhead') continue;
    // A label that belongs to an edge is meant to sit on that edge. draw.io models
    // edge labels as child cells of the edge, so the reference implementation never
    // saw them as vertices; in Illustrator they must be separate objects, so the
    // exemption has to be explicit.
    if (rec.sifmType === 'edge-label') continue;
    if (b.width <= 2 || b.height <= 2) continue;
    if ((b.width * b.height) / abArea >= 0.18) continue;
    candidates.push(rec);
  }

  // Precompute routes and declared bindings once.
  for (i = 0; i < connectors.length; i++) {
    rec = connectors[i];
    rec.route = sifmPathRoute(rec.item, abRect);
    rec.sourceKey = sifmGet(rec.item, 'sifmSource');
    rec.targetKey = sifmGet(rec.item, 'sifmTarget');
    rec.sourceRec = rec.sourceKey ? sifmFindRecord(records, rec.sourceKey) : null;
    rec.targetRec = rec.targetKey ? sifmFindRecord(records, rec.targetKey) : null;
  }

  function isEndpointOf(conn, target) {
    return (conn.sourceRec && conn.sourceRec.id === target.id) ||
           (conn.targetRec && conn.targetRec.id === target.id);
  }

  for (i = 0; i < connectors.length; i++) {
    var conn = connectors[i];
    var route = conn.route;
    if (route.length < 2) {
      addFinding('connector-degenerate', 'hard', [conn.id],
        "Connector '" + conn.id + "' has fewer than two anchor points, so it draws no route.",
        'Recreate the connector with add_connector, or delete it.',
        'Every connector draws a route with at least two points.');
      continue;
    }

    // Arrowheads are stroke attributes and are not reliably readable from JSX,
    // so trust what add_connector recorded. Untagged ends are not checked.
    var hasStartArrow = sifmIsTrue(sifmGet(conn.item, 'sifmArrowStart'));
    var hasEndArrow = sifmIsTrue(sifmGet(conn.item, 'sifmArrowEnd'));

    var endpoints = [];
    if (hasStartArrow) endpoints.push({ label: 'start', point: route[0] });
    if (hasEndArrow) endpoints.push({ label: 'end', point: route[route.length - 1] });

    for (j = 0; j < endpoints.length; j++) {
      for (k = 0; k < candidates.length; k++) {
        var cand = candidates[k];
        if (cand.id === conn.id) continue;
        if (isEndpointOf(conn, cand)) continue;
        if (sifmInside(endpoints[j].point, cand.bounds, endpointClearance)) {
          addFinding('arrowhead-intrusion', 'hard', [conn.id, cand.id],
            "The " + endpoints[j].label + " arrowhead of '" + conn.id + "' at (" + sifmRound2(endpoints[j].point.x) + ',' + sifmRound2(endpoints[j].point.y) + ") lies inside '" + cand.id + "', which is not one of its endpoints.",
            'Re-run reflow_connectors so the arrow stops at its bound object boundary, or move the intruded object out of the connector lane.',
            'Every arrowhead touches its intended boundary without entering an unrelated object.');
          break;
        }
      }
    }

    for (k = 0; k < candidates.length; k++) {
      var through = candidates[k];
      if (through.id === conn.id) continue;
      if (isEndpointOf(conn, through)) continue;
      var intersects = false;
      for (j = 1; j < route.length && !intersects; j++) {
        if (sifmSegmentIntersectsRect(route[j - 1], route[j], through.bounds, endpointClearance)) {
          intersects = true;
        }
      }
      if (intersects) {
        addFinding('connector-path-through-object', 'hard', [conn.id, through.id],
          "The drawn route of '" + conn.id + "' passes through the interior of unrelated object '" + through.id + "'.",
          'Reroute the connector through a reserved lane using explicit waypoints, or move the obstructing object.',
          'No connector segment crosses the interior of an unrelated object.');
      }
    }

    // Declared binding vs drawn geometry — the failure mode Illustrator invites,
    // because a path does not follow the box it points at.
    if (conn.sourceKey && !conn.sourceRec) {
      addFinding('connector-binding-unresolved', 'hard', [conn.id],
        "Connector '" + conn.id + "' declares source '" + conn.sourceKey + "', which resolves to no object in the document.",
        'Rebind the connector to a live object, or delete it if its source was removed.',
        'Every connector binding resolves to a live object.');
    }
    if (conn.targetKey && !conn.targetRec) {
      addFinding('connector-binding-unresolved', 'hard', [conn.id],
        "Connector '" + conn.id + "' declares target '" + conn.targetKey + "', which resolves to no object in the document.",
        'Rebind the connector to a live object, or delete it if its target was removed.',
        'Every connector binding resolves to a live object.');
    }

    if (conn.sourceRec && conn.targetRec) {
      var sSite = sifmGet(conn.item, 'sifmSourceSite') || 'auto';
      var tSite = sifmGet(conn.item, 'sifmTargetSite') || 'auto';
      if (sSite === 'auto' || tSite === 'auto') {
        var auto = sifmAutoSites(conn.sourceRec.bounds, conn.targetRec.bounds);
        if (sSite === 'auto') sSite = auto[0];
        if (tSite === 'auto') tSite = auto[1];
      }
      var expectStart = sifmSitePoint(conn.sourceRec.bounds, sSite);
      var expectEnd = sifmSitePoint(conn.targetRec.bounds, tSite);
      var drawnStart = route[0];
      var drawnEnd = route[route.length - 1];
      var dStart = sifmHypot(drawnStart.x - expectStart.x, drawnStart.y - expectStart.y);
      var dEnd = sifmHypot(drawnEnd.x - expectEnd.x, drawnEnd.y - expectEnd.y);

      if (dStart > bindingTol || dEnd > bindingTol) {
        addFinding('connector-detached', 'hard', [conn.id, conn.sourceRec.id, conn.targetRec.id],
          "Connector '" + conn.id + "' is drawn from (" + sifmRound2(drawnStart.x) + ',' + sifmRound2(drawnStart.y) + ') to (' + sifmRound2(drawnEnd.x) + ',' + sifmRound2(drawnEnd.y) + '), but its declared binding to ' + "'" + conn.sourceRec.id + "'/'" + conn.targetRec.id + "' puts those at (" + sifmRound2(expectStart.x) + ',' + sifmRound2(expectStart.y) + ') and (' + sifmRound2(expectEnd.x) + ',' + sifmRound2(expectEnd.y) + '). Offsets: ' + sifmRound2(dStart) + ' pt / ' + sifmRound2(dEnd) + ' pt.',
          'Run reflow_connectors to re-solve the endpoints from the current bound-object geometry. Illustrator connectors do not follow their objects, so any move of a bound object requires a reflow.',
          'Every connector is drawn where its declared binding says it should be.');
      }
    }
  }

  // ─── 5. connector crossings ──────────────────────────────────────────────

  for (i = 0; i < connectors.length; i++) {
    var first = connectors[i];
    if (first.route.length < 2) continue;
    for (j = i + 1; j < connectors.length; j++) {
      var second = connectors[j];
      if (second.route.length < 2) continue;

      // Connectors that legitimately share an endpoint object meet, not cross.
      var shares = false;
      if (first.sourceKey && (first.sourceKey === second.sourceKey || first.sourceKey === second.targetKey)) shares = true;
      if (first.targetKey && (first.targetKey === second.sourceKey || first.targetKey === second.targetKey)) shares = true;
      if (shares) continue;

      var crossing = null;
      for (var fs = 1; fs < first.route.length && !crossing; fs++) {
        for (var ss = 1; ss < second.route.length && !crossing; ss++) {
          crossing = sifmStrictSegmentCrossing(
            first.route[fs - 1], first.route[fs],
            second.route[ss - 1], second.route[ss],
            endpointClearance);
        }
      }
      if (crossing) {
        addFinding('connector-crossing', 'hard', [first.id, second.id],
          "Unrelated connectors '" + first.id + "' and '" + second.id + "' cross near (" + sifmRound2(crossing.x) + ',' + sifmRound2(crossing.y) + ').',
          'Assign the two connectors separate routing lanes, or move the bound objects so the runs do not overlap, then reflow.',
          'Unrelated connector routes do not cross.');
      }
    }
  }

  // ─── 6. repeated series alignment ────────────────────────────────────────

  var seriesGroups = {};
  for (i = 0; i < records.length; i++) {
    rec = records[i];
    if (!rec.name) continue;
    var seriesKey = rec.name.replace(/[-_ ]\d+$/, '-*');
    if (seriesKey === rec.name) continue; // not a numbered series member
    var gk = '@' + seriesKey;
    if (seriesGroups[gk] === void 0) seriesGroups[gk] = [];
    seriesGroups[gk].push(rec);
  }

  for (var groupKey in seriesGroups) {
    if (!seriesGroups.hasOwnProperty(groupKey)) continue;
    var group = seriesGroups[groupKey];
    if (group.length < 3) continue; // two objects define no rhythm to break

    var centersX = [];
    var centersY = [];
    for (i = 0; i < group.length; i++) {
      centersX.push(group[i].bounds.x + group[i].bounds.width / 2);
      centersY.push(group[i].bounds.y + group[i].bounds.height / 2);
    }
    var minCX = centersX[0], maxCX = centersX[0], minCY = centersY[0], maxCY = centersY[0];
    for (i = 1; i < centersX.length; i++) {
      if (centersX[i] < minCX) minCX = centersX[i];
      if (centersX[i] > maxCX) maxCX = centersX[i];
      if (centersY[i] < minCY) minCY = centersY[i];
      if (centersY[i] > maxCY) maxCY = centersY[i];
    }
    // The axis with the larger spread is the axis the series runs along.
    var verticalSeries = (maxCY - minCY) >= (maxCX - minCX);

    // A repeated series is aligned if ANY of its cross-axis edges agree: columns in
    // a bar chart share a baseline, not their tops, and flagging that as
    // misalignment would be wrong. Take the best-aligned edge and judge on that.
    var groupIds = [];
    var groupBounds = [];
    for (i = 0; i < group.length; i++) {
      groupIds.push(group[i].id);
      groupBounds.push(group[i].bounds);
    }

    var bestFit = sifmBestCrossAxisSpread(groupBounds, verticalSeries);
    var crossSpread = bestFit.spread;

    if (crossSpread > alignTol) {
      addFinding('repeated-series-misalignment', 'hard', groupIds,
        "Repeated series '" + groupKey.substring(1) + "' runs " + (verticalSeries ? 'vertically' : 'horizontally') + ' but no cross-axis edge lines up: the best is the ' + bestFit.edge + ' edge, still spread over ' + sifmRound2(crossSpread) + ' pt, above the ' + alignTol + ' pt tolerance.',
        'Align the series members with align_objects on whichever edge the design shares (' + (verticalSeries ? 'left, right, or horizontal centre' : 'top, bottom, or vertical centre') + '), keeping the outermost members fixed so the planned outer bounds survive.',
        'At least one cross-axis edge of a repeated series is equal within the alignment tolerance.');
    }

    // Insertion-sort along the series axis (ES3: no stable Array.sort contract worth trusting here).
    var ordered = [];
    for (i = 0; i < group.length; i++) ordered.push(group[i]);
    for (i = 1; i < ordered.length; i++) {
      var held = ordered[i];
      var hv = verticalSeries ? held.bounds.y : held.bounds.x;
      j = i - 1;
      while (j >= 0 && (verticalSeries ? ordered[j].bounds.y : ordered[j].bounds.x) > hv) {
        ordered[j + 1] = ordered[j];
        j--;
      }
      ordered[j + 1] = held;
    }

    var gaps = [];
    for (i = 1; i < ordered.length; i++) {
      var prev = ordered[i - 1].bounds;
      var cur = ordered[i].bounds;
      gaps.push(verticalSeries ? (cur.y - (prev.y + prev.height)) : (cur.x - (prev.x + prev.width)));
    }
    if (gaps.length >= 2) {
      var gMin = gaps[0], gMax = gaps[0];
      for (i = 1; i < gaps.length; i++) {
        if (gaps[i] < gMin) gMin = gaps[i];
        if (gaps[i] > gMax) gMax = gaps[i];
      }
      if ((gMax - gMin) > 2 * alignTol) {
        var orderedIds = [];
        for (i = 0; i < ordered.length; i++) orderedIds.push(ordered[i].id);
        addFinding('repeated-series-unequal-spacing', 'warning', orderedIds,
          "Repeated series '" + groupKey.substring(1) + "' has gaps ranging from " + sifmRound2(gMin) + ' to ' + sifmRound2(gMax) + ' pt.',
          'Distribute the members evenly after pinning the first and last, or set exact coordinates.',
          'Repeated gaps differ by no more than twice the alignment tolerance.');
      }
    }
  }

  // ─── 7. trace signature ──────────────────────────────────────────────────
  //
  // A traced figure passes every check above — nothing is misaligned, there are
  // no connectors to cross, no live text to overflow, no declared rasters — while
  // being entirely non-editable. So the absence of findings is not evidence of
  // success unless we also check that the document was *built* rather than traced.

  var untaggedPaths = 0;
  var taggedObjects = 0;
  var heavyPaths = [];

  for (i = 0; i < records.length; i++) {
    rec = records[i];
    if (rec.sifmType) { taggedObjects++; continue; }
    if (rec.kind !== 'path' && rec.kind !== 'compound-path') continue;
    untaggedPaths++;
    if (rec.anchors > traceAnchorThreshold) {
      heavyPaths.push(rec);
    }
  }

  // Primary detector: a bulk drop of untagged geometry inside an untagged group,
  // which is precisely the footprint of Image Trace's expandTracing() or a paste.
  for (i = 0; i < records.length; i++) {
    rec = records[i];
    if (rec.kind !== 'group' || rec.sifmType) continue;
    var foreign = sifmUntaggedPathDescendants(rec.item);
    if (foreign >= traceGroupChildThreshold) {
      addFinding('trace-signature', 'hard', [rec.id],
        "Untagged group '" + rec.id + "' contains " + foreign + ' untagged paths (threshold ' + traceGroupChildThreshold + '). A bulk drop of untagged geometry in a single group is the footprint of Image Trace or of pasted vector art, not of figure construction.',
        'Delete the group and rebuild the region as named, semantically typed objects. Tracing preserves appearance and destroys the structure — the editable semantics — that this figure is supposed to have.',
        'No untagged group of bulk foreign geometry remains in the document.');
    }
  }

  for (i = 0; i < heavyPaths.length; i++) {
    rec = heavyPaths[i];
    addFinding('trace-signature', 'hard', [rec.id],
      "Untagged path '" + rec.id + "' carries " + rec.anchors + ' anchor points (threshold ' + traceAnchorThreshold + '). Paths this dense are produced by Image Trace or by pasted vector art, not by figure construction.',
      'Delete the traced artwork and rebuild the region as named, semantically typed objects. Tracing preserves appearance and destroys the structure this figure is supposed to have.',
      'No untagged high-anchor-count path remains in the document.');
  }

  if (declaredObjectCount >= 0 && untaggedPaths > Math.max(4, declaredObjectCount)) {
    addFinding('trace-signature', 'hard', ['(document)'],
      'The document holds ' + untaggedPaths + ' untagged paths, far above the declared inventory of ' + declaredObjectCount + ' object(s). Bulk untagged geometry indicates traced or pasted artwork rather than constructed figure objects.',
      'Reconcile the document against the draw log: delete artwork this session did not create, and rebuild those regions as named objects.',
      'The untagged path count is consistent with the declared draw log.');
  }

  if (taggedObjects === 0 && untaggedPaths >= 20) {
    addFinding('trace-signature', 'hard', ['(document)'],
      'No object in the document carries a semantic type, yet there are ' + untaggedPaths + ' untagged paths. Nothing here was built through this server, so none of it is structurally verifiable.',
      'Rebuild the figure with the create_* tools so every object carries a name and semantic type, instead of tracing or pasting the reference.',
      'Every figure object carries a semantic type assigned at creation.');
  }

  // ─── report ──────────────────────────────────────────────────────────────

  var hardCount = 0;
  var warnCount = 0;
  for (i = 0; i < findings.length; i++) {
    if (findings[i].severity === 'hard') hardCount++;
    else warnCount++;
  }

  return {
    backend: 'illustrator',
    artboard: {
      index: abIdx,
      count: artboardCount,
      width: sifmRound2(abW),
      height: sifmRound2(abH)
    },
    thresholds: {
      alignment_tolerance: alignTol,
      endpoint_clearance: endpointClearance,
      text_overflow_tolerance: textTol,
      large_raster_area_ratio: largeRasterRatio,
      trace_anchor_threshold: traceAnchorThreshold,
      trace_group_child_threshold: traceGroupChildThreshold,
      binding_tolerance: bindingTol
    },
    object_counts: {
      total: records.length,
      vertices: vertices.length,
      connectors: connectors.length,
      rasters: rasters.length,
      text: texts.length,
      tagged: taggedObjects,
      untagged_paths: untaggedPaths
    },
    picture_audit: pictureAudit,
    hard_failure_count: hardCount,
    warning_count: warnCount,
    findings_truncated: truncated,
    passed: hardCount === 0 && !truncated,
    findings: findings,
    reviewer_contract: 'This audit proves internal geometric correctness only; it cannot tell whether the figure resembles the reference. Every hard finding must be turned into named geometry, routing, text-fit, or decomposition operations, re-executed, re-exported, and audited again. Resemblance is judged separately by comparing the exported PNG against the reference crop.'
  };
}
