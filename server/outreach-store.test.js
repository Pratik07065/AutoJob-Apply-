const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const outreachStore = require('./outreach-store');

test('outreachStore deduplicates, tracks 3-day follow-ups, imports CSV, and clamps daily WA cap', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-outreach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const r1 = outreachStore.addContacts(dir, [
    { name: 'Aditi Rao', phone: '+91 98765 43210', role: 'GenAI Developer', city: 'Hyderabad' },
    { name: 'Duplicate', phone: '9876543210', email: 'aditi@examplecorp.in', role: 'GenAI Developer' },
  ]);
  assert.equal(r1.added, 1);
  assert.equal(r1.merged, 1);

  const list = outreachStore.listContacts(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].email, 'aditi@examplecorp.in');
  assert.equal(list[0].waPhone, '919876543210');

  // 4 days old sent status => followUpDue should be true
  const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
  outreachStore.updateContact(dir, list[0].id, { waStatus: 'sent', waAt: fourDaysAgo });
  const afterUpdate = outreachStore.listContacts(dir);
  assert.equal(afterUpdate[0].followUpDue, true);

  // CSV import adds new contacts & skips already-existing phone
  const imp = outreachStore.importContactsCsv(
    dir,
    'Name,Phone,Email,Role\n"Aditi Rao","9876543210","","GenAI"\n"Karan","9123456789","karan@demo.io","Backend Developer"'
  );
  assert.equal(imp.added, 1);
  assert.equal(outreachStore.listContacts(dir).length, 2);

  // Cap clamping & counter
  assert.equal(outreachStore.clampDailyWaLimit(99), outreachStore.MAX_DAILY_WA);
  assert.equal(outreachStore.clampDailyWaLimit(5), 5);
  assert.equal(outreachStore.clampDailyWaLimit('bad'), outreachStore.DEFAULT_DAILY_WA);

  const b1 = outreachStore.bumpDailyCounter(dir, 'whatsapp', 2);
  assert.equal(b1.count, 2);
  assert.equal(outreachStore.readDailyCounter(dir, 'whatsapp').count, 2);
});
