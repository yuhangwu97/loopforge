// A fresh specification for each caller. Editing a canvas never changes quick checks.
window.projectHealthSpec = () => ({
  version:1, name:'Project health', timeout:120, sandbox:true,
  dag:{
    concurrency:3,
    needs:{Workspace:[], Syntax:['Workspace'], Inventory:['Workspace'], Summary:['Syntax','Inventory']}
  },
  steps:[
    {name:'Workspace', command:'python --version > runtime.txt', outputs:['runtime.txt']},
    {name:'Syntax', command:"python -m compileall -q . && echo 'Syntax OK' > syntax.txt", outputs:['syntax.txt']},
    {name:'Inventory', command:`python -c "from pathlib import Path; print(len(list(Path('.').rglob('*.py'))), 'Python files')" > files.txt`, outputs:['files.txt']},
    {name:'Summary', inputs:['runtime.txt','syntax.txt','files.txt'],
      command:'cat runtime.txt syntax.txt files.txt > summary.txt && cat summary.txt', outputs:['summary.txt']}
  ]
});

const workflowEditor = (() => {
  let catalog = [], defaultModel;
  function fillPresets(menu,model) {
    menu.replaceChildren(new Option(t('从已配置的模型中选择…','Select a configured model…'),''),
      ...catalog.map(id => new Option(id,id)));
    menu.value = catalog.includes(model) ? model : '';
  }
  function modelChoices(info) {
    defaultModel = info.default_model;
    catalog = info.models.map(m => m.id);
    el('executors').replaceChildren(...catalog.map(id => new Option(id,id)));
    const menu = el('preset');
    if (menu) fillPresets(menu,modelOf(current[selected]));
  }
  window.addEventListener('executors-changed', e => modelChoices(e.detail));
  const el = name => document.getElementById('wf-' + name);
  const runners = {'codex':'Codex CLI', 'claude-code':'Claude Code CLI'};
  const stepNames = {report:'Report', loop:'Agent', check:'Check', branch:'Branch', parallel:'Parallel', review:'Review'};
  // Localize the UI, not the identifiers used by the graph or exported YAML.
  const kinds = {
    report:t('报告',stepNames.report), loop:t('智能体',stepNames.loop), check:t('检查',stepNames.check),
    branch:t('条件分支',stepNames.branch), parallel:t('并行',stepNames.parallel), review:t('评审',stepNames.review)
  };
  const templateLabels = {
    'Repair and review':'修复并评审', 'Local checks':'本地检查', 'Parallel Python checks':'并行检查 Python 项目',
    'Agent team':'多角色协作', 'Project health':'Python 项目检查', 'New DAG':'新建工作流图'
  };
  const nodeLabels = {
    pending:t('等待中','Pending'), running:t('运行中','Running'), done:t('已完成','Done'),
    failed:t('失败','Failed'), cancelled:t('已取消','Cancelled')
  };
  const nodeStatus = state => nodeLabels[state] || state || '';
  const icons = {
    report:'M5 3h10l4 4v14H5zM9 11h6M9 15h6M14 3v5h5',
    loop:'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
    check:'M4 12l5 5L20 6',
    branch:'M12 21v-6Q12 10 5 9V3M2 6l3-3 3 3M12 15Q12 10 19 9V3M16 6l3-3 3 3',
    parallel:'M12 2v4m0 12v4M6 14v-4m12 4v-4M6 10V6h12v4M6 14v4h12v-4',
    review:'M10 3a7 7 0 1 0 0 14a7 7 0 0 0 0-14M15 15l6 6'
  };
  const templates = [
    {version:1, name:'Repair and review', timeout:300, steps:[
      {name:'Repair failing tests', strategy:'fix', evaluation:'python -m pytest -q -x', max_rounds:5, threshold:0.9, model:'codex'},
      {name:'Run regression suite', command:'python -m pytest -q'},
      {name:'Review final patch', review_model:'claude-code'}
    ]},
    {version:1, name:'Local checks', timeout:120, steps:[
      {name:'Check Python syntax', command:'python -m compileall -q .'},
      {name:'Run tests', command:'python -m pytest -q'}
    ]},
    {version:1, name:'Parallel Python checks', timeout:120, sandbox:true, steps:[
      {name:'Check project', concurrency:2, parallel:[
        {name:'Syntax',steps:[{name:'Compile sources',command:'python -m compileall -q .'}]},
        {name:'Tests',steps:[{name:'Select test suite',condition:'test -d tests',
          then:[{name:'Run suite',command:'python -m pytest -q tests'}],
          otherwise:[{name:'Discover tests',command:'python -m pytest -q'}]}]}
      ]},
      {name:'Check project metadata',condition:'test -f pyproject.toml',
        then:[{name:'Validate TOML',command:`python -c 'import tomllib; tomllib.load(open("pyproject.toml", "rb"))'`}],
        otherwise:[]}
    ]},
    {
      "version": 1,
      "name": "Agent team",
      "timeout": 120,
      "sandbox": true,
      "agents": {
        "architect": {
          "model": "claude-code",
          "instructions": "Identify the failing behavior and propose a minimal fix. Keep it brief.",
          "files": []
        },
        "developer": {
          "model": "codex",
          "instructions": "Preserve public APIs and tests. Edit the implementation only.",
          "files": []
        },
        "reviewer": {
          "model": "claude-code",
          "instructions": "Check correctness and regressions. Reject weakened tests.",
          "files": []
        }
      },
      "rework": {
        "target": "Repair",
        "max_attempts": 2
      },
      "steps": [
        {
          "inputs": [],
          "agent": "architect",
          "files": [],
          "name": "Plan",
          "prompt": "Write a short Markdown plan based on the implementation and tests.",
          "output": "plan.md"
        },
        {
          "inputs": [
            "plan.md"
          ],
          "agent": "developer",
          "files": [],
          "name": "Repair",
          "strategy": "fix",
          "evaluation": "python -m pytest -q -x",
          "max_rounds": 3,
          "threshold": 0.9
        },
        {
          "inputs": [],
          "name": "Verify",
          "command": "python -m pytest -q > tests.txt 2>&1 || { cat tests.txt; exit 1; }",
          "outputs": [
            "tests.txt"
          ]
        },
        {
          "inputs": [
            "plan.md",
            "tests.txt"
          ],
          "name": "Review",
          "review_agent": "reviewer"
        }
      ]
    },
    window.projectHealthSpec()
  ];
  let spec, current, stack, selected = 0, dragIndex, dirty = false;
  const kind = s => !s ? null : 'condition' in s ? 'branch' : 'parallel' in s ? 'parallel' : 'command' in s ? 'check' : 'output' in s ? 'report' : ('review_model' in s||'review_agent' in s) ? 'review' : 'loop';
  const label = m => runners[m] || m;
  // Keep built-in templates usable when browser storage is blocked or corrupted.
  const unavailable = new Set();
  const libraryLabel = key => key === 'roles' ? t('角色','roles') : t('工作流','workflows');
  function readLibrary(key, fallback, valid) {
    try {
      const raw = localStorage.getItem('loopforge.' + key);
      const value = raw === null ? fallback : JSON.parse(raw);
      if (!valid(value)) throw Error('Unexpected library format');
      unavailable.delete(key);
      return value;
    } catch {
      if (!unavailable.has(key)) toast(t(
        '无法读取已保存的' + libraryLabel(key) + '，暂时仅显示模板。',
        'Cannot read saved ' + key + '. Using templates only.'
      ), 'error');
      unavailable.add(key);
      return fallback;
    }
  }
  function writeLibrary(key, items) {
    if (unavailable.has(key)) throw Error(t(
      '无法读取已保存的' + libraryLabel(key) + '，已停止覆盖。请检查浏览器存储设置。',
      'Cannot overwrite unreadable ' + key + '. Check browser storage.'
    ));
    localStorage.setItem('loopforge.' + key, JSON.stringify(items));
  }
  const saved = () => readLibrary('workflows', [], data => Array.isArray(data) &&
    data.every(item => typeof item?.name === 'string' && Array.isArray(item.steps)));
  const note = (message='', valid=false) => {
    el('note').textContent = message;
    el('note').classList.toggle('valid',valid);
  };
  let canvasMode = false, graph, history = [], future = [], snapshot, latestField, runStates;
  let watching, poll;
  function detachRun() {
    clearTimeout(poll);
    watching=null;
    runStates=null;
    el('live').hidden=true;
    document.querySelectorAll('.dag-node[data-status]').forEach(button=>{
      delete button.dataset.status;
      button.querySelector('small').textContent='';
    });
  }
  function track(run) {
    const {id,status,config}=run;
    if(!config.metadata.nodes) return;
    watching=id;
    runStates=config.metadata.nodes;
    el('live').hidden=false;
    el('live').textContent=id+' · '+(statusLabels[status] || status)+' ↗';
    el('live').onclick=()=>openTask(id);
    if(canvasMode && !stack.length) {
      document.querySelectorAll('.dag-node').forEach((button,i)=>{
        const state=runStates[spec.steps[i].name];
        button.dataset.status=state;
        button.querySelector('small').textContent=nodeStatus(state);
      });
    }
    if(!['failed','cancelled','done'].includes(status)) {
      poll=setTimeout(guard(async ()=>{
        if(watching!==id) return;
        const task=await request('loops/'+id);
        if(watching===id) track(task);
      }),1500);
    }
  }
  function expand(on) {
    document.getElementById('view-workflows').classList.toggle('expanded',on);
    el('expand').setAttribute('aria-pressed',String(on));
    el('expand').title=on?t('退出全屏画布（Esc）','Exit expanded view (Esc)'):t('展开画布','Expand canvas');
    el('expand').setAttribute('aria-label',el('expand').title);
  }
  el('expand').onclick=()=>expand(el('expand').getAttribute('aria-pressed')!=='true');
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && !el('code').open && !event.defaultPrevented) expand(false);
  });
  const canvas = createDagCanvas({
    el, kind, kinds, icons, summary, nodeStatus, add:addNode,
    commit:i=>{spec.dag=graph;selected=i;changed();draw();},
    select:i=>{selected=i;draw();},
    remove:removeNode, error:message=>{note(message);toast(message,'error');}
  });
  const linear = () => ({
    concurrency:3, positions:{},
    needs:Object.fromEntries(spec.steps.map((s,i)=>[s.name,i?[spec.steps[i-1].name]:[]]))
  });
  function syncHistory() {
    el('undo').disabled = !history.length;
    el('redo').disabled = !future.length;
  }
  function changed() {
    dirty=true; note(); detachRun();
    const field=document.activeElement;
    if(!field.matches('input,textarea') || field!==latestField) history.push(snapshot);
    if(history.length>60) history.shift();
    latestField=field;
    future=[];
    snapshot=structuredClone(spec);
    syncKnowledge();
    syncHistory();
  }
  function restore(from,to) {
    if(!from.length) return;
    to.push(snapshot);
    const index=selected;
    load(from.pop(),true);
    selected=Math.min(index,current.length-1);
    dirty=true;
    draw();
  }
  el('undo').onclick=()=>restore(history,future);
  el('redo').onclick=()=>restore(future,history);
  document.addEventListener('keydown',event=>{
    if(el('modes').offsetParent===null || el('code').open || event.target.matches('input,textarea,select')) return;
    if((event.metaKey||event.ctrlKey) && event.key.toLowerCase()==='z') {
      event.preventDefault();
      el(event.shiftKey?'redo':'undo').click();
    }
  });
  for(let n=1;n<=8;n++) el('concurrency').add(new Option(n,n));
  el('concurrency').onchange=()=>{
    graph.concurrency=Number(el('concurrency').value);
    spec.dag=graph;changed();draw();
  };
  el('canvas-mode').onclick=()=>{
    if(spec.steps.length>200 || new Set(spec.steps.map(s=>s.name)).size!==spec.steps.length ||
       spec.steps.some(s=>!s.name.trim())) return toast(t('画布需要 1 到 200 个步骤，每个步骤的名称必须唯一。','Canvas needs 1–200 uniquely named steps.'),'error');
    canvasMode=true;canvas.reset();draw();
  };
  el('list-mode').onclick=()=>{canvasMode=false;draw();};
  el('delete').onclick=()=>removeNode(selected);
  function removeNode(i) {
    if(current.length===1 && !stack.at(-1)?.optional) return;
    if(!stack.length && (canvasMode||spec.dag)) {
      const name=current[i].name;
      spec.dag=graph;
      delete graph.needs[name];
      if(graph.positions) delete graph.positions[name];
      for(const [key,deps] of Object.entries(graph.needs)) graph.needs[key]=deps.filter(n=>n!==name);
    }
    current.splice(i,1);
    selected=Math.max(0,Math.min(i,current.length-1));
    changed();draw();
  }
  function renameNode(step,name) {
    if(name===step.name) return;
    if(spec.rework?.target===step.name) spec.rework.target=name;
    if(!spec.dag) return;
    const rename=n=>n===step.name?name:n;
    graph.needs=Object.fromEntries(Object.entries(graph.needs).map(([key,parents])=>[rename(key),parents.map(rename)]));
    graph.positions=Object.fromEntries(Object.entries(graph.positions||{}).map(([key,pos])=>[rename(key),pos]));
  }
  function drawGraph(inspector) {
    const top=!stack.length, visible=top && canvasMode, enabled=top && (canvasMode||!!spec.dag);
    graph=spec.dag || (visible?linear():null);
    el('modes').hidden=!top;
    el('canvas-mode').setAttribute('aria-pressed',String(canvasMode));
    el('list-mode').setAttribute('aria-pressed',String(!canvasMode));
    el('board').hidden=!visible;
    el('list').hidden=visible;
    el('path').parentElement.hidden=visible;
    el('layout').hidden=!visible;
    el('expand').hidden=!visible;
    if(!visible) expand(false);
    el('delete').hidden=!visible;
    el('delete').disabled=current.length<2;
    el('deps').hidden=!enabled;
    el('slots').hidden=!enabled;
    document.querySelector('.wf-split').classList.toggle('is-canvas',visible);
    const edges=enabled ? Object.values(graph.needs).flat().length : 0;
    el('stats').textContent=enabled
      ? t(`${current.length} 个节点 · ${edges} 条连线`, `${current.length} nodes · ${edges} edges`)
      : t('顺序执行','Sequential');
    if(enabled) {
      el('concurrency').value=graph.concurrency;
      canvas.render(current,graph,selected,runStates,inspector);
    }
    return visible;
  }

  function guard(fn) {
    return async (...args) => {
      try { return await fn(...args); }
      catch (e) { note(e.message); toast(e.message.slice(0,160),'error'); }
    };
  }
  async function request(path, data) {
    const options = data === undefined ? {} : {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
    };
    const response = await fetch('/api/v1/' + path, options);
    const body = await response.json();
    if (!response.ok) {
      const detail = Array.isArray(body.detail) ? body.detail.map(e =>
        e.loc.slice(1).join('.') + ' · ' + e.msg).join('\n') : body.detail;
      throw new Error(apiError(detail || response.statusText,response.status));
    }
    return body;
  }
  const defaults = {
    architect:{model:'claude-code',instructions:'Outline the implementation and regression risks. Keep the plan brief.'},
    developer:{model:'codex',instructions:'Fix the implementation. Preserve public APIs and existing tests.'},
    reviewer:{model:'claude-code',instructions:'Check correctness and regressions. Reject weakened tests.'},
    tester:{model:'codex',instructions:'Cover edge cases with focused, repeatable regression tests.'},
    documenter:{model:'claude-code',instructions:'Write concise documentation with reproducible examples.'},
    optimizer:{model:'codex',instructions:'Optimize the measured bottleneck without changing behavior.'}
  };
  const roleStore = () => readLibrary('roles', {}, data => data && typeof data === 'object' &&
    !Array.isArray(data) && Object.values(data).every(item => typeof item?.model === 'string' &&
      (!item.files || Array.isArray(item.files))));
  const roles = () => ({...defaults,...roleStore(),...spec.agents});
  const lines = value => value.split('\n').map(s=>s.trim()).filter(Boolean);
  const roleKey = step => step.review_agent || step.agent;
  const modelOf = step => step.review_model || step.model || spec.agents?.[roleKey(step)]?.model || 'codex';
  const children = step => step.parallel?.flatMap(l=>l.steps) || [...(step.then||[]),...(step.otherwise||[])];
  function walk(steps) { return steps.flatMap(s=>[s,...walk(children(s))]); }
  // A selection belongs to the current project and draft, never the reusable spec.
  let projectList = [], picker, pendingKnowledge;
  function syncKnowledge() {
    const container = el('knowledge'), target = el('target').value.trim();
    const project = projectList.find(p=>p.available && p.path===target);
    const withModels = walk(spec.steps).some(s=>['report','loop','review'].includes(kind(s)));
    if (!withModels || !project || window.sessionRole!=='owner') {
      container.hidden = true;
      picker = null;
      container.replaceChildren();
      return;
    }
    if (picker?.id!==project.id) {
      const refs = pendingKnowledge?.target===target ? pendingKnowledge.refs : [];
      pendingKnowledge = null;
      container.hidden = false;
      picker = {id:project.id, ...window.knowledgePicker.mount(container,project,refs)};
    }
    picker.suggest([spec.name,...walk(spec.steps).map(s=>s.goal || s.prompt || '')].join('\n'));
  }
  let dirtyRole = false;
  const canReplaceRole = () => !dirtyRole || confirm(t(
    '放弃当前角色尚未保存的修改？', 'Discard unsaved changes to this role?'
  ));
  el('role-form').addEventListener('input', () => { dirtyRole = true; });
  function editRole(id) {
    dirtyRole = false;
    const entries=roles();
    const profile=id ? entries[id] : {};
    el('role-title').textContent = id ? t('编辑角色','Edit role') : t('新建角色','New role');
    el('role-id').value = id || '';
    el('role-id').readOnly = !!id;
    el('role-model').value = profile.model || 'codex';
    el('role-prompt').value = profile.instructions || '';
    el('role-files').value = (profile.files||[]).join('\n');
    el('remove-role').disabled = !id || (!Object.hasOwn(roleStore(),id) && !Object.hasOwn(spec.agents||{},id));
    el('roles').replaceChildren();
    for (const [key,item] of Object.entries(entries)) {
      const btn=document.createElement('button');
      btn.setAttribute('aria-pressed',String(id===key));
      const tag=Object.hasOwn(spec.agents||{},key) ? t('当前工作流','Workflow')
        : Object.hasOwn(roleStore(),key) ? t('已保存','Saved') : t('内置模板','Template');
      btn.innerHTML=`<strong>${esc(key)}</strong><small>${esc(item.model)} · ${tag}</small>`;
      btn.onclick=()=>{
        if (el('role-id').readOnly && el('role-id').value === key) return;
        if (canReplaceRole()) editRole(key);
      };
      el('roles').append(btn);
    }
  }
  el('new-role').onclick=()=>{
    if (!canReplaceRole()) return;
    editRole(); el('role-id').focus();
  };
  el('duplicate-role').onclick=()=>{
    const values=['role-model','role-prompt','role-files'].map(k=>el(k).value);
    editRole();
    ['role-model','role-prompt','role-files'].forEach((k,i)=>el(k).value=values[i]);
    dirtyRole = true;
    el('role-id').focus();
  };
  el('role-form').onsubmit=guard(async event=>{
    event.preventDefault();
    const id=el('role-id').value;
    if (!el('role-id').readOnly && Object.hasOwn(roles(),id)) throw Error(t('角色 ID 已被使用，请更换。','Role ID already exists'));
    const profile={model:el('role-model').value.trim(),instructions:el('role-prompt').value.trim(),files:lines(el('role-files').value)};
    await request('workflows/validate',{version:1,name:'Role',agents:{[id]:profile},steps:[{name:'Check',command:'true'}]});
    writeLibrary('roles', {...roleStore(),[id]:profile});
    if (Object.hasOwn(spec.agents||{},id)) {spec.agents[id]=profile;changed();}
    editRole(id);draw();toast(t('角色已保存在此浏览器中','Role saved'),'success');
  });
  el('remove-role').onclick=guard(()=>{
    const id=el('role-id').value;
    if (walk(spec.steps).some(s=>roleKey(s)===id)) throw Error(t('仍有步骤使用这个角色，请先为这些步骤更换角色。','Detach this role from all steps first'));
    if (!confirm(t('移除此角色？如果有同名模板，将恢复模板中的设置。','Remove this saved role and restore its template if available?'))) return;
    const items=roleStore();
    delete items[id];
    writeLibrary('roles', items);
    if (Object.hasOwn(spec.agents||{},id)) {delete spec.agents[id];changed();}
    editRole('developer');draw();
  });
  function policy() {
    const menu=el('rework');
    menu.replaceChildren(new Option(t('拒绝后停止','Stop on rejection'),''));
    const targets=spec.steps.filter(s=>walk([s]).some(node=>kind(node)==='loop'));
    menu.closest('.wf-rework').hidden = !targets.length;
    document.querySelector('.wf-end').hidden = !targets.length || !!stack.length;
    targets.forEach(s=>menu.add(new Option(s.name,s.name)));
    menu.value=spec.rework?.target||'';
    if (spec.rework && !menu.value) delete spec.rework;
    el('attempt-label').hidden=!spec.rework;
    if (document.activeElement!==el('attempts')) el('attempts').value=spec.rework?.max_attempts??2;
    el('policy').textContent=spec.rework
      ? t('将反馈交给所选步骤继续修改，并重新执行后续检查。','Feedback goes to the selected step. Downstream checks repeat.')
      : t('选择一个修改代码的步骤，可在拒绝后要求返工。','Enable rework by choosing an editing step.');
  }
  el('rework').onchange=()=>{
    if (el('rework').value) spec.rework={target:el('rework').value,max_attempts:2};
    else delete spec.rework;
    policy();changed();
  };
  el('attempts').oninput=()=>{spec.rework.max_attempts=el('attempts').valueAsNumber;changed();};
  function evidence(meta,id) {
    const items=Object.entries(meta.artifacts||{}),history=meta.reworks||[];
    if (!items.length&&!history.length) return '';
    let html=`<div class="wf-evidence"><strong>${t('输出文件','Artifacts')} · ${items.length} &nbsp; / &nbsp; ${t('返工','Reworks')} · ${history.length}</strong>`;
    items.forEach(([name,a],i)=>{
      let value=a.content;
      if (/\.json$/i.test(name)) {try {value=JSON.stringify(JSON.parse(value),null,2);}catch {}}
      let preview='<pre>'+esc(value)+'</pre>';
      if (/\.(patch|diff)$/i.test(name)) preview=formatDiff(value);
      if (/\.md$/i.test(name)) preview='<div class="wf-md">'+esc(value).replace(/^#{1,6} (.+)$/gm,'<strong>$1</strong>').replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>')+'</div>';
      if (/\.html?$/i.test(name)) {
        const safe='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">'+value;
        preview=`<iframe sandbox="" referrerpolicy="no-referrer" title="${t('隔离预览','Isolated preview')}" width="100%" height="280" srcdoc="${esc(safe).replace(/"/g,'&quot;')}"></iframe>`+preview;
      }
      html+=`<details><summary>${esc(name)}<span>${esc(a.producer)} · ${a.size} ${t('字节','bytes')}</span></summary>
        <button class="btn btn-sm btn-secondary" onclick="workflowEditor.download('${id}',${i})">${t('下载','Download')}</button>${preview}</details>`;
    });
    history.forEach((r,i)=>{html+=`<details><summary>${t('返工','Rework')} ${i+1} · ${esc(r.source)} → ${esc(r.target)}</summary><pre>${esc(r.reason)}</pre>${formatDiff(r.diff)}</details>`;});
    return html+'</div>';
  }
  const download=guard(async (id,index)=>{
    const task=await request('loops/'+id);
    const [name,item]=Object.entries(task.config.metadata.artifacts)[index];
    const url=URL.createObjectURL(new Blob([item.content],{type:'text/plain;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download=name.split('/').pop();a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  function library() {
    const menu = el('library');
    menu.replaceChildren(new Option(t('选择模板或已存工作流…','Load workflow…'),''));
    for (const [title, list, prefix] of [[t('内置模板','Templates'),templates,'t'],[t('保存在此浏览器中','Saved in this browser'),saved(),'s']]) {
      const group = document.createElement('optgroup');
      group.label = title;
      list.forEach((item,index) => {
        const name = prefix === 't' ? t(templateLabels[item.name] || item.name,item.name) : item.name;
        group.append(new Option(name,prefix+index));
      });
      if (list.length) menu.append(group);
    }
  }
  // Only the active draft may carry a relationship. Keep it out of YAML and saved templates.
  const sourceBar = document.createElement('div');
  sourceBar.id = 'wf-origin';
  byId('project-picker').after(sourceBar);
  let origin;
  function setOrigin(context,target) {
    origin = context ? {...context,target} : null;
    sourceBar.hidden = !origin;
    sourceBar.replaceChildren();
    if (!origin) return;
    const id = origin.delivery_id, source = origin.source_decision?.loop_id;
    sourceBar.innerHTML = `${id ? `<a class="text-btn" href="#deliveries/${encodeURIComponent(id)}">
      ${icon('tasks')}${t('交付单','Delivery')} · ${esc(origin.title || id)}</a>` : ''}
      ${source ? `<a class="text-btn" href="#tasks/${encodeURIComponent(source)}">${icon('book')}${t('来源决策','Source')} · ADR-${esc(source)}</a>` : ''}
      <button type="button" class="text-btn">${t('解除草稿关联','Unlink draft')}</button>`;
    sourceBar.querySelector('button').onclick = () => {
      setOrigin();
      toast(t('已解除本次运行的关联，草稿内容保持不变。','Draft unlinked. Its contents have not changed.'));
    };
  }
  function load(value,undo=false) {
    if (!undo) {
      picker = pendingKnowledge = null;
      setOrigin();
      history=[]; future=[]; canvasMode=!!value.dag;
    }
    detachRun();
    latestField=null;
    canvas.reset();
    spec = structuredClone(value);
    spec.agents ??= {};
    snapshot=structuredClone(spec);
    syncHistory();
    current = spec.steps;
    stack = [];
    selected = 0;
    dirty = false;
    el('name').value = spec.name;
    el('timeout').value = spec.timeout;
    note();
    draw();
  }
  function environment() {
    if (window.sessionRole === 'operator') spec.sandbox = true;
    el('sandbox').value = spec.sandbox ? 'docker' : 'host';
    const reportsOnly = spec.steps.length > 0 && spec.steps.every(s=>s.output && s.prompt);
    el('sandbox').closest('label').hidden = reportsOnly;
    el('environment').textContent = reportsOnly ?
      t('仅读取资料并生成文档，运行时请求模型。不执行检查命令。','Reports only. The model reads selected context. No checks run.') : spec.sandbox ?
      t('检查在 Docker 中离线执行。智能体仍在本机运行。','Offline Docker checks · Agents run on the host.')
      : t('命令在本机执行。请只运行可信命令。','Host shell · Only run trusted commands.');
  }
  el('sandbox').onchange = () => {
    spec.sandbox = el('sandbox').value === 'docker';
    changed(); environment();
  };
  function openSteps(children, path, lane=false, optional=false) {
    stack.push({current,selected,path,lane,optional});
    current = children;
    selected = 0;
    draw();
  }
  el('back').onclick = () => {
    ({current,selected} = stack.pop());
    draw();
  };
  function move(index,to) {
    if (to < 0 || to >= current.length || to === index) return;
    const steps = [...current];
    steps.splice(to,0,steps.splice(index,1)[0]);
    if (steps.slice(0,-1).some(s => kind(s)==='review')) return note(t('评审必须放在最后一步。','Review must remain last.'));
    current.splice(0,current.length,...steps);
    selected = to;
    changed();
    draw();
  }
  function summary(step,compact=false) {
    const type = kind(step);
    const prefix = compact ? '' : kinds[type] + ' · ';
    if (type==='branch') return prefix + step.condition;
    if (type==='parallel') return prefix + step.parallel.map(l=>l.name).join(' / ');
    if (type==='check') return prefix + step.command;
    const agent = roleKey(step) ? roleKey(step)+' · '+label(modelOf(step)) : label(modelOf(step));
    if (type==='review') return prefix + agent;
    if (type==='report') return agent+' → '+step.output;
    return agent + ' · ' + strategyLabel(step.strategy) + ' · ' + step.max_rounds + t(' 轮',' rounds');
  }
  function drawList(inspector=false) {
    policy();
    const list = el('list'), count = current.length;
    el('path').textContent = stack.length ? stack.map(p=>p.path).join(' / ') : t('执行顺序','Execution order');
    el('back').hidden = !stack.length;
    document.querySelector('[data-add="parallel"]').disabled = stack.some(p=>p.lane) || stack.length>=6;
    document.querySelector('[data-add="branch"]').disabled = stack.length>=6;
    const review = current.some(s=>kind(s)==='review');
    const dag = !stack.length && !!spec.dag;
    if(dag) el('path').textContent=t('图节点','Graph nodes');
    document.querySelectorAll('[data-add]').forEach(btn=>{
      btn.draggable=!stack.length && canvasMode;
      if(!stack.length && (dag||canvasMode) && count>=200) btn.disabled=true;
      else if(!['parallel','branch','review'].includes(btn.dataset.add)) btn.disabled=false;
    });
    document.querySelector('[data-add="review"]').disabled = review || !!stack.length || ((dag||canvasMode) && count>=200);
    el('count').textContent = count + t(' 个步骤',count === 1 ? ' step' : ' steps');
    list.replaceChildren();
    if(drawGraph(inspector)) return;
    current.forEach((step,i) => {
      const type = kind(step);
      const row = document.createElement('div');
      row.className = 'wf-row';
      row.draggable = !dag && type !== 'review';
      row.innerHTML = `<button class="wf-node" aria-pressed="${i===selected}">
        <span class="wf-icon ${type}"><svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" width="19" height="19"><path d="${icons[type]}"/></svg></span>
        <span class="wf-title"><strong>${esc(step.name || t('未命名','Untitled'))}</strong><small>${esc(summary(step))}</small></span>
        <span class="wf-index">${String(i+1).padStart(2,'0')}</span></button>
        <div class="wf-controls">
        <button class="btn btn-ghost" aria-label="${t('上移','Move up')}" title="${t('上移','Move up')}" ${!i||type==='review'?'disabled':''}>↑</button>
        <button class="btn btn-ghost" aria-label="${t('下移','Move down')}" title="${t('下移','Move down')}" ${i>=count-1-Number(review)?'disabled':''}>↓</button>
        <button class="btn btn-ghost" aria-label="${t('移除步骤','Remove step')}" title="${t('移除步骤','Remove step')}" ${count===1 && !stack.at(-1)?.optional?'disabled':''}>×</button></div>`;
      const [pick,up,down,remove] = row.querySelectorAll('button');
      if(dag) {
        up.hidden=down.hidden=true;
        row.querySelector('small').textContent=spec.dag.needs[step.name].length
          ? t('前置步骤 · ','After ')+spec.dag.needs[step.name].join(', ') : t('起始节点','Start node');
      }
      pick.onclick = () => {selected=i; draw();};
      up.onclick = () => move(i,i-1);
      down.onclick = () => move(i,i+1);
      remove.onclick = () => removeNode(i);
      row.ondragstart = e => {dragIndex=i; e.dataTransfer.setData('text/plain',String(i));};
      row.ondragend = () => {dragIndex=undefined;};
      row.ondragover = e => {if(dragIndex!=null) {e.preventDefault();row.classList.add('over');}};
      row.ondragleave = () => row.classList.remove('over');
      row.ondrop = e => {
        e.preventDefault();
        row.classList.remove('over');
        if(dragIndex!=null) move(dragIndex,i);
        dragIndex=undefined;
      };
      list.append(row);
    });
  }
  function draw() {
    syncKnowledge();
    environment();
    drawList(true);
    const step = current[selected], type = kind(step);
    if (!step) {
      el('edit-label').textContent = t('空分支','Empty branch');
      el('fields').innerHTML = '<p>'+t('当前分支会直接跳到下一步。需要执行操作时，请在这里添加步骤。','This path skips to the next step. Add a step to run it here.')+'</p>';
      return;
    }
    const unit = !stack.length && (canvasMode||spec.dag) ? t('节点','Node') : t('步骤','Step');
    el('edit-label').textContent = unit + ' ' + (selected+1) + '  /  ' + kinds[type] + t('设置',' settings');
    const fields = el('fields');
    fields.innerHTML = `<label>${t('步骤名称','Step name')}<input class="input" data-field="name"></label>`;
    if (type==='loop') fields.innerHTML += `
      <label>${t('任务类型','Strategy')}<select class="select" data-field="strategy">${['fix','generate','optimize','refactor','review'].map(s=>`<option value="${s}">${esc(strategyLabel(s))}</option>`).join('')}</select></label>
      <label>${t('任务目标（可选）','Instructions (optional)')}<textarea class="input" data-field="goal" rows="2" placeholder="${t('描述要改什么，以及要保留哪些行为','Describe what to change or preserve')}"></textarea></label>`;
    if (type==='report') fields.innerHTML += `<label>${t('报告要求','Report request')}<textarea class="input" rows="3" data-field="prompt"></textarea></label>
      <label>${t('报告输出路径','Output artifact')}<input class="input" data-field="output" placeholder="plan.md"></label>`;
    if (['loop','review','report'].includes(type)) {
      fields.innerHTML+=`<label>${t('智能体角色','Agent role')}<select class="select" id="wf-role"></select></label>`;
      const [name,...suffix] = modelOf(step).split(':');
      const runner = runners[name] ? name : 'api';
      fields.innerHTML += `<label>${t('已配置模型','Saved model')}<select class="select" id="wf-preset"></select></label>
        <div class="wf-pair"><label>${t('执行器','Executor')}<select class="select" id="wf-runner">
        <option value="codex">Codex CLI</option><option value="claude-code">Claude Code CLI</option>
        <option value="api">${t('模型 API','Model API')}</option></select></label>
        <label>${t('模型','Model')}<input id="wf-model" class="input" placeholder="${t('使用 CLI 默认模型','CLI default')}"></label></div>`;
      fields.dataset.runner = runner;
      fields.dataset.model = runner==='api' ? modelOf(step) : suffix.join(':');
    }
    if (type==='loop'||type==='check') fields.innerHTML += `
      <label>${type==='loop'?t('检查命令','Evaluation command'):t('终端命令','Shell command')}<textarea class="input code-input" data-field="${type==='loop'?'evaluation':'command'}" rows="2" spellcheck="false"></textarea></label>`;
    if (type==='loop') fields.innerHTML += `
      <div class="wf-pair"><label>${t('最多轮次','Max rounds')}<input class="input" type="number" min="1" data-field="max_rounds"></label>
      <label>${t('目标分数','Threshold')}<input class="input" type="number" min="0" max="1" step="0.05" data-field="threshold"></label></div>`;
    if (type==='review') fields.innerHTML += '<p>'+t('只评审合并后的改动，不编辑文件。评审拒绝或结论无效时，改动不会写回项目。','Reviews the combined diff without editing files. A rejection or an invalid verdict blocks publication.')+'</p>';
    if (type==='check') fields.innerHTML += '<p>'+t('退出码非零会停止工作流。下一步会在新副本中接收已保留的补丁。','A nonzero exit code stops the workflow. The next step receives the retained patches in a fresh copy.')+'</p>';
    if (type==='branch') {
      fields.innerHTML += `<label>${t('条件命令','Condition command')}<textarea class="input code-input" data-field="condition" rows="2"></textarea></label>
        <p>${t('退出码为 0 时走第一个分支，为 1 时走第二个分支，其他退出码会停止工作流。','Exit 0 takes the first path. Exit 1 takes the second. Other codes stop the workflow.')}</p>
        <div class="wf-routes"></div>`;
      for (const route of ['then','otherwise']) {
        const link = document.createElement('button');
        const title = route==='then' ? t('条件成立','Then') : t('条件不成立','Otherwise');
        link.className = 'wf-route';
        link.innerHTML = '<strong>'+title+' · '+(route==='then'?0:1)+'</strong><span></span>';
        link.lastChild.textContent = step[route].map(s=>s.name).join(' → ') || t('跳过','Skip');
        link.onclick = () => openSteps(step[route],step.name+' / '+title,false,route==='otherwise');
        fields.querySelector('.wf-routes').append(link);
      }
    }
    if (type==='parallel') {
      fields.innerHTML += `<label>${t('并发分支数','Concurrent lanes')}<input class="input" type="number" min="1" max="8" data-field="concurrency"></label>
        <div class="wf-lanes"></div><label>${t('合并后检查命令','Verify after merge')}<textarea class="input code-input" data-field="verify" rows="2" placeholder="${t('分支中包含修改代码的步骤时必填','Required when lanes contain agents')}"></textarea></label>
        <p>${t('各分支从同一份快照开始。多个分支修改同一文件时，整组任务会停止。','Lanes start from the same snapshot. If two edit the same file, the entire group stops.')}</p>`;
      const lanes = fields.querySelector('.wf-lanes');
      step.parallel.forEach((lane,i) => {
        const row = document.createElement('div');
        row.className = 'wf-lane';
        row.innerHTML = `<input class="input" aria-label="${t(`分支 ${i+1} 名称`,`Lane ${i+1} name`)}">
          <button class="btn btn-secondary">${t('编辑步骤','Edit steps')} (${lane.steps.length}) →</button>
          <button aria-label="${t('移除分支','Remove lane')}" class="btn btn-ghost" ${step.parallel.length<=2?'disabled':''}>×</button><small></small>`;
        const [name,edit,remove,summary] = row.children;
        name.value = lane.name;
        name.oninput = () => {lane.name = name.value; changed(); drawList();};
        summary.textContent = lane.steps.map(s=>s.name).join(' → ');
        edit.onclick = () => openSteps(lane.steps,step.name+' / '+lane.name,true);
        remove.onclick = () => {step.parallel.splice(i,1); changed(); draw();};
        lanes.append(row);
      });
      const add = document.createElement('button');
      add.className = 'btn btn-secondary';
      add.textContent = t('+ 添加分支','+ Lane');
      add.disabled = step.parallel.length>=8;
      add.onclick = () => {
        let n=step.parallel.length+1;
        while(step.parallel.some(l=>l.name==='Lane '+n)) n++;
        step.parallel.push({name:'Lane '+n,steps:[structuredClone(templates[0].steps[1])]});
        changed(); draw();
      };
      lanes.append(add);
    }
    const lists={};
    if(type!=='parallel') lists.inputs=t('输入文件','Input artifacts');
    if(type==='check') lists.outputs=t('输出文件','Output artifacts');
    if(type==='report'||type==='loop') lists.files=t('文件路径或匹配规则','Source paths or patterns');
    for(const [key,label] of Object.entries(lists)) {
      const row=document.createElement('label');
      row.textContent=label;
      const input=document.createElement('textarea');
      input.className='input code-input';input.rows=2;
      input.dataset.paths=key;
      input.placeholder=key==='files'?t('每行一项，留空时沿用角色设置或自动选择','One per line · defaults to role or auto'):t('每行一个路径，例如 report.md','One path per line · e.g. report.md');
      input.value=(step[key]||[]).join('\n');
      input.oninput=()=>{step[key]=lines(input.value);changed();drawList();};
      row.append(input);fields.append(row);
    }
    fields.querySelectorAll('[data-field]').forEach(input => {
      const key = input.dataset.field;
      input.value = step[key] ?? '';
      input.oninput = () => {
        if(key==='name' && !stack.length) {
          if(!input.value.trim() || current.some(s=>s!==step && s.name===input.value)) {
            const error = t('请填写唯一的节点名称。','Use a unique, non-empty node name.');
            input.setCustomValidity(error);
            input.onblur=()=>{input.value=step.name;input.setCustomValidity('');};
            note(error);
            return;
          }
          input.setCustomValidity('');
          renameNode(step,input.value);
        }
        if ((key==='goal'||key==='verify') && !input.value.trim()) delete step[key];
        else step[key] = input.type==='number' ? input.valueAsNumber : input.value;
        changed(); drawList();
      };
    });
    if(['loop','review','report'].includes(type)) {
      const role=el('role'),roleField=type==='review'?'review_agent':'agent',modelField=type==='review'?'review_model':'model';
      role.add(new Option(t('自定义执行器','Custom executor'),''));
      for(const [id,profile] of Object.entries(roles())) role.add(new Option(id+' · '+profile.model,id));
      role.value=step[roleField]||'';
      role.onchange=()=>{
        if(role.value){
          step[roleField]=role.value;
          spec.agents[role.value]=structuredClone(roles()[role.value]);
          delete step[modelField];
        } else {step[modelField]=modelOf(step);delete step[roleField];}
        changed();draw();
      };
      const preset = el('preset');
      fillPresets(preset,modelOf(step));
      preset.onchange = () => {
        if (!preset.value) return;
        step[modelField] = preset.value;
        changed(); draw();
      };
      const select = el('runner'), model = el('model');
      select.value = fields.dataset.runner;
      model.value = fields.dataset.model;
      model.placeholder = select.value==='api' ? t('例如 deepseek-chat','e.g. deepseek-chat') : t('使用 CLI 默认模型','CLI default');
      model.oninput = () => {
        const name = model.value.trim();
        step[modelField] = select.value==='api' ? name :
          select.value + (name ? ':' + name : '');
        preset.value = catalog.includes(step[modelField]) ? step[modelField] : '';
        changed(); drawList();
      };
      select.onchange = () => {
        model.value = select.value==='api' ? 'deepseek-chat' : '';
        model.placeholder = select.value==='api' ? t('例如 deepseek-chat','e.g. deepseek-chat') : t('使用 CLI 默认模型','CLI default');
        model.oninput();
      };
    }
  }

  document.querySelectorAll('[data-add]').forEach(btn => btn.onclick = () => addNode(btn.dataset.add));
  function addNode(type,drop) {
    const step = structuredClone(templates.flatMap(t=>t.steps).find(s=>kind(s)===type));
    if (type==='report') {delete step.agent;step.model=defaultModel || 'claude-code';}
    if (type==='loop' && defaultModel) step.model=defaultModel;
    if (type==='review' && defaultModel) step.review_model=defaultModel;
    const names = current.map(s=>s.name);
    for(let n=2; names.includes(step.name); n++) step.name = stepNames[type] + ' ' + n;
    const index=current.findIndex(s=>kind(s)==='review');
    if(!stack.length && (spec.dag||canvasMode)) {
      if(current.length>=200) return;
      spec.dag=graph;
      const parent=current[selected];
      const sinks=current.filter(s=>!Object.values(graph.needs).some(list=>list.includes(s.name)));
      const needs=type==='review'?sinks.map(s=>s.name):kind(parent)==='review'?[...graph.needs[parent.name]]:[parent.name];
      graph.needs={...graph.needs,[step.name]:needs};
      if(index>=0) {
        const review=current[index].name;
        graph.needs[review]=[...graph.needs[review],step.name];
      }
      canvas.placeNew(graph, parent.name, step.name, drop);
      if(!drop) canvas.reset();
    }
    selected = index<0?current.length:index;
    current.splice(selected,0,step);
    changed(); draw();
  }
  const validate = () => request('workflows/validate',spec);
  el('validate').onclick = guard(async () => {
    await validate();
    note(t(`工作流配置有效，共 ${spec.steps.length} 个顶层步骤。`,`Valid workflow · ${spec.steps.length} top-level steps`),true);
    toast(t('配置校验通过，尚未执行','Workflow validated'),'success');
  });
  el('timeout').oninput = () => {spec.timeout=el('timeout').valueAsNumber;changed();};
  el('name').oninput = () => {spec.name=el('name').value;changed();};
  el('library').onchange = guard(event => {
    const key = event.target.value;
    event.target.value = '';
    if (!key || (dirty && !confirm(t('有尚未保存的工作流编辑，确认替换？','Replace unsaved workflow edits?')))) return;
    load((key[0]==='s'?saved():templates)[Number(key.slice(1))]);
  });
  el('save').onclick = guard(async () => {
    await validate();
    const items = saved();
    const index = items.findIndex(item=>item.name===spec.name);
    if(index>=0 && !confirm(t('此浏览器已有同名工作流，确认覆盖？','Replace the saved workflow with this name?'))) return;
    items[index<0?items.length:index] = spec;
    writeLibrary('workflows', items);
    dirty=false; library(); note(t('工作流已保存在此浏览器中，不包含仓库路径和交付关联。','Saved in this browser without the repository path or delivery links.'),true);
    toast(t('工作流已保存','Workflow saved'),'success');
  });
  el('yaml').onclick = guard(async () => {
    try { el('source').value=(await validate()).yaml_text; }
    catch { el('source').value=JSON.stringify(spec,null,2); }
    el('error').textContent='';
    el('code').showModal();
  });
  el('close').onclick = () => el('code').close();
  el('import').onclick = () => el('upload').click();
  el('upload').onchange = async e => {
    const file=e.target.files[0];
    if(file) el('source').value=await file.text();
    e.target.value='';
  };
  el('export').onclick = () => {
    const url=URL.createObjectURL(new Blob([el('source').value],{type:'application/yaml'}));
    const link=document.createElement('a');
    link.href=url; link.download='workflow.yaml'; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  el('apply').onclick = async () => {
    try {
      load(await request('workflows/import',{yaml_text:el('source').value}));
      dirty=true;
      el('code').close();
    } catch(e) { el('error').textContent=e.message; }
  };
  async function start(body) {
    if (!body.target) {
      el('target').focus();
      throw new Error(t('请选择项目或填写 Git 仓库根目录。','Choose the Git repository root.'));
    }
    if (origin) {
      if (body.target !== origin.target) throw Error(t('该草稿已关联原仓库。请恢复原项目或先解除草稿关联。',
        'This draft belongs to the original repository. Restore that project or unlink the draft first.'));
      body.delivery_id = origin.delivery_id;
      body.source_decision = origin.source_decision;
    }
    syncKnowledge();
    if (pendingKnowledge?.refs.length) {
      throw Error(t('尚未核对项目知识，请检查目标项目并刷新。','Verify the target project and refresh before using selected knowledge.'));
    }
    if (picker) body.knowledge_refs = picker.refs();
    el('run').disabled = true;
    try {
      const run=await request('workflows/run',body);
      if (body.knowledge_refs?.length) {
        picker = null;
        syncKnowledge();
      }
      await openTask(run.id);
    } finally {el('run').disabled=false;}
  }
  el('run').onclick = guard(() => {
    const operator = window.sessionRole === 'operator';
    if (operator && (!el('project').value || el('project').value !== el('target').value)) {
      el('project').focus();
      throw Error(t('请先选择已接入的项目。','Choose a saved project first.'));
    }
    if (operator && (Object.keys(spec.agents).length || spec.rework || spec.steps.some(s=>kind(s)!=='check'))) {
      throw Error(t('此工作流包含操作员无权执行的步骤或角色。可选择「Python 项目检查」模板，或请所有者运行。',
        'Operators can only run check steps without agent roles. Choose Project health or ask the owner to run this workflow.'));
    }
    if (operator && (spec.timeout > 300 || spec.steps.length > 20)) {
      throw Error(t('操作员最多可运行 20 个检查步骤，每步最长 300 秒。',
        'Operators can run up to 20 checks with a timeout of 300 seconds per step.'));
    }
    return start({workflow:spec,target:el('target').value.trim(),
      include:operator ? [] : el('files').value.split('\n').map(x=>x.trim()).filter(Boolean)});
  });
  templates.push({version:1,name:'New DAG',timeout:120,dag:{concurrency:3,needs:{Start:[]}},
    steps:[{name:'Start',command:'python --version'}]});
  let connectVersion = 0, needsProject = true;
  el('target').addEventListener('input', () => {
    needsProject=false;
    pendingKnowledge=null;
    syncKnowledge();
  });
  library(); load(window.projectHealthSpec());
  return {
    hasUnsavedChanges:()=>dirty || dirtyRole || el('code').open,
    saved,
    openDraft(value,target,context=null,refs=[]) {
      if (dirty && !confirm(t('替换编辑器中未保存的工作流？','Replace unsaved workflow edits?'))) return false;
      // Never carry over extra untracked files from an unrelated project.
      el('target').value = target;
      el('files').value = '';
      document.querySelector('.wf-include').open = false;
      needsProject = !target;
      load(value);
      if (refs.length) {
        picker = null;
        pendingKnowledge = {target,refs};
      }
      setOrigin(context,target);
      dirty = true;
      canvasMode = Boolean(value.dag) || new Set(value.steps.map(s => s.name)).size === value.steps.length && value.steps.length <= 200;
      switchView('workflows');
      draw();
      return true;
    },
    roles:()=>{
      if (!dirtyRole) editRole(Object.keys(spec.agents)[0]||'developer');
      api('executors').then(modelChoices).catch(e => toast(e.message, 'error'));
    }, evidence, download,
    connect:guard(async ()=>{
      if(canvasMode && !stack.length) canvas.fit();
      environment();
      const version = ++connectVersion;
      const [projects, config] = await Promise.all([api('projects?brief=true'), api('executors')]);
      if (version !== connectVersion || document.getElementById('view-workflows').classList.contains('hidden')) return;
      // A refresh or a return from another page must not replace a custom target or a draft.
      const target = el('target');
      if (needsProject && !target.value) {
        const available = projects.filter(project => project.available);
        const preferred = preferredProject();
        const match = available.find(project => project.path === preferred);
        if (match || available.length === 1) target.value = (match || available[0]).path;
      }
      needsProject = false;
      fillProjects(el('project'), target, projects, window.sessionRole === 'operator');
      projectList = projects;
      syncKnowledge();
      modelChoices(config);
      const info = config.runners;
      el('installed').innerHTML=Object.entries(runners).map(([id,label])=>
        '<span class="'+(info[id]?'found':'')+'">'+label+(info[id]?t(' 已检测到',' detected'):t(' 未检测到',' not found'))+'</span>').join('');
    }),
    loadRun:guard(async id=>{
      if (dirty && !confirm(t('有尚未保存的工作流编辑，确认替换？','Replace unsaved workflow edits?'))) return;
      const previous = snapshot, route = location.hash;
      const run=await request('loops/'+id);
      if (snapshot !== previous || route !== location.hash) return;
      const {config}=run;
      load(config.metadata.workflow);
      track(run);
      draw();
      el('target').value=config.target.path;
      syncKnowledge();
      el('files').value=(config.metadata.include || []).join('\n');
      document.querySelector('.wf-include').open=!!el('files').value;
      switchView('workflows');
    }),
    stop:guard(async id=>{await request('loops/'+id+'/stop',{});await refresh();})
  };
})();
