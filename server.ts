import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';

interface JwkKey {
  kid: string;
  n: string;
  e: string;
  kty: string;
  alg: string;
}

interface AuthedRequest extends Request {
  uid?: string;
}

const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cachedJwks: { keys: JwkKey[]; expiresAt: number } | null = null;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function loadFirebaseProjectId(): string {
  const envId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '';
  if (envId) return envId;

  const configPath = path.resolve(import.meta.dirname, 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        projectId?: string;
      };
      if (parsed.projectId) return parsed.projectId;
    } catch {
      return '';
    }
  }
  return '';
}

function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
  const padded =
    input.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (input.length % 4)) % 4);
  const buf = Buffer.from(padded, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

async function fetchJwks(forceRefresh = false): Promise<JwkKey[]> {
  if (!forceRefresh && cachedJwks && Date.now() < cachedJwks.expiresAt) {
    return cachedJwks.keys;
  }
  const res = await fetch(JWKS_URL);
  if (!res.ok) {
    throw new Error('Failed to fetch Firebase public keys');
  }
  const body = (await res.json()) as { keys: JwkKey[] };
  cachedJwks = { keys: body.keys, expiresAt: Date.now() + 3600_000 };
  return body.keys;
}

async function verifyFirebaseIdToken(
  token: string,
  projectId: string,
): Promise<{ uid: string }> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(
    Buffer.from(base64UrlToUint8Array(headerB64)).toString('utf8'),
  ) as { kid?: string; alg?: string };
  const payload = JSON.parse(
    Buffer.from(base64UrlToUint8Array(payloadB64)).toString('utf8'),
  ) as {
    sub?: string;
    aud?: string;
    iss?: string;
    exp?: number;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }
  if (!projectId) {
    throw new Error('Server Firebase project ID is not configured');
  }
  if (payload.aud !== projectId) throw new Error('Token audience mismatch');
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token issuer mismatch');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) throw new Error('Token expired');
  if (!payload.sub) throw new Error('Token missing subject');

  let keys = await fetchJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('Matching JWKS key not found');

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const encoded = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signedData = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  signedData.set(encoded);
  const signature = base64UrlToUint8Array(sigB64);

  const valid = await globalThis.crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signature,
    signedData,
  );
  if (!valid) throw new Error('Invalid token signature');

  return { uid: payload.sub };
}

function checkRateLimit(uid: string): boolean {
  const now = Date.now();
  const existing = rateBuckets.get(uid);
  if (!existing || now >= existing.resetAt) {
    rateBuckets.set(uid, { count: 1, resetAt: now + 10 * 60 * 1000 });
    return true;
  }
  if (existing.count >= 20) return false;
  existing.count += 1;
  return true;
}

const AiInsightsRequestSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  currency: z.string().min(1).max(8),
  earned: z.number().finite().min(0).max(1e12),
  spent: z.number().finite().min(0).max(1e12),
  totalCharges: z.number().finite().min(0).max(1e12),
  chargesCount: z.number().int().min(0).max(10000),
  savingsRatePct: z.number().finite().min(-1000).max(100),
  openIOwe: z.number().finite().min(0).max(1e12),
  openTheyOwe: z.number().finite().min(0).max(1e12),
  categoryBreakdown: z
    .array(
      z.object({
        category: z.string().min(1).max(40),
        label: z.string().min(1).max(60),
        spent: z.number().finite().min(0).max(1e12),
        cap: z.number().finite().min(0).max(1e12).optional(),
      }),
    )
    .max(12),
  budgetItems: z
    .array(
      z.object({
        id: z.string().min(1).max(120),
        title: z.string().min(1).max(100),
        category: z.enum(['necessities', 'debts', 'receivables', 'purchases', 'investments', 'savings']),
        plannedAmount: z.number().finite().min(0).max(1e12),
        actualAmount: z.number().finite().min(0).max(1e12),
      }),
    )
    .max(25),
  monthlyTrend: z
    .array(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        earned: z.number().finite().min(0).max(1e12),
        spent: z.number().finite().min(0).max(1e12),
        charges: z.number().finite().min(0).max(1e12),
      }),
    )
    .max(6),
});

interface RawAiInsightsResponse {
  headline: string;
  summary: string;
  habits: {
    title: string;
    detail: string;
    tone: 'good' | 'warn' | 'tip';
  }[];
  adjustments: {
    targetType: 'budget_item' | 'category_limit' | 'general';
    targetId?: string;
    category?: 'necessities' | 'debts' | 'receivables' | 'purchases' | 'investments' | 'savings';
    title: string;
    currentAmount?: number;
    suggestedAmount?: number;
    reason: string;
  }[];
}

const InsightsResponseSchema = {
  type: Type.OBJECT,
  properties: {
    headline: {
      type: Type.STRING,
      description: 'Short 6-10 word headline summarizing spending vs plan this month.',
    },
    summary: {
      type: Type.STRING,
      description: 'Concise 1-2 sentence synthesis of spending habits and cashflow.',
    },
    habits: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          detail: { type: Type.STRING },
          tone: { type: Type.STRING, enum: ['good', 'warn', 'tip'] },
        },
        required: ['title', 'detail', 'tone'],
      },
    },
    adjustments: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          targetType: {
            type: Type.STRING,
            enum: ['budget_item', 'category_limit', 'general'],
          },
          targetId: {
            type: Type.STRING,
            description: 'Exact budgetItems[].id when targetType is budget_item.',
          },
          category: {
            type: Type.STRING,
            enum: ['necessities', 'debts', 'receivables', 'purchases', 'investments', 'savings'],
            description: 'Target category when targetType is category_limit.',
          },
          title: { type: Type.STRING },
          currentAmount: { type: Type.NUMBER },
          suggestedAmount: { type: Type.NUMBER },
          reason: { type: Type.STRING },
        },
        required: ['targetType', 'title', 'reason'],
      },
    },
  },
  required: ['headline', 'summary', 'habits', 'adjustments'],
};

