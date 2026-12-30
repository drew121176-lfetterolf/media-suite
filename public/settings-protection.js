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
        editedFields.delete(id);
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

  const editedFields = new Set();
  function trackEdit(event) {
    const input = event.target;
    if (!input || !input.id || !input.matches('input,select,textarea')) return;
    const view = document.getElementById('viewSettings');
    if (view && view.contains(input) && input.type !== 'file' && !input.readOnly) editedFields.add(input.id);
    if (input.id === 'setMode') return;
  }
  document.addEventListener('input', trackEdit, true);
  document.addEventListener('change', trackEdit, true);

  function captureEdits() {
    const out = new Map();
    for (const id of editedFields) {
      const input = el(id);
      if (input) out.set(id, input.type === 'checkbox' || input.type === 'radio' ? input.checked : input.value);
    }
    return out;
  }
  function restoreEdits(edits) {
    for (const [id, value] of edits) {
      const input = el(id);
      if (!input) continue;
      if (input.type === 'checkbox' || input.type === 'radio') input.checked = value;
      else input.value = value;
    }
    if (edits.has('setMode') && window.MediaSuiteSyncTransferMode) window.MediaSuiteSyncTransferMode(edits.get('setMode'));
  }
  function clearSavedEdits(edits) {
    const now = captureEdits();
    for (const [id, value] of edits) if (now.get(id) === value) editedFields.delete(id);
  }
  function forgetEdit(id) { editedFields.delete(id); }
  function discardEdits() { editedFields.clear(); }

  async function checkedRequest(url, body) {
    const opts = body === undefined ? { cache: 'no-store', headers: { 'Content-Type': 'application/json' } } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store'
    };
    let res;
    // Retry only read requests; never repeat a save automatically.
    for (let attempt = 0; ; attempt++) {
      try { res = await fetch(url, opts); break; }
      catch (err) {
        if (body === undefined && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
          continue;
        }
        throw new Error('Could not reach Media Suite. ' + (err.message || ''));
      }
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error('Media Suite returned an unexpected response (HTTP ' + res.status + ').'); }
    if (!res.ok) throw new Error((data && data.error) || 'Request failed (HTTP ' + res.status + ').');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Media Suite returned an invalid response.');
    if (data.ok === false || data.error) throw new Error(data.error || 'Request failed.');
    return data;
  }

  function isMasked(v) {
    if (typeof v !== 'string') return false;
    const s = v.trim();
    if (!s) return false;
    const maskChars = ['*', '•', '●', '∙', '▪', '·'];
    if ([...s].every(ch => maskChars.includes(ch))) return true;
    if (s.length >= 4 && [...s.toLowerCase()].every(ch => ch === 'x')) return true;
    const plain = [...s.toLowerCase()].filter(ch => !'[]()<>{}_'.includes(ch)).join('');
    if (['redacted', 'masked'].includes(plain)) return true;
    if (['hidden', 'unchanged', 'saved'].includes(plain) && plain !== s.toLowerCase()) return true;
    if (['***', '•••', '●●●'].some(m => s.includes(m))) {
      const runs = s.split('').filter(ch => ch === '*' || ch === '•' || ch === '●').length;
      if (runs >= 3 && s.length - runs <= 12) return true;
    }
    return false;
  }

  function checkNewCredentials(patch) {
    const rejected = [];
    for (const [id, field, label] of fields) {
      const value = get(patch, field);
      if (value !== undefined && String(value) !== baseline.get(id) && isMasked(value)) rejected.push(label);
    }
    if (rejected.length) {
      throw new Error('Enter the full value instead of a masked placeholder for: ' + rejected.join(', ') + '. Nothing was saved.');
    }
  }

  function containers(value) {
    return [...new Set(String(value || '').split(',').map(x => x.trim()).filter(Boolean))].join(', ');
  }

  function verifySaved(expected, actual) {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
      throw new Error('Could not verify the saved settings.');
    }
    const missing = [];
    function walk(want, have, p) {
      if (want && typeof want === 'object' && !Array.isArray(want)) {
        for (const [k, v] of Object.entries(want)) {
          if (v !== undefined) walk(v, have && typeof have === 'object' ? have[k] : undefined, p ? p + '.' + k : k);
        }
        return;
      }
      let same = JSON.stringify(want) === JSON.stringify(have);
      if (!same && p === 'dockerAutoStart.containers') same = containers(want) === containers(have);
      if (!same && p === 'mode') {
        const normalized = ['atomic', 'rename', 'atomic-move', 'atomic_move', 'rename-move'].includes(String(want).trim().toLowerCase())
          ? 'atomic' : (String(want).trim().toLowerCase() === 'hardlink' ? 'hardlink' : 'move');
        same = normalized === have;
      }
      if (!same) missing.push(labels[p] || p);
    }
    walk(expected, actual, '');
    if (missing.length) throw new Error('These settings could not be verified as saved: ' + missing.join(', ') + '.');
  }

  function showSaveError(message) {
    for (const box of document.querySelectorAll('[data-settings-error]')) {
      box.textContent = message || '';
      box.classList.toggle('hidden', !message);
    }
    const t = el('toast');
    if (t) {
      t.style.background = message ? '#ef4444' : '';
      t.style.color = message ? '#ffffff' : '';
    }
  }

  window.MediaSuiteProtection = {
    record, stripUnchanged, canSave, showLoadProblem, refreshRecovery,
    captureEdits, restoreEdits, clearSavedEdits, forgetEdit, discardEdits,
    post: (url, body) => checkedRequest(url, body),
    get: url => checkedRequest(url),
    checkNewCredentials, verifySaved, showSaveError
  };
  refreshRecovery();
})();
