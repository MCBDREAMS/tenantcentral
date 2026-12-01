import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { secrets } from 'base44:runtime';

const DEFAULT_MODEL = 'grok-4.7';
const MAX_MESSAGES = 40;
const MAX_CHARS = 24000;
const ROLES = ['user', 'assistant', 'system'];

// Per-user daily budget for the app-owned xAI key. Without a cap a signed-in user
// could loop this function and run up an unbounded third-party bill.
const MAX_CALLS_PER_DAY = 80;
const MAX_CHARS_PER_DAY = 500000;

// Talks to the xAI Grok API (OpenAI-compatible chat completions) on behalf of a
// signed-in app user. Bounded input, single fixed upstream host, key server-side.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth
      .me()
      .catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));

    const incoming = Array.isArray(body.messages) ? body.messages : [];
    const messages = incoming
      .filter((m) => m && typeof m.content === 'string' && ROLES.includes(m.role))
      .slice(-MAX_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));

    if (!messages.some((m) => m.role === 'user')) {
      return Response.json({ error: 'At least one user message is required' }, { status: 400 });
    }

    if (typeof body.system === 'string' && body.system.trim()) {
      messages.unshift({ role: 'system', content: body.system.slice(0, 12000) });
    }

    const model =
      typeof body.model === 'string' && /^grok-[a-z0-9.\-]{1,40}$/i.test(body.model)
        ? body.model
        : DEFAULT_MODEL;

    // ── Per-user daily budget ────────────────────────────────────────────────
    // Counted per UTC day on the caller's own usage record, before any paid call.
    const day = new Date().toISOString().slice(0, 10);
    const callChars = messages.reduce((n, m) => n + m.content.length, 0);
    const usageRows = await base44.asServiceRole.entities.AiUsage.filter({
      user_email: user.email,
      day,
    });
    const usage = usageRows[0];
    if (
      usage &&
      ((usage.calls || 0) >= MAX_CALLS_PER_DAY ||
        (usage.chars || 0) + callChars > MAX_CHARS_PER_DAY)
    ) {
      return Response.json(
        {
          error: `Daily Grok limit reached (${MAX_CALLS_PER_DAY} requests / ${MAX_CHARS_PER_DAY.toLocaleString()} characters). The budget resets at 00:00 UTC.`,
        },
        { status: 429 }
      );
    }
    if (usage) {
      await base44.asServiceRole.entities.AiUsage.update(usage.id, {
        calls: (usage.calls || 0) + 1,
        chars: (usage.chars || 0) + callChars,
      });
    } else {
      await base44.asServiceRole.entities.AiUsage.create({
        user_email: user.email,
        day,
        calls: 1,
        chars: callChars,
      });
    }

    const apiKey = secrets.get('XAI_API_KEY');
    if (!apiKey) {
      return Response.json(
        { error: 'XAI_API_KEY is not set. Add it on the app Secrets page to enable Grok.' },
        { status: 500 }
      );
    }

    const res = await fetch('https://api.x.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, messages, stream: false }),
      signal: AbortSignal.timeout(120000),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      const detail = data?.error?.message || data?.error || `xAI returned ${res.status}`;
      const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
      return Response.json({ error: text }, { status: 502 });
    }

    const content = data?.choices?.[0]?.message?.content || '';
    if (!content) {
      return Response.json({ error: 'Grok returned an empty response' }, { status: 502 });
    }

    return Response.json({
      content,
      model: data?.model || model,
      usage: data?.usage || null,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}