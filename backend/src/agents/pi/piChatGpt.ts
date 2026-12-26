import { piLoginProvider as piChatGptLogin } from 'michi-shared';
import { getMichiConfigPaths } from '../../services/configPaths';
import { readJsonConfig, updateJsonConfig } from '../../services/jsonConfigStore';
import { isPersonalLocalBackend } from '../../services/remoteAccess';

export { piChatGptLogin };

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

/** Resolve the user's scope against trusted SDK models only. No extension or
 * models.json entry can supply a destination for subscription credentials. */
export async function piLoginPreferences(provider: string, models: readonly { id: string }[]) {
  const login = piChatGptLogin(provider);
  if (!login || !await hasPiChatGptLogin(provider)) return;
  const { loadPiCodingAgent } = await import('./piSdkHarness');
  const sdk = await loadPiCodingAgent();
  const dir = sdk.getAgentDir();
  const settings = sdk.SettingsManager.create(dir, dir, { projectTrusted: false });
  const patterns = settings.getEnabledModels();
  const preferred = new Map<string, string | undefined>();
  if (Array.isArray(patterns) && patterns.every(pattern => typeof pattern === 'string')) {
    const { scopedModels } = await sdk.resolveModelScopeWithDiagnostics(patterns, { getAvailable: () => models });
    for (const { model, thinkingLevel } of scopedModels) preferred.set(model.id, thinkingLevel);
  }
  if (!preferred.size && settings.getDefaultProvider() === login) {
    const id = settings.getDefaultModel();
    if (models.some(model => model.id === id)) preferred.set(id, undefined);
  }
  return {
    preferred,
    thinking: (id: string) => preferred.get(id) ?? settings.getModelThinkingLevel(login, id) ?? settings.getDefaultThinkingLevel(),
  };
}
