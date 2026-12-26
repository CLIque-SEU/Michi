import { isCustomPiProvider } from 'michi-shared';
import { readCustomPiEndpoint } from '../../services/customPiEndpoint';
import { getRuntimeDeps } from '../runtimeDeps';
import { piChatGptLogin } from './piChatGpt';
import { explicitPiApiKey, getModelAttemptIds, providerUsesAwsCredentials, resolveProviderModel } from './piProviders';

/** Pi's per-runtime provider memory survives a switch to another default runtime. */
export function configuredPiProvider(ownerUserId?: string): string {
  const { agentConfig } = getRuntimeDeps();
  return agentConfig.resolveProvider?.('pi', ownerUserId) ?? agentConfig.getAgentConfig(ownerUserId).provider;
}

/** Snapshot the request's endpoint and key before the SDK loads or a session resumes. */
export async function resolvePiRequestTarget(requestedProvider?: string | null, requestedModel?: string | null, ownerUserId?: string) {
  const { agentConfig, providerKeys } = getRuntimeDeps();
  const configured = configuredPiProvider(ownerUserId);
  const provider = requestedProvider || configured;
  const endpoint = isCustomPiProvider(provider) ? readCustomPiEndpoint(ownerUserId, provider) : undefined;
  // The saved model belongs to the saved provider. An explicitly chosen other
  // provider starts on its own model, including the custom URL's saved ID.
  const model = requestedModel || (provider === configured ? agentConfig.resolveModel('pi', ownerUserId) : undefined) || endpoint?.modelId;
  const modelIds = !model && piChatGptLogin(provider)
    ? [await resolveProviderModel(provider)] : getModelAttemptIds(provider, model);
  const apiKey = isCustomPiProvider(provider) ? endpoint?.apiKey || null
    : providerUsesAwsCredentials(provider) || piChatGptLogin(provider) ? null : explicitPiApiKey(provider, providerKeys.getProviderApiKey(provider, ownerUserId));
  return { provider, modelIds, endpoint, apiKey };
}
