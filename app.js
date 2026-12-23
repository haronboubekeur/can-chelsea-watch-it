(function () {
  const WORKER_URL = "https://ccwi-tmdb-proxy.haronboubekeur3.workers.dev";
  const DTDD_URL = "https://dtdd-proxy.haronboubekeur3.workers.dev";
  const IMG = "https://image.tmdb.org/t/p/w342";
  const BACKDROP = "https://image.tmdb.org/t/p/w1280";
  const PROFILE_IMG = "https://image.tmdb.org/t/p/w185";
  const TAGS = ["Watch Together", "Comfort Pick", "Weekend"];

  // Configurable multi-source templates (kept separate from Nightreel)
  const PLAYER_SOURCES = [
    { id: "src_a", label: "Source A", movie: (id) => `https://example-player-a.invalid/movie/${id}`, tv: (id, s, e) => `https://example-player-a.invalid/tv/${id}/${s}/${e}` },
    { id: "src_b", label: "Source B", movie: (id) => `https://example-player-b.invalid/embed/movie/${id}`, tv: (id, s, e) => `https://example-player-b.invalid/embed/tv/${id}/${s}/${e}` }
  ];

  const state = {
    genres: [],
    genreMap: {},
    today: [],
    recent: [],
    upcoming: [],
    discover: [],
    discoverPage: 1,
    discoverTotal: 1,
    selectedGenres: new Set(),
    genreType: "all",
    genreLogic: "or",
    genreSort: "popularity.desc",
    todayFilter: "all",
    recentBadge: "all",
    lastListRoute: "#home",
    activeSourceId: PLAYER_SOURCES[0].id
  };

  const $ = (id) => document.getElementById(id);

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function toast(msg, onUndo) {
    const el = document.createElement("div");
    el.className = "toast";
    el.innerHTML = `<span>${esc(msg)}</span>`;
    if (onUndo) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Undo";
      b.onclick = () => { onUndo(); el.remove(); };
      el.appendChild(b);
    }
    $("toasts").appendChild(el);
    setTimeout(() => el.remove(), onUndo ? 5000 : 2500);
  }

  async function api(path, params = {}) {
    const u = new URL(`${WORKER_URL}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    }
    const r = await fetch(u.toString());
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  function syncCounts() {
    $("wlCount").textContent = String(Object.keys(window.CCWIStorage.getWatchlist()).length);
    $("wdCount").textContent = String(Object.keys(window.CCWIStorage.getWatched()).length);
  }

  function cardStatus(item) {
    const k = window.CCWIStorage.itemKey(item);
    const wl = window.CCWIStorage.getWatchlist()[k];
    const wd = window.CCWIStorage.getWatched()[k];
    if (wl) return { list: "watchlist", rec: wl };
    if (wd) return { list: "watched", rec: wd };
    return { list: null, rec: null };
  }

  function renderCard(item, opts = {}) {
    const { list, rec } = cardStatus(item);
    const art = document.createElement("article");
    art.className = "card";

    const href = `#/${item.media_type === "tv" ? "tv" : "movie"}/${item.id}`;
    const poster = item.poster_path
      ? `<img src="${IMG}${item.poster_path}" alt="${esc(item.title)}" loading="lazy">`
      : `<div class="poster-fb">${esc(item.title)}</div>`;

    art.innerHTML = `
      <a class="poster-link" href="${href}">
        ${poster}
        <span class="badge">${item.media_type === "tv" ? "TV" : "Movie"}</span>
        ${item.vote_average ? `<span class="badge right">★ ${Number(item.vote_average).toFixed(1)}</span>` : ""}
      </a>
      <div class="card-body">
        <a class="card-title" href="${href}">${esc(item.title)}</a>
        <div class="card-meta">${esc(item.release_date || "TBA")}${rec?.flag ? ` • ${rec.flag.toUpperCase()}` : ""}${rec?.rewatches ? ` • ${rec.rewatches}x` : ""}</div>
        ${opts.reason ? `<div class="card-reason">${esc(item.reason)}</div>` : ""}
        ${rec?.note ? `<div class="card-note">${esc(rec.note)}</div>` : ""}
        <div class="card-actions"></div>
      </div>
    `;

    const actions = art.querySelector(".card-actions");
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = `act ${list === "watchlist" ? "on" : ""}`;
    addBtn.textContent = list === "watchlist" ? "In Watchlist" : "+ Watchlist";
    addBtn.onclick = () => {
      const k = window.CCWIStorage.itemKey(item);
      const prev = window.CCWIStorage.moveToWatchlist(item);
      refreshAll();
      toast(`Moved to Watchlist: ${item.title}`, () => { window.CCWIStorage.restoreSnapshot(k, prev); refreshAll(); });
    };

    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = `act ${list === "watched" ? "on" : ""}`;
    doneBtn.textContent = list === "watched" ? "Watched ✓" : "Watched";
    doneBtn.onclick = () => {
      const k = window.CCWIStorage.itemKey(item);
      const prev = window.CCWIStorage.moveToWatched(item);
      refreshAll();
      toast(`Marked Watched: ${item.title}`, () => { window.CCWIStorage.restoreSnapshot(k, prev); refreshAll(); });
    };

    actions.append(addBtn, doneBtn);

    if (list === "watchlist") {
      const tagWrap = document.createElement("div");
      tagWrap.className = "card-actions";
      for (const t of TAGS) {
        const tb = document.createElement("button");
        tb.type = "button";
        tb.className = `act ${(rec.tags || []).includes(t) ? "on" : ""}`;
        tb.textContent = t;
        tb.onclick = () => { window.CCWIStorage.toggleTag(item, t); renderWatchlist(); };
        tagWrap.appendChild(tb);
      }
      art.querySelector(".card-body").appendChild(tagWrap);
    }

    if (list === "watched") {
      const flagWrap = document.createElement("div");
      flagWrap.className = "card-actions";
      for (const f of ["loved", "dropped"]) {
        const fb = document.createElement("button");
        fb.type = "button";
        fb.className = `act ${rec.flag === f ? "on" : ""}`;
        fb.textContent = f === "loved" ? "♥ Loved" : "Dropped";
        fb.onclick = () => { window.CCWIStorage.setWatchedFlag(item, f); renderWatched(); };
        flagWrap.appendChild(fb);
      }
      art.querySelector(".card-body").appendChild(flagWrap);
    }

    return art;
  }

  function renderGrid(id, list, opts = {}) {
    const el = $(id);
    el.innerHTML = "";
    if (!list.length) {
      el.innerHTML = `<div class="empty">${esc(opts.empty || "No titles here.")}</div>`;
      return;
    }
    for (const item of list) el.appendChild(renderCard(item, opts));
  }

  function highlightTimestamps(text) {
    return esc(text).replace(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g, '<span class="ts">$1</span>');
  }

  async function fetchDtdd(type, title) {
    try {
      const u = new URL(DTDD_URL);
      u.searchParams.set("title", title);
      u.searchParams.set("type", type);
      const r = await fetch(u.toString());
      if (!r.ok) return null;
      return await r.json();
    } catch (_) {
      return null;
    }
  }

  function renderDtddBanner(payload) {
    const sens = window.CCWIStorage.getSensitivity();
    const topics = Array.isArray(payload?.topics) ? payload.topics : [];
    const animalTopic = topics.find(t => /animal|dog|cat|pet/i.test(t.name || t.title || ""));
    const yes = Number(animalTopic?.yesVotes ?? animalTopic?.yes ?? 0);
    const no = Number(animalTopic?.noVotes ?? animalTopic?.no ?? 0);
    const total = yes + no;
    const notes = Array.isArray(animalTopic?.comments) ? animalTopic.comments : (animalTopic?.notes || []);
    const allText = notes.map(n => n.text || n || "").join(" ");

    let verdict = "nodata";
    let label = "NO DATA";
    let summary = "No animal-harm entry found on DTDD yet.";
    let confidence = "Low Data";

    if (total > 0) {
      const pctYes = yes / total;
      const severe = /die|died|death|killed|abuse|torture|shot|poisons?/i.test(allText);
      const offScreen = /off.?screen|cgi|animated|survives/i.test(allText);
      if (yes === 0) {
        verdict = "safe";
        label = "SAFE";
        summary = "No confirmed animal harm votes.";
      } else if (severe && !offScreen && pctYes >= 0.5) {
        verdict = "unsafe";
        label = "UNSAFE";
        summary = "Confirmed animal harm/death reported.";
      } else {
        verdict = "warn";
        label = "HEADS UP";
        summary = offScreen ? "Possible off-screen, CGI, or survival context." : "Minor/divided animal-harm reports.";
      }
      if (total >= 25 && (pctYes >= 0.8 || yes === 0)) confidence = "High Confidence";
      else if (pctYes > 0.35 && pctYes < 0.65) confidence = "Divided Votes";
      else if (total < 10 && sens.flagLowData) confidence = "Low Data";
      else confidence = "Moderate";
    }

    const yesPct = total ? Math.round((yes / total) * 100) : 0;
    const notesHtml = notes.slice(0, 6).map(n => `<li>${highlightTimestamps(typeof n === "string" ? n : (n.text || ""))}</li>`).join("");

    return `
      <div class="verdict ${verdict}">
        <div class="verdict-top">
          <div><span class="verdict-pill">${label}</span> <strong>${esc(summary)}</strong></div>
          <span class="muted">${esc(confidence)} (${yes} Yes / ${no} No)</span>
        </div>
        <div class="bar"><div class="bar-yes" style="width:${yesPct}%"></div></div>
        <div class="flags">
          <span class="flag">${/cgi|animat/i.test(allText) ? "CGI / Animated mention" : "Live-action / unverified CGI"}</span>
          <span class="flag">${/survive|ok|fine/i.test(allText) ? "Survival noted" : "Check notes"}</span>
          <span class="flag">${/off.?screen/i.test(allText) ? "Off-screen mention" : "Screen context varies"}</span>
        </div>
        ${notes.length ? `<details><summary class="link-btn">User notes (${notes.length})</summary><ul>${notesHtml}</ul></details>` : ""}
      </div>
    `;
  }

  async function renderDetail(type, id) {
    showView("view-detail");
    $("detailMount").innerHTML = `<div class="empty">Loading details...</div>`;
    const [d, dtdd] = await Promise.all([api("/details", { type, id }), fetchDtdd(type, "")]);
    const dtddWithTitle = dtdd?.topics?.length ? dtdd : await fetchDtdd(type, d.title);

    const k = `${type}:${id}`;
    const rec = window.CCWIStorage.getWatchlist()[k] || window.CCWIStorage.getWatched()[k] || {};
    const trailerKey = d.trailer?.key || "";
    const seasonOpts = (d.seasons || []).map(s => `<option value="${s.season_number}" data-ep="${s.episode_count}">${esc(s.name)} (${s.episode_count} eps)</option>`).join("");
    const sourceOpts = PLAYER_SOURCES.map(s => `<option value="${s.id}" ${s.id === state.activeSourceId ? "selected" : ""}>${esc(s.label)}</option>`).join("");

    const castHtml = (d.cast || []).map(c => `
      <a class="person-card" href="#/person/${c.id}">
        <img src="${c.profile_path ? PROFILE_IMG + c.profile_path : ""}" alt="${esc(c.name)}" loading="lazy">
        <div class="card-title">${esc(c.name)}</div>
        <div class="card-meta">${esc(c.character)}</div>
      </a>
    `).join("");

    $("detailMount").innerHTML = `
      ${renderDtddBanner(dtddWithTitle)}
      <div class="detail-hero">
        ${d.backdrop_path ? `<img class="backdrop" src="${BACKDROP}${d.backdrop_path}" alt="">` : ""}
        <div class="detail-main">
          <img class="detail-poster" src="${d.poster_path ? IMG + d.poster_path : ""}" alt="${esc(d.title)}">
          <div>
            <h2>${esc(d.title)}</h2>
            <div class="card-meta">${esc(d.release_date || "TBA")} • ${type === "tv" ? `${d.number_of_seasons || 0} seasons` : `${d.runtime || 0} min`} • ★ ${Number(d.vote_average || 0).toFixed(1)}</div>
            <p>${esc(d.overview || "No synopsis available.")}</p>
            <div class="detail-actions">
              <button type="button" class="btn-main" id="dAddWl">+ Watchlist</button>
              <button type="button" class="btn-soft" id="dMarkWd">Watched</button>
              <button type="button" class="btn-soft" id="dLoved">♥ Loved</button>
              <button type="button" class="btn-soft" id="dDropped">Dropped</button>
              <button type="button" class="btn-soft" id="dTrailerBtn">Watch Trailer</button>
            </div>
            <div class="note-box">
              <input type="text" id="dNote" value="${esc(rec.note || "")}" placeholder="Personal note (e.g., Watched 2x — great background show)">
              <button type="button" class="btn-soft" id="dSaveNote">Save Note</button>
            </div>
          </div>
        </div>
      </div>

      <div id="trailerBox" hidden>
        <h3>Trailer</h3>
        ${trailerKey
          ? `<div class="embed-frame"><iframe src="https://www.youtube-nocookie.com/embed/${esc(trailerKey)}" allowfullscreen title="Trailer"></iframe></div>`
          : `<div class="empty">No trailer available.</div>`}
      </div>

      <h3>Watch Now</h3>
      <div class="player-bar">
        <select id="srcSel" class="ctrl">${sourceOpts}</select>
        ${type === "tv" ? `
          <select id="seasonSel" class="ctrl">${seasonOpts || '<option value="1" data-ep="12">Season 1</option>'}</select>
          <select id="epSel" class="ctrl"></select>
        ` : ""}
        <a id="extPlayerLink" class="btn-soft" target="_blank" rel="noopener">Open in new tab</a>
      </div>
      <div class="embed-frame"><iframe id="watchFrame" allowfullscreen title="Player"></iframe></div>

      <h3>Cast</h3>
      <div class="cast-row">${castHtml || '<div class="empty">No cast listed.</div>'}</div>

      <h3>More Like This</h3>
      <div id="detailRecs" class="grid"></div>
    `;

    renderGrid("detailRecs", d.recommendations || []);

    const item = { id: d.id, media_type: type, title: d.title, poster_path: d.poster_path, release_date: d.release_date, vote_average: d.vote_average, genre_ids: d.genre_ids };
    $("dAddWl").onclick = () => { window.CCWIStorage.moveToWatchlist(item); refreshAll(); toast("Added to Watchlist"); };
    $("dMarkWd").onclick = () => { window.CCWIStorage.moveToWatched(item); refreshAll(); toast("Marked Watched"); };
    $("dLoved").onclick = () => { window.CCWIStorage.setWatchedFlag(item, "loved"); refreshAll(); toast("Toggled Loved"); };
    $("dDropped").onclick = () => { window.CCWIStorage.setWatchedFlag(item, "dropped"); refreshAll(); toast("Toggled Dropped"); };
    $("dSaveNote").onclick = () => { window.CCWIStorage.setNote(item, $("dNote").value); refreshAll(); toast("Note saved"); };
    $("dTrailerBtn").onclick = () => { $("trailerBox").hidden = !$("trailerBox").hidden; };

    function rebuildEpisodes() {
      const epSel = $("epSel");
      const sSel = $("seasonSel");
      if (!epSel || !sSel) return;
      const count = Number(sSel.selectedOptions[0]?.dataset.ep || 12);
      epSel.innerHTML = Array.from({ length: count }, (_, i) => `<option value="${i + 1}">Episode ${i + 1}</option>`).join("");
    }

    function updatePlayer() {
      const src = PLAYER_SOURCES.find(s => s.id === $("srcSel").value) || PLAYER_SOURCES[0];
      state.activeSourceId = src.id;
      const sNum = Number($("seasonSel")?.value || 1);
      const eNum = Number($("epSel")?.value || 1);
      const embedUrl = type === "tv" ? src.tv(d.id, sNum, eNum) : src.movie(d.id);
      $("watchFrame").src = embedUrl;
      $("extPlayerLink").href = embedUrl;
    }

    $("srcSel").onchange = updatePlayer;
    if (type === "tv") {
      rebuildEpisodes();
      $("seasonSel").onchange = () => { rebuildEpisodes(); updatePlayer(); };
      $("epSel").onchange = updatePlayer;
    }
    updatePlayer();
  }

  async function renderPerson(id) {
    showView("view-person");
    $("personMount").innerHTML = `<div class="empty">Loading actor...</div>`;
    const p = await api("/person", { id });
    let filter = "all";

    $("personMount").innerHTML = `
      <div class="detail-hero">
        <div class="detail-main">
          <img class="detail-poster" src="${p.profile_path ? PROFILE_IMG + p.profile_path : ""}" alt="${esc(p.name)}">
          <div>
            <h2>${esc(p.name)}</h2>
            <div class="card-meta">${esc(p.known_for_department || "Actor")} • ${esc(p.birthday || "")} ${esc(p.place_of_birth || "")}</div>
            <p>${esc(p.biography || "No biography available.")}</p>
            <div class="pills" id="personTabs">
              <button type="button" class="pill on" data-t="all">All</button>
              <button type="button" class="pill" data-t="movie">Movies</button>
              <button type="button" class="pill" data-t="tv">TV Shows</button>
            </div>
          </div>
        </div>
      </div>
      <div id="personCredits" class="grid"></div>
    `;

    function drawCredits() {
      const list = filter === "all" ? p.credits : (p.credits || []).filter(c => c.media_type === filter);
      renderGrid("personCredits", list);
    }
    drawCredits();
    $("personTabs").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => {
        $("personTabs").querySelectorAll(".pill").forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        filter = b.dataset.t;
        drawCredits();
      };
    });
  }

  function renderHome() {
    const combined = [...state.today, ...state.recent, ...state.upcoming, ...state.discover];
    const rec = window.CCWIRecommender.recommend(combined, state.genreMap);
    $("recNote").textContent = rec.hasHistory ? "Based on watched & loved genres" : "Trending starter picks";
    renderGrid("recGrid", rec.items, { reason: true });
    renderGrid("homeTodayGrid", state.today.slice(0, 6));
    renderGrid("homeRecentGrid", state.recent.slice(0, 6));
    renderGrid("homeUpcomingGrid", state.upcoming.slice(0, 6));
  }

  function renderToday() {
    const list = state.todayFilter === "all" ? state.today : state.today.filter(i => i.media_type === state.todayFilter);
    renderGrid("todayGrid", list);
  }

  function renderRecent() {
    const list = state.recentBadge === "all" ? state.recent : state.recent.filter(i => (i.badges || []).includes(state.recentBadge));
    renderGrid("recentGrid", list);
  }

  function renderUpcoming() { renderGrid("upcomingGrid", state.upcoming); }

  function renderGenres() {
    const bar = $("genreChips");
    bar.innerHTML = "";
    for (const g of state.genres) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `pill ${state.selectedGenres.has(g.id) ? "on" : ""}`;
      b.textContent = g.name;
      b.onclick = async () => {
        if (state.selectedGenres.has(g.id)) state.selectedGenres.delete(g.id);
        else state.selectedGenres.add(g.id);
        state.discoverPage = 1;
        await loadDiscover(false);
        renderGenres();
      };
      bar.appendChild(b);
    }
    renderGrid("discoverGrid", state.discover);
    $("loadMoreBtn").hidden = state.discoverPage >= state.discoverTotal || !state.discover.length;
  }

  function renderWatchlist() {
    const typeF = $("wlTypeFilter").value;
    const tagF = $("wlTagFilter").value;
    const sort = $("wlSort").value;
    let list = Object.values(window.CCWIStorage.getWatchlist());
    if (typeF !== "all") list = list.filter(i => i.media_type === typeF);
    if (tagF !== "all") list = list.filter(i => (i.tags || []).includes(tagF));
    list.sort((a, b) => sort === "title" ? a.title.localeCompare(b.title) : (b.addedAt || 0) - (a.addedAt || 0));
    renderGrid("watchlistGrid", list, { empty: "Watchlist is empty." });
  }

  function renderWatched() {
    const typeF = $("wdTypeFilter").value;
    const flagF = $("wdFlagFilter").value;
    const sort = $("wdSort").value;
    let list = Object.values(window.CCWIStorage.getWatched());
    if (typeF !== "all") list = list.filter(i => i.media_type === typeF);
    if (flagF !== "all") list = list.filter(i => i.flag === flagF);
    list.sort((a, b) => sort === "title" ? a.title.localeCompare(b.title) : (b.watchedAt || 0) - (a.watchedAt || 0));
    renderGrid("watchedGrid", list, { empty: "No watched titles yet." });
  }

  function refreshAll() {
    syncCounts();
    renderHome();
    renderToday();
    renderRecent();
    renderUpcoming();
    renderGenres();
    renderWatchlist();
    renderWatched();
  }

  async function loadDiscover(append) {
    const data = await api("/discover", {
      type: state.genreType,
      genres: Array.from(state.selectedGenres).join(","),
      logic: state.genreLogic,
      sort: state.genreSort,
      page: state.discoverPage
    });
    state.discoverTotal = data.total_pages || 1;
    state.discover = append ? [...state.discover, ...(data.results || [])] : (data.results || []);
  }

  function showView(id) {
    document.querySelectorAll(".view").forEach(v => { v.hidden = v.id !== id; });
  }

  async function route() {
    const h = location.hash || "#home";
    const mTitle = h.match(/^#\/(movie|tv)\/(\d+)$/);
    if (mTitle) return renderDetail(mTitle[1], Number(mTitle[2]));

    const mPerson = h.match(/^#\/person\/(\d+)$/);
    if (mPerson) return renderPerson(Number(mPerson[1]));

    const name = h.replace(/^#/, "") || "home";
    state.lastListRoute = `#${name}`;
    document.querySelectorAll(".tab").forEach(a => a.classList.toggle("on", a.dataset.route === name));
    showView(`view-${name}`);
  }

  function bindEvents() {
    window.addEventListener("hashchange", route);
    $("backBtn").onclick = () => { location.hash = state.lastListRoute; };
    $("personBackBtn").onclick = () => { history.length > 1 ? history.back() : (location.hash = state.lastListRoute); };

    $("todayFilter").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => { $("todayFilter").querySelectorAll(".pill").forEach(x => x.classList.remove("on")); b.classList.add("on"); state.todayFilter = b.dataset.f; renderToday(); };
    });
    $("recentFilter").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => { $("recentFilter").querySelectorAll(".pill").forEach(x => x.classList.remove("on")); b.classList.add("on"); state.recentBadge = b.dataset.b; renderRecent(); };
    });

    $("genreType").onchange = async (e) => { state.genreType = e.target.value; state.discoverPage = 1; await loadDiscover(false); renderGenres(); };
    $("genreLogic").onchange = async (e) => { state.genreLogic = e.target.value; state.discoverPage = 1; await loadDiscover(false); renderGenres(); };
    $("genreSort").onchange = async (e) => { state.genreSort = e.target.value; state.discoverPage = 1; await loadDiscover(false); renderGenres(); };
    $("loadMoreBtn").onclick = async () => { state.discoverPage += 1; await loadDiscover(true); renderGenres(); };

    ["wlTypeFilter", "wlTagFilter", "wlSort"].forEach(id => { $(id).onchange = renderWatchlist; });
    ["wdTypeFilter", "wdFlagFilter", "wdSort"].forEach(id => { $(id).onchange = renderWatched; });

    $("pickForUsBtn").onclick = () => {
      const typeF = $("wlTypeFilter").value;
      const pool = Object.values(window.CCWIStorage.getWatchlist()).filter(i => typeF === "all" || i.media_type === typeF);
      const banner = $("pickBanner");
      if (!pool.length) { banner.hidden = false; banner.textContent = "Add a title to Watchlist first."; return; }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      banner.hidden = false;
      banner.innerHTML = `<div><strong>Tonight's Pick:</strong> <a href="#/${pick.media_type}/${pick.id}">${esc(pick.title)}</a></div><button type="button" class="btn-soft" id="rerollBtn">Reroll</button>`;
      $("rerollBtn").onclick = () => $("pickForUsBtn").click();
    };

    $("exportJsonBtn").onclick = () => {
      const blob = new Blob([window.CCWIStorage.exportBackup()], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "can-chelsea-watch-it-backup.json";
      a.click();
    };

    $("importJsonInput").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        window.CCWIStorage.importBackup(await file.text());
        refreshAll();
        toast("Backup imported");
      } catch (_) { toast("Invalid JSON backup"); }
    };

    $("searchForm").onsubmit = async (e) => {
      e.preventDefault();
      const q = $("searchInput").value.trim();
      if (!q) return;
      showView("view-search");
      $("searchTitle").textContent = `Search: "${q}"`;
      const data = await api("/search", { q });
      $("searchPeople").innerHTML = (data.people || []).map(p => `
        <a class="person-card" href="#/person/${p.id}">
          <img src="${p.profile_path ? PROFILE_IMG + p.profile_path : ""}" alt="${esc(p.name)}">
          <div class="card-title">${esc(p.name)}</div>
          <div class="card-meta">${esc(p.known_for_department)}</div>
        </a>
      `).join("");
      renderGrid("searchTitles", data.titles || [], { empty: "No matching titles." });
    };
  }

  async function init() {
    bindEvents();
    syncCounts();
    await route();
    try {
      const [g, t, r, u] = await Promise.all([api("/genres"), api("/trending", { window: "day" }), api("/recent"), api("/upcoming")]);
      state.genres = g.merged || [];
      state.genreMap = Object.fromEntries(state.genres.map(x => [x.id, x.name]));
      state.today = t.results || [];
      state.recent = r.results || [];
      state.upcoming = u.results || [];
      await loadDiscover(false);
      refreshAll();
    } catch (_) {
      refreshAll();
      toast("Offline — showing saved Watchlist & Watched");
    }
  }

  init();
})();