/**
 * RouteInfo — the per-route summary card behind the ℹ️ button:
 *   - elevation gain: distance climbed / descended in each steepness band, from the
 *     route's own elevations (instant, offline);
 *   - road surface, road type and hiking difficulty: km per group, from the
 *     OpenStreetMap terrain analysis (Terrain.analyze fills result.surfaceKm,
 *     result.typeKm and result.sacKm).
 * Pure functions only (no network/DOM), unit-tested in tests/cases.js.
 */

const RouteInfo = (() => {

  // Steepness bands by absolute gradient (%). "Flat" is reported apart, without a
  // climb/descent split. Measured over 50 m stretches so GPS elevation jitter
  // between neighbouring points doesn't turn flat ground into "very steep".
  const GRADE_BANDS = [
    { id: 'gentle',    label: 'Gentle',     min: 2,  color: '#fde68a', range: '2–6%' },
    { id: 'moderate',  label: 'Moderate',   min: 6,  color: '#fdba74', range: '6–12%' },
    { id: 'steep',     label: 'Steep',      min: 12, color: '#f87171', range: '12–20%' },
    { id: 'verysteep', label: 'Very steep', min: 20, color: '#be123c', range: '20%+' },
  ];
  const FLAT_BELOW = 2;
  const STEP_M = 50;

  function bandOf(absPct) {
    let band = null;
    for (const b of GRADE_BANDS) if (absPct >= b.min) band = b.id;
    return band; // null = flat
  }

  /**
   * { bands: { gentle: { up, down }, … } (metres), flat (m), measured (m) } for a
   * parsed route; null when it has no elevation data.
   */
  function gradientBreakdown(points, cumKm, stepM = STEP_M) {
    // Elevation profile from the points that have an elevation.
    const prof = [];
    points.forEach((p, i) => { if (typeof p.ele === 'number' && isFinite(p.ele)) prof.push([cumKm[i] * 1000, p.ele]); });
    if (prof.length < 2) return null;
    let k = 1;
    const eleAt = m => { // linear interpolation along the profile
      while (k < prof.length - 1 && prof[k][0] < m) k++;
      while (k > 1 && prof[k - 1][0] > m) k--;
      const [m0, e0] = prof[k - 1], [m1, e1] = prof[k];
      return m1 > m0 ? e0 + (e1 - e0) * Math.min(1, Math.max(0, (m - m0) / (m1 - m0))) : e1;
    };
    const startM = prof[0][0], endM = prof[prof.length - 1][0];
    const bands = {};
    GRADE_BANDS.forEach(b => { bands[b.id] = { up: 0, down: 0 }; });
    let flat = 0;
    for (let m = startM; m < endM; m += stepM) {
      const to = Math.min(endM, m + stepM), len = to - m;
      if (len < 1) continue;
      const pct = 100 * (eleAt(to) - eleAt(m)) / len;
      const band = bandOf(Math.abs(pct));
      if (!band) flat += len;
      else bands[band][pct > 0 ? 'up' : 'down'] += len;
    }
    return { bands, flat, measured: endM - startM };
  }

  // ── Road surface / road type / hiking difficulty groups (OSM tags) ───────────

  const SURFACES = [
    { id: 'asphalt',   label: 'Asphalt',              color: '#475569', tags: ['asphalt', 'chipseal'] },
    { id: 'paved',     label: 'Other paved',          color: '#94a3b8', tags: ['concrete', 'concrete:plates', 'concrete:lanes', 'paved', 'paving_stones', 'sett', 'cobblestone', 'unhewn_cobblestone', 'bricks', 'metal'] },
    { id: 'gravel',    label: 'Gravel / compacted',   color: '#d97706', tags: ['gravel', 'fine_gravel', 'compacted', 'pebblestone'] },
    { id: 'unpaved',   label: 'Dirt / ground',        color: '#a16207', tags: ['unpaved', 'dirt', 'ground', 'earth', 'mud', 'soil'] },
    { id: 'grass',     label: 'Grass',                color: '#65a30d', tags: ['grass', 'grass_paver'] },
    { id: 'rock',      label: 'Rock / scree',         color: '#dc2626', tags: ['rock', 'stone', 'scree', 'bare_rock', 'boulders'] },
    { id: 'sand',      label: 'Sand',                 color: '#eab308', tags: ['sand'] },
    { id: 'wood',      label: 'Wood / woodchips',     color: '#92400e', tags: ['wood', 'woodchips'] },
    { id: 'undefined', label: 'Undefined, other type', color: '#e2e8f0', tags: [] },
    { id: 'offpath',   label: 'Not on a mapped path', color: '#f8fafc', tags: [] },
  ];
  const SURFACE_BY_TAG = {};
  SURFACES.forEach(s => s.tags.forEach(t => { SURFACE_BY_TAG[t] = s.id; }));

  const TYPES = [
    { id: 'main',       label: 'Main road',            style: 'main',     hw: ['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link'] },
    { id: 'minor',      label: 'Minor / access road',  style: 'minor',    hw: ['unclassified', 'residential', 'living_street', 'service', 'road', 'busway'] },
    { id: 'pedestrian', label: 'Pedestrian street',    style: 'minor',    hw: ['pedestrian'] },
    { id: 'cycleway',   label: 'Cycleway',             style: 'cycle',    hw: ['cycleway'] },
    { id: 'track',      label: 'Forest / field track', style: 'track',    hw: ['track'] },
    { id: 'path',       label: 'Footpath',             style: 'path',     hw: ['path', 'footway', 'bridleway', 'corridor'] },
    { id: 'steps',      label: 'Steps',                style: 'steps',    hw: ['steps'] },
    { id: 'viaferrata', label: 'Via ferrata',          style: 'ferrata',  hw: ['via_ferrata'] },
    { id: 'other',      label: 'Other',                style: 'other',    hw: [] },
    { id: 'offpath',    label: 'Not on a mapped path', style: 'offpath',  hw: [] },
  ];
  const TYPE_BY_HW = {};
  TYPES.forEach(t => t.hw.forEach(h => { TYPE_BY_HW[h] = t.id; }));

  const SAC = [
    { id: 'hiking',                    label: 'T1 · Hiking',                    color: '#fde047' },
    { id: 'mountain_hiking',           label: 'T2 · Mountain hiking',           color: '#f87171' },
    { id: 'demanding_mountain_hiking', label: 'T3 · Demanding mountain hiking', color: '#dc2626' },
    { id: 'alpine_hiking',             label: 'T4 · Alpine hiking',             color: '#60a5fa' },
    { id: 'demanding_alpine_hiking',   label: 'T5 · Demanding alpine hiking',   color: '#2563eb' },
    { id: 'difficult_alpine_hiking',   label: 'T6 · Difficult alpine hiking',   color: '#1e3a8a' },
  ];
  const SAC_IDS = new Set(SAC.map(s => s.id));

  /** Group ids for one stretch of route: on way `tags`, or off any mapped way (null). */
  function groupsOf(tags) {
    if (!tags) return { surface: 'offpath', type: 'offpath', sac: null };
    return {
      surface: SURFACE_BY_TAG[tags.surface] || 'undefined',
      type: TYPE_BY_HW[tags.highway] || 'other',
      sac: SAC_IDS.has(tags.sac_scale) ? tags.sac_scale : null,
    };
  }

  /** Ordered rows [{ ...group, km }] with km > 0, from a { id: km } map. */
  function rows(groups, kmById) {
    return groups.map(g => ({ ...g, km: (kmById && kmById[g.id]) || 0 })).filter(r => r.km >= 0.005);
  }

  /**
   * Direction ('up' | 'down' | 'flat') of each profile step (profile[i-1] → profile[i]),
   * judged from the slope over ±halfWindowM around the step instead of the step alone,
   * so GPS jitter or a stepped elevation model doesn't split one climb into dozens of
   * alternating flat / steep pieces. profile: [{ dist (km), ele (m) }]; index 0 is unused.
   */
  function stepDirections(profile, halfWindowM = 50, flatPct = 0.5) {
    const n = profile.length;
    const dirs = new Array(n).fill(null);
    if (n < 2) return dirs;
    const d = profile.map(p => p.dist * 1000);
    let k = 1;
    const eleAt = m => {
      while (k < n - 1 && d[k] < m) k++;
      while (k > 1 && d[k - 1] > m) k--;
      const t = d[k] > d[k - 1] ? Math.min(1, Math.max(0, (m - d[k - 1]) / (d[k] - d[k - 1]))) : 0;
      return profile[k - 1].ele + (profile[k].ele - profile[k - 1].ele) * t;
    };
    for (let i = 1; i < n; i++) {
      const mid = (d[i - 1] + d[i]) / 2;
      const from = Math.max(d[0], Math.min(mid - halfWindowM, d[i - 1]));
      const to = Math.min(d[n - 1], Math.max(mid + halfWindowM, d[i]));
      const pct = to - from > 0.5 ? 100 * (eleAt(to) - eleAt(from)) / (to - from) : 0;
      dirs[i] = pct > flatPct ? 'up' : pct < -flatPct ? 'down' : 'flat';
    }
    return dirs;
  }

  // "Nice" axis step (1, 2, 2.5, 5 × 10ⁿ) giving about `target` ticks over `span`.
  function niceStep(span, target) {
    const raw = span / Math.max(1, target);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  }

  /**
   * Printable elevation profile as an SVG string. profile: [{ dist (km), ele (m) }].
   * opts: { width, height, distFactor, eleFactor, distUnit, eleUnit, marks: [{ dist, label }] }.
   */
  function profileSvg(profile, opts = {}) {
    const W = opts.width || 700, H = opts.height || 170;
    const df = opts.distFactor || 1, ef = opts.eleFactor || 1;
    const du = opts.distUnit || 'km', eu = opts.eleUnit || 'm';
    const pad = { l: 46, r: 10, t: 10, b: 26 };
    const pts = profile.filter(p => typeof p.ele === 'number').map(p => ({ x: p.dist * df, y: p.ele * ef }));
    if (pts.length < 2) return '';
    const xMax = pts[pts.length - 1].x || 1;
    let yMin = Math.min(...pts.map(p => p.y)), yMax = Math.max(...pts.map(p => p.y));
    const yStep = niceStep(Math.max(yMax - yMin, 10), 4);
    yMin = Math.floor(yMin / yStep) * yStep; yMax = Math.ceil(yMax / yStep) * yStep;
    const sx = x => pad.l + (x / xMax) * (W - pad.l - pad.r);
    const sy = y => pad.t + (1 - (y - yMin) / (yMax - yMin || 1)) * (H - pad.t - pad.b);
    const f = v => v.toFixed(1);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${f(sx(p.x))},${f(sy(p.y))}`).join('');
    const area = `${line}L${f(sx(xMax))},${f(sy(yMin))}L${f(sx(0))},${f(sy(yMin))}Z`;
    let grid = '';
    for (let y = yMin; y <= yMax + 1e-9; y += yStep) {
      grid += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${f(sy(y))}" y2="${f(sy(y))}" stroke="#e2e8f0"/>` +
              `<text x="${pad.l - 5}" y="${f(sy(y) + 3.5)}" text-anchor="end">${Math.round(y)}</text>`;
    }
    const xStep = niceStep(xMax, 8);
    for (let x = 0; x <= xMax + 1e-9; x += xStep) {
      grid += `<line x1="${f(sx(x))}" x2="${f(sx(x))}" y1="${pad.t}" y2="${H - pad.b}" stroke="#f1f5f9"/>` +
              `<text x="${f(sx(x))}" y="${H - pad.b + 14}" text-anchor="middle">${+x.toFixed(2)}</text>`;
    }
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const marks = (opts.marks || []).map(m => {
      const x = m.dist * df;
      let k = 0; while (k < pts.length - 1 && pts[k + 1].x < x) k++;
      const y = pts[Math.min(k + 1, pts.length - 1)].y;
      return `<circle cx="${f(sx(x))}" cy="${f(sy(y))}" r="7" fill="#7c3aed" stroke="#fff" stroke-width="1.5"/>` +
             `<text x="${f(sx(x))}" y="${f(sy(y) + 3.5)}" text-anchor="middle" fill="#fff" font-weight="700">${esc(m.label)}</text>`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" font-family="system-ui, sans-serif" font-size="10" fill="#475569">` +
      grid +
      `<path d="${area}" fill="#fecaca" opacity="0.6"/><path d="${line}" fill="none" stroke="#dc2626" stroke-width="1.8"/>` + marks +
      `<text x="${pad.l}" y="${H - 2}" fill="#64748b">${esc(du)}</text>` +
      `<text x="4" y="${pad.t + 8}" fill="#64748b">${esc(eu)}</text></svg>`;
  }

  // Emergency number for a country code (ISO 3166-1 alpha-2). 112 works across the EU
  // and on most mobile networks elsewhere in Europe; a few countries use their own.
  const EMERGENCY = { US: '911', CA: '911', MX: '911', GB: '999 or 112', AU: '000', NZ: '111', JP: '119 / 110', ZA: '10111 / 112' };
  function emergencyNumber(countryCode) {
    return EMERGENCY[(countryCode || '').toUpperCase()] || '112';
  }

  return { GRADE_BANDS, FLAT_BELOW, SURFACES, TYPES, SAC, bandOf, gradientBreakdown, groupsOf, rows, stepDirections,
           niceStep, profileSvg, emergencyNumber };
})();
