/**
 * Profile Store — manages isolated Auto-Apply profiles.
 *
 * The "default" profile maps straight to the root workspace (.env, Chrome profiles,
 * applications.csv, sent-emails.csv) so existing CLI users lose zero state or logins.
 * Additional profiles live under profiles/<slug>/ with complete isolation.
 */
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PROFILES_DIR = path.join(ROOT_DIR, 'profiles');
const ACTIVE_PROFILE_FILE = path.join(ROOT_DIR, '.ui-active-profile');
const DEFAULT_META_FILE = path.join(ROOT_DIR, '.ui-default-meta.json');
const MASKED_SENTINEL = '••••••••';

const ENV_SECTIONS = [
  {
    header: '# --- Google login (used by the Naukri profile-refresh auto-login) ---',
    keys: ['GOOGLE_EMAIL', 'GOOGLE_PASSWORD'],
  },
  {
    header: '# --- Naukri ---',
    keys: ['NAUKRI_PROFILE_URL', 'RESUME_FILE'],
  },
  {
    header: '# --- Identity / contact ---',
    keys: ['NAME', 'EMAIL', 'PHONE', 'LOCATION'],
  },
  {
    header: '# --- Profile ---',
    keys: ['CURRENT_ROLE', 'COMPANY', 'EDUCATION', 'EDUCATION_START', 'EDUCATION_END', 'YEARS_EXPERIENCE', 'SKILLS', 'HIGHLIGHTS'],
  },
  {
    header: '# --- Job Search Preferences ---',
    keys: ['JOB_ROLES', 'JOB_LOCATIONS', 'JOB_EXPERIENCE'],
  },
  {
    header: '# --- Application answers ---',
    keys: ['NOTICE_PERIOD', 'CURRENT_CTC', 'EXPECTED_CTC', 'DOB', 'GENDER', 'WORK_AUTH'],
  },
  {
    header: '# --- Links ---',
    keys: ['GITHUB_URL', 'LINKEDIN_URL', 'PORTFOLIO_URL'],
  },
  {
    header: '# --- Optional: Gemini API key for answering unmatched application questions ---',
    keys: ['GEMINI_KEY', 'GEMINI_MODEL'],
  },
];

const ALL_KNOWN_KEYS = ENV_SECTIONS.flatMap((s) => s.keys);
const SECRET_KEYS = new Set(['GOOGLE_PASSWORD', 'GEMINI_KEY']);

const CHROME_SESSION_DIRS = {
  naukriRefresh: '.naukri-chrome-profile',
  naukriApply: '.naukri-apply-profile',
  wellfound: '.wellfound-chrome-profile',
  indeed: '.indeed-chrome-profile',
  gmail: '.gmail-chrome-profile',
  linkedin: '.linkedin-chrome-profile',
  whatsapp: '.whatsapp-chrome-profile',
};

function sanitizeSlug(raw) {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\ufeff/, '');
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

function cleanEnvValue(val) {
  return String(val == null ? '' : val).replace(/[\r\n]+/g, ' ').trim();
}

