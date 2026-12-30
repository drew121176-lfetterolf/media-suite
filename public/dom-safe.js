(() => {
  // Detached placeholders keep UI code and requests working if an older or partial page lacks an element.
  const missing = new Map();
  function safeElement(key, found) {
    if (found) return found;
    if (!missing.has(key)) {
      const el = document.createElement('div');
      el.dataset.missingElement = key;
      el.value = '';
      missing.set(key, el);
    }
    return missing.get(key);
  }
  window.MediaSuiteDOM = {
    byId(id) { return safeElement('id:' + id, document.getElementById(id)); },
    query(selector, root) {
      const scope = root || document;
      return safeElement('selector:' + selector, scope.querySelector(selector));
    },
    queryAll(selector, root) {
      const scope = root || document;
      return Array.from(scope.querySelectorAll(selector) || []);
    }
  };
})();
