// Shared test cases: run in the browser via tests/index.html or in Node via tests/run-node.js.
// Expects globals: GPXParser, Util, test(name, fn), assert(cond, msg), assertEq(a, b, msg).

const GPX = (trkpts, wpts = '') => `<?xml version="1.0"?>
<gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Sample</name></metadata>
  ${wpts}
  <trk><name>Sample</name><trkseg>${trkpts}</trkseg></trk>
</gpx>`;
const pt = (lat, lon, ele, time) =>
  `<trkpt lat="${lat}" lon="${lon}">${ele !== undefined ? `<ele>${ele}</ele>` : ''}${time ? `<time>${time}</time>` : ''}</trkpt>`;

test('escapeHtml neutralises markup and quotes', () => {
  assertEq(Util.escapeHtml('<img src=x onerror="a()">'), '&lt;img src=x onerror=&quot;a()&quot;&gt;');
  assertEq(Util.escapeHtml("a&b'c"), 'a&amp;b&#39;c');
  assertEq(Util.escapeHtml(5), '5');
});

test('parse reads metadata and points', () => {
  const r = GPXParser.parse(GPX(pt(42, 1, 100) + pt(42.01, 1, 150)));
  assertEq(r.metadata.name, 'Sample');
  assertEq(r.points.length, 2);
});

test('distance of 0.01° latitude is ≈1.11 km', () => {
  const r = GPXParser.parse(GPX(pt(42, 1, 0) + pt(42.01, 1, 0)));
  assert(Math.abs(r.stats.totalDistance - 1.112) < 0.01, 'got ' + r.stats.totalDistance);
});

test('elevation gain counts only climbs', () => {
  const r = GPXParser.parse(GPX(pt(42, 1, 100) + pt(42.001, 1, 150) + pt(42.002, 1, 120) + pt(42.003, 1, 140)));
  assertEq(r.stats.elevationGain, 70); // +50, -30 ignored, +20
  assertEq(r.stats.maxElevation, 150);
  assertEq(r.stats.minElevation, 100);
});

test('malformed elevation becomes null and does not poison stats', () => {
  const r = GPXParser.parse(GPX(pt(42, 1, 100) + pt(42.001, 1, 'abc') + pt(42.002, 1, 130)));
  assertEq(r.points[1].ele, null);
  assert(Number.isFinite(r.stats.elevationGain), 'gain must be finite');
  assertEq(r.stats.maxElevation, 130);
});

test('invalid timestamps become null; valid ones give duration and speed', () => {
  const bad = GPXParser.parse(GPX(pt(42, 1, 0, 'garbage') + pt(42.01, 1, 0, 'nope')));
  assertEq(bad.points[0].time, null);
  assertEq(bad.stats.totalTime, null);
  const ok = GPXParser.parse(GPX(pt(42, 1, 0, '2024-01-01T10:00:00Z') + pt(42.01, 1, 0, '2024-01-01T11:00:00Z')));
  assertEq(ok.stats.totalTime, 3600);
  assert(Math.abs(ok.stats.avgSpeed - 1.112) < 0.01, 'got ' + ok.stats.avgSpeed);
});

test('out-of-range coordinates are dropped', () => {
  const r = GPXParser.parse(GPX(pt(42, 1, 0) + pt(95, 1, 0) + pt(42, 200, 0) + pt(42.01, 1, 0)));
  assertEq(r.points.length, 2);
});

test('waypoints snap to the nearest track point and inherit its elevation', () => {
  const wpt = '<wpt lat="42.01" lon="1"><name>Top</name></wpt>';
  const r = GPXParser.parse(GPX(pt(42, 1, 100) + pt(42.01, 1, 200) + pt(42.02, 1, 300), wpt));
  assertEq(r.waypoints.length, 1);
  assertEq(r.waypoints[0].ele, 200);
  assert(Math.abs(r.waypoints[0].distKm - 1.112) < 0.01, 'got ' + r.waypoints[0].distKm);
});

test('invalid XML throws', () => {
  let threw = false;
  try { GPXParser.parse('<gpx><oops'); } catch (_) { threw = true; }
  assert(threw, 'expected parse error');
});

test('reverseGpxTrack flips point order and drops timestamps', () => {
  const out = GPXEdit.reverseGpxTrack(GPX(pt(42, 1, 100, '2024-01-01T10:00:00Z') + pt(42.01, 1, 200, '2024-01-01T11:00:00Z')));
  const r = GPXParser.parse(out);
  assertEq(r.points[0].lat, 42.01);
  assertEq(r.points[0].time, null);
});

test('trimGpxToRange keeps only the requested index range', () => {
  const out = GPXEdit.trimGpxToRange(GPX(pt(42, 1) + pt(42.01, 1) + pt(42.02, 1) + pt(42.03, 1)), 1, 2);
  const r = GPXParser.parse(out);
  assertEq(r.points.length, 2);
  assertEq(r.points[0].lat, 42.01);
});

test('patchGpxMeta updates name, description and author', () => {
  const out = GPXEdit.patchGpxMeta(GPX(pt(42, 1) + pt(42.01, 1)), { name: 'New', description: 'D', author: 'Me' });
  const r = GPXParser.parse(out);
  assertEq(r.metadata.name, 'New');
  assertEq(r.metadata.description, 'D');
  assertEq(r.metadata.author, 'Me');
});

test('patchGpxWaypoints replaces all waypoints', () => {
  const base = GPX(pt(42, 1, 10) + pt(42.01, 1, 20), '<wpt lat="42" lon="1"><name>Old</name></wpt>');
  const out = GPXEdit.patchGpxWaypoints(base, [{ lat: 42.01, lon: 1, ele: 20, name: 'New', desc: '' }]);
  const r = GPXParser.parse(out);
  assertEq(r.waypoints.length, 1);
  assertEq(r.waypoints[0].name, 'New');
});

test('buildMergedGpx concatenates routes, escapes the name, and keeps one segment per route', () => {
  const a = GPXParser.parse(GPX(pt(42, 1, 10) + pt(42.01, 1, 20)));
  const b = GPXParser.parse(GPX(pt(43, 1, 30) + pt(43.01, 1, 40)));
  const out = GPXEdit.buildMergedGpx([{ points: a.points }, { points: b.points }], 'A <&> B');
  assertEq((out.match(/<trkseg>/g) || []).length, 2);
  const r = GPXParser.parse(out);
  assertEq(r.points.length, 4);
  assertEq(r.metadata.name, 'A <&> B');
});

