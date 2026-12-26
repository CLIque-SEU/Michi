import { test, expect, type Page } from '@playwright/test';
import { installMockApi, bootWithWorkspace } from '../fixtures/mockApi';
import { openSettings } from '../fixtures/shell';

async function installPiCatalog(page: Page, feature?: 'endpoint' | 'login') {
  let connected = false;
  await installMockApi(page, {
    custom: async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');

      if (feature === 'login' && path === '/agent/pi-login') {
        if (route.request().method() === 'POST') {
          const { provider, enabled } = route.request().postDataJSON();
          expect(provider).toBe('openai-codex');
          connected = enabled;
        }
        await route.fulfill({ json: { 'openai-codex': { signedIn: true, enabled: connected } } });
        return true;
      }
      if (path === '/agent/status') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            runtime: 'pi',
            label: 'Pi (multi-provider)',
            capabilities: {
              modes: false,
              permissions: true,
              models: true,
              providerModels: true,
              reasoning: true,
              supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'],
              apiKeys: true,
              warmSessions: false,
              saveContext: true,
              spawnBranches: true,
            },
            availableRuntimes: [{ id: 'pi', label: 'Pi (multi-provider)', available: true }],
            provider: 'openrouter',
            providers: [
              ...(feature === 'login' ? [{
                id: 'openai-codex', label: 'Example subscription', keyLabel: '', envVars: [],
                defaultModel: 'example', supportsReasoning: true, hasKey: connected, requiresUserKey: false,
              }] : []),
              ...(feature === 'endpoint' ? [{
                id: 'openai-compatible', label: 'OpenAI-compatible', keyLabel: 'Key', envVars: [],
                defaultModel: '', supportsReasoning: false, hasKey: false, customEndpoint: { canAdd: true },
              }] : []), {
              id: 'openrouter',
              label: 'OpenRouter',
              keyLabel: 'OpenRouter API key',
              keyUrl: 'https://openrouter.ai/keys',
              envVars: ['OPENROUTER_API_KEY'],
              defaultModel: 'stealth/ox-alpha',
              supportsReasoning: true,
              hasKey: true,
            }],
            model: 'stealth/ox-alpha',
            reasoning: 'high',
            hasRequiredKey: true,
          }),
        });
        return true;
      }

      if (path === '/agent/models' || path === '/agent/runtime-catalog') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            models: [
              { id: 'stealth/ox-alpha', label: 'Ox Alpha', description: 'Reasoning model for coding' },
              { id: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6' },
              { id: 'google/gemini-3-pro', label: 'Gemini 3 Pro' },
            ],
            sanitizedModel: null,
            providers: [],
            capabilities: null,
          }),
        });
        return true;
      }

      return false;
    },
  });
  await bootWithWorkspace(page, 'Model Filter Workspace');
  return openSettings(page, 'Runtime (global)');
}

test('New chats opens the composer model picker under its chip, inside the window', async ({ page }, testInfo) => {
  const settings = await installPiCatalog(page);

  const chip = settings.getByRole('button', { name: /^New chats Pi/ });
  await expect(chip).toContainText('Ox Alpha');
  await chip.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker.getByRole('menuitemradio', { name: 'Ox Alpha' })).toBeVisible();
  await expect(picker.getByRole('slider', { name: 'Thinking effort' })).toBeVisible();

  const chipBox = (await chip.boundingBox())!;
  const pickerBox = (await picker.boundingBox())!;
  expect(pickerBox.y).toBeGreaterThan(chipBox.y + chipBox.height - 1);
  expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: testInfo.outputPath('new-chats-picker.png'), fullPage: true });

  // Esc closes the picker and leaves Settings open, focus on the chip.
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(chip).toBeFocused();
});

test('a saved API key is a status the size of the buttons beside it', async ({ page }, testInfo) => {
  const settings = await installPiCatalog(page);

  const status = settings.getByText('Key saved', { exact: true });
  await expect(status).toBeVisible();
  await expect(settings.getByLabel('OpenRouter API key')).toHaveCount(0);
  const boxes = await Promise.all([
    status.boundingBox(),
    ...['Verify', 'Replace…', 'Clear'].map((name) => settings.getByRole('button', { name, exact: true }).boundingBox()),
  ]);
  const [statusBox, ...buttonBoxes] = boxes.map((box) => box!);
  for (const box of buttonBoxes) {
    expect(Math.abs(box.height - statusBox.height)).toBeLessThan(0.5);
    expect(Math.abs((box.y + box.height / 2) - (statusBox.y + statusBox.height / 2))).toBeLessThan(0.5);
  }
  const font = (locator: typeof status) => locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.fontSize, style.lineHeight, style.paddingTop, style.paddingLeft, style.borderTopWidth, style.borderTopLeftRadius];
  });
  expect(await font(status)).toEqual(await font(settings.getByRole('button', { name: 'Verify', exact: true })));
  await page.screenshot({ path: testInfo.outputPath('api-key-saved.png'), fullPage: true });

  await settings.getByRole('button', { name: 'Replace…', exact: true }).click();
  const field = settings.getByLabel('OpenRouter API key');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('type', 'password');
  const fieldBox = (await field.boundingBox())!;
  const saveBox = (await settings.getByRole('button', { name: 'Save key', exact: true }).boundingBox())!;
  expect(Math.abs(fieldBox.height - saveBox.height)).toBeLessThan(1);
  await page.screenshot({ path: testInfo.outputPath('api-key-replacing.png'), fullPage: true });
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(settings.getByLabel('OpenRouter API key')).toHaveCount(0);
});

test('a new endpoint can be configured independently of New chats', async ({ page }) => {
  const pane = await installPiCatalog(page, 'endpoint');
  const changes: unknown[] = [];
  await page.route('**/api/agent/provider-endpoint', async route => {
    changes.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true, providerId: 'openai-compatible-0fd25229-c96c-42ef-85f9-21131be2a3c9' } });
  });
  await pane.getByRole('combobox', { name: 'Pi provider' }).selectOption({ label: 'Add endpoint…' });
  await pane.getByLabel('Endpoint name').fill('Work');
  await pane.getByLabel('Base URL').fill('https://office.example/v1');
  await pane.getByLabel('Model ID').fill('example-small');
  await pane.getByLabel('Endpoint API key').fill('test-only');
  await pane.getByRole('button', { name: 'Save endpoint' }).click();
  await expect.poll(() => changes).toEqual([{
    label: 'Work', baseUrl: 'https://office.example/v1', apiKey: 'test-only', modelId: 'example-small',
  }]);
  await expect(pane.getByRole('button', { name: /^New chats/ })).toContainText('Ox Alpha');
});

test('a detected Pi login needs confirmation and can be disconnected locally', async ({ page }) => {
  const pane = await installPiCatalog(page, 'login');
  const connect = pane.getByRole('button', { name: 'Connect', exact: true });
  await connect.click();
  const dialog = page.getByRole('dialog', { name: /Connect Example subscription/ });
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(pane.getByText('Connected through Pi.')).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(connect).toBeVisible();
  await expect(pane.getByRole('button', { name: /^New chats/ })).toContainText('Ox Alpha');
});
