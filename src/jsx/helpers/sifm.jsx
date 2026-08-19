// ─────────────────────────────────────────────────────────────────────────────
// sifm.jsx — Scientific Illustrator For Illustrator: fork-specific helpers
//
// Loaded immediately after common.jsx by src/executor/jsx-runner.ts, so every
// function in common.jsx (ensureUUID, setNoteMeta, getNoteMeta, getBoundsWebCoord,
// getItemType, getTextKind, jsonStringify, ...) is already in scope here.
//
// Kept in a separate file from common.jsx on purpose: everything upstream lives
// in common.jsx, everything this fork adds lives here, so merging upstream is a
// clean fast-forward instead of a conflict.
//
// ExtendScript is ES3. No let/const, no arrow functions, no template literals,
// no Array.prototype.map/filter/forEach/indexOf, no Object.keys, no Math.hypot,
// no String.prototype.trim, no JSON, no Map/Set. Everything below is hand-rolled.
// ─────────────────────────────────────────────────────────────────────────────

// --- 文字列ユーティリティ / string utilities ---

function sifmTrim(s) {
  if (s === null || s === void 0) return '';
  return String(s).replace(/^[\s　]+/, '').replace(/[\s　]+$/, '');
}

function sifmRound2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function sifmIsTrue(v) {
  return String(v === null || v === void 0 ? '' : v).toLowerCase() === 'true';
}

function sifmIsFalse(v) {
  return String(v === null || v === void 0 ? '' : v).toLowerCase() === 'false';
}

// --- メタデータ / per-item metadata (stored in pageItem.note) ---

// note format (defined by common.jsx): "UUID::key=value::key=value"
// The UUID is pinned to the first 36 characters, so ensureUUID() MUST run before
// the first setNoteMeta() on a given item — otherwise the UUID lands mid-string
// and extractUUIDFromNote / findItemByUUID stop resolving it.

/**
 * Assign a UUID (if absent) and record the semantic type of a figure object.
 * This is the single choke point every creation tool routes through, which is
 * what makes the auditor able to tell "an object this server built" apart from
 * "an object Image Trace vomited into the document".
 *
 * @param {PageItem} item
 * @param {string} semanticType - e.g. "box", "label", "connector", "raster", "panel"
 * @returns {string} the item's UUID
 */
function sifmTag(item, semanticType) {
  var uuid = ensureUUID(item); // must precede setNoteMeta — see note above
  if (semanticType) {
    setNoteMeta(item, 'sifmType', semanticType);
  }
  return uuid;
}

/**
 * Write a metadata value safely.
 *
 * common.jsx encodes metadata as "::key=value::key=value", so a value containing
 * "::" would truncate on read (getNoteMeta stops at the next "::"). Free-text
 * values — raster_reason, decomposition_note — can absolutely contain it, so
 * collapse any run of colons to one and flatten newlines before storing.
 */
function sifmSetMeta(item, key, value) {
  var v = (value === null || value === void 0) ? '' : String(value);
  v = v.replace(/::+/g, ':').replace(/[\r\n\t]+/g, ' ');
  setNoteMeta(item, key, v);
}

/** Read one sifm metadata value off an item. Returns '' when absent. */
function sifmGet(item, key) {
  var note = '';
  try { note = item.note || ''; } catch (e) { return ''; }
  var v = getNoteMeta(note, key);
  return v === null || v === void 0 ? '' : String(v);
}

/** The declared semantic type, or '' for untagged (e.g. traced) artwork. */
function sifmType(item) {
  return sifmGet(item, 'sifmType');
}

/**
 * Semantic identity used in findings and in repeated-series grouping.
 * Illustrator has no draw.io-style cell id, so the object's name plays that
 * role; the UUID is the fallback so a finding always names something resolvable.
 */
