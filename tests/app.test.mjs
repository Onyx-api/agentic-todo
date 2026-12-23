import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDirectory = await mkdtemp(join(tmpdir(), "agentic-todo-test-"));
const port = 0;
const nativeFetch = globalThis.fetch;
let profileSub = "google-user-a";
let geminiReplies = [];
let apiWrites = 0;
const googleReads = [];
const googleWriteCalls = [];
let lastOAuthTokenBody = "";
let lastGeminiInput = "";
let server;
let baseUrl;
let cookiesA;

function responseText(value) {
  return JSON.stringify({
    steps: [{
      type: "model_output",
      content: [{ type: "text", text: JSON.stringify(value) }],
    }],
  });
}

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  if (url === "https://oauth2.googleapis.com/token") {
    const params = new URLSearchParams(options.body);
    lastOAuthTokenBody = options.body;
    const code = params.get("code") || "";
    if (code.includes("user-b") || code.includes("workspace-user-b")) profileSub = "google-user-b";
    else if (code.includes("user-a") || code.includes("workspace-a")) profileSub = "google-user-a";
    return new Response(JSON.stringify({
      access_token: `access-${profileSub}`,
      refresh_token: `refresh-${profileSub}`,
      expires_in: 3600,
      scope: "test",
    }));
  }
  if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
    return new Response(JSON.stringify({
      sub: profileSub,
      email: `${profileSub}@example.test`,
      email_verified: true,
      name: profileSub,
    }));
  }
  if (url === "https://generativelanguage.googleapis.com/v1beta/interactions") {
    const body = JSON.parse(options.body);
    lastGeminiInput = body.input;
    return new Response(responseText(geminiReplies.shift() || { reply: "Done.", steps: [], actions: [] }));
  }
  if (url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages?")) {
    googleReads.push("gmail.search");
    return new Response(JSON.stringify({ messages: [{ id: "message-1" }] }));
  }
  if (url.endsWith("/messages/message-1?format=full")) {
    return new Response(JSON.stringify({
      snippet: "Your report is ready",
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: "manager@example.test" },
          { name: "Subject", value: "Report status" },
        ],
        body: { data: Buffer.from("The report is ready.", "utf8").toString("base64url") },
      },
    }));
  }
  if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) {
    googleReads.push("drive.search");
    return new Response(JSON.stringify({ files: [{ id: "drive-1", name: "Report doc" }] }));
  }
  if (url === "https://docs.googleapis.com/v1/documents/document-1") {
    googleReads.push("docs.read");
    return new Response(JSON.stringify({ title: "Report", body: { content: [{ paragraph: { elements: [{ textRun: { content: "Document text" } }] } }] } }));
  }
  if (url.startsWith("https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values/") && options.method !== "PUT") {
    googleReads.push("sheets.read");
    return new Response(JSON.stringify({ values: [["Status"], ["Ready"]] }));
  }
  if (url.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events?")) {
    googleReads.push("calendar.search");
    return new Response(JSON.stringify({ items: [{ summary: "Review report" }] }));
  }
  if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
    apiWrites++;
    googleWriteCalls.push("drive.create");
    return new Response(JSON.stringify({ id: "file-1", name: "approved.txt" }));
  }
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
    apiWrites++;
    googleWriteCalls.push("gmail.send");
    return new Response(JSON.stringify({ id: "sent-1" }));
  }
  if (url === "https://docs.googleapis.com/v1/documents") {
    apiWrites++;
    googleWriteCalls.push("docs.create");
    return new Response(JSON.stringify({ documentId: "new-doc", title: "New Doc" }));
  }
  if (url.endsWith("/documents/new-doc:batchUpdate") || url.endsWith("/documents/document-1:batchUpdate")) {
    apiWrites++;
    googleWriteCalls.push("docs.batchUpdate");
    return new Response(JSON.stringify({ documentId: "new-doc" }));
  }
  if (url.startsWith("https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values/") && options.method === "PUT") {
    apiWrites++;
    googleWriteCalls.push("sheets.write");
    return new Response(JSON.stringify({ updatedCells: 1 }));
  }
  if (url === "https://www.googleapis.com/calendar/v3/calendars/primary/events" && options.method === "POST") {
    apiWrites++;
    googleWriteCalls.push("calendar.create");
    return new Response(JSON.stringify({ id: "event-1", summary: "Review" }));
  }
  return nativeFetch(input, options);
};

