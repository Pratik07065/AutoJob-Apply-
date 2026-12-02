/**
 * Automated Cold Email Sender — Gmail automation via Playwright
 *
 * Uses Gemini Flash-Lite with your CV details to draft targeted, high-converting
 * cold emails tailored to a given Job Description, automatically attaches your PDF resume,
 * and sends (or drafts) via your logged-in Gmail account.
 *
 * Usage:
 *   node cold-email-sender.js login          # One-time login to Gmail (visible Chrome)
 *   node cold-email-sender.js                # Live send (prompts for email & JD)
 *   node cold-email-sender.js --draft        # Safety mode: prepares & saves in Gmail Drafts
 *   node cold-email-sender.js --show         # Watch the automation live on screen
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { CV, geminiKey, geminiModel, resumePath } = require('./config');
const { hideBrowserWindows, minimizeBrowserWindows, SHOW_FLAG } = require('./window-utils');
const { openBrowserSession, parseCdpOptions } = require('./browser-session');
const CDP_OPTS = parseCdpOptions(process.argv, process.env);

// Stealth patches automation detection
let chromium;
try {
  const { addExtra } = require('playwright-extra');
  chromium = addExtra(require('playwright-core').chromium);
  chromium.use(require('puppeteer-extra-plugin-stealth')());
} catch (e) {
  ({ chromium } = require('playwright-core'));
}

const DATA_DIR = process.env.AA_DATA_DIR ? path.resolve(process.env.AA_DATA_DIR) : __dirname;
const IS_CUSTOM_PROFILE = Boolean(
  process.env.AA_ENV_FILE && path.resolve(process.env.AA_ENV_FILE) !== path.join(__dirname, '.env')
);
const PROFILE_DIR = path.join(DATA_DIR, '.gmail-chrome-profile');
const CSV_FILE = path.join(DATA_DIR, 'sent-emails.csv');
const LOGIN_MODE = process.argv.includes('login');
const DRAFT_MODE = process.argv.includes('--draft');
const SHOW_WINDOW = process.argv.includes('--show') || LOGIN_MODE;
const MINIMIZE_ONLY = process.argv.includes('--minimize');

// Pacing delay between consecutive emails (15 to 25 seconds)
const MIN_PACE_MS = 15000;
const MAX_PACE_MS = 25000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function askQuestion(rl, query) {
  return new Promise((resolve) => rl.question(query, (ans) => resolve(ans.trim())));
}

/**
 * Audit log into sent-emails.csv with UTF-8 BOM so Excel opens it cleanly.
 */
