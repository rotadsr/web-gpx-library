/**
 * MountainWeather — pure helpers that turn Open-Meteo hourly/daily data into
 * route-specific mountain conditions: the forecast at the route's high point,
 * freezing level vs that high point, thunderstorm-risk hours, gusts, and the
 * latest start time that still finishes before sunset.
 *
 * No network or DOM here (app.js does the fetching and rendering), so every
 * function is unit-tested in tests/cases.js.
 */

const MountainWeather = (() => {

  // A summit forecast is only worth a second request when the high point is well
  // above the ground height the main forecast was made for.
  const SUMMIT_MIN_GAIN_M = 300;

  /** Highest point of the track with a valid elevation, or null. */
  function highPoint(points) {
    let best = null;
    for (const p of points || []) {
      if (typeof p.ele === 'number' && isFinite(p.ele) && (!best || p.ele > best.ele)) best = p;
    }
    return best ? { lat: best.lat, lon: best.lon, ele: best.ele } : null;
  }

  function needsSummitForecast(high, forecastElevation) {
    return !!high && typeof forecastElevation === 'number' && high.ele - forecastElevation >= SUMMIT_MIN_GAIN_M;
  }

  /** Indexes of the hourly entries that fall on dateStr (YYYY-MM-DD, local time). */
  function hoursOfDay(hourly, dateStr) {
    const out = [];
    (hourly && hourly.time || []).forEach((t, i) => { if (t.startsWith(dateStr)) out.push(i); });
    return out;
  }

  /**
   * Thunderstorm risk for one hour: 0 none, 1 possible, 2 likely.
   * CAPE (J/kg) is the energy available for storms; it only turns into a storm when
   * something triggers it, so it's combined with the chance of rain. A forecast
   * thunderstorm code (95–99) always counts as likely.
   */
  function stormRisk(cape, precipProb, code) {
    if (code >= 95) return 2;
    const c = cape || 0, p = precipProb || 0;
    if (c >= 1500 && p >= 30) return 2;
    if (c >= 800 && p >= 20) return 1;
    return 0;
  }

  /** Hours of the day with storm risk: [{ hour: 'HH', level }]. */
  function stormHours(hourly, dateStr) {
    const h = hourly || {};
    return hoursOfDay(h, dateStr)
      .map(i => ({ hour: h.time[i].slice(11, 13), level: stormRisk(
        h.cape && h.cape[i], h.precipitation_probability && h.precipitation_probability[i], h.weathercode && h.weathercode[i]) }))
      .filter(x => x.level > 0);
  }

  /** ['13','14','15','17'] → '13:00–16:00, 17:00–18:00' (each hour covers HH:00–HH+1:00). */
  function formatHourRanges(hours) {
    const nums = [...new Set(hours.map(Number))].sort((a, b) => a - b);
    const ranges = [];
    for (const n of nums) {
      const last = ranges[ranges.length - 1];
      if (last && n === last[1]) last[1] = n + 1;
      else ranges.push([n, n + 1]);
    }
    const hh = n => String(n % 24).padStart(2, '0') + ':00';
    return ranges.map(([a, b]) => hh(a) + '–' + hh(b)).join(', ');
  }

  /**
   * Lowest freezing level during daylight (where is_day is given), in metres.
   * Daylight is when you're out, and the lowest value is the cautious one.
   */
  function freezingLevel(hourly, dateStr) {
    const h = hourly || {};
    const idx = hoursOfDay(h, dateStr);
    const fl = h.freezing_level_height || [];
    const day = idx.filter(i => !h.is_day || h.is_day[i] === 1);
    const vals = (day.length ? day : idx).map(i => fl[i]).filter(v => typeof v === 'number' && isFinite(v));
    return vals.length ? Math.min(...vals) : null;
  }

  /** Max of an hourly variable over a day (e.g. gusts, snow depth), or null. */
  function dayMax(hourly, key, dateStr) {
    const arr = (hourly && hourly[key]) || [];
    const vals = hoursOfDay(hourly, dateStr).map(i => arr[i]).filter(v => typeof v === 'number' && isFinite(v));
    return vals.length ? Math.max(...vals) : null;
  }

  function minutesOf(isoLocal) { // "2026-12-21T17:32" → 1052
    const m = /T(\d{2}):(\d{2})/.exec(isoLocal || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }
  function hhmm(mins) {
    return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(Math.round(mins % 60)).padStart(2, '0');
  }

  /**
   * Latest start that finishes `marginMin` before sunset, for a route taking
   * durationSec. Times are the forecast's local "YYYY-MM-DDTHH:MM" strings, so no
   * timezone maths is needed. Returns { latest, sunrise, sunset } (HH:MM), or
   * { tooLong: true, ... } when the route is longer than the daylight available.
   */
  function latestStart(sunriseIso, sunsetIso, durationSec, marginMin = 30) {
    const rise = minutesOf(sunriseIso), set = minutesOf(sunsetIso);
    if (rise === null || set === null || !(durationSec > 0)) return null;
    const latest = set - marginMin - durationSec / 60;
    const base = { sunrise: hhmm(rise), sunset: hhmm(set) };
    if (latest < rise) return { ...base, tooLong: true };
    // Round down to 5 minutes, so the advice never ends up a minute late.
    return { ...base, latest: hhmm(Math.floor(latest / 5) * 5) };
  }

  // ── UV and visibility warnings ───────────────────────────────────────────────

  // WHO UV categories. Snow reflects most UV, so exposure on snow is far higher than
  // the index for the surrounding area suggests.
  function uvCategory(uv) {
    if (uv >= 11) return 'extreme';
    if (uv >= 8) return 'very high';
    if (uv >= 6) return 'high';
    if (uv >= 3) return 'moderate';
    return 'low';
  }

  /** { max, hours: ['HH'…] with UV ≥ 6 } for a day, or null without data. */
  function uvForDay(hourly, dateStr) {
    const h = hourly || {}, uv = h.uv_index || [];
    const idx = hoursOfDay(h, dateStr).filter(i => typeof uv[i] === 'number');
    if (!idx.length) return null;
    return {
      max: Math.max(...idx.map(i => uv[i])),
      hours: idx.filter(i => uv[i] >= 6).map(i => h.time[i].slice(11, 13)),
    };
  }

  /**
   * Daylight hours with poor visibility (fog / low cloud): { minM, hours: ['HH'…] }
   * for hours under thresholdM metres, or null when there are none.
   */
  function lowVisibility(hourly, dateStr, thresholdM = 1000) {
    const h = hourly || {}, vis = h.visibility || [];
    const idx = hoursOfDay(h, dateStr)
      .filter(i => (!h.is_day || h.is_day[i] === 1) && typeof vis[i] === 'number' && vis[i] < thresholdM);
    if (!idx.length) return null;
    return { minM: Math.min(...idx.map(i => vis[i])), hours: idx.map(i => h.time[i].slice(11, 13)) };
  }

  // ── Forecast confidence (ensemble: 51 versions of the same forecast) ─────────

  /** All member series for a variable: the control run plus var_member01…NN. */
  function memberSeries(hourly, name) {
    const h = hourly || {};
    return Object.keys(h).filter(k => k === name || k.startsWith(name + '_member')).map(k => h[k]);
  }

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  // Each member's value for the day (max or sum over its hours), then the spread
  // across members: the middle 80% (p10–p90) is "the likely range".
  function memberDayValues(hourly, name, idx, reduce) {
    return memberSeries(hourly, name)
      .map(series => idx.map(i => series[i]).filter(v => typeof v === 'number' && isFinite(v)))
      .filter(vals => vals.length)
      .map(reduce)
      .sort((a, b) => a - b);
  }
  const range = sorted => sorted.length ? [percentile(sorted, 0.1), percentile(sorted, 0.9)] : null;

  /**
   * Day summary from the ensemble:
   *   rainChance  % of runs with ≥ 1 mm that day
   *   tempMax     [p10, p90] of the day's max temperature (°C)
   *   wind / gust [p10, p90] of the day's max wind / gust (km/h)
   *   confidence  'high' | 'medium' | 'low'
   */
  function ensembleDay(hourly, dateStr) {
    const idx = hoursOfDay(hourly, dateStr);
    if (!idx.length) return null;
    const max = vals => Math.max(...vals);
    const sum = vals => vals.reduce((a, b) => a + b, 0);
    const rain = memberDayValues(hourly, 'precipitation', idx, sum);
    const tempMax = range(memberDayValues(hourly, 'temperature_2m', idx, max));
    const wind = range(memberDayValues(hourly, 'wind_speed_10m', idx, max));
    const gust = range(memberDayValues(hourly, 'wind_gusts_10m', idx, max));
    if (!rain.length || !tempMax) return null;
    const rainChance = Math.round(100 * rain.filter(v => v >= 1).length / rain.length);
    return { rainChance, tempMax, wind, gust, runs: rain.length, confidence: confidenceOf(rainChance, tempMax, gust) };
  }

  // Runs agree → high; they split on rain or spread widely on temperature/gusts → low.
  function confidenceOf(rainChance, tempMax, gust) {
    const tSpread = tempMax ? tempMax[1] - tempMax[0] : 0;
    const gSpread = gust ? gust[1] - gust[0] : 0;
    if ((rainChance >= 35 && rainChance <= 65) || tSpread > 6 || gSpread > 35) return 'low';
    if ((rainChance > 15 && rainChance < 85) || tSpread > 3 || gSpread > 20) return 'medium';
    return 'high';
  }

  /** Hour range from the ensemble: { temp: [p10,p90], wind: [p10,p90], rainChance }. */
  function ensembleHour(hourly, ts) {
    const h = hourly || {};
    const i = (h.time || []).indexOf(ts);
    if (i < 0) return null;
    const at = name => memberSeries(h, name).map(s => s[i]).filter(v => typeof v === 'number' && isFinite(v)).sort((a, b) => a - b);
    const rain = at('precipitation');
    return {
      temp: range(at('temperature_2m')),
      wind: range(at('wind_speed_10m')),
      rainChance: rain.length ? Math.round(100 * rain.filter(v => v >= 0.1).length / rain.length) : null,
    };
  }

  return {
    SUMMIT_MIN_GAIN_M,
    uvCategory, uvForDay, lowVisibility,
    ensembleDay, ensembleHour, confidenceOf,
    highPoint, needsSummitForecast, hoursOfDay,
    stormRisk, stormHours, formatHourRanges,
    freezingLevel, dayMax, latestStart,
  };
})();
