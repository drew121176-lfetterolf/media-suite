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

  const $ = id => window.MediaSuiteDOM.byId(id);
  const esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const fmtBytes = b => {
    if (!b) return '0 B';
    const u = ['B','KB','MB','GB'];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(i ? 1 : 0) + ' ' + u[i];
  };

  let toastTimer;
  function toast(msg, ms = 3200) {
    const t = $('toast');
    const failed = /^Settings save failed:/.test(msg);
    t.style.background = failed ? '#ef4444' : '';
    t.style.color = failed ? '#ffffff' : '';
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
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
      state.docker = s.docker;
      svcPill('pillOllama', 'Ollama', ol, 'ollama', (ol && ol.model) || 'Online');
      const wh = s.connectivity && s.connectivity.whisper;
      svcPill('pillWhisper', 'Whisper', wh, 'whisper', 'Online');
      if (s.docker) { $('dockerMsg').textContent = s.docker.message; $('dockerMsg').className = 'test-result ' + (s.docker.available ? 'good' : 'warn-token'); }

      const gcd = s.gcd || {};
      const pGcd = $('pillGcd');
      pGcd.textContent = gcd.statusText || 'GCD: Not mounted';
      pGcd.title = gcd.name || '';
      pGcd.className = 'pill ' + (gcd.available ? 'ok' : '');
    } catch {}
  }

  async function loadSettings() {
    let s;
    try {
      s = await api('/api/settings');
    } catch (err) {
      window.MediaSuiteProtection.showLoadProblem();
      throw err;
    }
    const edits = window.MediaSuiteProtection.captureEdits();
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
    $('setMode').value = s.mode === 'hardlink' || s.mode === 'atomic' ? s.mode : 'move';
    if (window.MediaSuiteSyncTransferMode) window.MediaSuiteSyncTransferMode($('setMode').value);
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
    fillExtra(s);
    window.MediaSuiteProtection.record(s, 'main');
    window.MediaSuiteProtection.restoreEdits(edits);
  }

  function updateTabVisibility() {
    window.MediaSuiteDOM.queryAll('.tab-opt').forEach(el => {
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
    if (viewName === 'settings') { loadGcd(); loadRules(); window.MediaSuiteProtection.refreshRecovery(); }
  }
  window.MediaSuiteShowView = showView;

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
          ${it.mismatch && !it.manualOverride ? `<div class="warn-token">⚠ ${esc(it.mismatch)}</div>` : ''}
          ${it.learned && !it.manualOverride ? `<div class="learned-note">${esc(it.ollamaReason)}</div>` : ''}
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
      ${editForm(it, picked)}
      <div style="font-weight:700; margin: 10px 0 6px;">Top-5 Database Candidates (1-Click Override)</div>
      <div class="cand-list">${candsHtml}</div>
    `;
  }

  // Event bindings
  $('tabbar').addEventListener('click', e => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    window.MediaSuiteDOM.queryAll('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.tab = btn.dataset.tab;
    showView('main');
    updateTabVisibility();
    if (state.settings && state.settings.destinations && state.settings.destinations[state.tab]) {
      $('scanPath').value = state.settings.destinations[state.tab];
    }
  });

  window.MediaSuiteDOM.queryAll('[data-view]').forEach(btn => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });
  window.MediaSuiteDOM.queryAll('[data-close-view]').forEach(btn => {
    btn.addEventListener('click', () => showView('main'));
  });

  $('confidenceFilters').addEventListener('click', e => {
    const pill = e.target.closest('.filter-pill');
    if (!pill) return;
    window.MediaSuiteDOM.queryAll('.filter-pill').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    state.filter = pill.dataset.filter;
    renderItems();
  });

  window.MediaSuiteDOM.queryAll('.size-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      window.MediaSuiteDOM.queryAll('.size-btn').forEach(b => b.classList.remove('active'));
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
        toast(res.rule ? 'Match changed. Media Suite will remember this fix.' : 'Candidate overridden — destination updated');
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

  function showApplyResults(res) {
    let panel = document.getElementById('applyResults');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'applyResults';
      panel.setAttribute('role', 'status');
      const workspace = document.getElementById('mainWorkspace');
      const split = workspace && workspace.querySelector('.split-pane');
      if (split) split.parentNode.insertBefore(panel, split);
      else if (workspace) workspace.appendChild(panel);
      else { toast('Apply error: could not display details.'); return; }
    }
    panel.textContent = '';
    const errors = Array.isArray(res.errors) ? res.errors : [];
    panel.classList.toggle('hidden', errors.length === 0);
    if (!errors.length) return;
    panel.style.cssText = 'margin:12px 0;padding:12px 16px;border:1px solid #ef4444;border-radius:8px;overflow-wrap:anywhere;';
    const title = document.createElement('strong');
    title.textContent = 'Applied ' + (res.applied || 0) + ' item(s). ' + errors.length + ' item(s) had a problem:';
    panel.appendChild(title);
    const list = document.createElement('ul');
    for (const err of errors) {
      const li = document.createElement('li');
      const name = err.srcPath ? String(err.srcPath).split(/[\\/]/).pop() : '';
      li.textContent = (name ? name + ': ' : '') + (err.error || 'Unknown error');
      list.appendChild(li);
    }
    panel.appendChild(list);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn btn-sm btn-secondary';
    close.textContent = 'Dismiss';
    close.addEventListener('click', () => panel.classList.add('hidden'));
    panel.appendChild(close);
  }

  let applying = false;
  $('btnApplyReady').addEventListener('click', async () => {
    if (applying) return;
    const readyIds = state.items.filter(i => i.confidence === 'green' || i.approved).map(i => i.id);
    if (!readyIds.length) return toast('No Green/approved items ready to move.');
    applying = true;
    $('btnApplyReady').disabled = true;
    try {
      const res = await api('/api/apply', { method: 'POST', body: { tab: state.tab, itemIds: readyIds } });
      const errors = Array.isArray(res.errors) ? res.errors : [];
      showApplyResults(res);
      const unchanged = Array.isArray(res.unchanged) ? res.unchanged : [];
      if (errors.length) {
        const summary = errors.map(e => (e.srcPath ? String(e.srcPath).split(/[\\/]/).pop() + ': ' : '') + e.error).join('\n');
        toast('Applied ' + res.applied + ' item(s)\n' + summary + (res.applied ? '\nUndo batch ' + res.batchId : ''), 12000);
        const t = $('toast');
        t.style.background = '#ef4444';
        t.style.color = '#ffffff';
      } else if (!res.applied && unchanged.length) {
        toast('Applied 0 items. ' + unchanged.length + ' file(s) already at the destination.');
      } else if (!res.applied) {
        toast('Applied 0 items. No files were moved.');
      } else {
        toast('Applied ' + res.applied + ' item(s) — Undo batch ' + res.batchId);
      }
    } catch (err) {
      showApplyResults({ applied: 0, errors: [{ error: err.message }] });
      toast('Apply error: ' + err.message, 12000);
    } finally {
      applying = false;
      $('btnApplyReady').disabled = false;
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
  let savingSettings = false;
  async function saveSettings() {
    const protection = window.MediaSuiteProtection;
    if (!protection.canSave()) {
      protection.showSaveError('Settings have not finished loading. Your changes were not saved. Reload Settings and try again.');
      return false;
    }
    if (savingSettings) {
      toast('Settings are still being saved. Please wait a moment.', 4000);
      return false;
    }
    savingSettings = true;
    try {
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
      mode: $('setMode').value || 'move',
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
        comics: $('setDestComics').value.trim(),
        animeMovies: $('setDestAnimeMovies').value.trim()
      },
      templates: {
        movies: $('setTplMovies').value.trim(),
        tv: $('setTplTv').value.trim(),
        anime: $('setTplAnime').value.trim(),
        music: $('setTplMusic').value.trim(),
        comics: $('setTplComics').value.trim(),
        animeMovies: $('setTplAnimeMovies').value.trim()
      }
    };
      if (typeof window.MediaSuiteCollectV103Settings !== 'function') {
        throw new Error('The connection settings did not load. Reload the page and try again.');
      }
      const combined = { ...patch, ...extraSettings(), ...window.MediaSuiteCollectV103Settings() };
      protection.checkNewCredentials(combined);
      const body = protection.stripUnchanged(combined);
      const edited = protection.captureEdits();
      let saved;
      try {
        saved = await protection.post('/api/settings', body);
      } catch (err) {
        throw err;
      }
      const persisted = await protection.get('/api/settings');
      protection.verifySaved(body, saved);
      protection.verifySaved(body, persisted);
      state.settings = persisted;
      protection.record(persisted, 'saved');
      protection.clearSavedEdits(edited);
      if (window.MediaSuiteSavedV103) window.MediaSuiteSavedV103(persisted);
      protection.showSaveError('');
      toast('Settings saved');
      protection.refreshRecovery();
      loadStatus();
      if (window.MediaSuiteConnections) window.MediaSuiteConnections.refresh();
      return true;
    } catch (err) {
      const message = 'Settings save failed: ' + (err && err.message ? err.message : String(err));
      protection.showSaveError(message);
      toast(message, 8000);
      return false;
    } finally {
      savingSettings = false;
    }
  }
  $('btnSaveSettings').addEventListener('click', saveSettings);
  window.MediaSuiteSaveAllSettings = saveSettings;
  window.MediaSuiteLoadStatus = loadStatus;
  window.MediaSuiteDOM.queryAll('[data-save]').forEach(b => b.addEventListener('click', saveSettings));

  $('setMode').addEventListener('change', () => {
    if (window.MediaSuiteSyncTransferMode) window.MediaSuiteSyncTransferMode($('setMode').value);
  });
  window.MediaSuiteReloadSettings = loadSettings;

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


  const TABS = { movies: ['Movies', 'Movies'], tv: ['Tv', 'TV Series'], anime: ['Anime', 'Anime TV'], animeMovies: ['AnimeMovies', 'Anime Movies'], music: ['Music', 'Music'], comics: ['Comics', 'Comics'] };
  const EDIT_FIELDS = { movies: ['title', 'year'], animeMovies: ['title', 'year'], tv: ['series', 'year', 'season'], anime: ['series', 'year', 'season'], music: ['artist', 'album', 'title', 'year'], comics: ['series', 'publisher'] };
  let tokenMap = null;
  const prevTimers = {}, prevSeq = {};

  function svcPill(id, name, conn, svc, onText) {
    const el = $(id);
    const d = state.docker && state.docker.services && state.docker.services[svc];
    if (conn && conn.ok) { el.textContent = name + ': ' + onText; el.className = 'pill ok'; el.title = ''; return; }
    if (d && d.state === 'starting') { el.textContent = name + ': Starting…'; el.className = 'pill busy'; return; }
    el.className = 'pill warn';
    el.title = (d && d.state === 'error' && d.message) || (state.docker && !state.docker.available ? state.docker.message : '');
    el.innerHTML = name + ': Offline' + (d ? ' <button class="pill-btn" data-start="' + svc + '">Start</button>' : '');
  }
  $('statusPills').addEventListener('click', async e => {
    const b = e.target.closest('[data-start]');
    if (!b) return;
    if (state.docker && !state.docker.available) { toast(state.docker.message, 9000); return; }
    try {
      await api('/api/docker/start', { method: 'POST', body: { service: b.dataset.start } });
      b.parentElement.textContent = 'Starting…';
      for (let i = 0; i < 50; i++) {
        await new Promise(r => setTimeout(r, 2000));
        await loadStatus();
        const d = state.docker.services[b.dataset.start];
        if (!d || d.state !== 'starting') { if (d && d.state === 'error') toast(d.message, 7000); break; }
      }
    } catch (err) { toast(err.message, 7000); }
  });

  function extraSettings() {
    return {
      metronUser: $('setMetronUser').value.trim(),
      metronPassword: $('setMetronPass').value,
      freeLookups: $('setFreeLookups').checked,
      learnMatches: $('setLearn').checked,
      animeTitleLanguage: $('setAnimeLang').value,
      dockerAutoStart: { enabled: $('setDockerStart').checked, stopOnExit: $('setDockerStop').checked, containers: $('setDockerNames').value.trim() }
    };
  }
  function fillExtra(s) {
    $('setMetronUser').value = s.metronUser || '';
    $('setMetronPass').value = s.metronPassword || '';
    $('setFreeLookups').checked = s.freeLookups !== false;
    $('setLearn').checked = s.learnMatches !== false;
    $('setAnimeLang').value = s.animeTitleLanguage || 'english';
    const d = s.dockerAutoStart || {};
    $('setDockerStart').checked = d.enabled !== false;
    $('setDockerStop').checked = !!d.stopOnExit;
    $('setDockerNames').value = d.containers ?? 'ollama, Whisper-asr';
    $('setDestAnimeMovies').value = (s.destinations && s.destinations.animeMovies) || '/media/Anime Movies';
    $('setTplAnimeMovies').value = (s.templates && s.templates.animeMovies) || '';
    Object.keys(TABS).forEach(refreshPreview);
  }

  // Key tests use whatever is typed right now.
  function liveKeys() {
    return { ...extraSettings(), ollamaUrl: $('setOllamaUrl').value.trim(), ollamaModel: $('setOllamaModel').value.trim(), whisperUrl: $('setWhisperUrl').value.trim(),
      apiKeys: { tmdb: $('setKeyTmdb').value.trim(), acoustid: $('setKeyAcoustid').value.trim(), comicvine: $('setKeyComicvine').value.trim() },
      plex: { url: $('setPlexUrl').value.trim(), token: $('setPlexToken').value.trim() } };
  }
  function testButton(service) {
    return window.MediaSuiteDOM.queryAll('[data-test]').find(b => b.dataset.test === service) || null;
  }
  function resultElement(service) {
    if (!service) return null;
    let el = document.getElementById('res-' + service);
    if (el) return el;
    const btn = testButton(service);
    if (btn) {
      el = document.createElement('div');
      el.id = 'res-' + service;
      el.className = 'test-result';
      const field = btn.closest('.field') || btn.parentElement;
      if (field) { field.appendChild(el); return el; }
    }
    return null;
  }
  function showResult(r, fallbackService) {
    r = r || {};
    const service = r.service || fallbackService;
    const text = (r.ok ? '✔ ' : '✘ ') + (r.label || service || 'Connection') + ': ' + (r.message || (r.ok ? 'Connected' : 'Connection failed'));
    const el = resultElement(service);
    if (!el) { toast(text, 6000); return; }
    el.className = 'test-result ' + (r.ok ? 'good' : 'bad');
    el.textContent = text;
  }
  async function runTest(service) {
    let testedSettings = null;
    const list = service === 'all' ? window.MediaSuiteDOM.queryAll('[data-test]').map(b => b.dataset.test) : [service];
    list.forEach(s => {
      const el = resultElement(s);
      if (el) { el.className = 'test-result'; el.textContent = 'Testing…'; }
    });
    try {
      let settings = {};
      try {
        settings = liveKeys();
        if (typeof window.MediaSuiteV103Settings === 'function') settings = { ...settings, ...window.MediaSuiteV103Settings() };
      } catch (err) {
        // Use the saved settings if a form field could not be read.
        toast('Could not read every form field; testing saved settings. ' + err.message, 6000);
      }
      testedSettings = ['sonarr','radarr','lidarr','prowlarr','deluge','all'].includes(service)
        ? { arr: settings.arr, deluge: settings.deluge } : null;
      const r = await api('/api/test-key', { method: 'POST', body: { service, settings } });
      if (service === 'all') {
        const results = Array.isArray(r.results) ? r.results : [];
        list.forEach(s => {
          const found = results.find(x => x && x.service === s);
          showResult(found || { service: s, ok: false, message: 'No test result returned' }, s);
        });
      } else {
        showResult(r, service);
      }
    } catch (err) { list.forEach(s => showResult({ service: s, ok: false, message: err.message })); }
    finally {
      if (window.MediaSuiteConnections) {
        if (testedSettings) window.MediaSuiteConnections.afterTest({ service, settings: testedSettings });
        else window.MediaSuiteConnections.refresh();
      }
      if (service === 'all' || service === 'ollama' || service === 'whisper') loadStatus();
    }
  }
  window.MediaSuiteDOM.queryAll('[data-test]').forEach(b => b.addEventListener('click', () => runTest(b.dataset.test)));
  $('btnTestAll').addEventListener('click', () => runTest('all'));

  const destEl = t => $('setDest' + TABS[t][0]);
  const tplEl = t => $('setTpl' + TABS[t][0]);
  async function refreshPreview(t) {
    const seq = prevSeq[t] = (prevSeq[t] || 0) + 1;
    try {
      const r = await api('/api/templates/preview', { method: 'POST', body: { tab: t, template: tplEl(t).value.trim(), destination: destEl(t).value.trim() } });
      if (seq !== prevSeq[t]) return;
      $('dprev-' + t).textContent = '→ ' + r.path;
      $('tprev-' + t).innerHTML = '<div>→ ' + esc(r.path) + '</div>' +
        (r.unknown.length ? '<div class="bad-token">Unknown token: ' + r.unknown.map(u => '<code>' + esc(u) + '</code>').join(' ') + '</div>' : '') +
        r.warnings.map(w => '<div class="warn-token">' + esc(w) + '</div>').join('');
      tplEl(t).classList.toggle('invalid', r.unknown.length > 0);
    } catch {}
  }
  $('tplSection').addEventListener('input', e => {
    const t = e.target.dataset.dest || e.target.dataset.template;
    if (!t) return;
    clearTimeout(prevTimers[t]);
    prevTimers[t] = setTimeout(() => refreshPreview(t), 120);
  });
  $('tplSection').addEventListener('click', async e => {
    const br = e.target.closest('[data-browse]');
    if (br) { const el = destEl(br.dataset.browse); return startBrowse(el.value.trim(), { title: TABS[br.dataset.browse][1] + ' destination', onPick: p => { el.value = p; refreshPreview(br.dataset.browse); } }); }
    const k = e.target.closest('[data-key]');
    if (k) {
      const t = k.dataset.key, box = $('key-' + t);
      if (!tokenMap) tokenMap = (await api('/api/templates/tokens')).tabs;
      box.innerHTML = '<div class="hint">Tap a token to insert it where your cursor is.</div>' + tokenMap[t].map(x =>
        '<button class="token-item" data-insert="' + esc(x.token) + '" data-t="' + t + '"><code>' + esc(x.token) + '</code><span>' + esc(x.description) + '</span><em>' + esc(x.example) + '</em></button>').join('');
      box.classList.toggle('hidden');
      return;
    }
    const ins = e.target.closest('[data-insert]');
    if (ins) {
      const t = ins.dataset.t, el = tplEl(t);
      const a = el.selectionStart ?? el.value.length, b = el.selectionEnd ?? a;
      el.setRangeText(ins.dataset.insert, a, b, 'end');
      el.focus();
      refreshPreview(t);
    }
  });

  // Browse modal
  async function startBrowse(p, mode) {
    state.browseMode = mode;
    $('browseTitle').textContent = mode.title || 'Browse Folders';
    $('btnNewFolder').classList.toggle('hidden', !!mode.files);
    $('btnSelectBrowse').classList.toggle('hidden', !!mode.files);
    $('newFolderRow').classList.add('hidden');
    let cur = p || '';
    for (;;) {
      try { await openBrowse(cur); return; } catch (err) {
        if (!cur) { toast(err.message); return; }
        const up = cur.replace(/\/[^/]*\/?$/, '');
        cur = up && up !== cur ? up : '';
      }
    }
  }
  async function openBrowse(p) {
    const m = state.browseMode || {};
    const res = await api('/api/browse?path=' + encodeURIComponent(p || '') + (m.files ? '&files=gcd' : ''));
    state.browsePath = res.path; state.browseParent = res.parent;
    $('browseCurrent').textContent = res.path;
    $('btnBrowseUp').disabled = !!res.atRoot;
    $('browseErr').textContent = '';
    const rows = (res.files || []).map(f => '<div class="browse-item file" data-file="' + esc(f.path) + '"><span>🗄 ' + esc(f.name) + '</span><span class="muted">' + fmtBytes(f.size) + '</span></div>')
      .concat(res.dirs.map(d => '<div class="browse-item" data-dir="' + esc(d.path) + '">📁 ' + esc(d.name) + '</div>'));
    $('browseList').innerHTML = rows.join('') || '<div class="empty-state">' + (m.files ? 'No .db or .zip files here.' : 'No subfolders here.') + '</div>';
    $('browseModal').classList.remove('hidden');
  }
  const closeBrowse = () => $('browseModal').classList.add('hidden');
  $('btnBrowse').addEventListener('click', () => startBrowse($('scanPath').value.trim(), { onPick: p => { $('scanPath').value = p; } }));
  $('btnCloseBrowse').addEventListener('click', closeBrowse);
  $('btnBrowseUp').addEventListener('click', () => openBrowse(state.browseParent));
  $('browseList').addEventListener('click', e => {
    const d = e.target.closest('[data-dir]');
    if (d) return openBrowse(d.dataset.dir);
    const f = e.target.closest('[data-file]');
    if (f) { closeBrowse(); state.browseMode.onPick(f.dataset.file); }
  });
  $('btnSelectBrowse').addEventListener('click', () => { closeBrowse(); state.browseMode.onPick(state.browsePath); });
  $('btnNewFolder').addEventListener('click', () => { $('newFolderRow').classList.toggle('hidden'); $('newFolderName').value = ''; $('newFolderName').focus(); });
  async function makeFolder() {
    try {
      const r = await api('/api/browse/mkdir', { method: 'POST', body: { path: state.browsePath, name: $('newFolderName').value } });
      $('newFolderRow').classList.add('hidden');
      await openBrowse(r.path);
    } catch (err) { $('browseErr').textContent = err.message; }
  }
  $('btnCreateFolder').addEventListener('click', makeFolder);
  $('newFolderName').addEventListener('keydown', e => { if (e.key === 'Enter') makeFolder(); });

  // GCD import
  const num = n => Number(n || 0).toLocaleString();
  let gcdTimer = null;
  function renderGcd(r) {
    const c = r.current || {}, j = r.job || {};
    state.gcdDir = r.startDir;
    $('gcdCurrent').textContent = c.available ? 'Current: ' + c.name + ' · ' + num(c.seriesCount) + ' series · ' + num(c.issueCount) + ' issues' : 'Current: no GCD database loaded';
    const box = $('gcdBody');
    clearTimeout(gcdTimer);
    if (['extracting', 'copying', 'switching'].includes(j.state)) {
      const pct = j.state === 'switching' ? 100 : j.total ? Math.floor(j.done / j.total * 100) : 0;
      const what = { extracting: 'Unzipping and checking', copying: 'Copying', switching: 'Switching to the new database' }[j.state];
      box.innerHTML = '<div class="hint">' + what + ' ' + esc(j.name || '') + ' — ' + pct + '% (' + fmtBytes(j.done) + ' of ' + fmtBytes(j.total) + ')</div><div class="bar"><div style="width:' + pct + '%"></div></div>';
      gcdTimer = setTimeout(loadGcd, 700);
    } else if (j.state === 'ready') {
      const o = j.current || {}, n = j.incoming;
      box.innerHTML = '<table class="cmp"><tr><th></th><th>Current</th><th>New</th></tr><tr><td>File</td><td>' + esc(o.name || 'None') + '</td><td>' + esc(n.name) + '</td></tr>' +
        '<tr><td>Series</td><td>' + num(o.seriesCount) + '</td><td>' + num(n.seriesCount) + '</td></tr><tr><td>Issues</td><td>' + num(o.issueCount) + '</td><td>' + num(n.issueCount) + '</td></tr></table>' +
        '<div class="hint">✔ Valid GCD database (' + fmtBytes(n.size) + '). ' + (o.available ? 'The old copy in Media Suite is deleted after the switch.' : '') + '</div>' +
        '<div class="inline" style="margin-top:8px"><button class="btn btn-success" data-gcd="replace" data-id="' + esc(j.id) + '">' + (o.available ? 'Replace' : 'Import') + '</button><button class="btn btn-ghost" data-gcd="cancel">Cancel</button></div>';
    } else if (j.state === 'done') box.innerHTML = '<div class="test-result good">✔ Now using ' + esc(j.name) + '</div>';
    else if (j.state === 'error') box.innerHTML = '<div class="test-result bad">✘ ' + esc(j.error) + '</div>';
    else box.innerHTML = '';
    if (state.gcdWas && state.gcdWas !== j.state && j.state === 'done') loadStatus();
    state.gcdWas = j.state;
  }
  async function loadGcd() { try { renderGcd(await api('/api/gcd/import')); } catch {} }
  async function gcdCall(action, body) {
    try { await api('/api/gcd/import/' + action, { method: 'POST', body }); state.gcdWas = 'busy'; await loadGcd(); }
    catch (err) { $('gcdBody').innerHTML = '<div class="test-result bad">✘ ' + esc(err.message) + '</div>'; }
  }
  $('btnGcdBrowse').addEventListener('click', () => startBrowse(state.gcdDir, { title: 'Pick a GCD database (.db or .zip)', files: true, onPick: p => gcdCall('check', { path: p }) }));
  $('gcdBody').addEventListener('click', e => { const b = e.target.closest('[data-gcd]'); if (b) gcdCall(b.dataset.gcd, { id: b.dataset.id }); });

  // Learned matches
  function renderRules(rules) {
    $('btnClearRules').disabled = !rules.length;
    $('rulesList').innerHTML = rules.length ? '<table class="cmp rules"><tr><th>Tab</th><th>File name pattern</th><th>Matched to</th><th></th></tr>' + rules.map(r =>
      '<tr><td>' + esc((TABS[r.tab] || [0, r.tab])[1]) + '</td><td><code>' + esc(r.pattern) + '</code></td><td>' + esc(r.mapped) + '</td><td><button class="btn btn-sm btn-ghost" data-rule="' + r.id + '">Delete</button></td></tr>').join('') + '</table>'
      : '<div class="hint">Nothing learned yet. Pick a different match or edit one by hand and it will show up here.</div>';
  }
  async function loadRules() { try { renderRules((await api('/api/learned')).rules); } catch {} }
  $('rulesList').addEventListener('click', async e => { const b = e.target.closest('[data-rule]'); if (b) renderRules((await api('/api/learned/delete', { method: 'POST', body: { id: Number(b.dataset.rule) } })).rules); });
  $('btnClearRules').addEventListener('click', async () => { if (confirm('Forget all learned matches?')) renderRules((await api('/api/learned/clear', { method: 'POST', body: {} })).rules); });

  function editForm(it, c) {
    return '<details class="edit-box"><summary>Edit match by hand</summary>' + (EDIT_FIELDS[it.tab] || []).map(f =>
      '<label>' + f[0].toUpperCase() + f.slice(1) + '<input type="text" class="input" data-edit="' + f + '" value="' + esc(String(c[f] ?? (it.parsed && it.parsed[f]) ?? '')) + '" /></label>').join('') +
      '<button class="btn btn-primary btn-sm" data-edit-save="' + esc(it.id) + '">Apply edit</button></details>';
  }
  $('previewBody').addEventListener('click', async e => {
    const b = e.target.closest('[data-edit-save]');
    if (!b) return;
    const fields = {};
    b.parentElement.querySelectorAll('[data-edit]').forEach(i => { fields[i.dataset.edit] = i.value; });
    try {
      const res = await api('/api/manual-edit', { method: 'POST', body: { itemId: b.dataset.editSave, fields } });
      state.items = state.items.map(x => x.id === res.item.id ? res.item : x);
      renderItems();
      toast(res.rule ? 'Saved. Media Suite will remember this fix.' : 'Edit applied');
    } catch (err) { toast(err.message); }
  });

  // Init
  updateTabVisibility();
  loadSettings().then(loadStatus);
  setInterval(loadStatus, 15000);
})();