function logEmailRecord(record) {
  const csvRow = (vals) =>
    vals
      .map((v) => '"' + String(v || '').replace(/"/g, '""').replace(/\s+/g, ' ').trim() + '"')
      .join(',') + '\n';

  if (!fs.existsSync(CSV_FILE)) {
    fs.writeFileSync(
      CSV_FILE,
      '\ufeff' + csvRow(['Date', 'Recipient', 'Company', 'Role / JD', 'Subject', 'Resume Attached', 'Status'])
    );
  }
  fs.appendFileSync(
    CSV_FILE,
    csvRow([
      new Date().toLocaleString(),
      record.recipient,
      record.company || 'N/A',
      record.jd,
      record.subject,
      record.resumeAttached ? 'Yes' : 'No',
      record.status,
    ])
  );
}

const candidateName = CV.name || 'Candidate';
const candidateDegree = CV.education || 'Engineering Graduate';
const cleanPhone = (CV.phone || '').replace(/^\+91-?/, '').trim();

/**
 * Generate dynamically tailored Subject + Body using Google Gemini Flash-Lite.
 * Analyzes the provided JD and selects the most relevant matching skills and projects.
 * Falls back to an intelligent role-matching template if Gemini is unavailable.
 */
async function draftWithGemini({ recipient, company, jd }) {
  const fallback = generateFallbackDraft({ recipient, company, jd });

  if (!geminiKey) {
    console.log('   [AI] No GEMINI_KEY found in .env — using intelligent candidate template.');
    return fallback;
  }

  const backgroundBlock = IS_CUSTOM_PROFILE
    ? `CANDIDATE BACKGROUND:
- Name: ${candidateName}
- Degree / Education: ${candidateDegree}
- Current Role: ${CV.currentRole || 'Software Developer'}
- Experience: ${CV.yearsOfExperience || 'Entry-level / Fresher'}
- Email: ${CV.email}
- Phone: ${cleanPhone}
- LinkedIn: ${CV.linkedin}
- GitHub: ${CV.github}
- Technical Skill Inventory: ${CV.skills || 'Software Development, Python, JavaScript'}
- Key Highlights & Projects:
${(CV.highlights && CV.highlights.length ? CV.highlights : ['Built full-stack & AI software projects']).map((h) => `  * ${h}`).join('\n')}`
    : `CANDIDATE BACKGROUND:
- Name: ${candidateName}
- Degree: BE Computer Engineering Graduate
- Email: ${CV.email}
- Phone: ${cleanPhone}
- LinkedIn: ${CV.linkedin}
- GitHub: ${CV.github}
- Technical Skill Inventory:
  * Generative AI & LLMs: RAG, LangChain, LangGraph, Prompt Engineering, FAISS, Chroma, LLM APIs, Vector Embeddings
  * Machine Learning & Data: Python, Pandas, NumPy, Scikit-learn, XGBoost, Random Forest, SQL, Data Processing, Data Analysis
  * Backend & Web Development: Python, FastAPI, Flask, Django, REST APIs, PostgreSQL, MySQL, MongoDB, Docker, Git
  * Frontend: ReactJS, JavaScript, HTML, CSS
- Flagship Projects & Experience:
  * Document Q&A Chatbot: Built using LangChain, LLM APIs, vector embeddings, and FAISS for semantic document retrieval.
  * FarmEra Platform: AI-powered smart agriculture platform featuring ML yield and price prediction (R² > 0.94), disease detection, and FastAPI/Flask backend.
  * Professional Internship:Data Analyst and Python Developer internship.`;

  const prompt = `You are an expert technical career advisor and senior software engineer drafting a highly tailored, concise, polite, and persuasive cold email from a job candidate to a hiring manager/recruiter.

${backgroundBlock}

APPLICATION TARGET:
- Target Company: ${company ? company + ' Hiring Team' : 'Hiring Team'}
- Job Description (JD) / Requirements:
"""${jd}"""

CORE OBJECTIVE:
Read the Job Description carefully. Dynamically customize the email so it directly aligns with the technical requirements and duties demanded by THIS specific JD.
DO NOT write a generic email. Do not repeat the same skills across different JDs. If the JD focuses on GenAI/LLM, emphasize GenAI/RAG. If it focuses on Python/Backend, emphasize FastAPI/APIs/PostgreSQL. If it focuses on Data/ML, emphasize Pandas/SQL/Machine Learning.

STRICT STRUCTURE & FORMATTING RULES:
1. Subject line: Clean and specific to the role mentioned in the JD.
   Example: "Application: [Exact Role Title from JD] – ${candidateName}"
2. Salutation: "Dear Hiring Team," (or "Dear ${company} Hiring Team," if company name is known).
3. Paragraph 1 (Direct Application & Dynamic Skill Match):
   - State the exact position applied for based on the JD.
   - Mention background (${candidateDegree}).
   - Dynamically highlight 4-6 skills from candidate's inventory that DIRECTLY MATCH the technologies requested in this JD.
4. Paragraph 2 (Tailored Project Evidence & Contribution):
   - Connect the JD requirements to the candidate's most relevant project or highlight.
   - In 1-2 concise sentences, state how the candidate is eager to contribute to the specific technical tasks mentioned in the JD while learning from experienced developers.
5. Paragraph 3 (Polite Closing & Resume Notice):
   "Please find my updated resume attached for your consideration. I look forward to hearing from you.

Thank you for your time and consideration."
6. Sign-off (Exact Format):
Best regards,
${candidateName}
${candidateDegree}
Email: ${CV.email}
Phone: ${cleanPhone}
LinkedIn: ${CV.linkedin}
GitHub: ${CV.github}

STRICT FORBIDDEN RULES:
- Never generate identical text for different JDs — the skills in Paragraph 1 and project in Paragraph 2 MUST reflect this specific JD.
- Keep the email concise, polite, and under 130 words.
- DO NOT mention any PDF file name (never write ".pdf").
- DO NOT include portfolio URLs or text like "you can explore my portfolio at...".
- DO NOT write "I would welcome a brief 10-15 minute chat...".
- DO NOT use corporate buzzwords like "esteemed organization", "visionary company", "dynamic team".
- DO NOT use middle names. Use exactly "${candidateName}".

Return ONLY a valid JSON object with keys "subject" and "body":
{
  "subject": "Application: [Role] – ${candidateName}",
  "body": "..."
}`;

  const models = [geminiModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
  for (const m of [...new Set(models)]) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 600,
              responseMimeType: 'application/json',
            },
          }),
        }
      );

      if (!res.ok) continue;
      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) continue;

      const parsed = JSON.parse(rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim());
      if (parsed.subject && parsed.body) {
        console.log(`   [AI] Custom email generated with Gemini (${m}) for this specific JD.`);
        return parsed;
      }
    } catch (err) {
      // Try next model
    }
  }

  console.log('   [AI] Gemini request unsuccessful — using intelligent role-matched fallback.');
  return fallback;
}

