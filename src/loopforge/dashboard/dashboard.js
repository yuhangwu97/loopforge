const BASE = '';
const byId = id => document.getElementById(id);
const icon = name => `<svg class="i" aria-hidden="true"><use href="/assets/icons.svg#${name}"/></svg>`;
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');

const statusLabels = {
  awaiting_approval:'Needs review', planning:'Planning', acting:'Acting', evaluating:'Evaluating',
  deciding:'Deciding', idle:'Idle', paused:'Paused', done:'Completed', failed:'Failed', cancelled:'Cancelled'
};
const groups = [
  ['all', 'All tasks', 'strategies'], ['awaiting_approval', 'Needs review', 'clock'],
  ['running', 'Running', 'running'], ['done', 'Completed', 'done'], ['failed', 'Failed', 'failed']
];
const isRunning = status => ['planning', 'acting', 'evaluating', 'deciding'].includes(status);
const statusGroup = status => isRunning(status) ? 'running' : status;
const badge = status => `<span class="badge ${esc(statusGroup(status))}">${esc(statusLabels[status] || status)}</span>`;
const pageSize = 15;
let tasks = [], page = 0, selectedId = null, view, refreshId = 0, environmentId = 0;
let demoPending = false, poll;

function toast(message, type='info') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = message;
  byId('toasts').appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

async function api(path, options) {
  const response = await fetch(BASE + '/api/v1/' + path, {signal: AbortSignal.timeout(15000), ...options});
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    if (response.status === 401 && window.sessionRole) location.reload();
    throw Object.assign(new Error(typeof error.detail === 'string' ? error.detail : 'Request failed (' + response.status + ')'), {status:response.status});
  }
  return response.json();
}

function switchView(name) {
  if (location.hash !== '#' + name) history.pushState(null, '', '#' + name);
  route();
}

async function openTask(id) {
  switchView('tasks/' + encodeURIComponent(id));
  await refresh();
}

function route() {
  const [name, id] = location.hash.slice(1).split('/');
  const tabs = [...document.querySelectorAll('[data-view]')];
  view = tabs.some(a => a.dataset.view === name) ? name : 'tasks';
  if (view === 'access' && window.sessionRole !== 'owner') view = 'tasks';
  selectedId = view === 'tasks' && /^[a-f0-9]{12}$/.test(id) ? id : null;
  for (const link of tabs) {
    const active = link.dataset.view === view;
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
    byId('view-' + link.dataset.view).classList.toggle('hidden', !active);
    byId('toolbar-' + link.dataset.view)?.classList.toggle('hidden', !active);
  }
  byId('crumb').textContent = view[0].toUpperCase() + view.slice(1);
  byId('crumb').href = '#' + view;
  byId('crumb-task').hidden = !selectedId;
  byId('crumb-task').textContent = selectedId || '';
  document.querySelector('.crumb-parent').textContent = ['environment','access','executors'].includes(view) ? 'Settings' : 'Workspace';
  document.title = (selectedId || byId('crumb').textContent) + ' · LoopForge';
  byId('detail').hidden = !selectedId;
  byId('task-home').hidden = Boolean(selectedId);
  document.body.classList.remove('menu-open');
  syncMenu();
  window.scrollTo(0,0);
  if (view === 'projects') projectsPage.load();
  if (view === 'executors') executorsPage.load();
  if (view === 'access') loadAccess();
  if (view === 'strategies') loadStrategies();
  if (view === 'environment') loadEnvironment();
  if (view === 'workflows') workflowEditor.connect();
  if (view === 'agents') workflowEditor.roles();
  if (selectedId && byId('detail').dataset.id !== selectedId) {
    byId('detail').textContent = 'Loading task…';
    delete byId('detail').dataset.id;
  }
}

function connection(online) {
  byId('offline').hidden = online;
  byId('connection').textContent = online ? 'Connected' : 'Disconnected';
  byId('connection').className = online ? 'online' : 'offline';
}

