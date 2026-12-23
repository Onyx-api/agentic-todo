const elements = Object.fromEntries(
  [
    "task-count", "focus-title", "today-label", "task-list", "empty-state", "list-footer",
    "add-task-form", "new-task", "clear-completed", "focus-empty", "focus-active",
    "active-title", "close-focus", "progress-value", "progress-bar", "step-list",
    "add-step-toggle", "add-step-form", "new-step", "complete-task", "coach-form",
    "coach-message", "coach-body", "coach-welcome", "chat-messages", "suggested-steps",
    "agent-error", "send-message", "auth-gate", "auth-error", "app-shell", "account-email",
    "sign-out", "google-status", "connect-google", "disconnect-google", "pending-actions", "tool-results",
    "run-task", "autonomous-run", "run-status-text",
    "run-reply", "run-answer-form", "run-answer", "cancel-run",
  ].map((id) => [id, document.getElementById(id)]),
);

const legacyStorageKey = "agentic-todo.tasks.v1";
let tasks = [];
let activeId = null;
let conversation = [];
let suggestedSteps = [];
let isSending = false;
let saveQueue = Promise.resolve();
let currentRun = null;
let runPollTimer = null;

function reportError(error) {
  elements["agent-error"].textContent = error.message || "Something went wrong.";
  elements["agent-error"].hidden = false;
}

function saveTasks() {
  const snapshot = JSON.stringify(tasks);
  const pendingSave = saveQueue.catch(() => {}).then(async () => {
    const response = await fetch("/api/tasks", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tasks: JSON.parse(snapshot) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not save your tasks.");
  });
  saveQueue = pendingSave;
  return pendingSave;
}

function persistTasks() {
  const pending = saveTasks();
  pending.catch(reportError);
  return pending;
}

function makeId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function currentTask() {
  return tasks.find((task) => task.id === activeId && !task.done) || null;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function render() {
  const active = currentTask();
  elements["task-count"].textContent = String(tasks.filter((task) => !task.done).length);
  elements["focus-title"].textContent = active ? active.title : "Nothing yet";
  elements["empty-state"].hidden = tasks.length > 0;
  elements["list-footer"].hidden = tasks.length === 0;
  elements["focus-empty"].hidden = Boolean(active);
  elements["focus-active"].hidden = !active;
  elements["close-focus"].hidden = !active;
  elements["task-list"].innerHTML = tasks.map((task) => {
    const activeClass = task.id === activeId ? " is-active" : "";
    const doneClass = task.done ? " is-done" : "";
    const stepCount = task.steps?.length || 0;
    return `<div class="task-row${activeClass}${doneClass}">
      <button class="task-open" type="button" data-action="${task.done ? "reopen" : "focus"}" data-id="${escapeHtml(task.id)}" aria-label="${task.done ? "Reopen" : "Focus on"} ${escapeHtml(task.title)}">${task.done ? "✓" : ""}</button>
      <button class="task-name" type="button" data-action="${task.done ? "reopen" : "focus"}" data-id="${escapeHtml(task.id)}">${escapeHtml(task.title)}</button>
      <span class="task-meta">${task.done ? "Done" : task.id === activeId ? "In focus" : stepCount ? `${stepCount} ${stepCount === 1 ? "step" : "steps"}` : "Open"}</span>
      <button class="delete-task" type="button" data-action="delete" data-id="${escapeHtml(task.id)}" aria-label="Delete ${escapeHtml(task.title)}">×</button>
    </div>`;
  }).join("");

  if (active) {
    const completed = active.steps.filter((step) => step.done).length;
    const total = active.steps.length;
    elements["active-title"].textContent = active.title;
    elements["progress-value"].textContent = `${completed} of ${total} done`;
    elements["progress-bar"].style.width = total ? `${Math.round(completed / total * 100)}%` : "0%";
    elements["step-list"].innerHTML = active.steps.map((step) => `
      <div class="step-row${step.done ? " done" : ""}">
        <button class="step-check" type="button" data-action="toggle-step" data-id="${escapeHtml(step.id)}" aria-label="${step.done ? "Reopen" : "Complete"} ${escapeHtml(step.title)}">${step.done ? "✓" : ""}</button>
        <span>${escapeHtml(step.title)}</span>
      </div>`).join("");
  }
}

function resetConversation() {
  conversation = [];
  suggestedSteps = [];
  elements["chat-messages"].replaceChildren();
  elements["tool-results"].replaceChildren();
  elements["suggested-steps"].hidden = true;
  elements["suggested-steps"].replaceChildren();
  elements["coach-welcome"].hidden = false;
  elements["agent-error"].hidden = true;
  elements["agent-error"].textContent = "";
}

function setFocus(id) {
  activeId = id;
  tasks = tasks.map((task) => ({ ...task, active: task.id === id }));
  persistTasks();
  resetConversation();
  render();
  refreshRuns().catch(reportError);
}

elements["add-task-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const title = elements["new-task"].value.trim();
  if (!title) return;
  const task = { id: makeId(), title, done: false, active: false, steps: [] };
  tasks.unshift(task);
  elements["new-task"].value = "";
  if (!currentTask()) setFocus(task.id);
  else {
    persistTasks();
    render();
  }
});

elements["task-list"].addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  const task = tasks.find((item) => item.id === id);
  if (!task) return;
  if (action === "focus" && !task.done) setFocus(id);
  if (action === "reopen") {
    task.done = false;
    setFocus(id);
  }
  if (action === "delete") {
    tasks = tasks.filter((item) => item.id !== id);
    if (activeId === id) {
      activeId = null;
      resetConversation();
    }
    persistTasks();
    render();
  }
});

