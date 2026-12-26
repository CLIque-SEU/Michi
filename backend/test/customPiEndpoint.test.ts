import './isolatedConfigDir';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { OPENAI_COMPATIBLE_PROVIDER_ID as custom } from 'michi-shared';
import { getProviderInfo, listPiModels } from '../src/agents/pi/piProviders';
import { readCustomPiEndpoint, writeCustomPiEndpoint } from '../src/services/customPiEndpoint';
import { getAgentConfig, loadAgentConfig, resolveModel, resolveProvider, resolveReasoning, saveSelectedPiEndpoint, updateAgentConfig } from '../src/services/agentConfig';
import { resetModelDiscoveryForTests } from '../src/agents/pi/providerModelDiscovery';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { getDb, closeDb } from '../src/services/db';
import { chatOwner } from './helpers/owners';
import { clearAllSessions, __resetRuntimeManager } from '../src/agents/sessionRegistry';
import { registerRuntime } from '../src/agents/registry';
import { findRemoteRuntimeDefault } from '../src/services/remoteRuntimeDefault';
import { setupAgentRoutes } from '../src/routes/agent';
import type { Request, Response } from 'express';
import { normalizeAgentStatus } from 'michi-shared';

const env = { ...process.env };
beforeEach(() => {
  delete process.env.OPENAI_COMPATIBLE_BASE_URL;
  delete process.env.OPENAI_COMPATIBLE_API_KEY;
});
afterEach(() => {
  process.env = { ...env };
  resetModelDiscoveryForTests();
});

test('Pi advertises a selectable OpenAI-compatible endpoint without a built-in model or shared key', () => {
  const provider = getProviderInfo('openai-compatible');
  assert.ok(provider);
  assert.equal(provider.defaultModel, '');
  assert.deepEqual(provider.envVars, []);
  assert.ok(!provider.modelLocked);
});

test('a new URL requires a new key, and environment credentials stay with their environment URL', () => {
  const saved = { baseUrl: 'https://first.example/v1', modelId: 'manual/one', apiKey: 'fixture-first' };
  writeCustomPiEndpoint(saved);
  const changed = { baseUrl: 'https://second.example/v1', modelId: 'manual/two' };
  assert.throws(() => writeCustomPiEndpoint(changed), /API key for this Base URL/);
  assert.equal(readCustomPiEndpoint()?.baseUrl, saved.baseUrl);
  process.env.OPENAI_COMPATIBLE_API_KEY = 'fixture-env';
  assert.equal(readCustomPiEndpoint()?.apiKey, saved.apiKey);
  process.env.OPENAI_COMPATIBLE_BASE_URL = changed.baseUrl;
  assert.equal(readCustomPiEndpoint()?.apiKey, 'fixture-env');
  assert.throws(() => writeCustomPiEndpoint(saved), /OPENAI_COMPATIBLE_BASE_URL/);
  delete process.env.OPENAI_COMPATIBLE_API_KEY;
  assert.equal(readCustomPiEndpoint()?.apiKey, '');
});

test('cloud catalog entries belong to the credential owner, URL and current key', async t => {
  process.env.MICHI_CLOUD = '1';
  process.env.MICHI_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  process.env.OPENAI_COMPATIBLE_API_KEY = 'operator-key-unused';
  const baseUrl = 'https://private-models.example/v1';
  const calls: string[] = [];
  t.mock.method(global, 'fetch', async (input: unknown, init: RequestInit) => {
    const credential = new Headers(init.headers).get('authorization')!;
    calls.push(`${input} ${credential}`);
    assert.equal(init.redirect, 'error');
    return Response.json({ data: [{ id: credential.slice(7) }] });
  });
  for (const owner of ['alice', 'bob']) {
    writeCustomPiEndpoint({ baseUrl, modelId: `${owner}-manual`, apiKey: `${owner}-private` }, owner);
    assert.deepEqual((await listPiModels(custom, owner)).map(m => m.model_id), [`${owner}-manual`, `${owner}-private`]);
  }
  closeDb();
  assert.equal(readCustomPiEndpoint('alice')?.apiKey, 'alice-private');
  assert.equal(readCustomPiEndpoint(), undefined);
  assert.deepEqual(await listPiModels(custom), []);
  assert.equal(calls.length, 2);
  writeCustomPiEndpoint({ baseUrl, modelId: 'new-manual', apiKey: 'new-key' }, 'alice');
  assert.deepEqual((await listPiModels(custom, 'alice')).map(m => m.model_id), ['new-manual', 'new-key']);
  assert.throws(() => writeCustomPiEndpoint({ baseUrl: 'https://127.0.0.1/v1', modelId: 'm', apiKey: 'fixture-only' }, 'alice'), /public HTTPS address/);
  assert.ok(!getDb().prepare('SELECT ciphertext FROM user_provider_keys').all().some(row => Buffer.from(row.ciphertext as Buffer).includes('private')));
  closeDb();
});