function sifmSemanticId(item) {
  var n = '';
  try { n = sifmTrim(item.name || ''); } catch (e) { n = ''; }
  if (n) return n;
  var note = '';
  try { note = item.note || ''; } catch (e) { note = ''; }
  var uuid = extractUUIDFromNote(note);
  return uuid ? uuid : '(unnamed ' + getItemType(item) + ')';
}

/** A connector is a path carrying a declared binding, or explicitly typed. */
function sifmIsConnector(item) {
  if (sifmType(item) === 'connector') return true;
  return sifmGet(item, 'sifmSource') !== '' || sifmGet(item, 'sifmTarget') !== '';
}

function sifmIsRaster(item) {
  var tn = '';
  try { tn = item.typename; } catch (e) { return false; }
  return tn === 'PlacedItem' || tn === 'RasterItem';
}

// --- 幾何 / geometry ---

function sifmHypot(dx, dy) {
  return Math.sqrt(dx * dx + dy * dy);
}

/** Strictly inside rect, shrunk by margin on every side. */
function sifmInside(pt, rect, margin) {
  var m = Number(margin || 0);
  return pt.x > rect.x + m &&
         pt.x < rect.x + rect.width - m &&
         pt.y > rect.y + m &&
         pt.y < rect.y + rect.height - m;
}

/**
 * Liang–Barsky: does segment first→second touch the interior of rect
 * (inset on each side)? Ported from live-server.mjs segmentIntersectsRect.
 */
function sifmSegmentIntersectsRect(first, second, rect, inset) {
  var margin = Math.max(0, Number(inset || 0));
  // A rect thinner than the inset would collapse to nothing — drop the inset.
  if (rect.width <= 2 * margin || rect.height <= 2 * margin) margin = 0;

  var left = rect.x + margin;
  var right = rect.x + rect.width - margin;
  var top = rect.y + margin;
  var bottom = rect.y + rect.height - margin;

  if (first.x > left && first.x < right && first.y > top && first.y < bottom) return true;
  if (second.x > left && second.x < right && second.y > top && second.y < bottom) return true;

  var dx = second.x - first.x;
  var dy = second.y - first.y;
  var p = [-dx, dx, -dy, dy];
  var q = [first.x - left, right - first.x, first.y - top, bottom - first.y];
  var minimum = 0;
  var maximum = 1;

  for (var i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      // Parallel to this edge pair: outside the slab means no intersection.
      if (q[i] < 0) return false;
      continue;
    }
    var ratio = q[i] / p[i];
    if (p[i] < 0) minimum = Math.max(minimum, ratio);
    else maximum = Math.min(maximum, ratio);
    if (minimum > maximum) return false;
  }
  return maximum - minimum > 1e-6;
}

/**
 * Parametric segment/segment intersection that ignores crossings near either
 * endpoint (that is how legitimately-joined connectors meet). Returns the
 * crossing point or null. Ported from live-server.mjs strictSegmentCrossing.
 */
function sifmStrictSegmentCrossing(a1, a2, b1, b2, clearance) {
  var ax = a2.x - a1.x;
  var ay = a2.y - a1.y;
  var bx = b2.x - b1.x;
  var by = b2.y - b1.y;
  var denominator = ax * by - ay * bx;
  if (Math.abs(denominator) < 1e-9) return null; // parallel / degenerate

  var cx = b1.x - a1.x;
  var cy = b1.y - a1.y;
  var firstRatio = (cx * by - cy * bx) / denominator;
  var secondRatio = (cx * ay - cy * ax) / denominator;

  if (firstRatio <= 1e-6 || firstRatio >= 1 - 1e-6) return null;
  if (secondRatio <= 1e-6 || secondRatio >= 1 - 1e-6) return null;

  var firstLength = sifmHypot(ax, ay);
  var secondLength = sifmHypot(bx, by);
  var distanceFromEnds = Math.min(
    Math.min(firstRatio * firstLength, (1 - firstRatio) * firstLength),
    Math.min(secondRatio * secondLength, (1 - secondRatio) * secondLength)
  );
  if (distanceFromEnds <= Number(clearance || 0)) return null;

  return { x: a1.x + firstRatio * ax, y: a1.y + firstRatio * ay };
}

