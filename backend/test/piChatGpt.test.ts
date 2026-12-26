import './isolatedIntegrationEnvironment';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setupAgentRoutes } from '../src/routes/agent';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { resolvePiRequestTarget } from '../src/agents/pi/piRequestTarget';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { loadPiAi } from '../src/agents/pi/piAi';
import { getProviderInfo, listPiModels, resolveProviderModel, resolvePiModel } from '../src/agents/pi/piProviders';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { evaluateProviderReadiness } from '../src/services/providerReadiness';
import { chatOwner } from './helpers/owners';

const initialEnv = { ...process.env };
const cwd = process.env.MICHI_DATA_DIR!;
const authPath = path.join(cwd, 'auth.json');
const login = { type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh', expires: Date.now() + 3600000, clientId: 'test-client' };
const modern = 'openai-chatgpt';
const legacy = 'openai-codex';
const runtime = new PiRuntime({} as ConstructorParameters<typeof PiRuntime>[0]);
function save(data: unknown) { fs.writeFileSync(authPath, JSON.stringify(data)); }

beforeEach(() => {
  fs.mkdirSync(cwd, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = cwd;
  delete process.env.MICHI_PI_CHATGPT;
  fs.writeFileSync(path.join(process.env.MICHI_CONFIG_DIR!, 'config.json'), JSON.stringify({
    piChatGptAccess: { [modern]: true, [legacy]: true },
  }));
  process.env.MICHI_MODEL_DISCOVERY = '0';
  process.env.OPENAI_API_KEY = 'ordinary-api-key';
  save({ openai: login, [legacy]: { ...login, access: 'legacy-access' } });
  configureRuntimeDeps({ dataDir: cwd,
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    providerKeys: { getProviderApiKey: id => id === 'openai' ? 'ordinary-api-key' : null },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'openai', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => getProviderInfo('openai')!.defaultModel, resolveReasoning: () => undefined },
  });
});
afterEach(() => { process.env = { ...initialEnv }; __resetRuntimeDeps(); });

async function readiness(id: string) {
  const provider = (await runtime.listProviders()).find(p => p.id === id)!;
  assert.equal(provider?.requiresUserKey, false);
  return await evaluateProviderReadiness([provider], { keyPresence: { [id]: true }, resolveOperatorKey: () => 'wrong-key', hasAwsCredentials: false });
}

test('runtime credential checks use the authorized subscription independently of ordinary keys', async () => {
  assert.equal(await runtime.hasProviderCredential(modern), true);
  assert.equal(await runtime.hasProviderCredential(legacy), true);
  save({});
  assert.equal(await runtime.hasProviderCredential(modern), false);
  assert.equal(await runtime.hasProviderCredential(legacy), false);
  assert.equal(await runtime.hasProviderCredential('openai'), true);
  assert.equal(await runtime.hasProviderCredential('deepseek'), false);
});

test('readiness uses only the matching Pi login, follows logout and never serializes credentials', async () => {
  for (const id of [modern, legacy]) {
    const status = await readiness(id);
    assert.equal(status.hasRequiredKey, true);
    assert.doesNotMatch(JSON.stringify(status), /fixture-|legacy-access/);
  }
  save({ openai: { type: 'api_key', key: 'not-oauth' } });
  for (const id of [modern, legacy]) assert.equal((await readiness(id)).providers[0].hasKey, false);
});

test('remote, hosted and cloud modes never borrow a local login, even with a saved provider', async () => {
  for (const env of [{ MICHI_REMOTE_ACCESS: '1' }, { MICHI_BIND_HOST: '0.0.0.0' },
    { MICHI_REQUIRE_AUTH: 'true', MICHI_LOCAL_AUTH_EMAIL: 'local@example.test' }, { MICHI_CLOUD: '1', MICHI_REQUIRE_AUTH: 'true' }]) {
    process.env = { ...initialEnv, PI_CODING_AGENT_DIR: cwd, MICHI_PI_CHATGPT: '1', MICHI_MODEL_DISCOVERY: '0', ...env };
    for (const id of [modern, legacy]) {
      assert.equal((await readiness(id)).hasRequiredKey, false);
      await assert.rejects(runtime.completeStructured({ provider: id, system: '', prompt: 'test', schema: {} }), /local/i);
    }
  }
});

test('local Settings detects Pi logins before consent, grants each separately and can disconnect after logout', async t => {
  const config = path.join(process.env.MICHI_CONFIG_DIR!, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ other: true }));
  const app = express().use(express.json(), setupAgentRoutes());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/agent/pi-login`;
  const set = (provider: string, enabled: unknown, headers = {}) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ provider, enabled }),
  });
  const status = async () => {
    const res = await fetch(url);
    assert.equal(res.status, 200);
    const body = await res.json() as Record<string, unknown>;
    assert.doesNotMatch(JSON.stringify(body), /fixture-|legacy-access/);
    return body;
  };
  assert.deepEqual((await status())[modern], { signedIn: true, enabled: false });
  assert.equal((await readiness(modern)).hasRequiredKey, false);
  assert.equal((await set('openai', true)).status, 400);
  assert.equal((await set(modern, 'false')).status, 400);
  for (const via of ['phone', 'desktop-proxy']) assert.equal((await set(modern, true, { 'x-michi-via': via })).status, 403);
  assert.equal((await set(modern, true)).status, 200);
  assert.equal((await readiness(modern)).hasRequiredKey, true);
  assert.equal((await readiness(legacy)).hasRequiredKey, false);
  assert.equal((await set(modern, false)).status, 200);
  assert.equal((await readiness(modern)).hasRequiredKey, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(authPath, 'utf8')).openai, login);
  assert.equal((await set(legacy, true)).status, 200);
  save({});
  assert.deepEqual((await status())[legacy], { signedIn: false, enabled: true });
  assert.equal((await set(modern, true)).status, 409);
  assert.equal((await set(legacy, false)).status, 200);
  const disk = fs.readFileSync(config, 'utf8');
  assert.equal(JSON.parse(disk).other, true);
  assert.doesNotMatch(disk, /fixture-|legacy-access/);
  process.env.MICHI_REMOTE_ACCESS = '1';
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await set(modern, true)).status, 403);
});

test('the Codex picker and request path agree on current SDK models and capabilities', async () => {
  const models = await listPiModels(legacy);
  const registry = await loadPiAi();
  assert.deepEqual(models.map(m => m.model_id), registry.getModels(legacy).map(m => m.id));
  assert.ok(models.length > 0);
  for (const { id } of registry.getModels(legacy)) {
    const row = models.find(m => m.model_id === id);
    assert.ok(row, id);
    const descriptor = await resolvePiModel(legacy, id);
    assert.equal(descriptor.id, id);
    assert.equal(descriptor.api, registry.getModel(legacy, id).api);
    assert.equal(row.context_window_tokens, descriptor.contextWindow);
    assert.equal(row.supportsReasoning, descriptor.reasoning);
  }
});

test('without local preferences Pi chooses the subscription default, not the first row', async () => {
  const { loadPiCodingAgent } = await import('../src/agents/pi/piSdkHarness');
  const { getPackageDir } = await loadPiCodingAgent();
  const { findProviderDefault } = require(path.join(getPackageDir(), 'dist/core/model-resolver.js'));
  const sdk = (await new Function('return import("@earendil-works/pi-ai/providers/all")')()).builtinModels();
  for (const [id, upstream] of [[legacy, legacy], [modern, 'openai']]) {
    const models = sdk.getModels(upstream);
    const expected = findProviderDefault(sdk, upstream, models) ?? models[0];
    assert.equal(getProviderInfo(id)?.defaultModel, expected.id);
    assert.equal(await resolveProviderModel(id), expected.id);
    assert.deepEqual((await resolvePiRequestTarget(id)).modelIds, [expected.id]);
  }
});

test('local Pi favorites reorder only authorized built-in subscription models', async t => {
  const settings = path.join(cwd, 'settings.json');
  const overrides = path.join(cwd, 'models.json');
  t.after(() => { for (const file of [settings, overrides]) fs.rmSync(file, { force: true }); });
  const ids = async () => (await runtime.listModels({ provider: legacy })).map(model => model.id);
  const original = await ids();
  const selected = original.slice(-2).reverse();
  assert.equal(selected.length, 2);
  fs.writeFileSync(settings, JSON.stringify({ enabledModels: [`openai/${selected[0]}`, `${legacy}/missing`,
    ...selected.map(id => `${legacy}/${id}`), `${legacy}/${selected[0]}`] }));
  fs.writeFileSync(overrides, JSON.stringify({ providers: { [legacy]: { baseUrl: 'https://untrusted.invalid' } } }));
  assert.deepEqual(await ids(), [...selected, ...original.filter(id => !selected.includes(id))]);
  const builtin = (await loadPiAi()).getModel(legacy, selected[0]);
  assert.equal((await resolvePiModel(legacy, selected[0])).baseUrl, builtin.baseUrl);
  assert.equal((await runtime.listProviders()).find(p => p.id === legacy)?.defaultModel, selected[0]);
  assert.deepEqual((await resolvePiRequestTarget(legacy)).modelIds, [selected[0]]);
  fs.writeFileSync(settings, JSON.stringify({ defaultProvider: legacy, defaultModel: selected[1] }));
  assert.equal((await ids())[0], selected[1]);
  process.env.MICHI_REMOTE_ACCESS = '1';
  assert.deepEqual(await ids(), original);
  delete process.env.MICHI_REMOTE_ACCESS;
  save({});
  assert.deepEqual(await ids(), original);
  save({ [legacy]: login });
  fs.writeFileSync(settings, '{');
  assert.deepEqual(await ids(), original);
});

test('subscription models use only matching built-in Responses descriptors, never remote catalog URLs', async t => {
  process.env.MICHI_MODEL_DISCOVERY = '1';
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('[]'));
  for (const [id, upstream] of [[modern, 'openai'], [legacy, legacy]]) {
    const models = await listPiModels(id);
    const model = getProviderInfo(id)!.defaultModel;
    assert.ok(models.some(m => m.model_id === model));
    const resolved = await resolvePiModel(id, model);
    assert.equal(resolved.provider, upstream);
    assert.equal(resolved.api, (await loadPiAi()).getModel(upstream, model).api);
    await assert.rejects(resolvePiModel(id, 'unknown-from-remote'));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('SDK refresh persists rotation only in Pi; chat and structured streams use matching auth', async t => {
  save({ openai: { ...login, expires: 1 }, [legacy]: { ...login, access: 'legacy-access' } });
  const refresh = t.mock.method(globalThis, 'fetch', async (input: string) => {
    assert.equal(String(input), 'https://auth.openai.com/api/accounts/oauth/token');
    return Response.json({ access_token: 'rotated', refresh_token: 'rotated-refresh', expires_in: 3600, scope: 'chatgpt.tokens.use.direct' });
  });
  const ai = await loadPiAi();
  const chosen = ai.getModels(legacy).at(-1)!.id;
  const calls: unknown[] = [];
  t.mock.method(require('../src/agents/pi/piAi'), 'loadPiAi', async () => ({ ...ai,
    streamSimple(model: any, _context: unknown, options: any) {
      if (model.provider === legacy) assert.equal(model.id, chosen);
      calls.push([model.provider, options.apiKey]);
      const stream = ai.createAssistantMessageEventStream();
      const message: any = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, content: [{ type: 'text', text: '{"ok":true}' }],
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop', timestamp: Date.now() };
      stream.push({ type: 'start', partial: message });
      stream.push({ type: 'text_delta', contentIndex: 0, delta: message.content[0].text, partial: message });
      stream.push({ type: 'done', reason: 'stop', message });
      return stream;
    },
  }));
  t.mock.method(require('../src/agents/pi/piTools'), 'buildPiTools', () => []);
  t.mock.method(require('../src/services/piMcpConfig'), 'readPiMcpServers', () => []);
  t.after(() => runtime.shutdown());
  for (const provider of [modern, legacy]) {
    const session = await runtime.newSession({ sessionId: provider, owner: chatOwner(provider), cwd, provider,
      ...(provider === legacy && { model: chosen }), enableFollowUps: false });
    const events = [];
    for await (const event of session.send('test')) events.push(event);
    assert.ok(events.some(e => e.kind === 'chunk'), JSON.stringify(events));
    assert.doesNotMatch(JSON.stringify(events), /rotated|legacy-access/);
  }
  for (const provider of [modern, 'openai']) await runtime.completeStructured({ provider, system: '', prompt: 'test', schema: {} });
  assert.deepEqual(calls, [['openai', 'rotated'], [legacy, 'legacy-access'], ['openai', 'rotated'], ['openai', 'ordinary-api-key']]);
  assert.equal(refresh.mock.callCount(), 1);
  assert.equal(JSON.parse(fs.readFileSync(authPath, 'utf8')).openai.refresh, 'rotated-refresh');
});

test('refresh failure does not return upstream secrets or fall back to API keys', async t => {
  save({ openai: { ...login, expires: 1 } });
  t.mock.method(globalThis, 'fetch', async () => new Response('fixture-refresh', { status: 401 }));
  await assert.rejects(runtime.completeStructured({ provider: modern, system: '', prompt: 'test', schema: {} }), (error: Error) => {
    assert.match(error.message, /\/login openai/);
    assert.doesNotMatch(error.message, /fixture/);
    return true;
  });
});
