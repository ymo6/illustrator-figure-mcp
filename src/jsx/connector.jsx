// ─────────────────────────────────────────────────────────────────────────────
// connector.jsx — connector emulation for Illustrator.
//
// Illustrator has no connector primitive. An arrow is a PathItem, and it does not
// follow the box it points at: move the box and the arrow stays put, silently
// wrong. draw.io and PowerPoint both give you real edges; here the binding has to
// be emulated.
//
// The emulation has three parts:
//   1. the shaft   — a PathItem tagged sifmType=connector, carrying the binding
//                    (sifmSource / sifmTarget / sifmSourceSite / sifmTargetSite)
//   2. arrowheads  — filled triangles tagged sifmType=arrowhead with
//                    sifmConnector pointing back at the shaft's UUID. Illustrator
//                    exposes no arrowhead property to scripting, so they are drawn.
//   3. reflow      — re-solving endpoint geometry from current bound-object bounds
//
// The shaft always runs the full distance to the binding site, with the arrowhead
// overlaid at the tip rather than replacing the last segment. That keeps the drawn
// geometry equal to the declared binding, which is exactly what the auditor's
// connector-detached check compares.
//
// Requires common.jsx, sifm.jsx, and COLOR_HELPERS_JSX (applyStroke/createColor)
// to be in scope. ES3 only.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolve the endpoint pair for a binding.
 * @returns {Object} { start, end, sourceSite, targetSite } in web coordinates
 */
function sifmSolveConnector(sourceBounds, targetBounds, sourceSite, targetSite) {
  var sSite = String(sourceSite || 'auto').toLowerCase();
  var tSite = String(targetSite || 'auto').toLowerCase();

  if (sSite === 'auto' || tSite === 'auto') {
    var auto = sifmAutoSites(sourceBounds, targetBounds);
    if (sSite === 'auto') sSite = auto[0];
    if (tSite === 'auto') tSite = auto[1];
  }

  return {
    start: sifmSitePoint(sourceBounds, sSite),
    end: sifmSitePoint(targetBounds, tSite),
    sourceSite: sSite,
    targetSite: tSite
  };
}

/**
 * Build the polyline for a connector run.
 * @param {string} routing - "straight" | "orthogonal"
 * @returns {Array} points in web coordinates
 */
function sifmConnectorRoute(solved, routing, waypoints) {
  var pts = [];
  var i;

  // Explicit waypoints win: the caller is routing around something by hand.
  if (waypoints && waypoints.length) {
    pts.push(solved.start);
    for (i = 0; i < waypoints.length; i++) {
      pts.push({ x: Number(waypoints[i].x), y: Number(waypoints[i].y) });
    }
    pts.push(solved.end);
    return pts;
  }

  var mode = String(routing || 'straight').toLowerCase();
  // 'curved' is a two-anchor path whose shape comes from its direction handles,
  // so the route is the same pair of endpoints.
  if (mode !== 'orthogonal') {
    return [solved.start, solved.end];
  }

  // Elbow out along the axis the exit site faces, so the run leaves the object
  // perpendicular to its edge instead of cutting across a corner.
  var s = solved.start;
  var e = solved.end;
  var horizontalExit = (solved.sourceSite === 'left' || solved.sourceSite === 'right');

  if (horizontalExit) {
    var midX = (s.x + e.x) / 2;
    return [s, { x: midX, y: s.y }, { x: midX, y: e.y }, e];
  }
  var midY = (s.y + e.y) / 2;
  return [s, { x: s.x, y: midY }, { x: e.x, y: midY }, e];
}

/** Unit vector pointing out of a box through the named site. */
function sifmSiteOutward(site) {
  var s = String(site || 'center').toLowerCase();
  if (s === 'top') return { x: 0, y: -1 };
  if (s === 'bottom') return { x: 0, y: 1 };
  if (s === 'left') return { x: -1, y: 0 };
  if (s === 'right') return { x: 1, y: 0 };
  return { x: 0, y: 0 };
}

/**
 * Bezier control points for a curved run, leaving and arriving perpendicular to
 * the attachment edges. This is the shape pathway diagrams actually use: the run
 * leaves the source edge straight, bends, and arrives at the target edge straight,
 * so the arrowhead reads as pointing squarely into the box.
 */