test('simplifyGpxForSharing leaves short tracks untouched in point count', () => {
  const out = GPXEdit.simplifyGpxForSharing(GPX(pt(42, 1, 1) + pt(42.01, 1, 2) + pt(42.02, 1, 3)));
  assertEq(GPXParser.parse(out).points.length, 3);
});

// ── Privacy: start/end trim only, plus waypoints and bounds ──
// Zone = anything south of 42.015° latitude (stands in for "near home").
const inZone = (lat) => lat < 42.015;

test('findPrivacyTrim trims only the start and end, never a mid-route pass', () => {
  // in, out, in (mid-route), out, in
  const pts = [42.0, 42.02, 42.01, 42.03, 42.005].map(lat => ({ lat, lon: 1 }));
  const r = GPXEdit.findPrivacyTrim(pts, inZone);
  assertEq(r.startIdx, 1);
  assertEq(r.endIdx, 3);
  assertEq(r.allPrivate, false);
});

test('findPrivacyTrim flags a route entirely inside a zone', () => {
  const pts = [42.0, 42.005, 42.01].map(lat => ({ lat, lon: 1 }));
  const r = GPXEdit.findPrivacyTrim(pts, inZone);
  assertEq(r.allPrivate, true);
  assertEq(GPXEdit.findPrivacyTrim([], inZone).allPrivate, false);
});

test('stripPrivateExtras removes waypoints inside zones and the bounds box', () => {
  const wpts = '<wpt lat="42.001" lon="1"><name>Home</name></wpt><wpt lat="42.02" lon="1"><name>Summit</name></wpt>';
  const gpx = GPX(pt(42, 1) + pt(42.02, 1), wpts)
    .replace('<metadata>', '<metadata><bounds minlat="42" minlon="1" maxlat="42.02" maxlon="1"/>');
  const { text, waypointsRemoved } = GPXEdit.stripPrivateExtras(gpx, inZone);
  assertEq(waypointsRemoved, 1);
  assert(!text.includes('Home'), 'Home waypoint must be removed');
  assert(text.includes('Summit'), 'waypoint outside the zone must stay');
  assert(!text.includes('bounds'), 'bounds must be removed');
  assertEq(GPXParser.parse(text).points.length, 2, 'track points are untouched');
});

test('the jump between track segments is not counted as distance or gain', () => {
  // Two 0.01° segments (≈1.11 km each), ~1° apart (≈111 km) with a 500 m climb across the gap.
  const gpx = `<?xml version="1.0"?>
<gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1"><trk>
  <trkseg>${pt(42, 1, 100) + pt(42.01, 1, 110)}</trkseg>
  <trkseg>${pt(43, 1, 600) + pt(43.01, 1, 620)}</trkseg>
</trk></gpx>`;
  const r = GPXParser.parse(gpx);
  assertEq(r.points.length, 4);
  assert(Math.abs(r.stats.totalDistance - 2.224) < 0.02, 'got ' + r.stats.totalDistance);
  assertEq(r.stats.elevationGain, 30); // +10 and +20, not the +490 across the gap
  assertEq(r.stats.cumulativeDistances.length, 4);
  assertEq(r.stats.cumulativeDistances[2], r.stats.cumulativeDistances[1]);
});

test('simplifyGpxForSharing re-escapes ele/time so they cannot inject markup', () => {
  const evil = '1&lt;/ele&gt;&lt;/trkpt&gt;&lt;wpt lat="0" lon="0"&gt;&lt;name&gt;x&lt;/name&gt;&lt;/wpt&gt;&lt;trkpt lat="0" lon="0"&gt;&lt;ele&gt;2';
  const pts = Array.from({ length: 50 }, (_, i) =>
    `<trkpt lat="${42 + i * 0.001}" lon="${1 + (i % 2) * 0.001}"><ele>${i === 10 ? evil : 100 + i}</ele></trkpt>`).join('');
  const out = GPXEdit.simplifyGpxForSharing(GPX(pts));
  const r = GPXParser.parse(out); // must still be valid XML
  assertEq(r.waypoints.length, 0, 'no waypoint may be injected');
  assert(r.points.every(p => p.lat > 41), 'no injected track point at 0,0');
});

test('route name comes from metadata or track, never from a waypoint', () => {
  const wpts = '<wpt lat="42" lon="1"><name>Parking</name><desc>Free</desc></wpt>';
  const gpx = `<?xml version="1.0"?>
<gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1">${wpts}
  <trk><name>Ridge loop</name><desc>Nice</desc><trkseg>${pt(42, 1) + pt(42.01, 1)}</trkseg></trk></gpx>`;
  const r = GPXParser.parse(gpx);
  assertEq(r.metadata.name, 'Ridge loop');
  assertEq(r.metadata.description, 'Nice');
  assertEq(r.waypoints[0].name, 'Parking');
});

test('GPX 1.0 header fields directly under <gpx> are still read', () => {
  const gpx = `<?xml version="1.0"?>
<gpx version="1.0" creator="t" xmlns="http://www.topografix.com/GPX/1/0">
  <name>Old file</name><desc>From 2010</desc><author>Someone</author>
  <trk><trkseg>${pt(42, 1) + pt(42.01, 1)}</trkseg></trk></gpx>`;
  const r = GPXParser.parse(gpx);
  assertEq(r.metadata.name, 'Old file');
  assertEq(r.metadata.description, 'From 2010');
  assertEq(r.metadata.author, 'Someone');
});

test('very long tracks do not crash the elevation stats', () => {
  const n = 200000;
  const pts = new Array(n);
  for (let i = 0; i < n; i++) pts[i] = pt(42 + i * 1e-6, 1, i % 1000);
  const r = GPXParser.parse(GPX(pts.join('')));
  assertEq(r.stats.maxElevation, 999);
  assertEq(r.stats.minElevation, 0);
});

