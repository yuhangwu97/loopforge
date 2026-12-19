// The server derives both the preview and the restore plan from the private write history.
(() => {
  const roundLabel = n => n ? t(`第 ${n} 轮后`, `After round ${n}`) : t('任务开始前','Before this run');

  window.changesPanel = loop => {
    if (!['done','failed','cancelled'].includes(loop.status) ||
        !['workflow','task'].includes(loop.web_kind)) return '';
    if (loop.web_kind === 'workflow' && !loop.config.metadata.published) return '';
    return '<section class="workflow-summary change-set" hidden></section>';
  };

  window.bindChanges = loop => {
    const panel = byId('detail').querySelector('.change-set');
    if (!panel) return;
    const url = 'loops/' + encodeURIComponent(loop.id);
    const owner = window.sessionRole === 'owner';
    const find = selector => panel.querySelector(selector);
    const historical = loop.config.metadata.published || loop.rounds.some(
      r => r.decision !== 'backtrack' && r.actions.some(a => a.tool === 'write_file' && !a.error)
    );
    let loading = false;
    const refreshBtn = () => `<button class="text-btn" data-recheck>${t('重新核对','Check again')}</button>`;

    async function load(after = 0) {
      if (loading) return;
      loading = true;
      panel.querySelectorAll('button,select').forEach(el => el.disabled = true);
      try {
        const data = await api(url + '/changes?after_round=' + after);
        if (panel.isConnected) render(data);
      } catch (error) {
        if (!panel.isConnected) return;
        panel.hidden = false;
        panel.innerHTML = `<p class="fail">${t('暂时无法核对文件变更。','Could not inspect changes.')} ${esc(error.message)} ${refreshBtn()}</p>`;
        find('[data-recheck]').onclick = () => load();
      } finally {
        loading = false;
      }
    }

    function render(data) {
      if (data.status === 'empty') {
        panel.hidden = !historical;
        panel.innerHTML = `<p>${t('没有保存这次写入的版本，无法自动回滚。','No restore point was saved for this run.')}</p>`;
        return;
      }
      panel.hidden = false;
      const restored = data.status === 'rolled_back';
      const changed = data.status === 'conflict';
      const canRestore = owner && data.status === 'available';
      const target = roundLabel(data.after_round);
      const created = data.files.filter(f => f.created).length;
      const modified = data.files.length - created;
      const version = data.rounds.length === 1 || restored ? esc(target) : `<select class="select">
        ${data.rounds.map(n => `<option value="${n}" ${n === data.after_round ? 'selected' : ''}>${roundLabel(n)}</option>`).join('')}
      </select>`;
      const files = data.files.map((file,i) => `
        <details ${!i && !restored ? 'open' : ''}>
          <summary>
            <code>${esc(file.path)}</code>
            <span>${file.created ? t('新增','Added') : t('修改','Modified')}</span>
            ${file.conflict ? `<span class="fail">${t('已变化','Changed')}</span>` : ''}
          </summary>
          ${formatDiff(file.diff)}
        </details>`).join('');
      const banner = restored
        ? `<div class="restore-ok" role="status">${icon('done')}${t('已回滚至 ','Restored to ')}${target}
            <small>${esc(new Date(data.rolled_at).toLocaleString(t('zh-CN','en-US')))}</small></div>`
        : changed
          ? `<p class="restore-warning" role="alert">${t('文件、路径或 Git 状态已变化，已阻止整批回滚。请核对标记的文件，保留后续修改。','Files, paths or Git state changed. Rollback is blocked to protect later edits. Check the flagged files.')} ${refreshBtn()}</p>`
          : !data.files.length
            ? `<p>${t('与所选版本内容一致。','No differences from the selected version.')}</p>`
            : !owner ? `<p>${t('只有工作区所有者可以回滚。','Only the workspace owner can roll back changes.')}</p>` : '';

      panel.innerHTML = `
        <div class="change-heading">
          <strong>${t('变更对比','Compare changes')}</strong>
          ${canRestore ? `<button class="btn btn-secondary btn-sm" data-preview>${t('回滚变更','Roll back changes')}</button>` : ''}
        </div>
        <label class="compare-point">${t('对比版本','Compare')} ${version} ${icon('arrow')} ${t('本次写入后','Applied result')}</label>
        ${banner}
        ${files}
        ${canRestore ? `
        <div class="restore-preview" hidden>
          <strong>${t('确认回滚至','Restore to')} ${target}${t('？','?')}</strong>
          <code>${esc(data.root)}</code>
          <p>${t(`将恢复 ${modified} 个文件，删除本次新增的 ${created} 个文件。仅撤销上方文件修改，不改变 Git 暂存区，也无法撤销命令的其他影响。`,
            `Restore ${modified} files and remove ${created} files added by this run. Only the changes above will be undone. The Git index and other command side effects will remain unchanged.`)}</p>
          <p>${t('回滚只能执行一次，请先核对差异。','Review the diff first. This action is available once.')}</p>
          <div>
            <button class="btn btn-secondary btn-sm" data-cancel>${t('取消','Cancel')}</button>
            <button class="btn btn-sm" data-confirm>${t('确认回滚','Confirm rollback')}</button>
          </div>
        </div>` : ''}`;
      if (restored) {
        window.showRollback(loop,data.rolled_at,target);
        const outcome = panel.closest('.run-body')?.querySelector('.outcome h2 small');
        if (outcome) outcome.textContent = data.after_round ? t('已部分回滚','Partially rolled back') : t('修改已回滚','Changes rolled back');
      }
      const select = find('select');
      if (select) select.onchange = () => load(Number(select.value));
      if (changed) find('[data-recheck]').onclick = () => load(data.after_round);
      if (!canRestore) return;
      const preview = find('.restore-preview');
      find('[data-preview]').onclick = () => {
        preview.hidden = false;
        if (select) select.disabled = true;
        find('[data-preview]').hidden = true;
        find('[data-cancel]').focus();
      };
      find('[data-cancel]').onclick = () => {
        preview.hidden = true;
        if (select) select.disabled = false;
        find('[data-preview]').hidden = false;
        find('[data-preview]').focus();
      };
      find('[data-confirm]').onclick = async () => {
        if (loading) return;
        loading = true;
        preview.querySelectorAll('button').forEach(el => el.disabled = true);
        find('[data-confirm]').textContent = t('正在回滚…','Restoring…');
        try {
          const result = await api(url + '/rollback', {
            method:'POST', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({revision:data.revision, after_round:data.after_round})
          });
          if (panel.isConnected) render(result);
          toast(t('已回滚至','Restored to ') + target);
          refresh(true);
        } catch (error) {
          if (error.detail === 'The project or its files changed.' || error.detail === 'Already rolled back.') {
            loading = false;
            await load(data.after_round);
            return;
          }
          preview.innerHTML = `<p role="alert">${t('未能确认回滚结果，请先核对文件和最新状态。','Could not confirm rollback. Check the files and current status before retrying.')} ${refreshBtn()}</p>`;
          find('[data-recheck]').onclick = () => load(data.after_round);
        } finally {
          loading = false;
        }
      };
    }
    load();
  };
})();
