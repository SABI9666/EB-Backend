'use strict';
// Weekly digest of quotes still waiting for approval.
//
// A quote is "awaiting approval" while its proposal status is 'pricing_complete'
// (set by proposals.js add_pricing, cleared by approve_proposal / reject).
// Its submission time is pricing.pricedAt, which update_pricing preserves, so
// editing a quote does not reset its age.
//
// Meant to be called by Cloud Scheduler, not by the app:
//   POST /api/approval-reminders   header: x-reminder-secret: <REMINDER_SECRET>
//   optional query: ?minAgeHours=24  (default 24)   ?dryRun=true (send nothing)
// REMINDER_SECRET must be set on the Cloud Run service; without it the
// endpoint answers 503 so it can never be triggered anonymously.
const crypto = require('crypto');
const router = require('express').Router();
const { Resend } = require('resend');
const admin = require('./_firebase-admin');

const DASHBOARD_URL = 'https://edanbrook-tracker.web.app';
const FROM_EMAIL = 'West EPCM Technologies <ithelpdesk@edanbrook.com>';
const APPROVER_ROLES = ['coo', 'director'];
const HOUR_MS = 60 * 60 * 1000;

function esc(v) {
    if (v === null || v === undefined) return 'N/A';
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function toMillis(v) {
    if (!v) return null;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v._seconds === 'number') return v._seconds * 1000;
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    const parsed = Date.parse(v);
    return Number.isNaN(parsed) ? null : parsed;
}

// Proposals still awaiting approval for at least minAgeHours, oldest first.
function collectPending(proposals, now, minAgeHours) {
    return proposals
        .filter(p => p.status === 'pricing_complete' && p.pricing)
        .map(p => {
            const pricedAtMs = toMillis(p.pricing.pricedAt);
            return {
                id: p.id,
                projectName: p.projectName,
                projectNumber: p.pricing.projectNumber,
                quote: `${p.pricing.currency || ''} ${p.pricing.quoteValue ?? ''}`.trim(),
                pricedBy: p.pricing.pricedByName || p.pricing.pricedBy,
                pricedAtMs,
                ageHours: pricedAtMs === null ? null : (now - pricedAtMs) / HOUR_MS
            };
        })
        // Without a pricing time the age is unknown, so report it rather than hide it.
        .filter(p => p.ageHours === null || p.ageHours >= minAgeHours)
        .sort((a, b) => (a.pricedAtMs ?? 0) - (b.pricedAtMs ?? 0));
}

function formatAge(ageHours) {
    if (ageHours === null) return 'unknown';
    const days = Math.floor(ageHours / 24);
    return days >= 1 ? `${days} day${days === 1 ? '' : 's'}` : `${Math.floor(ageHours)} h`;
}

// Approval deadlines: Friday night and Monday morning. The reminder goes out the
// day before each (Thursday and Sunday), so name the deadline that is coming up,
// with its date. Cloud Scheduler decides when this runs; the weekday here only
// picks the wording.
const TIMEZONE = process.env.REMINDER_TIMEZONE || 'Asia/Kolkata';
function dateParts(date) {
    const parts = {};
    new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TIMEZONE })
        .formatToParts(date).forEach(p => { parts[p.type] = p.value; });
    return parts;
}
function deadlineFor(now) {
    const today = dateParts(now).weekday;
    if (today !== 'Thursday' && today !== 'Sunday') return 'Friday night or Monday morning';
    const next = dateParts(new Date(now.getTime() + 24 * HOUR_MS));
    const when = `${next.weekday}, ${next.day} ${next.month} ${next.year}`;
    return today === 'Thursday' ? `${when} (23:59)` : `${when} (9:00 AM)`;
}

