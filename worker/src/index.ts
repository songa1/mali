import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { verifyFirebaseIdToken } from './auth';
import { buildReportEmailHtml, escapeHtml, sendResendEmail } from './email';
import { sendWebPushNotification, type PushSubscriptionRecord } from './push';

const DEFAULT_APP_URL = 'https://mali.techinika.com';

export interface Env {
  APP_URL?: string;
  ALLOWED_ORIGINS?: string;
  EMAIL_FROM: string;
  FIREBASE_PROJECT_ID: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT: string;
  RESEND_API_KEY: string;
  ENCRYPTION_KEY: string;
  MALI_KV: KVNamespace;
  MALI_ARCHIVE: R2Bucket;
  MALI_QUEUE: Queue<QueueJob>;
}

const ReportSummarySchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  name: z.string().min(1).max(120).optional(),
  currency: z.string().min(3).max(5).default('RWF'),
  earned: z.string().max(40).default('0'),
  spent: z.string().max(40).default('0'),
  net: z.string().max(40).default('0'),
  overBudgetItems: z
    .array(z.object({ title: z.string().max(100), overBy: z.string().max(40) }))
    .max(20)
    .default([]),
  missedIncome: z
    .array(z.object({ streamName: z.string().max(80), expected: z.string().max(40) }))
    .max(20)
    .default([]),
  outstandingDebts: z
    .array(z.object({ personName: z.string().max(100), remaining: z.string().max(40) }))
    .max(20)
    .default([]),
});

const PushSubscriptionSchema = z.object({
  endpoint: z.string().url().refine((u) => u.startsWith('https://'), 'Push endpoint must use HTTPS'),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().min(16).max(256),
    auth: z.string().min(8).max(128),
  }),
});

type ReportSummary = z.infer<typeof ReportSummarySchema>;

interface StoredReportSchedule {
  uid: string;
  email: string;
  frequency: 'weekly' | 'monthly';
  report: ReportSummary;
  lastSentDate?: string;
  updatedAt: string;
}

type QueueJob =
  | { kind: 'send_report_email'; uid: string; email: string; report: ReportSummary }
  | { kind: 'send_web_push'; uid: string; title: string; body: string; url?: string }
  | { kind: 'send_reset_email'; email: string; link: string; kindLabel: 'confirm' | 'restore' | 'purged' };

type Variables = {
  uid: string;
  email: string;
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

function resolveAllowedOrigin(origin: string | undefined, env: Env): string {
  if (!origin) return '';
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return '';
  }

  const configured = [env.APP_URL || DEFAULT_APP_URL, ...(env.ALLOWED_ORIGINS || '').split(',')]
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw) => {
      try {
        return new URL(raw).origin;
      } catch {
        return raw.replace(/\/$/, '');
      }
    });

  const staticAllowed = new Set<string>([
    'https://mali.techinika.com',
    'http://localhost:3000',
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    ...configured,
  ]);

  if (staticAllowed.has(parsed.origin)) return origin;
  if (parsed.protocol === 'https:' && (parsed.hostname.endsWith('.pages.dev') || parsed.hostname.endsWith('.run.app'))) {
    return origin;
  }
  return '';
}

app.use(
  '/api/*',
  cors({
    origin: (origin, c) => resolveAllowedOrigin(origin, c.env),
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
    maxAge: 86400,
  }),
);

async function checkRateLimit(kv: KVNamespace, key: string, maxRequests: number, windowSeconds: number): Promise<boolean> {
  const raw = await kv.get(key);
  const count = raw ? parseInt(raw, 10) : 0;
  if (count >= maxRequests) return false;
  await kv.put(key, String(count + 1), { expirationTtl: windowSeconds });
  return true;
}

// Auth middleware for protected /api/* routes
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/account/reset-confirm' || c.req.path === '/api/account/restore') {
    return next();
  }
  const authHeader = c.req.header('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return c.json({ error: 'Unauthorized' }, 401);
  try {
    const verified = await verifyFirebaseIdToken(token, c.env.FIREBASE_PROJECT_ID);
    c.set('uid', verified.uid);
    c.set('email', verified.email || '');
    return next();
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Invalid token' }, 401);
  }
});

// Send report immediately via Resend (rate-limited: 5/hour per user)
app.post('/api/reports/send-now', async (c) => {
  const uid = c.get('uid');
  const email = c.get('email');
  if (!email) return c.json({ error: 'User email not present in token' }, 400);

  const allowed = await checkRateLimit(c.env.MALI_KV, `rl:report:${uid}`, 5, 3600);
  if (!allowed) return c.json({ error: 'Rate limit exceeded' }, 429);

  const report = ReportSummarySchema.parse(await c.req.json());

  await c.env.MALI_QUEUE.send({
    kind: 'send_report_email',
    uid,
    email,
    report,
  });

  return c.json({ ok: true });
});

