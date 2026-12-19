import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import type { MessageParam } from "./types";

marked.setOptions({ gfm: true, breaks: true });

// 렌더링 시 타입이 넓은 저장 데이터를 다루므로 최소 형태만 가정한다.
type AnyBlock = { type: string; [k: string]: any };

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function md(text: string): string {
  const html = marked.parse(text, { async: false }) as string;
  return DOMPurify.sanitize(html, { ADD_ATTR: ["target", "rel"] });
}

/** 코드 하이라이트 + 복사 버튼 + 외부 링크 새 탭 처리 */
export function enhance(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>("pre > code:not(.hljs)").forEach((code) => {
    hljs.highlightElement(code);
    const pre = code.parentElement!;
    const lang = [...code.classList].find((c) => c.startsWith("language-"))?.slice(9) ?? "";
    const bar = document.createElement("div");
    bar.className = "code-bar";
    bar.innerHTML = `<span>${esc(lang)}</span><button type="button" class="copy">복사</button>`;
    bar.querySelector("button")!.addEventListener("click", async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      await navigator.clipboard.writeText(code.innerText);
      btn.textContent = "복사됨 ✓";
      setTimeout(() => (btn.textContent = "복사"), 1500);
    });
    pre.prepend(bar);
  });
  root.querySelectorAll<HTMLAnchorElement>("a[href^='http']").forEach((a) => {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  });
}

// ---------- 사용자 메시지 ----------

export function renderUser(msg: MessageParam): string {
  if (typeof msg.content === "string") return md(msg.content);
  const parts: string[] = [];
  const chips: string[] = [];
  for (const b of msg.content as AnyBlock[]) {
    if (b.type === "text") parts.push(md(b.text));
    else if (b.type === "document") chips.push(`<span class="chip">📎 ${esc(b.title ?? "문서")}</span>`);
    else if (b.type === "image" && b.source?.type === "base64")
      chips.push(`<img class="thumb" alt="첨부 이미지" src="data:${b.source.media_type};base64,${b.source.data}">`);
  }
  return (chips.length ? `<div class="chips">${chips.join("")}</div>` : "") + parts.join("");
}

/** 사용자 메시지 중 실제 질문 텍스트만 (도구 결과로 이어진 메시지는 제외) */
export function userText(msg: MessageParam): string | null {
  if (typeof msg.content === "string") return msg.content;
  const blocks = msg.content as AnyBlock[];
  if (blocks.some((b) => b.type === "tool_result")) return null;
  return blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

// ---------- 어시스턴트 턴 ----------

interface Source {
  n: number;
  label: string;
  url?: string;
  quote?: string;
}

/** pause_turn으로 나뉜 여러 assistant 메시지를 하나의 말풍선으로 렌더링 */
export function renderAssistant(parts: AnyBlock[][], streaming = false): string {
  const blocks = parts.flat();
  const sources = new Map<string, Source>();
  const out: string[] = [];
  let textBuf = "";
  const searchResults = new Map<string, AnyBlock[]>(); // tool_use_id → 결과

  for (const b of blocks) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) searchResults.set(b.tool_use_id, b.content);
  }

  const flushText = () => {
    if (textBuf.trim()) out.push(`<div class="answer">${md(textBuf)}</div>`);
    textBuf = "";
  };

  const cite = (c: AnyBlock): string => {
    let key: string, label: string, url: string | undefined;
    if (c.type === "web_search_result_location") {
      key = c.url;
      label = c.title || c.url;
      url = c.url;
    } else if (c.type === "page_location") {
      key = `doc:${c.document_index}:${c.start_page_number}`;
      const end = c.end_page_number - 1 > c.start_page_number ? `–${c.end_page_number - 1}` : "";
      label = `${c.document_title ?? "첨부 문서"} p.${c.start_page_number}${end}`;
    } else {
      key = `doc:${c.document_index}:${c.start_char_index ?? c.start_block_index ?? ""}`;
      label = c.document_title ?? c.title ?? "첨부 문서";
      url = c.url ?? undefined;
    }
    let s = sources.get(key);
    if (!s) {
      s = { n: sources.size + 1, label, url, quote: c.cited_text };
      sources.set(key, s);
    }
    return s.url
      ? `<sup class="cite"><a href="${esc(s.url)}" title="${esc(s.label)}">[${s.n}]</a></sup>`
      : `<sup class="cite" title="${esc((s.quote ?? "").slice(0, 300))}">[${s.n}]</sup>`;
  };

  for (const b of blocks) {
    switch (b.type) {
      case "text": {
        textBuf += b.text;
        if (Array.isArray(b.citations) && b.citations.length) {
          const marks = [...new Set(b.citations.map(cite))].join("");
          textBuf += marks;
        }
        break;
      }
      case "thinking":
        if (b.thinking?.trim()) {
          flushText();
          out.push(`<details class="thinking"><summary>💭 생각 과정</summary>${md(b.thinking)}</details>`);
        }
        break;
      case "server_tool_use": {
        flushText();
        const input = (b.input ?? {}) as Record<string, unknown>;
        if (b.name === "web_search") {
          const results = searchResults.get(b.id);
          const list = results
            ? `<ul>${results
                .filter((r) => r.type === "web_search_result")
                .map((r) => `<li><a href="${esc(r.url)}">${esc(r.title || r.url)}</a></li>`)
                .join("")}</ul>`
            : "";
          out.push(
            `<details class="activity"><summary>🔍 검색: ${esc(String(input.query ?? "…"))}${
              results ? ` <small>(${results.length}건)</small>` : ""
            }</summary>${list}</details>`,
          );
        } else if (b.name === "web_fetch") {
          out.push(`<div class="activity">📄 페이지 읽기: ${esc(String(input.url ?? "…"))}</div>`);
        }
        // 동적 필터링용 코드 실행 등은 표시하지 않음
        break;
      }
      case "web_search_tool_result":
        if (!Array.isArray(b.content) && b.content?.error_code) {
          out.push(`<div class="activity warn">검색 오류: ${esc(b.content.error_code)}</div>`);
        }
        break;
      case "fallback":
        flushText();
        out.push(`<div class="activity">↪️ ${esc(b.from?.model ?? "")} → ${esc(b.to?.model ?? "")} 모델로 이어서 답변</div>`);
        break;
    }
  }
  flushText();

  if (streaming) out.push(`<div class="typing"><span></span><span></span><span></span></div>`);

  if (sources.size) {
    const items = [...sources.values()]
      .map(
        (s) =>
          `<li value="${s.n}">${s.url ? `<a href="${esc(s.url)}">${esc(s.label)}</a>` : esc(s.label)}${
            s.quote && !s.url ? `<blockquote>${esc(s.quote.slice(0, 240))}${s.quote.length > 240 ? "…" : ""}</blockquote>` : ""
          }</li>`,
      )
      .join("");
    out.push(`<details class="sources" open><summary>출처 ${sources.size}개</summary><ol>${items}</ol></details>`);
  }
  return out.join("");
}

/** 대화 전체를 Markdown으로 내보내기 */
export function toMarkdown(title: string, messages: MessageParam[]): string {
  const lines = [`# ${title}`, ""];
  for (const m of messages) {
    if (m.role === "user") {
      const t = userText(m);
      if (t != null) lines.push("## 🙋 질문", "", t, "");
    } else {
      const blocks = (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content) as AnyBlock[];
      const text = blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      if (text.trim()) lines.push("## 🤖 Helper", "", text, "");
    }
  }
  return lines.join("\n");
}
