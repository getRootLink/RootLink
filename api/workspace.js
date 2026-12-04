import {
  conversationQuery,
  dbRequest,
  isRecord,
  isUuid,
  jsonData,
  jsonWithinLimit,
  prepareWorkspaceRequest,
  projectQuery,
  validName,
  workspaceUser
} from '../lib/workspace.js';
import { databaseHeaders } from '../lib/archive-auth.js';

function bad(res, message) {
  return res.status(400).json({ error: message });
}

function failed(res, message = 'Workspace service unavailable') {
  return res.status(502).json({ error: message });
}

async function oneProject(ownerId, projectId) {
  const result = await dbRequest('ancestry_projects', {
    query: projectQuery(ownerId, projectId)
  });
  if (!result.response.ok || !Array.isArray(result.payload)) return { error: true };
  return { row: result.payload[0] ?? null };
}

async function oneConversation(ownerId, conversationId, projectId) {
  const result = await dbRequest('conversations', {
    query: conversationQuery(ownerId, conversationId, projectId)
  });
  if (!result.response.ok || !Array.isArray(result.payload)) return { error: true };
  return { row: result.payload[0] ?? null };
}

function projectResponse(row) {
  return {
    id: row.id,
    name: row.name,
    familyInfo: row.family_info ?? {},
    todos: row.research_tasks ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function conversationResponse(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    difyConversationId: row.dify_conversation_id ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function legacyProjectResponse(row) {
  return row?.project ?? row;
}

function legacyConversationResponse(row) {
  return row?.conversation ?? row;
}

export default async function handler(req, res) {
  if (!prepareWorkspaceRequest(req, res)) return;
  try {
    const user = await workspaceUser(req, res);
    if (!user) return;
    const body = isRecord(req.body) ? req.body : {};
    const action = body.action;
    const ownerId = user.id;
    if (!isUuid(ownerId)) return failed(res, 'Workspace identity unavailable');
    if (typeof action !== 'string') return bad(res, 'action is required');

    if (action === 'list') {
      const [projects, conversations] = await Promise.all([
        dbRequest('ancestry_projects', { query: projectQuery(ownerId) }),
        dbRequest('conversations', { query: conversationQuery(ownerId) })
      ]);
      if (!projects.response.ok || !conversations.response.ok ||
          !Array.isArray(projects.payload) || !Array.isArray(conversations.payload)) return failed(res, 'Workspace list failed');
      return res.status(200).json({
        projects: projects.payload.map(projectResponse),
        conversations: conversations.payload.map(conversationResponse)
      });
    }

    if (action === 'initialize') {
      const nameError = body.name === undefined ? null : validName(body.name, 'name');
      const titleError = body.title === undefined ? null : validName(body.title, 'title');
      if (nameError) return bad(res, nameError);
      if (titleError) return bad(res, titleError);
      const legacyUrl = new URL(`${process.env.SUPABASE_URL}/rest/v1/archives`);
      legacyUrl.searchParams.set('user_id', `eq.${user.email}`);
      legacyUrl.searchParams.set('select', 'data');
      legacyUrl.searchParams.set('order', 'created_at.desc,id.desc');
      legacyUrl.searchParams.set('limit', '1');
      const legacyResponse = await fetch(legacyUrl, {
        headers: databaseHeaders(),
        signal: AbortSignal.timeout(10000)
      });
      if (!legacyResponse.ok) return failed(res, 'Legacy archive load failed');
      let legacyRows;
      try { legacyRows = await legacyResponse.json(); } catch { return failed(res, 'Legacy archive load failed'); }
      if (!Array.isArray(legacyRows)) return failed(res, 'Legacy archive load failed');
      const legacy = { ...(jsonData(legacyRows[0]?.data) ?? {}) };
      if (!jsonWithinLimit(legacy)) return bad(res, 'Legacy archive data is too large');
      if (!isRecord(legacy.familyInfo)) delete legacy.familyInfo;
      if (!Array.isArray(legacy.todos)) delete legacy.todos;
      if (legacy.difyConversationId !== undefined && legacy.difyConversationId !== '' && !isUuid(legacy.difyConversationId)) {
        delete legacy.difyConversationId;
      }
      const rpc = await dbRequest('rpc/initialize_workspace', {
        method: 'POST',
        body: {
          p_owner_id: ownerId,
          p_name: body.name?.trim() || '我的家谱',
          p_title: body.title?.trim() || '新对话',
          p_legacy_data: legacy
        }
      });
      if (!rpc.response.ok || !rpc.payload || typeof rpc.payload !== 'object') return failed(res, 'Workspace initialization failed');
      return res.status(200).json({
        project: legacyProjectResponse(rpc.payload.project),
        conversation: legacyConversationResponse(rpc.payload.conversation),
        ...(rpc.payload.existed === undefined ? {} : { existed: rpc.payload.existed })
      });
    }

    if (action === 'create_project') {
      const error = validName(body.name, 'name');
      if (error) return bad(res, error);
      const result = await dbRequest('ancestry_projects', {
        method: 'POST',
        query: { select: 'id,owner_id,name,family_info,research_tasks,created_at,updated_at' },
        body: { owner_id: ownerId, name: body.name.trim() }
      });
      if (!result.response.ok || !Array.isArray(result.payload) || !result.payload[0]) return failed(res, 'Project create failed');
      return res.status(201).json({ project: projectResponse(result.payload[0]) });
    }

    if (action === 'rename_project') {
      if (!isUuid(body.project_id)) return bad(res, 'project_id is invalid');
      const error = validName(body.name, 'name');
      if (error) return bad(res, error);
      const existing = await oneProject(ownerId, body.project_id);
      if (existing.error) return failed(res, 'Project lookup failed');
      if (!existing.row) return res.status(404).json({ error: 'Project not found' });
      const result = await dbRequest('ancestry_projects', {
        method: 'PATCH', query: { ...projectQuery(ownerId, body.project_id), select: 'id,owner_id,name,family_info,research_tasks,created_at,updated_at' },
        body: { name: body.name.trim(), updated_at: new Date().toISOString() }
      });
      if (!result.response.ok || !Array.isArray(result.payload) || !result.payload[0]) return failed(res, 'Project rename failed');
      return res.status(200).json({ project: projectResponse(result.payload[0]) });
    }

    if (action === 'delete_project') {
      if (!isUuid(body.project_id)) return bad(res, 'project_id is invalid');
      const existing = await oneProject(ownerId, body.project_id);
      if (existing.error) return failed(res, 'Project lookup failed');
      if (!existing.row) return res.status(404).json({ error: 'Project not found' });
      const result = await dbRequest('ancestry_projects', { method: 'DELETE', query: projectQuery(ownerId, body.project_id) });
      if (!result.response.ok) return failed(res, 'Project delete failed');
      return res.status(200).json({ ok: true });
    }

    if (action === 'create_conversation') {
      if (!isUuid(body.project_id)) return bad(res, 'project_id is invalid');
      const error = validName(body.title, 'title');
      if (error) return bad(res, error);
      const project = await oneProject(ownerId, body.project_id);
      if (project.error) return failed(res, 'Project lookup failed');
      if (!project.row) return res.status(404).json({ error: 'Project not found' });
      const result = await dbRequest('conversations', {
        method: 'POST',
        query: { select: 'id,owner_id,project_id,title,dify_conversation_id,data,created_at,updated_at' },
        body: { owner_id: ownerId, project_id: body.project_id, title: body.title.trim() }
      });
      if (!result.response.ok || !Array.isArray(result.payload) || !result.payload[0]) return failed(res, 'Conversation create failed');
      return res.status(201).json({ conversation: conversationResponse(result.payload[0]) });
    }

    if (action === 'rename_conversation') {
      if (!isUuid(body.conversation_id)) return bad(res, 'conversation_id is invalid');
      const error = validName(body.title, 'title');
      if (error) return bad(res, error);
      const existing = await oneConversation(ownerId, body.conversation_id);
      if (existing.error) return failed(res, 'Conversation lookup failed');
      if (!existing.row) return res.status(404).json({ error: 'Conversation not found' });
      const result = await dbRequest('conversations', {
        method: 'PATCH', query: { ...conversationQuery(ownerId, body.conversation_id), select: 'id,owner_id,project_id,title,dify_conversation_id,data,created_at,updated_at' },
        body: { title: body.title.trim(), updated_at: new Date().toISOString() }
      });
      if (!result.response.ok || !Array.isArray(result.payload) || !result.payload[0]) return failed(res, 'Conversation rename failed');
      return res.status(200).json({ conversation: conversationResponse(result.payload[0]) });
    }

    if (action === 'delete_conversation') {
      if (!isUuid(body.conversation_id)) return bad(res, 'conversation_id is invalid');
      const existing = await oneConversation(ownerId, body.conversation_id);
      if (existing.error) return failed(res, 'Conversation lookup failed');
      if (!existing.row) return res.status(404).json({ error: 'Conversation not found' });
      const result = await dbRequest('conversations', { method: 'DELETE', query: conversationQuery(ownerId, body.conversation_id) });
      if (!result.response.ok) return failed(res, 'Conversation delete failed');
      return res.status(200).json({ ok: true });
    }

    if (action === 'load') {
      if (!isUuid(body.project_id) || !isUuid(body.conversation_id)) return bad(res, 'project_id and conversation_id are required');
      const [project, conversation] = await Promise.all([
        oneProject(ownerId, body.project_id),
        oneConversation(ownerId, body.conversation_id, body.project_id)
      ]);
      if (project.error || conversation.error) return failed(res, 'Workspace load failed');
      if (!project.row || !conversation.row) return res.status(404).json({ error: 'Workspace item not found' });
      return res.status(200).json({ data: {
        ...(jsonData(conversation.row.data) ?? {}),
        familyInfo: project.row.family_info ?? {},
        todos: project.row.research_tasks ?? [],
        difyConversationId: conversation.row.dify_conversation_id ?? ''
      } });
    }

    if (action === 'save') {
      if (!isUuid(body.project_id) || !isUuid(body.conversation_id)) return bad(res, 'project_id and conversation_id are required');
      const data = jsonData(body.data);
      if (!data) return bad(res, 'data must be an object');
      if (!jsonWithinLimit(data)) return bad(res, 'data is too large');
      if (data.familyInfo !== undefined && !isRecord(data.familyInfo)) return bad(res, 'familyInfo must be an object');
      if (data.todos !== undefined && !Array.isArray(data.todos)) return bad(res, 'todos must be an array');
      if (data.conversation !== undefined && !Array.isArray(data.conversation)) return bad(res, 'conversation must be an array');
      if (data.difyConversationId !== undefined && data.difyConversationId !== '' && !isUuid(data.difyConversationId)) {
        return bad(res, 'difyConversationId must be empty or a UUID');
      }
      const [project, conversation] = await Promise.all([
        oneProject(ownerId, body.project_id),
        oneConversation(ownerId, body.conversation_id, body.project_id)
      ]);
      if (project.error || conversation.error) return failed(res, 'Workspace save lookup failed');
      if (!project.row || !conversation.row) return res.status(404).json({ error: 'Workspace item not found' });
      const snapshot = await dbRequest('rpc/save_workspace_snapshot', {
        method: 'POST',
        query: undefined,
        body: {
          p_project_id: body.project_id,
          p_conversation_id: body.conversation_id,
          p_owner_id: ownerId,
          p_data: data
        }
      });
      if (!snapshot.response.ok) return failed(res, 'Workspace save failed');
      return res.status(200).json({ ok: true });
    }

    return bad(res, 'Unknown action');
  } catch {
    return res.status(503).json({ error: 'Workspace service unavailable' });
  }
}