async function refresh(force = false) {
  const version = ++refreshId;
  clearTimeout(poll);
  try {
    const list = await api('loops');
    if (version !== refreshId) return;
    const changed = JSON.stringify(list) !== JSON.stringify(tasks);
    const previous = tasks.find(t => t.id === selectedId);
    const initial = !byId('loading').hidden;
    tasks = list;
    connection(true);
    byId('loading').hidden = true;
    if (changed || initial || force) {
      byId('task-count').textContent = tasks.length;
      byId('task-count').hidden = !tasks.length;
      byId('welcome').hidden = !!tasks.length;
      byId('history').hidden = !tasks.length;
      document.querySelector('.heading [data-demo]').hidden = !tasks.length;
      updateStrategies();
      renderTable();
    } else {
      document.querySelectorAll('time[datetime]').forEach(t => t.textContent=timeAgo(t.dateTime));
    }
    const task = tasks.find(t => t.id === selectedId);
    const needsDetail = selectedId !== byId('detail').dataset.id || !lastDetail;
    if (selectedId && (needsDetail || force || isRunning(task?.status) ||
        JSON.stringify(previous) !== JSON.stringify(task))) {
      await showDetail(selectedId);
    }
  } catch {
    if (version !== refreshId) return;
    connection(false);
    byId('loading').textContent = 'Waiting for the server…';
  } finally {
    if (version === refreshId) {
      const busy = tasks.some(t => isRunning(t.status) || t.status === 'idle');
      poll = setTimeout(() => refresh(), busy ? 1800 : 6000);
    }
  }
}

async function runDemo() {
  if (demoPending) return;
  demoPending = true;
  const buttons = document.querySelectorAll('[data-demo]');
  buttons.forEach(b => b.disabled = true);
  try {
    const task = await api('demo', {method:'POST'});
    await openTask(task.id);
  } catch (error) {
    toast('Could not start demo. ' + error.message, 'error');
  } finally {
    demoPending = false;
    buttons.forEach(b => b.disabled = false);
  }
}

function timeAgo(iso) {
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
  return Math.floor(seconds / 86400) + 'd ago';
}

function updateStrategies() {
  const menu = byId('strategy'), previous = menu.value;
  const values = [...new Set(tasks.map(t => t.strategy))].sort();
  menu.replaceChildren(new Option('All strategies',''), ...values.map(s => new Option(s,s)));
  if (values.includes(previous)) menu.value = previous;
}

function renderTable() {
  const query = byId('search').value.toLowerCase().trim();
  const strategy = byId('strategy').value, status = byId('status').value;
  const matches = tasks.filter(t => (!strategy || strategy === t.strategy) &&
    (!query || [t.id,t.name,t.last_action].some(v => v?.toLowerCase().includes(query))));
  const belongs = (t, key) => key === 'all' || statusGroup(t.status) === key;
  for (const button of byId('groups').children) {
    const key = button.dataset.group;
    button.setAttribute('aria-pressed', String(key === status));
    button.querySelector('strong').textContent = matches.filter(t => belongs(t,key)).length;
  }
  const filtered = matches.filter(t => belongs(t,status));
  page = Math.min(page, Math.max(0, Math.ceil(filtered.length/pageSize) - 1));
  const offset = page * pageSize;
  byId('tbody').innerHTML = filtered.slice(offset,offset + pageSize).map(t => {
    const info = t.last_action || t.id;
    const pending = t.status === 'awaiting_approval' && t.review_available && window.sessionRole === 'owner';
    const hasScore = t.current_round > 1 || ['done','failed'].includes(t.status);
    return `<tr>
      <td><a class="task-name" href="#tasks/${encodeURIComponent(t.id)}">${esc(t.name)}</a>
        <small title="${esc(info)}">${esc(info)}</small></td>
      <td>${t.interrupted ? '<span class="badge failed">Interrupted</span>' : badge(t.status)}</td>
      <td><code>${esc(t.strategy)}</code></td>
      <td>${t.current_round}</td><td><code>${hasScore ? t.best_score.toFixed(2) : '—'}</code></td>
      <td><time datetime="${esc(t.created_at)}" title="${esc(new Date(t.created_at).toLocaleString())}">${timeAgo(t.created_at)}</time></td>
      <td class="row-action">${pending ? 'Review diff' : ''}${icon('right')}</td>
    </tr>`;
  }).join('');
  byId('no-results').hidden = filtered.length > 0;
  byId('pages').hidden = filtered.length <= pageSize;
  byId('range').textContent = `${offset + 1}–${Math.min(offset + pageSize,filtered.length)} of ${filtered.length}`;
  byId('prev').disabled = page === 0;
  byId('next').disabled = offset + pageSize >= filtered.length;
}