test('trimGpxToRange indexes only valid points, like the trim picker', () => {
  // The 2nd point is invalid; the picker sees 4 valid points and asks for 1..2.
  const out = GPXEdit.trimGpxToRange(GPX(pt(42, 1) + pt(999, 1) + pt(42.01, 1) + pt(42.02, 1) + pt(42.03, 1)), 1, 2);
  const r = GPXParser.parse(out);
  assertEq(r.points.length, 2);
  assertEq(r.points[0].lat, 42.01);
  assertEq(r.points[1].lat, 42.02);
});

test('edits insert elements in GPX schema order', () => {
  const base = `<?xml version="1.0"?>
<gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><time>2024-01-01T00:00:00Z</time></metadata>
  <trk><trkseg><trkpt lat="42" lon="1"><ele>1</ele><name>a</name></trkpt><trkpt lat="42.01" lon="1"><ele>2</ele></trkpt></trkseg></trk></gpx>`;
  const meta = GPXEdit.patchGpxMeta(base, { name: 'N', description: 'D', author: 'A' });
  const doc = new DOMParser().parseFromString(meta, 'application/xml');
  const kids = el => Array.from(el.children).map(c => c.localName).join(',');
  assertEq(kids(doc.getElementsByTagName('metadata')[0]), 'name,desc,author,time');
  assertEq(kids(doc.getElementsByTagName('trk')[0]), 'name,trkseg');
  const baked = GPXEdit.bakeOverrideDurationIntoGpx(base, 3600);
  const pt0 = new DOMParser().parseFromString(baked, 'application/xml').getElementsByTagName('trkpt')[0];
  assertEq(kids(pt0), 'ele,time,name');
});

// ── Terrain (pure analysis on synthetic OSM data, no network) ──

test('classifyWay maps OSM tags to surface categories', () => {
  const c = Terrain.classifyWay;
  assertEq(c({ highway: 'secondary' }), 'paved');
  assertEq(c({ highway: 'track', tracktype: 'grade2' }), 'gravel');
  assertEq(c({ highway: 'track' }), 'dirt');
  assertEq(c({ highway: 'track', surface: 'asphalt' }), 'paved');
  assertEq(c({ highway: 'path' }), 'trail');
  assertEq(c({ highway: 'path', surface: 'ground' }), 'trail');
  assertEq(c({ highway: 'path', sac_scale: 'alpine_hiking' }), 'alpine');
  assertEq(c({ highway: 'path', surface: 'rock' }), 'alpine');
  assertEq(c({ highway: 'via_ferrata' }), 'alpine');
  assertEq(c({ highway: 'service', surface: 'gravel' }), 'gravel');
});

test('restrictionsOf reports closures, access limits and seasonal rules', () => {
  const r = Terrain.restrictionsOf({ highway: 'track', access: 'no', foot: 'yes', 'motor_vehicle:conditional': 'no @ (Nov-May)' });
  assertEq(r.length, 2);
  assertEq(r[0].text, 'access=no (foot=yes)');
  assertEq(r[1].kind, 'seasonal');
  assertEq(r[1].text, 'motor_vehicle: no @ (Nov-May)');
  assertEq(Terrain.restrictionsOf({ highway: 'construction' })[0].kind, 'construction');
  assertEq(Terrain.restrictionsOf({ highway: 'path' }).length, 0);
});

test('analyze splits a route by surface and finds crossings and restrictions', () => {
  // Straight 2 km track going north along lon 1.0: first km on a T2 path, second km
  // on a gravel track with a seasonal closure. A stream crosses at ~0.5 km with no
  // bridge, and a ford node sits on the track at ~1.5 km.
  const pts = [];
  for (let i = 0; i <= 200; i++) pts.push({ lat: 42 + i * 0.00009, lon: 1 });
  const r0 = GPXParser.parse(GPX(pts.map(p => pt(p.lat, p.lon)).join('')));
  const line = (a, b) => [{ lat: a, lon: 1 }, { lat: b, lon: 1 }];
  const elements = [
    { type: 'way', tags: { highway: 'path', sac_scale: 'mountain_hiking', name: 'Cami' }, geometry: line(41.9999, 42.009) },
    { type: 'way', tags: { highway: 'track', tracktype: 'grade2', 'motor_vehicle:conditional': 'no @ (Dec-Apr)' }, geometry: line(42.009, 42.0181) },
    { type: 'way', tags: { waterway: 'stream', name: 'Riu Test' }, geometry: [{ lat: 42.0045, lon: 0.999 }, { lat: 42.0045, lon: 1.001 }] },
    { type: 'node', tags: { ford: 'yes' }, lat: 42.0135, lon: 1.00001 },
  ];
  const r = Terrain.analyze(r0.points, r0.stats.cumulativeDistances, elements);
  assert(Math.abs(r.totals.trail - 1.0) < 0.06, 'trail km ' + r.totals.trail);
  assert(Math.abs(r.totals.gravel - 1.0) < 0.06, 'gravel km ' + r.totals.gravel);
  assert(r.totals.unknown < 0.06, 'unknown km ' + r.totals.unknown);
  assertEq(r.hardest.grade, 2);
  assertEq(r.crossings.length, 2);
  assertEq(r.crossings[0].kind, 'stream');
  assertEq(r.crossings[0].name, 'Riu Test');
  assert(Math.abs(r.crossings[0].km - 0.5) < 0.05, 'stream at km ' + r.crossings[0].km);
  assertEq(r.crossings[1].kind, 'ford');
  assertEq(r.restrictions.length, 1);
  assertEq(r.restrictions[0].text, 'motor_vehicle: no @ (Dec-Apr)');
  assert(r.lines.length >= 2 && r.lines.every(l => l.latlngs.length >= 2), 'overlay lines');
});

