/**
 * Transit — public transport to a route's start (or back from its end), via
 * Transitous (https://transitous.org), a community-run open trip planner built on
 * MOTIS and open timetables. No key; the API allows browser calls.
 *   geocode  /api/v1/geocode?text=…           → [{ name, lat, lon, type, … }]
 *   plan     /api/v1/plan?fromPlace=lat,lon&toPlace=lat,lon&time=ISO&arriveBy=…
 *
 * The pure parts (summarising an itinerary for display) are unit-tested.
 */

const Transit = (() => {

  const API = 'https://api.transitous.org/api/v1';
  // Trailheads are often a long way from the last stop: allow up to an hour's walk
  // at the trailhead end (the API default is 15 min, which hides most options).
  const MAX_TRAILHEAD_WALK_S = 3600;

  const MODE_ICON = {
    WALK: '🚶', BIKE: '🚲', CAR: '🚗',
    BUS: '🚌', COACH: '🚌', TROLLEYBUS: '🚎',
    RAIL: '🚆', REGIONAL_RAIL: '🚆', REGIONAL_FAST_RAIL: '🚆', SUBURBAN: '🚆', HIGHSPEED_RAIL: '🚄',
    LONG_DISTANCE: '🚆', NIGHT_RAIL: '🚆', METRO: '🚇', SUBWAY: '🚇', TRAM: '🚊',
    FERRY: '⛴', AERIAL_LIFT: '🚡', FUNICULAR: '🚞', CABLE_CAR: '🚡', AIRPLANE: '✈️',
  };
  const modeIcon = mode => MODE_ICON[mode] || '🚍';

  /**
   * Display summary of one itinerary:
   * { start, end (Date), durationMin, transfers, legs: [{ icon, mode, line, from, to, mins, headsign }],
   *   trailheadWalkMin } — trailheadWalkMin is the walk at the route end of the trip.
   */
  function summarize(it, direction = 'to') {
    const legs = (it.legs || []).map(l => ({
      icon: modeIcon(l.mode),
      mode: l.mode,
      line: l.mode === 'WALK' ? null : (l.routeShortName || l.displayName || l.agencyName || null),
      from: l.from && l.from.name, to: l.to && l.to.name,
      mins: Math.round((l.duration || 0) / 60),
      headsign: l.headsign || null,
    }));
    const edge = direction === 'to' ? legs[legs.length - 1] : legs[0];
    return {
      start: new Date(it.startTime), end: new Date(it.endTime),
      durationMin: Math.round((it.duration || 0) / 60),
      transfers: it.transfers || 0,
      legs,
      trailheadWalkMin: edge && edge.mode === 'WALK' ? edge.mins : 0,
    };
  }

  async function geocode(text) {
    const r = await fetch(`${API}/geocode?${new URLSearchParams({ text })}`);
    if (!r.ok) throw new Error('Place search failed (' + r.status + ')');
    const list = await r.json();
    return (Array.isArray(list) ? list : []).filter(p => typeof p.lat === 'number' && typeof p.lon === 'number');
  }

  /**
   * Itineraries between two { lat, lon } points. direction 'to' = going to the
   * route's start (long walk allowed at the end), 'from' = leaving its end.
   */
  async function plan(from, to, when, { arriveBy = false, direction = 'to' } = {}) {
    const params = new URLSearchParams({
      fromPlace: `${from.lat.toFixed(6)},${from.lon.toFixed(6)}`,
      toPlace: `${to.lat.toFixed(6)},${to.lon.toFixed(6)}`,
      time: when.toISOString(),
      arriveBy: String(arriveBy),
    });
    params.set(direction === 'to' ? 'maxPostTransitTime' : 'maxPreTransitTime', String(MAX_TRAILHEAD_WALK_S));
    const r = await fetch(`${API}/plan?${params}`);
    if (!r.ok) throw new Error('Trip planner error (' + r.status + ')');
    const d = await r.json();
    return (d.itineraries || []).map(it => summarize(it, direction));
  }

  return { summarize, modeIcon, geocode, plan, MAX_TRAILHEAD_WALK_S };
})();
