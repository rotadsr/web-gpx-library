/**
 * Huts — mountain huts, shelters and water points along a route, from refuges.info
 * (open, community-run; content CC BY-SA), merged with the OpenStreetMap huts the
 * terrain analysis finds.
 *   GET https://www.refuges.info/api/bbox?bbox=W,S,E,N&type_points=all&format=geojson&detail=complet&nb_points=all
 * (nb_points=all: the default answer stops at 250 points.) No key; CORS allowed;
 * ~100 KB for a day route, so it's fetched on demand without the terrain analysis.
 *
 * Pure parts (parse, match to the track, merge) are unit-tested in tests/cases.js.
 */

const Huts = (() => {

  const API = 'https://www.refuges.info/api/bbox';

  // refuges.info point type ids → our kinds. 28 ("bâtiment à investiguer", unverified
  // buildings) is left out: it could send someone to a ruin.
  const TYPES = {
    10: { kind: 'staffed',   label: 'Staffed hut' },
    7:  { kind: 'unstaffed', label: 'Unstaffed hut' },
    9:  { kind: 'gite',      label: 'Gîte d’étape (hostel)' },
    29: { kind: 'natural',   label: 'Natural shelter' },
    23: { kind: 'water',     label: 'Water point' },
    3:  { kind: 'tricky',    label: 'Tricky passage' },
  };
  // How far off the track each kind still counts: a hut 1 km away is a normal detour.
  const MAX_OFF_M = { staffed: 1000, unstaffed: 1000, gite: 1000, natural: 500, water: 150, tricky: 60 };
  const SHELTER_KINDS = new Set(['staffed', 'unstaffed', 'gite', 'natural']);

  // Facilities in refuges.info's info_comp (French keys) → our keys.
  const FACILITIES = {
    eau: 'water', cheminee: 'fireplace', poele: 'stove', couvertures: 'blankets',
    latrines: 'latrines', bois: 'wood', manque_un_mur: 'missingWall',
  };

  // ── Parsing ──────────────────────────────────────────────────────────────────

  function yesNo(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (s === 'oui' || s === 'yes' || s === '1') return true;
    if (s === 'non' || s === 'no' || s === '0') return false;
    return null; // unknown
  }

  function status(etat) {
    const s = String((etat && etat.valeur) || '').toLowerCase();
    if (/détrui|detrui|ruine/.test(s)) return 'destroyed';
    if (/ferm/.test(s)) return 'closed';
    return null; // open or not stated
  }

  /** refuges.info GeoJSON → [{ id, source, kind, label, name, lat, lon, ele, places, facilities, status, link, updated }] */
  function parseRefugesInfo(geojson) {
    const out = [];
    for (const f of (geojson && geojson.features) || []) {
      const p = f.properties || {};
      const type = TYPES[p.type && p.type.id];
      const c = f.geometry && f.geometry.coordinates;
      if (!type || !Array.isArray(c)) continue;
      const info = p.info_comp || {};
      const facilities = {};
      for (const [fr, key] of Object.entries(FACILITIES)) {
        if (info[fr]) { const v = yesNo(info[fr].valeur); if (v !== null) facilities[key] = v; }
      }
      const places = Number((p.places && p.places.valeur) != null ? p.places.valeur : info.places && info.places.valeur);
      const mattresses = Number(info.places_matelas && info.places_matelas.valeur);
      const ele = Number(p.coord && p.coord.alt);
      out.push({
        id: 'ri-' + p.id, source: 'refuges.info', kind: type.kind, label: type.label,
        name: p.nom || null, lat: c[1], lon: c[0],
        ele: isFinite(ele) && ele > 0 ? ele : null,
        places: isFinite(places) && places > 0 ? places : null,
        mattresses: isFinite(mattresses) && mattresses > 0 ? mattresses : null,
        facilities, status: status(p.etat),
        link: typeof p.lien === 'string' && /^https:\/\//.test(p.lien) ? p.lien : null,
        updated: p.date && p.date.derniere_modif ? String(p.date.derniere_modif).slice(0, 10) : null,
      });
    }
    return out;
  }

  // ── Matching to the track ────────────────────────────────────────────────────

  const M_PER_DEG = 111320;

  /**
   * Keeps the points close enough to the track for their kind, adding
   * { km (along the route), offM (metres off it) }, in route order.
   */
  function alongTrack(items, points, cumKm) {
    if (!points.length) return [];
    const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
    const kx = M_PER_DEG * Math.cos(lat0 * Math.PI / 180), ky = M_PER_DEG;
    const xy = points.map(p => ({ x: p.lon * kx, y: p.lat * ky }));
    const out = [];
    for (const it of items) {
      const q = { x: it.lon * kx, y: it.lat * ky };
      let best = Infinity, bestKm = 0;
      for (let i = 1; i < xy.length; i++) {
        const a = xy[i - 1], b = xy[i], dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2)) : 0;
        const d = Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy));
        if (d < best) { best = d; bestKm = cumKm[i - 1] + t * (cumKm[i] - cumKm[i - 1]); }
      }
      if (best <= (MAX_OFF_M[it.kind] || 200)) out.push({ ...it, km: bestKm, offM: Math.round(best) });
    }
    return out.sort((a, b) => a.km - b.km);
  }

  // ── Merging with OpenStreetMap ───────────────────────────────────────────────

  const normName = s => String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(refugi|refugio|refuge|cabane|cabana|cabanya|borda|orri|du|de|del|dels|la|le|les|d|l)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();

  /**
   * Merges refuges.info huts with OSM shelters (terrain analysis pois of kind
   * 'shelter'): the same hut within 150 m (or 400 m with a matching name) appears
   * once, keeping refuges.info's details and adding OSM's website/operator/phone.
   */
  function mergeShelters(ri, osm) {
    const merged = ri.filter(h => SHELTER_KINDS.has(h.kind)).map(h => ({ ...h }));
    for (const o of osm || []) {
      const m = merged.find(h => {
        const d = Math.hypot((h.lat - o.lat) * M_PER_DEG, (h.lon - o.lon) * M_PER_DEG * Math.cos(h.lat * Math.PI / 180));
        const sameName = h.name && o.name && normName(h.name) && normName(h.name) === normName(o.name);
        return d <= 150 || (sameName && d <= 400);
      });
      if (m) {
        if (o.website && !m.website) m.website = o.website;
        if (o.operator && !m.operator) m.operator = o.operator;
        if (o.phone && !m.phone) m.phone = o.phone;
        if (!m.name && o.name) m.name = o.name;
        m.sources = ['refuges.info', 'OpenStreetMap'];
      } else {
        merged.push({
          id: 'osm-' + o.lat.toFixed(5) + ',' + o.lon.toFixed(5), source: 'OpenStreetMap',
          kind: o.label === 'Mountain hut' ? 'staffed' : o.label === 'Unstaffed hut' ? 'unstaffed' : 'natural',
          label: o.label, name: o.name, lat: o.lat, lon: o.lon, ele: o.ele, km: o.km, offM: o.offM,
          places: o.capacity || null, facilities: {}, status: null, link: null,
          website: o.website || null, operator: o.operator || null, phone: o.phone || null,
        });
      }
    }
    return merged.sort((a, b) => (a.km || 0) - (b.km || 0));
  }

  // ── Fetching ─────────────────────────────────────────────────────────────────

  const cache = new Map(); // bbox key → Promise<items[]>

  /** All refuges.info points in the route's bounding box, padded by ~1 km. */
  function fetchForRoute(points) {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const p of points) { w = Math.min(w, p.lon); e = Math.max(e, p.lon); s = Math.min(s, p.lat); n = Math.max(n, p.lat); }
    const pad = 0.01; // ≈ 1 km
    const bbox = [w - pad, s - pad, e + pad, n + pad].map(v => v.toFixed(4)).join(',');
    if (!cache.has(bbox)) {
      const url = `${API}?bbox=${bbox}&type_points=all&format=geojson&detail=complet&nb_points=all`;
      cache.set(bbox, fetch(url).then(r => {
        if (!r.ok) throw new Error('refuges.info error ' + r.status);
        return r.json();
      }).then(parseRefugesInfo).catch(err => { cache.delete(bbox); throw err; }));
    }
    return cache.get(bbox);
  }

  return { TYPES, MAX_OFF_M, SHELTER_KINDS, parseRefugesInfo, alongTrack, mergeShelters, fetchForRoute, normName };
})();