test('analyze skips streams crossed on a mapped bridge', () => {
  const pts = [];
  for (let i = 0; i <= 50; i++) pts.push({ lat: 42 + i * 0.00009, lon: 1 });
  const r0 = GPXParser.parse(GPX(pts.map(p => pt(p.lat, p.lon)).join('')));
  const elements = [
    { type: 'way', tags: { highway: 'path' }, geometry: [{ lat: 41.9999, lon: 1 }, { lat: 42.0021, lon: 1 }] },
    { type: 'way', tags: { highway: 'path', bridge: 'yes' }, geometry: [{ lat: 42.0021, lon: 1 }, { lat: 42.0024, lon: 1 }] },
    { type: 'way', tags: { highway: 'path' }, geometry: [{ lat: 42.0024, lon: 1 }, { lat: 42.0046, lon: 1 }] },
    { type: 'way', tags: { waterway: 'stream' }, geometry: [{ lat: 42.00225, lon: 0.999 }, { lat: 42.00225, lon: 1.001 }] },
  ];
  const r = Terrain.analyze(r0.points, r0.stats.cumulativeDistances, elements);
  assertEq(r.crossings.length, 0);
});

test('summarizeFlow compares this week to the median of the past year', () => {
  const time = [], q = [];
  for (let i = 0; i < 60; i++) { time.push('2026-01-' + String(i + 1).padStart(2, '0')); q.push(i % 2 ? 1 : 3); }
  time.push('2026-12-21', '2026-12-22'); q.push(4, 9);
  const f = Terrain.summarizeFlow({ time, river_discharge: q }, '2026-12-21');
  assertEq(f.usual, 3);
  assertEq(f.peak, 9);
  assertEq(f.peakDate, '2026-12-22');
  assertEq(f.ratio, 3);
  assertEq(Terrain.summarizeFlow({ time: ['2026-12-21'], river_discharge: [1] }, '2026-12-21'), null);
});

test('drawn stretches are filled with a point every ~25 m, keeping the clicks', () => {
  // Two legs: ~111 m north, then back to the start.
  const clicks = [{ lat: 42, lon: 1 }, { lat: 42.001, lon: 1 }, { lat: 42, lon: 1 }];
  const pts = TrackCreator.densify(clicks);
  assertEq(pts.length, 9); // 4 steps per ~111 m leg: 1 + 4 + 4
  assertEq(pts[0].lat, 42);
  assertEq(pts[4].lat, 42.001); // the middle click is kept exactly
  for (let i = 1; i < pts.length; i++) {
    const m = GPXParser.haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon) * 1000;
    assert(m > 20 && m < 30, 'step ' + m.toFixed(1) + ' m');
  }
  assert(pts.every(p => p.ele === null), 'heights are filled in later');
});

test('densify caps very long drawn lines instead of creating huge point counts', () => {
  const pts = TrackCreator.densify([{ lat: 40, lon: -3 }, { lat: 48, lon: 2 }]); // ~950 km
  assert(pts.length <= 2001, 'got ' + pts.length + ' points');
  assertEq(pts[pts.length - 1].lat, 48);
});

// ── Mountain weather helpers ──

test('highPoint finds the highest point with a valid elevation', () => {
  const h = MountainWeather.highPoint([{ lat: 1, lon: 1, ele: 500 }, { lat: 2, lon: 2, ele: null }, { lat: 3, lon: 3, ele: 2400 }]);
  assertEq(h.ele, 2400); assertEq(h.lat, 3);
  assertEq(MountainWeather.highPoint([{ lat: 1, lon: 1, ele: null }]), null);
  assert(MountainWeather.needsSummitForecast({ ele: 2400 }, 1400), 'summit 1000 m above the forecast altitude');
  assert(!MountainWeather.needsSummitForecast({ ele: 1500 }, 1400), 'flat route: no second request');
});

test('stormRisk needs both instability and rain, or a thunderstorm code', () => {
  assertEq(MountainWeather.stormRisk(2000, 10, 2), 0);  // energy but no trigger
  assertEq(MountainWeather.stormRisk(100, 90, 61), 0);  // rain but stable air
  assertEq(MountainWeather.stormRisk(900, 25, 80), 1);
  assertEq(MountainWeather.stormRisk(1600, 40, 80), 2);
  assertEq(MountainWeather.stormRisk(0, 0, 95), 2);
});

test('stormHours and formatHourRanges report afternoon storm windows', () => {
  const time = [], cape = [], prob = [], code = [];
  for (let h = 0; h < 24; h++) {
    time.push(`2026-07-10T${String(h).padStart(2, '0')}:00`);
    const storm = (h >= 13 && h <= 15) || h === 17;
    cape.push(storm ? 1800 : 100); prob.push(storm ? 50 : 5); code.push(storm ? 80 : 1);
  }
  const hours = MountainWeather.stormHours({ time, cape, precipitation_probability: prob, weathercode: code }, '2026-07-10');
  assertEq(hours.length, 4);
  assertEq(MountainWeather.formatHourRanges(hours.map(x => x.hour)), '13:00–16:00, 17:00–18:00');
});

test('freezingLevel uses the lowest daylight value', () => {
  const hourly = {
    time: ['2026-12-21T03:00', '2026-12-21T10:00', '2026-12-21T14:00', '2026-12-22T10:00'],
    freezing_level_height: [900, 1900, 2100, 500],
    is_day: [0, 1, 1, 1],
  };
  assertEq(MountainWeather.freezingLevel(hourly, '2026-12-21'), 1900); // the 03:00 night value is ignored
  assertEq(MountainWeather.freezingLevel(hourly, '2026-12-25'), null);
});

test('latestStart finishes the route 30 min before sunset', () => {
  const r = MountainWeather.latestStart('2026-12-21T08:19', '2026-12-21T17:32', 4.5 * 3600);
  assertEq(r.latest, '12:30'); // 17:32 − 30 min − 4h30 = 12:32, rounded down to 5 min
  assertEq(r.sunset, '17:32');
  assert(MountainWeather.latestStart('2026-12-21T08:19', '2026-12-21T17:32', 10 * 3600).tooLong, 'longer than daylight');
  assertEq(MountainWeather.latestStart('2026-12-21T08:19', '2026-12-21T17:32', 0), null);
});

