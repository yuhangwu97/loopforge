const workflowEditor = (() => {
  const el = name => document.getElementById('wf-' + name);
  const runners = {'codex':'Codex CLI', 'claude-code':'Claude Code CLI'};
  const kinds = {loop:'Agent', check:'Check', branch:'Branch', parallel:'Parallel', review:'Review'};
  const icons = {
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
    ]}
  ];
  let spec, current, stack, selected = 0, dragIndex, dirty = false;
  const kind = s => !s ? null : 'condition' in s ? 'branch' : 'parallel' in s ? 'parallel' : 'command' in s ? 'check' : 'review_model' in s ? 'review' : 'loop';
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
    if ('review_model' in step) return 'Review · ' + label(step.review_model);
    return label(step.model) + ' · ' + step.strategy + ' · ' + step.max_rounds + ' rounds';
  }
  function drawList() {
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
    if (type==='loop'||type==='review') {
      const key = type==='loop'?'model':'review_model';
      const [name,...suffix] = step[key].split(':');
      const runner = runners[name] ? name : 'api';
      fields.innerHTML += `<div class="wf-pair"><label>Executor<select class="select" id="wf-runner">
        <option value="codex">Codex CLI</option><option value="claude-code">Claude Code CLI</option>
        <option value="api">Model API</option></select></label>
        <label>Model<input id="wf-model" class="input" placeholder="CLI default"></label></div>`;
      fields.dataset.runner = runner;
      fields.dataset.model = runner==='api' ? step[key] : suffix.join(':');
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
    fields.querySelectorAll('[data-field]').forEach(input => {
      const key = input.dataset.field;
      input.value = step[key] ?? '';
      input.oninput = () => {
        if ((key==='goal'||key==='verify') && !input.value.trim()) delete step[key];
        else step[key] = input.type==='number' ? input.valueAsNumber : input.value;
        changed(); drawList();
      };
    });
    if(type==='loop'||type==='review') {
      const select = el('runner'), model = el('model');
      select.value = fields.dataset.runner;
      model.value = fields.dataset.model;
      model.placeholder = select.value==='api' ? 'e.g. deepseek-chat' : 'CLI default';
      model.oninput = () => {
        const name = model.value.trim();
        step[type==='loop'?'model':'review_model'] = select.value==='api' ? name :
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
if (['#workflows','#strategies'].includes(location.hash)) switchView(location.hash.slice(1));
