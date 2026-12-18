const STORAGE_KEY = "luna_ai_conversations_v1";

const sidebar = document.getElementById("sidebar");
const sidebarBackdrop = document.getElementById("sidebarBackdrop");
const menuToggleBtn = document.getElementById("menuToggleBtn");
const newChatBtn = document.getElementById("newChatBtn");
const conversationList = document.getElementById("conversationList");
const apiStatus = document.getElementById("apiStatus");
const chatTitle = document.getElementById("chatTitle");
const modelSelect = document.getElementById("modelSelect");
const instructionsToggleBtn = document.getElementById("instructionsToggleBtn");
const instructionsPanel = document.getElementById("instructionsPanel");
const instructionsInput = document.getElementById("instructionsInput");
const messagesContainer = document.getElementById("messagesContainer");
const welcomeView = document.getElementById("welcomeView");
const chatForm = document.getElementById("chatForm");
const promptInput = document.getElementById("promptInput");
const sendBtn = document.getElementById("sendBtn");
const stopBtn = document.getElementById("stopBtn");

let conversations = loadConversations();
let activeConversationId = conversations[0]?.id ?? null;
let activeAbortController = null;
let isStreaming = false;

function createConversation() {
    return {
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        title: "New Chat",
        model: modelSelect.value || "gpt-6-luna",
        instructions: "",
        previousResponseId: null,
        messages: [],
        updatedAt: Date.now()
    };
}

function loadConversations() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [createEmptyInitial()];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) && parsed.length > 0 ? parsed : [createEmptyInitial()];
    } catch {
        return [createEmptyInitial()];
    }
}

function createEmptyInitial() {
    return {
        id: String(Date.now()),
        title: "New Chat",
        model: "gpt-6-luna",
        instructions: "",
        previousResponseId: null,
        messages: [],
        updatedAt: Date.now()
    };
}

function saveConversations() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
}

function getActiveConversation() {
    let conv = conversations.find((c) => c.id === activeConversationId);
    if (!conv) {
        conv = createConversation();
        conversations.unshift(conv);
        activeConversationId = conv.id;
    }
    return conv;
}

function escapeHtml(text) {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatInlineMarkdown(escapedLine) {
    return escapedLine
        .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function renderAssistantMarkdown(rawText) {
    if (!rawText) return "";
    const parts = rawText.split(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g);
    let html = "";

    for (let i = 0; i < parts.length; i += 3) {
        const prose = parts[i] ?? "";
        if (prose) {
            const blocks = prose.split(/\n{2,}/);
            for (const block of blocks) {
                const lines = block.split("\n");
                const isList = lines.every((l) => /^\s*[-*]\s+/.test(l));
                if (isList) {
                    const items = lines
                        .map((l) => `<li>${formatInlineMarkdown(escapeHtml(l.replace(/^\s*[-*]\s+/, "")))}</li>`)
                        .join("");
                    html += `<ul>${items}</ul>`;
                } else {
                    const formatted = lines.map((l) => formatInlineMarkdown(escapeHtml(l))).join("<br>");
                    html += `<p>${formatted}</p>`;
                }
            }
        }

        if (i + 2 < parts.length) {
            const lang = escapeHtml(parts[i + 1] || "code");
            const code = escapeHtml(parts[i + 2].replace(/\n$/, ""));
            html += `
                <div class="code-block">
                    <div class="code-block-header">
                        <span>${lang}</span>
                        <button class="copy-code-btn" type="button">Copy</button>
                    </div>
                    <pre><code>${code}</code></pre>
                </div>
            `;
        }
    }

    return html;
}

function renderSidebar() {
    conversationList.innerHTML = "";
    for (const conv of conversations) {
        const li = document.createElement("li");
        li.className = `conversation-item${conv.id === activeConversationId ? " active" : ""}`;

        const titleSpan = document.createElement("span");
        titleSpan.className = "conversation-title";
        titleSpan.textContent = conv.title;

        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "conversation-delete";
        deleteBtn.title = "Delete conversation";
        deleteBtn.textContent = "×";
        deleteBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            deleteConversation(conv.id);
        });

        li.append(titleSpan, deleteBtn);
        li.addEventListener("click", () => {
            if (isStreaming) return;
            activeConversationId = conv.id;
            closeMobileSidebar();
            renderAll();
        });

        conversationList.appendChild(li);
    }
}

