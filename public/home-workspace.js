function createHomeWorkspace(showSection, language) {
  const host = document.getElementById('workspace-host');
  const section = document.getElementById('sec-workspace');
  const loginNotice = document.getElementById('workspace-login-notice');
  const origin = window.location.origin;
  let userId = null;
  let frame = null;
  let frameReady = false;
  let openAfterLogin = new URLSearchParams(window.location.search).get('workspace') === '1';
  let draft = '';

  function sendDraft() {
    if (!frameReady || !draft) return;
    frame.contentWindow.postMessage({ type: 'rootlink:workspace-draft', text: draft }, origin);
    draft = '';
  }

  function open(text = '') {
    if (text) draft = text;
    if (!userId) {
      openAfterLogin = true;
      loginNotice.textContent = language() === 'zh' ? '登录后即可使用寻根助手。' : 'Sign in to use the RootLink assistant.';
      loginNotice.hidden = false;
      showSection('profile');
      return;
    }

    openAfterLogin = false;
    loginNotice.hidden = true;
    const url = new URL(window.location.href);
    if (url.searchParams.has('workspace')) {
      url.searchParams.delete('workspace');
      history.replaceState(history.state, '', url);
    }
    showSection('workspace');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.id = 'embedded-workspace';
      frame.title = language() === 'zh' ? 'RootLink 寻根工作区' : 'RootLink research workspace';
      frame.src = '/agent.html?embedded=1';
      host.append(frame);
    }
    sendDraft();
  }

  function updateSession(session) {
    const nextUserId = session?.user?.id ?? null;
    if (frame && nextUserId !== userId) {
      frame.remove();
      frame = null;
      frameReady = false;
      draft = '';
      openAfterLogin = false;
      if (section.classList.contains('active')) showSection('profile');
    }
    userId = nextUserId;
    if (openAfterLogin) open();
  }

  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-open-workspace]');
    if (!trigger) return;
    event.preventDefault();
    open();
  });

  window.addEventListener('message', event => {
    if (!frame || event.origin !== origin || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'rootlink:workspace-ready') {
      frameReady = true;
      sendDraft();
    } else if (event.data?.type === 'rootlink:workspace-close') {
      showSection('home');
    } else if (event.data?.type === 'rootlink:workspace-sign-in') {
      updateSession(null);
      open();
    }
  });

  return {
    open,
    updateSession,
    emailRedirectTo() {
      const url = new URL('/', origin);
      if (openAfterLogin) url.searchParams.set('workspace', '1');
      return url.href;
    }
  };
}
