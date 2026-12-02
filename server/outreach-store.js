/**
 * Per-profile Recruiter Outreach Contact Store.
 * Stores contacts atomically inside each profile's dataDir (`outreach-contacts.json`)
 * and maintains per-profile daily cap counters (`apply-state-*.json`).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const csvService = require('./csv-service');
const extractor = require('../outreach-extractor');

const CONTACTS_FILENAME = 'outreach-contacts.json';
const MAX_DAILY_WA = 15;
const DEFAULT_DAILY_WA = 10;
const MAX_DAILY_SCAN = 40;
const DEFAULT_SCAN_TARGET = 20;
const FOLLOW_UP_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

const VALID_WA_STATUSES = new Set(['new', 'drafted', 'sent', 'replied', 'skipped', 'invalid']);
const VALID_EMAIL_STATUSES = new Set(['new', 'queued', 'sent', 'replied', 'skipped']);

function contactsFilePath(dataDir) {
  return path.join(dataDir, CONTACTS_FILENAME);
}

function readRawContacts(dataDir) {
  const file = contactsFilePath(dataDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function writeRawContacts(dataDir, contacts) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = contactsFilePath(dataDir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(contacts, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function createId() {
  return `ct_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function normalizeIncomingContact(raw = {}, source = 'manual') {
  const email = extractor.normalizeEmail(raw.email);
  const phone10 = extractor.normalizePhone10(raw.phone || raw.waPhone);
  const rawDigits = String(raw.phone || '').replace(/\D/g, '');
  const phone = phone10 || (rawDigits.length >= 10 && rawDigits.length <= 15 ? rawDigits : '');
  const waPhone = phone ? (phone10 ? `91${phone10}` : phone) : '';

  return {
    name: String(raw.name || '').trim().slice(0, 80),
    role: String(raw.role || '').trim().slice(0, 80),
    company: String(raw.company || '').trim().slice(0, 80),
    city: String(raw.city || '').trim().slice(0, 50),
    email,
    phone,
    waPhone,
    postUrl: String(raw.postUrl || '').trim().slice(0, 300),
    snippet: String(raw.snippet || '').trim().slice(0, 260),
    source: raw.source || source,
    notes: String(raw.notes || '').trim().slice(0, 300),
  };
}

function isFollowUpDue(contact, nowMs = Date.now()) {
  if (!contact?.phone) return false;
  if (!['sent', 'drafted'].includes(contact.waStatus)) return false;
  if (contact.followUpAt || !contact.waAt) return false;
  const ts = Date.parse(contact.waAt);
  return !Number.isNaN(ts) && nowMs - ts >= FOLLOW_UP_AFTER_MS;
}

function listContacts(dataDir, nowMs = Date.now()) {
  const raw = readRawContacts(dataDir);
  return raw
    .map((c) => ({ ...c, followUpDue: isFollowUpDue(c, nowMs) }))
    .sort((a, b) => Date.parse(b.foundAt || 0) - Date.parse(a.foundAt || 0));
}

function addContacts(dataDir, incomingList = [], source = 'linkedin-scan') {
  const contacts = readRawContacts(dataDir);
  let added = 0;
  let merged = 0;
  const addedRecords = [];

  for (const item of incomingList) {
    const clean = normalizeIncomingContact(item, source);
    if (!clean.email && !clean.phone) continue;

    const existing = contacts.find(
      (x) =>
        (clean.email && x.email && x.email === clean.email) ||
        (clean.phone && x.phone && (x.phone === clean.phone || x.waPhone === clean.waPhone))
    );

    if (existing) {
      let changed = false;
      for (const field of ['email', 'phone', 'waPhone', 'name', 'role', 'company', 'city', 'postUrl', 'snippet']) {
        if (!existing[field] && clean[field]) {
          existing[field] = clean[field];
          changed = true;
        }
      }
      if (changed) merged++;
      continue;
    }

    const rec = {
      id: createId(),
      ...clean,
      waStatus: 'new',
      emailStatus: 'new',
      waAt: null,
      emailAt: null,
      followUpAt: null,
      foundAt: new Date().toISOString(),
    };
    contacts.push(rec);
    addedRecords.push(rec);
    added++;
  }

  if (added > 0 || merged > 0) {
    writeRawContacts(dataDir, contacts);
  }
  return { added, merged, total: contacts.length, records: addedRecords };
}

function updateContact(dataDir, contactId, patch = {}) {
  const contacts = readRawContacts(dataDir);
  const idx = contacts.findIndex((c) => c.id === contactId);
  if (idx < 0) {
    const err = new Error(`Contact "${contactId}" not found`);
    err.statusCode = 404;
    throw err;
  }

  const target = { ...contacts[idx] };
  if (patch.waStatus != null) {
    if (!VALID_WA_STATUSES.has(patch.waStatus)) {
      throw new Error(`Invalid WhatsApp status: ${patch.waStatus}`);
    }
    target.waStatus = patch.waStatus;
    if (['drafted', 'sent'].includes(patch.waStatus) && !patch.waAt) {
      target.waAt = new Date().toISOString();
    }
  }
  if (patch.emailStatus != null) {
    if (!VALID_EMAIL_STATUSES.has(patch.emailStatus)) {
      throw new Error(`Invalid email status: ${patch.emailStatus}`);
    }
    target.emailStatus = patch.emailStatus;
    if (['queued', 'sent'].includes(patch.emailStatus) && !patch.emailAt) {
      target.emailAt = new Date().toISOString();
    }
  }
  if ('followUpAt' in patch) target.followUpAt = patch.followUpAt || null;
  if ('waAt' in patch && patch.waAt) target.waAt = patch.waAt;
  if ('notes' in patch) target.notes = String(patch.notes || '').trim().slice(0, 300);
  for (const f of ['name', 'role', 'company', 'city']) {
    if (typeof patch[f] === 'string') target[f] = patch[f].trim().slice(0, 80);
  }

  contacts[idx] = target;
  writeRawContacts(dataDir, contacts);
  return { ...target, followUpDue: isFollowUpDue(target) };
}

function deleteContact(dataDir, contactId) {
  const contacts = readRawContacts(dataDir);
  const next = contacts.filter((c) => c.id !== contactId);
  if (next.length === contacts.length) {
    const err = new Error(`Contact "${contactId}" not found`);
    err.statusCode = 404;
    throw err;
  }
  writeRawContacts(dataDir, next);
  return { deleted: true, id: contactId, total: next.length };
}

function importContactsCsv(dataDir, csvText) {
  const parsed = csvService.parseCsv(csvText);
  if (!parsed.headers.length) {
    throw new Error('CSV is empty or missing a header row');
  }
  const lowerHeaders = parsed.headers.map((h) => h.trim().toLowerCase());
  const findCol = (...terms) => parsed.headers[lowerHeaders.findIndex((h) => terms.some((t) => h.includes(t)))] || null;

  const colName = findCol('name', 'recruiter', 'hr');
  const colPhone = findCol('phone', 'mobile', 'whatsapp', 'number');
  const colEmail = findCol('email', 'mail');
  const colRole = findCol('role', 'title', 'position');
  const colCompany = findCol('company', 'org');
  const colCity = findCol('city', 'location');

  if (!colPhone && !colEmail) {
    throw new Error('CSV must include a phone or email column');
  }

  const candidates = parsed.rows.map((row) => ({
    name: colName ? row[colName] : '',
    phone: colPhone ? row[colPhone] : '',
    email: colEmail ? row[colEmail] : '',
    role: colRole ? row[colRole] : '',
    company: colCompany ? row[colCompany] : '',
    city: colCity ? row[colCity] : '',
    snippet: 'Imported from CSV',
  }));

  return addContacts(dataDir, candidates, 'csv');
}

function exportContactsCsv(dataDir) {
  const rows = listContacts(dataDir);
  const header = ['Name', 'Role', 'Company', 'City', 'Phone', 'WhatsApp Status', 'Email', 'Email Status', 'Post URL', 'Found At'];
  const lines = [
    '\ufeff' + header.map(extractor.sanitizeCsvCell).join(','),
    ...rows.map((c) =>
      [c.name, c.role, c.company, c.city, c.phone, c.waStatus, c.email, c.emailStatus, c.postUrl, c.foundAt]
        .map(extractor.sanitizeCsvCell)
        .join(',')
    ),
  ];
  return lines.join('\n') + '\n';
}

function dailyStatePath(dataDir, key) {
  return path.join(dataDir, `apply-state-${key}.json`);
}

function readDailyCounter(dataDir, key) {
  const today = new Date().toDateString();
  const file = dailyStatePath(dataDir, key);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
      if (parsed.date === today) return { date: today, count: Math.max(0, Number(parsed.count) || 0) };
    }
  } catch (e) {}
  return { date: today, count: 0 };
}

function bumpDailyCounter(dataDir, key, delta = 1) {
  const current = readDailyCounter(dataDir, key);
  const next = { date: current.date, count: Math.max(0, current.count + delta) };
  fs.mkdirSync(dataDir, { recursive: true });
  const file = dailyStatePath(dataDir, key);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next), 'utf8');
  fs.renameSync(tmp, file);
  return next;
}

function clampDailyWaLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_DAILY_WA;
  return Math.min(MAX_DAILY_WA, Math.floor(n));
}

module.exports = {
  CONTACTS_FILENAME,
  MAX_DAILY_WA,
  DEFAULT_DAILY_WA,
  MAX_DAILY_SCAN,
  DEFAULT_SCAN_TARGET,
  FOLLOW_UP_AFTER_MS,
  listContacts,
  addContacts,
  updateContact,
  deleteContact,
  importContactsCsv,
  exportContactsCsv,
  readDailyCounter,
  bumpDailyCounter,
  clampDailyWaLimit,
};