async function loadStrategies() {
  const list = byId('strategy-list');
  try {
    const strategies = await api('strategies');
    const colors = {fix:'violet', review:'blue', refactor:'teal', optimize:'orange', generate:'violet'};
    list.innerHTML = strategies.map(s => `
      <button class="dir-row" data-strategy="${esc(s.name)}">
        <span class="tile ${Object.hasOwn(colors,s.name) ? colors[s.name] : 'blue'}">${icon(Object.hasOwn(colors,s.name) ? s.name : 'strategies')}</span>
        <span><strong>${esc(s.name)}</strong><small>${esc(s.description)}</small></span>
        <span class="text-btn">New task ${icon('arrow')}</span>
      </button>`).join('');
    list.querySelectorAll('button').forEach(b => {
      if (window.sessionRole === 'owner') b.onclick = () => openDialog(b.dataset.strategy);
      else b.disabled = true;
    });
  } catch (e) { list.textContent = 'Could not load strategies. ' + e.message; }
}

async function loadEnvironment() {
  const version = ++environmentId;
  const panel = byId('environment');
  panel.textContent = 'Checking server configuration…';
  try {
    const env = await api('environment');
    if (version !== environmentId) return;
    byId('version').textContent = 'v' + env.version;
    const row = (name, info, ok, key=false) => `
      <div class="dir-row"><span><strong>${name}</strong><small>${info}</small></span>
      <span class="badge ${ok ? 'done' : 'idle'}">${key ? ok ? 'Configured' : 'Not set' : ok ? 'Detected' : 'Not found'}</span></div>`;
    panel.innerHTML = `
      <p>Default model &nbsp; <code>${esc(env.default_model || 'Check LOOPFORGE_MODEL')}</code></p>
      <div class="section-heading"><h2>Local tools</h2></div>
      <div class="directory">
        ${row('Git', 'Required for isolated workflows', env.git)}
        ${row('Docker CLI', 'Optional for offline checks in a sandbox', env.docker)}
        ${row('Codex CLI', 'Use codex as an executor', env.runners.codex)}
        ${row('Claude Code CLI', 'Use claude-code as an executor', env.runners['claude-code'])}
      </div>
      <div class="section-heading"><h2>Model API keys</h2></div>
      <div class="directory">
        ${row('Anthropic','ANTHROPIC_API_KEY',env.api_keys.anthropic,true)}
        ${row('DeepSeek','DEEPSEEK_API_KEY',env.api_keys.deepseek,true)}
        ${row('OpenAI','OPENAI_API_KEY',env.api_keys.openai,true)}
      </div>
      <p class="note">This checks for executables and environment variables only. It does not verify logins, API access, Docker images or remote workers. Restart the server after changing its environment.</p>`;
  } catch (e) {
    if (version === environmentId) panel.textContent = 'Could not check setup. ' + e.message;
  }
}

const mobile = matchMedia('(max-width: 760px)');
function syncMenu() {
  const open = mobile.matches ? document.body.classList.contains('menu-open') : !document.body.classList.contains('compact');
  byId('sidebar-toggle').setAttribute('aria-expanded', String(open));
  byId('sidebar').inert = mobile.matches && !open;
}