function sifmCurveControls(start, end, sourceSite, targetSite, strength) {
  var dist = sifmHypot(end.x - start.x, end.y - start.y);
  var k = dist * (typeof strength === 'number' ? strength : 0.45);
  var so = sifmSiteOutward(sourceSite);
  var to = sifmSiteOutward(targetSite);
  return {
    c1: { x: start.x + so.x * k, y: start.y + so.y * k },
    c2: { x: end.x + to.x * k, y: end.y + to.y * k }
  };
}

/**
 * Turn a two-anchor path into a single cubic segment by setting the direction
 * handles. Illustrator's setEntirePath only makes corner points, so the curve has
 * to be applied afterwards.
 */
function sifmApplyCurve(shaft, start, end, controls, coordSystem, abRect) {
  var pts;
  try { pts = shaft.pathPoints; } catch (e) { return false; }
  if (!pts || pts.length < 2) return false;

  var aiA = webToAiPoint(start.x, start.y, coordSystem, abRect);
  var aiB = webToAiPoint(end.x, end.y, coordSystem, abRect);
  var aiC1 = webToAiPoint(controls.c1.x, controls.c1.y, coordSystem, abRect);
  var aiC2 = webToAiPoint(controls.c2.x, controls.c2.y, coordSystem, abRect);

  pts[0].anchor = aiA;
  pts[0].leftDirection = aiA;
  pts[0].rightDirection = aiC1;
  pts[1].anchor = aiB;
  pts[1].rightDirection = aiB;
  pts[1].leftDirection = aiC2;
  return true;
}

/** Convert a web-coordinate polyline to the [[x,y],...] document array setEntirePath wants. */
function sifmRouteToDocPath(route, coordSystem, abRect) {
  var out = [];
  for (var i = 0; i < route.length; i++) {
    var p = webToAiPoint(route[i].x, route[i].y, coordSystem, abRect);
    out.push([p[0], p[1]]);
  }
  return out;
}

/**
 * Draw one arrowhead: a filled triangle whose tip sits exactly on `tip`, pointing
 * away from `from`.
 *
 * @returns {PathItem} the triangle
 */
function sifmDrawArrowhead(layer, tip, from, size, coordSystem, abRect) {
  var dx = tip.x - from.x;
  var dy = tip.y - from.y;
  var len = sifmHypot(dx, dy);
  if (len < 1e-6) { dx = 1; dy = 0; len = 1; } // degenerate run — point right

  var ux = dx / len;
  var uy = dy / len;
  var width = Number(size) * 0.6;

  // Base centre, then the two base corners offset along the perpendicular.
  var baseX = tip.x - ux * Number(size);
  var baseY = tip.y - uy * Number(size);
  var left = { x: baseX - uy * width, y: baseY + ux * width };
  var right = { x: baseX + uy * width, y: baseY - ux * width };

  var tri = layer.pathItems.add();
  tri.setEntirePath(sifmRouteToDocPath([tip, left, right], coordSystem, abRect));
  tri.closed = true;
  tri.stroked = false;
  tri.filled = true;
  return tri;
}

/** Remove every arrowhead bound to this connector UUID. */
function sifmClearArrowheads(connUuid) {
  var doc = app.activeDocument;
  var items = doc.pathItems;
  // Iterate backwards: remove() mutates the collection.
  for (var i = items.length - 1; i >= 0; i--) {
    var it = items[i];
    if (sifmType(it) !== 'arrowhead') continue;
    if (sifmGet(it, 'sifmConnector') !== connUuid) continue;
    try { it.remove(); } catch (e) {}
  }
}

/**
 * (Re)draw the arrowheads for a connector so they match its current route.
 * Colour is taken from the shaft's stroke so the head never disagrees with the line.
 */