async function request(path, options = {}) {
  return nativeFetch(`${baseUrl}${path}`, options);
}

async function waitForRun(runId, statuses, cookie = cookiesA) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await request("/api/runs", { headers: { cookie } });
    const run = (await response.json()).runs.find((item) => item.id === runId);
    if (run && statuses.includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Run ${runId} did not reach ${statuses.join(" or ")}`);
}

function cookieFrom(headers, name) {
  const cookies = headers.getSetCookie ? headers.getSetCookie() : [headers.get("set-cookie") || ""];
  return cookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(";")[0] || "";
}

async function signIn(suffix) {
  const start = await request("/auth/google/signin", { redirect: "manual" });
  assert.equal(start.status, 302);
  const stateCookie = cookieFrom(start.headers, "focus_oauth_state");
  const authorizationUrl = new URL(start.headers.get("location"));
  const state = authorizationUrl.searchParams.get("state");
  assert.equal(authorizationUrl.searchParams.get("redirect_uri"), `${baseUrl}/auth/google/callback`);
  assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
  const callback = await request(`/auth/google/callback?state=${state}&code=login-${suffix}`, {
    redirect: "manual",
    headers: { cookie: stateCookie },
  });
  assert.equal(callback.status, 302);
  assert.equal(new URL(callback.headers.get("location"), baseUrl).pathname, "/");
  const oauthBody = new URLSearchParams(lastOAuthTokenBody);
  assert.equal(oauthBody.get("redirect_uri"), `${baseUrl}/auth/google/callback`);
  assert.equal(oauthBody.get("client_secret"), "oauth-placeholder");
  assert.ok(oauthBody.get("code_verifier"));
  return cookieFrom(callback.headers, "focus_session");
}

before(async () => {
  Object.assign(process.env, {
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_FILE: join(dataDirectory, "store.json"),
    GOOGLE_CLIENT_ID: "client-test",
    GOOGLE_CLIENT_SECRET: "oauth-placeholder",
    TOKEN_ENCRYPTION_KEY: "ab".repeat(32),
    GEMINI_API_KEY: "gemini-test",
    DEBUG: "0",
  });
  ({ server } = await import("../server.mjs"));
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  baseUrl = `http://localhost:${address.port}`;
  process.env.APP_BASE_URL = baseUrl;
});

after(async () => {
  globalThis.fetch = nativeFetch;
  if (server?.listening) await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()),
  );
  await rm(dataDirectory, { recursive: true, force: true });
});

test("frontend element lookups exist in the HTML", async () => {
  const [html, app] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  ]);
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const lookups = [...app.matchAll(/elements\["([^"]+)"\]/g)].map((match) => match[1]);
  for (const id of lookups) assert.ok(ids.has(id), `JavaScript references missing HTML id: ${id}`);
});