test('UV and low-visibility helpers', () => {
  const time = ['2026-07-10T09:00', '2026-07-10T12:00', '2026-07-10T13:00', '2026-07-10T22:00'];
  const uv = MountainWeather.uvForDay({ time, uv_index: [3, 7.2, 6.1, 0] }, '2026-07-10');
  assertEq(uv.max, 7.2);
  assertEq(MountainWeather.formatHourRanges(uv.hours), '12:00–14:00');
  assertEq(MountainWeather.uvCategory(7.2), 'high');
  assertEq(MountainWeather.uvCategory(9), 'very high');
  const vis = MountainWeather.lowVisibility({ time, visibility: [300, 5000, 800, 50], is_day: [1, 1, 1, 0] }, '2026-07-10');
  assertEq(vis.minM, 300); // the 22:00 night fog is ignored
  assertEq(vis.hours.join(), '09,13');
  assertEq(MountainWeather.lowVisibility({ time, visibility: [9000, 9000, 9000, 9000] }, '2026-07-10'), null);
});

test('ensembleDay measures how much the forecast runs agree', () => {
  // 10 runs over one day (2 hours): 3 runs bring 2 mm of rain; max temps 4…13 °C.
  const h = { time: ['2026-07-10T12:00', '2026-07-10T13:00'] };
  for (let m = 0; m < 10; m++) {
    const sfx = m === 0 ? '' : '_member' + String(m).padStart(2, '0');
    h['precipitation' + sfx] = m < 3 ? [1, 1] : [0, 0];
    h['temperature_2m' + sfx] = [4 + m, 3 + m];
    h['wind_speed_10m' + sfx] = [10, 12];
    h['wind_gusts_10m' + sfx] = [20, 25];
  }
  const d = MountainWeather.ensembleDay(h, '2026-07-10');
  assertEq(d.runs, 10);
  assertEq(d.rainChance, 30);
  assert(Math.abs(d.tempMax[0] - 4.9) < 0.01 && Math.abs(d.tempMax[1] - 12.1) < 0.01, 'p10–p90 ' + d.tempMax);
  assertEq(d.confidence, 'low'); // 7 °C spread between runs
  assertEq(MountainWeather.confidenceOf(5, [10, 12], [20, 30]), 'high');
  assertEq(MountainWeather.confidenceOf(50, [10, 11], [20, 25]), 'low');  // runs split on rain
  assertEq(MountainWeather.confidenceOf(25, [10, 12], [20, 25]), 'medium');
  const hr = MountainWeather.ensembleHour(h, '2026-07-10T12:00');
  assertEq(hr.rainChance, 30);
  assertEq(MountainWeather.ensembleDay(h, '2026-07-11'), null);
});

// ── Air quality, pollen and sea helpers ──

test('airForDay reports the worst daytime EAQI and its main pollutant', () => {
  const time = ['2026-07-10T03:00', '2026-07-10T10:00', '2026-07-10T15:00'];
  const a = AirSea.airForDay({
    time, european_aqi: [95, 30, 65],          // the 03:00 value is outside daytime
    european_aqi_ozone: [0, 20, 65], european_aqi_pm2_5: [95, 30, 20],
  }, '2026-07-10');
  assertEq(a.aqi, 65);
  assertEq(a.label, 'Poor');
  assertEq(a.mainPollutant, 'ozone');
  assertEq(AirSea.aqiBand(15).label, 'Good');
  assertEq(AirSea.airForDay({ time, european_aqi: [null, null, null] }, '2026-07-10'), null);
});

test('pollenForDay ranks types and tells "none" from "no data"', () => {
  const time = ['2026-05-10T12:00'];
  const p = AirSea.pollenForDay({ time, grass_pollen: [70], birch_pollen: [12], ragweed_pollen: [0] }, '2026-05-10');
  assertEq(p.types.length, 2);
  assertEq(p.types[0].label, 'grass');
  assertEq(p.types[0].levelLabel, 'high');      // 70 grains/m³: Met Office "high" band (50–149)
  assertEq(p.types[1].levelLabel, 'low');
  assertEq(AirSea.pollenForDay({ time, grass_pollen: [0] }, '2026-05-10').types.length, 0); // data, but none
  assertEq(AirSea.pollenForDay({ time, grass_pollen: [null] }, '2026-05-10'), null);        // no data (outside Europe)
  assertEq(AirSea.pollenLevel('ragweed_pollen', 25), 2); // weeds use a lower scale
});

test('seaDays summarises waves, swell and sea temperature; null inland', () => {
  const marine = {
    daily: { time: ['2026-07-10'], wave_height_max: [1.44], wave_direction_dominant: [238], wave_period_max: [6], swell_wave_height_max: [1.1] },
    hourly: { time: ['2026-07-10T00:00', '2026-07-10T12:00'], sea_surface_temperature: [15, 16] },
  };
  const d = AirSea.seaDays(marine)[0];
  assertEq(d.state, 'moderate');
  assertEq(d.from, 'SW');
  assertEq(d.sst, 15.5);
  assertEq(AirSea.seaDays({ daily: { time: ['2026-07-10'], wave_height_max: [null] } }), null);
  assertEq(AirSea.compass(355), 'N');
  assertEq(AirSea.seaState(0.3), 'smooth');
});

// ── Water/shelters/summits, avalanche regions, transit ──

test('analyze lists water, huts and summits near the route, ignoring far or irrelevant ones', () => {
  const pts = [];
  for (let i = 0; i <= 100; i++) pts.push({ lat: 42 + i * 0.0001, lon: 1 });
  const r0 = GPXParser.parse(GPX(pts.map(p => pt(p.lat, p.lon)).join('')));
  const els = [
    { type: 'way', tags: { highway: 'path' }, geometry: [{ lat: 41.9999, lon: 1 }, { lat: 42.0101, lon: 1 }] },
    { type: 'node', tags: { amenity: 'drinking_water' }, lat: 42.002, lon: 1.0005 },               // ~40 m off, km ~0.22
    { type: 'node', tags: { natural: 'spring', drinking_water: 'no' }, lat: 42.003, lon: 1 },        // not drinkable: skipped
    { type: 'way', tags: { tourism: 'alpine_hut', name: 'Refugi Test', ele: '2100' }, center: { lat: 42.006, lon: 1.0015 } }, // ~120 m off
    { type: 'node', tags: { natural: 'peak', name: 'Far Peak', ele: '2500' }, lat: 42.008, lon: 1.005 },  // ~410 m off: skipped
    { type: 'node', tags: { natural: 'peak', name: 'Tuc', ele: '2300' }, lat: 42.01, lon: 1.0002 },
    { type: 'node', tags: { amenity: 'shelter', shelter_type: 'public_transport' }, lat: 42.004, lon: 1 }, // bus stop: skipped
  ];
  const r = Terrain.analyze(r0.points, r0.stats.cumulativeDistances, els);
  assertEq(r.pois.map(p => p.kind + ':' + (p.name || p.label)).join(), 'water:Drinking water,shelter:Refugi Test,peak:Tuc');
  assert(Math.abs(r.pois[0].km - 0.22) < 0.03, 'water at km ' + r.pois[0].km);
  assertEq(r.pois[2].ele, 2300);
});