/** Convert a document-coordinate point (y-up) to artboard-relative web (y-down). */
function sifmAiPointToWeb(x, y, artboardRect) {
  if (!artboardRect) return { x: Number(x), y: -Number(y) };
  return { x: Number(x) - artboardRect[0], y: -(Number(y) - artboardRect[1]) };
}

/**
 * The polyline a connector actually draws, in web coordinates.
 * Illustrator has no connector primitive, so this reads the PathItem's anchor
 * points — the drawn truth, independent of any declared binding.
 */
function sifmPathRoute(item, artboardRect, samples) {
  var route = [];
  var pts;
  try { pts = item.pathPoints; } catch (e) { return route; }
  if (!pts || pts.length === 0) return route;

  var steps = Number(samples === void 0 ? 8 : samples);
  if (steps < 1) steps = 1;

  function near(p, q) {
    return Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  }

  try {
    route.push(sifmAiPointToWeb(pts[0].anchor[0], pts[0].anchor[1], artboardRect));
  } catch (e) { return route; }

  for (var i = 0; i + 1 < pts.length; i++) {
    var a0, r0, a1, l1;
    try {
      a0 = pts[i].anchor;   r0 = pts[i].rightDirection;
      a1 = pts[i + 1].anchor; l1 = pts[i + 1].leftDirection;
    } catch (e) { continue; }

    // A segment whose handles sit on their anchors is a straight line; anything
    // else is a real cubic and must be sampled, or the auditor would test a chord
    // that is not where the ink is.
    if (near(r0, a0) && near(l1, a1)) {
      route.push(sifmAiPointToWeb(a1[0], a1[1], artboardRect));
      continue;
    }

    for (var s = 1; s <= steps; s++) {
      var t = s / steps;
      var mt = 1 - t;
      var w0 = mt * mt * mt;
      var w1 = 3 * mt * mt * t;
      var w2 = 3 * mt * t * t;
      var w3 = t * t * t;
      var bx = w0 * a0[0] + w1 * r0[0] + w2 * l1[0] + w3 * a1[0];
      var by = w0 * a0[1] + w1 * r0[1] + w2 * l1[1] + w3 * a1[1];
      route.push(sifmAiPointToWeb(bx, by, artboardRect));
    }
  }
  return route;
}

/** Total anchor points, recursing through compound paths and groups. */
function sifmAnchorCount(item) {
  var tn = '';
  try { tn = item.typename; } catch (e) { return 0; }
  var total = 0;
  var i;
  if (tn === 'PathItem') {
    try { total = item.pathPoints.length; } catch (e) { total = 0; }
    return total;
  }
  if (tn === 'CompoundPathItem') {
    try {
      for (i = 0; i < item.pathItems.length; i++) {
        total += item.pathItems[i].pathPoints.length;
      }
    } catch (e) {}
    return total;
  }
  if (tn === 'GroupItem') {
    try {
      for (i = 0; i < item.pageItems.length; i++) {
        total += sifmAnchorCount(item.pageItems[i]);
      }
    } catch (e) {}
    return total;
  }
  return 0;
}

/**
 * Count untagged path descendants of a group.
 *
 * This is the sharpest available trace signature. Image Trace's expandTracing()
 * drops a single untagged GroupItem holding a pile of untagged paths, and a pasted
 * vector figure looks the same. Anchor-point density alone does not catch it: a
 * traced *diagram* yields many simple paths, not a few dense ones.
 *
 * Note layer.pageItems and group.pageItems return direct children only (unlike
 * doc.pageItems, which is recursive), so this recurses explicitly.
 */
