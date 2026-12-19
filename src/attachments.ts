import type { ContentBlockParam } from "./types";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

const TEXT_EXT =
  /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|jsx|ts|tsx|py|java|kt|kts|c|h|cpp|hpp|cs|go|rs|rb|php|swift|sh|sql|ini|toml|log)$/i;

/** 한 요청 전체 한도는 32MB(base64 기준). 여유를 두고 파일당 20MB로 제한한다. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface Attachment {
  name: string;
  kind: "pdf" | "text" | "image";
  size: number;
  block: ContentBlockParam;
}

function readAs(file: File, how: "dataURL" | "text"): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    if (how === "dataURL") r.readAsDataURL(file);
    else r.readAsText(file);
  });
}

const base64Of = async (file: File) => (await readAs(file, "dataURL")).split(",", 2)[1];

export async function toAttachment(file: File): Promise<Attachment> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`${file.name}: 파일이 너무 큽니다 (최대 20MB).`);
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    return {
      name: file.name,
      kind: "pdf",
      size: file.size,
      block: {
        type: "document",
        title: file.name,
        source: { type: "base64", media_type: "application/pdf", data: await base64Of(file) },
        citations: { enabled: true },
      },
    };
  }
  if ((IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return {
      name: file.name,
      kind: "image",
      size: file.size,
      block: {
        type: "image",
        source: { type: "base64", media_type: file.type as ImageType, data: await base64Of(file) },
      },
    };
  }
  if (file.type.startsWith("text/") || TEXT_EXT.test(file.name)) {
    return {
      name: file.name,
      kind: "text",
      size: file.size,
      block: {
        type: "document",
        title: file.name,
        source: { type: "text", media_type: "text/plain", data: await readAs(file, "text") },
        citations: { enabled: true },
      },
    };
  }
  throw new Error(`${file.name}: 지원하지 않는 형식입니다 (PDF, 텍스트/코드, 이미지만 가능).`);
}