function cloudRoutes(t: TestContext) {
  process.env.MICHI_CLOUD = '1';
  process.env.MICHI_REQUIRE_AUTH = 'true';
  process.env.MICHI_ADMIN_EMAILS = 'operator@example.test';
  process.env.MICHI_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  t.mock.method(require('../src/services/bedrockCredentials'), 'hasBedrockCredentials', () => false);
  const runtime = new PiRuntime({ spawnBranches: async () => [], saveContext: () => { throw new Error(); }, updateContext: () => { throw new Error(); } });
  registerRuntime(runtime);
  t.after(() => { __resetRuntimeManager(); closeDb(); });
  const router = setupAgentRoutes();
  const call = (method: string, url: string, userId?: string, body?: unknown, query = {}): Promise<{ status: number; body: any }> =>
    new Promise((resolve, reject) => {
      const user = userId ? { id: userId, email: `${userId}@example.test`, emailVerified: true } : undefined;
      const req = { method, url, user, authUser: user, body, query } as Request;
      const res = { statusCode: 200, status(n: number) { this.statusCode = n; return this; },
        json(value: unknown) { resolve({ status: this.statusCode, body: value }); } };
      router(req, res as unknown as Response, reject);
    });
  return call;
}

test('the Settings routes enforce cloud URL write permission and return only owner-scoped endpoint data', async t => {
  const call = cloudRoutes(t);
  for (const owner of ['member', 'operator']) {
    updateAgentConfig({ runtime: 'pi', provider: custom, providerByRuntime: { pi: custom } }, owner);
  }
  const input = { baseUrl: 'https://tenant.example/v1', modelId: 'tenant/private', apiKey: 'fixture-credential' };
  assert.equal((await call('POST', '/agent/provider-endpoint', undefined, input)).status, 401);
  assert.equal((await call('POST', '/agent/provider-endpoint', 'member', input)).status, 403);
  assert.equal((await call('POST', '/agent/provider-endpoint', 'operator', input)).status, 200);
  assert.equal((await call('POST', '/agent/provider-key', 'member', { provider: custom, key: 'unbound-key' })).status, 400);
  const status = (await call('GET', '/agent/status', 'operator')).body;
  assert.ok(!JSON.stringify(status).includes(input.apiKey));
  const own = normalizeAgentStatus(status).providers?.find(p => p.id === custom);
  assert.equal(own?.customEndpoint?.baseUrl, input.baseUrl);
  assert.equal(own?.hasKey, true);
  assert.ok(!JSON.stringify((await call('GET', '/agent/status', 'member')).body).includes('tenant'));
  assert.deepEqual((await call('GET', '/agent/runtime-catalog', 'member', undefined, { runtime: 'pi', provider: custom })).body.models, []);
  process.env.OPENAI_COMPATIBLE_BASE_URL = input.baseUrl;
  assert.equal((await call('POST', '/agent/provider-endpoint', 'member', { ...input, apiKey: 'member-key' })).status, 200);
  assert.equal((await call('POST', '/agent/provider-endpoint', 'member', { ...input, apiKey: null })).status, 200);
  const cleared = normalizeAgentStatus((await call('GET', '/agent/status', 'member')).body);
  assert.equal(cleared.providers?.find(p => p.id === custom)?.hasKey, false);
  assert.equal(readCustomPiEndpoint('operator')?.apiKey, input.apiKey);
});

