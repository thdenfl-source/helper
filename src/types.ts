import type Anthropic from "@anthropic-ai/sdk";

export type MessageParam = Anthropic.Beta.BetaMessageParam;
export type ContentBlock = Anthropic.Beta.BetaContentBlock;
export type ContentBlockParam = Anthropic.Beta.BetaContentBlockParam;

export type Mode = "general" | "coding" | "research";
export type ModelId = "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5";
/** claude: Anthropic API / ollama: 이 맥에서 돌리는 로컬 모델 */
export type Provider = "claude" | "ollama";

/** 모델 선택 값: Claude는 모델 ID 그대로, 로컬은 "ollama:<모델명>" */
export const LOCAL_PREFIX = "ollama:";
export type Effort = "low" | "medium" | "high" | "xhigh";

/**
 * 대화 하나. system·model·tools 구성은 첫 메시지 이후 바꾸지 않는다.
 * (도구 목록이나 시스템 프롬프트가 바뀌면 이전 thinking 블록이 무효가 되어 API가 거부할 수 있음)
 */
export interface Conversation {
  id: string;
  title: string;
  mode: Mode;
  /** 없으면 claude (이전 버전에서 만든 대화) */
  provider?: Provider;
  /** Claude 모델 ID 또는 Ollama 모델명 */
  model: string;
  effort: Effort;
  webSearch: boolean;
  system: string;
  /** API로 그대로 다시 보내는 원본 메시지 기록 (append-only) */
  messages: MessageParam[];
  /** 웹 도구의 동적 필터링이 쓰는 코드 실행 컨테이너 */
  container?: { id: string; expiresAt: string };
  /** 누적 토큰 사용량 (Claude: 비용 감 잡기용, 로컬: 참고용) */
  usage?: { input: number; output: number; cacheRead: number };
  createdAt: number;
  updatedAt: number;
}

export interface Settings {
  apiKey: string;
  /** 새 대화 기본 모델 (Claude ID 또는 "ollama:<모델명>") */
  model: string;
  effort: Effort | "auto";
  webSearch: boolean;
  mode: Mode;
  ollamaUrl: string;
  /** 로컬 모델 컨텍스트 길이(토큰). 클수록 긴 문서를 다루지만 메모리를 더 씀 */
  numCtx: number;
}
