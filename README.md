# agentic-todo

A calm, single-focus to-do app with a Gemini-powered task coach. Keep a short
list, open one task at a time, and ask the coach to help turn it into practical
next steps.

## Run locally

Requires Node.js 18 or newer. No package install is needed.

```sh
GEMINI_API_KEY=your-key node server.mjs
```

Then open <http://localhost:3000>. The API key stays on the server and is never
sent to the browser. Without a key, task management still works; the coach
shows a setup message when you try to use it.

Set `PORT` to change the listening port. Tasks are stored in the browser's
local storage. The server listens on all network interfaces by default so
other devices on your local network can connect. On the Pi, find its address
with `hostname -I`, then open `http://<pi-ip>:3000` on your Chromebook. This
app has no login; do not expose it directly to the internet.

## Updating from GitHub

To manually get the latest `main` branch on the Pi, stop the running server
with `Ctrl+C`, go to the project directory, and run:

```sh
git pull --ff-only origin main
node server.mjs
```

Refresh the page on your Chromebook after the server starts. If you have local
changes on the Pi, commit or save them before pulling; `--ff-only` will not
overwrite divergent local commits.

## How it works

- Select a task to make it the only open focus task.
- Add and complete steps independently, or ask Gemini to suggest a plan.
- Suggested steps are not added until you choose **Add steps**.
- Completing the focus task closes it and returns you to the task list.
