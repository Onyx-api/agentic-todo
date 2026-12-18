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
local storage.

## How it works

- Select a task to make it the only open focus task.
- Add and complete steps independently, or ask Gemini to suggest a plan.
- Suggested steps are not added until you choose **Add steps**.
- Completing the focus task closes it and returns you to the task list.
