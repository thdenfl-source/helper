import "highlight.js/styles/github-dark.css";
import "./style.css";
import { describeError, makeClient, runTurn } from "./api";
import { toAttachment, type Attachment } from "./attachments";
import { MODE_EFFORT, MODE_LABEL, buildSystemPrompt } from "./prompts";
import { enhance, renderAssistant, renderUser, toMarkdown, userText } from "./render";
import * as store from "./store";
import type { ContentBlock, Conversation, Mode, ModelId, Settings } from "./types";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const el = {
  app: $("#app"),
  list: $("#conv-list"),
  search: $<HTMLInputElement>("#search"),
  messages: $("#messages"),
  title: $("#conv-title"),
  meta: $("#conv-meta"),
  options: $("#options"),
  optMode: $<HTMLSelectElement>("#opt-mode"),
  optModel: $<HTMLSelectElement>("#opt-model"),
  optWeb: $<HTMLInputElement>("#opt-web"),
  composer: $<HTMLFormElement>("#composer"),
  input: $<HTMLTextAreaElement>("#input"),
  file: $<HTMLInputElement>("#file"),
  attachList: $("#attach-list"),
  send: $<HTMLButtonElement>("#send"),
  stop: $<HTMLButtonElement>("#stop"),
  settings: $<HTMLDialogElement>("#settings"),
  setKey: $<HTMLInputElement>("#set-key"),
  setModel: $<HTMLSelectElement>("#set-model"),
  setEffort: $<HTMLSelectElement>("#set-effort"),
  setWeb: $<HTMLInputElement>("#set-web"),
};

const MODEL_SHORT: Record<ModelId, string> = {
  "claude-opus-5-5": "Opus 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-5-5": "Haiku 5.5",
};

let settings: Settings = store.loadSettings();
let current: Conversation | null = null;
let pending: Attachment[] = [];
let abort: AbortController | null = null;

// ---------------- 대화 목록 ----------------

async function refreshList() {
  const q = el.search.value.trim().toLowerCase();
  const convs = (await store.listConversations()).filter((c) => !q || c.title.toLowerCase().includes(q));
  el.list.replaceChildren(
    ...convs.map((c) => {
      const item = document.createElement("div");
      item.className = "conv-item" + (c.id === current?.id ? " active" : "");
      item.innerHTML = `<span class="conv-name"></span><small>${MODE_LABEL[c.mode]}</small><button class="del" type="button" aria-label="삭제">🗑</button>`;
      item.querySelector(".conv-name")!.textContent = c.title;
      item.addEventListener("click", () => openConversation(c.id));
      item.querySelector(".del")!.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!confirm(`"${c.title}" 대화를 삭제할까요?`)) return;
        await store.deleteConversation(c.id);
        if (current?.id === c.id) newChat();
        refreshList();
      });
      return item;
    }),
  );
}

async function openConversation(id: string) {
  if (abort) return; // 응답 중에는 전환하지 않음
  const c = await store.getConversation(id);
  if (!c) return;
  current = c;
  renderConversation();
  refreshList();
  el.app.classList.remove("side-open");
}

function newChat() {
  if (abort) return;
  current = null;
  pending = [];
  el.optMode.value = settings.mode;
  el.optModel.value = settings.model;
  el.optWeb.checked = settings.webSearch;
  renderConversation();
  refreshList();
  el.app.classList.remove("side-open");
  el.input.focus();
}

// ---------------- 렌더링 ----------------