function createMessageElement(msg, streaming = false) {
    const row = document.createElement("div");
    row.className = `message-row ${msg.role}${msg.isError ? " error" : ""}`;

    const roleLabel = document.createElement("div");
    roleLabel.className = "message-role";
    roleLabel.textContent = msg.role === "user" ? "You" : msg.model || "Assistant";

    const bubble = document.createElement("div");
    bubble.className = `message-bubble${streaming ? " streaming-cursor" : ""}`;

    if (msg.role === "user" || msg.isError) {
        bubble.textContent = msg.content;
    } else {
        bubble.innerHTML = renderAssistantMarkdown(msg.content);
    }

    row.append(roleLabel, bubble);
    return { row, bubble };
}

function renderMessages() {
    const conv = getActiveConversation();
    chatTitle.textContent = conv.title;
    modelSelect.value = conv.model || "gpt-6-luna";
    instructionsInput.value = conv.instructions || "";
    promptInput.placeholder = `Message ${modelSelect.value}... (Enter to send, Shift+Enter for new line)`;

    messagesContainer.innerHTML = "";
    if (conv.messages.length === 0) {
        messagesContainer.appendChild(welcomeView);
        welcomeView.classList.remove("hidden");
        return;
    }

    for (const msg of conv.messages) {
        const { row } = createMessageElement(msg, false);
        messagesContainer.appendChild(row);
    }

    scrollToBottom();
}

function renderAll() {
    renderSidebar();
    renderMessages();
}

function scrollToBottom() {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

function deleteConversation(id) {
    if (isStreaming) return;
    conversations = conversations.filter((c) => c.id !== id);
    if (conversations.length === 0) {
        conversations.push(createConversation());
    }
    if (!conversations.some((c) => c.id === activeConversationId)) {
        activeConversationId = conversations[0].id;
    }
    saveConversations();
    renderAll();
}

function startNewChat() {
    if (isStreaming) return;
    const conv = createConversation();
    conversations.unshift(conv);
    activeConversationId = conv.id;
    saveConversations();
    renderAll();
    closeMobileSidebar();
    promptInput.focus();
}

function setStreamingState(active) {
    isStreaming = active;
    sendBtn.disabled = active;
    stopBtn.classList.toggle("hidden", !active);
}

async function sendMessage(text) {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return;

    const conv = getActiveConversation();
    conv.model = modelSelect.value;
    conv.instructions = instructionsInput.value.trim();

    if (conv.messages.length === 0) {
        conv.title = trimmed.length > 36 ? `${trimmed.slice(0, 36)}...` : trimmed;
    }

    const userMsg = { role: "user", content: trimmed };
    const assistantMsg = { role: "assistant", content: "", model: conv.model, isError: false };
    conv.messages.push(userMsg, assistantMsg);
    conv.updatedAt = Date.now();
    saveConversations();
    renderSidebar();
    chatTitle.textContent = conv.title;

    if (welcomeView.parentElement === messagesContainer) {
        welcomeView.remove();
    }

    const { row: userRow } = createMessageElement(userMsg, false);
    const { row: assistantRow, bubble: assistantBubble } = createMessageElement(assistantMsg, true);
    messagesContainer.append(userRow, assistantRow);
    scrollToBottom();

    promptInput.value = "";
    autoResizeTextarea();
    setStreamingState(true);

    activeAbortController = new AbortController();

    try {
        const response = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: activeAbortController.signal,
            body: JSON.stringify({
                message: trimmed,
                previousResponseId: conv.previousResponseId,
                model: conv.model,
                instructions: conv.instructions
            })
        });

        if (!response.ok || !response.body) {
            let errText = `Request failed (${response.status})`;
            try {
                const json = await response.json();
                if (json?.error) errText = json.error;
            } catch {
                // ignore JSON parse failure
            }
            throw new Error(errText);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
            const { value, done } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const rawEvents = buffer.split("\n\n");
            buffer = rawEvents.pop() ?? "";

            for (const rawEvent of rawEvents) {
                const lines = rawEvent.split("\n");
                let eventType = "message";
                let dataStr = "";

                for (const line of lines) {
                    if (line.startsWith("event:")) {
                        eventType = line.slice(6).trim();
                    } else if (line.startsWith("data:")) {
                        dataStr += line.slice(5).trim();
                    }
                }

                if (!dataStr) continue;
                const payload = JSON.parse(dataStr);

                if (eventType === "delta" && typeof payload.delta === "string") {
                    assistantMsg.content += payload.delta;
                    assistantBubble.innerHTML = renderAssistantMarkdown(assistantMsg.content);
                    scrollToBottom();
                } else if (eventType === "done") {
                    if (payload.responseId) {
                        conv.previousResponseId = payload.responseId;
                    }
                } else if (eventType === "error") {
                    throw new Error(payload.message || "Stream error");
                }
            }
        }
    } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
            if (!assistantMsg.content) {
                assistantMsg.content = "(Stopped)";
            }
        } else {
            assistantMsg.isError = true;
            assistantMsg.content = err instanceof Error ? err.message : "Something went wrong.";
            assistantRow.classList.add("error");
            assistantBubble.textContent = assistantMsg.content;
        }
    } finally {
        assistantBubble.classList.remove("streaming-cursor");
        if (!assistantMsg.isError) {
            assistantBubble.innerHTML = renderAssistantMarkdown(assistantMsg.content);
        }
        conv.updatedAt = Date.now();
        saveConversations();
        setStreamingState(false);
        activeAbortController = null;
        promptInput.focus();
    }
}

