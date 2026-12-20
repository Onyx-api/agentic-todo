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
    const code = new URLSearchParams(options.body).get("code") || "";
    profileSub = code.includes("user-b") ? "google-user-b" : "google-user-a";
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

function cookieFrom(headers, name) {
  const cookies = headers.getSetCookie ? headers.getSetCookie() : [headers.get("set-cookie") || ""];
  return cookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(";")[0] || "";
}

async function signIn(suffix) {
  const start = await request("/auth/google/signin", { redirect: "manual" });
  assert.equal(start.status, 302);
  const stateCookie = cookieFrom(start.headers, "focus_oauth_state");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const callback = await request(`/auth/google/callback?state=${state}&code=login-${suffix}`, {
    redirect: "manual",
    headers: { cookie: stateCookie },
  });
  assert.equal(callback.status, 302);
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

test("Google sign-in isolates accounts and persists tasks", async () => {
  const unauthenticated = await request("/api/tasks");
  assert.equal(unauthenticated.status, 401);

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
  assert.equal(callback.status, 302);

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
  assert.equal((await readResponse.json()).reply, "Your manager says the report is ready.");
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

  const crossOrigin = await request("/api/tasks", {
    method: "PUT",
    headers: { origin: "https://attacker.example", cookie: cookiesA, "content-type": "application/json" },
    body: JSON.stringify({ tasks: [] }),
  });
  assert.equal(crossOrigin.status, 403);
});
