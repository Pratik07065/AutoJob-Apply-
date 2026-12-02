const test = require('node:test');
const assert = require('node:assert/strict');
const extractor = require('./outreach-extractor');

test('extractor rejects job-seeker posts and extracts hiring contacts cleanly', () => {
  assert.equal(
    extractor.isHiringPost('I am #opentowork looking for Python Developer roles. Please refer me! 9876543210'),
    false
  );
  assert.equal(
    extractor.isHiringPost('We are hiring for a GenAI Engineer in Bengaluru. Share resume on WhatsApp +91-98765 43210 or hr@acme.ai'),
    true
  );

  const contacts = extractor.fromPost({
    text: 'We are hiring Python Developer at Acme Labs in Pune! WhatsApp +91 98765-43210 or email careers@acmelabs.inCall us today.',
    authorName: 'Riya Sharma',
    postUrl: 'https://www.linkedin.com/feed/update/urn:li:activity:123/',
  });

  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].phone, '9876543210');
  assert.equal(contacts[0].waPhone, '919876543210');
  assert.equal(contacts[0].email, 'careers@acmelabs.in');
  assert.equal(contacts[0].city, 'Pune');
  assert.equal(contacts[0].company, 'Acme Labs');
  assert.equal(contacts[0].role, 'Python Developer');
});

test('extractor rejects spam keywords, fake repeated phones, and sanitizes CSV formula injection', () => {
  const skipped = extractor.fromPost({
    text: 'Hiring Software Developer! Note: small training fee / registration fee applies. Call 9876543210.',
  });
  assert.deepEqual(skipped, []);

  assert.deepEqual(extractor.extractIndianPhones('Call 9999999999 or 1234567890 or 08765432109'), ['8765432109']);

  assert.equal(extractor.sanitizeCsvCell('=CMD("calc")'), '"\'=CMD(""calc"")"');
  assert.equal(extractor.sanitizeCsvCell('+sum(A1)'), '"\'+sum(A1)"');
  assert.equal(extractor.sanitizeCsvCell('Normal Recruiter'), '"Normal Recruiter"');
});