function initDashboard() {
  byId('access-note').textContent = window.sessionRole === 'operator'
    ? 'Open Projects to start a Docker workflow. Changes require the workspace owner.'
    : 'You have read-only access. Browse projects, runs and results here.';
  if (window.sessionRole === 'viewer') byId('wf-run').hidden = true;
  if (window.sessionRole === 'operator') {
    byId('wf-sandbox').disabled = byId('wf-target').readOnly = true;
  }
  for (const [key, name, glyph] of groups) {
    const button = document.createElement('button');
    button.dataset.group = key;
    button.innerHTML = `${icon(glyph)} ${name}<strong>0</strong>`;
    button.onclick = () => {
      byId('status').value = key;
      page = 0;
      renderTable();
    };
    byId('groups').appendChild(button);
    byId('status').add(new Option(key === 'all' ? 'All statuses' : name, key));
  }
  for (const key of ['idle','paused','cancelled']) byId('status').add(new Option(statusLabels[key],key));
  for (const id of ['strategy','status','search']) byId(id).oninput = () => { page = 0; renderTable(); };
  byId('clear').onclick = () => {
    byId('search').value = byId('strategy').value = '';
    byId('status').value = 'all';
    page = 0;
    renderTable();
  };
  byId('prev').onclick = () => { page--; renderTable(); };
  byId('next').onclick = () => { page++; renderTable(); };
  byId('tbody').onclick = event => {
    if (event.target.closest('a') || window.getSelection().toString()) return;
    event.target.closest('tr')?.querySelector('a').click();
  };
  document.querySelectorAll('[data-demo]').forEach(b => b.onclick = runDemo);
  byId('reload').onclick = async () => {
    byId('reload').disabled = true;
    if (view === 'projects') projectsPage.load();
    if (view === 'executors') executorsPage.load();
    if (view === 'access') loadAccess();
    if (view === 'strategies') loadStrategies();
    if (view === 'environment') loadEnvironment();
    if (view === 'workflows') workflowEditor.connect();
    await refresh(true);
    byId('reload').disabled = false;
  };
  byId('sidebar-toggle').onclick = () => {
    document.body.classList.toggle(mobile.matches ? 'menu-open' : 'compact');
    syncMenu();
    if (document.body.classList.contains('menu-open')) byId('sidebar').querySelector('a').focus();
  };
  const closeMenu = () => {
    document.body.classList.remove('menu-open');
    syncMenu();
  };
  mobile.addEventListener('change',closeMenu);
  byId('sidebar').onclick = event => { if (event.target.closest('a')) closeMenu(); };
  byId('scrim').onclick = closeMenu;
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeMenu();
    if (e.key === '/' && view === 'tasks' && !selectedId && tasks.length && !e.metaKey && !e.ctrlKey &&
        !document.body.classList.contains('menu-open') && !document.querySelector('dialog[open]') && !e.target.closest('input,textarea,select')) {
      e.preventDefault();
      byId('search').focus();
    }
  });
  window.addEventListener('hashchange', () => { route(); refresh(true); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  route();
  if (view !== 'environment') loadEnvironment();
  refresh();
}

function openWorkflowProject(path) {
  byId('wf-target').value = path;
  byId('wf-files').value = '';
  switchView('workflows');
}

function fillProjects(select, input, projects, registeredOnly = false) {
  select.replaceChildren(new Option(registeredOnly ? 'Choose a registered project' : 'Custom path', ''));
  for (const item of projects) {
    const option = new Option(item.name + (item.available ? '' : ' · unavailable'), item.path);
    option.disabled = !item.available;
    select.add(option);
  }
  function sync() {
    const match = projects.find(p => p.available && p.path === input.value);
    select.value = match?.path || '';
    if (registeredOnly && !match) input.value = '';
  }
  sync();
  select.onchange = () => {
    input.value = select.value;
    input.dispatchEvent(new Event('input', {bubbles:true}));
    if (!select.value && !registeredOnly) input.focus();
  };
  input.oninput = sync;
}
