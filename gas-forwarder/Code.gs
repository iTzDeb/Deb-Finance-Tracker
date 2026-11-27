/**
 * ============================================================================
 * DEB FINANCE TRACKER - APPS SCRIPT FORWARDER (the only Apps Script left)
 * ============================================================================
 *
 * WHAT THIS FILE IS
 *   One job: find new Kotak transaction alert emails in Gmail and POST them to
 *   the Vercel backend at https://deb-finance.vercel.app/api/exec
 *   (action "ingest"). The backend parses them, dedups by bank reference (ref)
 *   and writes them to the Google Sheet. No other Apps Script logic is needed.
 *
 * WHAT THIS REPLACES (delete the other four files in the same project)
 *   code.gs (674 lines), api.gs, import.gs, api_history.gs, untitled.gs
 *   That old project ran these triggers:
 *     - ingestGmail        every hour
 *     - syncRows           every 10 minutes
 *     - suggestOpenRows    daily at 23:00
 *     - sendDigest         daily at 09:00 and 19:00
 *   sendDigest is where the weird Telegram messages come from: it calls
 *   api.telegram.org/sendMessage with the Script Properties TG_TOKEN and
 *   TG_CHAT (the same bot and chat as the new Vercel bot), sending
 *   "Finance digest ... Open AppSheet." whenever the old sheet has PENDING or
 *   NEEDS REVIEW rows. syncRows/ingestGmail also keep rewriting the sheet with
 *   the old 19-column schema. Both stop as soon as these triggers are removed.
 *
 * SETUP ORDER (do not skip, do not reorder)
 *   1. Open the Apps Script project (script.google.com) bound to your Gmail.
 *   2. Paste this whole file over Code.gs.
 *   3. Delete api.gs, import.gs, api_history.gs and untitled.gs.
 *   4. Project Settings > Script properties: add FINANCE_APP_KEY (required)
 *      and, if you want to change them, the other FINANCE_* properties below.
 *   5. Run cleanupLegacy()  -> deletes ALL old triggers + old secrets.
 *   6. Run setup()          -> creates the single forwardNewMail trigger.
 *   7. Run forwardNewMail() once, then check LAST_RESULT (or Executions).
 *   8. Optional: run repairTelegram() so a stale Telegram webhook points at
 *      https://deb-finance.vercel.app/api/telegram instead of the old GAS URL.
 *
 * SCRIPT PROPERTIES (Project Settings > Script properties)
 *   FINANCE_APP_KEY      REQUIRED. The same APP_KEY as the Vercel project.
 *   FINANCE_WEB_APP_URL  default https://deb-finance.vercel.app/api/exec
 *   FINANCE_GMAIL_QUERY  default:
 *                        from:(alerts@kotak.com OR no-reply@kotak.com) newer_than:7d
 *   FINANCE_POLL_MINUTES default 10. Effective value is clamped to one of
 *                        5, 10, 15 or 30 (Gmail trigger granularity).
 *   FINANCE_LABEL        default FinanceForwarded. Emails whose thread carries
 *                        this label are never forwarded twice.
 *
 * FUNCTIONS (run them from the Apps Script editor)
 *   cleanupLegacy()   one-time: deletes ALL project triggers and the legacy
 *                     properties SMS_KEY, TG_TOKEN, TG_CHAT, GEMINI_KEY,
 *                     GEMINI_MODEL, DEEPSEEK_KEY. Never touches the spreadsheet.
 *   setup()           validates config, creates FINANCE_LABEL, deletes old
 *                     forwardNewMail triggers and creates exactly one.
 *   forwardNewMail()  the triggered job. Forwards at most 20 messages per run
 *                     in batches of at most 10, marks messages read and adds
 *                     the label ONLY after the backend answers HTTP 200 and
 *                     {"ok":true}. On any failure the messages stay untouched
 *                     and are retried on the next run.
 *   previewNewMail()  dry run: logs how many messages would be forwarded.
 *   repairTelegram()  calls the backend botSetup action so the Telegram webhook
 *                     points at Vercel (use if the bot is still silent/stale).
 *   diagnose()        logs config (never the key), label, triggers and
 *                     LAST_RUN / LAST_RESULT.
 *
 * SAFETY
 *   - Re-sending is safe: the backend dedups by bank ref, so a retried batch
 *     cannot double-log a transaction.
 *   - This file has NO doGet/doPost, NO SpreadsheetApp, NO sheet writes and
 *     NO Telegram send code. Do not add them back.
 *   - The script key comes from Script Properties only and is never logged.
 *     Forwards send it in the POST body, not in the URL. repairTelegram() is a
 *     one-time call that carries the key in its query string, so the script
 *     logs the origin and response but never the full URL.
 * ============================================================================
 */

