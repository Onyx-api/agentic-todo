# agentic-todo

A multi-user, AI-assisted task workspace. Sign in with Google, connect Gmail,
Drive, Docs, Sheets, and Calendar, then focus the coach on one task at a time.
The coach can search/read connected Google data and prepare writes; every write
must be approved in the app before it is sent to Google.

The coach uses Google's Interactions API with `gemini-3.5-flash-lite` and a
512-token output limit. The Node server persists each user's tasks and encrypts
the complete private data file, including tasks, pending write drafts, and
Google OAuth tokens.

## Google Cloud setup

1. In Google Cloud Console, create/select a project and enable the Gmail API,
   Google Drive API, Google Docs API, Google Sheets API, and Google Calendar
   API.
2. Configure the OAuth consent screen as **External** and keep it in
   **Testing**. Add the Google accounts allowed to sign in as test users.
3. Create an OAuth client ID of type **Web application**. Add this exact
   redirect URI: `https://<your-tailscale-funnel-host>/auth/google/callback`.
4. Create a Gemini API key in Google AI Studio. The Gemini key and Google
   OAuth client secret are server-only secrets; never commit them.

Google testing-mode refresh tokens can expire after seven days. The Gmail and
Drive permissions are broad and sensitive; grant them only to accounts you
intend to test with. Google displays its own consent screen when a user
connects Workspace.

## Secure access from a Pi with Tailscale Funnel

Install Tailscale on the Pi and Chromebook and sign both into the same
tailnet. On Raspberry Pi OS, install the Pi client with the official install
script, then authenticate it:

```sh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

Enable Funnel for the Pi in your tailnet settings, then expose the app's port:

```sh
sudo tailscale funnel --bg 3000
tailscale funnel status
```

Use the HTTPS hostname printed by `tailscale funnel status` as
`APP_BASE_URL` and register its callback URL in Google Cloud as above. Funnel
provides HTTPS without a purchased domain or router port forwarding. Keep the
Pi patched and use a strong tailnet account; the funnel URL is publicly
reachable, while sign-in is limited by Google's configured test-user list.

## Configure and run

Requires Node.js 18 or newer and Git. On the Pi, clone the repository and
create a private environment file:

```sh
git clone https://github.com/Onyx-api/agentic-todo.git
cd agentic-todo
cp .env.example .env
chmod 600 .env
nano .env
```

Set `APP_BASE_URL` and paste in the Google OAuth client ID/secret, Gemini API
key, and a persistent token-encryption key. Generate the encryption key once
with `openssl rand -hex 32`; save it in `.env` and do not change it later, or
the app will no longer be able to decrypt saved Google tokens.

Start the app:

```sh
set -a
. ./.env
set +a
node server.mjs
```

Open the `APP_BASE_URL` HTTPS address on the Chromebook and sign in with an
account listed as a Google Cloud test user. Select **Connect Gmail, Drive,
Docs, Sheets, & Calendar** and accept the Google consent screen.

## What the first integration slice can do

- Keep a per-Google-account task list on the Pi, available in each signed-in
  browser for that account (reload to pick up another browser's changes).
- Ask the coach to search Gmail or Drive, read a Doc or a Sheets range, and
  search Calendar events while working on the focused task.
- Ask the coach to send an email, create a Drive text file or Google Doc,
  append to a Doc, write a Sheets range, or create a Calendar event. These
  actions are queued for explicit approval; rejecting them prevents the write.
- View Gemini status and errors at `/diagnostics`.

The integration set is an initial, bounded set of operations rather than every
endpoint in every Google product. It never silently performs a Google write.
Data is stored encrypted in `data/store.json` on the Pi, excluded from Git, and
should be backed up securely. The encryption key and `.env` file are also
excluded. Losing the encryption key makes the stored data unreadable.

## Updating on the Pi

Stop the server with `Ctrl+C`, then pull and restart:

```sh
cd ~/agentic-todo
git pull --ff-only origin main
set -a
. ./.env
set +a
node server.mjs
```

Do not overwrite `.env` or `data/store.json` while updating.

## Development checks

Run the end-to-end account, persistence, Workspace-read, and approval tests
with:

```sh
node --test tests/app.test.mjs
```