elements["close-focus"].addEventListener("click", () => setFocus(null));
elements["clear-completed"].addEventListener("click", () => {
  tasks = tasks.filter((task) => !task.done);
  persistTasks();
  render();
});

elements["add-step-toggle"].addEventListener("click", () => {
  elements["add-step-form"].hidden = !elements["add-step-form"].hidden;
  if (!elements["add-step-form"].hidden) elements["new-step"].focus();
});

elements["add-step-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const title = elements["new-step"].value.trim();
  const task = currentTask();
  if (!title || !task) return;
  task.steps.push({ id: makeId(), title, done: false });
  elements["new-step"].value = "";
  elements["add-step-form"].hidden = true;
  persistTasks();
  render();
});

elements["step-list"].addEventListener("click", (event) => {
  const button = event.target.closest('[data-action="toggle-step"]');
  const task = currentTask();
  if (!button || !task) return;
  const step = task.steps.find((item) => item.id === button.dataset.id);
  if (!step) return;
  step.done = !step.done;
  persistTasks();
  render();
});

elements["complete-task"].addEventListener("click", () => {
  const task = currentTask();
  if (!task) return;
  task.done = true;
  activeId = null;
  tasks = tasks.map((item) => ({ ...item, active: false }));
  persistTasks();
  resetConversation();
  render();
  refreshRuns().catch(reportError);
});

function addMessage(role, text) {
  const message = document.createElement("div");
  message.className = `chat-message ${role}`;
  message.textContent = text;
  elements["chat-messages"].append(message);
  elements["coach-body"].scrollTop = elements["coach-body"].scrollHeight;
}

function renderSuggestedSteps(steps) {
  suggestedSteps = steps;
  const container = elements["suggested-steps"];
  container.replaceChildren();
  if (!steps.length) {
    container.hidden = true;
    return;
  }
  const disclosure = document.createElement("details");
  const heading = document.createElement("summary");
  heading.textContent = `Suggested steps (${steps.length})`;
  const list = document.createElement("ul");
  for (const step of steps) {
    const item = document.createElement("li");
    item.textContent = step;
    list.append(item);
  }
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Add steps to my task";
  button.addEventListener("click", () => {
    const task = currentTask();
    if (!task) return;
    const known = new Set(task.steps.map((step) => step.title.toLowerCase()));
    task.steps.push(...suggestedSteps
      .filter((step) => !known.has(step.toLowerCase()))
      .map((title) => ({ id: makeId(), title, done: false })));
    persistTasks();
    render();
    container.hidden = true;
    container.replaceChildren();
    addMessage("assistant", "Done — I added those steps to your task. You can edit or check them off as you go.");
  });
  disclosure.append(heading, list, button);
  container.append(disclosure);
  container.hidden = false;
  elements["coach-body"].scrollTop = elements["coach-body"].scrollHeight;
}

