/**
 * Email reminders for scheduled "watch today" videos.
 *
 * The user pastes their own email + an app password in Studio → Settings, and
 * the daily job sends the reminder from their own mailbox (default Gmail SMTP;
 * override host/port with NOTIFY_SMTP_HOST / NOTIFY_SMTP_PORT). We never return
 * the stored password to the client.
 */

import nodemailer from "nodemailer";
import { User, VaultVideo } from "./models.js";

const SMTP_HOST = process.env.NOTIFY_SMTP_HOST || "smtp.gmail.com";
const SMTP_PORT = Number(process.env.NOTIFY_SMTP_PORT || 465);
const STUDIO_URL = process.env.STUDIO_URL || "https://videosearchai.netlify.app";

function dayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function endOfToday() {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d;
}

function transportFor(user) {
  const email = user?.notify?.email?.trim();
  const pass = user?.notify?.smtpPass;
  if (!email || !pass) return null;
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: email, pass },
  });
}

function watchUrl(v) {
  return v.videoUrl || `https://www.youtube.com/watch?v=${v.videoId}`;
}

function renderEmail(displayName, today, overdue) {
  const name = displayName || "there";
  const li = (v, tag) => `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #e6e9ee;">
        <a href="${watchUrl(v)}" style="color:#0b7a4b;text-decoration:none;font-weight:700;font-size:15px;">
          ${escapeHtml(v.videoTitle || v.videoId)}
        </a>
        ${tag ? `<span style="color:#b06a00;font-size:12px;font-weight:600;"> · ${tag}</span>` : ""}
      </td>
    </tr>`;
  const rows = [
    ...today.map((v) => li(v, "")),
    ...overdue.map((v) => li(v, "still waiting")),
  ].join("");
  const count = today.length + overdue.length;
  return `
  <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#1a2027;">
    <div style="padding:24px 24px 8px;">
      <div style="font-size:13px;font-weight:700;color:#12b477;letter-spacing:0.02em;">VIDEOSEARCH · YOUR PLAN FOR TODAY</div>
      <h1 style="font-size:24px;margin:10px 0 4px;">Hi ${escapeHtml(name)}, ${count} to watch today</h1>
      <p style="color:#5b6570;font-size:14px;margin:0 0 12px;">
        You set these aside for today. Watch one now while it's on your mind.
      </p>
    </div>
    <table style="width:100%;border-collapse:collapse;padding:0 24px;">
      <tbody>${rows}</tbody>
    </table>
    <div style="padding:20px 24px 28px;">
      <a href="${STUDIO_URL}/schedule" style="display:inline-block;background:#12b477;color:#04140c;font-weight:800;text-decoration:none;padding:12px 20px;border-radius:10px;font-size:14px;">
        Open my schedule
      </a>
      <p style="color:#9aa3ad;font-size:12px;margin:18px 0 0;">
        You're getting this because email reminders are on in VideoSearch Studio.
        Turn them off any time in Settings.
      </p>
    </div>
  </div>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]
  );
}

/** Send one user's reminder now, ignoring the once-per-day guard. Returns a status. */
export async function sendReminderNow(user) {
  const transport = transportFor(user);
  if (!transport) return { ok: false, message: "Add your email and app password first." };

  const due = await VaultVideo.find({
    userId: user.userId,
    scheduledFor: { $ne: null, $lte: endOfToday() },
    completed: { $ne: true },
  })
    .sort({ scheduledFor: 1 })
    .lean();

  const start = startOfToday();
  const today = due.filter((v) => new Date(v.scheduledFor) >= start);
  const overdue = due.filter((v) => new Date(v.scheduledFor) < start);

  if (!today.length && !overdue.length) {
    return { ok: true, message: "Nothing is due today — no email sent." };
  }

  await transport.sendMail({
    from: user.notify.email,
    to: user.notify.email,
    subject: `🎬 ${today.length + overdue.length} to watch today — VideoSearch`,
    html: renderEmail(user.displayName, today, overdue),
  });
  return { ok: true, message: `Sent to ${user.notify.email}.` };
}

/** Send a quick test email to confirm the credentials work. */
export async function sendTestEmail(user) {
  const transport = transportFor(user);
  if (!transport) return { ok: false, message: "Add your email and app password first." };
  await transport.sendMail({
    from: user.notify.email,
    to: user.notify.email,
    subject: "✅ VideoSearch reminders are on",
    html: `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1a2027;">
      <h2>You're all set.</h2>
      <p>When you schedule a video to watch, VideoSearch will email you the morning it's due.</p>
    </div>`,
  });
  return { ok: true, message: `Test email sent to ${user.notify.email}.` };
}

/**
 * Daily sweep: for every user with reminders on who hasn't been emailed today,
 * send their "watch today" list. Guarded by notify.lastSentDay so a user gets
 * at most one reminder per day even though this runs on an interval.
 */
export async function runDailyNotify() {
  const today = dayKey();
  const users = await User.find({
    "notify.enabled": true,
    "notify.email": { $ne: "" },
    "notify.smtpPass": { $ne: "" },
    "notify.lastSentDay": { $ne: today },
  }).lean();

  let sent = 0;
  for (const u of users) {
    try {
      const result = await sendReminderNow(u);
      // Mark the day as handled whether or not there was anything to send, so we
      // don't re-scan this user every interval today.
      await User.updateOne(
        { userId: u.userId },
        { $set: { "notify.lastSentDay": today } }
      );
      if (result.ok && /Sent to/.test(result.message)) sent++;
    } catch (err) {
      console.error(`[notify] ${u.userId} failed:`, err.message);
    }
  }
  if (sent) console.log(`[notify] sent ${sent} reminder email(s)`);
  return sent;
}

/** Start the once-a-day sweep (checks every 30 min; the day guard does the rest). */
export function startNotifyLoop() {
  const tick = () => runDailyNotify().catch((e) => console.error("[notify]", e));
  setTimeout(tick, 20_000); // shortly after boot
  setInterval(tick, 30 * 60_000);
}