function autoResizeTextarea() {
    promptInput.style.height = "auto";
    promptInput.style.height = `${Math.min(promptInput.scrollHeight, 180)}px`;
}

function closeMobileSidebar() {
    sidebar.classList.remove("open");
    sidebarBackdrop.classList.add("hidden");
}

async function checkHealth() {
    try {
        const res = await fetch("/api/health");
        const data = await res.json();
        if (data.ok && data.hasApiKey) {
            apiStatus.className = "api-status ready";
            apiStatus.textContent = "API key loaded • Ready";
        } else {
            apiStatus.className = "api-status error";
            apiStatus.textContent = "Missing OPENAI_API_KEY in .env";
        }
    } catch {
        apiStatus.className = "api-status error";
        apiStatus.textContent = "Server unreachable";
    }
}

chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage(promptInput.value);
});

promptInput.addEventListener("input", autoResizeTextarea);
promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage(promptInput.value);
    }
});

stopBtn.addEventListener("click", () => {
    activeAbortController?.abort();
});

newChatBtn.addEventListener("click", startNewChat);

modelSelect.addEventListener("change", () => {
    const conv = getActiveConversation();
    conv.model = modelSelect.value;
    saveConversations();
    promptInput.placeholder = `Message ${conv.model}... (Enter to send, Shift+Enter for new line)`;
});

instructionsToggleBtn.addEventListener("click", () => {
    instructionsPanel.classList.toggle("hidden");
});

instructionsInput.addEventListener("input", () => {
    const conv = getActiveConversation();
    conv.instructions = instructionsInput.value;
    saveConversations();
});

messagesContainer.addEventListener("click", async (e) => {
    const target = e.target;
    if (target instanceof HTMLElement && target.classList.contains("copy-code-btn")) {
        const codeEl = target.closest(".code-block")?.querySelector("code");
        if (!codeEl) return;
        await navigator.clipboard.writeText(codeEl.textContent ?? "");
        target.textContent = "Copied!";
        setTimeout(() => {
            target.textContent = "Copy";
        }, 1500);
    }
});

document.querySelectorAll(".starter-card").forEach((btn) => {
    btn.addEventListener("click", () => {
        const prompt = btn.getAttribute("data-prompt");
        if (prompt) sendMessage(prompt);
    });
});

menuToggleBtn.addEventListener("click", () => {
    sidebar.classList.add("open");
    sidebarBackdrop.classList.remove("hidden");
});

sidebarBackdrop.addEventListener("click", closeMobileSidebar);

renderAll();
checkHealth();
