(function () {
  const WORKER_URL = "https://ccwi-tmdb-proxy.haronboubekeur3.workers.dev";
  const DTDD_URL = "https://dtdd-proxy.haronboubekeur3.workers.dev";
  const IMG = "https://image.tmdb.org/t/p/w342";
  const BACKDROP = "https://image.tmdb.org/t/p/w1280";
  const PROFILE_IMG = "https://image.tmdb.org/t/p/w185";
  const TAGS = ["Watch Together", "Comfort Pick", "Weekend"];

  const state = {
    genres: [],
    genreMap: {},
    today: [],
    recent: [],
    upcoming: [],
    discover: [],
    discoverSeen: new Set(),
    discoverBatch: 1,
    discoverHasMore: true,
    selectedGenres: new Set(),
    genreType: "all",
    genreLogic: "or",
    genreSort: "popularity.desc",
    genreYear: "",
    genreMinVotes: 0,
    todayFilter: "all",
    recentBadge: "all",
    mood: "all",
    lastListRoute: "#home",
    cleanupPlayer: null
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

    let statusBadge = "";
    if (list === "watchlist") statusBadge = `<span class="status-chip">In Watchlist</span>`;
    else if (list === "watched" && rec?.flag === "dropped") statusBadge = `<span class="status-chip drop">Dropped</span>`;
    else if (list === "watched") statusBadge = `<span class="status-chip done">Watched</span>`;

    art.innerHTML = `
      <a class="poster-link" href="${href}">
        ${poster}
        <span class="badge">${item.media_type === "tv" ? "TV" : "Movie"}</span>
        ${item.vote_average ? `<span class="badge right">★ ${Number(item.vote_average).toFixed(1)}</span>` : ""}
      </a>
      <div class="card-body">
        <a class="card-title" href="${href}">${esc(item.title)}</a>
        <div class="card-meta">${esc(item.release_date || "TBA")}${rec?.flag ? ` • ${rec.flag.toUpperCase()}` : ""}${rec?.rewatches ? ` • ${rec.rewatches}x` : ""}</div>
        ${opts.showCrossCheck ? statusBadge : ""}
        ${opts.reason ? `<div class="card-reason">${esc(item.reason)}</div>` : ""}
        ${opts.resumeMeta ? `<div class="card-reason">${esc(opts.resumeMeta)}</div>` : ""}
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
    if (!el) return;
    el.innerHTML = "";
    if (!list.length) {
      el.innerHTML = `<div class="empty">${esc(opts.empty || "No titles here.")}</div>`;
      return;
    }
    for (const item of list) {
      const resumeMeta = opts.resume ? (item.media_type === "tv" ? `Resume S${item.season || 1} E${item.ep || 1}` : `Resume (${item.serverId || "vidfast"})`) : "";
      el.appendChild(renderCard(item, { ...opts, resumeMeta }));
    }
  }

  function highlightTimestamps(text) {
    return esc(text).replace(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g, '<span class="ts">$1</span>');
  }

  async function fetchDtdd(type, title) {
    if (!title) return null;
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
    const allText = notes.map(n => (typeof n === "string" ? n : (n?.text || ""))).join(" ");

    let verdict = "nodata";
    let label = "NO DATA";
    let summary = "No animal-harm entry found on DTDD yet.";
    let confidence = "Low Data";

    if (total > 0) {
      const pctYes = yes / total;
      const severe = /die|died|death|killed|abuse|torture|shot|poisons?/i.test(allText);
      const offScreen = /off.?screen|cgi|animated|survives/i.test(allText);
      if (yes === 0) {
        verdict = "safe"; label = "SAFE"; summary = "No confirmed animal harm votes.";
      } else if (severe && !offScreen && pctYes >= 0.5) {
        verdict = "unsafe"; label = "UNSAFE"; summary = "Confirmed animal harm/death reported.";
      } else {
        verdict = "warn"; label = "HEADS UP";
        summary = offScreen ? "Possible off-screen, CGI, or survival context." : "Minor/divided animal-harm reports.";
      }
      if (total >= 25 && (pctYes >= 0.8 || yes === 0)) confidence = "High Confidence";
      else if (pctYes > 0.35 && pctYes < 0.65) confidence = "Divided Votes";
      else if (total < 10 && sens.flagLowData) confidence = "Low Data";
      else confidence = "Moderate";
    }

    const yesPct = total ? Math.round((yes / total) * 100) : 0;
    const notesHtml = notes.slice(0, 6).map(n => `<li>${highlightTimestamps(typeof n === "string" ? n : (n?.text || ""))}</li>`).join("");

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

  function mountMediaPlayer(detail, mediaType) {
    if (typeof state.cleanupPlayer === "function") state.cleanupPlayer();

    const {
      PROVIDER_META,
      SERVERS,
      buildEmbedUrl,
      getWatchSiteOverride,
      setWatchSiteOverride,
      getFlaggedServers,
      flagServer,
      clearFlaggedServers,
      getTitleServerId,
      setTitleServerId
    } = window.CCWIPlayer;

    const titleKey = `${mediaType}:${detail.id}`;
    const savedResume = window.CCWIStorage.getResume(titleKey);
    const savedServerId = getTitleServerId(titleKey);
    let serverIndex = Math.max(0, SERVERS.findIndex(s => s.id === savedServerId));
    let loadTimer = null;
    let currentUrl = "";

    const serverSelect = $("serverSelect");
    const testSkipBtn = $("testSkipBtn");
    const resetFlagsBtn = $("resetFlagsBtn");
    const statusEl = $("activeServerStatus");
    const flaggedBar = $("flaggedServerBar");
    const watchSiteInput = $("watchSiteInput");
    const saveWatchSiteBtn = $("saveWatchSiteBtn");
    const resetOverrideBtn = $("resetOverrideBtn");
    const copyEmbedBtn = $("copyEmbedBtn");
    const openTab = $("openPlayerTab");
    const iframe = $("watchIframe");
    const tvControls = $("tvEpisodeControls");
    const seasonSelect = $("seasonSelect");
    const episodeSelect = $("episodeSelect");
    $("playerMetaNote").textContent = PROVIDER_META.note;

    watchSiteInput.value = getWatchSiteOverride();

    function populateServers() {
      const flagged = new Set(getFlaggedServers());
      serverSelect.innerHTML = SERVERS.map((s, idx) =>
        `<option value="${idx}">${esc(s.label)}${flagged.has(s.id) ? " [skipped]" : ""}</option>`
      ).join("");
      serverSelect.value = String(serverIndex);
    }

    function renderFlaggedChips() {
      const flagged = getFlaggedServers();
      if (!flagged.length) {
        flaggedBar.innerHTML = `<span class="muted">No servers flagged this session.</span>`;
        return;
      }
      flaggedBar.innerHTML = flagged
        .map(id => `<span class="flag">Skipped: ${esc(SERVERS.find(s => s.id === id)?.label || id)}</span>`)
        .join("");
    }

    function syncEpisodes(defaultEp = 1) {
      if (!seasonSelect || !episodeSelect) return;
      const count = Number(seasonSelect.selectedOptions[0]?.dataset.ep || 12);
      episodeSelect.innerHTML = Array.from({ length: count }, (_, i) =>
        `<option value="${i + 1}">Episode ${i + 1}</option>`
      ).join("");
      episodeSelect.value = String(Math.min(count, Math.max(1, defaultEp)));
    }

    function loadServer(idx) {
      clearTimeout(loadTimer);
      serverIndex = ((idx % SERVERS.length) + SERVERS.length) % SERVERS.length;
      const server = SERVERS[serverIndex];
      const season = Number(seasonSelect?.value || 1);
      const ep = Number(episodeSelect?.value || 1);

      setTitleServerId(titleKey, server.id);
      window.CCWIStorage.setResume(titleKey, {
        id: detail.id,
        media_type: mediaType,
        title: detail.title,
        poster_path: detail.poster_path,
        release_date: detail.release_date,
        vote_average: detail.vote_average,
        serverId: server.id,
        season,
        ep
      });

      currentUrl = buildEmbedUrl(server, {
        mediaType,
        tmdbId: detail.id,
        season,
        ep,
        override: watchSiteInput.value.trim()
      });

      populateServers();
      renderFlaggedChips();
      statusEl.textContent = `Active: ${server.label} (${serverIndex + 1}/${SERVERS.length}) — testing...`;
      openTab.href = currentUrl;
      iframe.src = currentUrl;

      loadTimer = setTimeout(() => {
        flagServer(server.id);
        toast(`${server.label} timed out — skipping`);
        loadServer(serverIndex + 1);
      }, 7000);
    }

    if (mediaType === "tv") {
      tvControls.hidden = false;
      const seasons = detail.seasons?.length
        ? detail.seasons
        : [{ season_number: 1, episode_count: 12, name: "Season 1" }];
      seasonSelect.innerHTML = seasons
        .map(s => `<option value="${s.season_number}" data-ep="${s.episode_count || 12}">${esc(s.name || `Season ${s.season_number}`)}</option>`)
        .join("");
      if (savedResume?.season) seasonSelect.value = String(savedResume.season);
      syncEpisodes(savedResume?.ep || 1);
      seasonSelect.onchange = () => { syncEpisodes(1); loadServer(serverIndex); };
      episodeSelect.onchange = () => loadServer(serverIndex);
    } else {
      tvControls.hidden = true;
    }

    iframe.onload = () => {
      clearTimeout(loadTimer);
      statusEl.textContent = `Active: ${SERVERS[serverIndex].label} (${serverIndex + 1}/${SERVERS.length})`;
    };
    iframe.onerror = () => {
      clearTimeout(loadTimer);
      flagServer(SERVERS[serverIndex].id);
      loadServer(serverIndex + 1);
    };
    serverSelect.onchange = () => loadServer(Number(serverSelect.value));
    testSkipBtn.onclick = () => {
      clearTimeout(loadTimer);
      flagServer(SERVERS[serverIndex].id);
      loadServer(serverIndex + 1);
    };
    resetFlagsBtn.onclick = () => {
      clearFlaggedServers();
      renderFlaggedChips();
      loadServer(0);
      toast("Cleared skipped server flags");
    };
    saveWatchSiteBtn.onclick = () => {
      const saved = setWatchSiteOverride(watchSiteInput.value);
      toast(saved ? `Override saved: ${saved}` : "Override cleared");
      loadServer(serverIndex);
    };
    resetOverrideBtn.onclick = () => {
      watchSiteInput.value = "";
      setWatchSiteOverride("");
      toast("Override reset");
      loadServer(serverIndex);
    };
    copyEmbedBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(currentUrl);
        toast("Embed URL copied");
      } catch (_) {
        toast("Copy failed — use Open in new tab");
      }
    };

    loadServer(serverIndex);
    state.cleanupPlayer = () => clearTimeout(loadTimer);
  }

  async function renderDetail(type, id) {
    showView("view-detail");
    $("detailMount").innerHTML = `<div class="empty">Loading details...</div>`;
    const d = await api("/details", { type, id });
    const dtdd = await fetchDtdd(type, d.title);

    const k = `${type}:${id}`;
    const rec = window.CCWIStorage.getWatchlist()[k] || window.CCWIStorage.getWatched()[k] || {};
    const trailerKey = d.trailer?.key || "";
    const collPill = d.belongs_to_collection
      ? `<button type="button" class="pill" id="collBtn">Collection: ${esc(d.belongs_to_collection.name)}</button>`
      : "";

    const castHtml = (d.cast || []).map(c => `
      <a class="person-card" href="#/person/${c.id}">
        <img src="${c.profile_path ? PROFILE_IMG + c.profile_path : ""}" alt="${esc(c.name)}" loading="lazy">
        <div class="card-title">${esc(c.name)}</div>
        <div class="card-meta">${esc(c.character)}</div>
      </a>
    `).join("");

    $("detailMount").innerHTML = `
      ${renderDtddBanner(dtdd)}
      <div class="detail-hero">
        ${d.backdrop_path ? `<img class="backdrop" src="${BACKDROP}${d.backdrop_path}" alt="">` : ""}
        <div class="detail-main">
          <img class="detail-poster" src="${d.poster_path ? IMG + d.poster_path : ""}" alt="${esc(d.title)}">
          <div>
            <h2>${esc(d.title)}</h2>
            <div class="card-meta">${esc(d.release_date || "TBA")} • ${type === "tv" ? `${d.number_of_seasons || 0} seasons` : `${d.runtime || 0} min`} • ★ ${Number(d.vote_average || 0).toFixed(1)}</div>
            <div class="flags">${collPill}</div>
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

      <section class="player-panel" aria-label="Watch Now Player">
        <div class="sec-hd">
          <h3>Watch Now</h3>
          <span class="muted" id="activeServerStatus">Active: —</span>
        </div>
        <div class="player-note" id="playerMetaNote"></div>
        <div class="player-bar">
          <select id="serverSelect" class="ctrl" aria-label="Embed server"></select>
          <button type="button" class="btn-main" id="testSkipBtn">Test / Skip (S)</button>
          <button type="button" class="btn-soft" id="resetFlagsBtn">Reset Skipped</button>
          <span id="tvEpisodeControls" class="tv-inline" hidden>
            <select id="seasonSelect" class="ctrl" aria-label="Season"></select>
            <select id="episodeSelect" class="ctrl" aria-label="Episode"></select>
          </span>
          <input type="text" id="watchSiteInput" class="ctrl" placeholder="Override host or {tmdbId} template">
          <button type="button" class="btn-soft" id="saveWatchSiteBtn">Apply Override</button>
          <button type="button" class="btn-soft" id="resetOverrideBtn">Reset Override</button>
          <button type="button" class="btn-soft" id="copyEmbedBtn">Copy Embed URL</button>
          <a id="openPlayerTab" class="btn-soft" target="_blank" rel="noopener">Open in new tab</a>
        </div>
        <div id="flaggedServerBar" class="flags" aria-live="polite"></div>
        <div class="embed-frame">
          <iframe id="watchIframe" allowfullscreen referrerpolicy="no-referrer" title="Video Player"></iframe>
        </div>
      </section>

      <h3>Cast</h3>
      <div class="cast-row">${castHtml || '<div class="empty">No cast listed.</div>'}</div>

      <div class="sec-hd">
        <h3>More Like This</h3>
        <div class="pills" id="recFilterPills">
          <button type="button" class="pill on" data-r="all">All</button>
          <button type="button" class="pill" data-r="Recommended">Recommendations</button>
          <button type="button" class="pill" data-r="Similar">Similar</button>
        </div>
      </div>
      <div id="detailRecs" class="grid"></div>
    `;

    const allRecs = d.recommendations || [];
    renderGrid("detailRecs", allRecs, { showCrossCheck: true });
    $("recFilterPills").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => {
        $("recFilterPills").querySelectorAll(".pill").forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        const mode = b.dataset.r;
        renderGrid("detailRecs", mode === "all" ? allRecs : allRecs.filter(x => (x.badges || []).includes(mode)), { showCrossCheck: true });
      };
    });

    if ($("collBtn")) {
      $("collBtn").onclick = () => {
        $("searchInput").value = d.belongs_to_collection.name;
        $("searchForm").dispatchEvent(new Event("submit"));
      };
    }

    mountMediaPlayer(d, type);

    const item = { id: d.id, media_type: type, title: d.title, poster_path: d.poster_path, release_date: d.release_date, vote_average: d.vote_average, genre_ids: d.genre_ids };
    $("dAddWl").onclick = () => { window.CCWIStorage.moveToWatchlist(item); refreshAll(); toast("Added to Watchlist"); };
    $("dMarkWd").onclick = () => { window.CCWIStorage.moveToWatched(item); refreshAll(); toast("Marked Watched"); };
    $("dLoved").onclick = () => { window.CCWIStorage.setWatchedFlag(item, "loved"); refreshAll(); toast("Toggled Loved"); };
    $("dDropped").onclick = () => { window.CCWIStorage.setWatchedFlag(item, "dropped"); refreshAll(); toast("Toggled Dropped"); };
    $("dSaveNote").onclick = () => { window.CCWIStorage.setNote(item, $("dNote").value); refreshAll(); toast("Note saved"); };
    $("dTrailerBtn").onclick = () => { $("trailerBox").hidden = !$("trailerBox").hidden; };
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

    const draw = () => renderGrid("personCredits", filter === "all" ? p.credits : (p.credits || []).filter(c => c.media_type === filter), { showCrossCheck: true });
    draw();
    $("personTabs").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => { $("personTabs").querySelectorAll(".pill").forEach(x => x.classList.remove("on")); b.classList.add("on"); filter = b.dataset.t; draw(); };
    });
  }

  function renderHome() {
    const resumeList = Object.values(window.CCWIStorage.getResumeMap())
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 6);
    renderGrid("resumeGrid", resumeList, { resume: true, empty: "Start watching a movie or show to see Continue Watching here." });

    const combined = [...state.today, ...state.recent, ...state.upcoming, ...state.discover];
    const rec = window.CCWIRecommender.recommend(combined, state.genreMap, state.mood);
    $("recNote").textContent = rec.hasHistory ? "Based on watched & loved genres" : "Trending starter picks";
    renderGrid("recGrid", rec.items, { reason: true, showCrossCheck: true });
    renderGrid("homeTodayGrid", state.today.slice(0, 6), { showCrossCheck: true });
    renderGrid("homeRecentGrid", state.recent.slice(0, 6), { showCrossCheck: true });
    renderGrid("homeUpcomingGrid", state.upcoming.slice(0, 6), { showCrossCheck: true });
  }

  function renderToday() { renderGrid("todayGrid", state.todayFilter === "all" ? state.today : state.today.filter(i => i.media_type === state.todayFilter), { showCrossCheck: true }); }
  function renderRecent() { renderGrid("recentGrid", state.recentBadge === "all" ? state.recent : state.recent.filter(i => (i.badges || []).includes(state.recentBadge)), { showCrossCheck: true }); }
  function renderUpcoming() { renderGrid("upcomingGrid", state.upcoming, { showCrossCheck: true }); }

  function renderGenres() {
    const prefs = window.CCWIStorage.getV2Prefs();
    $("hideQueuedChk").checked = Boolean(prefs.hideQueued);
    $("hideWatchedChk").checked = Boolean(prefs.hideWatched);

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
        await loadDiscover(false);
        renderGenres();
      };
      bar.appendChild(b);
    }

    const wl = window.CCWIStorage.getWatchlist();
    const wd = window.CCWIStorage.getWatched();
    const visible = state.discover.filter(item => {
      if (prefs.hideQueued && wl[item.key]) return false;
      if (prefs.hideWatched && wd[item.key]) return false;
      return true;
    });

    renderGrid("discoverGrid", visible, { showCrossCheck: true, empty: "No matching titles with current filters." });
    $("loadMoreBtn").hidden = !state.discoverHasMore || !state.discover.length;
    $("resetFiltersBtn").hidden = state.discoverHasMore || !state.discover.length;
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
    if (!append) {
      state.discoverBatch = 1;
      state.discover = [];
      state.discoverSeen = new Set();
      state.discoverHasMore = true;
    }

    const rawYear = (state.genreYear || "").trim();
    const isYear = /^\d{4}$/.test(rawYear);
    const isDecade = /^\d{4}s$/.test(rawYear);

    const data = await api("/discover", {
      type: state.genreType,
      genres: Array.from(state.selectedGenres).join(","),
      logic: state.genreLogic,
      sort: state.genreSort,
      year: isYear ? rawYear : "",
      decade: isDecade ? rawYear : "",
      min_votes: state.genreMinVotes || "",
      batch: state.discoverBatch
    });

    let added = 0;
    for (const item of data.results || []) {
      const k = item.key || `${item.media_type}:${item.id}`;
      if (state.discoverSeen.has(k)) continue;
      state.discoverSeen.add(k);
      state.discover.push({ ...item, key: k });
      added += 1;
    }

    state.discoverHasMore = Boolean(data.has_more) && added > 0;
  }

  function showView(id) {
    if (id !== "view-detail" && typeof state.cleanupPlayer === "function") state.cleanupPlayer();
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

    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";
      if (e.key === "/" && !typing) {
        e.preventDefault();
        $("searchInput").focus();
      } else if (e.key === "Escape") {
        if (!$("view-detail").hidden) $("backBtn").click();
        else if (!$("view-person").hidden) $("personBackBtn").click();
      } else if ((e.key === "s" || e.key === "S") && !typing && !$("view-detail").hidden && $("testSkipBtn")) {
        $("testSkipBtn").click();
      }
    });

    $("moodChips").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => {
        $("moodChips").querySelectorAll(".pill").forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        state.mood = b.dataset.mood;
        renderHome();
      };
    });

    $("todayFilter").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => { $("todayFilter").querySelectorAll(".pill").forEach(x => x.classList.remove("on")); b.classList.add("on"); state.todayFilter = b.dataset.f; renderToday(); };
    });
    $("recentFilter").querySelectorAll(".pill").forEach(b => {
      b.onclick = () => { $("recentFilter").querySelectorAll(".pill").forEach(x => x.classList.remove("on")); b.classList.add("on"); state.recentBadge = b.dataset.b; renderRecent(); };
    });

    $("genreType").onchange = async (e) => { state.genreType = e.target.value; await loadDiscover(false); renderGenres(); };
    $("genreLogic").onchange = async (e) => { state.genreLogic = e.target.value; await loadDiscover(false); renderGenres(); };
    $("genreSort").onchange = async (e) => { state.genreSort = e.target.value; await loadDiscover(false); renderGenres(); };
    $("genreYear").onchange = async (e) => { state.genreYear = e.target.value; await loadDiscover(false); renderGenres(); };
    $("genreMinVotes").onchange = async (e) => { state.genreMinVotes = Number(e.target.value || 0); await loadDiscover(false); renderGenres(); };
    $("hideQueuedChk").onchange = (e) => { window.CCWIStorage.setV2Prefs({ hideQueued: e.target.checked }); renderGenres(); };
    $("hideWatchedChk").onchange = (e) => { window.CCWIStorage.setV2Prefs({ hideWatched: e.target.checked }); renderGenres(); };
    $("loadMoreBtn").onclick = async () => { state.discoverBatch += 1; await loadDiscover(true); renderGenres(); };
    $("resetFiltersBtn").onclick = async () => {
      state.selectedGenres.clear();
      state.genreType = "all"; state.genreLogic = "or"; state.genreSort = "popularity.desc"; state.genreYear = ""; state.genreMinVotes = 0;
      $("genreType").value = "all"; $("genreLogic").value = "or"; $("genreSort").value = "popularity.desc"; $("genreYear").value = ""; $("genreMinVotes").value = "0";
      await loadDiscover(false);
      renderGenres();
    };

    ["wlTypeFilter", "wlTagFilter", "wlSort"].forEach(id => { $(id).onchange = renderWatchlist; });
    ["wdTypeFilter", "wdFlagFilter", "wdSort"].forEach(id => { $(id).onchange = renderWatched; });

    $("pickRewatchChk").checked = Boolean(window.CCWIStorage.getV2Prefs().allowRewatchPick);
    $("pickRewatchChk").onchange = (e) => window.CCWIStorage.setV2Prefs({ allowRewatchPick: e.target.checked });

    $("pickForUsBtn").onclick = () => {
      const typeF = $("wlTypeFilter").value;
      const allowRewatch = Boolean($("pickRewatchChk").checked);
      const wl = window.CCWIStorage.getWatchlist();
      const wd = window.CCWIStorage.getWatched();
      const seen = new Set();
      const pool = [...state.today, ...state.recent, ...state.upcoming, ...state.discover].filter(i => {
        const k = i.key || `${i.media_type}:${i.id}`;
        if (seen.has(k)) return false;
        seen.add(k);
        if (typeF !== "all" && i.media_type !== typeF) return false;
        if (wl[k]) return false;
        if (!allowRewatch && wd[k]) return false;
        if (allowRewatch && wd[k]?.flag === "dropped") return false;
        return true;
      });

      const banner = $("pickBanner");
      if (!pool.length) {
        banner.hidden = false;
        banner.textContent = "No outside-watchlist picks match your current filters.";
        return;
      }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      banner.hidden = false;
      banner.innerHTML = `
        <div><strong>Pick For Us (Outside Watchlist):</strong> <a href="#/${pick.media_type}/${pick.id}">${esc(pick.title)}</a> <span class="muted">(${esc(pick.media_type.toUpperCase())})</span></div>
        <div class="pills">
          <button type="button" class="btn-main" id="pickAddBtn">+ Watchlist</button>
          <a class="btn-soft" href="#/${pick.media_type}/${pick.id}">Open Page</a>
          <button type="button" class="btn-soft" id="rerollBtn">Spin Again</button>
        </div>
      `;
      $("pickAddBtn").onclick = () => {
        window.CCWIStorage.moveToWatchlist(pick);
        refreshAll();
        toast(`Added ${pick.title} to Watchlist`);
        $("pickForUsBtn").click();
      };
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
      } catch (err) { toast(`Import failed: ${err.message}`); }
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
      renderGrid("searchTitles", data.titles || [], { showCrossCheck: true, empty: "No matching titles." });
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
