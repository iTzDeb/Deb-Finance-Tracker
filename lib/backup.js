// Nightly Sheet mirror + weekly SQL dump to Telegram. Zero owner input.
// Muse, 23 Dec 2026.
import { dbReadRange } from './db-sheet.js';
import { mirrorWriteBlock, mirrorClear, colLetter } from './sheet.js';
import { query, useDb } from './db.js';
import { TG_TOKEN, TG_CHAT, GOOGLE_SERVICE_ACCOUNT } from './config.js';
import { GoogleAuth } from 'google-auth-library';
const BACKUP_FOLDER = process.env.BACKUP_DRIVE_FOLDER_ID || '1-pdNbRaa9qGFjnLPYlYrnd9F9FncuH3r';
import { sendTelegramNotice } from './notify.js';

const TABS = [['Transactions',20],['Rules',7],['Categories',2],
  ['BotQuestions',11],['BotLog',7],['BotState',2],['Staging',8]];

export async function mirrorToSheet() {
  if (!useDb()) return { skipped: 'sheet mode' };
  const out = {};
  for (const [tab, ncol] of TABS) {
    const rows = await dbReadRange(tab, null, 1, ncol);
    await mirrorClear(tab, `'${tab}'!A1:${colLetter(ncol)}5000`);
    for (let i = 0; i < rows.length; i += 500)
      await mirrorWriteBlock(tab, i + 1, 1, rows.slice(i, i + 500));
    out[tab] = rows.length - 1;
  }
  return out;
}

const esc = v => v === null || v === undefined ? 'null'
  : typeof v === 'number' || typeof v === 'boolean' ? String(v)
  : "'" + String(v instanceof Date ? v.toISOString() : v).replace(/'/g, "''") + "'";

export async function sqlDump() {
  const tables = ['transactions','rules','categories','bot_questions','bot_log','bot_state','staging'];
  let sql = '-- Deb Finance dump ' + new Date().toISOString() + '\n';
  for (const t of tables) {
    const rows = await query(`select * from finance.${t}`);
    sql += `\n-- finance.${t} (${rows.length} rows)\n`;
    for (const r of rows) {
      const cols = Object.keys(r);
      sql += `insert into finance.${t} (${cols.join(',')}) values (${cols.map(c => esc(r[c])).join(',')});\n`;
    }
  }
  return sql;
}

export async function sendDumpTelegram() {
  const sql = await sqlDump();
  const name = 'finance-dump-' + new Date().toISOString().slice(0,10) + '.sql';
  const form = new FormData();
  form.append('chat_id', TG_CHAT);
  form.append('caption', 'Weekly finance SQL dump (' + Math.round(sql.length/1024) + ' KB)');
  form.append('document', new Blob([sql], { type: 'text/plain' }), name);
  const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendDocument`,
    { method: 'POST', body: form });
  if (!res.ok) throw new Error('telegram dump ' + res.status);
  return { bytes: sql.length };
}

export async function uploadDumpDrive() {
  const sql = await sqlDump();
  const name = 'finance-dump-' + new Date().toISOString().slice(0,10) + '.sql';
  const auth = new GoogleAuth({ credentials: JSON.parse(GOOGLE_SERVICE_ACCOUNT),
    scopes: ['https://www.googleapis.com/auth/drive.file'] });
  const client = await auth.getClient();
  const boundary = 'deb-finance-dump';
  const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
    + JSON.stringify({ name, parents: [BACKUP_FOLDER] })
    + '\r\n--' + boundary + '\r\nContent-Type: text/plain\r\n\r\n' + sql
    + '\r\n--' + boundary + '--';
  const res = await client.request({
    url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size',
    method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
    data: body });
  return { id: res.data.id, name: res.data.name, bytes: sql.length };
}

export async function runBackup() {
  try {
    const mirror = await mirrorToSheet();
    const istDay = new Date(Date.now() + 5.5*3600e3).getUTCDay();
    const dump = istDay === 0 ? await uploadDumpDrive() : { skipped: 'not Sunday IST' };
    return { mirror, dump };
  } catch (err) {
    await sendTelegramNotice({ token: TG_TOKEN, chat: TG_CHAT,
      text: '⚠️ Finance backup failed: ' + err.message }).catch(() => {});
    throw err;
  }
}
