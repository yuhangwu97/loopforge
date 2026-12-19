// Local, non-blocking advice. Only the draft picker can opt into sending a reference.
window.knowledgeAdvice = (() => {
  const reason = {
    retention:t('保留与移除','Retention'), case:t('大小写','Letter case'),
    mode:t('自动与手动','Automation'), access:t('读写权限','Write access'),
    switch:t('启用与停用','Enablement'), location:t('执行环境','Environment'),
    format:t('同步与异步','Execution mode'), restriction:t('操作限制','Restriction')
  };
  const link = item => `<a href="#${item.version?'knowledge':'tasks'}/${encodeURIComponent(item.id)}"
    target="_blank" rel="noopener">${esc(item.title)} <span>${item.version?'v'+esc(item.version):'ADR'}</span>${icon('arrow')}</a>`;
  function mount(container, {standalone=false,onPick,isSelected}={}) {
    let timer, generation=0, last, rows=[];
    container.classList.add('ka',standalone?'ka-full':'ka-inline');
    container.hidden=true;
    container.setAttribute('aria-live','polite');

    function sync() {
      for (const button of container.querySelectorAll('[data-pick]')) {
        const item=rows[button.dataset.pick];
        const selected=isSelected(item);
        button.textContent=selected?t('取消引用','Remove'):t('引用','Include');
        button.setAttribute('aria-pressed',String(selected));
        button.setAttribute('aria-label',button.textContent+' · '+item.title);
      }
    }

    function render(result) {
      const {checked,conflict_count:count,conflicts,suggestions}=result;
      rows=suggestions;
      if (!standalone && !count && !rows.length) {
        container.hidden=true;
        return;
      }
      const note = count
        ? t(`发现 ${count} 处可能冲突`,`${count} potential conflict(s)`)
        : t('未发现明显冲突','No obvious conflict found');
      const limit = conflicts.length<count ? t(' · 仅显示前 6 项',' · First 6 shown') : '';
      const scope = t(`已对照 ${checked} 条项目记录`,`Checked ${checked} project records`);
      const summary = count || standalone ? `<div class="ka-summary ${count?'ka-caution':''}">
        <strong>${icon(count?'review':'search')}${checked?note:t('暂无可核对的知识','Nothing to check yet')}${limit}</strong>
        <span>${scope} · ${t('仅按关键词和规则提示，请人工复核。','Keyword and rule hints only. Check the original wording.')}</span></div>` : '';
      const alerts=conflicts.map(c=>`<div class="ka-pair">
        <div><small>${t('当前需求','Request')}<b>${reason[c.reason]}</b></small><div>${esc(c.request)}</div></div>
        <div><small>${link(c)}</small><div>${esc(c.evidence)}</div></div>
      </div>`).join('');
      const cards=rows.map((item,i)=>`<div class="ka-entry">
        <div class="ka-head">${link(item)}${onPick?`<button type="button" class="text-btn" data-pick="${i}"></button>`:''}</div>
        <div class="ka-excerpt">${esc(item.excerpt)}</div>
        <small>${t('匹配','Matched')} · ${esc(item.matched.join(' / '))}${item.uses?t(` · 成功引用 ${item.uses} 次`,` · ${item.uses} successful uses`):''}</small>
      </div>`).join('');
      const heading=`${icon('knowledge')}${t('推荐知识','Suggested knowledge')} · ${rows.length}`;
      const extra=onPick?t('仅在勾选后随工作流发送','Shared only when selected'):t('按相关性和历史引用排序','Ranked by relevance and past use');
      const list = rows.length
        ? `<div class="ka-head ka-title"><strong>${heading}</strong><span>${extra}</span></div><div class="ka-list">${cards}</div>`
        : standalone ? `<div class="ka-empty">${checked?t('暂无相关条目，可补充具体的对象或操作。','No related entries. Try naming a specific object or action.'):t('先从仓库文档或复盘草稿中整理知识，再来核对。','Review a document or draft to add project knowledge first.')}</div>` : '';
      container.hidden=false;
      container.innerHTML=standalone
        ? `<div class="dl-panel">${summary}${alerts}</div>${list}`
        : `<details ${count?'open':''}><summary class="ka-fold ${count?'ka-caution':''}">${count?icon('review')+note:heading}${icon('right')}</summary>
            ${alerts}${count?`<div class="ka-foot">${t('请核对原文，确认是否需要调整需求。','Review the original before proceeding.')}</div>`:''}
            ${count?list:cards}</details>`;
      sync();
    }
    container.onclick = async event => {
      const button=event.target.closest('button[data-pick]');
      if (!button) return;
      button.disabled=true;
      try { await onPick(rows[button.dataset.pick]); }
      catch(err) { toast(err.message,'error'); }
      finally { button.disabled=false; sync(); }
    };

    function destroy() {
      generation++;
      clearTimeout(timer);
      container.hidden=true;
      container.replaceChildren();
      rows=[];
      last=null;
    }

    function update(projectId,value,immediate=false) {
      const raw=(value || '').trim();
      const goal=raw.slice(0,8000);
      if (!immediate && last?.id===projectId && last?.goal===raw) return;
      destroy();
      if (!projectId || !goal || window.sessionRole!=='owner') return;
      last={id:projectId,goal:raw};
      const token=generation;
      async function check() {
        if (!container.isConnected || token!==generation) return;
        if (standalone) {
          container.hidden=false;
          container.textContent=t('正在核对项目知识…','Checking project knowledge…');
        }
        try {
          const result=await api('knowledge/advice',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({project_id:projectId,goal})});
          if (token!==generation || !container.isConnected) return;
          render(result);
          if (raw.length>goal.length) {
            container.hidden=false;
            const info=document.createElement('small');
            info.textContent=t('本次只核对了前 8,000 字。','Only the first 8,000 characters were checked.');
            container.append(info);
          }
        } catch(err) {
          if (token!==generation || !container.isConnected) return;
          last=null;
          container.hidden=false;
          container.textContent=t('暂时无法核对项目知识。','Knowledge check unavailable. ')+err.message;
        }
      }
      if (immediate) check();
      else timer=setTimeout(check,350);
    }
    return {update,destroy,sync};
  }
  return {mount};
})();