function renderHeader() {
  const started = !!current?.messages.length;
  el.options.hidden = started;
  el.title.textContent = current?.title ?? "새 대화";
  if (current && started) {
    const u = current.usage;
    el.meta.textContent = [
      MODE_LABEL[current.mode],
      MODEL_SHORT[current.model],
      current.webSearch ? "웹검색" : "",
      u ? `토큰 ${fmt(u.input + u.cacheRead)}↑ ${fmt(u.output)}↓` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  } else el.meta.textContent = "";
}

const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function bubble(role: "user" | "assistant" | "error", html: string): HTMLElement {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.innerHTML = html;
  enhance(div);
  el.messages.append(div);
  return div;
}

function renderConversation() {
  renderHeader();
  el.messages.replaceChildren();
  if (!current?.messages.length) {
    el.messages.innerHTML = `<div class="empty">
      <h1>무엇을 도와드릴까요?</h1>
      <p>코딩, 자료 조사, 문서 질의까지 — 질문을 입력하거나 📎로 PDF·코드·이미지를 첨부하세요.</p>
      <div class="examples">
        <button type="button">Python으로 CSV 파일을 읽어 월별 합계를 내는 코드 짜줘</button>
        <button type="button">최근 발표된 항공 안전 관련 규정 개정 사항 찾아서 요약해줘</button>
        <button type="button">첨부한 PDF에서 핵심 절차만 체크리스트로 정리해줘</button>
      </div></div>`;
    el.messages.querySelectorAll(".examples button").forEach((b) =>
      b.addEventListener("click", () => {
        el.input.value = b.textContent ?? "";
        autoGrow();
        el.input.focus();
      }),
    );
    return;
  }
  const msgs = current.messages;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "user") {
      if (userText(m) !== null) bubble("user", renderUser(m));
      continue;
    }
    const parts: ContentBlock[][] = [];
    while (i < msgs.length && msgs[i].role === "assistant") {
      const c = msgs[i].content;
      parts.push((typeof c === "string" ? [{ type: "text", text: c }] : c) as ContentBlock[]);
      i++;
    }
    i--;
    bubble("assistant", renderAssistant(parts));
  }
  scrollToBottom(true);
}

function scrollToBottom(force = false) {
  const m = el.messages;
  if (force || m.scrollHeight - m.scrollTop - m.clientHeight < 160) m.scrollTop = m.scrollHeight;
}

function renderAttachments() {
  el.attachList.replaceChildren(
    ...pending.map((a, i) => {
      const chip = document.createElement("span");
      chip.className = "chip";
      const icon = a.kind === "pdf" ? "📕" : a.kind === "image" ? "🖼" : "📄";
      chip.innerHTML = `${icon} <span></span> <small>${fmtSize(a.size)}</small> <button type="button" aria-label="첨부 제거">✕</button>`;
      chip.querySelector("span")!.textContent = a.name;
      chip.querySelector("button")!.addEventListener("click", () => {
        pending.splice(i, 1);
        renderAttachments();
      });
      return chip;
    }),
  );
}

