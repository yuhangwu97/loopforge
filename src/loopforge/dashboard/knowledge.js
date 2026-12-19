// Knowledge is curated explicitly. A source selection only prepares a local draft.
window.knowledgeDesk = (() => {
  const root = byId('view-knowledge');
  const owner = () => window.sessionRole === 'owner';
  const path = id => 'knowledge/' + encodeURIComponent(id);
  const sources = project => api('knowledge/sources?project_id=' + encodeURIComponent(project));
  const retros = id => api('knowledge/retrospectives' + (id?'?project_id='+encodeURIComponent(id):''));
  const documents = id => api('knowledge/documents?project_id='+encodeURIComponent(id),{signal:AbortSignal.timeout(30000)});
  const save = (url, body) => api(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const kinds = {
    rule: [t('项目约束','Rule'),'access','violet'],
    decision: [t('架构决策','Decision'),'branch','blue'],
    practice: [t('开发实践','Practice'),'checkfile','teal'],
    lesson: [t('经验教训','Lesson'),'review','orange']
  };
  const states = {
    active: [t('可引用','Available'),'done'],
    stale: [t('需复核','Review required'),'paused'],
    archived: [t('已归档','Archived'),'']
  };
  const byline = item => esc(item.updated_by==='Local owner'?t('本机所有者','Local owner'):item.updated_by)
    + ' · ' + esc(new Date(item.updated_at).toLocaleString(t('zh-CN','en'),{dateStyle:'medium',timeStyle:'short'}));
  const state = item => `<span class="badge ${states[item.status][1]}">${states[item.status][0]}</span>`;
  const reasons = {
    failure:t('任务失败','Failed run'), rework:t('返工','Rework'), accepted:t('交付验收','Acceptance')
  };
  const sourceUrl = src => (src.type==='adr' || src.target_type==='run' ? '#tasks/' : '#deliveries/')
    + encodeURIComponent(src.target_id || src.id);
  const docPath = src => src.path+(src.line?' · L'+src.line:'');
  function label(src) {
    if (!src) return t('手动记录','Manual entry');
    if (src.type==='document') return docPath(src);
    if (src.type==='retro') return t('复盘','Retrospective')+' · '+(reasons[src.event] || src.title);
    const kind = src.type==='adr' ? 'ADR' : t('交付单','Delivery');
    return src.title.startsWith(kind+' · ') ? src.title : kind+' · '+src.title;
  }
  const ref = src => src ? {type:src.type, id:src.id, revision:src.revision} : null;
  const tags = item => item.tags.map(tag=>`<span class="kb-tag">${esc(tag)}</span>`).join('');
  const button = (action,text,glyph='',tone='secondary') => `<button type="button" class="btn btn-${tone}" data-kb="${action}">${glyph?icon(glyph):''}${text}</button>`;
  const options = values => values.map(([key,text])=>`<option value="${esc(key)}">${esc(text)}</option>`).join('');
  const kindOptions = options(Object.entries(kinds).map(([key,[text]])=>[key,text]));
  const title = t('项目知识','Project knowledge');
  const back = `<a href="#knowledge" class="text-btn">${icon('back')}${t('知识列表','Knowledge list')}</a>`;
  const sections = {
    library:[t('知识库','Library'),t('沉淀团队约定、技术决策和交付经验，运行工作流前按需引用。','Save shared rules, technical decisions and lessons for future workflows.')],
    retrospectives:[t('复盘草稿','Retrospectives'),t('任务失败、返工或交付验收后自动生成。核对事实并补充经验后再入库。','Drafts appear after failures, rework or acceptance. Verify the facts and add your conclusions before saving.')],
    documents:[t('仓库文档','Repository docs'),t('从已提交的 Markdown 文档中选取章节，整理成可复用的知识。','Review sections of committed Markdown documents and save the ones you need.')],
    check:[t('需求核对','Check a goal'),t('输入新需求，查找已有约定和可能的冲突。','Compare a new goal with existing knowledge and check for possible conflicts.')]
  };
  const route = name => name==='library' ? '#knowledge' : '#knowledge/'+name;
  let projects=[], items=[], launch=null, generation=0, lastScope;
  let section='library', advice, scan, docState='', docQuery='', retroState='pending';
  let checkedGoal;
  let project='', kind='', tag='', query='', status='';
  const usable = () => projects.filter(p=>p.available);
  const current = id => usable().find(p=>p.id===id);
  function reset(id) {
    if (id!==project) {
      scan=null;
      docQuery=docState='';
      retroState='pending';
    }
    project=id;
    kind=tag=query=status='';
  }

  function fromRetro(target_type,target_id,projectPath) {
    if (!owner()) return;
    launch={target_type,target_id,projectPath,type:'retro'};
    switchView('knowledge/retrospectives');
  }

  function fromSource(type,id,projectPath) {
    if (!owner()) return;
    launch={type,id,projectPath};
    switchView('knowledge');
  }

  async function load(id) {
    const start = launch, token = ++generation;
    advice?.destroy?.();
    advice=null;
    launch=null;
    const workspace = !id || Object.hasOwn(sections,id);
    section = workspace && owner() && id ? id : 'library';
    root.onclick=null;
    root.setAttribute('aria-busy','true');
    root.innerHTML=`<p class="dl-muted">${t('正在读取项目知识…','Loading project knowledge…')}</p>`;
    try {
      const [data,list]=await Promise.all([api(workspace?'knowledge':path(id)),api('projects?brief=true')]);
      if (token!==generation || view!=='knowledge') return;
      projects=list;
      if (!workspace) return detail(data);
      items=data;
      let saved=homeProjectId;
      if (!saved) {
        try { saved=localStorage.getItem('loopforge.lastProject'); } catch { /* optional */ }
      }
      const scope=homeScope==='all'?'':current(saved)?.id || '';
      if (lastScope!==scope) reset(scope);
      lastScope=scope;
      const target=start && usable().sort((a,b)=>b.path.length-a.path.length).find(p=>
        p.path===start.projectPath || start.type==='retro' &&
        (start.projectPath?.startsWith(p.path+'/') || start.projectPath?.startsWith(p.path+'\\')));
      if (target) reset(target.id);
      if (['check','documents'].includes(section) && !current(project)) {
        reset((current(saved) || usable()[0])?.id || '');
      }
      renderList(start?.type==='retro'?start:null);
      if (start && start.type!=='retro') {
        if (!target) return toast(t('请先接入原项目。','Connect the original project first.'),'error');
        const records=await sources(target.id);
        if (token!==generation || view!=='knowledge' || byId('knowledge-dialog')) return;
        const source=records.find(r=>r.id===start.id && r.type===start.type);
        if (source) editor(target.id,null,source);
        else toast(t('这条记录目前不可用，请核对原始决策或验收状态。','Check the decision or acceptance status. This record is unavailable.'),'error');
      }
    } catch (err) {
      if (token!==generation || view!=='knowledge') return;
      if (start && byId('kb-results')) return toast(err.message,'error');
      root.innerHTML=`${back}<p class="dl-warning" role="alert">${esc(err.message)}</p>`;
    } finally { if (token===generation) root.removeAttribute('aria-busy'); }
  }

  function renderList(start=null) {
    const library=section==='library', single=section==='check'||section==='documents';
    const names=new Map((library?projects:usable()).map(p=>[p.id,p.name]));
    if (library) for (const item of items) if (!names.has(item.project_id)) names.set(item.project_id,item.project_name+t(' · 已断开',' · disconnected'));
    if (!names.has(project)) project='';
    const editable=library && owner() && usable().length && (!project || current(project));
    root.innerHTML=`<div class="heading"><div><h1>${title}</h1>
      <p>${sections[section][1]}</p></div>
      ${editable?button('collect',t('从记录整理','From a record'),'book')+button('create',t('新建知识','New entry'),'plus','primary'):''}</div>
      <div class="kb-top">
        ${owner()?`<nav aria-label="${title}">${Object.entries(sections).map(([key,[name]])=>
          `<a href="${route(key)}" ${section===key?'aria-current="page"':''}>${name}${key==='retrospectives'?'<span id="kb-inbox" hidden></span>':''}</a>`).join('')}</nav>`:''}
        ${names.size?`<select id="kb-project" class="select" aria-label="${t('项目','Project')}">${options(single?[...names]:[['',t('全部项目','All projects')],...names])}</select>`:''}
      </div>
      <div id="kb-panel"></div>`;
    const choice=byId('kb-project'), panel=byId('kb-panel');
    if (choice) {
      choice.value=project;
      choice.onchange=e=>{
        ++generation;
        root.removeAttribute('aria-busy');
        advice?.destroy?.();
        advice=null;
        reset(e.target.value);
        renderList();
        byId('kb-project').focus();
      };
    }
    if (!library && !usable().length) {
      panel.innerHTML=`<div class="dl-panel dl-empty"><p>${t('请先接入可用的 Git 项目。','Connect an available Git project to get started.')}</p>
        <a class="btn btn-secondary" href="#projects">${t('接入项目','Connect a project')}</a></div>`;
      return;
    }
    if (owner() && usable().length) loadRetros(panel,start);
    if (section==='retrospectives') return;
    if (section==='documents') return renderDocuments(panel);
    if (section==='check') return renderCheck(panel);
    panel.innerHTML=`<div class="kb-filters">
        <select id="kb-kind" class="select" aria-label="${t('分类','Category')}"><option value="">${t('全部分类','All categories')}</option>${kindOptions}</select>
        <select id="kb-tag" class="select" aria-label="${t('标签','Tag')}"></select>
        <label class="search">${icon('search')}<input type="search" id="kb-query" placeholder="${t('搜索标题、正文、标签或来源','Search entries, tags or sources')}" aria-label="${t('搜索知识','Search knowledge')}"></label>
      </div>
      <div class="dl-panel"><div class="kb-bar">
        <div class="dl-tabs" role="group" aria-label="${t('状态','Status')}"></div>
        ${button('export',t('导出 Markdown','Export Markdown'),'','ghost')}</div>
        <div id="kb-results" aria-live="polite"></div>
      </div>`;
    const availableTags=[...new Set(items.filter(row=>!project || project===row.project_id).flatMap(row=>row.tags))].sort();
    if (!availableTags.includes(tag)) tag='';
    byId('kb-tag').innerHTML=options([['',t('全部标签','All tags')],...availableTags.map(s=>[s,s])]);
    byId('kb-kind').value=kind;
    byId('kb-tag').value=tag;
    byId('kb-query').value=query;
    byId('kb-kind').onchange=e=>{kind=e.target.value; renderRows();};
    byId('kb-tag').onchange=e=>{tag=e.target.value; renderRows();};
    byId('kb-query').oninput=e=>{query=e.target.value; renderRows();};
    root.onclick=e=>{
      const b=e.target.closest('button');
      if (!b) return;
      const selected=current(project) || current(homeProjectId) || usable()[0];
      if (b.dataset.kb==='create') editor(selected.id);
      if (b.dataset.kb==='collect') collect(selected.id);
      if (b.dataset.kb==='reset') {reset(items.some(i=>i.project_id===project)?project:''); renderList();}
      if (b.dataset.state!==undefined) {
        status=b.dataset.state;
        renderRows();
        root.querySelector('[data-state="'+status+'"]').focus();
      }
    };
    renderRows();
  }

  function renderRows() {
    const terms=query.trim().toLowerCase().split(/\s+/);
    const selected=items.filter(item=>{
      if (project && item.project_id!==project || kind && item.kind!==kind || tag && !item.tags.includes(tag)) return false;
      const corpus=[item.title,item.content,...item.tags,item.project_name,label(item.source),item.source?.title,item.source?.id].join('\n').toLowerCase();
      return terms.every(term=>corpus.includes(term));
    });
    root.querySelector('.dl-tabs').innerHTML=['',...Object.keys(states)].map(k=>
      `<button data-state="${k}" aria-pressed="${k===status}">${k?states[k][0]:t('全部','All')} <span>${selected.filter(i=>!k||i.status===k).length}</span></button>`).join('');
    const rows=selected.filter(i=>!status || i.status===status);
    const download=root.querySelector('[data-kb=export]');
    download.disabled=!rows.length;
    download.onclick=()=>exportNotes(rows,download);
    const results=byId('kb-results');
    if (!rows.length) {
      const first=!items.some(item=>!project || project===item.project_id);
      const canConnect=owner() && !usable().length;
      results.innerHTML=`<div class="dl-empty"><span class="tile violet">${icon('book')}</span>
        <h2>${first?t('还没有项目知识','No entries yet'):t('没有匹配的知识','No matching entries')}</h2>
        <p>${!first?t('试试其他关键词或标签。','Try a different keyword or tag.'):canConnect?t('接入代码仓库后，即可整理项目约束和开发经验。','Connect a repository to capture project rules and lessons.'):
           owner()?t('先写下一条团队约定，也可以从已有的验收记录或架构决策开始。','Write down a team convention or start with an accepted delivery or decision.'):
           t('所有者保存的项目知识会显示在这里。','Entries saved by the owner will appear here.')}</p>
        ${canConnect?`<a class="btn btn-secondary" href="#projects">${t('接入项目','Connect a project')}</a>`:
          !first || project && items.length ? button('reset',t('清除筛选','Clear filters')):''}</div>`;
      return;
    }
    results.innerHTML=rows.map(item=>{
      const [name,glyph,tone]=kinds[item.kind];
      return `<a class="kb-row" href="#${path(item.id)}">
        <span class="tile ${tone}">${icon(glyph)}</span>
        <div class="kb-excerpt">
          <div class="kb-line"><strong>${esc(item.title)}</strong><code>v${item.version}</code></div>
          <p>${esc(item.content)}</p>
          <div class="kb-line"><small>${name} · ${esc(item.project_name)}</small>${tags(item)}</div>
        </div>
        <div class="kb-by"><span title="${esc(label(item.source))}">${esc(label(item.source))}</span><small>${byline(item)}</small></div>
        ${state(item)}${icon('right')}</a>`;
    }).join('');
  }

  const sourceLink = src => src.type==='document'
    ? `<div class="kb-path">${icon('checkfile')}<code>${esc(docPath(src))}</code></div>`
    : `<a href="${sourceUrl(src)}" class="text-btn" target="_blank" rel="noopener noreferrer">${esc(label(src))}${src.type==='retro'?' · '+esc(src.target_id):''}${icon('link')}</a>`;
  const rev = src => ['delivery','retro'].includes(src.type) ? new Date(src.revision).toLocaleString(t('zh-CN','en')) : src.revision.slice(0,12);
  const versionLabel = src => ({
    document:t('章节版本','Section revision'), adr:t('决策版本','Revision'),
    delivery:t('原验收时间','Accepted'), retro:t('复盘版本','Draft revision')
  })[src.type];
  const sourceVersion = src => `<small title="${esc(src.revision)}">${versionLabel(src)} · ${esc(rev(src))}</small>
    ${src.commit?`<small title="${esc(src.commit)}">Git · ${esc(src.commit.slice(0,12))}</small>`:''}`;
  const sourceIndex = type => new Map(items.filter(n=>n.source?.type===type && (!project || n.project_id===project))
    .map(n=>[n.project_id+'/'+n.source.id,n]));
  const entryLink = item => `<a class="text-btn" href="#${path(item.id)}">${t('查看知识','View entry')} · v${item.version}${icon('arrow')}</a>`;

  function renderCheck(panel) {
    panel.innerHTML=`<section class="dl-panel kb-check-goal">
      <label for="kb-intent">${t('计划做什么','What do you plan to change?')}</label>
      <textarea id="kb-intent" class="input" rows="4" maxlength="8000" placeholder="${t('例如，移除旧版接口，并删除历史记录中的旧字段。','For example, retire the legacy API and remove old fields from historical records.')}"></textarea>
      <div class="kb-line"><small>${t('仅在本机核对，不会创建任务或调用模型。','Local check only. No tasks or model calls.')}</small>
        <div class="kb-plan">
          ${button('adr',t('起草 ADR','Draft ADR'),'book')}
          ${button('aidlc',t('AI-DLC 规划','Plan AI-DLC'),'branch')}
          ${button('check',t('核对需求','Check goal'),'search','primary')}
        </div></div>
      <small data-limit hidden>${t('可核对 8,000 字以内的需求。生成规划草稿前请精简至 2,000 字。','Check up to 8,000 characters. Shorten to 2,000 before drafting.')}</small>
    </section><div id="kb-advice"></div>`;
    const field=byId('kb-intent'), run=panel.querySelector('[data-kb="check"]');
    const drafts=panel.querySelectorAll('[data-kb="adr"],[data-kb="aidlc"]');
    const controller=advice=window.knowledgeAdvice.mount(byId('kb-advice'),{standalone:true});
    const id=project;
    if (checkedGoal?.id===id) field.value=checkedGoal.value;
    field.oninput=()=>{
      checkedGoal={id,value:field.value};
      run.disabled=!field.value.trim();
      const long=field.value.trim().length>2000;
      panel.querySelector('[data-limit]').hidden=!long;
      drafts.forEach(b=>b.disabled=long || run.disabled);
      controller.update(id,field.value);
    };
    field.oninput();
    drafts.forEach(b=>b.onclick=()=>window.templateCenter.openGoal(current(id),field.value.trim(),b.dataset.kb));
    run.onclick=()=>controller.update(id,field.value,true);
  }

  // The badge and inbox share one projection, including drafts that changed after capture.
  async function loadRetros(panel,start) {
    const inbox=section==='retrospectives';
    if (inbox) panel.innerHTML=`<p class="dl-muted">${t('正在读取复盘草稿…','Loading drafts…')}</p>`;
    try {
      // A file may sit inside multiple registered repositories. Use the original
      // registration on the run even if a closer project was connected later.
      const records=await retros(start?'':project);
      if (!panel.isConnected || view!=='knowledge') return;
      const match=start && records.find(src=>src.target_type===start.target_type && src.target_id===start.target_id);
      if (match && current(match.project_id)) {
        reset(match.project_id);
        byId('kb-project').value=project;
      }
      const index=sourceIndex('retro');
      const rows=records.filter(src=>!project || src.project_id===project)
        .map(src=>({src,item:index.get(src.project_id+'/'+src.id)}));
      const group=({item,src})=>item && (item.archived || item.source.revision===src.revision) ? 'saved' : src.ignored ? 'ignored' : 'pending';
      const count=rows.filter(row=>group(row)==='pending').length;
      const badge=byId('kb-inbox');
      badge.textContent=count;
      badge.hidden=!count;
      if (!inbox) return;
      const chosen=match && rows.find(row=>row.src===match);
      if (chosen) retroState=group(chosen);
      renderRetros(panel,rows,group);
      if (start && !chosen) {
        const saved=items.find(n=>n.source?.type==='retro' && n.source.target_id===start.target_id && n.source.target_type===start.target_type);
        if (saved) switchView(path(saved.id));
        else toast(t('暂无对应复盘，请核对项目和任务状态。','No draft found. Check the project and task status.'));
      }
      if (chosen && !byId('knowledge-dialog')) {
        if (retroState==='saved') switchView(path(chosen.item.id));
        else if (retroState==='pending') editor(chosen.src.project_id,chosen.item,chosen.src);
        else toast(t('该草稿已忽略，可在列表中恢复。','Restore this dismissed draft from the list.'));
      }
    } catch (err) {
      if (!panel.isConnected || !inbox) return;
      panel.innerHTML=`<p class="dl-warning" role="alert">${esc(err.message)} ${button('again',t('重试','Retry'),'refresh','ghost')}</p>`;
      panel.querySelector('button').onclick=()=>loadRetros(panel,start);
    }
  }

  function renderRetros(panel,rows,group) {
    const tabs={pending:t('待整理','To review'),saved:t('已入库','Saved'),ignored:t('已忽略','Dismissed')};
    const visible=rows.filter(row=>group(row)===retroState);
    panel.innerHTML=`<section class="dl-panel">
      <div class="dl-tabs" role="group" aria-label="${t('复盘状态','Draft status')}">
        ${Object.entries(tabs).map(([state,name])=>`<button data-group="${state}" aria-pressed="${retroState===state}">${name} <span>${rows.filter(r=>group(r)===state).length}</span></button>`).join('')}
      </div>
      ${visible.map(({src,item},i)=>`<article class="kb-review-row" data-index="${i}">
        <span class="tile ${src.event==='accepted'?'teal':src.event==='rework'?'violet':'orange'}">${icon(src.event==='accepted'?'done':src.event==='rework'?'refresh':'failed')}</span>
        <div class="kb-review-body">
          <div class="kb-line"><h2>${esc(src.title)}</h2>${item?.archived?state(item):''}</div>
          <div class="kb-line">${sourceLink(src)}<small>${esc(src.project_name)} · ${esc(new Date(src.created_at).toLocaleString(t('zh-CN','en')))}</small></div>
          <details><summary>${t('查看复盘草稿','Preview draft')}</summary><p>${esc(src.summary)}</p></details>
        </div>
        <div class="kb-actions">${item?entryLink(item):''}
          ${retroState==='pending'?button('review',item?t('复核更新','Review update'):t('审核入库','Review & save'),'','secondary'):''}
          ${retroState!=='saved'?button('ignore',src.ignored?t('恢复草稿','Restore'):t('忽略','Dismiss'),'','ghost'):''}
        </div>
      </article>`).join('') || `<div class="dl-empty"><span class="tile violet">${icon('knowledge')}</span>
        <h2>${retroState==='pending'?t('暂无待整理的复盘','All caught up'):t('暂无记录','No records')}</h2>
        <p>${t('已接入项目的失败、返工和验收记录会在这里生成草稿。','Failures, rework and acceptances in connected projects produce drafts here.')}</p>
      </div>`}</section>`;
    panel.onclick=async e=>{
      const b=e.target.closest('button');
      if (!b) return;
      if (b.dataset.group) {
        retroState=b.dataset.group;
        renderRetros(panel,rows,group);
        panel.querySelector('[aria-pressed=true]').focus();
        return;
      }
      const row=b.closest('article');
      if (!row) return;
      const {src,item}=visible[row.dataset.index];
      if (b.dataset.kb==='review') return editor(src.project_id,item,src);
      if (b.dataset.kb!=='ignore') return;
      row.querySelectorAll('button').forEach(el=>el.disabled=true);
      try {
        const updated=await save('knowledge/retrospectives/'+encodeURIComponent(src.id),
          {project_id:src.project_id,revision:src.revision,ignored:!src.ignored});
        if (!b.isConnected) return;
        toast(updated.ignored?t('已忽略，可从「已忽略」恢复。','Draft dismissed. You can restore it later.'):t('已移回待整理。','Moved back to review.'),'success');
        await loadRetros(panel);
      } catch (err) {
        if (!b.isConnected) return;
        row.querySelectorAll('button').forEach(el=>el.disabled=false);
        toast(err.message,'error');
      }
    };
  }
  // Scans run only on request. Keep one project snapshot so multiple sections
  // can be captured without reading the repository again on every navigation.
  function renderDocuments(panel) {
    const id=project;
    const currentScan=scan?.project===id ? scan : null;
    panel.innerHTML=`<section class="kb-scan dl-panel">
      <div><h2>${t('同步仓库文档','Sync repository documents')}</h2>
        <p>${t('只读取本地 Git 最新提交中的 AGENTS.md、README、PRD、ADR、开发规范和运维手册。逐节预览，确认后再入库。','Review AGENTS.md, README, PRD, ADR, guidelines and runbooks from the latest local Git commit. Choose which sections to save.')}</p>
      </div>
      ${button('scan',currentScan?t('重新扫描','Rescan'):t('扫描文档','Scan documents'),'refresh','primary')}
    </section><div id="kb-scan-results" aria-live="polite"></div>`;
    const results=byId('kb-scan-results'), scanButton=panel.querySelector('button');
    scanButton.onclick=async ()=>{
      scanButton.disabled=true;
      results.innerHTML=`<p class="dl-muted">${t('正在核对本地提交和文档章节…','Checking the local commit and document sections…')}</p>`;
      try {
        const [data,entries]=await Promise.all([documents(id),api('knowledge')]);
        if (!scanButton.isConnected || view!=='knowledge') return;
        scan={...data,project:id};
        items=entries;
        docState=docQuery='';
        renderDocuments(panel);
      } catch (err) {
        if (scanButton.isConnected) results.innerHTML=`<p class="dl-warning" role="alert">${esc(err.message)}</p>`;
      } finally { scanButton.disabled=false; }
    };
    if (!currentScan) return;

    const linked=sourceIndex('document');
    const rows=currentScan.items.map(src=>{
      const key=id+'/'+src.id, item=linked.get(key);
      linked.delete(key);
      const same=item?.source.revision===src.revision;
      // The list revalidates sources on navigation. A mismatch with an active
      // note means the cached preview is older than the saved version.
      const status=!item?'new':item.archived?'archived':
        item.status==='active'?(same?'saved':'stale'):(same?'stale':'changed');
      return {src,item,status};
    });
    for (const item of linked.values()) rows.push({src:item.source,item,status:item.archived?'archived':item.status==='active'?'stale':'missing'});
    const names={
      changed:t('可更新','Update available'),new:t('未导入','New'),saved:t('已同步','Synced'),
      missing:t('未找到','Missing'),stale:t('需重扫','Scan again'),archived:t('已归档','Archived')
    };
    const rank=Object.keys(names);
    rows.sort((a,b)=>rank.indexOf(a.status)-rank.indexOf(b.status));
    const filters=Object.entries(names).map(([key,name])=>[key,name,rows.filter(r=>r.status===key).length]).filter(a=>a[2]);
    if (!filters.some(([k])=>k===docState)) docState='';
    results.innerHTML=`<div class="kb-line kb-stamp">
        <code title="${esc(currentScan.revision)}">${esc(currentScan.revision.slice(0,10))}</code>
        <span>${t('扫描到 '+currentScan.items.length+' 个章节',currentScan.items.length+' sections found')}</span>
        ${currentScan.skipped?`<span>${t('已跳过 '+currentScan.skipped+' 项，包括范围外文档、疑似敏感内容或超限项。',currentScan.skipped+' skipped due to scope, content or size limits.')}</span>`:''}
      </div>
      <div class="kb-doc-filters">
        <select class="select" aria-label="${t('同步状态','Sync status')}">${options([['',t('全部状态','All states')],...filters.map(([key,name,n])=>[key,name+' ('+n+')'])])}</select>
        <label class="search">${icon('search')}<input type="search" aria-label="${t('搜索文档','Search documents')}" placeholder="${t('搜索路径、章节或正文','Search paths, titles or text')}"></label>
      </div>
      <section class="dl-panel" id="kb-doc-rows"></section>`;
    const filter=results.querySelector('select'), search=results.querySelector('input'), area=byId('kb-doc-rows');
    filter.value=docState;
    search.value=docQuery;
    function show(limit=20) {
      const terms=docQuery.toLowerCase().trim().split(/\s+/);
      const matches=rows.filter(({src,status})=>{
        if (docState && docState!==status) return false;
        const text=[src.title,src.path,src.summary].join('\n').toLowerCase();
        return terms.every(term=>text.includes(term));
      });
      area.innerHTML=matches.slice(0,limit).map(({src,item,status},i)=>`<article class="kb-review-row" data-index="${i}">
        <span class="tile ${status==='changed'?'orange':'violet'}">${icon('checkfile')}</span>
        <div class="kb-review-body">
          <div class="kb-line"><h2>${esc(src.title)}</h2>
            <span class="badge ${status==='saved'?'done':['changed','missing','stale'].includes(status)?'paused':''}">${names[status]}</span></div>
          <small><code>${esc(docPath(src))}</code></small>
          ${status==='stale'?`<p class="dl-muted">${t('知识与扫描结果不一致，请重新扫描。','The scan and library are out of sync. Scan again to refresh.')}</p>`:
            src.summary?`<details><summary>${t('预览原文','Preview source')}</summary><p>${esc(src.summary)}</p></details>`:
            `<p class="dl-muted">${t('本次扫描未找到原章节，请检查是否已移除、改名或被跳过。','This section may have been removed, renamed or skipped. Check the repository.')}</p>`}
        </div>
        <div class="kb-actions">${item?entryLink(item):''}
          ${status==='new'?button('capture',t('整理入库','Capture'),'plus'):status==='changed'?button('capture',t('复核更新','Review update'),'refresh'):''}
        </div></article>`).join('') || `<div class="dl-empty"><h2>${t('未找到匹配章节','No matching sections')}</h2>
          <p>${t('请调整筛选条件，或检查文档是否已提交。','Adjust your filters or check that the document has been committed.')}</p></div>`;
      if (matches.length>limit) area.insertAdjacentHTML('beforeend',`<div class="kb-more">${button('more',t('显示更多','Show more')+' · '+limit+'/'+matches.length,'','ghost')}</div>`);
      area.onclick=e=>{
        const b=e.target.closest('button');
        if (!b) return;
        if (b.dataset.kb==='more') return show(limit+20);
        const {src,item}=matches[b.closest('article').dataset.index];
        editor(id,item,src);
      };
    }
    filter.onchange=()=>{docState=filter.value;show();};
    search.oninput=()=>{docQuery=search.value;show();};
    show();
  }

  const reuse = t('运行含模型步骤的工作流前，最多可勾选本项目的 3 条有效知识。','Before running a workflow with model steps, select up to three available entries from the same project.');
  function references({usages=[],version}) {
    const row=run=>`<div class="kb-reference">
      <a href="#tasks/${encodeURIComponent(run.id)}">
        <span>${esc(displayTaskName(run))}</span>
        <small title="${esc(run.created_at)}">${esc(run.id)} · ${esc(timeAgo(run.created_at))}</small>
      </a>
      ${run.version===version?`<code>v${version}</code>`:
        `<button type="button" class="text-btn" data-compare="${esc(run.version)}">${t('对比','Compare')} v${esc(run.version)}</button>`}
      ${badge(run.status)}
    </div>`;
    return `<section class="dl-panel kb-history kb-refs">
      <h2>${t('引用记录','Referenced by')} <small>${usages.length}</small></h2>
      ${usages.slice(0,5).map(row).join('') || `<p class="dl-muted">${t('暂无任务引用这条知识。','No runs have referenced this entry yet.')}</p>`}
      ${usages.length>5?`<details><summary>${t('更早的记录','Earlier references')} · ${usages.length-5}</summary>${usages.slice(5).map(row).join('')}</details>`:''}
    </section>`;
  }

  function detail(item) {
    const active=item.status==='active', stale=item.status==='stale', canEdit=owner() && current(item.project_id);
    const origin=canEdit && ({document:'documents',retro:'retrospectives'})[item.source?.type];
    const action=item.archived?t('恢复','Restore'):stale?t('复核来源','Review source'):t('编辑','Edit');
    const note=!current(item.project_id)?t('原项目不可用，现有内容仅供查阅。','This project is no longer available. Entries are kept for reference.'):
      active?reuse:stale?t('原始记录失效或版本有变化。请先核对来源，再保存新版本。','The source changed or is unavailable. Verify the source before saving a new version.'):
      t('已归档的知识无法在工作流中引用。恢复后会保留历史版本。','Archived entries are unavailable to workflows. Restoring keeps the history.');
    root.innerHTML=`<div class="dl-nav">${back}<div>
        ${button('export',t('导出','Export'),'book','ghost')}
        ${owner() && !item.archived ? button('archive',t('归档','Archive')):''}
        ${canEdit?button('edit',action,'','primary'):''}
      </div></div>
      <div class="dl-title"><h1>${esc(item.title)}</h1>${state(item)}</div>
      <div class="dl-meta">${icon('projects')}${esc(item.project_name)} <code>v${item.version}</code><span>${byline(item)}</span></div>
      <div class="kb-detail">
        <article class="dl-panel kb-article">
          <div class="kb-line"><strong>${icon(kinds[item.kind][1])} ${kinds[item.kind][0]}</strong>${tags(item)}</div>
          <p>${esc(item.content)}</p>
        </article>
        <aside class="dl-panel">
          <h2>${t('知识来源','Source')}</h2>
          ${item.source?`${sourceLink(item.source)}${sourceVersion(item.source)}`:
            `<small>${label(null)}</small>`}
          ${origin?`<a class="text-btn" data-origin href="${route(origin)}">${sections[origin][0]}${icon('arrow')}</a>`:''}
          <p class="${stale?'kb-notice':''}">${note}</p>
        </aside>
      </div>
      ${references(item)}
      <section class="dl-panel kb-history">
        <div class="kb-line"><h2>${t('版本对照','Compare versions')}</h2>
         ${item.history.length?`<select class="select" aria-label="${t('选择对照版本','Select a version to compare')}">${options(item.history.map(h=>[h.version,'v'+h.version+' · '+new Date(h.updated_at).toLocaleDateString(t('zh-CN','en'))]))}</select>`:''}</div>
        <div id="kb-comparison"><p class="dl-muted">${t('这是首个版本。后续编辑可以与历史记录对照。','First version. Later edits can be compared with this one.')}</p></div>
      </section>`;
    const picker=root.querySelector('select');
    if (origin) root.querySelector('[data-origin]').onclick=()=>reset(item.project_id);
    if (picker) {
      picker.onchange=()=>compare(item,item.history.find(h=>String(h.version)===picker.value));
      picker.onchange();
    }
    root.onclick=async e=>{
      const b=e.target.closest('button');
      if (!b) return;
      if (b.dataset.compare && picker) {
        picker.value=b.dataset.compare;
        picker.onchange();
        picker.focus();
        return;
      }
      if (b.dataset.kb==='export') return exportNotes([item],b);
      if (b.dataset.kb==='archive') return archive(item);
      if (b.dataset.kb!=='edit') return;
      b.disabled=true;
      try {
        let source=item.source;
        if (source) {
          let records;
          if (source.type==='document') {
            const data=await documents(item.project_id);
            if (!b.isConnected || view!=='knowledge') return;
            scan={...data,project:item.project_id};
            records=data.items;
          } else if (source.type==='retro') records=await retros(item.project_id);
          else records=await sources(item.project_id);
          if (!b.isConnected || view!=='knowledge') return;
          source=records.find(s=>s.id===source.id && s.type===source.type);
          if (!source) return toast(item.source.type==='document'
            ? t('未找到原章节，请检查是否已移除、改名或被跳过。','The section may have been removed, renamed or skipped.')
            : t('当前来源不可用，请先核对原始记录。','Source unavailable. Check the original record first.'),'error');
        }
        editor(item.project_id,item,source);
      } catch (err) { toast(err.message,'error'); }
      finally { b.disabled=false; }
    };
  }

  function compare(current,prior) {
    const fields=[
      [t('标题','Title'),row=>row.title],
      [t('分类','Category'),row=>kinds[row.kind][0]],
      [t('标签','Tags'),row=>row.tags.join(' · ')||'—'],
      [t('归档','Archived'),row=>row.archived?t('是','Yes'):t('否','No')],
      [t('来源版本','Source revision'),row=>row.source?.revision||'—'],
      [t('正文','Content'),row=>row.content]
    ];
    const diff=fields.filter(([,value])=>value(current)!==value(prior));
    byId('kb-comparison').innerHTML=diff.length?`<div class="kb-pair">${[prior,current].map(row=>
      `<div><strong>${row===prior?t('历史版本','Earlier'):t('当前版本','Current')} · v${row.version}</strong><small>${byline(row)}</small></div>`).join('')}
      ${diff.map(([name,value])=>[prior,current].map(row=>`<div><small>${name}</small><p>${esc(value(row))}</p></div>`).join('')).join('')}</div>`:
      `<p class="dl-muted">${t('内容和来源与所选版本相同。','This version matches the selected one.')}</p>`;
  }

  function modal(heading,content,confirm,submit) {
    if (!owner() || byId('knowledge-dialog')) return;
    const dialog=document.createElement('dialog');
    dialog.id='knowledge-dialog';
    dialog.setAttribute('aria-labelledby','kb-dialog-title');
    dialog.innerHTML=`<form><div class="dialog-header"><h2 id="kb-dialog-title">${heading}</h2>
        <button type="button" data-close class="icon-btn" aria-label="${t('关闭','Close')}">${icon('close')}</button>
      </div><div class="dl-fields">${content}</div>
      <div role="alert" class="dl-error" hidden></div>
      ${submit?`<footer class="dialog-footer">
        <button class="btn btn-ghost" type="button" data-close>${t('取消','Cancel')}</button>
        <button class="btn btn-primary" type="submit">${confirm}</button>
      </footer>`:''}</form>`;
    const form=dialog.querySelector('form'), error=dialog.querySelector('.dl-error');
    let busy=false;
    dialog.oncancel=e=>{if (busy) e.preventDefault();};
    dialog.onclose=()=>dialog.remove();
    dialog.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{if(!busy)dialog.close();});
    form.onsubmit=async e=>{
      e.preventDefault();
      if (busy || !submit) return;
      busy=form.inert=true;
      error.hidden=true;
      try {
        const updated=await submit(new FormData(form));
        dialog.close();
        reset(updated.project_id);
        switchView(path(updated.id));
      } catch (err) {
        error.hidden=false;
        error.textContent=err.message;
      } finally { busy=form.inert=false; }
    };
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }

  const projectField = (id,locked=false) => `<label>${t('所属项目','Project')}
    <select class="select" name="project_id" ${locked?'disabled':''}>${options(usable().filter(p=>!locked || p.id===id).map(p=>[p.id,p.name]))}</select></label>`;

  function collect(id) {
    const dialog=modal(t('从记录整理知识','Capture from a record'),
      `${projectField(id)}<div class="kb-sources" aria-live="polite"></div>`);
    if (!dialog) return;
    const pick=dialog.querySelector('select'), area=dialog.querySelector('.kb-sources');
    pick.value=id;
    let key=0;
    pick.onchange=async ()=>{
      const selected=pick.value, token=++key;
      area.textContent=t('正在核对来源…','Checking sources…');
      try {
        const records=await sources(selected);
        if (token!==key || !dialog.open) return;
        area.innerHTML=`<p class="dl-muted">${records.length?
          t('选择一条记录来起草知识，编辑确认后再保存。','Select a record for your draft. Review and edit it before saving.'):
          t('暂无可整理的记录。该项目已验收的交付单和已接受的 ADR 将出现在这里。','Accepted deliveries and ADRs from this project will appear here.')}</p>`+
          records.map((s,i)=>`<button type="button" data-index="${i}">${icon(s.type==='adr'?'branch':'deliveries')}
          <span>${esc(label(s))}<small>${esc(s.summary)}</small></span>${icon('right')}</button>`).join('');
        area.onclick=e=>{
          const button=e.target.closest('button');
          if (!button) return;
          dialog.close();
          dialog.remove();
          editor(selected,null,records[button.dataset.index]);
        };
      } catch (err) { if (token===key) area.textContent=err.message; }
    };
    pick.onchange();
  }

  function editor(id,item=null,source=null) {
    const changed=item && source && item.source.revision!==source.revision;
    const related=!item && source && items.filter(row=>row.project_id===id && row.source?.type===source.type && row.source.id===source.id);
    const caption=!item ? source?.type==='retro'?t('审核复盘草稿','Review retrospective'):
      source?.type==='document'?t('整理文档章节','Capture section'):source?t('整理项目知识','Capture knowledge'):t('新建知识','New entry'):
      item.archived?t('恢复知识','Restore entry'):changed?t('复核来源','Review source'):t('编辑知识','Edit entry');
    const linked=source?`<div class="kb-source">${sourceLink(source)}${sourceVersion(source)}
      ${changed?`<p>${t('已保留下方的知识内容，请对照新来源核实后再保存。','Your current text is preserved below. Check it against the new source before saving.')}</p>`:''}
      ${item?`<details ${changed?'open':''}><summary>${t('查看最新来源','Latest source')}</summary><p>${esc(source.summary)}</p></details>`:
        `<small>${t('已填入来源内容，请核对并提炼为下次可复用的经验。','Review the prefilled text and describe how to apply it next time.')}</small>`}
      ${changed && item.content!==source.summary?`<button class="text-btn" type="button" data-copy>${t('用最新来源替换正文','Use latest source text')}</button>`:''}
      ${related?.length?`<details><summary>${t('已从这条记录整理的知识','Already captured from this record')} · ${related.length}</summary>
        ${related.map(row=>`<p><a href="#${path(row.id)}" class="text-btn" target="_blank" rel="noopener noreferrer">${esc(row.title)} · ${states[row.status][0]}${icon('link')}</a></p>`).join('')}</details>`:''}</div>`:'';
    const dialog=modal(caption,`<div class="kb-fields">${projectField(id,Boolean(item||source))}
      <label>${t('分类','Category')}<select class="select" name="kind">${kindOptions}</select></label></div>
      ${linked}
      <label>${t('标题','Title')}<input class="input" name="title" required maxlength="100" placeholder="${t('例如，发布渠道标签统一使用小写','Use lowercase release labels')}"></label>
      <label>${t('知识内容','Content')}<textarea class="input" name="content" rows="7" required maxlength="2400" placeholder="${t('记录适用场景、具体做法、原因和例外情况。','Describe when this applies, what to do, why it works and any exceptions.')}"></textarea>
        <small>${t('工作区成员可查看所有版本。请移除密钥和敏感信息。','All versions are visible to workspace members. Remove secrets and sensitive information.')}</small></label>
      <label>${t('标签','Tags')}<input class="input" name="tags" placeholder="${t('用逗号分隔，最多 6 个标签','Up to 6 tags, separated by commas')}"></label>
      ${changed?`<label class="kb-check"><input type="checkbox" required>${t('已核对最新来源，确认本条知识仍适用','I verified the latest source and this entry still applies')}</label>`:''}`,
      !item?t('保存知识','Save entry'):item.archived?t('确认恢复','Restore'):t('保存新版本','Save new version'),data=>{
        const labels=[...new Set(data.get('tags').split(/[,，、]/).map(s=>s.trim()).filter(Boolean))];
        const content=data.get('content').trim(), heading=data.get('title').trim();
        if (!content || !heading) throw Error(t('请填写标题和知识内容。','Enter a title and content.'));
        if (labels.length>6 || labels.some(s=>s.length>20)) throw Error(t('最多 6 个标签，每个不超过 20 字。','Enter up to 6 tags of 20 characters each.'));
        const body={title:heading,content,kind:data.get('kind'),tags:labels,source:ref(source)};
        return item ? save(path(item.id),{...body,version:item.version,archived:false}) :
          save('knowledge',{...body,project_id:source?id:data.get('project_id')});
      });
    if (!dialog) return;
    const f=dialog.querySelector('form').elements;
    f.project_id.value=id;
    f.kind.value=item?.kind || source?.kind || (source?.type==='adr'?'decision':source?'lesson':'rule');
    f.title.value=item?.title || source?.title.slice(0,100) || '';
    f.content.value=item?.content || source?.summary || '';
    f.tags.value=(item?.tags || source?.tags || []).join(', ');
    const copy=dialog.querySelector('[data-copy]');
    if (copy) {
      let previous;
      copy.onclick=()=>{
        if (previous===undefined) {
          previous=f.content.value;
          f.content.value=source.summary;
          copy.textContent=t('撤销替换','Undo replacement');
        } else {
          f.content.value=previous;
          previous=undefined;
          copy.textContent=t('用最新来源替换正文','Use latest source text');
        }
        dialog.querySelector('.kb-check input').checked=false;
        f.content.focus();
      };
    }
    if (!changed) f.title.focus();
  }

  function archive(item) {
    const {title,kind,content,tags,version,source}=item;
    modal(t('归档这条知识？','Archive this entry?'),`<strong>${esc(title)}</strong>
      <p class="dl-muted">${t('归档后无法在新工作流中引用。历史版本会保留，可稍后恢复。','New workflows cannot use this entry. Its history stays available and you can restore it later.')}</p>`,
      t('确认归档','Archive'),()=>save(path(item.id),{title,kind,content,tags,version,source:ref(source),archived:true}));
  }

  // Export exactly the reviewed selection, refusing a stale or replaced snapshot.
  async function exportNotes(rows,button) {
    button.disabled=true;
    try {
      const fresh=rows.length===1?[await api(path(rows[0].id))]:await api('knowledge');
      const index=new Map(fresh.map(item=>[item.id,item]));
      const text=s=>String(s).replace(/[\r\n]+/g,' ').replace(/[\\`*_[\]<>|#]/g,'\\$&');
      const lines=['# '+title,'',new Date().toISOString(),''];
      for (const row of rows) {
        const item=index.get(row.id);
        if (!item || item.version!==row.version || item.status!==row.status)
          throw Error(t('知识或来源已更新。请刷新页面后重新导出。','An entry or source changed. Refresh before exporting.'));
        lines.push('## '+text(item.title),'',
          `- ${text(item.project_name)} · ${kinds[item.kind][0]} · ${states[item.status][0]}`,
          `- [v${item.version}](${location.origin}/#${path(item.id)}) · ${text(item.updated_by)} · ${item.updated_at}`);
        if (item.tags.length) lines.push('- '+item.tags.map(text).join(' · '));
        const src=item.source;
        if (src?.type==='document') lines.push(`- ${text(label(src))} · ${text(src.commit || src.revision)}`);
        else if (src) lines.push(`- [${text(label(src))}](${location.origin}/${sourceUrl(src)}) · ${text(src.revision)}`);
        // Keep user text literal even if it contains Markdown fences or embedded HTML.
        const fence='~'.repeat(Math.max(2,...(item.content.match(/~+/g)||[]).map(run=>run.length))+1);
        lines.push('',fence+'text',item.content,fence,'');
      }
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/markdown;charset=utf-8'}));
      a.download='LoopForge-knowledge-'+(rows.length===1?rows[0].id:new Date().toISOString().slice(0,10))+'.md';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    } catch (err) { toast(err.message,'error'); }
    finally {button.disabled=false;}
  }

  return {load,fromSource,fromRetro};
})();