test('named endpoint management is independent of selection and owner scoped, including inactive Pi catalogs', async t => {
  const call = cloudRoutes(t);
  t.mock.method(global, 'fetch', async () => Response.json({ data: [] }));
  const save = (body: unknown, owner = 'operator') => call('POST', '/agent/provider-endpoint', owner, body);
  const select = (provider: string, owner = 'operator') => call('POST', '/agent/options', owner, { runtime: 'pi', provider });
  const input = { label: 'Team', baseUrl: 'https://team.example/v1', modelId: 'team-model', apiKey: 'fixture-team' };
  updateAgentConfig({ runtime: 'claude', providerByRuntime: { pi: custom }, modelByRuntime: { pi: 'original' } }, 'operator');
  const created = await save(input);
  assert.equal(created.status, 200);
  const { providerId } = created.body;
  assert.match(providerId, /^openai-compatible-.+/);
  assert.equal(resolveProvider('pi', 'operator'), custom);
  assert.equal(resolveModel('pi', 'operator'), 'original');
  const catalog = async (owner: string) => (await call('GET', '/agent/runtime-catalog', owner, undefined, { runtime: 'pi', provider: custom })).body;
  const operator = await catalog('operator');
  assert.ok(!JSON.stringify(operator).includes(input.apiKey));
  const row = operator.providers.find((p: { id: string }) => p.id === providerId);
  assert.equal(row.label, 'Team');
  assert.equal(row.customEndpoint.modelId, 'team-model');
  assert.equal(row.customEndpoint.canAdd, true);
  assert.equal(row.hasKey, true);
  const member = await catalog('member');
  assert.ok(!JSON.stringify(member).includes(providerId));
  assert.equal(member.providers.find((p: { id: string }) => p.id === custom).customEndpoint.canAdd, false);
  assert.equal((await save(input, 'member')).status, 403);
  assert.equal((await save({ ...input, label: ' ' })).status, 400);
  assert.equal((await save({ ...input, baseUrl: 'https://127.0.0.1/v1' })).status, 400);
  assert.equal((await save({ ...input, providerId, baseUrl: 'https://new.example/v1' }, 'member')).status, 403);
  assert.deepEqual(await listPiModels(providerId, 'member'), []);
  assert.equal((await select(providerId, 'member')).status, 400);
  assert.equal((await select(providerId)).status, 200);
  assert.equal(resolveProvider('pi', 'operator'), providerId);
  assert.equal(resolveModel('pi', 'operator'), 'team-model');
  const other = await save({ ...input, label: 'Other', modelId: 'other-model', apiKey: 'fixture-other' });
  assert.equal(resolveModel('pi', 'operator'), 'team-model');
  assert.equal((await select(other.body.providerId)).status, 200);
  assert.equal(resolveModel('pi', 'operator'), 'other-model');
  assert.equal((await select(providerId)).status, 200);
  assert.equal(resolveModel('pi', 'operator'), 'team-model');
  assert.equal((await save({ ...input, providerId, label: 'Renamed', apiKey: undefined })).status, 200);
  assert.equal((await call('POST', '/agent/provider-key', 'operator', { provider: providerId, key: 'unbound' })).status, 400);
  assert.equal((await call('DELETE', `/agent/provider-key/${providerId}`, 'operator')).status, 400);
  assert.equal((await save({ ...input, providerId: 'openai' })).status, 400);
  assert.equal((await save({ ...input, providerId, baseUrl: 'https://other.example/v1', apiKey: undefined })).status, 400);
  assert.equal(readCustomPiEndpoint('operator', providerId)?.apiKey, input.apiKey);
  assert.equal(readCustomPiEndpoint('member', providerId), undefined);
  assert.equal((await save({ ...input, label: 'Renamed', providerId, apiKey: null })).status, 200);
  const status = normalizeAgentStatus((await call('GET', '/agent/status', 'operator')).body);
  const edited = status.providers?.find(p => p.id === providerId);
  assert.equal(edited?.label, 'Renamed');
  assert.equal(edited?.hasKey, false);
  assert.equal(readCustomPiEndpoint('operator', other.body.providerId)?.apiKey, 'fixture-other');
  assert.equal(edited?.customEndpoint?.modelId, input.modelId);
  assert.equal(resolveProvider('pi', 'operator'), providerId);
});

test('remote startup recognizes Pi with only a named endpoint credential', async t => {
  t.mock.method(require('../src/services/bedrockCredentials'), 'hasBedrockCredentials', () => false);
  const pi = new PiRuntime({ spawnBranches: async () => [], saveContext: () => { throw new Error(); }, updateContext: () => { throw new Error(); } });
  const old = readCustomPiEndpoint();
  if (old) writeCustomPiEndpoint({ baseUrl: old.baseUrl, modelId: '', apiKey: null });
  assert.equal(await findRemoteRuntimeDefault([pi], 'pi'), undefined);
  writeCustomPiEndpoint({ label: 'Only', baseUrl: 'https://only.example/v1', modelId: '', apiKey: 'fixture-only' });
  assert.equal(await findRemoteRuntimeDefault([pi], 'pi'), pi);
});

test('desktop named endpoints isolate keys even at the same URL and ignore the legacy environment', () => {
  const baseUrl = 'https://shared.example/v1';
  process.env.OPENAI_COMPATIBLE_BASE_URL = baseUrl;
  process.env.OPENAI_COMPATIBLE_API_KEY = 'legacy-env';
  const input = { baseUrl, modelId: '', label: 'One' };
  assert.throws(() => writeCustomPiEndpoint(input), /API key/);
  const first = writeCustomPiEndpoint({ ...input, apiKey: 'first' }).providerId;
  const second = writeCustomPiEndpoint({ ...input, label: 'Two', apiKey: 'second' }).providerId;
  assert.notEqual(first, second);
  assert.throws(() => writeCustomPiEndpoint({ ...input, providerId: first, baseUrl: 'https://new.example' }), /API key/);
  writeCustomPiEndpoint({ ...input, providerId: first, label: 'Renamed' });
  assert.equal(readCustomPiEndpoint(undefined, first)?.apiKey, 'first');
  assert.equal(readCustomPiEndpoint(undefined, second)?.apiKey, 'second');
  assert.equal(readCustomPiEndpoint()?.apiKey, 'legacy-env');
});

