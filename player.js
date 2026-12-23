window.CCWIPlayer = (function () {
  const OVERRIDE_KEY = "ccwi_v3_watch_site_override";
  const FLAGGED_KEY = "ccwi_v3_flagged_servers";
  const TITLE_SERVER_KEY = "ccwi_v3_title_servers";

  const PROVIDER_META = {
    verifiedPaths: false,
    note: "Embed domains and paths rotate frequently; use Test / Skip (S) or watchSiteInput override."
  };

  const SERVERS = [
    { id: "vidfast", label: "VidFast", tier: "primary", movie: "https://vidfast.pro/movie/{tmdbId}", tv: "https://vidfast.pro/tv/{tmdbId}/{season}/{ep}" },
    { id: "vidlink", label: "VidLink", tier: "primary", movie: "https://vidlink.pro/movie/{tmdbId}", tv: "https://vidlink.pro/tv/{tmdbId}/{season}/{ep}" },
    { id: "vidsrc-cc", label: "VidSrc (cc)", tier: "primary", movie: "https://vidsrc.cc/v2/embed/movie/{tmdbId}", tv: "https://vidsrc.cc/v2/embed/tv/{tmdbId}/{season}/{ep}" },
    { id: "vidsrc-pm", label: "VidSrc (pm)", tier: "primary", movie: "https://vidsrc.pm/embed/movie/{tmdbId}", tv: "https://vidsrc.pm/embed/tv/{tmdbId}/{season}/{ep}" },
    { id: "vidsrc-to", label: "VidSrc (to)", tier: "primary", movie: "https://vidsrc.to/embed/movie/{tmdbId}", tv: "https://vidsrc.to/embed/tv/{tmdbId}/{season}/{ep}" },
    { id: "2embed", label: "2Embed", tier: "primary", movie: "https://www.2embed.cc/embed/{tmdbId}", tv: "https://www.2embed.cc/embedtv/{tmdbId}&s={season}&e={ep}" },
    { id: "superembed-vip", label: "SuperEmbed (vip)", tier: "secondary", movie: "https://multiembed.mov/directvideo.php?video_id={tmdbId}&tmdb=1", tv: "https://multiembed.mov/directvideo.php?video_id={tmdbId}&tmdb=1&s={season}&e={ep}" },
    { id: "superembed-main", label: "SuperEmbed", tier: "secondary", movie: "https://superembed.stream/embed/movie/{tmdbId}", tv: "https://superembed.stream/embed/tv/{tmdbId}/{season}/{ep}" },
    { id: "autoembed-co", label: "AutoEmbed (co)", tier: "secondary", movie: "https://player.autoembed.cc/embed/movie/{tmdbId}", tv: "https://player.autoembed.cc/embed/tv/{tmdbId}/{season}/{ep}" },
    { id: "autoembed-cc", label: "AutoEmbed (cc)", tier: "secondary", movie: "https://autoembed.cc/embed/movie/{tmdbId}", tv: "https://autoembed.cc/embed/tv/{tmdbId}/{season}/{ep}" },
    { id: "smashy-stream", label: "smashy.stream", tier: "experimental", movie: "https://smashy.stream/movie/{tmdbId}", tv: "https://smashy.stream/tv/{tmdbId}/{season}/{ep}" },
    { id: "smashystream-com", label: "smashystream.com", tier: "experimental", movie: "https://player.smashystream.com/movie/{tmdbId}", tv: "https://player.smashystream.com/tv/{tmdbId}?s={season}&e={ep}" },
    { id: "moviesapi-club", label: "moviesapi.club", tier: "experimental", movie: "https://moviesapi.club/movie/{tmdbId}", tv: "https://moviesapi.club/tv/{tmdbId}-{season}-{ep}" },
    { id: "embed-su", label: "embed.su", tier: "experimental", movie: "https://embed.su/embed/movie/{tmdbId}", tv: "https://embed.su/embed/tv/{tmdbId}/{season}/{ep}" },
    { id: "vidsrc-icu", label: "vidsrc.icu (legacy)", tier: "experimental", movie: "https://vidsrc.icu/embed/movie/{tmdbId}", tv: "https://vidsrc.icu/embed/tv/{tmdbId}/{season}/{ep}" }
  ];

  function getWatchSiteOverride() {
    try { return (localStorage.getItem(OVERRIDE_KEY) || "").trim(); } catch (_) { return ""; }
  }

  function setWatchSiteOverride(value) {
    const clean = String(value || "").trim();
    try {
      if (clean) localStorage.setItem(OVERRIDE_KEY, clean);
      else localStorage.removeItem(OVERRIDE_KEY);
    } catch (_) {}
    return clean;
  }

  function getFlaggedServers() {
    try {
      const parsed = JSON.parse(localStorage.getItem(FLAGGED_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) { return []; }
  }

  function flagServer(serverId) {
    const next = Array.from(new Set([...getFlaggedServers(), serverId]));
    try { localStorage.setItem(FLAGGED_KEY, JSON.stringify(next)); } catch (_) {}
    return next;
  }

  function clearFlaggedServers() {
    try { localStorage.removeItem(FLAGGED_KEY); } catch (_) {}
  }

  function getTitleServerId(titleKey) {
    try {
      const map = JSON.parse(localStorage.getItem(TITLE_SERVER_KEY) || "{}");
      return map[titleKey] || SERVERS[0].id;
    } catch (_) { return SERVERS[0].id; }
  }

  function setTitleServerId(titleKey, serverId) {
    try {
      const map = JSON.parse(localStorage.getItem(TITLE_SERVER_KEY) || "{}");
      map[titleKey] = serverId;
      localStorage.setItem(TITLE_SERVER_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function substituteTokens(template, tokens) {
    return String(template || "")
      .replace(/\{tmdbId\}/g, encodeURIComponent(String(tokens.tmdbId)))
      .replace(/\{season\}/g, encodeURIComponent(String(tokens.season ?? 1)))
      .replace(/\{ep\}/g, encodeURIComponent(String(tokens.ep ?? 1)));
  }

  function applyManualOverride(baseUrl, overrideValue, mediaType, tokens) {
    if (!overrideValue) return baseUrl;
    if (overrideValue.includes("{tmdbId}")) return substituteTokens(overrideValue, tokens);
    const normalized = /^https?:\/\//i.test(overrideValue)
      ? overrideValue.replace(/\/+$/, "")
      : `https://${overrideValue.replace(/^\/+|\/+$/g, "")}`;
    try {
      const target = new URL(baseUrl);
      const replacement = new URL(normalized);
      target.protocol = replacement.protocol;
      target.host = replacement.host;
      if (replacement.pathname && replacement.pathname !== "/") {
        const prefix = replacement.pathname.replace(/\/+$/, "");
        target.pathname = mediaType === "tv"
          ? `${prefix}/tv/${tokens.tmdbId}/${tokens.season}/${tokens.ep}`
          : `${prefix}/movie/${tokens.tmdbId}`;
      }
      return target.toString();
    } catch (_) {
      return baseUrl;
    }
  }

  function buildEmbedUrl(server, { mediaType, tmdbId, season = 1, ep = 1, override }) {
    const rawTemplate = mediaType === "tv" ? server.tv : server.movie;
    const substituted = substituteTokens(rawTemplate, { tmdbId, season, ep });
    const activeOverride = override !== undefined ? override : getWatchSiteOverride();
    return applyManualOverride(substituted, activeOverride, mediaType, { tmdbId, season, ep });
  }

  return {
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
  };
})();
