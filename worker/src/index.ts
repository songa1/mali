import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { verifyFirebaseIdToken } from './auth';
import { buildReportEmailHtml, sendResendEmail } from './email';

const DEFAULT_APP_URL = 'https://mali.techinika.com';

export interface Env {
  APP_URL?: string;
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

type ReportSummary = z.infer<typeof ReportSummarySchema>;

type QueueJob =
  | { kind: 'send_report_email'; uid: string; email: string; report: ReportSummary }
  | { kind: 'send_web_push'; uid: string; title: string; body: string; url?: string }
  | { kind: 'send_reset_email'; email: string; link: string; kindLabel: 'confirm' | 'restore' | 'purged' };

type Variables = {
  uid: string;
  email: string;
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use('*', cors());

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
  const confirmLink = `${appUrl}/api/account/reset-confirm?token=${token}`;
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
  const raw = await c.env.MALI_KV.get(`restore:${token}`);
  if (!raw) return c.json({ error: 'Restore link expired or invalid' }, 404);

  const { archiveKey } = JSON.parse(raw) as { uid: string; archiveKey: string };
  const obj = await c.env.MALI_ARCHIVE.get(archiveKey);
  if (!obj) return c.json({ error: 'Archive no longer exists' }, 404);

  const data = await obj.json();
  return c.json({ ok: true, archive: data });
});

app.get('/health', (c) => c.json({ status: 'ok', service: 'mali-worker' }));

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
          await sendResendEmail({
            apiKey: env.RESEND_API_KEY,
            from: emailFrom,
            to: job.email,
            subject: subjectMap[job.kindLabel],
            html: `<div style="font-family:sans-serif;padding:24px;color:#0F172A;"><h2 style="color:#0D7A5F;">Mali</h2><p>Action link: <a href="${job.link}">${job.link}</a></p></div>`,
          });
        }
        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },

  // Daily Cron Trigger: purge R2 archives older than 30 days
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const now = Date.now();
    const listed = await env.MALI_ARCHIVE.list({ prefix: 'archives/' });
    for (const obj of listed.objects) {
      const purgeAfter = Number(obj.customMetadata?.purgeAfter || '0');
      if (purgeAfter > 0 && now >= purgeAfter) {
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
  },
};
