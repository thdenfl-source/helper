# Helper

Claude API 기반의 개인용 LLM 비서 웹앱(PWA). 코딩, 일반 질문, 웹 자료 조사, 첨부 문서 질의를 한곳에서 처리한다.
서버 없이 브라우저에서 동작하고, 휴대폰 홈 화면에 앱처럼 설치할 수 있다.

## 기능

| 기능 | 내용 |
|---|---|
| 웹 검색 + 출처 | Claude 서버측 `web_search` / `web_fetch` 도구로 자료를 찾아 요약하고, 문장마다 `[n]` 인용과 출처 목록을 붙인다 |
| 모드 | **일반** · **코딩**(완전한 코드, 원인→수정→재발 방지) · **리서치**(다중 출처 비교, 신뢰도 구분, 한계 명시) |
| 코딩 도우미 | 코드 하이라이트, 코드 블록 복사 버튼 |
| 문서 질의 | PDF·텍스트·코드·이미지 첨부(📎, 드래그, 붙여넣기). 답변에 문서명·페이지 인용 표시 |
| 대화 기록 | 기기 내 IndexedDB에 저장, 검색·삭제, Markdown 내보내기 |
| 생각 과정 | 모델의 사고 요약을 접이식으로 표시 |

## 실행

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # dist/ 생성 (기본 base 경로: /helper/)
npm run preview    # 빌드 결과 확인: http://localhost:4173/helper/
```

처음 열면 설정 창에서 **Anthropic API 키**를 입력한다. 키는 [Claude Console](https://console.anthropic.com/settings/keys)에서 발급한다.

## 배포 (GitHub Pages)

`.github/workflows/deploy.yml`이 `main` 브랜치 푸시 때 빌드해 Pages에 올린다.
배포 주소: `https://<사용자명>.github.io/helper/`

**처음 한 번만 설정**: 저장소 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 선택한다.

> ⚠️ **"Deploy from a branch"를 고르면 안 된다.** 이 앱은 빌드(`npm run build`)를 거쳐야 하는데,
> 브랜치 방식은 빌드 전 원본 파일을 그대로 올려서 사이트가 빈 화면으로 나온다.
> 빈 화면이 보이면 Source 설정부터 확인한다.

배포 다시 돌리기: **Actions** 탭 → "Deploy to GitHub Pages" → **Run workflow**(수동 실행) 또는 실패한 실행의 **Re-run failed jobs**.

## 구조

```
src/
  main.ts         화면·이벤트 처리
  api.ts          Claude 호출 (스트리밍, pause_turn 이어받기, 오류 안내)
  prompts.ts      모드별 시스템 프롬프트, effort 기본값
  attachments.ts  파일 → document / image 블록 변환
  render.ts       Markdown·인용·검색 활동 렌더링, 내보내기
  store.ts        IndexedDB(대화) / localStorage(설정)
public/           PWA 매니페스트, 아이콘, 서비스 워커
```

## 설계상 주의점

- **API 키 보관**: 브라우저에서 본인 키로 직접 호출하는 방식(BYOK)이다. 키는 그 기기의 localStorage에만 저장된다. 여러 사람이 쓰는 서비스로 만들려면 키를 서버(프록시)로 옮겨야 한다.
- **대화별 고정값**: 모드·모델·웹 검색 여부·시스템 프롬프트는 첫 메시지 후 바꾸지 않는다. 중간에 바꾸면 이전 사고(thinking) 블록이 무효가 되어 API가 요청을 거부할 수 있다.
- **기록은 append-only**: 실패·중단된 턴만 통째로 되돌리고, 이전 기록은 수정하지 않는다.
- **모델**: 기본 Claude Opus 5.5. 설정에서 Sonnet 5.5 / Haiku 5.5 선택 가능. Opus·Sonnet은 안전 정책 거절 시 서버측 대체 모델(`fallbacks: "default"`)로 이어서 답한다.
- **비용**: 상단에 대화별 누적 토큰을 표시한다. 웹 검색은 토큰 외에 검색 횟수당 요금이 붙는다.
