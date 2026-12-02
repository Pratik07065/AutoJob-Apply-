/**
 * Loads all personal data + credentials from .env so nothing sensitive lives in code.
 * Tiny hand-rolled parser — no dependency needed for a flat KEY=value file.
 */
const fs = require('fs');
const path = require('path');
const { extractResumeText } = require('./resume-context');

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const DATA_DIR = process.env.AA_DATA_DIR ? path.resolve(process.env.AA_DATA_DIR) : __dirname;
const ENV_FILE = process.env.AA_ENV_FILE ? path.resolve(process.env.AA_ENV_FILE) : path.join(__dirname, '.env');
const E = loadEnv(ENV_FILE);
const g = (k, d = '') => (E[k] != null && E[k] !== '' ? E[k] : (process.env[k] || d));

if (!g('NAME') || !g('EMAIL')) {
  console.warn('[config] .env missing or empty — copy .env.example to .env and fill it in.');
}

const rawResumeFile = g('RESUME_FILE', 'Ankit Baghel.pdf');
const resumeInDataDir = path.resolve(DATA_DIR, rawResumeFile);
const resumePath = path.isAbsolute(rawResumeFile)
  ? rawResumeFile
  : (fs.existsSync(resumeInDataDir) ? resumeInDataDir : path.resolve(__dirname, rawResumeFile));

const rawCompany = g('COMPANY');
const parsedCompany = rawCompany && !/^n\/?a$/i.test(rawCompany)
  ? rawCompany
  : (g('CURRENT_ROLE').split(' at ')[1] || '').split(' (')[0].trim();

const education = g('EDUCATION');
const educationStart = g('EDUCATION_START');
const educationEnd = g('EDUCATION_END');
const educationFull = [
  education,
  educationStart || educationEnd ? `(${educationStart || '?'} - ${educationEnd || '?'})` : '',
].filter(Boolean).join(' ');

const CV = {
  name: g('NAME'),
  email: g('EMAIL'),
  phone: g('PHONE'),
  location: g('LOCATION'),
  currentRole: g('CURRENT_ROLE'),
  company: parsedCompany,
  education,
  educationStart,
  educationEnd,
  educationFull,
  yearsOfExperience: g('YEARS_EXPERIENCE'),
  yearsNumber: (() => {
    const raw = g('YEARS_EXPERIENCE', '1');
    const mYears = raw.match(/(\d+)\s*(?:\+?\s*years?|yrs?)/i);
    const mMonths = raw.match(/(\d+)\s*(?:months?|mos?)/i);
    const yrs = mYears ? parseInt(mYears[1], 10) : 0;
    const mos = mMonths ? parseInt(mMonths[1], 10) : 0;
    const total = yrs + (mos >= 6 ? 1 : 0);
    return String(total > 0 ? total : 0);
  })(), // numeric-only chatbot fields (e.g. 11 months -> 1, 0 -> 0)
  skills: g('SKILLS'),
  jobRoles: g('JOB_ROLES').split(',').map((s) => s.trim()).filter(Boolean),
  jobLocations: g('JOB_LOCATIONS').split(',').map((s) => s.trim()).filter(Boolean),
  jobExperience: g('JOB_EXPERIENCE'),
  jobExperienceList: g('JOB_EXPERIENCE').split(',').map((s) => s.trim()).filter((s) => /^\d+$/.test(s)),
  highlights: g('HIGHLIGHTS').split('||').map((s) => s.trim()).filter(Boolean),
  // application answers
  noticePeriod: g('NOTICE_PERIOD'),
  currentCTC: g('CURRENT_CTC'),                 // bare number for chatbots, e.g. "10"
  expectedCTC: g('EXPECTED_CTC'),               // e.g. "18-25"
  currentSalary: g('CURRENT_CTC') + ' LPA',     // formatted for free-text fields
  expectedSalary: g('EXPECTED_CTC') + ' LPA',
  dob: g('DOB'),
  gender: g('GENDER'),
  workAuth: g('WORK_AUTH', 'Authorized to work in my country of residence.'),
  // links
  github: g('GITHUB_URL'),
  linkedin: g('LINKEDIN_URL'),
  portfolio: g('PORTFOLIO_URL'),
  links: `GitHub: ${g('GITHUB_URL')} | LinkedIn: ${g('LINKEDIN_URL')} | Portfolio: ${g('PORTFOLIO_URL')}`,
  // derived sentences
  remoteOk: 'Yes, I am fully set up for remote work and also open to hybrid/onsite.',
  relocate: `Yes, I am open to relocation. I am currently based in ${g('LOCATION')}.`,
  startDate: `I can start within ${g('NOTICE_PERIOD')}.`,
  resumeContext: extractResumeText(resumePath),
};

const CREDS = { email: g('GOOGLE_EMAIL') || g('EMAIL'), password: g('GOOGLE_PASSWORD') };
const geminiKey = g('GEMINI_KEY');
const geminiModel = g('GEMINI_MODEL', 'gemini-3.5-flash-lite');
const naukriProfileUrl = g('NAUKRI_PROFILE_URL', 'https://www.naukri.com/mnjuser/profile');

module.exports = { CV, CREDS, geminiKey, geminiModel, naukriProfileUrl, resumePath };
