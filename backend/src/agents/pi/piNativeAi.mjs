import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { findEnvKeys, streamSimple as compatStreamSimple } from '@earendil-works/pi-ai/compat';
export * from '@earendil-works/pi-ai/compat';

// Built-in factories only. Their registry uses in-memory storage and needs no
// refresh, network access, or pi-coding-agent user directory.
const registry = builtinModels();
export const getModel = registry.getModel.bind(registry);
export const getModels = registry.getModels.bind(registry);

export function describeNativeProviders() {
  // Pi does not re-export its default resolver. Resolve it beside the pinned
  // SDK at build time; the packaged server consumes only the resulting IDs.
  const resolver = new URL('core/model-resolver.js', import.meta.resolve('@earendil-works/pi-coding-agent'));
  const { findProviderDefault } = createRequire(import.meta.url)(fileURLToPath(resolver));
  // findEnvKeys lists *configured* names. Supply a value for every name it
  // probes so the build records the SDK's ordered bindings, independent of
  // the builder's own environment. Only names enter the bundle.
  const configured = new Proxy({}, { get: () => 'configured' });
  return registry.getProviders().map(provider => {
    const chat = provider.getModels();
    return {
      id: provider.id,
      name: provider.name,
      loginName: provider.auth.oauth?.name,
      recommendedModel: findProviderDefault(registry, provider.id, chat)?.id,
      apiKeyLabel: provider.auth.apiKey?.name ?? `${provider.name} access token`,
      envVars: findEnvKeys(provider.id, configured) ?? [],
      defaultModel: chat[0]?.id ?? '',
      supportsReasoning: chat.some(model => model.reasoning),
    };
  });
}

export function streamSimple(model, context, options) {
  const builtin = registry.getModel(model.provider, model.id);
  if (options?.apiKey && builtin?.api === model.api && builtin.baseUrl === model.baseUrl && registry.getProvider(model.provider)?.auth.apiKey) {
    // Provider-owned headers and endpoint config (e.g. Cloudflare account
    // IDs) are resolved by the SDK with this explicit Michi credential.
    return registry.streamSimple(model, context, options);
  }
  // The host supplies AWS options for Bedrock. Raw OAuth tokens and custom
  // descriptors also keep their existing compat API dispatch.
  return compatStreamSimple(model, context, options);
}