test('avalanche: point in region shapes, file choice and ratings', () => {
  const square = { type: 'Polygon', coordinates: [[[1, 42], [2, 42], [2, 43], [1, 43], [1, 42]]] };
  const holed = { type: 'Polygon', coordinates: [[[1, 42], [2, 42], [2, 43], [1, 43], [1, 42]], [[1.4, 42.4], [1.6, 42.4], [1.6, 42.6], [1.4, 42.6], [1.4, 42.4]]] };
  assert(Avalanche.inGeometry(1.5, 42.5, square), 'inside');
  assert(!Avalanche.inGeometry(1.5, 42.5, holed), 'in the hole');
  assert(!Avalanche.inGeometry(3, 42.5, square), 'outside');
  const feats = [{ properties: { id: 'AD-01' }, geometry: square }, { properties: { id: 'FR-66' }, geometry: { type: 'MultiPolygon', coordinates: [[[[2, 42], [3, 42], [3, 43], [2, 43], [2, 42]]]] } }];
  assertEq(Avalanche.regionsForPoints(feats, [{ lat: 42.5, lon: 1.5 }, { lat: 42.5, lon: 2.5 }]).join(), 'AD-01,FR-66');
  // Aran sits in Catalonia (ES-CT) but has its own service, ES-CT-L; Spain's 7.6 MB country file is skipped.
  assertEq(Avalanche.candidateFiles('es', 'ES-CT', ['ES-CT-L-01:am', 'ES-AR-02', 'AD-01']).join(), 'ES-CT-L,ES-CT');
  assertEq(Avalanche.candidateFiles('at', 'AT-7', ['AT-07-14']).join(), 'AT-07,AT');
  assertEq(Avalanche.candidateFiles('ad', null, []).join(), 'AD');
  const ratings = { 'AD-01': 3, 'AD-01:high': 3, 'AD-01:low': 2, 'AD-01:am': 2, 'AD-01:pm': 3, 'AD-02': 0 };
  const r = Avalanche.ratingFor(ratings, 'AD-01');
  assertEq(Avalanche.describe(r), '3 · considerable — 3 higher up, 2 lower down — rising to 3 in the afternoon');
  assertEq(Avalanche.ratingFor(ratings, 'AD-02'), null); // 0 = no rating
  assertEq(Avalanche.ratingFor(ratings, 'XX-01'), null);
});

test('transit summarize: legs, changes and the walk at the trailhead', () => {
  const it = {
    startTime: '2026-12-26T06:10:00Z', endTime: '2026-12-26T10:04:00Z', duration: 14040, transfers: 1,
    legs: [
      { mode: 'WALK', duration: 600, from: { name: 'START' }, to: { name: 'Stop A' } },
      { mode: 'BUS', routeShortName: 'L0394', duration: 8220, from: { name: 'Stop A' }, to: { name: 'Ponts' }, headsign: 'Ponts' },
      { mode: 'REGIONAL_RAIL', routeShortName: 'R3', duration: 3600, from: { name: 'Ponts' }, to: { name: 'Village' } },
      { mode: 'WALK', duration: 2700, from: { name: 'Village' }, to: { name: 'END' } },
    ],
  };
  const s = Transit.summarize(it, 'to');
  assertEq(s.durationMin, 234);
  assertEq(s.legs.map(l => l.icon + (l.line || '')).join(' '), '🚶 🚌L0394 🚆R3 🚶');
  assertEq(s.trailheadWalkMin, 45);
  assertEq(Transit.summarize(it, 'from').trailheadWalkMin, 10); // going home: the first walk is at the route's end
});

// ── ℹ️ Route info card ──

test('gradientBreakdown splits climbing and descending distance by steepness', () => {
  // 1 km flat, then 500 m up at 10% (moderate), then 250 m down at 25% (very steep).
  const pts = [], ele = [];
  const N = 1750;
  for (let m = 0; m <= N; m += 10) {
    const e = m <= 1000 ? 100 : m <= 1500 ? 100 + (m - 1000) * 0.10 : 150 - (m - 1500) * 0.25;
    pts.push({ lat: 42 + m / 111320, lon: 1, ele: e });
  }
  const cum = pts.map((_, i) => i * 0.01); // 10 m per point
  const g = RouteInfo.gradientBreakdown(pts, cum);
  assert(Math.abs(g.flat - 1000) <= 50, 'flat ' + g.flat);
  assert(Math.abs(g.bands.moderate.up - 500) <= 50, 'moderate up ' + g.bands.moderate.up);
  assert(Math.abs(g.bands.verysteep.down - 250) <= 50, 'very steep down ' + g.bands.verysteep.down);
  assertEq(g.bands.gentle.up + g.bands.steep.up, 0);
  assertEq(RouteInfo.gradientBreakdown([{ lat: 1, lon: 1, ele: null }, { lat: 1.1, lon: 1, ele: null }], [0, 1]), null);
  assertEq(RouteInfo.bandOf(1.5), null);
  assertEq(RouteInfo.bandOf(12), 'steep');
});

test('groupsOf maps OSM tags to surface, road type and hiking grade', () => {
  assertEq(JSON.stringify(RouteInfo.groupsOf({ highway: 'path', surface: 'ground', sac_scale: 'mountain_hiking' })),
    JSON.stringify({ surface: 'unpaved', type: 'path', sac: 'mountain_hiking' }));
  assertEq(RouteInfo.groupsOf({ highway: 'track' }).surface, 'undefined');
  assertEq(RouteInfo.groupsOf({ highway: 'track' }).type, 'track');
  assertEq(RouteInfo.groupsOf({ highway: 'secondary', surface: 'asphalt' }).type, 'main');
  assertEq(RouteInfo.groupsOf(null).type, 'offpath');
  const rows = RouteInfo.rows(RouteInfo.TYPES, { path: 4.5, track: 0.46, main: 0.001 });
  assertEq(rows.map(r => r.label).join(), 'Forest / field track,Footpath'); // schema order; tiny 1 m stretch dropped
});