const fmtSize = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.ceil(b / 1024)}KB`);

// ---------------- 전송 ----------------

function setBusy(busy: boolean) {
  el.send.hidden = busy;
  el.stop.hidden = !busy;
  el.input.disabled = busy;
}

async function send() {
  const text = el.input.value.trim();
  if (abort || (!text && !pending.length)) return;
  if (!settings.apiKey) {
    openSettings();
    return;
  }

  if (!current) {
    const mode = el.optMode.value as Mode;
    const webSearch = el.optWeb.checked;
    current = {
      id: crypto.randomUUID(),
      title: "새 대화",
      mode,
      model: el.optModel.value as ModelId,
      effort: settings.effort === "auto" ? MODE_EFFORT[mode] : settings.effort,
      webSearch,
      system: buildSystemPrompt(mode, webSearch),
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }
  const conv = current;
  const sentAttachments = pending;
  const content = sentAttachments.length
    ? [...sentAttachments.map((a) => a.block), { type: "text" as const, text: text || "첨부한 자료를 검토하고 핵심을 정리해 주세요." }]
    : text;

  const before = conv.messages.length;
  if (before === 0) el.messages.replaceChildren();
  conv.messages.push({ role: "user", content });
  if (conv.title === "새 대화") conv.title = (text || sentAttachments[0]?.name || "새 대화").slice(0, 40);

  el.input.value = "";
  autoGrow();
  pending = [];
  renderAttachments();
  renderHeader();
  bubble("user", renderUser(conv.messages[before]));
  const out = bubble("assistant", renderAssistant([], true));
  scrollToBottom(true);

  abort = new AbortController();
  setBusy(true);
  let frame = 0;
  let latest: ContentBlock[][] = [];
  try {
    const result = await runTurn(makeClient(settings.apiKey), conv, abort.signal, (parts) => {
      latest = parts;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        out.innerHTML = renderAssistant(latest, true);
        enhance(out);
        scrollToBottom();
      });
    });
    cancelAnimationFrame(frame);
    conv.messages.push(...result.added);
    conv.container = result.container;
    conv.usage = {
      input: (conv.usage?.input ?? 0) + result.usage.input,
      output: (conv.usage?.output ?? 0) + result.usage.output,
      cacheRead: (conv.usage?.cacheRead ?? 0) + result.usage.cacheRead,
    };
    conv.updatedAt = Date.now();
    await store.saveConversation(conv);
    out.innerHTML = renderAssistant(result.added.map((m) => m.content as ContentBlock[]));
    if (result.stopReason === "max_tokens") {
      out.insertAdjacentHTML("beforeend", `<div class="activity warn">답변이 길이 한도에서 잘렸습니다. "계속"이라고 입력하면 이어서 답합니다.</div>`);
    }
    enhance(out);
  } catch (err) {
    cancelAnimationFrame(frame);
    // 실패한 턴은 기록에서 되돌린다 (앞부분 기록은 그대로 유지 → 다음 요청이 안전)
    conv.messages.length = before;
    if (before === 0) conv.title = "새 대화";
    el.input.value = text;
    autoGrow();
    pending = sentAttachments;
    renderAttachments();
    out.remove();
    el.messages.lastElementChild?.remove(); // 사용자 말풍선
    bubble("error", `<p>${describeError(err)}</p>`);
    if (before === 0) el.options.hidden = false;
  } finally {
    abort = null;
    setBusy(false);
    renderHeader();
    refreshList();
    el.input.focus();
  }
}

// ---------------- 설정 ----------------

function openSettings() {
  el.setKey.value = settings.apiKey;
  el.setModel.value = settings.model;
  el.setEffort.value = settings.effort;
  el.setWeb.checked = settings.webSearch;
  el.settings.showModal();
}

el.settings.addEventListener("close", () => {
  if (el.settings.returnValue !== "save") return;
  settings = {
    ...settings,
    apiKey: el.setKey.value.trim(),
    model: el.setModel.value as ModelId,
    effort: el.setEffort.value as Settings["effort"],
    webSearch: el.setWeb.checked,
  };
  store.saveSettings(settings);
  if (!current) {
    // 아직 시작 전인 새 대화에는 바뀐 기본값을 반영 (사용자가 고른 모드는 유지)
    el.optModel.value = settings.model;
    el.optWeb.checked = settings.webSearch || el.optMode.value === "research";
  }
});

$("#clear-key").addEventListener("click", () => {
  el.setKey.value = "";
  settings = { ...settings, apiKey: "" };
  store.saveSettings(settings);
});

// ---------------- 이벤트 ----------------

function autoGrow() {
  el.input.style.height = "auto";
  el.input.style.height = Math.min(el.input.scrollHeight, 240) + "px";
}

async function addFiles(files: File[]) {
  for (const f of files) {
    try {
      pending.push(await toAttachment(f));
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    }
  }
  renderAttachments();
}

el.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});
el.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
el.input.addEventListener("input", autoGrow);
el.input.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});
el.file.addEventListener("change", () => {
  addFiles([...(el.file.files ?? [])]); // value를 비우기 전에 복사 (FileList는 비워지면 함께 사라짐)
  el.file.value = "";
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files.length) addFiles([...e.dataTransfer.files]);
});
el.stop.addEventListener("click", () => abort?.abort());
el.search.addEventListener("input", refreshList);
$("#new-chat").addEventListener("click", newChat);
$("#open-settings").addEventListener("click", openSettings);
$("#open-side").addEventListener("click", () => el.app.classList.add("side-open"));
$("#close-side").addEventListener("click", () => el.app.classList.remove("side-open"));
el.optMode.addEventListener("change", () => {
  // 리서치 모드는 웹 검색이 핵심이므로 자동으로 켠다
  if (el.optMode.value === "research") el.optWeb.checked = true;
});
$("#export").addEventListener("click", () => {
  if (!current?.messages.length) return;
  const blob = new Blob([toMarkdown(current.title, current.messages)], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${current.title.replace(/[\\/:*?"<>|]/g, "_")}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------------- 시작 ----------------

newChat();
if (!settings.apiKey) openSettings();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}
