/**
 * Pure recruiter contact & hiring-post extraction utilities.
 * Zero browser/DOM dependencies so both Node runners and unit tests share exact logic.
 */

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PHONE_RE = /(?<![\d+])(?:\+?\s?91[\s.-]*|0)?([6-9](?:[\s.-]?\d){9})(?![\d])/g;
const IGNORE_EMAIL_RE = /\.(png|jpe?g|gif|webp|svg)$|@(example|domain|email)\.com$|^(no-?reply|noreply)@/i;
const GLUED_EMAIL_SUFFIX_RE = /(\.(?:com|in|co\.in|co|net|org|io|ai|tech|biz|info))(?:call|contact|whatsapp|mobile|phone|or|and|mail|email|regards|thanks|apply|dm)$/i;

const DEFAULT_SKIP_WORDS = [
  'unpaid',
  'commission only',
  'internship fee',
  'registration fee',
  'training fee',
  'mlm',
  'telecaller',
];

const CITY_DEFS = [
  ['Bengaluru', 'bengaluru|bangalore|blr'],
  ['Hyderabad', 'hyderabad|secunderabad|hyd'],
  ['Pune', 'pune'],
  ['Mumbai', 'mumbai|navi mumbai|thane'],
  ['Delhi NCR', 'delhi|new delhi|noida|gurgaon|gurugram|ncr|faridabad|ghaziabad'],
  ['Chennai', 'chennai'],
  ['Kolkata', 'kolkata'],
  ['Ahmedabad', 'ahmedabad|gandhinagar'],
  ['Jaipur', 'jaipur'],
  ['Kochi', 'kochi|cochin'],
  ['Indore', 'indore'],
  ['Chandigarh', 'chandigarh|mohali'],
  ['Remote', 'remote|work from home|wfh'],
];

const CITY_MATCHERS = CITY_DEFS.map(([label, pat]) => [label, new RegExp(`\\b(?:${pat})\\b`, 'i')]);

function normalizeEmail(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(GLUED_EMAIL_SUFFIX_RE, '$1');
  if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) return '';
  if (IGNORE_EMAIL_RE.test(cleaned)) return '';
  return cleaned;
}

function extractEmails(text) {
  const out = new Set();
  for (const m of String(text || '').match(EMAIL_RE) || []) {
    const e = normalizeEmail(m);
    if (e) out.add(e);
  }
  return [...out];
}

function normalizePhone10(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits) && !/^(\d)\1{9}$/.test(digits)) {
    return digits;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    const tail = digits.slice(2);
    if (/^[6-9]\d{9}$/.test(tail) && !/^(\d)\1{9}$/.test(tail)) return tail;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    const tail = digits.slice(1);
    if (/^[6-9]\d{9}$/.test(tail) && !/^(\d)\1{9}$/.test(tail)) return tail;
  }
  return '';
}

function toWhatsAppPhone(phone) {
  const ten = normalizePhone10(phone);
  if (ten) return `91${ten}`;
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}

function extractIndianPhones(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(PHONE_RE)) {
    const ten = normalizePhone10(m[1]);
    if (ten) out.add(ten);
  }
  return [...out];
}

function isRole(r) {
  return (
    /\b(engineers?|developers?|scientists?|analysts?|architects?|designers?|leads?|interns?|specialists?|consultants?|managers?|testers?|qa|devops|sre|administrators?|programmers?|executives?|associates?)\b/i.test(
      r || ''
    ) && String(r).length <= 50
  );
}