var DEFAULT_WEB_APP_URL = 'https://deb-finance.vercel.app/api/exec';
var DEFAULT_GMAIL_QUERY = 'from:(alerts@kotak.com OR no-reply@kotak.com) newer_than:7d';
var DEFAULT_POLL_MINUTES = 10;
var DEFAULT_LABEL = 'FinanceForwarded';
var ALLOWED_POLL_MINUTES = [5, 10, 15, 30];
var MAX_FORWARD_PER_RUN = 20;
var FORWARD_BATCH_SIZE = 10;
var SEARCH_THREAD_LIMIT = 50;
var LEGACY_PROPERTIES = ['SMS_KEY', 'TG_TOKEN', 'TG_CHAT', 'GEMINI_KEY', 'GEMINI_MODEL', 'DEEPSEEK_KEY'];
var TRIGGER_HANDLER = 'forwardNewMail';

// ---------- Config helpers (Script Properties only, never hardcoded) ----------

function scriptProps_() {
  return PropertiesService.getScriptProperties();
}

function prop_(name, fallback) {
  var value = scriptProps_().getProperty(name);
  if (value === null || value === undefined) return fallback;
  var text = String(value).trim();
  return text === '' ? fallback : text;
}

function webAppUrl_() { return prop_('FINANCE_WEB_APP_URL', DEFAULT_WEB_APP_URL); }
function gmailQuery_() { return prop_('FINANCE_GMAIL_QUERY', DEFAULT_GMAIL_QUERY); }
function labelName_() { return prop_('FINANCE_LABEL', DEFAULT_LABEL); }

// Nearest allowed interval: 5, 10, 15 or 30 minutes.
function pollMinutes_() {
  var raw = parseInt(prop_('FINANCE_POLL_MINUTES', String(DEFAULT_POLL_MINUTES)), 10);
  if (!isFinite(raw)) return DEFAULT_POLL_MINUTES;
  var best = ALLOWED_POLL_MINUTES[0];
  var bestGap = Math.abs(raw - best);
  for (var i = 1; i < ALLOWED_POLL_MINUTES.length; i++) {
    var gap = Math.abs(raw - ALLOWED_POLL_MINUTES[i]);
    if (gap < bestGap) {
      best = ALLOWED_POLL_MINUTES[i];
      bestGap = gap;
    }
  }
  return best;
}

function validWebUrl_(url) { return /^https?:\/\/[^\s]+$/i.test(String(url || '')); }

// https://host/path/api/exec -> https://host/path
function originOf_(url) {
  return String(url || '').replace(/\/+$/, '').replace(/\/api\/exec$/i, '');
}

function truncate_(value, max) {
  var text = value === null || value === undefined ? '' : String(value);
  return text.length > max ? text.slice(0, max) + '...' : text;
}

function triggerHandler_(trigger) {
  if (trigger && typeof trigger.getHandlerFunction === 'function') {
    return String(trigger.getHandlerFunction());
  }
  return String(trigger);
}

// ---------- Gmail label helpers ----------

function findLabel_(name) {
  return GmailApp.getUserLabelByName(name) || null;
}

function ensureLabel_(name) {
  return findLabel_(name) || GmailApp.createLabel(name);
}

function labelNameOf_(label) {
  return label && typeof label.getName === 'function' ? label.getName() : String(label);
}

// Gmail labels live on threads, so a labelled message means a labelled thread.
function threadHasLabel_(thread, name) {
  var labels = thread && typeof thread.getLabels === 'function' ? thread.getLabels() : [];
  for (var i = 0; i < labels.length; i++) {
    if (labelNameOf_(labels[i]) === name) return true;
  }
  return false;
}

// Newest-first search; skip threads that already carry the label. A thread is
// kept whole (all its messages in the same batch) so no message is stranded
// behind a label on the next run.
function collectCandidates_(existingLabelName) {
  var threads = GmailApp.search(gmailQuery_(), 0, SEARCH_THREAD_LIMIT) || [];
  var candidates = [];
  for (var i = 0; i < threads.length && candidates.length < MAX_FORWARD_PER_RUN; i++) {
    var thread = threads[i];
    if (threadHasLabel_(thread, existingLabelName)) continue;
    var messages = thread.getMessages() || [];
    if (!messages.length) continue;
    if (candidates.length + messages.length > MAX_FORWARD_PER_RUN) continue;
    for (var j = 0; j < messages.length; j++) {
      candidates.push({ thread: thread, message: messages[j] });
    }
  }
  return candidates;
}