function sifmUntaggedPathDescendants(item) {
  var kids;
  try { kids = item.pageItems; } catch (e) { return 0; }
  var count = 0;
  for (var i = 0; i < kids.length; i++) {
    var k = kids[i];
    var tn = '';
    try { tn = k.typename; } catch (e) { continue; }
    if (tn === 'GroupItem') {
      count += sifmUntaggedPathDescendants(k);
      continue;
    }
    if (tn !== 'PathItem' && tn !== 'CompoundPathItem') continue;
    if (sifmType(k)) continue; // built through this server — not foreign geometry
    count++;
  }
  return count;
}

// --- テキストあふれ検出 / text overflow detection ---

/**
 * Illustrator exposes no `overset` property (InDesign does). Detect overset area
 * text by comparing the characters the frame contains against the characters the
 * frame actually lays out into lines: `lines` only covers what is rendered, so a
 * shortfall beyond the line-break count is hidden, clipped text.
 *
 * @returns {Object|null} { total, rendered, hidden } when overset, else null
 */
function sifmAreaTextOverset(tf, tolerance) {
  if (getTextKind(tf) !== 'area') return null;

  var total = 0;
  var rendered = 0;
  var contents = '';
  try {
    total = tf.characters.length;
    contents = tf.contents || '';
    for (var i = 0; i < tf.lines.length; i++) {
      rendered += tf.lines[i].characters.length;
    }
  } catch (e) {
    return null; // unreadable frame — not our call to fail it
  }

  // `lines` splits on hard breaks, so the break characters themselves are never
  // counted as rendered. Credit them back before judging the shortfall.
  var breaks = 0;
  for (var j = 0; j < contents.length; j++) {
    var c = contents.charAt(j);
    if (c === '\r' || c === '\n') breaks++;
  }

  var hidden = total - rendered - breaks;
  if (hidden > Number(tolerance === void 0 ? 0 : tolerance)) {
    return { total: total, rendered: rendered, hidden: hidden };
  }
  return null;
}

// --- 収集 / document collection ---

/**
 * One flat pass over the document.
 *
 * `doc.pageItems` is already the recursive collection of every page item, so a
 * single loop visits group children too without the double-counting a manual
 * recursion over layer.pageItems would produce.
 *
 * @param {Array} artboardRect
 * @param {Object} opts - { includeHidden, includeGuides }
 * @returns {Array} records: { item, id, uuid, kind, sifmType, bounds, hidden, locked, anchors, parentType, layerName }
 */
function sifmCollect(artboardRect, opts) {
  opts = opts || {};
  var doc = app.activeDocument;
  var out = [];

  // Illustrator snapshots pageItems within a single script run: objects created
  // earlier in THIS execution are otherwise invisible here. That only bites when
  // drawing and auditing in one round trip (draw_sequence with audit_after), which
  // is exactly the call the loop depends on. redraw() commits pending changes.
  if (!opts.skipRedraw) {
    try { app.redraw(); } catch (e) {}
  }
  try { invalidateArtboardCache(); } catch (e) {}

  var items = doc.pageItems;

  for (var i = 0; i < items.length; i++) {
    var it = items[i];

    var hidden = false;
    var locked = false;
    var isGuide = false;
    try { hidden = it.hidden === true; } catch (e) {}
    try { locked = it.locked === true; } catch (e) {}
    try { isGuide = it.guides === true; } catch (e) {}

    // Guides are construction aids, never part of the rendered figure.
    if (isGuide && !opts.includeGuides) continue;
    // Hidden artwork cannot be visually wrong in the export.
    if (hidden && !opts.includeHidden) continue;

    var bounds = null;
    try { bounds = getBoundsWebCoord(it, artboardRect); } catch (e) { bounds = null; }
    if (!bounds) continue;

    var parentType = '';
    try { parentType = it.parent.typename || ''; } catch (e) {}

    // The author-assigned name, empty when never set. Distinct from `id`, which
    // falls back to the UUID so a finding can always name something resolvable.
    var rawName = '';
    try { rawName = sifmTrim(it.name || ''); } catch (e) { rawName = ''; }

    // Open paths (lines, connectors) legitimately have a zero-extent axis; closed
    // shapes do not. Non-path items are treated as closed.
    var closed = true;
    try {
      if (it.typename === 'PathItem') closed = it.closed === true;
    } catch (e) { closed = true; }

    out.push({
      item: it,
      id: sifmSemanticId(it),
      name: rawName,
      closed: closed,
      uuid: extractUUIDFromNote((function () { try { return it.note || ''; } catch (e) { return ''; } })()),
      kind: getItemType(it),
      sifmType: sifmType(it),
      isConnector: sifmIsConnector(it),
      isRaster: sifmIsRaster(it),
      bounds: bounds,
      hidden: hidden,
      locked: locked,
      anchors: sifmAnchorCount(it),
      parentType: parentType,
      layerName: getParentLayerName(it)
    });
  }
  return out;
}

