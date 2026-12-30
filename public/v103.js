(() => {
  const $ = id => window.MediaSuiteDOM.byId(id);
  const esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const fmtBytes = b => {
    if (!b) return '0 B';
    const u = ['B','KB','MB','GB','TB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(i ? 1 : 0) + ' ' + u[i];
  };
  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  function toast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 3200);
  }

  const vState = {
    activeArrTab: null,
    sub: { sonarr: 'activity', radarr: 'activity', lidarr: 'activity' },
    dlFilter: 'all',
    data: { sonarr: null, radarr: null, lidarr: null, downloads: null },
    settings: null,
    currentMediaTab: 'movies'
  };

  function hideAllViews() {
    window.MediaSuiteDOM.queryAll('.panel-view').forEach(v => v.classList.add('hidden'));
    const ws = $('mainWorkspace');
    if (ws) ws.classList.add('hidden');
  }

  function showArrTab(name) {
    vState.activeArrTab = name;
    window.MediaSuiteDOM.queryAll('.tabbar .tab').forEach(b => b.classList.remove('active'));
    const btn = window.MediaSuiteDOM.query(`[data-arr-tab="${name}"]`);
    if (btn) btn.classList.add('active');
    hideAllViews();
    const map = { sonarr: 'viewSonarr', radarr: 'viewRadarr', lidarr: 'viewLidarr', downloads: 'viewDownloads' };
    const el = $(map[name]);
    if (el) el.classList.remove('hidden');
    if (name === 'sonarr') loadSonarr();
    else if (name === 'radarr') loadRadarr();
    else if (name === 'lidarr') loadLidarr();
    else if (name === 'downloads') loadDownloads();
  }

  // Clicking any regular media tab closes arr views
  window.MediaSuiteDOM.queryAll('.tabbar .tab[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      vState.activeArrTab = null;
      vState.currentMediaTab = btn.dataset.tab;
      window.MediaSuiteDOM.queryAll('.tabbar .tab-arr').forEach(b => b.classList.remove('active'));
      syncToolbarOutputMode();
    });
  });

  window.MediaSuiteDOM.queryAll('.tabbar .tab[data-arr-tab]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      showArrTab(btn.dataset.arrTab);
    }, true);
  });

  window.MediaSuiteV103HideViews = () => { vState.activeArrTab = null; hideAllViews(); window.MediaSuiteDOM.queryAll('.tabbar .tab-arr').forEach(b => b.classList.remove('active')); };

  // --- Per-Tab Output Mode in Workspace Toolbar ---
  function syncToolbarOutputMode() {
    const sel = $('selTabOutputMode');
    if (!sel || !vState.settings) return;
    sel.value = (vState.settings.outputMode && vState.settings.outputMode[vState.currentMediaTab]) || 'staging';
  }
  const selOut = $('selTabOutputMode');
  if (selOut) {
    selOut.addEventListener('change', async () => {
      const mode = selOut.value;
      try {
        const tab = vState.currentMediaTab;
        const updated = await api('/api/settings', { method: 'POST', body: { outputMode: { [tab]: mode } } });
        vState.settings = updated;
        const ids = { movies: 'setOutMovies', tv: 'setOutTv', anime: 'setOutAnime', animeMovies: 'setOutAnimeMovies', music: 'setOutMusic', comics: 'setOutComics' };
        const setting = Array.from(document.querySelectorAll('[id]')).find(e => e.id === ids[tab]);
        if (setting) { setting.value = mode; window.MediaSuiteProtection.forgetEdit(setting.id); }
        toast(`${vState.currentMediaTab}: output set to ${mode === 'library' ? 'Library' : 'Staging'}`);
      } catch (e) { toast(e.message); }
    });
  }

  // --- SONARR PAGE ---
  async function loadSonarr() {
    const body = $('sonarrBody');
    try {
      const d = await api('/api/arr/sonarr/overview');
      vState.data.sonarr = d;
      $('sonarrSub').textContent = `Connected · Sonarr v${d.version || ''} · ${d.seriesCount} series monitored`;
      renderSonarr();
    } catch (e) {
      $('sonarrSub').textContent = e.message;
      body.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }
  function renderSonarr() {
    const d = vState.data.sonarr;
    if (!d) return;
    const sub = vState.sub.sonarr;
    const body = $('sonarrBody');
    if (sub === 'activity') {
      const qRows = (d.queue || []).map(r => {
        const pct = r.size > 0 ? Math.round(((r.size - (r.sizeleft || 0)) / r.size) * 100) : 100;
        const series = (r.series && r.series.title) || r.title || '';
        const ep = r.episode ? `S${String(r.episode.seasonNumber).padStart(2,'0')}E${String(r.episode.episodeNumber).padStart(2,'0')} · ${r.episode.title || ''}` : '';
        return `<tr><td><strong>${esc(series)}</strong> ${esc(ep)}<div class="muted" style="font-size:11px">${esc(r.title || '')}</div></td>
          <td><div class="prog-wrap"><div class="prog-bar"><div class="prog-fill ${pct >= 100 ? 'done' : ''}" style="width:${pct}%"></div></div><span>${pct}%</span></div></td>
          <td><span class="badge-arr">${esc(r.trackedDownloadState || r.status || 'Queued')}</span></td>
          <td>${esc(r.timeleft || '—')}</td></tr>`;
      }).join('') || '<tr><td colspan="4" class="muted">Queue is empty</td></tr>';
      const att = (d.needsAttention || []).map(r =>
        `<div class="backup-row"><div><strong>${esc(r.title)}</strong><div class="muted">Unable to import — check in TV Series / Anime TV tab</div></div><span class="badge-arr badge-warn">Needs Attention</span></div>`
      ).join('') || '<div class="muted">No stuck imports.</div>';
      body.innerHTML = `<div class="arr-grid-2">
        <div class="arr-card"><h3>Queue &middot; Activity (${(d.queue||[]).length})</h3>
          <table class="arr-table"><thead><tr><th>Series / Episode</th><th>Progress</th><th>Status</th><th>Time Left</th></tr></thead><tbody>${qRows}</tbody></table>
        </div>
        <div class="arr-card"><h3>Needs Attention (${(d.needsAttention||[]).length})</h3>${att}</div>
      </div>`;
    } else if (sub === 'calendar') {
      const rows = (d.calendar || []).map(c =>
        `<tr><td>${esc((c.airDateUtc || c.airDate || '').slice(0,10))}</td><td><strong>${esc((c.series && c.series.title) || '')}</strong> · S${String(c.seasonNumber||0).padStart(2,'0')}E${String(c.episodeNumber||0).padStart(2,'0')}</td><td>${esc(c.title || '')}</td><td><span class="badge-arr ${c.hasFile ? 'badge-ok' : ''}">${c.hasFile ? 'Downloaded' : 'Monitored'}</span></td></tr>`
      ).join('') || '<tr><td colspan="4" class="muted">No upcoming episodes in the next 7 days.</td></tr>';
      body.innerHTML = `<div class="arr-card"><h3>Upcoming Episodes (Next 7 Days)</h3><table class="arr-table"><thead><tr><th>Date</th><th>Show</th><th>Episode</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (sub === 'library') {
      const cards = (d.library || []).slice(0, 60).map(s =>
        `<div class="lib-card"><strong>${esc(s.title)}</strong><span>${s.year || ''} · ${s.monitored ? 'Monitored' : 'Unmonitored'}</span></div>`
      ).join('') || '<div class="muted">No series in Sonarr.</div>';
      body.innerHTML = `<div class="arr-card"><h3>Library (${(d.library||[]).length} series)</h3><div class="lib-grid">${cards}</div></div>`;
    } else if (sub === 'add') {
      const rootOpts = (d.rootFolders || []).map(r => `<option value="${esc(r.path)}">${esc(r.path)}</option>`).join('');
      const profOpts = (d.qualityProfiles || []).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      body.innerHTML = `<div class="arr-card"><h3>Search &amp; Add a Series</h3>
        <div class="inline" style="margin-bottom:12px"><input type="text" id="sonarrSearchTerm" class="input" placeholder="Search for a TV or Anime show..." /><button class="btn btn-primary" id="btnSonarrSearch">Search</button></div>
        <div id="sonarrSearchResults" class="muted">Enter a show title to search Sonarr.</div>
      </div>`;
      $('btnSonarrSearch').onclick = async () => {
        const term = $('sonarrSearchTerm').value.trim();
        if (!term) return;
        const r = await api('/api/arr/sonarr/lookup?term=' + encodeURIComponent(term));
        $('sonarrSearchResults').innerHTML = (r.results || []).slice(0, 10).map((s, idx) => `
          <div class="backup-row" style="align-items:flex-start;flex-direction:column;gap:8px">
            <div><strong>${esc(s.title)}</strong> (${esc(s.year || '')}) <span class="muted">TVDB ${esc(s.tvdbId || '')}</span><div class="muted">${esc((s.overview||'').slice(0,140))}</div></div>
            <div class="inline">
              <select class="input input-sm" id="sRoot_${idx}">${rootOpts}</select>
              <select class="input input-sm" id="sProf_${idx}">${profOpts}</select>
              <button class="btn btn-success btn-sm" data-add-sonarr="${idx}">Add Series</button>
            </div>
          </div>`).join('') || '<div class="muted">No results.</div>';
        $('sonarrSearchResults').querySelectorAll('[data-add-sonarr]').forEach(b => {
          b.onclick = async () => {
            const i = Number(b.dataset.addSonarr);
            const item = r.results[i];
            try {
              await api('/api/arr/sonarr/add', { method: 'POST', body: { ...item, rootFolderPath: $('sRoot_' + i).value, qualityProfileId: Number($('sProf_' + i).value || 1), monitored: true, addOptions: { searchForMissingEpisodes: true } } });
              toast('Added ' + item.title + ' to Sonarr');
              loadSonarr();
            } catch (e) { toast(e.message); }
          };
        });
      };
    }
  }

  // --- RADARR PAGE ---
  async function loadRadarr() {
    const body = $('radarrBody');
    try {
      const d = await api('/api/arr/radarr/overview');
      vState.data.radarr = d;
      $('radarrSub').textContent = `Connected · Radarr v${d.version || ''} · ${d.movieCount} movies`;
      renderRadarr();
    } catch (e) {
      $('radarrSub').textContent = e.message;
      body.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }
  function renderRadarr() {
    const d = vState.data.radarr;
    if (!d) return;
    const sub = vState.sub.radarr;
    const body = $('radarrBody');
    if (sub === 'activity') {
      const qRows = (d.queue || []).map(r => {
        const pct = r.size > 0 ? Math.round(((r.size - (r.sizeleft || 0)) / r.size) * 100) : 100;
        const m = (r.movie && r.movie.title) || r.title || '';
        return `<tr><td><strong>${esc(m)}</strong><div class="muted" style="font-size:11px">${esc(r.title || '')}</div></td>
          <td><div class="prog-wrap"><div class="prog-bar"><div class="prog-fill ${pct >= 100 ? 'done' : ''}" style="width:${pct}%"></div></div><span>${pct}%</span></div></td>
          <td><span class="badge-arr">${esc(r.trackedDownloadState || r.status || 'Queued')}</span></td>
          <td>${esc(r.timeleft || '—')}</td></tr>`;
      }).join('') || '<tr><td colspan="4" class="muted">Queue is empty</td></tr>';
      body.innerHTML = `<div class="arr-card"><h3>Queue &middot; Activity (${(d.queue||[]).length})</h3><table class="arr-table"><thead><tr><th>Movie</th><th>Progress</th><th>Status</th><th>Time Left</th></tr></thead><tbody>${qRows}</tbody></table></div>`;
    } else if (sub === 'calendar') {
      const rows = (d.calendar || []).map(m =>
        `<tr><td>${esc((m.digitalRelease || m.inCinemas || '').slice(0,10))}</td><td><strong>${esc(m.title)}</strong> (${m.year || ''})</td><td><span class="badge-arr ${m.hasFile ? 'badge-ok' : ''}">${m.hasFile ? 'Downloaded' : 'Monitored'}</span></td></tr>`
      ).join('') || '<tr><td colspan="3" class="muted">No upcoming movies in the next 30 days.</td></tr>';
      body.innerHTML = `<div class="arr-card"><h3>Upcoming Movies</h3><table class="arr-table"><thead><tr><th>Date</th><th>Movie</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (sub === 'library') {
      const cards = (d.library || []).slice(0, 60).map(m =>
        `<div class="lib-card"><strong>${esc(m.title)}</strong><span>${m.year || ''} · ${m.hasFile ? 'Downloaded' : 'Missing'}</span></div>`
      ).join('') || '<div class="muted">No movies in Radarr.</div>';
      body.innerHTML = `<div class="arr-card"><h3>Library (${(d.library||[]).length} movies)</h3><div class="lib-grid">${cards}</div></div>`;
    } else if (sub === 'add') {
      const rootOpts = (d.rootFolders || []).map(r => `<option value="${esc(r.path)}">${esc(r.path)}</option>`).join('');
      const profOpts = (d.qualityProfiles || []).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      body.innerHTML = `<div class="arr-card"><h3>Search &amp; Add a Movie</h3>
        <div class="inline" style="margin-bottom:12px"><input type="text" id="radarrSearchTerm" class="input" placeholder="Search for a movie..." /><button class="btn btn-primary" id="btnRadarrSearch">Search</button></div>
        <div id="radarrSearchResults" class="muted">Enter a movie title to search Radarr (TMDB).</div>
      </div>`;
      $('btnRadarrSearch').onclick = async () => {
        const term = $('radarrSearchTerm').value.trim();
        if (!term) return;
        const r = await api('/api/arr/radarr/lookup?term=' + encodeURIComponent(term));
        $('radarrSearchResults').innerHTML = (r.results || []).slice(0, 10).map((m, idx) => `
          <div class="backup-row" style="align-items:flex-start;flex-direction:column;gap:8px">
            <div><strong>${esc(m.title)}</strong> (${esc(m.year || '')}) <span class="muted">TMDB ${esc(m.tmdbId || '')}</span><div class="muted">${esc((m.overview||'').slice(0,140))}</div></div>
            <div class="inline">
              <select class="input input-sm" id="rRoot_${idx}">${rootOpts}</select>
              <select class="input input-sm" id="rProf_${idx}">${profOpts}</select>
              <button class="btn btn-success btn-sm" data-add-radarr="${idx}">Add Movie</button>
            </div>
          </div>`).join('') || '<div class="muted">No results.</div>';
        $('radarrSearchResults').querySelectorAll('[data-add-radarr]').forEach(b => {
          b.onclick = async () => {
            const i = Number(b.dataset.addRadarr);
            const item = r.results[i];
            try {
              await api('/api/arr/radarr/add', { method: 'POST', body: { ...item, rootFolderPath: $('rRoot_' + i).value, qualityProfileId: Number($('rProf_' + i).value || 1), monitored: true, addOptions: { searchForMovie: true } } });
              toast('Added ' + item.title + ' to Radarr');
              loadRadarr();
            } catch (e) { toast(e.message); }
          };
        });
      };
    }
  }

  // --- LIDARR PAGE ---
  async function loadLidarr() {
    const body = $('lidarrBody');
    try {
      const d = await api('/api/arr/lidarr/overview');
      vState.data.lidarr = d;
      $('lidarrSub').textContent = `Connected · Lidarr v${d.version || ''} · ${d.artistCount} artists · MusicBrainz IDs available`;
      renderLidarr();
    } catch (e) {
      $('lidarrSub').textContent = e.message;
      body.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }
  function renderLidarr() {
    const d = vState.data.lidarr;
    if (!d) return;
    const sub = vState.sub.lidarr;
    const body = $('lidarrBody');
    if (sub === 'activity') {
      const qRows = (d.queue || []).map(r => {
        const pct = r.size > 0 ? Math.round(((r.size - (r.sizeleft || 0)) / r.size) * 100) : 100;
        return `<tr><td><strong>${esc(r.title || '')}</strong></td><td><div class="prog-wrap"><div class="prog-bar"><div class="prog-fill ${pct >= 100 ? 'done' : ''}" style="width:${pct}%"></div></div><span>${pct}%</span></div></td><td><span class="badge-arr">${esc(r.status || 'Queued')}</span></td></tr>`;
      }).join('') || '<tr><td colspan="3" class="muted">Queue is empty</td></tr>';
      body.innerHTML = `<div class="arr-card"><h3>Queue &middot; Activity (${(d.queue||[]).length})</h3><table class="arr-table"><thead><tr><th>Album / Release</th><th>Progress</th><th>Status</th></tr></thead><tbody>${qRows}</tbody></table></div>`;
    } else if (sub === 'calendar') {
      const rows = (d.calendar || []).map(a =>
        `<tr><td>${esc((a.releaseDate || '').slice(0,10))}</td><td><strong>${esc((a.artist && a.artist.artistName) || '')}</strong> · ${esc(a.title || '')}</td><td><span class="badge-arr">Monitored</span></td></tr>`
      ).join('') || '<tr><td colspan="3" class="muted">No upcoming albums in the next 30 days.</td></tr>';
      body.innerHTML = `<div class="arr-card"><h3>Upcoming Albums</h3><table class="arr-table"><thead><tr><th>Date</th><th>Artist / Album</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (sub === 'library') {
      const cards = (d.library || []).slice(0, 60).map(a =>
        `<div class="lib-card"><strong>${esc(a.artistName || a.name)}</strong><span>${a.monitored ? 'Monitored' : 'Unmonitored'}</span></div>`
      ).join('') || '<div class="muted">No artists in Lidarr.</div>';
      body.innerHTML = `<div class="arr-card"><h3>Library &middot; Artists (${(d.library||[]).length})</h3><div class="lib-grid">${cards}</div></div>`;
    } else if (sub === 'add') {
      const rootOpts = (d.rootFolders || []).map(r => `<option value="${esc(r.path)}">${esc(r.path)}</option>`).join('');
      const profOpts = (d.qualityProfiles || []).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      body.innerHTML = `<div class="arr-card"><h3>Search &amp; Add an Artist</h3>
        <div class="inline" style="margin-bottom:12px"><input type="text" id="lidarrSearchTerm" class="input" placeholder="Search for an artist..." /><button class="btn btn-primary" id="btnLidarrSearch">Search</button></div>
        <div id="lidarrSearchResults" class="muted">Enter an artist name to search Lidarr.</div>
      </div>`;
      $('btnLidarrSearch').onclick = async () => {
        const term = $('lidarrSearchTerm').value.trim();
        if (!term) return;
        const r = await api('/api/arr/lidarr/lookup?term=' + encodeURIComponent(term));
        $('lidarrSearchResults').innerHTML = (r.results || []).slice(0, 10).map((a, idx) => `
          <div class="backup-row">
            <div><strong>${esc(a.artistName || a.name)}</strong></div>
            <div class="inline">
              <select class="input input-sm" id="lRoot_${idx}">${rootOpts}</select>
              <select class="input input-sm" id="lProf_${idx}">${profOpts}</select>
              <button class="btn btn-success btn-sm" data-add-lidarr="${idx}">Add Artist</button>
            </div>
          </div>`).join('') || '<div class="muted">No results.</div>';
        $('lidarrSearchResults').querySelectorAll('[data-add-lidarr]').forEach(b => {
          b.onclick = async () => {
            const i = Number(b.dataset.addLidarr);
            const item = r.results[i];
            try {
              await api('/api/arr/lidarr/add', { method: 'POST', body: { ...item, rootFolderPath: $('lRoot_' + i).value, qualityProfileId: Number($('lProf_' + i).value || 1), metadataProfileId: 1, monitored: true } });
              toast('Added ' + (item.artistName || item.name) + ' to Lidarr');
              loadLidarr();
            } catch (e) { toast(e.message); }
          };
        });
      };
    }
  }

  // --- DOWNLOADS (DELUGE + PROWLARR) ---
  async function loadDownloads() {
    try {
      const d = await api('/api/deluge/torrents');
      vState.data.downloads = d;
      renderDownloads();
    } catch (e) {
      $('delugeSub').textContent = e.message;
      $('delugeTableWrap').innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }
  function renderDownloads() {
    const d = vState.data.downloads;
    if (!d) return;
    const all = d.torrents || [];
    const down = all.filter(t => !t.ready);
    const done = all.filter(t => t.ready);
    $('dlCntAll').textContent = all.length;
    $('dlCntDown').textContent = down.length;
    $('dlCntDone').textContent = done.length;
    $('delugeSub').textContent = `Connected · ${all.length} torrents · only completed or paused (100%) downloads are processed`;

    const shown = vState.dlFilter === 'downloading' ? down : vState.dlFilter === 'completed' ? done : all;
    const rows = shown.map(t => `<tr>
      <td><strong>${esc(t.name)}</strong><div class="muted" style="font-size:11px">${esc(t.mappedPath || t.rawPath || '')}</div></td>
      <td><span class="badge-arr">${esc(t.sourceApp || 'unmatched')}</span></td>
      <td><div class="prog-wrap"><div class="prog-bar"><div class="prog-fill ${t.ready ? 'done' : ''}" style="width:${t.progress}%"></div></div><span>${t.progress}%</span></div></td>
      <td><span class="badge-arr ${t.ready ? 'badge-ok' : 'badge-warn'}">${esc(t.state)}</span></td>
      <td>${fmtBytes(t.size)}</td>
      <td><span class="badge-arr ${t.ready ? 'badge-ok' : 'badge-warn'}">${esc(t.statusLabel)}</span></td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">No torrents match this filter.</td></tr>';
    $('delugeTableWrap').innerHTML = `<table class="arr-table"><thead><tr><th>Torrent Name</th><th>Source</th><th>Progress</th><th>State</th><th>Size</th><th>Media Suite</th></tr></thead><tbody>${rows}</tbody></table>`;

    // Prowlarr health card
    const pr = d.prowlarr;
    const openBtn = $('btnOpenProwlarr');
    if (pr && pr.ok) {
      if (openBtn && pr.url) openBtn.href = pr.url;
      const failList = (pr.failingIndexers || []).length
        ? '<div class="muted" style="margin-top:6px">Failing: ' + pr.failingIndexers.map(f => `<span class="badge-arr badge-err">${esc(f.name)}</span>`).join(' ') + '</div>'
        : '<div class="muted" style="margin-top:6px">All enabled search sites are healthy.</div>';
      $('prowlarrHealthBody').innerHTML = `<div><span class="badge-arr ${pr.failingIndexers.length ? 'badge-warn' : 'badge-ok'}">${pr.healthyIndexers} / ${pr.enabledIndexers} healthy</span> <span class="muted">Prowlarr v${esc(pr.version || '')}</span></div>${failList}`;
    } else if (pr && pr.error) {
      $('prowlarrHealthBody').innerHTML = `<span class="badge-arr badge-err">${esc(pr.error)}</span>`;
    }
  }

  // Sub-tab wiring
  ['sonarr', 'radarr', 'lidarr'].forEach(app => {
    window.MediaSuiteDOM.queryAll(`[data-${app}-sub]`).forEach(b => {
      b.addEventListener('click', () => {
        window.MediaSuiteDOM.queryAll(`[data-${app}-sub]`).forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        vState.sub[app] = b.dataset[app + 'Sub'];
        if (app === 'sonarr') renderSonarr();
        else if (app === 'radarr') renderRadarr();
        else renderLidarr();
      });
    });
  });
  $('btnSonarrRefresh')?.addEventListener('click', loadSonarr);
  $('btnRadarrRefresh')?.addEventListener('click', loadRadarr);
  $('btnLidarrRefresh')?.addEventListener('click', loadLidarr);
  $('btnDelugeRefresh')?.addEventListener('click', loadDownloads);
  window.MediaSuiteDOM.queryAll('[data-dl-filter]').forEach(b => {
    b.addEventListener('click', () => {
      window.MediaSuiteDOM.queryAll('[data-dl-filter]').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      vState.dlFilter = b.dataset.dlFilter;
      renderDownloads();
    });
  });

  // --- Settings v1.0.3 load & save ---
  function renderPathMappings(list) {
    const box = $('pathMappingsList');
    if (!box) return;
    box.innerHTML = (list || []).map((m, i) => `
      <div class="path-map-row" data-pm-row="${i}">
        <input type="text" class="input pm-from" value="${esc(m.from)}" placeholder="/data2" />
        <input type="text" class="input pm-to" value="${esc(m.to)}" placeholder="/media/Video Editing/Needs To Be Edited" />
        <button class="btn btn-ghost btn-sm pm-del" type="button">&times;</button>
      </div>`).join('');
    window.MediaSuiteDOM.queryAll('.pm-del', box).forEach(b => b.onclick = () => b.parentElement.remove());
  }
  $('btnAddPathMap')?.addEventListener('click', () => {
    const box = $('pathMappingsList');
    if (!box) return;
    const row = document.createElement('div');
    row.className = 'path-map-row';
    row.innerHTML = '<input type="text" class="input pm-from" placeholder="/remote" /><input type="text" class="input pm-to" placeholder="/media/local" /><button class="btn btn-ghost btn-sm pm-del" type="button">&times;</button>';
    window.MediaSuiteDOM.query('.pm-del', row).onclick = () => row.remove();
    box.appendChild(row);
  });

  function collectPathMappings() {
    const rows = [];
    window.MediaSuiteDOM.queryAll('#pathMappingsList .path-map-row').forEach(r => {
      const from = window.MediaSuiteDOM.query('.pm-from', r)?.value.trim();
      const to = window.MediaSuiteDOM.query('.pm-to', r)?.value.trim();
      if (from && to) rows.push({ from, to });
    });
    return rows;
  }

  async function loadV103Settings() {
    try {
      const s = await api('/api/settings');
      const edits = window.MediaSuiteProtection.captureEdits();
      vState.settings = s;
      const host = location.origin;
      if ($('whSonarr')) $('whSonarr').value = host + '/api/webhook/sonarr';
      if ($('whRadarr')) $('whRadarr').value = host + '/api/webhook/radarr';
      if ($('whLidarr')) $('whLidarr').value = host + '/api/webhook/lidarr';

      const arr = s.arr || {};
      if ($('setSonarrUrl')) $('setSonarrUrl').value = (arr.sonarr && arr.sonarr.url) || '';
      if ($('setSonarrKey')) $('setSonarrKey').value = (arr.sonarr && arr.sonarr.apiKey) || '';
      if ($('setRadarrUrl')) $('setRadarrUrl').value = (arr.radarr && arr.radarr.url) || '';
      if ($('setRadarrKey')) $('setRadarrKey').value = (arr.radarr && arr.radarr.apiKey) || '';
      if ($('setLidarrUrl')) $('setLidarrUrl').value = (arr.lidarr && arr.lidarr.url) || '';
      if ($('setLidarrKey')) $('setLidarrKey').value = (arr.lidarr && arr.lidarr.apiKey) || '';
      if ($('setProwlarrUrl')) $('setProwlarrUrl').value = (arr.prowlarr && arr.prowlarr.url) || '';
      if ($('setProwlarrKey')) $('setProwlarrKey').value = (arr.prowlarr && arr.prowlarr.apiKey) || '';

      const dl = s.deluge || {};
      if ($('setDelugeUrl')) $('setDelugeUrl').value = dl.url || '';
      if ($('setDelugePass')) $('setDelugePass').value = dl.password || '';
      if ($('setDelugeCompletedOnly')) $('setDelugeCompletedOnly').checked = dl.onlyProcessCompleted !== false;

      if ($('setWriteMetronInfo')) $('setWriteMetronInfo').checked = s.writeMetronInfo !== false;
      if ($('setGrayvenFallback')) $('setGrayvenFallback').checked = Boolean(s.grayvenFallback);

      renderPathMappings(s.pathMappings || []);

      const qp = s.qualityProtection || {};
      if ($('setQpEnabled')) $('setQpEnabled').checked = qp.enabled !== false;
      if ($('setQpHolding')) $('setQpHolding').value = qp.holdingDir || '';
      if ($('setQpRecycle')) $('setQpRecycle').value = qp.recycleDir || '';

      const om = s.outputMode || {};
      if ($('setOutMovies')) $('setOutMovies').value = om.movies || 'staging';
      if ($('setOutTv')) $('setOutTv').value = om.tv || 'staging';
      if ($('setOutAnime')) $('setOutAnime').value = om.anime || 'staging';
      if ($('setOutAnimeMovies')) $('setOutAnimeMovies').value = om.animeMovies || 'staging';
      if ($('setOutMusic')) $('setOutMusic').value = om.music || 'staging';
      if ($('setOutComics')) $('setOutComics').value = om.comics || 'staging';

      const b = s.backup || {};
      if ($('setBackupDir')) $('setBackupDir').value = b.dir || '/media/appdata/media-suite-backups';
      if ($('setBackupAuto')) $('setBackupAuto').checked = b.autoEnabled !== false;
      if ($('setBackupKeep')) $('setBackupKeep').value = b.keepDays !== undefined ? String(b.keepDays) : '7';
      if ($('setBackupKeys')) $('setBackupKeys').checked = b.includeApiKeys !== false;
      if ($('setBackupGcd')) $('setBackupGcd').checked = Boolean(b.includeGcdDb);

      syncTransferMode(s.mode);
      syncToolbarOutputMode();
      window.MediaSuiteProtection.record(s, 'connections');
      window.MediaSuiteProtection.restoreEdits(edits);
      loadBackups();
    } catch {
      window.MediaSuiteProtection.showLoadProblem();
    }
  }
  window.MediaSuiteReloadConnections = loadV103Settings;

  function gatherV103Patch() {
    const keepRaw = ($('setBackupKeep')?.value || '7').trim().toLowerCase();
    const keepDays = keepRaw === 'forever' ? 'forever' : Math.max(1, Number(keepRaw) || 7);
    return {
      arr: {
        sonarr: { url: $('setSonarrUrl')?.value.trim() || '', apiKey: $('setSonarrKey')?.value.trim() || '' },
        radarr: { url: $('setRadarrUrl')?.value.trim() || '', apiKey: $('setRadarrKey')?.value.trim() || '' },
        lidarr: { url: $('setLidarrUrl')?.value.trim() || '', apiKey: $('setLidarrKey')?.value.trim() || '' },
        prowlarr: { url: $('setProwlarrUrl')?.value.trim() || '', apiKey: $('setProwlarrKey')?.value.trim() || '' }
      },
      deluge: {
        url: $('setDelugeUrl')?.value.trim() || '',
        password: $('setDelugePass')?.value || '',
        onlyProcessCompleted: Boolean($('setDelugeCompletedOnly')?.checked)
      },
      writeMetronInfo: Boolean($('setWriteMetronInfo')?.checked),
      grayvenFallback: Boolean($('setGrayvenFallback')?.checked),
      pathMappings: collectPathMappings(),
      qualityProtection: {
        enabled: Boolean($('setQpEnabled')?.checked),
        holdingDir: $('setQpHolding')?.value.trim() || '',
        recycleDir: $('setQpRecycle')?.value.trim() || ''
      },
      outputMode: {
        movies: $('setOutMovies')?.value || 'staging',
        tv: $('setOutTv')?.value || 'staging',
        anime: $('setOutAnime')?.value || 'staging',
        animeMovies: $('setOutAnimeMovies')?.value || 'staging',
        music: $('setOutMusic')?.value || 'staging',
        comics: $('setOutComics')?.value || 'staging'
      },
      backup: {
        dir: $('setBackupDir')?.value.trim() || '/media/appdata/media-suite-backups',
        autoEnabled: Boolean($('setBackupAuto')?.checked),
        keepDays,
        includeApiKeys: Boolean($('setBackupKeys')?.checked),
        includeGcdDb: Boolean($('setBackupGcd')?.checked)
      }
    };
  }

  // Both Save Settings buttons use the single atomic save in app.js.
  window.MediaSuiteCollectV103Settings = gatherV103Patch;
  window.MediaSuiteSavedV103 = saved => {
    vState.settings = saved;
    syncToolbarOutputMode();
  };

  // All Test buttons, including Test All, use the same handler in app.js.
  window.MediaSuiteV103Settings = () => {
    const p = gatherV103Patch();
    return { arr: p.arr, deluge: p.deluge };
  };

  // Copy webhook URLs
  window.MediaSuiteDOM.queryAll('[data-copy]').forEach(b => {
    b.addEventListener('click', () => {
      const inp = $(b.dataset.copy);
      if (!inp) return;
      navigator.clipboard?.writeText(inp.value).then(() => toast('Copied webhook URL')).catch(() => { inp.select(); document.execCommand('copy'); toast('Copied'); });
    });
  });

  // Downloads mode radios stay in sync with Settings > File Operations & Cleanup
  function syncTransferMode(mode) {
    const selected = mode === 'hardlink' || mode === 'atomic' ? mode : 'move';
    if ($('dlModeMove')) $('dlModeMove').checked = selected === 'move';
    if ($('dlModeHardlink')) $('dlModeHardlink').checked = selected === 'hardlink';
    if ($('dlModeAtomic')) $('dlModeAtomic').checked = selected === 'atomic';
    if ($('setMode')) $('setMode').value = selected;
  }
  window.MediaSuiteSyncTransferMode = syncTransferMode;
  [$('dlModeMove'), $('dlModeHardlink'), $('dlModeAtomic')].forEach(el => {
    el?.addEventListener('change', async () => {
      if (!el.checked) return;
      try {
        await api('/api/settings', { method: 'POST', body: { mode: el.value } });
        if (window.MediaSuiteConnections) window.MediaSuiteConnections.refresh();
        syncTransferMode(el.value);
        toast('File handling mode: ' + (el.value === 'hardlink' ? 'Hardlink' : el.value === 'atomic' ? 'Legacy Atomic Move' : 'Safe Move'));
      } catch (e) { toast(e.message); }
    });
  });

  // --- Backup & Restore ---
  function backupRestoreMessage(text, error = false) {
    const box = document.getElementById('backupRestoreMessage');
    if (box) {
      box.textContent = text;
      box.className = 'test-result' + (error ? ' bad' : ' good');
    }
    toast(text);
  }

  async function restoreFrom(url, body) {
    try {
      const P = window.MediaSuiteProtection;
      const result = await P.post(url, body);
      if (!result.ok || !result.settings) throw new Error('Media Suite did not confirm the restore.');
      const saved = await P.get('/api/settings');
      const ignored = new Set(['settingsVersion', 'transferModeMigratedV103', 'clearedCredentials']);
      const expected = Object.fromEntries(Object.entries(result.settings).filter(([k]) => !ignored.has(k)));
      P.verifySaved(expected, saved);
      P.discardEdits();
      if (window.MediaSuiteReloadSettings) await window.MediaSuiteReloadSettings();
      await loadV103Settings();
      P.showSaveError('');
      if (window.MediaSuiteConnections) window.MediaSuiteConnections.refresh();
      P.refreshRecovery();
      backupRestoreMessage('Settings restored!');
    } catch (e) {
      backupRestoreMessage('Restore failed: ' + e.message, true);
    }
  }

  document.getElementById('btnUploadBackup').addEventListener('click', () => {
    const input = document.getElementById('backupUploadFile');
    input.value = '';
    input.click();
  });
  document.getElementById('backupUploadFile').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 30 * 1024 * 1024) throw new Error('The backup file is too large.');
      let backup;
      try { backup = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
      catch { throw new Error('Backup file is not valid JSON'); }
      if (!backup || typeof backup !== 'object' || backup.format !== 'media-suite-backup' || !backup.settings || typeof backup.settings !== 'object' || Array.isArray(backup.settings)) {
        throw new Error('Not a valid Media Suite backup file');
      }
      if (!confirm('Restore settings from ' + file.name + '?')) return;
      await restoreFrom('/api/backup/upload', { backup, filename: file.name });
    } catch (e) {
      backupRestoreMessage('Restore failed: ' + e.message, true);
    }
  });

  async function loadBackups() {
    const box = $('backupList');
    if (!box) return;
    try {
      const res = await api('/api/backup/list');
      const list = res.backups || [];
      box.innerHTML = list.length ? list.map(b => `
        <div class="backup-row">
          <div><strong>${esc(b.filename)}</strong><div class="muted">${fmtBytes(b.size)} · ${b.includeApiKeys ? 'Keys included' : 'Keys omitted'}</div></div>
          <button class="btn btn-secondary btn-sm" data-restore="${esc(b.filePath)}">Restore</button>
        </div>`).join('') : '<div class="hint">No backups yet in ' + esc(res.dir || '') + '.</div>';
      window.MediaSuiteDOM.queryAll('[data-restore]', box).forEach(btn => {
        btn.onclick = async () => {
          if (!confirm('Restore settings from ' + btn.dataset.restore + '?')) return;
          await restoreFrom('/api/backup/restore', { filePath: btn.dataset.restore });
        };
      });
    } catch {}
  }

  $('btnBackupNow')?.addEventListener('click', async () => {
    try {
      if (window.MediaSuiteProtection.canSave()) {
        const saved = await window.MediaSuiteSaveAllSettings();
        if (!saved) throw new Error('Backup was not created because the current settings could not be saved.');
      } else {
        toast('Settings have not loaded; backing up the saved settings only.');
      }
      const res = await api('/api/backup/now', { method: 'POST', body: {} });
      $('backupMsg').textContent = '✓ Saved ' + res.filename;
      toast('Backup created: ' + res.filename);
      loadBackups();
    } catch (e) {
      $('backupMsg').textContent = e.message;
      toast(e.message);
    }
  });
  $('btnBackupRefresh')?.addEventListener('click', loadBackups);

  loadV103Settings();
})();