function sifmSyncArrowheads(shaft, connUuid, route, arrowStart, arrowEnd, size, coordSystem, abRect, tangents) {
  sifmClearArrowheads(connUuid);
  if (route.length < 2) return 0;

  var layer;
  try { layer = shaft.layer; } catch (e) { layer = app.activeDocument.activeLayer; }

  var strokeColor = null;
  try { if (shaft.stroked) strokeColor = shaft.strokeColor; } catch (e) {}

  var made = 0;
  // On a curve the chord is the wrong direction — take the tangent from the
  // adjacent control point so the head sits square to the arriving curve.
  var endFrom = (tangents && tangents.endFrom) ? tangents.endFrom : route[route.length - 2];
  var startFrom = (tangents && tangents.startFrom) ? tangents.startFrom : route[1];

  var heads = [];
  if (arrowEnd) heads.push({ tip: route[route.length - 1], from: endFrom, label: 'end' });
  if (arrowStart) heads.push({ tip: route[0], from: startFrom, label: 'start' });

  for (var i = 0; i < heads.length; i++) {
    var tri = sifmDrawArrowhead(layer, heads[i].tip, heads[i].from, size, coordSystem, abRect);
    if (strokeColor) {
      try { tri.fillColor = strokeColor; } catch (e) {}
    }
    // ensureUUID before setNoteMeta — the UUID must stay pinned to note[0..35].
    sifmTag(tri, 'arrowhead');
    sifmSetMeta(tri, 'sifmConnector', connUuid);
    try { tri.name = (shaft.name || connUuid) + '-arrow-' + heads[i].label; } catch (e) {}
    made++;
  }
  return made;
}

/**
 * Re-solve one connector's geometry from the current bounds of its bound objects
 * and rewrite the shaft plus its arrowheads.
 *
 * @returns {Object} per-connector reflow outcome
 */
function sifmReflowConnector(connRec, records, coordSystem, abRect) {
  var shaft = connRec.item;
  var sourceKey = sifmGet(shaft, 'sifmSource');
  var targetKey = sifmGet(shaft, 'sifmTarget');

  if (!sourceKey || !targetKey) {
    return { id: connRec.id, uuid: connRec.uuid, reflowed: false, reason: 'connector has no source/target binding' };
  }

  var sourceRec = sifmFindRecord(records, sourceKey);
  var targetRec = sifmFindRecord(records, targetKey);
  if (!sourceRec) {
    return { id: connRec.id, uuid: connRec.uuid, reflowed: false, reason: "source '" + sourceKey + "' does not resolve to any object" };
  }
  if (!targetRec) {
    return { id: connRec.id, uuid: connRec.uuid, reflowed: false, reason: "target '" + targetKey + "' does not resolve to any object" };
  }

  var before = sifmPathRoute(shaft, abRect);
  var solved = sifmSolveConnector(
    sourceRec.bounds, targetRec.bounds,
    sifmGet(shaft, 'sifmSourceSite') || 'auto',
    sifmGet(shaft, 'sifmTargetSite') || 'auto');

  var routing = sifmGet(shaft, 'sifmRouting') || 'straight';
  var route = sifmConnectorRoute(solved, routing, null);

  shaft.setEntirePath(sifmRouteToDocPath(route, coordSystem, abRect));

  var tangents = null;
  if (routing === 'curved' && route.length === 2) {
    var controls = sifmCurveControls(route[0], route[1], solved.sourceSite, solved.targetSite,
      Number(sifmGet(shaft, 'sifmCurvature') || 0.45));
    sifmApplyCurve(shaft, route[0], route[1], controls, coordSystem, abRect);
    tangents = { startFrom: controls.c1, endFrom: controls.c2 };
  }

  var arrowStart = sifmIsTrue(sifmGet(shaft, 'sifmArrowStart'));
  var arrowEnd = sifmIsTrue(sifmGet(shaft, 'sifmArrowEnd'));
  var size = Number(sifmGet(shaft, 'sifmArrowSize') || 8);
  sifmSyncArrowheads(shaft, connRec.uuid, route, arrowStart, arrowEnd, size, coordSystem, abRect, tangents);

  var moved = 0;
  if (before.length >= 2) {
    moved = Math.max(
      sifmHypot(before[0].x - route[0].x, before[0].y - route[0].y),
      sifmHypot(before[before.length - 1].x - route[route.length - 1].x,
                before[before.length - 1].y - route[route.length - 1].y));
  }

  return {
    id: connRec.id,
    uuid: connRec.uuid,
    reflowed: true,
    source: sourceRec.id,
    target: targetRec.id,
    source_site: solved.sourceSite,
    target_site: solved.targetSite,
    routing: routing,
    endpoint_shift_pt: sifmRound2(moved),
    route: route
  };
}
