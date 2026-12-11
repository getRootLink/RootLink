import { archiveUser } from './archive-auth.js';
import { streamDifyChat } from './dify-chat.js';
import { dbRequest, projectQuery, conversationQuery } from './workspace.js';
import { resolveReplyLanguage } from './reply-language.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function difyRoute(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-RootLink-Chat-Backend', 'dify');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const { text, lang = 'en', conversation_id = '', archive_context = {} } = req.body || {};
  const { workspace_project_id, workspace_conversation_id } = req.body || {};
  const usesWorkspace = workspace_project_id !== undefined || workspace_conversation_id !== undefined;
  if (usesWorkspace && (!UUID.test(workspace_project_id || '') || !UUID.test(workspace_conversation_id || ''))) {
    return res.status(400).json({ error: 'Invalid workspace selection' });
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 16000 ||
      !['zh', 'en'].includes(lang) || typeof conversation_id !== 'string' ||
      (conversation_id !== '' && !UUID.test(conversation_id)) ||
      !archive_context || typeof archive_context !== 'object' || Array.isArray(archive_context)) {
    return res.status(400).json({ error: 'Invalid chat request' });
  }
  // Only send structured family clues and tasks, never imported message HTML.
  let context = {
    user_info: archive_context.user_info || {},
    todos: Array.isArray(archive_context.todos) ? archive_context.todos : []
  };
  if (JSON.stringify(context).length > 20000) {
    return res.status(400).json({ error: 'Archive context is too large' });
  }
  try {
    const user = await archiveUser(req, res);
    if (!user) return;
    if (!UUID.test(user.id)) return res.status(403).json({ error: 'Invalid signed-in user' });
    if (!process.env.DIFY_API_URL || !process.env.DIFY_API_KEY) {
      return res.status(503).json({ error: 'Dify service is not configured' });
    }
    let resolvedConversationId = conversation_id;
    if (usesWorkspace) {
      const [project, conversation] = await Promise.all([
        dbRequest('ancestry_projects', { query: projectQuery(user.id, workspace_project_id) }),
        dbRequest('conversations', { query: conversationQuery(user.id, workspace_conversation_id, workspace_project_id) })
      ]);
      if (!project.response.ok || !conversation.response.ok || !Array.isArray(project.payload) || !Array.isArray(conversation.payload)) {
        return res.status(503).json({ error: 'Workspace service unavailable' });
      }
      if (!project.payload[0] || !conversation.payload[0]) return res.status(404).json({ error: 'Workspace item not found' });
      resolvedConversationId = conversation.payload[0].dify_conversation_id || '';
      const clues = project.payload[0].family_info || {};
      context = { user_info: {
        surname: clues['姓氏'] || clues.surname || '', location: clues['祖籍'] || clues.location || '',
        dialect: clues['方言'] || clues.dialect || '', migration_info: clues['迁移'] || clues.migration_info || ''
      }, todos: project.payload[0].research_tasks || [] };
      if (JSON.stringify(context).length > 20000) return res.status(400).json({ error: 'Archive context is too large' });
    }
    const effectiveLang = resolveReplyLanguage(text, lang);
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.once?.('close', disconnect);
    try {
      // Dify binds conversation access to this server-verified UUID.
      // Client-provided session_id/user_id never select the Dify owner.
      return await streamDifyChat({
        userId: user.id,
        query: text.trim(),
        lang: effectiveLang,
        conversationId: resolvedConversationId,
        archiveContext: context,
        response: res,
        signal: controller.signal
      });
    } finally {
      res.off?.('close', disconnect);
    }
  } catch {
    if (!res.headersSent && !res.writableEnded) {
      return res.status(503).json({ error: 'Chat service unavailable' });
    }
    if (!res.writableEnded) res.end();
  }
}
