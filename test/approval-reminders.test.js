// collectPending: which quotes the weekly approval reminder reports.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require.cache[require.resolve('../api/_firebase-admin')] = { exports: { firestore: () => ({}) } };
const { collectPending, deadlineFor } = require('../api/approval-reminders');

const NOW = Date.UTC(2026, 11, 7, 9, 0, 0);
const hoursAgo = h => ({ toMillis: () => NOW - h * 3600 * 1000 });
const quote = (id, status, pricedAt) => ({ id, status, projectName: id, pricing: { projectNumber: 'P-' + id, currency: 'USD', quoteValue: 100, pricedByName: 'Max', pricedAt } });

test('only quotes still awaiting approval and older than the minimum age are reported, oldest first', () => {
    const pending = collectPending([
        quote('fresh', 'pricing_complete', hoursAgo(2)),
        quote('old', 'pricing_complete', hoursAgo(72)),
        quote('older', 'pricing_complete', hoursAgo(200)),
        quote('approved', 'approved', hoursAgo(500)),
        { id: 'unpriced', status: 'pricing_complete' }
    ], NOW, 24);
    assert.deepEqual(pending.map(p => p.id), ['older', 'old']);
    assert.equal(Math.round(pending[1].ageHours), 72);
});

test('a quote with no pricing time is still reported, with an unknown age', () => {
    const pending = collectPending([quote('nodate', 'pricing_complete', undefined)], NOW, 24);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].ageHours, null);
});

test('timestamps serialised as _seconds are understood', () => {
    const pending = collectPending([quote('plain', 'pricing_complete', { _seconds: (NOW - 48 * 3600 * 1000) / 1000 })], NOW, 24);
    assert.equal(Math.round(pending[0].ageHours), 48);
});

test('the reminder names the deadline that is coming up', () => {
    // 2026-12-03 is a Thursday, 12-06 a Sunday, 12-08 a Tuesday (midday UTC is the same day in Asia/Kolkata).
    assert.equal(deadlineFor(new Date(Date.UTC(2026, 11, 3, 6))), 'Friday, 4 December 2026 (23:59)');
    assert.equal(deadlineFor(new Date(Date.UTC(2026, 11, 6, 6))), 'Monday, 7 December 2026 (9:00 AM)');
    assert.equal(deadlineFor(new Date(Date.UTC(2026, 11, 8, 6))), 'Friday night or Monday morning');
});
