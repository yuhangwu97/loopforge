const BASE = '';
const byId = id => document.getElementById(id);
const icon = name => `<svg class="i" aria-hidden="true"><use href="/assets/icons.svg#${name}"/></svg>`;
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');

const statusLabels = {
  awaiting_approval:t('待审批','Needs review'),planning:t('规划中','Planning'),acting:t('执行中','Acting'),
  evaluating:t('检查中','Evaluating'),deciding:t('评估中','Deciding'),idle:t('等待中','Idle'),paused:t('已暂停','Paused'),
  done:t('已完成','Completed'),failed:t('失败','Failed'),cancelled:t('已取消','Cancelled')
};
const groups = [
  ['all', t('全部','All')], ['awaiting_approval', statusLabels.awaiting_approval],
  ['running', t('运行中','Running')], ['done', statusLabels.done], ['failed', statusLabels.failed]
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
  let response;
  try {
    response = await fetch(BASE + '/api/v1/' + path, {signal: AbortSignal.timeout(15000), ...options});
  } catch (error) {
    throw new Error(error.name === 'TimeoutError' ? t('请求超时。','Request timed out.') : t('无法连接到服务。','Could not reach the server.'));
  }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    if (response.status === 401 && window.sessionRole) location.reload();
    throw Object.assign(new Error(apiError(error.detail,response.status)), {status:response.status, detail:error.detail});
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
  byId('crumb').textContent = tabs.find(a=>a.dataset.view===view).querySelector('span').textContent;
  byId('crumb').href = '#' + view;
  byId('crumb-task').hidden = !selectedId;
  byId('crumb-task').textContent = selectedId || '';
  document.querySelector('.crumb-parent').textContent = ['environment','access','executors'].includes(view) ? t('设置','Settings') : t('工作区','Workspace');
  document.title = (selectedId || byId('crumb').textContent) + ' · LoopForge';
  byId('detail').hidden = !selectedId;
  byId('task-home').hidden = Boolean(selectedId);
  document.body.classList.remove('menu-open');
  syncMenu();
  window.scrollTo(0,0);
  if (view === 'tasks' && !selectedId) loadHome();
  if (view === 'deliveries') window.deliveryDesk.load(id);
  if (view === 'knowledge') window.knowledgeDesk.load(id);
  if (view === 'projects') projectsPage.load();
  if (view === 'templates') templateCenter.load();
  if (view === 'executors') executorsPage.load();
  if (view === 'access') loadAccess();
  if (view === 'strategies') loadStrategies();
  if (view === 'environment') loadEnvironment();
  if (view === 'workflows') workflowEditor.connect();
  if (view === 'agents') workflowEditor.roles();
  if (selectedId && byId('detail').dataset.id !== selectedId) {
    byId('detail').textContent = t('正在读取任务…','Loading task…');
    delete byId('detail').dataset.id;
  }
}

function connection(online) {
  byId('offline').hidden = online;
  byId('connection').textContent = online ? t('已连接','Connected') : t('连接中断','Disconnected');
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
      byId('welcome').hidden = !!tasks.length;
      byId('history').hidden = !tasks.length;
      if (!tasks.length) byId('welcome').innerHTML = icon('tasks') + '<strong>' + t('还没有任务记录','No tasks yet') + '</strong><p>' +
        (window.sessionRole === 'viewer' ? t('成员发起任务后，可在这里查看进度和结果。','Shared tasks will appear here.') :
        t('启动任务后，在这里查看进度、审批修改和阅读报告。','Track progress, review changes and read results here once a task starts.')) + '</p>';
      updateScope();
    } else {
      byId('tbody').querySelectorAll('time[datetime]').forEach(t => t.textContent=timeAgo(t.dateTime));
    }
    const task = tasks.find(t => t.id === selectedId);
    const needsDetail = selectedId !== byId('detail').dataset.id || !lastDetail;
    if (selectedId && (needsDetail || force || isRunning(task?.status) ||
        JSON.stringify(previous) !== JSON.stringify(task))) {
      await showDetail(selectedId);
      if (force && selectedId) window.refreshTaskDelivery?.(selectedId);
    }
  } catch {
    if (version !== refreshId) return;
    connection(false);
    byId('loading').textContent = t('正在等待服务恢复…','Waiting for the server…');
  } finally {
    if (version === refreshId) {
      const busy = tasks.some(t => isRunning(t.status) || t.status === 'idle');
      const activeDetail = tasks.some(t => t.id === selectedId && (isRunning(t.status) || t.status === 'idle'));
      poll = setTimeout(() => refresh(), activeDetail ? 950 : busy ? 1800 : 6000);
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
    homeScope = 'all';
    await openTask(task.id);
  } catch (error) {
    toast(t('无法启动演示。','Could not start demo. ') + error.message, 'error');
  } finally {
    demoPending = false;
    buttons.forEach(b => b.disabled = false);
  }
}

