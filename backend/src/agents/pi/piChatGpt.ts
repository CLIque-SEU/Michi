import { getMichiConfigPaths } from '../../services/configPaths';
import { readJsonConfig, updateJsonConfig } from '../../services/jsonConfigStore';
import { isPersonalLocalBackend } from '../../services/remoteAccess';

/** The CLI's modern login shares its SDK id with ordinary OpenAI API keys.
 * Michi keeps the two choices separate, including when both are configured. */
export function piChatGptLogin(provider: string): 'openai' | 'openai-codex' | undefined {
  if (provider === 'openai-chatgpt') return 'openai';
  if (provider === 'openai-codex') return provider;
  return undefined;
}

const { configPath } = getMichiConfigPaths();

function enabled(provider: string): boolean {
  if (!isPersonalLocalBackend() || !piChatGptLogin(provider)) return false;
  try { return readJsonConfig(configPath)?.piChatGptAccess?.[provider] === true; }
  catch { return false; }
}

/** A local Settings probe only checks credential shape. No token refresh. */
async function signedIn(provider: string): Promise<boolean> {
  const login = piChatGptLogin(provider);
  if (!login || !isPersonalLocalBackend()) return false;
  try {
    const { loadPiCodingAgent } = await import('./piSdkHarness');
    const sdk = await loadPiCodingAgent();
    const entry = sdk.readStoredCredential(login);
    return entry?.type === 'oauth' && typeof entry.access === 'string' && !!entry.access.trim()
      && typeof entry.refresh === 'string' && !!entry.refresh.trim() && Number.isFinite(entry.expires);
  } catch { return false; }
}

export async function piLoginStatus() {
  const status = async (id: string) => ({ signedIn: await signedIn(id), enabled: enabled(id) });
  return { 'openai-chatgpt': await status('openai-chatgpt'), 'openai-codex': await status('openai-codex') };
}

export async function setPiLoginAccess(provider: string, allow: boolean): Promise<boolean> {
  if (!isPersonalLocalBackend() || !piChatGptLogin(provider) || (allow && !await signedIn(provider))) return false;
  updateJsonConfig(configPath, disk => ({
    ...disk, piChatGptAccess: { ...disk.piChatGptAccess, [provider]: allow },
  }));
  return true;
}

export async function hasPiChatGptLogin(provider: string): Promise<boolean> {
  return enabled(provider) && signedIn(provider);
}

/** Resolve per model request, including after tool calls. Only Pi owns the
 * file lock, refresh and rotation; never attach its store to an AgentSession. */
export async function piChatGptAccess(provider: string, signal?: AbortSignal): Promise<string> {
  const login = piChatGptLogin(provider);
  if (!login || !enabled(provider)) throw new Error('Connect the Pi login under Settings → Providers on a personal local backend.');
  signal?.throwIfAborted();
  try {
    if (await signedIn(provider)) {
      const { loadPiCodingAgent } = await import('./piSdkHarness');
      const sdk = await loadPiCodingAgent();
      const runtime = await sdk.ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
      const result = await runtime.getAuth(login, { signal });
      // Logout or replacement by an API key between the two reads must fail closed.
      if (result?.source === 'OAuth' && result.auth.apiKey && enabled(provider)) return result.auth.apiKey;
    }
  } catch {
    // OAuth errors can include the upstream response body.
    signal?.throwIfAborted();
  }
  throw new Error(`ChatGPT login unavailable. Run pi and use /login ${login}.`);
}
