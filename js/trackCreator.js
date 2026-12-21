/**
 * Track Creator — snap-to-path route building via the BRouter public routing
 * server, with an optional freehand "draw" mode for stretches BRouter can't
 * route (unmapped trails). Waypoints are tagged with the mode active when
 * they were placed, so a single track can mix snapped and drawn segments.
 */

const TrackCreator = (() => {
  const BROUTER_URL = 'https://brouter.de/brouter';
  const DEBOUNCE_MS = 400;
  const NS = 'http://www.topografix.com/GPX/1/1';

  const PROFILES = [
    { value: 'hiking-mountain', label: 'Hiking' },
    { value: 'trekking', label: 'Walking' },
    { value: 'fastbike', label: 'Cycling' },
    { value: 'mtb', label: 'Mountain bike' },
  ];

  let waypoints = [];
  let redoStack = [];
  let currentMode = 'snap';
  let profile = PROFILES[0].value;
  let lastGpxText = null;
  let routeCurrent = false; // lastGpxText reflects every placed point (not stale or failed)
  let lastPoints = null;
  let lastStats = null;
  let requestGen = 0;
  let debounceTimer = null;
  let onUpdate = null;

  function notify(status, error, warning) {
    if (!onUpdate) return;
    onUpdate({
      status,
      waypoints: getWaypoints(),
      points: lastPoints,
      stats: lastStats,
      error: error || null,
      warning: warning || null,
    });
  }

  function setOnUpdate(callback) {
    onUpdate = callback;
  }

  function getWaypoints() {
    return waypoints.slice();
  }

  function hasRoute() {
    return !!lastGpxText && routeCurrent;
  }

  function setMode(mode) {
    currentMode = mode === 'draw' ? 'draw' : 'snap';
  }

  function getMode() {
    return currentMode;
  }

  function canRedo() {
    return redoStack.length > 0;
  }

  function addWaypoint(lat, lon) {
    waypoints.push({ lat, lon, mode: currentMode });
    redoStack = [];
    scheduleRecompute();
  }

  function undoLast() {
    const wp = waypoints.pop();
    if (wp) redoStack.push(wp);
    scheduleRecompute();
  }

  function redoLast() {
    const wp = redoStack.pop();
    if (wp) waypoints.push(wp);
    scheduleRecompute();
  }

  function reset() {
    waypoints = [];
    redoStack = [];
    currentMode = 'snap';
    lastGpxText = null;
    routeCurrent = false;
    lastPoints = null;
    lastStats = null;
    requestGen++;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function setProfile(newProfile) {
    profile = newProfile;
    if (waypoints.length >= 2) scheduleRecompute();
  }

  function scheduleRecompute() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    if (waypoints.length < 2) {
      lastGpxText = null;
      lastPoints = null;
      lastStats = null;
      requestGen++;
      notify('idle');
      return;
    }

    // Until the recompute succeeds, the last built track is missing the latest change,
    // so it must not be saved (it would silently drop the newest points).
    routeCurrent = false;
    notify('pending');
    debounceTimer = setTimeout(recompute, DEBOUNCE_MS);
  }

  // Groups consecutive same-mode segments into runs. Each run boundary point
  // is shared with the adjacent run so the merged path stays continuous.
  function buildRuns(wps) {
    const runs = [];
    let current = null;
    for (let i = 1; i < wps.length; i++) {
      const segMode = wps[i].mode;
      if (!current || current.mode !== segMode) {
        if (current) runs.push(current);
        current = { mode: segMode, points: [wps[i - 1], wps[i]] };
      } else {
        current.points.push(wps[i]);
      }
    }
    if (current) runs.push(current);
    return runs;
  }

  async function processSnapRun(run) {
    const lonlats = run.points.map(w => `${w.lon},${w.lat}`).join('|');
    const url = `${BROUTER_URL}?lonlats=${encodeURIComponent(lonlats)}&profile=${encodeURIComponent(profile)}&alternativeidx=0&format=gpx`;

    let response;
    let text;
    try {
      response = await fetch(url);
      text = await response.text();
    } catch (err) {
      return { error: 'Network error contacting BRouter.' };
    }

    if (!response.ok || !/<gpx[\s>]/i.test(text)) {
      return { error: extractError(text) || 'BRouter could not find a route for these points.' };
    }

    let parsed;
    try {
      parsed = GPXParser.parse(text);
    } catch (err) {
      return { error: 'BRouter returned an unreadable response.' };
    }

    if (!parsed.points || parsed.points.length < 2) {
      return { error: 'BRouter could not find a route for these points.' };
    }

    return { points: parsed.points };
  }

  // ── Drawn (straight-line) stretches ──────────────────────────────────────────
  // Clicks are joined by straight lines with no data of their own, so each line is
  // filled with a point every DENSIFY_STEP_M and their heights come from the
  // Open-Meteo elevation API (Copernicus DEM, ~90 m grid). That gives drawn and
  // mixed routes a real elevation profile, gain and gradient, like snapped ones.

  const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';
  const ELEVATION_BATCH = 100;   // the API's maximum coordinates per request
  const DENSIFY_STEP_M = 25;
  const DENSIFY_MAX_POINTS = 2000; // per drawn stretch → at most 20 elevation requests
  const elevationCache = new Map(); // "lat,lon" (5 dp) → metres; survives recomputes

  /**
   * Points along the straight legs between clicks, every ~stepM metres (clicks kept).
   * The spacing widens on very long lines (e.g. clicks made while zoomed out to a
   * whole country) so a stretch never exceeds maxPoints.
   */
  function densify(points, stepM = DENSIFY_STEP_M, maxPoints = DENSIFY_MAX_POINTS) {
    let totalM = 0;
    for (let i = 1; i < points.length; i++) {
      totalM += GPXParser.haversine(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon) * 1000;
    }
    stepM = Math.max(stepM, totalM / maxPoints);
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const b = points[i];
      if (i > 0) {
        const a = points[i - 1];
        const n = Math.floor(GPXParser.haversine(a.lat, a.lon, b.lat, b.lon) * 1000 / stepM);
        for (let k = 1; k < n; k++) {
          const t = k / n;
          out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
        }
      }
      out.push({ lat: b.lat, lon: b.lon });
    }
    return out.map(p => ({ lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), ele: null, time: null }));
  }

  const elevKey = p => p.lat.toFixed(5) + ',' + p.lon.toFixed(5);

  // Fills p.ele from the cache, fetching only points not seen before.
  async function fillElevations(points) {
    const missing = [];
    const seen = new Set();
    for (const p of points) {
      const k = elevKey(p);
      if (!elevationCache.has(k) && !seen.has(k)) { seen.add(k); missing.push(p); }
    }
    for (let i = 0; i < missing.length; i += ELEVATION_BATCH) {
      const batch = missing.slice(i, i + ELEVATION_BATCH);
      const params = new URLSearchParams({
        latitude:  batch.map(p => p.lat.toFixed(5)).join(','),
        longitude: batch.map(p => p.lon.toFixed(5)).join(','),
      });
      const resp = await fetch(ELEVATION_URL + '?' + params);
      if (!resp.ok) throw new Error('Elevation service error ' + resp.status);
      const json = await resp.json();
      const eles = json.elevation || [];
      if (eles.length !== batch.length) throw new Error('Elevation service returned an unexpected response');
      batch.forEach((p, j) => { if (Number.isFinite(eles[j])) elevationCache.set(elevKey(p), eles[j]); });
    }
    for (const p of points) {
      const e = elevationCache.get(elevKey(p));
      p.ele = e === undefined ? null : e;
    }
  }

  /**
   * Moving average of elevation over ±halfWindowM metres (in place). The elevation
   * model is a ~90 m grid returned in whole metres, so points 25 m apart come back as
   * a staircase — several identical heights, then a jump — which reads as alternating
   * flat and very steep ground. Averaging over about one grid cell restores the slope.
   */
  function smoothElevations(points, halfWindowM = 50) {
    const n = points.length;
    if (n < 3) return points;
    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + GPXParser.haversine(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon) * 1000);
    const src = points.map(p => p.ele);
    let lo = 0, hi = 0, sum = 0, count = 0;
    for (let i = 0; i < n; i++) {
      while (hi < n && cum[hi] - cum[i] <= halfWindowM) { if (src[hi] !== null) { sum += src[hi]; count++; } hi++; }
      while (cum[i] - cum[lo] > halfWindowM) { if (src[lo] !== null) { sum -= src[lo]; count--; } lo++; }
      if (src[i] !== null && count) points[i].ele = Math.round(sum / count * 10) / 10;
    }
    return points;
  }

  async function processDrawRun(run) {
    const points = densify(run.points);
    try {
      await fillElevations(points);
      smoothElevations(points);
      return { points };
    } catch (err) {
      // Elevation is a bonus: keep the drawn line and say the profile is incomplete.
      return { points, warning: 'Drawn sections have no elevation (elevation service unavailable).' };
    }
  }

  function extractError(text) {
    const tagMatch = text.match(/<error[^>]*>([^<]*)<\/error>/i);
    if (tagMatch) return tagMatch[1].trim();
    const lineMatch = text.match(/^Error:?\s*(.+)$/im);
    if (lineMatch) return lineMatch[1].trim();
    return null;
  }

  function pointsToGpxString(points) {
    const trkpts = points.map(p => {
      const eleTag = (p.ele !== null && p.ele !== undefined) ? `<ele>${p.ele}</ele>` : '';
      return `<trkpt lat="${p.lat}" lon="${p.lon}">${eleTag}</trkpt>`;
    }).join('');
    return `<?xml version="1.0"?><gpx xmlns="${NS}" version="1.1"><trk><trkseg>${trkpts}</trkseg></trk></gpx>`;
  }

  async function recompute() {
    const gen = ++requestGen;
    const runs = buildRuns(waypoints);

    let results;
    try {
      results = await Promise.all(runs.map(run =>
        run.mode === 'draw' ? processDrawRun(run) : processSnapRun(run)
      ));
    } catch (err) {
      if (gen !== requestGen) return;
      notify('error', 'Error building track.');
      return;
    }

    if (gen !== requestGen) return;

    const failed = results.find(r => r.error);
    if (failed) {
      notify('error', failed.error);
      return;
    }

    let merged = [];
    results.forEach((r, idx) => {
      merged = merged.concat(idx === 0 ? r.points : r.points.slice(1));
    });

    const combinedGpx = pointsToGpxString(merged);

    let parsed;
    try {
      parsed = GPXParser.parse(combinedGpx);
    } catch (err) {
      notify('error', 'Could not build the combined track.');
      return;
    }

    if (!parsed.points || parsed.points.length < 2) {
      notify('error', 'Not enough points to build a track.');
      return;
    }

    lastGpxText = combinedGpx;
    routeCurrent = true;
    lastPoints = parsed.points;
    lastStats = parsed.stats;

    const warned = results.find(r => r.warning);
    notify('ok', null, warned ? warned.warning : null);
  }

  function getGpxText(name, description) {
    if (!hasRoute()) return null;

    const parser = new DOMParser();
    const doc = parser.parseFromString(lastGpxText, 'text/xml');

    const gpxEl = doc.getElementsByTagNameNS(NS, 'gpx')[0] || doc.getElementsByTagName('gpx')[0];

    let metaEl = doc.getElementsByTagNameNS(NS, 'metadata')[0]
              || doc.getElementsByTagName('metadata')[0];

    if (!metaEl) {
      metaEl = doc.createElementNS(NS, 'metadata');
      gpxEl.insertBefore(metaEl, gpxEl.firstChild);
    }

    setChildText(doc, metaEl, 'name', name);
    setChildText(doc, metaEl, 'desc', description);

    return new XMLSerializer().serializeToString(doc);
  }

  function setChildText(doc, parent, tag, value) {
    let el = parent.getElementsByTagNameNS(NS, tag)[0] || parent.getElementsByTagName(tag)[0];
    if (!value) {
      if (el) parent.removeChild(el);
      return;
    }
    if (!el) {
      el = doc.createElementNS(NS, tag);
      parent.appendChild(el);
    }
    el.textContent = value;
  }

  return {
    PROFILES,
    addWaypoint,
    undoLast,
    redoLast,
    canRedo,
    reset,
    setProfile,
    setMode,
    getMode,
    getWaypoints,
    getGpxText,
    hasRoute,
    setOnUpdate,
    densify, smoothElevations, // exposed for tests
  };
})();
