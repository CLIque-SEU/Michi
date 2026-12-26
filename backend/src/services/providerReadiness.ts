import { hasPiChatGptLogin, piChatGptLogin } from '../agents/pi/piChatGpt';
import type { AgentProviderInfo } from '../agents/types';
import { providerHasNoChatModels, providerUsesAwsCredentials } from '../agents/pi/piProviders';

interface ProviderReadinessOptions {
  keyPresence: Readonly<Record<string, boolean>>;
  resolveOperatorKey: (providerId: string) => string | null;
  hasAwsCredentials: boolean;
}

export interface ProviderReadiness {
  providers: Array<AgentProviderInfo & { hasKey: boolean }>;
  hasRequiredKey: boolean;
}

export async function evaluateProviderReadiness(
  providers: readonly AgentProviderInfo[],
  options: ProviderReadinessOptions,
): Promise<ProviderReadiness> {
  const hasUsableCredentials = (provider: AgentProviderInfo): boolean | Promise<boolean> => {
    if (piChatGptLogin(provider.id)) return hasPiChatGptLogin(provider.id);
    // A cloud endpoint row persists after its key is cleared. Use the bound
    // credential status, not the presence of the encrypted settings row.
    if (provider.customEndpoint && provider.hasKey !== undefined) return provider.hasKey;
    if (providerUsesAwsCredentials(provider.id)) {
      return options.hasAwsCredentials;
    }
    if (provider.requiresUserKey === false) {
      return !!options.resolveOperatorKey(provider.id);
    }
    return !!options.keyPresence[provider.id];
  };

  const providersWithStatus = await Promise.all(providers.map(async (provider) => ({
    ...provider,
    hasKey: await hasUsableCredentials(provider),
  })));

  return {
    providers: providersWithStatus,
    hasRequiredKey: providersWithStatus.some((provider) => provider.hasKey && !providerHasNoChatModels(provider.id)),
  };
}
