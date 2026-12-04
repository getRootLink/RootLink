/* RootLink workspace UI. Loaded after the legacy page script so the existing
 * chat renderer remains the source of truth for sending and rendering. */
(function () {
  'use strict';

  const state = window.rootLinkWorkspace = {
    projects: [],
    conversations: [],
    projectId: null,
    conversationId: null,
    ready: false,
    paused: false,
    operationInFlight: false,
    saveInFlight: false,
    saveQueued: false,
    savePromise: null,
    queuedTarget: null
  };

  const text = (zh, en) => (window.currentLang === 'en' ? en : zh);
  const byId = id => document.getElementById(id);
  const workspaceControls = () => [
    'projectSelect', 'conversationSelect', 'projectNewBtn', 'projectRenameBtn',
    'projectDeleteBtn', 'conversationNewBtn', 'conversationRenameBtn', 'conversationDeleteBtn'
  ].map(byId).filter(Boolean);

  function setPaused(message) {
    state.ready = false;
    state.paused = true;
    workspaceControls().forEach(el => { el.disabled = true; });
    if (typeof window.archiveNotice === 'function') window.archiveNotice(message || text('工作区读取失败，已暂停自动保存。', 'Workspace loading failed. Auto-save is paused.'));
  }

  function setBusy(busy) {
    workspaceControls().forEach(el => { el.disabled = busy || !state.ready; });
  }

  function isBusy() {
    return !!window.isLoading || state.operationInFlight || state.saveInFlight || state.saveQueued;
  }

  function canImport(userId, projectId, conversationId) {
    return !!window.currentUser && window.currentUser.id === userId && state.ready && !state.paused &&
      !state.operationInFlight && !state.saveInFlight && !state.saveQueued && !window.isLoading &&
      state.projectId === projectId && state.conversationId === conversationId;
  }

  function canSwitch() {
    if (isBusy()) {
      if (typeof window.showError === 'function') window.showError(text('当前请求或保存尚未完成，请稍候。', 'A request or save is still in progress. Please wait.'));
      return false;
    }
    return true;
  }

  function projectName(project) { return project?.name || text('未命名项目', 'Untitled project'); }
  function conversationName(conversation) { return conversation?.title || text('新对话', 'New conversation'); }

  function renderSelectors() {
    const ps = byId('projectSelect');
    const cs = byId('conversationSelect');
    if (!ps || !cs) return;
    ps.innerHTML = state.projects.map(p => `<option value="${escapeAttr(p.id)}">${escapeHTML(projectName(p))}</option>`).join('');
    cs.innerHTML = state.conversations.map(c => `<option value="${escapeAttr(c.id)}">${escapeHTML(conversationName(c))}</option>`).join('');
    ps.value = state.projectId || '';
    cs.value = state.conversationId || '';
    workspaceControls().forEach(el => { el.disabled = !state.ready || isBusy(); });
    const labels = [['projectLabel', '项目', 'Project'], ['conversationLabel', '对话', 'Conversation']];
    labels.forEach(([id, zh, en]) => { const el = byId(id); if (el) el.textContent = text(zh, en); });
    if (byId('projectNewBtn')) byId('projectNewBtn').title = text('新建项目', 'New project');
    if (byId('projectRenameBtn')) byId('projectRenameBtn').title = text('重命名项目', 'Rename project');
    if (byId('projectDeleteBtn')) byId('projectDeleteBtn').title = text('删除项目', 'Delete project');
    if (byId('conversationNewBtn')) byId('conversationNewBtn').title = text('新建对话', 'New conversation');
    if (byId('conversationRenameBtn')) byId('conversationRenameBtn').title = text('重命名对话', 'Rename conversation');
    if (byId('conversationDeleteBtn')) byId('conversationDeleteBtn').title = text('删除对话', 'Delete conversation');
  }

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escapeAttr(value) { return escapeHTML(value); }

  function sanitizeHTML(value) {
    let html = String(value == null ? '' : value)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\s*(script|style|iframe|object|embed|form|svg|math)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s+(?:href|src|action)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    const allowed = new Set(['br', 'p', 'div', 'span', 'strong', 'em', 'b', 'i', 'ul', 'ol', 'li', 'h3', 'h4', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);
    return html.replace(/<\/?([a-z0-9-]+)(?:\s[^>]*)?>/gi, (tag, name) => allowed.has(name.toLowerCase()) ? `<${tag.startsWith('</') ? '/' : ''}${name.toLowerCase()}>` : '');
  }

  function clearWorkspaceView() {
    window.familyInfo = {};
    window.todos = [];
    window.difyConversationId = '';
    window.conversationStarted = false;
    const messages = byId('messages');
    if (messages) { messages.innerHTML = ''; messages.classList.remove('visible'); }
    const welcome = byId('welcome');
    if (welcome) welcome.style.display = '';
    if (typeof window.updateInfoPanel === 'function') window.updateInfoPanel();
    if (typeof window.updateTodoPanel === 'function') window.updateTodoPanel();
    if (typeof window.updateBadge === 'function') window.updateBadge();
  }

  function renderConversation(data) {
    clearWorkspaceView();
    const payload = data || {};
    window.familyInfo = payload.familyInfo && typeof payload.familyInfo === 'object' ? payload.familyInfo : {};
    window.todos = Array.isArray(payload.todos) ? payload.todos.map(item => ({ text: item?.text || String(item || ''), done: !!item?.done })) : [];
    window.difyConversationId = typeof payload.difyConversationId === 'string' ? payload.difyConversationId : '';
    const messages = byId('messages');
    const conversation = Array.isArray(payload.conversation) ? payload.conversation : [];
    if (messages && conversation.length) {
      const welcome = byId('welcome');
      if (welcome) welcome.style.display = 'none';
      messages.classList.add('visible');
      window.conversationStarted = true;
      conversation.forEach(item => {
        const role = item?.role === 'user' ? 'user' : 'agent';
        const wrap = document.createElement('div');
        wrap.className = 'message-wrap';
        const div = document.createElement('div');
        div.className = `message ${role}`;
        div.innerHTML = `<div class="avatar ${role}">${role === 'user' ? (window.currentLang === 'zh' ? '我' : 'ME') : (window.currentLang === 'zh' ? '向' : 'AI')}</div><div class="bubble">${sanitizeHTML(item?.html || '')}</div>`;
        wrap.appendChild(div);
        messages.appendChild(wrap);
      });
      messages.scrollTop = messages.scrollHeight;
    }
    if (typeof window.updateInfoPanel === 'function') window.updateInfoPanel();
    if (typeof window.updateTodoPanel === 'function') window.updateTodoPanel();
    if (typeof window.updateBadge === 'function') window.updateBadge();
  }

  async function request(action, body) {
    const requestedUser = window.currentUser?.id;
    const headers = await window.archiveHeaders();
    const response = await fetch('/api/workspace', { method: 'POST', headers, body: JSON.stringify({ action, ...(body || {}) }) });
    if (!requestedUser || window.currentUser?.id !== requestedUser) throw new Error('Sign-in changed');
    if (!response.ok) throw new Error(`${text('工作区请求失败', 'Workspace request failed')} (${response.status})`);
    const result = await response.json();
    if (window.currentUser?.id !== requestedUser) throw new Error('Sign-in changed');
    return result;
  }

  async function loadConversation(projectId, conversationId) {
    const result = await request('load', { project_id: projectId, conversation_id: conversationId });
    renderConversation(result.data || {});
  }

  async function loadProject(projectId, conversationId) {
    const project = state.projects.find(item => item.id === projectId);
    state.projectId = projectId;
    state.conversations = Array.isArray(project?.conversations) ? project.conversations : [];
    if (!state.conversations.length) {
      const result = await request('create_conversation', { project_id: projectId, title: text('新对话', 'New conversation') });
      state.conversations = [result.conversation];
      if (project) project.conversations = state.conversations;
    }
    state.conversationId = conversationId && state.conversations.some(item => item.id === conversationId) ? conversationId : state.conversations[0].id;
    renderSelectors();
    clearWorkspaceView();
    await loadConversation(state.projectId, state.conversationId);
  }

  async function saveSnapshot(projectId, conversationId) {
    if (!state.ready || state.paused || !projectId || !conversationId) return;
    const payload = typeof window.getArchivePayload === 'function' ? window.getArchivePayload() : {
      familyInfo: window.familyInfo || {}, todos: window.todos || [], conversation: []
    };
    payload.difyConversationId = window.difyConversationId || '';
    state.saveInFlight = true;
    setBusy(true);
    try {
      await request('save', { project_id: projectId, conversation_id: conversationId, data: payload });
      if (typeof window.archiveNotice === 'function') window.archiveNotice('');
    } catch (error) {
      setPaused(text('工作区保存失败，已暂停自动保存。', 'Workspace save failed. Auto-save is paused.'));
      throw error;
    } finally {
      state.saveInFlight = false;
      setBusy(false);
    }
  }

  async function saveCurrent() {
    const targetProject = state.projectId;
    const targetConversation = state.conversationId;
    if (!targetProject || !targetConversation || !state.ready || state.paused) return;
    if (state.saveInFlight) {
      state.saveQueued = true;
      state.queuedTarget = { projectId: targetProject, conversationId: targetConversation };
      return state.savePromise;
    }
    const run = saveSnapshot(targetProject, targetConversation);
    state.savePromise = run;
    try {
      await run;
    } finally {
      state.savePromise = null;
      if (state.saveQueued && state.queuedTarget && !state.paused) {
        const next = state.queuedTarget;
        state.saveQueued = false;
        state.queuedTarget = null;
        state.projectId = next.projectId;
        state.conversationId = next.conversationId;
        await saveCurrent();
      } else {
        state.saveQueued = false;
        state.queuedTarget = null;
      }
    }
  }

  async function bootstrap() {
    if (!window.currentUser) return;
    state.operationInFlight = true;
    setBusy(true);
    try {
      const result = await request('list');
      state.projects = Array.isArray(result.projects) ? result.projects : [];
      const listedConversations = Array.isArray(result.conversations) ? result.conversations : [];
      state.projects.forEach(project => {
        project.conversations = listedConversations.filter(conversation => (conversation.projectId || conversation.project_id) === project.id);
      });
      if (!state.projects.length) {
        const initialized = await request('initialize', { name: text('我的寻根项目', 'My Roots'), title: text('新对话', 'New conversation') });
        state.projects = [{ ...initialized.project, conversations: [initialized.conversation] }];
        state.projectId = initialized.project.id;
        state.conversations = state.projects[0].conversations;
        state.conversationId = initialized.conversation.id;
        state.ready = true;
        state.paused = false;
        renderSelectors();
        await loadConversation(state.projectId, state.conversationId);
      } else {
        state.ready = true;
        state.paused = false;
        await loadProject(state.projects[0].id);
      }
      window.archiveLoadComplete = true;
      renderSelectors();
    } catch (error) {
      setPaused(text('工作区读取失败，已暂停自动保存；原有档案未被覆盖。', 'Workspace loading failed. Auto-save is paused; existing archive was not overwritten.'));
    } finally {
      state.operationInFlight = false;
      setBusy(false);
    }
  }

  async function switchProject(event) {
    if (!canSwitch()) { event.target.value = state.projectId || ''; return; }
    state.operationInFlight = true; setBusy(true);
    try { await loadProject(event.target.value); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }
  async function switchConversation(event) {
    if (!canSwitch()) { event.target.value = state.conversationId || ''; return; }
    state.operationInFlight = true; setBusy(true);
    try { state.conversationId = event.target.value; renderSelectors(); clearWorkspaceView(); await loadConversation(state.projectId, state.conversationId); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }
  async function createProject() {
    if (!canSwitch()) return;
    const name = window.prompt(text('项目名称', 'Project name'), text('我的寻根项目', 'My Roots')); if (!name?.trim()) return;
    state.operationInFlight = true; setBusy(true);
    try { const result = await request('create_project', { name: name.trim() }); state.projects.push({ ...result.project, conversations: [] }); await loadProject(result.project.id); renderSelectors(); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }
  async function renameProject() {
    if (!canSwitch() || !state.projectId) return;
    const current = state.projects.find(item => item.id === state.projectId); const name = window.prompt(text('项目名称', 'Project name'), projectName(current)); if (!name?.trim()) return;
    state.operationInFlight = true; setBusy(true);
    try { const result = await request('rename_project', { project_id: state.projectId, name: name.trim() }); Object.assign(current, result.project || { name: name.trim() }); renderSelectors(); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }
  async function deleteProject() {
    if (!canSwitch() || !state.projectId) return;
    if (!window.confirm(text('删除当前项目及其对话？', 'Delete this project and its conversations?'))) return;
    state.operationInFlight = true; setBusy(true);
    try { await request('delete_project', { project_id: state.projectId }); state.projects = state.projects.filter(item => item.id !== state.projectId); if (!state.projects.length) { const result = await request('create_project', { name: text('我的寻根项目', 'My Roots') }); state.projects = [{ ...result.project, conversations: [] }]; } await loadProject(state.projects[0].id); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }
  async function createConversation() {
    if (!canSwitch() || !state.projectId) return;
    const title = window.prompt(text('对话标题', 'Conversation title'), text('新对话', 'New conversation')); if (!title?.trim()) return;
    state.operationInFlight = true; setBusy(true);
    try { const result = await request('create_conversation', { project_id: state.projectId, title: title.trim() }); state.conversations.push(result.conversation); const project = state.projects.find(item => item.id === state.projectId); if (project) project.conversations = state.conversations; state.conversationId = result.conversation.id; renderSelectors(); await loadConversation(state.projectId, state.conversationId); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }
  async function renameConversation() {
    if (!canSwitch() || !state.conversationId) return;
    const current = state.conversations.find(item => item.id === state.conversationId); const title = window.prompt(text('对话标题', 'Conversation title'), conversationName(current)); if (!title?.trim()) return;
    state.operationInFlight = true; setBusy(true);
    try { const result = await request('rename_conversation', { conversation_id: state.conversationId, title: title.trim() }); Object.assign(current, result.conversation || { title: title.trim() }); renderSelectors(); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }
  async function deleteConversation() {
    if (!canSwitch() || !state.conversationId) return;
    if (!window.confirm(text('删除当前对话？', 'Delete this conversation?'))) return;
    state.operationInFlight = true; setBusy(true);
    try { await request('delete_conversation', { conversation_id: state.conversationId }); state.conversations = state.conversations.filter(item => item.id !== state.conversationId); const project = state.projects.find(item => item.id === state.projectId); if (project) project.conversations = state.conversations; if (!state.conversations.length) { const result = await request('create_conversation', { project_id: state.projectId, title: text('新对话', 'New conversation') }); state.conversations = [result.conversation]; if (project) project.conversations = state.conversations; } state.conversationId = state.conversations[0].id; renderSelectors(); await loadConversation(state.projectId, state.conversationId); } catch (error) { setPaused(error.message); } finally { state.operationInFlight = false; setBusy(false); }
  }

  window.loadFromServer = bootstrap;
  window.saveToServer = saveCurrent;
  window.workspaceLoad = loadConversation;
  window.workspacePure = { clearWorkspaceView, renderConversation, canImport, isBusy: () => isBusy(), serializeTarget: () => ({ projectId: state.projectId, conversationId: state.conversationId }) };
  window.__resolveWorkspaceScript?.();

  // A second tab can sign out or switch accounts while this page is open.
  window._sb?.auth?.onAuthStateChange?.((_event, session) => {
    if (window.currentUser && session?.user?.id !== window.currentUser.id) {
      window.currentUser = null;
      state.projects = []; state.conversations = [];
      state.projectId = null; state.conversationId = null;
      clearWorkspaceView();
      setPaused(text('登录账号已改变，请刷新后继续。', 'Sign-in changed. Reload before continuing.'));
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    byId('projectSelect')?.addEventListener('change', switchProject);
    byId('conversationSelect')?.addEventListener('change', switchConversation);
    byId('projectNewBtn')?.addEventListener('click', createProject);
    byId('projectRenameBtn')?.addEventListener('click', renameProject);
    byId('projectDeleteBtn')?.addEventListener('click', deleteProject);
    byId('conversationNewBtn')?.addEventListener('click', createConversation);
    byId('conversationRenameBtn')?.addEventListener('click', renameConversation);
    byId('conversationDeleteBtn')?.addEventListener('click', deleteConversation);
    renderSelectors();
  });
})();