// Sync user's weekly/monthly scheduled digest preferences and latest summary snapshot to KV for daily Cron
app.post('/api/reports/schedule', async (c) => {
  const uid = c.get('uid');
  const email = c.get('email');
  const payload = z
    .object({
      frequency: z.enum(['off', 'weekly', 'monthly']),
      report: ReportSummarySchema.optional(),
    })
    .parse(await c.req.json());

  const kvKey = `sched:${uid}`;
  if (payload.frequency === 'off') {
    await c.env.MALI_KV.delete(kvKey);
    return c.json({ ok: true, frequency: 'off' });
  }
  if (!email) return c.json({ error: 'User email not present in token' }, 400);
  if (!payload.report) return c.json({ error: 'Report summary required for active schedule' }, 400);

  const existingRaw = await c.env.MALI_KV.get(kvKey);
  const existing = existingRaw ? (JSON.parse(existingRaw) as StoredReportSchedule) : null;

  const record: StoredReportSchedule = {
    uid,
    email,
    frequency: payload.frequency,
    report: payload.report,
    lastSentDate: existing?.lastSentDate,
    updatedAt: new Date().toISOString(),
  };
  await c.env.MALI_KV.put(kvKey, JSON.stringify(record));
  return c.json({ ok: true, frequency: payload.frequency });
});

// Register Web Push subscription for authenticated user
app.post('/api/push/register', async (c) => {
  const uid = c.get('uid');
  const subscription = PushSubscriptionSchema.parse(await c.req.json()) as PushSubscriptionRecord;
  const kvKey = `push:${uid}`;
  const raw = await c.env.MALI_KV.get(kvKey);
  const current: PushSubscriptionRecord[] = raw ? JSON.parse(raw) : [];
  const filtered = current.filter((item) => item.endpoint !== subscription.endpoint);
  const next = [subscription, ...filtered].slice(0, 10);
  await c.env.MALI_KV.put(kvKey, JSON.stringify(next));
  return c.json({ ok: true, count: next.length });
});

// Unregister a Web Push subscription endpoint for authenticated user
app.post('/api/push/unregister', async (c) => {
  const uid = c.get('uid');
  const { endpoint } = z.object({ endpoint: z.string().url() }).parse(await c.req.json());
  const kvKey = `push:${uid}`;
  const raw = await c.env.MALI_KV.get(kvKey);
  const current: PushSubscriptionRecord[] = raw ? JSON.parse(raw) : [];
  const next = current.filter((item) => item.endpoint !== endpoint);
  if (next.length === 0) {
    await c.env.MALI_KV.delete(kvKey);
  } else {
    await c.env.MALI_KV.put(kvKey, JSON.stringify(next));
  }
  return c.json({ ok: true, count: next.length });
});

// Trigger Web Push notification for a user event
app.post('/api/push/trigger', async (c) => {
  const uid = c.get('uid');
  const payload = z
    .object({
      title: z.string().min(1).max(120),
      body: z.string().min(1).max(400),
      url: z.string().max(120).optional(),
    })
    .parse(await c.req.json());

  await c.env.MALI_QUEUE.send({
    kind: 'send_web_push',
    uid,
    title: payload.title,
    body: payload.body,
    url: payload.url,
  });
  return c.json({ ok: true });
});

// Step 1 of Account Reset: Generate single-use 30-min KV confirmation token and email link via Resend
app.post('/api/account/reset-request', async (c) => {
  const uid = c.get('uid');
  const email = c.get('email');
  const allowed = await checkRateLimit(c.env.MALI_KV, `rl:reset:${uid}`, 3, 3600);
  if (!allowed) return c.json({ error: 'Too many reset requests' }, 429);

  const token = crypto.randomUUID();
  await c.env.MALI_KV.put(`reset_confirm:${token}`, JSON.stringify({ uid, email }), {
    expirationTtl: 1800, // 30 minutes
  });

  const appUrl = (c.env.APP_URL || DEFAULT_APP_URL).replace(/\/$/, '');
  const confirmLink = `${appUrl}/reset-confirm?token=${token}`;
  await c.env.MALI_QUEUE.send({
    kind: 'send_reset_email',
    email,
    link: confirmLink,
    kindLabel: 'confirm',
  });
  return c.json({ ok: true });
});

