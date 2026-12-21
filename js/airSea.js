/**
 * AirSea — pure helpers for two optional Open-Meteo views:
 *   - air quality and pollen for a route's forecast (off by default, toggled in
 *     the forecast header): European Air Quality Index (EAQI) bands, the pollutant
 *     driving it, and pollen levels by type (Europe only, ~3 days ahead);
 *   - sea conditions for the 🌊 map tool: daily wave/swell/sea-temperature summary.
 *
 * No network or DOM (app.js fetches and renders), so everything is unit-tested.
 */

const AirSea = (() => {

  // ── Air quality ──────────────────────────────────────────────────────────────

  // EAQI bands (European Environment Agency).
  const AQI_BANDS = [
    { max: 20,  label: 'Good',             level: 0 },
    { max: 40,  label: 'Fair',             level: 0 },
    { max: 60,  label: 'Moderate',         level: 1 },
    { max: 80,  label: 'Poor',             level: 2 },
    { max: 100, label: 'Very poor',        level: 2 },
    { max: Infinity, label: 'Extremely poor', level: 2 },
  ];
  function aqiBand(aqi) { return AQI_BANDS.find(b => aqi <= b.max); }

  const POLLUTANTS = {
    european_aqi_pm2_5: 'fine particles (PM2.5)',
    european_aqi_pm10: 'particles (PM10)',
    european_aqi_nitrogen_dioxide: 'nitrogen dioxide',
    european_aqi_ozone: 'ozone',
  };

  function hoursOfDay(hourly, dateStr) {
    const out = [];
    (hourly && hourly.time || []).forEach((t, i) => { if (t.startsWith(dateStr)) out.push(i); });
    return out;
  }
  // Daytime hours (08:00–19:59): when you're out on the route.
  const daytime = (hourly, dateStr) => hoursOfDay(hourly, dateStr)
    .filter(i => { const h = +hourly.time[i].slice(11, 13); return h >= 8 && h < 20; });

  /** Worst daytime EAQI for a day and the pollutant behind it, or null (no data that far ahead). */
  function airForDay(hourly, dateStr) {
    const h = hourly || {}, aqi = h.european_aqi || [];
    const idx = daytime(h, dateStr).filter(i => typeof aqi[i] === 'number');
    if (!idx.length) return null;
    const worst = idx.reduce((m, i) => aqi[i] > aqi[m] ? i : m, idx[0]);
    let main = null, mainVal = -1;
    for (const k of Object.keys(POLLUTANTS)) {
      const v = h[k] && h[k][worst];
      if (typeof v === 'number' && v > mainVal) { mainVal = v; main = POLLUTANTS[k]; }
    }
    const band = aqiBand(aqi[worst]);
    return { aqi: aqi[worst], label: band.label, level: band.level, mainPollutant: main };
  }

  // ── Pollen ───────────────────────────────────────────────────────────────────
  // Approximate thresholds in grains/m³ (low → moderate → high → very high). Grass and
  // birch follow the UK Met Office bands; other trees use the birch scale, and weeds
  // a lower one, since a few ragweed grains already trigger symptoms.
  const POLLEN = {
    grass_pollen:   { label: 'grass',   bands: [30, 50, 150] },
    birch_pollen:   { label: 'birch',   bands: [40, 80, 200] },
    alder_pollen:   { label: 'alder',   bands: [40, 80, 200] },
    olive_pollen:   { label: 'olive',   bands: [40, 80, 200] },
    mugwort_pollen: { label: 'mugwort', bands: [5, 20, 50] },
    ragweed_pollen: { label: 'ragweed', bands: [5, 20, 50] },
  };
  const POLLEN_LEVELS = ['low', 'moderate', 'high', 'very high'];
  const POLLEN_KEYS = Object.keys(POLLEN);

  function pollenLevel(type, grains) {
    const b = POLLEN[type].bands;
    return grains >= b[2] ? 3 : grains >= b[1] ? 2 : grains >= b[0] ? 1 : 0;
  }

  /**
   * Pollen for a day: { types: [{ type, label, max, level, levelLabel }] } for every
   * type present (≥ 1 grain/m³), worst first — or null when there's no pollen data
   * for that day at all (outside Europe, or beyond the ~3-day pollen forecast).
   */
  function pollenForDay(hourly, dateStr) {
    const h = hourly || {};
    const idx = daytime(h, dateStr);
    let anyData = false;
    const types = [];
    for (const k of POLLEN_KEYS) {
      const vals = idx.map(i => h[k] && h[k][i]).filter(v => typeof v === 'number');
      if (!vals.length) continue;
      anyData = true;
      const max = Math.max(...vals);
      if (max < 1) continue;
      const level = pollenLevel(k, max);
      types.push({ type: k, label: POLLEN[k].label, max, level, levelLabel: POLLEN_LEVELS[level] });
    }
    if (!anyData) return null;
    types.sort((a, b) => b.level - a.level || b.max - a.max);
    return { types };
  }

  // ── Sea (marine forecast) ────────────────────────────────────────────────────

  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  /** Where waves come FROM, as a compass point (Open-Meteo gives the "from" direction). */
  function compass(deg) {
    return typeof deg === 'number' ? COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8] : null;
  }

  /** Sea state words for a wave height in metres (simplified Douglas scale). */
  function seaState(m) {
    if (m < 0.1) return 'calm';
    if (m < 0.5) return 'smooth';
    if (m < 1.25) return 'slight';
    if (m < 2.5) return 'moderate';
    if (m < 4) return 'rough';
    if (m < 6) return 'very rough';
    return 'high';
  }

  /**
   * Daily rows from a marine response: [{ date, waveMax, state, from, period, swellMax, sst }].
   * Returns null when the point has no sea data (it's inland).
   */
  function seaDays(marine) {
    const d = marine && marine.daily, h = marine && marine.hourly;
    if (!d || !d.time || !(d.wave_height_max || []).some(v => typeof v === 'number')) return null;
    return d.time.map((date, i) => {
      const sstVals = h ? hoursOfDay(h, date).map(j => h.sea_surface_temperature && h.sea_surface_temperature[j])
        .filter(v => typeof v === 'number') : [];
      const waveMax = d.wave_height_max[i];
      return {
        date,
        waveMax,
        state: typeof waveMax === 'number' ? seaState(waveMax) : null,
        from: compass(d.wave_direction_dominant && d.wave_direction_dominant[i]),
        period: d.wave_period_max ? d.wave_period_max[i] : null,
        swellMax: d.swell_wave_height_max ? d.swell_wave_height_max[i] : null,
        sst: sstVals.length ? sstVals.reduce((a, b) => a + b, 0) / sstVals.length : null,
      };
    });
  }

  return { aqiBand, airForDay, pollenForDay, pollenLevel, POLLEN_KEYS, compass, seaState, seaDays };
})();
