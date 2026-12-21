/**
 * Avalanche — official avalanche danger levels for the regions a route crosses,
 * from the EAWS (European Avalanche Warning Services) shared feed:
 *   ratings  https://static.avalanche.report/eaws_bulletins/{date}/{date}.ratings.json
 *            → { maxDangerRatings: { "AD-01": 2, "AD-01:high": 2, "AD-01:low:pm": 1, … } }
 *   regions  https://regions.avalanches.org/micro-regions/{file}_micro-regions.geojson.json
 *
 * Region shapes are published per country or sub-region, so the file is chosen
 * from the route high point's country / ISO 3166-2 code (from Nominatim). The
 * pure parts (point-in-polygon, file choice, rating lookup) are unit-tested.
 */

const Avalanche = (() => {

  const DANGER = { 1: 'low', 2: 'moderate', 3: 'considerable', 4: 'high', 5: 'very high' };
  const MIN_HIGH_POINT_M = 1000; // routes that stay lower aren't avalanche terrain
  // Country-wide files that are too big to load just to locate one point (Spain's is
  // 7.6 MB); its sub-regions (ES-AR, ES-CT, ES-CT-L…) are used instead.
  const SKIP_FILES = new Set(['ES']);

  // ── Geometry ─────────────────────────────────────────────────────────────────

  function inRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function inPolygon(lon, lat, rings) {
    return inRing(lon, lat, rings[0]) && !rings.slice(1).some(h => inRing(lon, lat, h)); // outer minus holes
  }
  function inGeometry(lon, lat, geom) {
    if (!geom) return false;
    if (geom.type === 'Polygon') return inPolygon(lon, lat, geom.coordinates);
    if (geom.type === 'MultiPolygon') return geom.coordinates.some(rings => inPolygon(lon, lat, rings));
    return false;
  }

  /** Region ids (in first-seen order) whose shapes contain any of the points. */
  function regionsForPoints(features, points) {
    const ids = [];
    for (const p of points) {
      for (const f of features) {
        const id = f.properties && f.properties.id;
        if (id && !ids.includes(id) && inGeometry(p.lon, p.lat, f.geometry)) ids.push(id);
      }
    }
    return ids;
  }

  // ── Which region file(s) to load ─────────────────────────────────────────────

  // Nominatim gives e.g. "AT-7"; EAWS uses "AT-07".
  function normaliseIso(code) {
    if (!code) return null;
    return code.toUpperCase().replace(/-(\d)$/, '-0$1');
  }

  /**
   * Candidate region files, most specific first: sub-services inside the
   * sub-region (e.g. ES-CT-L, the Aran valley, inside ES-CT), the sub-region
   * itself, then the country. Sub-services are discovered from the rating ids.
   */
  function candidateFiles(countryCode, iso4, ratingIds) {
    const cc = (countryCode || '').toUpperCase();
    const sub = normaliseIso(iso4);
    const out = [];
    if (sub) {
      for (const id of ratingIds || []) {
        const parts = id.split(':')[0].split('-');
        if (parts.length >= 3 && /^[A-Z]+$/.test(parts[2])) {
          const f = parts.slice(0, 3).join('-');
          if (f.startsWith(sub + '-') && !out.includes(f)) out.push(f);
        }
      }
      out.push(sub);
    }
    if (cc && !out.includes(cc)) out.push(cc);
    return out.filter(f => !SKIP_FILES.has(f));
  }

  // ── Ratings ──────────────────────────────────────────────────────────────────

  /**
   * A region's rating that day: { max, high, low, am, pm } (1–5, or null when not
   * split), or null when the region has no published rating.
   */
  function ratingFor(ratings, id) {
    const r = ratings || {};
    const v = k => (typeof r[k] === 'number' && r[k] > 0 ? r[k] : null);
    const max = v(id);
    if (!max) return null;
    return { max, high: v(id + ':high'), low: v(id + ':low'), am: v(id + ':am'), pm: v(id + ':pm') };
  }

  // Translated danger-scale name (each language has official EAWS terms, e.g.
  // "considerable" = "notable" (es) = "marcat" (ca) = "marqué" (fr)); English if no I18n.
  const tr = (s, p) => (typeof t === 'function' ? t(s, p) : s.replace(/^\w+\|/, '').replace(/\{(\w+)\}/g, (m, k) => (p && p[k] !== undefined ? p[k] : m)));
  function dangerName(level) { return DANGER[level] ? tr('avalanche|' + DANGER[level]) : ''; }

  /** Plain-language summary of one rating, e.g. "3 · considerable — 2 lower down". */
  function describe(r) {
    const parts = [`${r.max} · ${dangerName(r.max)}`];
    if (r.high && r.low && r.high !== r.low) parts.push(tr('{high} higher up, {low} lower down', { high: r.high, low: r.low }));
    if (r.am && r.pm && r.am !== r.pm) parts.push(r.pm > r.am ? tr('rising to {pm} in the afternoon', { pm: r.pm }) : tr('{am} in the morning, {pm} later', { am: r.am, pm: r.pm }));
    return parts.join(' — ');
  }

  // ── Catalonia: ICGC's own bulletin (bpa.icgc.cat) ────────────────────────────
  // ICGC doesn't publish to the shared EAWS feed, but its bulletin viewer reads an open
  // JSON API (CORS allowed). Its 7 zones match EAWS region shapes as below. Zone 1
  // also covers Aran, whose own service (Lauegi) does publish to EAWS: EAWS wins there.
  const ICGC_API = 'https://bpa.icgc.cat/api/apiext/butlletiglobal?id=512&values=';
  const ICGC_SITE = 'https://bpa.icgc.cat/';
  const ICGC_ZONE = {
    'ES-CT-L-01': '1', 'ES-CT-L-02': '1', 'ES-CT-L-03': '1', 'ES-CT-L-04': '1',
    'ES-CT-RF': '2', 'ES-CT-PA': '3', 'ES-CT-PP': '4', 'ES-CT-VN': '5', 'ES-CT-PR': '6', 'ES-CT-TF': '7',
  };
  const icgcZoneFor = id => ICGC_ZONE[id] || null;

  /**
   * One ICGC zone's bulletin from the two API answers (English for problem names,
   * Catalan for the danger text, which English answers leave empty):
   * { name, levels: [1–5…], issued, validUntil, text, problems: [names] }.
   */
  function parseIcgcZone(en, ca) {
    const lv = v => { const n = parseInt(v, 10); return n >= 1 && n <= 5 ? n : null; };
    const z = en || ca;
    return {
      name: z.nom_zona,
      levels: [lv(z.grau_perill_primari), lv(z.grau_perill_secundari)].filter(Boolean),
      issued: z.databutlleti, validUntil: z.datavalidesabutlleti,
      text: ((ca && ca.perill_text) || '').replace(/\s*\n\s*/g, ' ').trim() || null,
      problems: ((en && en.problems) || []).slice().sort((a, b) => a.priority - b.priority).map(p => p.tipus_situacio).filter(Boolean),
    };
  }

  /**
   * ICGC's two danger levels can be for different days (e.g. "MODERAT (2) diumenge,
   * MARCAT (3) dilluns") and the field order isn't consistent between zones, so
   * report the higher one for the bulletin's validity, with ICGC's own text.
   * null when the bulletin doesn't cover dateStr; { max: 0 } when no level was issued.
   */
  // ICGC's text names the day each level applies to, in Catalan: "MODERAT (2) per
  // dilluns. FEBLE (1) diumenge." → { 1: 2, 0: 1 } (JS weekday → level).
  const CA_WEEKDAYS = { diumenge: 0, dilluns: 1, dimarts: 2, dimecres: 3, dijous: 4, divendres: 5, dissabte: 6 };
  function levelsByWeekday(text) {
    const out = {};
    for (const part of (text || '').toLowerCase().split('.')) {
      const lv = /\((\d)\)/.exec(part);
      const day = Object.keys(CA_WEEKDAYS).find(d => new RegExp('\\b' + d + '\\b').test(part));
      if (lv && day) out[CA_WEEKDAYS[day]] = Number(lv[1]);
    }
    return out;
  }

  function icgcRatingFor(zone, dateStr) {
    if (!zone || !zone.issued || !zone.validUntil || dateStr < zone.issued || dateStr > zone.validUntil) return null;
    const base = { icgc: true, text: zone.text, problems: zone.problems, validUntil: zone.validUntil };
    if (!zone.levels.length) return { ...base, max: 0, min: 0 };
    // Exact level for this day when the text says which day is which…
    const exact = levelsByWeekday(zone.text)[new Date(dateStr + 'T12:00:00Z').getUTCDay()];
    if (exact) return { ...base, max: exact, min: exact, exact: true };
    // …otherwise the higher of the two levels (they can be for different days).
    return { ...base, max: Math.max(...zone.levels), min: Math.min(...zone.levels) };
  }

  function describeIcgc(r) {
    return max2(r) + (r.problems.length ? ` — ${r.problems.map(p => tr(p)).join(', ').toLowerCase()}` : '');
  }
  const max2 = r => r.min && r.min !== r.max
    ? tr('up to {max} · {name} ({min} on the other day the bulletin covers)', { max: r.max, name: dangerName(r.max), min: r.min })
    : `${r.max} · ${dangerName(r.max)}`;

  // ── Network ──────────────────────────────────────────────────────────────────

  const regionFileCache = new Map(); // file → Promise<features[]> (empty when missing)
  const ratingsCache = new Map();    // date → Promise<ratings|null>
  let namesPromise = null;           // region id → English name
  const icgcCache = new Map();       // date → Promise<{ zoneId: zone }>
  const providerFileCache = new Map(); // "date|file" → Promise<bulletins[]>

  function loadIcgc(date) {
    if (!icgcCache.has(date)) {
      const get = lang => fetch(ICGC_API + encodeURIComponent(date) + ';' + lang).then(r => r.ok ? r.json() : []).catch(() => []);
      icgcCache.set(date, Promise.all([get(3), get(1)]).then(([en, ca]) => {
        const zones = {};
        for (const z of (Array.isArray(en) && en.length ? en : ca) || []) {
          const id = String(z.id_zona);
          zones[id] = parseIcgcZone((en || []).find(x => String(x.id_zona) === id), (ca || []).find(x => String(x.id_zona) === id));
        }
        return zones;
      }));
    }
    return icgcCache.get(date);
  }

  /**
   * The official website of the service that publishes a region's bulletin, from the
   * EAWS per-provider file (e.g. meteo.ad for Andorra, lauegi.report for Aran).
   * The file is found by trimming the region id: ES-CT-L-01 → ES-CT-L, IT-21-CN-01 → IT-21.
   */
  async function providerWebsite(date, regionId) {
    if (icgcZoneFor(regionId) && !regionId.startsWith('ES-CT-L')) return ICGC_SITE;
    const parts = regionId.split('-');
    for (let n = parts.length - 1; n >= 1; n--) {
      const file = parts.slice(0, n).join('-');
      const key = date + '|' + file;
      if (!providerFileCache.has(key)) {
        providerFileCache.set(key, fetch(`https://static.avalanche.report/eaws_bulletins/${date}/${date}-${encodeURIComponent(file)}.json`)
          .then(r => r.ok ? r.json() : { bulletins: [] }).then(d => d.bulletins || []).catch(() => []));
      }
      const bulletins = await providerFileCache.get(key);
      const b = bulletins.find(x => (x.regions || []).some(r => r.regionID === regionId));
      const site = b && b.source && ((b.source.provider && b.source.provider.website) || (b.source.person && b.source.person.website));
      if (site) return site;
    }
    return null;
  }

  function loadNames() {
    if (!namesPromise) {
      const lang = typeof I18n !== 'undefined' && ['es', 'ca', 'fr'].includes(I18n.lang) ? I18n.lang : 'en';
      const get = l => fetch(`https://regions.avalanches.org/micro-regions_names/${l}.json`).then(r => r.ok ? r.json() : {}).catch(() => ({}));
      // English underneath, so a region missing from the translated list still has a name.
      namesPromise = Promise.all([get('en'), lang === 'en' ? Promise.resolve({}) : get(lang)])
        .then(([en, local]) => ({ ...en, ...local }));
    }
    return namesPromise;
  }

  function loadRegionFile(file) {
    if (!regionFileCache.has(file)) {
      regionFileCache.set(file, fetch(`https://regions.avalanches.org/micro-regions/${encodeURIComponent(file)}_micro-regions.geojson.json`)
        .then(r => r.ok ? r.json() : { features: [] })
        .then(d => d.features || [])
        .catch(() => { regionFileCache.delete(file); return []; }));
    }
    return regionFileCache.get(file);
  }

  function loadRatings(date) {
    if (!ratingsCache.has(date)) {
      ratingsCache.set(date, fetch(`https://static.avalanche.report/eaws_bulletins/${date}/${date}.ratings.json`)
        .then(r => r.ok ? r.json() : null)
        .then(d => d ? (d.maxDangerRatings || null) : null)
        .catch(() => { ratingsCache.delete(date); return null; }));
    }
    return ratingsCache.get(date);
  }

  /**
   * Avalanche regions a route crosses. place = { countryCode, iso4 } of the high
   * point; sample = route points to test (a few dozen is plenty).
   */
  async function findRegions(place, sample, todayRatings) {
    const files = candidateFiles(place.countryCode, place.iso4, Object.keys(todayRatings || {}));
    const ids = [];
    for (const f of files) {
      const features = await loadRegionFile(f);
      for (const id of regionsForPoints(features, sample)) if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  return {
    DANGER, MIN_HIGH_POINT_M, dangerName,
    inGeometry, regionsForPoints, normaliseIso, candidateFiles, ratingFor, describe,
    loadRatings, findRegions, loadNames,
    icgcZoneFor, parseIcgcZone, icgcRatingFor, describeIcgc, loadIcgc, providerWebsite, ICGC_SITE, levelsByWeekday,
  };
})();