function chatResponse(model: string) {
  const chunk = { id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model };
  return [
    { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: '{"reply":"pong"}' }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ].map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n';
}

async function exerciseSdk(t: TestContext, baseUrl: string, named = false) {
  const model = 'tenant/unlisted';
  const provider = named ? writeCustomPiEndpoint({ baseUrl, modelId: model, label: 'Loopback', apiKey: 'fixture-bound-key' }).providerId : custom;
  updateAgentConfig({ runtime: 'pi', provider, providerByRuntime: { pi: provider } });
  saveSelectedPiEndpoint({ providerId: provider, baseUrl, modelId: model, apiKey: 'fixture-bound-key' }, 'pi');
  loadAgentConfig();
  assert.equal(resolveModel('pi'), model);
  assert.equal(resolveProvider('pi'), provider);
  assert.deepEqual((await listPiModels(provider)).map(m => m.model_id), [model]);
  const cwd = process.env.MICHI_DATA_DIR!;
  configureRuntimeDeps({ dataDir: cwd, historyStore: {
    getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null,
  }, agentConfig: { getAgentConfig, resolveProvider, resolveModel, resolveReasoning } });
  t.mock.method(require('../src/services/piMcpConfig'), 'readPiMcpServers', () => []);
  const runtime = new PiRuntime({ spawnBranches: async () => [], saveContext: () => { throw new Error('Unexpected tool'); },
    updateContext: () => { throw new Error('Unexpected tool'); } });
  t.after(async () => { await runtime.shutdown(); clearAllSessions(); __resetRuntimeDeps(); });
  const options = { cwd, sessionId: 'endpoint-fixture', owner: chatOwner('endpoint-fixture'), provider,
    model, enableFollowUps: false, toolProfile: { restricted: true, allowedToolNames: [] } };
  for (const restoring of [false, true]) {
    const session = restoring ? await runtime.loadSession(options) : await runtime.newSession(options);
    let response = '';
    for await (const event of session.send('Ping')) if (event.kind === 'chunk') response += event.text;
    assert.match(response, /pong/);
    await runtime.releaseSession(session.id);
  }
  // A background Pi request still follows the Pi default while a different
  // runtime is active and its global provider field belongs to that runtime.
  updateAgentConfig({ runtime: 'claude', provider: 'anthropic' });
  assert.deepEqual((await runtime.completeStructured({ system: 'Return JSON.', prompt: 'Ping', schema: {} })).value, { reply: 'pong' });
  assert.equal((await runtime.verifyProviderKey({ provider, key: 'ignore-this-unbound-key' })).ok, true);
}

test('the SDK sends and restores chats, completes JSON and verifies a manual model with a mock HTTP transport', async t => {
  const baseUrl = 'https://fixture.invalid/v1';
  const paths: string[] = [];
  t.mock.method(global, 'fetch', async (input: unknown, init: RequestInit) => {
    const path = String(input).slice(baseUrl.length);
    paths.push(path);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-bound-key');
    if (path === '/models') return new Response(null, { status: 404 });
    assert.equal(path, '/chat/completions');
    assert.equal(JSON.parse(String(init.body)).model, 'tenant/unlisted');
    return new Response(chatResponse('tenant/unlisted'), { headers: { 'content-type': 'text/event-stream' } });
  });
  await exerciseSdk(t, baseUrl);
  assert.deepEqual(paths, ['/models', ...Array(4).fill('/chat/completions')]);
});

test('a loopback HTTP endpoint with no /models serves the actual SDK chat, resume, structured and verification requests', async t => {
  const requests: Array<{ path?: string; auth?: string; model?: string }> = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const model = body.length ? JSON.parse(Buffer.concat(body).toString()).model : undefined;
    requests.push({ path: req.url, auth: req.headers.authorization, model });
    if (req.url === '/v1/models') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(chatResponse(model));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await exerciseSdk(t, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, true);
  assert.deepEqual(requests, [
    { path: '/v1/models', auth: 'Bearer fixture-bound-key', model: undefined },
    ...Array(4).fill({ path: '/v1/chat/completions', auth: 'Bearer fixture-bound-key', model: 'tenant/unlisted' }),
  ]);
});
