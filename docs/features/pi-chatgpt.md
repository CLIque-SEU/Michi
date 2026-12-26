# Use a ChatGPT subscription with local Pi

1. On the machine running Michi, as the same OS user, start `pi`. Run
   `/login openai` and complete Pi's browser sign-in for ChatGPT. If already
   signed in, skip this step. Pi normally uses `~/.pi/agent/auth.json`; if you
   set `PI_CODING_AGENT_DIR`, use the same directory for Pi and Michi.
2. Set `MICHI_PI_CHATGPT=1` in the **backend** environment and restart Michi.
   This works only on a personal loopback backend without remote access,
   session authentication or cloud mode.
3. Select Pi → **ChatGPT (Pi login)** (`openai-chatgpt`) and a model your
   subscription supports. This uses Pi 1.5's OpenAI Responses route. For an
   existing `/login openai-codex` login, choose **ChatGPT (Pi Codex legacy)**
   (`openai-codex`) instead; that route uses Codex Responses. The ordinary
   OpenAI provider still uses an API key.

Do not paste tokens into Settings. Readiness checks the saved login without
contacting OpenAI; it does not verify plan entitlement. Pi's SDK refreshes
credentials when needed. If refresh fails, repeat the matching `/login` in
Pi. To disconnect Michi, unset `MICHI_PI_CHATGPT` and restart the backend.
Use `/logout` in Pi to remove the login for all users of that Pi directory.