function renderToolResults(toolResults = []) {
  const container = elements["tool-results"];
  container.replaceChildren();
  for (const toolResult of toolResults) {
    if (toolResult.error && toolResult.action !== "gmail.search") {
      const error = document.createElement("p");
      error.className = "tool-result-error";
      error.textContent = `${toolResult.action || "Action"} could not be prepared: ${toolResult.error}`;
      container.append(error);
      continue;
    }
    if (toolResult.action !== "gmail.search") continue;
    const details = document.createElement("details");
    const messages = Array.isArray(toolResult.result?.messages) ? toolResult.result.messages : null;
    const summary = document.createElement("summary");
    summary.textContent = messages
      ? `Gmail returned ${messages.length} matching ${messages.length === 1 ? "email" : "emails"}`
      : "Gmail search did not complete";
    details.append(summary);
    if (toolResult.error) {
      const error = document.createElement("p");
      error.textContent = toolResult.error;
      details.append(error);
    } else if (messages) {
      details.open = messages.length > 0;
      for (const message of messages) {
        const article = document.createElement("article");
        article.className = "tool-result-email";
        const subject = document.createElement("strong");
        subject.textContent = message.subject || "(No subject)";
        const metadata = document.createElement("p");
        metadata.textContent = [message.from, message.date].filter(Boolean).join(" · ");
        article.append(subject, metadata);
        const snippet = message.snippet || message.body || "";
        if (snippet) {
          const preview = document.createElement("p");
          preview.textContent = snippet;
          article.append(preview);
        }
        if (message.body && message.snippet && message.body !== message.snippet) {
          const bodyDetails = document.createElement("details");
          const bodySummary = document.createElement("summary");
          bodySummary.textContent = "Show message text";
          const body = document.createElement("p");
          body.textContent = message.body;
          bodyDetails.append(bodySummary, body);
          article.append(bodyDetails);
        }
        details.append(article);
      }
    }
    container.append(details);
  }
}

function renderActions(actions) {
  const container = elements["pending-actions"];
  container.replaceChildren();
  for (const action of actions) {
    const card = document.createElement("section");
    card.className = "pending-action";
    const title = document.createElement("strong");
    title.textContent = action.summary;
    const status = document.createElement("span");
    status.className = "pending-action-status";
    status.textContent = action.status === "pending" ? "Approval required" : action.status;
    const details = document.createElement("pre");
    details.textContent = JSON.stringify(action.arguments, null, 2);
    card.append(title, status, details);
    if (action.status === "pending") {
      const approve = document.createElement("button");
      approve.type = "button";
      approve.textContent = "Approve and run";
      approve.dataset.actionId = action.id;
      approve.dataset.decision = "approve";
      const reject = document.createElement("button");
      reject.type = "button";
      reject.textContent = "Reject";
      reject.dataset.actionId = action.id;
      reject.dataset.decision = "reject";
      card.append(approve, reject);
    } else if (action.result) {
      const result = document.createElement("p");
      result.textContent = action.result;
      card.append(result);
    }
    container.append(card);
  }
}

async function refreshActions() {
  const response = await fetch("/api/actions");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load Google action approvals.");
  renderActions(result.actions);
}

async function refreshGoogleStatus() {
  const response = await fetch("/api/google/status");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not check Google connection.");
  elements["google-status"].textContent = result.connected
    ? `Connected: ${result.services.join(", ")}`
    : "Not connected";
  elements["connect-google"].hidden = result.connected;
  elements["disconnect-google"].hidden = !result.connected;
}

