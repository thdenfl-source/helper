import type Anthropic from "@anthropic-ai/sdk";

export type MessageParam = Anthropic.Beta.BetaMessageParam;
export type ContentBlock = Anthropic.Beta.BetaContentBlock;
export type ContentBlockParam = Anthropic.Beta.BetaContentBlockParam;

export type Mode = "general" | "coding" | "research";
export type ModelId = "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5";
export type Effort = "low" | "medium" | "high" | "xhigh";

/**
 * 대화 하나. system·model·tools 구성은 첫 메시지 이후 바꾸지 않는다.
 * (도구 목록이나 시스템 프롬프트가 바뀌면 이전 thinking 블록이 무효가 되어 API가 거부할 수 있음)
 */
export interface Conversation {
  id: string;
  title: string;
  mode: Mode;
  model: ModelId;
  effort: Effort;
  webSearch: boolean;
  system: string;
  /** API로 그대로 다시 보내는 원본 메시지 기록 (append-only) */
  messages: MessageParam[];
  /** 웹 도구의 동적 필터링이 쓰는 코드 실행 컨테이너 */
  container?: { id: string; expiresAt: string };
  /** 누적 토큰 사용량 (비용 감 잡기용) */
  usage?: { input: number; output: number; cacheRead: number };
  createdAt: number;
  updatedAt: number;
}

export interface Settings {
  apiKey: string;
  model: ModelId;
  effort: Effort | "auto";
  webSearch: boolean;
  mode: Mode;
}