/**
 * Intelligent role-matching fallback that dynamically adapts to JD keywords.
 */
function generateFallbackDraft({ company, jd }) {
  const targetCompany = company ? `${company} Hiring Team` : 'Hiring Team';
  const jdLower = (jd || '').toLowerCase();

  let targetRole = 'Python Developer';
  let relevantSkills = IS_CUSTOM_PROFILE && CV.skills
    ? CV.skills
    : 'Python, FastAPI, Flask, REST APIs, SQL, Pandas, and data processing';
  let projectHighlight = IS_CUSTOM_PROFILE && CV.highlights && CV.highlights.length
    ? CV.highlights[0]
    : 'I have built backend services, integrated RESTful APIs, and developed data processing workflows';
  let contributionHighlight = 'software development, API integration, and automated testing';

  if (!IS_CUSTOM_PROFILE) {
    // Branch 1: GenAI / LLM / RAG / AI Engineer
    if (/genai|generative ai|llm|langchain|langgraph|rag|nlp|artificial intelligence|ai engineer|ai developer|prompt/i.test(jdLower)) {
      targetRole = /ai engineer/i.test(jdLower) ? 'AI Engineer' : 'GenAI Developer';
      relevantSkills = 'Python, Generative AI, LLMs, LangChain, RAG, FAISS, and REST APIs';
      projectHighlight = 'I have built a Document Q&A Chatbot using LangChain, vector embeddings, and FAISS for semantic document retrieval';
      contributionHighlight = 'LLM integration, RAG pipeline implementation, and prompt engineering';
    }
    // Branch 2: Machine Learning / Data Science / Data Analyst
    else if (/machine learning|ml engineer|data scientist|data analyst|deep learning|predictive|scikit|xgboost|analytics/i.test(jdLower)) {
      targetRole = /data analyst/i.test(jdLower) ? 'Data Analyst' : 'Machine Learning Engineer';
      relevantSkills = 'Python, Machine Learning, SQL, Pandas, NumPy, Scikit-learn, and data visualization';
      projectHighlight = "I developed 'FarmEra,' an AI-driven platform featuring crop yield and price prediction models achieving R² scores of 0.942";
      contributionHighlight = 'data preprocessing, statistical analysis, model development, and feature engineering';
    }
    // Branch 3: Backend / FastAPI / Django / Database
    else if (/backend|fastapi|django|flask|api|microservice|database|postgres|sql|docker/i.test(jdLower)) {
      targetRole = 'Backend Developer';
      relevantSkills = 'Python, FastAPI, Flask, REST APIs, PostgreSQL, SQL, and Docker';
      projectHighlight = 'I have engineered production-ready backend architectures, structured databases, and deployed scalable RESTful endpoints';
      contributionHighlight = 'backend API development, database optimization, and cloud integration';
    }
    // Branch 4: Full Stack / Web
    else if (/full\s*stack|fullstack|react|frontend|javascript|web developer/i.test(jdLower)) {
      targetRole = 'Full Stack Developer';
      relevantSkills = 'Python, JavaScript, ReactJS, FastAPI, REST APIs, HTML/CSS, and SQL';
      projectHighlight = 'I have developed full-stack web applications connecting modern React interfaces with robust Python backend services';
      contributionHighlight = 'frontend-backend integration, responsive UI development, and API services';
    }
  } else {
    targetRole = CV.currentRole ? CV.currentRole.split(' at ')[0].trim() : 'Software Developer';
    contributionHighlight = 'building reliable software and delivering measurable impact';
  }

  // If user provided a short, direct job title (e.g. "Junior Python Developer"):
  if (jd && jd.trim().length > 2 && jd.trim().length <= 40 && !jd.includes('\n')) {
    targetRole = jd.trim();
  }

  const subject = `Application: ${targetRole} – ${candidateName}`;

  const body = `Dear ${targetCompany},

I am writing to apply for the ${targetRole} position. I am a ${candidateDegree} with hands-on experience in ${relevantSkills}.

${projectHighlight}. I am eager to contribute to ${contributionHighlight} while learning from experienced developers on your team.

Please find my updated resume attached for your consideration. I look forward to hearing from you.

Thank you for your time and consideration.

Best regards,
${candidateName}
${candidateDegree}
Email: ${CV.email}
Phone: ${cleanPhone}
LinkedIn: ${CV.linkedin}
GitHub: ${CV.github}`;

  return { subject, body };
}