test("Google sign-in isolates accounts and persists tasks", async () => {
  const landing = await request("/");
  assert.equal(landing.status, 200);
  const landingHtml = await landing.text();
  assert.match(landingHtml, /href="\/auth\/google\/signin"/);
  assert.match(landingHtml, /run-task/);
  const unauthenticated = await request("/api/tasks");
  assert.equal(unauthenticated.status, 401);
  const invalidCallback = await request("/auth/google/callback", { redirect: "manual" });
  assert.equal(invalidCallback.status, 302);
  assert.match(invalidCallback.headers.get("location"), /oauth_state_expired/);

  cookiesA = await signIn("user-a");
  const session = await request("/api/session", { headers: { cookie: cookiesA } });
  assert.equal((await session.json()).user.email, "google-user-a@example.test");

  const origin = { origin: baseUrl };
  const saved = await request("/api/tasks", {
    method: "PUT",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({
      tasks: [{ id: "task-1", title: "Prepare report", done: false, active: true, steps: [] }],
    }),
  });
  assert.equal(saved.status, 200);
  const loaded = await request("/api/tasks", { headers: { cookie: cookiesA } });
  assert.equal((await loaded.json()).tasks[0].title, "Prepare report");

  const cookiesB = await signIn("user-b");
  const separateTasks = await request("/api/tasks", { headers: { cookie: cookiesB } });
  assert.deepEqual((await separateTasks.json()).tasks, []);
  const { getStore, loadStore } = await import("../lib/store.mjs");
  assert.ok(getStore().users["google-user-a"].tasks.length === 1);
  assert.equal((await stat(join(dataDirectory, "store.json"))).mode & 0o777, 0o600);
  assert.equal((await stat(dataDirectory)).mode & 0o777, 0o700);
  const rawStore = await readFile(join(dataDirectory, "store.json"), "utf8");
  assert.ok(rawStore.startsWith("AGENTIC_TODO_STORE_V1\n"));
  assert.ok(!rawStore.includes("Prepare report"));
  assert.ok(!rawStore.includes("refresh-google-user-a"));
  assert.ok(!rawStore.includes("access-google-user-a"));
  await loadStore();
  assert.equal(getStore().users["google-user-a"].tasks[0].title, "Prepare report");
});