/** Find a collected record by semantic name first, then UUID. */
function sifmFindRecord(records, key) {
  var k = sifmTrim(key);
  if (!k) return null;
  var i;
  for (i = 0; i < records.length; i++) {
    if (records[i].id === k) return records[i];
  }
  for (i = 0; i < records.length; i++) {
    if (records[i].uuid === k) return records[i];
  }
  return null;
}

/**
 * Which cross-axis edge of a repeated series lines up best, and by how much.
 *
 * A series is aligned if ANY shared edge agrees: bar-chart columns share a
 * baseline rather than their tops, so judging only the leading edge would flag
 * every histogram as misaligned.
 *
 * @param {Array} boundsList - web-coordinate bounds
 * @param {boolean} verticalSeries - true when the series runs top-to-bottom
 * @returns {Object} { edge: 'top'|'bottom'|'centre'|'left'|'right', spread: Number }
 */
function sifmBestCrossAxisSpread(boundsList, verticalSeries) {
  var names = verticalSeries ? ['left', 'right', 'centre'] : ['top', 'bottom', 'centre'];
  var mins = [null, null, null];
  var maxs = [null, null, null];

  for (var i = 0; i < boundsList.length; i++) {
    var b = boundsList[i];
    var vals = verticalSeries
      ? [b.x, b.x + b.width, b.x + b.width / 2]
      : [b.y, b.y + b.height, b.y + b.height / 2];
    for (var k = 0; k < 3; k++) {
      if (mins[k] === null || vals[k] < mins[k]) mins[k] = vals[k];
      if (maxs[k] === null || vals[k] > maxs[k]) maxs[k] = vals[k];
    }
  }

  if (mins[0] === null) return { edge: names[0], spread: 0 };

  var best = 0;
  var spread = maxs[0] - mins[0];
  for (var j = 1; j < 3; j++) {
    var s = maxs[j] - mins[j];
    if (s < spread) { spread = s; best = j; }
  }
  return { edge: names[best], spread: spread };
}

/** Anchor point on a rect for a named site: center|top|bottom|left|right. */
function sifmSitePoint(bounds, site) {
  var s = String(site || 'center').toLowerCase();
  var cx = bounds.x + bounds.width / 2;
  var cy = bounds.y + bounds.height / 2;
  if (s === 'top') return { x: cx, y: bounds.y };
  if (s === 'bottom') return { x: cx, y: bounds.y + bounds.height };
  if (s === 'left') return { x: bounds.x, y: cy };
  if (s === 'right') return { x: bounds.x + bounds.width, y: cy };
  return { x: cx, y: cy };
}

/**
 * Choose the pair of facing sites for a source→target run, so a connector
 * leaves the side actually pointing at its target.
 * @returns {Array} [sourceSite, targetSite]
 */
function sifmAutoSites(sourceBounds, targetBounds) {
  var sx = sourceBounds.x + sourceBounds.width / 2;
  var sy = sourceBounds.y + sourceBounds.height / 2;
  var tx = targetBounds.x + targetBounds.width / 2;
  var ty = targetBounds.y + targetBounds.height / 2;
  var dx = tx - sx;
  var dy = ty - sy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  }
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}
