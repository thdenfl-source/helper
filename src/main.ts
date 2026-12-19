import "highlight.js/styles/github-dark.css";
import "./style.css";
import { describeError, makeClient, runTurn } from "./api";
import { toAttachment, type Attachment } from "./attachments";
import { MODE_EFFORT, MODE_LABEL, buildSystemPrompt } from "./prompts";
import * as ollama from "./ollama";
import { extractPdfText } from "./pdftext";
import { enhance, renderAssistant, renderUser, toMarkdown, userText } from "./render";
import * as store from "./store";
import { LOCAL_PREFIX, type ContentBlock, type Conversation, type Mode, type ModelId, type Settings } from "./types";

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
  optWebLabel: $("#opt-web-label"),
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
  setOllama: $<HTMLInputElement>("#set-ollama"),
  setCtx: $<HTMLSelectElement>("#set-ctx"),
  ollamaStatus: $("#ollama-status"),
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
/** 마지막으로 확인한 로컬 모델 목록 (null = Ollama 연결 안 됨) */
let localModels: ollama.LocalModel[] | null = null;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const isLocal = (c: Conversation) => c.provider === "ollama";
const modelLabel = (c: Conversation) => (isLocal(c) ? `🖥 ${c.model}` : MODEL_SHORT[c.model as ModelId] ?? c.model);

// ---------------- 모델 목록 ----------------

async function refreshLocalModels() {
  try {
    localModels = await ollama.listModels(settings.ollamaUrl);
  } catch {
    localModels = null;
  }
  fillModelSelect(el.optModel, el.optModel.value || settings.model);
  fillModelSelect(el.setModel, el.setModel.value || settings.model);
  syncWebOption();
}

function fillModelSelect(select: HTMLSelectElement, want: string) {
  const claude = `<optgroup label="Claude — 인터넷·API 키 필요">
      <option value="claude-opus-5-5">Opus 5.5 (고성능)</option>
      <option value="claude-sonnet-5-5">Sonnet 5.5 (균형)</option>
      <option value="claude-haiku-5-5">Haiku 5.5 (빠름·저렴)</option></optgroup>`;
  const local =
    localModels === null
      ? `<option disabled>🖥 로컬 모델 — Ollama 연결 안 됨</option>`
      : localModels.length === 0
        ? `<option disabled>🖥 로컬 모델 — 설치된 모델 없음</option>`
        : `<optgroup label="🖥 이 맥의 로컬 모델 — 무료·오프라인">${localModels
            .map(
              (m) =>
                `<option value="${esc(LOCAL_PREFIX + m.name)}">${esc(m.name)} (${m.parameterSize ?? ""} ${m.sizeGb.toFixed(1)}GB)</option>`,
            )
            .join("")}</optgroup>`;
  select.innerHTML = claude + local;
  const values = [...select.options].filter((o) => !o.disabled).map((o) => o.value);
  select.value = values.includes(want) ? want : values.includes(settings.model) ? settings.model : "claude-opus-5-5";
}

/** 로컬 모델은 웹 검색을 못 하므로 체크박스를 끈다 */
function syncWebOption() {
  const local = el.optModel.value.startsWith(LOCAL_PREFIX);
  el.optWeb.disabled = local;
  el.optWebLabel.classList.toggle("disabled", local);
  el.optWebLabel.title = local ? "로컬 모델은 웹 검색을 쓸 수 없습니다" : "";
  if (local) el.optWeb.checked = false;
}

// ---------------- 대화 목록 ----------------

