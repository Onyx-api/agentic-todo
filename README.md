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
   authorized redirect URI:
   `https://<your-tailscale-serve-host>/auth/google/callback`
   (replace the host with the HTTPS hostname from `tailscale serve status`).
4. Create a Gemini API key in Google AI Studio. The Gemini key and Google
   OAuth client secret are server-only secrets; never commit them.

Google testing-mode refresh tokens can expire after seven days. The Gmail and
Drive permissions are broad and sensitive; grant them only to accounts you
intend to test with. Google displays its own consent screen when a user
connects Workspace.

## Private HTTPS access from a Pi with Tailscale Serve

Install Tailscale on the Pi and Chromebook and sign both into the same
tailnet. The Pi can run Tailscale directly or through a host-networked
Tailscale container. Enable MagicDNS and HTTPS certificates for the tailnet
in the Tailscale admin console.

Expose the app through Tailscale Serve:

```sh
sudo docker exec tailscale tailscale serve --bg 3000
sudo docker exec tailscale tailscale serve status
```

Use the HTTPS URL from `serve status` as `APP_BASE_URL`, and register its
`/auth/google/callback` URL as the OAuth redirect URI. Serve keeps the app
available only to devices on your tailnet; the browser completing sign-in
must be connected to that tailnet. Google must accept the Tailscale hostname
as an authorized redirect/domain for the OAuth project.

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

Set `APP_BASE_URL`, Google OAuth client ID/secret, Gemini API key, and a
persistent token-encryption key. Generate the encryption key once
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
Docs, Sheets, & Calendar** and accept the Google consent screen. Google
redirects the browser to the registered callback after authorization.

## What the first integration slice can do

- Keep a per-Google-account task list on the Pi, available in each signed-in
  browser for that account (reload to pick up another browser's changes).
- Ask the coach to search Gmail or Drive, read a Doc or a Sheets range, and
  search Calendar events while working on the focused task.
- Ask the coach to send an email, create a Drive text file or Google Doc,
  append to a Doc, write a Sheets range, or create a Calendar event. These
  actions are queued for explicit approval; rejecting them prevents the write.
- Start a bounded autonomous run on one task. The persistent worker can use
  Google reads and continue after approvals or user answers without keeping
  the browser open. Continue a finished run without marking the task complete.
  Each run is limited to 10 minutes, 12 Gemini turns, and 20 tool calls;
  cancel it at any time.
- View Gemini status and errors at `/diagnostics`.

Google writes still require explicit approval, even during an autonomous run.
The integration set is an initial, bounded set of operations rather than every
endpoint in every Google product. The agent cannot execute arbitrary code or
silently perform a Google write.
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

Run the end-to-end account, persistence, OAuth callback, Workspace-read,
approval, and autonomous-run tests
with:

```sh
node --test tests/app.test.mjs
```
