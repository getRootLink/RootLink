import { withReplyLanguageInstruction } from './reply-language.js';

const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_EVENT_BYTES = 128 * 1024;
const DEFAULT_MAX_ANSWER_BYTES = 2 * 1024 * 1024;
const TODO_IDS = new Set([
  'collect_surname', 'collect_generation', 'collect_origin',
  'collect_dialect', 'collect_migration', 'collect_relics',
  'analyze_location', 'match_intermediaries', 'contact_intermediaries'
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function configError(message) {
  const error = new Error(message);
  error.code = 'DIFY_CONFIG';
  error.statusCode = 503;
  return error;
}

function requestError(message, statusCode = 502) {
  const error = new Error(message);
  error.code = 'DIFY_UPSTREAM';
  error.statusCode = statusCode;
  return error;
}

function assertText(value, name, maxLength) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${name} is required`);
  }
  if (value.length > maxLength) throw new RangeError(`${name} is too long`);
  return value;
}

function safeUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) throw configError('Dify service unavailable');
  try {
    const url = new URL(baseUrl);
    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) throw new Error();
    if (url.username || url.password || url.search || url.hash) throw new Error();
    const base = url.toString().replace(/\/$/, '');
    return `${base.endsWith('/v1') ? base : `${base}/v1`}/chat-messages`;
  } catch {
    throw configError('Dify service unavailable');
  }
}

function validateAnswer(answer) {
  let data;
  try { data = JSON.parse(answer); } catch { throw requestError('Malformed Dify answer', 502); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw requestError('Malformed Dify answer', 502);
  for (const key of ['message', 'analysis']) if (typeof data[key] !== 'string') throw requestError('Malformed Dify answer', 502);
  if (!data.user_info || typeof data.user_info !== 'object' || Array.isArray(data.user_info)) throw requestError('Malformed Dify answer', 502);
  for (const key of ['surname', 'location', 'dialect', 'migration_info']) if (typeof data.user_info[key] !== 'string') throw requestError('Malformed Dify answer', 502);
  if (!Array.isArray(data.intermediaries) || !Array.isArray(data.todos)) throw requestError('Malformed Dify answer', 502);
  for (const item of data.intermediaries) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.name !== 'string' ||
      typeof item.location !== 'string' || !Number.isInteger(item.match_score) || item.match_score < 0 || item.match_score > 100 ||
      typeof item.notes !== 'string' || typeof item.contact_info !== 'string' || !Array.isArray(item.success_cases)) {
      throw requestError('Malformed Dify answer', 502);
    }
    for (const success of item.success_cases) {
      if (!success || typeof success.description !== 'string' || !Number.isInteger(success.year)) throw requestError('Malformed Dify answer', 502);
    }
  }
  const seen = new Set();
  for (const todo of data.todos) {
    if (!todo || typeof todo !== 'object' || !TODO_IDS.has(todo.id) || seen.has(todo.id) || typeof todo.text !== 'string' || typeof todo.done !== 'boolean') {
      throw requestError('Malformed Dify answer', 502);
    }
    seen.add(todo.id);
  }
  if (seen.size !== TODO_IDS.size) throw requestError('Malformed Dify answer', 502);
  return data;
}

function sseFrame(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function writeResponse(res, payload) {
  res.write(sseFrame(payload));
}

function createAbortSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const abort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort();
    else parentSignal.addEventListener('abort', abort, { once: true });
  }
  if (timeoutMs > 0) timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup() {
      if (timer) clearTimeout(timer);
      parentSignal?.removeEventListener('abort', abort);
    }
  };
}

/**
 * Calls Dify's chat-messages SSE API and adapts message chunks to the existing
 * frontend contract: data: { type: "answer", content: { answer } }.
 * userId must be the server-verified stable application user id.
 */
export async function streamDifyChat({
  userId,
  query,
  lang = 'en',
  conversationId = '',
  archiveContext = null,
  response,
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxEventBytes = DEFAULT_MAX_EVENT_BYTES,
  maxAnswerBytes = DEFAULT_MAX_ANSWER_BYTES
} = {}) {
  assertText(userId, 'userId', 256);
  assertText(query, 'query', 32_000);
  if (!response || typeof response.write !== 'function' || typeof response.end !== 'function') {
    throw new TypeError('response is required');
  }
  if (typeof fetchImpl !== 'function') throw configError('Dify service unavailable');
  const apiKey = process.env.DIFY_API_KEY;
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw configError('Dify service unavailable');
  const endpoint = safeUrl(process.env.DIFY_API_URL);
  if (conversationId !== '' && (typeof conversationId !== 'string' || !UUID_RE.test(conversationId))) {
    throw new TypeError('conversation_id is invalid');
  }
  let archive_context = undefined;
  if (archiveContext !== null && archiveContext !== undefined) {
    try { archive_context = JSON.stringify(archiveContext); } catch { throw new TypeError('archive_context is invalid'); }
    if (new TextEncoder().encode(archive_context).byteLength > 20_000) throw new RangeError('archive_context is too large');
  }

  const abort = createAbortSignal(signal, timeoutMs);
  let upstream;
  let answerBytes = 0;
  let answer = '';
  let conversation_id = conversationId || null;
  let ended = false;
  let messageEnded = false;
  let headersStarted = false;
  let reader;
  const finish = () => {
    if (!ended) { ended = true; response.end(); }
  };
  try {
    upstream = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: JSON.stringify({ query: withReplyLanguageInstruction(query, lang), user: userId, inputs: { lang, ...(archive_context === undefined ? {} : { archive_context }) }, response_mode: 'streaming', conversation_id: conversationId || '' }),
      signal: abort.signal
    });
    if (!upstream?.ok || !upstream.body?.getReader) throw requestError('Dify request failed', upstream?.status || 502);

    response.setHeader?.('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader?.('Cache-Control', 'no-cache, no-transform');
    response.setHeader?.('Connection', 'keep-alive');
    headersStarted = true;

    reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const processEvent = (raw) => {
      const dataLines = raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim());
      if (!dataLines.length) return false;
      const text = dataLines.join('\n');
      if (new TextEncoder().encode(text).byteLength > maxEventBytes) throw requestError('Dify response exceeded limit', 502);
      let event;
      try { event = JSON.parse(text); } catch { throw requestError('Malformed Dify response', 502); }
      if (!event || typeof event !== 'object' || typeof event.event !== 'string') throw requestError('Malformed Dify response', 502);
      if (event.conversation_id !== undefined) {
        if (typeof event.conversation_id !== 'string' || !UUID_RE.test(event.conversation_id)) throw requestError('Malformed Dify response', 502);
        conversation_id = event.conversation_id;
      }
      if (event.event === 'message' || event.event === 'agent_message') {
        if (typeof event.answer !== 'string') throw requestError('Malformed Dify response', 502);
        answerBytes += new TextEncoder().encode(event.answer).byteLength;
        if (answerBytes > maxAnswerBytes) throw requestError('Dify response exceeded limit', 502);
        answer += event.answer;
        // Buffer answer chunks until message_end, then validate and emit once.
      } else if (event.event === 'error') {
        throw requestError('Dify response failed', 502);
      }
      if (event.event === 'message_end') {
        messageEnded = true;
        return true;
      }
      return false;
    };
    let terminal = false;
    while (!terminal) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, '');
        terminal = processEvent(raw) || terminal;
        if (terminal) break;
      }
      if (boundary === -1 && new TextEncoder().encode(buffer).byteLength > maxEventBytes) throw requestError('Dify response exceeded limit', 502);
    }
    if (!terminal && buffer.trim()) processEvent(buffer.trim());
    if (!messageEnded || !conversation_id) throw requestError('Incomplete Dify response', 502);
    const data = validateAnswer(answer);
    writeResponse(response, { type: 'answer', content: { answer: JSON.stringify(data) }, conversation_id });
    writeResponse(response, { type: 'done', conversation_id });
    if (headersStarted) finish();
    return { conversationId: conversation_id };
  } catch (error) {
    const safeError = error?.name === 'AbortError' || error?.code === 'DIFY_UPSTREAM'
      ? error
      : configError('Dify service unavailable');
    if (headersStarted) {
      if (safeError?.name === 'AbortError') {
        writeResponse(response, { type: 'error', error: 'Dify request timed out or was cancelled' });
      } else if (safeError?.code === 'DIFY_UPSTREAM') {
        writeResponse(response, { type: 'error', error: safeError.message });
      } else {
        writeResponse(response, { type: 'error', error: 'Dify service unavailable' });
      }
    }
    if (headersStarted) finish();
    throw safeError;
  } finally {
    try { await reader?.cancel?.(); } catch {}
    abort.cleanup();
  }
}

export default streamDifyChat;