test('terrain analysis records km per surface, road type and hiking grade', () => {
  const pts = [];
  for (let i = 0; i <= 100; i++) pts.push({ lat: 42 + i * 0.0001, lon: 1 });
  const r0 = GPXParser.parse(GPX(pts.map(p => pt(p.lat, p.lon)).join('')));
  const els = [
    { type: 'way', tags: { highway: 'path', surface: 'rock', sac_scale: 'alpine_hiking' }, geometry: [{ lat: 41.9999, lon: 1 }, { lat: 42.005, lon: 1 }] },
    { type: 'way', tags: { highway: 'track' }, geometry: [{ lat: 42.005, lon: 1 }, { lat: 42.0101, lon: 1 }] },
  ];
  const r = Terrain.analyze(r0.points, r0.stats.cumulativeDistances, els);
  assert(Math.abs(r.surfaceKm.rock - 0.556) < 0.04, 'rock ' + r.surfaceKm.rock);
  assert(Math.abs(r.surfaceKm.undefined - 0.556) < 0.04, 'undefined ' + r.surfaceKm.undefined);
  assert(Math.abs(r.typeKm.path - 0.556) < 0.04 && Math.abs(r.typeKm.track - 0.556) < 0.04, 'types ' + JSON.stringify(r.typeKm));
  assert(Math.abs(r.sacKm.alpine_hiking - 0.556) < 0.04, 'sac ' + JSON.stringify(r.sacKm));
});

test('smoothElevations turns a stepped elevation model back into a slope', () => {
  // A steady 10% climb sampled every 25 m, but returned as 90 m-grid steps (stairs).
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const m = i * 25, ele = 1000 + Math.floor(m / 90) * 9; // +9 m every 90 m ≈ 10%
    pts.push({ lat: 42 + m / 111320, lon: 1, ele });
  }
  const stepsBefore = pts.slice(1).filter((p, i) => p.ele === pts[i].ele).length;
  TrackCreator.smoothElevations(pts);
  const flatAfter = pts.slice(5, -5).filter((p, i) => Math.abs(p.ele - pts[i + 4].ele) < 0.01).length;
  assert(stepsBefore > 20, 'stairs before: ' + stepsBefore);
  assertEq(flatAfter, 0); // in the middle no 25 m step is flat any more
  for (let i = 6; i < 34; i++) {
    const pct = (pts[i + 1].ele - pts[i].ele) / 25 * 100;
    assert(pct > 5 && pct < 15, `step ${i}: ${pct.toFixed(1)}%`);
  }
});

test('stepDirections keeps a jittery climb in one direction', () => {
  // 1 km climbing at 8%, with every other 20 m step flat (stairs).
  const profile = [];
  for (let i = 0; i <= 50; i++) profile.push({ dist: i * 0.02, ele: 1000 + Math.floor(i / 2) * 3.2 });
  const dirs = RouteInfo.stepDirections(profile);
  assert(dirs.slice(1).every(d => d === 'up'), dirs.join(','));
  const flat = RouteInfo.stepDirections([{ dist: 0, ele: 5 }, { dist: 0.1, ele: 5 }, { dist: 0.2, ele: 5 }]);
  assertEq(flat.slice(1).join(), 'flat,flat');
});

test('ICGC (Catalonia) bulletin: zones, validity and the two danger levels', () => {
  assertEq(Avalanche.icgcZoneFor('ES-CT-PA'), '3');
  assertEq(Avalanche.icgcZoneFor('ES-CT-L-04'), '1');
  assertEq(Avalanche.icgcZoneFor('AD-01'), null);
  const en = { id_zona: '1', nom_zona: 'Aran - Franja Nord Pallaresa', grau_perill_primari: '2', grau_perill_secundari: '3',
    databutlleti: '2026-12-19', datavalidesabutlleti: '2026-12-21', perill_text: null,
    problems: [{ tipus_situacio: 'New snow', priority: '3' }, { tipus_situacio: 'Wind-drifted snow', priority: '1' }] };
  const ca = { ...en, perill_text: 'MODERAT (2), diumenge.\nMARCAT (3), per dilluns.\n', problems: [] };
  const zone = Avalanche.parseIcgcZone(en, ca);
  assertEq(zone.text, 'MODERAT (2), diumenge. MARCAT (3), per dilluns.');
  assertEq(zone.problems.join(), 'Wind-drifted snow,New snow'); // by ICGC's priority
  // The text names the days: Monday 21 Dec is MARCAT (3), Sunday 20 Dec is MODERAT (2).
  assertEq(JSON.stringify(Avalanche.levelsByWeekday(zone.text)), JSON.stringify({ 0: 2, 1: 3 }));
  assertEq(Avalanche.icgcRatingFor(zone, '2026-12-21').max, 3);
  assertEq(Avalanche.icgcRatingFor(zone, '2026-12-20').max, 2);
  assertEq(Avalanche.describeIcgc(Avalanche.icgcRatingFor(zone, '2026-12-20')), '2 · moderate — wind-drifted snow, new snow');
  // Without day names in the text: the higher level, flagged as such.
  const r = Avalanche.icgcRatingFor({ ...zone, text: null }, '2026-12-21');
  assertEq(r.max, 3);
  assertEq(Avalanche.describeIcgc(r), 'up to 3 · considerable (2 on the other day the bulletin covers) — wind-drifted snow, new snow');
  assertEq(Avalanche.icgcRatingFor(zone, '2026-12-22'), null); // expired
  assertEq(Avalanche.icgcRatingFor(zone, '2026-12-18'), null); // before it was issued
  const none = Avalanche.parseIcgcZone({ ...en, grau_perill_primari: '0', grau_perill_secundari: null }, null);
  assertEq(Avalanche.icgcRatingFor(none, '2026-12-20').max, 0); // no level issued
});

