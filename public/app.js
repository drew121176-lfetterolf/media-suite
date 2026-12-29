(() => {
  const state = {
    tab: 'movies',
    filter: 'all',
    items: [],
    selectedId: null,
    settings: null,
    cbrFiles: [],
    browsePath: '/media'
  };

  const $ = id => document.getElementById(id);
  const esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const fmtBytes = b => {
    if (!b) return '0 B';
    const u = ['B','KB','MB','GB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(i ? 1 : 0) + ' ' + u[i];
  };

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 3200);
  }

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

  async function loadStatus() {
    try {
      const s = await api('/api/status');
      const g = s.gpuQueue || {};
      const pGpu = $('pillGpu');
      pGpu.textContent = 'GPU: ' + (g.state === 'idle' ? 'Idle' : g.state === 'quiet-hours' ? 'Plex Quiet-Hours' : g.state.toUpperCase() + ' active');
      pGpu.className = 'pill ' + (g.state === 'idle' ? 'ok' : g.state === 'quiet-hours' ? 'warn' : 'busy');

      const ol = s.connectivity && s.connectivity.ollama;
      const pOl = $('pillOllama');
      pOl.textContent = 'Ollama: ' + (ol && ol.ok ? (ol.model || 'Online') : 'Offline');
      pOl.className = 'pill ' + (ol && ol.ok ? 'ok' : 'warn');

      const wh = s.connectivity && s.connectivity.whisper;
      const pWh = $('pillWhisper');
      pWh.textContent = 'Whisper: ' + (wh && wh.ok ? 'Online' : 'Offline');
      pWh.className = 'pill ' + (wh && wh.ok ? 'ok' : 'warn');

      const gcd = s.gcd || {};
      const pGcd = $('pillGcd');
      pGcd.textContent = gcd.available ? `GCD: ${(gcd.seriesCount || 0).toLocaleString()} series` : 'GCD: Not mounted';
      pGcd.className = 'pill ' + (gcd.available ? 'ok' : '');
    } catch {}
  }

  async function loadSettings() {
    const s = await api('/api/settings');
    state.settings = s;
    $('chkSibling').checked = !!s.folderSiblingContext;
    $('chkAlbumLock').checked = !!s.folderAlbumLock;
    $('chkSeriesLock').checked = !!s.folderSeriesLock;
    $('chkBarcode').checked = s.comicBarcodeScan !== false;
    $('setOllamaUrl').value = s.ollamaUrl || '';
    $('setOllamaModel').value = s.ollamaModel || 'qwen2.5vl:3b';
    $('setWhisperUrl').value = s.whisperUrl || '';
    if ($('setOllamaNumCtx')) $('setOllamaNumCtx').value = s.ollamaNumCtx || '';
    $('setKeyTmdb').value = (s.apiKeys && s.apiKeys.tmdb) || '';
    $('setKeyTvdb').value = (s.apiKeys && s.apiKeys.tvdb) || '';
    $('setKeyAcoustid').value = (s.apiKeys && s.apiKeys.acoustid) || '';
    $('setKeyComicvine').value = (s.apiKeys && s.apiKeys.comicvine) || '';
    $('setPlexUrl').value = (s.plex && s.plex.url) || '';
    $('setPlexToken').value = (s.plex && s.plex.token) || '';
    $('setPlexVramGuard').checked = !!(s.plex && s.plex.vramGuard);
    $('setQuietEnabled').checked = !!(s.quietHours && s.quietHours.enabled);
    $('setQuietStart').value = (s.quietHours && s.quietHours.startHour) ?? 18;
    $('setQuietEnd').value = (s.quietHours && s.quietHours.endHour) ?? 23;
    $('setMode').value = s.mode || 'move';
    $('setCleanEmpty').checked = s.cleanupEmptyFolders !== false;
    $('setCleanJunk').checked = s.cleanupJunkFiles !== false;
    $('setWriteComicInfo').checked = s.writeComicInfo !== false;
    $('setDestMovies').value = (s.destinations && s.destinations.movies) || '/media/Movies';
    $('setTplMovies').value = (s.templates && s.templates.movies) || '';
    $('setDestTv').value = (s.destinations && s.destinations.tv) || '/media/TV';
    $('setTplTv').value = (s.templates && s.templates.tv) || '';
    $('setDestAnime').value = (s.destinations && s.destinations.anime) || '/media/Anime';
    $('setTplAnime').value = (s.templates && s.templates.anime) || '';
    $('setDestMusic').value = (s.destinations && s.destinations.music) || '/media/Music';
    $('setTplMusic').value = (s.templates && s.templates.music) || '';
    $('setDestComics').value = (s.destinations && s.destinations.comics) || '/media/Comics';
    $('setTplComics').value = (s.templates && s.templates.comics) || '';
  }

  function updateTabVisibility() {
    document.querySelectorAll('.tab-opt').forEach(el => {
      el.classList.toggle('hidden', el.dataset.for !== state.tab);
    });
  }

  function showView(viewName) {
    $('mainWorkspace').classList.toggle('hidden', viewName !== 'main');
    $('viewCbr').classList.toggle('hidden', viewName !== 'cbr');
    $('viewDuplicates').classList.toggle('hidden', viewName !== 'duplicates');
    $('viewUndo').classList.toggle('hidden', viewName !== 'undo');
    $('viewSettings').classList.toggle('hidden', viewName !== 'settings');
    if (viewName === 'undo') loadUndoHistory();
  }

  function renderItems() {
    const counts = { all: state.items.length, green: 0, yellow: 0, red: 0, ready: 0 };
    for (const it of state.items) {
      if (it.confidence === 'green') counts.green++;
      else if (it.confidence === 'yellow') counts.yellow++;
      else counts.red++;
      if (it.confidence === 'green' || it.approved) counts.ready++;
    }
    $('cntAll').textContent = counts.all;
    $('cntGreen').textContent = counts.green;
    $('cntYellow').textContent = counts.yellow;
    $('cntRed').textContent = counts.red;
    $('cntReady').textContent = counts.ready;

    const filtered = state.filter === 'all' ? state.items : state.items.filter(i => i.confidence === state.filter);
    const body = $('itemsBody');
    if (!filtered.length) {
      body.innerHTML = '<tr><td colspan="5" class="empty-state">No items match this filter.</td></tr>';
      renderPreview();
      return;
    }
    body.innerHTML = filtered.map(it => {
      const cand = (it.candidates && it.candidates[it.pickedIndex || 0]) || {};
      const chips = [];
      if (it.probe && it.probe.vf) chips.push(it.probe.vf);
      if (it.probe && it.probe.hdr) chips.push(it.probe.hdr);
      if (it.probe && it.probe.vc) chips.push(it.probe.vc);
      if (it.probe && it.probe.ac) chips.push(it.probe.ac);
      if (it.probe && it.probe.audioTag) chips.push(it.probe.audioTag.trim());
      if (it.sidecars && it.sidecars.length) chips.push(`+${it.sidecars.length} sidecar`);
      if (it.parsed && it.parsed.formatFlags && it.parsed.formatFlags.isAnnual) chips.push('Annual');
      if (it.parsed && it.parsed.formatFlags && it.parsed.formatFlags.isTpb) chips.push('TPB');
      if (!chips.length && it.probe && it.probe.size) chips.push(fmtBytes(it.probe.size));

      return `<tr data-id="${esc(it.id)}" class="${state.selectedId === it.id ? 'selected' : ''}">
        <td><span class="dot dot-${esc(it.confidence)}" title="${esc(it.confidence)}"></span></td>
        <td><strong>${esc(it.filename)}</strong></td>
        <td>
          <div>${esc(cand.label || cand.title || cand.series || 'Unmatched')}</div>
          <div class="dest-path">&rarr; ${esc(it.destPath)}</div>
        </td>
        <td>${chips.map(c => `<span class="chip">${esc(c)}</span>`).join('')}</td>
        <td><button class="btn btn-sm btn-secondary" data-deep="${esc(it.id)}">Deep Sample</button></td>
      </tr>`;
    }).join('');
    renderPreview();
  }

  function renderPreview() {
    const box = $('previewBody');
    const it = state.items.find(x => x.id === state.selectedId) || state.items[0];
    if (!it) {
      box.innerHTML = '<div class="empty-state">Click any scanned item to inspect artwork, metadata, and Top-5 database candidates.</div>';
      return;
    }
    state.selectedId = it.id;
    const picked = (it.candidates && it.candidates[it.pickedIndex || 0]) || {};
    const artUrl = picked.posterUrl || (it.tab === 'comics' ? '/api/artwork?path=' + encodeURIComponent(it.srcPath) : '');

    const candsHtml = (it.candidates || []).slice(0, 5).map((c, idx) => {
      const isPicked = idx === (it.pickedIndex || 0);
      return `<div class="cand-card ${isPicked ? 'picked' : ''}" data-override-item="${esc(it.id)}" data-override-idx="${idx}">
        <div class="cand-head">
          <span>#${idx + 1} ${esc(c.label || c.title || c.series)}</span>
          ${isPicked ? '<span class="cand-badge">' + (it.manualOverride ? 'Selected' : 'Ollama Pick') + '</span>' : '<span class="muted">Click to override</span>'}
        </div>
        <div class="cand-sub">${esc(c.source || '')} ${c.year || c.date ? '· ' + esc(c.year || c.date) : ''} ${c.score ? '· ' + c.score + '%' : ''}</div>
        ${c.subtitle ? `<div class="cand-sub">${esc(c.subtitle)}</div>` : ''}
      </div>`;
    }).join('');

    box.innerHTML = `
      <div class="art-box" id="artBox">
        ${artUrl ? `<img src="${esc(artUrl)}" alt="Artwork" onerror="this.parentElement.innerHTML='<div class=art-placeholder>No preview artwork</div>'" />` : '<div class="art-placeholder">No artwork loaded — click Deep Sample or add API key</div>'}
      </div>
      <div class="reason-box">
        <strong>${it.usedOllama ? 'Ollama Vision / AI Pick:' : 'Match Reason:'}</strong> ${esc(it.ollamaReason || 'Top database candidate')}
      </div>
      <div style="margin-bottom:10px">
        <div class="muted" style="margin-bottom:4px">Proposed Destination</div>
        <div class="dest-path">${esc(it.destPath)}</div>
      </div>
      ${it.sidecars && it.sidecars.length ? `<div style="margin-bottom:10px"><span class="muted">Traveling Sidecars:</span> ${it.sidecars.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
      ${it.transcript ? `<div style="margin-bottom:10px"><span class="muted">Whisper Transcript:</span> <div class="cand-sub">"${esc(it.transcript)}"</div></div>` : ''}
      <div style="font-weight:700; margin: 10px 0 6px;">Top-5 Database Candidates (1-Click Override)</div>
      <div class="cand-list">${candsHtml}</div>
    `;
  }

  // Event bindings
  $('tabbar').addEventListener('click', e => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.tab = btn.dataset.tab;
    showView('main');
    updateTabVisibility();
    if (state.settings && state.settings.destinations && state.settings.destinations[state.tab]) {
      $('scanPath').value = state.settings.destinations[state.tab];
    }
  });

  document.querySelectorAll('[data-view]').forEach(btn => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });
  document.querySelectorAll('[data-close-view]').forEach(btn => {
    btn.addEventListener('click', () => showView('main'));
  });

  $('confidenceFilters').addEventListener('click', e => {
    const pill = e.target.closest('.filter-pill');
    if (!pill) return;
    document.querySelectorAll('.filter-pill').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    state.filter = pill.dataset.filter;
    renderItems();
  });

  document.querySelectorAll('.size-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.size-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const pane = $('previewPane');
      pane.classList.remove('size-md', 'size-lg', 'size-xl');
      pane.classList.add(btn.dataset.size);
    });
  });

  $('btnScan').addEventListener('click', async () => {
    try {
      $('btnScan').textContent = 'Scanning...';
      const data = await api('/api/scan', { method: 'POST', body: { tab: state.tab, path: $('scanPath').value.trim() } });
      state.items = data.items || [];
      state.selectedId = state.items[0] ? state.items[0].id : null;
      renderItems();
      toast(`Scanned ${state.items.length} ${state.tab} item(s)`);
    } catch (err) {
      toast('Scan error: ' + err.message);
    } finally {
      $('btnScan').textContent = 'Scan Folder';
    }
  });

  $('itemsBody').addEventListener('click', async e => {
    const deepBtn = e.target.closest('[data-deep]');
    if (deepBtn) {
      e.stopPropagation();
      const id = deepBtn.dataset.deep;
      deepBtn.textContent = 'Sampling...';
      try {
        const res = await api('/api/deep-sample', { method: 'POST', body: { itemId: id } });
        state.items = state.items.map(x => x.id === id ? res.item : x);
        state.selectedId = id;
        renderItems();
        toast('Deep Sample complete');
      } catch (err) {
        toast('Deep Sample: ' + err.message);
      } finally {
        deepBtn.textContent = 'Deep Sample';
      }
      return;
    }
    const row = e.target.closest('tr[data-id]');
    if (row) {
      state.selectedId = row.dataset.id;
      renderItems();
    }
  });

  $('previewBody').addEventListener('click', async e => {
    const card = e.target.closest('[data-override-item]');
    if (card) {
      const itemId = card.dataset.overrideItem;
      const candidateIndex = Number(card.dataset.overrideIdx);
      try {
        const res = await api('/api/override', { method: 'POST', body: { itemId, candidateIndex } });
        state.items = state.items.map(x => x.id === itemId ? res.item : x);
        renderItems();
        toast('Candidate overridden — destination updated');
      } catch (err) {
        toast('Override error: ' + err.message);
      }
      return;
    }
    const img = e.target.closest('#artBox img');
    if (img) {
      $('lightboxImg').src = img.src;
      $('lightbox').classList.remove('hidden');
    }
  });

  $('lightbox').addEventListener('click', () => $('lightbox').classList.add('hidden'));

  $('btnApplyReady').addEventListener('click', async () => {
    const readyIds = state.items.filter(i => i.confidence === 'green' || i.approved).map(i => i.id);
    if (!readyIds.length) return toast('No Green/approved items ready to move.');
    try {
      const res = await api('/api/apply', { method: 'POST', body: { tab: state.tab, itemIds: readyIds } });
      toast(`Applied ${res.applied} item(s) — Undo batch ${res.batchId}`);
    } catch (err) {
      toast('Apply error: ' + err.message);
    }
  });

  // CBR -> CBZ Converter
  $('btnCbrScan').addEventListener('click', async () => {
    try {
      const res = await api('/api/cbr/scan', { method: 'POST', body: { path: $('cbrPath').value.trim() } });
      state.cbrFiles = res.files || [];
      $('cbrCount').textContent = state.cbrFiles.length;
      const body = $('cbrBody');
      if (!state.cbrFiles.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty-state">No .cbr files found in this folder.</td></tr>';
        return;
      }
      body.innerHTML = state.cbrFiles.map(f => `<tr>
        <td><strong>${esc(f.name)}</strong></td>
        <td>${fmtBytes(f.size)}</td>
        <td><span class="chip">${f.misnamedZip ? 'Misnamed ZIP (instant swap)' : 'RAR/RAR5 Archive'}</span></td>
        <td class="dest-path">${esc(f.targetPath)}</td>
        <td>Pending</td>
      </tr>`).join('');
    } catch (err) {
      toast('CBR scan error: ' + err.message);
    }
  });

  $('btnCbrConvert').addEventListener('click', async () => {
    if (!state.cbrFiles.length) return toast('Scan for .cbr files first.');
    const banner = $('cbrStatus');
    banner.classList.remove('hidden');
    banner.textContent = `Converting ${state.cbrFiles.length} .cbr file(s) across parallel CPU workers...`;
    try {
      const res = await api('/api/cbr/convert', {
        method: 'POST',
        body: { files: state.cbrFiles.map(f => f.path), backupMode: $('cbrBackupMode').value, sync: true }
      });
      const r = res.result || {};
      banner.textContent = `Done! Converted: ${r.converted || 0} | Failed: ${r.failed || 0} (ZIP integrity & exact page count verified)`;
      toast('CBR to CBZ batch complete');
    } catch (err) {
      banner.textContent = 'Error: ' + err.message;
    }
  });

  // Duplicates
  $('btnDupScan').addEventListener('click', async () => {
    try {
      const res = await api('/api/duplicates/scan', { method: 'POST', body: { tab: $('dupTab').value, path: $('dupPath').value.trim() } });
      const list = $('dupList');
      if (!res.groups || !res.groups.length) {
        list.innerHTML = '<div class="empty-state">No duplicates found.</div>';
        return;
      }
      list.innerHTML = res.groups.map(g => `<div class="dup-group">
        <strong>${esc(g.key)}</strong> (${g.count} copies)
        <table class="items-table" style="margin-top:6px">
          ${g.items.map(it => `<tr>
            <td>${esc(it.name)}</td>
            <td>${fmtBytes(it.size)}</td>
            <td>${esc([it.vf, it.hdr, it.vc, it.ac, it.ext].filter(Boolean).join(' · '))}</td>
            <td>${it.recommendedKeep ? '<span class="cand-badge">Recommended Keep</span>' : `<button class="btn btn-sm btn-danger" data-del-dup="${esc(it.path)}">Delete Copy</button>`}</td>
          </tr>`).join('')}
        </table>
      </div>`).join('');
    } catch (err) {
      toast('Duplicate scan error: ' + err.message);
    }
  });

  $('dupList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-del-dup]');
    if (!btn) return;
    await api('/api/duplicates/delete', { method: 'POST', body: { paths: [btn.dataset.delDup] } });
    btn.closest('tr').remove();
    toast('Deleted lower-quality duplicate');
  });

  // Undo History
  async function loadUndoHistory() {
    const res = await api('/api/undo');
    const list = $('undoList');
    if (!res.batches || !res.batches.length) {
      list.innerHTML = '<div class="empty-state">No rename batches recorded yet.</div>';
      return;
    }
    list.innerHTML = res.batches.map(b => `<div class="undo-item">
      <div class="cand-head">
        <span><strong>${esc(b.summary)}</strong> · ${new Date(b.createdAt).toLocaleString()}</span>
        ${b.undone ? '<span class="muted">Undone</span>' : `<button class="btn btn-sm btn-secondary" data-undo="${esc(b.batchId)}">Undo Batch</button>`}
      </div>
    </div>`).join('');
  }

  $('undoList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-undo]');
    if (!btn) return;
    const res = await api('/api/undo/' + encodeURIComponent(btn.dataset.undo), { method: 'POST' });
    toast(`Restored ${res.restored} file(s)`);
    loadUndoHistory();
  });

  // Settings save
  $('btnSaveSettings').addEventListener('click', async () => {
    const patch = {
      ollamaUrl: $('setOllamaUrl').value.trim(),
      ollamaModel: $('setOllamaModel').value.trim(),
      whisperUrl: $('setWhisperUrl').value.trim(),
      ollamaNumCtx: $('setOllamaNumCtx') ? $('setOllamaNumCtx').value.trim() : '',
      apiKeys: {
        tmdb: $('setKeyTmdb').value.trim(),
        tvdb: $('setKeyTvdb').value.trim(),
        acoustid: $('setKeyAcoustid').value.trim(),
        comicvine: $('setKeyComicvine').value.trim()
      },
      plex: {
        url: $('setPlexUrl').value.trim(),
        token: $('setPlexToken').value.trim(),
        vramGuard: $('setPlexVramGuard').checked
      },
      quietHours: {
        enabled: $('setQuietEnabled').checked,
        startHour: Number($('setQuietStart').value),
        endHour: Number($('setQuietEnd').value)
      },
      mode: $('setMode').value,
      cleanupEmptyFolders: $('setCleanEmpty').checked,
      cleanupJunkFiles: $('setCleanJunk').checked,
      writeComicInfo: $('setWriteComicInfo').checked,
      folderSiblingContext: $('chkSibling').checked,
      folderAlbumLock: $('chkAlbumLock').checked,
      folderSeriesLock: $('chkSeriesLock').checked,
      comicBarcodeScan: $('chkBarcode').checked,
      destinations: {
        movies: $('setDestMovies').value.trim(),
        tv: $('setDestTv').value.trim(),
        anime: $('setDestAnime').value.trim(),
        music: $('setDestMusic').value.trim(),
        comics: $('setDestComics').value.trim()
      },
      templates: {
        movies: $('setTplMovies').value.trim(),
        tv: $('setTplTv').value.trim(),
        anime: $('setTplAnime').value.trim(),
        music: $('setTplMusic').value.trim(),
        comics: $('setTplComics').value.trim()
      }
    };
    state.settings = await api('/api/settings', { method: 'POST', body: patch });
    toast('Settings saved');
    loadStatus();
  });

  // Quick toggle sync
  ['chkSibling', 'chkAlbumLock', 'chkSeriesLock', 'chkBarcode'].forEach(id => {
    $(id).addEventListener('change', async () => {
      await api('/api/settings', {
        method: 'POST',
        body: {
          folderSiblingContext: $('chkSibling').checked,
          folderAlbumLock: $('chkAlbumLock').checked,
          folderSeriesLock: $('chkSeriesLock').checked,
          comicBarcodeScan: $('chkBarcode').checked
        }
      });
    });
  });

  // Browse modal
  async function openBrowse(p) {
    const res = await api('/api/browse?path=' + encodeURIComponent(p));
    state.browsePath = res.path;
    $('browseCurrent').textContent = res.path;
    $('browseList').innerHTML = `<div class="browse-item" data-dir="${esc(res.parent)}">.. (Parent)</div>` +
      res.dirs.map(d => `<div class="browse-item" data-dir="${esc(d.path)}">${esc(d.name)}/</div>`).join('');
    $('browseModal').classList.remove('hidden');
  }
  $('btnBrowse').addEventListener('click', () => openBrowse($('scanPath').value.trim() || '/media'));
  $('btnCloseBrowse').addEventListener('click', () => $('browseModal').classList.add('hidden'));
  $('browseList').addEventListener('click', e => {
    const el = e.target.closest('[data-dir]');
    if (el) openBrowse(el.dataset.dir);
  });
  $('btnSelectBrowse').addEventListener('click', () => {
    $('scanPath').value = state.browsePath;
    $('browseModal').classList.add('hidden');
  });

  // Init
  updateTabVisibility();
  loadSettings().then(loadStatus);
  setInterval(loadStatus, 15000);
})();
