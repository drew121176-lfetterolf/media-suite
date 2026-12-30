(() => {
  const el = name => [...document.querySelectorAll('[id]')].find(e => e.id === name) || null;
  const services = [
    { key: 'sonarr', name: 'Sonarr', pill: 'pillSonarr', tab: 'sonarr', field: 'setSonarrUrl' },
    { key: 'radarr', name: 'Radarr', pill: 'pillRadarr', tab: 'radarr', field: 'setRadarrUrl' },
    { key: 'lidarr', name: 'Lidarr', pill: 'pillLidarr', tab: 'lidarr', field: 'setLidarrUrl' },
    { key: 'deluge', name: 'Deluge', pill: 'pillDeluge', tab: 'downloads', field: 'setDelugeUrl' },
    { key: 'prowlarr', name: 'Prowlarr', pill: 'pillProwlarr', tab: 'downloads', field: 'setProwlarrUrl' }
  ];
  const current = {};
  let sequence = 0;
  let pending = false;
  let noticeTimer;

  function notice(message, error) {
    let box = el('connectionStatusNotice');
    if (!box) return;
    box.textContent = message;
    box.className = 'connection-status-notice' + (error ? ' error' : '');
    box.classList.remove('hidden');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => box.classList.add('hidden'), 7000);
  }

  function render(s, d) {
    const p = el(s.pill);
    if (!p) return;
    current[s.key] = d;
    p.dataset.state = d.state;
    if (d.state === 'connected') {
      p.className = 'pill pill-conn clickable ok';
      p.textContent = s.name + ': ' + (d.label || 'Connected') + (d.unsaved ? ' (unsaved)' : '');
      p.title = s.name + ' connected' + (d.version ? ' · v' + d.version : '') + (d.unsaved ? ' · Tested values are not saved yet' : '');
    } else if (d.state === 'error') {
      p.className = 'pill pill-conn clickable error';
      p.textContent = s.name + ': Error' + (d.unsaved ? ' (unsaved)' : '');
      p.title = s.name + ': ' + (d.error || 'Connection failed') + (d.unsaved ? ' · Tested values are not saved yet' : '');
    } else {
      p.className = 'pill pill-conn clickable';
      p.textContent = s.name;
      p.title = s.name + ' is not configured. Tap to open Settings.';
    }
    p.setAttribute('aria-label', p.textContent + '. ' + p.title);
  }

  async function refresh(options = {}) {
    if (!options.force && pending) return;
    const seq = ++sequence;
    pending = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const useDraft = options.draft && typeof options.draft === 'object';
      const res = await fetch('/api/status/connections', useDraft ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options.draft),
        cache: 'no-store',
        signal: ctrl.signal
      } : { cache: 'no-store', signal: ctrl.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not check connections');
      if (seq !== sequence) return;
      for (const s of services) {
        const d = data.connections && data.connections[s.key];
        render(s, d || { state: 'error', configured: true, error: 'No status returned for this service.' });
      }
    } catch (e) {
      if (seq !== sequence) return;
      for (const s of services) {
        const old = current[s.key];
        if (old && old.state === 'unconfigured') continue;
        render(s, { state: 'error', configured: true, error: 'Could not check connection status: ' + (e.name === 'AbortError' ? 'Timed out' : e.message) });
      }
    } finally {
      clearTimeout(timer);
      if (seq === sequence) pending = false;
    }
  }

  function openSettings(field) {
    if (window.MediaSuiteV103HideViews) window.MediaSuiteV103HideViews();
    if (window.MediaSuiteShowView) window.MediaSuiteShowView('settings');
    else el('btnViewSettings')?.click();
    const target = field && el(field);
    if (target) {
      let parent = target.parentElement;
      while (parent) {
        if (parent.tagName === 'DETAILS') parent.open = true;
        parent = parent.parentElement;
      }
      const card = target.closest('.conn-card') || target.closest('.field') || target.parentElement || target;
      card.scrollIntoView({ block: 'center' });
      card.classList.add('connection-focus');
      setTimeout(() => card.classList.remove('connection-focus'), 1800);
    }
  }

  function activate(s) {
    const d = current[s.key];
    if (d && d.state === 'error') notice(s.name + ': ' + (d.error || 'Connection failed'), true);
    if (d && d.state === 'connected') {
      const tab = [...document.querySelectorAll('.tabbar .tab')].find(b => b.dataset.arrTab === s.tab);
      if (tab) tab.click();
      if (s.key === 'prowlarr') el('prowlarrHealthCard')?.scrollIntoView({ block: 'center' });
    } else {
      openSettings(s.field);
    }
  }

  function bind(p, fn) {
    if (!p) return;
    p.setAttribute('role', 'button');
    p.tabIndex = 0;
    p.addEventListener('click', e => {
      if (e.target.closest('[data-start]')) return;
      fn();
    });
    p.addEventListener('keydown', e => {
      if (e.target.closest('[data-start]')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fn();
      }
    });
  }

  for (const s of services) {
    const p = el(s.pill);
    if (p) {
      p.classList.add('clickable');
      p.title = 'Checking ' + s.name + '…';
      bind(p, () => activate(s));
    }
  }
  const other = [
    { pill: 'pillOllama', field: 'setOllamaUrl' },
    { pill: 'pillWhisper', field: 'setWhisperUrl' }
  ];
  for (const o of other) {
    bind(el(o.pill), () => {
      const p = el(o.pill);
      if (p && p.classList.contains('warn') && p.title) notice(p.textContent + ': ' + p.title, true);
      openSettings(o.field);
    });
  }
  bind(el('pillGpu'), () => openSettings('setQuietEnabled'));
  bind(el('pillGcd'), () => openSettings('gcdPanel'));

  window.MediaSuiteConnections = {
    refresh: () => refresh({ force: true }),
    afterTest: draft => refresh({ force: true, draft })
  };

  refresh({ force: true });
  setInterval(() => refresh(), 60000);
})();
