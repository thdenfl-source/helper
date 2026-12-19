import type { ContentBlock, Conversation, MessageParam } from "./types";

/**
 * 이 맥에서 돌아가는 Ollama 서버(기본 http://localhost:11434)와 대화한다.
 * 질문·문서는 기기 밖으로 나가지 않는다. 웹 검색은 없다.
 */

export interface LocalModel {
  name: string;
  /** 대략적인 파일 크기(GB) */
  sizeGb: number;
  parameterSize?: string;
}

export interface LocalTurnResult {
  added: MessageParam[];
  stopReason: "end_turn" | "max_tokens";
  usage: { input: number; output: number; cacheRead: number };
  /** 입력이 컨텍스트 길이에 거의 닿아 앞부분이 잘렸을 가능성 */
  contextFull: boolean;
}

export class OllamaUnreachableError extends Error {}
export class OllamaError extends Error {}

const trimUrl = (url: string) => url.replace(/\/+$/, "");

async function call(url: string, path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${trimUrl(url)}${path}`, init);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    // 연결 거부, CORS 차단, 브라우저의 로컬 네트워크 차단은 모두 여기로 온다
    throw new OllamaUnreachableError(String(e));
  }
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      /* 본문 없음 */
    }
    if (res.status === 403) throw new OllamaUnreachableError(`403 ${msg}`);
    throw new OllamaError(msg);
  }
  return res;
}

export async function listModels(url: string): Promise<LocalModel[]> {
  const res = await call(url, "/api/tags");
  const data = (await res.json()) as {
    models?: { name: string; size: number; details?: { parameter_size?: string; family?: string } }[];
  };
  return (data.models ?? [])
    .filter((m) => !/embed/i.test(m.name) && m.details?.family !== "bert") // 임베딩 전용 모델 제외
    .map((m) => ({ name: m.name, sizeGb: m.size / 1e9, parameterSize: m.details?.parameter_size }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const capCache = new Map<string, string[]>();

/** 모델 기능 목록 (예: completion, vision, thinking, tools) */
export async function capabilities(url: string, model: string): Promise<string[]> {
  const key = `${url}|${model}`;
  if (!capCache.has(key)) {
    const res = await call(url, "/api/show", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
    const data = (await res.json()) as { capabilities?: string[] };
    capCache.set(key, data.capabilities ?? ["completion"]);
  }
  return capCache.get(key)!;
}

type AnyBlock = { type: string; [k: string]: any };
interface OllamaMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: string[];
}

/** 저장된 대화 기록(Claude 형식)을 Ollama 메시지로 바꾼다. 문서는 본문 텍스트로 넣는다. */
export function toOllamaMessages(conv: Conversation): OllamaMessage[] {
  const out: OllamaMessage[] = [{ role: "system", content: conv.system }];
  for (const m of conv.messages) {
    const blocks: AnyBlock[] = typeof m.content === "string" ? [{ type: "text", text: m.content }] : (m.content as AnyBlock[]);
    if (m.role === "assistant") {
      // 생각 과정은 다시 보내지 않고 최종 답변만 이어 붙인다
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
      out.push({ role: "assistant", content: text });
      continue;
    }
    const docs: string[] = [];
    const images: string[] = [];
    const texts: string[] = [];
    for (const b of blocks) {
      if (b.type === "document" && b.source?.type === "text") {
        docs.push(`<document title="${String(b.title ?? "첨부 문서").replace(/"/g, "'")}">\n${b.source.data}\n</document>`);
      } else if (b.type === "image" && b.source?.type === "base64") images.push(b.source.data);
      else if (b.type === "text") texts.push(b.text);
    }
    out.push({
      role: "user",
      content: [...docs, ...texts].join("\n\n"),
      ...(images.length ? { images } : {}),
    });
  }
  return out;
}

/** 한글 기준 대략적인 토큰 추정 (정확하지 않음: 경고용) */
export const estimateTokens = (msgs: OllamaMessage[]) =>
  Math.ceil(msgs.reduce((n, m) => n + m.content.length, 0) / 2) + msgs.reduce((n, m) => n + (m.images?.length ?? 0) * 800, 0);

/**
 * 사용자 메시지가 conv.messages 끝에 들어간 상태에서 한 턴을 실행한다.
 * 스트리밍(NDJSON)으로 받으며 onUpdate에 진행 중인 답변 블록을 넘긴다.
 */
export async function runLocalTurn(
  url: string,
  numCtx: number,
  conv: Conversation,
  signal: AbortSignal,
  onUpdate: (parts: ContentBlock[][]) => void,
): Promise<LocalTurnResult> {
  const caps = await capabilities(url, conv.model);
  const messages = toOllamaMessages(conv);
  if (!caps.includes("vision") && messages.some((m) => m.images?.length)) {
    throw new OllamaError(`${conv.model} 모델은 이미지를 볼 수 없습니다. 이미지가 없는 질문으로 다시 보내거나, 비전 모델로 새 대화를 시작해 주세요.`);
  }
  const think = caps.includes("thinking");

  const res = await call(url, "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: conv.model,
      messages,
      stream: true,
      ...(think ? { think: true } : {}),
      options: { num_ctx: numCtx },
      keep_alive: "15m",
    }),
    signal,
  });

  let thinking = "";
  let text = "";
  let final: { done_reason?: string; prompt_eval_count?: number; eval_count?: number } = {};
  const blocks = (): ContentBlock[] =>
    [
      ...(thinking ? [{ type: "thinking", thinking, signature: "" }] : []),
      { type: "text", text, citations: null },
    ] as ContentBlock[];

  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const chunk = JSON.parse(line);
      if (chunk.error) throw new OllamaError(chunk.error);
      thinking += chunk.message?.thinking ?? "";
      text += chunk.message?.content ?? "";
      if (chunk.done) final = chunk;
    }
    onUpdate([blocks()]);
  }

  const input = final.prompt_eval_count ?? 0;
  return {
    added: [{ role: "assistant", content: blocks() } as MessageParam],
    stopReason: final.done_reason === "length" ? "max_tokens" : "end_turn",
    usage: { input, output: final.eval_count ?? 0, cacheRead: 0 },
    contextFull: input >= numCtx * 0.95,
  };
}

export function describeLocalError(err: unknown, url: string): string {
  if (err instanceof DOMException && err.name === "AbortError") return "⏹ 응답을 중단했습니다.";
  if (err instanceof OllamaUnreachableError) {
    return `🖥 로컬 모델 서버(${url})에 연결할 수 없습니다.<br>
      ① Ollama 앱이 실행 중인지 확인하세요.<br>
      ② 이 사이트 주소(${location.origin})를 Ollama 허용 목록(OLLAMA_ORIGINS)에 넣었는지 확인하세요. 설정 방법은 README의 "로컬 모델" 항목에 있습니다.<br>
      ③ 브라우저가 "로컬 네트워크 접근" 허용을 물으면 허용하세요.`;
  }
  if (err instanceof OllamaError) return `❌ 로컬 모델 오류: ${err.message}`;
  return `❌ ${err instanceof Error ? err.message : String(err)}`;
}
