const elements = Object.fromEntries(
  [
    "task-count", "focus-title", "today-label", "task-list", "empty-state", "list-footer",
    "add-task-form", "new-task", "clear-completed", "focus-empty", "focus-active",
    "active-title", "close-focus", "progress-value", "progress-bar", "step-list",
    "add-step-toggle", "add-step-form", "new-step", "complete-task", "task-agent-card",
    "run-task-label", "run-header-meta", "enable-notifications", "agent-status-dot",
    "coach-body", "autonomous-run", "run-status-text", "run-reply", "run-log",
    "run-log-count", "run-log-list", "tool-results", "pending-actions", "run-controls",
    "check-now-run", "cancel-run", "agent-error", "run-answer-form", "run-answer",
    "send-message", "auth-gate", "auth-error", "app-shell", "account-email",
    "sign-out", "google-status", "connect-google", "disconnect-google",
  ].map((id) => [id, document.getElementById(id)]),
);

const legacyStorageKey = "agentic-todo.tasks.v1";
const livePollStatuses = new Set(["queued", "running", "waiting_approval"]);
const activeRunStatuses = new Set(["queued", "running", "waiting_approval", "needs_input", "waiting"]);
const notifyStatuses = new Set(["waiting_approval", "needs_input", "completed", "failed"]);

let tasks = [];
let activeId = null;
let isSending = false;
let saveQueue = Promise.resolve();
let currentRun = null;
let runsByTask = new Map();
let runPollTimer = null;
let lastRenderedActionsKey = "";
let lastRenderedToolsKey = "";
let lastRenderedLogKey = "";
let hasLoadedRunsOnce = false;
const lastKnownRunStatus = new Map();

function localTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function reportError(error) {
  elements["agent-error"].textContent = error.message || "Something went wrong.";
  elements["agent-error"].hidden = false;
}

function clearError() {
  elements["agent-error"].hidden = true;
  elements["agent-error"].textContent = "";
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

function formatClock(timestamp) {
  if (!timestamp) return "";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(timestamp));
}

function runBadgeInfo(run) {
  if (!run) return null;
  if (run.status === "queued" || run.status === "running") return { label: "Working", cls: "is-working" };
  if (run.status === "waiting_approval") return { label: "Approve", cls: "is-approval" };
  if (run.status === "needs_input") return { label: "Needs you", cls: "is-input" };
  if (run.status === "waiting") return { label: "Waiting", cls: "is-waiting" };
  if (run.status === "failed") return { label: "Error", cls: "is-failed" };
  return null;
}

function updateNotificationButton() {
  const supported = "Notification" in window;
  elements["enable-notifications"].hidden = !supported || Notification.permission !== "default";
}

