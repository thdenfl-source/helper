import Anthropic from "@anthropic-ai/sdk";
import type { ContentBlock, Conversation, MessageParam } from "./types";

/**
 * 브라우저에서 사용자 본인의 API 키로 직접 호출한다(BYOK).
 * 키는 이 기기의 localStorage에만 저장되며, 앱을 다른 사람과 공유하는 서버형 배포에는 맞지 않다.
 */
export function makeClient(apiKey: string): Anthropic {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

const MAX_RESUMES = 6;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export class RefusalError extends Error {
  constructor(public category: string | null, explanation: string | null) {
    super(explanation ?? "요청이 안전 정책에 따라 거절되었습니다.");
  }
}

export interface TurnResult {
  added: MessageParam[];
  stopReason: string | null;
  model: string;
  container?: Conversation["container"];
  usage: { input: number; output: number; cacheRead: number };
}

function liveContainer(c: Conversation["container"]): string | undefined {
  if (!c) return undefined;
  // 만료 1분 전부터는 새 컨테이너를 쓰도록 생략
  return Date.parse(c.expiresAt) - Date.now() > 60_000 ? c.id : undefined;
}

function buildTools(conv: Conversation): Anthropic.Beta.BetaToolUnion[] {
  if (!conv.webSearch) return [];
  return [
    {
      type: "web_search_20260318",
      name: "web_search",
      max_uses: 8,
      user_location: {
        type: "approximate",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    },
    { type: "web_fetch_20260318", name: "web_fetch", max_uses: 5 },
  ];
}

/**
 * 사용자 메시지가 이미 conv.messages 끝에 들어 있는 상태에서 한 턴을 실행한다.
 * 웹 검색이 길어져 pause_turn으로 멈추면 응답을 그대로 이어 붙여 다시 보낸다.
 * onUpdate에는 이번 턴의 assistant 메시지 목록(진행 중인 스냅샷 포함)이 전달된다.
 */
export async function runTurn(
  client: Anthropic,
  conv: Conversation,
  signal: AbortSignal,
  onUpdate: (parts: ContentBlock[][]) => void,
): Promise<TurnResult> {
  const added: MessageParam[] = [];
  const done: ContentBlock[][] = [];
  const usage = { input: 0, output: 0, cacheRead: 0 };
  let container = conv.container;
  const tools = buildTools(conv); // 대화 내내 동일해야 함
  const useFallback = conv.model !== "claude-haiku-5-5"; // Haiku 5.5는 서버측 fallback 미지원

  for (let i = 0; i <= MAX_RESUMES; i++) {
    const containerId = liveContainer(container);
    const stream = client.beta.messages.stream(
      {
        model: conv.model,
        max_tokens: 64000,
        system: conv.system,
        messages: [...conv.messages, ...added],
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: conv.effort },
        cache_control: { type: "ephemeral" },
        ...(tools.length ? { tools } : {}),
        ...(containerId ? { container: containerId } : {}),
        ...(useFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
      },
      { signal },
    );

    stream.on("streamEvent", (_event, snapshot) => onUpdate([...done, snapshot.content]));

    const msg = await stream.finalMessage();
    usage.input += msg.usage.input_tokens + (msg.usage.cache_creation_input_tokens ?? 0);
    usage.cacheRead += msg.usage.cache_read_input_tokens ?? 0;
    usage.output += msg.usage.output_tokens;
    if (msg.container) container = { id: msg.container.id, expiresAt: msg.container.expires_at };

    if (msg.stop_reason === "refusal") {
      throw new RefusalError(msg.stop_details?.category ?? null, msg.stop_details?.explanation ?? null);
    }

    // 스트림 스냅샷의 getter·숨은 필드를 없앤 순수 JSON으로 저장 (그대로 다시 보내야 하므로 내용은 불변)
    const content = JSON.parse(JSON.stringify(msg.content)) as ContentBlock[];
    added.push({ role: "assistant", content });
    done.push(content);
    onUpdate(done);

    if (msg.stop_reason !== "pause_turn") {
      return { added, stopReason: msg.stop_reason, model: msg.model, container, usage };
    }
  }
  throw new Error("검색 단계가 너무 길어져 중단했습니다. 질문을 좁혀 다시 시도해 주세요.");
}

/** SDK의 타입별 오류를 한국어 안내로 바꾼다. */
export function describeError(err: unknown): string {
  if (err instanceof RefusalError) return `⚠️ 응답이 거절되었습니다${err.category ? ` (${err.category})` : ""}: ${err.message}`;
  if (err instanceof Anthropic.APIUserAbortError) return "⏹ 응답을 중단했습니다.";
  if (err instanceof Anthropic.AuthenticationError) return "🔑 API 키가 올바르지 않습니다. 설정에서 키를 확인해 주세요.";
  if (err instanceof Anthropic.PermissionDeniedError) return "🔒 이 API 키로는 해당 모델·기능을 쓸 권한이 없습니다.";
  if (err instanceof Anthropic.RateLimitError) return "⏳ 요청 한도를 넘었습니다. 잠시 후 다시 시도해 주세요.";
  if (err instanceof Anthropic.BadRequestError) return `❌ 요청 오류: ${err.message}`;
  if (err instanceof Anthropic.InternalServerError) return "🛠 Anthropic 서버 오류입니다. 잠시 후 다시 시도해 주세요.";
  if (err instanceof Anthropic.APIConnectionError) return "📡 네트워크 연결을 확인해 주세요.";
  if (err instanceof Anthropic.APIError) return `❌ API 오류 (${err.status}): ${err.message}`;
  return `❌ ${err instanceof Error ? err.message : String(err)}`;
}