function serializeEnv(values, existingValues = {}) {
  const merged = { ...existingValues, ...values };
  const lines = [
    '# ============================================================',
    '#  Auto-Apply config (managed by Auto-Apply Workbench)',
    '# ============================================================',
    '',
  ];

  const written = new Set();
  for (const section of ENV_SECTIONS) {
    lines.push(section.header);
    for (const key of section.keys) {
      if (key === 'GEMINI_MODEL' && !merged[key]) continue;
      lines.push(`${key}=${cleanEnvValue(merged[key])}`);
      written.add(key);
    }
    lines.push('');
  }

  const extras = Object.keys(merged).filter((k) => !written.has(k) && /^[A-Z0-9_]+$/.test(k));
  if (extras.length) {
    lines.push('# --- Custom variables ---');
    for (const key of extras) {
      lines.push(`${key}=${cleanEnvValue(merged[key])}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function resolveProfilePaths(profileId) {
  if (!profileId || profileId === 'default') {
    return {
      id: 'default',
      isDefault: true,
      dataDir: ROOT_DIR,
      envFile: path.join(ROOT_DIR, '.env'),
      metaFile: DEFAULT_META_FILE,
    };
  }
  const clean = sanitizeSlug(profileId);
  if (!clean || clean === 'default') {
    throw new Error(`Invalid profile id: "${profileId}"`);
  }
  const dataDir = path.join(PROFILES_DIR, clean);
  return {
    id: clean,
    isDefault: false,
    dataDir,
    envFile: path.join(dataDir, '.env'),
    metaFile: path.join(dataDir, 'profile.meta.json'),
  };
}

function readMeta(metaFile, fallbackName) {
  try {
    if (fs.existsSync(metaFile)) {
      return JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    }
  } catch (e) {}
  return { displayName: fallbackName };
}

function getSessionStatus(dataDir) {
  const status = {};
  for (const [key, folder] of Object.entries(CHROME_SESSION_DIRS)) {
    const full = path.join(dataDir, folder);
    status[key] = fs.existsSync(full) && fs.readdirSync(full).length > 0;
  }
  return status;
}

function resolveResumeExists(dataDir, resumeFile) {
  if (!resumeFile) return { exists: false, resolvedPath: '' };
  const inDataDir = path.resolve(dataDir, resumeFile);
  if (path.isAbsolute(resumeFile)) {
    return { exists: fs.existsSync(resumeFile), resolvedPath: resumeFile };
  }
  if (fs.existsSync(inDataDir)) {
    return { exists: true, resolvedPath: inDataDir };
  }
  const inRoot = path.resolve(ROOT_DIR, resumeFile);
  return { exists: fs.existsSync(inRoot), resolvedPath: inRoot };
}

function maskEnvForClient(envMap) {
  const publicFields = {};
  for (const key of ALL_KNOWN_KEYS) {
    if (SECRET_KEYS.has(key)) continue;
    publicFields[key] = envMap[key] || '';
  }
  // Include any custom keys except secrets
  for (const [key, val] of Object.entries(envMap)) {
    if (!SECRET_KEYS.has(key) && !(key in publicFields)) {
      publicFields[key] = val;
    }
  }
  return {
    fields: publicFields,
    secrets: {
      hasGooglePassword: Boolean(envMap.GOOGLE_PASSWORD),
      googlePasswordMasked: envMap.GOOGLE_PASSWORD ? MASKED_SENTINEL : '',
      hasGeminiKey: Boolean(envMap.GEMINI_KEY),
      geminiKeyHint: envMap.GEMINI_KEY ? `••••${envMap.GEMINI_KEY.slice(-4)}` : '',
    },
  };
}

function computeCompleteness(envMap, dataDir) {
  const required = ['NAME', 'EMAIL', 'PHONE', 'LOCATION', 'CURRENT_ROLE', 'EDUCATION', 'SKILLS', 'NOTICE_PERIOD', 'CURRENT_CTC', 'EXPECTED_CTC'];
  const missing = required.filter((k) => !String(envMap[k] || '').trim());
  const resume = resolveResumeExists(dataDir, envMap.RESUME_FILE);
  if (!resume.exists) missing.push('RESUME_FILE');
  return {
    ready: missing.length === 0,
    missing,
    resumeExists: resume.exists,
    resumeFilename: envMap.RESUME_FILE ? path.basename(envMap.RESUME_FILE) : '',
  };
}

function validateProfileFields(fields) {
  const errors = {};
  const req = [
    ['NAME', 'Full name is required'],
    ['EMAIL', 'Contact email is required'],
    ['PHONE', 'Phone number is required'],
    ['LOCATION', 'Location is required'],
    ['CURRENT_ROLE', 'Current role or target title is required'],
    ['EDUCATION', 'Education details are required'],
    ['SKILLS', 'At least one technical skill is required'],
    ['NOTICE_PERIOD', 'Notice period is required'],
    ['CURRENT_CTC', 'Current CTC (in Lakhs/LPA) is required'],
    ['EXPECTED_CTC', 'Expected CTC (in Lakhs/LPA) is required'],
  ];
  for (const [k, msg] of req) {
    if (!String(fields[k] || '').trim()) errors[k] = msg;
  }

  for (const emailKey of ['EMAIL', 'GOOGLE_EMAIL']) {
    const val = String(fields[emailKey] || '').trim();
    if (val && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
      errors[emailKey] = 'Enter a valid email address';
    }
  }

  for (const ctcKey of ['CURRENT_CTC', 'EXPECTED_CTC']) {
    const val = String(fields[ctcKey] || '').trim();
    if (val) {
      const firstNum = Number(val.split('-')[0]);
      if (!/^[\d.\-]+$/.test(val) || Number.isNaN(firstNum) || firstNum >= 100) {
        errors[ctcKey] = 'Enter CTC in Lakhs (LPA), e.g. 0, 4.5, or 12-15 (not rupees)';
      }
    }
  }

  for (const urlKey of ['NAUKRI_PROFILE_URL', 'GITHUB_URL', 'LINKEDIN_URL', 'PORTFOLIO_URL']) {
    const val = String(fields[urlKey] || '').trim();
    if (val && !/^https?:\/\/.+/i.test(val)) {
      errors[urlKey] = 'URL must start with https:// or http://';
    }
  }

  return errors;
}

function getProfileSummary(profileId) {
  const paths = resolveProfilePaths(profileId);
  const envMap = parseEnvFile(paths.envFile);
  const meta = readMeta(paths.metaFile, paths.isDefault ? (envMap.NAME || 'Default Profile') : paths.id);
  const completeness = computeCompleteness(envMap, paths.dataDir);
  const sessions = getSessionStatus(paths.dataDir);
  return {
    id: paths.id,
    isDefault: paths.isDefault,
    displayName: meta.displayName || envMap.NAME || paths.id,
    email: envMap.EMAIL || '',
    currentRole: envMap.CURRENT_ROLE || '',
    dataDir: paths.dataDir,
    envFile: paths.envFile,
    hasEnvFile: fs.existsSync(paths.envFile),
    completeness,
    sessions,
  };
}

function listProfiles() {
  const list = [getProfileSummary('default')];
  if (fs.existsSync(PROFILES_DIR)) {
    for (const entry of fs.readdirSync(PROFILES_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const slug = sanitizeSlug(entry.name);
      if (!slug || slug === 'default') continue;
      list.push(getProfileSummary(slug));
    }
  }
  return list;
}

function getActiveProfileId() {
  try {
    if (fs.existsSync(ACTIVE_PROFILE_FILE)) {
      const saved = fs.readFileSync(ACTIVE_PROFILE_FILE, 'utf8').trim();
      if (saved === 'default' || fs.existsSync(path.join(PROFILES_DIR, saved))) {
        return saved;
      }
    }
  } catch (e) {}
  return 'default';
}

function setActiveProfileId(profileId) {
  const paths = resolveProfilePaths(profileId);
  if (!paths.isDefault && !fs.existsSync(paths.dataDir)) {
    throw new Error(`Profile "${profileId}" does not exist`);
  }
  fs.writeFileSync(ACTIVE_PROFILE_FILE, paths.id, 'utf8');
  return paths.id;
}

function getProfileDetail(profileId) {
  const paths = resolveProfilePaths(profileId);
  if (!paths.isDefault && !fs.existsSync(paths.dataDir)) {
    throw new Error(`Profile "${profileId}" not found`);
  }
  const envMap = parseEnvFile(paths.envFile);
  const masked = maskEnvForClient(envMap);
  const summary = getProfileSummary(paths.id);
  return {
    ...summary,
    ...masked,
    envPreview: serializeEnv(
      {
        ...envMap,
        GOOGLE_PASSWORD: envMap.GOOGLE_PASSWORD ? MASKED_SENTINEL : '',
        GEMINI_KEY: envMap.GEMINI_KEY ? MASKED_SENTINEL : '',
      },
      {}
    ),
  };
}

function createProfile({ displayName, id, fields = {}, secrets = {} }) {
  const slug = sanitizeSlug(id || displayName || fields.NAME);
  if (!slug || slug === 'default') {
    throw new Error('Choose a profile name with letters or numbers (cannot be "default")');
  }
  const paths = resolveProfilePaths(slug);
  if (fs.existsSync(paths.dataDir)) {
    throw new Error(`Profile "${slug}" already exists`);
  }

  const prepared = applyDefaults(fields);
  const errors = validateProfileFields(prepared);
  if (Object.keys(errors).length) {
    const err = new Error('Validation failed');
    err.validationErrors = errors;
    throw err;
  }

  fs.mkdirSync(paths.dataDir, { recursive: true });
  const envToWrite = { ...prepared };
  if (secrets.GOOGLE_PASSWORD && secrets.GOOGLE_PASSWORD !== MASKED_SENTINEL) {
    envToWrite.GOOGLE_PASSWORD = secrets.GOOGLE_PASSWORD;
  }
  if (secrets.GEMINI_KEY && secrets.GEMINI_KEY !== MASKED_SENTINEL) {
    envToWrite.GEMINI_KEY = secrets.GEMINI_KEY;
  }

  fs.writeFileSync(paths.envFile, serializeEnv(envToWrite), 'utf8');
  fs.writeFileSync(
    paths.metaFile,
    JSON.stringify({ displayName: (displayName || prepared.NAME || slug).trim(), createdAt: new Date().toISOString() }, null, 2),
    'utf8'
  );
  return getProfileDetail(slug);
}

function updateProfile(profileId, { displayName, fields = {}, secrets = {}, skipStrictValidation = false }) {
  const paths = resolveProfilePaths(profileId);
  if (!paths.isDefault && !fs.existsSync(paths.dataDir)) {
    throw new Error(`Profile "${profileId}" not found`);
  }
  const existingEnv = parseEnvFile(paths.envFile);
  const mergedFields = applyDefaults({ ...existingEnv, ...fields });

  if (!skipStrictValidation) {
    const errors = validateProfileFields(mergedFields);
    if (Object.keys(errors).length) {
      const err = new Error('Validation failed');
      err.validationErrors = errors;
      throw err;
    }
  }

  const nextEnv = { ...existingEnv, ...mergedFields };
  if (typeof secrets.GOOGLE_PASSWORD === 'string') {
    if (secrets.GOOGLE_PASSWORD === '') nextEnv.GOOGLE_PASSWORD = '';
    else if (secrets.GOOGLE_PASSWORD !== MASKED_SENTINEL) nextEnv.GOOGLE_PASSWORD = secrets.GOOGLE_PASSWORD;
  }
  if (typeof secrets.GEMINI_KEY === 'string') {
    if (secrets.GEMINI_KEY === '') nextEnv.GEMINI_KEY = '';
    else if (secrets.GEMINI_KEY !== MASKED_SENTINEL && !secrets.GEMINI_KEY.startsWith('••••')) {
      nextEnv.GEMINI_KEY = secrets.GEMINI_KEY;
    }
  }

  // Atomic write via temp file
  const tmpFile = `${paths.envFile}.tmp`;
  fs.writeFileSync(tmpFile, serializeEnv(nextEnv, existingEnv), 'utf8');
  fs.renameSync(tmpFile, paths.envFile);

  if (displayName) {
    const prevMeta = readMeta(paths.metaFile, paths.id);
    fs.writeFileSync(
      paths.metaFile,
      JSON.stringify({ ...prevMeta, displayName: displayName.trim(), updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
  }
  return getProfileDetail(paths.id);
}

function applyDefaults(fields) {
  const out = { ...fields };
  if (!out.NAUKRI_PROFILE_URL) out.NAUKRI_PROFILE_URL = 'https://www.naukri.com/mnjuser/profile';
  if (!out.WORK_AUTH) out.WORK_AUTH = 'Authorized to work in my country of residence.';
  if (!out.GENDER) out.GENDER = 'Prefer not to say';
  if (!out.GOOGLE_EMAIL && out.EMAIL) out.GOOGLE_EMAIL = out.EMAIL;
  if (!out.COMPANY && out.CURRENT_ROLE && out.CURRENT_ROLE.includes(' at ')) {
    out.COMPANY = (out.CURRENT_ROLE.split(' at ')[1] || '').split(' (')[0].trim();
  }
  return out;
}

function saveResumePdf(profileId, { filename, base64 }) {
  const paths = resolveProfilePaths(profileId);
  if (!paths.isDefault && !fs.existsSync(paths.dataDir)) {
    throw new Error(`Profile "${profileId}" not found`);
  }
  const cleanName = path.basename(String(filename || 'resume.pdf')).replace(/[^a-zA-Z0-9._ -]/g, '_');
  if (!cleanName.toLowerCase().endsWith('.pdf')) {
    throw new Error('Only PDF files (.pdf) are supported');
  }
  const payload = String(base64 || '').replace(/^data:application\/pdf;base64,/, '');
  const buf = Buffer.from(payload, 'base64');
  if (buf.length < 100 || buf.length > 15 * 1024 * 1024) {
    throw new Error('PDF file must be between 100 bytes and 15 MB');
  }
  if (buf.slice(0, 4).toString('ascii') !== '%PDF') {
    throw new Error('Uploaded file does not appear to be a valid PDF');
  }

  const dest = path.join(paths.dataDir, cleanName);
  fs.writeFileSync(dest, buf);

  // Also point RESUME_FILE to the uploaded file
  const existingEnv = parseEnvFile(paths.envFile);
  existingEnv.RESUME_FILE = cleanName;
  fs.writeFileSync(paths.envFile, serializeEnv(existingEnv), 'utf8');

  return { filename: cleanName, path: dest, sizeBytes: buf.length };
}

function deleteProfile(profileId) {
  const paths = resolveProfilePaths(profileId);
  if (paths.isDefault) {
    throw new Error('The default root profile cannot be deleted');
  }
  if (fs.existsSync(paths.dataDir)) {
    fs.rmSync(paths.dataDir, { recursive: true, force: true });
  }
  if (getActiveProfileId() === paths.id) {
    setActiveProfileId('default');
  }
  return { deleted: paths.id };
}

function buildEnvPreview(fields = {}, secrets = {}, existingEnv = {}) {
  const merged = applyDefaults({ ...existingEnv, ...fields });
  if (secrets.GOOGLE_PASSWORD && secrets.GOOGLE_PASSWORD !== MASKED_SENTINEL) {
    merged.GOOGLE_PASSWORD = MASKED_SENTINEL;
  } else if (existingEnv.GOOGLE_PASSWORD) {
    merged.GOOGLE_PASSWORD = MASKED_SENTINEL;
  }
  if (secrets.GEMINI_KEY && secrets.GEMINI_KEY !== MASKED_SENTINEL && !secrets.GEMINI_KEY.startsWith('••••')) {
    merged.GEMINI_KEY = MASKED_SENTINEL;
  } else if (existingEnv.GEMINI_KEY) {
    merged.GEMINI_KEY = MASKED_SENTINEL;
  }
  return serializeEnv(merged, {});
}

module.exports = {
  ROOT_DIR,
  PROFILES_DIR,
  CHROME_SESSION_DIRS,
  MASKED_SENTINEL,
  sanitizeSlug,
  parseEnvFile,
  serializeEnv,
  resolveProfilePaths,
  listProfiles,
  getProfileDetail,
  getActiveProfileId,
  setActiveProfileId,
  createProfile,
  updateProfile,
  deleteProfile,
  saveResumePdf,
  validateProfileFields,
  buildEnvPreview,
};
