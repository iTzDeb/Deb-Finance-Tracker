// Weekly finance SQL dump -> Google Drive folder. Runs as Deb, so storage
// quota is his, unlike a service account. This is a separate file in the
// same Apps Script project as the email forwarder (Code.gs); it is not
// part of the forwarder. Paste it into that project, set DUMP_FOLDER_ID
// below to the Finance Backups folder id, then run setupDumpTrigger()
// once. Muse, 23 Dec 2026; repo copy sanitised 28 Dec 2026.
//
// Sanitised repo copy: the live script has the real folder id in
// DUMP_FOLDER_ID. The id is deliberately not committed to this repo -
// replace the placeholder in Apps Script only. The only Script Property
// this file reads is FINANCE_APP_KEY (name only; value stays in Apps
// Script Project Settings, never in the repo).
const DUMP_FOLDER_ID = 'REPLACE_WITH_FINANCE_BACKUPS_FOLDER_ID';

function weeklyDumpToDrive() {
  const key = PropertiesService.getScriptProperties().getProperty('FINANCE_APP_KEY');
  const url = 'https://deb-finance.vercel.app/api/exec?action=dumpText&key='
    + encodeURIComponent(key);
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const data = JSON.parse(res.getContentText());
  if (!data.ok || !data.sql) throw new Error('dump fetch failed: ' + res.getContentText().slice(0, 200));
  const name = 'finance-dump-' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd') + '.sql';
  DriveApp.getFolderById(DUMP_FOLDER_ID).createFile(name, data.sql, MimeType.PLAIN_TEXT);
  Logger.log('saved ' + name + ' (' + data.sql.length + ' chars)');
}

function setupDumpTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'weeklyDumpToDrive')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('weeklyDumpToDrive').timeBased()
    .onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).inTimezone('Asia/Kolkata').create();
  Logger.log('weekly dump trigger set: Sunday 3am IST');
}
