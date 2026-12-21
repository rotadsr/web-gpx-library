/**
 * Terrain — what kind of ground a route covers, from OpenStreetMap.
 *
 * For a parsed route it asks Overpass for the paths/roads, fords and streams in a
 * narrow corridor around the track, matches every stretch of the track to the
 * nearest mapped way, and reports:
 *   - distance by surface category (paved, gravel, dirt track, trail, rocky/alpine…)
 *   - the hardest hiking grade (sac_scale) on the route
 *   - water crossings (mapped fords, and streams crossed with no bridge mapped)
 *   - access restrictions and seasonal/conditional closures tagged on the ways used
 * River flow at the crossings comes from the Open-Meteo Flood API (GloFAS model).
 *
 * This is mapped data, not live conditions: it can be incomplete or out of date.
 * The pure parts (classifyWay, analyze, summarizeFlow) take no network or DOM, so
 * they are unit-tested in tests/cases.js.
 */

const Terrain = (() => {

  // ── Categories ───────────────────────────────────────────────────────────────

  const CATEGORIES = {
    paved:   { label: 'Paved road',        color: '#64748b' },
    gravel:  { label: 'Gravel / compacted', color: '#d97706' },
    dirt:    { label: 'Dirt track',         color: '#92400e' },
    trail:   { label: 'Trail',              color: '#16a34a' },
    alpine:  { label: 'Rocky / alpine',     color: '#dc2626' },
    unknown: { label: 'Not mapped',         color: '#cbd5e1' },
  };
  const CATEGORY_ORDER = ['paved', 'gravel', 'dirt', 'trail', 'alpine', 'unknown'];

  const SAC_SCALE = {
    hiking:                    { grade: 1, label: 'T1 · hiking' },
    mountain_hiking:           { grade: 2, label: 'T2 · mountain hiking' },
    demanding_mountain_hiking: { grade: 3, label: 'T3 · demanding mountain hiking' },
    alpine_hiking:             { grade: 4, label: 'T4 · alpine hiking' },
    demanding_alpine_hiking:   { grade: 5, label: 'T5 · demanding alpine hiking' },
    difficult_alpine_hiking:   { grade: 6, label: 'T6 · difficult alpine hiking' },
  };

  const PAVED   = new Set(['asphalt', 'concrete', 'concrete:plates', 'concrete:lanes', 'paved', 'paving_stones',
                           'sett', 'cobblestone', 'unhewn_cobblestone', 'chipseal', 'metal', 'bricks']);
  const GRAVEL  = new Set(['gravel', 'fine_gravel', 'compacted', 'pebblestone', 'unpaved', 'grass_paver']);
  const DIRT    = new Set(['dirt', 'ground', 'earth', 'mud', 'grass', 'sand', 'woodchips', 'soil']);
  const ROCK    = new Set(['rock', 'stone', 'scree', 'bare_rock', 'boulders']);
  const ROADS   = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
                           'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link',
                           'secondary_link', 'tertiary_link', 'pedestrian', 'cycleway', 'busway', 'road']);
  const PATHS   = new Set(['path', 'footway', 'bridleway', 'steps', 'corridor']);

  /** Surface category for a way's OSM tags. */
  function classifyWay(tags) {
    const t = tags || {};
    const sac = SAC_SCALE[t.sac_scale];
    if (t.highway === 'via_ferrata' || (sac && sac.grade >= 4) || ROCK.has(t.surface)) return 'alpine';
    if (PAVED.has(t.surface)) return 'paved';
    if (GRAVEL.has(t.surface)) return 'gravel';
    if (DIRT.has(t.surface)) return t.highway === 'track' || ROADS.has(t.highway) ? 'dirt' : 'trail';
    if (t.highway === 'track') {
      if (t.tracktype === 'grade1') return 'paved';
      if (t.tracktype === 'grade2') return 'gravel';
      return 'dirt'; // grade3–5, or no grade: assume an unsurfaced track
    }
    if (ROADS.has(t.highway)) return 'paved'; // roads without a surface tag are nearly always paved
    if (PATHS.has(t.highway)) return 'trail';
    return 'unknown';
  }

  // ── Geometry (local equirectangular metres — fine at route scale) ────────────

  const M_PER_DEG = 111320;
  function project(lat, lon, lat0) {
    return { x: lon * M_PER_DEG * Math.cos(lat0 * Math.PI / 180), y: lat * M_PER_DEG };
  }
  function distToSegment(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = a.x + t * dx, cy = a.y + t * dy;
    return Math.hypot(p.x - cx, p.y - cy);
  }
  // Intersection point of segments ab and cd, or null.
  function segmentIntersection(a, b, c, d) {
    const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: d.x - c.x, y: d.y - c.y };
    const den = r.x * s.y - r.y * s.x;
    if (!den) return null;
    const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
    const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return { t, x: a.x + t * r.x, y: a.y + t * r.y };
  }

  // Grid index of way segments so each track sample only checks nearby ones.
  const CELL_M = 100;
  function buildSegmentIndex(ways) {
    const grid = new Map();
    const key = (cx, cy) => cx + ',' + cy;
    ways.forEach((way, wi) => {
      for (let i = 1; i < way.pts.length; i++) {
        const a = way.pts[i - 1], b = way.pts[i];
        const x0 = Math.floor(Math.min(a.x, b.x) / CELL_M), x1 = Math.floor(Math.max(a.x, b.x) / CELL_M);
        const y0 = Math.floor(Math.min(a.y, b.y) / CELL_M), y1 = Math.floor(Math.max(a.y, b.y) / CELL_M);
        for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
          const k = key(cx, cy);
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push([wi, i]);
        }
      }
    });
    return {
      nearest(p, maxM) {
        const cx = Math.floor(p.x / CELL_M), cy = Math.floor(p.y / CELL_M);
        let best = null, bestD = maxM;
        const seen = new Set();
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          for (const [wi, i] of grid.get(key(cx + dx, cy + dy)) || []) {
            const id = wi + ':' + i;
            if (seen.has(id)) continue;
            seen.add(id);
            const d = distToSegment(p, ways[wi].pts[i - 1], ways[wi].pts[i]);
            if (d <= bestD) { bestD = d; best = wi; }
          }
        }
        return best === null ? null : { wayIndex: best, dist: bestD };
      },
    };
  }

  // ── Overpass ─────────────────────────────────────────────────────────────────

  // Main server first. The mirrors are a fallback only: they're sometimes down, and
  // may answer 200 with an HTML error page, so every reply is checked for real JSON.
  // The main server's 502/504s usually clear within seconds, so it gets three tries
  // with growing waits before the mirrors (which have often been down themselves).
  const OVERPASS_TRIES = [
    { url: 'https://overpass-api.de/api/interpreter', waitMs: 0 },
    { url: 'https://overpass-api.de/api/interpreter', waitMs: 4000 },
    { url: 'https://overpass-api.de/api/interpreter', waitMs: 12000 },
    { url: 'https://overpass.kumi.systems/api/interpreter', waitMs: 0 },
    { url: 'https://overpass.private.coffee/api/interpreter', waitMs: 0 },
  ];
  const MATCH_RADIUS_M = 30;   // a track point this close to a way is "on" it
  const POI_RADIUS_M = 200;    // water, huts and peaks are listed up to this far off the track
  const SAMPLE_STEP_KM = 0.02; // classify the track every 20 m

  // Evenly spaced points along the track for the corridor query (≤ maxPts).
  function corridorPoints(points, cumKm, maxPts = 400) {
    const total = cumKm[cumKm.length - 1] || 0;
    const stepKm = Math.max(0.05, total / maxPts);
    const out = [points[0]];
    let next = stepKm;
    for (let i = 1; i < points.length; i++) {
      if (cumKm[i] >= next) { out.push(points[i]); next = cumKm[i] + stepKm; }
    }
    if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
    return { pts: out, stepKm };
  }

  function buildQuery(points, cumKm) {
    const { pts, stepKm } = corridorPoints(points, cumKm);
    // Straight lines between sparse samples cut corners on a winding track, so widen
    // the corridor with the sample spacing (matching itself still uses MATCH_RADIUS_M).
    const radius = Math.round(Math.max(MATCH_RADIUS_M + 10, stepKm * 1000 * 0.35));
    const line = pts.map(p => p.lat.toFixed(5) + ',' + p.lon.toFixed(5)).join(',');
    const a = `around:${radius},${line}`;
    const p = `around:${Math.max(POI_RADIUS_M, radius)},${line}`; // points of interest: a wider corridor
    return `[out:json][timeout:90];` +
      `(way(${a})[highway];)->.w;.w out tags geom;` +
      `(node(${a})[ford];way(${a})[waterway~"^(river|stream|canal|brook)$"];);out tags geom;` +
      `(node(${p})[amenity~"^(drinking_water|water_point|shelter)$"];node(${p})[natural~"^(spring|peak)$"];` +
      `nwr(${p})[tourism~"^(alpine_hut|wilderness_hut)$"];);out center tags;`;
  }

  async function fetchOverpass(query) {
    let lastErr = null;
    for (const { url, waitMs } of OVERPASS_TRIES) {
      if (waitMs) await new Promise(r => setTimeout(r, waitMs));
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
        });
        if (!resp.ok) throw new Error('Overpass error ' + resp.status);
        const text = await resp.text();
        let json;
        try { json = JSON.parse(text); } catch (_) { throw new Error('Overpass returned an error page'); }
        if (!Array.isArray(json.elements)) throw new Error('Overpass returned no data');
        if (json.remark && /runtime error|timed out/i.test(json.remark)) throw new Error('Overpass: ' + json.remark);
        return json.elements;
      } catch (err) {
        lastErr = err;
      }
    }
    // Fixed message (translatable) + technical detail kept apart.
    const err = new Error('the OpenStreetMap servers are busy');
    err.detail = (lastErr && lastErr.message) || 'unavailable';
    throw err;
  }

  // ── Analysis (pure) ──────────────────────────────────────────────────────────

  const RESTRICTION_KEYS = ['access', 'foot', 'bicycle', 'horse', 'motor_vehicle', 'vehicle'];
  const BLOCKED = new Set(['no', 'private']);

  // What, if anything, a way's tags say about being closed or restricted.
  function restrictionsOf(tags) {
    const out = [];
    if (tags.highway === 'construction') {
      out.push({ kind: 'construction', text: 'Under construction' + (tags.construction ? ` (${tags.construction})` : '') });
    }
    const blocked = RESTRICTION_KEYS.filter(k => BLOCKED.has(tags[k])).map(k => `${k}=${tags[k]}`);
    if (blocked.length) {
      // e.g. a forest track closed to cars but open on foot: say both, let the user judge.
      const allowed = RESTRICTION_KEYS.filter(k => tags[k] && !BLOCKED.has(tags[k]) && k !== 'access')
        .map(k => `${k}=${tags[k]}`);
      out.push({ kind: 'access', text: blocked.join(', ') + (allowed.length ? ` (${allowed.join(', ')})` : '') });
    }
    for (const k of RESTRICTION_KEYS) {
      if (tags[k + ':conditional']) out.push({ kind: 'seasonal', text: `${k}: ${tags[k + ':conditional']}` });
    }
    if (tags.seasonal && tags.seasonal !== 'no') out.push({ kind: 'seasonal', text: `seasonal: ${tags.seasonal}` });
    if (tags.opening_hours) out.push({ kind: 'seasonal', text: `opening hours: ${tags.opening_hours}` });
    return out;
  }

  /**
   * @param points   parsed track points [{lat, lon}]
   * @param cumKm    cumulative distance (km) per point, from GPXParser stats
   * @param elements Overpass elements (ways with tags+geometry, ford nodes)
   */
  function analyze(points, cumKm, elements) {
    const totalKm = cumKm[cumKm.length - 1] || 0;
    const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
    const proj = (lat, lon) => project(lat, lon, lat0);

    const highways = [], waterways = [], fordNodes = [];
    for (const el of elements) {
      const tags = el.tags || {};
      if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length > 1) {
        const pts = el.geometry.map(g => proj(g.lat, g.lon));
        if (tags.highway) highways.push({ tags, pts, category: classifyWay(tags) });
        else if (tags.waterway) waterways.push({ tags, pts });
      } else if (el.type === 'node' && tags.ford && tags.ford !== 'no') {
        fordNodes.push({ tags, lat: el.lat, lon: el.lon, p: proj(el.lat, el.lon) });
      }
    }
    const index = buildSegmentIndex(highways);
    const trackXY = points.map(p => proj(p.lat, p.lon));

    // Point on the track at a given distance (interpolated), in lat/lon and metres.
    let seg = 1;
    function pointAtKm(km) {
      while (seg < cumKm.length - 1 && cumKm[seg] < km) seg++;
      while (seg > 1 && cumKm[seg - 1] > km) seg--;
      const a = points[seg - 1], b = points[seg];
      const span = cumKm[seg] - cumKm[seg - 1];
      const t = span > 0 ? Math.min(1, Math.max(0, (km - cumKm[seg - 1]) / span)) : 0;
      const lat = a.lat + (b.lat - a.lat) * t, lon = a.lon + (b.lon - a.lon) * t;
      return { lat, lon, p: proj(lat, lon) };
    }

    // Classify the track every SAMPLE_STEP_KM and merge equal neighbours into runs.
    const runs = [];
    const wayKm = new Map(); // wayIndex → km of the route on it
    // km per road surface, road type and hiking grade (for the ℹ️ route card).
    const surfaceKm = {}, typeKm = {}, sacKm = {};
    const add = (obj, k, v) => { if (k) obj[k] = (obj[k] || 0) + v; };
    let hardest = null;
    const steps = Math.max(1, Math.ceil(totalKm / SAMPLE_STEP_KM));
    for (let s = 0; s < steps; s++) {
      const fromKm = s * totalKm / steps, toKm = (s + 1) * totalKm / steps;
      const mid = pointAtKm((fromKm + toKm) / 2);
      const hit = index.nearest(mid.p, MATCH_RADIUS_M);
      const category = hit ? highways[hit.wayIndex].category : 'unknown';
      const g = RouteInfo.groupsOf(hit ? highways[hit.wayIndex].tags : null);
      add(surfaceKm, g.surface, toKm - fromKm);
      add(typeKm, g.type, toKm - fromKm);
      add(sacKm, g.sac, toKm - fromKm);
      if (hit) {
        wayKm.set(hit.wayIndex, (wayKm.get(hit.wayIndex) || 0) + (toKm - fromKm));
        const sac = SAC_SCALE[highways[hit.wayIndex].tags.sac_scale];
        if (sac && (!hardest || sac.grade > hardest.grade)) hardest = { ...sac, km: fromKm };
      }
      const last = runs[runs.length - 1];
      if (last && last.category === category) last.toKm = toKm;
      else runs.push({ category, fromKm, toKm });
    }

    // Fold slivers (< 50 m, e.g. a junction brushed past) into the stretch before
    // them, so the breakdown and the map aren't speckled with noise.
    for (let i = 1; i < runs.length; i++) {
      if (runs[i].toKm - runs[i].fromKm < 0.05 && runs.length > 1) {
        runs[i - 1].toKm = runs[i].toKm;
        runs.splice(i, 1);
        if (runs[i] && runs[i].category === runs[i - 1].category) { runs[i - 1].toKm = runs[i].toKm; runs.splice(i, 1); }
        i--;
      }
    }

    const totals = {};
    CATEGORY_ORDER.forEach(c => { totals[c] = 0; });
    runs.forEach(r => { totals[r.category] += r.toKm - r.fromKm; });

    // Restrictions on ways the route actually follows (≥ 40 m, so a way merely
    // crossed or brushed past doesn't count).
    const restrictions = [];
    const seenRestr = new Set();
    for (const [wi, km] of wayKm) {
      if (km < 0.04) continue;
      const tags = highways[wi].tags;
      for (const r of restrictionsOf(tags)) {
        const id = r.kind + '|' + r.text + '|' + (tags.name || '');
        if (seenRestr.has(id)) continue;
        seenRestr.add(id);
        const where = firstKmOnWay(wi);
        restrictions.push({ ...r, name: tags.name || null, km: where.km, lat: where.lat, lon: where.lon });
      }
    }
    function firstKmOnWay(wi) {
      for (let i = 0; i < points.length; i++) {
        const hit = index.nearest(trackXY[i], MATCH_RADIUS_M);
        if (hit && hit.wayIndex === wi) return { km: cumKm[i], lat: points[i].lat, lon: points[i].lon };
      }
      return { km: 0, lat: points[0].lat, lon: points[0].lon };
    }
    restrictions.sort((a, b) => a.km - b.km);

    // Water crossings: fords on or next to the track, and streams the track crosses
    // where no bridge, tunnel or culvert is mapped.
    const crossings = [];
    const addCrossing = c => {
      if (crossings.some(o => Math.abs(o.km - c.km) < 0.05)) return; // same crossing, mapped twice
      crossings.push(c);
    };
    for (const f of fordNodes) {
      let best = null, bestD = MATCH_RADIUS_M;
      for (let i = 1; i < points.length; i++) {
        const d = distToSegment(f.p, trackXY[i - 1], trackXY[i]);
        if (d <= bestD) { bestD = d; best = i; }
      }
      if (best !== null) addCrossing({ kind: 'ford', name: f.tags.name || null, km: cumKm[best], lat: f.lat, lon: f.lon });
    }
    highways.forEach((w, wi) => {
      if (w.tags.ford && w.tags.ford !== 'no' && (wayKm.get(wi) || 0) > 0) {
        const where = firstKmOnWay(wi);
        addCrossing({ kind: 'ford', name: w.tags.name || null, km: where.km, lat: where.lat, lon: where.lon });
      }
    });
    for (const ww of waterways) {
      if ((ww.tags.tunnel && ww.tags.tunnel !== 'no') || ww.tags.culvert) continue; // piped under the path
      for (let j = 1; j < ww.pts.length; j++) {
        const c = ww.pts[j - 1], d = ww.pts[j];
        const minX = Math.min(c.x, d.x), maxX = Math.max(c.x, d.x), minY = Math.min(c.y, d.y), maxY = Math.max(c.y, d.y);
        for (let i = 1; i < points.length; i++) {
          const a = trackXY[i - 1], b = trackXY[i];
          if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX ||
              Math.max(a.y, b.y) < minY || Math.min(a.y, b.y) > maxY) continue; // cheap bbox reject
          if (points[i].segStart) continue; // the gap between track segments isn't walked
          const x = segmentIntersection(a, b, c, d);
          if (!x) continue;
          // A bridge (or tunnel) carrying the path over the stream means a dry crossing.
          const near = index.nearest({ x: x.x, y: x.y }, 15);
          const way = near && highways[near.wayIndex].tags;
          if (way && ((way.bridge && way.bridge !== 'no') || (way.tunnel && way.tunnel !== 'no'))) continue;
          const km = cumKm[i - 1] + x.t * (cumKm[i] - cumKm[i - 1]);
          const lat = points[i - 1].lat + x.t * (points[i].lat - points[i - 1].lat);
          const lon = points[i - 1].lon + x.t * (points[i].lon - points[i - 1].lon);
          addCrossing({ kind: way && way.ford && way.ford !== 'no' ? 'ford' : 'stream',
                        name: ww.tags.name || null, waterway: ww.tags.waterway, km, lat, lon });
        }
      }
    }
    crossings.sort((a, b) => a.km - b.km);

    // Map overlay: each run as a list of [lat, lon] (start/end interpolated).
    const lines = runs.map(r => {
      const ll = [pointAtKm(r.fromKm)];
      for (let i = 0; i < points.length; i++) if (cumKm[i] > r.fromKm && cumKm[i] < r.toKm) ll.push(points[i]);
      ll.push(pointAtKm(r.toKm));
      return { category: r.category, latlngs: ll.map(p => [+p.lat.toFixed(6), +p.lon.toFixed(6)]) };
    });

    const pois = findPois(points, cumKm, elements, proj);

    return {
      totalKm, totals, runs, lines, crossings, restrictions, pois, surfaceKm, typeKm, sacKm,
      hardest: hardest ? { grade: hardest.grade, label: hardest.label, km: hardest.km } : null,
      mappedWays: highways.length,
    };
  }

  // ── Water, shelters and summits along the route ─────────────────────────────

  // What a point of interest is, or null to ignore it. maxOff = how far off the
  // track it may be and still count as "on the route" (a hut 200 m away is a
  // short detour; a peak 200 m away is one you don't actually climb).
  function poiKind(tags) {
    const t = tags || {};
    if (t.amenity === 'drinking_water' && t.drinking_water !== 'no') return { kind: 'water', label: 'Drinking water', maxOff: 150 };
    if (t.amenity === 'water_point' && t.drinking_water !== 'no') return { kind: 'water', label: 'Water point', maxOff: 150 };
    if (t.natural === 'spring' && t.drinking_water !== 'no') {
      return { kind: 'water', label: t.drinking_water === 'yes' ? 'Spring (drinkable)' : 'Spring (check it is drinkable)', maxOff: 150 };
    }
    if (t.tourism === 'alpine_hut') return { kind: 'shelter', label: 'Mountain hut', maxOff: 200 };
    if (t.tourism === 'wilderness_hut') return { kind: 'shelter', label: 'Unstaffed hut', maxOff: 200 };
    if (t.amenity === 'shelter' && !['public_transport', 'picnic_shelter', 'field_shelter', 'sun_shelter'].includes(t.shelter_type)) {
      return { kind: 'shelter', label: 'Shelter', maxOff: 200 };
    }
    if (t.natural === 'peak') return { kind: 'peak', label: 'Summit', maxOff: 80 };
    return null;
  }

  /** POIs near the track: [{ kind, label, name, ele, km, offM, lat, lon }] in route order. */
  function findPois(points, cumKm, elements, proj) {
    const trackXY = points.map(p => proj(p.lat, p.lon));
    const out = [];
    for (const el of elements) {
      const k = poiKind(el.tags);
      if (!k) continue;
      const lat = el.type === 'node' ? el.lat : el.center && el.center.lat;
      const lon = el.type === 'node' ? el.lon : el.center && el.center.lon;
      if (typeof lat !== 'number' || typeof lon !== 'number') continue;
      const p = proj(lat, lon);
      let best = -1, bestD = Infinity, bestT = 0;
      for (let i = 1; i < points.length; i++) {
        const a = trackXY[i - 1], b = trackXY[i];
        const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
        const d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
        if (d < bestD) { bestD = d; best = i; bestT = t; }
      }
      if (best < 0 || bestD > k.maxOff) continue;
      const km = cumKm[best - 1] + bestT * (cumKm[best] - cumKm[best - 1]);
      const ele = parseFloat(el.tags.ele);
      const name = el.tags.name || null;
      // Same place mapped twice (e.g. a hut as a node and as a building): keep one.
      if (out.some(o => o.kind === k.kind && Math.abs(o.km - km) < 0.1 && (o.name === name || !o.name || !name))) continue;
      const poi = { kind: k.kind, label: k.label, name, ele: isFinite(ele) ? ele : null, km, offM: Math.round(bestD), lat, lon };
      if (k.kind === 'shelter') { // details for the ⛺️ hut card
        const tg = el.tags;
        const web = tg.website || tg['contact:website'];
        if (web && /^https?:\/\//.test(web)) poi.website = web;
        if (tg.operator) poi.operator = tg.operator;
        const phone = tg.phone || tg['contact:phone'];
        if (phone) poi.phone = phone;
        const cap = parseInt(tg.capacity || tg.beds, 10);
        if (cap > 0) poi.capacity = cap;
      }
      out.push(poi);
    }
    return out.sort((a, b) => a.km - b.km);
  }

  // ── River flow (Open-Meteo Flood API) ───────────────────────────────────────

  function isoDate(d) { return d.toISOString().slice(0, 10); }

  async function fetchFlow(lat, lon) {
    // One request: the past year (for "usual" flow) plus the coming week's forecast.
    const now = new Date();
    const start = new Date(now.getTime() - 365 * 86400000);
    const end = new Date(now.getTime() + 7 * 86400000);
    const params = new URLSearchParams({
      latitude: lat.toFixed(4), longitude: lon.toFixed(4), daily: 'river_discharge',
      start_date: isoDate(start), end_date: isoDate(end),
    });
    const resp = await fetch('https://flood-api.open-meteo.com/v1/flood?' + params);
    if (!resp.ok) throw new Error('Flood API error ' + resp.status);
    const json = await resp.json();
    return summarizeFlow(json.daily || {}, isoDate(now));
  }

  /** { usual, peak, peakDate, ratio } from a daily series; `today` = YYYY-MM-DD. */
  function summarizeFlow(daily, today) {
    const times = daily.time || [], q = daily.river_discharge || [];
    const past = [], next = [];
    times.forEach((t, i) => {
      const v = q[i];
      if (typeof v !== 'number' || !isFinite(v)) return;
      (t < today ? past : next).push({ t, v });
    });
    if (past.length < 30 || !next.length) return null;
    const sorted = past.map(x => x.v).sort((a, b) => a - b);
    const usual = sorted[Math.floor(sorted.length / 2)];
    const peak = next.reduce((m, x) => x.v > m.v ? x : m, next[0]);
    return { usual, peak: peak.v, peakDate: peak.t, ratio: usual > 0 ? peak.v / usual : null };
  }

  // ── Cache ────────────────────────────────────────────────────────────────────

  const CACHE_PREFIX = 'gpxlib-terrain-';
  const CACHE_MAX_AGE_MS = 30 * 86400000;
  const CACHE_VERSION = 1;

  // Changes whenever the track's geometry changes (trim, reverse, edit).
  function routeKey(points) {
    let h = 2166136261;
    const step = Math.max(1, Math.floor(points.length / 2000));
    const feed = s => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } };
    feed(points.length + ':');
    for (let i = 0; i < points.length; i += step) feed(points[i].lat.toFixed(5) + ',' + points[i].lon.toFixed(5) + ';');
    const last = points[points.length - 1];
    feed(last.lat.toFixed(5) + ',' + last.lon.toFixed(5));
    return CACHE_PREFIX + (h >>> 0).toString(36);
  }

  function getCached(points) {
    try {
      const hit = JSON.parse(localStorage.getItem(routeKey(points)) || 'null');
      if (hit && hit.v === CACHE_VERSION && Date.now() - hit.ts < CACHE_MAX_AGE_MS) return hit.result;
    } catch (_) {}
    return null;
  }

  function setCached(points, result) {
    const value = JSON.stringify({ v: CACHE_VERSION, ts: Date.now(), result });
    try { localStorage.setItem(routeKey(points), value); }
    catch (_) {
      // Storage full: drop old terrain results and try once more.
      Object.keys(localStorage).filter(k => k.startsWith(CACHE_PREFIX)).forEach(k => localStorage.removeItem(k));
      try { localStorage.setItem(routeKey(points), value); } catch (_) {}
    }
  }

  /** Full analysis for a parsed route: Overpass query + matching; cached per geometry. */
  async function analyzeRoute(points, cumKm) {
    if (!points || points.length < 2) throw new Error('Route is too short to analyse');
    const elements = await fetchOverpass(buildQuery(points, cumKm));
    const result = analyze(points, cumKm, elements);
    result.analyzedAt = new Date().toISOString();
    setCached(points, result);
    return result;
  }

  return {
    CATEGORIES, CATEGORY_ORDER,
    classifyWay, restrictionsOf, analyze, summarizeFlow, buildQuery, poiKind,
    analyzeRoute, getCached, fetchFlow,
  };
})();
