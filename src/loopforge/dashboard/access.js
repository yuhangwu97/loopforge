// Sign in with a private key file or a one-time ticket from the local CLI.
// The server returns an HttpOnly session, never a permanent browser credential.
window.sessionRole = '';
async function boot() {
  const form = byId('signin');
  const error = byId('signin-error');
  const file = byId('key-file');
  const input = byId('access-key');
  const ticket = location.hash.match(/^#login\/(once_[A-Za-z0-9_-]+)$/)?.[1];
  if (ticket) history.replaceState(null, '', '#tasks');
  function enter(user) {
    window.sessionRole = user.role;
    document.body.dataset.role = user.role;
    byId('member-name').textContent = user.name;
    byId('member-role').textContent = user.role;
    document.title = 'LoopForge';
    form.hidden = true;
    byId('workspace').hidden = false;
    initDashboard();
  }
  async function login(key) {
    error.textContent = '';
    input.value = '';
    for (const control of form.elements) control.disabled = true;
    try {
      const user = await api('auth/login', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({key})
      });
      enter(user);
    } catch (e) {
      error.textContent = e.message;
      file.value = '';
    } finally {
      for (const control of form.elements) control.disabled = false;
    }
  }
  form.onsubmit = e => { e.preventDefault(); login(input.value.trim()); };
  file.onchange = async () => {
    const key = file.files[0];
    if (!key) return;
    if (key.size > 128) {
      file.value = '';
      error.textContent = 'Choose a LoopForge .key file.';
      return;
    }
    try { await login((await key.text()).trim()); }
    catch { error.textContent = 'Could not read the key file.'; }
  };
  byId('signout').onclick = async () => {
    try {
      await api('auth/logout', {method:'POST'});
      location.replace(location.pathname);
    } catch (e) { toast(e.message, 'error'); }
  };
  if (ticket) await login(ticket);
  else {
    try { enter(await api('auth/me')); }
    catch (e) { if (e.status !== 401) error.textContent = e.message; }
  }
  if (!window.sessionRole) form.hidden = false;
}

async function loadAccess() {
  const list = byId('members');
  const form = byId('add-member');
  form.onsubmit = async e => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const member = await api('auth/members', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:form.elements.member.value.trim(),role:form.elements.role.value})
      });
      const url = URL.createObjectURL(new Blob([member.key + '\n'], {type:'application/octet-stream'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'loopforge-' + member.id + '.key';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast('Key issued. Check your downloads and keep the file private.', 'success');
      form.reset();
      await loadAccess();
    } catch (e) { toast(e.message,'error'); }
    finally { button.disabled = false; }
  };
  try {
    const members = await api('auth/members');
    list.innerHTML = members.map(m => `<div class="dir-row">
      <span class="tile ${m.role === 'owner' ? 'violet' : m.role === 'viewer' ? 'blue' : 'teal'}">${icon('access')}</span>
      <span><strong>${esc(m.name)}</strong><small>${esc(m.role)} · ${m.role === 'owner' ? 'Local key' : 'Issued ' + new Date(m.created*1000).toLocaleDateString()}</small></span>
      ${m.role !== 'owner' ? `<button class="btn btn-secondary btn-sm reject" data-revoke="${esc(m.id)}">Revoke</button>` : ''}
    </div>`).join('');
    list.querySelectorAll('[data-revoke]').forEach(b => b.onclick = async () => {
      if (!confirm('Revoke this key and sign out all its sessions? Existing runs will continue.')) return;
      try {
        await api('auth/members/' + b.dataset.revoke,{method:'DELETE'});
        await loadAccess();
        toast('Access revoked.');
      } catch(e) { toast(e.message,'error'); }
    });
  } catch (e) { list.textContent = e.message; }
}
