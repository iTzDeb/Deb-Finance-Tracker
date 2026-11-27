// ==========================================
// Shared LLM adapter. DeepSeek is primary (paid, generous limits); Gemini is
// the fallback (the free tier is rate-limited).
//
// `chatJSON(messages)` takes a normal chat array ({role, content}) so the bot
// can send a system prompt plus conversation history. `askJSON(prompt)` is the
// one-shot form used by category suggestions.
// ==========================================

import { DEEPSEEK_KEY, GEMINI_KEY, GEMINI_MODEL } from './config.js';

const ALLOWED_ROLES = new Set(['system', 'user', 'assistant']);

function normalise(messages) {
  if (typeof messages === 'string') return [{ role: 'user', content: messages }];
  if (!Array.isArray(messages)) throw new Error('messages must be an array');
  return messages
    .filter(m => m && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: ALLOWED_ROLES.has(m.role) ? m.role : 'user', content: m.content }));
}

// Models sometimes wrap JSON in a fence despite JSON mode. Tolerate both.
function parseJson(text) {
  const raw = String(text || '').trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try { return JSON.parse(raw); } catch (err) { /* fall through */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1));
  throw new Error('AI returned non-JSON');
}

async function deepseek(messages, temperature, maxTokens) {
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${DEEPSEEK_KEY}` },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages,
      response_format: { type: 'json_object' },
      temperature,
      max_tokens: maxTokens
    })
  });
  if (!res.ok) throw new Error(`deepseek ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error('deepseek empty response');
  return parseJson(text);
}

async function gemini(messages, temperature, maxTokens) {
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
  const contents = messages
    .filter(m => m.role !== 'system')
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: contents.length ? contents : [{ role: 'user', parts: [{ text: 'Return JSON.' }] }],
      generationConfig: { temperature, responseMimeType: 'application/json', maxOutputTokens: maxTokens }
    })
  });
  if (!res.ok) throw new Error(`gemini ${res.status}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('gemini empty response');
  return parseJson(text);
}

export function llmConfigured() {
  return !!(DEEPSEEK_KEY || GEMINI_KEY);
}

// Returns { data, source }. DeepSeek first, then Gemini.
export async function chatJSON(messages, options = {}) {
  const list = normalise(messages);
  const temperature = Number.isFinite(options.temperature) ? options.temperature : 0.2;
  const maxTokens = Math.max(64, Math.min(4000, Number(options.maxTokens) || 1200));
  const errors = [];
  if (DEEPSEEK_KEY) {
    try { return { data: await deepseek(list, temperature, maxTokens), source: 'DeepSeek' }; }
    catch (err) { errors.push(err.message); }
  }
  if (GEMINI_KEY) {
    try { return { data: await gemini(list, temperature, maxTokens), source: 'Gemini' }; }
    catch (err) { errors.push(err.message); }
  }
  throw new Error(errors.length ? `AI failed: ${errors.join('; ')}` : 'no AI provider configured');
}

export async function askJSON(prompt) {
  return chatJSON([{ role: 'user', content: prompt }], { temperature: 0 });
}