function maybeNotifyRunChange(run) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const task = tasks.find((item) => item.id === run.taskId);
  const title = task ? task.title : "Task agent";
  const bodies = {
    waiting_approval: "Approval needed before making a Google change.",
    needs_input: run.reply || "The agent has a question for you.",
    completed: run.reply || "Agent run finished.",
    failed: run.error || "Agent run stopped with an error.",
  };
  const body = bodies[run.status];
  if (!body) return;
  try {
    const notification = new Notification(title, {
      body: body.slice(0, 180),
      tag: `focus-run-${run.id}-${run.status}`,
    });
    notification.onclick = () => {
      window.focus();
      if (task && !task.done) setFocus(task.id);
      notification.close();
    };
  } catch {
    // Ignore notification errors in restricted browser contexts.
  }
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
  elements["task-agent-card"].hidden = !active;

  elements["task-list"].innerHTML = tasks.map((task) => {
    const activeClass = task.id === activeId ? " is-active" : "";
    const doneClass = task.done ? " is-done" : "";
    const stepCount = task.steps?.length || 0;
    const badge = !task.done ? runBadgeInfo(runsByTask.get(task.id)) : null;
    const badgeHtml = badge
      ? `<span class="task-agent-badge ${badge.cls}">${badge.label}</span>`
      : "";
    const metaText = task.done
      ? "Done"
      : task.id === activeId
        ? "In focus"
        : stepCount
          ? `${stepCount} ${stepCount === 1 ? "step" : "steps"}`
          : "Open";
    return `<div class="task-row${activeClass}${doneClass}">
      <button class="task-open" type="button" data-action="${task.done ? "reopen" : "focus"}" data-id="${escapeHtml(task.id)}" aria-label="${task.done ? "Reopen" : "Focus on"} ${escapeHtml(task.title)}">${task.done ? "✓" : ""}</button>
      <button class="task-name" type="button" data-action="${task.done ? "reopen" : "focus"}" data-id="${escapeHtml(task.id)}">${escapeHtml(task.title)}</button>
      ${badgeHtml}
      <span class="task-meta">${metaText}</span>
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

function resetTaskAgentView() {
  lastRenderedActionsKey = "";
  lastRenderedToolsKey = "";
  lastRenderedLogKey = "";
  elements["tool-results"].replaceChildren();
  elements["pending-actions"].replaceChildren();
  elements["run-log-list"].replaceChildren();
  elements["run-log"].hidden = true;
  elements["run-log"].open = false;
  clearError();
}

function setFocus(id) {
  activeId = id;
  tasks = tasks.map((task) => ({ ...task, active: task.id === id }));
  persistTasks();
  resetTaskAgentView();
  render();
  const task = currentTask();
  renderRun(task ? runsByTask.get(task.id) || null : null);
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
      resetTaskAgentView();
      renderRun(null);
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
  resetTaskAgentView();
  renderRun(null);
  render();
  refreshRuns().catch(reportError);
});

elements["enable-notifications"].addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  try {
    await Notification.requestPermission();
  } finally {
    updateNotificationButton();
  }
});

function renderRunLog(log = []) {
  const signature = JSON.stringify(log);
  if (signature === lastRenderedLogKey) return;
  lastRenderedLogKey = signature;

  elements["run-log-count"].textContent = String(log.length);
  elements["run-log"].hidden = log.length === 0;
  elements["run-log-list"].replaceChildren();
  for (const entry of log) {
    const li = document.createElement("li");
    const time = document.createElement("span");
    time.className = "run-log-time";
    time.textContent = formatClock(entry.at);
    const text = document.createElement("span");
    text.textContent = entry.text || "";
    li.append(time, text);
    elements["run-log-list"].append(li);
  }
}

function renderToolResults(toolResults = []) {
  const signature = JSON.stringify(toolResults);
  if (signature === lastRenderedToolsKey) return;
  lastRenderedToolsKey = signature;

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
  const signature = JSON.stringify(actions.map((a) => [a.id, a.status, a.result, a.arguments]));
  if (signature === lastRenderedActionsKey) return;
  lastRenderedActionsKey = signature;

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
      const buttonRow = document.createElement("div");
      buttonRow.className = "pending-action-buttons";

      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "action-approve";
      approve.textContent = "Approve and run";
      approve.dataset.actionId = action.id;
      approve.dataset.decision = "approve";

      const correct = document.createElement("button");
      correct.type = "button";
      correct.className = "action-secondary";
      correct.textContent = "Request a change";
      correct.dataset.correctToggle = action.id;

      const reject = document.createElement("button");
      reject.type = "button";
      reject.className = "action-secondary";
      reject.textContent = "Reject";
      reject.dataset.actionId = action.id;
      reject.dataset.decision = "reject";

      buttonRow.append(approve, correct, reject);

      const correctionForm = document.createElement("form");
      correctionForm.className = "action-correction-form";
      correctionForm.hidden = true;
      correctionForm.dataset.correctionFor = action.id;
      const correction = document.createElement("textarea");
      correction.required = true;
      correction.maxLength = 2000;
      correction.rows = 2;
      correction.placeholder = "What should the agent change in this proposal?";
      correction.setAttribute("aria-label", "Correction instructions");
      const submitCorrection = document.createElement("button");
      submitCorrection.type = "submit";
      submitCorrection.textContent = "Revise proposal";
      correctionForm.append(correction, submitCorrection);

      card.append(buttonRow, correctionForm);
    } else if (action.result) {
      const result = document.createElement("p");
      result.className = "pending-action-result";
      result.textContent = action.result;
      card.append(result);
    }
    container.append(card);
  }
}

async function refreshActions() {
  const requestedTaskId = currentTask()?.id || null;
  if (!requestedTaskId) {
    renderActions([]);
    return;
  }
  const response = await fetch("/api/actions", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load Google action approvals.");
  if ((currentTask()?.id || null) !== requestedTaskId) return;
  renderActions(result.actions.filter((action) => action.taskId === requestedTaskId));
}

async function refreshGoogleStatus() {
  const response = await fetch("/api/google/status", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not check Google connection.");
  elements["google-status"].textContent = result.connected
    ? `Connected: ${result.services.join(", ")}`
    : "Not connected";
  elements["connect-google"].hidden = result.connected;
  elements["disconnect-google"].hidden = !result.connected;
}

function updateInputAvailability() {
  const task = currentTask();
  const isBusy = Boolean(currentRun && livePollStatuses.has(currentRun.status));
  elements["run-answer"].disabled = !task || isBusy || isSending;
  elements["send-message"].disabled = !task || isBusy || isSending;
}

function renderRun(run) {
  currentRun = run;
  const task = currentTask();
  const dot = elements["agent-status-dot"];
  dot.className = "online-dot";

  elements["run-task-label"].textContent = task ? task.title : "Task agent";

  if (!run) {
    elements["run-header-meta"].textContent = "Work panel for this task · Gemini";
    elements["run-status-text"].textContent = task ? "Ready when you are." : "Choose a task to start.";
    elements["run-reply"].textContent = "";
    elements["check-now-run"].hidden = true;
    elements["cancel-run"].hidden = true;
    elements["run-controls"].hidden = true;
    elements["send-message"].textContent = "Run";
    elements["run-answer"].placeholder = "Optional details for the agent, or press Run…";
    dot.title = "Ready";
    renderRunLog([]);
    renderToolResults([]);
    updateInputAvailability();
    return;
  }

  elements["run-header-meta"].textContent =
    `${run.modelTurns}/${run.limits.maxModelTurns} turns · ${run.toolCalls}/${run.limits.maxToolCalls} tool calls`;

  const nextCheckNote = run.status === "waiting" && run.nextCheckAt
    ? ` · next check ~${formatClock(run.nextCheckAt)}`
    : "";
  const statusLabel = run.status.replaceAll("_", " ");
  elements["run-status-text"].textContent = `${statusLabel} — ${run.progress}${nextCheckNote}`;
  elements["run-reply"].textContent = run.error || run.reply || "";

  if (run.status === "queued" || run.status === "running") {
    dot.classList.add("is-working");
    dot.title = "Working";
  } else if (run.status === "waiting_approval" || run.status === "needs_input") {
    dot.classList.add("is-attention");
    dot.title = "Needs your attention";
  } else if (run.status === "waiting") {
    dot.classList.add("is-waiting");
    dot.title = "Waiting";
  } else if (run.status === "failed") {
    dot.classList.add("is-error");
    dot.title = "Failed";
  } else {
    dot.title = "Ready";
  }

  const canCheckNow = run.status === "waiting";
  const canCancel = activeRunStatuses.has(run.status);
  elements["check-now-run"].hidden = !canCheckNow;
  elements["cancel-run"].hidden = !canCancel;
  elements["run-controls"].hidden = !canCheckNow && !canCancel;

  if (run.status === "needs_input") {
    elements["send-message"].textContent = "Continue";
    elements["run-answer"].placeholder = "Answer the agent’s question…";
  } else if (run.status === "waiting") {
    elements["send-message"].textContent = "Update";
    elements["run-answer"].placeholder = "Send an update to resume early, or click Check now…";
  } else if (run.status === "completed") {
    elements["send-message"].textContent = "Run";
    elements["run-answer"].placeholder = "Give a follow-up instruction, or press Run to continue…";
  } else {
    elements["send-message"].textContent = "Run";
    elements["run-answer"].placeholder = "Optional details for the agent, or press Run…";
  }

  renderRunLog(run.log || []);
  renderToolResults(run.toolResults || []);
  updateInputAvailability();
}

function scheduleNextPoll() {
  if (runPollTimer) {
    clearTimeout(runPollTimer);
    runPollTimer = null;
  }
  const openTaskIds = new Set(tasks.filter((task) => !task.done).map((task) => task.id));
  let hasFastRun = false;
  let hasWaitingRun = false;
  for (const [taskId, run] of runsByTask.entries()) {
    if (!openTaskIds.has(taskId)) continue;
    if (livePollStatuses.has(run.status)) hasFastRun = true;
    else if (run.status === "waiting") hasWaitingRun = true;
  }
  const interval = hasFastRun ? 2000 : hasWaitingRun ? 15_000 : 0;
  if (interval) {
    runPollTimer = setTimeout(() => refreshRuns().catch(reportError), interval);
  }
}

async function refreshRuns() {
  const requestedTaskId = currentTask()?.id || null;
  const response = await fetch("/api/runs", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load agent runs.");

  const nextMap = new Map();
  for (const run of result.runs) {
    if (!nextMap.has(run.taskId)) nextMap.set(run.taskId, run);
    const previousStatus = lastKnownRunStatus.get(run.id);
    if (hasLoadedRunsOnce && previousStatus !== run.status && notifyStatuses.has(run.status)) {
      maybeNotifyRunChange(run);
    }
    lastKnownRunStatus.set(run.id, run.status);
  }
  hasLoadedRunsOnce = true;
  runsByTask = nextMap;

  render();
  if ((currentTask()?.id || null) === requestedTaskId) {
    const task = currentTask();
    renderRun(task ? runsByTask.get(task.id) || null : null);
    await refreshActions();
  }
  scheduleNextPoll();
}

elements["run-answer"].addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    elements["run-answer-form"].requestSubmit();
  }
});

elements["run-answer-form"].addEventListener("submit", async (event) => {
  event.preventDefault();
  const task = currentTask();
  if (!task || isSending) return;
  const message = elements["run-answer"].value.trim();
  const isResume = currentRun && (currentRun.status === "needs_input" || currentRun.status === "waiting");
  if (isResume && !message) {
    elements["run-answer"].focus();
    return;
  }
  clearError();
  isSending = true;
  updateInputAvailability();
  try {
    await saveQueue;
    const response = await fetch(
      isResume ? `/api/runs/${encodeURIComponent(currentRun.id)}/resume` : "/api/runs",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          isResume
            ? { message }
            : { taskId: task.id, message, timeZone: localTimeZone() },
        ),
      },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not start or resume the task agent.");
    elements["run-answer"].value = "";
    runsByTask.set(task.id, result.run);
    lastKnownRunStatus.set(result.run.id, result.run.status);
    render();
    renderRun(result.run);
    refreshRuns().catch(reportError);
  } catch (error) {
    reportError(error);
  } finally {
    isSending = false;
    updateInputAvailability();
  }
});

elements["check-now-run"].addEventListener("click", async () => {
  if (!currentRun || currentRun.status !== "waiting") return;
  clearError();
  elements["check-now-run"].disabled = true;
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(currentRun.id)}/check-now`, {
      method: "POST",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not wake the waiting run.");
    runsByTask.set(result.run.taskId, result.run);
    renderRun(result.run);
    refreshRuns().catch(reportError);
  } catch (error) {
    reportError(error);
  } finally {
    elements["check-now-run"].disabled = false;
  }
});

