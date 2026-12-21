/**
 * GPX Library — main application logic.
 * Sources: IndexedDB (My Library, persistent)  |  browser uploads (session-only)
 */

(function () {

  // ── Deploy metadata ──────────────────────────────────────────────────────────
  const DEPLOY_DATE   = new Date().toLocaleDateString(I18n.locale() || 'en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const GITHUB_REPO   = 'https://github.com/rotadsr/web-gpx-library';

  // ── Module state ─────────────────────────────────────────────────────────────
  let savedRoutes    = [];   // persistent — loaded from IndexedDB
  let uploadedRoutes = [];   // session-only — cleared on refresh
  let backupNeeded   = false; // true = library has changes not yet exported
  let searchQuery     = '';
  let elevationChart  = null;
  let currentPoints   = [];
  let currentWaypoints = [];
  let activeRouteId   = null;
  let currentGpxText  = null;
  let sharedRouteRef  = null;  // route object loaded from a ?gist= share URL
  let sortMode        = 'alpha-asc'; // 'default'|'alpha-asc'|'alpha-desc'|'newest'|'oldest'|'activity'|'diff-asc'|'diff-desc'|'dist-asc'|'dist-desc'|'elev-asc'|'elev-desc'|'grad-asc'|'grad-desc'|'dur-asc'|'dur-desc'|'speed-asc'|'speed-desc'
  let overviewMode    = false;
  let bulkExportMode      = false;
  let bulkExportSelection = new Set(); // route ids selected for bulk GPX export
  let difficultyCache = {}; // id → 'easy'|'moderate'|'hard'|'expert'|null
  let locationCache   = {}; // id → lowercase search string (city county state country)
  try { difficultyCache = JSON.parse(localStorage.getItem('gpx-diff-cache') || '{}'); } catch (_) {}
  try { locationCache   = JSON.parse(localStorage.getItem('gpx-loc-cache')  || '{}'); } catch (_) {}

  // Activity / category filter
  let activeCategory  = null;  // null = all, or a CATEGORIES key like 'cycling'
  let activeDifficulty = null; // null = all, or 'easy'|'moderate'|'hard'|'expert'
  let activeLogbookStatus = null; // null = all, or 'done'|'planned'|'want'

  // Stats state — stats are always stored in metric internally
  let currentStats     = null;
  let currentMeta      = null;
  let currentActivity  = null;   // resolved activity key for the active route
  let overrideDuration = null;   // user-set seconds; null = use GPX value
  let units            = 'metric'; // 'metric' | 'imperial'

  // Calendar modal state
  let calendarViewYear  = null; // set to today's on open
  let calendarViewMonth = null; // 0-11, set to today's on open

  // Stats dashboard state
  let statsActivityChart = null;
  let statsMonthlyChart  = null;
  let statsProgressChart = null; // per-route duration/speed progress chart
  let statsViewYear      = null; // year currently viewed (Year and Month period modes)
  let statsViewMonth     = null; // 0-11, month currently viewed (Month period mode)
  let statsProgressMetric = 'duration'; // 'duration' | 'speed', per-route progress chart toggle

  // Overdue Planned check-in queue: [{ routeId, entryId }], drained one at a time
  let plannedCheckinQueue = [];

  // User-defined empty folders (names of folders with no routes yet)
  let customFolders = JSON.parse(localStorage.getItem('gpx-library-folders') || '[]');

  function saveCustomFolders() {
    localStorage.setItem('gpx-library-folders', JSON.stringify(customFolders));
  }

  function getAllFolderNames() {
    const fromRoutes = savedRoutes.map(r => r.folder).filter(Boolean);
    return [...new Set([...fromRoutes, ...customFolders])].sort();
  }

  const escapeHtml = Util.escapeHtml;

  // Month / weekday names in the interface language (from Intl, so no lists to translate).
  const capFirst = s => s.charAt(0).toLocaleUpperCase(I18n.locale()) + s.slice(1);
  function localMonthNames(style, capitalise) {
    return Array.from({ length: 12 }, (_, m) => {
      const n = new Date(2026, m, 1).toLocaleDateString(I18n.locale() || 'en', { month: style });
      return capitalise ? capFirst(n) : n;
    });
  }
  function localWeekdayNames() { // Monday … Sunday (5 Jan 2026 is a Monday)
    return Array.from({ length: 7 }, (_, i) => capFirst(new Date(2026, 0, 5 + i).toLocaleDateString(I18n.locale() || 'en', { weekday: 'short' })));
  }

  // Library routes without a folder (older Create Track / Merge saves stored null) belong
  // in the default folder; otherwise the sidebar shows an unrenamable folder called "null".
  const DEFAULT_FOLDER = 'My Routes';
  function withDefaultFolder(route) {
    if (!route.folder && !route.isOtherRoute) route.folder = DEFAULT_FOLDER;
    return route;
  }

  // Today's date as YYYY-MM-DD in the user's own timezone. toISOString() is UTC,
  // which is a day off near midnight outside UTC (e.g. 00:30 in Spain gives yesterday).
  function localDateStr(d = new Date()) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  const { simplifyGpxForSharing, bakeOverrideDurationIntoGpx, patchGpxWaypoints, patchGpxMeta,
          trimGpxToRange, reverseGpxTrack, buildMergedGpx, geoDistM,
          findPrivacyTrim, stripPrivateExtras } = GPXEdit;

  // Places (global map pins) — filter/mode state
  let activePlaceCategoryFilter = null; // null = show all categories
  let placeAddModeActive        = false;
  let editingPlaceId            = null; // place being edited via the composer, or null
  let placesVisible = localStorage.getItem('gpxlib-places-visible') !== 'false'; // default: visible

  // Waypoints (route-scoped key points) — add/edit mode state
  let waypointAddModeActive = false;
  let editingWaypointIndex  = null; // index into currentWaypoints being edited via the composer, or null
  let waypointPending       = null; // { lat, lon, ele, name, desc } staged in the composer

  function setPlacesVisible(visible) {
    placesVisible = visible;
    localStorage.setItem('gpxlib-places-visible', String(visible));
    refreshPlacesOnMap();
  }

  // Single choke point for (re)rendering places on the map — respects the
  // visibility toggle so every call site doesn't need to check it itself.
  function refreshPlacesOnMap() {
    if (placesVisible) {
      MapManager.updatePlaces(getPlaces(), activePlaceCategoryFilter);
    } else {
      MapManager.hidePlaces();
    }
  }

  // Fallback speeds (km/h) used when GPX has no timestamps
  const DEFAULT_SPEEDS = {
    hiking:         4,
    mountainSports: 3,
    cycling:        20,
    snow:           5,
    running:        10,
    water:          6,
  };

  function getDefaultSpeed(activityKey) {
    const cat = getActivityCategory(activityKey);
    return DEFAULT_SPEEDS[cat] || DEFAULT_SPEEDS.hiking;
  }

  // Chart view mode
  let chartMode        = 'elevation'; // 'elevation' | 'gradient'
  let chartSegmentData = null;        // { profile, sections, sectionGradientAt, dFactor, eFactor } for plugin/click
  let chartWaypointData = [];         // [{ x: dist, y: ele, name }] for the waypointDots plugin
  let chartClickHandler = null;       // current canvas click listener, torn down before each re-render

  // Weather state
  let currentWeatherData = null; // raw daily object from Open-Meteo (metric)

  // ── Unit helpers ─────────────────────────────────────────────────────────────

  const KM_TO_MI  = 0.621371;
  const M_TO_FT   = 3.28084;
  const MI_TO_KM  = 1.609344;
  const FT_TO_M   = 0.3048;

  // Decimal number in the interface language ("0,42" in es/ca/fr). Thousands aren't
  // grouped, so altitudes read "1510 m", as they're usually written.
  function fmtNum(v, digits) {
    return Number(v).toLocaleString(I18n.locale() || 'en', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
  }

  function fmtDist(km) {
    return units === 'imperial'
      ? `${fmtNum(km * KM_TO_MI, 2)} mi`
      : `${fmtNum(km, 2)} km`;
  }

  function fmtElev(m) {
    return units === 'imperial'
      ? `${Math.round(m * M_TO_FT)} ft`
      : `${Math.round(m)} m`;
  }

  function fmtSpeed(kmh) {
    return units === 'imperial'
      ? `${fmtNum(kmh * KM_TO_MI, 1)} mph`
      : `${fmtNum(kmh, 1)} km/h`;
  }

  // ── Duration helpers ──────────────────────────────────────────────────────────

  // Value to prefill in the inline input (H:MM)
  function fmtDurationForEdit(secs) {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    return `${h}:${m.toString().padStart(2, '0')}`;
  }

  // Speed value to prefill in current display units
  function fmtSpeedForEdit(kmh) {
    const v = units === 'imperial' ? kmh * KM_TO_MI : kmh;
    return v.toFixed(1);
  }

  /**
   * Parse a user-typed duration string → seconds.
   * Accepts: "3:24"  "3h24m"  "3h 24m"  "204" (minutes)  "3.5" (hours treated as hours)
   */
  function parseDurationInput(raw) {
    const s = raw.trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return null;

    // H:MM or HH:MM
    const colon = s.match(/^(\d+):(\d{1,2})$/);
    if (colon) {
      const h = parseInt(colon[1], 10);
      const m = parseInt(colon[2], 10);
      return m < 60 ? h * 3600 + m * 60 : null;
    }

    // 3h24m  or  3h24
    const hm = s.match(/^(\d+)h(\d+)m?$/);
    if (hm) return parseInt(hm[1]) * 3600 + parseInt(hm[2]) * 60;

    // 3h
    const h = s.match(/^(\d+\.?\d*)h$/);
    if (h) return Math.round(parseFloat(h[1]) * 3600);

    // 204m or 204min
    const min = s.match(/^(\d+\.?\d*)m(in)?$/);
    if (min) return Math.round(parseFloat(min[1]) * 60);

    // plain number → minutes
    const num = s.match(/^(\d+\.?\d*)$/);
    if (num) return Math.round(parseFloat(num[1]) * 60);

    return null;
  }

  // ── Bootstrap ─────────────────────────────────────────────────────────────────

  function refreshLibraryDate() {
    const dates = savedRoutes.map(r => r.updatedAt).filter(Boolean);
    if (!dates.length) return;
    const latest = new Date(dates.reduce((a, b) => (a > b ? a : b)));
    if (isNaN(latest.getTime())) return;
    document.getElementById('deploy-date').textContent =
      latest.toLocaleDateString(I18n.locale() || 'en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }

  async function init() {
    setupUploadZone();
    setupExportImport();

    try {
      await Storage.init();
      const routes = await Storage.getAllRoutes();
      // Discard any _parsed cache loaded from storage — it may predate a GPXParser
      // shape change (e.g. older records saved before waypoint support existed)
      // and must never be trusted; always re-derive it from gpxText this session.
      savedRoutes = routes.map(r => { const { _parsed, ...rest } = r; return withDefaultFolder({ ...rest, source: 'saved' }); });
      if (savedRoutes.length > 0) backupNeeded = true;
    } catch (err) {
      console.warn('Storage init failed:', err.message);
    }

    buildCategoryPills();
    renderFileTree();
    updateBackupStatus('idle');
    refreshLibraryDate();

    checkGpxSendParam();
    checkSharedGistParam();

    const urlParams = new URLSearchParams(window.location.search);
    if (!urlParams.get('gist') && !urlParams.get('gpx-send') && savedRoutes.length > 0) {
      overviewMode = true;
      const btn = document.getElementById('btn-overview');
      if (btn) { btn.classList.add('is-active'); btn.title = 'Exit map overview'; }
      await enterOverview();
      queueOverduePlannedCheckins();
    }

    let searchDebounceTimer = null;
    document.getElementById('search-input').addEventListener('input', e => {
      searchQuery = e.target.value.toLowerCase().trim();
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(renderFileTree, 250);
    });
  }

  // ── Dropdown helpers ──────────────────────────────────────────────────────────

  const SORT_LABELS = {
    'default':    'Sort',
    'alpha-asc':  'A→Z',
    'alpha-desc': 'Z→A',
    'newest':     'Newest',
    'oldest':     'Oldest',
    'activity':   'Activity',
    'diff-asc':   'Easy first',
    'diff-desc':  'Hard first',
    'dist-asc':   'Shortest',
    'dist-desc':  'Longest',
    'elev-asc':   'Lowest gain',
    'elev-desc':  'Highest gain',
    'grad-asc':   'Flattest',
    'grad-desc':  'Steepest',
    'dur-asc':    'Quickest',
    'dur-desc':   'Slowest',
    'speed-asc':  'Slowest speed',
    'speed-desc': 'Fastest speed',
  };

  function updateSortBtn() {
    const btn = document.getElementById('btn-sort-lib');
    if (!btn) return;
    btn.textContent = '⇅ ' + (SORT_LABELS[sortMode] || 'Sort');
    btn.classList.toggle('is-active', sortMode !== 'default' && sortMode !== 'alpha-asc');
  }

  function positionDropdown(menu, anchor) {
    const r = anchor.getBoundingClientRect();
    // Right-align with anchor; flip above if not enough space below
    const rightPx = window.innerWidth - r.right;
    menu.style.right = rightPx + 'px';
    menu.style.left  = 'auto';
    menu.style.top   = (r.bottom + 4) + 'px';
    // Flip above after measuring (menu is in DOM but off-screen until next paint)
    requestAnimationFrame(() => {
      const mh = menu.offsetHeight;
      if (r.bottom + 4 + mh > window.innerHeight - 8) {
        menu.style.top = Math.max(4, r.top - mh - 4) + 'px';
      }
    });
  }

  function openDropdown(id, buildFn, anchor) {
    document.getElementById(id)?.remove();
    const menu = document.createElement('div');
    menu.id        = id;
    menu.className = 'lib-dropdown';
    buildFn(menu);
    document.body.appendChild(menu);
    positionDropdown(menu, anchor);
    const dismiss = e => {
      if (!menu.contains(e.target) && e.target !== anchor) {
        menu.remove();
        document.removeEventListener('mousedown', dismiss, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', dismiss, true), 0);
  }

  function showSortDropdown(anchor) {
    openDropdown('sort-dropdown', menu => {
      const groups = [
        [
          { key: 'alpha-asc',  label: 'A → Z' },
          { key: 'alpha-desc', label: 'Z → A' },
          { key: 'newest',     label: 'Newest first' },
          { key: 'oldest',     label: 'Oldest first' },
          { key: 'activity',   label: 'By activity' },
          { key: 'diff-asc',   label: '🟢 Easy first' },
          { key: 'diff-desc',  label: '⚫ Hard first' },
        ],
        [
          { key: 'dist-asc',  label: 'Distance: shortest first' },
          { key: 'dist-desc', label: 'Distance: longest first' },
          { key: 'elev-asc',  label: 'Elevation gain: lowest first' },
          { key: 'elev-desc', label: 'Elevation gain: highest first' },
          { key: 'grad-asc',  label: 'Gradient: flattest first' },
          { key: 'grad-desc', label: 'Gradient: steepest first' },
          { key: 'dur-asc',   label: 'Duration: shortest first' },
          { key: 'dur-desc',  label: 'Duration: longest first' },
          { key: 'speed-asc',  label: 'Speed: slowest first' },
          { key: 'speed-desc', label: 'Speed: fastest first' },
        ],
      ];

      groups.forEach((group, i) => {
        if (i > 0) {
          const divider = document.createElement('div');
          divider.className = 'lib-dropdown-divider';
          menu.appendChild(divider);
        }
        group.forEach(({ key, label }) => {
          const item = document.createElement('div');
          item.className = 'lib-dropdown-item' + (sortMode === key ? ' is-active' : '');
          const check = document.createElement('span');
          check.className = 'lib-dropdown-check';
          check.textContent = sortMode === key ? '✓' : '';
          item.appendChild(check);
          item.appendChild(document.createTextNode(label));
          item.addEventListener('click', () => {
            sortMode = key;
            menu.remove();
            updateSortBtn();
            renderFileTree();
          });
          menu.appendChild(item);
        });
      });
    }, anchor);
  }

  function showLibMenu(anchor) {
    openDropdown('lib-menu-dropdown', menu => {
      const addItem = (label, action) => {
        const item = document.createElement('div');
        item.className   = 'lib-dropdown-item';
        item.textContent = label;
        item.addEventListener('click', () => { menu.remove(); action(); });
        menu.appendChild(item);
      };
      const addDivider = () => {
        const d = document.createElement('div');
        d.className = 'lib-dropdown-divider';
        menu.appendChild(d);
      };

      addItem('📁  New Folder', createNewFolder);
      addDivider();
      addItem('✏️  Create Track…', enterTrackCreatorMode);
      addItem('⬆  Import from file…', () => document.getElementById('import-lib-input').click());
      addItem('⬆  Import from GitHub…', openGhImportModal);
      addItem('⬇  Export Library', doExport);
      addItem('⬇  Bulk export GPX', startBulkExport);
      addDivider();
      if (getBackupRepo() && getPat()) {
        addItem('☁  Back up now', pushLibraryBackup);
      }
      addItem('☁  Backup settings', openBackupModal);
      addDivider();
      addItem('🔒  Privacy zones', openPrivacyModal);
    }, anchor);
  }

  // ── Export / Import ───────────────────────────────────────────────────────────

  function setupExportImport() {
    const importInput = document.getElementById('import-lib-input');
    document.getElementById('btn-lib-menu')?.addEventListener('click', e => {
      e.stopPropagation();
      showLibMenu(e.currentTarget);
    });
    importInput?.addEventListener('change', async () => {
      const file = importInput.files[0];
      if (file) { await doImport(file); importInput.value = ''; }
    });
  }

  function setupSort() {
    updateSortBtn();
    document.getElementById('btn-sort-lib')?.addEventListener('click', e => {
      e.stopPropagation();
      showSortDropdown(e.currentTarget);
    });
  }

  async function doExport() {
    try {
      const json = await Storage.exportLibrary({ places: getPlaces(), placeCategories: getCustomPlaceCategories() });
      const blob = new Blob([json], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const date = localDateStr();
      const a = Object.assign(document.createElement('a'), {
        href: url, download: `gpx-library-${date}.json`,
      });
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      backupNeeded = false;
    } catch (err) {
      alert('Export failed: ' + err.message);
    }
  }

  async function doImport(file) {
    let text;
    try { text = await file.text(); } catch { alert('Could not read file.'); return; }
    doImportText(text);
  }

  function doImportText(text) {
    const run = async (mode) => {
      try {
        const count = await Storage.importLibrary(text, mode, (data) => {
          applyImportedPlaces(data.places, mode);
          applyImportedPlaceCategories(data.placeCategories, mode);
        });
        savedRoutes = (await Storage.getAllRoutes()).map(r => withDefaultFolder({ ...r, source: 'saved' }));
        if (mode === 'overwrite') pruneCollections(); // an overwrite can drop routes that sets still reference
        if (savedRoutes.length > 0) { backupNeeded = true; scheduleBackup(); }
        buildCategoryPills();
        renderFileTree();
        showShareToast(`Imported ${count} route${count !== 1 ? 's' : ''} successfully.`);
      } catch (err) {
        alert('Import failed: ' + err.message);
      }
    };

    if (savedRoutes.length > 0) {
      showImportConfirm(savedRoutes.length, () => run('merge'), () => run('overwrite'));
    } else {
      run('merge');
    }
  }

  // ── Import from GitHub ────────────────────────────────────────────────────────

  function openGhImportModal() {
    const modal    = document.getElementById('gh-import-modal');
    const repoInput = document.getElementById('gh-import-repo-input');
    const patRow   = document.getElementById('gh-import-pat-row');
    const patInput  = document.getElementById('gh-import-pat-input');
    const tokenNote = document.getElementById('gh-import-token-note');
    const tokenLink = document.getElementById('gh-import-token-link');
    const errEl    = document.getElementById('gh-import-error');

    repoInput.value = getBackupRepo() || '';
    errEl.textContent = '';

    const existingPat = getPat();
    if (existingPat) {
      patRow.style.display   = 'none';
      tokenNote.style.display = 'block';
      tokenNote.textContent  = 'Using your saved GitHub token.';
      tokenLink.style.display = 'none';
    } else {
      patRow.style.display   = 'flex';
      patInput.value         = '';
      tokenNote.style.display = 'none';
      tokenLink.style.display = 'inline';
    }

    modal.style.display = 'flex';
    repoInput.focus();
  }

  function closeGhImportModal() {
    document.getElementById('gh-import-modal').style.display = 'none';
  }

  async function handleGhImport() {
    const repoInput = document.getElementById('gh-import-repo-input');
    const patInput  = document.getElementById('gh-import-pat-input');
    const errEl    = document.getElementById('gh-import-error');
    const btn      = document.getElementById('gh-import-btn');

    const repo = repoInput.value.trim();
    const pat  = getPat() || patInput.value.trim();

    errEl.textContent = '';
    if (!repo || !repo.includes('/')) { errEl.textContent = 'Enter a valid repository (username/repo-name).'; return; }
    if (!pat) { errEl.textContent = 'A GitHub token is required to access the repository.'; return; }

    btn.disabled    = true;
    btn.textContent = 'Fetching…';

    try {
      const headers = { Authorization: `token ${pat}`, Accept: 'application/vnd.github+json' };
      let text;
      let manifest;
      try {
        manifest = await ghGetFile(repo, BACKUP_MANIFEST_PATH, headers);
      } catch (err) {
        if (err.message === 'token_rejected') throw new Error('Invalid or expired token.');
        throw err;
      }

      if (manifest) {
        // Per-route layout: fetch each route file (a few at a time) and reassemble.
        const index  = JSON.parse(manifest.text);
        const routes = new Array(index.routes.length);
        let next = 0, done = 0;
        const worker = async () => {
          while (next < index.routes.length) {
            const i = next++;
            const file = await ghGetFile(repo, BACKUP_ROUTES_DIR + index.routes[i].uid + '.json', headers);
            if (!file) throw new Error(`Backup is incomplete: route file ${index.routes[i].uid} is missing.`);
            routes[i] = JSON.parse(file.text);
            btn.textContent = `Fetching ${++done}/${index.routes.length}…`;
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, index.routes.length) }, worker));
        text = JSON.stringify({ version: 1, routes, places: index.places, placeCategories: index.placeCategories });
      } else {
        // Older single-file backups
        const legacy = await ghGetFile(repo, LEGACY_BACKUP_PATH, headers).catch(err => {
          throw new Error(err.message === 'token_rejected' ? 'Invalid or expired token.' : err.message);
        });
        if (!legacy) throw new Error('No GPX Library backup found in that repository.');
        text = legacy.text;
      }

      // Save token if it wasn't stored yet
      if (!getPat() && patInput.value.trim()) setPat(patInput.value.trim());

      closeGhImportModal();
      doImportText(text);
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled    = false;
      btn.textContent = 'Import';
    }
  }

  function showImportConfirm(existingCount, onMerge, onOverwrite) {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
      <div class="confirm-box">
        <h3>Import Library</h3>
        <p>Your library already has <strong>${existingCount}</strong> route${existingCount !== 1 ? 's' : ''}.<br>
        How would you like to import?</p>
        <div class="confirm-btns">
          <button class="confirm-merge">Merge (add to existing)</button>
          <button class="confirm-overwrite">Overwrite (replace all)</button>
          <button class="confirm-cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('.confirm-merge').onclick    = () => { overlay.remove(); onMerge(); };
    overlay.querySelector('.confirm-overwrite').onclick = () => { overlay.remove(); onOverwrite(); };
    overlay.querySelector('.confirm-cancel').onclick    = () => overlay.remove();
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  }

  // ── Save / Delete library routes ──────────────────────────────────────────────

  async function saveUploadToLibrary(route) {
    try {
      const folder = (route.folder && route.folder !== 'Uploads') ? route.folder : DEFAULT_FOLDER;
      const id = await Storage.saveRoute({
        name:        route.name,
        description: route.description || '',
        activity:    route.activity,
        tags:        route.tags || [],
        folder,
        gpxText:     route.gpxText,
      });
      savedRoutes.push({
        name: route.name, description: route.description || '', activity: route.activity,
        tags: route.tags || [], folder, gpxText: route.gpxText,
        id, source: 'saved', createdAt: new Date().toISOString(),
      });
      uploadedRoutes = uploadedRoutes.filter(r => r.id !== route.id);
      if (activeRouteId === route.id) {
        activeRouteId = id;
        updateLogbookBadge(savedRoutes[savedRoutes.length - 1]);
      }
      backupNeeded = true;
      scheduleBackup();
      buildCategoryPills();
      renderFileTree();
    } catch (err) {
      console.error('Save error:', err);
      alert('Could not save route: ' + err.message);
    }
  }

  async function deleteFromLibrary(id) {
    try {
      await ensureSavedUids();
      const removedUid = savedRoutes.find(r => r.id === id)?.uid;
      await Storage.deleteRoute(id);
      if (removedUid) removeUidsFromCollections([removedUid]);
      const wasActive = activeRouteId === id;
      savedRoutes = savedRoutes.filter(r => r.id !== id);
      if (wasActive) {
        document.getElementById('route-view').classList.add('no-route-active');
        MapManager.invalidateMapSize();
        activeRouteId = null;
      }
      backupNeeded = savedRoutes.length > 0;
      if (backupNeeded) scheduleBackup();
      buildCategoryPills();
      renderFileTree();
    } catch (err) {
      console.error('Delete error:', err);
      alert('Could not delete route: ' + err.message);
    }
  }

  // ── Track Creator ─────────────────────────────────────────────────────────────

  let trackCreatorActive = false;
  let trackCreatorName = null;

  async function saveCreatedTrack({ name, gpxText }) {
    try {
      const id = await Storage.saveRoute({
        name,
        description: '',
        activity: null,
        tags: [],
        folder: DEFAULT_FOLDER,
        gpxText,
      });
      savedRoutes.push({
        name, description: '', activity: null, tags: [],
        folder: DEFAULT_FOLDER, gpxText, id, source: 'saved', createdAt: new Date().toISOString(),
      });
      backupNeeded = true;
      scheduleBackup();
      buildCategoryPills();
      renderFileTree();
      const listItem = document.querySelector(`#file-tree [data-id="${id}"]`);
      if (listItem) {
        const newRoute = savedRoutes.find(r => r.id === id);
        if (newRoute) loadRoute(newRoute, listItem);
      }
    } catch (err) {
      console.error('Save created track error:', err);
      showShareToast('Could not save track: ' + err.message, 'error');
    }
  }

  function syncTrackCreatorModeButtons() {
    const mode = TrackCreator.getMode();
    document.getElementById('tc-mode-snap').classList.toggle('is-active', mode === 'snap');
    document.getElementById('tc-mode-draw').classList.toggle('is-active', mode === 'draw');
    document.getElementById('tc-profile').style.display = mode === 'draw' ? 'none' : '';
  }

  function enterTrackCreatorMode() {
    if (trackCreatorActive) return;
    if (placeAddModeActive) exitPlaceAddMode();
    if (waypointAddModeActive) exitWaypointAddMode();
    trackCreatorActive = true;

    document.querySelectorAll('.route-item').forEach(el => el.classList.remove('active'));
    activeRouteId = null;

    // Fix: clear stale overview-mode state and expand the mobile bottom
    // sheet — both can otherwise force the details panel to stay hidden.
    overviewMode = false;
    document.getElementById('route-view').classList.remove('overview-active');
    document.getElementById('details-panel').classList.add('mobile-expanded');

    showRouteView();
    trackCreatorName = null;
    document.getElementById('route-name').textContent = 'New Track';
    document.getElementById('route-description').textContent = '';
    document.getElementById('edit-btn-description').style.display = 'none';
    clearStats();
    document.getElementById('chart-container').style.display = 'none';
    document.getElementById('weather-section').style.display = 'none';
    resetTerrain();
    resetTransit();

    document.getElementById('tc-action-bar').hidden = false;
    document.getElementById('tc-undo').disabled = true;
    document.getElementById('tc-redo').disabled = true;
    document.getElementById('tc-save').disabled = true;
    syncTrackCreatorModeButtons();

    const statusEl = document.getElementById('tc-status');
    statusEl.textContent = 'Click the map to add points';

    document.getElementById('btn-query').classList.remove('active');
    MapManager.setQueryMode(false);
    TrackCreator.reset();
    MapManager.setTrackCreatorMode(true, (latlng) => {
      TrackCreator.addWaypoint(latlng.lat, latlng.lng);
    });
  }

  function exitTrackCreatorMode() {
    if (!trackCreatorActive) return;
    trackCreatorActive = false;

    MapManager.setTrackCreatorMode(false);
    MapManager.clearTrackCreatorPreview();
    TrackCreator.reset();

    document.getElementById('tc-action-bar').hidden = true;
    document.getElementById('edit-btn-name').style.display = '';
    document.getElementById('edit-btn-description').style.display = '';

    if (!activeRouteId) {
      document.getElementById('route-view').classList.add('no-route-active');
      MapManager.invalidateMapSize();
    }
  }

  function renderTrackCreatorState({ status, waypoints, points, stats, error, warning }) {
    if (!trackCreatorActive) return;

    const statusEl = document.getElementById('tc-status');
    const saveBtn  = document.getElementById('tc-save');
    const undoBtn  = document.getElementById('tc-undo');
    const redoBtn  = document.getElementById('tc-redo');

    undoBtn.disabled = waypoints.length === 0;
    redoBtn.disabled = !TrackCreator.canRedo();
    saveBtn.disabled = !TrackCreator.hasRoute();

    if (status === 'pending') {
      statusEl.textContent = 'Routing…';
    } else if (status === 'error') {
      statusEl.textContent = error || 'Routing error — try undoing the last point.';
    } else if (status === 'ok') {
      statusEl.textContent = `${waypoints.length} point${waypoints.length !== 1 ? 's' : ''} placed` + (warning ? ` · ${warning}` : '');
    } else if (waypoints.length > 0) {
      statusEl.textContent = `${waypoints.length} point${waypoints.length !== 1 ? 's' : ''} — click to add more`;
    } else {
      statusEl.textContent = 'Click the map to add points';
    }

    MapManager.showTrackCreatorPreview(waypoints, status === 'ok' ? points : null);

    if (status === 'ok' && points && stats) {
      renderStats({}, stats);
      renderElevationChart(points, stats);
    } else {
      document.getElementById('chart-container').style.display = 'none';
    }
  }

  function setupTrackCreator() {
    TrackCreator.setOnUpdate(renderTrackCreatorState);

    document.getElementById('tc-profile').addEventListener('change', (e) => {
      TrackCreator.setProfile(e.currentTarget.value);
    });

    document.getElementById('tc-mode-snap').addEventListener('click', () => {
      TrackCreator.setMode('snap');
      syncTrackCreatorModeButtons();
    });

    document.getElementById('tc-mode-draw').addEventListener('click', () => {
      TrackCreator.setMode('draw');
      syncTrackCreatorModeButtons();
    });

    document.getElementById('tc-undo').addEventListener('click', () => {
      TrackCreator.undoLast();
    });

    document.getElementById('tc-redo').addEventListener('click', () => {
      TrackCreator.redoLast();
    });

    document.getElementById('tc-dismiss').addEventListener('click', () => {
      exitTrackCreatorMode();
    });

    document.getElementById('tc-save').addEventListener('click', () => {
      if (!TrackCreator.hasRoute()) return;
      const name = trackCreatorName || `New Track — ${new Date().toLocaleDateString(I18n.locale())}`;
      const gpxText = TrackCreator.getGpxText(name, '');
      if (gpxText) {
        exitTrackCreatorMode();
        saveCreatedTrack({ name, gpxText });
      }
    });
  }

  function setupMapSearch() {
    const input = document.getElementById('map-search-input');
    const btn   = document.getElementById('map-search-btn');
    const errEl = document.getElementById('map-search-error');

    async function runSearch() {
      const query = input.value.trim();
      if (!query) return;
      errEl.hidden = true;
      btn.disabled = true;
      try {
        const resp = await fetch(
          'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(query)
          + '&format=json&limit=1',
          { headers: { 'Accept-Language': navigator.language || 'en' } }
        );
        if (!resp.ok) throw new Error('Search service unavailable.');
        const data = await resp.json();
        if (!data.length) throw new Error('Place not found. Try a more specific search.');
        const [south, north, west, east] = data[0].boundingbox.map(parseFloat);
        MapManager.flyToBounds([[south, west], [north, east]]);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    }

    btn.addEventListener('click', runSearch);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runSearch();
    });
  }

  /** Called by the editor when the user clicks "Save to Library". */
  // ── Inline field editing ──────────────────────────────────────────────────────




  async function saveRouteField(field, value) {
    const route = savedRoutes.find(r => r.id === activeRouteId)
                || uploadedRoutes.find(r => r.id === activeRouteId);
    if (!route) return;

    const newGpxText = route.gpxText ? patchGpxMeta(route.gpxText, { [field]: value }) : route.gpxText;
    route.gpxText  = newGpxText;
    route._parsed  = null;
    currentGpxText = newGpxText;

    if (field === 'name')        { route.name        = value; }
    if (field === 'description') { route.description = value; }
    if (field === 'author')      { currentMeta = { ...currentMeta, author: value }; }

    if (route.source === 'saved') {
      try {
        await Storage.saveRoute({ ...route });
        const idx = savedRoutes.findIndex(r => r.id === activeRouteId);
        if (idx >= 0) savedRoutes[idx] = route;
        refreshLibraryDate();
      } catch (err) {
        console.error('saveRouteField error:', err);
        showShareToast('Could not save: ' + err.message);
        return;
      }
    } else {
      const idx = uploadedRoutes.findIndex(r => r.id === activeRouteId);
      if (idx >= 0) uploadedRoutes[idx] = route;
    }

    backupNeeded = true;
    scheduleBackup();
    if (field === 'name') renderFileTree();
  }

  async function saveOverrideDuration() {
    const route = savedRoutes.find(r => r.id === activeRouteId)
                || uploadedRoutes.find(r => r.id === activeRouteId);
    if (!route) return;
    route.overrideDuration = overrideDuration;
    if (route.source === 'saved') {
      try {
        await Storage.saveRoute({ ...route });
        const idx = savedRoutes.findIndex(r => r.id === activeRouteId);
        if (idx >= 0) savedRoutes[idx] = route;
        backupNeeded = true;
        scheduleBackup();
        refreshLibraryDate();
      } catch (err) {
        console.error('saveOverrideDuration error:', err);
      }
    }
  }

  function startContentEdit(displayEl, currentValue, multiline, onSave) {
    if (displayEl.isContentEditable) return;
    displayEl.setAttribute('contenteditable', 'plaintext-only');
    displayEl.textContent = currentValue;
    displayEl.classList.add('is-content-editing');
    displayEl.focus();
    const range = document.createRange();
    range.selectNodeContents(displayEl);
    range.collapse(false);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);

    let done = false;
    // Each edit adds its own listeners; remove them when it ends, otherwise a stale
    // keydown handler from an earlier edit turns Escape into a save on the next one.
    function finish() {
      done = true;
      displayEl.removeEventListener('blur', commit);
      displayEl.removeEventListener('keydown', onKey);
    }
    function commit() {
      if (done) return;
      finish();
      const val = displayEl.textContent.trim();
      displayEl.removeAttribute('contenteditable');
      displayEl.classList.remove('is-content-editing');
      if (val !== currentValue.trim()) onSave(val);
      else displayEl.textContent = currentValue;
    }
    function cancel() {
      if (done) return;
      finish();
      displayEl.removeAttribute('contenteditable');
      displayEl.classList.remove('is-content-editing');
      displayEl.textContent = currentValue;
    }

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); cancel(); displayEl.blur(); }
      if (e.key === 'Enter' && !multiline) { e.preventDefault(); commit(); displayEl.blur(); }
      if (e.key === 'Enter' && multiline && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(); displayEl.blur(); }
    }
    displayEl.addEventListener('blur', commit);
    displayEl.addEventListener('keydown', onKey);
  }

  // ── Upload zone ───────────────────────────────────────────────────────────────

  function setupUploadZone() {
    const zone  = document.getElementById('upload-zone');
    const input = document.getElementById('file-input');

    zone.addEventListener('click', () => input.click());
    zone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') input.click(); });

    input.addEventListener('change', () => {
      handleFileUpload(Array.from(input.files));
      input.value = '';
    });

    zone.addEventListener('dragover',  e => { e.preventDefault(); zone.classList.add('drag-over'); });
    zone.addEventListener('dragleave', ()  => zone.classList.remove('drag-over'));
    zone.addEventListener('drop', e => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove('drag-over');
      const files = Array.from(e.dataTransfer.files).filter(f => f.name.toLowerCase().endsWith('.gpx'));
      if (files.length) handleFileUpload(files);
    });

    const sidebar = document.getElementById('sidebar');
    sidebar.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
    sidebar.addEventListener('dragleave', e => { if (!sidebar.contains(e.relatedTarget)) zone.classList.remove('drag-over'); });
    sidebar.addEventListener('drop', e => {
      e.preventDefault();
      zone.classList.remove('drag-over');
      const files = Array.from(e.dataTransfer.files).filter(f => f.name.toLowerCase().endsWith('.gpx'));
      if (files.length) handleFileUpload(files);
    });
  }

  function handleFileUpload(files) {
    let loaded = 0;
    files.forEach(file => {
      const reader = new FileReader();
      reader.onload = e => {
        const gpxText = e.target.result;
        let name     = file.name.replace(/\.gpx$/i, '').replace(/[-_]/g, ' ');
        let activity = null;
        try {
          const doc    = new DOMParser().parseFromString(gpxText, 'text/xml');
          const nameEl = doc.querySelector('metadata > name') || doc.querySelector('trk > name');
          if (nameEl && nameEl.textContent.trim()) name = nameEl.textContent.trim();
          const typeEl = doc.querySelector('trk > type');
          if (typeEl && ACTIVITIES[typeEl.textContent.trim()]) activity = typeEl.textContent.trim();
        } catch (_) {}

        const id = `upload-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        uploadedRoutes.push({ id, name, activity, folder: 'Uploads', source: 'upload', gpxText, tags: [], description: `Uploaded: ${file.name}` });

        if (++loaded === files.length) { buildCategoryPills(); renderFileTree(); }
      };
      reader.readAsText(file);
    });
  }

  function removeUpload(id) {
    uploadedRoutes = uploadedRoutes.filter(r => r.id !== id);
    if (activeRouteId === id) {
      document.getElementById('route-view').classList.add('no-route-active');
      MapManager.invalidateMapSize();
      activeRouteId = null;
    }
    renderFileTree();
  }

  // savedRoutes minus the synthetic "Other" pseudo-route — for every surface
  // that browses/lists real routes (file tree, overview map, filter pills).
  function getBrowsableSavedRoutes() {
    return savedRoutes.filter(r => !r.isOtherRoute);
  }

  // ── Activity category pills ───────────────────────────────────────────────────

  // Rebuilds the sidebar filter widgets (name kept: it is called after any change to the route list).
  function buildCategoryPills() {
    buildDifficultyPills();
    buildLogbookStatusPills();
  }

  const DIFFICULTY_META = [
    { key: 'easy',     label: 'Easy',     circle: '🟢' },
    { key: 'moderate', label: 'Moderate', circle: '🟡' },
    { key: 'hard',     label: 'Hard',     circle: '🔴' },
    { key: 'expert',   label: 'Expert',   circle: '⚫' },
  ];

  function buildDifficultyPills() {
    const section   = document.getElementById('difficulty-filter-section');
    const container = document.getElementById('difficulty-pills');
    if (!container) return;

    const allRoutes = [...getBrowsableSavedRoutes(), ...uploadedRoutes];
    if (!allRoutes.length) { section.style.display = 'none'; return; }
    section.style.display = '';

    container.innerHTML = '';
    DIFFICULTY_META.forEach(({ key, label, circle }) => {
      const btn = document.createElement('button');
      btn.className = 'difficulty-pill' + (activeDifficulty === key ? ' active' : '');
      btn.dataset.difficulty = key;
      btn.textContent = `${circle} ${label}`;
      btn.addEventListener('click', () => {
        activeDifficulty = activeDifficulty === key ? null : key;
        buildDifficultyPills();
        renderFileTree();
      });
      container.appendChild(btn);
    });
  }

  const LOGBOOK_STATUS_META = [
    { key: 'done',    label: 'Done' },
    { key: 'planned', label: 'Planned' },
    { key: 'want',    label: 'Want to do' },
  ];

  // True if any of the route's logbook entries carry the given label.
  function routeHasLogbookStatus(route, status) {
    return getRouteLogbook(route).some(e => getLogbookEntryLabel(e) === status);
  }

  function buildLogbookStatusPills() {
    const section   = document.getElementById('logbook-status-filter-section');
    const container = document.getElementById('logbook-status-pills');
    if (!container) return;

    const allRoutes = [...getBrowsableSavedRoutes(), ...uploadedRoutes];
    const hasAnyEntries = allRoutes.some(r => getRouteLogbook(r).length > 0);
    if (!hasAnyEntries) { section.style.display = 'none'; return; }
    section.style.display = '';

    container.innerHTML = '';
    LOGBOOK_STATUS_META.forEach(({ key, label }) => {
      const btn = document.createElement('button');
      btn.className = 'logbook-status-pill logbook-status-pill--' + key + (activeLogbookStatus === key ? ' active' : '');
      btn.dataset.status = key;
      btn.textContent = label;
      btn.addEventListener('click', () => {
        activeLogbookStatus = activeLogbookStatus === key ? null : key;
        buildLogbookStatusPills();
        renderFileTree();
      });
      container.appendChild(btn);
    });
  }

  // ── Sorting ───────────────────────────────────────────────────────────────────

  function getRouteTimestamp(route) {
    if (route.createdAt) return Date.parse(route.createdAt);
    const m = route.id && String(route.id).match(/\b(\d{13})\b/);
    return m ? parseInt(m[1]) : 0;
  }

  function sortRoutes(routes) {
    if (sortMode === 'default') return routes;
    const s = [...routes];
    switch (sortMode) {
      case 'alpha-asc':  return s.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      case 'alpha-desc': return s.sort((a, b) => (b.name || '').localeCompare(a.name || ''));
      case 'newest':     return s.sort((a, b) => getRouteTimestamp(b) - getRouteTimestamp(a));
      case 'oldest':     return s.sort((a, b) => getRouteTimestamp(a) - getRouteTimestamp(b));
      case 'activity':   return s.sort((a, b) => {
        const cA = getActivityCategory(a.activity) || '￿';
        const cB = getActivityCategory(b.activity) || '￿';
        const dc = cA.localeCompare(cB);
        if (dc !== 0) return dc;
        const dn = getActivityName(a.activity).localeCompare(getActivityName(b.activity));
        if (dn !== 0) return dn;
        return (a.name || '').localeCompare(b.name || '');
      });
      case 'diff-asc':
      case 'diff-desc': {
        const DIFF_RANK = { easy: 0, moderate: 1, hard: 2, expert: 3 };
        const dir = sortMode === 'diff-asc' ? 1 : -1;
        return s.sort((a, b) => {
          const ra = DIFF_RANK[difficultyCache[a.id]] ?? 4;
          const rb = DIFF_RANK[difficultyCache[b.id]] ?? 4;
          if (ra !== rb) return (ra - rb) * dir;
          return (a.name || '').localeCompare(b.name || '');
        });
      }
      case 'dist-asc':  return sortByMetric(s, 'distance', 1);
      case 'dist-desc': return sortByMetric(s, 'distance', -1);
      case 'elev-asc':  return sortByMetric(s, 'elevationGain', 1);
      case 'elev-desc': return sortByMetric(s, 'elevationGain', -1);
      case 'grad-asc':  return sortByMetric(s, 'gradient', 1);
      case 'grad-desc': return sortByMetric(s, 'gradient', -1);
      case 'dur-asc':   return sortByMetric(s, 'durationSec', 1);
      case 'dur-desc':  return sortByMetric(s, 'durationSec', -1);
      case 'speed-asc':  return sortByMetric(s, 'speed', 1);
      case 'speed-desc': return sortByMetric(s, 'speed', -1);
      default: return s;
    }
  }

  // Sorts by a getRouteSearchStats() field; routes lacking that data (e.g. no
  // GPX timestamps for duration/speed) sink to the bottom regardless of direction.
  function sortByMetric(routes, field, dir) {
    return routes.sort((a, b) => {
      const va = getRouteSearchStats(a)?.[field];
      const vb = getRouteSearchStats(b)?.[field];
      const missingA = va === null || va === undefined || isNaN(va);
      const missingB = vb === null || vb === undefined || isNaN(vb);
      if (missingA && missingB) return (a.name || '').localeCompare(b.name || '');
      if (missingA) return 1;
      if (missingB) return -1;
      if (va !== vb) return (va - vb) * dir;
      return (a.name || '').localeCompare(b.name || '');
    });
  }

  function saveDifficultyCache() {
    try { localStorage.setItem('gpx-diff-cache', JSON.stringify(difficultyCache)); } catch (_) {}
  }

  // ── Location geocoding ────────────────────────────────────────────────────────

  let _geocodeQueue = [];
  let _geocodeTimer = null;

  function enqueueGeocode(id, lat, lon) {
    if (locationCache[id] !== undefined) return;
    if (_geocodeQueue.some(q => q.id === id)) return;
    _geocodeQueue.push({ id, lat, lon });
    if (!_geocodeTimer) _drainGeocodeQueue();
  }

  function _drainGeocodeQueue() {
    _geocodeTimer = null;
    if (!_geocodeQueue.length) return;
    const { id, lat, lon } = _geocodeQueue.shift();
    fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&zoom=10`,
      { headers: { 'Accept-Language': 'en' } }
    )
      .then(r => r.json())
      .then(d => {
        const a = d.address || {};
        const parts = [
          a.city || a.town || a.village || a.municipality || '',
          a.county || a.district || '',
          a.state || a.region || '',
          a.country || '',
          (a.country_code || '').toUpperCase(),
        ].filter(Boolean);
        locationCache[id] = parts.join(' ').toLowerCase();
        try { localStorage.setItem('gpx-loc-cache', JSON.stringify(locationCache)); } catch (_) {}
        if (searchQuery) renderFileTree();
      })
      .catch(() => { locationCache[id] = ''; })
      .finally(() => {
        if (_geocodeQueue.length) _geocodeTimer = setTimeout(_drainGeocodeQueue, 1100);
      });
  }

  // ── File tree ─────────────────────────────────────────────────────────────────

  function renderFileTree() {
    const tree = document.getElementById('file-tree');
    tree.innerHTML = '';

    renderSearchFilterChips(parseNumericFilters(searchQuery).filters);

    const filteredSaved   = sortRoutes(filterRoutes(getBrowsableSavedRoutes()));
    const filteredUploads = sortRoutes(filterBySearch(uploadedRoutes));

    if (!filteredSaved.length && !filteredUploads.length) {
      // Different message if library is just empty vs no search match
      if (!searchQuery && !activeCategory && !savedRoutes.length && !uploadedRoutes.length) {
        tree.innerHTML = '<p class="empty-msg" style="line-height:1.7">No routes yet.<br><span style="font-size:11px;color:#475569">Upload a GPX below to get started.</span></p>';
      } else {
        tree.innerHTML = '<p class="empty-msg">No routes match your search.</p>';
      }
      return;
    }

    // ── My Library (saved routes) ──
    if (filteredSaved.length) {
      appendFolderGroups(tree, filteredSaved);
    }

    // ── My Sets ──
    if (!bulkExportMode) appendSetsFolder(tree, filteredSaved);

    // ── Uploaded Routes (session-only) ──
    if (filteredUploads.length) {
      if (filteredSaved.length) {
        const divider = document.createElement('div');
        divider.className = 'tree-divider';
        tree.appendChild(divider);
      }

      const section = document.createElement('div');
      section.className = 'uploads-section';

      const label = document.createElement('div');
      label.className = 'uploads-label';
      label.innerHTML = `<span>📤 Uploaded Routes</span>
        <button class="clear-uploads-btn" title="Remove all uploads">Clear all</button>`;
      label.querySelector('.clear-uploads-btn').addEventListener('click', e => {
        e.stopPropagation();
        const wasViewing = activeRouteId && uploadedRoutes.some(r => r.id === activeRouteId);
        uploadedRoutes = [];
        if (wasViewing) {
          document.getElementById('route-view').classList.add('no-route-active');
          MapManager.invalidateMapSize();
          activeRouteId = null;
        }
        renderFileTree();
      });
      section.appendChild(label);

      const list = document.createElement('ul');
      list.className = 'route-list';
      filteredUploads.forEach(route => list.appendChild(buildRouteItem(route)));
      section.appendChild(list);
      tree.appendChild(section);
    }

    if (overviewMode) enterOverview();
  }

  function appendFolderGroups(container, routes) {
    const byFolder = {};
    routes.forEach(r => (byFolder[r.folder] = byFolder[r.folder] || []).push(r));
    customFolders.forEach(f => { if (!byFolder[f]) byFolder[f] = []; });

    Object.keys(byFolder).sort().forEach(folder => {
      const group = document.createElement('div');
      group.className = 'folder-group';
      const isEmpty = byFolder[folder].length === 0;

      const header = document.createElement('div');
      header.className = 'folder-header';

      const iconSpan = document.createElement('span');
      iconSpan.className = 'folder-icon';
      iconSpan.textContent = getFolderIcon(folder);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'folder-name';
      nameSpan.textContent = folder;

      const countSpan = document.createElement('span');
      countSpan.className = 'folder-count';
      countSpan.textContent = byFolder[folder].length;

      const actionsDiv = document.createElement('div');
      actionsDiv.className = 'folder-actions';

      const renameBtn = document.createElement('button');
      renameBtn.className = 'folder-action-btn';
      renameBtn.title = 'Rename folder';
      renameBtn.innerHTML = SVG_PENCIL;
      renameBtn.addEventListener('click', e => {
        e.stopPropagation();
        startFolderRename(nameSpan, folder, iconSpan);
      });
      actionsDiv.appendChild(renameBtn);

      if (isEmpty) {
        const delBtn = document.createElement('button');
        delBtn.className = 'folder-action-btn';
        delBtn.title = 'Delete empty folder';
        delBtn.innerHTML = SVG_TRASH;
        delBtn.addEventListener('click', e => {
          e.stopPropagation();
          customFolders = customFolders.filter(f => f !== folder);
          saveCustomFolders();
          renderFileTree();
        });
        actionsDiv.appendChild(delBtn);
      }

      header.appendChild(iconSpan);
      header.appendChild(nameSpan);
      header.appendChild(countSpan);
      header.appendChild(actionsDiv);
      header.addEventListener('click', () => group.classList.toggle('collapsed'));
      group.appendChild(header);

      const list = document.createElement('ul');
      list.className = 'route-list';
      byFolder[folder].forEach(route => list.appendChild(buildRouteItem(route)));
      if (isEmpty) {
        const hint = document.createElement('li');
        hint.className = 'folder-empty-hint';
        hint.textContent = 'No routes yet';
        list.appendChild(hint);
      }
      group.appendChild(list);
      container.appendChild(group);
    });
  }

  // ── My Sets folder ───────────────────────────────────────────────────────────

  const SVG_X   = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
  const SVG_MAP = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/><line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/></svg>`;

  let mySetsCollapsed = false;
  const expandedSetIds = new Set(); // sets start collapsed so a big library stays compact

  function removeRouteFromSet(setId, uid) {
    if (!uid) return;
    setCollections(getCollections()
      .map(c => c.id === setId ? { ...c, uids: c.uids.filter(u => u !== uid) } : c)
      .filter(c => c.uids.length > 0)); // a set left with no routes disappears
    renderCollectionsSelect();
  }

  async function renameSet(setId) {
    const col = getCollections().find(c => c.id === setId);
    const name = col && await Util.promptText('Rename set', col.name, 'Rename');
    if (!name) return;
    setCollections(getCollections().map(c => c.id === setId ? { ...c, name } : c));
    renderCollectionsSelect();
  }

  async function deleteSet(setId) {
    const col = getCollections().find(c => c.id === setId);
    if (!col) return;
    const ok = await Util.confirmDialog(`Delete set "${col.name}"?`, 'The routes stay in your library; only the set is removed.', 'Delete set');
    if (!ok) return;
    setCollections(getCollections().filter(c => c.id !== setId));
    renderCollectionsSelect();
  }

  function makeFolderActionBtn(svg, title, onClick) {
    const btn = document.createElement('button');
    btn.className = 'folder-action-btn';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = svg;
    btn.addEventListener('click', e => { e.stopPropagation(); onClick(); });
    return btn;
  }

  // A second top-level folder next to the library folders: one collapsible sub-folder per saved set.
  function appendSetsFolder(container, filteredSaved) {
    const sets = getCollections();
    if (!sets.length) return;
    const byUid = new Map(filteredSaved.filter(r => r.uid).map(r => [r.uid, r]));
    const filtering = !!searchQuery || !!activeDifficulty || !!activeLogbookStatus || !!activeCategory;
    const entries = sets
      .map(c => ({ set: c, routes: sortRoutes(c.uids.map(u => byUid.get(u)).filter(Boolean)) }))
      .filter(e => !filtering || e.routes.length)
      .sort((a, b) => a.set.name.localeCompare(b.set.name));
    if (!entries.length) return;

    const top = document.createElement('div');
    top.className = 'folder-group sets-folder' + (mySetsCollapsed && !filtering ? ' collapsed' : '');
    const topHeader = document.createElement('div');
    topHeader.className = 'folder-header';
    topHeader.innerHTML = '<span class="folder-icon">⭐</span><span class="folder-name">My Sets</span>' +
      `<span class="folder-count">${entries.length}</span>`;
    topHeader.addEventListener('click', () => {
      top.classList.toggle('collapsed');
      mySetsCollapsed = top.classList.contains('collapsed');
    });
    top.appendChild(topHeader);

    const children = document.createElement('div');
    children.className = 'sets-children';
    entries.forEach(({ set, routes }) => {
      const group = document.createElement('div');
      const expanded = expandedSetIds.has(set.id) || filtering; // while searching, show what matched
      group.className = 'folder-group set-group' + (expanded ? '' : ' collapsed');

      const header = document.createElement('div');
      header.className = 'folder-header';
      const icon = document.createElement('span');
      icon.className = 'folder-icon';
      icon.textContent = '🗂';
      const name = document.createElement('span');
      name.className = 'folder-name';
      name.textContent = set.name;
      name.title = set.name;
      const count = document.createElement('span');
      count.className = 'folder-count';
      count.textContent = routes.length;
      const actions = document.createElement('div');
      actions.className = 'folder-actions';
      actions.appendChild(makeFolderActionBtn(SVG_MAP, 'Show this set on the map', () => showRoutesOnMap(routes.map(r => String(r.id)))));
      actions.appendChild(makeFolderActionBtn(SVG_PENCIL, 'Rename set', () => renameSet(set.id)));
      actions.appendChild(makeFolderActionBtn(SVG_TRASH, 'Delete set', () => deleteSet(set.id)));
      header.append(icon, name, count, actions);
      header.addEventListener('click', () => {
        group.classList.toggle('collapsed');
        if (group.classList.contains('collapsed')) expandedSetIds.delete(set.id); else expandedSetIds.add(set.id);
      });
      group.appendChild(header);

      const list = document.createElement('ul');
      list.className = 'route-list';
      routes.forEach(r => list.appendChild(buildRouteItem(r, { setId: set.id })));
      group.appendChild(list);
      children.appendChild(group);
    });
    top.appendChild(children);
    container.appendChild(top);
  }

  function startFolderRename(nameSpan, currentName, iconSpan) {
    const input = document.createElement('input');
    input.className = 'folder-name-input';
    input.value = currentName;

    let committed = false;
    const commit = async () => {
      if (committed) return;
      committed = true;
      const newName = input.value.trim();
      nameSpan.textContent = newName || currentName;
      input.replaceWith(nameSpan);
      if (newName && newName !== currentName) {
        iconSpan.textContent = getFolderIcon(newName);
        await renameFolder(currentName, newName);
      }
    };

    nameSpan.replaceWith(input);
    input.focus();
    input.select();
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter')  { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { committed = true; input.replaceWith(nameSpan); }
    });
  }

  async function renameFolder(oldName, newName) {
    const toUpdate = savedRoutes.filter(r => r.folder === oldName);
    for (const route of toUpdate) {
      route.folder = newName;
      await Storage.saveRoute(route);
    }
    const ci = customFolders.indexOf(oldName);
    if (ci >= 0) { customFolders[ci] = newName; saveCustomFolders(); }
    if (toUpdate.length > 0) { backupNeeded = true; scheduleBackup(); }
    renderFileTree();
  }

  function createNewFolder() {
    const existing = getAllFolderNames();
    let name = 'New Folder';
    let i = 2;
    while (existing.includes(name)) name = `New Folder ${i++}`;
    customFolders.push(name);
    saveCustomFolders();
    renderFileTree();
    requestAnimationFrame(() => {
      const tree = document.getElementById('file-tree');
      for (const span of tree.querySelectorAll('.folder-name')) {
        if (span.textContent === name) {
          startFolderRename(span, name, span.previousElementSibling);
          break;
        }
      }
    });
  }

  let activeFolderPicker = null;

  function showFolderPicker(anchorEl, route) {
    if (activeFolderPicker) { activeFolderPicker.remove(); activeFolderPicker = null; }

    const picker = document.createElement('div');
    picker.className = 'folder-picker';
    activeFolderPicker = picker;

    const hdr = document.createElement('div');
    hdr.className = 'folder-picker-header';
    hdr.textContent = 'Move to folder';
    picker.appendChild(hdr);

    getAllFolderNames().forEach(f => {
      const item = document.createElement('div');
      item.className = 'folder-picker-item' + (route.folder === f ? ' current' : '');
      item.innerHTML = `<span>${escapeHtml(getFolderIcon(f))}</span><span>${escapeHtml(f)}</span>`;
      if (route.folder !== f) {
        item.addEventListener('click', () => {
          picker.remove(); activeFolderPicker = null;
          moveRouteToFolder(route, f);
        });
      }
      picker.appendChild(item);
    });

    const div = document.createElement('div');
    div.className = 'folder-picker-divider';
    picker.appendChild(div);

    const newItem = document.createElement('div');
    newItem.className = 'folder-picker-item folder-picker-new';
    newItem.innerHTML = '<span>+</span><span>New folder…</span>';
    newItem.addEventListener('click', () => {
      picker.remove(); activeFolderPicker = null;
      const existing = getAllFolderNames();
      let name = 'New Folder';
      let i = 2;
      while (existing.includes(name)) name = `New Folder ${i++}`;
      customFolders.push(name);
      saveCustomFolders();
      moveRouteToFolder(route, name);
      requestAnimationFrame(() => {
        const tree = document.getElementById('file-tree');
        for (const span of tree.querySelectorAll('.folder-name')) {
          if (span.textContent === name) {
            startFolderRename(span, name, span.previousElementSibling);
            break;
          }
        }
      });
    });
    picker.appendChild(newItem);

    document.body.appendChild(picker);
    const rect = anchorEl.getBoundingClientRect();
    picker.style.left = Math.min(rect.left, window.innerWidth - 190) + 'px';
    const spaceBelow = window.innerHeight - rect.bottom;
    picker.style.top = spaceBelow >= picker.offsetHeight + 8
      ? (rect.bottom + 4) + 'px'
      : (rect.top - picker.offsetHeight - 4) + 'px';

    const close = e => {
      if (!picker.contains(e.target)) {
        picker.remove(); activeFolderPicker = null;
        document.removeEventListener('mousedown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  async function moveRouteToFolder(route, newFolder) {
    if (route.folder === newFolder) return;
    try {
      route.folder = newFolder;
      await Storage.saveRoute(route);
      backupNeeded = true;
      scheduleBackup();
      renderFileTree();
    } catch (err) {
      console.error('Move error:', err);
      alert('Could not move route: ' + err.message);
    }
  }

  // ── Inline delete confirmation ────────────────────────────────────────────────

  let _confirmingBtn   = null;
  let _confirmTimer    = null;
  let _confirmResetFn  = null;

  document.addEventListener('click', e => {
    if (_confirmingBtn && !_confirmingBtn.contains(e.target)) _confirmResetFn?.();
  });

  function armDeleteBtn(btn, onConfirm) {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if (_confirmingBtn === btn) {
        _confirmResetFn();
        onConfirm();
        return;
      }
      _confirmResetFn?.();
      _confirmingBtn = btn;
      btn.classList.add('is-confirming');
      btn.innerHTML = '<span class="confirm-label">Delete?</span>';
      function reset() {
        if (_confirmingBtn !== btn) return;
        clearTimeout(_confirmTimer);
        _confirmingBtn  = null;
        _confirmTimer   = null;
        _confirmResetFn = null;
        btn.classList.remove('is-confirming');
        btn.innerHTML = SVG_TRASH;
      }
      _confirmResetFn = reset;
      _confirmTimer   = setTimeout(reset, 3000);
    });
  }

  const SVG_PENCIL      = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>`;
  const SVG_TRASH       = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>`;
  const SVG_SAVE        = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`;
  const SVG_MOVE_FOLDER = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><polyline points="9 14 12 17 15 14"/></svg>`;

  function buildRouteItem(route, ctx = {}) {
    const li = document.createElement('li');
    li.className = 'route-item' + (route.id === activeRouteId ? ' active' : '');
    if (bulkExportMode && bulkExportSelection.has(String(route.id))) li.className += ' bulk-selected';
    li.dataset.id = route.id;
    const icon   = route.activity ? getActivityEmoji(route.activity) : getFolderIcon(route.folder);
    const actTip = route.activity
      ? `${getActivityName(route.activity)} · click to change`
      : 'Click to set activity';
    li.innerHTML = `
      <span class="route-icon route-icon-btn" title="${escapeHtml(actTip)}">${icon}</span>
      <span class="route-item-content">
        <span class="route-name">${escapeHtml(route.name)}</span>
        <div class="route-tags">
          ${(route.tags || []).slice(0, 3).map(t => `<span class="route-tag">${escapeHtml(t)}</span>`).join('')}
        </div>
      </span>`;

    if (bulkExportMode) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'route-select-cb';
      cb.checked = bulkExportSelection.has(String(route.id));
      cb.addEventListener('click', e => e.stopPropagation());
      cb.addEventListener('change', () => toggleBulkExportSelection(route.id, li, cb));
      li.insertBefore(cb, li.firstChild);
    }

    const actions = document.createElement('div');
    actions.className = 'route-actions';

    if (!bulkExportMode && ctx.setId) {
      // Inside a set: the only action is taking the route out of that set (the route itself stays in the library)
      const rmBtn = document.createElement('button');
      rmBtn.className = 'route-action-btn btn-route-unset';
      rmBtn.title = 'Remove from this set';
      rmBtn.setAttribute('aria-label', 'Remove from this set');
      rmBtn.innerHTML = SVG_X;
      rmBtn.addEventListener('click', e => { e.stopPropagation(); removeRouteFromSet(ctx.setId, route.uid); });
      actions.appendChild(rmBtn);
    } else if (!bulkExportMode) {
      // Yellow save button — uploaded routes only
      if (route.source === 'upload') {
        const saveBtn = document.createElement('button');
        saveBtn.className = 'route-action-btn btn-route-save';
        saveBtn.title = 'Save to My Library';
        saveBtn.innerHTML = SVG_SAVE;
        saveBtn.addEventListener('click', e => { e.stopPropagation(); saveUploadToLibrary(route); });
        actions.appendChild(saveBtn);
      }

      // Blue move-to-folder button — saved routes only
      if (route.source === 'saved') {
        const moveBtn = document.createElement('button');
        moveBtn.className = 'route-action-btn btn-route-move';
        moveBtn.title = 'Move to folder';
        moveBtn.innerHTML = SVG_MOVE_FOLDER;
        moveBtn.addEventListener('click', e => { e.stopPropagation(); showFolderPicker(moveBtn, route); });
        actions.appendChild(moveBtn);
      }

      // Red delete button — saved library routes; uploaded routes use their own remove
      if (route.source === 'saved') {
        const trashBtn = document.createElement('button');
        trashBtn.className = 'route-action-btn btn-route-remove';
        trashBtn.title = 'Remove from library';
        trashBtn.innerHTML = SVG_TRASH;
        armDeleteBtn(trashBtn, () => deleteFromLibrary(route.id));
        actions.appendChild(trashBtn);
      } else if (route.source === 'upload') {
        const trashBtn = document.createElement('button');
        trashBtn.className = 'route-action-btn btn-route-remove';
        trashBtn.title = 'Remove upload';
        trashBtn.innerHTML = SVG_TRASH;
        armDeleteBtn(trashBtn, () => removeUpload(route.id));
        actions.appendChild(trashBtn);
      }
    }

    li.querySelector('.route-icon').addEventListener('click', e => {
      e.stopPropagation();
      if (bulkExportMode) {
        toggleBulkExportSelection(route.id, li);
      } else {
        showActivityPicker(e.currentTarget, route);
      }
    });

    li.appendChild(actions);
    li.addEventListener('click', () => {
      if (bulkExportMode) {
        toggleBulkExportSelection(route.id, li);
      } else {
        loadRoute(route, li);
      }
    });
    return li;
  }

  // Converts a country flag emoji (e.g. 🇫🇷) to its 2-letter ISO code ("FR"), or null
  function flagToCountryCode(str) {
    const pts = [...str].map(c => c.codePointAt(0));
    const BASE = 0x1F1E6; // Regional Indicator Symbol Letter A
    if (pts.length !== 2 || pts.some(p => p < BASE || p > BASE + 25)) return null;
    return pts.map(p => String.fromCharCode(p - BASE + 65)).join('');
  }

  // ── Numeric range search (distance, elevation gain, gradient, duration, speed) ─
  // Tokens: >20km  <50km  >20km<50km  >1200m  >3%<6%  <1h  <30min  >10km/h
  // Longest unit strings must precede their prefixes so the regex picks the right one,
  // and a unit can't be followed by more letters (so "<30min" isn't read as "<30m" + "in").
  const NUMERIC_FILTER_RE = /([<>])\s*(\d+(?:\.\d+)?)\s*(km\/h|kmh|mph|km|mins|min|mi|ft|hrs|hr|h|m|%)(?![a-z])/g;

  const NUMERIC_FILTER_METRIC = {
    km: 'distance', mi: 'distance',
    m: 'elevation', ft: 'elevation',
    '%': 'gradient',
    h: 'duration', hr: 'duration', hrs: 'duration', min: 'duration', mins: 'duration',
    'km/h': 'speed', kmh: 'speed', mph: 'speed',
  };

  // Converts a typed value+unit into the metric's internal base unit
  // (distance→km, elevation→m, gradient→%, duration→seconds, speed→km/h)
  function convertNumericFilterValue(unit, value) {
    switch (unit) {
      case 'mi':  return value * MI_TO_KM;
      case 'ft':  return value * FT_TO_M;
      case 'mph': return value * MI_TO_KM;
      case 'h': case 'hr': case 'hrs': return value * 3600;
      case 'min': case 'mins': return value * 60;
      default: return value; // km, m, %, km/h, kmh
    }
  }

  // Extracts numeric range filters from the search query and returns the
  // leftover text (for the existing name/tag/location/keyword matching).
  // Each filter also carries the raw matched substrings ("tokens") that
  // produced it, so a filter chip can strip exactly those out of the query.
  function parseNumericFilters(query) {
    const filters = {};
    for (const match of query.matchAll(NUMERIC_FILTER_RE)) {
      const [raw, dir, numStr, unit] = match;
      const metric = NUMERIC_FILTER_METRIC[unit];
      if (!metric) continue;
      const value = convertNumericFilterValue(unit, parseFloat(numStr));
      const f = filters[metric] || (filters[metric] = { tokens: [] });
      f.tokens.push(raw);
      if (dir === '>') f.min = f.min !== undefined ? Math.max(f.min, value) : value;
      else              f.max = f.max !== undefined ? Math.min(f.max, value) : value;
    }
    const remainder = query.replace(NUMERIC_FILTER_RE, ' ').replace(/\s+/g, ' ').trim();
    return { filters, remainder };
  }

  // Removes this filter's own tokens from the current search query and re-renders.
  function removeNumericFilter(metric) {
    const { filters } = parseNumericFilters(searchQuery);
    const tokens = filters[metric]?.tokens || [];
    tokens.forEach(tok => { searchQuery = searchQuery.replace(tok, ' '); });
    searchQuery = searchQuery.replace(/\s+/g, ' ').trim();
    document.getElementById('search-input').value = searchQuery;
    renderFileTree();
  }

  function rangeLabel(f, factor, unit, decimals) {
    const fmt = v => (v * factor).toFixed(decimals);
    if (f.min !== undefined && f.max !== undefined) return `${fmt(f.min)}–${fmt(f.max)} ${unit}`;
    if (f.min !== undefined) return `> ${fmt(f.min)} ${unit}`;
    return `< ${fmt(f.max)} ${unit}`;
  }

  const NUMERIC_FILTER_LABEL = {
    distance:  (f, isImperial) => rangeLabel(f, isImperial ? KM_TO_MI : 1, isImperial ? 'mi' : 'km', isImperial ? 2 : 1),
    elevation: (f, isImperial) => rangeLabel(f, isImperial ? M_TO_FT  : 1, isImperial ? 'ft' : 'm', 0),
    gradient:  f => rangeLabel(f, 1, '%', 1),
    duration:  f => rangeLabel(f, 1 / 3600, 'h', 1),
    speed:     (f, isImperial) => rangeLabel(f, isImperial ? KM_TO_MI : 1, isImperial ? 'mph' : 'km/h', 1),
  };

  const NUMERIC_FILTER_CHIP_NAME = {
    distance: 'Distance', elevation: 'Elevation gain', gradient: 'Gradient',
    duration: 'Duration', speed: 'Speed',
  };

  // Renders removable chips for any active numeric range filters, below the search box.
  function renderSearchFilterChips(filters) {
    const container = document.getElementById('search-filter-chips');
    if (!container) return;
    container.textContent = '';
    const isImperial = units === 'imperial';
    Object.entries(filters).forEach(([metric, f]) => {
      const chip = document.createElement('span');
      chip.className = 'search-filter-chip';
      chip.appendChild(document.createTextNode(
        `${NUMERIC_FILTER_CHIP_NAME[metric]}: ${NUMERIC_FILTER_LABEL[metric](f, isImperial)}`
      ));
      const removeBtn = document.createElement('span');
      removeBtn.className = 'search-filter-chip-remove';
      removeBtn.title = 'Remove filter';
      removeBtn.textContent = '✕';
      removeBtn.addEventListener('click', () => removeNumericFilter(metric));
      chip.appendChild(removeBtn);
      container.appendChild(chip);
    });

    // Sets whose name matches the typed text: show which ones are contributing routes.
    const q = normalizeSearchText(parseNumericFilters(searchQuery).remainder).trim();
    if (q) {
      getCollections().filter(c => setMatchesQuery(c, q)).forEach(c => {
        const chip = document.createElement('span');
        chip.className = 'search-filter-chip search-set-chip';
        chip.title = 'Routes in this set are included in the results';
        chip.textContent = `⭐ ${c.name} · ${c.uids.length}`;
        container.appendChild(chip);
      });
    }
  }

  const NUMERIC_FILTER_FIELD = {
    distance: 'distance', elevation: 'elevationGain', gradient: 'gradient',
    duration: 'durationSec', speed: 'speed',
  };

  // Derives the searchable metrics for a route from its parsed GPX stats,
  // honouring a saved duration override the same way the stats panel does.
  // Duration/speed are only reported when backed by real data (GPX timestamps
  // or a user-set override) — routes with neither report null for both rather
  // than silently matching against a guessed per-activity pace, since a typed
  // <1h or >10km/h filter implies the user trusts the number to be real.
  function getRouteSearchStats(route) {
    if (!route._parsed) {
      if (!route.gpxText) return null;
      try { route._parsed = GPXParser.parse(route.gpxText); } catch (_) { return null; }
    }
    const stats = route._parsed.stats;
    const hasRealTime = stats.totalTime != null || route.overrideDuration != null;
    const secs  = hasRealTime ? (route.overrideDuration != null ? route.overrideDuration : stats.totalTime) : null;
    const speed = hasRealTime && secs > 0 ? (stats.totalDistance / secs) * 3600 : null;

    return {
      distance:      stats.totalDistance,
      elevationGain: stats.elevationGain,
      gradient:      stats.avgUphillGradient,
      durationSec:   secs,
      speed,
    };
  }

  // Manual (trackless) entries carry their own numbers; route-backed entries
  // derive them from the GPX track via getRouteSearchStats. This is the single
  // fork point so aggregation code doesn't need to know which kind it's looking at.
  function getEntryContribution(entry, route) {
    if (entry.distanceKm != null || entry.elevationM != null) {
      const distance = entry.distanceKm || 0;
      const durationSec = entry.durationSec ?? null;
      const speed = durationSec && distance ? (distance / durationSec) * 3600 : null;
      return { distance, elevationGain: entry.elevationM || 0, durationSec, speed };
    }
    return getRouteSearchStats(route);
  }

  function matchesNumericFilters(route, filters) {
    const metrics = Object.keys(filters);
    if (!metrics.length) return true;
    const m = getRouteSearchStats(route);
    if (!m) return false; // filter active but route has no data to check against
    return metrics.every(metric => {
      const val = m[NUMERIC_FILTER_FIELD[metric]];
      if (val === null || val === undefined || isNaN(val)) return false;
      const { min, max } = filters[metric];
      if (min !== undefined && val <= min) return false;
      if (max !== undefined && val >= max) return false;
      return true;
    });
  }

  // Strips accents/diacritics so "alas" matches "Alàs" and "pedreries" matches
  // "Pedreríess" — lets users search without typing Spanish/Catalan tildes etc.
  function normalizeSearchText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  // Maps a typed keyword to a logbook status key, so "done"/"planned"/"want to do"
  // in the search bar filters routes that have a matching logbook entry.
  const LOGBOOK_STATUS_KEYWORDS = { done: 'done', planned: 'planned', want: 'want', 'want to do': 'want' };

  // A set matches when every word of the query appears in its name, in any order
  // ("andorra trip" finds "Trip to Andorra").
  function setMatchesQuery(set, query) {
    const words = query.split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    const name = normalizeSearchText(set.name);
    return words.every(w => name.includes(w));
  }

  // uids of every route belonging to a saved set that matches the query
  function uidsOfSetsMatching(query) {
    const uids = new Set();
    getCollections().forEach(c => { if (setMatchesQuery(c, query)) c.uids.forEach(u => uids.add(u)); });
    return uids;
  }

  function filterRoutes(routes) {
    const { filters: numFilters, remainder } = parseNumericFilters(searchQuery);
    const query = normalizeSearchText(remainder);
    // Expand the query to categories via semantic keywords (e.g. "winter" → snow)
    const kwCats    = getKeywordCategories(remainder);
    const flagCC    = flagToCountryCode(remainder); // e.g. "FR" if query is 🇫🇷
    const statusKw  = LOGBOOK_STATUS_KEYWORDS[query];
    const setUids   = uidsOfSetsMatching(query);

    return routes.filter(r => {
      const activityName = normalizeSearchText(getActivityName(r.activity));
      const catName      = normalizeSearchText(getCategoryName(getActivityCategory(r.activity)));

      // Keyword match: query maps to one or more categories that include this route's activity
      const matchKeyword = kwCats.length > 0
        && r.activity
        && kwCats.includes(getActivityCategory(r.activity));

      const diffKw = ['easy', 'moderate', 'hard', 'expert'].find(d => d === remainder);

      const matchSearch = !query
        || normalizeSearchText(r.name).includes(query)
        || normalizeSearchText(r.description).includes(query)
        || (r.tags || []).some(t => normalizeSearchText(t).includes(query))
        || activityName.includes(query)
        || catName.includes(query)
        || matchKeyword
        || (r.uid && setUids.has(r.uid))
        || normalizeSearchText(locationCache[r.id]).includes(query)
        || (diffKw !== undefined && difficultyCache[r.id] === diffKw)
        || (statusKw !== undefined && routeHasLogbookStatus(r, statusKw))
        || (flagCC !== null && (locationCache[r.id] || '').includes(flagCC.toLowerCase()));

      const matchCategory   = !activeCategory   || getActivityCategory(r.activity) === activeCategory;
      const matchDifficulty = !activeDifficulty || difficultyCache[r.id] === activeDifficulty;
      const matchStatus     = !activeLogbookStatus || routeHasLogbookStatus(r, activeLogbookStatus);
      const matchNumeric    = matchesNumericFilters(r, numFilters);

      return matchSearch && matchCategory && matchDifficulty && matchStatus && matchNumeric;
    });
  }

  // Filter for uploads: text search + difficulty + same keyword expansion as library routes
  function filterBySearch(routes) {
    const { filters: numFilters, remainder } = parseNumericFilters(searchQuery);
    const query = normalizeSearchText(remainder);
    const kwCats = getKeywordCategories(remainder);
    const flagCC = flagToCountryCode(remainder);
    const statusKw = LOGBOOK_STATUS_KEYWORDS[query];
    return routes.filter(r => {
      if (activeDifficulty && difficultyCache[r.id] !== activeDifficulty) return false;
      if (activeLogbookStatus && !routeHasLogbookStatus(r, activeLogbookStatus)) return false;
      if (!matchesNumericFilters(r, numFilters)) return false;
      if (!query) return true;
      const diffKw       = ['easy', 'moderate', 'hard', 'expert'].find(d => d === remainder);
      const matchKeyword = kwCats.length > 0 && r.activity && kwCats.includes(getActivityCategory(r.activity));
      return normalizeSearchText(r.name).includes(query)
        || normalizeSearchText(r.description).includes(query)
        || normalizeSearchText(getActivityName(r.activity)).includes(query)
        || matchKeyword
        || normalizeSearchText(locationCache[r.id]).includes(query)
        || (diffKw !== undefined && difficultyCache[r.id] === diffKw)
        || (statusKw !== undefined && routeHasLogbookStatus(r, statusKw))
        || (flagCC !== null && (locationCache[r.id] || '').includes(flagCC.toLowerCase()));
    });
  }

  function getFolderIcon(folder) {
    const f = (folder || '').toLowerCase();
    if (f.includes('upload'))                              return '📤';
    if (f.includes('hik') || f.includes('trail') || f.includes('walk')) return '🥾';
    if (f.includes('cycl') || f.includes('bike'))         return '🚴';
    if (f.includes('run'))                                 return '🏃';
    if (f.includes('ski'))                                 return '⛷️';
    return '📁';
  }

  // ── Overview mode (show all filtered routes on map) ──────────────────────────

  const DIFFICULTY_COLORS = {
    easy:     '#22c55e',
    moderate: '#eab308',
    hard:     '#ef4444',
    expert:   '#64748b',
  };

  let skiOverlayActive = false;

  async function enterOverview() {
    const filteredSaved   = sortRoutes(filterRoutes(getBrowsableSavedRoutes()));
    const filteredUploads = sortRoutes(filterBySearch(uploadedRoutes));
    const allFiltered     = [...filteredSaved, ...filteredUploads];

    if (!allFiltered.length) {
      showShareToast('No routes to display.');
      overviewMode = false;
      const btn = document.getElementById('btn-overview');
      if (btn) { btn.classList.remove('is-active'); btn.title = 'Show all routes on map'; }
      return;
    }

    showRouteView();
    document.getElementById('route-view').classList.add('overview-active');
    document.getElementById('details-panel').classList.remove('mobile-expanded');
    MapManager.invalidateMapSize();

    const routeById = {};
    const items     = [];

    let difficultyCacheDirty = false;
    for (const route of allFiltered) {
      try {
        let xmlText = route.gpxText;
        if (!xmlText && route.file) {
          const resp = await fetch(route.file);
          if (resp.ok) xmlText = await resp.text();
        }
        if (!xmlText) continue;
        const parsed   = route._parsed || (route._parsed = GPXParser.parse(xmlText));
        if (!parsed.points || parsed.points.length < 2) continue;
        const activity = route.activity || parsed.metadata?.activity || null;
        const diff     = calcDifficulty(parsed.stats, activity);
        if (difficultyCache[route.id] !== diff) { difficultyCache[route.id] = diff; difficultyCacheDirty = true; }
        items.push({
          id:      route.id,
          name:    route.name,
          latlngs: parsed.points.map(p => [p.lat, p.lon]),
          stats:   parsed.stats,
          color:   DIFFICULTY_COLORS[diff] || '#64748b',
        });
        routeById[route.id] = route;
      } catch (e) {
        console.warn('Overview: skipping', route.name, e);
      }
    }
    if (difficultyCacheDirty) saveDifficultyCache();

    // Geocode all items for location search (skips already-cached ones)
    items.forEach(item => {
      const ll = item.latlngs;
      if (!ll.length) return;
      const cLat = ll.reduce((s, p) => s + p[0], 0) / ll.length;
      const cLon = ll.reduce((s, p) => s + p[1], 0) / ll.length;
      enqueueGeocode(item.id, cLat, cLon);
    });

    if (!items.length) {
      showShareToast('No routes with valid track data.');
      overviewMode = false;
      const btn = document.getElementById('btn-overview');
      if (btn) { btn.classList.remove('is-active'); btn.title = 'Show all routes on map'; }
      return;
    }

    MapManager.showOverview(items, {
      onHover: item => showOverviewTooltip(item),
      onMove:  e    => positionOverviewTooltip(e),
      onLeave: ()   => hideOverviewTooltip(),
      onClick: id   => {
        const route = routeById[id];
        if (!route) return;
        const li = document.querySelector(`.route-item[data-id="${route.id}"]`);
        if (li) loadRoute(route, li);
      },
    });
  }

  function exitOverview() {
    overviewMode = false;
    MapManager.clearOverview();
    document.getElementById('route-view').classList.remove('overview-active');
    hideOverviewTooltip();

    if (currentPoints.length >= 2) {
      MapManager.showRoute(currentPoints, currentStats, currentWaypoints);
    } else if (!activeRouteId) {
      document.getElementById('route-view').classList.add('no-route-active');
      MapManager.invalidateMapSize();
    }

    MapManager.invalidateMapSize();
    const btn = document.getElementById('btn-overview');
    if (btn) { btn.classList.remove('is-active'); btn.title = 'Show all routes on map'; }
  }

  async function toggleOverview() {
    overviewMode = !overviewMode;
    const btn = document.getElementById('btn-overview');
    if (overviewMode) {
      if (btn) { btn.classList.add('is-active'); btn.title = 'Exit map overview'; }
      await enterOverview();
    } else {
      exitOverview();
    }
  }

  function showOverviewTooltip(item) {
    const tooltip = document.getElementById('overview-tooltip');
    if (!tooltip) return;
    const s    = item.stats || {};
    const dist = s.totalDistance      ? fmtDist(s.totalDistance)                  : null;
    const gain = s.elevationGain      ? `+${fmtElev(s.elevationGain)}`            : null;
    const grad = s.avgUphillGradient != null ? `${s.avgUphillGradient.toFixed(1)}%` : null;
    const statsLine = [dist, gain, grad].filter(Boolean).join(' · ');
    tooltip.innerHTML =
      `<div class="ovt-name">${escapeHtml(item.name)}</div>` +
      (statsLine ? `<div class="ovt-stats">${statsLine}</div>` : '');
    tooltip.style.display = 'block';
  }

  function positionOverviewTooltip(domEvent) {
    const tooltip = document.getElementById('overview-tooltip');
    if (!tooltip || tooltip.style.display === 'none') return;
    const cont = document.getElementById('map-container');
    const rect = cont.getBoundingClientRect();
    let x = domEvent.clientX - rect.left + 14;
    let y = domEvent.clientY - rect.top  - 12;
    const tw = tooltip.offsetWidth  || 200;
    const th = tooltip.offsetHeight || 50;
    if (x + tw > rect.width  - 8) x = domEvent.clientX - rect.left - tw - 14;
    if (y + th > rect.height - 8) y = domEvent.clientY - rect.top  - th - 14;
    if (x < 4) x = 4;
    if (y < 4) y = 4;
    tooltip.style.left = x + 'px';
    tooltip.style.top  = y + 'px';
  }

  function hideOverviewTooltip() {
    const el = document.getElementById('overview-tooltip');
    if (el) el.style.display = 'none';
  }

  // ── Track simplification ─────────────────────────────────────────────────────








  // ── Shared mini-map basemap (privacy picker / share-trim picker) ───────────────

  // Adds the Esri Light Gray Canvas base + label-reference tiles to a standalone
  // Leaflet map (used by the privacy zone picker and the share/trim picker,
  // which each run their own isolated L.map instance outside MapManager).
  function addLightGrayBasemap(targetMap) {
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 16,
      attribution: 'Tiles &copy; Esri — Esri, HERE, Garmin, FAO, NOAA, USGS, &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS User Community',
    }).addTo(targetMap);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 16,
    }).addTo(targetMap);
  }

  // ── Privacy Zones ─────────────────────────────────────────────────────────────

  const ZONES_KEY = 'gpxlib-privacy-zones';
  let privacyPending = null; // { lat, lon, name } | null — zone being composed, not yet added
  let pickerMap      = null;
  let pickerMarker   = null;
  let pickerCircle   = null;
  let pickerSelected = null; // { lat, lon } | null
let editingZoneId  = null; // zone id being edited, or null for add mode

  function getPrivacyZones() {
    try { return JSON.parse(localStorage.getItem(ZONES_KEY)) || []; } catch { return []; }
  }

  function savePrivacyZones(zones) {
    localStorage.setItem(ZONES_KEY, JSON.stringify(zones));
  }

  function addPrivacyZone(zone) {
    const zones = getPrivacyZones();
    zones.push({ ...zone, id: Date.now() });
    savePrivacyZones(zones);
    return zones;
  }

  function removePrivacyZone(id) {
    const zones = getPrivacyZones().filter(z => z.id !== id);
    savePrivacyZones(zones);
    return zones;
  }

  function updatePrivacyZone(id, updates) {
    const zones = getPrivacyZones().map(z => z.id === id ? { ...z, ...updates } : z);
    savePrivacyZones(zones);
    return zones;
  }

  function privacyHaversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2
            + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  const PRIVACY_RADIUS_DEFAULT = 2.0; // km

  function _formatRadius(km) {
    return km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km';
  }

  function _initRadiusEditor(sliderId, spanId, inputId) {
    const slider = document.getElementById(sliderId);
    const span   = document.getElementById(spanId);
    const input  = document.getElementById(inputId);

    span.addEventListener('click', () => {
      input.value = Math.round(parseFloat(slider.value) * 1000);
      span.style.display = 'none';
      input.style.display = 'inline-block';
      input.focus();
      input.select();
    });

    function commit() {
      let m = parseFloat(input.value);
      if (isNaN(m) || m < 10)  m = 10;
      if (m > 5000) m = 5000;
      m = Math.round(m / 10) * 10;
      const km = m / 1000;
      slider.value = km;
      span.textContent = _formatRadius(km);
      span.style.display = '';
      input.style.display = 'none';
      slider.dispatchEvent(new Event('input'));
    }

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter')  { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { span.style.display = ''; input.style.display = 'none'; }
    });
  }

  // ── Privacy modal ──

  function openPrivacyModal() {
    privacyPending = null;
    document.getElementById('privacy-error').textContent = '';
    document.getElementById('privacy-address-input').value = '';
    _hidePendingZone();
    renderPrivacyZonesList();
    document.getElementById('privacy-modal').style.display = 'flex';
    setTimeout(() => document.getElementById('privacy-address-input').focus(), 50);
  }

  function closePrivacyModal() {
    document.getElementById('privacy-modal').style.display = 'none';
    privacyPending = null;
  }

  function renderPrivacyZonesList() {
    const zones = getPrivacyZones();
    const list  = document.getElementById('privacy-zones-list');
    if (!zones.length) {
      list.innerHTML = '<p class="privacy-zones-empty">No zones added yet.</p>';
      return;
    }
    list.innerHTML = zones.map(z => {
      const addrLabel  = z.name ? z.name.split(',')[0] : `${z.lat.toFixed(4)}, ${z.lon.toFixed(4)}`;
      const label      = z.alias || addrLabel;
      const titleAttr  = z.alias ? z.name || '' : 'Click to add a label';
      const radius     = _formatRadius(z.radius || PRIVACY_RADIUS_DEFAULT);
      return `<div class="privacy-zone-item">
        <span class="privacy-zone-icon">📍</span>
        <span class="privacy-zone-name privacy-zone-name-editable" data-id="${escapeHtml(z.id)}" title="${escapeHtml(titleAttr)}">${escapeHtml(label)}</span>
        <span class="privacy-zone-radius">${radius}</span>
        <button class="privacy-zone-edit" data-id="${escapeHtml(z.id)}" title="Edit location/radius">✎</button>
        <button class="privacy-zone-remove" data-id="${escapeHtml(z.id)}" title="Remove zone">✕</button>
      </div>`;
    }).join('');
    list.querySelectorAll('.privacy-zone-remove').forEach(btn => {
      btn.addEventListener('click', e => {
        const updated = removePrivacyZone(Number(e.currentTarget.dataset.id));
        renderPrivacyZonesList();
        MapManager.updatePrivacyZones(updated);
      });
    });
    list.querySelectorAll('.privacy-zone-edit').forEach(btn => {
      btn.addEventListener('click', e => {
        const zone = getPrivacyZones().find(z => z.id === Number(e.currentTarget.dataset.id));
        if (zone) openMapPickerForEdit(zone);
      });
    });
    list.querySelectorAll('.privacy-zone-name-editable').forEach(span => {
      span.addEventListener('click', () => {
        const id   = Number(span.dataset.id);
        const zone = getPrivacyZones().find(z => z.id === id);
        if (!zone) return;
        const input = document.createElement('input');
        input.type  = 'text';
        input.value = zone.alias || '';
        input.placeholder = zone.name ? zone.name.split(',')[0] : 'Add a label…';
        input.className   = 'privacy-alias-edit-input';
        span.replaceWith(input);
        input.focus();
        input.select();
        const commit = () => {
          const alias   = input.value.trim() || null;
          const updated = updatePrivacyZone(id, { alias });
          MapManager.updatePrivacyZones(updated);
          renderPrivacyZonesList();
        };
        input.addEventListener('blur', commit);
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter')  { e.preventDefault(); commit(); }
          if (e.key === 'Escape') { renderPrivacyZonesList(); }
        });
      });
    });
  }

  function _showPendingZone() {
    const nameEl  = document.getElementById('privacy-pending-name');
    const slider  = document.getElementById('privacy-radius-slider');
    const valEl   = document.getElementById('privacy-radius-value');
    const aliasEl = document.getElementById('privacy-alias-input');
    const label   = privacyPending.name
      || `${privacyPending.lat.toFixed(5)}, ${privacyPending.lon.toFixed(5)}`;
    nameEl.textContent = label;
    slider.value = privacyPending.radius || PRIVACY_RADIUS_DEFAULT;
    valEl.textContent = _formatRadius(parseFloat(slider.value));
    if (aliasEl) aliasEl.value = privacyPending.alias || '';
    document.getElementById('privacy-pending').style.display = 'flex';
  }

  function _hidePendingZone() {
    document.getElementById('privacy-pending').style.display = 'none';
    const aliasEl = document.getElementById('privacy-alias-input');
    if (aliasEl) aliasEl.value = '';
    privacyPending = null;
  }

  function handlePrivacyAddZone() {
    if (!privacyPending) return;
    privacyPending.radius = parseFloat(document.getElementById('privacy-radius-slider').value);
    const aliasEl = document.getElementById('privacy-alias-input');
    privacyPending.alias = aliasEl ? (aliasEl.value.trim() || null) : null;
    const updated = addPrivacyZone(privacyPending);
    MapManager.updatePrivacyZones(updated);
    renderPrivacyZonesList();
    _hidePendingZone();
    document.getElementById('privacy-address-input').value = '';
    document.getElementById('privacy-error').textContent = '';
  }

  async function handlePrivacySearch() {
    const query = document.getElementById('privacy-address-input').value.trim();
    const errEl = document.getElementById('privacy-error');
    const btn   = document.getElementById('privacy-search-btn');
    if (!query) return;
    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = '…';
    try {
      const resp = await fetch(
        'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(query)
        + '&format=json&limit=1',
        { headers: { 'Accept-Language': navigator.language || 'en' } }
      );
      if (!resp.ok) throw new Error('Geocoding service unavailable.');
      const data = await resp.json();
      if (!data.length) throw new Error('Address not found. Try a more specific search.');
      privacyPending = { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon), name: data[0].display_name, radius: PRIVACY_RADIUS_DEFAULT };
      _showPendingZone();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Search';
    }
  }

  function handlePrivacyDetect() {
    const errEl = document.getElementById('privacy-error');
    if (!navigator.geolocation) { errEl.textContent = 'Geolocation not supported by your browser.'; return; }
    const btn = document.getElementById('privacy-detect-btn');
    btn.disabled = true;
    btn.textContent = 'Detecting…';
    errEl.textContent = '';
    navigator.geolocation.getCurrentPosition(
      async pos => {
        const { latitude: lat, longitude: lon } = pos.coords;
        let name = null;
        try {
          const r = await fetch(
            `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`,
            { headers: { 'Accept-Language': navigator.language || 'en' } }
          );
          if (r.ok) name = (await r.json()).display_name || null;
        } catch (_) {}
        privacyPending = { lat, lon, name: name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`, radius: PRIVACY_RADIUS_DEFAULT };
        _showPendingZone();
        btn.textContent = 'Use my location';
        btn.disabled = false;
      },
      () => {
        errEl.textContent = 'Could not detect location. Try searching or picking on the map.';
        btn.textContent = 'Use my location';
        btn.disabled = false;
      }
    );
  }

  // ── Map picker ──

  function openMapPicker() {
    editingZoneId = null;
    pickerSelected = null;
    document.getElementById('privacy-picker-coords').textContent = '';
    document.getElementById('privacy-picker-confirm').disabled = true;

    const initRadius = privacyPending?.radius || PRIVACY_RADIUS_DEFAULT;
    const pickerSlider = document.getElementById('privacy-picker-radius');
    const pickerValEl  = document.getElementById('privacy-picker-radius-value');
    pickerSlider.value = initRadius;
    pickerValEl.textContent = _formatRadius(initRadius);

    document.getElementById('privacy-picker-overlay').style.display = 'flex';

    const mapEl = document.getElementById('privacy-picker-map');
    pickerMap = L.map(mapEl, { zoomControl: true });
    addLightGrayBasemap(pickerMap);

    for (const z of getPrivacyZones()) {
      L.circle([z.lat, z.lon], {
        radius: (z.radius || PRIVACY_RADIUS_DEFAULT) * 1000,
        color: '#f59e0b', fillColor: '#f59e0b',
        fillOpacity: 0.12, weight: 2, dashArray: '6 4', interactive: false,
      }).addTo(pickerMap);
    }

    const initialZones = getPrivacyZones();
    if (initialZones.length) {
      const last = initialZones[initialZones.length - 1];
      pickerMap.setView([last.lat, last.lon], 12);
    } else {
      pickerMap.setView([20, 0], 2);
    }

    pickerMap.on('click', e => {
      pickerSelected = { lat: e.latlng.lat, lon: e.latlng.lng };
      _addPickerMarker(pickerSelected.lat, pickerSelected.lon);
      document.getElementById('privacy-picker-confirm').disabled = false;
    });
  }

  function _addPickerMarker(lat, lon) {
    const km = parseFloat(document.getElementById('privacy-picker-radius').value);
    if (pickerMarker) pickerMap.removeLayer(pickerMarker);
    if (pickerCircle) pickerMap.removeLayer(pickerCircle);
    pickerMarker = L.marker([lat, lon], { draggable: true }).addTo(pickerMap);
    pickerCircle = L.circle([lat, lon], {
      radius: km * 1000, color: '#f59e0b', fillColor: '#f59e0b', fillOpacity: 0.22, weight: 2,
    }).addTo(pickerMap);
    pickerMarker.on('drag', e => {
      const { lat: mlat, lng: mlng } = e.latlng;
      pickerSelected = { lat: mlat, lon: mlng };
      pickerCircle.setLatLng([mlat, mlng]);
      document.getElementById('privacy-picker-coords').textContent = mlat.toFixed(5) + ', ' + mlng.toFixed(5);
    });
    document.getElementById('privacy-picker-coords').textContent = lat.toFixed(5) + ', ' + lon.toFixed(5);
  }

  function closeMapPicker() {
    editingZoneId = null;
    if (pickerMap) { pickerMap.remove(); pickerMap = null; pickerMarker = null; pickerCircle = null; }
    pickerSelected = null;
    document.getElementById('privacy-picker-overlay').style.display = 'none';
    document.getElementById('privacy-picker-confirm').disabled = true;
    document.getElementById('privacy-picker-confirm').textContent = 'Confirm';
    document.getElementById('privacy-picker-hint').textContent = 'Click anywhere on the map to place a zone';
    document.getElementById('privacy-picker-search-row').style.display = 'none';
    document.getElementById('privacy-picker-address').value = '';
  }

  function openMapPickerForEdit(zone) {
    editingZoneId  = zone.id;
    pickerSelected = { lat: zone.lat, lon: zone.lon };

    const initRadius  = zone.radius || PRIVACY_RADIUS_DEFAULT;
    const pickerSlider = document.getElementById('privacy-picker-radius');
    const pickerValEl  = document.getElementById('privacy-picker-radius-value');
    pickerSlider.value = initRadius;
    pickerValEl.textContent = _formatRadius(initRadius);

    document.getElementById('privacy-picker-coords').textContent = zone.lat.toFixed(5) + ', ' + zone.lon.toFixed(5);
    document.getElementById('privacy-picker-confirm').disabled = false;
    document.getElementById('privacy-picker-confirm').textContent = 'Save changes';
    document.getElementById('privacy-picker-hint').textContent = 'Drag the marker or click to relocate. Adjust the radius below.';
    document.getElementById('privacy-picker-search-row').style.display = 'flex';

    document.getElementById('privacy-picker-overlay').style.display = 'flex';

    const mapEl = document.getElementById('privacy-picker-map');
    pickerMap = L.map(mapEl, { zoomControl: true });
    addLightGrayBasemap(pickerMap);

    for (const z of getPrivacyZones().filter(z => z.id !== zone.id)) {
      L.circle([z.lat, z.lon], {
        radius: (z.radius || PRIVACY_RADIUS_DEFAULT) * 1000,
        color: '#f59e0b', fillColor: '#f59e0b',
        fillOpacity: 0.12, weight: 2, dashArray: '6 4', interactive: false,
      }).addTo(pickerMap);
    }

    pickerCircle = L.circle([zone.lat, zone.lon], {
      radius: initRadius * 1000, color: '#f59e0b', fillColor: '#f59e0b', fillOpacity: 0.22, weight: 2,
    }).addTo(pickerMap);
    pickerMarker = L.marker([zone.lat, zone.lon], { draggable: true }).addTo(pickerMap);
    pickerMarker.on('drag', e => {
      const { lat, lng } = e.latlng;
      pickerSelected = { lat, lon: lng };
      pickerCircle.setLatLng([lat, lng]);
      document.getElementById('privacy-picker-coords').textContent = lat.toFixed(5) + ', ' + lng.toFixed(5);
    });

    pickerMap.setView([zone.lat, zone.lon], 14);
    pickerMap.on('click', e => {
      pickerSelected = { lat: e.latlng.lat, lon: e.latlng.lng };
      _addPickerMarker(pickerSelected.lat, pickerSelected.lon);
      document.getElementById('privacy-picker-confirm').disabled = false;
    });
  }

  async function handlePickerSearch() {
    const query = document.getElementById('privacy-picker-address').value.trim();
    const btn   = document.getElementById('privacy-picker-search-btn');
    const coord = document.getElementById('privacy-picker-coords');
    if (!query || !pickerMap) return;
    btn.disabled = true;
    btn.textContent = '…';
    try {
      const resp = await fetch(
        'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(query)
        + '&format=json&limit=1',
        { headers: { 'Accept-Language': navigator.language || 'en' } }
      );
      if (!resp.ok) throw new Error('Geocoding service unavailable.');
      const data = await resp.json();
      if (!data.length) throw new Error('Address not found.');
      const lat = parseFloat(data[0].lat);
      const lon = parseFloat(data[0].lon);
      pickerSelected = { lat, lon };
      _addPickerMarker(lat, lon);
      pickerMap.setView([lat, lon], 14);
      document.getElementById('privacy-picker-confirm').disabled = false;
    } catch (err) {
      coord.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Go';
    }
  }

  async function confirmMapPicker() {
    if (!pickerSelected) return;
    const btn = document.getElementById('privacy-picker-confirm');
    btn.disabled = true;
    btn.textContent = '…';
    let name = null;
    try {
      const r = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${pickerSelected.lat}&lon=${pickerSelected.lon}&format=json`,
        { headers: { 'Accept-Language': navigator.language || 'en' } }
      );
      if (r.ok) name = (await r.json()).display_name || null;
    } catch (_) {}
    const radius       = parseFloat(document.getElementById('privacy-picker-radius').value);
    const resolvedName = name || `${pickerSelected.lat.toFixed(5)}, ${pickerSelected.lon.toFixed(5)}`;

    if (editingZoneId !== null) {
      const updated = updatePrivacyZone(editingZoneId, {
        lat: pickerSelected.lat, lon: pickerSelected.lon,
        name: resolvedName, radius,
      });
      closeMapPicker();
      renderPrivacyZonesList();
      MapManager.updatePrivacyZones(updated);
    } else {
      privacyPending = {
        lat: pickerSelected.lat, lon: pickerSelected.lon,
        name: resolvedName, radius,
      };
      closeMapPicker();
      _showPendingZone();
    }
  }

  // ── Places (global map pins) ────────────────────────────────────────────────

  const PLACES_KEY = 'gpxlib-places';
  let placePending = null; // { lat, lon, name?, category?, notes? } | null

  function getPlaces() {
    try { return JSON.parse(localStorage.getItem(PLACES_KEY)) || []; } catch { return []; }
  }

  function savePlaces(places) {
    localStorage.setItem(PLACES_KEY, JSON.stringify(places));
    scheduleBackup(); // places are part of the backup manifest
  }

  function addPlace(place) {
    const places = getPlaces();
    places.push({ ...place, id: Date.now() });
    savePlaces(places);
    return places;
  }

  function removePlace(id) {
    const places = getPlaces().filter(p => p.id !== id);
    savePlaces(places);
    return places;
  }

  function updatePlace(id, updates) {
    const places = getPlaces().map(p => p.id === id ? { ...p, ...updates } : p);
    savePlaces(places);
    return places;
  }

  // ── Import merge/overwrite for places + custom categories ──

  function applyImportedPlaces(places, mode) {
    if (!places || !places.length) return;
    if (mode === 'overwrite') {
      savePlaces(places);
    } else {
      const existing = getPlaces();
      const byId = new Map(existing.map(p => [p.id, p]));
      places.forEach(p => byId.set(p.id, p));
      savePlaces([...byId.values()]);
    }
    refreshPlacesOnMap();
    if (document.getElementById('places-modal').style.display === 'flex') renderPlacesList();
  }

  function applyImportedPlaceCategories(cats, mode) {
    if (!cats || !cats.length) return;
    if (mode === 'overwrite') {
      saveCustomPlaceCategories(cats);
    } else {
      const existing = getCustomPlaceCategories();
      const byKey = new Map(existing.map(c => [c.key, c]));
      cats.forEach(c => byKey.set(c.key, c));
      saveCustomPlaceCategories([...byKey.values()]);
    }
    if (document.getElementById('places-modal').style.display === 'flex') {
      renderPlaceCategoriesManager();
      renderPlaceCategorySelect();
    }
    renderPlacesCategoryFilter();
  }

  // ── Places toolbar panel ──

  function renderPlacesCategoryFilter() {
    const toggle = document.getElementById('places-visible-toggle');
    if (toggle) toggle.checked = placesVisible;

    const container = document.getElementById('places-category-filter');
    if (!container) return;
    const cats   = getAllPlaceCategories();
    const places = getPlaces();
    container.innerHTML = Object.entries(cats).map(([key, cat]) => {
      const count  = places.filter(p => p.category === key).length;
      const active = activePlaceCategoryFilter === key;
      return `<div class="places-cat-row${active ? ' is-active' : ''}" data-key="${escapeHtml(key)}">
        <span class="places-cat-emoji">${escapeHtml(cat.emoji)}</span>
        <span>${escapeHtml(cat.name)}</span>
        <span class="places-cat-count">${count}</span>
      </div>`;
    }).join('');
    container.querySelectorAll('.places-cat-row').forEach(row => {
      row.addEventListener('click', () => {
        const key = row.dataset.key;
        activePlaceCategoryFilter = activePlaceCategoryFilter === key ? null : key;
        renderPlacesCategoryFilter();
        refreshPlacesOnMap();
      });
    });
  }

  // ── Add-place mode (click on main map) ──

  function enterPlaceAddMode() {
    if (placeAddModeActive) return;
    if (trackCreatorActive) exitTrackCreatorMode();
    if (waypointAddModeActive) exitWaypointAddMode();
    const queryBtn = document.getElementById('btn-query');
    if (queryBtn && queryBtn.classList.contains('active')) {
      queryBtn.classList.remove('active');
      MapManager.setQueryMode(false);
    }
    placeAddModeActive = true;
    document.getElementById('place-add-hint').style.display = 'flex';
    MapManager.setPlaceAddMode(true, (latlng) => handlePlaceMapClick(latlng));
  }

  function exitPlaceAddMode() {
    if (!placeAddModeActive) return;
    placeAddModeActive = false;
    MapManager.setPlaceAddMode(false);
    document.getElementById('place-add-hint').style.display = 'none';
  }

  function handlePlaceMapClick(latlng) {
    exitPlaceAddMode();
    placePending = { lat: latlng.lat, lon: latlng.lng };
    editingPlaceId = null;
    document.getElementById('places-modal').style.display = 'flex';
    showPlacePending();
  }

  // ── Places modal ──

  function openPlacesModal() {
    placePending = null;
    editingPlaceId = null;
    document.getElementById('places-error').textContent = '';
    document.getElementById('places-address-input').value = '';
    hidePlacePending();
    renderPlacesList();
    renderPlaceCategoriesManager();
    document.getElementById('places-modal').style.display = 'flex';
  }

  function closePlacesModal() {
    document.getElementById('places-modal').style.display = 'none';
    placePending = null;
    editingPlaceId = null;
  }

  function renderPlacesList() {
    const places = [...getPlaces()].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    const list = document.getElementById('places-list');
    if (!places.length) {
      list.innerHTML = '<p class="privacy-zones-empty">No places added yet.</p>';
      return;
    }
    list.innerHTML = places.map(p => {
      const cat = getPlaceCategory(p.category);
      return `<div class="privacy-zone-item">
        <span class="privacy-zone-icon">${escapeHtml(cat.emoji)}</span>
        <span class="privacy-zone-name" title="${escapeHtml(cat.name)}">${escapeHtml(p.name || 'Unnamed place')}</span>
        <button class="privacy-zone-edit" data-id="${escapeHtml(p.id)}" title="Edit place">✎</button>
        <button class="privacy-zone-remove" data-id="${escapeHtml(p.id)}" title="Remove place">✕</button>
      </div>`;
    }).join('');
    list.querySelectorAll('.privacy-zone-remove').forEach(btn => {
      armDeleteBtn(btn, () => {
        removePlace(Number(btn.dataset.id));
        renderPlacesList();
        renderPlacesCategoryFilter();
        refreshPlacesOnMap();
      });
    });
    list.querySelectorAll('.privacy-zone-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        const place = getPlaces().find(p => p.id === Number(btn.dataset.id));
        if (!place) return;
        editingPlaceId = place.id;
        placePending = { lat: place.lat, lon: place.lon, name: place.name, category: place.category, notes: place.notes };
        showPlacePending();
      });
    });
  }

  function renderPlaceCategorySelect() {
    const select = document.getElementById('place-category-select');
    if (!select) return;
    const cats = getAllPlaceCategories();
    const current = select.value;
    select.innerHTML = Object.entries(cats).map(([key, cat]) =>
      `<option value="${escapeHtml(key)}">${escapeHtml(cat.emoji)} ${escapeHtml(cat.name)}</option>`
    ).join('');
    if (current && cats[current]) select.value = current;
  }

  function showPlacePending() {
    renderPlaceCategorySelect();
    document.getElementById('place-pending-coords').textContent =
      `${placePending.lat.toFixed(5)}, ${placePending.lon.toFixed(5)}`;
    document.getElementById('place-category-select').value = placePending.category || 'other';
    document.getElementById('place-name-input').value  = placePending.name  || '';
    document.getElementById('place-notes-input').value = placePending.notes || '';
    document.getElementById('place-save-btn').textContent = editingPlaceId !== null ? 'Save changes' : 'Save place';
    document.getElementById('place-pending').style.display = 'flex';
  }

  function hidePlacePending() {
    document.getElementById('place-pending').style.display = 'none';
    placePending = null;
    editingPlaceId = null;
  }

  function handlePlaceComposerSave() {
    if (!placePending) return;
    const category = document.getElementById('place-category-select').value;
    const name      = document.getElementById('place-name-input').value.trim();
    const notes     = document.getElementById('place-notes-input').value.trim() || null;

    if (editingPlaceId !== null) {
      updatePlace(editingPlaceId, { category, name, notes });
    } else {
      addPlace({ lat: placePending.lat, lon: placePending.lon, name, category, notes, createdAt: new Date().toISOString() });
    }
    refreshPlacesOnMap();
    renderPlacesList();
    renderPlacesCategoryFilter();
    hidePlacePending();
    showShareToast(editingPlaceId !== null ? 'Place updated.' : 'Place added.');
  }

  // ── Places: address search / geolocation (mirrors Privacy Zones' flows) ──

  async function handlePlacesAddressSearch() {
    const query = document.getElementById('places-address-input').value.trim();
    const errEl = document.getElementById('places-error');
    const btn   = document.getElementById('places-search-btn');
    if (!query) return;
    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = '…';
    try {
      const resp = await fetch(
        'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(query)
        + '&format=json&limit=1',
        { headers: { 'Accept-Language': navigator.language || 'en' } }
      );
      if (!resp.ok) throw new Error('Geocoding service unavailable.');
      const data = await resp.json();
      if (!data.length) throw new Error('Address not found. Try a more specific search.');
      editingPlaceId = null;
      placePending = { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon), category: 'other' };
      showPlacePending();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Search';
    }
  }

  function handlePlacesDetectLocation() {
    const errEl = document.getElementById('places-error');
    if (!navigator.geolocation) { errEl.textContent = 'Geolocation not supported by your browser.'; return; }
    const btn = document.getElementById('places-detect-btn');
    btn.disabled = true;
    btn.textContent = 'Detecting…';
    errEl.textContent = '';
    navigator.geolocation.getCurrentPosition(
      pos => {
        const { latitude: lat, longitude: lon } = pos.coords;
        editingPlaceId = null;
        placePending = { lat, lon, category: 'other' };
        showPlacePending();
        btn.textContent = 'Use my location';
        btn.disabled = false;
      },
      () => {
        errEl.textContent = 'Could not detect location. Try searching or clicking on the map.';
        btn.textContent = 'Use my location';
        btn.disabled = false;
      }
    );
  }

  // ── Places: custom category manager ──

  function renderPlaceCategoriesManager() {
    const list = document.getElementById('place-categories-list');
    if (!list) return;
    const custom = getCustomPlaceCategories();
    if (!custom.length) {
      list.innerHTML = '<p class="privacy-zones-empty">No custom categories yet.</p>';
      return;
    }
    list.innerHTML = custom.map(c => `
      <div class="privacy-zone-item">
        <span class="privacy-zone-icon">${escapeHtml(c.emoji)}</span>
        <span class="privacy-zone-name">${escapeHtml(c.name)}</span>
        <button class="place-cat-remove" data-key="${escapeHtml(c.key)}" title="Remove category">✕</button>
      </div>`).join('');
    list.querySelectorAll('.place-cat-remove').forEach(btn => {
      armDeleteBtn(btn, () => {
        removePlaceCategory(btn.dataset.key);
        scheduleBackup();
        renderPlaceCategoriesManager();
        renderPlaceCategorySelect();
        renderPlacesCategoryFilter();
      });
    });
  }

  // ── Logbook (per-route journal entries) ─────────────────────────────────────

  const LOGBOOK_LABELS = {
    done:    { text: 'Done',       color: 'var(--green)' },
    planned: { text: 'Planned',    color: 'var(--primary)' },
    want:    { text: 'Want to do', color: 'var(--amber)' },
  };

  // Entries created before the label field existed have no `label` — treat them as Done.
  function getLogbookEntryLabel(entry) {
    return entry.label || 'done';
  }

  function getRouteLogbook(route) {
    return (route && route.logbook) || [];
  }

  async function saveRouteLogbook(routeId, entries) {
    const route = savedRoutes.find(r => r.id === routeId)
                || uploadedRoutes.find(r => r.id === routeId);
    if (!route) return;
    route.logbook = entries;
    if (route.source === 'saved') {
      try {
        await Storage.saveRoute({ ...route });
        const idx = savedRoutes.findIndex(r => r.id === routeId);
        if (idx >= 0) savedRoutes[idx] = route;
      } catch (err) {
        console.error('saveRouteLogbook error:', err);
        showShareToast('Could not save logbook: ' + err.message);
        return;
      }
    } else {
      const idx = uploadedRoutes.findIndex(r => r.id === routeId);
      if (idx >= 0) uploadedRoutes[idx] = route;
    }
    backupNeeded = true;
    scheduleBackup();
    updateLogbookBadge(route);
    buildLogbookStatusPills();
    if (activeLogbookStatus) renderFileTree();
  }

  function addLogbookEntry(routeId, date, notes, label, durationSec) {
    const route = savedRoutes.find(r => r.id === routeId) || uploadedRoutes.find(r => r.id === routeId);
    if (!route) return;
    const entries = getRouteLogbook(route).slice();
    entries.push({ id: Date.now(), date, notes, label, durationSec, createdAt: new Date().toISOString() });
    saveRouteLogbook(routeId, entries);
  }

  function updateLogbookEntry(routeId, entryId, updates) {
    const route = savedRoutes.find(r => r.id === routeId) || uploadedRoutes.find(r => r.id === routeId);
    if (!route) return;
    const entries = getRouteLogbook(route).map(e => e.id === entryId ? { ...e, ...updates } : e);
    saveRouteLogbook(routeId, entries);
  }

  function removeLogbookEntry(routeId, entryId) {
    const route = savedRoutes.find(r => r.id === routeId) || uploadedRoutes.find(r => r.id === routeId);
    if (!route) return;
    const entries = getRouteLogbook(route).filter(e => e.id !== entryId);
    saveRouteLogbook(routeId, entries);
  }

  function getActiveRoute() {
    return savedRoutes.find(r => r.id === activeRouteId) || uploadedRoutes.find(r => r.id === activeRouteId);
  }

  function setLogbookLabelGroupValue(label) {
    document.querySelectorAll('#logbook-label-group .logbook-label-opt').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.label === label);
    });
    updateLogbookDurationFieldVisibility();
    const errorEl = document.getElementById('logbook-error');
    if (errorEl) errorEl.textContent = '';
  }

  function getLogbookLabelGroupValue() {
    return document.querySelector('#logbook-label-group .logbook-label-opt.is-active')?.dataset.label || 'done';
  }

  // The duration field only makes sense for something that already happened —
  // a Planned/Want-to-do entry has no real elapsed time to report yet.
  function updateLogbookDurationFieldVisibility() {
    const input = document.getElementById('logbook-duration-input');
    if (!input) return;
    const isDone = getLogbookLabelGroupValue() === 'done';
    input.style.display = isDone ? '' : 'none';
    if (!isDone) input.value = '';
  }

  function openLogbookModal() {
    if (!activeRouteId) return;
    const route = getActiveRoute();
    if (!route) return;
    document.getElementById('logbook-modal-hint').style.display = route.source === 'saved' ? 'none' : '';
    document.getElementById('logbook-add-row').style.display    = route.source === 'saved' ? '' : 'none';
    document.getElementById('logbook-date-input').value  = localDateStr();
    document.getElementById('logbook-duration-input').value = '';
    document.getElementById('logbook-notes-input').value = '';
    document.getElementById('logbook-error').textContent = '';
    setLogbookLabelGroupValue('done');
    const addBtn = document.getElementById('logbook-add-btn');
    delete addBtn.dataset.editingId;
    addBtn.textContent = 'Add entry';
    const filterRow = document.getElementById('logbook-filter-row');
    if (filterRow) {
      filterRow.dataset.filter = 'all';
      filterRow.querySelectorAll('.logbook-filter-pill').forEach(btn => {
        btn.classList.toggle('is-active', btn.dataset.filter === 'all');
      });
    }
    renderLogbookList(route);
    document.getElementById('logbook-modal').style.display = 'flex';
  }

  function closeLogbookModal() {
    document.getElementById('logbook-modal').style.display = 'none';
  }

  function renderLogbookList(route) {
    const filter = document.getElementById('logbook-filter-row')?.dataset.filter || 'all';
    const entries = [...getRouteLogbook(route)]
      .filter(e => filter === 'all' || getLogbookEntryLabel(e) === filter)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const list = document.getElementById('logbook-list');
    if (!entries.length) {
      list.innerHTML = '<p class="privacy-zones-empty">No logbook entries yet.</p>';
      return;
    }
    list.innerHTML = entries.map(e => {
      const label = getLogbookEntryLabel(e);
      const durationStr = label === 'done' && e.durationSec ? GPXParser.formatDuration(e.durationSec) : '';
      return `
      <div class="logbook-entry" data-id="${escapeHtml(e.id)}">
        <div class="logbook-entry-header">
          <span class="logbook-entry-date">${escapeHtml(e.date)}</span>
          <span class="logbook-entry-label logbook-entry-label--${label}">${escapeHtml(LOGBOOK_LABELS[label].text)}</span>
          ${durationStr ? `<span class="logbook-entry-duration">⏱ ${escapeHtml(durationStr)}</span>` : ''}
          <span class="logbook-entry-actions">
            <button class="logbook-entry-edit" data-id="${escapeHtml(e.id)}" title="Edit">✎</button>
            <button class="logbook-entry-remove" data-id="${escapeHtml(e.id)}" title="Delete">${SVG_TRASH}</button>
          </span>
        </div>
        <p class="logbook-entry-notes">${escapeHtml(e.notes || '')}</p>
      </div>`;
    }).join('');

    list.querySelectorAll('.logbook-entry-remove').forEach(btn => {
      armDeleteBtn(btn, () => {
        removeLogbookEntry(activeRouteId, Number(btn.dataset.id));
        renderLogbookList(getActiveRoute());
      });
    });
    list.querySelectorAll('.logbook-entry-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.id);
        const entry = entries.find(e => e.id === id);
        if (!entry) return;
        document.getElementById('logbook-date-input').value  = entry.date;
        document.getElementById('logbook-notes-input').value = entry.notes || '';
        setLogbookLabelGroupValue(getLogbookEntryLabel(entry));
        document.getElementById('logbook-duration-input').value =
          entry.durationSec ? fmtDurationForEdit(entry.durationSec) : '';
        const addBtn = document.getElementById('logbook-add-btn');
        addBtn.dataset.editingId = id;
        addBtn.textContent = 'Save changes';
      });
    });
  }

  function handleLogbookSave() {
    const btn      = document.getElementById('logbook-add-btn');
    const errorEl  = document.getElementById('logbook-error');
    const date     = document.getElementById('logbook-date-input').value;
    const notes    = document.getElementById('logbook-notes-input').value.trim();
    const label    = getLogbookLabelGroupValue();
    const rawDuration = document.getElementById('logbook-duration-input').value.trim();
    if (!date || !activeRouteId) return;

    // Duration is mandatory for a Done entry — the track's own timing is only
    // orientative, so we need the time the user actually reports.
    let durationSec = null;
    if (label === 'done') {
      durationSec = rawDuration ? parseDurationInput(rawDuration) : null;
      if (!durationSec) {
        errorEl.textContent = rawDuration
          ? 'Could not understand that duration — try "3:24", "3h24m", or "204" (minutes).'
          : 'Activity duration is required for a Done entry.';
        return;
      }
    }
    errorEl.textContent = '';

    const editingId = btn.dataset.editingId ? Number(btn.dataset.editingId) : null;
    if (editingId) {
      updateLogbookEntry(activeRouteId, editingId, { date, notes, label, durationSec });
      delete btn.dataset.editingId;
      btn.textContent = 'Add entry';
    } else {
      addLogbookEntry(activeRouteId, date, notes, label, durationSec);
    }
    document.getElementById('logbook-date-input').value  = localDateStr();
    document.getElementById('logbook-duration-input').value = '';
    document.getElementById('logbook-notes-input').value = '';
    setLogbookLabelGroupValue('done');
    renderLogbookList(getActiveRoute());
    showShareToast(editingId ? 'Logbook entry updated.' : 'Logbook entry added.');
  }

  function updateLogbookBadge(route) {
    const btn   = document.getElementById('btn-logbook-route');
    const badge = document.getElementById('logbook-badge');
    if (!btn || !badge) return;
    const count = getRouteLogbook(route).length;
    if (count > 0) {
      badge.textContent = String(count);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
    const isSaved = route.source === 'saved';
    btn.disabled = !isSaved;
    btn.title = isSaved
      ? 'Logbook' + (count ? ` (${count} entries)` : '')
      : 'Save this route to your library to keep a logbook';
  }

  // ── Calendar & Stats scope: global (no route selected) or a single route ────

  // Returns the currently loaded route, or null if none is selected — the
  // Calendar and Stats modals scope themselves to this route when set.
  function getScopedRoute() {
    // Overview mode shows every route on the map at once — even if a route was
    // previously loaded, that view is "no route in particular", so scope global.
    if (!activeRouteId || overviewMode) return null;
    return savedRoutes.find(r => r.id === activeRouteId) || uploadedRoutes.find(r => r.id === activeRouteId) || null;
  }

  // The synthetic "Other" pseudo-route hosts logbook entries for activities
  // with no track (a ski day, a ride tracked on a smartwatch you don't want
  // saved as a route). Created lazily on first use via the same Storage path
  // every real route uses, then found again by its marker field — never by a
  // hardcoded id, since IndexedDB's autoIncrement isn't deterministic.
  // Two quick "Add activity" clicks both arrive before the first save finishes; share
  // that one pending creation so only one "Other" route is ever made.
  let otherRouteCreating = null;
  function getOrCreateOtherRoute() {
    const existing = savedRoutes.find(r => r.isOtherRoute);
    if (existing) return Promise.resolve(existing);
    if (!otherRouteCreating) {
      otherRouteCreating = (async () => {
        const id = await Storage.saveRoute({
          name: 'Other', description: '', activity: null, tags: [], folder: null, gpxText: null, isOtherRoute: true,
        });
        const route = {
          name: 'Other', description: '', activity: null, tags: [], folder: null, gpxText: null, isOtherRoute: true,
          id, source: 'saved', createdAt: new Date().toISOString(),
        };
        savedRoutes.push(route);
        return route;
      })().finally(() => { otherRouteCreating = null; });
    }
    return otherRouteCreating;
  }

  function findOtherRoute() {
    return savedRoutes.find(r => r.isOtherRoute) || null;
  }

  // Flattens logbook entries into a common shape for aggregation. Pass a
  // route to scope to just that route's entries; omit it for every route.
  function getLogbookEntriesForScope(scopeRoute) {
    const all = [];
    const routes = scopeRoute ? [scopeRoute] : [...savedRoutes, ...uploadedRoutes];
    routes.forEach(route => {
      getRouteLogbook(route).forEach(entry => {
        all.push({ ...entry, label: getLogbookEntryLabel(entry), routeId: route.id, routeName: route.name });
      });
    });
    return all;
  }

  function openCalendarModal() {
    const today = new Date();
    calendarViewYear  = today.getFullYear();
    calendarViewMonth = today.getMonth();
    const scopeRoute = getScopedRoute();
    document.getElementById('calendar-modal-title').textContent = scopeRoute ? `Calendar — ${scopeRoute.name}` : 'Calendar';
    renderCalendarMonth(calendarViewYear, calendarViewMonth);
    document.getElementById('calendar-modal').style.display = 'flex';
  }

  function closeCalendarModal() {
    document.getElementById('calendar-modal').style.display = 'none';
    hideDayPopover();
  }

  const CALENDAR_MONTH_NAMES = localMonthNames('long', true);
  const CALENDAR_WEEKDAY_NAMES = localWeekdayNames(); // Monday first

  function renderCalendarMonth(year, month) {
    document.getElementById('calendar-month-label').textContent = `${CALENDAR_MONTH_NAMES[month]} ${year}`;

    const weekdayRow = document.getElementById('calendar-weekday-row');
    if (!weekdayRow.childElementCount) {
      weekdayRow.innerHTML = CALENDAR_WEEKDAY_NAMES.map(d => `<span>${d}</span>`).join('');
    }

    const entriesByDate = {};
    getLogbookEntriesForScope(getScopedRoute()).forEach(e => {
      (entriesByDate[e.date] || (entriesByDate[e.date] = [])).push(e);
    });

    const firstOfMonth   = new Date(year, month, 1);
    const daysInMonth    = new Date(year, month + 1, 0).getDate();
    const leadingBlanks  = (firstOfMonth.getDay() + 6) % 7; // Monday-start
    const daysInPrevMonth = new Date(year, month, 0).getDate();
    const todayStr = localDateStr();

    const cells = [];
    for (let i = leadingBlanks - 1; i >= 0; i--) {
      cells.push({ day: daysInPrevMonth - i, otherMonth: true, dateStr: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ day: d, otherMonth: false, dateStr });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ day: cells.length - (leadingBlanks + daysInMonth) + 1, otherMonth: true, dateStr: null });
    }

    const grid = document.getElementById('calendar-grid');
    grid.innerHTML = '';
    cells.forEach(cell => {
      const div = document.createElement('div');
      div.className = 'calendar-day-cell';
      if (cell.otherMonth) div.classList.add('is-other-month');
      if (cell.dateStr === todayStr) div.classList.add('is-today');

      const dayLabel = document.createElement('span');
      dayLabel.textContent = String(cell.day);
      div.appendChild(dayLabel);

      const entries = cell.dateStr ? (entriesByDate[cell.dateStr] || []) : [];
      if (entries.length) {
        div.classList.add('has-entries');
        const dotsRow = document.createElement('span');
        dotsRow.className = 'calendar-day-dots';
        const labelsPresent = [...new Set(entries.map(e => e.label))];
        labelsPresent.slice(0, 3).forEach(label => {
          const dot = document.createElement('span');
          dot.className = `calendar-dot calendar-dot--${label}`;
          dotsRow.appendChild(dot);
        });
        div.appendChild(dotsRow);
        div.addEventListener('click', () => showDayPopover(cell.dateStr, entries));
      }
      grid.appendChild(div);
    });
  }

  function formatCalendarPopoverDate(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(I18n.locale(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  }

  function truncateNotes(notes, max = 60) {
    if (!notes) return '';
    return notes.length > max ? notes.slice(0, max).trimEnd() + '…' : notes;
  }

  function showDayPopover(dateStr, entries) {
    document.getElementById('calendar-day-popover-date').textContent = formatCalendarPopoverDate(dateStr);
    const list = document.getElementById('calendar-day-popover-list');
    // Manual (trackless) entries have no route to jump to — render them as a
    // non-interactive row instead of a clickable one.
    list.innerHTML = entries.map(e => {
      const isManual = e.distanceKm != null || e.elevationM != null;
      // Manual entries all live on the generic "Other" pseudo-route — show the
      // activity that was actually done instead of that placeholder name.
      const displayName = isManual
        ? `${getActivityEmoji(e.activity)} ${getActivityName(e.activity) || 'Activity'}`
        : (e.routeName || 'Untitled route');
      return `
      <div class="calendar-day-popover-entry${isManual ? ' is-static' : ''}" data-route-id="${e.routeId}">
        <div class="logbook-entry-header">
          <span class="calendar-day-popover-entry-name">${escapeHtml(displayName)}</span>
          <span class="logbook-entry-label logbook-entry-label--${e.label}">${escapeHtml(LOGBOOK_LABELS[e.label].text)}</span>
        </div>
        ${e.notes ? `<p class="calendar-day-popover-entry-notes">${escapeHtml(truncateNotes(e.notes))}</p>` : ''}
      </div>`;
    }).join('');
    list.querySelectorAll('.calendar-day-popover-entry:not(.is-static)').forEach(el => {
      el.addEventListener('click', () => jumpToRoute(el.dataset.routeId));
    });
    document.getElementById('calendar-day-popover').style.display = 'block';
  }

  function hideDayPopover() {
    const popover = document.getElementById('calendar-day-popover');
    if (popover) popover.style.display = 'none';
  }

  // Closes whichever of the Calendar/Stats modals is open, then opens the given
  // route — resolving its <li> even if it's currently hidden by an active filter,
  // since loadRoute() unconditionally calls listItem.classList.add('active').
  function jumpToRoute(routeId) {
    const route = savedRoutes.find(r => String(r.id) === String(routeId))
               || uploadedRoutes.find(r => String(r.id) === String(routeId));
    if (!route) { showShareToast('This route is no longer in your library.'); return; }

    document.getElementById('calendar-modal').style.display = 'none';
    document.getElementById('stats-modal').style.display = 'none';
    hideDayPopover();

    // Already showing this route (Calendar/Stats are scoped to it while it's open):
    // just close the modal. loadRoute() would treat it as a second click and switch
    // to the all-routes overview instead.
    if (route.id === activeRouteId && !overviewMode) return;

    let li = document.querySelector(`.route-item[data-id="${route.id}"]`);
    if (!li) {
      searchQuery = '';
      activeCategory = null;
      activeDifficulty = null;
      const searchInput = document.getElementById('search-input');
      if (searchInput) searchInput.value = '';
      renderFileTree();
      li = document.querySelector(`.route-item[data-id="${route.id}"]`);
    }
    if (li) loadRoute(route, li);
  }

  // ── Manual (trackless) activities ─────────────────────────────────────────────
  // Logged directly (sport, date, distance, time, elevation) with no GPX track —
  // e.g. a ski resort day, a ride tracked on a smartwatch you don't want saved
  // as a route. Stored as logbook entries on the synthetic "Other" route.

  function populateManualActivitySelect() {
    const select = document.getElementById('manual-activity-select');
    if (!select || select.childElementCount) return; // build once
    Object.entries(CATEGORIES).forEach(([catKey, cat]) => {
      const group = document.createElement('optgroup');
      group.label = `${cat.emoji} ${cat.name}`;
      Object.entries(ACTIVITIES)
        .filter(([, a]) => a.category === catKey)
        .forEach(([key, a]) => {
          const opt = document.createElement('option');
          opt.value = key;
          opt.textContent = `${a.emoji} ${a.name}`;
          group.appendChild(opt);
        });
      select.appendChild(group);
    });
  }

  function openManualActivityModal() {
    document.getElementById('manual-activity-select').value = Object.keys(ACTIVITIES)[0] || '';
    document.getElementById('manual-activity-date-input').value = localDateStr();
    document.getElementById('manual-activity-duration-input').value = '';
    document.getElementById('manual-activity-distance-input').value = '';
    document.getElementById('manual-activity-elevation-input').value = '';
    document.getElementById('manual-activity-error').textContent = '';
    const addBtn = document.getElementById('manual-activity-add-btn');
    delete addBtn.dataset.editingId;
    addBtn.textContent = 'Add activity';
    renderManualActivityList();
    document.getElementById('manual-activity-modal').style.display = 'flex';
  }

  function closeManualActivityModal() {
    document.getElementById('manual-activity-modal').style.display = 'none';
  }

  const MANUAL_ACTIVITY_MONTH_NAMES = localMonthNames('long', true);

  // Entries are grouped by year, then by month within each year — so the
  // list stays navigable indefinitely: only the current year's months are
  // ever listed openly, every other year collapses to a single header row
  // no matter how many years of history pile up. Flat month-only grouping
  // would have the same unbounded-list problem again after a couple of years.
  function renderManualActivityList() {
    const list = document.getElementById('manual-activity-list');
    const otherRoute = findOtherRoute();
    const entries = otherRoute ? [...getRouteLogbook(otherRoute)].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)) : [];

    if (!entries.length) {
      list.innerHTML = '<p class="privacy-zones-empty">No other activities logged yet.</p>';
      return;
    }

    const years = []; // [{ key: 'YYYY', entries: [], months: [{ key, label, entries }] }], newest first
    entries.forEach(e => {
      const yearKey  = (e.date || '').slice(0, 4) || 'Undated';
      const monthKey = (e.date || '').slice(0, 7) || 'Undated';
      let year = years.find(y => y.key === yearKey);
      if (!year) { year = { key: yearKey, entries: [], months: [] }; years.push(year); }
      year.entries.push(e);
      let month = year.months.find(m => m.key === monthKey);
      if (!month) {
        const [, m] = monthKey.split('-').map(Number);
        const label = m ? MANUAL_ACTIVITY_MONTH_NAMES[m - 1] : 'Undated';
        month = { key: monthKey, label, entries: [] };
        year.months.push(month);
      }
      month.entries.push(e);
    });

    const entryHtml = e => {
      const emoji = getActivityEmoji(e.activity);
      const name  = getActivityName(e.activity) || 'Activity';
      const dist  = e.distanceKm ? fmtDist(e.distanceKm) : null;
      const elev  = e.elevationM ? fmtElev(e.elevationM) : null;
      const dur   = e.durationSec ? GPXParser.formatDuration(e.durationSec) : null;
      const summary = [dist, elev ? `+${elev}` : null, dur].filter(Boolean).join(' · ');
      return `
      <div class="logbook-entry" data-id="${escapeHtml(e.id)}">
        <div class="logbook-entry-header">
          <span class="logbook-entry-date">${escapeHtml(e.date)}</span>
          <span class="logbook-entry-actions">
            <button class="logbook-entry-edit" data-id="${escapeHtml(e.id)}" title="Edit">✎</button>
            <button class="logbook-entry-remove" data-id="${escapeHtml(e.id)}" title="Delete">${SVG_TRASH}</button>
          </span>
        </div>
        <p class="logbook-entry-notes">${emoji} ${escapeHtml(name)}${summary ? ' — ' + escapeHtml(summary) : ''}</p>
      </div>`;
    };

    list.innerHTML = years.map((year, yi) => `
      <div class="manual-activity-year-group${yi === 0 ? '' : ' collapsed'}" data-key="${escapeHtml(year.key)}">
        <div class="manual-activity-year-header">
          <span class="manual-activity-month-chevron">▾</span>
          <span class="manual-activity-month-label">${escapeHtml(year.key)}</span>
          <span class="manual-activity-month-count">${year.entries.length}</span>
        </div>
        <div class="manual-activity-year-months">
          ${year.months.map((month, mi) => `
            <div class="manual-activity-month-group${mi === 0 ? '' : ' collapsed'}" data-key="${escapeHtml(month.key)}">
              <div class="manual-activity-month-header">
                <span class="manual-activity-month-chevron">▾</span>
                <span class="manual-activity-month-label">${escapeHtml(month.label)}</span>
                <span class="manual-activity-month-count">${month.entries.length}</span>
              </div>
              <div class="manual-activity-month-entries">
                ${month.entries.map(entryHtml).join('')}
              </div>
            </div>`).join('')}
        </div>
      </div>`).join('');

    list.querySelectorAll('.manual-activity-year-header').forEach(header => {
      header.addEventListener('click', () => header.closest('.manual-activity-year-group').classList.toggle('collapsed'));
    });
    list.querySelectorAll('.manual-activity-month-header').forEach(header => {
      header.addEventListener('click', e => {
        e.stopPropagation();
        header.closest('.manual-activity-month-group').classList.toggle('collapsed');
      });
    });
    list.querySelectorAll('.logbook-entry-remove').forEach(btn => {
      armDeleteBtn(btn, () => {
        removeLogbookEntry(otherRoute.id, Number(btn.dataset.id));
        renderManualActivityList();
      });
    });
    list.querySelectorAll('.logbook-entry-edit').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const id = Number(btn.dataset.id);
        const entry = entries.find(e => e.id === id);
        if (!entry) return;
        document.getElementById('manual-activity-select').value = entry.activity || '';
        document.getElementById('manual-activity-date-input').value = entry.date;
        document.getElementById('manual-activity-duration-input').value = entry.durationSec ? fmtDurationForEdit(entry.durationSec) : '';
        document.getElementById('manual-activity-distance-input').value = entry.distanceKm || '';
        document.getElementById('manual-activity-elevation-input').value = entry.elevationM || '';
        const addBtn = document.getElementById('manual-activity-add-btn');
        addBtn.dataset.editingId = id;
        addBtn.textContent = 'Save changes';
      });
    });
  }

  // Ignore a second click while the first save is still running (it would add the
  // activity twice).
  let manualActivitySaving = false;
  async function handleManualActivitySave() {
    if (manualActivitySaving) return;
    manualActivitySaving = true;
    try { await saveManualActivity(); } finally { manualActivitySaving = false; }
  }

  async function saveManualActivity() {
    const btn      = document.getElementById('manual-activity-add-btn');
    const errorEl   = document.getElementById('manual-activity-error');
    const activity  = document.getElementById('manual-activity-select').value;
    const date      = document.getElementById('manual-activity-date-input').value;
    const rawDuration = document.getElementById('manual-activity-duration-input').value.trim();
    const rawDistance = document.getElementById('manual-activity-distance-input').value.trim();
    const rawElevation = document.getElementById('manual-activity-elevation-input').value.trim();

    if (!date) { errorEl.textContent = 'Date is required.'; return; }

    // Duration is the only source of truth here — there's no track to fall
    // back on — so it's mandatory, same rule as a regular Done entry.
    const durationSec = rawDuration ? parseDurationInput(rawDuration) : null;
    if (!durationSec) {
      errorEl.textContent = rawDuration
        ? 'Could not understand that duration — try "3:24", "3h24m", or "204" (minutes).'
        : 'Activity duration is required.';
      return;
    }

    const distanceKm = rawDistance ? parseFloat(rawDistance) : 0;
    const elevationM = rawElevation ? parseFloat(rawElevation) : 0;
    if (rawDistance && (isNaN(distanceKm) || distanceKm < 0)) { errorEl.textContent = 'Distance must be a positive number.'; return; }
    if (rawElevation && (isNaN(elevationM) || elevationM < 0)) { errorEl.textContent = 'Elevation gain must be a positive number.'; return; }
    errorEl.textContent = '';

    const otherRoute = await getOrCreateOtherRoute();
    const editingId = btn.dataset.editingId ? Number(btn.dataset.editingId) : null;
    if (editingId) {
      updateLogbookEntry(otherRoute.id, editingId, { date, activity, durationSec, distanceKm, elevationM });
      delete btn.dataset.editingId;
      btn.textContent = 'Add activity';
    } else {
      const entries = getRouteLogbook(otherRoute).slice();
      entries.push({ id: Date.now(), date, notes: '', label: 'done', activity, durationSec, distanceKm, elevationM, createdAt: new Date().toISOString() });
      saveRouteLogbook(otherRoute.id, entries);
    }

    document.getElementById('manual-activity-date-input').value = localDateStr();
    document.getElementById('manual-activity-duration-input').value = '';
    document.getElementById('manual-activity-distance-input').value = '';
    document.getElementById('manual-activity-elevation-input').value = '';
    renderManualActivityList();
    refreshStatsModal();
    showShareToast(editingId ? 'Activity updated.' : 'Activity added.');
  }

  // ── Overdue Planned route check-in ────────────────────────────────────────────
  // On app load, any Planned entry whose date has passed gets queued for a
  // one-at-a-time "did you do this?" prompt — confirming converts it to Done
  // (asking for the actual duration), declining removes the entry entirely.

  function findOverduePlannedEntries() {
    const todayStr = localDateStr();
    return getLogbookEntriesForScope(null)
      .filter(e => e.label === 'planned' && e.date && e.date < todayStr);
  }

  function queueOverduePlannedCheckins() {
    const overdue = findOverduePlannedEntries();
    if (!overdue.length) return;
    plannedCheckinQueue = overdue.map(e => ({ routeId: e.routeId, entryId: e.id }));
    showNextPlannedCheckin();
  }

  function closePlannedCheckinModal() {
    document.getElementById('planned-checkin-modal').style.display = 'none';
  }

  function showNextPlannedCheckin() {
    if (!plannedCheckinQueue.length) { closePlannedCheckinModal(); return; }
    const { routeId, entryId } = plannedCheckinQueue[0];
    const route = savedRoutes.find(r => r.id === routeId) || uploadedRoutes.find(r => r.id === routeId);
    const entry = route ? getRouteLogbook(route).find(e => e.id === entryId) : null;

    // Route or entry vanished (deleted) since queuing — skip it silently.
    if (!route || !entry) {
      plannedCheckinQueue.shift();
      showNextPlannedCheckin();
      return;
    }

    document.getElementById('planned-checkin-route-name').textContent = route.name || 'Untitled route';
    document.getElementById('planned-checkin-date').textContent = `Planned for ${entry.date}`;
    document.getElementById('planned-checkin-duration-input').value = '';
    document.getElementById('planned-checkin-error').textContent = '';
    document.getElementById('planned-checkin-ask-step').style.display = '';
    document.getElementById('planned-checkin-duration-step').style.display = 'none';
    document.getElementById('planned-checkin-modal').style.display = 'flex';
  }

  // Dismissing without answering leaves the entry untouched — just skip it
  // for the rest of this queue-drain; it'll be queued again on the next load.
  function dismissCurrentPlannedCheckin() {
    plannedCheckinQueue.shift();
    showNextPlannedCheckin();
  }

  function resolveCurrentPlannedCheckin(keepAsDone, durationSec) {
    const current = plannedCheckinQueue.shift();
    if (current) {
      if (keepAsDone) {
        updateLogbookEntry(current.routeId, current.entryId, { label: 'done', durationSec });
      } else {
        removeLogbookEntry(current.routeId, current.entryId);
      }
    }
    showNextPlannedCheckin();
  }

  // ── Stats Dashboard ───────────────────────────────────────────────────────────

  // Fixed-order categorical palette (validated for CVD/contrast in both themes).
  // Assigned once per category key below, rather than by array index after a
  // sort/filter, so a given activity always renders in the same color —
  // color follows the entity, never its rank.
  const STATS_CHART_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300'];
  const STATS_CATEGORY_COLOR = {};
  Object.keys(CATEGORIES).concat('unknown').forEach((catKey, i) => {
    STATS_CATEGORY_COLOR[catKey] = STATS_CHART_COLORS[i % STATS_CHART_COLORS.length];
  });

  // True if the entry's date falls inside the currently-navigated Month/Year
  // window (statsViewYear/statsViewMonth); 'all' has no window.
  function isDateInStatsPeriod(dateStr, periodMode) {
    if (!dateStr) return false;
    if (periodMode === 'month') return dateStr.slice(0, 7) === `${statsViewYear}-${String(statsViewMonth + 1).padStart(2, '0')}`;
    if (periodMode === 'year')  return dateStr.slice(0, 4) === String(statsViewYear);
    return true; // 'all'
  }

  function computeStatsData(periodMode, scopeRoute) {
    const doneEntries = getLogbookEntriesForScope(scopeRoute).filter(e => e.label === 'done');
    const entries = doneEntries.filter(e => isDateInStatsPeriod(e.date, periodMode));

    let totalDistanceKm = 0, totalElevationM = 0, totalDurationSec = 0;
    let doneCount = 0, skippedCount = 0;
    const byActivity = {}; // categoryKey -> { distanceKm, count }
    const byRoute    = {}; // routeId -> { routeName, count }

    entries.forEach(e => {
      doneCount++;
      const route = savedRoutes.find(r => r.id === e.routeId) || uploadedRoutes.find(r => r.id === e.routeId);
      if (!route) { skippedCount++; return; }
      const stats = getEntryContribution(e, route);
      if (!stats) { skippedCount++; return; }

      totalDistanceKm  += stats.distance;
      totalElevationM  += stats.elevationGain;
      // The user-reported time (what the clock actually said) takes priority
      // over the track's own timestamps, which are often just orientative.
      const durationSec = e.durationSec != null ? e.durationSec : stats.durationSec;
      if (durationSec != null) totalDurationSec += durationSec;

      const catKey = getActivityCategory(e.activity || route.activity) || 'unknown';
      const a = byActivity[catKey] || (byActivity[catKey] = { distanceKm: 0, count: 0 });
      a.distanceKm += stats.distance;
      a.count++;

      // The synthetic "Other" route isn't a real, repeatable route — keep it
      // out of the "Top 10 most repeated routes" list entirely.
      if (!route.isOtherRoute) {
        const r = byRoute[route.id] || (byRoute[route.id] = { routeName: route.name, count: 0 });
        r.count++;
      }
    });

    return { totalDistanceKm, totalElevationM, totalDurationSec, doneCount, skippedCount, byActivity, byRoute };
  }

  // Buckets Done entries for the "Activity over time" chart, at whatever
  // granularity matches the current period mode: days within the viewed
  // month, months within the viewed year, or years across all time.
  function computeTimeSeriesData(periodMode, scopeRoute) {
    const doneEntries = getLogbookEntriesForScope(scopeRoute).filter(e => e.label === 'done');
    const buckets = {}; // bucketKey -> { byCategory: { catKey: distanceKm } }

    const bucketKeyFor = date => {
      if (periodMode === 'month') return date.slice(0, 10); // YYYY-MM-DD
      if (periodMode === 'year')  return date.slice(0, 7);   // YYYY-MM
      return date.slice(0, 4);                                // YYYY
    };

    doneEntries.forEach(e => {
      if (!e.date) return;
      if (periodMode === 'month' && e.date.slice(0, 7) !== `${statsViewYear}-${String(statsViewMonth + 1).padStart(2, '0')}`) return;
      if (periodMode === 'year'  && e.date.slice(0, 4) !== String(statsViewYear)) return;

      const key = bucketKeyFor(e.date);
      const b = buckets[key] || (buckets[key] = { byCategory: {} });
      const route = savedRoutes.find(r => r.id === e.routeId) || uploadedRoutes.find(r => r.id === e.routeId);
      const stats = route ? getEntryContribution(e, route) : null;
      if (stats) {
        const catKey = getActivityCategory(e.activity || route.activity) || 'unknown';
        b.byCategory[catKey] = (b.byCategory[catKey] || 0) + stats.distance;
      }
    });

    return buckets;
  }

  function fmtStatsDuration(secs) {
    if (!secs) return '—';
    const h = Math.floor(secs / 3600);
    const m = Math.round((secs % 3600) / 60);
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }

  function getStatsPeriodMode() {
    return document.querySelector('#stats-period-toggle .stats-period-opt.is-active')?.dataset.period || 'year';
  }

  // Shared by both the global and per-route time-nav arrows: steps
  // statsViewMonth/statsViewYear by one unit in the current period mode
  // ('all' has no nav, so it's a no-op).
  function stepStatsTimeNav(direction) {
    const period = getStatsPeriodMode();
    if (period === 'month') {
      statsViewMonth += direction;
      if (statsViewMonth < 0)  { statsViewMonth = 11; statsViewYear--; }
      if (statsViewMonth > 11) { statsViewMonth = 0;  statsViewYear++; }
    } else if (period === 'year') {
      statsViewYear += direction;
    }
  }

  function openStatsModal() {
    const today = new Date();
    statsViewYear  = today.getFullYear();
    statsViewMonth = today.getMonth();
    statsProgressMetric = 'duration';
    document.querySelectorAll('#stats-period-toggle .stats-period-opt').forEach(btn =>
      btn.classList.toggle('is-active', btn.dataset.period === 'year')
    );
    const scopeRoute = getScopedRoute();
    document.getElementById('stats-modal-title').textContent = scopeRoute ? `Stats — ${scopeRoute.name}` : 'Stats Dashboard';
    // Global-only sections (breakdown by activity, most-repeated list) are
    // meaningless for a single route; the per-route progress chart replaces them.
    document.getElementById('stats-global-sections').style.display = scopeRoute ? 'none' : '';
    document.getElementById('stats-progress-section').style.display = scopeRoute ? '' : 'none';
    refreshStatsModal();
    document.getElementById('stats-modal').style.display = 'flex';
  }

  function closeStatsModal() {
    document.getElementById('stats-modal').style.display = 'none';
  }

  function refreshStatsModal() {
    const period = getStatsPeriodMode();
    const scopeRoute = getScopedRoute();
    const data = computeStatsData(period, scopeRoute);
    renderStatsTotals(data);
    if (scopeRoute) {
      renderProgressChart(scopeRoute);
    } else {
      renderActivityBreakdownChart(data);
      renderMonthlyChart();
      renderMostRepeatedList(data);
    }
  }

  function renderStatsTotals(data) {
    const tiles = document.getElementById('stats-tiles');
    const items = [
      { value: fmtDist(data.totalDistanceKm), label: 'Total distance' },
      { value: fmtElev(data.totalElevationM), label: 'Total elevation gain' },
      { value: String(data.doneCount), label: 'Routes completed' },
      { value: fmtStatsDuration(data.totalDurationSec), label: 'Total time' },
    ];
    tiles.innerHTML = items.map(it => `
      <div class="stats-tile">
        <div class="stats-tile-value">${escapeHtml(it.value)}</div>
        <div class="stats-tile-label">${escapeHtml(it.label)}</div>
      </div>`).join('');
  }

  function renderActivityBreakdownChart(data) {
    if (statsActivityChart) { statsActivityChart.destroy(); statsActivityChart = null; }
    const canvas = document.getElementById('stats-activity-chart');
    if (!canvas) return;

    const isImperial = units === 'imperial';
    const dFactor  = isImperial ? KM_TO_MI : 1;
    const distUnit = isImperial ? 'mi' : 'km';

    let rows = Object.keys(CATEGORIES)
      .map(key => ({ key, name: getCategoryName(key), distanceKm: data.byActivity[key]?.distanceKm || 0 }))
      .concat(data.byActivity.unknown ? [{ key: 'unknown', name: 'Other', distanceKm: data.byActivity.unknown.distanceKm }] : [])
      .filter(r => r.distanceKm > 0)
      .sort((a, b) => b.distanceKm - a.distanceKm);

    // No data for this period — still render the chart frame (axis, gridlines)
    // rather than letting the whole section disappear; a single zero-height
    // placeholder bar keeps the categorical y-axis and "Distance" x-axis visible.
    const isEmpty = !rows.length;
    if (isEmpty) rows = [{ key: 'unknown', name: 'No activity in this period', distanceKm: 0 }];

    statsActivityChart = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: rows.map(r => r.name),
        datasets: [{
          data: rows.map(r => parseFloat((r.distanceKm * dFactor).toFixed(1))),
          backgroundColor: rows.map(r => STATS_CATEGORY_COLOR[r.key]),
          borderRadius: 4,
          maxBarThickness: 24,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: !isEmpty,
            callbacks: { label: item => `${item.raw} ${distUnit}` },
            backgroundColor: 'rgba(15,23,42,0.85)',
            titleColor: '#94a3b8',
            bodyColor: '#f1f5f9',
            padding: 10,
            cornerRadius: 6,
          },
        },
        scales: {
          x: {
            min: 0,
            max: isEmpty ? 10 : undefined,
            title: { display: true, text: `Distance (${distUnit})`, color: '#64748b', font: { size: 11 } },
            ticks: { color: '#64748b' },
            grid: { color: 'rgba(100,116,139,0.1)' },
          },
          y: {
            ticks: { color: isEmpty ? '#94a3b8' : '#64748b' },
            grid: { display: false },
          },
        },
      },
    });
  }

  const MONTH_SHORT_NAMES = localMonthNames('short', true);

  // Nav label + bucket keys/labels for the "Activity over time" chart, one
  // per period mode: days in the viewed month, months in the viewed year,
  // or every year that has at least one Done entry (global scope only).
  function getStatsTimeAxis(periodMode, scopeRoute) {
    if (periodMode === 'month') {
      const daysInMonth = new Date(statsViewYear, statsViewMonth + 1, 0).getDate();
      const keys = Array.from({ length: daysInMonth }, (_, d) =>
        `${statsViewYear}-${String(statsViewMonth + 1).padStart(2, '0')}-${String(d + 1).padStart(2, '0')}`);
      return { navLabel: `${MONTH_SHORT_NAMES[statsViewMonth]} ${statsViewYear}`, keys, labels: keys.map(k => k.slice(8)) };
    }
    if (periodMode === 'year') {
      const keys = MONTH_SHORT_NAMES.map((_, m) => `${statsViewYear}-${String(m + 1).padStart(2, '0')}`);
      return { navLabel: String(statsViewYear), keys, labels: MONTH_SHORT_NAMES };
    }
    // 'all' — one bucket per year that actually has data, chronological, no nav.
    const years = [...new Set(getLogbookEntriesForScope(scopeRoute)
      .filter(e => e.label === 'done' && e.date)
      .map(e => e.date.slice(0, 4)))].sort();
    const keys = years.length ? years : [String(new Date().getFullYear())];
    return { navLabel: null, keys, labels: keys };
  }

  // Stacked by activity category so the total bar height still reads as
  // "distance that period" while each color-coded segment shows the activity mix.
  function renderMonthlyChart() {
    if (statsMonthlyChart) { statsMonthlyChart.destroy(); statsMonthlyChart = null; }

    const periodMode = getStatsPeriodMode();
    const scopeRoute = getScopedRoute();
    const axis = getStatsTimeAxis(periodMode, scopeRoute);
    document.getElementById('stats-time-label').textContent = axis.navLabel || '';
    document.getElementById('stats-time-nav').style.display = axis.navLabel ? '' : 'none';

    const canvas = document.getElementById('stats-monthly-chart');
    if (!canvas) return;

    const isImperial = units === 'imperial';
    const dFactor  = isImperial ? KM_TO_MI : 1;
    const distUnit = isImperial ? 'mi' : 'km';

    const buckets = computeTimeSeriesData(periodMode, scopeRoute);

    const catKeys = Object.keys(CATEGORIES).concat('unknown')
      .filter(catKey => axis.keys.some(key => (buckets[key]?.byCategory[catKey] || 0) > 0));

    const datasets = catKeys.map(catKey => ({
      label: catKey === 'unknown' ? 'Other' : getCategoryName(catKey),
      data: axis.keys.map(key => parseFloat(((buckets[key]?.byCategory[catKey] || 0) * dFactor).toFixed(1))),
      backgroundColor: STATS_CATEGORY_COLOR[catKey],
      borderRadius: 4,
      maxBarThickness: 24,
    }));

    statsMonthlyChart = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: { labels: axis.labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            display: datasets.length > 1,
            position: 'bottom',
            labels: { color: '#94a3b8', boxWidth: 10, font: { size: 11 } },
          },
          tooltip: {
            callbacks: { label: item => `${item.dataset.label}: ${item.raw} ${distUnit}` },
            backgroundColor: 'rgba(15,23,42,0.85)',
            titleColor: '#94a3b8',
            bodyColor: '#f1f5f9',
            padding: 10,
            cornerRadius: 6,
          },
        },
        scales: {
          x: { stacked: true, ticks: { color: '#64748b' }, grid: { display: false } },
          y: {
            stacked: true,
            title: { display: true, text: `Distance (${distUnit})`, color: '#64748b', font: { size: 11 } },
            ticks: { color: '#64748b' },
            grid: { color: 'rgba(100,116,139,0.1)' },
            beginAtZero: true,
          },
        },
      },
    });
  }

  // Per-route progress, bucketed at the same granularity as the global
  // "Activity over time" chart (days/months/years for Month/Year/All) — one
  // bar per bucket, averaging duration/speed across attempts that share it.
  function renderProgressChart(route) {
    if (statsProgressChart) { statsProgressChart.destroy(); statsProgressChart = null; }
    const canvas = document.getElementById('stats-progress-chart');
    if (!canvas) return;

    const periodMode = getStatsPeriodMode();
    const axis = getStatsTimeAxis(periodMode, route);
    document.getElementById('stats-progress-time-label').textContent = axis.navLabel || '';
    document.getElementById('stats-progress-time-nav').style.display = axis.navLabel ? '' : 'none';

    const isImperial = units === 'imperial';
    const stats = getRouteSearchStats(route);
    const distanceKm = stats ? stats.distance : null;

    const attempts = getRouteLogbook(route)
      .filter(e => getLogbookEntryLabel(e) === 'done' && e.date)
      .map(e => {
        const durationSec = e.durationSec != null ? e.durationSec : stats?.durationSec;
        const speedKmh = durationSec && distanceKm ? (distanceKm / durationSec) * 3600 : null;
        return { date: e.date, durationSec, speedKmh };
      })
      .filter(a => a.durationSec != null);

    const emptyMsg = document.getElementById('stats-progress-empty');
    if (!attempts.length) {
      canvas.style.display = 'none';
      emptyMsg.style.display = '';
      return;
    }
    canvas.style.display = '';
    emptyMsg.style.display = 'none';

    const isDuration = statsProgressMetric === 'duration';
    const bucketKeyFor = date => periodMode === 'month' ? date.slice(0, 10) : periodMode === 'year' ? date.slice(0, 7) : date.slice(0, 4);

    // Speed is always averaged per bucket (summing speeds is meaningless).
    // Duration is the total time spent — summed — in Year/All views, where a
    // bucket spans a month or a year; in Month view each bucket is a single
    // day, so it stays averaged across same-day attempts.
    const sumDuration = isDuration && periodMode !== 'month';
    const buckets = {}; // bucketKey -> { total, count }
    attempts.forEach(a => {
      const key = bucketKeyFor(a.date);
      const val = isDuration ? a.durationSec : a.speedKmh;
      if (val == null) return;
      const b = buckets[key] || (buckets[key] = { total: 0, count: 0 });
      b.total += val;
      b.count++;
    });

    const unitLabel = isDuration ? 'min' : (isImperial ? 'mph' : 'km/h');
    const values = axis.keys.map(key => {
      const b = buckets[key];
      if (!b) return null;
      const val = sumDuration ? b.total : b.total / b.count;
      return isDuration
        ? parseFloat((val / 60).toFixed(1))
        : parseFloat(((isImperial ? val * KM_TO_MI : val)).toFixed(1));
    });

    statsProgressChart = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: axis.labels,
        datasets: [{
          data: values,
          backgroundColor: '#3987e5',
          borderRadius: 4,
          maxBarThickness: periodMode === 'month' ? 16 : 32,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: { label: item => `${item.raw} ${unitLabel}` },
            backgroundColor: 'rgba(15,23,42,0.85)',
            titleColor: '#94a3b8',
            bodyColor: '#f1f5f9',
            padding: 10,
            cornerRadius: 6,
          },
        },
        scales: {
          x: { ticks: { color: '#64748b' }, grid: { display: false } },
          y: {
            title: { display: true, text: isDuration ? `${sumDuration ? 'Total' : ''} Duration (${unitLabel})`.trim() : `Avg speed (${unitLabel})`, color: '#64748b', font: { size: 11 } },
            ticks: { color: '#64748b' },
            grid: { color: 'rgba(100,116,139,0.1)' },
            beginAtZero: true,
          },
        },
      },
    });
  }

  function renderMostRepeatedList(data) {
    const list = document.getElementById('stats-most-repeated-list');
    const rows = Object.entries(data.byRoute)
      .map(([routeId, r]) => ({ routeId, ...r }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    if (!rows.length) {
      list.innerHTML = '<p class="privacy-zones-empty">No completed routes logged yet.</p>';
      return;
    }

    list.innerHTML = rows.map((r, i) => `
      <div class="stats-repeated-entry" data-route-id="${r.routeId}">
        <span class="stats-repeated-rank">#${i + 1}</span>
        <span class="stats-repeated-name">${escapeHtml(r.routeName || 'Untitled route')}</span>
        <span class="stats-repeated-count">×${r.count}</span>
      </div>`).join('');
    list.querySelectorAll('.stats-repeated-entry').forEach(el => {
      el.addEventListener('click', () => jumpToRoute(el.dataset.routeId));
    });
  }

  // ── Share via GitHub Gist ─────────────────────────────────────────────────────

  const PAT_KEY = 'gpxlib-gist-token';
  // By default the token lives in sessionStorage (gone when the tab closes), which limits
  // what a script-injection bug could steal. "Remember on this device" opts into
  // localStorage, which scheduled auto-backups need to keep working across visits.
  const PAT_REMEMBER_KEY = 'gpxlib-remember-token';
  function isPatRemembered() {
    return localStorage.getItem(PAT_REMEMBER_KEY) === '1' || localStorage.getItem(PAT_KEY) !== null;
  }
  function getPat()    { return sessionStorage.getItem(PAT_KEY) || localStorage.getItem(PAT_KEY) || null; }
  function setPat(tok, remember = isPatRemembered()) {
    const t = tok.trim();
    sessionStorage.removeItem(PAT_KEY);
    localStorage.removeItem(PAT_KEY);
    if (remember) { localStorage.setItem(PAT_KEY, t); localStorage.setItem(PAT_REMEMBER_KEY, '1'); }
    else          { sessionStorage.setItem(PAT_KEY, t); localStorage.removeItem(PAT_REMEMBER_KEY); }
  }
  function clearPat()  { sessionStorage.removeItem(PAT_KEY); localStorage.removeItem(PAT_KEY); }

  // Scopes of a classic token (ghp_…), from X-OAuth-Scopes. Fine-grained tokens
  // (github_pat_…) don't send that header at all, so null = "can't tell, don't block";
  // a missing permission then shows up as an error from the actual request.
  function classicTokenScopes(resp) {
    const header = resp.headers.get('X-OAuth-Scopes');
    return header === null ? null : header.split(',').map(s => s.trim());
  }

  async function validatePat(pat) {
    const resp = await fetch('https://api.github.com/user', {
      headers: { Authorization: 'token ' + pat, Accept: 'application/vnd.github+json' },
    });
    if (resp.status === 401) throw new Error('Invalid token — authentication failed.');
    if (!resp.ok) throw new Error('GitHub API error (' + resp.status + ')');
    const scopes = classicTokenScopes(resp);
    if (scopes && !scopes.includes('gist')) throw new Error('Token missing "gist" scope. Create a token with the gist scope enabled.');
  }

  async function createGist(gpxText, routeName) {
    const pat = getPat();
    if (!pat) throw new Error('no_pat');
    const resp = await fetch('https://api.github.com/gists', {
      method: 'POST',
      headers: {
        Authorization: 'token ' + pat,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: routeName || 'Shared GPX route',
        public: true,
        files: { 'route.gpx': { content: gpxText } },
      }),
    });
    if (resp.status === 401) throw new Error('token_rejected');
    if (!resp.ok) throw new Error('Gist creation failed (' + resp.status + ')');
    const data   = await resp.json();
    const rawUrl = data.files?.['route.gpx']?.raw_url || null;
    return { id: data.id, rawUrl };
  }

  // ── Download ──────────────────────────────────────────────────────────────────

  function downloadGpx(gpxText, suffix) {
    const route = savedRoutes.find(r => r.id === activeRouteId)
               || uploadedRoutes.find(r => r.id === activeRouteId);
    downloadGpxForRoute(route, gpxText, suffix);
  }

  function downloadGpxForRoute(route, gpxText, suffix) {
    const baseName = (route?.name || 'track').replace(/[^a-z0-9_\-]/gi, '_');
    const filename = suffix ? `${baseName}_${suffix}.gpx` : `${baseName}.gpx`;
    const blob = new Blob([gpxText], { type: 'application/gpx+xml' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = filename;
    document.body.appendChild(a); // detached anchors are unreliable in Firefox/Safari
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000); // revoking immediately can cancel the download
  }

  // ── Bulk export GPX ──────────────────────────────────────────────────────────

  function startBulkExport() {
    bulkExportMode = true;
    bulkExportSelection.clear();
    renderCollectionsSelect();
    document.getElementById('library-header').style.display   = 'none';
    document.getElementById('bulk-export-bar').style.display   = '';
    updateBulkExportBar();
    renderFileTree();
  }

  function cancelBulkExport() {
    closeManageSets();
    bulkExportMode = false;
    bulkExportSelection.clear();
    document.getElementById('library-header').style.display   = '';
    document.getElementById('bulk-export-bar').style.display   = 'none';
    renderFileTree();
  }

  function toggleBulkExportSelection(routeId, li, cb) {
    const id = String(routeId);
    if (bulkExportSelection.has(id)) {
      bulkExportSelection.delete(id);
      li.classList.remove('bulk-selected');
      if (cb) cb.checked = false;
    } else {
      bulkExportSelection.add(id);
      li.classList.add('bulk-selected');
      if (cb) cb.checked = true;
    }
    if (!cb) {
      const boxEl = li.querySelector('.route-select-cb');
      if (boxEl) boxEl.checked = bulkExportSelection.has(id);
    }
    updateBulkExportBar();
  }

  function updateBulkExportBar() {
    const count = bulkExportSelection.size;
    const label = document.getElementById('bulk-export-count');
    if (label) label.textContent = count === 1 ? '1 route selected' : `${count} routes selected`;
    const dlBtn = document.getElementById('btn-bulk-export-download');
    if (dlBtn) dlBtn.disabled = count === 0;
    const saveSetBtn = document.getElementById('btn-bulk-collection-save');
    if (saveSetBtn) saveSetBtn.disabled = count === 0;
    const mapBtn = document.getElementById('btn-bulk-show-map');
    if (mapBtn) mapBtn.disabled = count === 0;
    const selectAllCb = document.getElementById('bulk-export-select-all');
    if (selectAllCb) {
      const totalVisible = document.querySelectorAll('#file-tree .route-item').length;
      selectAllCb.checked = totalVisible > 0 && count === totalVisible;
    }
  }

  function bulkExportSelectAll(checked) {
    const visibleIds = Array.from(document.querySelectorAll('#file-tree .route-item')).map(li => li.dataset.id);
    if (checked) {
      visibleIds.forEach(id => bulkExportSelection.add(id));
    } else {
      visibleIds.forEach(id => bulkExportSelection.delete(id));
    }
    renderFileTree();
    updateBulkExportBar();
  }

  async function resolveRouteGpxText(route) {
    if (route.gpxText) return route.gpxText;
    const resp = await fetch(route.file);
    if (!resp.ok) throw new Error('Failed to load ' + route.file);
    return resp.text();
  }

  // ── Multi-route view: collections, merge, compare ─────────────────────────────

  const COLLECTIONS_KEY = 'gpxlib-collections';
  function getCollections() {
    try { return JSON.parse(localStorage.getItem(COLLECTIONS_KEY) || '[]'); } catch (_) { return []; }
  }
  function setCollections(list) { localStorage.setItem(COLLECTIONS_KEY, JSON.stringify(list)); }

  // Drops the given route uids from every set; a set left with no routes is removed too.
  function removeUidsFromCollections(uids) {
    const gone = new Set(uids);
    const before = getCollections();
    const after = before
      .map(c => ({ ...c, uids: c.uids.filter(u => !gone.has(u)) }))
      .filter(c => c.uids.length > 0);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    setCollections(after);
  }

  // Removes uids that no longer correspond to a saved route (call only once savedRoutes is freshly loaded).
  function pruneCollections() {
    const live = new Set(savedRoutes.map(r => r.uid).filter(Boolean));
    const stale = new Set();
    getCollections().forEach(c => c.uids.forEach(u => { if (!live.has(u)) stale.add(u); }));
    if (stale.size) removeUidsFromCollections([...stale]);
  }

  function renderCollectionsSelect() {
    const sel = document.getElementById('bulk-collections-select');
    if (!sel) return;
    const list = getCollections();
    sel.innerHTML = '<option value="">Sets…</option>' +
      list.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)} (${c.uids.length})</option>`).join('');
    sel.disabled = list.length === 0;
    if (!bulkExportMode) renderFileTree(); // the My Sets folder in the tree mirrors the saved sets
    document.getElementById('btn-bulk-collection-delete').disabled = true;
  }

  function applyCollectionToSelection(id) {
    const col = getCollections().find(c => c.id === id);
    if (!col) return;
    bulkExportSelection.clear();
    let missing = 0;
    col.uids.forEach(uid => {
      const route = savedRoutes.find(r => r.uid === uid);
      if (route) bulkExportSelection.add(String(route.id)); else missing++;
    });
    renderFileTree();
    updateBulkExportBar();
    if (missing) showShareToast(`${missing} route${missing !== 1 ? 's' : ''} in this set no longer exist.`);
  }

  // Routes saved during this session don't carry their stored uid in memory yet.
  async function ensureSavedUids() {
    if (!savedRoutes.some(r => !r.uid)) return;
    try {
      const stored = new Map((await Storage.getAllRoutes()).map(r => [r.id, r.uid]));
      savedRoutes.forEach(r => { if (!r.uid && stored.has(r.id)) r.uid = stored.get(r.id); });
    } catch (_) {}
  }

  // uids of the selected routes that live in My Library (uploads can't be in a set), plus how many were skipped.
  async function selectedUidsForSet() {
    await ensureSavedUids();
    const ids = Array.from(bulkExportSelection);
    const uids = [];
    ids.forEach(id => {
      const r = savedRoutes.find(x => String(x.id) === id);
      if (r && r.uid) uids.push(r.uid);
    });
    return { uids, skipped: ids.length - uids.length };
  }

  async function saveUidsAsCollection(uids, skipped) {
    if (!uids.length) { showShareToast('Only routes saved to My Library can be added to a set.'); return; }
    const name = await Util.promptText('Save these routes as a set', '', 'Save set');
    if (!name) return;
    const list = getCollections();
    list.push({ id: 'c' + Date.now().toString(36), name, uids });
    setCollections(list);
    renderCollectionsSelect();
    showShareToast(`Saved set "${name}"` + (skipped ? ` (${skipped} unsaved upload${skipped !== 1 ? 's' : ''} skipped)` : '.'));
  }

  // From the map legend: the shown routes already carry their uids.
  async function saveSelectionAsCollection(items) {
    await ensureSavedUids();
    const uids = items.map(it => it.uid).filter(Boolean);
    return saveUidsAsCollection(uids, items.length - uids.length);
  }

  // From the selection bar: save whatever is ticked, no need to open the map first.
  async function saveTickedRoutesAsCollection() {
    if (!bulkExportSelection.size) return;
    const { uids, skipped } = await selectedUidsForSet();
    return saveUidsAsCollection(uids, skipped);
  }

  // ── Manage sets dialog ───────────────────────────────────────────────────────

  function closeManageSets() {
    document.getElementById('manage-sets-modal')?.remove();
  }

  function openManageSets() {
    closeManageSets();
    const overlay = document.createElement('div');
    overlay.id = 'manage-sets-modal';
    overlay.className = 'share-overlay';
    overlay.innerHTML =
      '<div class="share-dialog manage-sets-dialog" role="dialog" aria-modal="true" aria-labelledby="manage-sets-title">' +
      '<div class="share-dialog-header"><h3 id="manage-sets-title">Manage sets</h3>' +
      '<button type="button" class="share-close-btn" aria-label="Close">✕</button></div>' +
      '<p class="share-dialog-hint">A set is a named group of routes from My Library. ' +
      '<strong>Update</strong> replaces a set\'s routes with the ones currently ticked in the list.</p>' +
      '<div class="manage-sets-list"></div></div>';
    document.body.appendChild(overlay);
    overlay.querySelector('.share-close-btn').onclick = closeManageSets;
    overlay.addEventListener('click', e => { if (e.target === overlay) closeManageSets(); });
    renderManageSets();
  }

  function renderManageSets() {
    const box = document.querySelector('#manage-sets-modal .manage-sets-list');
    if (!box) return;
    const sets = getCollections();
    if (!sets.length) {
      box.innerHTML = '<p class="privacy-zones-empty">No sets yet. Tick some routes and use the "save as set" button.</p>';
      return;
    }
    const svg = d => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    const ICON_RENAME = svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>');
    const ICON_UPDATE = svg('<polyline points="23 4 23 10 17 10"/><path d="M20.5 15a9 9 0 1 1-2.1-9.4L23 10"/>');
    box.innerHTML = sets.map(c => {
      const names = c.uids.map(uid => {
        const r = savedRoutes.find(x => x.uid === uid);
        return r ? `<li>${escapeHtml(r.name || 'Untitled route')}</li>` : '<li class="manage-sets-missing">Route no longer in library</li>';
      }).join('');
      return `<div class="manage-sets-item" data-id="${escapeHtml(c.id)}">
        <div class="privacy-zone-item">
          <span class="privacy-zone-name"><strong>${escapeHtml(c.name)}</strong> <span class="manage-sets-count">${c.uids.length} route${c.uids.length !== 1 ? 's' : ''}</span></span>
          <button type="button" class="privacy-zone-edit manage-sets-rename" title="Rename" aria-label="Rename set">${ICON_RENAME}</button>
          <button type="button" class="privacy-zone-edit manage-sets-update" title="Replace this set's routes with the ticked ones" aria-label="Update set with ticked routes">${ICON_UPDATE}</button>
          <button type="button" class="privacy-zone-remove manage-sets-delete" title="Delete set" aria-label="Delete set">${SVG_TRASH}</button>
        </div>
        <details class="manage-sets-routes"><summary>Show routes</summary><ul>${names}</ul></details>
      </div>`;
    }).join('');

    box.querySelectorAll('.manage-sets-item').forEach(item => {
      const id = item.dataset.id;
      item.querySelector('.manage-sets-rename').addEventListener('click', async () => {
        const col = getCollections().find(c => c.id === id);
        const name = col && await Util.promptText('Rename set', col.name, 'Rename');
        if (!name) return;
        setCollections(getCollections().map(c => c.id === id ? { ...c, name } : c));
        renderManageSets(); renderCollectionsSelect();
      });
      item.querySelector('.manage-sets-update').addEventListener('click', async () => {
        if (!bulkExportSelection.size) { showShareToast('Tick the routes you want in this set first.'); return; }
        const { uids, skipped } = await selectedUidsForSet();
        if (!uids.length) { showShareToast('Only routes saved to My Library can be added to a set.'); return; }
        setCollections(getCollections().map(c => c.id === id ? { ...c, uids } : c));
        renderManageSets(); renderCollectionsSelect();
        showShareToast(`Set updated (${uids.length} route${uids.length !== 1 ? 's' : ''}` + (skipped ? `, ${skipped} unsaved skipped` : '') + ').');
      });
      armDeleteBtn(item.querySelector('.manage-sets-delete'), () => {
        setCollections(getCollections().filter(c => c.id !== id));
        renderManageSets(); renderCollectionsSelect();
      });
    });
  }


  async function mergeSelectedRoutes(items) {
    if (items.length < 2) { showShareToast('Show at least two routes to merge them.'); return; }
    const defaultName = 'Merged: ' + items.map(it => it.name || 'Untitled').join(' + ').slice(0, 90);
    const name = await Util.promptText('Merge into one new route', defaultName, 'Merge & save');
    if (!name) return;
    await saveCreatedTrack({ name, gpxText: buildMergedGpx(items, name) });
    showShareToast(`Created "${name}" in My Library.`);
  }

  function multiRouteCompareColumns() {
    return [
      { label: 'Distance',   get: it => fmtDist(it.distanceKm) },
      { label: 'Elev. gain', get: it => '+' + fmtElev(it.gainM) },
      { label: 'Max elev.',  get: it => it.stats.maxElevation != null ? fmtElev(it.stats.maxElevation) : '—' },
      { label: 'Avg grade',  get: it => it.stats.avgUphillGradient != null ? it.stats.avgUphillGradient.toFixed(1) + '%' : '—' },
      { label: 'Duration',   get: it => it.stats.totalTime ? GPXParser.formatDuration(it.stats.totalTime) : '—' },
      { label: 'Avg speed',  get: it => it.stats.avgSpeed != null ? fmtSpeed(it.stats.avgSpeed) : '—' },
      { label: 'Difficulty', get: it => it.difficulty ? it.difficulty.charAt(0).toUpperCase() + it.difficulty.slice(1) : '—' },
    ];
  }

  async function showSelectedRoutesOnMap() {
    return showRoutesOnMap(Array.from(bulkExportSelection));
  }

  // ids: route ids (as strings) to draw together on the map, one colour each
  async function showRoutesOnMap(ids) {
    if (!ids.length) return;
    const all = [...savedRoutes, ...uploadedRoutes];
    const items = [];
    await ensureSavedUids();
    for (const id of ids) {
      const route = all.find(r => String(r.id) === id);
      if (!route) continue;
      try {
        const parsed = route._parsed || (route._parsed = GPXParser.parse(await resolveRouteGpxText(route)));
        if (parsed.points.length < 2) continue;
        let difficulty = null;
        try { difficulty = calcDifficulty(parsed.stats, route.activity || null); } catch (_) {}
        items.push({
          name: route.name || parsed.metadata.name,
          uid: route.source === 'saved' ? route.uid : null,
          points: parsed.points,
          stats: parsed.stats,
          profile: GPXParser.buildElevationProfile(parsed.points, parsed.stats, 300),
          distanceKm: parsed.stats.totalDistance || 0,
          gainM: parsed.stats.elevationGain || 0,
          difficulty,
        });
      } catch (err) {
        console.error('Could not load route for map', route.name, err);
      }
    }
    if (!items.length) { showShareToast('None of the selected routes could be displayed.'); return; }

    if (bulkExportMode) cancelBulkExport();
    if (overviewMode) exitOverview();
    if (trackCreatorActive) exitTrackCreatorMode();
    View3D.hide();
    activeRouteId = null;
    document.querySelectorAll('.route-item').forEach(el => el.classList.remove('active'));
    showRouteView();
    const imperial = units === 'imperial';
    MultiRoute.show(items, {
      formatSummary: vis => {
        if (!vis.length) return 'No routes shown';
        const km = vis.reduce((t, r) => t + r.distanceKm, 0);
        const up = vis.reduce((t, r) => t + r.gainM, 0);
        return `${vis.length} route${vis.length !== 1 ? 's' : ''} · ${fmtDist(km)} · +${fmtElev(up)}`;
      },
      distFactor: imperial ? KM_TO_MI : 1, distLabel: imperial ? 'mi' : 'km',
      elevFactor: imperial ? M_TO_FT : 1,  elevLabel: imperial ? 'ft' : 'm',
      columns: multiRouteCompareColumns(),
      onMerge: mergeSelectedRoutes,
      onSaveCollection: saveSelectionAsCollection,
    });
  }

  async function exportSelectedRoutesAsGpx() {
    const ids = Array.from(bulkExportSelection);
    if (!ids.length) return;
    const all = [...savedRoutes, ...uploadedRoutes];
    const routes = ids.map(id => all.find(r => String(r.id) === id)).filter(Boolean);
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      try {
        const gpxText = await resolveRouteGpxText(route);
        downloadGpxForRoute(route, gpxText);
      } catch (err) {
        console.error('Bulk export failed for', route.name, err);
      }
      if (i < routes.length - 1) await new Promise(r => setTimeout(r, 600));
    }
    cancelBulkExport();
  }

  // ── Share trim picker ────────────────────────────────────────────────────────

  let trimMap           = null;
  let trimStartMarker   = null;
  let trimEndMarker     = null;
  let trimGrayStart     = null;
  let trimGrayEnd       = null;
  let trimActiveLine    = null;
  let trimTrackPoints   = [];
  let trimStartIdx      = 0;
  let trimEndIdx        = 0;
  let trimPickerMode    = 'share'; // 'share' | 'edit'

  function parseTrackPoints(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const ns  = 'http://www.topografix.com/GPX/1/1';
    let els   = Array.from(doc.getElementsByTagNameNS(ns, 'trkpt'));
    if (!els.length) els = Array.from(doc.getElementsByTagName('trkpt'));
    return els.map(el => ({
      lat: parseFloat(el.getAttribute('lat')),
      lon: parseFloat(el.getAttribute('lon')),
    })).filter(p => isFinite(p.lat) && isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180); // same rule as GPXParser / trimGpxToRange
  }

  function _isInAnyZone(lat, lon, zones) {
    return zones.some(z => privacyHaversineKm(z.lat, z.lon, lat, lon) <= (z.radius || PRIVACY_RADIUS_DEFAULT));
  }

  // { startIdx, endIdx, allPrivate } — only the start and end are trimmed, never mid-route.
  function _findTrimPoints(trackPoints, zones) {
    return findPrivacyTrim(trackPoints, (lat, lon) => _isInAnyZone(lat, lon, zones));
  }

  // Asked when every track point is inside a privacy zone, so trimming would leave nothing.
  function _confirmShareAllPrivate(action) {
    return Util.confirmDialog(
      'This route is entirely inside a privacy zone',
      'Trimming the start and end would leave nothing to ' + action + '. ' +
      'Do you want to ' + action + ' the full route anyway, including the parts inside your privacy zones?',
      action === 'send' ? 'Send full route anyway' : 'Share full route anyway');
  }

  function _nearestTrackIdx(lat, lon, minIdx, maxIdx) {
    let best = minIdx, bestDist = Infinity;
    for (let i = minIdx; i <= maxIdx; i++) {
      const d = privacyHaversineKm(lat, lon, trimTrackPoints[i].lat, trimTrackPoints[i].lon);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  }

  function _updateTrimVisualization() {
    const n   = trimTrackPoints.length;
    const pts = p => [p.lat, p.lon];

    trimGrayStart .setLatLngs(trimStartIdx > 0      ? trimTrackPoints.slice(0, trimStartIdx + 1).map(pts) : []);
    trimActiveLine.setLatLngs(trimTrackPoints.slice(trimStartIdx, trimEndIdx + 1).map(pts));
    trimGrayEnd   .setLatLngs(trimEndIdx < n - 1    ? trimTrackPoints.slice(trimEndIdx).map(pts) : []);

    trimStartMarker.setLatLng([trimTrackPoints[trimStartIdx].lat, trimTrackPoints[trimStartIdx].lon]);
    trimEndMarker  .setLatLng([trimTrackPoints[trimEndIdx  ].lat, trimTrackPoints[trimEndIdx  ].lon]);

    const removed  = trimStartIdx + (n - 1 - trimEndIdx);
    const infoEl   = document.getElementById('share-trim-info');
    if (removed > 0) {
      infoEl.textContent = trimPickerMode === 'edit'
        ? `Trimming ${removed.toLocaleString(I18n.locale())} point${removed === 1 ? '' : 's'}`
        : `Hiding ${removed.toLocaleString(I18n.locale())} point${removed === 1 ? '' : 's'} near privacy zones`;
      infoEl.style.display = '';
    } else {
      infoEl.textContent = '';
      infoEl.style.display = 'none';
    }
  }


  function openShareTrimPicker(trackPoints, startIdx, endIdx, mode = 'share') {
    trimPickerMode  = mode;
    trimTrackPoints = trackPoints;
    trimStartIdx    = startIdx;
    trimEndIdx      = endIdx;

    const isEdit = mode === 'edit';
    document.querySelector('.share-trim-title').textContent =
      isEdit ? 'Edit start/end points' : 'Choose what to share';
    document.getElementById('share-trim-confirm').textContent =
      isEdit ? 'Apply trim' : 'Share trimmed';
    document.getElementById('share-trim-full').style.display =
      isEdit ? 'none' : '';
    document.getElementById('share-trim-info').style.display = 'none';

    document.getElementById('share-trim-overlay').style.display = 'flex';

    const mapEl = document.getElementById('share-trim-map');
    trimMap = L.map(mapEl, { zoomControl: true });
    addLightGrayBasemap(trimMap);

    for (const z of getPrivacyZones()) {
      L.circle([z.lat, z.lon], {
        radius: (z.radius || PRIVACY_RADIUS_DEFAULT) * 1000,
        color: '#f59e0b', fillColor: '#f59e0b',
        fillOpacity: 0.12, weight: 2, dashArray: '6 4', interactive: false,
      }).addTo(trimMap);
    }

    trimGrayStart  = L.polyline([], { color: '#94a3b8', weight: 3, opacity: 0.45 }).addTo(trimMap);
    trimGrayEnd    = L.polyline([], { color: '#94a3b8', weight: 3, opacity: 0.45 }).addTo(trimMap);
    trimActiveLine = L.polyline([], { color: '#3b82f6', weight: 3 }).addTo(trimMap);

    const startIcon = L.divIcon({
      className: '', iconSize: [18, 18], iconAnchor: [9, 9],
      html: '<div class="trim-marker trim-marker-start"></div>',
    });
    const endIcon = L.divIcon({
      className: '', iconSize: [18, 18], iconAnchor: [9, 9],
      html: '<div class="trim-marker trim-marker-end"></div>',
    });

    trimStartMarker = L.marker([trackPoints[startIdx].lat, trackPoints[startIdx].lon], {
      icon: startIcon, draggable: true,
    }).addTo(trimMap);
    trimEndMarker = L.marker([trackPoints[endIdx].lat, trackPoints[endIdx].lon], {
      icon: endIcon, draggable: true,
    }).addTo(trimMap);

    trimStartMarker.on('dragend', e => {
      const { lat, lng } = e.target.getLatLng();
      trimStartIdx = _nearestTrackIdx(lat, lng, 0, Math.max(0, trimEndIdx - 1));
      _updateTrimVisualization();
    });
    trimEndMarker.on('dragend', e => {
      const { lat, lng } = e.target.getLatLng();
      trimEndIdx = _nearestTrackIdx(lat, lng, Math.min(trimTrackPoints.length - 1, trimStartIdx + 1), trimTrackPoints.length - 1);
      _updateTrimVisualization();
    });

    _updateTrimVisualization();

    const allCoords = trackPoints.map(p => [p.lat, p.lon]);
    trimMap.fitBounds(L.latLngBounds(allCoords), { padding: [30, 30] });
  }

  function closeShareTrimPicker() {
    if (trimMap) { trimMap.remove(); trimMap = null; }
    trimStartMarker = null; trimEndMarker = null;
    trimGrayStart = null; trimGrayEnd = null; trimActiveLine = null;
    trimTrackPoints = []; trimStartIdx = 0; trimEndIdx = 0;
    document.getElementById('share-trim-overlay').style.display = 'none';
  }

  async function confirmShareTrim() {
    const trimmed = trimGpxToRange(currentGpxText, trimStartIdx, trimEndIdx);
    closeShareTrimPicker();
    if (trimPickerMode === 'edit') {
      await applyRouteTrim(trimmed);
    } else {
      await doShare(trimmed);
    }
  }

  async function applyRouteTrim(trimmedGpxText) {
    const route = savedRoutes.find(r => r.id === activeRouteId)
                || uploadedRoutes.find(r => r.id === activeRouteId);
    if (!route) return;

    route.gpxText  = trimmedGpxText;
    route._parsed  = null;
    currentGpxText = trimmedGpxText;

    if (route.source === 'saved') {
      try {
        await Storage.saveRoute({ ...route });
        const idx = savedRoutes.findIndex(r => r.id === activeRouteId);
        if (idx >= 0) savedRoutes[idx] = route;
        refreshLibraryDate();
      } catch (err) {
        showShareToast('Could not save: ' + err.message);
        return;
      }
    } else {
      const idx = uploadedRoutes.findIndex(r => r.id === activeRouteId);
      if (idx >= 0) uploadedRoutes[idx] = route;
    }

    const parsed   = GPXParser.parse(trimmedGpxText);
    currentPoints  = parsed.points;
    currentWaypoints = parsed.waypoints;
    renderStats(parsed.metadata, parsed.stats);
    MapManager.showRoute(parsed.points, parsed.stats, parsed.waypoints);

    backupNeeded = true;
    scheduleBackup();
    showShareToast('Route trimmed.');
  }

  function openTrimPickerForEdit() {
    if (!currentGpxText) return;
    const trackPoints = parseTrackPoints(currentGpxText);
    if (!trackPoints.length) return;
    openShareTrimPicker(trackPoints, 0, trackPoints.length - 1, 'edit');
  }


  async function applyRouteReversal() {
    const route = savedRoutes.find(r => r.id === activeRouteId)
                || uploadedRoutes.find(r => r.id === activeRouteId);
    if (!route || !currentGpxText) return;

    const reversed = reverseGpxTrack(currentGpxText);
    route.gpxText  = reversed;
    route._parsed  = null;
    route.reversed = !route.reversed;
    currentGpxText = reversed;

    if (route.source === 'saved') {
      try {
        await Storage.saveRoute({ ...route });
        const idx = savedRoutes.findIndex(r => r.id === activeRouteId);
        if (idx >= 0) savedRoutes[idx] = route;
        refreshLibraryDate();
      } catch (err) {
        showShareToast('Could not save: ' + err.message);
        return;
      }
    } else {
      const idx = uploadedRoutes.findIndex(r => r.id === activeRouteId);
      if (idx >= 0) uploadedRoutes[idx] = route;
    }

    const parsed  = GPXParser.parse(reversed);
    currentPoints = parsed.points;
    currentWaypoints = parsed.waypoints;
    renderStats(parsed.metadata, parsed.stats);
    MapManager.showRoute(parsed.points, parsed.stats, parsed.waypoints);
    setReversedBadge(!!route.reversed);

    backupNeeded = true;
    scheduleBackup();
    showShareToast(route.reversed ? 'Route reversed.' : 'Route restored to original direction.');
  }

  // ── Waypoints (route-scoped key points: add / edit / remove) ───────────────────

  // Applies the full desired waypoint list to the active route's GPX, re-parses,
  // re-renders map + chart, and persists — used for add, edit, and remove alike.
  async function applyWaypointChanges(newWaypoints) {
    const route = savedRoutes.find(r => r.id === activeRouteId)
                || uploadedRoutes.find(r => r.id === activeRouteId);
    if (!route || !currentGpxText) return;

    const patched  = patchGpxWaypoints(currentGpxText, newWaypoints);
    route.gpxText  = patched;
    route._parsed  = null;
    currentGpxText = patched;

    if (route.source === 'saved') {
      try {
        await Storage.saveRoute({ ...route });
        const idx = savedRoutes.findIndex(r => r.id === activeRouteId);
        if (idx >= 0) savedRoutes[idx] = route;
        refreshLibraryDate();
      } catch (err) {
        showShareToast('Could not save: ' + err.message);
        return;
      }
    } else {
      const idx = uploadedRoutes.findIndex(r => r.id === activeRouteId);
      if (idx >= 0) uploadedRoutes[idx] = route;
    }

    const parsed     = GPXParser.parse(patched);
    currentPoints     = parsed.points;
    currentWaypoints  = parsed.waypoints;
    MapManager.showRoute(parsed.points, parsed.stats, parsed.waypoints);
    renderElevationChart(parsed.points, parsed.stats, parsed.waypoints);
    updateWaypointsBadge(route);

    backupNeeded = true;
    scheduleBackup();
  }

  function updateWaypointsBadge(route) {
    const badge = document.getElementById('waypoints-badge');
    if (!badge) return;
    const count = currentWaypoints.length;
    if (count > 0) {
      badge.textContent = String(count);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }

  function enterWaypointAddMode() {
    if (waypointAddModeActive) return;
    if (trackCreatorActive) exitTrackCreatorMode();
    if (placeAddModeActive) exitPlaceAddMode();
    const queryBtn = document.getElementById('btn-query');
    if (queryBtn && queryBtn.classList.contains('active')) {
      queryBtn.classList.remove('active');
      MapManager.setQueryMode(false);
    }
    waypointAddModeActive = true;
    document.getElementById('waypoints-modal').style.display = 'none';
    document.getElementById('waypoint-add-hint').style.display = 'flex';
    MapManager.setWaypointAddMode(true, (latlng) => handleWaypointMapClick(latlng));
  }

  function exitWaypointAddMode() {
    if (!waypointAddModeActive) return;
    waypointAddModeActive = false;
    MapManager.setWaypointAddMode(false);
    document.getElementById('waypoint-add-hint').style.display = 'none';
  }

  function handleWaypointMapClick(latlng) {
    exitWaypointAddMode();
    editingWaypointIndex = null;
    waypointPending = { lat: latlng.lat, lon: latlng.lng, ele: null, name: '', desc: '' };
    document.getElementById('waypoints-modal').style.display = 'flex';
    showWaypointPending();
  }

  function openWaypointsModal() {
    if (!activeRouteId || !currentGpxText) return;
    waypointPending = null;
    editingWaypointIndex = null;
    document.getElementById('waypoints-error').textContent = '';
    hideWaypointPending();
    renderWaypointsList();
    document.getElementById('waypoints-modal').style.display = 'flex';
  }

  function closeWaypointsModal() {
    document.getElementById('waypoints-modal').style.display = 'none';
    waypointPending = null;
    editingWaypointIndex = null;
  }

  function renderWaypointsList() {
    const list = document.getElementById('waypoints-list');
    if (!currentWaypoints.length) {
      list.innerHTML = '<p class="privacy-zones-empty">No waypoints on this route yet.</p>';
      return;
    }
    list.innerHTML = currentWaypoints.map((wp, idx) => {
      return `<div class="privacy-zone-item">
        <span class="privacy-zone-icon">📍</span>
        <span class="privacy-zone-name">${escapeHtml(wp.name || 'Unnamed waypoint')}</span>
        <button class="privacy-zone-edit" data-idx="${idx}" title="Edit waypoint">✎</button>
        <button class="privacy-zone-remove" data-idx="${idx}" title="Remove waypoint">✕</button>
      </div>`;
    }).join('');
    list.querySelectorAll('.privacy-zone-remove').forEach(btn => {
      armDeleteBtn(btn, () => {
        const idx = Number(btn.dataset.idx);
        const newWaypoints = currentWaypoints.filter((_, i) => i !== idx);
        applyWaypointChanges(newWaypoints).then(() => {
          renderWaypointsList();
          showShareToast('Waypoint removed.');
        });
      });
    });
    list.querySelectorAll('.privacy-zone-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        const wp  = currentWaypoints[idx];
        if (!wp) return;
        editingWaypointIndex = idx;
        waypointPending = { ...wp };
        showWaypointPending();
      });
    });
  }

  function showWaypointPending() {
    document.getElementById('waypoint-pending-coords').textContent =
      `${waypointPending.lat.toFixed(5)}, ${waypointPending.lon.toFixed(5)}`;
    document.getElementById('waypoint-name-input').value  = waypointPending.name  || '';
    document.getElementById('waypoint-notes-input').value = waypointPending.desc || '';
    document.getElementById('waypoint-save-btn').textContent = editingWaypointIndex !== null ? 'Save changes' : 'Save waypoint';
    document.getElementById('waypoint-pending').style.display = 'flex';
  }

  function hideWaypointPending() {
    document.getElementById('waypoint-pending').style.display = 'none';
    waypointPending = null;
    editingWaypointIndex = null;
  }

  function handleWaypointComposerSave() {
    if (!waypointPending) return;
    const name = document.getElementById('waypoint-name-input').value.trim();
    const desc = document.getElementById('waypoint-notes-input').value.trim() || null;

    const wasEditing = editingWaypointIndex !== null;
    const newWaypoints = [...currentWaypoints];
    const entry = { ...waypointPending, name, desc };
    if (wasEditing) {
      newWaypoints[editingWaypointIndex] = entry;
    } else {
      newWaypoints.push(entry);
    }

    applyWaypointChanges(newWaypoints).then(() => {
      renderWaypointsList();
      hideWaypointPending();
      showShareToast(wasEditing ? 'Waypoint updated.' : 'Waypoint added.');
    });
  }

  function openReverseConfirm() {
    if (!currentGpxText) return;

    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';

    const box = document.createElement('div');
    box.className = 'confirm-box';

    const h3 = document.createElement('h3');
    h3.textContent = 'Reverse route';

    const p = document.createElement('p');
    p.textContent = "This will flip the direction of this route's track and overwrite it. This can't be undone.";

    const btns = document.createElement('div');
    btns.className = 'confirm-btns';

    const btnReverse = document.createElement('button');
    btnReverse.className = 'confirm-overwrite';
    btnReverse.textContent = 'Reverse & overwrite';

    const btnCancel = document.createElement('button');
    btnCancel.className = 'confirm-cancel';
    btnCancel.textContent = 'Cancel';

    btns.appendChild(btnReverse);
    btns.appendChild(btnCancel);
    box.appendChild(h3);
    box.appendChild(p);
    box.appendChild(btns);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    btnReverse.onclick = () => { overlay.remove(); applyRouteReversal(); };
    btnCancel.onclick  = () => overlay.remove();
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  }

  async function shareRoute() {
    if (!currentGpxText) return;
    if (!getPat()) { openPatModal(); return; }

    const zones = getPrivacyZones();
    if (zones.length > 0) {
      const trackPoints = parseTrackPoints(currentGpxText);
      if (trackPoints.length > 0) {
        const { startIdx, endIdx, allPrivate } = _findTrimPoints(trackPoints, zones);
        if (allPrivate) {
          if (await _confirmShareAllPrivate('share')) await doShare(currentGpxText, { full: true });
          return;
        }
        if (startIdx > 0 || endIdx < trackPoints.length - 1) {
          openShareTrimPicker(trackPoints, startIdx, endIdx);
          return;
        }
      }
    }
    await doShare(currentGpxText);
  }

  // full: true = the user explicitly chose to share everything, so no privacy filtering.
  async function doShare(gpxSource, { full = false } = {}) {
    const btn   = document.getElementById('btn-share-route');
    const label = document.getElementById('btn-share-label');
    btn.disabled = true;
    label.textContent = 'Sharing…';

    try {
      const origCount   = (currentGpxText.match(/<trkpt/g) || []).length;
      const sourceCount = (gpxSource.match(/<trkpt/g) || []).length;
      const zones       = full ? [] : getPrivacyZones();
      let wptRemoved    = 0;
      if (zones.length) {
        const stripped = stripPrivateExtras(gpxSource, (lat, lon) => _isInAnyZone(lat, lon, zones));
        gpxSource  = stripped.text;
        wptRemoved = stripped.waypointsRemoved;
      }
      const gpxToShare  = simplifyGpxForSharing(gpxSource);
      const finalCount  = (gpxToShare.match(/<trkpt/g) || []).length;
      const privRemoved = origCount - sourceCount;

      const msgs = [];
      if (privRemoved > 0)
        msgs.push(`${privRemoved} point${privRemoved === 1 ? '' : 's'} removed near privacy zones.`);
      if (wptRemoved > 0)
        msgs.push(`${wptRemoved} waypoint${wptRemoved === 1 ? '' : 's'} inside privacy zones hidden.`);
      if (sourceCount !== finalCount)
        msgs.push(`Track simplified from ${sourceCount.toLocaleString(I18n.locale())} to ${finalCount.toLocaleString(I18n.locale())} points for sharing.`);
      const simplifyInfo = msgs.length ? msgs.join(' ') : null;

      const routeName = document.getElementById('route-name').textContent || 'Shared Route';
      const { id }    = await createGist(gpxToShare, routeName);
      const shareUrl  = window.location.origin + window.location.pathname + '?gist=' + id;

      openShareModal(shareUrl, simplifyInfo);

    } catch (err) {
      if (err.message === 'token_rejected' || err.message === 'no_pat') {
        clearPat();
        showShareToast('Token rejected — please re-enter your PAT.');
        openPatModal();
      } else {
        showShareToast('Could not create share link: ' + err.message);
      }
    } finally {
      btn.disabled = false;
      label.textContent = 'Share';
    }
  }

  function openPatModal() {
    const modal = document.getElementById('pat-modal');
    document.getElementById('pat-token-input').value = '';
    document.getElementById('pat-error').textContent = '';
    document.getElementById('pat-remember-cb').checked = isPatRemembered();
    const saveBtn = document.getElementById('pat-save-btn');
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save & Share';
    modal.style.display = 'flex';
    setTimeout(() => document.getElementById('pat-token-input').focus(), 50);
  }

  function closePatModal() {
    document.getElementById('pat-modal').style.display = 'none';
    document.getElementById('btn-share-route').disabled = false;
    document.getElementById('btn-share-label').textContent = 'Share';
  }

  async function handlePatSave() {
    const input   = document.getElementById('pat-token-input');
    const errEl   = document.getElementById('pat-error');
    const saveBtn = document.getElementById('pat-save-btn');
    const pat     = input.value.trim();

    if (!pat) { errEl.textContent = 'Please enter a token.'; return; }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Validating…';
    errEl.textContent = '';

    try {
      await validatePat(pat);
      setPat(pat, document.getElementById('pat-remember-cb').checked);
      closePatModal();
      shareRoute();
    } catch (err) {
      errEl.textContent = err.message;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save & Share';
    }
  }

  function openShareModal(url, simplifyInfo) {
    const modal   = document.getElementById('share-modal');
    const input   = document.getElementById('share-url-input');
    const copyBtn = document.getElementById('share-copy-btn');
    const info    = document.getElementById('share-simplify-info');

    input.value = url;
    copyBtn.textContent = 'Copy';
    copyBtn.classList.remove('copied');

    if (simplifyInfo) {
      info.textContent = simplifyInfo;
      info.style.display = 'block';
    } else {
      info.style.display = 'none';
    }

    modal.style.display = 'flex';
    setTimeout(() => { input.focus(); input.select(); }, 50);
  }

  function closeShareModal() {
    document.getElementById('share-modal').style.display = 'none';
  }

  // Same privacy rule as Share, applied automatically: trim the start/end inside zones
  // and hide waypoints inside zones. Returns null if the user cancels.
  async function _gpxForGpsSend() {
    const zones = getPrivacyZones();
    if (!zones.length) return currentGpxText;
    const isPrivate = (lat, lon) => _isInAnyZone(lat, lon, zones);
    const trackPoints = parseTrackPoints(currentGpxText);
    let gpx = currentGpxText;
    if (trackPoints.length > 0) {
      const { startIdx, endIdx, allPrivate } = _findTrimPoints(trackPoints, zones);
      if (allPrivate) return (await _confirmShareAllPrivate('send')) ? currentGpxText : null;
      if (startIdx > 0 || endIdx < trackPoints.length - 1) gpx = trimGpxToRange(gpx, startIdx, endIdx);
    }
    return stripPrivateExtras(gpx, isPrivate).text;
  }

  async function sendToGpsQr() {
    if (!currentGpxText) return;
    if (!getPat()) { openPatModal(); return; }
    const gpxForGps = await _gpxForGpsSend();
    if (gpxForGps === null) return;

    const modal = document.getElementById('gps-qr-modal');
    const qrEl  = document.getElementById('gps-qr');
    const label = document.getElementById('gps-qr-label');
    const btn   = document.getElementById('btn-send-to-gps');

    btn.disabled = true;
    qrEl.innerHTML = '';
    label.textContent = 'Generating…';
    modal.style.display = 'flex';

    try {
      const routeName  = document.getElementById('route-name').textContent || 'GPX Route';
      const { id }     = await createGist(gpxForGps, routeName);
      const qrTarget   = window.location.origin + window.location.pathname + '?gpx-send=' + id;

      new QRCode(qrEl, {
        text:         qrTarget,
        width:        200,
        height:       200,
        colorDark:    '#000000',
        colorLight:   '#ffffff',
        correctLevel: QRCode.CorrectLevel.M,
      });
      label.textContent = 'Scan with your phone, then tap "Open GPX file"';
    } catch (err) {
      if (err.message === 'token_rejected' || err.message === 'no_pat') {
        closeGpsQrModal();
        clearPat();
        openPatModal();
      } else {
        label.textContent = 'Error: ' + err.message;
      }
    } finally {
      btn.disabled = false;
    }
  }

  function closeGpsQrModal() {
    document.getElementById('gps-qr-modal').style.display = 'none';
    document.getElementById('gps-qr').innerHTML = '';
  }

  function writeToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return Promise.resolve();
  }

  function showShareToast(msg) {
    let toast = document.getElementById('share-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'share-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => toast.classList.remove('show'), 2800);
  }

  function showSharedRouteBanner(route) {
    sharedRouteRef = route;
    document.getElementById('shared-route-banner').style.display = 'flex';
  }

  function hideSharedRouteBanner() {
    sharedRouteRef = null;
    document.getElementById('shared-route-banner').style.display = 'none';
  }

  async function checkSharedGistParam() {
    const gistId = new URLSearchParams(window.location.search).get('gist');
    if (!gistId || !/^[0-9a-f]{20,40}$/i.test(gistId)) return;

    try {
      const resp = await fetch('https://api.github.com/gists/' + gistId, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();

      const gpxFile = Object.values(data.files).find(f => f.filename.endsWith('.gpx'));
      if (!gpxFile) throw new Error('No GPX file in gist');

      let gpxText = (!gpxFile.truncated && gpxFile.content) ? gpxFile.content : null;
      if (!gpxText) {
        const rawResp = await fetch(gpxFile.raw_url);
        if (!rawResp.ok) throw new Error('Failed to fetch GPX content (' + rawResp.status + ')');
        gpxText = await rawResp.text();
      }

      const parsed      = GPXParser.parse(gpxText);
      const routeName   = parsed.metadata?.name || data.description || 'Shared Route';
      const sharedRoute = {
        id:      'shared-' + Date.now(),
        name:    routeName,
        gpxText,
        source:  'upload',
        tags:    [],
        folder:  null,
      };

      uploadedRoutes.push(sharedRoute);
      buildCategoryPills();
      renderFileTree();

      const li = document.querySelector(`.route-item[data-id="${sharedRoute.id}"]`);
      if (li) {
        try {
          await loadRoute(sharedRoute, li);
        } catch (loadErr) {
          console.warn('loadRoute error for shared route:', loadErr);
        }
      }

      showSharedRouteBanner(sharedRoute);

    } catch (err) {
      console.warn('Failed to load shared route:', err);
      showShareToast('Could not load shared route: ' + err.message);
    }
  }

  async function checkGpxSendParam() {
    const gistId = new URLSearchParams(window.location.search).get('gpx-send');
    if (!gistId || !/^[0-9a-f]{20,40}$/i.test(gistId)) return;

    // Show the landing page and hide the main app
    document.getElementById('app').style.display = 'none';
    const screen  = document.getElementById('gpx-send-screen');
    const nameEl  = document.getElementById('gpx-send-route-name');
    const btn     = document.getElementById('gpx-send-open-btn');
    const errEl   = document.getElementById('gpx-send-error');
    screen.style.display = 'flex';

    let rawUrl  = null;
    let gpxName = 'route.gpx';

    try {
      const resp = await fetch('https://api.github.com/gists/' + gistId, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!resp.ok) throw new Error('Could not load route (HTTP ' + resp.status + ')');
      const data    = await resp.json();
      const gpxFile = Object.values(data.files).find(f => f.filename.endsWith('.gpx'));
      if (!gpxFile) throw new Error('No GPX file found in this link');

      rawUrl  = gpxFile.raw_url;
      gpxName = gpxFile.filename;

      // Try to extract a human-readable name from the Gist description or filename
      const friendlyName = data.description || gpxFile.filename.replace(/\.gpx$/i, '');
      nameEl.textContent = friendlyName;
      btn.disabled = false;
    } catch (err) {
      nameEl.textContent = 'Route';
      errEl.textContent  = err.message;
      return;
    }

    // iOS Web Share API recognises GPX files but doesn't surface third-party
    // document-handler apps (Garmin, GPX Viewer, etc.) in its sheet.
    // The download path — which triggers Safari's Downloads indicator — does
    // show "Open in…" with all registered GPS apps, so we force it on iOS.
    const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);

    // Set platform-appropriate hint text
    const hintEl = document.querySelector('.gpx-send-hint');
    if (hintEl) {
      if (isIOS) {
        hintEl.innerHTML = 'Tap the button below to download the GPX file. When the download finishes, tap the <strong>⬇</strong> indicator in the Safari toolbar, tap the file, then tap <strong>Open in…</strong> to send it to your GPS app.';
      } else {
        hintEl.innerHTML = 'Tap the button below. The system will offer to open the file directly in a GPS app.';
      }
    }

    btn.addEventListener('click', async () => {
      btn.disabled      = true;
      btn.textContent   = 'Opening…';
      errEl.textContent = '';
      try {
        const gpxResp = await fetch(rawUrl);
        if (!gpxResp.ok) throw new Error('Could not fetch GPX file (' + gpxResp.status + ')');
        const gpxText = await gpxResp.text();
        const file    = new File([gpxText], gpxName, { type: 'application/gpx+xml' });

        // On Android/desktop: use Web Share API if available (opens native share sheet).
        // On iOS: force the download path — the Downloads → Open In flow is the only
        // reliable way to surface third-party GPS app handlers on iOS Safari.
        if (!isIOS && navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file], title: gpxName.replace(/\.gpx$/i, '') });
        } else {
          const url = URL.createObjectURL(file);
          const a   = document.createElement('a');
          a.href     = url;
          a.download = gpxName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }

        btn.textContent = 'Opened ✓';
      } catch (err) {
        if (err.name === 'AbortError') {
          // User dismissed the share sheet — that's fine
          btn.textContent = 'Open GPX file';
        } else {
          errEl.textContent = 'Error: ' + err.message;
          btn.textContent   = 'Open GPX file';
        }
        btn.disabled = false;
      }
    });
  }

  // ── GitHub Backup ─────────────────────────────────────────────────────────────

  const BACKUP_REPO_KEY  = 'gpxlib-backup-repo';
  const BACKUP_LAST_KEY  = 'gpxlib-backup-last';
  const BACKUP_ERROR_KEY = 'gpxlib-backup-last-error'; // JSON { message, at } of the most recent failure, cleared on success
  function getBackupRepo()     { return localStorage.getItem(BACKUP_REPO_KEY) || ''; }
  function getLastBackupError() {
    try { return JSON.parse(localStorage.getItem(BACKUP_ERROR_KEY) || 'null'); } catch (_) { return null; }
  }
  function setLastBackupError(message) {
    if (message) localStorage.setItem(BACKUP_ERROR_KEY, JSON.stringify({ message, at: new Date().toISOString() }));
    else localStorage.removeItem(BACKUP_ERROR_KEY);
  }
  function setBackupRepo(repo) {
    if (repo) localStorage.setItem(BACKUP_REPO_KEY, repo.trim());
    else localStorage.removeItem(BACKUP_REPO_KEY);
  }

  let backupTimer      = null;
  let backupInProgress = false;
  let backupRerun      = false; // a change arrived while a backup was running
  let lastBackupAt     = (() => {
    const v = localStorage.getItem(BACKUP_LAST_KEY);
    return v ? new Date(v) : null;
  })();

  function scheduleBackup() {
    if (!getBackupRepo() || !getPat()) return;
    clearTimeout(backupTimer);
    backupTimer = setTimeout(pushLibraryBackup, 30_000);
    updateBackupStatus('pending');
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  // Pulls the "message" field out of a failed GitHub API response, if present,
  // so backup errors say *why* (e.g. "Payload too large") instead of just a status code.
  async function _ghErrorDetail(resp) {
    try {
      const body = await resp.json();
      return body && body.message ? body.message : resp.statusText || 'unknown error';
    } catch (_) {
      return resp.statusText || 'unknown error';
    }
  }

  // ── Incremental backup layout ────────────────────────────────────────────────
  // GitHub rejects one giant gpx-library.json once the library grows, so each
  // route is its own file and only routes whose content hash changed are pushed:
  //   gpx-library/manifest.json        index (uid → content hash) + places/categories
  //   gpx-library/routes/<uid>.json    one file per route
  const BACKUP_MANIFEST_PATH = 'gpx-library/manifest.json';
  const BACKUP_ROUTES_DIR    = 'gpx-library/routes/';
  const LEGACY_BACKUP_PATH   = 'gpx-library.json'; // single-file layout, still readable on import
  const MANIFEST_CHECKPOINT_EVERY = 50;

  function ghFileUrl(repo, path) {
    return 'https://api.github.com/repos/' + repo + '/contents/' + path;
  }

  async function sha256Hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }

  // fetch() with a few retries when GitHub's rate limiter asks us to slow down.
  async function ghFetch(url, options) {
    for (let attempt = 0; ; attempt++) {
      const resp = await fetch(url, options);
      const limited = resp.status === 429 || (resp.status === 403 && resp.headers.get('Retry-After'));
      if (!limited || attempt >= 3) return resp;
      const wait = Math.min(Number(resp.headers.get('Retry-After')) || 30, 120);
      await new Promise(r => setTimeout(r, wait * 1000));
    }
  }

  // Returns { sha, text } or null when the file doesn't exist.
  async function ghGetFile(repo, path, headers) {
    const resp = await ghFetch(ghFileUrl(repo, path), { headers });
    if (resp.status === 404) return null;
    if (resp.status === 401) { clearPat(); throw new Error('token_rejected'); }
    if (!resp.ok) throw new Error('Could not read ' + path + ' (' + resp.status + ': ' + await _ghErrorDetail(resp) + ')');
    const meta = await resp.json();
    let text;
    if (meta.content) {
      text = new TextDecoder().decode(Uint8Array.from(atob(meta.content.replace(/\s/g, '')), c => c.charCodeAt(0)));
    } else { // >1 MB: the JSON response omits content, ask for the raw bytes
      const raw = await ghFetch(ghFileUrl(repo, path), { headers: { ...headers, Accept: 'application/vnd.github.raw+json' } });
      if (!raw.ok) throw new Error('Could not read ' + path + ' (' + raw.status + ')');
      text = await raw.text();
    }
    return { sha: meta.sha, text };
  }

  // Create/update (sha given or looked up) a file. Returns the new blob sha.
  async function ghPutFile(repo, path, text, headers, message) {
    const existing = await ghGetFile(repo, path, headers);
    const body = { message, content: utf8ToBase64(text) };
    if (existing) body.sha = existing.sha;
    const resp = await ghFetch(ghFileUrl(repo, path), { method: 'PUT', headers, body: JSON.stringify(body) });
    if (resp.status === 401) { clearPat(); throw new Error('token_rejected'); }
    if (!resp.ok) throw new Error('Backup of ' + path + ' failed (' + resp.status + ': ' + await _ghErrorDetail(resp) + ')');
    return (await resp.json()).content.sha;
  }

  async function ghDeleteFile(repo, path, headers, message) {
    const existing = await ghGetFile(repo, path, headers);
    if (!existing) return;
    const resp = await ghFetch(ghFileUrl(repo, path), { method: 'DELETE', headers, body: JSON.stringify({ message, sha: existing.sha }) });
    if (resp.status === 401) { clearPat(); throw new Error('token_rejected'); }
    if (!resp.ok && resp.status !== 404) throw new Error('Could not remove ' + path + ' (' + resp.status + ': ' + await _ghErrorDetail(resp) + ')');
  }

  async function pushLibraryBackup() {
    const repo = getBackupRepo();
    const pat  = getPat();
    if (!repo || !pat) return;
    if (backupInProgress) { backupRerun = true; return; }

    backupInProgress = true;
    backupRerun = false;
    updateBackupStatus('syncing');

    try {
      const headers = { Authorization: 'token ' + pat, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' };
      const day     = localDateStr();

      await Storage.ensureUids();
      const local = new Map(); // uid → { name, text, hash }
      for (const route of await Storage.getAllRoutes()) {
        const { id, _parsed, ...record } = route; // local-only fields never go into the backup
        const text = JSON.stringify(record);
        local.set(route.uid, { name: route.name || '', text, hash: await sha256Hex(text) });
      }

      const remoteManifest = await ghGetFile(repo, BACKUP_MANIFEST_PATH, headers);
      const remoteIndex = new Map(); // uid → hash, as currently stored in the repo
      if (remoteManifest) {
        for (const r of JSON.parse(remoteManifest.text).routes || []) remoteIndex.set(r.uid, r.hash);
      }
      // A new/cleared browser has an empty library: pushing it would delete every
      // route (and the places) in the repo. Refuse, so the user can import first.
      if (local.size === 0 && remoteIndex.size > 0) {
        throw new Error('Your library here is empty, but the GitHub backup has ' + remoteIndex.size +
          ' route(s). Backup was skipped so they are not deleted. Use "Import from GitHub" to restore them, ' +
          'or delete the backup files in the repository if you really want to start over.');
      }

      const places          = getPlaces();
      const placeCategories = getCustomPlaceCategories();
      const manifestText = () => JSON.stringify({
        version: 2,
        routes: [...remoteIndex].sort(([a], [b]) => a < b ? -1 : 1)
          .map(([uid, hash]) => ({ uid, hash, name: local.has(uid) ? local.get(uid).name : '' })),
        places,
        placeCategories,
      }, null, 1);
      let lastManifestText = remoteManifest ? remoteManifest.text : null;
      const writeManifest = async () => {
        const text = manifestText();
        if (text === lastManifestText) return;
        await ghPutFile(repo, BACKUP_MANIFEST_PATH, text, headers, 'GPX Library backup index — ' + day);
        lastManifestText = text;
      };

      // Upload only new/changed routes; checkpoint the manifest so a failure
      // part-way through a big first backup resumes instead of starting over.
      let uploaded = 0;
      for (const [uid, entry] of local) {
        if (remoteIndex.get(uid) === entry.hash) continue;
        await ghPutFile(repo, BACKUP_ROUTES_DIR + uid + '.json', entry.text, headers, 'Backup route: ' + (entry.name || uid));
        remoteIndex.set(uid, entry.hash);
        if (++uploaded % MANIFEST_CHECKPOINT_EVERY === 0) await writeManifest();
      }

      // Routes deleted locally are removed from the repo too.
      for (const uid of [...remoteIndex.keys()]) {
        if (local.has(uid)) continue;
        await ghDeleteFile(repo, BACKUP_ROUTES_DIR + uid + '.json', headers, 'Remove deleted route ' + uid);
        remoteIndex.delete(uid);
      }

      await writeManifest();

      lastBackupAt = new Date();
      localStorage.setItem(BACKUP_LAST_KEY, lastBackupAt.toISOString());
      if (!backupRerun) backupNeeded = false;
      setLastBackupError(null);
      updateBackupStatus('ok');
    } catch (err) {
      if (err.message === 'token_rejected') {
        setLastBackupError('Token rejected — please re-enter your GitHub token.');
        showShareToast('Backup: token rejected — please re-enter your GitHub token.');
      } else {
        console.warn('GitHub backup failed:', err.message);
        setLastBackupError(err.message);
        showShareToast('Auto-backup failed: ' + err.message);
      }
      updateBackupStatus('error');
    } finally {
      backupInProgress = false;
      // The snapshot above predates any change made mid-backup, so back up again.
      if (backupRerun) { backupRerun = false; scheduleBackup(); }
    }
  }

  function formatBackupAge(date) {
    const mins = Math.round((Date.now() - date.getTime()) / 60000);
    if (mins < 1)  return 'just now';
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.round(mins / 60);
    if (hrs < 24)  return hrs + 'h ago';
    return Math.round(hrs / 24) + 'd ago';
  }

  function updateBackupStatus(state) {
    const el = document.getElementById('backup-status');
    if (!el) return;
    const repo = getBackupRepo();
    if (!repo) { el.style.display = 'none'; return; }
    el.style.display = 'inline-flex';
    el.title = '';
    if (!getPat()) {
      el.textContent = '⚠ Backup paused — re-enter token';
      el.className = 'backup-status error';
      el.title = 'Your GitHub token was not remembered on this device, so automatic backups are not running. ' +
        'Click to enter it again (tick "remember" to keep it).';
      return;
    }
    if (state === 'ok') {
      el.textContent = '✓ Backed up ' + (lastBackupAt ? formatBackupAge(lastBackupAt) : '');
      el.className = 'backup-status ok';
    } else if (state === 'syncing') {
      el.textContent = '↑ Backing up…';
      el.className = 'backup-status syncing';
    } else if (state === 'pending') {
      el.textContent = '↑ Backup in 30s…';
      el.className = 'backup-status pending';
    } else if (state === 'error') {
      el.textContent = '⚠ Backup failed — click for details';
      el.className = 'backup-status error';
      const lastErr = getLastBackupError();
      if (lastErr) el.title = lastErr.message;
    } else if (state === 'idle') {
      const lastErr = getLastBackupError();
      if (lastErr) {
        el.textContent = '⚠ Last backup failed — click for details';
        el.className = 'backup-status error';
        el.title = lastErr.message;
      } else {
        el.textContent = lastBackupAt ? '✓ Backed up ' + formatBackupAge(lastBackupAt) : '↑ Backup configured';
        el.className = 'backup-status ok';
      }
    }
  }

  function openBackupModal() {
    document.getElementById('backup-repo-input').value = getBackupRepo();
    document.getElementById('backup-pat-input').value  = getPat() || '';
    document.getElementById('backup-remember-cb').checked = isPatRemembered();
    document.getElementById('backup-error').textContent = '';

    const lastErrEl = document.getElementById('backup-last-error');
    const lastErr    = getLastBackupError();
    if (lastErr) {
      lastErrEl.textContent = 'Last backup failed (' + new Date(lastErr.at).toLocaleString(I18n.locale()) + '): ' + lastErr.message;
      lastErrEl.style.display = 'block';
    } else {
      lastErrEl.style.display = 'none';
    }

    const saveBtn = document.getElementById('backup-save-btn');
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save';
    document.getElementById('backup-modal').style.display = 'flex';
    setTimeout(() => document.getElementById('backup-repo-input').focus(), 50);
  }

  function closeBackupModal() {
    document.getElementById('backup-modal').style.display = 'none';
  }

  async function handleBackupSave() {
    const input    = document.getElementById('backup-repo-input');
    const patInput = document.getElementById('backup-pat-input');
    const errEl    = document.getElementById('backup-error');
    const saveBtn  = document.getElementById('backup-save-btn');
    const repo     = input.value.trim();
    const pat      = patInput.value.trim() || getPat();

    if (!repo) {
      setBackupRepo('');
      clearTimeout(backupTimer);
      updateBackupStatus('idle');
      closeBackupModal();
      return;
    }

    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}\/[a-zA-Z0-9._-]+$/.test(repo)) {
      errEl.textContent = 'Use the format: username/repo-name';
      return;
    }

    if (!pat) {
      errEl.textContent = 'A GitHub token is required.';
      patInput.focus();
      return;
    }

    if (!/^(ghp_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{59}|ghs_[A-Za-z0-9._]{36,}|ghu_[a-zA-Z0-9]{36}|ghr_[a-zA-Z0-9]{72})$/.test(pat)) {
      errEl.textContent = 'Invalid token format (expected ghp_…, github_pat_…, ghs_…, ghu_…, or ghr_…)';
      patInput.focus();
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Verifying…';
    errEl.textContent = '';

    try {
      const userResp = await fetch('https://api.github.com/user', {
        headers: { Authorization: 'token ' + pat, Accept: 'application/vnd.github+json' },
      });
      if (userResp.status === 401) throw new Error('Token is invalid — please re-enter it via "Change GitHub token".');
      const scopes = classicTokenScopes(userResp);
      if (scopes && !scopes.includes('repo')) {
        throw new Error('Token is missing the "repo" scope. Create a new token with repo + gist scopes enabled.');
      }

      const repoResp = await fetch('https://api.github.com/repos/' + repo, {
        headers: { Authorization: 'token ' + pat, Accept: 'application/vnd.github+json' },
      });
      if (repoResp.status === 404) throw new Error('Repository not found. Make sure it exists and your token can access it.');
      if (!repoResp.ok) throw new Error('Could not access repository (' + repoResp.status + ')');

      setPat(pat, document.getElementById('backup-remember-cb').checked);
      setBackupRepo(repo);
      closeBackupModal();
      scheduleBackup();
    } catch (err) {
      errEl.textContent = err.message;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  }

  // ── Route loading ─────────────────────────────────────────────────────────────

  async function loadRoute(route, listItem) {
    if (trackCreatorActive) exitTrackCreatorMode();
    if (waypointAddModeActive) exitWaypointAddMode();
    if (document.getElementById('waypoints-modal').style.display === 'flex') closeWaypointsModal();

    // Second click on the already-active route → show all routes in overview
    if (route.id === activeRouteId && !overviewMode) {
      await toggleOverview();
      return;
    }

    View3D.hide();
    hideSharedRouteBanner();
    document.querySelectorAll('.route-item').forEach(el => el.classList.remove('active'));
    listItem.classList.add('active');
    activeRouteId = route.id;

    showRouteView();
    document.getElementById('route-name').textContent = route.name;
    document.getElementById('route-description').textContent = route.description || '';
    clearStats();

    try {
      let xmlText;
      if (route.gpxText) {
        xmlText = route.gpxText;
      } else if (route.file) {
        const resp = await fetch(route.file);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        xmlText = await resp.text();
      } else {
        throw new Error('No GPX data available');
      }

      currentGpxText = xmlText;
      const parsed = route._parsed || (route._parsed = GPXParser.parse(xmlText));
      currentPoints = parsed.points;
      currentWaypoints = parsed.waypoints;

      if (!route.name && parsed.metadata.name)
        document.getElementById('route-name').textContent = parsed.metadata.name;
      if (!route.description && parsed.metadata.description)
        document.getElementById('route-description').textContent = parsed.metadata.description;

      // Activity icon: prefer route definition, fall back to GPX <trk><type>
      const resolvedActivity = route.activity || parsed.metadata.activity || null;
      currentActivity = resolvedActivity;
      setActivityIcon(resolvedActivity);

      // Difficulty badge
      const routeDiff = calcDifficulty(parsed.stats, resolvedActivity);
      if (difficultyCache[route.id] !== routeDiff) { difficultyCache[route.id] = routeDiff; saveDifficultyCache(); }
      setDifficultyBadge(routeDiff);

      // Reversed-from-original badge
      setReversedBadge(!!route.reversed);

      // Logbook button state/badge
      updateLogbookBadge(route);

      // Waypoints button badge
      updateWaypointsBadge(route);

      // Geocode centroid for location search (lazy, rate-limited)
      if (parsed.points.length) {
        const cLat = parsed.points.reduce((s, p) => s + p.lat, 0) / parsed.points.length;
        const cLon = parsed.points.reduce((s, p) => s + p.lon, 0) / parsed.points.length;
        enqueueGeocode(route.id, cLat, cLon);
      }

      renderStats(parsed.metadata, parsed.stats);
      if (overviewMode) {
        // Exit overview: clear all other tracks, restore UI, then show this one alone
        overviewMode = false;
        MapManager.clearOverview();
        document.getElementById('route-view').classList.remove('overview-active');
        hideOverviewTooltip();
        const ovBtn = document.getElementById('btn-overview');
        if (ovBtn) { ovBtn.classList.remove('is-active'); ovBtn.title = 'Show all routes on map'; }
        MapManager.invalidateMapSize();
      }
      MapManager.showRoute(parsed.points, parsed.stats, parsed.waypoints);
      renderElevationChart(parsed.points, parsed.stats, parsed.waypoints);
      loadWeatherForecast(parsed.points);
      loadTerrain(parsed.points, parsed.stats);
      loadTransit(parsed.points);

      // On mobile: close the sidebar and collapse the bottom sheet to peek mode
      if (isMobile()) {
        closeMobileSidebar();
        document.getElementById('details-panel').classList.remove('mobile-expanded');
      }

    } catch (err) {
      showError('Failed to load route: ' + err.message);
    }
  }

  // ── Stats display ─────────────────────────────────────────────────────────────

  // Called once per route load; stores state and restores any saved pace override.
  function renderStats(meta, stats) {
    currentMeta      = meta;
    currentStats     = stats;
    const _activeRoute = savedRoutes.find(r => r.id === activeRouteId)
                       || uploadedRoutes.find(r => r.id === activeRouteId);
    overrideDuration = (_activeRoute && _activeRoute.overrideDuration != null)
      ? _activeRoute.overrideDuration : null;
    chartMode        = 'elevation';
    document.querySelectorAll('.chart-mode-btn').forEach(b =>
      b.classList.toggle('is-active', b.dataset.mode === 'elevation')
    );
    updateStatDisplay();
  }

  // Re-renders all stat values from state (called on override change or unit toggle).
  function updateStatDisplay() {
    if (!currentStats) return;

    const dist  = currentStats.totalDistance;
    let secs  = overrideDuration !== null ? overrideDuration : currentStats.totalTime;
    let speed = secs && secs > 0 ? (dist / secs) * 3600 : currentStats.avgSpeed;

    if (!secs && dist) {
      speed = getDefaultSpeed(currentActivity);
      secs  = (dist / speed) * 3600;
    }

    document.getElementById('stat-distance').textContent =
      fmtDist(dist);
    document.getElementById('stat-duration').textContent =
      GPXParser.formatDuration(secs);
    document.getElementById('stat-elevation-gain').textContent =
      currentStats.elevationGain ? `+${fmtElev(currentStats.elevationGain)}` : '—';
    document.getElementById('stat-elevation-range').textContent =
      currentStats.elevationRange !== null ? fmtElev(currentStats.elevationRange) : '—';
    document.getElementById('stat-max-elevation').textContent =
      currentStats.maxElevation  ? fmtElev(currentStats.maxElevation)  : '—';
    document.getElementById('stat-min-elevation').textContent =
      currentStats.minElevation  !== null ? fmtElev(currentStats.minElevation) : '—';

    const grad = currentStats.avgUphillGradient;
    document.getElementById('stat-gradient').textContent =
      grad !== null ? `${grad.toFixed(1)}%` : '—';

    document.getElementById('stat-avg-speed').textContent =
      speed ? fmtSpeed(speed) : '—';
    document.getElementById('stat-author').textContent = currentMeta.author || '—';

    // Override indicator
    const isOverridden = overrideDuration !== null;
    document.querySelectorAll('[data-editable]').forEach(card => {
      card.classList.toggle('is-overridden', isOverridden);
    });
    document.getElementById('override-bar').style.display = isOverridden ? 'flex' : 'none';
  }

  function clearStats() {
    currentActivity = null;
    setActivityIcon(null);
    setDifficultyBadge(null);
    setReversedBadge(false);
    ['stat-distance','stat-duration','stat-elevation-gain','stat-elevation-range',
     'stat-max-elevation','stat-min-elevation','stat-gradient','stat-avg-speed','stat-author']
      .forEach(id => { document.getElementById(id).textContent = '…'; });
    document.getElementById('override-bar').style.display = 'none';
    document.querySelectorAll('[data-editable]').forEach(c => c.classList.remove('is-overridden'));
    hideGradientSectionInfo();
    // Reset weather
    currentWeatherData = null;
    selectedDayIndex   = null;
    document.getElementById('weather-section').style.display = 'none';
    document.getElementById('weather-days').innerHTML = '';
    document.getElementById('weather-hourly').style.display = 'none';
    document.getElementById('weather-location').textContent = '';
    document.getElementById('weather-mountain').innerHTML = '';
    weatherGen++;
    resetTerrain();
    resetTransit();
  }

  // ── Editable stat cards (Duration ↔ Speed) ───────────────────────────────────

  function setupEditableStats() {
    const durationCard = document.querySelector('[data-editable="duration"]');
    const speedCard    = document.querySelector('[data-editable="speed"]');

    // Duration card: click → edit in H:MM; commit → update speed
    durationCard.addEventListener('click', () => {
      if (!currentStats || durationCard.classList.contains('editing')) return;
      let secs = overrideDuration !== null ? overrideDuration : currentStats.totalTime;
      if (!secs && currentStats.totalDistance)
        secs = (currentStats.totalDistance / getDefaultSpeed(currentActivity)) * 3600;
      if (!secs) return;

      startEditing(
        durationCard,
        document.getElementById('stat-duration'),
        fmtDurationForEdit(secs),
        'e.g. 3:24 or 204 (min)',
        input => {
          const parsed = parseDurationInput(input);
          if (parsed && parsed > 0) {
            overrideDuration = parsed;
            updateStatDisplay();
            saveOverrideDuration();
          }
        }
      );
    });

    // Speed card: click → edit in current units; commit → update duration
    speedCard.addEventListener('click', () => {
      if (!currentStats || speedCard.classList.contains('editing')) return;
      let baseSecs  = overrideDuration !== null ? overrideDuration : currentStats.totalTime;
      if (!baseSecs && currentStats.totalDistance)
        baseSecs = (currentStats.totalDistance / getDefaultSpeed(currentActivity)) * 3600;
      const baseSpeed = baseSecs ? (currentStats.totalDistance / baseSecs) * 3600 : currentStats.avgSpeed;
      if (!baseSpeed) return;

      const speedUnit = units === 'imperial' ? 'mph' : 'km/h';
      startEditing(
        speedCard,
        document.getElementById('stat-avg-speed'),
        fmtSpeedForEdit(baseSpeed),
        `speed in ${speedUnit}`,
        input => {
          const displaySpeed = parseFloat(input);
          if (isNaN(displaySpeed) || displaySpeed <= 0) return;
          const speedKmh = units === 'imperial' ? displaySpeed / KM_TO_MI : displaySpeed;
          if (!currentStats.totalDistance || !speedKmh) return;
          overrideDuration = (currentStats.totalDistance / speedKmh) * 3600;
          updateStatDisplay();
          saveOverrideDuration();
        }
      );
    });

    // Override values button — bake the current override into the GPX timestamps
    document.getElementById('bake-override-btn').addEventListener('click', async () => {
      if (!overrideDuration || !activeRouteId) return;
      const route = savedRoutes.find(r => r.id === activeRouteId)
                  || uploadedRoutes.find(r => r.id === activeRouteId);
      if (!route) return;

      const bakedGpx = bakeOverrideDurationIntoGpx(route.gpxText || currentGpxText, overrideDuration);
      route.gpxText        = bakedGpx;
      route._parsed        = null;
      route.overrideDuration = null;
      currentGpxText       = bakedGpx;

      // Re-parse so currentStats reflects the baked timestamps
      const parsed     = GPXParser.parse(bakedGpx);
      route._parsed    = parsed;
      currentStats     = parsed.stats;
      currentPoints    = parsed.points;
      currentWaypoints = parsed.waypoints;
      overrideDuration = null;

      if (route.source === 'saved') {
        try {
          await Storage.saveRoute({ ...route });
          const idx = savedRoutes.findIndex(r => r.id === activeRouteId);
          if (idx >= 0) savedRoutes[idx] = route;
          backupNeeded = true;
          scheduleBackup();
          refreshLibraryDate();
        } catch (err) {
          console.error('bake override error:', err);
          showShareToast('Could not save: ' + err.message);
          return;
        }
      }

      updateStatDisplay();
    });

    // Reset button
    document.getElementById('reset-override-btn').addEventListener('click', () => {
      overrideDuration = null;
      updateStatDisplay();
      saveOverrideDuration();
    });
  }

  function startEditing(cardEl, valueEl, initialVal, placeholder, onCommit) {
    cardEl.classList.add('editing');
    const input = document.createElement('input');
    input.type        = 'text';
    input.className   = 'stat-edit-input';
    input.value       = initialVal;
    input.placeholder = placeholder;
    valueEl.style.display = 'none';
    cardEl.appendChild(input);
    input.focus();
    input.select();

    let done = false;

    function commit() {
      if (done) return;
      done = true;
      onCommit(input.value.trim());
      input.remove();
      valueEl.style.display = '';
      cardEl.classList.remove('editing');
    }

    function cancel() {
      if (done) return;
      done = true;
      input.remove();
      valueEl.style.display = '';
      cardEl.classList.remove('editing');
    }

    input.addEventListener('keydown', e => {
      if (e.key === 'Enter')  { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    input.addEventListener('blur', commit);
  }

  // ── Elevation chart ───────────────────────────────────────────────────────────

  // ── Gradient color scale ──────────────────────────────────────────────────────

  function gradientSegmentColor(pct) {
    if (pct === null || pct === undefined) return 'rgba(100,116,139,0.3)';
    if (pct < -0.5) return '#22c55e';   // downhill — green
    if (pct <= 0.5) return '#93c5fd';   // flat — light blue

    // Uphill: interpolate through yellow → orange → red → dark red (0.5% … 15%+)
    const t = Math.min((pct - 0.5) / 14.5, 1);
    const stops = [
      [254, 240, 138],   // #fef08a  light yellow  (~0.5 %)
      [251, 191,  36],   // #fbbf24  amber          (~5 %)
      [249, 115,  22],   // #f97316  orange         (~10 %)
      [239,  68,  68],   // #ef4444  red            (~13 %)
      [127,  29,  29],   // #7f1d1d  dark red       (≥15 %)
    ];
    const seg = t * (stops.length - 1);
    const lo  = Math.floor(seg);
    const hi  = Math.min(lo + 1, stops.length - 1);
    const u   = seg - lo;
    const r   = Math.round(stops[lo][0] + u * (stops[hi][0] - stops[lo][0]));
    const g   = Math.round(stops[lo][1] + u * (stops[hi][1] - stops[lo][1]));
    const b   = Math.round(stops[lo][2] + u * (stops[hi][2] - stops[lo][2]));
    return `rgb(${r},${g},${b})`;
  }

  // Merges consecutive same-direction profile steps into sections, so a single
  // climb/descent gets one averaged gradient instead of one value per tiny
  // downsampled step. Direction thresholds match gradientSegmentColor's
  // flat/up/down bands (±0.5%). Returns [{ startIdx, endIdx, direction,
  // startDist, endDist, avgGradient, elevationRange }] — dist/ele always in
  // raw metric units (profile is metric; unit conversion happens on display).
  function buildGradientSections(profile) {
    const runs = [];
    let current = null;
    // Direction from the slope over ~100 m around each step, not the step alone (see
    // RouteInfo.stepDirections): a steady climb stays one section even when the
    // elevations jitter or come from a stepped terrain model (drawn tracks).
    const dirs = RouteInfo.stepDirections(profile);

    for (let i = 1; i < profile.length; i++) {
      const direction = dirs[i];

      if (!current || current.direction !== direction) {
        if (current) runs.push(current);
        current = { startIdx: i - 1, endIdx: i, direction };
      } else {
        current.endIdx = i;
      }
    }
    if (current) runs.push(current);

    return runs.map(run => {
      const startP = profile[run.startIdx];
      const endP   = profile[run.endIdx];
      const dDistM = (endP.dist - startP.dist) * 1000;
      const dElevM = endP.ele - startP.ele;
      const avgGradient = dDistM > 0 ? (dElevM / dDistM) * 100 : 0;

      let minEle = startP.ele, maxEle = startP.ele;
      for (let i = run.startIdx; i <= run.endIdx; i++) {
        if (profile[i].ele < minEle) minEle = profile[i].ele;
        if (profile[i].ele > maxEle) maxEle = profile[i].ele;
      }

      return {
        startIdx: run.startIdx,
        endIdx: run.endIdx,
        direction: run.direction,
        startDist: startP.dist,
        endDist: endP.dist,
        avgGradient,
        elevationRange: maxEle - minEle,
      };
    });
  }

  // Builds a per-step (profile[i-1]→profile[i]) lookup of the average gradient
  // of the section that step belongs to — used both to colour the chart in
  // uniform bands and to keep the hover tooltip consistent with those bands.
  function buildStepSectionGradients(profile, sections) {
    const stepGradients = new Array(profile.length).fill(null);
    sections.forEach(sec => {
      for (let i = sec.startIdx + 1; i <= sec.endIdx; i++) stepGradients[i] = sec.avgGradient;
    });
    return stepGradients;
  }

  function findSectionForProfileIndex(sections, index) {
    return sections.find(sec => index >= sec.startIdx && index <= sec.endIdx) || null;
  }

  function showGradientSectionInfo(section, dFactor, eFactor, distUnit, elevUnit) {
    const el = document.getElementById('gradient-section-info');
    if (!el) return;
    const startDist  = section.startDist * dFactor;
    const endDist    = section.endDist * dFactor;
    const sectionLenM = (section.endDist - section.startDist) * 1000; // section length in metres, unit-independent of km/mi rounding
    document.getElementById('gsi-range').textContent     = `${startDist.toFixed(2)}–${endDist.toFixed(2)} ${distUnit}`;
    document.getElementById('gsi-distance').textContent  = fmtElev(sectionLenM); // short section length reads better as m/ft than km/mi
    document.getElementById('gsi-gradient').textContent  = `${section.avgGradient >= 0 ? '+' : ''}${section.avgGradient.toFixed(1)}%`;
    document.getElementById('gsi-elevrange').textContent = `${Math.round(section.elevationRange * eFactor)} ${elevUnit}`;
    el.style.display = 'flex';
  }

  function hideGradientSectionInfo() {
    const el = document.getElementById('gradient-section-info');
    if (el) el.style.display = 'none';
  }

  // Chart.js plugin — draws gradient-colored trapezoids in gradient mode
  Chart.register({
    id: 'gradientBands',
    beforeDatasetsDraw(chart) {
      if (chartMode !== 'gradient' || !chartSegmentData) return;
      const { ctx, chartArea, scales } = chart;
      const { profile, sectionGradientAt, dFactor, eFactor } = chartSegmentData;
      const xScale = scales.x;
      const yScale = scales.y;
      const yBase  = yScale.getPixelForValue(yScale.min);

      ctx.save();
      ctx.beginPath();
      ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
      ctx.clip();

      for (let i = 1; i < profile.length; i++) {
        const x0 = xScale.getPixelForValue(parseFloat((profile[i - 1].dist * dFactor).toFixed(2)));
        const x1 = xScale.getPixelForValue(parseFloat((profile[i].dist     * dFactor).toFixed(2)));
        const y0 = yScale.getPixelForValue(Math.round(profile[i - 1].ele   * eFactor));
        const y1 = yScale.getPixelForValue(Math.round(profile[i].ele       * eFactor));

        ctx.fillStyle = gradientSegmentColor(sectionGradientAt[i]);
        // Overlap the next band by 1px: abutting anti-aliased edges otherwise leave a
        // faint light hairline between bands of the same colour.
        const x1o = i < profile.length - 1 ? x1 + 1 : x1;
        ctx.beginPath();
        ctx.moveTo(x0, yBase);
        ctx.lineTo(x0, y0);
        ctx.lineTo(x1o, y1);
        ctx.lineTo(x1o, yBase);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    },
  });

  // Chart.js plugin — draws waypoint (key point) markers as dots, matching
  // the style of the map-hover cursor dot but in a distinct color.
  Chart.register({
    id: 'waypointDots',
    afterDatasetsDraw(chart) {
      if (!chartWaypointData.length) return;
      const { ctx, chartArea, scales } = chart;
      const xScale = scales.x;
      const yScale = scales.y;

      ctx.save();
      ctx.beginPath();
      ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
      ctx.clip();

      chartWaypointData.forEach(wp => {
        const x = xScale.getPixelForValue(wp.x);
        const y = yScale.getPixelForValue(wp.y);
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.fillStyle = '#a855f7';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
      });

      ctx.restore();
    },
  });

  function renderElevationChart(points, stats, waypoints) {
    const profile = GPXParser.buildElevationProfile(points, stats);
    if (!profile.length) {
      document.getElementById('chart-container').style.display = 'none';
      return;
    }
    document.getElementById('chart-container').style.display = 'block';

    const isImperial = units === 'imperial';
    const dFactor    = isImperial ? KM_TO_MI : 1;
    const eFactor    = isImperial ? M_TO_FT  : 1;
    const distUnit   = isImperial ? 'mi' : 'km';
    const elevUnit   = isImperial ? 'ft' : 'm';

    const labels  = profile.map(p => parseFloat((p.dist * dFactor).toFixed(2)));
    const values  = profile.map(p => Math.round(p.ele * eFactor));

    // Merge consecutive same-direction steps into sections so a single climb
    // gets one averaged gradient instead of one value per downsampled step.
    const sections = buildGradientSections(profile);
    const sectionGradientAt = buildStepSectionGradients(profile, sections);
    const maxDist = parseFloat((stats.totalDistance * dFactor).toFixed(2));

    // Expose segment data for the gradient-bands plugin + click handler
    chartSegmentData = { profile, sections, sectionGradientAt, dFactor, eFactor };
    hideGradientSectionInfo();

    if (elevationChart) { elevationChart.destroy(); elevationChart = null; }

    const canvasEl = document.getElementById('elevation-chart');
    const ctx = canvasEl.getContext('2d');
    const isGradient = chartMode === 'gradient';

    const areaGradient = ctx.createLinearGradient(0, 0, 0, 200);
    areaGradient.addColorStop(0, 'rgba(59,130,246,0.35)');
    areaGradient.addColorStop(1, 'rgba(59,130,246,0.02)');

    const profileIndices = profile.map(p => {
      const cumDists = stats.cumulativeDistances;
      let closest = 0, minDiff = Infinity;
      cumDists.forEach((cd, i) => {
        const diff = Math.abs(cd - p.dist);
        if (diff < minDiff) { minDiff = diff; closest = i; }
      });
      return closest;
    });

    // Waypoint markers drawn via the waypointDots plugin below (not a Chart.js
    // dataset — their count rarely matches the profile's downsampled point
    // count, which would break index-based hover/tooltip matching).
    chartWaypointData = (waypoints || [])
      .filter(wp => wp.distKm !== undefined && wp.ele !== null)
      .map(wp => ({
        x: parseFloat((wp.distKm * dFactor).toFixed(2)),
        y: Math.round(wp.ele * eFactor),
        name: wp.name || 'Waypoint',
      }));

    elevationChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: `Elevation (${elevUnit})`,
          data: values,
          fill: !isGradient,
          backgroundColor: isGradient ? 'transparent' : areaGradient,
          borderColor: isGradient ? 'rgba(255,255,255,0.55)' : '#3b82f6',
          borderWidth: isGradient ? 1.5 : 2,
          tension: 0.35,
          pointRadius: 0,
          pointHitRadius: 12,
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: items => `${items[0].label} ${distUnit}`,
              label: item  => `${item.raw} ${elevUnit}`,
              afterLabel: item => {
                const g = sectionGradientAt[item.dataIndex];
                if (g === null || g === undefined) return null;
                const sign  = g >= 0 ? '+' : '';
                const arrow = g >  1 ? ' ↑' : g < -1 ? ' ↓' : ' →';
                return `${sign}${g.toFixed(1)}% avg${arrow}`;
              },
              afterBody: items => {
                if (!chartWaypointData.length || !items.length) return null;
                const dist = items[0].label; // x value as a string, e.g. "0.45"
                const near = chartWaypointData.find(wp => Math.abs(wp.x - parseFloat(dist)) < (maxDist / 80 || 0.01));
                return near ? `📍 ${near.name}` : null;
              },
            },
            backgroundColor: 'rgba(15,23,42,0.85)',
            titleColor: '#94a3b8',
            bodyColor: '#f1f5f9',
            padding: 10,
            cornerRadius: 6,
          }
        },
        scales: {
          x: {
            type: 'linear',
            min: 0,
            max: maxDist,
            title: { display: true, text: `Distance (${distUnit})`, color: '#64748b', font: { size: 11 } },
            ticks: {
              color: '#64748b',
              maxTicksLimit: 8,
              callback: v => v % 1 === 0 ? v : parseFloat(v.toFixed(1)),
            },
            grid: { color: 'rgba(100,116,139,0.1)' },
          },
          y: {
            title: { display: true, text: `Elevation (${elevUnit})`, color: '#64748b', font: { size: 11 } },
            ticks: { color: '#64748b' },
            grid: { color: 'rgba(100,116,139,0.1)' },
          }
        },
        onHover: (event, elements) => {
          if (elements.length > 0) {
            const pointIdx = profileIndices[elements[0].index];
            const pt = currentPoints[pointIdx];
            if (pt) {
              MapManager.highlightPoint(pt);
              View3D.highlightPoint(pt);
            }
          } else {
            MapManager.hideHighlight();
            View3D.hideHighlight();
          }
        },
      }
    });

    // Click-to-inspect any section (uphill, downhill, or flat). Not wired via Chart.js's own
    // `options.onClick` — that callback doesn't fire for clicks that land
    // on the canvas but outside its computed chart area (e.g. axis-label
    // padding), which left stale section info on screen. A plain listener
    // on the canvas covers the whole element and is explicitly torn down
    // before each re-render to avoid stacking duplicate handlers.
    if (chartClickHandler) canvasEl.removeEventListener('click', chartClickHandler);
    chartClickHandler = (event) => {
      const points = elevationChart.getElementsAtEventForMode(event, 'index', { intersect: false }, false);
      if (!points.length) { hideGradientSectionInfo(); return; }
      const section = findSectionForProfileIndex(sections, points[0].index);
      if (!section) { hideGradientSectionInfo(); return; }
      showGradientSectionInfo(section, dFactor, eFactor, distUnit, elevUnit);
    };
    canvasEl.addEventListener('click', chartClickHandler);
  }

  // ── Weather forecast (Open-Meteo, no API key required) ───────────────────────

  let weatherGen = 0; // bumped per route; a slow forecast for an old route is ignored

  // ── Avalanche danger (EAWS) for the regions the route crosses ──
  // Runs for routes reaching 1000 m+. The ratings exist only while services publish
  // (the snow season), so outside it there is simply nothing to show.
  async function loadAvalanche(gen, points, high) {
    const w = currentWeatherData;
    try {
      const nr = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${high.lat.toFixed(4)}&lon=${high.lon.toFixed(4)}&zoom=10`,
                             { headers: { 'Accept-Language': 'en' } });
      const addr = (await nr.json()).address || {};
      const today = w.daily.time[0];
      // An empty shared feed (off season, or down) still lets ICGC's bulletin through.
      const todayRatings = (await Avalanche.loadRatings(today)) || {};
      // A few dozen points along the route, plus the high point itself.
      const step = Math.max(1, Math.floor(points.length / 40));
      const sample = points.filter((_, i) => i % step === 0).concat([high]);
      const [regions, names] = await Promise.all([
        Avalanche.findRegions({ countryCode: addr.country_code, iso4: addr['ISO3166-2-lvl4'] }, sample, todayRatings),
        Avalanche.loadNames(),
      ]);
      if (gen !== weatherGen || currentWeatherData !== w || !regions.length) return;
      // Catalonia (ICGC) isn't in the shared feed: read its own bulletin; and find each
      // region's official bulletin page for the "read the full bulletin" link.
      const [icgc, links] = await Promise.all([
        regions.some(id => Avalanche.icgcZoneFor(id)) ? Avalanche.loadIcgc(today) : Promise.resolve(null),
        Promise.all(regions.map(id => Avalanche.providerWebsite(today, id).catch(() => null))),
      ]);
      if (gen !== weatherGen || currentWeatherData !== w) return;
      w.avalanche = { regions, names, icgc, links: Object.fromEntries(regions.map((id, i) => [id, links[i]])), byDate: { [today]: todayRatings } };
      // Tomorrow's bulletin is usually out by the evening; later days don't exist yet.
      const tomorrow = w.daily.time[1];
      if (tomorrow) w.avalanche.byDate[tomorrow] = await Avalanche.loadRatings(tomorrow);
      if (gen !== weatherGen || currentWeatherData !== w) return;
      renderWeatherDays(w.daily);
    } catch (_) { /* avalanche info is a bonus */ }
  }

  // Rated / unrated regions on the route for one date, or null when no bulletin covers it.
  function avalancheForDate(dateStr) {
    const a = currentWeatherData && currentWeatherData.avalanche;
    if (!a) return null;
    const ratings = a.byDate[dateStr] || null;
    // EAWS rating first; for Catalan zones missing from it, ICGC's own bulletin.
    const ratingOf = id => {
      const r = ratings ? Avalanche.ratingFor(ratings, id) : null;
      if (r) return r;
      const zone = a.icgc && a.icgc[Avalanche.icgcZoneFor(id)];
      return zone ? Avalanche.icgcRatingFor(zone, dateStr) : null;
    };
    const all = a.regions.map(id => ({ id, name: a.names[id] || id, link: a.links[id] || null, r: ratingOf(id) }));
    if (!ratings && !all.some(x => x.r)) return null; // no bulletin covers this day yet
    const rated = all.filter(x => x.r && x.r.max > 0);
    const unrated = all.filter(x => !x.r || !x.r.max);
    return { rated: rated.sort((x, y) => y.r.max - x.r.max), unrated, max: rated.reduce((m, x) => Math.max(m, x.r.max), 0) };
  }

  // ── Air quality & pollen (optional; off by default) ──
  const AIR_PREF_KEY = 'gpxlib-air-quality';
  const airQualityEnabled = () => infoOn('air');

  // ── Info toggles (icon row in the forecast header) ──
  // Each shows/hides one kind of route information, so the details panel only holds
  // what you asked for. Mountain conditions start on (they carry the safety
  // warnings); everything else starts off. Choices are remembered.
  const INFO_PREF_KEY = 'gpxlib-info-toggles';
  const INFO_DEFAULTS = { mountain: true, air: false, terrain: false, water: false, huts: false, crossings: false, access: false, transit: false };
  function infoPrefs() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(INFO_PREF_KEY) || '{}'); } catch (_) {}
    if (!('air' in saved) && localStorage.getItem(AIR_PREF_KEY) === '1') saved.air = true; // the old checkbox
    return { ...INFO_DEFAULTS, ...saved };
  }
  function infoOn(id) { return !!infoPrefs()[id]; }
  function setInfo(id, on) {
    localStorage.setItem(INFO_PREF_KEY, JSON.stringify({ ...infoPrefs(), [id]: on }));
  }
  // Toggles that depend on the (on-demand) terrain analysis.
  const TERRAIN_INFOS = ['terrain', 'water', 'crossings', 'access'];

  // Hover/focus legend for each icon: name, then a one-line description.
  const INFO_TIPS = {
    mountain:  ['Mountain conditions', 'Freezing level, snow, storms, avalanche danger, wind, UV, visibility and daylight'],
    air:       ['Air & pollen', 'Air quality index and pollen levels (pollen: Europe only, ~3 days ahead)'],
    terrain:   ['Terrain', 'Surfaces along the route and its hardest hiking grade'],
    water:     ['Water', 'Drinking water, springs and water points, shown on the map'],
    huts:      ['Huts & shelters', 'Staffed and unstaffed huts and shelters near the route, with places and facilities (refuges.info + OpenStreetMap). Click one on the map for details'],
    crossings: ['Water crossings', 'Fords and unbridged streams, with river flow this week'],
    access:    ['Access restrictions', 'Closed, private or seasonal paths on the route'],
    transit:   ['Public transport', 'Connections to the start, or back from the end'],
  };

  function syncInfoToggleButtons() {
    const result = terrainState && terrainState.result;
    const counts = result ? { crossings: result.crossings.length, access: result.restrictions.length } : {};
    if (terrainState && (result || (hutsState && hutsState.items))) {
      counts.water = routeWater().length;
      counts.huts = routeHuts().length;
    }
    document.querySelectorAll('.info-toggle').forEach(btn => {
      const id = btn.dataset.info, on = infoOn(id);
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
      const [name, desc] = INFO_TIPS[id] || [btn.getAttribute('aria-label'), ''];
      btn.dataset.tipName = (on ? t('{name} — shown', { name: t(name) }) : t('{name} — hidden', { name: t(name) })) +
        (counts[id] != null ? ' · ' + tn('{n} on this route', '{n} on this route', counts[id]) : '');
      btn.dataset.tipDesc = t(desc);
      btn.dataset.tipHint = on ? t('Click to hide') : t('Click to show');
      btn.removeAttribute('title'); // the styled legend replaces the slow native tooltip
      let badge = btn.querySelector('.it-count');
      const n = counts[id];
      if (n == null) { if (badge) badge.remove(); return; }
      if (!badge) { badge = document.createElement('span'); badge.className = 'it-count'; btn.appendChild(badge); }
      badge.textContent = n;
    });
  }

  function onInfoToggle(id) {
    const on = !infoOn(id);
    setInfo(id, on);
    syncInfoToggleButtons();
    if (id === 'mountain' || id === 'air') {
      if (!currentWeatherData) return;
      if (id === 'air' && on && !currentWeatherData.air) loadAirQuality(weatherGen);
      renderWeatherDays(currentWeatherData.daily);
    } else if (id === 'transit') {
      applyTransitVisibility();
    } else if (id === 'huts') {
      applyPoiMarkers();
      syncInfoToggleButtons();
    } else {
      applyTerrainVisibility();
    }
  }

  async function loadAirQuality(gen) {
    const w = currentWeatherData;
    if (!w || w.air) return;
    w.air = 'loading';
    try {
      const params = new URLSearchParams({
        latitude: w.airLat.toFixed(4), longitude: w.airLon.toFixed(4), timezone: 'auto', forecast_days: 5,
        hourly: 'european_aqi,european_aqi_pm2_5,european_aqi_pm10,european_aqi_nitrogen_dioxide,european_aqi_ozone,' +
                AirSea.POLLEN_KEYS.join(','),
      });
      const r = await fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?${params}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      if (gen !== weatherGen || currentWeatherData !== w) return;
      w.air = d.hourly;
    } catch (_) {
      if (gen !== weatherGen || currentWeatherData !== w) return;
      w.air = 'error';
    }
    renderWeatherDays(w.daily);
  }

  async function loadWeatherForecast(points) {
    if (!points || !points.length) return;
    const gen = ++weatherGen;

    // Use geographic centroid for better accuracy across the whole route
    const lat = points.reduce((s, p) => s + p.lat, 0) / points.length;
    const lon = points.reduce((s, p) => s + p.lon, 0) / points.length;

    const section   = document.getElementById('weather-section');
    const daysEl    = document.getElementById('weather-days');
    const hourlyEl  = document.getElementById('weather-hourly');
    const locEl     = document.getElementById('weather-location');

    section.style.display   = 'block';
    hourlyEl.style.display  = 'none';
    daysEl.innerHTML = `<p class="weather-loading">${escapeHtml(t('Loading forecast…'))}</p>`;
    locEl.textContent = '';

    // Location name via Nominatim (zoom 10 → municipality level)
    try {
      const nr = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&zoom=10`,
        { headers: { 'Accept-Language': 'en' } }
      );
      const nd = await nr.json();
      const a  = nd.address || {};
      const place = a.city || a.town || a.village || a.municipality || a.county || a.state || '';
      const country = a.country_code ? a.country_code.toUpperCase() : '';
      locEl.textContent = [place, country].filter(Boolean).join(', ');
    } catch (_) {
      locEl.textContent = `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
    }

    // Weather forecast — daily + hourly in one request
    try {
      const params = new URLSearchParams({
        latitude:      lat.toFixed(4),
        longitude:     lon.toFixed(4),
        daily:         'weathercode,temperature_2m_max,temperature_2m_min,precipitation_sum,windspeed_10m_max,' +
                       'wind_gusts_10m_max,snowfall_sum,sunrise,sunset',
        hourly:        'temperature_2m,apparent_temperature,precipitation_probability,weathercode,windspeed_10m,' +
                       'wind_gusts_10m,cape,freezing_level_height,snow_depth,is_day,uv_index,visibility',
        timezone:      'auto',
        forecast_days: 7,
      });
      const wr = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
      if (!wr.ok) throw new Error('HTTP ' + wr.status);
      const wd = await wr.json();
      if (gen !== weatherGen) return; // another route was opened meanwhile
      const high = MountainWeather.highPoint(points);
      currentWeatherData = { daily: wd.daily, hourly: wd.hourly, baseElevation: wd.elevation, high, summit: null, ensemble: null,
                             air: null, airLat: lat, airLon: lon };
      renderWeatherDays(currentWeatherData.daily);
      if (airQualityEnabled()) loadAirQuality(gen);
      if (high && high.ele >= Avalanche.MIN_HIGH_POINT_M) loadAvalanche(gen, points, high);

      // Forecast confidence: an ensemble runs the same forecast many times with small
      // variations; how much the runs agree is how sure the forecast is. ICON's
      // ensemble (40 runs, ~13 km grid over Europe) is used because it agrees with the
      // main forecast here; ECMWF's coarser 51-run ensemble can tell a different story
      // in mountain valleys (e.g. 3 mm of rain vs 0 mm on the same day), which would
      // contradict the cards. ~150 KB for the week, loaded in the background.
      (async () => {
        try {
          const ep = new URLSearchParams({
            latitude: lat.toFixed(4), longitude: lon.toFixed(4), models: 'icon_seamless',
            hourly: 'temperature_2m,precipitation,wind_speed_10m,wind_gusts_10m',
            timezone: 'auto', forecast_days: 7,
          });
          const er = await fetch(`https://ensemble-api.open-meteo.com/v1/ensemble?${ep}`);
          if (!er.ok) throw new Error('HTTP ' + er.status);
          const ed = await er.json();
          if (gen !== weatherGen || !currentWeatherData) return;
          currentWeatherData.ensemble = ed.hourly;
          renderWeatherDays(currentWeatherData.daily);
        } catch (_) { /* confidence is a bonus; the forecast stays */ }
      })();

      // Second forecast at the route's high point, at its real altitude (Open-Meteo
      // adjusts temperature for the given elevation). Skipped on routes that stay
      // near the ground height of the main forecast: it would repeat the same numbers.
      if (MountainWeather.needsSummitForecast(high, wd.elevation)) {
        try {
          const sp = new URLSearchParams({
            latitude: high.lat.toFixed(4), longitude: high.lon.toFixed(4), elevation: Math.round(high.ele),
            daily: 'temperature_2m_max,temperature_2m_min,snowfall_sum',
            hourly: 'temperature_2m,snow_depth',
            timezone: 'auto', forecast_days: 7,
          });
          const sr = await fetch(`https://api.open-meteo.com/v1/forecast?${sp}`);
          if (!sr.ok) throw new Error('HTTP ' + sr.status);
          const sd = await sr.json();
          if (gen !== weatherGen) return;
          currentWeatherData.summit = { daily: sd.daily, hourly: sd.hourly, elevation: sd.elevation };
          renderWeatherDays(currentWeatherData.daily);
        } catch (_) { /* the summit view is a bonus; the main forecast stays */ }
      }
    } catch (err) {
      daysEl.innerHTML = `<p class="weather-error">${escapeHtml(t('Could not load forecast.'))}</p>`;
    }
  }


  // ── Terrain: surfaces, water crossings, restrictions (js/terrain.js) ─────────
  // Runs on demand (the free Overpass server can take ~30–60 s), then the result is
  // cached per track geometry, so reopening the route shows it instantly.

  const TERRAIN_MAP_PREF_KEY = 'gpxlib-terrain-map';
  let terrainGen   = 0;    // bumped on every route change; stale async results are dropped
  let terrainState = null; // { points, cum, result }

  function resetTerrain() {
    terrainGen++;
    terrainState = null;
    const section = document.getElementById('terrain-section');
    if (!section) return;
    section.style.display = 'none';
    document.getElementById('terrain-body').innerHTML = '';
    MapManager.clearTerrainOverlay();
    MapManager.clearPoiMarkers();
    resetHuts();
    syncInfoToggleButtons();
    closeRouteInfo();
  }

  function loadTerrain(points, stats) {
    resetTerrain();
    if (!points || points.length < 2 || !stats || !stats.cumulativeDistances) return;
    terrainState = { points, cum: stats.cumulativeDistances, result: Terrain.getCached(points) };
    applyTerrainVisibility();
  }

  // Shows what the terrain toggles ask for: the panel blocks (🛣️ 🏞️ 🚧), the map
  // markers (🚰), or the "Analyse terrain" prompt when none of it has been fetched.
  function applyTerrainVisibility() {
    syncInfoToggleButtons();
    renderRouteInfo(); // the ℹ️ card shows surface/type from the same analysis
    const section = document.getElementById('terrain-section');
    if (!section) return;
    if (!terrainState) { section.style.display = 'none'; return; }
    const wanted = TERRAIN_INFOS.filter(infoOn);
    const result = terrainState.result;
    const panelWanted = wanted.some(id => id !== 'water');
    if (!wanted.length || (result && !panelWanted)) {
      section.style.display = 'none';
      MapManager.clearTerrainOverlay();
    } else {
      section.style.display = 'block';
      if (result) renderTerrain(result, terrainGen); else if (!terrainState.running) renderTerrainPrompt();
    }
    applyPoiMarkers();
  }

  // ── ℹ️ Route info card: steepness bands, road surface, road type, hiking grade ──

  let routeInfoOpen = false;

  // Short distances in m (ft), longer ones in km (mi), like "217 m" / "4.4 km".
  function fmtStretch(m) {
    if (units === 'imperial') {
      const ft = m * M_TO_FT;
      return ft < 1000 ? `${Math.round(ft / 10) * 10} ft` : `${fmtNum(m / 1000 * KM_TO_MI, 1)} mi`;
    }
    return m < 1000 ? `${Math.round(m)} m` : `${fmtNum(m / 1000, 1)} km`;
  }

  function routeInfoHtml() {
    const parts = [];
    // Elevation gain: from the route's own elevations, so always available.
    const g = currentPoints.length && currentStats
      ? RouteInfo.gradientBreakdown(currentPoints, currentStats.cumulativeDistances) : null;
    if (g) {
      const rowsHtml = RouteInfo.GRADE_BANDS.map(b => {
        const { up, down } = g.bands[b.id];
        return `<tr><td><span class="ri-swatch" style="background:${b.color}"></span>${escapeHtml(t(b.label))}` +
          `<span class="ri-range">${escapeHtml(b.range)}</span></td>` +
          `<td>${up ? fmtStretch(up) : '—'}</td><td>${down ? fmtStretch(down) : '—'}</td></tr>`;
      }).join('');
      parts.push(`<table class="ri-table"><thead><tr><th>${escapeHtml(t('Elevation gain'))}</th><th>${escapeHtml(t('Ascent distance'))}</th><th>${escapeHtml(t('Descent distance'))}</th></tr></thead>` +
        `<tbody>${rowsHtml}<tr class="ri-flat"><td><span class="ri-swatch" style="background:#e2e8f0"></span>${escapeHtml(t('Flat'))}<span class="ri-range">${escapeHtml(t('under {pct}%', { pct: RouteInfo.FLAT_BELOW }))}</span></td>` +
        `<td colspan="2">${fmtStretch(g.flat)}</td></tr></tbody></table>`);
    } else {
      parts.push(`<p class="ri-note">${escapeHtml(t('This route has no elevation data, so there is no steepness breakdown.'))}</p>`);
    }

    // Road surface / type / hiking grade: from the OpenStreetMap terrain analysis.
    const result = terrainState && terrainState.result;
    const list = (title, rows, swatch) => rows.length
      ? `<h4 class="ri-sub">${title}</h4><ul class="ri-list">` + rows.map(r =>
          `<li>${swatch(r)}<span>${escapeHtml(t(r.label))}</span><span class="ri-dist">(${fmtStretch(r.km * 1000)})</span></li>`).join('') + '</ul>'
      : '';
    if (result && result.surfaceKm) {
      parts.push(list(escapeHtml(t('Road surface')), RouteInfo.rows(RouteInfo.SURFACES, result.surfaceKm),
        r => `<span class="ri-swatch${r.id === 'offpath' ? ' is-outline' : ''}" style="background:${r.color}"></span>`));
      parts.push(list(escapeHtml(t('Road type')), RouteInfo.rows(RouteInfo.TYPES, result.typeKm),
        r => `<span class="ri-line ri-line-${r.style}"></span>`));
      parts.push(list(escapeHtml(t('Hiking difficulty')), RouteInfo.rows(RouteInfo.SAC, result.sacKm),
        r => `<span class="ri-swatch" style="background:${r.color}"></span>`));
    } else if (terrainState && terrainState.running) {
      parts.push(`<p class="ri-note">${escapeHtml(t('Analysing the route from OpenStreetMap… this can take up to a minute.'))}</p>`);
    } else if (terrainState) {
      if (terrainState.error) {
        parts.push(`<p class="ri-error">${escapeHtml(t('Could not analyse the route: {error}. The free server is often busy for a few minutes; try again shortly.', { error: terrainState.error }))}</p>`);
      }
      parts.push(`<p class="ri-note">${escapeHtml(result ? t('Re-analyse the route to see road surface, road type and hiking difficulty.') : t('A one-off analysis from OpenStreetMap is needed to see road surface, road type and hiking difficulty.'))}</p>` +
        `<button type="button" class="terrain-btn ri-analyse">${escapeHtml(terrainState.error ? t('Try again') : result ? t('Re-analyse') : t('Analyse terrain'))}</button>`);
    }
    return `<div class="ri-head"><span class="ri-title">${escapeHtml(t('Route info'))}</span>` +
      `<button type="button" class="ri-close" aria-label="${escapeHtml(t('Close route info'))}">✕</button></div>` + parts.join('');
  }

  function placeRouteInfo() {
    const card = document.getElementById('route-info-card');
    const btn = document.getElementById('btn-route-info');
    if (!card || !routeInfoOpen) return;
    const r = btn.getBoundingClientRect(), c = card.getBoundingClientRect(), gap = 8;
    const below = r.bottom + gap + c.height <= window.innerHeight - 8;
    card.style.top = `${Math.max(8, below ? r.bottom + gap : r.top - gap - c.height)}px`;
    card.style.left = `${Math.min(Math.max(8, r.left), window.innerWidth - c.width - 8)}px`;
  }

  function renderRouteInfo() {
    const card = document.getElementById('route-info-card');
    if (!card || !routeInfoOpen) return;
    card.innerHTML = routeInfoHtml();
    card.querySelector('.ri-close').addEventListener('click', closeRouteInfo);
    const an = card.querySelector('.ri-analyse');
    if (an) an.addEventListener('click', () => { runTerrainAnalysis(); renderRouteInfo(); });
    placeRouteInfo();
  }

  function openRouteInfo() {
    routeInfoOpen = true;
    document.getElementById('route-info-card').hidden = false;
    document.getElementById('btn-route-info').setAttribute('aria-expanded', 'true');
    renderRouteInfo();
  }
  function closeRouteInfo() {
    routeInfoOpen = false;
    const card = document.getElementById('route-info-card');
    if (card) card.hidden = true;
    const btn = document.getElementById('btn-route-info');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  const POI_ICON = { water: '🚰', spring: '💧', shelter: '⛺️', peak: '⛰' };

  // ── refuges.info huts & water (⛺️ / 🚰) ──
  // Fetched when 🚰 or ⛺️ is on (no terrain analysis needed); merged with the OSM
  // huts/water from the analysis when there is one.
  let hutsState = null; // { gen, items: [...along track] | null, error }

  function resetHuts() { hutsState = null; }

  function loadHuts() {
    if (!terrainState || hutsState) return;
    const gen = terrainGen, st = terrainState;
    hutsState = { gen, items: null, error: null };
    Huts.fetchForRoute(st.points).then(all => {
      if (gen !== terrainGen || !hutsState) return;
      hutsState.items = Huts.alongTrack(all, st.points, st.cum);
      applyPoiMarkers();
      syncInfoToggleButtons();
    }).catch(() => {
      if (gen !== terrainGen || !hutsState) return;
      hutsState.error = true;
      if (infoOn('huts')) showShareToast(t('Could not load huts from refuges.info.'));
    });
  }

  // Water along the route: OSM (terrain analysis) + refuges.info, without duplicates.
  function routeWater() {
    const result = terrainState && terrainState.result;
    const osm = result && result.pois ? result.pois.filter(p => p.kind === 'water') : [];
    const ri = hutsState && hutsState.items ? hutsState.items.filter(h => h.kind === 'water') : [];
    const near = (a, b) => Math.abs(a.lat - b.lat) < 0.0005 && Math.abs(a.lon - b.lon) < 0.0007; // ~50 m
    return osm.concat(ri.filter(r => !osm.some(o => near(o, r))).map(r => ({ ...r, label: 'Water point' })))
      .sort((a, b) => a.km - b.km);
  }

  // Huts and shelters along the route: refuges.info merged with OSM.
  function routeHuts() {
    const result = terrainState && terrainState.result;
    const osm = result && result.pois ? result.pois.filter(p => p.kind === 'shelter') : [];
    const ri = hutsState && hutsState.items ? hutsState.items : [];
    return Huts.mergeShelters(ri, osm);
  }

  // Click card for a hut (all values escaped here; the map shows it as a popup).
  function hutPopupHtml(h) {
    const e = escapeHtml;
    const facts = [];
    if (h.ele) facts.push(fmtElev(h.ele));
    if (h.places) facts.push(tn('{n} place to sleep', '{n} places to sleep', h.places));
    if (h.mattresses) facts.push(tn('{n} on mattresses', '{n} on mattresses', h.mattresses));
    const FAC = [['water', t('water within 100 m')], ['fireplace', t('fireplace')], ['stove', t('stove')],
                 ['blankets', t('blankets')], ['latrines', t('latrines')], ['wood', t('firewood nearby')]];
    const fac = FAC.filter(([k]) => h.facilities && h.facilities[k] !== undefined)
      .map(([k, label]) => `<span class="hut-fac ${h.facilities[k] ? 'is-yes' : 'is-no'}">${h.facilities[k] ? '✓' : '✗'} ${e(label)}</span>`).join('');
    const warn = [];
    if (h.status === 'closed') warn.push(t('Reported closed'));
    if (h.status === 'destroyed') warn.push(t('Reported destroyed'));
    if (h.facilities && h.facilities.missingWall) warn.push(t('A wall is missing'));
    const links = [];
    if (h.link) links.push(`<a href="${e(h.link)}" target="_blank" rel="noopener noreferrer">${e(t('Details on refuges.info'))}</a>`);
    if (h.website && /^https?:\/\//.test(h.website)) links.push(`<a href="${e(h.website)}" target="_blank" rel="noopener noreferrer">${e(t('Website'))}</a>`);
    if (h.phone) links.push(`<a href="tel:${e(String(h.phone).replace(/[^\d+]/g, ''))}">${e(h.phone)}</a>`);
    return `<div class="hut-card"><strong class="hut-name">${e(h.name || t(h.label))}</strong>` +
      `<div class="hut-kind">${e(t(h.label))}${h.km != null ? ' · ' + e(terrainKm(h.km)) : ''}` +
      `${h.offM >= 40 ? ' · ' + e(t('{dist} off the track', { dist: fmtElev(h.offM) })) : ''}</div>` +
      (facts.length ? `<div class="hut-facts">${e(facts.join(' · '))}</div>` : '') +
      (fac ? `<div class="hut-facs">${fac}</div>` : '') +
      (warn.length ? `<div class="hut-warn">⚠️ ${e(warn.join(' · '))}</div>` : '') +
      (h.operator ? `<div class="hut-op">${e(h.operator)}</div>` : '') +
      (links.length ? `<div class="hut-links">${links.join(' · ')}</div>` : '') +
      `<div class="hut-src">${e(h.updated ? t('Updated {date}', { date: new Date(h.updated + 'T12:00:00').toLocaleDateString(I18n.locale()) }) + ' · ' : '')}` +
      `${e((h.sources || [h.source]).join(' + '))}${(h.sources || [h.source]).includes('refuges.info') ? ' (CC BY-SA)' : ''}</div></div>`;
  }

  function poiTooltip(p, label) {
    return (p.name ? p.name + ' · ' : '') + t(label || p.label) +
      (p.ele && (p.kind === 'peak' || Huts.SHELTER_KINDS.has(p.kind)) ? ` (${fmtElev(p.ele)})` : '') +
      (p.km != null ? ` · ${terrainKm(p.km)}` : '') +
      (p.offM >= 40 ? ' · ' + t('{dist} off the track', { dist: fmtElev(p.offM) }) : '');
  }

  function applyPoiMarkers() {
    const result = terrainState && terrainState.result;
    if (terrainState && (infoOn('water') || infoOn('huts'))) loadHuts();
    // 🚰 water
    if (infoOn('water') && terrainState) {
      MapManager.setPoiLayer('water', routeWater().map(p => ({
        lat: p.lat, lon: p.lon, icon: /spring/i.test(p.label) ? POI_ICON.spring : POI_ICON.water, text: poiTooltip(p),
      })));
    } else MapManager.clearPoiLayer('water');
    // ⛺️ huts & shelters, with a click card
    if (infoOn('huts') && terrainState) {
      MapManager.setPoiLayer('huts', routeHuts().map(h => ({
        lat: h.lat, lon: h.lon, icon: POI_ICON.shelter, text: poiTooltip(h), popupHtml: hutPopupHtml(h),
      })));
    } else MapManager.clearPoiLayer('huts');
    // ⛰ summits: always shown once the route has been analysed
    const peaks = result && result.pois ? result.pois.filter(p => p.kind === 'peak') : [];
    MapManager.setPoiLayer('summits', peaks.map(p => ({ lat: p.lat, lon: p.lon, icon: POI_ICON.peak, text: poiTooltip(p) })));
  }

  function renderTerrainPrompt(errorMsg) {
    const body = document.getElementById('terrain-body');
    body.innerHTML =
      `<p class="terrain-intro">${escapeHtml(t('This needs a one-off analysis of the route from OpenStreetMap: surfaces and hardest grade (🛣️), more water points on the map (🚰), summits, river crossings (🏞️) and access or seasonal restrictions (🚧).'))}</p>` +
      (errorMsg ? `<p class="weather-error">${escapeHtml(errorMsg)}</p>` : '') +
      `<button type="button" class="terrain-btn" id="terrain-analyse-btn">${escapeHtml(t('Analyse terrain'))}</button>`;
    document.getElementById('terrain-analyse-btn').addEventListener('click', runTerrainAnalysis);
  }

  async function runTerrainAnalysis() {
    if (!terrainState || terrainState.running) return;
    const gen = terrainGen, st = terrainState;
    st.running = true;
    st.error = null;
    renderRouteInfo();
    MapManager.clearTerrainOverlay();
    document.getElementById('terrain-body').innerHTML =
      `<p class="weather-loading">${escapeHtml(t('Analysing terrain from OpenStreetMap… this can take up to a minute.'))}</p>`;
    try {
      const result = await Terrain.analyzeRoute(st.points, st.cum);
      st.running = false;
      if (gen !== terrainGen) return; // the user moved on to another route
      st.result = result;
      applyTerrainVisibility();
    } catch (err) {
      st.running = false;
      if (gen !== terrainGen) return;
      st.error = errText(err);
      renderRouteInfo();
      renderTerrainPrompt(t('Could not analyse terrain ({error}). The free OpenStreetMap server may be busy; try again in a minute.', { error: errText(err) }));
    }
  }

  // "Access: access=no (foot=yes)", "Seasonal / conditional: motor_vehicle: no @ (Nov-May)"…
  // The OSM tag text stays as mapped; only the words around it are translated.
  function restrictionText(r) {
    const kind = { construction: t('Construction'), access: t('Access'), seasonal: t('Seasonal / conditional') }[r.kind] || r.kind;
    let txt = r.text
      .replace(/^Under construction/, t('Under construction'))
      .replace(/^seasonal: /, t('seasonal') + ': ')
      .replace(/^opening hours: /, t('opening hours') + ': ');
    return `${kind}: ${txt}${r.name ? ` · ${r.name}` : ''}`;
  }

  // Translated error message, with any technical detail (e.g. "Overpass error 502") as is.
  const errText = err => t(err.message) + (err.detail ? ` (${err.detail})` : '');

  function terrainKm(km) {
    return units === 'imperial' ? `mi ${fmtNum(km * KM_TO_MI, 1)}` : `km ${fmtNum(km, 1)}`;
  }

  function renderTerrain(result, gen) {
    if (!terrainState) return;
    terrainState.result = result;
    const C = Terrain.CATEGORIES;
    const total = result.totalKm || 1;
    const showSurface = infoOn('terrain'), showCross = infoOn('crossings'), showAccess = infoOn('access');

    const pointItem = (it, text, extra = '') =>
      `<li><button type="button" class="terrain-item" data-lat="${Number(it.lat)}" data-lon="${Number(it.lon)}" data-label="${escapeHtml(text)}">` +
      `<span class="terrain-km">${escapeHtml(terrainKm(it.km))}</span><span class="terrain-text">${escapeHtml(text)}</span></button>${extra}</li>`;

    const blocks = [];
    if (showSurface) {
      const cats = Terrain.CATEGORY_ORDER.filter(c => result.totals[c] > 0.005);
      const bar = cats.map(c => {
        const pct = 100 * result.totals[c] / total;
        return `<span class="terrain-bar-seg" style="width:${pct.toFixed(2)}%;background:${C[c].color}" title="${escapeHtml(t(C[c].label))}: ${pct.toFixed(0)}%"></span>`;
      }).join('');
      const legend = cats.map(c => {
        const pct = 100 * result.totals[c] / total;
        return `<li><span class="terrain-swatch" style="background:${C[c].color}"></span>` +
          `<span class="terrain-cat">${escapeHtml(t(C[c].label))}</span>` +
          `<span class="terrain-num">${escapeHtml(fmtDist(result.totals[c]))} · ${pct.toFixed(0)}%</span></li>`;
      }).join('');
      const hardest = result.hardest
        ? `<p class="terrain-hardest">${t('Hardest section: {grade} from {km}', { grade: `<strong>${escapeHtml(t(result.hardest.label))}</strong>`, km: escapeHtml(terrainKm(result.hardest.km)) })}</p>` : '';
      const unknownNote = result.totals.unknown > 0.005
        ? `<p class="terrain-note">${escapeHtml(t('“Not mapped” = no path or road in OpenStreetMap within 30 m (off-trail, or simply not mapped yet).'))}</p>` : '';
      blocks.push(`<h4 class="terrain-sub">🛣️ ${escapeHtml(t('Terrain'))} <label class="terrain-map-toggle"><input type="checkbox" id="terrain-map-toggle" /> ${escapeHtml(t('Colour route on map'))}</label></h4>` +
        `<div class="terrain-bar" role="img" aria-label="${escapeHtml(t('Surface breakdown'))}">${bar}</div>` +
        `<ul class="terrain-legend">${legend}</ul>` + unknownNote + hardest);
    }
    if (showCross) {
      const crossingText = c => (c.kind === 'ford' ? t('Ford') : t('Stream crossing, no bridge mapped')) + (c.name ? ` · ${c.name}` : '');
      blocks.push(`<h4 class="terrain-sub">🏞️ ${escapeHtml(t('Water crossings'))}</h4>` + (result.crossings.length
        ? `<ul class="terrain-list">${result.crossings.map((c, i) =>
            pointItem(c, crossingText(c), `<span class="terrain-flow" data-flow-idx="${i}"></span>`)).join('')}</ul>`
        : `<p class="terrain-none">${escapeHtml(t('None mapped.'))}</p>`));
    }
    if (showAccess) {
      blocks.push(`<h4 class="terrain-sub">🚧 ${escapeHtml(t('Access & seasonal restrictions'))}</h4>` + (result.restrictions.length
        ? `<p class="terrain-note">${escapeHtml(t('Tagged on the paths the route follows. Check whether they apply to you (e.g. closed to cars but open on foot).'))}</p>` +
          `<ul class="terrain-list">${result.restrictions.map(r => pointItem(r, restrictionText(r))).join('')}</ul>`
        : `<p class="terrain-none">${escapeHtml(t('None mapped.'))}</p>`));
    }
    // 🚰 lives on the map; say so here only if the cached analysis predates water data,
    // or if the route has none (worth knowing before you set off).
    if (infoOn('water') && !result.pois) blocks.push(`<p class="terrain-note">🚰 ${escapeHtml(t('Re-analyse to show water sources, huts and summits on the map.'))}</p>`);
    else if (infoOn('water') && result.totalKm > 8 && !routeWater().length)
      blocks.push(`<p class="terrain-note">🚰 ${escapeHtml(t('No mapped drinking water or springs on this route: carry enough for the whole day.'))}</p>`);

    const when = result.analyzedAt ? new Date(result.analyzedAt).toLocaleDateString(I18n.locale()) : '';
    const body = document.getElementById('terrain-body');
    body.innerHTML = blocks.join('') +
      `<p class="terrain-meta">${escapeHtml(t('Analysed {date}', { date: when }))} · <button type="button" class="terrain-link" id="terrain-reanalyse">${escapeHtml(t('Re-analyse'))}</button></p>`;

    body.querySelectorAll('.terrain-item').forEach(btn => btn.addEventListener('click', () =>
      MapManager.focusTerrainPoint(parseFloat(btn.dataset.lat), parseFloat(btn.dataset.lon), btn.dataset.label)));
    document.getElementById('terrain-reanalyse').addEventListener('click', runTerrainAnalysis);

    const toggle = document.getElementById('terrain-map-toggle');
    if (toggle) {
      toggle.checked = localStorage.getItem(TERRAIN_MAP_PREF_KEY) === '1';
      toggle.addEventListener('change', e => {
        localStorage.setItem(TERRAIN_MAP_PREF_KEY, e.target.checked ? '1' : '0');
        applyTerrainOverlay();
      });
    }
    applyTerrainOverlay();
    syncInfoToggleButtons();
    if (showCross) loadCrossingFlows(result.crossings, gen);
  }

  function applyTerrainOverlay() {
    const toggle = document.getElementById('terrain-map-toggle');
    const result = terrainState && terrainState.result;
    if (!result || !toggle || !toggle.checked || !infoOn('terrain')) { MapManager.clearTerrainOverlay(); return; }
    MapManager.showTerrainOverlay(result.lines.map(l => ({
      latlngs: l.latlngs, color: Terrain.CATEGORIES[l.category].color, label: Terrain.CATEGORIES[l.category].label,
    })));
  }

  // River flow at each crossing. Crossings within ~5 km share one model cell, so they
  // share one request; at most 4 requests per route.
  async function loadCrossingFlows(crossings, gen) {
    const groups = new Map();
    crossings.forEach((c, i) => {
      const key = (Math.round(c.lat * 20) / 20) + ',' + (Math.round(c.lon * 20) / 20);
      if (!groups.has(key)) groups.set(key, { lat: c.lat, lon: c.lon, idx: [] });
      groups.get(key).idx.push(i);
    });
    for (const g of [...groups.values()].slice(0, 4)) {
      let f = null;
      try { f = await Terrain.fetchFlow(g.lat, g.lon); } catch (_) { /* flow is a bonus; the crossing stays listed */ }
      if (gen !== terrainGen) return;
      if (!f || f.ratio === null) continue;
      const day = new Date(f.peakDate + 'T12:00:00').toLocaleDateString(I18n.locale(), { weekday: 'short', day: 'numeric', month: 'short' });
      // Below ~0.5 m³/s the ~5 km model cell has no real river in it, so a ratio is
      // noise (0.06 → 0.15 reads as "2.5×"). Say so instead of raising a false alarm.
      const tooSmall = f.usual < 0.5;
      const text = tooSmall
        ? t('River model: stream too small for the flow model to judge')
        : t('River model: {ratio}× usual flow this week (peak {day})', { ratio: f.ratio.toLocaleString(I18n.locale(), { maximumFractionDigits: 1 }), day });
      const cls = tooSmall ? 'is-normal' : f.ratio >= 4 ? 'is-high' : f.ratio >= 2 ? 'is-raised' : 'is-normal';
      g.idx.forEach(i => {
        const el = document.querySelector(`.terrain-flow[data-flow-idx="${i}"]`);
        if (!el) return;
        el.textContent = text;
        el.className = 'terrain-flow ' + cls;
        el.title = t('Open-Meteo / GloFAS river model on a ~5 km grid: a good guide for rivers, rough for small mountain streams. "Usual" = median of the past year.');
      });
    }
  }

  // ── Public transport to the start / back from the end (js/transit.js) ──────

  const TRANSIT_PLACE_KEY = 'gpxlib-transit-place'; // last place used: { name, lat, lon }
  let transitGen = 0;
  let transitRoute = null;  // { start: {lat, lon}, end: {lat, lon} }
  let transitPlace = null;  // resolved { name, lat, lon } for the text in the box

  function resetTransit() {
    transitGen++;
    transitRoute = null;
    const sec = document.getElementById('transit-section');
    if (!sec) return;
    sec.style.display = 'none';
    document.getElementById('transit-results').innerHTML = '';
  }

  function loadTransit(points) {
    resetTransit();
    if (!points || points.length < 2) return;
    const a = points[0], b = points[points.length - 1];
    transitRoute = { start: { lat: a.lat, lon: a.lon }, end: { lat: b.lat, lon: b.lon } };
    applyTransitVisibility();
    const input = document.getElementById('transit-place');
    if (!input.value) {
      try { transitPlace = JSON.parse(localStorage.getItem(TRANSIT_PLACE_KEY) || 'null'); } catch (_) { transitPlace = null; }
      if (transitPlace) input.value = transitPlace.name;
    }
    const timeEl = document.getElementById('transit-time');
    if (!timeEl.value) { // default: tomorrow 07:00, local time
      const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(7, 0, 0, 0);
      timeEl.value = `${localDateStr(t)}T07:00`;
    }
  }

  function applyTransitVisibility() {
    syncInfoToggleButtons();
    const sec = document.getElementById('transit-section');
    if (sec) sec.style.display = transitRoute && infoOn('transit') ? 'block' : 'none';
  }

  const fmtClock = d => d.toLocaleTimeString(I18n.locale(), { hour: '2-digit', minute: '2-digit' });
  const fmtMins = m => m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m} min`;

  function renderTransitResults(list, place, direction, alternatives) {
    const el = document.getElementById('transit-results');
    const altHtml = alternatives.length
      ? `<p class="transit-alt">Not the right place? ${alternatives.map((p, i) =>
          `<button type="button" class="terrain-link" data-alt="${i}">${escapeHtml(p.name)}${p.area ? ', ' + escapeHtml(p.area) : ''}</button>`).join(' · ')}</p>` : '';
    const head = `<p class="transit-using">${direction === 'to' ? 'From' : 'To'} <strong>${escapeHtml(place.name)}</strong></p>` + altHtml;
    if (!list.length) {
      el.innerHTML = head + '<p class="terrain-none">No connections found for that time. Try another time or a nearer starting place; the route may be beyond the reach of public transport.</p>';
    } else {
      el.innerHTML = head + '<ul class="transit-list">' + list.slice(0, 5).map(it => {
        const legs = it.legs.filter(l => l.mode !== 'WALK' || l.mins >= 2).map(l =>
          l.mode === 'WALK'
            ? `<span class="transit-leg is-walk">${l.icon} ${l.mins} min</span>`
            : `<span class="transit-leg" title="${escapeHtml((l.from || '') + ' → ' + (l.to || '') + (l.headsign ? ' (towards ' + l.headsign + ')' : ''))}">${l.icon} ${escapeHtml(l.line || l.mode.toLowerCase())}` +
              `<span class="transit-leg-to"> to ${escapeHtml(l.to || '')}</span></span>`).join('<span class="transit-sep">›</span>');
        const walk = it.trailheadWalkMin >= 20
          ? `<span class="transit-walk-note">${it.trailheadWalkMin} min walk ${direction === 'to' ? 'to the start' : 'from the end'}</span>` : '';
        return `<li><div class="transit-times"><strong>${fmtClock(it.start)} → ${fmtClock(it.end)}</strong>` +
          ` · ${fmtMins(it.durationMin)} · ${it.transfers === 0 ? 'direct' : it.transfers + (it.transfers === 1 ? ' change' : ' changes')}${walk ? ' · ' + walk : ''}</div>` +
          `<div class="transit-legs">${legs}</div></li>`;
      }).join('') + '</ul>';
    }
    el.querySelectorAll('[data-alt]').forEach(btn => btn.addEventListener('click', () => {
      const p = alternatives[Number(btn.dataset.alt)];
      transitPlace = { name: p.name + (p.area ? ', ' + p.area : ''), lat: p.lat, lon: p.lon };
      document.getElementById('transit-place').value = transitPlace.name;
      runTransitSearch();
    }));
  }

  async function runTransitSearch() {
    if (!transitRoute) return;
    const gen = ++transitGen;
    const el = document.getElementById('transit-results');
    const text = document.getElementById('transit-place').value.trim();
    const direction = document.getElementById('transit-direction').value;
    const arriveBy = document.getElementById('transit-timemode').value === 'arrive';
    const when = new Date(document.getElementById('transit-time').value);
    if (!text) { el.innerHTML = '<p class="weather-error">Enter where you are travelling from, or use 📍.</p>'; return; }
    if (isNaN(when)) { el.innerHTML = '<p class="weather-error">Pick a date and time.</p>'; return; }
    el.innerHTML = '<p class="weather-loading">Searching connections…</p>';
    try {
      let alternatives = [];
      if (!transitPlace || transitPlace.name !== text) {
        const found = await Transit.geocode(text);
        if (gen !== transitGen) return;
        if (!found.length) { el.innerHTML = `<p class="weather-error">Couldn't find “${escapeHtml(text)}”. Try a town or station name.</p>`; return; }
        // Label with the region (admin level 4, e.g. "Catalunya"), else the country, to tell same-named places apart.
        const area = p => {
          const areas = (p.areas || []).filter(a => a.name && a.name !== p.name);
          const pick = areas.find(a => a.adminLevel === 4) || areas.find(a => a.adminLevel === 2);
          return pick ? pick.name : '';
        };
        const mapped = found.slice(0, 5).map(p => ({ name: p.name, area: area(p), lat: p.lat, lon: p.lon }));
        transitPlace = { name: text, lat: mapped[0].lat, lon: mapped[0].lon, resolved: mapped[0].name + (mapped[0].area ? ', ' + mapped[0].area : '') };
        alternatives = mapped.slice(1);
      }
      localStorage.setItem(TRANSIT_PLACE_KEY, JSON.stringify({ name: transitPlace.name, lat: transitPlace.lat, lon: transitPlace.lon }));
      const place = { name: transitPlace.resolved || transitPlace.name, lat: transitPlace.lat, lon: transitPlace.lon };
      const [from, to] = direction === 'to' ? [place, transitRoute.start] : [transitRoute.end, place];
      const list = await Transit.plan(from, to, when, { arriveBy, direction });
      if (gen !== transitGen) return;
      renderTransitResults(list, place, direction, alternatives);
    } catch (err) {
      if (gen !== transitGen) return;
      el.innerHTML = `<p class="weather-error">${escapeHtml(err.message)}. Try again in a moment.</p>`;
    }
  }


  // ── Printable route sheet (download menu → Route sheet) ───────────────────────
  // One A4 page to print or "Save as PDF": map, profile, stats, steepness, terrain,
  // water/huts/crossings, the selected day's conditions, coordinates and the emergency
  // number — a paper backup for where there's no signal or the phone dies.

  const fmtCoord = (lat, lon) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

  function buildRouteSheetHtml() {
    const route = getActiveRoute() || {};
    const name = document.getElementById('route-name').textContent || route.name || t('Route');
    const desc = (document.getElementById('route-description').textContent || '').trim();
    const st = currentStats;
    const pts = currentPoints;
    const imperial = units === 'imperial';
    const durSec = currentRouteDurationSec();
    const high = MountainWeather.highPoint(pts);
    const loc = (document.getElementById('weather-location').textContent || '').trim();
    const cc = (loc.match(/,\s*([A-Z]{2})$/) || [])[1] || null;
    const diffKey = difficultyCache[route.id];
    const activity = currentActivity ? `${getActivityEmoji(currentActivity)} ${t((ACTIVITIES[currentActivity] || {}).name || currentActivity)}` : '';

    const stat = (label, value) => `<div class="rs-stat"><span>${escapeHtml(t(label))}</span><strong>${escapeHtml(value)}</strong></div>`;
    const stats = [
      stat('Distance', fmtDist(st.totalDistance)),
      stat('Duration', GPXParser.formatDuration(durSec) + (overrideDuration === null && !st.totalTime ? ' ' + t('(est.)') : '')),
      stat('Elevation gain', st.elevationGain ? '+' + fmtElev(st.elevationGain) : '—'),
      stat('Highest', st.maxElevation != null ? fmtElev(st.maxElevation) : '—'),
      stat('Lowest', st.minElevation != null ? fmtElev(st.minElevation) : '—'),
      diffKey ? stat('Difficulty', t(diffKey.charAt(0).toUpperCase() + diffKey.slice(1))) : '',
    ].join('');

    // Elevation profile (numbered waypoints marked on it, matching the map)
    const profile = GPXParser.buildElevationProfile(pts, st, 500);
    const svg = RouteInfo.profileSvg(profile, {
      height: 140,
      distFactor: imperial ? KM_TO_MI : 1, eleFactor: imperial ? M_TO_FT : 1,
      distUnit: imperial ? 'mi' : 'km', eleUnit: imperial ? 'ft' : 'm',
      marks: (currentWaypoints || []).map((w, i) => ({ dist: w.distKm || 0, label: String(i + 1) })),
    });

    // Steepness
    const g = RouteInfo.gradientBreakdown(pts, st.cumulativeDistances);
    const steep = g ? `<table class="rs-table"><tr><th>${escapeHtml(t('Steepness'))}</th><th>${escapeHtml(t('Up'))}</th><th>${escapeHtml(t('Down'))}</th></tr>` +
      RouteInfo.GRADE_BANDS.map(b => `<tr><td><span class="rs-sw" style="background:${b.color}"></span>${escapeHtml(t(b.label))} <small>${escapeHtml(b.range)}</small></td>` +
        `<td>${g.bands[b.id].up ? fmtStretch(g.bands[b.id].up) : '—'}</td><td>${g.bands[b.id].down ? fmtStretch(g.bands[b.id].down) : '—'}</td></tr>`).join('') +
      `<tr><td><span class="rs-sw" style="background:#e2e8f0"></span>${escapeHtml(t('Flat'))}</td><td colspan="2">${fmtStretch(g.flat)}</td></tr></table>` : '';

    // Terrain (only if this route has been analysed)
    const result = terrainState && terrainState.result;
    let terrain = '';
    const points = [];
    (currentWaypoints || []).forEach((w, i) => points.push({ km: w.distKm || 0, text: `${i + 1} · ${w.name || t('Waypoint')}${w.ele != null ? ' (' + fmtElev(w.ele) + ')' : ''}` }));
    if (result) {
      const list = (rows) => rows.map(r => `${escapeHtml(t(r.label))} ${fmtStretch(r.km * 1000)}`).join(' · ');
      if (result.surfaceKm) {
        terrain = `<p><strong>${escapeHtml(t('Surface:'))}</strong> ${list(RouteInfo.rows(RouteInfo.SURFACES, result.surfaceKm))}</p>` +
                  `<p><strong>${escapeHtml(t('Type:'))}</strong> ${list(RouteInfo.rows(RouteInfo.TYPES, result.typeKm))}</p>` +
                  (Object.keys(result.sacKm || {}).length ? `<p><strong>${escapeHtml(t('Hiking grade:'))}</strong> ${list(RouteInfo.rows(RouteInfo.SAC, result.sacKm))}</p>` : '');
      }
      (result.pois || []).filter(p => p.kind === 'peak').forEach(p => points.push({ km: p.km, text: `⛰ ${p.name ? p.name + ' · ' : ''}${t(p.label)}${p.ele ? ' (' + fmtElev(p.ele) + ')' : ''}` }));
      result.crossings.forEach(c => points.push({ km: c.km, text: `🏞️ ${c.kind === 'ford' ? t('Ford') : t('Stream crossing, no bridge mapped')}${c.name ? ' · ' + c.name : ''}` }));
      result.restrictions.forEach(r => points.push({ km: r.km, text: `🚧 ${restrictionText(r)}` }));
    }
    if (terrainState) {
      routeWater().forEach(p => points.push({ km: p.km, text: `${/spring/i.test(p.label) ? '💧' : '🚰'} ${p.name ? p.name + ' · ' : ''}${t(p.label)}` }));
      routeHuts().forEach(h => points.push({ km: h.km || 0, text: `⛺️ ${h.name ? h.name + ' · ' : ''}${t(h.label)}` +
        (h.places ? ' · ' + tn('{n} place to sleep', '{n} places to sleep', h.places) : '') +
        (h.offM >= 40 ? ' · ' + t('{dist} off the track', { dist: fmtElev(h.offM) }) : '') }));
    }
    points.sort((a, b) => a.km - b.km);
    const along = points.length
      ? `<table class="rs-table rs-along">${points.map(p => `<tr><td>${escapeHtml(terrainKm(p.km))}</td><td>${escapeHtml(p.text)}</td></tr>`).join('')}</table>`
      : `<p class="rs-muted">${escapeHtml(result ? t('No waypoints, water, huts or crossings mapped.') : t('Run the terrain analysis (🛣️) to list water, huts and crossings here.'))}</p>`;

    // Conditions for the day selected in the forecast (today otherwise)
    const dayIdx = selectedDayIndex !== null ? selectedDayIndex : 0;
    const cond = conditionRows(dayIdx, { mountain: true, air: infoOn('air') });
    const condHtml = cond && cond.rows.length
      ? `<h3>${escapeHtml(t('Conditions'))} · ${escapeHtml(cond.dayName)}</h3><ul class="rs-cond">` +
        cond.rows.map(r => `<li class="${r.cls || ''}"><span>${r.icon}</span><span>${r.html !== undefined ? r.html : escapeHtml(r.text)}</span></li>`).join('') + '</ul>'
      : `<h3>${escapeHtml(t('Conditions'))}</h3><p class="rs-muted">${escapeHtml(t('No forecast loaded.'))}</p>`;

    const a = pts[0], z = pts[pts.length - 1];
    const safety = `<div class="rs-safety"><strong>${escapeHtml(t('Emergency: {number}', { number: RouteInfo.emergencyNumber(cc) }))}</strong>` +
      `<span>${escapeHtml(t('Start {coords}', { coords: fmtCoord(a.lat, a.lon) }))}</span><span>${escapeHtml(t('End {coords}', { coords: fmtCoord(z.lat, z.lon) }))}</span>` +
      (high ? `<span>${escapeHtml(t('High point {coords} · {ele}', { coords: fmtCoord(high.lat, high.lon), ele: fmtElev(high.ele) }))}</span>` : '') +
      `<span>${escapeHtml(t('Tell someone your route and when you expect to be back.'))}</span></div>`;

    return `<header class="rs-head"><div><h1>${escapeHtml(name)}</h1>` +
        `<p class="rs-sub">${[activity, loc].filter(Boolean).map(escapeHtml).join(' · ')}</p>` +
        (desc ? `<p class="rs-desc">${escapeHtml(desc)}</p>` : '') + `</div>` +
        `<p class="rs-printed">${escapeHtml(t('Printed {date}', { date: new Date().toLocaleDateString(I18n.locale()) }))}</p></header>` +
      `<div class="rs-stats">${stats}</div>` +
      `<div id="rs-map" class="rs-map"></div>` +
      `<div class="rs-profile">${svg}</div>` +
      `<div class="rs-cols"><div>${steep}${terrain}<h3>${escapeHtml(t('Along the route'))}</h3>${along}</div><div>${condHtml}${safety}</div></div>` +
      `<footer class="rs-foot">GPX Library · ${escapeHtml(t('Map © OpenStreetMap contributors, OpenTopoMap (CC-BY-SA) · Forecast Open-Meteo'))} · ` +
      `${escapeHtml(t('Mapped data can be incomplete or out of date: check local sources before you go.'))}</footer>`;
  }

  async function printRouteSheet() {
    if (!currentPoints.length || !currentStats) return;
    // Huts and water from refuges.info belong on the sheet even if ⛺️ / 🚰 are off.
    if (terrainState && !(hutsState && hutsState.items)) {
      try {
        const all = await Huts.fetchForRoute(terrainState.points);
        hutsState = { gen: terrainGen, items: Huts.alongTrack(all, terrainState.points, terrainState.cum), error: null };
      } catch (_) { /* print without them */ }
    }
    let sheet = document.getElementById('print-sheet');
    if (!sheet) { sheet = document.createElement('div'); sheet.id = 'print-sheet'; document.body.appendChild(sheet); }
    sheet.innerHTML = buildRouteSheetHtml();
    showShareToast(t('Preparing the route sheet…'));
    document.body.classList.add('is-printing-sheet');
    const result = terrainState && terrainState.result;
    const pois = !terrainState ? [] : [
      ...routeWater().map(p => ({ lat: p.lat, lon: p.lon, icon: /spring/i.test(p.label) ? '💧' : '🚰' })),
      ...routeHuts().map(h => ({ lat: h.lat, lon: h.lon, icon: '⛺️' })),
      ...(result && result.pois ? result.pois.filter(p => p.kind === 'peak').map(p => ({ lat: p.lat, lon: p.lon, icon: '⛰' })) : []),
    ];
    try {
      await MapManager.renderPrintMap(document.getElementById('rs-map'), { points: currentPoints, waypoints: currentWaypoints || [], pois });
    } catch (err) {
      console.warn('Print map failed:', err);
    }
    const cleanup = () => {
      document.body.classList.remove('is-printing-sheet');
      MapManager.destroyPrintMap();
      sheet.innerHTML = '';
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
  }

  let selectedDayIndex = null;

  function dayConditionScore(code, precip, wind, gust = 0, storm = 0) {
    let score = 0;
    if      (code === 0)  score += 0;
    else if (code <= 3)   score += 10;
    else if (code <= 48)  score += 35;  // fog
    else if (code <= 57)  score += 50;  // drizzle
    else if (code <= 65)  score += 65;  // rain
    else if (code <= 67)  score += 75;  // freezing rain
    else if (code <= 77)  score += 80;  // snow
    else if (code <= 82)  score += 60;  // rain showers
    else if (code <= 86)  score += 75;  // snow showers
    else                  score += 100; // thunderstorm
    score += Math.min(precip * 4, 40);
    if (wind > 60)      score += 30;
    else if (wind > 40) score += 15;
    else if (wind > 25) score += 5;
    if (gust > 80)      score += 25; // gusts knock you off balance on ridges / bikes
    else if (gust > 60) score += 10;
    if (storm === 2)    score += 40;
    else if (storm === 1) score += 15;
    return score;
  }

  // Seconds the open route takes: recorded/overridden time, else the activity's default speed.
  function currentRouteDurationSec() {
    if (!currentStats) return null;
    const secs = overrideDuration !== null ? overrideDuration : currentStats.totalTime;
    if (secs && secs > 0) return secs;
    const dist = currentStats.totalDistance;
    return dist ? (dist / getDefaultSpeed(currentActivity)) * 3600 : null;
  }

  const fmtTemp = c => units === 'imperial' ? `${Math.round(c * 9 / 5 + 32)}°F` : `${Math.round(c)}°C`;
  const fmtTempShort = c => units === 'imperial' ? `${Math.round(c * 9 / 5 + 32)}°` : `${Math.round(c)}°`;
  const fmtSnowCm = cm => units === 'imperial' ? `${(cm / 2.54).toFixed(1)}"` : `${Math.round(cm)} cm`;
  const fmtWind = kmh => units === 'imperial' ? `${Math.round(kmh * 0.621371)}` : `${Math.round(kmh)}`;
  const windUnitLabel = () => units === 'imperial' ? 'mph' : 'km/h';

  // Per-day mountain facts used by both the day cards and the conditions panel.
  function mountainDay(dateStr, i) {
    const w = currentWeatherData;
    if (!w) return null;
    const storm = MountainWeather.stormHours(w.hourly, dateStr);
    const summitIdx = w.summit ? (w.summit.daily.time || []).indexOf(dateStr) : -1;
    return {
      gust: w.daily.wind_gusts_10m_max ? w.daily.wind_gusts_10m_max[i] : null,
      storm,
      stormLevel: storm.reduce((m, x) => Math.max(m, x.level), 0),
      freezing: MountainWeather.freezingLevel(w.hourly, dateStr),
      high: w.high,
      summit: summitIdx >= 0 ? {
        hi: w.summit.daily.temperature_2m_max[summitIdx], lo: w.summit.daily.temperature_2m_min[summitIdx],
        snowfall: w.summit.daily.snowfall_sum ? w.summit.daily.snowfall_sum[summitIdx] : null,
        snowDepthM: MountainWeather.dayMax(w.summit.hourly, 'snow_depth', dateStr),
      } : null,
      snowfall: w.daily.snowfall_sum ? w.daily.snowfall_sum[i] : null,
      snowDepthM: MountainWeather.dayMax(w.hourly, 'snow_depth', dateStr),
      daylight: w.daily.sunrise && w.daily.sunset
        ? MountainWeather.latestStart(w.daily.sunrise[i], w.daily.sunset[i], currentRouteDurationSec()) : null,
      avalanche: avalancheForDate(dateStr),
      airOn: airQualityEnabled(),
      air: airQualityEnabled() && w.air && typeof w.air === 'object' ? AirSea.airForDay(w.air, dateStr) : null,
      pollen: airQualityEnabled() && w.air && typeof w.air === 'object' ? AirSea.pollenForDay(w.air, dateStr) : null,
      airState: w.air,
      uv: MountainWeather.uvForDay(w.hourly, dateStr),
      lowVis: MountainWeather.lowVisibility(w.hourly, dateStr),
      ens: w.ensemble ? MountainWeather.ensembleDay(w.ensemble, dateStr) : null,
    };
  }

  // Snow on the ground (high point if known): relevant to UV, which snow reflects.
  const snowOnGround = md => {
    const d = md.summit && md.summit.snowDepthM != null ? md.summit.snowDepthM : md.snowDepthM;
    return d > 0.01;
  };
  // UV worth warning about: high on its own, or moderate with snow reflecting it.
  const uvWarning = md => md.uv && (md.uv.max >= 6 || (md.uv.max >= 3 && snowOnGround(md)));
  const CONF_LABEL = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };

  function renderWeatherDays(daily) {
    const daysEl   = document.getElementById('weather-days');
    const hourlyEl = document.getElementById('weather-hourly');
    if (!daysEl || !daily) return;

    const { time, weathercode, temperature_2m_max, temperature_2m_min,
            precipitation_sum, windspeed_10m_max } = daily;

    const isImperial = units === 'imperial';

    const keepSelected = selectedDayIndex; // re-renders (late data, units) keep the open day
    selectedDayIndex = null;
    hourlyEl.style.display = 'none';
    daysEl.innerHTML = '';

    // Score each day; identify best and not-recommended days
    const mdays = time.map((d, i) => mountainDay(d, i));
    const scores = time.map((_, i) =>
      dayConditionScore(weathercode[i], precipitation_sum[i], windspeed_10m_max[i],
                        mdays[i] ? mdays[i].gust || 0 : 0, mdays[i] ? mdays[i].stormLevel : 0)
    );
    const minScore = Math.min(...scores);
    const bestIdx  = minScore < 30 ? scores.indexOf(minScore) : -1;

    time.forEach((dateStr, i) => {
      const date    = new Date(dateStr + 'T12:00:00');
      const dow     = date.toLocaleDateString(I18n.locale() || 'en', { weekday: 'short' });
      const dayNum  = date.getDate();
      const monAbbr = date.toLocaleDateString(I18n.locale() || 'en', { month: 'short' });

      const code = weathercode[i];
      const icon = wmoIcon(code);
      const desc = wmoDesc(code);

      const tHi = isImperial
        ? Math.round(temperature_2m_max[i] * 9 / 5 + 32)
        : Math.round(temperature_2m_max[i]);
      const tLo = isImperial
        ? Math.round(temperature_2m_min[i] * 9 / 5 + 32)
        : Math.round(temperature_2m_min[i]);
      const tUnit = isImperial ? '°F' : '°C';

      const precip = precipitation_sum[i];
      const precipStr = isImperial
        ? `${(precip * 0.0394).toFixed(2)}"`
        : `${precip.toFixed(1)} mm`;

      const wind = windspeed_10m_max[i];
      const md = mdays[i];
      // Average wind, with gusts in brackets when they're notably stronger.
      const gustStr = md && md.gust && md.gust > wind + 10 ? ` (${fmtWind(md.gust)})` : '';
      const windStr = `${fmtWind(wind)}${gustStr} ${windUnitLabel()}`;

      const badges = [];
      if (md && md.stormLevel) badges.push(`<span class="wd-badge wd-storm" title="${escapeHtml(t('Thunderstorm risk {hours}', { hours: MountainWeather.formatHourRanges(md.storm.map(x => x.hour)) }))}">⚡</span>`);
      if (md && md.high && md.freezing !== null && md.freezing < md.high.ele)
        badges.push(`<span class="wd-badge wd-freeze" title="${escapeHtml(t("Freezing level {fl}, below the route's high point", { fl: fmtElev(md.freezing) }))}">❄️</span>`);
      if (md && md.gust > 60) badges.push(`<span class="wd-badge wd-gust" title="${escapeHtml(t('Gusts up to {speed} {unit}', { speed: fmtWind(md.gust), unit: windUnitLabel() }))}">🌬️</span>`);
      if (md && uvWarning(md)) badges.push(`<span class="wd-badge wd-uv" title="${escapeHtml(t(snowOnGround(md) ? 'UV up to {uv} ({cat}), plus snow reflection' : 'UV up to {uv} ({cat})', { uv: md.uv.max.toFixed(0), cat: t('uv|' + MountainWeather.uvCategory(md.uv.max)) }))}">🕶️</span>`);
      if (md && md.avalanche && md.avalanche.max >= 3) badges.push(`<span class="wd-badge wd-aval" title="${escapeHtml(t('Avalanche danger {level} ({name})', { level: md.avalanche.max, name: Avalanche.dangerName(md.avalanche.max) }))}">⚠️</span>`);
      if (md && md.air && md.air.level >= 2) badges.push(`<span class="wd-badge wd-air" title="${escapeHtml(t('Air quality: {band} (EAQI {aqi})', { band: t('air|' + md.air.label), aqi: md.air.aqi }))}">😷</span>`);
      if (md && md.pollen && md.pollen.types.some(t => t.level >= 2)) badges.push(`<span class="wd-badge wd-pollen" title="${escapeHtml(t('High pollen: {types}', { types: md.pollen.types.filter(pt => pt.level >= 2).map(pt => t(pt.label)).join(', ') }))}">🌼</span>`);
      if (md && md.lowVis) badges.push(`<span class="wd-badge wd-vis" title="${escapeHtml(t('Low visibility, down to {vis}', { vis: fmtElev(md.lowVis.minM) }))}">🌫️</span>`);
      const summitRow = md && md.summit
        ? `<div class="wd-row4" title="${escapeHtml(t("Forecast at the route's high point ({ele})", { ele: fmtElev(md.high.ele) }))}">⛰ ${fmtTempShort(md.summit.hi)} / ${fmtTempShort(md.summit.lo)}</div>`
        : '';

      const score = scores[i];
      const card = document.createElement('div');
      card.className = 'weather-day' +
        (i === bestIdx      ? ' is-best' : '') +
        (score >= 70        ? ' is-bad'  : '');
      card.title = t('{weather} — click for hourly', { weather: desc });
      card.innerHTML = `
        <div class="wd-row1">
          <span class="wd-dow">${dow}</span>
          <span class="wd-date">${dayNum}<span class="wd-mon">${monAbbr}</span></span>
          <span class="wd-icon">${icon}</span>
        </div>
        <div class="wd-row2">
          <span class="wd-hi">${tHi}${tUnit}</span>
          <span class="wd-lo">${tLo}${tUnit}</span>
        </div>
        <div class="wd-row3">
          <span>💧${precipStr}</span>
          <span>💨${windStr}</span>
        </div>${summitRow}${badges.length ? `<div class="wd-badges">${badges.join('')}</div>` : ''}` +
        (md && md.ens ? `<div class="wd-conf wd-conf-${md.ens.confidence}" title="${escapeHtml(t('{level}: how much {runs} forecast runs agree', { level: t(CONF_LABEL[md.ens.confidence]), runs: md.ens.runs }))}">${escapeHtml(t({ high: 'high conf.', medium: 'med. conf.', low: 'low conf.' }[md.ens.confidence]))}</div>` : '');

      card.addEventListener('click', () => {
        const wasSelected = selectedDayIndex === i;
        daysEl.querySelectorAll('.weather-day').forEach(c => c.classList.remove('is-selected'));
        if (wasSelected) {
          selectedDayIndex = null;
          hourlyEl.style.display = 'none';
          renderMountainConditions(0);
        } else {
          selectedDayIndex = i;
          card.classList.add('is-selected');
          renderHourlyForecast(dateStr);
          renderMountainConditions(i);
        }
      });

      daysEl.appendChild(card);
    });
    if (keepSelected !== null && daysEl.children[keepSelected]) daysEl.children[keepSelected].click();
    else renderMountainConditions(0);
  }

  // One-line-per-topic summary for a day (today unless a day card is selected).
  function renderMountainConditions(i) {
    const el = document.getElementById('weather-mountain');
    if (!el) return;
    const c = conditionRows(i, { mountain: infoOn('mountain'), air: true });
    el.innerHTML = c && c.rows.length
      ? `<h4 class="wm-title">${c.title} · ${escapeHtml(c.dayName)}</h4><ul class="wm-list">` +
        c.rows.map(r => `<li class="${r.cls || ''}"><span class="wm-icon">${r.icon}</span><span>${r.html !== undefined ? r.html : escapeHtml(r.text)}</span></li>`).join('') + '</ul>'
      : '';
  }

  // The day's condition rows ({ icon, text | html, cls }), shared by the forecast panel
  // and the printable route sheet. show.mountain / show.air pick the groups.
  function conditionRows(i, show) {
    const w = currentWeatherData;
    if (!w || !w.daily || !w.daily.time[i]) return null;
    const dateStr = w.daily.time[i];
    const md = mountainDay(dateStr, i);
    const dayName = i === 0 ? t('Today') : new Date(dateStr + 'T12:00:00').toLocaleDateString(I18n.locale(), { weekday: 'long', day: 'numeric', month: 'short' });
    const rows = [];

    if (md.high) {
      let txt = t('High point {ele}', { ele: fmtElev(md.high.ele) });
      if (md.summit) txt = t('High point {ele}: {hi} / {lo}', { ele: fmtElev(md.high.ele), hi: fmtTemp(md.summit.hi), lo: fmtTemp(md.summit.lo) });
      else if (w.baseElevation != null) txt = t('High point {ele} (close to the forecast altitude, so the temperatures above apply)', { ele: fmtElev(md.high.ele) });
      rows.push({ icon: '⛰', text: txt });
    }
    if (md.freezing !== null) {
      const below = md.high && md.freezing < md.high.ele;
      const fl = fmtElev(md.freezing);
      rows.push({ icon: '❄️', cls: below ? 'is-warn' : '',
        text: !md.high ? t('Freezing level {fl}', { fl })
          : below ? t('Freezing level {fl} — below the high point: expect ice or snow above about {above}', { fl, above: fmtElev(Math.round(md.freezing / 100) * 100) })
          : t('Freezing level {fl} — above the whole route', { fl }) });
    }
    const newSnow = md.summit && md.summit.snowfall != null ? md.summit.snowfall : md.snowfall;
    const depthM = md.summit && md.summit.snowDepthM != null ? md.summit.snowDepthM : md.snowDepthM;
    const snowParts = [];
    if (newSnow > 0) snowParts.push(t('{cm} new', { cm: fmtSnowCm(newSnow) }));
    if (depthM > 0.01) snowParts.push(t('{cm} on the ground', { cm: fmtSnowCm(depthM * 100) }));
    if (snowParts.length) {
      rows.push({ icon: '🌨', text: (md.summit ? t('Snow at the high point: {what}', { what: snowParts.join(', ') }) : t('Snow: {what}', { what: snowParts.join(', ') })) });
    }
    if (md.stormLevel) {
      const hours = MountainWeather.formatHourRanges(md.storm.map(x => x.hour));
      rows.push({ icon: '⚡', cls: md.stormLevel === 2 ? 'is-bad' : 'is-warn',
        text: md.stormLevel === 2
          ? t('Thunderstorm risk {hours} — likely: plan to be off summits and ridges by then', { hours })
          : t('Thunderstorm risk {hours} — possible', { hours }) });
    }
    if (md.gust > 40) rows.push({ icon: '🌬️', cls: md.gust > 60 ? 'is-warn' : '', text: t('Gusts up to {speed} {unit}', { speed: fmtWind(md.gust), unit: windUnitLabel() }) });
    if (uvWarning(md)) {
      const p = { uv: md.uv.max.toFixed(0), cat: t('uv|' + MountainWeather.uvCategory(md.uv.max)), hours: md.uv.hours.length ? MountainWeather.formatHourRanges(md.uv.hours) : '' };
      rows.push({ icon: '🕶️', cls: md.uv.max >= 8 ? 'is-bad' : 'is-warn',
        text: (p.hours ? t('UV up to {uv} ({cat}) {hours}', p) : t('UV up to {uv} ({cat})', p)) + ' — ' +
              (snowOnGround(md) ? t('snow on the ground reflects most UV, so exposure is much higher: sunglasses and sunscreen') : t('sunglasses and sunscreen')) });
    }
    if (md.lowVis) {
      const off = terrainState && terrainState.result ? terrainState.result.totals.unknown : 0;
      const p = { hours: MountainWeather.formatHourRanges(md.lowVis.hours), vis: fmtElev(md.lowVis.minM), off: fmtDist(off) };
      rows.push({ icon: '🌫️', cls: md.lowVis.minM < 200 ? 'is-bad' : 'is-warn',
        text: t('Low visibility (fog or low cloud) {hours}, down to {vis}', p) +
              (off > 0.2 ? ' — ' + t('{off} of this route is off mapped paths, so navigation will be harder', p) : '') });
    }
    if (md.avalanche) {
      const av = md.avalanche;
      // Link to the service that issued the bulletin (meteo.ad, ICGC, Lauegi…).
      const linkTo = x => {
        const url = x && x.link && /^https:\/\//.test(x.link) ? x.link : 'https://www.avalanches.org/';
        let host = 'avalanches.org';
        try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (_) {}
        return ` <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('Full bulletin ({site})', { site: host }))}</a>`;
      };
      if (av.rated.length) {
        const top = av.rated[0];
        const others = av.rated.slice(1).map(x => `${x.name}: ${x.r.max}`).join(', ');
        const desc = top.r.icgc ? Avalanche.describeIcgc(top.r) : Avalanche.describe(top.r);
        const quote = top.r.icgc && top.r.text ? ` <span class="wm-quote">ICGC: “${escapeHtml(top.r.text)}”</span>` : '';
        rows.push({ icon: '🏔', cls: av.max >= 4 ? 'is-bad' : av.max === 3 ? 'is-warn' : '',
          html: escapeHtml(t('Avalanche danger {desc} ({region})', { desc, region: top.name })) +
                (others ? escapeHtml(' · ' + t('elsewhere on the route {others}', { others })) : '') + '.' + quote + linkTo(top) });
      } else {
        const names = av.unrated.map(x => x.name).join(', ');
        rows.push({ icon: '🏔', html: escapeHtml(t('Avalanche danger: no danger level issued for {regions} on this day.', { regions: names })) + linkTo(av.unrated[0]) });
      }
    }
    const mountainRows = rows.length; // rows so far are mountain conditions; air rows follow
    if (md.airOn) {
      if (md.airState === 'loading') rows.push({ icon: '😷', text: t('Air quality: loading…') });
      else if (md.airState === 'error') rows.push({ icon: '😷', text: t('Air quality: could not load the forecast') });
      else {
        if (md.air) {
          const p = { band: t('air|' + md.air.label), aqi: md.air.aqi, pollutant: md.air.mainPollutant ? t(md.air.mainPollutant) : '' };
          rows.push({ icon: '😷', cls: md.air.level === 2 ? 'is-bad' : md.air.level === 1 ? 'is-warn' : '',
            text: md.air.mainPollutant && md.air.level ? t('Air quality: {band} (EAQI {aqi}), mainly {pollutant}', p) : t('Air quality: {band} (EAQI {aqi})', p) });
        } else {
          rows.push({ icon: '😷', text: t('Air quality: no forecast this far ahead (about 4 days)') });
        }
        if (!md.pollen) rows.push({ icon: '🌼', text: t('Pollen: no forecast for this day (Europe only, about 3 days ahead)') });
        else if (!md.pollen.types.length) rows.push({ icon: '🌼', text: t('Pollen: none expected') });
        else {
          const worst = md.pollen.types[0].level;
          rows.push({ icon: '🌼', cls: worst >= 3 ? 'is-bad' : worst >= 2 ? 'is-warn' : '',
            text: t('Pollen: {list}', { list: md.pollen.types.map(pt =>
              t('{type} {level} ({grains} grains/m³)', { type: t(pt.label), level: t('pollen|' + pt.levelLabel), grains: Math.round(pt.max) })).join(', ') }) });
        }
      }
    }
    const airRows = rows.splice(mountainRows); // keep air & pollen apart from the mountain rows
    if (md.ens) {
      const e = md.ens;
      const parts = [
        t('rain or snow in {pct}% of {runs} runs', { pct: e.rainChance, runs: e.runs }),
        t('max {lo} to {hi}', { lo: fmtTempShort(e.tempMax[0]), hi: fmtTemp(e.tempMax[1]) }),
      ];
      if (e.gust) parts.push(t('gusts {lo}–{hi} {unit}', { lo: fmtWind(e.gust[0]), hi: fmtWind(e.gust[1]), unit: windUnitLabel() }));
      rows.push({ icon: '🎯', cls: e.confidence === 'low' ? 'is-warn' : '',
        text: `${t(CONF_LABEL[e.confidence])} — ${parts.join(' · ')}` });
    }
    if (md.daylight) {
      const d = md.daylight;
      const p = { rise: d.sunrise, set: d.sunset, start: d.latest, dur: GPXParser.formatDuration(currentRouteDurationSec()) };
      rows.push({ icon: '🌅', cls: d.tooLong ? 'is-warn' : '',
        text: d.tooLong
          ? t('Daylight {rise}–{set} — this route ({dur}) is longer than the daylight available', p)
          : t('Daylight {rise}–{set} — start by {start} to finish a {dur} route 30 min before sunset', p) });
    }

    const shown = (show.mountain ? rows : []).concat(show.air ? airRows : []);
    const title = show.mountain ? (airRows.length && show.air ? t('Mountain conditions & air') : t('Mountain conditions')) : t('Air & pollen');
    return { title, dayName, dateStr, rows: shown };
  }

  function renderHourlyForecast(dateStr) {
    const hourlyEl = document.getElementById('weather-hourly');
    if (!hourlyEl || !currentWeatherData?.hourly) return;

    const { time, temperature_2m, apparent_temperature,
            precipitation_probability, weathercode, windspeed_10m } = currentWeatherData.hourly;
    const gusts = currentWeatherData.hourly.wind_gusts_10m || [];
    const capes = currentWeatherData.hourly.cape || [];
    const summitH = currentWeatherData.summit && currentWeatherData.summit.hourly;
    const ens = currentWeatherData.ensemble;
    const summitTemp = ts => {
      if (!summitH) return null;
      const k = summitH.time.indexOf(ts);
      return k >= 0 ? summitH.temperature_2m[k] : null;
    };

    const isImperial = units === 'imperial';
    const tUnit      = isImperial ? '°F' : '°C';

    const toF = c => Math.round(c * 9 / 5 + 32);
    const toMph = k => Math.round(k * 0.621371);

    // Compute scores for all hours of this day
    const dayIndices = time.reduce((acc, ts, j) => { if (ts.startsWith(dateStr)) acc.push(j); return acc; }, []);
    const hourStorm = j => MountainWeather.stormRisk(capes[j], precipitation_probability[j], weathercode[j]);
    const hourScores = dayIndices.map(j =>
      dayConditionScore(weathercode[j], (precipitation_probability[j] ?? 0) / 10, windspeed_10m[j], gusts[j] || 0, hourStorm(j))
    );
    // "Best hour" only among daylight hours: a calm 03:00 isn't useful advice.
    const isDay = currentWeatherData.hourly.is_day;
    const candidates = dayIndices.map((j, k) => ({ j, score: hourScores[k] }))
      .filter(c => !isDay || isDay[c.j] === 1);
    const best = candidates.reduce((m, c) => (!m || c.score < m.score ? c : m), null);
    const bestHourIdx = best && best.score < 30 ? best.j : -1;

    hourlyEl.innerHTML = '';
    const scroll = document.createElement('div');
    scroll.className = 'wh-scroll';

    time.forEach((ts, j) => {
      if (!ts.startsWith(dateStr)) return;

      const hour = ts.slice(11, 16); // "HH:MM"
      const code = weathercode[j];

      const temp = isImperial ? toF(temperature_2m[j]) : Math.round(temperature_2m[j]);
      const feel = isImperial ? toF(apparent_temperature[j]) : Math.round(apparent_temperature[j]);
      const wind = isImperial ? toMph(windspeed_10m[j]) : Math.round(windspeed_10m[j]);
      const windUnit = isImperial ? 'mph' : 'km/h';
      const prob = precipitation_probability[j] ?? 0;
      const storm = hourStorm(j);
      const hScore = dayConditionScore(code, prob / 10, windspeed_10m[j], gusts[j] || 0, storm);
      const gust = gusts[j] && gusts[j] > windspeed_10m[j] + 10 ? ` (${isImperial ? toMph(gusts[j]) : Math.round(gusts[j])})` : '';
      const st = summitTemp(ts);

      const chip = document.createElement('div');
      chip.className = 'weather-hour' +
        (j === bestHourIdx ? ' is-best' : '') +
        (hScore >= 70      ? ' is-bad'  : '') +
        (storm             ? ' is-storm' : '');
      if (storm) chip.title = storm === 2 ? t('Thunderstorm likely') : t('Thunderstorm possible');
      chip.innerHTML = `
        <span class="wh-time">${hour}</span>
        <span class="wh-icon">${wmoIcon(code)}</span>
        <span class="wh-temp">${temp}${tUnit}</span>
        <span class="wh-feel">${escapeHtml(t('feels {temp}', { temp: feel + tUnit }))}</span>
        <span class="wh-prob">💧${prob}%</span>
        <span class="wh-wind">💨${wind}${gust} ${windUnit}</span>` +
        (st !== null ? `<span class="wh-summit" title="${escapeHtml(t("At the route's high point"))}">⛰ ${fmtTempShort(st)}</span>` : '') +
        (() => {
          const eh = ens ? MountainWeather.ensembleHour(ens, ts) : null;
          if (!eh || !eh.temp) return '';
          const w = eh.wind ? ` · ${fmtWind(eh.wind[0])}–${fmtWind(eh.wind[1])}` : '';
          return `<span class="wh-range" title="${escapeHtml(t('Likely range across forecast runs (middle 80%): temperature · wind'))}">` +
                 `${fmtTempShort(eh.temp[0])}…${fmtTempShort(eh.temp[1])}${w}</span>`;
        })() +
        (storm ? `<span class="wh-storm">⚡ ${escapeHtml(storm === 2 ? t('storm likely') : t('storm possible'))}</span>` : '');
      scroll.appendChild(chip);
    });

    hourlyEl.appendChild(scroll);
    hourlyEl.style.display = 'block';
  }

  // WMO weather interpretation codes → emoji + description
  function wmoIcon(code) {
    if (code === 0)                       return '☀️';
    if (code === 1)                       return '🌤️';
    if (code === 2)                       return '⛅';
    if (code === 3)                       return '☁️';
    if (code === 45 || code === 48)       return '🌫️';
    if (code >= 51 && code <= 55)         return '🌦️';
    if (code >= 56 && code <= 57)         return '🌧️';
    if (code >= 61 && code <= 65)         return '🌧️';
    if (code >= 66 && code <= 67)         return '🌨️';
    if (code >= 71 && code <= 77)         return '❄️';
    if (code >= 80 && code <= 82)         return '🌧️';
    if (code === 85 || code === 86)       return '🌨️';
    if (code === 95)                      return '⛈️';
    if (code === 96 || code === 99)       return '⛈️';
    return '🌡️';
  }

  function wmoDesc(code) {
    const map = {
      0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
      45: 'Fog', 48: 'Icy fog',
      51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
      56: 'Freezing drizzle', 57: 'Heavy freezing drizzle',
      61: 'Slight rain', 63: 'Rain', 65: 'Heavy rain',
      66: 'Freezing rain', 67: 'Heavy freezing rain',
      71: 'Slight snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
      80: 'Slight showers', 81: 'Showers', 82: 'Heavy showers',
      85: 'Snow showers', 86: 'Heavy snow showers',
      95: 'Thunderstorm', 96: 'Thunderstorm + hail', 99: 'Thunderstorm + heavy hail',
    };
    return t(map[code] ?? 'Unknown');
  }

  // ── Mobile helpers ────────────────────────────────────────────────────────────

  function isMobile() {
    return window.innerWidth < 768;
  }

  function openMobileSidebar() {
    document.getElementById('sidebar').classList.add('mobile-open');
    const bd = document.getElementById('mobile-backdrop');
    if (bd) bd.classList.add('visible');
  }

  function closeMobileSidebar() {
    document.getElementById('sidebar').classList.remove('mobile-open');
    const bd = document.getElementById('mobile-backdrop');
    if (bd) bd.classList.remove('visible');
  }

  function setupMobileUI() {
    // Floating "Routes" button opens the sidebar drawer
    document.getElementById('mobile-lib-btn')?.addEventListener('click', openMobileSidebar);

    // Backdrop tap closes the sidebar drawer
    document.getElementById('mobile-backdrop')?.addEventListener('click', closeMobileSidebar);

    // Sheet handle tap toggles the details panel between peek and expanded
    document.getElementById('mobile-sheet-handle')?.addEventListener('click', () => {
      document.getElementById('details-panel').classList.toggle('mobile-expanded');
    });

    // Keyboard: Enter/Space on sheet handle
    document.getElementById('mobile-sheet-handle')?.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        document.getElementById('details-panel').classList.toggle('mobile-expanded');
      }
    });

    // Reset mobile state on resize to desktop
    window.addEventListener('resize', () => {
      if (!isMobile()) closeMobileSidebar();
    });
  }

  // ── Sidebar toggle ────────────────────────────────────────────────────────────

  function setupSidebarToggle() {
    const sidebar   = document.getElementById('sidebar');
    const toggleBtn = document.getElementById('sidebar-toggle-btn');

    toggleBtn.addEventListener('click', () => {
      if (isMobile()) {
        closeMobileSidebar();
        return;
      }
      const collapsed = sidebar.classList.toggle('collapsed');
      toggleBtn.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
      setTimeout(() => MapManager.invalidateMapSize(), 260);
    });
  }

  // ── Dark mode toggle ──────────────────────────────────────────────────────────

  // The app's default light/dark map canvas pair — auto-switched by the theme
  // toggle. Any other layer means the user explicitly picked one via the layers
  // menu, so the toggle leaves it alone rather than overriding their choice.
  const MAP_DEFAULT_LIGHT_LAYER = 'esri-light-gray';
  const MAP_DEFAULT_DARK_LAYER  = 'esri-dark-gray';

  function setupTheme() {
    const btn = document.getElementById('theme-toggle-btn');
    if (!btn) return;

    btn.addEventListener('click', () => {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      const currentLayer = MapManager.getCurrentLayer();
      if (isDark) {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('gpxlib-theme', 'light');
        if (currentLayer === MAP_DEFAULT_DARK_LAYER) {
          MapManager.setMapType(MAP_DEFAULT_LIGHT_LAYER);
          renderLayerList();
        }
      } else {
        document.documentElement.setAttribute('data-theme', 'dark');
        localStorage.setItem('gpxlib-theme', 'dark');
        if (currentLayer === MAP_DEFAULT_LIGHT_LAYER) {
          MapManager.setMapType(MAP_DEFAULT_DARK_LAYER);
          renderLayerList();
        }
      }
    });
  }

  // ── Overdue Planned check-in modal wiring ─────────────────────────────────────

  function setupPlannedCheckinModal() {
    const modal = document.getElementById('planned-checkin-modal');
    if (!modal) return;

    document.getElementById('planned-checkin-yes').addEventListener('click', () => {
      document.getElementById('planned-checkin-ask-step').style.display = 'none';
      document.getElementById('planned-checkin-duration-step').style.display = '';
      document.getElementById('planned-checkin-duration-input').focus();
    });

    document.getElementById('planned-checkin-back').addEventListener('click', () => {
      document.getElementById('planned-checkin-duration-step').style.display = 'none';
      document.getElementById('planned-checkin-ask-step').style.display = '';
    });

    document.getElementById('planned-checkin-confirm-done').addEventListener('click', () => {
      const raw = document.getElementById('planned-checkin-duration-input').value.trim();
      const durationSec = raw ? parseDurationInput(raw) : null;
      if (!durationSec) {
        document.getElementById('planned-checkin-error').textContent = raw
          ? 'Could not understand that duration — try "3:24", "3h24m", or "204" (minutes).'
          : 'Activity duration is required to mark this as Done.';
        return;
      }
      resolveCurrentPlannedCheckin(true, durationSec);
      showShareToast('Marked as Done.');
    });

    document.getElementById('planned-checkin-no').addEventListener('click', () => {
      resolveCurrentPlannedCheckin(false, null);
      showShareToast('Removed from logbook.');
    });

    document.getElementById('planned-checkin-later').addEventListener('click', dismissCurrentPlannedCheckin);
  }

  // ── Calendar button + modal wiring ────────────────────────────────────────────

  function setupCalendarButton() {
    const btn = document.getElementById('calendar-btn');
    if (!btn) return;
    btn.addEventListener('click', openCalendarModal);

    document.getElementById('calendar-modal-close').addEventListener('click', closeCalendarModal);
    document.getElementById('calendar-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeCalendarModal();
    });
    document.getElementById('calendar-day-popover-close').addEventListener('click', hideDayPopover);

    document.getElementById('calendar-prev-btn').addEventListener('click', () => {
      calendarViewMonth--;
      if (calendarViewMonth < 0) { calendarViewMonth = 11; calendarViewYear--; }
      hideDayPopover();
      renderCalendarMonth(calendarViewYear, calendarViewMonth);
    });
    document.getElementById('calendar-next-btn').addEventListener('click', () => {
      calendarViewMonth++;
      if (calendarViewMonth > 11) { calendarViewMonth = 0; calendarViewYear++; }
      hideDayPopover();
      renderCalendarMonth(calendarViewYear, calendarViewMonth);
    });
    document.getElementById('calendar-today-btn').addEventListener('click', () => {
      const today = new Date();
      calendarViewYear  = today.getFullYear();
      calendarViewMonth = today.getMonth();
      hideDayPopover();
      renderCalendarMonth(calendarViewYear, calendarViewMonth);
    });
  }

  // ── Stats dashboard button + modal wiring ─────────────────────────────────────

  function setupStatsButton() {
    const btn = document.getElementById('stats-btn');
    if (!btn) return;
    btn.addEventListener('click', openStatsModal);

    document.getElementById('stats-modal-close').addEventListener('click', closeStatsModal);
    document.getElementById('transit-form').addEventListener('submit', e => { e.preventDefault(); runTransitSearch(); });
    document.getElementById('transit-place').addEventListener('input', () => { transitPlace = null; });
    document.getElementById('transit-locate').addEventListener('click', () => {
      if (!navigator.geolocation) return;
      const el = document.getElementById('transit-results');
      el.innerHTML = '<p class="weather-loading">Finding your location…</p>';
      navigator.geolocation.getCurrentPosition(pos => {
        transitPlace = { name: 'My location', lat: pos.coords.latitude, lon: pos.coords.longitude };
        document.getElementById('transit-place').value = 'My location';
        runTransitSearch();
      }, () => { el.innerHTML = '<p class="weather-error">Could not get your location.</p>'; }, { timeout: 10000 });
    });

    // ℹ️ route info card
    const riCard = document.createElement('div');
    riCard.id = 'route-info-card';
    riCard.className = 'route-info-card';
    riCard.hidden = true;
    riCard.setAttribute('role', 'dialog');
    riCard.setAttribute('aria-label', t('Route info'));
    document.body.appendChild(riCard);
    document.getElementById('btn-route-info').addEventListener('click', e => {
      e.stopPropagation();
      if (routeInfoOpen) closeRouteInfo(); else openRouteInfo();
    });
    document.addEventListener('mousedown', e => {
      if (routeInfoOpen && !riCard.contains(e.target) && !e.target.closest('#btn-route-info')) closeRouteInfo();
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && routeInfoOpen) closeRouteInfo(); });
    document.getElementById('details-panel').addEventListener('scroll', placeRouteInfo, { passive: true });
    window.addEventListener('resize', placeRouteInfo);

    // Hover / focus legend: one floating box, placed below the icon, or above it when
    // there's no room below (e.g. the icon row is at the bottom of the panel).
    const tip = document.createElement('div');
    tip.id = 'info-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let tipBtn = null, tipTimer = null;
    function placeTip() {
      if (!tipBtn) return;
      tip.innerHTML = `<div class="tip-name">${escapeHtml(tipBtn.dataset.tipName || '')}</div>` +
        `<div>${escapeHtml(tipBtn.dataset.tipDesc || '')}</div><div class="tip-hint">${escapeHtml(tipBtn.dataset.tipHint || '')}</div>`;
      const r = tipBtn.getBoundingClientRect(), t = tip.getBoundingClientRect(), gap = 8;
      const below = r.bottom + gap + t.height <= window.innerHeight - 4;
      const top = below ? r.bottom + gap : r.top - gap - t.height;
      const left = Math.min(Math.max(4, r.right - t.width), window.innerWidth - t.width - 4); // right-aligned to the icon
      tip.style.top = `${Math.max(4, top)}px`;
      tip.style.left = `${left}px`;
    }
    function showTip(btn) {
      tipBtn = btn;
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => { placeTip(); tip.classList.add('is-visible'); }, 150);
    }
    function hideTip() {
      clearTimeout(tipTimer);
      tipBtn = null;
      tip.classList.remove('is-visible');
    }
    document.querySelectorAll('.info-toggle').forEach(btn => {
      btn.addEventListener('click', () => { onInfoToggle(btn.dataset.info); if (tipBtn === btn) placeTip(); });
      btn.addEventListener('mouseenter', () => showTip(btn));
      btn.addEventListener('mouseleave', hideTip);
      btn.addEventListener('focus', () => { if (btn.matches(':focus-visible')) showTip(btn); });
      btn.addEventListener('blur', hideTip);
      btn.setAttribute('aria-describedby', 'info-tip');
    });
    document.getElementById('details-panel').addEventListener('scroll', hideTip, { passive: true });
    syncInfoToggleButtons();

    // ── Sea conditions (🌊 map tool): forecast for the sea nearest the map centre ──
    let seaUnsub = null, seaTimer = null, seaGen = 0;
    const seaBtn = document.getElementById('btn-sea');
    const seaPanel = document.getElementById('sea-panel');
    const seaBody = document.getElementById('sea-panel-body');
    function stopSea() {
      seaGen++;
      if (seaUnsub) { seaUnsub(); seaUnsub = null; }
      clearTimeout(seaTimer);
      seaPanel.style.display = 'none';
      seaBtn.classList.remove('active');
      seaBtn.title = 'Show sea conditions near the map centre';
    }
    async function refreshSea() {
      const gen = ++seaGen;
      const { lat, lng } = MapManager.getViewState();
      seaBody.innerHTML = '<p class="sea-msg">Loading…</p>';
      try {
        const params = new URLSearchParams({
          latitude: lat.toFixed(4), longitude: lng.toFixed(4), timezone: 'auto', forecast_days: 5,
          daily: 'wave_height_max,wave_direction_dominant,wave_period_max,swell_wave_height_max',
          hourly: 'sea_surface_temperature',
        });
        const r = await fetch(`https://marine-api.open-meteo.com/v1/marine?${params}`);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const d = await r.json();
        if (gen !== seaGen) return;
        renderSea(d, lat, lng);
      } catch (err) {
        if (gen !== seaGen) return;
        seaBody.innerHTML = '<p class="sea-msg">Could not load the sea forecast.</p>';
      }
    }
    function renderSea(d, lat, lng) {
      const days = AirSea.seaDays(d);
      if (!days) {
        seaBody.innerHTML = '<p class="sea-msg">No sea data here. Pan the map so its centre is on or near the coast.</p>';
        return;
      }
      const imperial = units === 'imperial';
      const h = m => m == null ? '—' : imperial ? `${(m * 3.28084).toFixed(1)} ft` : `${m.toFixed(1)} m`;
      const t = c => c == null ? '—' : imperial ? `${Math.round(c * 9 / 5 + 32)}°F` : `${c.toFixed(0)}°C`;
      const km = GPXParser.haversine(lat, lng, d.latitude, d.longitude);
      const where = km > 1 ? ` · nearest sea point ${imperial ? (km * KM_TO_MI).toFixed(0) + ' mi' : km.toFixed(0) + ' km'} away` : '';
      seaBody.innerHTML =
        `<p class="sea-where">${d.latitude.toFixed(2)}°, ${d.longitude.toFixed(2)}°${escapeHtml(where)}</p>` +
        `<table class="sea-table"><thead><tr><th></th><th>Waves</th><th>From</th><th>Period</th><th>Swell</th><th>Sea</th></tr></thead><tbody>` +
        days.map(x => {
          const day = new Date(x.date + 'T12:00:00').toLocaleDateString(I18n.locale(), { weekday: 'short', day: 'numeric' });
          const rough = x.waveMax >= 2.5 ? ' is-bad' : x.waveMax >= 1.25 ? ' is-warn' : '';
          return `<tr><td>${escapeHtml(day)}</td>` +
            `<td class="sea-wave${rough}" title="${escapeHtml(x.state || '')}">${escapeHtml(h(x.waveMax))}<span class="sea-state">${escapeHtml(x.state || '')}</span></td>` +
            `<td>${escapeHtml(x.from || '—')}</td><td>${x.period != null ? Math.round(x.period) + ' s' : '—'}</td>` +
            `<td>${escapeHtml(h(x.swellMax))}</td><td>${escapeHtml(t(x.sst))}</td></tr>`;
        }).join('') + '</tbody></table>' +
        '<p class="sea-note">Max wave height per day (open sea, not the shoreline). Open-Meteo marine model.</p>';
    }
    seaBtn.addEventListener('click', () => {
      if (seaUnsub) { stopSea(); return; }
      seaBtn.classList.add('active');
      seaBtn.title = 'Hide sea conditions';
      seaPanel.style.display = 'block';
      refreshSea();
      seaUnsub = MapManager.onViewChange(() => { clearTimeout(seaTimer); seaTimer = setTimeout(refreshSea, 800); });
    });
    document.getElementById('sea-panel-close').addEventListener('click', stopSea);
    seaBtn.addEventListener('sea-refresh', refreshSea); // fired by the km/mi toggle


    document.getElementById('stats-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeStatsModal();
    });

    document.querySelectorAll('#stats-period-toggle .stats-period-opt').forEach(opt => {
      opt.addEventListener('click', () => {
        document.querySelectorAll('#stats-period-toggle .stats-period-opt').forEach(b =>
          b.classList.toggle('is-active', b === opt)
        );
        refreshStatsModal();
      });
    });

    document.getElementById('stats-time-prev').addEventListener('click', () => {
      stepStatsTimeNav(-1);
      refreshStatsModal();
    });
    document.getElementById('stats-time-next').addEventListener('click', () => {
      stepStatsTimeNav(1);
      refreshStatsModal();
    });
    document.getElementById('stats-progress-time-prev').addEventListener('click', () => {
      stepStatsTimeNav(-1);
      refreshStatsModal(); // totals too, not just the chart, so they show the same period
    });
    document.getElementById('stats-progress-time-next').addEventListener('click', () => {
      stepStatsTimeNav(1);
      refreshStatsModal(); // totals too, not just the chart, so they show the same period
    });

    document.querySelectorAll('#stats-progress-toggle .stats-period-opt').forEach(opt => {
      opt.addEventListener('click', () => {
        document.querySelectorAll('#stats-progress-toggle .stats-period-opt').forEach(b =>
          b.classList.toggle('is-active', b === opt)
        );
        statsProgressMetric = opt.dataset.metric;
        const scopeRoute = getScopedRoute();
        if (scopeRoute) renderProgressChart(scopeRoute);
      });
    });
  }

  // ── Manual activity modal wiring ──────────────────────────────────────────────

  function setupManualActivityModal() {
    const btn = document.getElementById('stats-log-manual-btn');
    if (!btn) return;
    populateManualActivitySelect();
    btn.addEventListener('click', () => { closeStatsModal(); openManualActivityModal(); });

    document.getElementById('manual-activity-close').addEventListener('click', closeManualActivityModal);
    document.getElementById('manual-activity-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeManualActivityModal();
    });
    document.getElementById('manual-activity-add-btn').addEventListener('click', handleManualActivitySave);
  }

  // ── Sidebar drag-to-resize ────────────────────────────────────────────────────

  function setupSidebarResize() {
    const handle  = document.getElementById('sidebar-resize-handle');
    const sidebar = document.getElementById('sidebar');
    if (!handle || !sidebar) return;

    let dragging  = false;
    let startX    = 0;
    let startW    = 0;
    let lastPress = 0;

    handle.addEventListener('mousedown', e => {
      if (sidebar.classList.contains('collapsed')) return;
      const now = Date.now();
      if (now - lastPress < 300) {
        // Double-click: reset to default width
        lastPress = 0;
        sidebar.style.width    = '';
        sidebar.style.minWidth = '';
        MapManager.invalidateMapSize();
        return;
      }
      lastPress = now;
      e.preventDefault();
      dragging  = true;
      startX    = e.clientX;
      startW    = sidebar.offsetWidth;
      sidebar.style.transition = 'none';
      document.body.classList.add('is-col-resizing');
    });

    document.addEventListener('mousemove', e => {
      if (!dragging) return;
      const newW = Math.max(200, Math.min(520, startW + e.clientX - startX));
      sidebar.style.width    = newW + 'px';
      sidebar.style.minWidth = newW + 'px';
      MapManager.invalidateMapSize();
    });

    document.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      sidebar.style.transition = '';
      document.body.classList.remove('is-col-resizing');
      MapManager.invalidateMapSize();
    });
  }

  // ── Resizable split panel ─────────────────────────────────────────────────────

  function setupSplitHandle() {
    const handle       = document.getElementById('split-handle');
    const mapCont      = document.getElementById('map-container');
    const routeView    = document.getElementById('route-view');
    const detailsPanel = document.getElementById('details-panel');

    if (!handle) return;

    let dragging    = false;
    let startY      = 0;
    let startHeight = 0;
    let lastPressAt = 0;  // timestamp of last press, used to detect double-click

    // Size the map so the details panel shows all its content without scrolling.
    //
    // WHY NOT scrollHeight: when the panel has no overflow, scrollHeight === offsetHeight
    // (the current allocated size), so every snap would just keep growing by the buffer.
    //
    // Instead we sum the heights of the panel's visible children directly — that value
    // is stable and doesn't change based on how much space the panel has been given.
    function snapToShowAll() {
      const cs      = window.getComputedStyle(detailsPanel);
      const padTop  = parseFloat(cs.paddingTop)    || 0;
      const padBot  = parseFloat(cs.paddingBottom) || 0;
      const gap     = parseFloat(cs.gap || cs.rowGap) || 16;

      const visible  = Array.from(detailsPanel.children).filter(
        el => window.getComputedStyle(el).display !== 'none'
      );
      const childrenH = visible.reduce((sum, el) => sum + el.offsetHeight, 0);
      // +8 covers the panel's border-top and any sub-pixel rounding
      const needed   = padTop + childrenH + gap * Math.max(0, visible.length - 1) + padBot + 8;

      const total = routeView.offsetHeight - handle.offsetHeight;
      const mapH  = Math.max(80, total - needed);
      mapCont.style.flex   = 'none';
      mapCont.style.height = mapH + 'px';
      MapManager.invalidateMapSize();
    }

    function startDrag(y) {
      const now = Date.now();

      // Two presses within 300 ms → treat as double-click, don't start a drag
      if (now - lastPressAt < 300) {
        lastPressAt = 0;
        snapToShowAll();
        return;
      }

      lastPressAt = now;
      dragging    = true;
      startY      = y;
      startHeight = mapCont.offsetHeight;
      document.body.classList.add('is-resizing');
    }

    function doDrag(y) {
      if (!dragging) return;
      const dy    = y - startY;
      const total = routeView.offsetHeight - handle.offsetHeight;
      const newH  = Math.max(80, Math.min(total - 80, startHeight + dy));
      mapCont.style.flex   = 'none';
      mapCont.style.height = newH + 'px';
      MapManager.invalidateMapSize();
    }

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('is-resizing');
      MapManager.invalidateMapSize();
    }

    // Mouse
    handle.addEventListener('mousedown', e => { e.preventDefault(); startDrag(e.clientY); });
    document.addEventListener('mousemove', e => doDrag(e.clientY));
    document.addEventListener('mouseup', endDrag);

    // Touch — same double-tap logic via startDrag
    handle.addEventListener('touchstart', e => { e.preventDefault(); startDrag(e.touches[0].clientY); }, { passive: false });
    document.addEventListener('touchmove', e => { if (dragging) { e.preventDefault(); doDrag(e.touches[0].clientY); } }, { passive: false });
    document.addEventListener('touchend', endDrag);
  }

  // ── Activity picker (inline icon click) ──────────────────────────────────────

  function showActivityPicker(anchor, route) {
    document.getElementById('activity-picker')?.remove();

    const picker = document.createElement('div');
    picker.id    = 'activity-picker';
    picker.className = 'activity-picker';

    // "No activity" option
    const noBtn = makePickerBtn('— No activity —', !route.activity, () => setRouteActivity(route, null));
    picker.appendChild(noBtn);

    // Grouped activity options
    Object.entries(CATEGORIES).forEach(([catKey, cat]) => {
      const label = document.createElement('div');
      label.className = 'ap-cat-label';
      label.textContent = `${cat.emoji} ${cat.name}`;
      picker.appendChild(label);

      Object.entries(ACTIVITIES)
        .filter(([, a]) => a.category === catKey)
        .forEach(([key, a]) => {
          picker.appendChild(
            makePickerBtn(`${a.emoji}  ${a.name}`, route.activity === key, () => setRouteActivity(route, key))
          );
        });
    });

    document.body.appendChild(picker);

    // Position: prefer below anchor, flip above if no space
    const rect  = anchor.getBoundingClientRect();
    const ph    = picker.offsetHeight;
    const pw    = picker.offsetWidth;
    const top   = (window.innerHeight - rect.bottom >= ph + 8)
      ? rect.bottom + 4
      : rect.top - ph - 4;
    picker.style.left = `${Math.min(rect.left, window.innerWidth - pw - 8)}px`;
    picker.style.top  = `${Math.max(8, top)}px`;

    // Close when clicking outside
    const dismiss = ev => {
      if (!picker.contains(ev.target)) {
        picker.remove();
        document.removeEventListener('click', dismiss, true);
      }
    };
    setTimeout(() => document.addEventListener('click', dismiss, true), 0);
  }

  function makePickerBtn(label, selected, onClick) {
    const btn = document.createElement('button');
    btn.className = 'ap-opt' + (selected ? ' is-sel' : '');
    btn.textContent = label;
    btn.addEventListener('click', e => { e.stopPropagation(); onClick(); });
    return btn;
  }

  function setRouteActivity(route, activityKey) {
    route.activity = activityKey || undefined;
    document.getElementById('activity-picker')?.remove();
    if (route.source === 'saved' && typeof route.id === 'number') {
      Storage.saveRoute(route)
        .then(() => { backupNeeded = true; scheduleBackup(); })
        .catch(err => console.warn('Activity persist failed:', err));
    }
    buildCategoryPills();
    renderFileTree();
    if (route.id === activeRouteId) setActivityIcon(activityKey);
  }

  // ── Panel helpers ─────────────────────────────────────────────────────────────

  function togglePanel(id) {
    const panel = document.getElementById(id);
    if (!panel) return;
    const wasHidden = panel.hidden;
    document.querySelectorAll('.map-panel').forEach(p => { p.hidden = true; });
    document.getElementById('map-toolbar').hidden = true;
    document.getElementById('btn-map-menu').classList.remove('active');
    if (wasHidden) panel.hidden = false;
  }

  function renderLayerList() {
    const container = document.getElementById('layer-list');
    if (!container) return;
    const layers  = MapManager.getLayers();
    const current = MapManager.getCurrentLayer();
    container.innerHTML = '';

    layers.forEach(layer => {
      const item = document.createElement('div');
      item.className = 'layer-option' + (layer.id === current ? ' is-active' : '');
      item.innerHTML = `
        <span class="layer-option-check"></span>
        <span class="layer-option-info">
          <span class="layer-option-name">${layer.label}</span>
          <span class="layer-option-src">${layer.source}</span>
        </span>`;
      item.addEventListener('click', () => {
        MapManager.setMapType(layer.id);
        document.getElementById('layer-panel').hidden = true;
        renderLayerList();
      });
      container.appendChild(item);
    });

    // Overlays: checkboxes that stack on any basemap (the panel stays open).
    const head = document.createElement('div');
    head.className = 'panel-subheader';
    head.textContent = 'Overlays';
    container.appendChild(head);
    MapManager.getTrailOverlays().forEach(o => {
      const row = document.createElement('label');
      row.className = 'layer-overlay-option';
      row.innerHTML = `<input type="checkbox" ${o.active ? 'checked' : ''} /> <span>${escapeHtml(o.label)}</span>` +
                      '<span class="layer-option-src">Waymarked Trails</span>';
      row.querySelector('input').addEventListener('change', e => {
        MapManager.setTrailOverlay(o.id, e.target.checked);
        saveTrailOverlayPrefs();
      });
      container.appendChild(row);
    });
  }

  const TRAIL_OVERLAY_PREF_KEY = 'gpxlib-trail-overlays';
  function saveTrailOverlayPrefs() {
    localStorage.setItem(TRAIL_OVERLAY_PREF_KEY,
      JSON.stringify(MapManager.getTrailOverlays().filter(o => o.active).map(o => o.id)));
  }
  function restoreTrailOverlays() {
    let ids = [];
    try { ids = JSON.parse(localStorage.getItem(TRAIL_OVERLAY_PREF_KEY) || '[]'); } catch (_) {}
    ids.forEach(id => MapManager.setTrailOverlay(id, true));
  }

  // ── Difficulty badge ──────────────────────────────────────────────────────────

  // Per-category formula config: gradNorm = gradient % that doubles the elevation score,
  // distFactor = points added per km of distance, thresholds = [easy, moderate, hard] boundaries.
  const DIFFICULTY_CFG = {
    hiking:         { gradNorm: 15, distFactor: 0.5,  thresholds: [5,  12, 25] },
    mountainSports: { gradNorm: 12, distFactor: 0.4,  thresholds: [6,  15, 30] },
    cycling:        { gradNorm: 18, distFactor: 0.2,  thresholds: [4,  12, 28] },
    snow:           { gradNorm: 15, distFactor: 0.4,  thresholds: [5,  12, 25] },
    running:        { gradNorm: 15, distFactor: 0.6,  thresholds: [4,  10, 20] },
    water:          { gradNorm: 20, distFactor: 0.25, thresholds: [3,   8, 15] },
  };

  const DIFFICULTY_LEVELS = {
    easy:     { circle: '🟢', label: 'Easy'     },
    moderate: { circle: '🟡', label: 'Moderate' },
    hard:     { circle: '🔴', label: 'Hard'      },
    expert:   { circle: '⚫', label: 'Expert'   },
  };

  function calcDifficulty(stats, activityKey) {
    const dist     = stats.totalDistance || 0;
    const gain     = stats.elevationGain || 0;
    const gradient = stats.avgUphillGradient || 0;

    if (dist < 0.1) return null;

    const cat = getActivityCategory(activityKey) || 'hiking';
    const cfg = DIFFICULTY_CFG[cat] || DIFFICULTY_CFG.hiking;

    const gradFactor = 1 + gradient / cfg.gradNorm;
    const score      = (gain / 100) * gradFactor + dist * cfg.distFactor;
    const [t1, t2, t3] = cfg.thresholds;

    if (score < t1) return 'easy';
    if (score < t2) return 'moderate';
    if (score < t3) return 'hard';
    return 'expert';
  }

  function setDifficultyBadge(difficulty) {
    const el = document.getElementById('route-difficulty-badge');
    if (!el) return;
    if (difficulty && DIFFICULTY_LEVELS[difficulty]) {
      const d = DIFFICULTY_LEVELS[difficulty];
      el.textContent   = d.circle;
      el.title         = d.label;
      el.style.display = '';
    } else {
      el.textContent   = '';
      el.style.display = 'none';
    }
  }

  function setReversedBadge(isReversed) {
    const el = document.getElementById('route-reversed-badge');
    if (!el) return;
    el.style.display = isReversed ? '' : 'none';
  }

  // ── Activity icon ─────────────────────────────────────────────────────────────

  function setActivityIcon(activityKey) {
    const el = document.getElementById('route-activity-icon');
    if (!el) return;
    const known = activityKey && ACTIVITIES[activityKey];
    if (known) {
      el.textContent = known.emoji;
      el.title       = known.name;
      el.style.display = '';
    } else {
      el.textContent   = '';
      el.style.display = 'none';
    }
  }

  // ── UI helpers ────────────────────────────────────────────────────────────────

  function showRouteView() {
    document.getElementById('route-view').classList.remove('no-route-active');
    MapManager.invalidateMapSize();
  }

  function showError(msg) {
    console.error(msg);
    const el = document.getElementById('route-name');
    if (el) el.textContent = '⚠ ' + msg;
  }

  // ── DOMContentLoaded: wire all interactive elements ───────────────────────────

  document.addEventListener('DOMContentLoaded', () => {

    // Render the map immediately, even with an empty library
    MapManager.ensureMap();
    if (document.documentElement.getAttribute('data-theme') === 'dark') {
      MapManager.setMapType(MAP_DEFAULT_DARK_LAYER);
    }
    restoreTrailOverlays();

    // Deploy date + GitHub link
    document.getElementById('deploy-date').textContent = DEPLOY_DATE;
    document.querySelector('a.sidebar-toolbar-btn').href = GITHUB_REPO;

    // Sort
    setupSort();

    // Overview mode
    document.getElementById('btn-overview').addEventListener('click', toggleOverview);

    // Bulk export GPX bar
    document.getElementById('bulk-export-select-all').addEventListener('change', e => {
      bulkExportSelectAll(e.currentTarget.checked);
    });
    document.getElementById('btn-bulk-export-download').addEventListener('click', exportSelectedRoutesAsGpx);
    document.getElementById('btn-bulk-show-map').addEventListener('click', showSelectedRoutesOnMap);
    document.getElementById('bulk-collections-select').addEventListener('change', e => {
      document.getElementById('btn-bulk-collection-delete').disabled = !e.target.value;
      if (e.target.value) applyCollectionToSelection(e.target.value);
    });
    document.getElementById('btn-bulk-collection-save').addEventListener('click', saveTickedRoutesAsCollection);
    document.getElementById('btn-bulk-collection-manage').addEventListener('click', openManageSets);
    document.getElementById('btn-bulk-collection-delete').addEventListener('click', () => {
      const id = document.getElementById('bulk-collections-select').value;
      if (!id) return;
      setCollections(getCollections().filter(c => c.id !== id));
      renderCollectionsSelect();
    });
    document.getElementById('btn-bulk-export-cancel').addEventListener('click', cancelBulkExport);

    // Layout controls
    setupMobileUI();
    setupSidebarToggle();
    setupSidebarResize();
    setupSplitHandle();
    setupTheme();
    setupCalendarButton();
    setupStatsButton();
    setupManualActivityModal();
    setupPlannedCheckinModal();

    // Track Creator
    setupTrackCreator();

    // Map search
    setupMapSearch();

    // Inline field editing — name, description, author
    document.getElementById('edit-btn-name').addEventListener('click', () => {
      const el = document.getElementById('route-name');
      if (trackCreatorActive) {
        startContentEdit(el, el.textContent.trim(), false, val => {
          trackCreatorName = val || null;
          el.textContent = val || 'New Track';
        });
        return;
      }
      if (!activeRouteId) return;
      startContentEdit(el, el.textContent.trim(), false, val => saveRouteField('name', val));
    });
    document.getElementById('edit-btn-description').addEventListener('click', () => {
      if (!activeRouteId) return;
      const el = document.getElementById('route-description');
      startContentEdit(el, el.textContent.trim(), true, val => saveRouteField('description', val));
    });
    document.querySelector('[data-field-edit="author"]').addEventListener('click', () => {
      if (!activeRouteId) return;
      const card    = document.querySelector('[data-field-edit="author"]');
      const valueEl = document.getElementById('stat-author');
      const current = (currentMeta?.author) || '';
      startEditing(card, valueEl, current, 'Author name', val => {
        valueEl.textContent = val || '—';
        saveRouteField('author', val);
      });
    });

    // Editable stats
    setupEditableStats();

    // Chart mode toggle (Elevation | Gradient)
    document.querySelectorAll('.chart-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        chartMode = btn.dataset.mode;
        document.querySelectorAll('.chart-mode-btn').forEach(b =>
          b.classList.toggle('is-active', b.dataset.mode === chartMode)
        );
        if (currentPoints.length && currentStats) renderElevationChart(currentPoints, currentStats, currentWaypoints);
      });
    });

    // Unit toggle (km | mi)
    document.querySelectorAll('.unit-opt').forEach(btn => {
      btn.addEventListener('click', () => {
        units = btn.dataset.unit;
        document.querySelectorAll('.unit-opt').forEach(b =>
          b.classList.toggle('is-active', b.dataset.unit === units)
        );
        updateStatDisplay();
        if (currentPoints.length && currentStats) renderElevationChart(currentPoints, currentStats, currentWaypoints);
        if (currentWeatherData) renderWeatherDays(currentWeatherData.daily);
        if (terrainState && terrainState.result) applyTerrainVisibility();
        renderRouteInfo();
        if (document.getElementById('btn-sea').classList.contains('active')) document.getElementById('btn-sea').dispatchEvent(new Event('sea-refresh'));
        renderSearchFilterChips(parseNumericFilters(searchQuery).filters);
      });
    });

    // Download button + dropdown
    const dlBtn  = document.getElementById('btn-download-route');
    const dlMenu = document.getElementById('download-menu');
    dlBtn.addEventListener('click', e => {
      e.stopPropagation();
      dlMenu.hidden = !dlMenu.hidden;
    });
    document.getElementById('dl-full').addEventListener('click', () => {
      dlMenu.hidden = true;
      if (currentGpxText) downloadGpx(currentGpxText, null);
    });
    document.getElementById('dl-simplified').addEventListener('click', () => {
      dlMenu.hidden = true;
      if (currentGpxText) downloadGpx(simplifyGpxForSharing(currentGpxText), 'simplified');
    });
    document.getElementById('dl-sheet').addEventListener('click', () => {
      dlMenu.hidden = true;
      printRouteSheet();
    });
    document.addEventListener('click', () => { dlMenu.hidden = true; });

    // Send to my GPS app button — generates a Gist and shows a QR of the raw GPX URL
    document.getElementById('btn-send-to-gps').addEventListener('click', sendToGpsQr);
    document.getElementById('gps-qr-modal-close').addEventListener('click', closeGpsQrModal);
    document.getElementById('gps-qr-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeGpsQrModal();
    });

    // Share route button
    document.getElementById('btn-share-route').addEventListener('click', shareRoute);

    // Share modal
    document.getElementById('share-modal-close').addEventListener('click', closeShareModal);
    document.getElementById('share-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeShareModal();
    });
    document.getElementById('share-url-input').addEventListener('click', e => e.target.select());
    document.getElementById('share-copy-btn').addEventListener('click', () => {
      const url    = document.getElementById('share-url-input').value;
      const btn    = document.getElementById('share-copy-btn');
      writeToClipboard(url)
        .then(() => {
          btn.textContent = 'Copied!';
          btn.classList.add('copied');
          setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 2000);
        })
        .catch(() => showShareToast('Could not copy — select the link and copy manually.'));
    });
    document.getElementById('share-change-token-btn').addEventListener('click', () => {
      closeShareModal();
      openPatModal();
    });

    // PAT modal
    document.getElementById('pat-modal-close').addEventListener('click', closePatModal);
    document.getElementById('pat-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closePatModal();
    });
    document.getElementById('pat-save-btn').addEventListener('click', handlePatSave);
    document.getElementById('pat-token-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') handlePatSave();
    });

    // GitHub import modal
    document.getElementById('gh-import-modal-close').addEventListener('click', closeGhImportModal);
    document.getElementById('gh-import-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeGhImportModal();
    });
    document.getElementById('gh-import-btn').addEventListener('click', handleGhImport);
    document.getElementById('gh-import-repo-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') handleGhImport();
    });

    // Backup modal
    document.getElementById('backup-status').addEventListener('click', openBackupModal);
    document.getElementById('backup-modal-close').addEventListener('click', closeBackupModal);
    document.getElementById('backup-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeBackupModal();
    });
    document.getElementById('backup-save-btn').addEventListener('click', handleBackupSave);
    document.getElementById('backup-repo-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') handleBackupSave();
    });

    const REPO_RE  = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}\/[a-zA-Z0-9._-]+$/;
    const TOKEN_RE = /^(ghp_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{59}|ghs_[A-Za-z0-9._]{36,}|ghu_[a-zA-Z0-9]{36}|ghr_[a-zA-Z0-9]{72})$/;
    const backupErr = document.getElementById('backup-error');

    document.getElementById('backup-repo-input').addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v && !REPO_RE.test(v))
        backupErr.textContent = 'Use the format: username/repo-name';
      else
        backupErr.textContent = '';
    });
    document.getElementById('backup-pat-input').addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v && !TOKEN_RE.test(v))
        backupErr.textContent = 'Invalid token format (expected ghp_…, github_pat_…, ghs_…, ghu_…, or ghr_…)';
      else
        backupErr.textContent = '';
    });

    // Privacy zones modal
    document.getElementById('privacy-modal-close').addEventListener('click', closePrivacyModal);
    document.getElementById('privacy-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closePrivacyModal();
    });
    document.getElementById('privacy-search-btn').addEventListener('click', handlePrivacySearch);
    document.getElementById('privacy-address-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') handlePrivacySearch();
    });
    document.getElementById('privacy-detect-btn').addEventListener('click', handlePrivacyDetect);
    document.getElementById('privacy-pick-btn').addEventListener('click', openMapPicker);
    document.getElementById('privacy-add-btn').addEventListener('click', handlePrivacyAddZone);
    document.getElementById('privacy-radius-slider').addEventListener('input', e => {
      const km = parseFloat(e.target.value);
      document.getElementById('privacy-radius-value').textContent = _formatRadius(km);
      if (privacyPending) privacyPending.radius = km;
    });
    document.getElementById('privacy-picker-radius').addEventListener('input', e => {
      const km = parseFloat(e.target.value);
      document.getElementById('privacy-picker-radius-value').textContent = _formatRadius(km);
      if (pickerCircle) pickerCircle.setRadius(km * 1000);
    });
    _initRadiusEditor('privacy-radius-slider',  'privacy-radius-value',        'privacy-radius-input');
    _initRadiusEditor('privacy-picker-radius',  'privacy-picker-radius-value', 'privacy-picker-radius-input');

    // Map picker
    document.getElementById('privacy-picker-cancel').addEventListener('click', closeMapPicker);
    document.getElementById('privacy-picker-confirm').addEventListener('click', confirmMapPicker);
    document.getElementById('privacy-picker-search-btn').addEventListener('click', handlePickerSearch);
    document.getElementById('privacy-picker-address').addEventListener('keydown', e => {
      if (e.key === 'Enter') handlePickerSearch();
    });

    // Share trim picker
    document.getElementById('share-trim-cancel') .addEventListener('click', closeShareTrimPicker);
    document.getElementById('share-trim-full')   .addEventListener('click', () => { closeShareTrimPicker(); doShare(currentGpxText, { full: true }); });
    document.getElementById('share-trim-confirm').addEventListener('click', confirmShareTrim);

    // Trim route button (edit start/end points)
    document.getElementById('btn-trim-route').addEventListener('click', openTrimPickerForEdit);

    // Reverse route button (flip track direction, overwrite)
    document.getElementById('btn-reverse-route').addEventListener('click', openReverseConfirm);

    // Waypoints modal
    document.getElementById('btn-waypoints-route').addEventListener('click', openWaypointsModal);
    document.getElementById('waypoints-modal-close').addEventListener('click', closeWaypointsModal);
    document.getElementById('waypoints-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeWaypointsModal();
    });
    document.getElementById('waypoints-pick-btn').addEventListener('click', enterWaypointAddMode);
    document.getElementById('waypoint-save-btn').addEventListener('click', handleWaypointComposerSave);
    document.getElementById('waypoint-add-cancel').addEventListener('click', exitWaypointAddMode);

    // Logbook modal
    document.getElementById('btn-logbook-route').addEventListener('click', openLogbookModal);
    document.getElementById('logbook-modal-close').addEventListener('click', closeLogbookModal);
    document.getElementById('logbook-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeLogbookModal();
    });
    document.getElementById('logbook-add-btn').addEventListener('click', handleLogbookSave);
    document.querySelectorAll('#logbook-label-group .logbook-label-opt').forEach(btn => {
      btn.addEventListener('click', () => setLogbookLabelGroupValue(btn.dataset.label));
    });
    document.querySelectorAll('#logbook-filter-row .logbook-filter-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('logbook-filter-row').dataset.filter = btn.dataset.filter;
        document.querySelectorAll('#logbook-filter-row .logbook-filter-pill').forEach(b =>
          b.classList.toggle('is-active', b === btn)
        );
        renderLogbookList(getActiveRoute());
      });
    });

    // Places panel + modal
    document.getElementById('btn-places').addEventListener('click', () => {
      togglePanel('places-panel');
      if (!document.getElementById('places-panel').hidden) renderPlacesCategoryFilter();
    });
    document.getElementById('places-visible-toggle').addEventListener('change', e => {
      setPlacesVisible(e.target.checked);
    });
    document.getElementById('btn-place-add').addEventListener('click', () => {
      document.getElementById('places-panel').hidden = true;
      enterPlaceAddMode();
    });
    document.getElementById('btn-places-manage').addEventListener('click', () => {
      document.getElementById('places-panel').hidden = true;
      openPlacesModal();
    });
    document.getElementById('places-modal-close').addEventListener('click', closePlacesModal);
    document.getElementById('places-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget) closePlacesModal();
    });
    document.getElementById('places-search-btn').addEventListener('click', handlePlacesAddressSearch);
    document.getElementById('places-address-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') handlePlacesAddressSearch();
    });
    document.getElementById('places-detect-btn').addEventListener('click', handlePlacesDetectLocation);
    document.getElementById('places-pick-btn').addEventListener('click', () => {
      document.getElementById('places-modal').style.display = 'none';
      enterPlaceAddMode();
    });
    document.getElementById('place-save-btn').addEventListener('click', handlePlaceComposerSave);
    document.getElementById('place-cat-add-btn').addEventListener('click', () => {
      const emoji = document.getElementById('place-cat-emoji-input').value.trim() || '🏷️';
      const name  = document.getElementById('place-cat-name-input').value.trim();
      if (!name) return;
      addPlaceCategory(name, emoji);
      scheduleBackup();
      document.getElementById('place-cat-emoji-input').value = '';
      document.getElementById('place-cat-name-input').value  = '';
      renderPlaceCategoriesManager();
      renderPlaceCategorySelect();
      renderPlacesCategoryFilter();
    });
    document.getElementById('place-add-cancel').addEventListener('click', exitPlaceAddMode);

    // Initialise privacy zone circles + places on the map
    MapManager.updatePrivacyZones(getPrivacyZones());
    refreshPlacesOnMap();

    // Shared-route expiration banner
    document.getElementById('banner-save-btn').addEventListener('click', async () => {
      if (sharedRouteRef) {
        await saveUploadToLibrary(sharedRouteRef);
        hideSharedRouteBanner();
      }
    });
    document.getElementById('banner-dismiss-btn').addEventListener('click', hideSharedRouteBanner);

    // Map toolbar — opens from the menu icon in the search bar, closes on
    // outside click or when another map panel (layers/legend/places) opens.
    const mapToolbar = document.getElementById('map-toolbar');
    const mapMenuBtn = document.getElementById('btn-map-menu');
    mapMenuBtn.addEventListener('click', e => {
      e.stopPropagation();
      const wasHidden = mapToolbar.hidden;
      document.querySelectorAll('.map-panel').forEach(p => { p.hidden = true; });
      mapToolbar.hidden = !wasHidden;
      mapMenuBtn.classList.toggle('active', !mapToolbar.hidden);
    });
    document.addEventListener('click', e => {
      if (!mapToolbar.hidden && !mapToolbar.contains(e.target) && !mapMenuBtn.contains(e.target)) {
        mapToolbar.hidden = true;
        mapMenuBtn.classList.remove('active');
      }
    });

    document.getElementById('btn-zoom-in') .addEventListener('click', () => MapManager.zoomIn());
    document.getElementById('btn-zoom-out').addEventListener('click', () => MapManager.zoomOut());

    const locateBtn = document.getElementById('btn-locate');
    locateBtn.addEventListener('click', () => {
      locateBtn.classList.add('locating');
      MapManager.locateUser(
        null,
        ()  => locateBtn.classList.remove('locating'),
        msg => { locateBtn.classList.remove('locating'); alert('Could not get your location:\n' + msg); }
      );
    });

    document.getElementById('btn-layers').addEventListener('click', () => {
      togglePanel('layer-panel');
      if (!document.getElementById('layer-panel').hidden) renderLayerList();
    });

    document.getElementById('btn-legend').addEventListener('click', () => {
      togglePanel('legend-panel');
    });

    const queryBtn = document.getElementById('btn-query');
    queryBtn.addEventListener('click', () => {
      const active = queryBtn.classList.toggle('active');
      if (active && trackCreatorActive) exitTrackCreatorMode();
      if (active && placeAddModeActive) exitPlaceAddMode();
      if (active && waypointAddModeActive) exitWaypointAddMode();
      MapManager.setQueryMode(active);
    });

    document.getElementById('btn-3d').addEventListener('click', () => {
      if (currentPoints.length >= 2) View3D.show(currentPoints);
    });

    // Ski piste overlay — load on demand for current viewport
    document.getElementById('btn-ski').addEventListener('click', async e => {
      const btn = e.currentTarget;
      if (skiOverlayActive) {
        skiOverlayActive = false;
        MapManager.clearSkiResort();
        btn.classList.remove('active');
        btn.title       = 'Show ski resort pistes for this area';
        btn.textContent = '❄️';
        return;
      }
      skiOverlayActive  = true;
      btn.classList.add('active');
      btn.textContent   = '⏳';
      btn.title         = 'Loading piste data…';
      try {
        const count = await MapManager.showSkiForViewport();
        btn.textContent = '❄️';
        btn.title       = 'Hide ski resort pistes';
        if (!count) showShareToast('No ski piste data found in this area. Try zooming to a resort.');
      } catch (err) {
        skiOverlayActive  = false;
        btn.classList.remove('active');
        btn.textContent   = '❄️';
        btn.title         = 'Show ski resort pistes for this area';
        if (err.message === 'zoom-too-low') {
          showShareToast('Zoom in to a ski resort area first.');
        } else {
          showShareToast('Could not load ski piste data.');
        }
      }
    });

    // ESC hides the piste legend
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        const legend = document.getElementById('piste-legend');
        if (legend && legend.style.display !== 'none') legend.style.display = 'none';
      }
    });

    document.addEventListener('click', e => {
      if (!e.target.closest('#map-toolbar') && !e.target.closest('.map-panel')) {
        document.querySelectorAll('.map-panel').forEach(p => { p.hidden = true; });
      }
    }, true);

    // Prompt before leaving if library has unexported/unbacked-up changes
    window.addEventListener('beforeunload', e => {
      if (backupNeeded && (!getBackupRepo() || !getPat())) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    init();
  });

})();