function truncateTo2Decimals(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  const truncated = Math.trunc(Math.abs(n) * 100 + 1e-9) / 100;
  return truncated === 0 ? 0 : sign * truncated;
}

function stripJsonCodeFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function sanitizeInsightsPayload(
  raw: RawAiInsightsResponse,
  req: z.infer<typeof AiInsightsRequestSchema>,
): RawAiInsightsResponse {
  const validItemIds = new Set(req.budgetItems.map((b) => b.id));
  const validCategories = new Set(['necessities', 'debts', 'receivables', 'purchases', 'investments', 'savings']);

  const habits = (raw.habits || []).slice(0, 3).map((h) => ({
    title: String(h.title || '').slice(0, 80),
    detail: String(h.detail || '').slice(0, 180),
    tone: (h.tone === 'good' || h.tone === 'warn' || h.tone === 'tip'
      ? h.tone
      : 'tip') as 'good' | 'warn' | 'tip',
  }));

  const adjustments = (raw.adjustments || [])
    .slice(0, 3)
    .map((adj) => {
      let targetType = adj.targetType;
      let targetId = adj.targetId;
      let category = adj.category;

      if (targetType === 'budget_item') {
        if (!targetId || !validItemIds.has(targetId)) {
          targetType = 'general';
          targetId = undefined;
        }
      } else if (targetType === 'category_limit') {
        if (!category || !validCategories.has(category)) {
          targetType = 'general';
          category = undefined;
        }
        targetId = undefined;
      } else {
        targetId = undefined;
      }

      const suggestedAmount =
        typeof adj.suggestedAmount === 'number' && Number.isFinite(adj.suggestedAmount)
          ? Math.max(0, truncateTo2Decimals(adj.suggestedAmount))
          : undefined;
      const currentAmount =
        typeof adj.currentAmount === 'number' && Number.isFinite(adj.currentAmount)
          ? Math.max(0, truncateTo2Decimals(adj.currentAmount))
          : undefined;

      return {
        targetType,
        ...(targetId ? { targetId } : {}),
        ...(category ? { category } : {}),
        title: String(adj.title || '').slice(0, 80),
        ...(currentAmount !== undefined ? { currentAmount } : {}),
        ...(suggestedAmount !== undefined ? { suggestedAmount } : {}),
        reason: String(adj.reason || '').slice(0, 160),
      };
    });

  return {
    headline: String(raw.headline || 'Spending overview').slice(0, 110),
    summary: String(raw.summary || '').slice(0, 260),
    habits,
    adjustments,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  const projectId = loadFirebaseProjectId();

  async function requireFirebaseAuth(
    req: AuthedRequest,
    res: Response,
    next: NextFunction,
  ) {
    const authHeader = req.header('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      const verified = await verifyFirebaseIdToken(token, projectId);
      req.uid = verified.uid;
      next();
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid authentication token',
      });
    }
  }

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.post(
    '/api/ai/insights',
    requireFirebaseAuth,
    async (req: AuthedRequest, res: Response) => {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        res.status(503).json({
          error: 'AI insights are unavailable because GEMINI_API_KEY is not configured.',
        });
        return;
      }

      const uid = req.uid || 'anonymous';
      if (!checkRateLimit(uid)) {
        res.status(429).json({
          error: 'Too many AI insight requests. Please wait a few minutes and try again.',
        });
        return;
      }

      const parsed = AiInsightsRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid financial summary payload',
        });
        return;
      }

      const payload = parsed.data;
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const systemInstruction = [
        'You are a practical personal finance coach analyzing a user monthly spending and budget summary.',
        'Keep every string concise so the insights fit in a compact card.',
        'Provide 2 to 3 specific habit observations grounded strictly in the provided numbers.',
        'Provide 1 to 3 realistic personalized budget adjustments.',
        'When recommending a change to a specific item from budgetItems, set targetType="budget_item", copy the exact id into targetId, and provide numeric currentAmount and suggestedAmount (up to 2 decimal places).',
        'When recommending a monthly category cap change (necessities, debts, receivables, purchases, investments, or savings), set targetType="category_limit", set category, and provide numeric currentAmount and suggestedAmount (up to 2 decimal places).',
        'If transfer/withdrawal charges (totalCharges) are notable relative to spent, include a brief fee-reduction tip.',
        'Never invent IDs or numbers not supported by the summary.',
      ].join(' ');

      try {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Analyze this monthly financial snapshot and suggest compact personalized budget adjustments:\n${JSON.stringify(payload)}`,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: InsightsResponseSchema,
          },
        });

        const rawText = response.text;
        if (!rawText) {
          res.status(502).json({ error: 'Empty response from Gemini' });
          return;
        }

        const json = JSON.parse(stripJsonCodeFences(rawText)) as RawAiInsightsResponse;
        const clean = sanitizeInsightsPayload(json, payload);
        res.json({
          ...clean,
          generatedAt: new Date().toISOString(),
        });
      } catch (err) {
        console.error('Gemini insights error:', err);
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to generate AI insights',
        });
      }
    },
  );

  // Ensure /api/* middleware/JSON parser errors return JSON instead of HTML 500
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API middleware error:', err);
    const status =
      typeof err === 'object' &&
      err !== null &&
      'status' in err &&
      typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(status).json({ error: message });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