function renderRun(run) {
  currentRun = run;
  const panel = elements["autonomous-run"];
  panel.hidden = !run;
  elements["run-task"].disabled = Boolean(run && ["queued", "running", "waiting_approval", "needs_input"].includes(run.status));
  elements["run-task"].textContent = !run
    ? "Run this task independently"
    : run.status === "completed"
      ? "Continue this task with the agent"
      : run.status === "failed" || run.status === "cancelled"
        ? "Try agent run again"
        : "Run this task independently";
  if (!run) return;
  const details = `${run.progress} · ${run.modelTurns}/${run.limits.maxModelTurns} model turns · ${run.toolCalls}/${run.limits.maxToolCalls} tool calls`;
  elements["run-status-text"].textContent = `${run.status.replaceAll("_", " ")} — ${details}`;
  const reply = run.error || run.reply || "";
  elements["run-reply"].textContent = run.status === "completed"
    ? `${reply}\n\nAgent run finished; your task remains open. Continue with the button above, or mark it complete when you are done.`
    : reply;
  elements["run-answer-form"].hidden = run.status !== "needs_input";
  elements["cancel-run"].hidden = !["queued", "running", "waiting_approval", "needs_input"].includes(run.status);
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
    elements["run-task"].disabled = false;
  }
}

async function refreshRuns() {
  const response = await fetch("/api/runs", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load agent runs.");
  const task = currentTask();
  const run = task ? result.runs.find((item) => item.taskId === task.id) : null;
  const enteredApprovalWait = run?.status === "waiting_approval" && currentRun?.id === run.id &&
    currentRun.status !== "waiting_approval";
  const needsApprovalRefresh = run?.status === "waiting_approval" &&
    (currentRun?.id !== run.id || enteredApprovalWait);
  renderRun(run || null);
  if (needsApprovalRefresh) await refreshActions();
  if (run && ["queued", "running", "waiting_approval"].includes(run.status)) {
    if (runPollTimer) clearTimeout(runPollTimer);
    runPollTimer = setTimeout(() => refreshRuns().catch(reportError), 2000);
  } else if (runPollTimer) {
    clearTimeout(runPollTimer);
    runPollTimer = null;
  }
  if (run && ["completed", "needs_input", "failed", "cancelled"].includes(run.status)) {
    const response = await fetch("/api/tasks", { cache: "no-store" });
    const taskData = await response.json();
    if (response.ok) {
      tasks = taskData.tasks;
      render();
    }
  }
}

elements["run-task"].addEventListener("click", async () => {
  const task = currentTask();
  if (!task) return;
  elements["run-task"].disabled = true;
  try {
    await saveQueue;
    const response = await fetch("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId: task.id }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not start an agent run.");
    renderRun(result.run);
    refreshRuns().catch(reportError);
  } catch (error) {
    elements["run-task"].disabled = false;
    reportError(error);
    refreshRuns().catch(reportError);
  }
});

elements["run-answer-form"].addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentRun) return;
  const message = elements["run-answer"].value.trim();
  if (!message) return;
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(currentRun.id)}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not resume the run.");
    elements["run-answer"].value = "";
    renderRun(result.run);
    refreshRuns().catch(reportError);
  } catch (error) {
    reportError(error);
  }
});

