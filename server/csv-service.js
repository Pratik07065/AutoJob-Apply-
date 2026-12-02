/**
 * CSV & Daily State Service — reads applications.csv, sent-emails.csv,
 * apply-state-*.json, and naukri-refresh.log for any profile dataDir.
 */
const fs = require('fs');
const path = require('path');

const DAILY_CAPS = {
  naukri: 20,
  wellfound: 50,
  indeed: 50,
  whatsapp: 15,
  'linkedin-scan': 40,
};

/**
 * RFC-4180 compliant CSV parser (handles UTF-8 BOM, escaped quotes, multiline cells).
 */
function parseCsv(text) {
  const clean = String(text || '').replace(/^\ufeff/, '');
  if (!clean.trim()) return { headers: [], rows: [] };

  const records = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) records.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) records.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) records.push(row);
  }

  if (records.length === 0) return { headers: [], rows: [] };
  const headers = records[0];
  const rows = records.slice(1).map((cols) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] != null ? cols[idx] : '';
    });
    return obj;
  });
  return { headers, rows };
}

function readCsvFile(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, headers: [], rows: [] };
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = parseCsv(raw);
  return { exists: true, headers: parsed.headers, rows: parsed.rows.reverse() };
}

function getDailyStats(dataDir) {
  const todayKey = new Date().toDateString();
  const stats = {};
  for (const [site, cap] of Object.entries(DAILY_CAPS)) {
    const stateFile = path.join(dataDir, `apply-state-${site}.json`);
    let count = 0;
    let date = todayKey;
    try {
      if (fs.existsSync(stateFile)) {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\ufeff/, ''));
        if (parsed.date === todayKey) {
          count = Number(parsed.count) || 0;
          date = parsed.date;
        }
      }
    } catch (e) {}
    stats[site] = { count, cap, date };
  }

  const refreshLog = path.join(dataDir, 'naukri-refresh.log');
  let lastRefresh = null;
  try {
    if (fs.existsSync(refreshLog)) {
      const lines = fs.readFileSync(refreshLog, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      if (lines.length) lastRefresh = lines[lines.length - 1];
    }
  } catch (e) {}

  const appsFile = path.join(dataDir, 'applications.csv');
  const emailsFile = path.join(dataDir, 'sent-emails.csv');
  const whatsappFile = path.join(dataDir, 'whatsapp-outreach.csv');
  const appsCount = fs.existsSync(appsFile) ? readCsvFile(appsFile).rows.length : 0;
  const emailsCount = fs.existsSync(emailsFile) ? readCsvFile(emailsFile).rows.length : 0;
  const whatsappCount = fs.existsSync(whatsappFile) ? readCsvFile(whatsappFile).rows.length : 0;

  return {
    daily: stats,
    lastRefresh,
    totals: { applications: appsCount, emails: emailsCount, whatsapp: whatsappCount },
  };
}

function getHistory(dataDir) {
  const applications = readCsvFile(path.join(dataDir, 'applications.csv'));
  const emails = readCsvFile(path.join(dataDir, 'sent-emails.csv'));
  const whatsapp = readCsvFile(path.join(dataDir, 'whatsapp-outreach.csv'));
  return { applications, emails, whatsapp };
}

module.exports = {
  DAILY_CAPS,
  parseCsv,
  readCsvFile,
  getDailyStats,
  getHistory,
};
