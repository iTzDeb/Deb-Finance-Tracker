// ==========================================
// One-way Telegram notice to the owner.
//
// The dedicated agent bot is the owner's notification channel for this
// workspace. `scripts/notify-owner.mjs` sends through it; the finance bot's
// token/chat are accepted as a fallback. It never logs or returns the token.
// ==========================================

export const NOTICE_MAX = 3500;

export function cleanNotice(text) {
  return String(text == null ? '' : text)
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, NOTICE_MAX);
}

export async function sendTelegramNotice({ token, chat, text, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const message = cleanNotice(text);
  if (!message) return { sent: false, reason: 'empty' };
  if (!token || !chat) return { sent: false, reason: 'telegram-not-configured' };
  const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chat,
      text: message,
      disable_web_page_preview: true
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error('telegram ' + res.status + ': ' + (data.description || 'send failed'));
  }
  return { sent: true, messageId: data.result && data.result.message_id };
}