function timeAgo(iso) {
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return t('刚刚','Just now');
  if (seconds < 3600) return Math.floor(seconds / 60) + t(' 分钟前','m ago');
  if (seconds < 86400) return Math.floor(seconds / 3600) + t(' 小时前','h ago');
  return new Date(iso).toLocaleDateString(t('zh-CN','en'), {month:'short',day:'numeric'});
}

function updateStrategies() {
  const menu = byId('strategy'), previous = menu.value;
  const values = [...new Set(scopedTasks().map(task => task.strategy))].sort();
  menu.replaceChildren(new Option(t('全部类型','All types'),''), ...values.map(s => new Option(strategyLabel(s),s)));
  if (values.includes(previous)) menu.value = previous;
}

function showAttention() {
  const strip = byId('attention');
  const visible = scopedTasks();
  const approvals = visible.filter(item => item.status === 'awaiting_approval' && item.review_available);
  const failures = visible.filter(item => item.status === 'failed' && !item.retried_as);
  const proposals = visible.filter(item=>item.decision_status === 'proposed');
  const item = approvals.at(-1) || proposals.at(-1) || failures[0];
  strip.hidden = !item || window.sessionRole !== 'owner';
  if (strip.hidden) return;
  const waiting = approvals.length > 0, proposal = item.decision_status === 'proposed';
  const title = waiting ? t(approvals.length+' 项修改待审批',approvals.length+' awaiting review')
    : proposal ? t(proposals.length+' 项架构决策待评审',proposals.length+' ADRs awaiting review')
    : t(failures.length+' 个任务未完成',failures.length+' failed');
  strip.className = waiting || proposal ? 'pending' : 'issues';
  strip.innerHTML = `${icon(waiting?'clock':proposal?'book':'failed')}<strong>${title}</strong><span>${esc(displayTaskName(item))}</span>
    <a href="#tasks/${encodeURIComponent(item.id)}" class="text-btn">${waiting?t('查看差异','Review diff'):proposal?t('评审提案','Review ADR'):t('查看原因','Inspect failure')}${icon('arrow')}</a>`;
}

function displayTaskName(item) {
  if (item.web_kind === 'demo') return t('演示 · 修复加法错误',item.name);
  if (item.name === 'Project health' && item.strategy === 'workflow') return t('Python 项目检查',item.name);
  return item.name;
}

function decisionLabel(item) {
  return ({proposed:t('ADR 待评审','ADR pending'),accepted:t('ADR 已接受','ADR accepted'),
    rejected:t('ADR 已拒绝','ADR rejected')})[item.decision_status] || '';
}

function taskRow(item) {
  const workflow = item.strategy === 'workflow';
  const project = taskProject(item);
  const detail = '#tasks/' + encodeURIComponent(item.id);
  const progress = workflow && item.step_count
    ? `<progress aria-label="${t('已完成步骤','Completed steps')}" value="${item.completed_steps}" max="${item.step_count}"></progress><span>${item.completed_steps}/${item.step_count} ${t('步','steps')}</span>`
    : item.current_round ? t('第 '+item.current_round+' 轮','Round '+item.current_round) : '—';
  const pending = item.status === 'awaiting_approval' && item.review_available;
  const action = pending ? t('查看差异','Review diff') : item.status === 'failed' ? t('查看原因','Inspect')
    : item.decision_status === 'proposed' && window.sessionRole === 'owner' ? t('评审提案','Review ADR')
    : item.status === 'done' ? t('查看结果','View results') : t('查看详情','Details');
  const name = displayTaskName(item);
  const undo = item.rolled_back_to == null ? '' : item.rolled_back_to
    ? t('已部分回滚','Partially rolled back') : t('已回滚','Rolled back');
  const secondary = [undo,decisionLabel(item),project,strategyLabel(item.strategy)].filter(Boolean).join(' · ');
  const created = `<time datetime="${esc(item.created_at)}" title="${esc(new Date(item.created_at).toLocaleString())}">${timeAgo(item.created_at)}</time>`;
  const glyph = item.web_kind === 'demo' ? 'play' : ['workflow','fix','review','generate','refactor','optimize'].includes(item.strategy) ?
    (workflow ? 'workflows' : item.strategy) : 'tasks';
  return `<tr>
    <td><div class="task-cell"><span class="tile ${workflow?'violet':'blue'}">${icon(glyph)}</span>
      <div><a class="task-name" href="${detail}" title="${esc(item.name)}">${esc(name)}</a>
        <small title="${esc(secondary)}"><span>${esc(secondary || item.id)}</span>${created}</small></div></div></td>
    <td>${item.interrupted ? '<span class="badge failed">'+t('已中断','Interrupted')+'</span>' : badge(item.status)}</td>
    <td><div class="task-progress ${esc(statusGroup(item.status))}">${progress}</div></td>
    <td>${item.reports_only ? t('仅文档','Reports') : item.sandbox ? 'Docker' : t('本机','Host')}</td>
    <td>${created}</td>
    <td class="row-action"><a href="${detail}" aria-label="${esc(action+' · '+name)}">${action}${icon('right')}</a></td>
  </tr>`;
}

