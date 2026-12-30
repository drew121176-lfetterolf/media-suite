(() => {
  const byId = name => Array.from(document.querySelectorAll('[id]')).find(e => e.id === name) || null;
  const P = window.MediaSuiteProtection;
  let pendingText = null;
  let sequence = 0;
  let busy = false;

  function message(text, error = false) {
    const box = byId('keyImportMessage');
    box.textContent = text;
    box.className = 'test-result' + (text ? (error ? ' bad' : ' good') : '');
  }
  function clearPreview() {
    pendingText = null;
    byId('keyImportPreview').classList.add('hidden');
    byId('keyImportPreview').replaceChildren();
  }
  function node(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }

  byId('btnImportKeys').addEventListener('click', () => {
    if (busy) return;
    const file = byId('keyImportFile');
    file.value = '';
    file.click();
  });

  byId('keyImportFile').addEventListener('change', async () => {
    const file = byId('keyImportFile').files[0];
    if (!file || busy) return;
    const seq = ++sequence;
    clearPreview();
    message('');
    try {
      if (file.size > 256 * 1024) throw new Error('This file is too large. Choose a plain text file smaller than 256 KB.');
      const text = await file.text();
      byId('keyImportFile').value = '';
      const result = await P.post('/api/settings/import-keys', { text, confirm: false });
      if (seq !== sequence) return;
      pendingText = text;
      const box = byId('keyImportPreview');
      box.appendChild(node('h4', 'Preview: ' + file.name));
      box.appendChild(node('div', result.items.length
        ? 'These values will be saved when you confirm. Any settings not listed here will stay as they are.'
        : 'No recognized values were found.', 'hint'));
      const list = node('div');
      list.id = 'keyImportItems';
      for (const item of result.items) {
        const row = node('div', undefined, 'key-import-row');
        row.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap;padding:4px 0;overflow-wrap:anywhere';
        const label = node('strong', item.label);
        label.style.minWidth = '210px';
        row.appendChild(label);
        row.appendChild(node('span', item.value));
        list.appendChild(row);
      }
      box.appendChild(list);
      const warnings = node('div');
      warnings.id = 'keyImportWarnings';
      for (const w of result.warnings) warnings.appendChild(node('div', 'Warning: ' + w, 'test-result warn-token'));
      for (const e of result.errors) warnings.appendChild(node('div', 'Error: ' + e, 'test-result bad'));
      box.appendChild(warnings);
      const actions = node('div', undefined, 'inline');
      actions.style.marginTop = '10px';
      const confirmButton = node('button', 'Confirm Import', 'btn btn-primary');
      confirmButton.type = 'button';
      confirmButton.id = 'btnConfirmKeyImport';
      confirmButton.disabled = !result.items.length || result.errors.length > 0;
      const cancel = node('button', 'Cancel', 'btn btn-secondary');
      cancel.type = 'button';
      cancel.id = 'btnCancelKeyImport';
      cancel.addEventListener('click', () => {
        if (busy) return;
        ++sequence;
        clearPreview();
        message('');
      });
      confirmButton.addEventListener('click', async () => {
        if (busy || pendingText === null) return;
        if (!P.canSave()) {
          message('Import failed: Settings have not finished loading. Reload Settings and try again.', true);
          return;
        }
        busy = true;
        confirmButton.disabled = true;
        cancel.disabled = true;
        try {
          const saved = await P.post('/api/settings/import-keys', { text: pendingText, confirm: true });
          const persisted = await P.get('/api/settings');
          const items = saved.items || [];
          const get = (o, field) => field.split('.').reduce((a, k) => a && typeof a === 'object' ? a[k] : undefined, o);
          for (const item of items) {
            if (get(persisted, item.field) !== get(saved.settings, item.field) || get(persisted, item.field) === undefined) {
              throw new Error('Could not verify ' + item.label + ' after importing.');
            }
          }
          P.record(persisted, 'saved');
          for (const item of items) {
            const input = byId(item.id);
            if (!input) continue;
            const value = get(persisted, item.field);
            if (input.type === 'checkbox') input.checked = Boolean(value);
            else input.value = value == null ? '' : String(value);
            P.forgetEdit(item.id);
          }
          clearPreview();
          message('Imported ' + saved.imported + ' keys');
          P.showSaveError('');
          const t = byId('toast');
          if (t) {
            t.textContent = 'Imported ' + saved.imported + ' keys';
            t.style.background = '';
            t.style.color = '';
            t.classList.remove('hidden');
            setTimeout(() => { if (t.textContent === 'Imported ' + saved.imported + ' keys') t.classList.add('hidden'); }, 4000);
          }
          if (window.MediaSuiteConnections) window.MediaSuiteConnections.refresh();
          if (window.MediaSuiteLoadStatus) window.MediaSuiteLoadStatus();
          P.refreshRecovery();
        } catch (err) {
          message('Import failed: ' + err.message, true);
          confirmButton.disabled = false;
          cancel.disabled = false;
        } finally {
          busy = false;
        }
      });
      actions.append(confirmButton, cancel);
      box.appendChild(actions);
      box.classList.remove('hidden');
    } catch (err) {
      clearPreview();
      message('Import failed: ' + err.message, true);
    }
  });
})();
