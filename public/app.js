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
      submitCorrection.type = "submit
