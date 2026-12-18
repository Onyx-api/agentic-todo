const storageKey = "agentic-todo.tasks.v1";
const elements = Object.fromEntries(
  [
    "task-count", "focus-title", "today-label", "task-list", "empty-state", "list-footer",
    "add-task-form", "new-task", "clear-completed", "focus-empty", "focus-active",
    "active-title", "close-focus", "progress-value", "progress-bar", "step-list",
    "add-step-toggle", "add-step-form", "new-step", "complete-task", "coach-form",
    "coach-message", "coach-body", "coach-welcome", "chat-messages", "suggested-steps",
    "agent-error", "send-message",
  ].map((id) => [id, document.getElementById(id)]),
);

let tasks = loadTasks();
let activeId = tasks.find((task) => task.active && !task.done)?.id || null;
let conversation = [];
let suggestedSteps = [];
let isSending = false;

function loadTasks() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(stored)
      ? stored.filter((task) =>
        task && typeof task.id === "string" && typeof task.title === "string" &&
        typeof task.done === "boolean" && Array.isArray(task.steps),
      ).map((task) => ({
        ...task,
        active: Boolean(task.active),
        steps: task.steps.filter((step) =>
          step && typeof step.id === "string" && typeof step.title === "string" &&
          typeof step.done === "boolean",
        ),
      }))
      : [];
  } catch {
    return [];
  }
}

function saveTasks() {
  localStorage.setItem(storageKey, JSON.stringify(tasks));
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
  elements["suggested-steps"].hidden = true;
  elements["suggested-steps"].replaceChildren();
  elements["coach-welcome"].hidden = false;
  elements["agent-error"].hidden = true;
  elements["agent-error"].textContent = "";
}

function setFocus(id) {
  activeId = id;
  tasks = tasks.map((task) => ({ ...task, active: task.id === id }));
  saveTasks();
  resetConversation();
  render();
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
    saveTasks();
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
    saveTasks();
    render();
  }
});

elements["close-focus"].addEventListener("click", () => setFocus(null));
elements["clear-completed"].addEventListener("click", () => {
  tasks = tasks.filter((task) => !task.done);
  saveTasks();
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
  saveTasks();
  render();
});

elements["step-list"].addEventListener("click", (event) => {
  const button = event.target.closest('[data-action="toggle-step"]');
  const task = currentTask();
  if (!button || !task) return;
  const step = task.steps.find((item) => item.id === button.dataset.id);
  if (!step) return;
  step.done = !step.done;
  saveTasks();
  render();
});

elements["complete-task"].addEventListener("click", () => {
  const task = currentTask();
  if (!task) return;
  task.done = true;
  activeId = null;
  tasks = tasks.map((item) => ({ ...item, active: false }));
  saveTasks();
  resetConversation();
  render();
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
  const heading = document.createElement("strong");
  heading.textContent = "Suggested steps";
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
    saveTasks();
    render();
    container.hidden = true;
    container.replaceChildren();
    addMessage("assistant", "Done — I added those steps to your task. You can edit or check them off as you go.");
  });
  container.append(heading, list, button);
  container.hidden = false;
  elements["coach-body"].scrollTop = elements["coach-body"].scrollHeight;
}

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

const savedFocus = tasks.find((task) => task.active && !task.done);
if (savedFocus) activeId = savedFocus.id;
tasks = tasks.map((task) => ({ ...task, active: task.id === activeId }));
saveTasks();
render();
