// Self-contained preview. No execution requests, model calls, analytics or login.
(() => {
  const find = selector => document.querySelector(selector);
  const panel = find('#demo');
  const english = () => document.documentElement.lang === 'en';
  const label = (zh, en) => english() ? en : zh;
  const scenes = [...document.querySelectorAll('.scenes button')];
  const image = find('.screen img');
  const viewer = find('#viewer');
  const texts = [...document.querySelectorAll('[data-en]')].map(element =>
    ({element, original: [...element.childNodes]}));
  const labels = [...document.querySelectorAll('[data-label]')].map(element =>
    ({element, original: element.getAttribute('aria-label')}));

  const menu = find('#menu');
  const navigation = find('#navigation');
  function toggleMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    navigation.classList.toggle('open', open);
    if (open) navigation.querySelector('a').focus({preventScroll:true});
  }
  menu.onclick = () => toggleMenu(!navigation.classList.contains('open'));
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) toggleMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && navigation.classList.contains('open')) {
      toggleMenu(false);
      menu.focus();
    }
  });

  function review(state) {
    const accepted = state === 'accepted';
    const pending = state === 'pending';
    panel.dataset.state = state;
    find('#choice').hidden = !pending;
    find('#resolution').hidden = pending;
    find('#state').textContent = pending ? label('等待审批', 'Awaiting review') :
      accepted ? label('复查通过', 'Check passed') : label('已拒绝', 'Rejected');
    find('.indicator').textContent = accepted ? '✓' : '×';
    find('#outcome').textContent = accepted ? label('复查通过','Passed') : label('初检失败','Failed');
    find('#result').textContent = accepted ? '2 + 3 = 5' : '2 + 3 = -1';
    find('#decision').textContent = accepted
      ? label('结果符合预期，结束本轮。','The result matches. Done.')
      : label('保留原代码，停止修改。','Original code kept. Stopped.');
  }
  function decide(state) {
    review(state);
    find(state === 'pending' ? '#approve' : '#reset').focus({preventScroll:true});
  }
  find('#approve').onclick = () => decide('accepted');
  find('#decline').onclick = () => decide('declined');
  find('#reset').onclick = () => decide('pending');

  function showScene(button) {
    scenes.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    image.src = button.dataset.image;
    image.alt = label(button.dataset.alt, button.dataset.enAlt);
    find('#caption').textContent = image.alt;
  }
  scenes.forEach(button => button.onclick = () => showScene(button));
  find('.screen').onclick = () => {
    const large = viewer.querySelector('img');
    large.src = image.src;
    large.alt = image.alt;
    viewer.showModal();
    viewer.scrollTop = viewer.scrollLeft = 0;
  };
  viewer.onclick = event => {
    if (event.target === viewer) viewer.close();
  };

  const copyStatus = find('#copy-status');
  find('#copy').onclick = async () => {
    const code = find('#commands');
    try {
      await navigator.clipboard.writeText(code.textContent);
      copyStatus.textContent = label('命令已复制。','Commands copied.');
    } catch {
      window.getSelection()?.selectAllChildren(code);
      copyStatus.textContent = label('请手动复制选中的命令。','Copy the selected commands manually.');
    }
  };

  function setLanguage(lang) {
    document.documentElement.lang = lang;
    document.title = label('LoopForge · 本地 AI 研发交付工作台','LoopForge · Local AI development workspace');
    for (const {element, original} of texts) {
      if (english()) element.textContent = element.dataset.en;
      else element.replaceChildren(...original);
    }
    for (const {element, original} of labels)
      element.setAttribute('aria-label', label(original, element.dataset.label));
    const toggle = find('#language');
    toggle.textContent = label('EN','中文');
    toggle.lang = label('en','zh-CN');
    toggle.setAttribute('aria-label',label('Switch to English','切换到中文'));
    copyStatus.textContent = '';
    review(panel.dataset.state);
    showScene(find('.scenes [aria-pressed=true]'));
  }
  find('#language').onclick = () => {
    const lang = english() ? 'zh-CN' : 'en';
    setLanguage(lang);
    try { localStorage.setItem('loopforge-site-language',lang); } catch { /* Private browsing */ }
  };
  try {
    if (localStorage.getItem('loopforge-site-language') === 'en') setLanguage('en');
  } catch { /* Keep the original language when storage is unavailable. */ }
})();