function buildDigestHtml(pending, deadline) {
    const rows = pending.map(p => `
        <tr>
          <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;">${esc(p.projectName)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;">${esc(p.projectNumber)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;">${esc(p.quote)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;">${esc(p.pricedBy)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;">${esc(formatAge(p.ageHours))}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;"><a href="${DASHBOARD_URL}?action=view-proposal&id=${encodeURIComponent(p.id)}">Review</a></td>
        </tr>`).join('');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"></head>
<body style="font-family:'Segoe UI',Arial,sans-serif;color:#1e293b;background:#f1f5f9;padding:24px;">
  <div style="max-width:720px;margin:0 auto;background:#fff;border-radius:8px;padding:28px;">
    <h2 style="margin:0 0 12px 0;">Quotes awaiting your approval</h2>
    <p style="color:#475569;">${pending.length} quote${pending.length === 1 ? ' is' : 's are'} still waiting for approval.</p>
    <div style="background:#fef3c7;border-left:4px solid #f59e0b;border-radius:6px;padding:12px 16px;margin:0 0 18px 0;color:#78350f;font-size:14px;">
      Please approve by <strong>${esc(deadline)}</strong>. Unapproved quotes do not appear in EB Tracker, and the weekly report is prepared from Monday afternoon, so approving by then makes sure every submitted quote is included.
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <tr style="text-align:left;background:#f8fafc;">
        <th style="padding:8px 10px;">Project</th><th style="padding:8px 10px;">Project #</th>
        <th style="padding:8px 10px;">Quote</th><th style="padding:8px 10px;">Priced by</th>
        <th style="padding:8px 10px;">Waiting</th><th style="padding:8px 10px;"></th>
      </tr>${rows}
    </table>
    <p style="font-size:12px;color:#94a3b8;margin-top:18px;">Automated weekly reminder from West EPCM Technologies.</p>
  </div>
</body></html>`;
}

function secretMatches(provided) {
    const expected = process.env.REMINDER_SECRET;
    if (!expected || typeof provided !== 'string') return false;
    const digest = s => crypto.createHash('sha256').update(s).digest();
    return crypto.timingSafeEqual(digest(provided), digest(expected));
}

router.post('/', async (req, res) => {
    if (!process.env.REMINDER_SECRET) {
        return res.status(503).json({ success: false, error: 'Approval reminders are not configured (REMINDER_SECRET missing)' });
    }
    if (!secretMatches(req.get('x-reminder-secret'))) {
        return res.status(401).json({ success: false, error: 'Invalid reminder secret' });
    }

    const minAgeHours = Number.isFinite(parseFloat(req.query.minAgeHours)) ? parseFloat(req.query.minAgeHours) : 24;
    const dryRun = req.query.dryRun === 'true';

    try {
        const db = admin.firestore();
        const [proposalSnap, userSnap] = await Promise.all([
            db.collection('proposals').where('status', '==', 'pricing_complete').get(),
            db.collection('users').where('role', 'in', APPROVER_ROLES).get()
        ]);
        const pending = collectPending(proposalSnap.docs.map(d => ({ ...d.data(), id: d.id })), Date.now(), minAgeHours);
        const recipients = [...new Set(userSnap.docs.map(d => d.data().email).filter(e => e && e.includes('@')))];

        if (pending.length === 0 || recipients.length === 0) {
            return res.json({ success: true, sent: 0, pending: pending.length, recipients: recipients.length });
        }
        if (dryRun) {
            return res.json({ success: true, dryRun: true, pending, recipients });
        }
        if (!process.env.RESEND_API_KEY) {
            return res.status(503).json({ success: false, error: 'RESEND_API_KEY missing' });
        }

        const resend = new Resend(process.env.RESEND_API_KEY);
        const deadline = deadlineFor(new Date());
        const subject = `Reminder: ${pending.length} quote${pending.length === 1 ? '' : 's'} awaiting approval – please approve by ${deadline}`;
        const html = buildDigestHtml(pending, deadline);
        let sent = 0;
        for (const to of recipients) {
            try {
                const result = await resend.emails.send({ from: FROM_EMAIL, to: [to], subject, html });
                if (result && !result.error) sent += 1;
                else console.warn(`approval-reminders: failed for ${to}:`, result && result.error && result.error.message);
            } catch (err) {
                console.warn(`approval-reminders: error for ${to}:`, err.message);
            }
        }
        res.json({ success: true, sent, pending: pending.length, recipients: recipients.length });
    } catch (error) {
        console.error('approval-reminders failed:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

module.exports = router;
module.exports.collectPending = collectPending;
module.exports.deadlineFor = deadlineFor;
