(() => {
  const fields = [
    ['setKeyTmdb', 'apiKeys.tmdb', 'TMDB API Key'],
    ['setKeyTvdb', 'apiKeys.tvdb', 'TVDB API Key'],
    ['setKeyAcoustid', 'apiKeys.acoustid', 'AcoustID API Key'],
    ['setKeyComicvine', 'apiKeys.comicvine', 'Comic Vine API Key'],
    ['setMetronUser', 'metronUser', 'Metron Username'],
    ['setMetronPass', 'metronPassword', 'Metron Password'],
    ['setPlexToken', 'plex.token', 'Plex Token'],
    ['setSonarrKey', 'arr.sonarr.apiKey', 'Sonarr API Key'],
    ['setRadarrKey', 'arr.radarr.apiKey', 'Radarr API Key'],
    ['setLidarrKey', 'arr.lidarr.apiKey', 'Lidarr API Key'],
    ['setProwlarrKey', 'arr.prowlarr.apiKey', 'Prowlarr API Key'],
    ['setDelugePass', 'deluge.password', 'Deluge Password']
  ];
  const labels = Object.fromEntries(fields.map(f => [f[1], f[2]]));
  const baseline = new Map();
  const clearButtons = new Map();
  const loaded = { main: false, connections: false };
  const el = name => [...document.querySelectorAll('[id]')].find(e => e.id === name) || null;

  function get(o, field) {
    return field.split('.').reduce((a, k) => a && typeof a === 'object' ? a[k] : undefined, o);
  }

  async function request(url, body) {
    const opts = body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    };
    const res = await fetch(url, opts);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  let timer;
  function notify(message) {
    const t = el('toast');
    if (!t) return;
    t.textContent = message;
    t.classList.remove('hidden');
    clearTimeout(timer);
    timer = setTimeout(() => t.classList.add('hidden'), 6000);
  }

  function refreshButtons() {
    for (const [id] of fields) {
      const input = el(id);
      const button = clearButtons.get(id);
      if (button) button.disabled = !baseline.get(id);
      if (input && baseline.get(id)) {
        input.placeholder = 'Saved — leave blank to keep';
        input.title = 'Leave blank to keep the saved value. Use Clear to remove it.';
      }
    }
  }

  function record(s, part) {
    if (!s) return;
    for (const [id, field] of fields) {
      const value = get(s, field);
      if (value !== undefined) baseline.set(id, String(value || ''));
    }
    if (part === 'main' || part === 'connections') loaded[part] = true;
    refreshButtons();
  }

  // Untouched and blank credential fields are omitted, so they cannot overwrite saved values.
  function stripUnchanged(patch) {
    const out = JSON.parse(JSON.stringify(patch));
    for (const [id, field] of fields) {
      const value = get(out, field);
      if (value === undefined) continue;
      if (value === null || String(value).trim() === '' || String(value) === baseline.get(id)) {
        const p = field.split('.');
        let cur = out;
        for (let i = 0; i < p.length - 1; i++) cur = cur[p[i]];
        delete cur[p[p.length - 1]];
      }
    }
    return out;
  }

  function showLoadProblem() {
    const box = el('settingsLoadWarning');
    if (box) box.classList.remove('hidden');
  }

  function canSave() {
    if (loaded.main && loaded.connections) return true;
    showLoadProblem();
    notify('Settings have not finished loading. Reload Settings before saving.');
    return false;
  }

  async function reloadForms() {
    const reload = [];
    if (window.MediaSuiteReloadSettings) reload.push(Promise.resolve().then(window.MediaSuiteReloadSettings));
    if (window.MediaSuiteReloadConnections) reload.push(Promise.resolve().then(window.MediaSuiteReloadConnections));
    await Promise.all(reload);
    const box = el('settingsLoadWarning');
    if (box && loaded.main && loaded.connections) box.classList.add('hidden');
  }

  async function refreshRecovery() {
    const box = el('settingsRecovery');
    if (!box) return;
    try {
      const status = await request('/api/settings/recovery');
      box.replaceChildren();
      if (!status.warning) {
        box.classList.add('hidden');
        return;
      }
      const title = document.createElement('strong');
      title.textContent = status.missingFields.length
        ? 'Some saved keys or passwords are missing, but a backup still has them.'
        : 'Media Suite could not read your settings.';
      box.appendChild(title);
      if (status.error) {
        const p = document.createElement('div');
        p.textContent = status.error;
        box.appendChild(p);
      }
      if (status.missingFields.length) {
        const p = document.createElement('div');
        p.style.margin = '6px 0';
        p.textContent = 'Missing: ' + status.missingFields.map(f => labels[f] || f).join(', ') + '. Your backup is unchanged.';
        box.appendChild(p);
        const source = document.createElement('div');
        source.className = 'hint';
        const latest = status.backups[0];
        source.textContent = 'Backup: ' + latest.filename + ' (' + new Date(latest.createdAt).toLocaleString() + ')';
        box.appendChild(source);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-primary';
        button.id = 'btnRestoreMissingSecrets';
        button.style.marginTop = '8px';
        button.textContent = 'Restore missing keys from backup';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            const result = await request('/api/settings/recovery', {});
            if (window.MediaSuiteConnections) window.MediaSuiteConnections.refresh();
            await reloadForms();
            notify('Restored ' + result.restored.length + ' saved key(s) and login field(s).');
            await refreshRecovery();
          } catch (err) {
            button.disabled = false;
            notify(err.message);
          }
        });
        box.appendChild(button);
      }
      box.classList.remove('hidden');
    } catch (err) {
      box.textContent = 'Could not check settings backups: ' + err.message;
      box.classList.remove('hidden');
    }
  }

  for (const [id, field, label] of fields) {
    const input = el(id);
    if (!input) continue;
    const button = document.createElement('button');
    clearButtons.set(id, button);
    button.type = 'button';
    button.className = 'btn btn-ghost btn-sm secret-clear';
    button.setAttribute('data-clear-secret', id);
    button.textContent = 'Clear';
    button.setAttribute('aria-label', 'Clear ' + label);
    button.title = 'Remove the saved ' + label;
    const inline = input.closest('.inline');
    if (inline) inline.appendChild(button);
    else {
      const row = document.createElement('div');
      row.className = 'inline';
      input.parentNode.insertBefore(row, input);
      row.appendChild(input);
      row.appendChild(button);
    }
    button.addEventListener('click', async event => {
      event.preventDefault();
      if (!confirm('Clear the saved ' + label + '?')) return;
      button.disabled = true;
      try {
        await request('/api/settings/clear-secret', { field, confirm: true });
        input.value = '';
        baseline.set(id, '');
        if (window.MediaSuiteConnections) window.MediaSuiteConnections.refresh();
        input.placeholder = '';
        refreshButtons();
        notify(label + ' cleared.');
        await refreshRecovery();
      } catch (err) {
        refreshButtons();
        notify(err.message);
      }
    });
  }

  const reloadButton = el('btnReloadSettings');
  if (reloadButton) reloadButton.addEventListener('click', async () => {
    try { await reloadForms(); } catch (err) { notify(err.message); }
  });

  window.MediaSuiteProtection = { record, stripUnchanged, canSave, showLoadProblem, refreshRecovery };
  refreshRecovery();
})();
