const state = {
  files: [],
  selectedFile: null,
  activeTab: 'files',
  previewFit: true,
  inspectMode: 'outline',
  authRequired: false,
};

const $ = (id) => document.getElementById(id);

function showToast(msg, ms = 2400) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), ms);
}

function setBadge(el, text, variant = 'muted') {
  el.textContent = text;
  el.className = 'badge';
  if (variant === 'ok') el.classList.add('ok-badge');
  else if (variant === 'err') el.classList.add('err-badge');
  else if (variant === 'muted') el.classList.add('muted-badge');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  $('theme-icon').textContent = theme === 'dark' ? '☀️' : '🌙';
  localStorage.setItem('officecli_theme', theme);
}

function initTheme() {
  const saved = localStorage.getItem('officecli_theme');
  if (saved === 'light' || saved === 'dark') {
    applyTheme(saved);
  } else {
    const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)').matches;
    applyTheme(prefersLight ? 'light' : 'dark');
  }
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof Blob) && !(options.body instanceof ArrayBuffer)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(options.headers || {}),
    },
  });
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    showAuthGate(true);
    throw new Error('Authentication required');
  }
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok) {
    throw new Error(data.error || data.stderr || `Request failed (${res.status})`);
  }
  return data;
}

function showAuthGate(visible) {
  $('auth-gate').classList.toggle('hidden', !visible);
  $('app-shell').classList.toggle('hidden', visible);
}

function selectTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle('active', isActive);
    if (isActive) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  if (tabName === 'preview' && state.selectedFile) loadPreview();
  if (tabName === 'inspect' && state.selectedFile) runInspectView(state.inspectMode);
}

function updateSelectedFileUI() {
  const name = state.selectedFile;
  $('active-file-label').textContent = name || 'No file selected';

  const encoded = name ? encodeURIComponent(name) : '';
  const downloadHref = name ? `/api/files/${encoded}/download` : '#';
  const previewHref = name ? `/api/files/${encoded}/preview${state.previewFit ? '?fit=1' : ''}` : '#';
  $('preview-download-link').setAttribute('href', downloadHref);
  $('preview-full-link').setAttribute('href', previewHref);

  // Sensible defaults in Edit tab based on extension
  if (name) {
    const ext = name.split('.').pop().toLowerCase();
    if (ext === 'pptx') {
      $('add-path-input').value = '/';
      $('add-type-input').value = 'slide';
      $('add-props-input').placeholder = 'title=New Slide\nbackground=1A1A2E';
    } else if (ext === 'xlsx') {
      $('add-path-input').value = '/Sheet1';
      $('add-type-input').value = 'row';
      $('add-props-input').placeholder = 'values=Item,Value';
    } else {
      $('add-path-input').value = '/body';
      $('add-type-input').value = 'paragraph';
      $('add-props-input').placeholder = 'text=Hello from iPhone!\nstyle=Heading1';
    }
  }

  renderFiles();
}

function renderFiles() {
  const list = $('files-list');
  $('file-count').textContent = String(state.files.length);
  list.innerHTML = '';

  if (!state.files.length) {
    const p = document.createElement('p');
    p.className = 'empty-state';
    p.textContent = 'No documents yet. Create or upload a .docx, .xlsx, or .pptx file.';
    list.appendChild(p);
    return;
  }

  for (const file of state.files) {
    const row = document.createElement('div');
    row.className = `file-row${state.selectedFile === file.name ? ' selected' : ''}`;
    row.setAttribute('role', 'listitem');

    // Sibling button for selecting the file (no nested interactive controls)
    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'file-select-btn';
    selectBtn.addEventListener('click', () => {
      state.selectedFile = file.name;
      updateSelectedFileUI();
      showToast(`Selected ${file.name}`);
      if (state.activeTab === 'preview') loadPreview();
      if (state.activeTab === 'inspect') runInspectView(state.inspectMode);
    });

    const pill = document.createElement('span');
    pill.className = `file-ext-pill ext-${file.ext}`;
    pill.textContent = file.ext;

    const meta = document.createElement('span');
    meta.className = 'file-meta';
    const nameEl = document.createElement('span');
    nameEl.className = 'file-name';
    nameEl.textContent = file.name;
    const subEl = document.createElement('span');
    subEl.className = 'file-sub';
    subEl.textContent = `${formatBytes(file.size)} · ${formatTime(file.modifiedAt)}`;
    meta.append(nameEl, subEl);
    selectBtn.append(pill, meta);

    // Sibling actions container
    const actions = document.createElement('div');
    actions.className = 'file-row-actions';

    const dlLink = document.createElement('a');
    dlLink.className = 'row-action-btn';
    dlLink.href = `/api/files/${encodeURIComponent(file.name)}/download`;
    dlLink.setAttribute('download', file.name);
    dlLink.setAttribute('aria-label', `Download ${file.name}`);
    dlLink.title = 'Download';
    dlLink.textContent = '↓';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'row-action-btn delete';
    delBtn.setAttribute('aria-label', `Delete ${file.name}`);
    delBtn.title = 'Delete';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', () => deleteFile(file.name));

    actions.append(dlLink, delBtn);
    row.append(selectBtn, actions);
    list.appendChild(row);
  }
}

