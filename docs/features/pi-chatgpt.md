# ChatGPT subscriptions in Pi

On a personal, loopback-only Michi backend, open **Settings → Runtime & model → Providers**.
Michi checks which subscriptions are signed in to the local Pi CLI. Select **Connect**
and confirm to let Michi use that login, then pick its model under **New chats**.
Connecting does not change the default model. No environment variable or API key is needed.

If the login is missing, start `pi` as the same OS user as the backend. In Pi, use:

- `/login openai` for the OpenAI subscription (OpenAI Responses).
- `/login openai-codex` for the Codex subscription (Codex Responses).

After signing in, choose **Check again**. Pi and the backend must use the same Pi
agent directory. Ordinary OpenAI API keys remain separate. If you previously used
`MICHI_PI_CHATGPT`, connect once here instead; the flag no longer grants access.

Michi reads the labels, model IDs, capabilities and recommended defaults from its
bundled Pi SDK. After you connect, models matching your local Pi `enabledModels`
come first, in Pi order. When none match, Michi uses your Pi default for that
provider if available, then Pi's recommendation. Other built-in models remain
available. An explicit Michi model selection takes precedence.

Updating the CLI alone does not update the bundled registry. Local extensions
and `models.json` cannot redirect subscription requests to a different server.

Each permission applies to a Pi login slot on this computer, including subsequent
sign-ins to that slot. **Disconnect** revokes permission for future requests without
signing out of Pi. Use `/logout` in Pi to remove the login itself. Michi stores
only the permission, not the tokens. The SDK refreshes the credentials in Pi's store.
Cloud, hosted and remote backends cannot enable this integration. Phone and proxy
requests cannot inspect or change the permissions.
