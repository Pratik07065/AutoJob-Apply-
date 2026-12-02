/**
 * Resume Context Extractor — reads the candidate's PDF resume into clean plain text
 * so Gemini fallback answers and form fillers always use real resume facts instead
 * of guessing or filling dummy data.
 *
 * Caches extracted text beside the PDF (mtime-validated) so repeated runs take <2ms.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_CONTEXT_CHARS = 4500;

function cleanExtractedText(raw) {
  return String(raw || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_CONTEXT_CHARS);
}

function tryPdfToText(pdfPath) {
  const candidates = [
    'pdftotext',
    'C:\\Program Files\\Git\\mingw64\\bin\\pdftotext.exe',
    'C:\\Program Files (x86)\\Git\\mingw64\\bin\\pdftotext.exe',
  ];
  for (const bin of candidates) {
    try {
      if (bin.includes('\\') && !fs.existsSync(bin)) continue;
      const out = execFileSync(bin, [pdfPath, '-'], {
        encoding: 'utf8',
        timeout: 8000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (out && out.trim().length > 40) return out;
    } catch (e) {}
  }
  return '';
}

function tryPythonPypdf(pdfPath) {
  const pyCode =
    'import sys, pypdf; r = pypdf.PdfReader(sys.argv[1]); print("\\n".join((p.extract_text() or "") for p in r.pages))';
  for (const py of ['python', 'python3']) {
    try {
      const out = execFileSync(py, ['-c', pyCode, pdfPath], {
        encoding: 'utf8',
        timeout: 8000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (out && out.trim().length > 40) return out;
    } catch (e) {}
  }
  return '';
}

function extractResumeText(pdfPath) {
  if (!pdfPath || !fs.existsSync(pdfPath)) return '';
  const dir = path.dirname(pdfPath);
  const base = path.basename(pdfPath);
  const cacheFile = path.join(dir, `.resume-cache-${base}.txt`);

  try {
    const pdfStat = fs.statSync(pdfPath);
    if (fs.existsSync(cacheFile)) {
      const cacheStat = fs.statSync(cacheFile);
      if (cacheStat.mtimeMs >= pdfStat.mtimeMs) {
        const cached = fs.readFileSync(cacheFile, 'utf8');
        if (cached.trim()) return cached;
      }
    }
  } catch (e) {}

  const raw = tryPdfToText(pdfPath) || tryPythonPypdf(pdfPath);
  const cleaned = cleanExtractedText(raw);
  if (cleaned) {
    try { fs.writeFileSync(cacheFile, cleaned, 'utf8'); } catch (e) {}
  }
  return cleaned;
}

module.exports = { extractResumeText, cleanExtractedText };
