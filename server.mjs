import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(root, "public");
const host = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);
const debug = process.env.DEBUG === "1";
const geminiModel = "gemini-3.5-flash-lite";
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

function logError(context, error) {
  console.error(`[${context}] ${error.name || "Error"}: ${error.message || "Unexpected error"}`);
}

function sendJson(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 64_000) throw new Error("Request body is too large.");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

function extractModelJson(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  const result = JSON.parse(cleaned);
  if (
    typeof result.reply !== "string" ||
    !Array.isArray(result.steps) ||
    !result.steps.every((step) => typeof step === "string")
  ) {
    throw new Error("Gemini returned an unexpected response.");
  }
  return {
    reply: result.reply.slice(0, 4000),
    steps: result.steps.map((step) => step.trim().slice(0, 180)).filter(Boolean).slice(0, 8),
  };
}

function extractInteractionText(payload) {
  if (typeof payload.output_text === "string" && payload.output_text) {
    return payload.output_text;
  }

  const steps = Array.isArray(payload.steps) ? payload.steps : payload.outputs;
  if (!Array.isArray(steps)) return "";

  return steps
    .filter((step) => step?.type === "model_output" || step?.type === "text")
    .flatMap((step) => {
      if (typeof step.text === "string") return [step.text];
      return Array.isArray(step.content)
        ? step.content.filter((item) => item?.type === "text" && typeof item.text === "string")
          .map((item) => item.text)
        : [];
    })
    .join("");
}

async function handleAgent(request, response) {
  if (!process.env.GEMINI_API_KEY) {
    sendJson(response, 503, {
      error: "Add GEMINI_API_KEY to the server environment to enable the Gemini coach.",
    });
    return;
  }

  let body;
  try {
    body = await readJson(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message });
    return;
  }

  if (
    typeof body.task !== "string" ||
    body.task.trim().length === 0 ||
    body.task.length > 500 ||
    typeof body.message !== "string" ||
    body.message.trim().length === 0 ||
    body.message.length > 2000 ||
    !Array.isArray(body.steps) ||
    !body.steps.every((step) => typeof step === "string" && step.length <= 180) ||
    !Array.isArray(body.history) ||
    body.history.length > 10 ||
    !body.history.every((item) =>
      item && ["user", "model"].includes(item.role) &&
      Array.isArray(item.parts) && item.parts.length === 1 &&
      typeof item.parts[0]?.text === "string" && item.parts[0].text.length <= 2000,
    )
  ) {
    sendJson(response, 400, { error: "Provide a task, a message, and a list of short steps." });
    return;
  }

  const systemInstruction = [
    "You are a practical, encouraging task coach inside a to-do app.",
    "Help the user make progress on exactly one active task. Be concise and concrete.",
    "Return only JSON with this shape: {\"reply\":\"...\",\"steps\":[\"...\"]}.",
    "Use at most 8 short steps only when useful; otherwise return an empty array. Never claim to have performed work.",
  ].join("\n");
  const input = [
    `Active task: ${body.task.trim()}`,
    `Existing steps: ${JSON.stringify(body.steps)}`,
    ...body.history.map((item) => `${item.role === "user" ? "User" : "Coach"}: ${item.parts[0].text}`),
    `User: ${body.message.trim()}`,
  ].join("\n");

  try {
    const result = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/interactions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          model: geminiModel,
          input,
          system_instruction: systemInstruction,
          generation_config: { max_output_tokens: 512 },
          store: false,
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    const payload = await result.json();
    if (!result.ok) {
      console.error(`[agent] Gemini returned HTTP ${result.status}`);
      const message = payload.error?.message || "Gemini could not complete the request.";
      sendJson(response, result.status === 429 ? 429 : 502, { error: message });
      return;
    }

    const text = extractInteractionText(payload);
    if (!text) throw new Error("Gemini returned no response.");
    sendJson(response, 200, extractModelJson(text));
  } catch (error) {
    logError("agent", error);
    sendJson(response, 502, {
      error: error.name === "TimeoutError"
        ? "The Gemini request timed out. Please try again."
        : error.message,
    });
  }
}

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  const startedAt = performance.now();
  response.on("finish", () => {
    if (debug || response.statusCode >= 400) {
      console.log(
        `[http] ${request.method} ${pathname} ${response.statusCode} ${Math.round(performance.now() - startedAt)}ms`,
      );
    }
  });

  try {
    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, {
        status: "ok",
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
        geminiModel,
      });
      return;
    }

    if (request.method === "POST" && pathname === "/api/agent") {
      await handleAgent(request, response);
      return;
    }

    if (request.method !== "GET") {
      response.writeHead(405, { allow: "GET, POST" });
      response.end("Method not allowed");
      return;
    }

    const filename = pathname === "/" ? "index.html" : pathname === "/diagnostics"
      ? "diagnostics.html"
      : pathname.slice(1);
    if (!["index.html", "styles.css", "app.js", "diagnostics.html", "diagnostics.js"].includes(filename)) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }

    try {
      const content = await readFile(join(publicDir, filename));
      response.writeHead(200, {
        "content-type": mimeTypes[extname(filename)],
        "cache-control": "no-store",
      });
      response.end(content);
    } catch (error) {
      logError("static", error);
      response.writeHead(500);
      response.end("Unable to load app.");
    }
  } catch (error) {
    logError("server", error);
    if (!response.headersSent) {
      sendJson(response, 500, { error: "An unexpected server error occurred." });
    } else {
      response.destroy();
    }
  }
});

server.listen(port, host, () => {
  console.log(`agentic-todo listening on ${host}:${port}`);
  if (debug) console.log("[debug] Request logging enabled.");
});