elements["cancel-run"].addEventListener("click", async () => {
  if (!currentRun) return;
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(currentRun.id)}/cancel`, {
      method: "POST",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not cancel the run.");
    renderRun(result.run);
    refreshActions().catch(reportError);
  } catch (error) {
    reportError(error);
  }
});

elements["pending-actions"].addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action-id]");
  if (!button) return;
  button.disabled = true;
  try {
    const response = await fetch(`/api/actions/${encodeURIComponent(button.dataset.actionId)}/${button.dataset.decision}`, {
      method: "POST",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not process that action.");
    await refreshActions();
    await refreshRuns();
  } catch (error) {
    reportError(error);
    await refreshActions().catch(reportError);
    button.disabled = false;
  }
});

elements["disconnect-google"].addEventListener("click", async () => {
  try {
    const response = await fetch("/api/google/disconnect", { method: "POST" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not disconnect Google.");
    await refreshGoogleStatus();
  } catch (error) {
    reportError(error);
  }
});

elements["sign-out"].addEventListener("click", async () => {
  await fetch("/auth/logout", { method: "POST" });
  window.location.reload();
});

async function sendMessage(message) {
  const task = currentTask();
  if (!task || isSending || !message.trim()) {
    if (!task) {
      elements["agent-error"].textContent = "Choose a task first so your coach knows what to help with.";
      elements["agent-error"].hidden = false;
    }
    return;
  }
  const text = message.trim();
  elements["coach-welcome"].hidden = true;
  elements["agent-error"].hidden = true;
  elements["suggested-steps"].hidden = true;
  elements["tool-results"].replaceChildren();
  addMessage("user", text);
  conversation.push({ role: "user", parts: [{ text }] });
  elements["coach-message"].value = "";
  isSending = true;
  elements["send-message"].disabled = true;
  elements["send-message"].innerHTML = "…";

  try {
    const response = await fetch("/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: task.title,
        taskId: task.id,
        steps: task.steps.map((step) => step.title),
        message: text,
        history: conversation.slice(-10, -1),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The coach could not respond.");
    addMessage("assistant", result.reply);
    conversation.push({ role: "model", parts: [{ text: result.reply }] });
    renderSuggestedSteps(result.steps);
    renderToolResults(result.toolResults);
    await refreshActions();
  } catch (error) {
    elements["agent-error"].textContent = error.message || "Unable to reach the coach. Please try again.";
    elements["agent-error"].hidden = false;
  } finally {
    isSending = false;
    elements["send-message"].disabled = false;
    elements["send-message"].innerHTML = "<span>↑</span>";
    elements["coach-body"].scrollTop = elements["coach-body"].scrollHeight;
  }
}

elements["coach-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage(elements["coach-message"].value);
});

document.querySelectorAll("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => sendMessage(button.dataset.prompt));
});

elements["today-label"].textContent = new Intl.DateTimeFormat(undefined, {
  weekday: "short", month: "short", day: "numeric",
}).format(new Date());

async function initialize() {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get("error");
  if (authError) {
    const messages = {
      access_denied: "Google denied sign-in. Make sure your account is on the app’s Google Cloud test-user list.",
      oauth_state_expired: "The sign-in request expired or did not match this browser. Start sign-in again.",
      sign_in_again: "Your session changed while connecting Google. Sign in again, then reconnect Workspace.",
      oauth_failed: "Google sign-in could not finish. Check the Pi server log and the registered redirect URI.",
    };
    elements["auth-error"].textContent = messages[authError] || `Google sign-in failed: ${authError.replaceAll("_", " ")}.`;
    elements["auth-error"].hidden = false;
  }

  try {
    const sessionResponse = await fetch("/api/session", { cache: "no-store" });
    const session = await sessionResponse.json();
    if (!session.user) {
      elements["auth-gate"].hidden = false;
      return;
    }
    elements["app-shell"].hidden = false;
    elements["auth-gate"].hidden = true;
    elements["account-email"].textContent = session.user.email;
    const [tasksResponse] = await Promise.all([
      fetch("/api/tasks", { cache: "no-store" }),
      refreshGoogleStatus(),
      refreshActions(),
    ]);
    const taskData = await tasksResponse.json();
    if (!tasksResponse.ok) throw new Error(taskData.error || "Could not load your tasks.");
    tasks = taskData.tasks;
    let importedLegacyTasks = false;
    if (!tasks.length) {
      try {
        const legacy = JSON.parse(localStorage.getItem(legacyStorageKey) || "[]");
        if (Array.isArray(legacy)) {
          tasks = legacy.filter((task) =>
            task && typeof task.id === "string" && typeof task.title === "string" &&
            typeof task.done === "boolean" && Array.isArray(task.steps),
          ).map((task) => ({
            ...task,
            active: Boolean(task.active),
            steps: task.steps.filter((step) =>
              step && typeof step.id === "string" && typeof step.title === "string" &&
              typeof step.done === "boolean",
            ),
          }));
          importedLegacyTasks = tasks.length > 0;
        }
      } catch {
        tasks = [];
      }
    }
    const savedFocus = tasks.find((task) => task.active && !task.done);
    activeId = savedFocus?.id || null;
    const normalized = tasks.map((task) => ({ ...task, active: task.id === activeId }));
    if (JSON.stringify(normalized) !== JSON.stringify(taskData.tasks)) {
      tasks = normalized;
      await persistTasks();
    }
    if (importedLegacyTasks || taskData.tasks.length) localStorage.removeItem(legacyStorageKey);
    render();
    await refreshRuns();
  } catch (error) {
    elements["auth-gate"].hidden = false;
    elements["auth-error"].textContent = error.message || "Could not load your account.";
    elements["auth-error"].hidden = false;
  }
}

initialize();