// ── Route sheet helpers ──

test('profileSvg draws an escaped, scaled elevation profile with marks', () => {
  const profile = [{ dist: 0, ele: 1200 }, { dist: 2, ele: 1800 }, { dist: 4, ele: 1500 }];
  const svg = RouteInfo.profileSvg(profile, { marks: [{ dist: 2, label: '<1>' }] });
  assert(svg.startsWith('<svg') && svg.endsWith('</svg>'), 'svg element');
  assert(svg.includes('&lt;1&gt;') && !svg.includes('<1>'), 'labels are escaped');
  assert(svg.includes('>1200<') && svg.includes('>1800<'), 'elevation axis covers the range');
  assertEq(RouteInfo.profileSvg([{ dist: 0, ele: null }]), '');
  assertEq(RouteInfo.niceStep(1000, 4), 250);
  assertEq(RouteInfo.niceStep(8.9, 8), 2); // 0, 2, 4, 6, 8 km on an 8.9 km route
});

test('emergencyNumber: 112 across Europe, local numbers elsewhere', () => {
  assertEq(RouteInfo.emergencyNumber('AD'), '112');
  assertEq(RouteInfo.emergencyNumber('es'), '112');
  assertEq(RouteInfo.emergencyNumber('US'), '911');
  assertEq(RouteInfo.emergencyNumber(null), '112');
});

// ── Translations (I18n) ──

test('t() falls back to English and fills placeholders', () => {
  assertEq(t('Analyse terrain'), 'Analyse terrain');
  assertEq(t('{n} min walk to the start', { n: 34 }), '34 min walk to the start');
  assertEq(t('Hello {who}', {}), 'Hello {who}'); // unknown placeholder left visible, not "undefined"
});

test('tn() picks the plural form, including dictionary plural entries', () => {
  assertEq(tn('{n} change', '{n} changes', 1), '1 change');
  assertEq(tn('{n} change', '{n} changes', 3), '3 changes');
  I18n.add(I18n.lang, { '{n} test items': { one: 'ONE {n}', other: 'MANY {n}' } });
  assertEq(tn('{n} test item', '{n} test items', 1), 'ONE 1');
  assertEq(tn('{n} test item', '{n} test items', 5), 'MANY 5');
});

// ── Huts (refuges.info + OpenStreetMap) ──

const RI_SAMPLE = { features: [
  { geometry: { coordinates: [1.6, 42.4855] }, properties: { id: 5413, nom: 'Refuge de Fontverd', type: { id: 7, valeur: 'cabane non gardée' },
    coord: { alt: 1875 }, places: { valeur: 14 }, etat: { valeur: '' }, lien: 'https://www.refuges.info/point/5413/x/',
    date: { derniere_modif: '2024-12-29 15:33:52+01' },
    info_comp: { eau: { valeur: 'Oui' }, cheminee: { valeur: 'Oui' }, couvertures: { valeur: 'Non' }, manque_un_mur: { valeur: 'Non' } } } },
  { geometry: { coordinates: [1.6, 42.495] }, properties: { id: 2, nom: 'Font', type: { id: 23, valeur: "point d'eau" }, coord: { alt: 0 } } },
  { geometry: { coordinates: [1.6, 42.49] }, properties: { id: 3, nom: 'Ruin?', type: { id: 28, valeur: 'bâtiment à investiguer' } } },
  { geometry: { coordinates: [1.65, 42.4855] }, properties: { id: 4, nom: 'Far hut', type: { id: 10, valeur: 'refuge gardé' }, etat: { valeur: 'Fermée' } } },
] };

test('parseRefugesInfo reads kinds, places, facilities and status, and drops unverified buildings', () => {
  const huts = Huts.parseRefugesInfo(RI_SAMPLE);
  assertEq(huts.length, 3);
  const f = huts[0];
  assertEq(f.kind, 'unstaffed'); assertEq(f.places, 14); assertEq(f.ele, 1875);
  assertEq(JSON.stringify(f.facilities), JSON.stringify({ water: true, fireplace: true, blankets: false, missingWall: false }));
  assertEq(f.updated, '2024-12-29');
  assertEq(huts[1].kind, 'water'); assertEq(huts[1].ele, null);
  assertEq(huts[2].status, 'closed');
});

test('alongTrack keeps huts within 1 km and water within 150 m of the route', () => {
  const pts = []; for (let i = 0; i <= 100; i++) pts.push({ lat: 42.48 + i * 0.0002, lon: 1.6 });
  const r0 = GPXParser.parse(GPX(pts.map(p => pt(p.lat, p.lon)).join('')));
  const near = Huts.alongTrack(Huts.parseRefugesInfo(RI_SAMPLE), r0.points, r0.stats.cumulativeDistances);
  assertEq(near.map(h => h.name).join(), 'Refuge de Fontverd,Font'); // the far hut (~4 km east) is dropped
  assert(Math.abs(near[0].km - 0.61) < 0.03, 'hut at km ' + near[0].km);
  assertEq(near[0].offM, 0);
});

test('mergeShelters joins the same hut from refuges.info and OSM, keeping both details', () => {
  const ri = Huts.parseRefugesInfo(RI_SAMPLE).filter(h => h.name === 'Refuge de Fontverd').map(h => ({ ...h, km: 0.6, offM: 0 }));
  const osm = [
    { kind: 'shelter', label: 'Unstaffed hut', name: 'Refugi de Fontverd', lat: 42.4858, lon: 1.6003, website: 'https://visitandorra.com/x', operator: 'Govern' },
    { kind: 'shelter', label: 'Shelter', name: 'Cabana', lat: 42.49, lon: 1.601, km: 1.1, offM: 80 },
  ];
  const m = Huts.mergeShelters(ri, osm);
  assertEq(m.length, 2);
  assertEq(m[0].website, 'https://visitandorra.com/x');
  assertEq(m[0].places, 14);
  assertEq(m[0].sources.join(' + '), 'refuges.info + OpenStreetMap');
  assertEq(m[1].source, 'OpenStreetMap');
  assertEq(Huts.normName('Refugi de Fontverd'), Huts.normName('Refuge de Fontverd'));
});
