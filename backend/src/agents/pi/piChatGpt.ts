import { isPersonalLocalBackend } from '../../services/remoteAccess';

/** The CLI's modern login shares its SDK id with ordinary OpenAI API keys.
 * Michi keeps the two choices separate, including when both are configured. */
export function piChatGptLogin(provider: string): 'openai' | 'openai-codex' | undefined {
  if (provider === 'openai-chatgpt') return 'openai';
  if (provider === 'openai-codex') return provider;
  return undefined;
}

function enabled(): boolean {
  return process.env.MICHI_PI_CHATGPT === '1' && isPersonalLocalBackend();
}

/** Status must neither refresh a token nor load the CLI store on shared hosts. */
export async function hasPiChatGptLogin(provider: string): Promise<boolean> {
  const login = piChatGptLogin(provider);
  if (!login || !enabled()) return false;
  try {
    const { loadPiCodingAgent } = await import('./piSdkHarness');
    const sdk = await loadPiCodingAgent();
    const entry = sdk.readStoredCredential(login);
    return entry?.type === 'oauth' && typeof entry.access === 'string' && !!entry.access.trim()
      && typeof entry.refresh === 'string' && !!entry.refresh.trim() && Number.isFinite(entry.expires);
  } catch { return false; }
}

/** Resolve per model request, including after tool calls. Only Pi owns the
 * file lock, refresh and rotation; never attach its store to an AgentSession. */
export async function piChatGptAccess(provider: string, signal?: AbortSignal): Promise<string> {
  const login = piChatGptLogin(provider);
  if (!login || !enabled()) throw new Error('Pi ChatGPT requires MICHI_PI_CHATGPT=1 on a personal local backend.');
  signal?.throwIfAborted();
  try {
    if (await hasPiChatGptLogin(provider)) {
      const { loadPiCodingAgent } = await import('./piSdkHarness');
      const sdk = await loadPiCodingAgent();
      const runtime = await sdk.ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
      const result = await runtime.getAuth(login, { signal });
      // Logout or replacement by an API key between the two reads must fail closed.
      if (result?.source === 'OAuth' && result.auth.apiKey) return result.auth.apiKey;
    }
  } catch {
    // OAuth errors can include the upstream response body.
    signal?.throwIfAborted();
  }
  throw new Error(`ChatGPT login unavailable. Run pi and use /login ${login}.`);
}