async function refreshList() {
  const q = el.search.value.trim().toLowerCase();
  const convs = (await store.listConversations()).filter((c) => !q || c.title.toLowerCase().includes(q));
  el.list.replaceChildren(
    ...convs.map((c) => {
      const item = document.createElement("div");
      item.className = "conv-item" + (c.id === current?.id ? " active" : "");
      item.innerHTML = `<span class="conv-name"></span><small>${isLocal(c) ? "🖥 " : ""}${MODE_LABEL[c.mode]}</small><button class="del" type="button" aria-label="삭제">🗑</button>`;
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
  fillModelSelect(el.optModel, settings.model);
  el.optWeb.checked = settings.webSearch;
  syncWebOption();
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
      modelLabel(current),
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
  const local = current ? isLocal(current) : el.optModel.value.startsWith(LOCAL_PREFIX);
  if (!local && !settings.apiKey) {
    openSettings();
    return;
  }

  // 로컬 모델은 PDF를 직접 못 읽으므로 텍스트로 바꿔서 보낸다 (기록에도 텍스트로 저장)
  const sentAttachments = pending;
  let blocks = sentAttachments.map((a) => a.block);
  if (local && sentAttachments.some((a) => a.kind === "pdf")) {
    el.send.disabled = true;
    try {
      blocks = await Promise.all(
        sentAttachments.map(async (a) => {
          const b = a.block as { type: string; source?: { type: string; data: string } };
          if (a.kind !== "pdf" || b.source?.type !== "base64") return a.block;
          const { text: pdfText, pages } = await extractPdfText(b.source.data);
          if (!pdfText.trim()) throw new Error(`${a.name}: 글자를 읽을 수 없습니다 (스캔 이미지 PDF일 수 있음). 로컬 모델은 글자가 들어 있는 PDF만 읽을 수 있습니다.`);
          return {
            type: "document" as const,
            title: `${a.name} (${pages}쪽)`,
            source: { type: "text" as const, media_type: "text/plain" as const, data: pdfText },
          };
        }),
      );
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
      return;
    } finally {
      el.send.disabled = false;
    }
  }

  if (!current) {
    const mode = el.optMode.value as Mode;
    const webSearch = !local && el.optWeb.checked;
    current = {
      id: crypto.randomUUID(),
      title: "새 대화",
      mode,
      provider: local ? "ollama" : "claude",
      model: local ? el.optModel.value.slice(LOCAL_PREFIX.length) : el.optModel.value,
      effort: settings.effort === "auto" ? MODE_EFFORT[mode] : settings.effort,
      webSearch,
      system: buildSystemPrompt(mode, webSearch, local),
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }
  const conv = current;
  const content = blocks.length
    ? [...blocks, { type: "text" as const, text: text || "첨부한 자료를 검토하고 핵심을 정리해 주세요." }]
    : text;

  if (local) {
    const est = ollama.estimateTokens(ollama.toOllamaMessages({ ...conv, messages: [...conv.messages, { role: "user", content }] }));
    if (
      est > settings.numCtx &&
      !confirm(
        `입력이 약 ${fmt(est)} 토큰으로, 로컬 모델이 한 번에 읽는 분량(${fmt(settings.numCtx)})보다 깁니다.\n` +
          `이대로 보내면 앞부분(이전 대화·문서 앞쪽)이 잘린 채 답할 수 있습니다.\n\n` +
          `계속할까요? (취소 후 설정에서 컨텍스트 길이를 늘리거나 새 대화에서 필요한 부분만 첨부하는 방법이 있습니다)`,
      )
    ) {
      if (!conv.messages.length) current = null;
      return;
    }
  }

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
    const onUpdate = (parts: ContentBlock[][]) => {
      latest = parts;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        out.innerHTML = renderAssistant(latest, true);
        enhance(out);
        scrollToBottom();
      });
    };
    const result = local
      ? await ollama.runLocalTurn(settings.ollamaUrl, settings.numCtx, conv, abort.signal, onUpdate)
      : await runTurn(makeClient(settings.apiKey), conv, abort.signal, onUpdate);
    cancelAnimationFrame(frame);
    conv.messages.push(...result.added);
    if ("container" in result) conv.container = result.container;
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
    if ("contextFull" in result && result.contextFull) {
      out.insertAdjacentHTML(
        "beforeend",
        `<div class="activity warn">입력이 로컬 모델의 컨텍스트 길이에 닿아 앞부분(이전 대화나 문서 앞쪽)이 빠진 채 답했을 수 있습니다. 새 대화로 나누거나 설정에서 컨텍스트 길이를 늘려 주세요.</div>`,
      );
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
    bubble("error", `<p>${local ? ollama.describeLocalError(err, esc(settings.ollamaUrl)) : esc(describeError(err))}</p>`);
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
  fillModelSelect(el.setModel, settings.model);
  el.setEffort.value = settings.effort;
  el.setWeb.checked = settings.webSearch;
  el.setOllama.value = settings.ollamaUrl;
  el.setCtx.value = String(settings.numCtx);
  el.ollamaStatus.textContent = "";
  el.settings.showModal();
}

$("#check-ollama").addEventListener("click", async () => {
  el.ollamaStatus.textContent = "확인 중…";
  try {
    const models = await ollama.listModels(el.setOllama.value.trim() || "http://localhost:11434");
    el.ollamaStatus.textContent = models.length
      ? `✅ 연결됨 · 모델 ${models.length}개`
      : "⚠️ 연결됨 · 설치된 모델 없음 (터미널에서 ollama pull 필요)";
  } catch {
    el.ollamaStatus.textContent = "❌ 연결 안 됨 — Ollama 실행 여부와 허용 목록(OLLAMA_ORIGINS)을 확인하세요";
  }
});

el.settings.addEventListener("close", () => {
  if (el.settings.returnValue !== "save") return;
  settings = {
    ...settings,
    apiKey: el.setKey.value.trim(),
    model: el.setModel.value,
    effort: el.setEffort.value as Settings["effort"],
    webSearch: el.setWeb.checked,
    ollamaUrl: el.setOllama.value.trim().replace(/\/+$/, "") || "http://localhost:11434",
    numCtx: Number(el.setCtx.value),
  };
  store.saveSettings(settings);
  if (!current) {
    // 아직 시작 전인 새 대화에는 바뀐 기본값을 반영 (사용자가 고른 모드는 유지)
    fillModelSelect(el.optModel, settings.model);
    el.optWeb.checked = settings.webSearch || el.optMode.value === "research";
  }
  refreshLocalModels();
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
  // 리서치 모드는 웹 검색이 핵심이므로 자동으로 켠다 (로컬 모델은 제외)
  if (el.optMode.value === "research" && !el.optWeb.disabled) el.optWeb.checked = true;
});
el.optModel.addEventListener("change", syncWebOption);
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
refreshLocalModels().then(() => {
  // API 키도 없고 로컬 모델도 없을 때만 처음에 설정 창을 연다
  if (!settings.apiKey && !localModels?.length) openSettings();
});
window.addEventListener("focus", () => {
  if (!current?.messages.length && !abort) refreshLocalModels(); // 새로 받은 모델 반영
});

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}
