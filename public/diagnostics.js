const statusElements = {
  server: document.getElementById("server-status"),
  node: document.getElementById("node-version"),
  uptime: document.getElementById("server-uptime"),
  model: document.getElementById("gemini-model"),
  key: document.getElementById("key-status"),
};
const result = document.getElementById("diagnostics-result");
const refreshButton = document.getElementById("refresh-status");
const testButton = document.getElementById("test-gemini");

async function refreshStatus() {
  refreshButton.disabled = true;
  statusElements.server.textContent = "Checking…";
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    if (!response.ok) throw new Error(`Health check failed (HTTP ${response.status}).`);
    const status = await response.json();
    statusElements.server.textContent = status.status === "ok" ? "Online" : "Unexpected response";
    statusElements.node.textContent = status.nodeVersion;
    statusElements.uptime.textContent = `${status.uptimeSeconds} seconds`;
    statusElements.model.textContent = status.geminiModel;
    statusElements.key.textContent = status.geminiConfigured ? "Configured" : "Missing";
    result.textContent = "";
  } catch (error) {
    statusElements.server.textContent = "Unavailable";
    statusElements.node.textContent = "—";
    statusElements.uptime.textContent = "—";
    statusElements.model.textContent = "—";
    statusElements.key.textContent = "Unknown";
    result.textContent = error.message || "Could not reach the server.";
  } finally {
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", refreshStatus);
testButton.addEventListener("click", async () => {
  testButton.disabled = true;
  result.textContent = "Sending a short test request to Gemini…";
  try {
    const response = await fetch("/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "Diagnostics test",
        steps: [],
        message: "Reply with a brief confirmation that the Gemini connection works.",
        history: [],
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `Gemini test failed (HTTP ${response.status}).`);
    result.textContent = `Gemini connection works. Response: ${payload.reply}`;
  } catch (error) {
    result.textContent = error.message || "Gemini test failed. Check the server terminal.";
  } finally {
    testButton.disabled = false;
  }
});

refreshStatus();