async function loadFiles() {
  try {
    const data = await apiFetch('/api/files');
    state.files = data.files || [];
    if (state.selectedFile && !state.files.some((f) => f.name === state.selectedFile)) {
      state.selectedFile = null;
    }
    if (!state.selectedFile && state.files.length > 0) {
      state.selectedFile = state.files[0].name;
    }
    updateSelectedFileUI();
  } catch (err) {
    if (err.message !== 'Authentication required') showToast(err.message);
  }
}

async function loadInfo() {
  try {
    const info = await apiFetch('/api/info');
    $('version-badge').textContent = info.version ? `v${info.version.replace(/^v/i, '')}` : 'ready';
    state.authRequired = Boolean(info.authRequired);
    $('logout-btn').classList.toggle('hidden', !state.authRequired);
  } catch {
    // ignore
  }
}

async function deleteFile(name) {
  if (!confirm(`Delete "${name}"?`)) return;
  try {
    await apiFetch(`/api/files/${encodeURIComponent(name)}`, { method: 'DELETE' });
    showToast(`Deleted ${name}`);
    if (state.selectedFile === name) state.selectedFile = null;
    await loadFiles();
  } catch (err) {
    showToast(err.message);
  }
}

function loadPreview() {
  const empty = $('preview-empty');
  const wrap = $('preview-frame-wrap');
  const frame = $('preview-frame');
  if (!state.selectedFile) {
    empty.classList.remove('hidden');
    wrap.classList.add('hidden');
    frame.src = 'about:blank';
    return;
  }
  const url = `/api/files/${encodeURIComponent(state.selectedFile)}/preview?${state.previewFit ? 'fit=1&' : ''}t=${Date.now()}`;
  $('preview-full-link').setAttribute('href', `/api/files/${encodeURIComponent(state.selectedFile)}/preview${state.previewFit ? '?fit=1' : ''}`);
  empty.classList.add('hidden');
  wrap.classList.remove('hidden');
  frame.src = url;
}

async function runInspectView(mode) {
  if (!state.selectedFile) {
    $('inspect-output').textContent = 'Select a file from the Files tab first.';
    setBadge($('inspect-status'), 'No file', 'muted');
    return;
  }
  state.inspectMode = mode;
  document.querySelectorAll('.view-mode-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.mode === mode);
  });
  $('inspect-output-title').textContent = `View: ${mode}`;
  setBadge($('inspect-status'), 'Loading...', 'muted');
  try {
    const data = await apiFetch(`/api/files/${encodeURIComponent(state.selectedFile)}/view?mode=${encodeURIComponent(mode)}`);
    $('inspect-output').textContent = (data.stdout || data.stderr || '(empty output)').trim();
    setBadge($('inspect-status'), 'OK', 'ok');
  } catch (err) {
    $('inspect-output').textContent = err.message;
    setBadge($('inspect-status'), 'Error', 'err');
  }
}

async function runValidate() {
  if (!state.selectedFile) {
    showToast('Select a file first');
    return;
  }
  $('inspect-output-title').textContent = 'Validation';
  setBadge($('inspect-status'), 'Validating...', 'muted');
  try {
    const data = await apiFetch(`/api/files/${encodeURIComponent(state.selectedFile)}/validate`);
    const out = data.result ? JSON.stringify(data.result, null, 2) : data.stdout || 'Valid';
    $('inspect-output').textContent = out;
    const count = data.result?.data?.count ?? data.result?.count;
    setBadge($('inspect-status'), count === 0 ? 'Valid (0 issues)' : 'Done', count === 0 ? 'ok' : 'muted');
  } catch (err) {
    $('inspect-output').textContent = err.message;
    setBadge($('inspect-status'), 'Error', 'err');
  }
}

function parsePropsText(text) {
  const props = {};
  for (const rawLine of (text || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k) props[k] = v;
  }
  return props;
}

