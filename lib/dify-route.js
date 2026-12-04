import { archiveUser } from './archive-auth.js';
import { streamDifyChat } from './dify-chat.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function difyRoute(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-RootLink-Chat-Backend', 'dify');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const { text, lang = 'en', conversation_id = '', archive_context = {} } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 16000 ||
      !['zh', 'en'].includes(lang) || typeof conversation_id !== 'string' ||
      (conversation_id !== '' && !UUID.test(conversation_id)) ||
      !archive_context || typeof archive_context !== 'object' || Array.isArray(archive_context)) {
    return res.status(400).json({ error: 'Invalid chat request' });
  }
  // Only send structured family clues and tasks, never imported message HTML.
  const context = {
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
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.once?.('close', disconnect);
    try {
      // Dify binds conversation access to this server-verified UUID.
      // Client-provided session_id/user_id never select the Dify owner.
      return await streamDifyChat({
        userId: user.id,
        query: text.trim(),
        lang,
        conversationId: conversation_id,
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