// Step 2 of Account Reset: Verify KV token, archive JSON snapshot to R2 (30-day retention), email restore link via Resend
app.post('/api/account/reset-confirm', async (c) => {
  const { token, snapshot } = z
    .object({ token: z.string().uuid(), snapshot: z.record(z.unknown()).optional() })
    .parse(await c.req.json());

  const recordRaw = await c.env.MALI_KV.get(`reset_confirm:${token}`);
  if (!recordRaw) return c.json({ error: 'Token expired or invalid' }, 400);
  await c.env.MALI_KV.delete(`reset_confirm:${token}`);

  const { uid, email } = JSON.parse(recordRaw) as { uid: string; email: string };
  const archiveKey = `archives/${uid}/${Date.now()}.json`;
  const restoreToken = crypto.randomUUID();

  await c.env.MALI_ARCHIVE.put(
    archiveKey,
    JSON.stringify({ uid, exportedAt: new Date().toISOString(), snapshot: snapshot ?? {} }),
    {
      customMetadata: {
        uid,
        email,
        purgeAfter: String(Date.now() + 30 * 24 * 3600 * 1000),
      },
    },
  );

  await c.env.MALI_KV.put(`restore:${restoreToken}`, JSON.stringify({ uid, archiveKey }), {
    expirationTtl: 30 * 24 * 3600,
  });

  const appUrl = (c.env.APP_URL || DEFAULT_APP_URL).replace(/\/$/, '');
  await c.env.MALI_QUEUE.send({
    kind: 'send_reset_email',
    email,
    link: `${appUrl}/restore?token=${restoreToken}`,
    kindLabel: 'restore',
  });

  return c.json({ ok: true, archiveKey });
});

// Restore snapshot within 30 days
app.get('/api/account/restore', async (c) => {
  const token = c.req.query('token') || '';
  if (!z.string().uuid().safeParse(token).success) {
    return c.json({ error: 'Restore link expired or invalid' }, 404);
  }
  const raw = await c.env.MALI_KV.get(`restore:${token}`);
  if (!raw) return c.json({ error: 'Restore link expired or invalid' }, 404);

  const { archiveKey } = JSON.parse(raw) as { uid: string; archiveKey: string };
  const obj = await c.env.MALI_ARCHIVE.get(archiveKey);
  if (!obj) return c.json({ error: 'Archive no longer exists' }, 404);

  const data = await obj.json();
  return c.json({ ok: true, archive: data });
});

app.get('/health', (c) => c.json({ status: 'ok', service: 'mali-worker' }));

function isDigestDueToday(schedule: StoredReportSchedule, now: Date): boolean {
  const todayIso = now.toISOString().slice(0, 10);
  if (schedule.lastSentDate === todayIso) return false;

  if (schedule.frequency === 'weekly') {
    const dayOfWeek = now.getUTCDay(); // 1 = Monday
    if (dayOfWeek !== 1) return false;
    if (!schedule.lastSentDate) return true;
    const diffDays = (now.getTime() - new Date(`${schedule.lastSentDate}T00:00:00Z`).getTime()) / (24 * 3600 * 1000);
    return diffDays >= 6;
  }

  if (schedule.frequency === 'monthly') {
    const dayOfMonth = now.getUTCDate();
    if (dayOfMonth !== 1) return false;
    if (!schedule.lastSentDate) return true;
    return schedule.lastSentDate.slice(0, 7) !== todayIso.slice(0, 7);
  }

  return false;
}

