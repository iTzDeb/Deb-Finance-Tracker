// ==========================================
// Send the owner a Telegram message from an agent or a shell.
//
//   OWNER_BOT_TOKEN=... OWNER_CHAT_ID=... npm run notify -- "text"
//   (or pipe the text: printf 'text' | npm run notify)
//
// The token belongs in the environment, never in this repo. The dedicated
// agent bot (@debdeepseekbot) is separate from the finance bot so agent
// messages never mix with transaction questions. `TG_TOKEN`/`TG_CHAT` are a
// fallback for the finance bot.
// ==========================================

import { readFileSync } from 'node:fs';
import { sendTelegramNotice } from '../lib/notify.js';

function readStdin() {
  if (process.stdin.isTTY) return '';
  try { return readFileSync(0, 'utf8'); } catch (err) { return ''; }
}

const text = (process.argv.slice(2).join(' ') || readStdin()).trim();
const token = process.env.OWNER_BOT_TOKEN || process.env.TG_TOKEN || '';
const chat = process.env.OWNER_CHAT_ID || process.env.TG_CHAT || '';

try {
  const result = await sendTelegramNotice({ token, chat, text });
  if (result.sent) console.log('sent message_id=' + result.messageId);
  else console.log('not sent: ' + result.reason);
  process.exit(result.sent ? 0 : 1);
} catch (err) {
  console.error('not sent: ' + err.message);
  process.exit(1);
}