elements["cancel-run"].addEventListener("click", async () => {
  if (!currentRun) return;
  clearError();
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(currentRun.id)}/cancel`, {
      method: "POST",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not cancel the run.");
    runsByTask.set(result.run.taskId, result.run);
    render();
    renderRun(result.run);
    lastRenderedActionsKey = "";
    refreshActions().catch(reportError);
    scheduleNextPoll();
  } catch (error) {
    reportError(error);
  }
});

elements["pending-actions"].addEventListener("click", async (event) => {
  const correctionToggle = event.target.closest("[data-correct-toggle]");
  if (correctionToggle) {
    const form = elements["pending-actions"].querySelector(
      `[data-correction-for="${CSS.escape(correctionToggle.dataset.correctToggle)}"]`,
    );
    if (form) {
      form.hidden = !form.hidden;
      if (!form.hidden) form.querySelector("textarea").focus();
    }
    return;
  }
  const button = event.target.closest("[data-action-id]");
  if (!button) return;
  clearError();
  button.disabled = true;
  try {
    const response = await fetch(
      `/api/actions/${encodeURIComponent(button.dataset.actionId)}/${button.dataset.decision}`,
      { method: "POST" },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not process that action.");
    lastRenderedActionsKey = "";
    await refreshRuns();
  } catch (error) {
    reportError(error);
    lastRenderedActionsKey = "";
    await refreshActions().catch(reportError);
    button.disabled = false;
  }
});

elements["pending-actions"].addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-correction-for]");
  if (!form) return;
  event.preventDefault();
  const actionId = form.dataset.correctionFor;
  const message = form.querySelector("textarea").value.trim();
  if (!message) return;
  clearError();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const response = await fetch(`/api/actions/${encodeURIComponent(actionId)}/correct`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, timeZone: localTimeZone() }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not request a revised proposal.");
    lastRenderedActionsKey = "";
    await refreshRuns();
  } catch (error) {
    reportError(error);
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
    updateNotificationButton();

    const [tasksResponse] = await Promise.all([
      fetch("/api/tasks", { cache: "no-store" }),
      refreshGoogleStatus(),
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