export default {
  fetch: app.fetch,

  // Queue consumer for fan-out of Resend email reports, reset emails, and Web Push
  async queue(batch: MessageBatch<QueueJob>, env: Env): Promise<void> {
    const emailFrom = env.EMAIL_FROM || 'Mali <reports@resend.dev>';
    for (const msg of batch.messages) {
      const job = msg.body;
      try {
        if (job.kind === 'send_report_email') {
          const html = buildReportEmailHtml({
            to: job.email,
            name: job.report.name || job.email.split('@')[0] || 'User',
            periodLabel: job.report.month,
            currency: job.report.currency,
            earned: job.report.earned,
            spent: job.report.spent,
            net: job.report.net,
            overBudgetItems: job.report.overBudgetItems,
            missedIncome: job.report.missedIncome,
            outstandingDebts: job.report.outstandingDebts,
            appUrl: (env.APP_URL || DEFAULT_APP_URL).replace(/\/$/, ''),
          });
          await sendResendEmail({
            apiKey: env.RESEND_API_KEY,
            from: emailFrom,
            to: job.email,
            subject: `Your Mali report (${job.report.month})`,
            html,
          });
        } else if (job.kind === 'send_reset_email') {
          const subjectMap = {
            confirm: 'Confirm Mali account reset (30 min link)',
            restore: 'Mali account reset — 30-day restore link',
            purged: 'Mali 30-day archive permanently deleted',
          };
          const safeLink = escapeHtml(job.link);
          const headingCopy =
            job.kindLabel === 'confirm'
              ? 'Use the link below within 30 minutes to archive a 30-day backup of your data and reset your Mali account.'
              : job.kindLabel === 'restore'
                ? 'Your Mali account was reset. You can restore or download your archived backup within 30 days using the link below.'
                : 'Your 30-day Mali account reset archive has now been permanently deleted.';
          await sendResendEmail({
            apiKey: env.RESEND_API_KEY,
            from: emailFrom,
            to: job.email,
            subject: subjectMap[job.kindLabel],
            html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:24px;color:#0F172A;max-width:520px;"><h2 style="color:#0D7A5F;margin-bottom:8px;">Mali</h2><p style="font-size:14px;line-height:1.5;color:#334155;">${escapeHtml(headingCopy)}</p><p style="margin-top:16px;"><a href="${safeLink}" style="display:inline-block;background:#0D7A5F;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;padding:12px 18px;border-radius:10px;">Continue to Mali</a></p><p style="font-size:12px;color:#64748B;margin-top:16px;word-break:break-all;">${safeLink}</p></div>`,
          });
        } else if (job.kind === 'send_web_push') {
          const kvKey = `push:${job.uid}`;
          const raw = await env.MALI_KV.get(kvKey);
          const subs: PushSubscriptionRecord[] = raw ? JSON.parse(raw) : [];
          if (subs.length > 0 && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
            const activeSubs: PushSubscriptionRecord[] = [];
            let pruned = false;
            for (const sub of subs) {
              const result = await sendWebPushNotification({
                subscription: sub,
                payload: {
                  title: job.title,
                  body: job.body,
                  url: job.url || '/',
                },
                vapidPublicKey: env.VAPID_PUBLIC_KEY,
                vapidPrivateKey: env.VAPID_PRIVATE_KEY,
                vapidSubject: env.VAPID_SUBJECT || 'mailto:hello@example.com',
              });
              if (result.expired) {
                pruned = true;
              } else {
                activeSubs.push(sub);
              }
            }
            if (pruned) {
              if (activeSubs.length === 0) await env.MALI_KV.delete(kvKey);
              else await env.MALI_KV.put(kvKey, JSON.stringify(activeSubs));
            }
          }
        }
        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },

  // Daily Cron Trigger: dispatch due weekly/monthly email digests and purge R2 archives older than 30 days
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const now = new Date();
    const nowMs = now.getTime();
    const todayIso = now.toISOString().slice(0, 10);

    // 1. Dispatch scheduled weekly/monthly digests stored in KV
    let kvCursor: string | undefined;
    do {
      const page = await env.MALI_KV.list({ prefix: 'sched:', cursor: kvCursor });
      for (const entry of page.keys) {
        const raw = await env.MALI_KV.get(entry.name);
        if (!raw) continue;
        try {
          const schedule = JSON.parse(raw) as StoredReportSchedule;
          if (isDigestDueToday(schedule, now)) {
            await env.MALI_QUEUE.send({
              kind: 'send_report_email',
              uid: schedule.uid,
              email: schedule.email,
              report: schedule.report,
            });
            await env.MALI_QUEUE.send({
              kind: 'send_web_push',
              uid: schedule.uid,
              title: `Your ${schedule.frequency} Mali summary is ready`,
              body: `Net: ${schedule.report.net} · Spent: ${schedule.report.spent}`,
              url: '/reports',
            });
            schedule.lastSentDate = todayIso;
            await env.MALI_KV.put(entry.name, JSON.stringify(schedule));
          }
        } catch {
          // Skip malformed KV entry
        }
      }
      kvCursor = page.list_complete ? undefined : page.cursor;
    } while (kvCursor);

    // 2. Purge R2 reset archives older than 30 days
    let r2Cursor: string | undefined;
    do {
      const listed = await env.MALI_ARCHIVE.list({ prefix: 'archives/', cursor: r2Cursor });
      for (const obj of listed.objects) {
        const purgeAfter = Number(obj.customMetadata?.purgeAfter || '0');
        if (purgeAfter > 0 && nowMs >= purgeAfter) {
          const email = obj.customMetadata?.email;
          await env.MALI_ARCHIVE.delete(obj.key);
          if (email) {
            await env.MALI_QUEUE.send({
              kind: 'send_reset_email',
              email,
              link: (env.APP_URL || DEFAULT_APP_URL).replace(/\/$/, ''),
              kindLabel: 'purged',
            });
          }
        }
      }
      r2Cursor = listed.truncated ? listed.cursor : undefined;
    } while (r2Cursor);
  },
};
