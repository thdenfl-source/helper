import { defineConfig } from "vite";

// GitHub Pages(https://<user>.github.io/helper/)에 배포할 때는 하위 경로가 필요하다.
// 로컬 개발(npm run dev)에서는 루트 경로를 쓴다.
export default defineConfig(({ command, isPreview }) => ({
  base: command === "build" || isPreview ? process.env.HELPER_BASE ?? "/helper/" : "/",
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
}));
