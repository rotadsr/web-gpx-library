/**
 * GPX Parser — parses GPX XML and computes route statistics.
 */

const GPXParser = (() => {

  function parse(xmlString) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlString, 'text/xml');

    if (doc.querySelector('parsererror')) {
      throw new Error('Invalid GPX file');
    }

    const ns = 'http://www.topografix.com/GPX/1/1';

    function getText(parent, tag) {
      const el = parent.getElementsByTagNameNS(ns, tag)[0]
                 || parent.getElementsByTagName(tag)[0];
      return el ? el.textContent.trim() : null;
    }
    // Direct child only: getText() searches all descendants, so on a file without
    // <metadata><name> it would pick up the first <wpt><name> (or a <trkpt>'s) instead.
    function getChildText(parent, tag) {
      if (!parent) return null;
      for (const el of parent.children) {
        if (el.localName === tag) return el.textContent.trim();
      }
      return null;
    }

    // --- Metadata ---
    const metaEl = doc.getElementsByTagNameNS(ns, 'metadata')[0]
                || doc.getElementsByTagName('metadata')[0];

    const authorEl = metaEl
      ? (metaEl.getElementsByTagNameNS(ns, 'author')[0]
      || metaEl.getElementsByTagName('author')[0])
      : null;

    // GPX 1.1 keeps these in <metadata>; GPX 1.0 puts them directly under <gpx>.
    const rootEl = doc.documentElement;
    const fromHeader = tag => getChildText(metaEl, tag) ?? getChildText(rootEl, tag);
    const metadata = {
      name: fromHeader('name'),
      description: fromHeader('desc'),
      author: authorEl ? (getChildText(authorEl, 'name') ?? (authorEl.children.length ? null : authorEl.textContent.trim() || null)) : getChildText(rootEl, 'author'),
      time: fromHeader('time'),
      keywords: fromHeader('keywords'),
    };

    // Prefer metadata name over track name; also read <trk><type> as activity hint
    const trkNameEl = doc.getElementsByTagNameNS(ns, 'trk')[0]
                   || doc.getElementsByTagName('trk')[0];
    if (trkNameEl) {
      if (!metadata.name) metadata.name = getChildText(trkNameEl, 'name');
      if (!metadata.description) metadata.description = getChildText(trkNameEl, 'desc');
      const trkType = getChildText(trkNameEl, 'type');
      if (trkType) metadata.activity = trkType;
    }

    // --- Track points ---
    const trkptEls = Array.from(
      doc.getElementsByTagNameNS(ns, 'trkpt').length
        ? doc.getElementsByTagNameNS(ns, 'trkpt')
        : doc.getElementsByTagName('trkpt')
    );

    // Malformed <ele>/<time> values become null instead of NaN / Invalid Date,
    // so one bad point can't poison the stats (NaN propagates through sums).
    const parseEle  = el => { const v = el ? parseFloat(el.textContent) : NaN; return isFinite(v) ? v : null; };
    const parseTime = el => { const d = el ? new Date(el.textContent) : null; return d && !isNaN(d) ? d : null; };
    const validCoord = (lat, lon) => isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

    // The first valid point of every <trkseg> after the first one is marked segStart, so
    // the stats don't count the jump between segments (e.g. merged routes, or a recording
    // paused and resumed elsewhere) as distance travelled or elevation gained.
    const points = [];
    let prevSeg = null, newSeg = false;
    for (const el of trkptEls) {
      if (el.parentNode !== prevSeg) { newSeg = prevSeg !== null; prevSeg = el.parentNode; }
      const lat = parseFloat(el.getAttribute('lat'));
      const lon = parseFloat(el.getAttribute('lon'));
      if (!validCoord(lat, lon)) continue;
      const eleEl = el.getElementsByTagNameNS(ns, 'ele')[0]
                 || el.getElementsByTagName('ele')[0];
      const timeEl = el.getElementsByTagNameNS(ns, 'time')[0]
                  || el.getElementsByTagName('time')[0];
      const p = { lat, lon, ele: parseEle(eleEl), time: parseTime(timeEl) };
      if (newSeg && points.length) p.segStart = true;
      newSeg = false;
      points.push(p);
    }

    const stats = computeStats(points);

    // --- Waypoints (named key points: parking, rappel stations, huts, etc.) ---
    const wptEls = Array.from(
      doc.getElementsByTagNameNS(ns, 'wpt').length
        ? doc.getElementsByTagNameNS(ns, 'wpt')
        : doc.getElementsByTagName('wpt')
    );

    const waypoints = wptEls.map(el => {
      const eleEl = el.getElementsByTagNameNS(ns, 'ele')[0]
                 || el.getElementsByTagName('ele')[0];
      return {
        lat:  parseFloat(el.getAttribute('lat')),
        lon:  parseFloat(el.getAttribute('lon')),
        ele:  parseEle(eleEl),
        name: getText(el, 'name'),
        desc: getText(el, 'desc') || getText(el, 'cmt'),
      };
    }).filter(p => validCoord(p.lat, p.lon));

    // Snap each waypoint to its nearest track point so it can be plotted on
    // the elevation profile (distance along track) even though <wpt> entries
    // carry no distance info of their own; also backfills missing elevation.
    if (points.length && waypoints.length) {
      waypoints.forEach(wp => {
        let bestIdx = 0, bestD = Infinity;
        for (let i = 0; i < points.length; i++) {
          const dLat = points[i].lat - wp.lat;
          const dLon = points[i].lon - wp.lon;
          const d = dLat * dLat + dLon * dLon;
          if (d < bestD) { bestD = d; bestIdx = i; }
        }
        wp.distKm = stats.cumulativeDistances[bestIdx] || 0;
        if (wp.ele === null) wp.ele = points[bestIdx].ele;
      });
    }

    return { metadata, points, stats, waypoints };
  }

  // Haversine distance in km between two lat/lon pairs
  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2
            + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function computeStats(points) {
    if (points.length < 2) {
      return { totalDistance: 0, elevationGain: 0, elevationLoss: 0,
               maxElevation: null, minElevation: null, totalTime: null,
               avgSpeed: null, cumulativeDistances: [] };
    }

    let totalDistance = 0;
    let elevationGain = 0;
    const cumulativeDistances = [0];

    for (let i = 1; i < points.length; i++) {
      if (points[i].segStart) { cumulativeDistances.push(totalDistance); continue; } // gap between segments
      const d = haversine(points[i - 1].lat, points[i - 1].lon,
                          points[i].lat, points[i].lon);
      totalDistance += d;
      cumulativeDistances.push(totalDistance);

      const e1 = points[i - 1].ele;
      const e2 = points[i].ele;
      if (e1 !== null && e2 !== null) {
        const diff = e2 - e1;
        if (diff > 0) elevationGain += diff;
      }
    }

    const elevations = points.map(p => p.ele).filter(e => e !== null);
    // A loop, not Math.max(...arr): spreading ~120k+ values overflows the call stack.
    let maxElevation = null, minElevation = null;
    for (const e of elevations) {
      if (maxElevation === null || e > maxElevation) maxElevation = e;
      if (minElevation === null || e < minElevation) minElevation = e;
    }
    const elevationRange = maxElevation !== null && minElevation !== null
      ? Math.round(maxElevation - minElevation) : null;

    const times = points.map(p => p.time).filter(Boolean);
    let totalTime = null;
    let avgSpeed = null;
    if (times.length >= 2) {
      totalTime = (times[times.length - 1] - times[0]) / 1000; // seconds
      if (totalTime > 0) avgSpeed = (totalDistance / totalTime) * 3600; // km/h
    }

    const avgUphillGradient = totalDistance > 0 && elevationRange !== null
      ? (elevationRange / (totalDistance * 1000)) * 100 : null;

    return {
      totalDistance,
      elevationGain: Math.round(elevationGain),
      elevationRange,
      maxElevation: maxElevation !== null ? Math.round(maxElevation) : null,
      minElevation: minElevation !== null ? Math.round(minElevation) : null,
      avgUphillGradient,
      totalTime,
      avgSpeed,
      cumulativeDistances,
    };
  }

  // Downsample an array to at most maxPoints entries
  function downsample(arr, maxPoints) {
    if (arr.length <= maxPoints) return arr;
    const step = arr.length / maxPoints;
    const result = [];
    for (let i = 0; i < maxPoints; i++) {
      result.push(arr[Math.round(i * step)]);
    }
    result.push(arr[arr.length - 1]);
    return result;
  }

  // Build chart-ready elevation profile (distance vs elevation)
  function buildElevationProfile(points, stats, maxPoints = 300) {
    const paired = points
      .map((p, i) => ({ dist: stats.cumulativeDistances[i], ele: p.ele }))
      .filter(p => p.ele !== null);
    return downsample(paired, maxPoints);
  }

  // Format seconds into h m s string
  function formatDuration(seconds) {
    if (!seconds) return '—';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}h ${m.toString().padStart(2, '0')}m`;
    if (m > 0) return `${m}m ${s.toString().padStart(2, '0')}s`;
    return `${s}s`;
  }

  return { parse, buildElevationProfile, formatDuration, haversine };
})();
