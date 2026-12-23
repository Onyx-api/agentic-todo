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
let lastGeminiSystemInstruction = "";
let lastCalendarRequest = null;
let lastGmailSendRequest = null;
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
    lastGeminiSystemInstruction = body.system_instruction || "";
    return new Response(responseText(geminiReplies.shift() || { reply: "Done.", steps: [], actions: [] }));
  }
  if (url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages?")) {
    googleReads.push("gmail.search");
    return new Response(JSON.stringify({ messages: [{ id: "message-1" }] }));
  }
  if (url.endsWith("/messages/message-1?format=full")) {
    return new Response(JSON.stringify({
      threadId: "thread-1",
      snippet: "Your report is ready",
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "Message-ID", value: "<msg-1@example.test>" },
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
    if (options.method === "POST") {
      apiWrites++;
      googleWriteCalls.push("calendar.create");
      lastCalendarRequest = { url, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ id: "event-1", summary: "Review" }));
    }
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
    lastGmailSendRequest = { url, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ id: "sent-1" }));
  }
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/drafts") {
    apiWrites++;
    googleWriteCalls.push("gmail.draft");
    lastGmailSendRequest = { url, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ id: "draft-1" }));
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
    lastCalendarRequest = { url, body: JSON.parse(options.body) };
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
  assert.match(landingHtml, /task-agent-card/);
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

test("Google reads, writes, autonomous runs, corrections, and generic wait flow", async () => {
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

  // Gmail read returns threadId + messageId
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
  assert.equal(readPayload.toolResults[0].result.messages[0].threadId, "thread-1");
  assert.equal(readPayload.toolResults[0].result.messages[0].messageId, "<msg-1@example.test>");

  // Calendar invite with attendees & location + Gmail threaded reply + Gmail draft
  const writeCases = [
    {
      name: "gmail.send",
      arguments: {
        to: "team@example.test",
        subject: "Re: Report status",
        body: "Thanks!",
        threadId: "thread-1",
        inReplyTo: "<msg-1@example.test>",
      },
      verify: () => {
        assert.equal(lastGmailSendRequest.body.threadId, "thread-1");
        assert.match(Buffer.from(lastGmailSendRequest.body.raw, "base64url").toString("utf8"), /In-Reply-To: <msg-1@example\.test>/);
      },
    },
    {
      name: "gmail.send",
      arguments: { to: "team@example.test", subject: "Draft note", body: "Reviewing.", draft: true },
      verify: () => {
        assert.match(lastGmailSendRequest.url, /\/drafts$/);
      },
    },
    {
      name: "calendar.create",
      arguments: {
        title: "Dinner",
        start: "2027-01-01T17:00:00-08:00",
        end: "2027-01-01T18:30:00-08:00",
        location: "Main St Bistro",
        attendees: ["friend@example.test"],
      },
      verify: () => {
        assert.match(lastCalendarRequest.url, /sendUpdates=all/);
        assert.equal(lastCalendarRequest.body.location, "Main St Bistro");
        assert.deepEqual(lastCalendarRequest.body.attendees, [{ email: "friend@example.test" }]);
      },
    },
  ];
  for (const proposal of writeCases) {
    geminiReplies = [{ reply: "Prepared.", steps: [], actions: [{ name: proposal.name, arguments: proposal.arguments }] }];
    const response = await request("/api/agent", {
      method: "POST",
      headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
      body: JSON.stringify({ taskId: "task-1", task: "Prepare report", steps: [], message: "Make the change", history: [] }),
    });
    const action = (await response.json()).actions[0];
    assert.equal(action.status, "pending");
    const approved = await request(`/api/actions/${action.id}/approve`, {
      method: "POST",
      headers: { ...origin, cookie: cookiesA },
    });
    assert.equal(approved.status, 200);
    proposal.verify();
  }

  // Autonomous run with timezone injection + activity log
  geminiReplies = [
    {
      reply: "I’ll check the latest email first.",
      steps: [],
      actions: [{ name: "gmail.search", arguments: { query: "from:manager" } }],
    },
    { reply: "The email confirms the report is ready.", steps: [], actions: [] },
  ];
  const runResponse = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({
      taskId: "task-1",
      message: "Check the report status in my email.",
      timeZone: "America/Los_Angeles",
    }),
  });
  assert.equal(runResponse.status, 202);
  const runId = (await runResponse.json()).run.id;
  const finishedRun = await waitForRun(runId, ["completed", "failed"]);
  assert.equal(finishedRun.status, "completed", finishedRun.error);
  assert.match(lastGeminiSystemInstruction, /IANA timezone: America\/Los_Angeles/);
  assert.ok(finishedRun.log.length >= 2);

  // Action correction flow
  geminiReplies = [
    {
      reply: "I can create a calendar event for the report review.",
      steps: [],
      actions: [{ name: "calendar.create", arguments: { title: "Review", start: "2027-01-01T10:00:00Z", end: "2027-01-01T10:30:00Z" } }],
    },
    { reply: "I revised the event proposal as requested.", steps: [], actions: [] },
  ];
  const correctionRunResponse = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1", message: "Prepare a report review event." }),
  });
  const correctionRunId = (await correctionRunResponse.json()).run.id;
  const correctionWaitingRun = await waitForRun(correctionRunId, ["waiting_approval", "failed"]);
  assert.equal(correctionWaitingRun.status, "waiting_approval", correctionWaitingRun.error);
  const correctionActionsResponse = await request("/api/actions", { headers: { cookie: cookiesA } });
  const correctableRunAction = (await correctionActionsResponse.json()).actions.find((action) =>
    action.runId === correctionRunId && action.status === "pending",
  );
  assert.ok(correctableRunAction);
  assert.equal(correctableRunAction.taskId, "task-1");
  const correctedProposalResponse = await request(`/api/actions/${correctableRunAction.id}/correct`, {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ message: "Move it to 11 AM and change the title to Report handoff." }),
  });
  assert.equal(correctedProposalResponse.status, 202);
  const correctedRun = await waitForRun(correctionRunId, ["completed", "failed"]);
  assert.equal(correctedRun.status, "completed", correctedRun.error);
  assert.match(lastGeminiInput, /Move it to 11 AM/);

  // Generic waiting state + manual check-now
  geminiReplies = [
    {
      reply: "Waiting for their reply before booking.",
      steps: [],
      actions: [],
      wait: { minutes: 45, reason: "Waiting for email response" },
    },
    { reply: "Checked again and finished.", steps: [], actions: [] },
  ];
  const waitRunResponse = await request("/api/runs", {
    method: "POST",
    headers: { ...origin, cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ taskId: "task-1", message: "Coordinate dinner next week." }),
  });
  assert.equal(waitRunResponse.status, 202);
  const waitRunId = (await waitRunResponse.json()).run.id;
  const waitingRun = await waitForRun(waitRunId, ["waiting", "failed"]);
  assert.equal(waitingRun.status, "waiting", waitingRun.error);
  assert.ok(waitingRun.nextCheckAt > Date.now());
  const checkNowResponse = await request(`/api/runs/${waitRunId}/check-now`, {
    method: "POST",
    headers: { ...origin, cookie: cookiesA },
  });
  assert.equal(checkNowResponse.status, 202);
  const wokeRun = await waitForRun(waitRunId, ["completed", "failed"]);
  assert.equal(wokeRun.status, "completed", wokeRun.error);
  assert.match(lastGeminiInput, /immediate check/);

  // Needs input + duplicate run guard + cross-origin check
  geminiReplies = [
    { reply: "Which date should I use?", steps: [], actions: [], needs_input: true },
    { reply: "All set.", steps: [], actions: [], needs_input: false },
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
