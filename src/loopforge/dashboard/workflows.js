const workflowEditor = (() => {
  const el = name => document.getElementById('wf-' + name);
  const runners = {'codex':'Codex CLI', 'claude-code':'Claude Code CLI'};
  const kinds = {report:'Report', loop:'Agent', check:'Check', branch:'Branch', parallel:'Parallel', review:'Review'};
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
    }
  ];
  let spec, current, stack, selected = 0, dragIndex, dirty = false;
  const kind = s => !s ? null : 'condition' in s ? 'branch' : 'parallel' in s ? 'parallel' : 'command' in s ? 'check' : 'output' in s ? 'report' : ('review_model' in s||'review_agent' in s) ? 'review' : 'loop';
  const label = m => runners[m] || m;
  const saved = () => JSON.parse(localStorage.getItem('loopforge.workflows') || '[]');
  const note = (message='', valid=false) => {
    el('note').textContent = message;
    el('note').classList.toggle('valid',valid);
  };
  function changed() { dirty = true; note(); }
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
      throw new Error(detail || response.statusText);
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
  const roleStore = () => JSON.parse(localStorage.getItem('loopforge.roles')||'{}');
  const roles = () => ({...defaults,...roleStore(),...spec.agents});
  const lines = value => value.split('\n').map(s=>s.trim()).filter(Boolean);
  const roleKey = step => step.review_agent || step.agent;
  const modelOf = step => step.review_model || step.model || spec.agents?.[roleKey(step)]?.model || 'codex';
  const children = step => step.parallel?.flatMap(l=>l.steps) || [...(step.then||[]),...(step.otherwise||[])];
  function walk(steps) { return steps.flatMap(s=>[s,...walk(children(s))]); }
  function editRole(id) {
    const entries=roles();
    const profile=id ? entries[id] : {};
    el('role-title').textContent = id ? 'Edit role' : 'New role';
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
      const tag=Object.hasOwn(spec.agents||{},key)?'Workflow':Object.hasOwn(roleStore(),key)?'Saved':'Template';
      btn.innerHTML=`<strong>${esc(key)}</strong><small>${esc(item.model)} · ${tag}</small>`;
      btn.onclick=()=>editRole(key);
      el('roles').append(btn);
    }
  }
  el('new-role').onclick=()=>{editRole();el('role-id').focus();};
  el('duplicate-role').onclick=()=>{
    const values=['role-model','role-prompt','role-files'].map(k=>el(k).value);
    editRole();
    ['role-model','role-prompt','role-files'].forEach((k,i)=>el(k).value=values[i]);
    el('role-id').focus();
  };
  el('role-form').onsubmit=guard(async event=>{
    event.preventDefault();
    const id=el('role-id').value;
    if (!el('role-id').readOnly && Object.hasOwn(roles(),id)) throw Error('Role ID already exists');
    const profile={model:el('role-model').value.trim(),instructions:el('role-prompt').value.trim(),files:lines(el('role-files').value)};
    await request('workflows/validate',{version:1,name:'Role',agents:{[id]:profile},steps:[{name:'Check',command:'true'}]});
    localStorage.setItem('loopforge.roles',JSON.stringify({...roleStore(),[id]:profile}));
    if (Object.hasOwn(spec.agents||{},id)) {spec.agents[id]=profile;changed();}
    editRole(id);draw();toast('Role saved','success');
  });
  el('remove-role').onclick=guard(()=>{
    const id=el('role-id').value;
    if (walk(spec.steps).some(s=>roleKey(s)===id)) throw Error('Detach this role from all steps first');
    if (!confirm('Remove this saved role and restore its template if available?')) return;
    const items=roleStore();
    delete items[id];
    localStorage.setItem('loopforge.roles',JSON.stringify(items));
    if (Object.hasOwn(spec.agents||{},id)) {delete spec.agents[id];changed();}
    editRole('developer');draw();
  });
  function policy() {
    const menu=el('rework');
    menu.replaceChildren(new Option('Stop on rejection',''));
    spec.steps.filter(s=>walk([s]).some(t=>kind(t)==='loop')).forEach(s=>menu.add(new Option(s.name,s.name)));
    menu.value=spec.rework?.target||'';
    if (spec.rework && !menu.value) delete spec.rework;
    el('attempt-label').hidden=!spec.rework;
    if (document.activeElement!==el('attempts')) el('attempts').value=spec.rework?.max_attempts??2;
    el('policy').textContent=spec.rework?'Feedback goes to the selected step. Downstream checks repeat.':'Enable rework by choosing an editing step.';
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
    let html=`<div class="wf-evidence"><strong>Artifacts · ${items.length} &nbsp; / &nbsp; Reworks · ${history.length}</strong>`;
    items.forEach(([name,a],i)=>{
      let value=a.content;
      if (/\.json$/i.test(name)) {try {value=JSON.stringify(JSON.parse(value),null,2);}catch {}}
      let preview='<pre>'+esc(value)+'</pre>';
      if (/\.(patch|diff)$/i.test(name)) preview=formatDiff(value);
      if (/\.md$/i.test(name)) preview='<div class="wf-md">'+esc(value).replace(/^#{1,6} (.+)$/gm,'<strong>$1</strong>').replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>')+'</div>';
      if (/\.html?$/i.test(name)) {
        const safe='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">'+value;
        preview=`<iframe sandbox="" referrerpolicy="no-referrer" title="Isolated preview" width="100%" height="280" srcdoc="${esc(safe).replace(/"/g,'&quot;')}"></iframe>`+preview;
      }
      html+=`<details><summary>${esc(name)}<span>${esc(a.producer)} · ${a.size} bytes</span></summary>
        <button class="btn btn-sm btn-secondary" onclick="workflowEditor.download('${id}',${i})">Download</button>${preview}</details>`;
    });
    history.forEach((r,i)=>{html+=`<details><summary>Rework ${i+1} · ${esc(r.source)} → ${esc(r.target)}</summary><pre>${esc(r.reason)}</pre>${formatDiff(r.diff)}</details>`;});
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
    menu.replaceChildren(new Option('Load workflow…',''));
    for (const [title, list, prefix] of [['Templates',templates,'t'],['Saved in this browser',saved(),'s']]) {
      const group = document.createElement('optgroup');
      group.label = title;
      list.forEach((item,index) => group.append(new Option(item.name,prefix+index)));
      if (list.length) menu.append(group);
    }
  }
  function load(value) {
    spec = structuredClone(value);
    spec.agents ??= {};
    current = spec.steps;
    stack = [];
    environment();
    selected = 0;
    dirty = false;
    el('name').value = spec.name;
    el('timeout').value = spec.timeout;
    note();
    draw();
  }
  function environment() {
    el('sandbox').value = spec.sandbox ? 'docker' : 'host';
    el('environment').textContent = spec.sandbox ?
      'Offline Docker checks · Agents run on the host.' : 'Host shell · Only run trusted commands.';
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
    if (steps.slice(0,-1).some(s => kind(s)==='review')) return note('Review must remain last.');
    current.splice(0,current.length,...steps);
    selected = to;
    changed();
    draw();
  }
  function summary(step) {
    if ('condition' in step) return 'Branch · ' + step.condition;
    if ('parallel' in step) return 'Parallel · ' + step.parallel.map(l=>l.name).join(' / ');
    if ('command' in step) return 'Check · ' + step.command;
    const agent = roleKey(step) ? roleKey(step)+' · '+label(modelOf(step)) : label(modelOf(step));
    if (kind(step)==='review') return 'Review · ' + agent;
    if (kind(step)==='report') return agent+' → '+step.output;
    return agent + ' · ' + step.strategy + ' · ' + step.max_rounds + ' rounds';
  }
  function drawList() {
    policy();
    const list = el('list'), count = current.length;
    el('path').textContent = stack.length ? stack.map(p=>p.path).join(' / ') : 'Execution order';
    el('back').hidden = !stack.length;
    document.querySelector('.wf-end').hidden = !!stack.length;
    document.querySelector('[data-add="parallel"]').disabled = stack.some(p=>p.lane) || stack.length>=6;
    document.querySelector('[data-add="branch"]').disabled = stack.length>=6;
    const review = kind(current.at(-1))==='review';
    document.querySelector('[data-add="review"]').disabled = review || !!stack.length;
    el('count').textContent = count + (count === 1 ? ' step' : ' steps');
    list.replaceChildren();
    current.forEach((step,i) => {
      const type = kind(step);
      const row = document.createElement('div');
      row.className = 'wf-row';
      row.draggable = type !== 'review';
      row.innerHTML = `<button class="wf-node" aria-pressed="${i===selected}">
        <span class="wf-icon ${type}"><svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" width="19" height="19"><path d="${icons[type]}"/></svg></span>
        <span class="wf-title"><strong>${esc(step.name || 'Untitled')}</strong><small>${esc(summary(step))}</small></span>
        <span class="wf-index">${String(i+1).padStart(2,'0')}</span></button>
        <div class="wf-controls">
        <button class="btn btn-ghost" aria-label="Move up" title="Move up" ${!i||type==='review'?'disabled':''}>↑</button>
        <button class="btn btn-ghost" aria-label="Move down" title="Move down" ${i>=count-1-Number(review)?'disabled':''}>↓</button>
        <button class="btn btn-ghost" aria-label="Remove step" title="Remove step" ${count===1 && !stack.at(-1)?.optional?'disabled':''}>×</button></div>`;
      const [pick,up,down,remove] = row.querySelectorAll('button');
      pick.onclick = () => {selected=i; draw();};
      up.onclick = () => move(i,i-1);
      down.onclick = () => move(i,i+1);
      remove.onclick = () => {
        current.splice(i,1);
        selected = Math.max(0,Math.min(i,count-2));
        changed();
        draw();
      };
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
    drawList();
    const step = current[selected], type = kind(step);
    if (!step) {
      el('edit-label').textContent = 'Empty branch';
      el('fields').innerHTML = '<p>This path skips to the next step. Add a step to run it here.</p>';
      return;
    }
    el('edit-label').textContent = 'Step ' + (selected+1) + '  /  ' + kinds[type] + ' settings';
    const fields = el('fields');
    fields.innerHTML = '<label>Step name<input class="input" data-field="name"></label>';
    if (type==='loop') fields.innerHTML += `
      <label>Strategy<select class="select" data-field="strategy">${['fix','generate','optimize','refactor','review'].map(s=>'<option>'+s+'</option>').join('')}</select></label>
      <label>Instructions (optional)<textarea class="input" data-field="goal" rows="2" placeholder="Describe what to change or preserve"></textarea></label>`;
    if (type==='report') fields.innerHTML += `<label>Report request<textarea class="input" rows="3" data-field="prompt"></textarea></label>
      <label>Output artifact<input class="input" data-field="output" placeholder="plan.md"></label>`;
    if (['loop','review','report'].includes(type)) {
      fields.innerHTML+='<label>Agent role<select class="select" id="wf-role"></select></label>';
      const [name,...suffix] = modelOf(step).split(':');
      const runner = runners[name] ? name : 'api';
      fields.innerHTML += `<div class="wf-pair"><label>Executor<select class="select" id="wf-runner">
        <option value="codex">Codex CLI</option><option value="claude-code">Claude Code CLI</option>
        <option value="api">Model API</option></select></label>
        <label>Model<input id="wf-model" class="input" placeholder="CLI default"></label></div>`;
      fields.dataset.runner = runner;
      fields.dataset.model = runner==='api' ? modelOf(step) : suffix.join(':');
    }
    if (type==='loop'||type==='check') fields.innerHTML += `
      <label>${type==='loop'?'Evaluation command':'Shell command'}<textarea class="input code-input" data-field="${type==='loop'?'evaluation':'command'}" rows="2" spellcheck="false"></textarea></label>`;
    if (type==='loop') fields.innerHTML += `
      <div class="wf-pair"><label>Max rounds<input class="input" type="number" min="1" data-field="max_rounds"></label>
      <label>Threshold<input class="input" type="number" min="0" max="1" step="0.05" data-field="threshold"></label></div>`;
    if (type==='review') fields.innerHTML += '<p>Reviews the combined diff without editing files. A rejection or an invalid verdict blocks publication.</p>';
    if (type==='check') fields.innerHTML += '<p>A nonzero exit code stops the workflow. The next step receives the retained patches in a fresh copy.</p>';
    if (type==='branch') {
      fields.innerHTML += `<label>Condition command<textarea class="input code-input" data-field="condition" rows="2"></textarea></label>
        <p>Exit 0 takes the first path. Exit 1 takes the second. Other codes stop the workflow.</p>
        <div class="wf-routes"></div>`;
      for (const route of ['then','otherwise']) {
        const link = document.createElement('button');
        const title = route==='then' ? 'Then' : 'Otherwise';
        link.className = 'wf-route';
        link.innerHTML = '<strong>'+title+' · '+(route==='then'?0:1)+'</strong><span></span>';
        link.lastChild.textContent = step[route].map(s=>s.name).join(' → ') || 'Skip';
        link.onclick = () => openSteps(step[route],step.name+' / '+title,false,route==='otherwise');
        fields.querySelector('.wf-routes').append(link);
      }
    }
    if (type==='parallel') {
      fields.innerHTML += `<label>Concurrent lanes<input class="input" type="number" min="1" max="8" data-field="concurrency"></label>
        <div class="wf-lanes"></div><label>Verify after merge<textarea class="input code-input" data-field="verify" rows="2" placeholder="Required when lanes contain agents"></textarea></label>
        <p>Lanes start from the same snapshot. If two edit the same file, the entire group stops.</p>`;
      const lanes = fields.querySelector('.wf-lanes');
      step.parallel.forEach((lane,i) => {
        const row = document.createElement('div');
        row.className = 'wf-lane';
        row.innerHTML = `<input class="input" aria-label="Lane ${i+1} name">
          <button class="btn btn-secondary">Edit steps (${lane.steps.length}) →</button>
          <button aria-label="Remove lane" class="btn btn-ghost" ${step.parallel.length<=2?'disabled':''}>×</button><small></small>`;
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
      add.textContent = '+ Lane';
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
    if(type!=='parallel') lists.inputs='Input artifacts';
    if(type==='check') lists.outputs='Output artifacts';
    if(type==='report'||type==='loop') lists.files='Source paths or patterns';
    for(const [key,label] of Object.entries(lists)) {
      const row=document.createElement('label');
      row.textContent=label;
      const input=document.createElement('textarea');
      input.className='input code-input';input.rows=2;
      input.dataset.paths=key;
      input.placeholder=key==='files'?'One per line · defaults to role or auto':'One path per line · e.g. report.md';
      input.value=(step[key]||[]).join('\n');
      input.oninput=()=>{step[key]=lines(input.value);changed();};
      row.append(input);fields.append(row);
    }
    fields.querySelectorAll('[data-field]').forEach(input => {
      const key = input.dataset.field;
      input.value = step[key] ?? '';
      input.oninput = () => {
        if (key==='name' && !stack.length && spec.rework?.target===step.name && spec.rework) spec.rework.target=input.value;
        if ((key==='goal'||key==='verify') && !input.value.trim()) delete step[key];
        else step[key] = input.type==='number' ? input.valueAsNumber : input.value;
        changed(); drawList();
      };
    });
    if(['loop','review','report'].includes(type)) {
      const role=el('role'),roleField=type==='review'?'review_agent':'agent',modelField=type==='review'?'review_model':'model';
      role.add(new Option('Custom executor',''));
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
      const select = el('runner'), model = el('model');
      select.value = fields.dataset.runner;
      model.value = fields.dataset.model;
      model.placeholder = select.value==='api' ? 'e.g. deepseek-chat' : 'CLI default';
      model.oninput = () => {
        const name = model.value.trim();
        step[modelField] = select.value==='api' ? name :
          select.value + (name ? ':' + name : '');
        changed(); drawList();
      };
      select.onchange = () => {
        model.value = select.value==='api' ? 'deepseek-chat' : '';
        model.placeholder = select.value==='api' ? 'e.g. deepseek-chat' : 'CLI default';
        model.oninput();
      };
    }
  }

  document.querySelectorAll('[data-add]').forEach(btn => btn.onclick = () => {
    const type = btn.dataset.add;
    const step = structuredClone(templates.flatMap(t=>t.steps).find(s=>kind(s)===type));
    if (type==='report') {delete step.agent;step.model='claude-code';}
    const names = current.map(s=>s.name);
    for(let n=2; names.includes(step.name); n++) step.name = kinds[type] + ' ' + n;
    selected = current.length - Number(kind(current.at(-1))==='review');
    current.splice(selected,0,step);
    changed(); draw();
  });
  const validate = () => request('workflows/validate',spec);
  el('validate').onclick = guard(async () => {
    await validate();
    note('Valid workflow · ' + spec.steps.length + ' top-level steps',true);
    toast('Workflow validated','success');
  });
  el('timeout').oninput = () => {spec.timeout=el('timeout').valueAsNumber;changed();};
  el('name').oninput = () => {spec.name=el('name').value;changed();};
  el('library').onchange = guard(event => {
    const key = event.target.value;
    event.target.value = '';
    if (!key || (dirty && !confirm('Replace unsaved workflow edits?'))) return;
    load((key[0]==='s'?saved():templates)[Number(key.slice(1))]);
  });
  el('save').onclick = guard(async () => {
    await validate();
    const items = saved();
    const index = items.findIndex(item=>item.name===spec.name);
    if(index>=0 && !confirm('Replace the saved workflow with this name?')) return;
    items[index<0?items.length:index] = spec;
    localStorage.setItem('loopforge.workflows',JSON.stringify(items));
    dirty=false; library(); note('Saved in this browser. Repository paths are not saved.',true);
    toast('Workflow saved','success');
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
    if (!body.target) {el('target').focus(); throw new Error('Choose the Git repository root.');}
    el('run').disabled = true;
    try {
      const run=await request('workflows/run',body);
      selectedId=run.id;
      rendered='';
      switchView('tasks');
      await refresh();
    } finally {el('run').disabled=false;}
  }
  el('run').onclick = guard(()=>start({workflow:spec,target:el('target').value.trim(),
    include:el('files').value.split('\n').map(x=>x.trim()).filter(Boolean)}));
  library(); load(templates[0]);
  return {
    roles:()=>editRole(Object.keys(spec.agents)[0]||'developer'), evidence, download,
    connect:guard(async ()=>{
      const info = await request('workflows/runners');
      el('installed').innerHTML=Object.entries(runners).map(([id,label])=>
        '<span class="'+(info[id]?'found':'')+'">'+label+(info[id]?' detected':' not found')+'</span>').join('');
    }),
    loadRun:guard(async id=>{
      if (dirty && !confirm('Replace unsaved workflow edits?')) return;
      const {config}=await request('loops/'+id);
      load(config.metadata.workflow);
      el('target').value=config.target.path;
      el('files').value=config.metadata.include.join('\n');
      document.querySelector('.wf-include').open=!!el('files').value;
      switchView('workflows');
    }),
    retry:guard(async id=>{
      const {config}=await request('loops/'+id);
      await start({workflow:config.metadata.workflow,target:config.target.path,include:config.metadata.include,resume:id});
    }),
    stop:guard(async id=>{await request('loops/'+id+'/stop',{});await refresh();})
  };
})();
if (['#workflows','#strategies','#agents'].includes(location.hash)) switchView(location.hash.slice(1));
