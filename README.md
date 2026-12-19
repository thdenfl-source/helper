# Helper

개인용 LLM 비서 웹앱(PWA). 코딩, 일반 질문, 웹 자료 조사, 첨부 문서 질의를 한곳에서 처리한다.
서버 없이 브라우저에서 동작하고, 휴대폰 홈 화면에 앱처럼 설치할 수 있다.

AI는 대화마다 둘 중 하나를 고른다.

| | Claude (API) | 🖥 로컬 모델 (Ollama) |
|---|---|---|
| 실행 위치 | Anthropic 서버 | 내 맥 |
| 비용 | 사용량만큼 과금 (API 키 필요) | 무료 |
| 웹 검색·출처 | 있음 | 없음 |
| 데이터 | Anthropic으로 전송 | 기기 밖으로 나가지 않음 |
| 성능 | 높음 | 모델·메모리에 따라 다름 (대체로 낮음) |

## 기능

| 기능 | 내용 |
|---|---|
| 웹 검색 + 출처 | Claude 서버측 `web_search` / `web_fetch` 도구로 자료를 찾아 요약하고, 문장마다 `[n]` 인용과 출처 목록을 붙인다 |
| 모드 | **일반** · **코딩**(완전한 코드, 원인→수정→재발 방지) · **리서치**(다중 출처 비교, 신뢰도 구분, 한계 명시) |
| 코딩 도우미 | 코드 하이라이트, 코드 블록 복사 버튼 |
| 문서 질의 | PDF·텍스트·코드·이미지 첨부(📎, 드래그, 붙여넣기). 답변에 문서명·페이지 인용 표시. 로컬 모델은 PDF에서 글자를 뽑아 넣는다(스캔 PDF 불가) |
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

## 로컬 모델 (맥에서 직접 실행)

Apple Silicon 맥 + [Ollama](https://ollama.com/download)로 돌린다. 16GB 맥은 7~9B급이 쾌적하고, 12B급은 다른 앱을 줄이면 쓸 만하다.

**1. Ollama 설치 후 모델 받기** (터미널)

```bash
ollama pull qwen3:8b      # 한국어·코딩·생각 과정 지원
ollama pull gemma3:12b    # 이미지 이해 가능 (16GB에선 무거운 편)
ollama list               # 설치된 모델 확인
```

모델은 계속 새로 나오므로 [Ollama 라이브러리](https://ollama.com/library)에서 최신 버전을 확인한다. 한국어 품질은 모델마다 차이가 커서 직접 써보고 고르는 게 좋다.

**2. Helper 사이트가 Ollama에 접속하도록 허용** (터미널)

```bash
launchctl setenv OLLAMA_ORIGINS "https://<사용자명>.github.io"
```

그다음 메뉴 막대의 Ollama 아이콘 → **Quit Ollama** → Ollama 다시 실행.
맥을 재시동하면 이 설정이 사라질 수 있으니, 연결이 안 되면 이 단계를 다시 한다.

**3. Helper 설정 → 로컬 모델 → "연결 확인"**

✅가 뜨면 새 대화의 모델 목록에 🖥 로컬 모델이 나타난다.

**연결이 안 될 때**

- 브라우저가 "로컬 네트워크의 기기에 접근" 허용을 물으면 허용한다.
- Safari에서 막히면 Chrome으로 연다. (https 사이트에서 `http://localhost`로 접속하는 것을 브라우저가 막을 수 있다)
- 그래도 안 되면 Helper를 맥에서 직접 띄운다. `http://localhost`끼리는 기본 허용이라 2단계가 필요 없다.

  ```bash
  npm install && npm run build && npm run preview   # http://localhost:4173/helper/
  ```

**컨텍스트 길이**: 설정에서 고른다(기본 16K). 첨부 문서와 이전 대화가 이보다 길면 앞부분이 잘리므로, 보내기 전에 확인 창이 뜨고 답변 아래에 경고가 표시된다. 32K는 긴 문서에 좋지만 메모리를 더 쓴다.

## 구조

```
src/
  main.ts         화면·이벤트 처리
  api.ts          Claude 호출 (스트리밍, pause_turn 이어받기, 오류 안내)
  ollama.ts       로컬 모델(Ollama) 호출, 모델 목록·기능 확인
  pdftext.ts      로컬 모델용 PDF 텍스트 추출 (pdf.js, 필요할 때만 로드)
  prompts.ts      모드별 시스템 프롬프트, effort 기본값
  attachments.ts  파일 → document / image 블록 변환
  render.ts       Markdown·인용·검색 활동 렌더링, 내보내기
  store.ts        IndexedDB(대화) / localStorage(설정)
public/           PWA 매니페스트, 아이콘, 서비스 워커
```

## 설계상 주의점

- **API 키 보관**: 브라우저에서 본인 키로 직접 호출하는 방식(BYOK)이다. 키는 그 기기의 localStorage에만 저장된다. 여러 사람이 쓰는 서비스로 만들려면 키를 서버(프록시)로 옮겨야 한다.
- **대화별 고정값**: 모드·모델(Claude/로컬 포함)·웹 검색 여부·시스템 프롬프트는 첫 메시지 후 바꾸지 않는다. 중간에 바꾸면 이전 사고(thinking) 블록이 무효가 되어 API가 요청을 거부할 수 있다.
- **기록은 append-only**: 실패·중단된 턴만 통째로 되돌리고, 이전 기록은 수정하지 않는다.
- **모델**: 기본 Claude Opus 5.5. 설정에서 Sonnet 5.5 / Haiku 5.5 선택 가능. Opus·Sonnet은 안전 정책 거절 시 서버측 대체 모델(`fallbacks: "default"`)로 이어서 답한다.
- **비용**: 상단에 대화별 누적 토큰을 표시한다. 웹 검색은 토큰 외에 검색 횟수당 요금이 붙는다.
