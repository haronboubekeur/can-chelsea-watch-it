(function () {
  const $ = (id) => document.getElementById(id);
  const IMG_BASE = "https://image.tmdb.org/t/p/w342";
  const TAGS = ["Watch Together", "Comfort Pick", "Weekend"];

  const state = {
    view: "home",
    genres: [],
    genreMap: {},
    selectedGenres: new Set(),
    genreType: "all",
    genreLogic: "or",
    genreSort: "popularity.desc",
    discoverPage: 1,
    discoverTotalPages: 1,
    discoverItems: [],
    todayItems: [],
    todayFilter: "all",
    recentItems: [],
    recentBadge: "all",
    upcomingItems: [],
    wlFilter: "all",
    hydratedKeys: new Set()
  };

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function workerBase() {
    return (window.CCWIStorage.getPrefs().workerUrl || "").replace(/\/+$/, "");
  }

  async function apiGet(path, params = {}) {
    const base = workerBase();
    const url = new URL(`${base}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    const res = await fetch(url.toString());
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function toast(msg, undoFn) {
    const wrap = $("toasts");
    const el = document.createElement("div");
    el.className = "toast";
    const span = document.createElement("span");
    span.textContent = msg;
    el.appendChild(span);
    if (undoFn) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Undo";
      btn.onclick = () => { undoFn(); el.remove(); };
      el.appendChild(btn);
    }
    wrap.appendChild(el);
    setTimeout(() => el.remove(), undoFn ? 5000 : 2400);
  }

  function countdownBadge(dateStr) {
    if (!dateStr) return "";
    const target = new Date(`${dateStr}T00:00:00Z`).getTime();
    if (Number.isNaN(target)) return dateStr;
    const days = Math.ceil((target - Date.now()) / 86400000);
    if (days > 0) return `Drops in ${days}d`;
    if (days === 0) return "Drops today";
    return dateStr;
  }

  function isUpcomingDate(dateStr) {
    if (!dateStr) return false;
    return dateStr > new Date().toISOString().slice(0, 10);
  }

  function getRecord(item) {
    const key = window.CCWIStorage.namespacedKey(item);
    return window.CCWIStorage.getProfileMap("shared")[key]
      || window.CCWIStorage.getProfileMap("chelsea")[key]
      || null;
  }

  function updateWatchlistCount() {
    const all = window.CCWIStorage.getMergedHistory();
    const count = all.filter(r => r.state !== "dropped").length;
    $("wlCount").textContent = String(count);
  }

  function applyFeedback(item, nextState) {
    const { prev } = window.CCWIStorage.setSignal(item, nextState, { profile: "shared" });
    updateWatchlistCount();
    renderAll();
    const label = nextState === null ? "Removed" : `Marked ${nextState}`;
    toast(`${label}: ${item.title}`, () => {
      window.CCWIStorage.setSignal(item, prev ? prev.state : null, {
        profile: "shared",
        tags: prev?.tags,
        note: prev?.note
      });
      updateWatchlistCount();
      renderAll();
    });
  }

  function renderCard(item, opts = {}) {
    const rec = getRecord(item);
    const card = document.createElement("article");
    card.className = "card";

    const posterBox = document.createElement("div");
    posterBox.className = "poster-box";
    if (item.poster_path) {
      const img = document.createElement("img");
      img.src = `${IMG_BASE}${item.poster_path}`;
      img.alt = item.title;
      img.loading = "lazy";
      posterBox.appendChild(img);
    } else {
      const fb = document.createElement("div");
      fb.className = "poster-fb";
      fb.textContent = item.title;
      posterBox.appendChild(fb);
    }

    const tl = document.createElement("div");
    tl.className = "badge-tl";
    tl.innerHTML = `<span class="badge">${esc(item.media_type === "tv" ? "TV" : "Movie")}</span>`;
    if (opts.showCountdown && item.release_date) {
      tl.innerHTML += `<span class="badge soon">${esc(countdownBadge(item.release_date))}</span>`;
    } else if (item.badges && item.badges[0]) {
      tl.innerHTML += `<span class="badge">${esc(item.badges[0])}</span>`;
    }
    posterBox.appendChild(tl);

    if (item.matchPct) {
      const tr = document.createElement("div");
      tr.className = "badge-tr";
      tr.innerHTML = `<span class="badge match">${Number(item.matchPct)}% match</span>`;
      posterBox.appendChild(tr);
    }

    const body = document.createElement("div");
    body.className = "card-body";
    const metaParts = [item.release_date || "TBA"];
    if (item.vote_average) metaParts.push(`★ ${Number(item.vote_average).toFixed(1)}`);
    if (rec?.state) metaParts.push(rec.state.toUpperCase());
    if (isUpcomingDate(item.release_date)) metaParts.push("Coming Soon");

    const gPills = (item.genre_ids || [])
      .map(id => state.genreMap[id])
      .filter(Boolean)
      .slice(0, 2)
      .map(name => `<span class="gpill">${esc(name)}</span>`)
      .join("");

    body.innerHTML = `
      <div class="card-title">${esc(item.title)}</div>
      <div class="card-meta">${esc(metaParts.join(" • "))}</div>
      ${opts.showReason && item.reason ? `<div class="card-why">${esc(item.reason)}</div>` : ""}
      <div class="genre-pills">${gPills}</div>
    `;

    const actions = document.createElement("div");
    actions.className = "card-actions";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    const inList = rec && rec.state === "watchlist";
    addBtn.className = `act-btn primary ${inList ? "active" : ""}`;
    addBtn.textContent = inList ? "In Watchlist" : "+ Watchlist";
    addBtn.onclick = () => applyFeedback(item, inList ? null : "watchlist");

    const watchedBtn = document.createElement("button");
    watchedBtn.type = "button";
    watchedBtn.className = `act-btn ${rec?.state === "watched" ? "active" : ""}`;
    watchedBtn.textContent = "Watched";
    watchedBtn.onclick = () => applyFeedback(item, "watched");

    const lovedBtn = document.createElement("button");
    lovedBtn.type = "button";
    lovedBtn.className = `act-btn ${rec?.state === "loved" ? "active" : ""}`;
    lovedBtn.textContent = "Loved";
    lovedBtn.onclick = () => applyFeedback(item, "loved");

    const dropBtn = document.createElement("button");
    dropBtn.type = "button";
    dropBtn.className = "act-btn";
    dropBtn.textContent = rec ? "Remove" : "Drop";
    dropBtn.onclick = () => applyFeedback(item, rec ? null : "dropped");

    actions.append(addBtn, watchedBtn, lovedBtn, dropBtn);
    body.appendChild(actions);

    if (rec && rec.state !== "dropped") {
      const tagRow = document.createElement("div");
      tagRow.className = "tag-row";
      for (const t of TAGS) {
        const tb = document.createElement("button");
        tb.type = "button";
        tb.className = `tag-btn ${(rec.tags || []).includes(t) ? "on" : ""}`;
        tb.textContent = t;
        tb.onclick = () => {
          window.CCWIStorage.toggleTag(item, t, "shared");
          renderWatchlist();
        };
        tagRow.appendChild(tb);
      }
      body.appendChild(tagRow);
    }

    card.append(posterBox, body);
    return card;
  }

  function renderGrid(containerId, list, opts = {}) {
    const el = $(containerId);
    el.innerHTML = "";
    if (!list.length) {
      el.innerHTML = `<div class="empty">${esc(opts.emptyText || "Nothing here yet.")}</div>`;
      return;
    }
    for (const item of list) el.appendChild(renderCard(item, opts));
  }

  async function hydrateTopDetails(candidates) {
    const cache = window.CCWIStorage.getDetailsCache();
    const targets = candidates
      .filter(c => !cache[c.key] && !state.hydratedKeys.has(c.key))
      .slice(0, 8);
    if (!targets.length) return;
    targets.forEach(t => state.hydratedKeys.add(t.key));

    await Promise.allSettled(targets.map(async (t) => {
      try {
        const detail = await apiGet("/details", { type: t.media_type, id: t.id });
        window.CCWIStorage.setDetailsCache(t.key, detail);
      } catch (_) {}
    }));
  }

  function renderHome() {
    const combined = [...state.todayItems, ...state.recentItems, ...state.upcomingItems, ...state.discoverItems];
    const ranked = window.CCWIRecommender.rankCandidates(combined, { genreNames: state.genreMap });
    $("recSummary").textContent = ranked.hasHistory
      ? "Blended from watch history, recency, and diversity"
      : "Starter picks (add or love titles to personalize)";

    renderGrid("recGrid", ranked.items.slice(0, 10), { showReason: true });
    renderGrid("homeTodayGrid", state.todayItems.slice(0, 6));
    renderGrid("homeRecentGrid", state.recentItems.slice(0, 6));
    renderGrid("homeUpcomingGrid", state.upcomingItems.slice(0, 6), { showCountdown: true });
  }

  function renderToday() {
    let list = state.todayItems.slice();
    if (state.todayFilter === "movie" || state.todayFilter === "tv") {
      list = list.filter(i => i.media_type === state.todayFilter);
    } else if (state.todayFilter === "match") {
      list = window.CCWIRecommender.rankCandidates(list, { genreNames: state.genreMap }).items;
    }
    renderGrid("todayGrid", list, { showReason: state.todayFilter === "match" });
  }

  function renderRecent() {
    const list = state.recentBadge === "all"
      ? state.recentItems
      : state.recentItems.filter(i => (i.badges || []).includes(state.recentBadge));
    renderGrid("recentGrid", list);
  }

  function renderUpcoming() {
    renderGrid("upcomingGrid", state.upcomingItems, { showCountdown: true });
  }

  function renderGenres() {
    const allCandidates = [...state.todayItems, ...state.recentItems, ...state.upcomingItems, ...state.discoverItems];
    const records = [
      ...Object.values(window.CCWIStorage.getProfileMap("chelsea")).map(r => ({ ...r, profile: "chelsea" })),
      ...Object.values(window.CCWIStorage.getProfileMap("shared")).map(r => ({ ...r, profile: "shared" }))
    ];
    const affinities = window.CCWIRecommender.computeGenreAffinities(records, window.CCWIStorage.getDetailsCache(), allCandidates);

    const chips = $("genreChips");
    const matrix = $("genreGridPanel");
    chips.innerHTML = "";
    matrix.innerHTML = "";

    for (const g of state.genres) {
      const active = state.selectedGenres.has(g.id);
      const aff = affinities[g.id] ?? 50;

      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `pill ${active ? "on" : ""}`;
      chip.textContent = `${g.name} (${aff}%)`;
      chip.onclick = () => toggleGenre(g.id);
      chips.appendChild(chip);

      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = `genre-tile ${active ? "on" : ""}`;
      tile.innerHTML = `<span>${esc(g.name)}</span><span>${aff}%</span>`;
      tile.onclick = () => toggleGenre(g.id);
      matrix.appendChild(tile);
    }

    renderGrid("discoverGrid", state.discoverItems, { emptyText: "Select one or more genres to discover titles." });
    $("loadMoreBtn").hidden = state.discoverPage >= state.discoverTotalPages || !state.discoverItems.length;
  }

  function renderWatchlist() {
    const all = window.CCWIStorage.getMergedHistory();
    const list = state.wlFilter === "all" ? all : all.filter(r => r.state === state.wlFilter);
    renderGrid("watchlistGrid", list, { emptyText: "No titles in this watchlist filter." });
  }

  function renderAll() {
    renderHome();
    renderToday();
    renderRecent();
    renderUpcoming();
    renderGenres();
    renderWatchlist();
  }

  async function toggleGenre(id) {
    if (state.selectedGenres.has(id)) state.selectedGenres.delete(id);
    else state.selectedGenres.add(id);
    state.discoverPage = 1;
    await loadDiscover(false);
    renderGenres();
  }

  async function loadDiscover(append) {
    const genresParam = Array.from(state.selectedGenres).join(",");
    const data = await apiGet("/discover", {
      type: state.genreType,
      genres: genresParam,
      logic: state.genreLogic,
      sort: state.genreSort,
      page: state.discoverPage
    });
    state.discoverTotalPages = data.total_pages || 1;
    state.discoverItems = append
      ? [...state.discoverItems, ...(data.results || [])]
      : (data.results || []);
  }

  function switchView(v) {
    state.view = v;
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("on", b.dataset.view === v));
    document.querySelectorAll(".view").forEach(s => { s.hidden = s.id !== `view-${v}`; });
  }

  function bindControls() {
    document.querySelectorAll(".tab").forEach(b => { b.onclick = () => switchView(b.dataset.view); });
    document.querySelectorAll("[data-jump]").forEach(b => { b.onclick = () => switchView(b.dataset.jump); });
    $("brandBtn").onclick = () => switchView("home");

    const prefs = window.CCWIStorage.getPrefs();
    $("blendSlider").value = prefs.blend;
    $("blendLabel").textContent = `${Math.round((1 - prefs.blend) * 100)}/${Math.round(prefs.blend * 100)}`;
    $("moodSelect").value = prefs.mood;
    $("rewatchToggle").checked = Boolean(prefs.rewatchMode);
    $("workerInput").value = prefs.workerUrl;

    $("blendSlider").oninput = (e) => {
      const val = Number(e.target.value);
      $("blendLabel").textContent = `${Math.round((1 - val) * 100)}/${Math.round(val * 100)}`;
      window.CCWIStorage.setPrefs({ blend: val });
      renderHome();
      renderGenres();
    };
    $("moodSelect").onchange = (e) => {
      window.CCWIStorage.setPrefs({ mood: e.target.value });
      renderHome();
    };
    $("rewatchToggle").onchange = (e) => {
      window.CCWIStorage.setPrefs({ rewatchMode: e.target.checked });
      renderHome();
    };
    $("saveWorkerBtn").onclick = () => {
      window.CCWIStorage.setPrefs({ workerUrl: $("workerInput").value.trim() });
      toast("Worker URL updated");
      bootstrap();
    };

    $("todaySubTabs").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => {
        $("todaySubTabs").querySelectorAll(".pill").forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        state.todayFilter = b.dataset.filter;
        renderToday();
      };
    });

    $("recentSubTabs").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => {
        $("recentSubTabs").querySelectorAll(".pill").forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        state.recentBadge = b.dataset.badge;
        renderRecent();
      };
    });

    $("wlFilterPills").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => {
        $("wlFilterPills").querySelectorAll(".pill").forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        state.wlFilter = b.dataset.state;
        renderWatchlist();
      };
    });

    $("genreTypeSel").onchange = async (e) => { state.genreType = e.target.value; state.discoverPage = 1; await loadDiscover(false); renderGenres(); };
    $("genreLogicSel").onchange = async (e) => { state.genreLogic = e.target.value; state.discoverPage = 1; await loadDiscover(false); renderGenres(); };
    $("genreSortSel").onchange = async (e) => { state.genreSort = e.target.value; state.discoverPage = 1; await loadDiscover(false); renderGenres(); };
    $("toggleAllGenresBtn").onclick = () => { $("genreGridPanel").hidden = !$("genreGridPanel").hidden; };
    $("loadMoreBtn").onclick = async () => { state.discoverPage += 1; await loadDiscover(true); renderGenres(); };
  }

  async function bootstrap() {
    updateWatchlistCount();
    try {
      const [gData, tData, rData, uData] = await Promise.all([
        apiGet("/genres"),
        apiGet("/trending", { window: "day" }),
        apiGet("/recent"),
        apiGet("/upcoming")
      ]);
      state.genres = gData.merged || [];
      state.genreMap = Object.fromEntries(state.genres.map(g => [g.id, g.name]));
      state.todayItems = tData.results || [];
      state.recentItems = rData.results || [];
      state.upcomingItems = uData.results || [];
      await loadDiscover(false);
      renderAll();
      await hydrateTopDetails([...state.todayItems, ...state.recentItems]);
      renderHome();
    } catch (_) {
      renderAll();
      toast("Offline or Worker unreachable — showing cached watchlist");
    }
  }

  bindControls();
  bootstrap();
})();