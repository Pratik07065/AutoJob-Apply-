/**
 * Dynamic Search URL Builder — combines user-configured target job roles, locations,
 * and experience filters from .env with each portal's built-in static search URLs.
 * Static URLs are always preserved; dynamic URLs are prioritized first and deduplicated.
 */

function slugify(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[&+/]+/g, ' ')
    .replace(/[^a-z0-9\s-]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

const NAUKRI_LOC_ALIASES = {
  hyderabad: 'hyderabad-secunderabad',
  secunderabad: 'hyderabad-secunderabad',
  bangalore: 'bengaluru',
  bengaluru: 'bengaluru',
  delhi: 'delhi-ncr',
  'delhi ncr': 'delhi-ncr',
  ncr: 'delhi-ncr',
  gurgaon: 'gurugram',
  gurugram: 'gurugram',
};

const WELLFOUND_ROLE_SLUGS = [
  [/full\s*stack/i, 'full-stack-engineer'],
  [/back\s*end/i, 'backend-engineer'],
  [/front\s*end/i, 'frontend-engineer'],
  [/mobile|react native|android|ios|flutter/i, 'mobile-engineer'],
  [/machine learning|\bml\b|\bai\b|genai|llm/i, 'machine-learning-engineer'],
  [/data scientist/i, 'data-scientist'],
  [/data analyst|analytics/i, 'data-analyst'],
  [/devops|sre|cloud/i, 'devops-engineer'],
  [/software|python|java|node|developer|engineer/i, 'software-engineer'],
];

function naukriLocationSlug(loc) {
  const key = String(loc || '').trim().toLowerCase();
  return NAUKRI_LOC_ALIASES[key] || slugify(loc);
}

function buildDynamicSearches(siteKey, CV = {}) {
  const roles = Array.isArray(CV.jobRoles) ? CV.jobRoles.map((s) => s.trim()).filter(Boolean) : [];
  const locations = Array.isArray(CV.jobLocations) ? CV.jobLocations.map((s) => s.trim()).filter(Boolean) : [];
  const expList = Array.isArray(CV.jobExperienceList) && CV.jobExperienceList.length
    ? CV.jobExperienceList
    : [''];

  if (!roles.length && !locations.length) return [];
  const targetRoles = roles.length ? roles : ['software developer'];
  const urls = [];

  if (siteKey === 'naukri') {
    for (const role of targetRoles) {
      const rSlug = slugify(role);
      if (!rSlug) continue;
      for (const exp of expList) {
        const q = exp !== '' ? `?experience=${encodeURIComponent(exp)}` : '';
        urls.push(`https://www.naukri.com/${rSlug}-jobs${q}`);
        for (const loc of locations) {
          if (/^remote$/i.test(loc)) {
            urls.push(`https://www.naukri.com/remote-${rSlug}-jobs${q}`);
          } else {
            const lSlug = naukriLocationSlug(loc);
            if (lSlug) urls.push(`https://www.naukri.com/${rSlug}-jobs-in-${lSlug}${q}`);
          }
        }
      }
    }
  } else if (siteKey === 'indeed') {
    for (const role of targetRoles) {
      const q = encodeURIComponent(role).replace(/%20/g, '+');
      urls.push(`https://in.indeed.com/jobs?q=${q}&sort=date&fromage=14`);
      for (const loc of locations) {
        const l = encodeURIComponent(loc).replace(/%20/g, '+');
        urls.push(`https://in.indeed.com/jobs?q=${q}&l=${l}&sort=date&fromage=14`);
      }
    }
  } else if (siteKey === 'wellfound') {
    for (const role of targetRoles) {
      for (const [re, wfSlug] of WELLFOUND_ROLE_SLUGS) {
        if (re.test(role)) {
          urls.push(`https://wellfound.com/role/r/${wfSlug}`);
          for (const loc of locations) {
            if (!/^remote$/i.test(loc)) {
              const lSlug = slugify(loc);
              if (lSlug) urls.push(`https://wellfound.com/role/l/${wfSlug}/${lSlug}`);
            }
          }
        }
      }
    }
  }

  return [...new Set(urls)];
}

function shuffleCopy(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function mergeSiteSearches(siteKey, staticUrls = [], CV = {}) {
  const dynamicUrls = buildDynamicSearches(siteKey, CV);
  const combined = [...shuffleCopy(dynamicUrls), ...shuffleCopy(staticUrls)];
  return [...new Set(combined)];
}

module.exports = {
  slugify,
  naukriLocationSlug,
  buildDynamicSearches,
  mergeSiteSearches,
};
