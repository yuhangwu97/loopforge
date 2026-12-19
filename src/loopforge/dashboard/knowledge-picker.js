// Selections belong to this draft only. The server resolves each exact version at launch.
window.knowledgePicker = (() => {
  const limit = 3;
  const kinds = {
    rule:t('项目约束','Rule'), practice:t('开发实践','Practice'),
    lesson:t('经验教训','Lesson'), decision:t('架构决策','Decision')
  };
  function mount(container, project, initialRefs = []) {
    const selected = new Map(initialRefs.map(({id,version})=>[id,version]));
    const panel = document.createElement('details');
    panel.className = 'knowledge-picker';
    panel.innerHTML = `<summary>${icon('book')}<strong>${t('引用项目知识','Project knowledge')}</strong>
        <span class="kp-count" aria-live="polite"></span>${icon('right')}</summary>
      <div class="kp-body">
        <div class="kp-hint"><span>${t('请先检查敏感信息。运行时，只将勾选条目的标题、版本和正文发给各模型步骤。',
          'Check for sensitive information first. Only the selected titles, versions and text will be shared with each model step.')}</span>
          <button type="button" class="text-btn" data-refresh>${t('刷新','Refresh')}</button></div>
        <div class="kp-warning" role="alert" hidden></div>
        <input class="input" type="search" autocomplete="off" hidden aria-label="${t('搜索项目知识','Search knowledge')}"
          placeholder="${t('搜索标题、正文或标签','Search titles, text or tags')}">
        <div class="kp-list"></div><div class="kp-empty" role="status"></div>
      </div>`;
    const nearby = document.createElement('div');
    container.replaceChildren(nearby,panel);
    const find = selector => panel.querySelector(selector);
    const count = find('.kp-count'), warning = find('.kp-warning');
    const search = find('input'), list = find('.kp-list'), empty = find('.kp-empty');
    const refresh = find('[data-refresh]');
    let active = new Map(), pending = false, loaded = false;
    const invalid = () => [...selected].filter(([id,version])=>active.get(id)?.version !== version);
    const advice = window.knowledgeAdvice.mount(nearby,{
      isSelected:item=>selected.get(item.id)===item.version,
      async onPick(item) {
        if (pending) throw Error(t('正在核对版本，请稍后重试。','Checking versions. Try again shortly.'));
        panel.open = true;
        if (!loaded) await load();
        if (!panel.isConnected) return;
        if (selected.get(item.id)===item.version) {
          selected.delete(item.id);
        } else {
          if (active.get(item.id)?.version!==item.version || selected.has(item.id))
            throw Error(t('条目已变化，请刷新列表并核对版本。','Entry changed. Refresh the list and check its version.'));
          if (selected.size>=limit) throw Error(t('最多引用 3 条，请先移除一条。','Remove an entry first. You can include up to 3.'));
          selected.set(item.id,item.version);
          search.value='';
          filter();
          const row=[...list.children].find(child=>child.dataset.id===item.id);
          if (row) {
            row.querySelector('details').open=true;
            list.prepend(row);
            list.scrollTop=0;
            row.scrollIntoView({block:'nearest'});
          }
        }
        selection();
      }
    });

    function selection() {
      advice.sync();
      const stale = invalid();
      const titles = [...selected].map(([id,v])=>
        (active.get(id)?.version===v ? active.get(id).title : id)+' · v'+v);
      count.textContent = selected.size
        ? `${selected.size}/${limit}  ${titles.join(t('、',', '))}`
        : t('可选 · 最多 3 条','Optional · up to 3');
      count.title = titles.join('\n');
      warning.hidden = !stale.length || pending;
      if (!warning.hidden) {
        warning.innerHTML = `<span>${t('以下版本已变更或暂不可用，请刷新核对或移除后重新选择。','These versions changed or are unavailable. Refresh to verify or remove and reselect them.')}
          ${esc(stale.map(([id,v])=>id+' · v'+v).join(', '))}</span>
          <button type="button" class="text-btn">${t('移除失效引用','Remove unavailable')}</button>`;
        warning.querySelector('button').onclick = () => {
          stale.forEach(([id])=>selected.delete(id));
          selection();
        };
        panel.open = true;
      }
      for (const box of list.querySelectorAll('input')) {
        const v = selected.get(box.value);
        box.checked = v === active.get(box.value).version;
        box.disabled = !box.checked && (v != null || selected.size >= limit);
      }
    }

    function filter() {
      const query = search.value.toLowerCase().trim();
      let hits = 0;
      for (const row of list.children) {
        const item = active.get(row.dataset.id);
        row.hidden = ![item.title,item.content,...item.tags].some(s=>s.toLowerCase().includes(query));
        if (!row.hidden) hits++;
      }
      empty.textContent = !active.size ? t('暂无可引用的条目。可先在「项目知识」中整理经验，或直接运行。','No entries yet. Add one in Project knowledge or run without it.')
        : hits ? '' : t('没有匹配的条目，试试其他关键词。','No matches. Try a different keyword.');
    }

    async function load() {
      if (pending) return;
      pending = refresh.disabled = search.hidden = true;
      if (selected.size) count.textContent = t('正在核对版本…','Checking versions…');
      list.replaceChildren();
      empty.textContent = t('正在核对知识版本…','Checking versions…');
      warning.hidden = true;
      try {
        const rows = await api('knowledge?project_id='+encodeURIComponent(project.id));
        active = new Map(rows.filter(r=>r.project_id===project.id && r.status==='active').map(r=>[r.id,r]));
        list.innerHTML = [...active.values()].map(item=>`<div class="kp-row" data-id="${esc(item.id)}">
          <label><input type="checkbox" value="${esc(item.id)}">
            <span>${esc(item.title)} <small>v${esc(item.version)}</small></span></label>
          <details><summary>${esc(kinds[item.kind])} ${item.tags.map(tag=>' · #'+esc(tag)).join('')}
            <span>${t('查看正文','Full text')}</span></summary><div>${esc(item.content)}</div></details></div>`).join('');
        search.hidden = !active.size;
        filter();
      } catch {
        active.clear();
        list.replaceChildren();
        empty.textContent = t('暂时无法读取知识，请刷新重试或不引用知识直接运行。','Knowledge unavailable. Refresh or run without references.');
      } finally {
        loaded = true;
        pending = refresh.disabled = false;
        selection();
      }
    }

    // The template dialog has its own submit and input handlers for workflow fields.
    panel.oninput = event => event.stopPropagation();
    search.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
    search.oninput = filter;
    list.onchange = event => {
      const box = event.target;
      if (!box.checked) selected.delete(box.value);
      else if (selected.size < limit && !selected.has(box.value)) selected.set(box.value,active.get(box.value).version);
      selection();
    };
    refresh.onclick = load;
    panel.ontoggle = () => { if (panel.open && !loaded) load(); };
    if (selected.size) load();
    else selection();
    return {
      suggest:goal=>advice.update(project.id,goal),
      refs() {
        if (pending && (panel.open || selected.size)) throw Error(t('正在核对项目知识，请稍后再试。','Checking project knowledge. Try again shortly.'));
        if (invalid().length || selected.size>limit) {
          panel.open = true;
          throw Error(t('请核对项目知识，移除失效引用后再继续。','Review project knowledge and remove unavailable references first.'));
        }
        return [...selected].map(([id,version])=>({id,version}));
      }
    };
  }
  return {mount};
})();
