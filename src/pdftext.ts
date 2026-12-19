/**
 * 로컬 모델용: PDF에서 텍스트만 뽑는다 (Ollama는 PDF를 직접 읽지 못함).
 * pdf.js는 용량이 커서 PDF를 처음 첨부할 때만 불러온다.
 * 스캔 이미지로만 된 PDF는 글자가 없어서 빈 결과가 나온다(OCR 미지원).
 */
export async function extractPdfText(base64: string): Promise<{ text: string; pages: number }> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const task = pdfjs.getDocument({ data: bytes });
  const doc = await task.promise;
  const parts: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let line = "";
      const lines: string[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        line += item.str;
        if (item.hasEOL) {
          lines.push(line);
          line = "";
        }
      }
      if (line) lines.push(line);
      const text = lines.join("\n").trim();
      if (text) parts.push(`[p.${i}]\n${text}`);
    }
    return { text: parts.join("\n\n"), pages: doc.numPages };
  } finally {
    await task.destroy();
  }
}