function wireEvents() {
  $('theme-toggle-btn').addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = $('auth-token-input').value.trim();
    const errEl = $('auth-error');
    errEl.classList.add('hidden');
    try {
      await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      $('auth-token-input').value = '';
      showAuthGate(false);
      await Promise.all([loadInfo(), loadFiles()]);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    showAuthGate(true);
  });

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  });

  $('create-file-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('new-file-name').value.trim() || `doc-${Date.now()}`;
    const type = $('new-file-type').value;
    const btn = $('create-file-btn');
    btn.disabled = true;
    try {
      const data = await apiFetch('/api/files', {
        method: 'POST',
        body: JSON.stringify({ name, type }),
      });
      $('new-file-name').value = '';
      state.selectedFile = data.file.name;
      await loadFiles();
      showToast(`Created ${data.file.name}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('upload-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await fetch(`/api/files/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      state.selectedFile = data.file.name;
      await loadFiles();
      showToast(`Uploaded ${data.file.name}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      e.target.value = '';
    }
  });

  $('refresh-files-btn').addEventListener('click', () => loadFiles());

  $('preview-fit-btn').addEventListener('click', () => {
    state.previewFit = !state.previewFit;
    const btn = $('preview-fit-btn');
    btn.classList.toggle('active', state.previewFit);
    btn.setAttribute('aria-pressed', String(state.previewFit));
    loadPreview();
  });

  $('preview-reload-btn').addEventListener('click', () => loadPreview());

  document.querySelectorAll('.view-mode-chip').forEach((chip) => {
    chip.addEventListener('click', () => runInspectView(chip.dataset.mode));
  });

  $('validate-btn').addEventListener('click', runValidate);

  $('query-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selectedFile) return showToast('Select a file first');
    const selector = $('query-selector-input').value.trim();
    if (!selector) return;
    $('inspect-output-title').textContent = `Query: ${selector}`;
    setBadge($('inspect-status'), 'Querying...', 'muted');
    try {
      const data = await apiFetch(`/api/files/${encodeURIComponent(state.selectedFile)}/query?selector=${encodeURIComponent(selector)}`);
      $('inspect-output').textContent = data.result ? JSON.stringify(data.result, null, 2) : (data.stdout || 'No matches');
      setBadge($('inspect-status'), 'OK', 'ok');
    } catch (err) {
      $('inspect-output').textContent = err.message;
      setBadge($('inspect-status'), 'Error', 'err');
    }
  });

  $('replace-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selectedFile) return showToast('Select a file first');
    const find = $('replace-find-input').value;
    const replace = $('replace-with-input').value;
    setBadge($('edit-status'), 'Replacing...', 'muted');
    try {
      const data = await apiFetch(`/api/files/${encodeURIComponent(state.selectedFile)}/replace`, {
        method: 'POST',
        body: JSON.stringify({ find, replace }),
      });
      $('edit-output').textContent = data.result ? JSON.stringify(data.result, null, 2) : (data.stdout || 'Done');
      setBadge($('edit-status'), 'OK', 'ok');
      showToast('Replace complete');
    } catch (err) {
      $('edit-output').textContent = err.message;
      setBadge($('edit-status'), 'Error', 'err');
    }
  });

  $('add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selectedFile) return showToast('Select a file first');
    const docPath = $('add-path-input').value.trim();
    const type = $('add-type-input').value.trim();
    const props = parsePropsText($('add-props-input').value);
    setBadge($('edit-status'), 'Adding...', 'muted');
    try {
      const data = await apiFetch(`/api/files/${encodeURIComponent(state.selectedFile)}/add`, {
        method: 'POST',
        body: JSON.stringify({ path: docPath, type, props }),
      });
      $('edit-output').textContent = data.result ? JSON.stringify(data.result, null, 2) : (data.stdout || 'Added');
      setBadge($('edit-status'), 'OK', 'ok');
      showToast(`Added ${type}`);
      await loadFiles();
    } catch (err) {
      $('edit-output').textContent = err.message;
      setBadge($('edit-status'), 'Error', 'err');
    }
  });

  document.querySelectorAll('.cli-preset').forEach((chip) => {
    chip.addEventListener('click', () => {
      const cmd = chip.dataset.cmd.replace('{file}', state.selectedFile || 'report.docx');
      $('cli-command-input').value = cmd;
    });
  });

  $('cli-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const command = $('cli-command-input').value.trim();
    if (!command) return;
    setBadge($('cli-status'), 'Running...', 'muted');
    try {
      const data = await apiFetch('/api/cli', {
        method: 'POST',
        body: JSON.stringify({ command }),
      });
      const text = [data.stdout, data.stderr ? `[stderr]\n${data.stderr}` : ''].filter(Boolean).join('\n').trim() || '(no output)';
      $('cli-output').textContent = text;
      setBadge($('cli-status'), data.ok ? 'Exit 0' : `Exit ${data.exitCode}`, data.ok ? 'ok' : 'err');
      await loadFiles();
    } catch (err) {
      $('cli-output').textContent = err.message;
      setBadge($('cli-status'), 'Blocked / Error', 'err');
    }
  });
}

async function boot() {
  initTheme();
  wireEvents();
  try {
    const auth = await apiFetch('/api/auth/status');
    state.authRequired = Boolean(auth.authRequired);
    if (auth.authRequired && !auth.authenticated) {
      showAuthGate(true);
      return;
    }
    showAuthGate(false);
    await Promise.all([loadInfo(), loadFiles()]);
  } catch (err) {
    showToast(err.message);
  }
}

boot();