/**
 * Interactive CLI prompt to collect email tasks
 */
async function collectTasksInteractive() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  console.log('\n============================================================');
  console.log('       Automated Cold Email Sender (Playwright + Gmail)     ');
  console.log('============================================================\n');

  const countStr = await askQuestion(rl, '? How many cold emails do you want to send? [Default: 1]: ');
  let count = parseInt(countStr, 10);
  if (isNaN(count) || count < 1) count = 1;

  const tasks = [];
  for (let i = 1; i <= count; i++) {
    console.log(`\n--- Recipient ${i} of ${count} ---`);
    let recipient = '';
    while (!recipient || !recipient.includes('@')) {
      recipient = await askQuestion(rl, `? Recipient Email #${i}: `);
      if (!recipient.includes('@')) {
        console.log('  [!] Please enter a valid email address.');
      }
    }

    const company = await askQuestion(rl, `? Company Name #${i} (optional, press Enter to skip): `);
    let jd = '';
    while (!jd) {
      jd = await askQuestion(rl, `? Job Description / Role / Keywords #${i}: `);
      if (!jd) console.log('  [!] Please enter a brief role or job description.');
    }

    tasks.push({ recipient, company, jd });
  }

  rl.close();
  return tasks;
}

/**
 * Main Execution
 */