function recordRun_(props, runAt, result) {
  props.setProperty('LAST_RUN', runAt);
  props.setProperty('LAST_RESULT', truncate_(result, 500));
}

// ---------- The triggered job ----------

function forwardNewMail() {
  var props = scriptProps_();
  var runAt = new Date().toISOString();
  var key = prop_('FINANCE_APP_KEY', '');
  if (!key) {
    recordRun_(props, runAt, 'skipped: FINANCE_APP_KEY is not set');
    Logger.log('forwardNewMail: FINANCE_APP_KEY is not set. Add it in Project Settings > Script properties, then run setup().');
    return;
  }

  var url = webAppUrl_();
  if (!validWebUrl_(url)) {
    recordRun_(props, runAt, 'skipped: FINANCE_WEB_APP_URL is invalid');
    Logger.log('forwardNewMail: FINANCE_WEB_APP_URL is invalid: ' + url);
    return;
  }

  var label = ensureLabel_(labelName_());
  var candidates = collectCandidates_(labelName_());
  if (!candidates.length) {
    recordRun_(props, runAt, 'ok: 0 new messages');
    Logger.log('forwardNewMail: no new Kotak messages to forward.');
    return;
  }

  var forwarded = 0;
  var added = 0;
  var failure = '';

  for (var start = 0; start < candidates.length; start += FORWARD_BATCH_SIZE) {
    var batch = candidates.slice(start, start + FORWARD_BATCH_SIZE);
    var payloadMessages = [];
    for (var b = 0; b < batch.length; b++) {
      payloadMessages.push({
        subject: batch[b].message.getSubject(),
        body: batch[b].message.getPlainBody()
      });
    }

    // The key travels in the JSON body, never in the URL or the logs.
    var response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ key: key, action: 'ingest', messages: payloadMessages }),
      muteHttpExceptions: true
    });

    var code = response.getResponseCode();
    var bodyText = String(response.getContentText() || '');
    var data = null;
    try { data = JSON.parse(bodyText); } catch (ignore) { data = null; }

    // Success is HTTP 200 AND a JSON body with ok:true. Anything else leaves
    // the messages unread and unlabelled so the next run retries them.
    if (code !== 200 || !data || data.ok !== true) {
      failure = 'HTTP ' + code + ' ' + truncate_(bodyText, 300);
      Logger.log('forwardNewMail: batch ' + (Math.floor(start / FORWARD_BATCH_SIZE) + 1) +
        ' failed: ' + failure);
      break;
    }

    for (var m = 0; m < batch.length; m++) batch[m].message.markRead();

    var labelledThreads = [];
    for (var t = 0; t < batch.length; t++) {
      var thread = batch[t].thread;
      if (labelledThreads.indexOf(thread) === -1) {
        thread.addLabel(label);
        labelledThreads.push(thread);
      }
    }

    forwarded += batch.length;
    if (typeof data.added === 'number') added += data.added;
  }

  var result = failure
    ? 'failed after forwarded=' + forwarded + ': ' + failure
    : 'ok: forwarded=' + forwarded + ' added=' + added;
  recordRun_(props, runAt, result);
  Logger.log('forwardNewMail: ' + result);
}

// ---------- One-time housekeeping ----------

function cleanupLegacy() {
  var props = scriptProps_();
  var triggers = ScriptApp.getProjectTriggers() || [];
  var handlers = [];
  for (var i = 0; i < triggers.length; i++) {
    var handler = triggerHandler_(triggers[i]);
    handlers.push(handler);
    Logger.log('cleanupLegacy: deleting trigger for handler "' + handler + '"');
    ScriptApp.deleteTrigger(triggers[i]);
  }
  Logger.log('cleanupLegacy: deleted ' + triggers.length + ' trigger(s). Handlers were: ' +
    (handlers.length ? handlers.join(', ') : '(none)'));

  var removed = [];
  for (var j = 0; j < LEGACY_PROPERTIES.length; j++) {
    var name = LEGACY_PROPERTIES[j];
    if (name.indexOf('FINANCE_') === 0) continue; // never touch FINANCE_* config
    if (props.getProperty(name) !== null) {
      props.deleteProperty(name);
      removed.push(name);
    }
  }
  Logger.log('cleanupLegacy: removed legacy Script Properties: ' +
    (removed.length ? removed.join(', ') : '(none present)'));
  Logger.log('cleanupLegacy: spreadsheet untouched. Old triggers and the Telegram digest sender are gone. Run setup() next.');
}

