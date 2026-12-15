import { getEnv } from '../config/env.js';

export async function runCloudflareLlm(params: {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
}): Promise<string | null> {
  const env = getEnv();
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN) {
    return null;
  }

  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${env.CLOUDFLARE_LLM_MODEL}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
        max_tokens: params.maxTokens ?? 180,
      }),
    });

    if (!res.ok) {
      console.warn('[Cloudflare AI] LLM request failed:', res.status);
      return null;
    }

    const data = (await res.json()) as {
      result?: { response?: unknown };
    };
    const raw = data.result?.response;
    if (typeof raw === 'string') return raw.trim() || null;
    if (raw && typeof raw === 'object') return JSON.stringify(raw);
    return null;
  } catch (err) {
    console.warn('[Cloudflare AI] LLM error:', err);
    return null;
  }
}

export async function runCloudflareStt(audioBuffer: ArrayBuffer): Promise<string | null> {
  const env = getEnv();
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN) {
    return null;
  }

  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${env.CLOUDFLARE_STT_MODEL}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        'Content-Type': 'application/octet-stream',
      },
      body: audioBuffer,
    });

    if (!res.ok) return null;
    const data = (await res.json()) as { result?: { text?: string } };
    return data.result?.text?.trim() || null;
  } catch {
    return null;
  }
}
