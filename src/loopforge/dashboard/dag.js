// The view uses array indices only for DOM handles. YAML edges always reference step names.
function createDagCanvas({el, kind, kinds, icons, summary, nodeStatus, commit, select, remove, error, add}) {
  const board = el('viewport'), plane = el('plane'), cards = el('cards'), edges = el('edges');
  const W = 188, H = 96;
  let steps, graph, active, parents, points, source = null, drag = null;
  let vertical = false, zoom = 1, x = 0, y = 0, refit = true;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const hint = message => el('hint').textContent = message || t('拖动节点 · 连接端口 · 点击连线移除依赖','Drag nodes · Link ports · Click a line to remove');
  const translate = p => 'translate(' + p.x + 'px,' + p.y + 'px)';
  function transform() {
    plane.style.transform = translate({x,y}) + ' scale(' + zoom + ')';
    board.style.backgroundPosition = x + 'px ' + y + 'px';
    board.style.backgroundSize = Math.max(10,20*zoom)+'px '+Math.max(10,20*zoom)+'px';
    el('scale').textContent = Math.round(zoom * 100) + '%';
  }
  function fit() {
    if (!board.clientWidth || !points?.length) return;
    if(!Object.keys(graph.positions||{}).length && vertical!==(board.clientWidth<530)) {
      points=layout();
      for(let i=0;i<points.length;i++) cards.children[i].style.transform=translate(points[i]);
      paint();
    }
    const xs = points.map(p=>p.x), ys = points.map(p=>p.y);
    const left = Math.min(...xs), top = Math.min(...ys);
    const width = Math.max(...xs) + W - left, height = Math.max(...ys) + H - top;
    zoom = clamp(Math.min((board.clientWidth-54)/width, (board.clientHeight-115)/height), .08, 1.15);
    x = (board.clientWidth - width*zoom)/2 - left*zoom;
    y = (board.clientHeight - height*zoom)/2 - top*zoom - 4;
    refit = false;
    transform();
  }
  function scale(next, cx=board.clientWidth/2, cy=board.clientHeight/2) {
    next = clamp(next, .08, 2);
    x = cx - (cx-x)*next/zoom;
    y = cy - (cy-y)*next/zoom;
    zoom = next;
    transform();
  }
  board.addEventListener('wheel', e=>{
    if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
    e.preventDefault();
    const r = board.getBoundingClientRect();
    scale(zoom*Math.exp(-e.deltaY*.005), e.clientX-r.left, e.clientY-r.top);
  }, {passive:false});
  el('minus').onclick = ()=>scale(zoom/1.2);
  el('plus').onclick = ()=>scale(zoom*1.2);
  el('scale').onclick = ()=>scale(1);
  el('fit').onclick = fit;
  window.addEventListener('resize',()=>requestAnimationFrame(fit));
  new ResizeObserver(()=>{ if(board.clientWidth) fit(); }).observe(board);

  function layout() {
    vertical=board.clientWidth>0 && board.clientWidth<530;
    board.classList.toggle('vertical',vertical);
    const levels = [];
    function depth(i) {
      if (levels[i] == null) levels[i] = parents[i].length ? 1+Math.max(...parents[i].map(depth)) : 0;
      return levels[i];
    }
    const columns = [];
    steps.forEach((_,i)=>(columns[depth(i)] ??= []).push(i));
    return levels.map((level,i)=>{
      const group=columns[level], offset=group.indexOf(i)-(group.length-1)/2;
      return vertical ? {x:offset*(W+22),y:level*(H+52)} : {x:level*(W+62), y:offset*(H+48)};
    });
  }
  let palette;
  document.querySelectorAll('[data-add]').forEach(btn=>{
    btn.ondragstart=e=>{
      palette=btn;
      e.dataTransfer.setData('text/plain',btn.dataset.add);
      e.dataTransfer.effectAllowed='copy';
    };
    btn.ondragend=()=>{palette=null;board.classList.remove('dropping');};
  });
  board.ondragover=e=>{
    if(!palette || palette.disabled) return;
    e.preventDefault();
    e.dataTransfer.dropEffect='copy';
    board.classList.add('dropping');
  };
  board.ondrop=e=>{
    if(!palette || palette.disabled) return;
    e.preventDefault();
    const p=point(e);
    add(palette.dataset.add,{x:Math.round(p.x-W/2),y:Math.round(p.y-H/2)});
  };
  function placeNew(dag,parent,name,drop) {
    if(drop) {
      dag.positions=Object.fromEntries(steps.map((s,i)=>[s.name,points[i]]));
      dag.positions[name]=drop;
      return;
    }
    if(!Object.keys(dag.positions||{}).length) return;
    const {x,y}=points[steps.findIndex(s=>s.name===parent)];
    const p=vertical?{x,y:y+H+52}:{x:x+W+62,y};
    while(points.some(other=>Math.abs(other.x-p.x)<W+20 && Math.abs(other.y-p.y)<H+20)) p.y+=H+48;
    dag.positions={...dag.positions,[name]:p};
  }
  function savePositions() {
    graph.positions = Object.fromEntries(steps.map((s,i)=>[s.name,points[i]]));
    commit(active);
  }
  el('layout').onclick = ()=>{ points = layout(); refit = true; savePositions(); };
  const point = e=>{
    const rect=board.getBoundingClientRect();
    return {x:(e.clientX-rect.left-x)/zoom, y:(e.clientY-rect.top-y)/zoom};
  };
  function paint(mouse) {
    let svg = '<defs>';
    for(const [key,color] of [['muted','#8a9bb4'],['blue','#386de1']]) {
      svg += '<marker id="arrow-'+key+'" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path fill="'+color+'" d="M0 0L8 4L0 8Z"/></marker>';
    }
    svg += '</defs>';
    function wire(a,b,end) {
      const p=points[a], q=points[b], ax=p.x+W+5, ay=p.y+H/2;
      const bx=end?.x ?? q.x-8, by=end?.y ?? q.y+H/2;
      const dx=Math.max(26, Math.abs(bx-ax)*.52);
      let d='M'+ax+' '+ay+' C'+(ax+dx)+' '+ay+' '+(bx-dx)+' '+by+' '+bx+' '+by;
      if(bx<ax && Math.abs(by-ay)<H+35) {
        const mid=Math.min(by,ay)-H/2-26;
        d='M'+ax+' '+ay+' C'+(ax+64)+' '+ay+' '+(ax+64)+' '+mid+' '+ax+' '+mid+
          ' H'+bx+' C'+(bx-64)+' '+mid+' '+(bx-64)+' '+by+' '+bx+' '+by;
      }
      if(vertical) {
        const sx=p.x+W/2, sy=p.y+H+5, tx=end?.x??q.x+W/2, ty=end?.y??q.y-8;
        const bend=Math.max(18, Math.abs(ty-sy)*.5);
        d='M'+sx+' '+sy+' C'+sx+' '+(sy+bend)+' '+tx+' '+(ty-bend)+' '+tx+' '+ty;
      } else if(!end && bx-ax>W+50 && Math.abs(by-ay)<H && points.some(r=>
        r.x>ax && r.x<bx && Math.abs(r.y+H/2-ay)<H/2+10)) {
        const detour=Math.min(ay,by)-H/2-23;
        d='M'+ax+' '+ay+' C'+(ax+40)+' '+ay+' '+ax+' '+detour+' '+(ax+46)+' '+detour+
          ' H'+(bx-46)+' C'+bx+' '+detour+' '+(bx-40)+' '+by+' '+bx+' '+by;
      }
      const key=(active===a||active===b||end)?'blue':'muted';
      svg+='<path d="'+d+'" class="wire '+key+'" marker-end="url(#arrow-'+key+')"/>';
      if(!end) svg+='<path d="'+d+'" class="hit" data-a="'+a+'" data-b="'+b+'"><title>'+t('移除依赖','Remove dependency')+'</title></path>';
    }
    parents.forEach((list,b)=>list.forEach(a=>wire(a,b)));
    if (mouse && source!=null) wire(source,null,mouse);
    edges.innerHTML=svg;
  }
  function reset() {
    source=null;
    cards.querySelector('.linking')?.classList.remove('linking');
    hint();
  }
  function link(a,b,drop=false) {
    reset();
    const list=graph.needs[steps[b].name], key=steps[a].name;
    if(drop) {
      graph.needs[steps[b].name]=list.filter(n=>n!==key);
    } else {
      if(list.includes(key)) return error(t('该依赖已存在。','This dependency already exists.'));
      if(kind(steps[a])==='review') return error(t('评审必须是最后一个节点。','Review must be the final node.'));
      const seen=new Set();
      function visits(i) {
        if(seen.has(i)) return false;
        seen.add(i);
        return i===b || parents[i].some(visits);
      }
      if(visits(a)) return error(t('这样连接会形成循环依赖，请改选其他节点。','Cannot connect these nodes: dependency cycle.'));
      list.push(key);
    }
    // Keep the layout stable as edges change.
    graph.positions=Object.fromEntries(steps.map((s,i)=>[s.name,points[i]]));
    commit(b);
  }
  function startLink(i) {
    reset();
    source=i;
    cards.children[i].classList.add('linking');
    hint(t('选择下一个节点，按 Esc 取消','Choose the next node · Esc to cancel'));
  }
  function dependencies() {
    const box=el('deps');
    box.replaceChildren();
    const label=document.createElement('label');
    label.textContent=t('前置依赖','Depends on');
    const select=document.createElement('select');
    select.className='select';
    select.add(new Option(parents[active].length?t('添加依赖…','Add dependency…'):t('无依赖，作为起始节点','No dependencies · Start node'),''));
    steps.forEach((s,i)=>{
      if(i!==active && !parents[active].includes(i) && kind(s)!=='review') select.add(new Option(s.name,i));
    });
    select.onchange=()=>{
      if (!select.value) return;
      const i=Number(select.value);
      select.value='';
      link(i,active);
    };
    label.append(select);box.append(label);
    parents[active].forEach(i=>{
      const button=document.createElement('button');
      button.className='dag-chip';
      button.textContent=steps[i].name+'  ×';
      button.setAttribute('aria-label',t('移除依赖 ','Remove dependency ')+steps[i].name);
      button.onclick=()=>link(i,active,true);
      box.append(button);
    });
  }
  function render(list, dag, selected, states, refreshInspector) {
    steps=list; graph=dag; active=selected;
    const indices=new Map(steps.map((s,i)=>[s.name,i]));
    parents=steps.map(s=>graph.needs[s.name].map(name=>indices.get(name)));
    const auto=layout();
    if(Object.keys(graph.positions||{}).length) {
      const xs=Object.values(graph.positions).map(p=>p.x), ys=Object.values(graph.positions).map(p=>p.y);
      vertical=(Math.max(...ys)-Math.min(...ys))>(Math.max(...xs)-Math.min(...xs))*1.15;
      board.classList.toggle('vertical',vertical);
    }
    points=steps.map((s,i)=>Object.hasOwn(graph.positions||{},s.name)? {...graph.positions[s.name]}:auto[i]);
    if(refreshInspector) dependencies();
    if (board.closest('[hidden]')) return;
    cards.replaceChildren();
    reset();
    steps.forEach((s,i)=>{
      const card=document.createElement('div'), type=kind(s);
      card.className='dag-card';
      card.dataset.i=i;
      card.style.transform=translate(points[i]);
      const button=document.createElement('button');
      button.className='dag-node';
      button.setAttribute('aria-pressed',String(i===active));
      const status=states?.[s.name];
      const badge=nodeStatus(status) || (!parents[i].length?t('起点','Start'):parents[i].length>1?t('汇合','Join'):'');
      const detail=s.outputs?.length ? '→ '+s.outputs.join(', ') : summary(s,true);
      button.innerHTML='<span class="dag-type"><span class="wf-icon '+type+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="'+icons[type]+'"/></svg></span>'+kinds[type]+'<small></small></span><strong></strong><span class="dag-detail"></span>';
      button.querySelector('strong').textContent=s.name;
      button.querySelector('small').textContent=badge;
      if(status) button.dataset.status=status;
      button.lastChild.textContent=detail;
      button.title=s.name+' · '+summary(s);
      button.onclick=e=>{if(!e.detail) source==null ? select(i) : link(source,i);};
      card.append(button);
      for(const port of ['in','out']) {
        if(type==='review' && port==='out') continue;
        const handle=document.createElement('button');
        handle.className='dag-port '+port;
        handle.title=(port==='out'?t('从此节点连出 · ','Connect from '):t('连接到此节点 · ','Connect to '))+s.name;
        handle.setAttribute('aria-label',handle.title);
        handle.onclick=e=>{
          if(e.detail) return;
          if(port==='out') startLink(i);
          else if(source!=null) link(source,i);
          else select(i);
        };
        card.append(handle);
      }
      cards.append(card);
    });
    paint();
    if(refit) fit();
  }
  board.onpointerdown=e=>{
    if(e.button!==0 || drag) return;
    const card=e.target.closest('.dag-card'), i=card ? Number(card.dataset.i) : null;
    const edge=e.target.closest('.hit');
    const mode=edge?'edge':!card?'pan':e.target.closest('.out')?'wire':source!=null?'end':'move';
    drag={id:e.pointerId,mode,i,edge,cx:e.clientX,cy:e.clientY,x,y,initial:points[i],moved:false};
    if(mode==='wire') startLink(i);
    board.setPointerCapture(e.pointerId);
    board.focus({preventScroll:true});
    e.preventDefault();
  };
  board.onpointermove=e=>{
    if(!drag || drag.id!==e.pointerId) return;
    const dx=e.clientX-drag.cx, dy=e.clientY-drag.cy;
    if(!drag.moved && Math.hypot(dx,dy)<4) return;
    drag.moved=true;
    if(drag.mode==='pan') {
      x=drag.x+dx; y=drag.y+dy; transform();
    } else if(drag.mode==='wire') {
      paint(point(e));
    } else if(drag.mode==='move') {
      const snap=v=>clamp(Math.round(v/4)*4,-100000,100000);
      points[drag.i]={x:snap(drag.initial.x+dx/zoom),y:snap(drag.initial.y+dy/zoom)};
      cards.children[drag.i].style.transform=translate(points[drag.i]);
      paint();
    }
  };
  function cancel() {
    if(drag?.mode==='move') {
      points[drag.i]=drag.initial;
      cards.children[drag.i].style.transform=translate(drag.initial);
    }
    drag=null;reset();paint();
  }
  board.onpointercancel=cancel;
  board.onpointerup=e=>{
    if(!drag || drag.id!==e.pointerId) return;
    const {mode,i,moved,edge}=drag;
    drag=null;
    if(mode==='wire' && moved) {
      const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('.dag-card');
      paint();
      if(target) link(i,Number(target.dataset.i));
      else reset();
    } else if(mode==='end') link(source,i);
    else if(mode==='edge' && !moved) link(Number(edge.dataset.a),Number(edge.dataset.b),true);
    else if(mode==='move') {
      if(moved) { active=i;savePositions(); }
      else select(i);
    } else if(mode==='pan' && !moved) reset();
  };
  board.onkeydown=e=>{
    if(e.key==='Escape' && (drag || source!=null)) {e.preventDefault();cancel();}
    if(e.key.startsWith('Arrow')) {
      e.preventDefault();
      x+=e.key==='ArrowRight'?-50:e.key==='ArrowLeft'?50:0;
      y+=e.key==='ArrowDown'?-50:e.key==='ArrowUp'?50:0;
      transform();
    }
    if(e.key==='Delete' || e.key==='Backspace') {
      e.preventDefault();
      const card=e.target.closest('.dag-card');
      remove(card ? Number(card.dataset.i) : active);
    }
  };
  return {render, fit, placeNew, reset:()=>{refit=true;drag=null;source=null;}};
}
