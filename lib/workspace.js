import { archiveUser, databaseHeaders } from './archive-auth.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_JSON_BYTES = 1024 * 1024;

export function prepareWorkspaceRequest(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed' });
    return false;
  }
  return true;
}

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validName(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    return `${field} is required`;
  }
  return null;
}

export function jsonData(value) {
  return isRecord(value) ? value : null;
}

export function jsonWithinLimit(value) {
  try { return Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_JSON_BYTES; } catch { return false; }
}

export function dbUrl(path, query = {}) {
  const url = new URL(`${process.env.SUPABASE_URL}/rest/v1/${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url;
}

export async function dbRequest(path, { method = 'GET', query, body } = {}) {
  const headers = { ...databaseHeaders() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers.Prefer = 'return=representation';
  const response = await fetch(dbUrl(path, query), {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000)
  });
  let payload = null;
  try { payload = await response.json(); } catch { /* empty response is valid for mutations */ }
  return { response, payload };
}

export async function workspaceUser(req, res) {
  return archiveUser(req, res);
}

export function stripReservedData(data) {
  const result = { ...data };
  for (const key of [
    'id', 'owner_id', 'project_id', 'conversation_id', 'created_at', 'updated_at',
    'family_info', 'research_tasks', 'dify_conversation_id', 'familyInfo', 'todos', 'difyConversationId'
  ]) delete result[key];
  return result;
}

export function projectQuery(ownerId, projectId) {
  const query = {
    owner_id: `eq.${ownerId}`,
    select: 'id,owner_id,name,family_info,research_tasks,created_at,updated_at'
  };
  if (projectId) query.id = `eq.${projectId}`;
  return query;
}

export function conversationQuery(ownerId, conversationId, projectId) {
  const query = {
    owner_id: `eq.${ownerId}`,
    select: 'id,owner_id,project_id,title,dify_conversation_id,data,created_at,updated_at'
  };
  if (conversationId) query.id = `eq.${conversationId}`;
  if (projectId) query.project_id = `eq.${projectId}`;
  return query;
}
