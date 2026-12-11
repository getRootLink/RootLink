const UI_LANGUAGES = new Set(['zh', 'en']);

function normalizeLanguage(language) {
  return UI_LANGUAGES.has(language) ? language : 'en';
}

function explicitLanguage(text) {
  const value = String(text || '').toLowerCase();
  if (/(?:用|使用|请以|请用|回答|回复|答复).{0,12}(?:中文|汉语|普通话|简体中文)/u.test(value) ||
      /\b(?:answer|reply|respond|write)\b.{0,24}\b(?:in )?(?:chinese|mandarin)\b/i.test(value)) return 'zh';
  if (/(?:用|使用|请以|请用|回答|回复|答复).{0,12}(?:英文|英语|英語)/u.test(value) ||
      /\b(?:answer|reply|respond|write)\b.{0,24}\b(?:in )?english\b/i.test(value)) return 'en';
  return null;
}

/** Selects the language for this turn, falling back to the UI language when ambiguous. */
export function resolveReplyLanguage(text, uiLanguage = 'en') {
  const explicit = explicitLanguage(text);
  if (explicit) return explicit;
  const value = String(text || '');
  const chinese = (value.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/gu) || []).length;
  const latin = (value.match(/[A-Za-z]/g) || []).length;
  if (chinese > 0 && chinese >= latin) return 'zh';
  // A short token such as a name, an acronym, or "q" is ambiguous.
  if (latin >= 3 && latin > chinese) return 'en';
  return normalizeLanguage(uiLanguage);
}

export function withReplyLanguageInstruction(query, language) {
  const instruction = language === 'zh'
    ? 'Reply to the user in Chinese. Keep the existing RootLink JSON/workflow output schema exactly; translate only user-facing text fields.'
    : 'Reply to the user in English. Keep the existing RootLink JSON/workflow output schema exactly; translate only user-facing text fields.';
  return `[RootLink reply-language instruction: ${instruction}]\n\n${query}`;
}

