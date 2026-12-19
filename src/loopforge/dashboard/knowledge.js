// Knowledge is curated explicitly. A source selection only prepares a local draft.
window.knowledgeDesk = (() => {
  const root = byId('view-knowledge');
  const owner = () => window.sessionRole === 'owner';
  const path = id => 'knowledge/' + encodeURIComponent(id);
  const sources = project => api('knowledge/sources?project_id=' + encodeURIComponent(project));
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
  const sourceKind = src => src.type==='adr' ? 'ADR' : t('交付单','Delivery');
  const sourceUrl = src => (src.type==='adr'?'#tasks/':'#deliveries/') + encodeURIComponent(src.id);
  function label(src) {
    if (!src) return t('手动记录','Manual entry');
    const kind = sourceKind(src);
    return src.title.startsWith(kind+' · ') ? src.title : kind+' · '+src.title;
  }
  const ref = src => src ? {type:src.type, id:src.id, revision:src.revision} : null;
  const tags = item => item.tags.map(tag=>`<span class="kb-tag">${esc(tag)}</span>`).join('');
  const button = (action,text,glyph='',tone='secondary') => `<button type="button" class="btn btn-${tone}" data-kb="${action}">${glyph?icon(glyph):''}${text}</button>`;
  const options = values => values.map(([key,text])=>`<option value="${esc(key)}">${esc(text)}</option>`).join('');
  const kindOptions = options(Object.entries(kinds).map(([key,[text]])=>[key,text]));
  const title = t('项目知识','Project knowledge');
  const back = `<a href="#knowledge" class="text-btn">${icon('back')}${t('知识列表','Knowledge list')}</a>`;
  let projects=[], items=[], launch=null, generation=0, lastScope;
  let project='', kind='', tag='', query='', status='';
  const usable = () => projects.filter(p=>p.available);
  const current = id => usable().find(p=>p.id===id);
  const reset = id => {project=id; kind=tag=query=status='';};

  function fromSource(type,id,projectPath) {
    if (!owner()) return;
    launch={type,id,projectPath};
    switchView('knowledge');
  }

  async function load(id) {
    const start = launch, token = ++generation;
    launch=null;
    root.onclick=null;
    root.setAttribute('aria-busy','true');
    root.innerHTML=`<p class="dl-muted">${t('正在读取项目知识…','Loading project knowledge…')}</p>`;
    try {
      const [data,list]=await Promise.all([api(id?path(id):'knowledge'),api('projects?brief=true')]);
      if (token!==generation || view!=='knowledge') return;
      projects=list;
      if (id) return detail(data);
      items=data;
      let saved=homeProjectId;
      if (!saved) {
        try { saved=localStorage.getItem('loopforge.lastProject'); } catch { /* optional */ }
      }
      const scope=homeScope==='all'?'':current(saved)?.id || '';
      if (lastScope!==scope) reset(scope);
      lastScope=scope;
      const target=start && usable().find(p=>p.path===start.projectPath);
      if (target) reset(target.id);
      renderList();
      if (start) {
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

  function renderList() {
    const names=new Map(projects.map(p=>[p.id,p.name]));
    for (const item of items) if (!names.has(item.project_id)) names.set(item.project_id,item.project_name+t(' · 已断开',' · disconnected'));
    if (!names.has(project)) project='';
    const editable=owner() && usable().length && (!project || current(project));
    root.innerHTML=`<div class="heading"><div><h1>${title}</h1>
      <p>${t('从已接受的 ADR 和已验收的交付单中提炼经验。运行工作流前可按需引用。','Capture lessons from accepted ADRs and deliveries. Select what to share before a workflow runs.')}</p></div>
      ${editable?button('collect',t('从记录整理','From a record'),'book')+button('create',t('新建知识','New entry'),'plus','primary'):''}</div>
      <div class="kb-filters">
        <select id="kb-project" class="select" aria-label="${t('项目','Project')}">${options([['',t('全部项目','All projects')],...names])}</select>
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
    byId('kb-project').value=project;
    byId('kb-kind').value=kind;
    byId('kb-tag').value=tag;
    byId('kb-query').value=query;
    byId('kb-project').onchange=e=>{reset(e.target.value);renderList();byId('kb-project').focus();};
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
      const corpus=[item.title,item.content,...item.tags,item.project_name,label(item.source),item.source?.id].join('\n').toLowerCase();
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

  const sourceLink = src => `<a href="${sourceUrl(src)}" class="text-btn" target="_blank" rel="noopener noreferrer">${esc(label(src))}${icon('link')}</a>`;
  const rev = src => src.type==='adr' ? src.revision.slice(0,12) : new Date(src.revision).toLocaleString(t('zh-CN','en'));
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
          ${item.source?`${sourceLink(item.source)}
            <small title="${esc(item.source.revision)}">${item.source.type==='adr'?t('决策版本','Revision'):t('原验收时间','Accepted')} · ${esc(rev(item.source))}</small>`:
            `<small>${label(null)}</small>`}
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
          const records=await sources(item.project_id);
          if (!b.isConnected || view!=='knowledge') return;
          source=records.find(s=>s.id===source.id && s.type===source.type);
          if (!source) return toast(t('当前来源不可用，请先核对原始记录的验收或决策状态。','Source unavailable. Check the original acceptance or decision first.'),'error');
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
    const caption=!item ? source?t('整理项目知识','Capture knowledge'):t('新建知识','New entry'):
      item.archived?t('恢复知识','Restore entry'):changed?t('复核来源','Review source'):t('编辑知识','Edit entry');
    const linked=source?`<div class="kb-source">${sourceLink(source)}
      ${changed?`<p>${t('来源已有新版本，请根据最新记录核对下方内容。','A newer source is available. Verify your entry against the new record.')}</p>`:''}
      ${item?`<details ${changed?'open':''}><summary>${t('查看来源摘要','Source summary')} · ${esc(rev(source))}</summary><p>${esc(source.summary)}</p></details>`:
        `<small>${t('已填入人工评审或验收摘要，请提炼为下次可复用的经验。','The draft uses a review or acceptance summary. Adapt it for future work.')}</small>`}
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
    f.kind.value=item?.kind || (source?.type==='adr'?'decision':source?'lesson':'rule');
    f.title.value=item?.title || source?.title.slice(0,100) || '';
    f.content.value=item?.content || source?.summary || '';
    f.tags.value=item?.tags.join(', ') || '';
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
        if (src) lines.push(`- [${text(label(src))}](${location.origin}/${sourceUrl(src)}) · ${text(src.revision)}`);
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

  return {load,fromSource};
})();
