/**
 * Map Manager — Leaflet map, tile layers, and map controls.
 * All tile providers are free and require no API key.
 */

const MapManager = (() => {

  // ── State ───────────────────────────────────────────────────────────────────
  let map             = null;
  let currentLayerKey = 'esri-light-gray';
  let currentTile     = null;
  let trackLine       = null;
  let startMarker     = null;
  let endMarker       = null;
  let hoverMarker     = null;
  let waypointMarkers = [];
  let locationMarker    = null;
  let locationCircle    = null;
  let queryMode         = false;
  let queryPopup        = null;
  let lastQueryMs       = 0;
  let trackCreatorMode      = false;
  let trackCreatorClickCb   = null;
  let tcWaypointMarkers     = [];
  let tcPreviewLine         = null;
  let overviewLayers     = [];
  let selectedOverviewId = null;
  let heatLayer              = null;
  let overviewHeatPts        = [];
  let overviewSampledByRoute = [];   // [{ id, pts: [[lat,lng], ...] }]
  let countMarkers           = [];
  let zoomEndHandler         = null;
  let heatClickHandler       = null;
  const HEAT_THRESHOLD       = 9;   // zoom ≤ this → show heatmap instead of polylines
  let privacyZoneLayers      = [];
  let _storedPrivacyZones    = [];
  let placeMarkers           = [];
  let _storedPlaces          = [];
  let _placeCategoryFilter   = null; // null = show all categories
  let placeAddMode           = false;
  let placeAddClickCb        = null;
  let waypointAddMode        = false;
  let waypointAddClickCb     = null;

  // ── Tile layer catalogue ────────────────────────────────────────────────────
  // All sources: free, open, no API key required.
  const LAYERS = [
    {
      id: 'terrain',
      label: 'Topographic',
      source: 'OpenTopoMap',
      url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      opts: {
        maxZoom: 17,
        attribution:
          'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> contributors, '
          + '<a href="http://viewfinderpanoramas.org">SRTM</a> | '
          + 'Style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> '
          + '(<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>)',
      },
    },
    {
      id: 'roadmap',
      label: 'Street Map',
      source: 'OpenStreetMap',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      opts: {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
    },
    {
      id: 'satellite',
      label: 'Satellite',
      source: 'Esri World Imagery',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      opts: {
        maxZoom: 19,
        attribution: 'Tiles &copy; Esri — Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP',
      },
    },
    {
      id: 'esri-topo',
      label: 'Esri Topo',
      source: 'Esri World Topo Map',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
      opts: {
        maxZoom: 19,
        attribution: 'Tiles &copy; Esri — Esri, DeLorme, NAVTEQ, TomTom, Intermap, iPC, USGS, FAO, NPS, NRCAN, GeoBase, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong)',
      },
    },
    {
      id: 'cyclosm',
      label: 'Cycling',
      source: 'CyclOSM',
      url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
      opts: {
        maxZoom: 20,
        attribution:
          '<a href="https://github.com/cyclosm/cyclosm-cartocss-style/releases">CyclOSM</a> | '
          + '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> contributors',
      },
    },
    {
      id: 'hot',
      label: 'Humanitarian',
      source: 'OpenStreetMap HOT',
      url: 'https://tile-{s}.openstreetmap.fr/hot/{z}/{x}/{y}.png',
      opts: {
        subdomains: 'abc',
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> contributors | '
          + 'Style by <a href="https://www.hotosm.org/">HOT</a>',
      },
    },
    {
      id: 'esri-light-gray',
      label: 'Light',
      source: 'Esri Light Gray Canvas',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      refUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      opts: {
        maxZoom: 16,
        attribution:
          'Tiles &copy; Esri — Esri, HERE, Garmin, FAO, NOAA, USGS, '
          + '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS User Community',
      },
      refOpts: { maxZoom: 16 },
    },
    {
      id: 'esri-dark-gray',
      label: 'Dark',
      source: 'Esri Dark Gray Canvas',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      refUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      opts: {
        maxZoom: 16,
        attribution:
          'Tiles &copy; Esri — Esri, HERE, Garmin, '
          + '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS User Community',
      },
      refOpts: { maxZoom: 16 },
    },
    {
      id: 'openslopemap',
      label: 'Slope Angle (Alps)',
      source: 'OpenSlopeMap',
      baseUnder: 'esri-light-gray', // regional overlay only — needs a basemap beneath outside its coverage area
      url: 'https://tileserver{s}.openslopemap.org/OSloMap_HR_AlpsEast_16/{z}/{x}/{y}.png',
      opts: {
        subdomains: '1234',
        maxZoom: 19,
        maxNativeZoom: 16,
        attribution:
          '&copy; <a href="https://www.openslopemap.org/projekt/lizenzen/">OpenSlopeMap</a> '
          + '(<a href="https://creativecommons.org/licenses/by-sa/4.0/">CC-BY-SA 4.0</a>) | '
          + '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> contributors',
      },
    },
    {
      id: 'atesmaps-pyrenees',
      label: 'Slope Angle (Pyrenees)',
      source: 'ATES Maps',
      type: 'wms',
      baseUnder: 'esri-light-gray', // regional overlay only — needs a basemap beneath outside its coverage area
      url: 'https://geoserver.atesmaps.org/wms',
      opts: {
        layers: 'mdp:mdp_all_ok',
        format: 'image/png',
        transparent: true,
        version: '1.1.1',
        minZoom: 9,
        maxZoom: 16,
        attribution:
          '&copy; <a href="https://atesmaps.org/">ATES Maps</a> — slope angle map (Pyrenees)',
      },
    },
  ];

  // Transparent overlays drawn on top of whichever basemap is active: official
  // waymarked routes (GR/PR hiking trails, cycle and MTB routes) from Waymarked Trails.
  const WMT_ATTR = '&copy; <a href="https://waymarkedtrails.org">waymarkedtrails.org</a> '
    + '(<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>), '
    + '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  const TRAIL_OVERLAYS = [
    { id: 'wmt-hiking',  label: 'Marked hiking trails', url: 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png' },
    { id: 'wmt-cycling', label: 'Cycle routes',         url: 'https://tile.waymarkedtrails.org/cycling/{z}/{x}/{y}.png' },
    { id: 'wmt-mtb',     label: 'MTB routes',           url: 'https://tile.waymarkedtrails.org/mtb/{z}/{x}/{y}.png' },
  ];
  const trailOverlayLayers = new Map(); // id → active L.TileLayer

  function getTrailOverlays() {
    return TRAIL_OVERLAYS.map(o => ({ id: o.id, label: o.label, active: trailOverlayLayers.has(o.id) }));
  }

  function setTrailOverlay(id, on) {
    ensureMap();
    const def = TRAIL_OVERLAYS.find(o => o.id === id);
    if (!def) return;
    if (on && !trailOverlayLayers.has(id)) {
      // zIndex above the basemap tiles; routes and markers live in higher panes, so they stay on top.
      const layer = L.tileLayer(def.url, { maxZoom: 19, maxNativeZoom: 18, opacity: 0.85, zIndex: 50, attribution: WMT_ATTR });
      layer.addTo(map);
      trailOverlayLayers.set(id, layer);
    } else if (!on && trailOverlayLayers.has(id)) {
      trailOverlayLayers.get(id).remove();
      trailOverlayLayers.delete(id);
    }
  }

  // ── Initialisation (lazy — called on first showRoute) ───────────────────────

  // Builds the raw Leaflet tile layer(s) for a LAYERS entry, including its
  // optional label/reference overlay (e.g. Esri Canvas base + Reference tiles).
  function _tilesFor(layer) {
    const tile = layer.type === 'wms'
      ? L.tileLayer.wms(layer.url, layer.opts)
      : L.tileLayer(layer.url, layer.opts);
    const tiles = [tile];
    if (layer.refUrl) tiles.push(L.tileLayer(layer.refUrl, layer.refOpts));
    return tiles;
  }

  function createTileLayer(layer) {
    const tiles = _tilesFor(layer);

    if (!layer.baseUnder) return tiles.length === 1 ? tiles[0] : L.layerGroup(tiles);

    // Regional overlays (e.g. slope-angle maps) only cover a small area and
    // render transparent outside it — pair with a basemap so the rest of the
    // map isn't left blank.
    const base = LAYERS.find(l => l.id === layer.baseUnder);
    return L.layerGroup([..._tilesFor(base), ...tiles]);
  }

  function ensureMap() {
    if (map) return;

    map = L.map('map', {
      zoomControl: false,       // custom zoom buttons in toolbar
      attributionControl: true,
    });
    map.setView([20, 0], 2); // baseline default view; showRoute()'s fitBounds overrides this once a route loads

    map.createPane('privacyPane');
    map.getPane('privacyPane').style.zIndex = 401; // just above overlayPane(400), below markers(600)
    map.getPane('privacyPane').style.pointerEvents = 'none';

    const layer = LAYERS.find(l => l.id === currentLayerKey);
    currentTile = createTileLayer(layer).addTo(map);

    // Query-mode / track-creator / place-add / waypoint-add click handler
    map.on('click', e => {
      if (queryMode) handleQueryClick(e.latlng);
      if (trackCreatorMode && trackCreatorClickCb) trackCreatorClickCb(e.latlng);
      if (placeAddMode && placeAddClickCb) placeAddClickCb(e.latlng);
      if (waypointAddMode && waypointAddClickCb) waypointAddClickCb(e.latlng);
    });

    if (_storedPrivacyZones.length) _renderPrivacyZones();
    if (_storedPlaces.length) _renderPlaces();
  }

  // ── Privacy zone circles ────────────────────────────────────────────────────

  function updatePrivacyZones(zones) {
    _storedPrivacyZones = zones;
    if (!map) return;
    _renderPrivacyZones();
  }

  function _renderPrivacyZones() {
    privacyZoneLayers.forEach(l => { try { map.removeLayer(l); } catch (_) {} });
    privacyZoneLayers = [];
    for (const zone of _storedPrivacyZones) {
      const circle = L.circle([zone.lat, zone.lon], {
        pane: 'privacyPane',
        radius: (zone.radius || 2) * 1000,
        color: '#f59e0b',
        fillColor: '#f59e0b',
        fillOpacity: 0.13,
        weight: 2,
        dashArray: '6 4',
        interactive: false,
      }).addTo(map);
      const label = zone.alias || (zone.name ? zone.name.split(',')[0] : null);
      if (label) circle.bindTooltip(Util.escapeHtml(label), { sticky: true, className: 'privacy-zone-tip' });
      privacyZoneLayers.push(circle);
    }
  }

  // ── Places (global points of interest) ──────────────────────────────────────

  function setPlaceAddMode(enabled, onClick) {
    placeAddMode = enabled;
    placeAddClickCb = enabled ? onClick : null;
    if (!map) return;
    map.getContainer().style.cursor = enabled ? 'crosshair' : '';
  }

  function setWaypointAddMode(enabled, onClick) {
    waypointAddMode = enabled;
    waypointAddClickCb = enabled ? onClick : null;
    if (!map) return;
    map.getContainer().style.cursor = enabled ? 'crosshair' : '';
  }

  function updatePlaces(places, categoryFilter) {
    _storedPlaces = places || [];
    _placeCategoryFilter = categoryFilter || null;
    if (!map) return;
    _renderPlaces();
  }

  function _renderPlaces() {
    placeMarkers.forEach(m => { try { map.removeLayer(m); } catch (_) {} });
    placeMarkers = [];
    const visible = _placeCategoryFilter
      ? _storedPlaces.filter(p => p.category === _placeCategoryFilter)
      : _storedPlaces;
    for (const place of visible) {
      const emoji = typeof getPlaceCategoryEmoji === 'function' ? getPlaceCategoryEmoji(place.category) : '📍';
      const marker = L.marker([place.lat, place.lon], {
        icon: L.divIcon({
          className: 'place-marker-icon',
          html: `<span class="place-marker-emoji">${Util.escapeHtml(emoji)}</span>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
        zIndexOffset: 300,
      }).addTo(map);
      const esc = Util.escapeHtml;
      const title = esc(place.name || 'Unnamed place');
      const notes = place.notes ? `<p>${esc(place.notes)}</p>` : '';
      marker.bindPopup(`<div class="place-popup"><strong>${title}</strong>${notes}</div>`);
      placeMarkers.push(marker);
    }
  }

  function hidePlaces() {
    placeMarkers.forEach(m => { try { map.removeLayer(m); } catch (_) {} });
    placeMarkers = [];
  }

  // ── Route rendering ─────────────────────────────────────────────────────────

  function showRoute(points, stats, waypoints) {
    ensureMap();
    map.invalidateSize();
    clearRoute();

    const latlngs = points.map(p => [p.lat, p.lon]);

    trackLine = L.polyline(latlngs, { color: '#3b82f6', weight: 4, opacity: 0.9 }).addTo(map);

    startMarker = L.circleMarker(latlngs[0], dot('#22c55e'))
      .addTo(map).bindTooltip('Start');

    endMarker = L.circleMarker(latlngs[latlngs.length - 1], dot('#ef4444'))
      .addTo(map).bindTooltip('End');

    map.fitBounds(trackLine.getBounds(), { padding: [32, 32] });

    // Hover dot — added to map only when chart is hovered
    hoverMarker = L.circleMarker(latlngs[0], { ...dot('#f59e0b'), radius: 7, zIndexOffset: 500 });

    _renderWaypoints(waypoints);

    if (_storedPrivacyZones.length) _renderPrivacyZones();
  }

  const WAYPOINT_COLOR = '#a855f7'; // violet — distinct from start(green)/end(red)/hover(amber)

  function _renderWaypoints(waypoints) {
    waypointMarkers.forEach(m => { try { m.remove(); } catch (_) {} });
    waypointMarkers = [];
    if (!waypoints || !waypoints.length) return;

    const esc = Util.escapeHtml;

    waypoints.forEach(wp => {
      const marker = L.circleMarker([wp.lat, wp.lon], { ...dot(WAYPOINT_COLOR), radius: 7, zIndexOffset: 400 })
        .addTo(map);

      const title = esc(wp.name || 'Waypoint');
      const ele   = wp.ele !== null && wp.ele !== undefined ? `<small>${Math.round(wp.ele)} m</small>` : '';
      const desc  = wp.desc ? `<p>${esc(wp.desc)}</p>` : '';
      marker.bindTooltip(title, { direction: 'top', offset: [0, -8] });
      marker.bindPopup(`<div class="waypoint-popup"><strong>${title}</strong>${ele}${desc}</div>`);
      waypointMarkers.push(marker);
    });
  }


  // ── Multi-route comparison (several library routes, one colour each) ─────────

  const MULTI_ROUTE_COLORS = [
    '#e6194b', '#3b82f6', '#16a34a', '#f58231', '#911eb4',
    '#0891b2', '#d946ef', '#ca8a04', '#7c2d12', '#475569',
  ];
  let multiRouteLayers = [];

  let multiRoutesClearedCb = null;
  /** Lets the multi-route UI (legend, profile) tear itself down whenever the lines are cleared. */
  function onMultiRoutesCleared(cb) { multiRoutesClearedCb = cb; }

  function clearMultiRoutes() {
    const had = multiRouteLayers.length > 0;
    multiRouteLayers.forEach(l => { try { l.remove(); } catch (_) {} });
    multiRouteLayers = [];
    if (had && multiRoutesClearedCb) multiRoutesClearedCb();
  }

  /**
   * Draws each item ({ name, points }) as its own coloured line + start dot and fits the map.
   * Returns one handle per item: { color, setColor, setVisible, zoomTo } for the legend UI.
   */
  function showMultiRoutes(items) {
    ensureMap();
    map.invalidateSize();
    clearRoute();
    clearOverview();

    const handles = items.map((item, i) => {
      let color = MULTI_ROUTE_COLORS[i % MULTI_ROUTE_COLORS.length];
      const latlngs = item.points.map(p => [p.lat, p.lon]);
      const line = L.polyline(latlngs, { color, weight: 4, opacity: 0.9 }).addTo(map);
      line.bindTooltip(Util.escapeHtml(item.name || 'Untitled route'), { sticky: true });
      const start = L.circleMarker(latlngs[0], dot(color, 6)).addTo(map);
      multiRouteLayers.push(line, start);
      const handle = {
        visible: true,
        get color() { return color; },
        setColor(c) { color = c; line.setStyle({ color: c }); start.setStyle({ fillColor: c }); },
        setVisible(v) { handle.visible = v; [line, start].forEach(l => (v ? l.addTo(map) : l.remove())); },
        zoomTo() { if (handle.visible) { map.fitBounds(line.getBounds(), { padding: [32, 32] }); line.bringToFront(); } },
        bounds: () => line.getBounds(),
      };
      return handle;
    });

    const fitAll = () => {
      const vis = handles.filter(h => h.visible);
      if (!vis.length) return;
      const b = L.latLngBounds([]);
      vis.forEach(h => b.extend(h.bounds()));
      map.fitBounds(b, { padding: [32, 32] });
    };
    fitAll();
    handles.fitAll = fitAll;
    if (_storedPrivacyZones.length) _renderPrivacyZones();
    return handles;
  }

  function getMapContainerParent() { ensureMap(); return map.getContainer().parentElement; }

  // ── Terrain overlay (route coloured by surface) ──────────────────────────────

  let terrainLayer = null;
  let terrainFocusMarker = null;

  /** lines: [{ latlngs, color, label }] drawn over the route track. */
  function showTerrainOverlay(lines) {
    ensureMap();
    clearTerrainOverlay();
    terrainLayer = L.layerGroup(lines.map(l =>
      L.polyline(l.latlngs, { color: l.color, weight: 6, opacity: 0.95 })
        .bindTooltip(Util.escapeHtml(l.label), { sticky: true })
    )).addTo(map);
  }

  // Points along the route as emoji markers, one layer per kind ('water' 🚰, 'huts' ⛺️,
  // 'summits' ⛰). items: [{ lat, lon, icon, text (tooltip), popupHtml? (click card) }].
  const poiLayers = {};
  function setPoiLayer(key, items) {
    ensureMap();
    clearPoiLayer(key);
    if (!items || !items.length) return;
    poiLayers[key] = L.layerGroup(items.map(it => {
      const m = L.marker([it.lat, it.lon], {
        icon: L.divIcon({ className: 'poi-marker-icon poi-' + key, html: `<span>${Util.escapeHtml(it.icon)}</span>`, iconSize: [24, 24], iconAnchor: [12, 12] }),
        zIndexOffset: key === 'huts' ? 300 : 250, keyboard: !!it.popupHtml,
      }).bindTooltip(Util.escapeHtml(it.text), { direction: 'top', offset: [0, -10] });
      if (it.popupHtml) m.bindPopup(it.popupHtml, { maxWidth: 300, className: 'hut-popup' }); // built from escaped values by app.js
      return m;
    })).addTo(map);
  }
  function clearPoiLayer(key) {
    if (poiLayers[key]) { poiLayers[key].remove(); delete poiLayers[key]; }
  }
  function clearPoiMarkers() { Object.keys(poiLayers).forEach(clearPoiLayer); }
  // Older single-layer call (kept for callers that just want "the" markers).
  function showPoiMarkers(items) { setPoiLayer('water', items); }

  function clearTerrainOverlay() {
    if (terrainLayer) { terrainLayer.remove(); terrainLayer = null; }
    if (terrainFocusMarker) { terrainFocusMarker.remove(); terrainFocusMarker = null; }
  }

  /** Pans to a point from the terrain panel (a crossing or restriction) and marks it. */
  function focusTerrainPoint(lat, lon, label) {
    ensureMap();
    if (terrainFocusMarker) terrainFocusMarker.remove();
    terrainFocusMarker = L.circleMarker([lat, lon], { radius: 8, color: '#0ea5e9', fillColor: '#0ea5e9', fillOpacity: 0.5, weight: 2 })
      .addTo(map).bindTooltip(Util.escapeHtml(label), { permanent: true, direction: 'top' });
    map.flyTo([lat, lon], Math.max(map.getZoom(), 15), { duration: 0.8 });
  }

  function clearRoute() {
    clearTerrainOverlay();
    clearPoiMarkers();
    clearMultiRoutes();
    [trackLine, startMarker, endMarker, hoverMarker].forEach(m => { if (m) m.remove(); });
    trackLine = startMarker = endMarker = hoverMarker = null;
    waypointMarkers.forEach(m => { try { m.remove(); } catch (_) {} });
    waypointMarkers = [];
  }

  // ── Track creator ────────────────────────────────────────────────────────────

  function setTrackCreatorMode(enabled, onClick) {
    trackCreatorMode = enabled;
    trackCreatorClickCb = enabled ? onClick : null;
    if (!map) return;
    map.getContainer().style.cursor = enabled ? 'crosshair' : '';
    if (!enabled) clearTrackCreatorPreview();
  }

  function showTrackCreatorPreview(waypoints, previewPoints) {
    ensureMap();

    tcWaypointMarkers.forEach(m => m.remove());
    tcWaypointMarkers = waypoints.map((wp, i) => {
      const color = wp.mode === 'draw' ? '#f97316' : '#8b5cf6';
      const marker = L.circleMarker([wp.lat, wp.lon], { ...dot(color), radius: 7 }).addTo(map);
      marker.bindTooltip(String(i + 1), { permanent: true, direction: 'top', offset: [0, -6], className: 'tc-waypoint-label' });
      return marker;
    });

    if (tcPreviewLine) { tcPreviewLine.remove(); tcPreviewLine = null; }
    if (previewPoints && previewPoints.length >= 2) {
      const latlngs = previewPoints.map(p => [p.lat, p.lon]);
      tcPreviewLine = L.polyline(latlngs, {
        color: '#8b5cf6', weight: 4, opacity: 0.85, dashArray: '8 6',
      }).addTo(map);
    }
  }

  function clearTrackCreatorPreview() {
    tcWaypointMarkers.forEach(m => m.remove());
    tcWaypointMarkers = [];
    if (tcPreviewLine) { tcPreviewLine.remove(); tcPreviewLine = null; }
  }

  function dot(color, radius = 8) {
    return { radius, fillColor: color, fillOpacity: 1, color: '#fff', weight: 2 };
  }

  // ── Layer control ───────────────────────────────────────────────────────────

  function setMapType(id) {
    const layer = LAYERS.find(l => l.id === id);
    if (!map || !layer) return;
    if (currentTile) map.removeLayer(currentTile);
    currentLayerKey = id;
    currentTile = createTileLayer(layer).addTo(map);
    if (trackLine) trackLine.bringToFront();
  }

  const getLayers     = () => LAYERS.map(({ id, label, source }) => ({ id, label, source }));
  const getCurrentLayer = () => currentLayerKey;

  // ── Zoom controls ───────────────────────────────────────────────────────────

  function zoomIn()  { if (map) map.zoomIn(); }
  function zoomOut() { if (map) map.zoomOut(); }

  // ── User location ───────────────────────────────────────────────────────────

  function locateUser(onStart, onDone, onFail) {
    ensureMap();
    if (onStart) onStart();

    // Only one of found/error fires per locate, so remove both handlers when either
    // does; otherwise the unused one piles up and fires on a later locate.
    const onFound = e => {
      map.off('locationfound', onFound);
      map.off('locationerror', onError);
      // Remove previous location layer
      if (locationCircle) locationCircle.remove();
      if (locationMarker) locationMarker.remove();

      locationCircle = L.circle(e.latlng, {
        radius: e.accuracy,
        color: '#3b82f6', fillColor: '#3b82f6', fillOpacity: 0.08, weight: 1.5,
      }).addTo(map);

      locationMarker = L.circleMarker(e.latlng, dot('#3b82f6'))
        .addTo(map)
        .bindPopup('You are here<br><small>' +
          e.latlng.lat.toFixed(5) + ', ' + e.latlng.lng.toFixed(5) + '</small>')
        .openPopup();

      map.flyTo(e.latlng, Math.max(map.getZoom(), 14), { animate: true, duration: 1.2 });
      if (onDone) onDone();
    };
    const onError = e => {
      map.off('locationfound', onFound);
      map.off('locationerror', onError);
      if (onFail) onFail(e.message);
    };
    // Plain on/off (not once): Leaflet's once() adds a hidden helper listener that
    // off(type, fn) can't remove.
    map.on('locationfound', onFound);
    map.on('locationerror', onError);

    map.locate({ setView: false });
  }

  function flyToBounds(bounds) {
    ensureMap();
    map.flyToBounds(bounds, { animate: true, duration: 1.2, padding: [40, 40] });
  }

  // ── Query / inspect mode ────────────────────────────────────────────────────

  function setQueryMode(enabled) {
    queryMode = enabled;
    if (!map) return;
    map.getContainer().style.cursor = enabled ? 'crosshair' : '';
    if (!enabled && queryPopup) {
      map.closePopup(queryPopup);
      queryPopup = null;
    }
  }

  async function handleQueryClick(latlng) {
    // Respect Nominatim's 1 req/sec usage policy
    const now = Date.now();
    if (now - lastQueryMs < 1200) return;
    lastQueryMs = now;

    const { lat, lng } = latlng;
    const coordText = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;

    // Show loading state immediately
    if (queryPopup) map.closePopup(queryPopup);
    queryPopup = L.popup({ className: 'query-popup', maxWidth: 260, minWidth: 180 })
      .setLatLng(latlng)
      .setContent('<div class="qp-loading">Querying…</div>')
      .openOn(map);

    try {
      const resp = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=17&addressdetails=1`,
        { headers: { 'Accept-Language': 'en' } }
      );
      if (!resp.ok) throw new Error('Nominatim error ' + resp.status);
      const d = await resp.json();

      const addr = d.address || {};
      const rows = [
        ['📍', `<code>${coordText}</code>`],
        addr.road       && ['🛣️', Util.escapeHtml(addr.road)],
        addr.suburb     && ['🏘️', Util.escapeHtml(addr.suburb)],
        (addr.city || addr.town || addr.village) && ['🏙️', Util.escapeHtml(addr.city || addr.town || addr.village)],
        (addr.state || addr.county) && ['📌', Util.escapeHtml(addr.state || addr.county)],
        addr.country    && ['🌍', Util.escapeHtml(addr.country)],
      ].filter(Boolean);

      queryPopup.setContent(
        `<div class="qp-body">${rows.map(([icon, text]) =>
          `<div class="qp-row"><span class="qp-icon">${icon}</span><span>${text}</span></div>`
        ).join('')}</div>`
      );
    } catch (_) {
      queryPopup.setContent(
        `<div class="qp-body"><div class="qp-row"><span class="qp-icon">📍</span><code>${coordText}</code></div></div>`
      );
    }
  }

  // ── Chart → map sync ────────────────────────────────────────────────────────

  function highlightPoint(point) {
    if (!map || !hoverMarker) return;
    hoverMarker.setLatLng([point.lat, point.lon]);
    if (!map.hasLayer(hoverMarker)) hoverMarker.addTo(map);
  }

  function hideHighlight() {
    if (hoverMarker && map && map.hasLayer(hoverMarker)) map.removeLayer(hoverMarker);
  }

  function invalidateMapSize() {
    if (map) map.invalidateSize();
  }

  // ── Overview mode (all filtered routes) ────────────────────────────────────

  function overviewStyle(state, color) {
    const c = color || '#64748b';
    switch (state) {
      case 'hover':    return { color: c, weight: 5, opacity: 1.0  };
      case 'selected': return { color: c, weight: 5, opacity: 1.0  };
      case 'dimmed':   return { color: c, weight: 2, opacity: 0.22 };
      default:         return { color: c, weight: 3, opacity: 0.72 };
    }
  }

  function buildOverviewSamples(items) {
    const heatPts = [];
    const byRoute = [];
    for (const item of items) {
      const ll = item.latlngs;
      if (!ll || ll.length < 2) continue;
      const step = Math.max(1, Math.floor(ll.length / Math.min(60, ll.length)));
      const pts  = [];
      for (let i = 0; i < ll.length; i += step) {
        pts.push(ll[i]);
        heatPts.push([ll[i][0], ll[i][1], 1]);
      }
      byRoute.push({ id: item.id, pts });
    }
    return { heatPts, byRoute };
  }

  function buildCountMarkers() {
    countMarkers.forEach(m => m.remove());
    countMarkers = [];
    if (!map || !overviewSampledByRoute.length) return;

    // Cell size in degrees, doubling for each zoom step below threshold
    const zoom     = map.getZoom();
    const cellSize = Math.pow(2, HEAT_THRESHOLD - zoom) * 0.5;
    const cells    = new Map(); // "lat:lng" → { routes: Set, lat, lng }

    overviewSampledByRoute.forEach(({ id, pts }) => {
      pts.forEach(([lat, lng]) => {
        const cLat = Math.floor(lat / cellSize) * cellSize;
        const cLng = Math.floor(lng / cellSize) * cellSize;
        const key  = `${cLat}:${cLng}`;
        if (!cells.has(key)) cells.set(key, { routes: new Set(), sumLat: 0, sumLng: 0, n: 0 });
        const cell = cells.get(key);
        cell.routes.add(id);
        cell.sumLat += lat;
        cell.sumLng += lng;
        cell.n++;
      });
    });

    cells.forEach(({ routes, sumLat, sumLng, n }) => {
      const marker = L.marker(
        [sumLat / n, sumLng / n],
        {
          icon: L.divIcon({
            className: 'heat-count-marker',
            html: `<span class="hcm-bubble">${routes.size}</span>`,
            iconSize:   [0, 0],
            iconAnchor: [0, 0],
          }),
          interactive: false,
          zIndexOffset: 200,
        }
      ).addTo(map);
      countMarkers.push(marker);
    });
  }

  function updateOverviewDisplay() {
    if (!map || !overviewLayers.length) return;
    const inHeatMode = map.getZoom() <= HEAT_THRESHOLD && overviewHeatPts.length > 0;
    const badge      = document.getElementById('heatmap-badge');

    if (inHeatMode) {
      overviewLayers.forEach(({ polyline }) => {
        polyline.setStyle({ opacity: 0, weight: 0 });
        if (polyline._path) polyline._path.style.pointerEvents = 'none';
      });
      if (!heatLayer && typeof L.heatLayer === 'function') {
        heatLayer = L.heatLayer(overviewHeatPts, {
          radius:   22,
          blur:     28,
          maxZoom:  HEAT_THRESHOLD + 1,
          gradient: { 0.2: '#3b82f6', 0.5: '#22c55e', 0.75: '#f59e0b', 1.0: '#ef4444' },
        });
      }
      if (heatLayer && !map.hasLayer(heatLayer)) heatLayer.addTo(map);
      buildCountMarkers();
      if (badge) {
        const n = overviewLayers.length;
        badge.innerHTML =
          `${n} route${n !== 1 ? 's' : ''}` +
          `<span class="hb-hint">click to zoom in</span>`;
        badge.style.display = 'block';
      }
      map.getContainer().style.cursor = 'zoom-in';
    } else {
      if (heatLayer && map.hasLayer(heatLayer)) map.removeLayer(heatLayer);
      countMarkers.forEach(m => m.remove());
      countMarkers = [];
      overviewLayers.forEach(({ polyline, color, state }) => {
        polyline.setStyle(overviewStyle(state || 'idle', color));
        if (polyline._path) polyline._path.style.pointerEvents = '';
      });
      if (badge) badge.style.display = 'none';
      map.getContainer().style.cursor = '';
    }
  }

  const CLUSTER_CELL_DEG = 4; // grid cell size (~400-450km) for regional clustering of the default overview camera

  // Groups items into geographic clusters (grid cells, merged with their occupied
  // 8-neighbor cells) and returns the bounds of whichever cluster holds the most
  // routes — used to default the overview camera to wherever most of the library
  // lives, instead of always framing the full (possibly worldwide) extent.
  function _dominantClusterBounds(items) {
    const withCentroid = items
      .filter(it => it.latlngs && it.latlngs.length)
      .map(it => {
        const n = it.latlngs.length;
        const lat = it.latlngs.reduce((s, p) => s + p[0], 0) / n;
        const lon = it.latlngs.reduce((s, p) => s + p[1], 0) / n;
        return { item: it, cellLat: Math.floor(lat / CLUSTER_CELL_DEG), cellLon: Math.floor(lon / CLUSTER_CELL_DEG) };
      });
    if (withCentroid.length < 2) return null;

    const cellKey = (cLat, cLon) => `${cLat}:${cLon}`;
    const occupied = new Map(); // cellKey → entries
    withCentroid.forEach(e => {
      const k = cellKey(e.cellLat, e.cellLon);
      if (!occupied.has(k)) occupied.set(k, []);
      occupied.get(k).push(e);
    });

    // Union-find over occupied cells, merging any pair of 8-adjacent occupied cells
    const parent = new Map();
    const find = k => { while (parent.get(k) !== k) k = parent.get(k); return k; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    occupied.forEach((_, k) => parent.set(k, k));

    occupied.forEach((_, k) => {
      const [cLat, cLon] = k.split(':').map(Number);
      for (let dLat = -1; dLat <= 1; dLat++) {
        for (let dLon = -1; dLon <= 1; dLon++) {
          if (dLat === 0 && dLon === 0) continue;
          const nk = cellKey(cLat + dLat, cLon + dLon);
          if (occupied.has(nk)) union(k, nk);
        }
      }
    });

    const clusters = new Map(); // root → entries[]
    occupied.forEach((entries, k) => {
      const root = find(k);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(...entries);
    });

    if (clusters.size < 2) return null; // everything is already one region — no change in behavior

    let best = null;
    clusters.forEach(entries => {
      if (!best || entries.length > best.length) best = entries;
    });

    const bounds = L.latLngBounds();
    best.forEach(e => e.item.latlngs.forEach(p => bounds.extend(p)));
    return bounds;
  }

  function showOverview(items, callbacks) {
    ensureMap();
    clearRoute();
    clearOverview();
    if (!items.length) return;

    const samples = buildOverviewSamples(items);
    overviewHeatPts        = samples.heatPts;
    overviewSampledByRoute = samples.byRoute;
    const allLatLngs = [];

    items.forEach(item => {
      if (!item.latlngs || item.latlngs.length < 2) return;

      const poly = L.polyline(item.latlngs, overviewStyle('idle', item.color)).addTo(map);

      poly.on('mouseover', () => {
        if (map.getZoom() <= HEAT_THRESHOLD) return;
        if (item.id !== selectedOverviewId) poly.setStyle(overviewStyle('hover', item.color));
        if (callbacks.onHover) callbacks.onHover(item);
      });
      poly.on('mousemove', e => {
        if (map.getZoom() <= HEAT_THRESHOLD) return;
        if (callbacks.onMove) callbacks.onMove(e.originalEvent);
      });
      poly.on('mouseout', () => {
        if (map.getZoom() <= HEAT_THRESHOLD) return;
        if (item.id !== selectedOverviewId) poly.setStyle(overviewStyle('idle', item.color));
        if (callbacks.onLeave) callbacks.onLeave();
      });
      poly.on('click', () => {
        if (map.getZoom() <= HEAT_THRESHOLD) return;
        selectOverviewRoute(item.id);
        if (callbacks.onClick) callbacks.onClick(item.id);
      });

      overviewLayers.push({ id: item.id, polyline: poly, color: item.color, state: 'idle' });
      allLatLngs.push(...item.latlngs);
    });

    // Click in heatmap mode → zoom in to fit routes in that area
    heatClickHandler = e => {
      if (map.getZoom() > HEAT_THRESHOLD) return;
      const clickPt   = e.latlng;
      const nearBounds = L.latLngBounds();
      overviewLayers.forEach(({ polyline }) => {
        try {
          if (polyline.getBounds().pad(0.1).contains(clickPt)) {
            nearBounds.extend(polyline.getBounds());
          }
        } catch (_) {}
      });
      if (nearBounds.isValid()) {
        map.fitBounds(nearBounds, { padding: [48, 48], maxZoom: HEAT_THRESHOLD + 3 });
      } else {
        map.flyTo(clickPt, Math.min(map.getZoom() + 3, HEAT_THRESHOLD + 2), { duration: 0.6 });
      }
    };
    map.on('click', heatClickHandler);

    zoomEndHandler = updateOverviewDisplay;
    map.on('zoomend', zoomEndHandler);

    // Default the camera to wherever most of the library's routes are clustered
    // (e.g. the Pyrenees, if that region holds more routes than the Alps) rather
    // than always framing the full — possibly worldwide — extent of every route.
    const dominantBounds = _dominantClusterBounds(items);
    if (dominantBounds && dominantBounds.isValid()) {
      try { map.fitBounds(dominantBounds, { padding: [32, 32] }); } catch (_) {}
    } else if (allLatLngs.length) {
      try { map.fitBounds(L.latLngBounds(allLatLngs), { padding: [32, 32] }); } catch (_) {}
    }

    updateOverviewDisplay();
    if (_storedPrivacyZones.length) _renderPrivacyZones();
  }

  function clearOverview() {
    if (heatClickHandler) { map.off('click', heatClickHandler); heatClickHandler = null; }
    if (zoomEndHandler)   { map.off('zoomend', zoomEndHandler); zoomEndHandler = null; }
    if (heatLayer) {
      if (map && map.hasLayer(heatLayer)) map.removeLayer(heatLayer);
      heatLayer = null;
    }
    if (map) map.getContainer().style.cursor = '';
    countMarkers.forEach(m => m.remove());
    countMarkers = [];
    overviewSampledByRoute = [];
    const badge = document.getElementById('heatmap-badge');
    if (badge) badge.style.display = 'none';
    overviewHeatPts = [];
    overviewLayers.forEach(({ polyline }) => polyline.remove());
    overviewLayers = [];
    selectedOverviewId = null;
  }

  function selectOverviewRoute(id) {
    selectedOverviewId = id;
    const inHeat = map && map.getZoom() <= HEAT_THRESHOLD;
    overviewLayers.forEach(layer => {
      if (layer.id === id) {
        layer.state = 'selected';
        if (!inHeat) { layer.polyline.setStyle(overviewStyle('selected', layer.color)); layer.polyline.bringToFront(); }
      } else {
        layer.state = 'dimmed';
        if (!inHeat) layer.polyline.setStyle(overviewStyle('dimmed', layer.color));
      }
    });
  }

  // ── Print map (route sheet) ──────────────────────────────────────────────────
  // A separate, non-interactive Leaflet map in the print sheet. Resolves once the
  // tiles have loaded (or after maxWaitMs, so a slow tile server can't block printing).
  let printMap = null;
  function renderPrintMap(container, { points, waypoints = [], pois = [] }, maxWaitMs = 8000) {
    destroyPrintMap();
    printMap = L.map(container, {
      zoomControl: false, attributionControl: true, dragging: false, scrollWheelZoom: false,
      doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, zoomSnap: 0.25, fadeAnimation: false,
    });
    const def = LAYERS.find(l => l.id === 'terrain'); // OpenTopoMap: contours and paths read well on paper
    const tiles = L.tileLayer(def.url, def.opts).addTo(printMap);
    const latlngs = points.map(p => [p.lat, p.lon]);
    L.polyline(latlngs, { color: '#ffffff', weight: 7, opacity: 0.9 }).addTo(printMap);
    L.polyline(latlngs, { color: '#dc2626', weight: 4 }).addTo(printMap);
    L.circleMarker(latlngs[0], { radius: 7, color: '#fff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 }).addTo(printMap);
    L.circleMarker(latlngs[latlngs.length - 1], { radius: 7, color: '#fff', weight: 2, fillColor: '#dc2626', fillOpacity: 1 }).addTo(printMap);
    waypoints.forEach((w, i) => L.marker([w.lat, w.lon], {
      icon: L.divIcon({ className: 'print-wpt-icon', html: `<span>${i + 1}</span>`, iconSize: [18, 18], iconAnchor: [9, 9] }),
    }).addTo(printMap));
    pois.forEach(p => L.marker([p.lat, p.lon], {
      icon: L.divIcon({ className: 'poi-marker-icon', html: `<span>${Util.escapeHtml(p.icon)}</span>`, iconSize: [20, 20], iconAnchor: [10, 10] }),
    }).addTo(printMap));
    printMap.fitBounds(L.latLngBounds(latlngs), { padding: [18, 18] });
    return new Promise(resolve => {
      const done = () => { clearTimeout(t); resolve(); };
      const t = setTimeout(done, maxWaitMs);
      tiles.once('load', done);
    });
  }
  function destroyPrintMap() {
    if (printMap) { printMap.remove(); printMap = null; }
  }

  /** Calls cb after every pan/zoom; returns a function that stops it. */
  function onViewChange(cb) {
    ensureMap();
    map.on('moveend', cb);
    return () => map.off('moveend', cb);
  }

  function getViewState() {
    if (!map) return { lat: 46, lng: 8, zoom: 10 };
    const c = map.getCenter();
    return { lat: c.lat, lng: c.lng, zoom: map.getZoom() };
  }

  // ── Ski resort piste overlay ─────────────────────────────────────────────────

  const PISTE_COLORS = {
    novice:       '#22c55e',   // green
    easy:         '#3b82f6',   // blue
    intermediate: '#ef4444',   // red
    advanced:     '#1e293b',   // black
    expert:       '#f97316',   // orange (double-black)
    freeride:     '#a855f7',   // purple
  };

  let skiLayers        = [];
  let skiZoomListening = false;

  // Weight scales with zoom so pistes appear a consistent real-world width.
  function _pisteWeight(zoom, isLift) {
    return Math.max(1, Math.round((isLift ? 1 : 2) * Math.pow(2, zoom - 13)));
  }

  function _updatePisteWeights() {
    const z = map.getZoom();
    skiLayers.forEach(l => l.setStyle({ weight: _pisteWeight(z, l._skiIsLift) }));
  }

  function _hidePisteLegend() {
    const legend = document.getElementById('piste-legend');
    if (legend) legend.style.display = 'none';
  }

  // Load piste + lift data for the current map viewport from Overpass API.
  // Results are cached in localStorage for 24 hours keyed by rounded bounds.
  //
  // Opacity strategy: all segments of the same color are merged into one
  // multi-segment L.polyline so they share a single SVG <path> element.
  // A single path's stroke is painted as one unit — overlapping segments of
  // the same color never compound their opacity.  Different colors remain
  // independent elements and do composite normally.
  async function showSkiForViewport() {
    ensureMap();

    if (map.getZoom() < 10) throw new Error('zoom-too-low');

    if (!skiZoomListening) {
      map.on('zoomend', _updatePisteWeights);
      map.on('click',   _hidePisteLegend);
      skiZoomListening = true;
    }

    const b   = map.getBounds();
    const r   = v => Math.round(v * 100) / 100;
    const s = r(b.getSouth()), w = r(b.getWest()),
          n = r(b.getNorth()), e = r(b.getEast());
    const cacheKey = `ski-vp-${s},${w},${n},${e}`;

    let elements;
    try {
      const hit = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      if (hit && Date.now() - hit.ts < 86400000) elements = hit.data;
    } catch (_) {}

    if (!elements) {
      const query =
        `[out:json][timeout:30];` +
        `(way["piste:type"](${s},${w},${n},${e});` +
        ` way["aerialway"](${s},${w},${n},${e}););` +
        `out geom;`;
      const resp = await fetch('https://overpass-api.de/api/interpreter', {
        method:  'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body:    'data=' + encodeURIComponent(query),
      });
      if (!resp.ok) throw new Error('Overpass error ' + resp.status);
      const json = await resp.json();
      elements = json.elements;
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: elements }));
      } catch (_) {}
    }

    // Bucket segments by color key; collect named pistes for the tooltip layer
    const colorGroups = new Map(); // colorKey → { color, isLift, segments[] }
    const namedPistes = [];        // { coords, label }

    elements.forEach(el => {
      if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) return;
      const coords = el.geometry.map(g => [g.lat, g.lon]);
      const tags   = el.tags || {};
      const isLift = !!tags.aerialway;
      const color  = isLift ? '#94a3b8' : (PISTE_COLORS[tags['piste:difficulty']] || PISTE_COLORS.easy);
      const key    = isLift ? 'lift' : color;

      if (!colorGroups.has(key)) colorGroups.set(key, { color, isLift, segments: [] });
      colorGroups.get(key).segments.push(coords);

      const name = tags.name || tags['piste:name'] || '';
      if (name) {
        const diff = tags['piste:difficulty'] ? ` (${tags['piste:difficulty']})` : '';
        namedPistes.push({ coords, label: Util.escapeHtml(name + diff) });
      }
    });

    const zoom = map.getZoom();

    // Visual layer — one multi-segment polyline per color, interactive:false
    colorGroups.forEach(({ color, isLift, segments }) => {
      const line = L.polyline(segments, {
        color,
        weight:      _pisteWeight(zoom, isLift),
        opacity:     0.3,
        dashArray:   isLift ? '12 8' : null,
        interactive: false,
      }).addTo(map);
      line._skiIsLift = isLift;
      skiLayers.push(line);
    });

    // Interaction layer — transparent polylines over named pistes for tooltips
    // and the click-to-show-legend gesture.  SVG pointer-events:'stroke' makes
    // them hittable even at opacity 0.
    namedPistes.forEach(({ coords, label }) => {
      const line = L.polyline(coords, {
        color:       'transparent',
        weight:      _pisteWeight(zoom, false),
        opacity:     0,
        interactive: true,
      }).addTo(map);
      line._skiIsLift = false;
      line.getElement()?.setAttribute('pointer-events', 'stroke');
      line.bindTooltip(label, { sticky: true, className: 'piste-tooltip' });
      line.on('click', e => {
        L.DomEvent.stopPropagation(e);
        const legend = document.getElementById('piste-legend');
        if (legend) legend.style.display = '';
      });
      skiLayers.push(line);
    });

    return colorGroups.size;
  }

  function clearSkiResort() {
    skiLayers.forEach(l => { try { map && map.removeLayer(l); } catch (_) {} });
    skiLayers = [];
    _hidePisteLegend();
  }

  return {
    ensureMap,
    showRoute, clearRoute,
    showMultiRoutes, clearMultiRoutes, onMultiRoutesCleared, getMapContainerParent,
    setMapType, getLayers, getCurrentLayer,
    zoomIn, zoomOut,
    locateUser,
    flyToBounds,
    setQueryMode,
    setTrackCreatorMode,
    showTrackCreatorPreview,
    clearTrackCreatorPreview,
    invalidateMapSize,
    highlightPoint, hideHighlight,
    getViewState,
    showOverview, clearOverview, selectOverviewRoute,
    showSkiForViewport, clearSkiResort,
    updatePrivacyZones,
    setPlaceAddMode, updatePlaces, hidePlaces,
    setWaypointAddMode,
    showTerrainOverlay, clearTerrainOverlay, focusTerrainPoint,
    showPoiMarkers, clearPoiMarkers, setPoiLayer, clearPoiLayer,
    onViewChange,
    renderPrintMap, destroyPrintMap,
    getTrailOverlays, setTrailOverlay,
  };
})();