function setup() {
  var url = webAppUrl_();
  var key = prop_('FINANCE_APP_KEY', '');
  if (!validWebUrl_(url)) {
    Logger.log('setup: FINANCE_WEB_APP_URL is invalid: ' + url);
    Logger.log('setup: fix it under Project Settings > Script properties (example: ' + DEFAULT_WEB_APP_URL + ').');
    return false;
  }
  if (!key) {
    Logger.log('setup: FINANCE_APP_KEY is not set. Add it under Project Settings > Script properties, then run setup() again.');
    return false;
  }

  var labelName = labelName_();
  ensureLabel_(labelName);

  var deleted = 0;
  var triggers = ScriptApp.getProjectTriggers() || [];
  for (var i = 0; i < triggers.length; i++) {
    if (triggerHandler_(triggers[i]) === TRIGGER_HANDLER) {
      ScriptApp.deleteTrigger(triggers[i]);
      deleted++;
    }
  }

  var minutes = pollMinutes_();
  ScriptApp.newTrigger(TRIGGER_HANDLER).timeBased().everyMinutes(minutes).create();

  Logger.log('setup: label "' + labelName + '" ready. Deleted ' + deleted + ' existing ' + TRIGGER_HANDLER + ' trigger(s).');
  Logger.log('setup: created one time-driven ' + TRIGGER_HANDLER + ' trigger every ' + minutes + ' minute(s).');
  Logger.log('setup: done. Next: run forwardNewMail() once, then check LAST_RESULT.');
  return true;
}

// ---------- Repair / diagnostics ----------

function repairTelegram() {
  var url = webAppUrl_();
  var key = prop_('FINANCE_APP_KEY', '');
  if (!validWebUrl_(url)) {
    Logger.log('repairTelegram: FINANCE_WEB_APP_URL is invalid.');
    return;
  }
  if (!key) {
    Logger.log('repairTelegram: FINANCE_APP_KEY is not set. Add it first.');
    return;
  }

  var origin = originOf_(url);
  var endpoint = origin + '/api/exec?key=' + encodeURIComponent(key) +
    '&action=botSetup&url=' + encodeURIComponent(origin);
  Logger.log('repairTelegram: asking ' + origin + '/api/exec to set the Telegram webhook (key not logged).');
  var response = UrlFetchApp.fetch(endpoint, { method: 'get', muteHttpExceptions: true });
  Logger.log('repairTelegram: HTTP ' + response.getResponseCode() + ' ' +
    truncate_(response.getContentText(), 400));
}

function diagnose() {
  var props = scriptProps_();
  var url = webAppUrl_();
  var key = prop_('FINANCE_APP_KEY', '');
  Logger.log('diagnose: web app URL = ' + url);
  Logger.log('diagnose: FINANCE_APP_KEY = ' + (key ? 'set (' + key.length + ' chars)' : 'MISSING'));
  Logger.log('diagnose: Gmail query = ' + gmailQuery_());
  Logger.log('diagnose: label = ' + labelName_());
  Logger.log('diagnose: poll minutes (effective) = ' + pollMinutes_());
  Logger.log('diagnose: LAST_RUN = ' + (props.getProperty('LAST_RUN') || '(never)'));
  Logger.log('diagnose: LAST_RESULT = ' + (props.getProperty('LAST_RESULT') || '(never)'));

  var triggers = ScriptApp.getProjectTriggers() || [];
  Logger.log('diagnose: triggers = ' + triggers.length);
  for (var i = 0; i < triggers.length; i++) {
    Logger.log('diagnose: trigger ' + (i + 1) + ' handler = ' + triggerHandler_(triggers[i]));
  }
}

function previewNewMail() {
  var labelName = labelName_();
  var existing = findLabel_(labelName);
  var candidates = collectCandidates_(labelName);
  Logger.log('previewNewMail: ' + candidates.length + ' message(s) would be forwarded (max ' +
    MAX_FORWARD_PER_RUN + ' per run).');
  Logger.log('previewNewMail: label "' + labelName + '" is ' +
    (existing ? 'present' : 'missing (setup() or a real run creates it)') + '.');
  for (var i = 0; i < candidates.length; i++) {
    Logger.log('previewNewMail: would send #' + (i + 1) + ' "' +
      truncate_(candidates[i].message.getSubject(), 120) + '"');
  }
  Logger.log('previewNewMail: nothing sent, nothing marked read, no label applied.');
}