function renderTable() {
  const query = byId('search').value.toLowerCase().trim();
  const strategy = byId('strategy').value, status = byId('status').value || 'all';
  const matches = scopedTasks().filter(item => (!strategy || strategy === item.strategy) &&
    (!query || [item.id,item.name,item.last_action,item.target_path,decisionLabel(item),item.decision_status,taskProject(item),strategyLabel(item.strategy),
      displayTaskName(item)].some(v => v?.toLowerCase().includes(query))));
  const belongs = (item,key) => key === 'all' || statusGroup(item.status) === key;
  for (const button of byId('groups').children) {
    const key = button.dataset.group;
    button.setAttribute('aria-pressed',String(key === status));
    const count = matches.filter(item => belongs(item,key)).length;
    button.querySelector('strong').textContent = count;
    button.classList.toggle('nonzero',count>0);
  }
  const select = byId('status');
  select.classList.toggle('extra', status !== 'all' && !select.selectedOptions[0]?.hidden);
  const filtered = matches.filter(item => belongs(item,status));
  page = Math.min(page,Math.max(0,Math.ceil(filtered.length/pageSize)-1));
  const offset = page * pageSize;
  byId('tbody').innerHTML = filtered.slice(offset,offset+pageSize).map(taskRow).join('');
  byId('no-results').hidden = filtered.length > 0;
  byId('pages').hidden = filtered.length <= pageSize;
  byId('range').textContent = `${offset+1}–${Math.min(offset+pageSize,filtered.length)} / ${filtered.length}`;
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
        <span><strong>${esc(strategyLabel(s.name))}</strong><small>${esc(strategyHelp(s.name) || s.description)}</small></span>
        <span class="text-btn">${t('新建任务','New task')} ${icon('arrow')}</span>
      </button>`).join('');
    list.querySelectorAll('button').forEach(b => {
      if (window.sessionRole === 'owner') b.onclick = () => openDialog(b.dataset.strategy);
      else b.disabled = true;
    });
  } catch (e) { list.textContent = t('无法读取任务类型。','Could not load strategies. ') + e.message; }
}

async function loadEnvironment() {
  const version = ++environmentId;
  const panel = byId('environment');
  panel.textContent = t('正在检查服务配置…','Checking server configuration…');
  try {
    const env = await api('environment');
    if (version !== environmentId) return;
    byId('version').textContent = 'v' + env.version;
    const row = (name, info, ok, key=false) => `
      <div class="dir-row"><span><strong>${name}</strong><small>${info}</small></span>
      <span class="badge ${ok ? 'done' : 'idle'}">${key ? ok ? t('已配置','Configured') : t('未配置','Not set') : ok ? t('已检测到','Detected') : t('未检测到','Not found')}</span></div>`;
    panel.innerHTML = `
      <p>${t('默认模型','Default model')} &nbsp; <code>${esc(env.default_model || 'Check LOOPFORGE_MODEL')}</code></p>
      <div class="section-heading"><h2>${t('本机工具','Local tools')}</h2></div>
      <div class="directory">
        ${row('Git', t('工作流需要 Git 仓库','Required for isolated workflows'), env.git)}
        ${row('Docker CLI', t('用于离线沙箱检查','Optional for offline checks in a sandbox'), env.docker)}
        ${row('Codex CLI', t('使用 codex 执行任务','Use codex as an executor'), env.runners.codex)}
        ${row('Claude Code CLI', t('使用 claude-code 执行任务','Use claude-code as an executor'), env.runners['claude-code'])}
      </div>
      <div class="section-heading"><h2>${t('模型 API 密钥','Model API keys')}</h2></div>
      <div class="directory">
        ${row('Anthropic','ANTHROPIC_API_KEY',env.api_keys.anthropic,true)}
        ${row('DeepSeek','DEEPSEEK_API_KEY',env.api_keys.deepseek,true)}
        ${row('OpenAI','OPENAI_API_KEY',env.api_keys.openai,true)}
      </div>
      <p class="note">${t('只检测命令与密钥是否存在。不会验证登录、API 权限、镜像或远程工作进程。更新环境变量后请重启服务。','This checks executables and keys only. It does not verify logins, API access, images or remote workers. Restart after changing the environment.')}</p>`;
  } catch (e) {
    if (version === environmentId) panel.textContent = t('无法检查环境。','Could not check setup. ') + e.message;
  }
}

const mobile = matchMedia('(max-width: 760px)');
function syncMenu() {
  const open = mobile.matches ? document.body.classList.contains('menu-open') : !document.body.classList.contains('compact');
  byId('sidebar-toggle').setAttribute('aria-expanded', String(open));
  byId('sidebar').inert = mobile.matches && !open;
}

const compactHistory = matchMedia('(max-width: 610px)');
function syncHistoryFilters() {
  // On a phone, move less urgent filters to More without resetting the selection.
  const select = byId('status');
  const current = select.value;
  for (const [index, [key, name]] of groups.entries()) {
    const inMenu = compactHistory.matches && ['done','failed'].includes(key);
    byId('groups').children[index].hidden = inMenu;
    const option = select.options[index];
    option.textContent = inMenu ? name : t('更多状态','More');
    option.hidden = option.disabled = !inMenu && key !== 'all';
  }
  select.value = current;
  renderTable();
}

function initDashboard() {
  byId('access-note').textContent = window.sessionRole === 'operator'
    ? t('可以在已接入项目上运行 Docker 检查。写回修改需要所有者审批。','You can run Docker checks on connected projects. Changes require the owner.')
    : t('你有只读权限，可以查看项目、任务和运行结果。','You have read-only access. Browse projects, runs and results here.');
  if (window.sessionRole === 'viewer') byId('wf-run').hidden = true;
  if (window.sessionRole === 'operator') {
    byId('wf-sandbox').disabled = byId('wf-target').readOnly = true;
  }
  byId('home-add').onclick = () => projectsPage.add();
  for (const [key, name] of groups) {
    const button = document.createElement('button');
    button.dataset.group = key;
    button.innerHTML = `${name}<strong>0</strong>`;
    button.onclick = () => {
      byId('status').value = key;
      page = 0;
      renderTable();
    };
    byId('groups').appendChild(button);
    byId('status').add(new Option(name, key));
  }
  for (const key of ['idle','paused','cancelled']) byId('status').add(new Option(statusLabels[key],key));
  compactHistory.addEventListener('change',syncHistoryFilters);
  syncHistoryFilters();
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
    if (event.target.closest('a') || window.getSelection()?.type === 'Range') return;
    event.target.closest('tr')?.querySelector('a').click();
  };
  document.querySelectorAll('[data-demo]').forEach(b => b.onclick = runDemo);
  byId('reload').onclick = async () => {
    byId('reload').disabled = true;
    if (view === 'tasks' && !selectedId) await loadHome();
    if (view === 'deliveries') await window.deliveryDesk.load(location.hash.split('/')[1]);
    if (view === 'knowledge') await window.knowledgeDesk.load(location.hash.split('/')[1]);
    if (view === 'projects') await projectsPage.load();
    if (view === 'templates') await templateCenter.load();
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
  if (byId('wf-target').value !== path && workflowEditor.hasUnsavedChanges() &&
      !confirm(t('当前编辑器有未保存的内容。保留工作流并切换到新项目？','Keep the unsaved workflow and change its target project?'))) return;
  byId('wf-target').value = path;
  byId('wf-files').value = '';
  switchView('workflows');
}

function fillProjects(select, input, projects, registeredOnly = false) {
  select.replaceChildren(new Option(registeredOnly ? t('选择已接入的项目','Choose a registered project') : t('自定义路径','Custom path'), ''));
  for (const item of projects) {
    const option = new Option(item.name + (item.available ? '' : t(' · 不可用',' · unavailable')), item.path);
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
