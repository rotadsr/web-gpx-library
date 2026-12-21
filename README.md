# GPX Library 🗺️

A modern, feature-rich web app for managing and visualizing GPX routes. Built with **Leaflet.js**, **Chart.js**, and **MapLibre GL JS**, entirely client-side with **IndexedDB** persistence.

Try it live: https://rotadsr.github.io/web-gpx-library/


## Features

### 📍 Route Visualization
- Interactive map with multiple tile layers — Street Map, Topographic (OpenTopoMap), Satellite & Esri Topo, Cycling (CyclOSM), Humanitarian, and Esri Light Gray Canvas (default) / Dark Gray Canvas
- **Slope angle overlays** — colour-coded avalanche-risk slope shading for backcountry planning, covering the Alps (OpenSlopeMap) and the Pyrenees (ATES Maps WMS); layered automatically over a basemap outside their coverage area
- Route track display with start (🟢) and end (🔴) point markers
- **Waypoints (key points)** — named points along a route (parking, rappel/belay stations, huts, viewpoints, etc.) parsed from the GPX file's `<wpt>` entries, shown as violet dot markers on the map with name/elevation popups
- Real-time elevation cursor on the map
- **3D terrain view** — real elevation extrusion powered by MapLibre GL JS; route colour-coded blue→red by altitude; elevation profile cursor synced to both 2D and 3D maps
- **Sea conditions** — the 🌊 tool in the map menu shows a 5-day marine forecast for the sea nearest the map centre (max wave height and sea state, direction, period, swell, sea temperature), updating as you pan; inland it asks you to pan to the coast. Powered by the Open-Meteo Marine API
- **Marked trails overlay** — in the layer menu, tick **Marked hiking trails**, **Cycle routes** or **MTB routes** to draw official waymarked routes (GR, PR, national cycle routes…) from [Waymarked Trails](https://waymarkedtrails.org) on top of any basemap; the choice is remembered
- **Ski resort piste overlay** — colour-coded run difficulty (🟢 beginner → 🔵 easy → 🔴 intermediate → ⚫ advanced, dashed lifts) loaded automatically for 35 resorts across the Alps, Andorra, and Spain
- **Reverse route direction** — flip a track end-to-end with one click; a "⇄ Reversed" badge appears in the route header, and the flip persists to the library (click again to restore the original direction)
- **Map is always visible** — the map renders immediately even with an empty library, so you can pan/zoom/search right away
- **Map search** — type a place name (city, region, or country — e.g. "La Seu d'Urgell" or "Catalonia") in the search box on the map to fly straight there, powered by Nominatim
- **Collapsible map menu** — zoom, locate, layers, legend, query mode, ski overlay, Places, and 3D view all live behind a single menu icon (☰) next to the map search box, keeping the map clear until you need a tool

### 🪨 Terrain
- **ℹ️ Route info card** — the info button in the route header opens a summary card: an **elevation gain** table with the distance climbed and descended at each steepness (gentle 2–6%, moderate 6–12%, steep 12–20%, very steep 20%+, plus flat ground), measured over 50 m stretches from the route's own elevations so it works instantly and offline; and, after the terrain analysis (which can be started from the card), the distance on each **road surface** (asphalt, gravel, dirt, rock…, or undefined when OpenStreetMap doesn't say), each **road type** (main road, minor road, track, footpath, steps, via ferrata…) and each **hiking difficulty** grade (T1–T6)
- **What the route is made of** — click **Analyse terrain** in the details panel to see the distance and percentage on each surface: paved road, gravel/compacted, dirt track, trail, rocky/alpine, or not mapped (no path in OpenStreetMap within 30 m)
- **Hardest section** — the most demanding hiking grade on the route (SAC scale T1–T6) and where it starts
- **Water crossings** — mapped fords, and streams the route crosses where no bridge is mapped; for each, the river model's flow this week compared with the usual (median of the past year), from the Open-Meteo Flood API. Very small streams are flagged as too small for the model to judge
- **⛺️ Huts & shelters** — staffed and unstaffed huts, gîtes and natural shelters up to ~1 km from the route, from [refuges.info](https://www.refuges.info) (open, community-run, CC BY-SA) merged with OpenStreetMap; works without the terrain analysis. Click a hut on the map for its card: type, altitude, sleeping places, facilities (water nearby, fireplace, stove, blankets, latrines, firewood), closed/destroyed warnings, operator, website/phone and a link to its refuges.info page
- **🚰 Water** — drinking water, water points and springs (flagged when not known to be drinkable) within ~150 m of the track, from OpenStreetMap and refuges.info, shown on the map; long routes with no mapped water get a reminder to carry enough
- **⛰ Summits** — peaks the route passes over are always marked on the map once the route has been analysed
- **Access & seasonal restrictions** — tagged on the paths the route follows: closed or private access, roads under construction, and seasonal/conditional rules (e.g. a pass closed to vehicles November–May)
- **Colour route on map** — draws the route coloured by surface; click any crossing or restriction to fly to it
- Data comes from OpenStreetMap via the public Overpass API (an analysis can take up to a minute on that free server), and the result is cached in the browser so reopening the route is instant; trimming or reversing a route triggers a fresh analysis
- This is mapped data, not live conditions: it can be incomplete or out of date, so always check local sources for closures

### 📌 Places
- **Save your own points of interest** anywhere on the map — fountains, mountain refuges, viewpoints, parking, pumptracks, campsites, climbing/bouldering spots, or anything else — independent of any specific route, always visible while you browse
- **Built-in categories**: 💧 Water/Fountain, 🏠 Mountain Refuge/Shelter, 🔭 Viewpoint, 🅿️ Parking, 🚴 Pumptrack, ⛺ Camping, 🧗 Climbing/Bouldering, 📍 Other
- **Custom categories** — define your own label and emoji for anything not covered by the built-ins; they behave identically to built-in categories for filtering and display
- **Three ways to add a place**: click directly on the map, search an address, or use your current location
- **Category filter** — show only one category at a time from the Places panel, with a live count per category
- **Manage places** — a dedicated modal lists every saved place with inline edit and delete
- Places are stored in the browser (localStorage) and included in Export Library / GitHub auto-backup alongside your routes

### 🚆 Getting there
- **Public transport to the start** — enter a town, station or address (or use 📍 your location), pick leave-at or arrive-by and a time, and get up to five connections with every bus, train and walking leg, including up to an hour's walk between the last stop and the trailhead (highlighted when it's 20 min or more)
- **Back from the end** — switch the direction to plan the return from where the route finishes, useful for point-to-point routes
- Your last starting place is remembered; if a name matches several places, the alternatives are offered
- Powered by [Transitous](https://transitous.org), a community-run open trip planner; coverage varies by region, so confirm with the operator

### 📍 Waypoints
- **Add, edit, and remove key points on a route** — rappel/belay stations, parking, huts, viewpoints, or anything else worth marking along the track, directly from the route header
- Shown as violet dot markers on the map (with name/elevation popups) and on the elevation profile chart (hover near one to see its name in the chart tooltip)
- **Add by clicking the map** — opens the same click-to-place mode used by Places; the new waypoint is positioned exactly where you click
- **Edit name and notes** inline from the Waypoints modal; position is set when added and isn't editable afterward — remove and re-add to relocate one
- Unlike Places, waypoints belong to the route itself — they're read from and written back into the route's GPX data (the same `<wpt>` entries recognised when importing a GPX file with existing waypoints), so they travel with the route through Export Library, Share, and GitHub auto-backup

### 📓 Logbook
- **Keep a journal per route** — log every time you did the route, with a date and free-text notes (e.g. "Better for summer, start 10AM–12PM to avoid the heat")
- **Label each entry** — Done, Planned, or Want to do; the date represents when it happened (Done) or when you intend to do it (Planned/Want to do)
- Multiple entries per route, sorted newest first, each editable or removable; filter the list by label
- Opens from the notebook icon in the route header; a small badge shows how many entries a route has
- Only available for routes saved to **My Library** — session uploads must be saved first, since logbook entries live with the route record
- Logbook entries are persisted in IndexedDB with the route itself, so they round-trip through Export Library, Import, and GitHub auto-backup automatically
- **Overdue Planned check-in** — when you open the app and a Planned entry's date has passed, you're asked whether you did it: confirm to convert it to Done (enter how long it took), or decline to remove it from the logbook. Multiple overdue entries are asked one at a time; dismissing without answering asks again next time

### 📅 Calendar
- **Global calendar** — click the calendar icon in the sidebar header to see every route's logbook entries across your whole library on one month grid
- Days with entries show a colour-coded dot per label — 🟢 Done, 🔵 Planned, 🟡 Want to do
- Click a day to see that day's entries in a popover; click an entry to jump straight to that route
- Navigate months with the prev/next arrows, or jump back to the current month with **Today**

### 📊 Stats Dashboard
- **Click the bar-chart icon** in the sidebar header for an aggregate view of everything logged as **Done** (Planned/Want-to-do entries aren't counted)
- **Month / Year / All** — pick the period; the prev/next arrows step through days (Month), months (Year), or aren't shown at all (All, since there's nothing to page through)
- **Totals** — total distance, total elevation gained, routes completed, and total time for the selected period
- **Activity breakdown** — a bar chart of distance by activity category
- **Activity over time** — a stacked bar chart (days/months/years to match the period) coloured by activity, so you can see both your busiest periods and the mix of sports
- **Top 10 most repeated routes** — a ranked list of the routes you've logged as Done the most; click one to jump to it
- **Track other activities** — log a sport, date, distance, elevation gain, and duration for an activity with no saved route (a ski resort day, a ride tracked on a smartwatch you don't want to keep as a route). Counted in every total/chart above, but never shown as a route in your library, and excluded from the most-repeated list
- Selecting a specific route scopes the dashboard to just that route (progress-over-time chart with a Duration/Avg speed toggle) instead of the global view; go back to **Show all** to see everything again
- All figures respect your metric/imperial unit setting

### 🧭 Track Creator
- **Build a route by clicking the map** — open **"···"** → **Create Track…** in the library header, then click points on the map to build a route from scratch
- **Snap to path** — consecutive points are automatically routed along real roads/trails via the [BRouter](https://brouter.de/) public routing server, with a choice of profile: Hiking, Walking, Cycling, or Mountain bike
- **Draw mode** — switch to freehand drawing for stretches that aren't in BRouter's routing data (e.g. an unmapped trail); points connect with straight lines instead of snapping. Snap and Draw segments can be mixed freely within the same track — switch modes at any point while building. Drawn stretches get real elevation too: a point is added every 25 m along each straight line and its height comes from the free [Open-Meteo elevation API](https://open-meteo.com/en/docs/elevation-api) (~90 m terrain model), so drawn and mixed tracks have a full elevation profile, gain and gradient
- **Live feedback** — the details panel below the map fills in with real stats (distance, elevation gain/loss, gradient) and the elevation/gradient chart as you add points, exactly like viewing any saved route
- **Undo / Redo** — step backward and forward through placed points; adding a new point after an undo clears the redo history, as usual
- **Name it as you build** — click the pencil next to the track title to type a name before saving, or leave it and a default date-based name is used
- **Save** — once you have a valid route, click **Save track**; it's written to your library and opens immediately with every field (name, description, author, activity, tags, folder) editable exactly like any other route
- **Dismiss** — discard everything and exit at any time without saving

### 🗺️ Overview Mode
- **Show all routes** on the map at once with the "Show all" button
- **Smart default view** — automatically frames whichever region holds the most of your routes (e.g. the Pyrenees, if that's where most of your library lives) instead of zooming out to fit every route worldwide; falls back to fitting everything if your routes aren't split into distinct regions
- At zoom ≤ 9, routes automatically switch to a **density heatmap** — colour intensity shows where routes concentrate
- **Route count bubbles** per zone show how many routes are in each area
- Click a heatmap zone to zoom the map to fit that area
- Click any route in the sidebar to exit overview and fly to that track; click the same route again to return to overview

### 🎨 Multi-route view
- **Select several routes and see them together** — open **"···"** → **Bulk export GPX**, tick routes and click **🗺 Show on map**; each route is drawn in its own colour with a legend
- **Legend controls** — show/hide each route, pick a custom colour, click a name to zoom to it; combined distance and elevation gain update with what's visible
- **Overlaid elevation profiles** — compare every selected route's profile on one chart (**📈 Profiles**)
- **Comparison table** — distance, gain, max elevation, gradient, duration, speed and difficulty side by side (**📋 Compare**)
- **Merge** the visible routes into one new route in your library (**🔗 Merge**); each source stays a separate track segment
- **Sets** — save a selection as a named set (**⭐ Save set**) and re-select it later from the **Sets…** dropdown in selection mode (stored in this browser; only routes saved to My Library can be in a set). Deleting a route removes it from every set, and a set left empty is removed

### 📊 Detailed Route Analytics
- **Elevation profile chart** — interactive graph showing elevation vs. distance
- **Waypoints on the elevation profile** — each route waypoint appears as a dot directly on the elevation line, at its true position along the track; hovering near one adds its name to the chart tooltip alongside distance, elevation, and gradient
- **Gradient chart with section inspector** — switch to the Gradient tab to see the route colour-coded by climb/descent/flat sections (consecutive same-direction steps are merged into one averaged section, so a single climb reads as one clean band instead of dozens of noisy micro-gradients); click any section — uphill, downhill, or flat — to see its **Section** range, **Distance**, **Avg Gradient**, and **Elev. Range**
- **Route statistics**: distance, duration, total gain, elevation range, max/min elevation, gradient, speed — duration and average speed are editable; editing one updates the other automatically
- **Difficulty rating** — smart algorithm based on distance, elevation, and gradient
- **7-day weather forecast** — powered by Open-Meteo API (no key required)
  - **Info toggles** — a row of icons in the forecast header shows or hides each kind of route information, so the details panel only holds what you want: 🏔️ mountain conditions (on by default), 🌼 air & pollen, 🛣️ terrain, 🚰 water, huts and summits (as markers on the map), 🏞️ water crossings, 🚧 access & seasonal restrictions, and 🚆 public transport. After a terrain analysis, 🚰 🏞️ 🚧 show how many items they hold. Your choices are remembered
  - **High-point forecast** — on routes that climb well above the valley (300 m+), a second forecast for the route's highest point at its real altitude, shown on each day card (⛰) and hour
  - **Mountain conditions** for today or the selected day: freezing level compared with the route's high point (❄️ badge when it's below it), new snow and snow on the ground, thunderstorm-risk hours from atmospheric instability (CAPE) and rain chance (⚡), wind gusts (🌬️), and sunrise/sunset with the latest start time that finishes the route 30 minutes before dark
  - **UV and visibility warnings** — a 🕶️ warning when UV is high (6+), or moderate with snow on the ground, since snow reflects most UV; a 🌫️ warning for daylight hours with fog or low cloud under 1 km, noting how much of the route is off mapped paths when a terrain analysis exists
  - **Forecast confidence** — from the ICON ensemble (40 versions of the same forecast): each day card shows high / medium / low confidence, the conditions panel shows the chance of rain or snow across runs and the likely range (middle 80%) of max temperature and gusts, and each hour shows its likely temperature and wind range
  - Gusts and storm risk count toward each day's Good / Avoid rating; the best hour is picked among daylight hours only
  - **Avalanche danger** — for routes reaching 1,000 m+, the official danger level (1–5) for each avalanche region the route crosses, today and tomorrow, with the high/low-altitude and morning/afternoon split when the bulletin gives one, from the EAWS shared European feed (⚠️ badge at level 3+). **Catalonia** comes straight from ICGC's own bulletin ([bpa.icgc.cat](https://bpa.icgc.cat/)), which isn't in that feed: the level for the day (read from ICGC's text, which names the day each level applies to), the main avalanche problems, and ICGC's summary quoted. The **Full bulletin** link goes to the service that issued it — e.g. [meteo.ad](https://www.meteo.ad/en/snowstate) for Andorra, Lauegi for Aran, Météo-France, Aragón's avalanche service — so always read it there
  - **Air & pollen** (optional, off by default) — tick **Air & pollen** in the forecast header to add the European Air Quality Index for each day (with the main pollutant when it isn't good, and a 😷 badge when poor) and pollen levels by type (grass, birch, alder, olive, mugwort, ragweed; 🌼 badge when high). Air quality covers about 4 days ahead; pollen is Europe-only and about 3 days ahead. Pollen bands are approximate (grass and birch follow the UK Met Office scale)

### 💾 Persistent Library
- **My Library** — save routes permanently to the browser (IndexedDB)
- **Session uploads** — temporary routes for quick preview
- **Inline metadata editing** — click the pencil icon next to a route name, description, or author to edit in place; changes are saved immediately to the library and synced into the GPX file
- **Export Library/import** — backup your library as JSON, restore with merge or overwrite; import directly from a GitHub repository. The export bundles routes, Places, custom Place categories, and per-route Logbook entries in a single file
- **Bulk export GPX** — select any number of routes from the library and download each as an individual GPX file in one go
- **Auto-backup to GitHub** — optionally back up to a private GitHub repository 30 seconds after any change — one file per route, so only new or changed routes are uploaded and large libraries never hit GitHub's size limit (requires a classic PAT with `repo` + `gist` scopes, or a fine-grained token with **Contents: read and write** on the backup repository and **Gists: read and write**); the backup includes Places and Logbook data alongside routes
- **Backup failure visibility** — if a backup fails, the sidebar status pill shows the error (hover for the full message, e.g. a rejected token or a GitHub API error) and stays visible until the next successful backup, instead of only flashing a toast; click the pill to open Backup Settings and see the full error with its timestamp

### 🔍 Search & Filter
- Full-text search across route names, descriptions, and tags
- **Accent-insensitive** — type `alas` to find "Alàs" or `pedreries` to find "Pedreríess"; case doesn't matter either
- **Location search** — search by city, county, region, or country (e.g. "Alps", "Catalunya", "Norway")
- **Country flag emoji search** — type a flag like 🇫🇷, 🇪🇸, or 🇯🇵 to filter routes by country
- **Difficulty search** — type `easy`, `moderate`, `hard`, or `expert` to filter by difficulty level
- **Range filters** — type `>` / `<` expressions to filter by distance, elevation gain, gradient, duration, or average speed:
  - Distance: `>20km`, `<100km`, `>20km<50km` (also `mi`, e.g. `<10mi`)
  - Elevation gain: `>1200m`, `<100m`, `>100m<500m` (also `ft`, e.g. `>3000ft`)
  - Gradient: `>8%`, `<7%`, `>3%<6%`
  - Duration: `<1h`, `>2h`, `<30min`
  - Average speed: `>10kmh` or `>10km/h` (also `mph`)
  - Combine any number of them, and mix with text search — e.g. `>20km <3% <100m` or `hiking >20km`
  - Active range filters show as removable chips below the search box
- Semantic keyword expansion (e.g. "winter" finds all snow activities)
- **My Sets folder** — saved sets appear as a second folder next to your routes, one collapsible sub-folder per set; typing words from a set's name in the search box (any order, e.g. `andorra trip` finds "Trip to Andorra") lists its routes too
- **Difficulty filter** — sidebar section with 🟢 Easy / 🟡 Moderate / 🔴 Hard / ⚫ Expert pills
- All filters (search, difficulty) stack and work together

### 🔒 Privacy Zones
- Define any number of **safe zones** (home, family's place, etc.) — track points within each zone's radius are hidden when sharing
- Each zone has an independently configurable **radius** (10 m – 5 km) set with a slider; click the value to type a number directly in metres
- Add zones by **address search**, **map picker** (click or drag), or **browser geolocation**
- **Edit any zone** — click the pencil icon in the Privacy Zones list to reopen the map picker with the existing location and radius pre-loaded; drag the marker or search a new address to relocate, adjust the radius with live circle preview
- **Zone circles** are always visible on the main map — amber dashed circles in both library overview and single-track view, layered above route tracks
- Zone data is stored only in the browser (localStorage) and never transmitted anywhere

### 🔗 Route Sharing with privacy trimming
- **Share button** in the route header — track is automatically simplified, saved as a GitHub Gist, and a share link is shown in a popup
- Copy the link with the **Copy** button or select it manually — no clipboard permission required
- Recipients open the link and the route loads automatically — no account or token needed to view
- Shared routes appear in the **Uploaded Routes** section with a banner prompting the recipient to save
- Sharers need a one-time GitHub Personal Access Token (PAT) with the `gist` scope — stored only in their browser
- **Privacy trim picker** — if the route passes through a privacy zone, a full-screen map appears before sharing; the route is shown in blue (kept) and grey (removed), with a green start marker and red end marker pre-positioned at the first/last points outside the zones; drag the markers along the track to fine-tune exactly what gets shared; choose **Share trimmed** or **Share full route** — the original stored route is never modified

### 📥 Download & Send
- **Download button** in the route header — choose between these options:
  - **Full track** — downloads the original GPX file as-is
  - **Simplified track** — de-spiked and RDP-simplified version (same process as sharing); smaller file, cleaner geometry
  - **Route sheet (print / PDF)** — a one-page A4 summary to print or save as PDF: topographic map with start/end, numbered waypoints and huts/water, elevation profile, key stats, steepness table, road surface/type and hiking grade (after a terrain analysis), everything along the route by km (waypoints, water, huts, crossings, restrictions), the conditions for the day selected in the forecast (incl. avalanche danger and the latest start time), start/end/high-point coordinates and the emergency number — a paper backup for places without signal
- **Send to my GPS app** — desktop-to-phone workflow: uploads the full GPX to a GitHub Gist and shows a QR code. Scan it on your phone; a dedicated landing page opens with a single "Open GPX file" button. On **Android**, tapping it triggers the native share sheet so you can open it directly in any GPS app. On **iPhone**, the file downloads to Safari's Downloads folder — tap the file there and choose **Open in…** to send it to Garmin Connect, Coros, GPX Viewer, or any other GPS app. Requires a GitHub PAT with the `gist` scope.

### ✂️ Edit Start/End Points
- **Scissors button** in the route header — opens the same trim picker used during sharing, but in edit mode
- Drag the green (start) and red (end) markers along the track to set the new endpoints
- Confirm with **Apply trim** to permanently shorten the route in your library — stats and map update immediately
- Useful for removing warm-up walks, accidental GPS drift at the start, or the ride home after a trail

### 📱 Mobile-Friendly
- Sidebar slides in as a full-screen drawer via the floating **Routes** button
- Details panel collapses to a bottom sheet; tap the handle to expand
- Tap any route to close the sidebar and fly to the track

### ♿ Accessibility
- Icon-only controls (zoom, layers, share, download, close, etc.) carry descriptive `aria-label` attributes for screen-reader users
- **Dark mode** — toggle button in the sidebar header switches the whole app to a dark theme; preference is remembered across sessions
- **Languages** — English, Español, Català and Français, chosen from the picker in the sidebar header (first visit follows the browser's language); dates and month/weekday names follow the chosen language. Translations live in `tools/i18n/*.tsv` (one row per phrase: English, Spanish, Catalan, French) and are built into `js/i18n/` with `python3 tools/i18n/build.py`, which also checks that placeholders and HTML tags survive translation

### ⚙️ User-Friendly Workflow
1. **Upload** a GPX file (drag & drop or click)
2. **Preview** on the interactive map with full stats
3. **Save** to your library (persists across browser sessions)
4. **Edit metadata** inline — pencil icons next to name, description, and author
5. **Trim** start/end points with the scissors button — permanently crops the stored route
6. **Reverse** the route direction with one click — a "⇄ Reversed" badge shows the flip, and it's saved back to the library
7. **Download** the full or simplified track at any time
8. **Share** a link directly — if the route passes through a privacy zone, choose exactly what to share with the visual trim picker
9. **Send to my GPS app** — scan the QR code with your phone; on Android the GPS app picker opens directly, on iPhone download the file and use **Open in…** to send it to Garmin Connect, Coros, or any other GPS app
10. **Export Library** for backup, **Bulk export GPX** to grab several routes at once, or enable auto-backup to a private GitHub repository

## How to Use

### Online
No installation needed — just open the app in your browser (GitHub Pages link).

### Upload a Route
1. Click **"Upload GPX files"** in the left sidebar (drag & drop or click to browse)
2. Route appears in **Uploaded Routes** section
3. Click to view on the map

### Create a Track
1. Click **"···"** → **Create Track…** in the library header
2. Optionally search for a place on the map first to jump to the right area
3. Click points on the map to build the route — by default each new point snaps to the nearest road/trail via BRouter
4. Switch **Snap to path** / **Draw** in the bottom action bar to mix routed and freehand-drawn stretches, and pick a routing profile (Hiking, Walking, Cycling, Mountain bike) for snapped segments
5. Watch the stats and elevation/gradient chart update live as you add points; use **Undo** / **Redo** to adjust, or click the pencil next to the title to name it
6. Click **Save track** when you're happy with it — the new route opens immediately, fully editable like any other saved route — or **Dismiss** to discard everything

### Save to Library
- Click the **yellow save button** on any uploaded route
- Routes persist across browser sessions in IndexedDB

### Export Your Library
- Click **"···"** → **Export Library** in the library header
- Downloads `gpx-library-YYYY-MM-DD.json`
- Keep as backup on your computer

### Bulk Export GPX
- Click **"···"** → **Bulk export GPX** in the library header
- Checkboxes appear next to every route — tick the ones you want, or use the header checkbox to select/deselect all
- Click **⬇ Download GPX** to save each selected route as its own `.gpx` file, or **Cancel** to exit without exporting

### Import Previously Exported Library
Two options are available under **"···"** → **Import** in the library header:

**From a local file:**
- Click **"···"** → **Import from file…**
- Select a `.json` file exported from this app
- Choose **Merge** (add to existing) or **Overwrite** (replace all)

**From a GitHub repository:**
- Click **"···"** → **Import from GitHub…**
- Enter the repository name in `username/repo-name` format — if you have a backup repo configured it will be pre-filled
- A GitHub Personal Access Token with the `repo` scope is required; if you already have one saved it is used automatically
- The app fetches `gpx-library.json` from that repository and prompts to Merge or Overwrite

### Set Up Privacy Zones
1. Click the **shield icon** (🔒) in the sidebar header to open Privacy Zones
2. Add a zone by typing an address and clicking **Search**, clicking **Pick on map**, or using **Use my location**
3. Adjust the **radius** with the slider (10 m – 5 km) — click the displayed value to type in metres directly
4. Click **Add zone** — the zone appears in the list and as an amber circle on the map
5. To **edit** a zone, click the pencil (✎) icon next to it — the map picker opens with the existing location and radius; drag the marker, search a new address, or adjust the radius; click **Save changes**
6. To **remove** a zone, click the ✕ button next to it

### Use Places
1. Click the **menu icon** (☰) next to the map search box, then click the **📍 Places** button to open the Places panel
2. Click **＋ Add place**, then either click a spot on the map, search an address, or use your current location
3. Pick a **category** (built-in or custom), give it a **name**, and optionally add **notes**, then click **Save place**
4. Use the **category filter** in the Places panel to show only one category at a time — click it again to show all
5. Click **Manage places…** to see every saved place in one list, edit any of them (✎), or remove them (✕)
6. To add your own category, open **Manage places…**, type an emoji and a name under **Custom categories**, then click **Add category**

### Manage Waypoints
1. Load any route, then click the **pin icon** in the route header to open the Waypoints modal
2. Click **📍 Click on map**, then click a spot on the map — the modal reopens with the new waypoint pre-filled at that location
3. Give it a **name** and optionally **notes**, then click **Save waypoint**
4. Click the pencil (✎) next to any waypoint to edit its name/notes, or the ✕ to remove it (click again to confirm)
5. A badge on the pin icon shows how many waypoints the route has at a glance

### Keep a Logbook
1. Load a route that's already in **My Library** (session uploads must be saved first — see [Save to Library](#save-to-library))
2. Click the **notebook icon** in the route header to open the Logbook
3. Pick a **date**, write your **notes** (e.g. "Better for summer, start 10AM–12PM to avoid the heat"), choose a **label** — Done, Planned, or Want to do — then click **Add entry**
4. Entries are listed newest first; click the pencil (✎) to edit one, or the trash icon to delete it; use the filter pills above the list to show only one label
5. A small badge on the notebook icon shows how many entries a route has at a glance

### Browse the Calendar
1. Click the **calendar icon** in the sidebar header
2. Days with logbook entries show a colour-coded dot — 🟢 Done, 🔵 Planned, 🟡 Want to do
3. Click a day to see that day's entries in a popover; click an entry to close the calendar and jump straight to that route
4. Use the **‹ ›** arrows to navigate months, or **Today** to jump back to the current month

### View the Stats Dashboard
1. Click the **bar-chart icon** in the sidebar header
2. Pick **Month**, **Year**, or **All**, then use the **‹ ›** arrows to navigate (Month/Year only — All has nothing to page through)
3. See your **totals** — distance, elevation gained, routes completed, and time spent — for the selected period
4. See a **breakdown by activity** and a **stacked activity-over-time** chart coloured by activity
5. See your **most repeated routes**; click one to jump to it
6. Only logbook entries labeled **Done** count toward these stats — Planned and Want-to-do entries don't
7. Click **Track other activities** to log a sport, date, distance, elevation gain, and duration for something with no saved route (a ski day, a smartwatch-tracked ride) — it's counted in every stat above but never appears as a route in your library
8. Selecting a route from the sidebar scopes the whole dashboard to just that route, with a progress-over-time chart (Duration / Avg speed) instead of the global sections — click **Show all** to go back

### Share a Route
- Load any route from the sidebar
- Click the **Share** button (↗ icon) in the route header
- On first use, a prompt asks for a GitHub Personal Access Token (PAT) with the `gist` scope — [create one here](https://github.com/settings/tokens/new?scopes=gist&description=GPX+Library+Share). The token is saved in your browser's localStorage and never sent anywhere except GitHub
- **If the route passes through a privacy zone**, a full-screen trim picker appears:
  - The route is shown in blue (shared) and grey (hidden)
  - Drag the green marker to set the new start point, drag the red marker to set the new end point — both snap to the nearest track point on release
  - Click **Share trimmed** to share only the visible section, or **Share full route** to share without trimming
- The track is simplified and saved as a public GitHub Gist; a popup appears with the share link
- Click **Copy** or select the link manually, then send it to anyone
- The recipient opens the link and the route loads automatically — no token required to view
- A banner prompts recipients to save the route to their local library

> **Note:** Shared links are backed by [GitHub Gist](https://gist.github.com/), which stores them permanently (until the Gist owner deletes them). Recipients should still save shared routes to their local library to ensure long-term access.

> **Track simplification:** Before sharing, the track is automatically de-spiked (GPS outliers removed) and simplified using the Ramer-Douglas-Peucker algorithm. Short routes (<10 km) are capped at 1,500 points; long routes (>20 km) at 4,000 points. The original route in your library is never modified.

### Edit Start/End Points
- Load any route from the sidebar
- Click the **scissors** (✂) icon in the route header
- The trim picker opens with markers at the current start and end of the track
- Drag the **green marker** to set a new start, drag the **red marker** to set a new end — markers snap to the nearest track point on release
- Click **Apply trim** — the route is permanently shortened in your library and stats update immediately
- This action modifies the stored route; export your library first if you want to keep a backup

### Send to my GPS app
1. Load any route from the sidebar
2. Click **"Send to my GPS app"** in the route header
3. On first use, a prompt asks for a GitHub Personal Access Token (PAT) with the `gist` scope — the same token used for sharing
4. The full GPX is uploaded to a GitHub Gist and a QR code appears in a popup
5. Scan the QR code with your phone — a lightweight landing page opens
6. Tap **"Open GPX file"** to download the GPX file
7. **Android**: the system share sheet opens immediately — select your GPS app (Garmin Connect, Coros, GPX Viewer, etc.)
8. **iPhone / iPad**: the file downloads to the Safari Downloads folder. Tap the download indicator (⬇) in the Safari toolbar, tap the file, then tap **Open in…** and choose your GPS app

> **Why the extra step on iPhone?** iOS Safari does not support the Web Share API for GPX files (`application/gpx+xml` is not in its file type allowlist), so the file must be downloaded first. The Downloads → Open In flow is the standard iOS way to hand a file off to a third-party app. On Android, the share sheet handles this in one tap.

### Edit Route Metadata
- With any route loaded, hover over the **route name** or **description** in the details panel to reveal a pencil icon — click to edit in place
- Click the **Author** stat card to edit the author name
- Changes are saved immediately to the library and written back into the GPX file

### Custom Pace (Duration & Speed)
- Click the **Duration** or **Avg speed** stat card to enter a custom value — editing one recalculates the other automatically
- The override is saved to the library and restored the next time the route is opened (shown with a ⚡ banner)
- **Override values** — bakes the custom pace permanently into the GPX file by rescaling the trackpoint timestamps; the override banner disappears and the new duration becomes the canonical GPX value
- **Reset to GPX values** — discards the override and restores the original GPX timestamps
- To edit track points, use a dedicated GPX editing app (e.g. [GPX Studio](https://gpx.studio/), [Garmin Connect](https://connect.garmin.com/))

### Auto-Backup to GitHub
- Click **"···"** → **Backup settings** in the library header
- Enter a **repository name** (`username/repo-name`) and a **GitHub Personal Access Token** — both fields are validated inline before saving
- Your token needs both `repo` and `gist` scopes — a link in the dialog opens GitHub's token creation page with the right scopes pre-filled. Accepted token formats: `ghp_…`, `github_pat_…`, `ghs_…`, `ghu_…`, `ghr_…`
- Once saved, the library is automatically backed up to that repository 30 seconds after any change, as `gpx-library/manifest.json` (index, Places, categories) plus one `gpx-library/routes/<id>.json` per route
- Only routes that were added or changed since the last backup are uploaded, and routes you delete are removed from the repository. The first backup of a large library uploads every route (one commit each) and may take a while; if it is interrupted it resumes where it stopped
- Backups made with older versions (a single `gpx-library.json`) can still be imported; the first new backup writes the per-route layout and leaves the old file untouched
- The sidebar shows a live status: **Backup in 30s…** → **Backing up…** → **✓ Backed up just now**
- Use **"···"** → **Back up now** to trigger an immediate backup at any time
- Leave the repository field empty and click Save to disable backup
- If a backup fails, the status pill switches to **⚠ Backup failed** (or **⚠ Last backup failed** after it's no longer the newest attempt) and stays that way until the next success — hover it for the error, or click it to open Backup Settings and see the full message with its timestamp

### Search & Filter
- Type in the search bar to filter by name, description, activity, location, or difficulty
- Use a country flag emoji (🇫🇷, 🇪🇸…) to filter all routes in that country
- Type `easy`, `moderate`, `hard`, or `expert` to filter by difficulty
- Click activity pills under **Activity** to filter by sport category
- Click difficulty pills under **Difficulty** to filter by difficulty level
- All filters combine — e.g. "hard" + Cycling shows only hard cycling routes

## Tech Stack

- **Frontend**: Vanilla JavaScript (no frameworks)
- **Maps**: [Leaflet.js](https://leafletjs.com/) with free tile providers — OpenStreetMap, OpenTopoMap, [Esri](https://www.arcgis.com/) (Satellite, Topo, Light/Dark Gray Canvas), CyclOSM, [OpenSlopeMap](https://openslopemap.org/) and [ATES Maps](https://atesmaps.org/) for slope-angle overlays
- **Heatmap**: [Leaflet.heat](https://github.com/Leaflet/Leaflet.heat) for overview density view
- **3D terrain**: [MapLibre GL JS](https://maplibre.org/) with AWS Terrarium DEM tiles (free, no key)
- **Charts**: [Chart.js](https://www.chartjs.org/)
- **QR codes**: [QRCode.js](https://github.com/davidshimjs/qrcodejs) — client-side QR generation for the "Send to my GPS app" flow
- **Storage**: Browser IndexedDB (client-side, no server)
- **APIs**:
  - [GitHub Gist API](https://docs.github.com/en/rest/gists) — route sharing (free; sharer needs a PAT with `gist` scope)
  - [GitHub Contents API](https://docs.github.com/en/rest/repos/contents) — optional library backup to a private repo (needs `repo` scope)
  - [Open-Meteo](https://open-meteo.com/) — weather (free, no key)
  - [Nominatim](https://nominatim.org/) — forward and reverse geocoding for location search, the map search box, and privacy zone address lookup (free)
  - [Overpass API](https://overpass-api.de/) — ski resort piste & lift data from OpenStreetMap (free; results cached 24 h in localStorage)
  - [BRouter](https://brouter.de/) — snap-to-path routing for the Track Creator (free, no key)

## File Structure

```
web-gpx-library/
├── index.html              # Main HTML shell
├── style.css               # All styles
├── js/
│   ├── app.js              # Core app logic
│   ├── storage.js          # IndexedDB wrapper
│   ├── gpxParser.js        # GPX parsing & stats
│   ├── mapManager.js       # Leaflet integration
│   ├── trackCreator.js     # Track Creator: BRouter snap-to-path + draw mode
│   ├── view3d.js           # MapLibre GL 3D terrain view
│   ├── activities.js       # Activity catalogue
│   └── places.js           # Places category catalogue (built-in + custom)
└── README.md               # This file
```

## Installation & Development

### Local Setup
```bash
# Clone the repo
git clone https://github.com/yourusername/web-gpx-library.git
cd web-gpx-library

# Serve locally (any HTTP server works)
python3 -m http.server 8000
# or
npx http-server
```

Then open `http://localhost:8000` in your browser.

### Deploy to GitHub Pages
1. Push to your GitHub repo
2. Go to **Settings** → **Pages**
3. Select **Deploy from a branch** → `main` branch
4. Save — your site is live at `https://yourusername.github.io/web-gpx-library`

## Data & Privacy

- **All data stays in your browser.** No server, no tracking.
- IndexedDB is local to your device and browser.
- Route difficulty and geocoded locations are cached in localStorage for fast filtering.
- Ski resort piste data is cached in localStorage (24-hour TTL) and never leaves your browser.
- Places and custom Place categories are stored in localStorage and never leave your browser except when you explicitly Export Library or push a GitHub auto-backup.
- Logbook entries live inside their route's record in IndexedDB — same storage and same privacy guarantees as the rest of the route.
- Your GitHub PAT is stored only in your browser's localStorage and is sent exclusively to `api.github.com`.
- The Track Creator sends the points you click to the public `brouter.de` routing server to compute snap-to-path routes; points placed in Draw mode never leave your browser since no routing call is made for them.
- Export your library regularly for backup, or enable the GitHub auto-backup feature.
- Clearing browser site data will delete your library (export first!).

## Browser Support

- Chrome 24+
- Firefox 16+
- Safari 10+
- Edge 15+

(Requires IndexedDB and WebGL support — all modern browsers)

## Features Breakdown

### Difficulty Rating Algorithm
Routes are scored based on:
- **Distance** (base points per km)
- **Total gain** (accumulated uphill elevation, adjusted by gradient)
- **Gradient** (steeper = harder; computed as elevation range ÷ total distance)
- Category-specific thresholds (cycling is "easier" than mountaineering at equal distance)

Levels: 🟢 Easy, 🟡 Moderate, 🔴 Hard, ⚫ Expert

### Ski Resort Piste Overlay
When the app loads, it fetches piste and lift data from OpenStreetMap (via Overpass API) for 35 ski resorts and draws them as colour-coded polylines directly on the map:

| Colour | Difficulty |
|--------|-----------|
| 🟢 Green | Beginner (novice) |
| 🔵 Blue | Easy |
| 🔴 Red | Intermediate |
| ⚫ Black | Advanced |
| 🟠 Orange | Expert / double-black |
| 🟣 Purple | Freeride |
| — Dashed grey | Lifts & aerial ways |

Resort data is cached in localStorage for 24 hours so subsequent page loads are instant. The first ever load fetches resorts sequentially with a short gap to respect Overpass rate limits — all data appears progressively on the map.

**Covered regions:** Andorra (Grandvalira, Ordino Arcalís, Pal-Arinsal), Spain (Baqueira Beret, Formigal, Cerler, La Molina, Sierra Nevada), France (Chamonix, Les 3 Vallées, Tignes/Val d'Isère, Paradiski, Alpe d'Huez, Portes du Soleil, Serre Chevalier), Switzerland (Verbier, Zermatt, Jungfrau, Davos Klosters, St. Moritz, Saas-Fee, Laax-Flims), Italy (Cervinia, Courmayeur, Livigno, Alta Badia, Cortina, Sestriere), Austria (Arlberg, Ischgl, Sölden, Kitzbühel, Saalbach, Schladming), Germany (Garmisch-Partenkirchen).

### Sorting Options
- **A → Z / Z → A** — alphabetical by name
- **Newest / Oldest** — by upload date
- **By activity** — grouped by sport category
- **🟢 Easy first / ⚫ Hard first** — by difficulty rating
- **Distance, Elevation gain, Gradient, Duration, Speed** — shortest/longest, lowest/highest, flattest/steepest, quickest/slowest, slowest/fastest; routes without the relevant data sink to the bottom

### Activity Types (25+)
**Hiking & Walking**: Hike, Trail Walking, Ultralight Hiking, Fell Running  
**Mountain Sports**: Mountaineering, Rock Climbing, Via Ferrata, Alpine Skiing, Ski Mountaineering  
**Cycling**: Road Bike, Gravel Bike, Cycling, Trail Cycling, MTB, E-MTB, Enduro, Downhill, Bikepacking  
**Snow**: Touring Ski, Backcountry Skiing, Snowshoeing  
**Running**: Running, Trail Running  
**Water Sports**: Kayaking, Packrafting  

### Elevation Profile
- Visual representation of elevation vs. distance
- Hover to see exact elevation and gradient at any point
- Gradient per segment shown as an arrow: ↑ uphill, → flat, ↓ downhill
- In Gradient mode, consecutive same-direction steps merge into a single section coloured by its average gradient — click any section (uphill, downhill, or flat) for its Section range, Distance, Avg Gradient, and Elev. Range

### Unit Toggle
Switch between **metric** (km, m, km/h) and **imperial** (mi, ft, mph) on the fly.

### Location Search & Geocoding
When a route is first opened (or when overview mode loads all routes), its centre point is reverse-geocoded via Nominatim. The result — city, county, region, country — is cached in localStorage so future searches are instant. Searching by location, country name, or flag emoji all use this cached data.

### Track Creator: Snap-to-Path & Draw Mode
Each point you click is tagged with whichever mode was active when you placed it, so a single track can freely mix routed and freehand stretches:
- **Snap to path** points are grouped into runs and sent to BRouter (`lonlats=...&profile=...&format=gpx`), which returns a real routed path with elevation for that stretch — useful when the road/trail exists in OpenStreetMap's routing graph.
- **Draw** points are connected with plain straight lines and never leave the browser — useful for tracing a visible but unmapped trail, or any stretch BRouter can't route.
- Switching modes mid-track just changes how *new* points are connected going forward; previously placed segments keep whatever mode they were drawn in.
- All the resulting segments are merged into one continuous track and re-parsed once, so distance/elevation/gradient stats are computed consistently across the whole route regardless of how many snap/draw stretches it contains. Draw-mode stretches simply have no elevation data, so gain/loss calculations skip over them rather than showing fabricated numbers.
- Requests are debounced (~400ms after your last click) so rapid point placement doesn't hammer the free public BRouter server, and a stale-response guard discards any routing result that's no longer relevant if you've since added or undone points.

## Keyboard Shortcuts

- **Escape** — cancel inline editing or exit 3D terrain view
- **Enter** — confirm inline name edit
- **Cmd/Ctrl + Enter** — confirm inline description edit
- **Double-click split handle** — auto-fit map and details panel
- **Drag split handle** — manually resize map vs. details

## Contributing

Found a bug or have a feature request? Open an issue on GitHub!

---

**Built with ❤️ for outdoor enthusiasts** — enjoy mapping your adventures! 🏔️🚴🏃

## Offline use
A service worker caches the app and the map tiles you have viewed, so the library opens without a connection (map tiles only for areas seen before; search, weather and GitHub features need a network). On `localhost` it is off unless you open the page with `?sw=1`, so local edits aren't masked by cached files.

## Development
No build step — serve the folder with any static server (e.g. `python3 -m http.server`). Tests have no dependencies in the browser: open `tests/index.html`. To run them from the terminal, install `jsdom` somewhere outside the repo and run `NODE_PATH=/path/to/node_modules node tests/run-node.js`.

## Security notes
- The page ships a Content-Security-Policy (no inline scripts); all imported text (route names, tags, folders…) is HTML-escaped before display.
- Your GitHub token is kept for the current tab only unless you tick **Remember on this device** — and automatic backups need that option to keep running after you close the tab.
