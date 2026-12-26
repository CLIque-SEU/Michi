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

export function evaluateProviderReadiness(
  providers: readonly AgentProviderInfo[],
  options: ProviderReadinessOptions,
): ProviderReadiness {
  const hasUsableCredentials = (provider: AgentProviderInfo): boolean => {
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

  const providersWithStatus = providers.map((provider) => ({
    ...provider,
    hasKey: hasUsableCredentials(provider),
  }));

  return {
    providers: providersWithStatus,
    hasRequiredKey: providersWithStatus.some((provider) => provider.hasKey && !providerHasNoChatModels(provider.id)),
  };
}
