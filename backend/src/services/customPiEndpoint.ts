import { OPENAI_COMPATIBLE_PROVIDER_ID as legacy, isCustomPiProvider, type AgentProviderInfo, type CustomPiEndpointInput } from 'michi-shared';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { getMichiConfigPaths } from './configPaths';
import { readJsonConfig, updateJsonConfig } from './jsonConfigStore';
import { getUserProviderKey, listUserProviderKeys, setUserProviderKey } from './userKeys';
import { checkFetchUrl } from './webFetch/safeRequest';
import { isBlockedAddress, normalizeHostname } from './webFetch/addressPolicy';

const { configPath } = getMichiConfigPaths();
interface StoredEndpoint { label?: string; baseUrl: string; modelId: string; apiKey: string }
export interface PiEndpoint extends StoredEndpoint { urlFromEnv: boolean; keyFromEnv: boolean }

function normalizeBaseUrl(raw: unknown): string {
  let url: URL;
  try {
    if (typeof raw !== 'string') throw new Error();
    url = new URL(raw.trim());
  } catch { throw new Error('Enter a full Base URL, such as https://api.example.com/v1.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL must use HTTP or HTTPS.');
  if (url.username || url.password || url.search || url.hash) throw new Error('Base URL cannot include credentials, a query or a fragment.');
  if (process.env.MICHI_CLOUD === '1') {
    checkFetchUrl(url.href);
    const host = normalizeHostname(url.hostname);
    if (url.protocol !== 'https:' || (isIP(host) && isBlockedAddress(host))) throw new Error('Cloud endpoints require a public HTTPS address.');
  }
  return url.href.replace(/\/+$/, '');
}

function storedEndpoint(providerId: string, userId?: string): StoredEndpoint | undefined {
  if (process.env.MICHI_CLOUD !== '1') {
    const disk = readJsonConfig(configPath);
    return providerId === legacy ? disk?.customPiEndpoint : disk?.customPiEndpoints?.[providerId];
  }
  if (!userId) return undefined;
  const value = getUserProviderKey(userId, providerId);
  if (!value) return undefined;
  try { return JSON.parse(value); } catch { return undefined; } // Legacy unbound keys have no destination.
}

/** Resolve address and credential together, before any async SDK work. */
export function readCustomPiEndpoint(userId?: string, providerId = legacy): PiEndpoint | undefined {
  if (process.env.MICHI_CLOUD === '1' && !userId) return undefined;
  if (!isCustomPiProvider(providerId)) return undefined;
  const saved = storedEndpoint(providerId, userId);
  const envUrl = providerId === legacy && process.env.OPENAI_COMPATIBLE_BASE_URL?.trim();
  if (!envUrl && !saved?.baseUrl) return undefined;
  let baseUrl: string;
  try { baseUrl = normalizeBaseUrl(envUrl || saved?.baseUrl); } catch {
    // A bad operator setting must neither expose the raw URL (it may contain
    // credentials) nor take down status/catalog reads for other providers.
    return { baseUrl: '', modelId: '', apiKey: '', urlFromEnv: !!envUrl, keyFromEnv: false };
  }
  const bound = saved?.baseUrl === baseUrl ? saved : undefined;
  // A key without its environment URL is never a default for a form URL.
  // Cloud BYOK never reads the operator's key, even for the same URL.
  const envKey = envUrl && process.env.MICHI_CLOUD !== '1' ? process.env.OPENAI_COMPATIBLE_API_KEY?.trim() : undefined;
  return { baseUrl, label: saved?.label, modelId: bound?.modelId ?? '', apiKey: envKey || bound?.apiKey || '',
    urlFromEnv: !!envUrl, keyFromEnv: !!envKey };
}

/** Expand the static Pi marker only AFTER reading any shared catalog cache.
 * Never persist this owner-specific list or include credentials in its rows. */
export function withPiEndpoints(providers: readonly AgentProviderInfo[], userId?: string, canAdd = false): AgentProviderInfo[] {
  const marker = providers.find(p => p.id === legacy && p.customEndpoint);
  if (!marker) return [...providers];
  const ids = process.env.MICHI_CLOUD === '1'
    ? userId ? listUserProviderKeys(userId).map(row => row.provider) : []
    : Object.keys(readJsonConfig(configPath)?.customPiEndpoints ?? {});
  const endpoints: AgentProviderInfo[] = [];
  for (const id of [legacy, ...ids.filter(id => id !== legacy && isCustomPiProvider(id))]) {
    const endpoint = readCustomPiEndpoint(userId, id);
    if (id !== legacy && !endpoint) continue;
    const modelId = endpoint?.modelId ?? '';
    endpoints.push({ ...marker, id, label: endpoint?.label || marker.label, defaultModel: modelId,
      hasKey: !!endpoint?.apiKey, customEndpoint: { modelId, canAdd, baseUrl: endpoint?.baseUrl ?? '',
        urlEditable: canAdd && !endpoint?.urlFromEnv, keyFromEnv: !!endpoint?.keyFromEnv } });
  }
  return providers.flatMap(p => p === marker ? endpoints : [p]);
}

export function endpointTarget(input: CustomPiEndpointInput): string | undefined {
  if (input.providerId !== undefined) {
    if (!isCustomPiProvider(input.providerId)) throw new Error('Invalid endpoint ID.');
    return input.providerId;
  }
  return input.label === undefined ? legacy : undefined;
}

export function writeCustomPiEndpoint(input: CustomPiEndpointInput, userId?: string, desktopRuntime?: string) {
  const target = endpointTarget(input);
  const providerId = target ?? `${legacy}-${randomUUID()}`;
  if (input.label !== undefined && (typeof input.label !== 'string' || !input.label.trim() || input.label.trim().length > 80)) {
    throw new Error('Enter an endpoint name of 1 to 80 characters.');
  }
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  if (typeof input.modelId !== 'string') throw new Error('Model ID must be text.');
  const modelId = input.modelId.trim();
  if (input.apiKey != null && (typeof input.apiKey !== 'string' || !input.apiKey.trim())) throw new Error('Enter an API key.');
  const envUrl = providerId === legacy && process.env.OPENAI_COMPATIBLE_BASE_URL?.trim();
  if (envUrl && normalizeBaseUrl(envUrl) !== baseUrl) throw new Error('Base URL is set by OPENAI_COMPATIBLE_BASE_URL.');
  const keyFromEnv = envUrl && process.env.MICHI_CLOUD !== '1' && process.env.OPENAI_COMPATIBLE_API_KEY?.trim();
  if (keyFromEnv && input.apiKey !== undefined) throw new Error('The endpoint key is set by OPENAI_COMPATIBLE_API_KEY.');
  const merge = (saved?: StoredEndpoint): StoredEndpoint => {
    if (target && target !== legacy && !saved) throw new Error('Unknown endpoint ID.');
    const label = input.label?.trim() ?? saved?.label;
    if (input.apiKey === null) {
      if (saved?.baseUrl !== baseUrl) throw new Error('The saved endpoint changed. Reload Settings before clearing its key.');
      return { label, baseUrl, modelId, apiKey: '' };
    }
    const apiKey = input.apiKey?.trim() || (saved?.baseUrl === baseUrl ? saved.apiKey : '');
    if (!keyFromEnv && !apiKey) throw new Error('Enter an API key for this Base URL.');
    return { label, baseUrl, modelId, apiKey };
  };
  if (process.env.MICHI_CLOUD === '1') {
    if (!userId) throw new Error('An authenticated owner is required.');
    const saved = merge(storedEndpoint(providerId, userId));
    setUserProviderKey(userId, providerId, JSON.stringify(saved));
    return { providerId, modelId };
  }
  updateJsonConfig(configPath, disk => {
    const saved = merge(providerId === legacy ? disk.customPiEndpoint : disk.customPiEndpoints?.[providerId]);
    // When editing the selected endpoint, persist its new model atomically.
    const agent = desktopRuntime ? { ...disk.agent,
      modelByRuntime: { ...disk.agent?.modelByRuntime, [desktopRuntime]: modelId },
    } : disk.agent;
    return providerId === legacy ? { ...disk, agent, customPiEndpoint: saved }
      : { ...disk, agent, customPiEndpoints: { ...disk.customPiEndpoints, [providerId]: saved } };
  });
  return { providerId, modelId };
}
