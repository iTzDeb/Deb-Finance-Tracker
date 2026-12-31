import { createHash } from 'node:crypto';

// ==========================================
// Configuration and constants (ports of Code.gs).
// Secrets and personal context come from environment variables (Vercel),
// NOT from this file, because the GitHub repository is public.
// ==========================================

export const SHEET = 'Transactions';
export const RULES_TAB = 'Rules';
export const STAGE_TAB = 'Staging';

export const REVIEW = 'NEEDS REVIEW';
export const PENDING = 'PENDING';
export const CONFIRMED = 'CONFIRMED';
export const FORGOTTEN = 'FORGOTTEN';
export const SBI_ACCOUNT = 'Mother SBI current';
// Confirmed from the BOI statement: NEFT credits say "PAYTM PAYMENTS SERVICES";
// the UPI credits use the same business UPI (poweracce).
export const PAYTM_BUSINESS = 'Paytm Payments Services';

export const HEADERS = ['Logged At', 'Date', 'Direction', 'Amount', 'Counterparty', 'Ref', 'Source',
  'Account', 'Status', 'Bucket', 'Category', 'Property', 'Notes', 'Suggested Bucket',
  'Suggested Category', 'Suggested Property', 'AI Confidence', 'AI Source', 'Accept', 'Hidden'];
export const RULE_HEADERS = ['Counterparty', 'Bucket', 'Category', 'Property', 'Trusted', 'Direction'];
export const STAGE_HEADERS = ['Batch', 'Stamp', 'Direction', 'Amount', 'Counterparty', 'Ref', 'Account', 'Source'];

export const NCOL = HEADERS.length;       // 19
export const STAGE_NCOL = STAGE_HEADERS.length; // 8

export const CAT_TAB = 'Categories';
export const CAT_HEADERS = ['Name', 'Active'];

export const ALLOWED_BUCKETS = ['Business', 'Personal', 'Internal', 'Deposit'];
export const ALLOWED_CATEGORIES = ['Electricity', 'Plumbing', 'Repairs', 'Groceries', 'Rent', 'Staff',
  'Chai and snacks', 'Cigarettes', 'Fuel', 'Medicine', 'Food out', 'Family support',
  'Self transfer', 'Deposit refund', 'Tenant rent', 'Reimbursement', 'Other'];

export const NON_TXN_PATTERNS = [/\bOTP\b/i, /one[- ]time/i, /don'?t share/i];

// Environment secrets. Absent => feature is disabled (a request is rejected or skipped).
export const APP_KEY = process.env.APP_KEY || '';
export const CRON_SECRET = process.env.CRON_SECRET || '';
export const SPREADSHEET_ID = process.env.SPREADSHEET_ID || '';
export const GOOGLE_SERVICE_ACCOUNT = process.env.GOOGLE_SERVICE_ACCOUNT || '';
export const GEMINI_KEY = process.env.GEMINI_KEY || '';
export const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
export const DEEPSEEK_KEY = process.env.DEEPSEEK_KEY || '';
export const TG_TOKEN = process.env.TG_TOKEN || '';
export const TG_CHAT = process.env.TG_CHAT || '';
export const MOM_PASSWORD = process.env.MOM_PASSWORD || '';

// Webhook secret: override with TG_WEBHOOK_SECRET, otherwise derived from
// APP_KEY so no extra secret has to be stored.
export const TG_WEBHOOK_SECRET = process.env.TG_WEBHOOK_SECRET ||
  (APP_KEY ? createHash('sha256').update(`tg:${APP_KEY}`).digest('hex') : '');
export const OWNER_CONTEXT = process.env.OWNER_CONTEXT || '';

// Conversational bot Q&A flag (hybrid mode, 18 Dec 2026). Default OFF:
// Telegram keeps confirmations, commands, digest and health alerts, while
// free-text Q&A is handled outside the bot. Set BOT_QA_ENABLED=true in
// Vercel env and redeploy to restore full bot Q&A. See AGENTS.md
// "Reverting the hybrid flag" — no code change is needed to revert.
export function envFlag(value) { return String(value || '').trim().toLowerCase() === 'true'; }
export const qaEnabled = envFlag;
export const BOT_QA_ENABLED = envFlag(process.env.BOT_QA_ENABLED);

// Background AI suggestions flag (18 Dec 2026). Default ON: categorisation
// suggestions are an essential, bounded job (once per open row lacking a
// suggestion, daily maintenance cron + /suggest). Set
// AI_SUGGEST_ENABLED=false in Vercel env to stop all suggestion LLM calls.
export const AI_SUGGEST_ENABLED = String(process.env.AI_SUGGEST_ENABLED || '').trim().toLowerCase() !== 'false';

// Automatic Telegram question texts (18 Dec 2026). Default OFF: no instant
// ingest ping, no morning button questions, no import questions. Manual
// /ask always works; health/security alerts and digest are separate paths.
// Set BOT_ASK_ENABLED=true in Vercel env + redeploy to restore the old
// Telegram workflow and disconnect any assistant enrichment layer.
export const BOT_ASK_ENABLED = envFlag(process.env.BOT_ASK_ENABLED);

// Dashboard pending-notify bridge (1 Jan 2027, lib/pending-notify.js).
// Default OFF. Set PENDING_NOTIFY_ENABLED=true + PENDING_NOTIFY_KEY
// (same value as the dashboard project's FINANCE_CAPTURE_TOKEN) in
// Vercel env and redeploy to fire the dashboard instant classify push
// after a PENDING insert, racing Telegram. PENDING_NOTIFY_URL is
// optional (dashboard endpoint default in lib/pending-notify.js).
// Rollback: PENDING_NOTIFY_ENABLED blank/false; capture and Telegram
// are untouched either way. Read at call time in lib/pending-notify.js.

// The AI prompt is built on demand so OWNER_CONTEXT can change without a redeploy.
export function suggestPrompt(categories = ALLOWED_CATEGORIES) {
  return `You suggest categories for personal and PG finance transactions.
${OWNER_CONTEXT}
Each item has: id, counterparty, amount, direction, the owner's notes, and payee history (past confirmed bucket/category counts and usual amount range) when available. Prefer the payee's established category unless notes clearly say otherwise.
Return ONLY a JSON object of the form {"items": [ ... ]}. Each element has:
"id" (same as input), "bucket" (one of: ${ALLOWED_BUCKETS.join(', ')}),
"category" (exactly one of: ${categories.join(', ')}; if none fit use Other and confidence unsure), "property" (unit number or empty string),
"confidence" ("high", "medium" or "unsure").
If unsure, set confidence to "unsure" and category to "Other". Never invent unit numbers.
Items:
`;
}