(async () => {
  // 1. One-time login mode
  if (LOGIN_MODE) {
    console.log('\n[LOGIN MODE] Launching Chrome for one-time Gmail sign-in...');
    const session = await openBrowserSession({
      profileDir: PROFILE_DIR,
      useStealth: true,
      useCdp: CDP_OPTS.useCdp,
      cdpUrl: CDP_OPTS.cdpUrl,
      launchOptions: {
        channel: 'chrome',
        headless: false,
        viewport: { width: 1280, height: 900 },
        args: [
          '--disable-blink-features=AutomationControlled',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
        ],
      },
    });

    const page = await session.acquirePage();
    await page.goto('https://mail.google.com', { waitUntil: 'domcontentloaded' });

    console.log('\n👉 Chrome window opened.');
    console.log('👉 Please log into your Gmail account and approve 2-Step Verification if asked.');
    if (session.isCdp) {
      console.log('👉 Once your Gmail Inbox is visible, close that tab.\n');
      await page.waitForEvent('close', { timeout: 0 }).catch(() => { });
      await session.close({ keepOwnedTabs: true });
    } else {
      console.log('👉 Once your Gmail Inbox is visible, close Chrome. Your session will be saved automatically!\n');
      await page.waitForEvent('close', { timeout: 0 }).catch(() => { });
      await session.close();
      console.log('[OK] Login session saved to .gmail-chrome-profile/');
    }
    process.exit(0);
  }

  // 2. Gather batch inputs from AA_TASKS_JSON (UI mode) or CLI prompts
  let tasks = [];
  if (process.env.AA_TASKS_JSON && fs.existsSync(process.env.AA_TASKS_JSON)) {
    tasks = JSON.parse(fs.readFileSync(process.env.AA_TASKS_JSON, 'utf8'));
  } else {
    tasks = await collectTasksInteractive();
  }
  if (!tasks.length) {
    console.log('No tasks provided. Exiting.');
    process.exit(0);
  }

  console.log(`\n[START] Preparing to process ${tasks.length} cold email(s) in ${DRAFT_MODE ? 'DRAFT ONLY' : 'LIVE SEND'} mode...`);

  // Verify Resume File
  const resumeExists = fs.existsSync(resumePath);
  if (resumeExists) {
    console.log(`[CV] Resume found: ${path.basename(resumePath)}`);
  } else {
    console.warn(`[WARN] Resume file NOT found at: ${resumePath}`);
  }

  // 3. Launch Persistent Context (or attach via CDP)
  const launchOptions = {
    channel: 'chrome',
    headless: false, // Gmail blocks headless browser sessions
    viewport: { width: 1280, height: 900 },
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      SHOW_WINDOW ? '--window-position=40,40' : '--window-position=-32000,-32000',
    ],
  };

  let session;
  try {
    session = await openBrowserSession({
      profileDir: PROFILE_DIR,
      useStealth: true,
      useCdp: CDP_OPTS.useCdp,
      cdpUrl: CDP_OPTS.cdpUrl,
      launchOptions,
    });
  } catch (err) {
    if (/in use|existing browser/i.test(err.message)) {
      console.error('\n[ERROR] Chrome profile is in use! Please close any open Chrome windows using this profile and retry.');
    } else {
      console.error('\n[ERROR] Failed to launch Chrome:', err.message);
    }
    process.exit(1);
  }

  if (!session.isCdp && !SHOW_WINDOW) {
    if (MINIMIZE_ONLY) {
      setTimeout(() => minimizeBrowserWindows(PROFILE_DIR).catch(() => { }), 1500);
    } else {
      setTimeout(() => hideBrowserWindows(PROFILE_DIR).catch(() => { }), 1500);
    }
  }

  try {
    const page = await session.acquirePage();
    console.log('[BROWSER] Loading Gmail...');
    await page.goto('https://mail.google.com', { waitUntil: 'domcontentloaded', timeout: 60000 });

    // Wait for Gmail to load
    await sleep(4000);

    // Check if user is logged in
    const isLoggedOut =
      page.url().includes('accounts.google.com') ||
      (await page.$('input[type="email"]')) ||
      (await page.$('a[href*="ServiceLogin"]'));

    if (isLoggedOut) {
      console.error('\n[!] You are not logged in to Gmail.');
      console.error('👉 Please run: node cold-email-sender.js login');
      console.error('👉 Complete the sign-in once, and your session will be saved.\n');
      await session.close();
      process.exit(1);
    }

    console.log('[BROWSER] Gmail Inbox loaded successfully.');

    // 4. Process each email task
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const idx = i + 1;
      console.log(`\n============================================================`);
      console.log(`[${idx}/${tasks.length}] Processing: ${task.recipient} (${task.company || 'Direct'})`);
      console.log(`============================================================`);

      // A. Draft Email with Gemini
      console.log('🤖 Drafting tailored email with Gemini Flash-Lite...');
      const draft = await draftWithGemini(task);
      console.log(`   Subject: "${draft.subject}"`);
      const previewParagraph = draft.body.split('\n\n')[1] || draft.body.split('\n')[2] || '';
      if (previewParagraph) {
        console.log(`   Matched Pitch: "${previewParagraph.slice(0, 120)}..."`);
      }

      // B. Click Compose in Gmail
      console.log('✍️  Opening Gmail Compose box...');
      const composeSelectors = [
        'div[role="button"][gh="cm"]',
        'div[role="button"]:has-text("Compose")',
        '[aria-label*="Compose" i]',
        '.T-I.T-I-KE.L3',
      ];

      let clickedCompose = false;
      for (const sel of composeSelectors) {
        const btn = await page.$(sel);
        if (btn && (await btn.isVisible())) {
          await btn.click();
          clickedCompose = true;
          break;
        }
      }

      if (!clickedCompose) {
        // Fallback: press 'c' shortcut (requires keyboard shortcuts enabled)
        await page.keyboard.press('c');
      }

      // Wait for Compose dialog
      await page.waitForSelector('input[name="subjectbox"], [aria-label="Subject" i]', { timeout: 15000 });
      await sleep(1000);

      // C. Fill Recipient ("To")
      console.log(`📨 Setting recipient: ${task.recipient}`);
      const toSelectors = [
        'input[aria-label="To recipients"]',
        'input[peoplekit-id]',
        'textarea[name="to"]',
        'input[role="combobox"][aria-label*="To" i]',
        'table.aoD input',
      ];

      let toFilled = false;
      for (const sel of toSelectors) {
        const toInput = await page.$(sel);
        if (toInput && (await toInput.isVisible())) {
          await toInput.click();
          await toInput.fill(task.recipient);
          await page.keyboard.press('Enter');
          await page.keyboard.press('Tab');
          toFilled = true;
          break;
        }
      }

      if (!toFilled) {
        // Fallback click on the "To" area
        await page.click('[aria-label*="To" i]').catch(() => { });
        await page.keyboard.type(task.recipient);
        await page.keyboard.press('Enter');
        await page.keyboard.press('Tab');
      }

      await sleep(500);

      // D. Fill Subject
      console.log('📝 Setting Subject line...');
      const subjectInput = await page.$('input[name="subjectbox"], input[placeholder="Subject"]');
      if (subjectInput) {
        await subjectInput.click();
        await subjectInput.fill(draft.subject);
      }
      await sleep(500);

      // E. Fill Message Body
      console.log('📄 Writing email message body...');
      const bodySelector = 'div[aria-label="Message Body"], div[role="textbox"][contenteditable="true"]';
      const bodyEl = await page.$(bodySelector);
      if (bodyEl) {
        await bodyEl.click();
        await sleep(300);

        try {
          // Native Playwright keyboard insert: simulates true typing/paste,
          // preserves newlines, and complies with Chrome Trusted Types CSP.
          await page.keyboard.insertText(draft.body);
        } catch (insertErr) {
          // Fallback: document.execCommand ('insertText')
          await page.evaluate(
            ({ sel, text }) => {
              const el = document.querySelector(sel);
              if (el) {
                el.focus();
                if (!document.execCommand('insertText', false, text)) {
                  el.innerText = text;
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                }
              }
            },
            { sel: bodySelector, text: draft.body }
          );
        }
      }
      await sleep(800);

      // F. Attach PDF Resume
      let resumeAttached = false;
      if (resumeExists) {
        console.log(`📎 Attaching resume (${path.basename(resumePath)})...`);
        try {
          // Method 1: Intercept native filechooser triggered by the Paperclip button (Gmail standard)
          const attachBtn = await page.$(
            'div[role="dialog"] div[command="Files"], ' +
            'div[role="dialog"] div[aria-label*="Attach files" i], ' +
            'div[role="dialog"] div[data-tooltip*="Attach files" i], ' +
            'div[role="dialog"] .a1.aaA.aMZ, ' +
            'div[command="Files"], ' +
            'div[aria-label*="Attach files" i]'
          );

          if (attachBtn && (await attachBtn.isVisible())) {
            const [fileChooser] = await Promise.all([
              page.waitForEvent('filechooser', { timeout: 8000 }),
              attachBtn.click(),
            ]);
            await fileChooser.setFiles(resumePath);
            resumeAttached = true;
          }
        } catch (chooserErr) {
          // Chooser timed out or not triggered, attempt direct DOM file input without blocking
        }

        if (!resumeAttached) {
          try {
            // Method 2: Check for existing file input elements in DOM (without long timeout)
            const fileInputs = await page.$$('input[type="file"]');
            if (fileInputs.length > 0) {
              await fileInputs[fileInputs.length - 1].setInputFiles(resumePath);
              resumeAttached = true;
            }
          } catch (inputErr) {
            console.warn('   [!] Direct file input fallback failed:', inputErr.message);
          }
        }

        if (resumeAttached) {
          console.log('   ⏳ Uploading attachment (waiting for Gmail progress bar)...');
          await sleep(1500);
          // Wait for any active upload progress bar to disappear
          await page
            .waitForSelector('div[role="progressbar"], div.vU, div.vT, [aria-label*="Uploading" i]', {
              state: 'detached',
              timeout: 25000,
            })
            .catch(() => { });
          await sleep(1500);
          console.log('   ✓ Resume attached and upload completed.');
        } else {
          console.warn('   [!] Warning: Could not attach resume file.');
        }
      }

      // G. Send or Draft
      let status = 'DRAFTED';
      if (DRAFT_MODE) {
        console.log('💾 Mode: --draft -> Saving as draft and closing...');
        const closeBtn = await page.$(
          'div[role="dialog"] img[aria-label*="Save & close" i], ' +
          'div[role="dialog"] [aria-label*="Close" i], ' +
          'img[aria-label="Save & close"], ' +
          '[aria-label*="Close" i]'
        );
        if (closeBtn && (await closeBtn.isVisible())) {
          await closeBtn.click().catch(() => { });
        } else {
          await page.keyboard.press('Escape');
        }
        await sleep(2000);
        console.log(`✅ Draft created for ${task.recipient}!`);
        status = 'Drafted';
      } else {
        console.log('🚀 Sending email...');

        // Step 1: Ensure active focus is inside the compose window
        const composeDialog =
          (await page.$('div[role="dialog"]:has(input[name="subjectbox"])')) || (await page.$('div[role="dialog"]'));
        const bodyInput = await page.$('div[role="dialog"] div[aria-label="Message Body"], div[aria-label="Message Body"]');
        if (bodyInput) await bodyInput.focus();
        await sleep(500);

        // Step 2: Locate the primary Send button specifically inside the compose dialog
        let sendBtn = null;
        if (composeDialog) {
          sendBtn = await composeDialog.$(
            'div.T-I.aoO, ' +
            '[aria-label^="Send" i], ' +
            '[data-tooltip^="Send" i], ' +
            'div[role="button"]:has-text("Send")'
          );
        }

        if (!sendBtn) {
          sendBtn = await page.$(
            'div[role="dialog"] div.T-I.aoO, ' +
            'div[role="dialog"] [aria-label^="Send" i], ' +
            'div.T-I.aoO, ' +
            '[aria-label^="Send ‪(Ctrl-Enter)‬"], ' +
            '[aria-label^="Send" i]'
          );
        }

        if (sendBtn && (await sendBtn.isVisible())) {
          console.log('   👉 Clicking Send button in compose toolbar...');
          await sendBtn.click();
        } else {
          console.log('   👉 Send button not found via selector. Focusing body and sending via Ctrl+Enter...');
          if (bodyInput) await bodyInput.focus();
          await page.keyboard.press('Control+Enter');
        }

        // Step 3: Strict verification loop — verify the compose box actually closed
        console.log('   ⏳ Verifying email submission with Gmail...');
        let sentConfirmed = false;
        for (let attempt = 1; attempt <= 12; attempt++) {
          await sleep(1000);

          // Check if "Message sent" toast notification appeared
          const toast = await page.$('span.bAq, [aria-live="assertive"]:has-text("sent"), div:has-text("Message sent")');
          if (toast && (await toast.isVisible())) {
            sentConfirmed = true;
            break;
          }

          // Check if compose subjectbox detached (meaning dialog closed)
          const subjectBox = await page.$('input[name="subjectbox"]');
          if (!subjectBox || !(await subjectBox.isVisible())) {
            sentConfirmed = true;
            break;
          }
        }

        // Step 4: Retry if still open
        if (!sentConfirmed) {
          console.log('   [!] Compose box still open after 12s. Attempting fallback send (Ctrl+Enter)...');
          const bodyEl = await page.$('div[role="dialog"] div[aria-label="Message Body"], div[aria-label="Message Body"]');
          if (bodyEl) {
            await bodyEl.focus();
            await page.keyboard.press('Control+Enter');
          }
          await sleep(4000);

          const subjectBox = await page.$('input[name="subjectbox"]');
          if (!subjectBox || !(await subjectBox.isVisible())) {
            sentConfirmed = true;
          }
        }

        if (sentConfirmed) {
          console.log(`✅ VERIFIED: Email successfully sent to ${task.recipient}!`);
          status = 'Sent';
        } else {
          console.error(`❌ FAILED: Compose window did not close. Email was NOT sent to ${task.recipient}.`);
          status = 'Failed (Compose did not close)';
        }
      }

      // H. Log to CSV
      logEmailRecord({
        recipient: task.recipient,
        company: task.company,
        jd: task.jd,
        subject: draft.subject,
        resumeAttached,
        status,
      });

      // I. Pacing before next email
      if (i < tasks.length - 1) {
        const pace = Math.floor(Math.random() * (MAX_PACE_MS - MIN_PACE_MS)) + MIN_PACE_MS;
        console.log(`⏳ Pacing: waiting ${(pace / 1000).toFixed(0)}s before next email to avoid spam detection...`);
        await sleep(pace);
      }
    }

    console.log('\n============================================================');
    console.log(`🎉 All ${tasks.length} cold email(s) processed!`);
    console.log(`📄 Audit history saved to: sent-emails.csv`);
    console.log('============================================================\n');
  } catch (err) {
    console.error('\n[ERROR] An unexpected error occurred:', err);
  } finally {
    await session.close();
  }
})();