test("Google reads can inform replies and writes require one-time approval", async () => {
  const origin = { origin: baseUrl };
  const wrongAccountConnect = await request("/auth/google/connect", {
    redirect: "manual",
    headers: { cookie: cookiesA },
  });
  assert.equal(wrongAccountConnect.status, 302);
  const wrongStateCookie = cookieFrom(wrongAccountConnect.headers, "focus_oauth_state");
  const wrongState = new URL(wrongAccountConnect.headers.get("location")).searchParams.get("state");
  const wrongIdentity = await request(`/auth/google/callback?state=${wrongState}&code=workspace-user-b`, {
    redirect: "manual",
    headers: { cookie: `${cookiesA}; ${wrongStateCookie}` },
  });
  assert.match(wrongIdentity.headers.get("location"), /sign_in_again/);

  const connection = await request("/auth/google/connect", {
    redirect: "manual",
    headers: { cookie: cookiesA },
  });
  assert.equal(connection.status, 302);
  const stateCookie = cookieFrom(connection.headers, "focus_oauth_state");
  const state = new URL(connection.headers.get("location")).searchParams.get("state");
  const callback = await request(`/auth/google/callback?state=${state}&code=workspace-a`, {
    redirect: "manual",
    headers: { cookie: `${cookiesA}; ${stateCookie}` },
  });
  assert.match(callback.headers.get("location"), /google=connected/);

  geminiReplies = [
    { reply: "I’ll search your mail.", steps: [], actions: [{ name: "gmail.search", arguments: { query: "from:manager" } }] },
    { reply: "Your manager says the report is ready.", steps: [], actions: [] },
  ];
  const readResponse = await request("/api/agent", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1", task: "Prepare report", steps: [], message: "Check my email", history: [] }),
  });
  assert.equal(readResponse.status, 200);
  const readPayload = await readResponse.json();
  assert.equal(readPayload.reply, "Your manager says the report is ready.");
  assert.equal(readPayload.toolResults[0].action, "gmail.search");
  assert.equal(readPayload.toolResults[0].result.messages.length, 1);
  assert.match(lastGeminiInput, /The report is ready\./);

  const readCases = [
    { action: "drive.search", arguments: { query: "report" }, resultText: "Report doc" },
    { action: "docs.read", arguments: { documentId: "document-1" }, resultText: "Document text" },
    { action: "sheets.read", arguments: { spreadsheetId: "sheet-1", range: "Sheet1!A1:B2" }, resultText: "Ready" },
    { action: "calendar.search", arguments: { query: "report" }, resultText: "Review report" },
  ];
  for (const testCase of readCases) {
    geminiReplies = [
      { reply: "I’ll check that.", steps: [], actions: [{ name: testCase.action, arguments: testCase.arguments }] },
      { reply: "Here is what I found.", steps: [], actions: [] },
    ];
    const response = await request("/api/agent", {
      method: "POST",
      headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
      body: JSON.stringify({ taskId: "task-1", task: "Prepare report", steps: [], message: "Look it up", history: [] }),
    });
    assert.equal(response.status, 200);
    assert.match(lastGeminiInput, new RegExp(testCase.resultText));
  }
  assert.deepEqual(googleReads, ["gmail.search", "drive.search", "docs.read", "sheets.read", "calendar.search"]);

  geminiReplies = [
    {
      reply: "I’ll prepare the email for your approval.",
      steps: [],
      actions: [{ name: "gmail.send", arguments: { to: "", subject: "Report", body: "Ready." } }],
    },
    { reply: "I need a recipient before I can prepare the email.", steps: [], actions: [] },
  ];
  const invalidWriteResponse = await request("/api/agent", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1", task: "Prepare report", steps: [], message: "Email the team", history: [] }),
  });
  const invalidWritePayload = await invalidWriteResponse.json();
  assert.equal(invalidWriteResponse.status, 200);
  assert.equal(invalidWritePayload.actions.length, 0);
  assert.match(invalidWritePayload.toolResults[0].error, /email recipient/);

  geminiReplies = [{
    reply: "I prepared a file for approval.",
    steps: [],
    actions: [{ name: "drive.create", arguments: { name: "approved.txt", content: "Report complete." } }],
  }];
  const writeResponse = await request("/api/agent", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1", task: "Prepare report", steps: [], message: "Save this as a Drive file", history: [] }),
  });
  assert.equal(writeResponse.status, 200);
  const writePayload = await writeResponse.json();
  const pendingWrite = writePayload.actions[0];
  assert.equal(pendingWrite?.status, "pending", JSON.stringify(writePayload));
  assert.equal(apiWrites, 0);

  const approved = await request(`/api/actions/${pendingWrite.id}/approve`, {
    method: "POST",
    headers: { ...origin, cookie: cookiesA },
  });
  assert.equal(approved.status, 200);
  assert.equal(apiWrites, 1);
  const replay = await request(`/api/actions/${pendingWrite.id}/approve`, {
    method: "POST",
    headers: { ...origin, cookie: cookiesA },
  });
  assert.equal(replay.status, 409);

  const writeCases = [
    { name: "gmail.send", arguments: { to: "team@example.test", subject: "Done", body: "The report is ready." } },
    { name: "docs.create", arguments: { title: "New Doc", text: "Report notes" } },
    { name: "docs.append", arguments: { documentId: "document-1", text: "More notes" } },
    { name: "sheets.write", arguments: { spreadsheetId: "sheet-1", range: "Sheet1!A1", values: [["Ready"]] } },
    { name: "calendar.create", arguments: { title: "Review", start: "2027-01-01T10:00:00Z", end: "2027-01-01T10:30:00Z" } },
  ];
  for (const [index, proposal] of writeCases.entries()) {
    geminiReplies = [{ reply: "I prepared a change.", steps: [], actions: [proposal] }];
    const response = await request("/api/agent", {
      method: "POST",
      headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
      body: JSON.stringify({ taskId: "task-1", task: "Prepare report", steps: [], message: "Make the change", history: [] }),
    });
    const action = (await response.json()).actions[0];
    assert.equal(action.status, "pending", proposal.name);
    const writesBeforeApproval = apiWrites;
    const approvedWrite = await request(`/api/actions/${action.id}/approve`, {
      method: "POST",
      headers: { ...origin, cookie: cookiesA },
    });
    assert.equal(approvedWrite.status, 200, proposal.name);
    assert.ok(apiWrites > writesBeforeApproval, `Google write did not execute for ${proposal.name}`);
    assert.ok(googleWriteCalls.length > index);
  }

  geminiReplies = [
    {
      reply: "I’ll check the latest email before drafting the summary.",
      steps: ["Confirm the report status"],
      actions: [{ name: "gmail.search", arguments: { query: "from:manager" } }],
    },
    {
      reply: "The email confirms the report is ready. I added a draft step.",
      steps: ["Draft a concise report summary"],
      actions: [],
    },
  ];
  const runResponse = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1" }),
  });
  assert.equal(runResponse.status, 202);
  const runId = (await runResponse.json()).run.id;
  const finishedRun = await waitForRun(runId, ["completed", "failed"]);
  assert.equal(finishedRun.status, "completed", finishedRun.error);
  assert.equal(finishedRun.modelTurns, 2);
  assert.equal(finishedRun.toolCalls, 1);
  assert.match(lastGeminiInput, /The report is ready\./);
  const updatedTasks = await request("/api/tasks", { headers: { cookie: cookiesA } });
  assert.deepEqual((await updatedTasks.json()).tasks[0].steps, []);

  geminiReplies = [
    { reply: "I can continue by checking the report source.", steps: [], actions: [] },
  ];
  const continuedRunResponse = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1" }),
  });
  assert.equal(continuedRunResponse.status, 202);
  const continuedRunId = (await continuedRunResponse.json()).run.id;
  const continuedRun = await waitForRun(continuedRunId, ["completed", "failed"]);
  assert.equal(continuedRun.status, "completed", continuedRun.error);
  assert.match(lastGeminiInput, /The email confirms the report is ready/);

  geminiReplies = [
    {
      reply: "I prepared a Drive file and need approval before creating it.",
      steps: [],
      actions: [{ name: "drive.create", arguments: { name: "run-output.txt", content: "Verified report summary." } }],
    },
    { reply: "The approved file was created.", steps: [], actions: [] },
  ];
  const writeRunResponse = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1" }),
  });
  assert.equal(writeRunResponse.status, 202);
  const writeRunId = (await writeRunResponse.json()).run.id;
  const waitingRun = await waitForRun(writeRunId, ["waiting_approval", "failed"]);
  assert.equal(waitingRun.status, "waiting_approval", waitingRun.error);
  const pendingActionsResponse = await request("/api/actions", { headers: { cookie: cookiesA } });
  const runAction = (await pendingActionsResponse.json()).actions.find((action) =>
    action.status === "pending" && action.summary.includes("run-output.txt"),
  );
  assert.ok(runAction);
  const writesBeforeRunApproval = apiWrites;
  const runApproved = await request(`/api/actions/${runAction.id}/approve`, {
    method: "POST",
    headers: { ...origin, cookie: cookiesA },
  });
  assert.equal(runApproved.status, 200);
  assert.equal(apiWrites, writesBeforeRunApproval + 1);
  const resumedRun = await waitForRun(writeRunId, ["completed", "failed"]);
  assert.equal(resumedRun.status, "completed", resumedRun.error);

  geminiReplies = [
    { reply: "Which date should I use for the review event?", steps: [], actions: [], needs_input: true },
    { reply: "I have enough information to continue.", steps: [], actions: [], needs_input: false },
  ];
  const questionRunResponse = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1" }),
  });
  const questionRunId = (await questionRunResponse.json()).run.id;
  const questionRun = await waitForRun(questionRunId, ["needs_input", "failed"]);
  assert.equal(questionRun.status, "needs_input", questionRun.error);
  const duplicateRun = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1" }),
  });
  assert.equal(duplicateRun.status, 409);
  const answer = await request(`/api/runs/${questionRunId}/resume`, {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ message: "Use January 10 at 2 PM." }),
  });
  assert.equal(answer.status, 202);
  const answeredRun = await waitForRun(questionRunId, ["completed", "failed"]);
  assert.equal(answeredRun.status, "completed", answeredRun.error);
  assert.match(lastGeminiInput, /January 10 at 2 PM/);

  const crossOrigin = await request("/api/tasks", {
    method: "PUT",
    headers: { origin: "https://attacker.example", cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ tasks: [] }),
  });
  assert.equal(crossOrigin.status, 403);
});