function extractRole(text) {
  const m = String(text || '').match(
    /\bhiring\s*(?:for\s+)?(?:an?\s+)?(?:immediate\s+joiners?\s+for\s+)?([A-Za-z][A-Za-z .#+/&-]{2,45}?)(?=\s*(?:\(|\n|,|\||–|-\s|:|!|\bin\b|\bat\b|\bfor\b|\bwith\b|$))/i
  );
  if (!m) return '';
  const r = m[1].trim().replace(/\s+/g, ' ');
  return isRole(r) ? r : '';
}

function extractCity(text) {
  const found = CITY_MATCHERS.find(([, re]) => re.test(String(text || '')));
  return found ? found[0] : '';
}

function extractCompany(text) {
  const t = String(text || '');
  const m =
    t.match(/\bhiring\b[^.\n]{0,60}?\b(?:at|@|for|in)\s+([A-Z][A-Za-z0-9&.\-]+(?:\s+[A-Z][A-Za-z0-9&.\-]+){0,3})/) ||
    t.match(/\b([A-Z][A-Za-z0-9&.\-]+(?:\s+[A-Z][A-Za-z0-9&.\-]+){0,3})\s+is\s+hiring\b/);
  const c = m ? m[1].trim() : '';
  if (!c) return '';
  if (CITY_MATCHERS.some(([, re]) => re.test(c))) return '';
  if (/^(We|Our|The|Immediate|Urgent|Hiring|Freshers?)$/i.test(c)) return '';
  if (isRole(c)) return '';
  return c;
}

function isHiringPost(text) {
  const lower = String(text || '').toLowerCase();
  if (
    /#opentowork|open to work|i am looking for (?:a |an )?(?:job|opportunit|role)|i'm looking for (?:a |an )?(?:job|opportunit|role)|seeking (?:a |new )?(?:job|opportunit|role)|actively looking|please refer me|looking for referr?al|\bmy resume\b/.test(
      lower
    )
  ) {
    return false;
  }
  return /\bhiring\b|we are looking for|we're looking for|job opening|openings?\b|vacanc|requirement|immediate joiner|share (?:your )?(?:cv|resume|profile)|send (?:your )?(?:cv|resume|profile)|apply now|walk-?in|interested candidates|drop (?:your )?(?:cv|resume)/.test(
    lower
  );
}

function hasSkipWord(text, skipWords = DEFAULT_SKIP_WORDS) {
  const lower = String(text || '').toLowerCase();
  return skipWords.find((w) => w && lower.includes(String(w).toLowerCase())) || '';
}

function matchesTargetRoles(text, roles = []) {
  const cleanRoles = roles.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean);
  if (!cleanRoles.length) return true;
  const lower = String(text || '').toLowerCase();
  return cleanRoles.some((role) => {
    const words = role.split(/\s+/).filter((w) => w.length > 1);
    return words.length > 0 && words.every((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(lower));
  });
}

/**
 * Extracts normalized contact records from a single hiring post.
 * Returns [] if not a hiring post, contains skip words, or has neither email nor phone.
 */
function fromPost({ text, authorName = '', postUrl = '', searchCity = '', skipWords = DEFAULT_SKIP_WORDS, targetRoles = [] }) {
  if (!isHiringPost(text)) return [];
  if (hasSkipWord(text, skipWords)) return [];
  if (targetRoles.length && !matchesTargetRoles(text, targetRoles)) return [];

  const emails = extractEmails(text);
  const phones = extractIndianPhones(text);
  const count = Math.max(emails.length, phones.length);
  if (!count) return [];

  const role = extractRole(text);
  const company = extractCompany(text);
  const city = extractCity(text) || searchCity || '';
  const snippet = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 220);

  const base = {
    name: String(authorName || '').trim().slice(0, 80),
    role,
    company,
    city,
    postUrl: String(postUrl || '').trim(),
    snippet,
  };

  return Array.from({ length: count }, (_, idx) => {
    const phone = phones[idx] || '';
    return {
      ...base,
      email: emails[idx] || '',
      phone,
      waPhone: phone ? toWhatsAppPhone(phone) : '',
    };
  });
}

/**
 * Escapes leading spreadsheet formula triggers (=, +, -, @, tab, CR) and quotes RFC-4180 CSV cells.
 */
function sanitizeCsvCell(val) {
  let s = String(val == null ? '' : val).replace(/\s+/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

module.exports = {
  CITY_DEFS,
  DEFAULT_SKIP_WORDS,
  normalizeEmail,
  extractEmails,
  normalizePhone10,
  toWhatsAppPhone,
  extractIndianPhones,
  isRole,
  extractRole,
  extractCity,
  extractCompany,
  isHiringPost,
  hasSkipWord,
  matchesTargetRoles,
  fromPost,
  sanitizeCsvCell,
};
