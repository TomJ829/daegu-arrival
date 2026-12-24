# 대구 도착 알림

**대구 버스와 지하철이 언제 오는지 알려주고, 도착하기 7·5·3·1분 전에 휴대폰으로 알림을 보내는 챗봇입니다.**

"대구역에서 하양행 언제 와?"라고 채팅으로 묻거나, 정류소 목록과 지하철 노선도에서 눌러 고를 수 있습니다. 웹과 앱(안드로이드, 아이폰 홈 화면)으로 쓰며, 서버가 클라우드에서 돌아가므로 PC를 켜 둘 필요가 없습니다.

- **주소:** https://daeguarrival.vercel.app (초대된 계정만 로그인할 수 있습니다)
- **발표 자료:** [PDF 내려받기](https://github.com/TomJ829/daegu-arrival/raw/main/docs/daegu-arrival-presentation.pdf)
- **버스:** 대구버스정보시스템의 **실시간** 정보
- **지하철 1~3호선:** 대구교통공사 **공식 시간표**. 실시간이 아니므로 지연은 반영되지 않습니다.

| 첫 화면 | 챗봇 | 가는 곳으로 버스 찾기 | 지하철 노선도 | 도착 알림 | 알림 기록 |
|---|---|---|---|---|---|
| ![첫 화면](docs/images/home.png) | ![챗봇](docs/images/chat.png) | ![버스 찾기](docs/images/bus-to.png) | ![노선도](docs/images/subway.png) | ![도착 알림](docs/images/notification.jpg) | ![알림 기록](docs/images/history.png) |

## 왜 만들었나요

버스나 지하철을 타기 직전에는 급합니다. 그래서 되묻는 대신 **눌러서 바로 고르게** 하고, 화면을 계속 보고 있지 않아도 **때가 되면 알려주도록** 만들었습니다.

## 주요 기능

| 기능 | 설명 |
|---|---|
| 도착 알림 | 7·5·3·1분 전에 푸시 알림. 도착하면 탔는지 묻고, 못 탔으면 다음 차를 찾아 줍니다. |
| 챗봇 | 평소 말하듯 물으면 도착 시간을 답하고 알림을 예약하거나 취소합니다. |
| 가는 곳으로 찾기 | 목적지까지 한 번에 가는 버스를 모두, 내 위치에서 가까운 정류소 순서로 보여줍니다. |
| 차량 위치 | 노선 위에서 버스(실시간)와 열차(시간표로 계산한 예상)가 움직입니다. |
| 길찾기와 지도 | 버스와 지하철을 갈아타는 길을 찾고, 카카오맵에 길과 내 위치를 보여줍니다. |
| 환승 알림 | 앞차에서 내려 걸어간 뒤 탈 수 있는 차를 기준으로 갈아탈 때마다 알립니다. |
| 도착 시간 예약 | "9시까지 도착"을 정하면 10분 일찍 닿도록 출발할 때를 알려줍니다. |
| 자주 타는 차, 매일 알림 | 한 번 눌러 예약하거나, 정한 요일과 시각마다 자동으로 알림을 받습니다. |
| 알림 기록 | 지난 알림을 날짜별로 보고, 다시 예약하거나 지웁니다. |

### 이렇게 말해 보세요

- "대구역에서 하양행 언제 와?"
- "대구역에서 하양행 10분 뒤에 오는 지하철 알림 설정해줘"
- "대구역으로 가는 버스가 뭐가 있을까?"
- "대구역에서 동성로로 가고 싶어 길 찾아줘"
- "내일 9시까지 대구역에서 수성못 가야 해"
- "평일 8시마다 대구역 하양행 알려줘"
- "알림 다 취소해줘", "알림 기록 보여줘"

지하철은 역과 방향, 버스는 번호와 정류소까지 말하면 바로 예약합니다. 빠진 것이 있으면 고르는 화면이 열립니다.

## 작동 방식

```mermaid
flowchart LR
  U[휴대폰 웹·앱] -->|눌러서 고르기| P[pick]
  U -->|채팅| C[chat]
  C --> G[Gemini]
  P --> B[(대구 버스 API)]
  P --> K[(카카오 길찾기)]
  C --> B
  P --> D[(Supabase DB)]
  C --> D
  T[예약 작업 30초마다] --> A[alerts]
  A --> B
  A --> D
  A -->|푸시 알림| U
```

- **AI는 말을 이해할 때만 씁니다.** 도착 시간은 항상 버스 API와 시간표에서 가져오고, AI가 추측하지 않게 했습니다. 반복 알림에는 AI를 쓰지 않습니다.
- 버스, 지하철, 길찾기를 고르는 간단한 질문은 AI를 거치지 않고 바로 화면을 엽니다.
- 외부 서버의 답이 늦으면 한 번 더 물어 먼저 온 답을 쓰고, 2.5초가 지나면 바로 고를 수 있는 버튼을 먼저 보여줍니다.
- 예약된 알림이 있을 때만 30초마다 서버 함수를 부릅니다.

| 분야 | 사용한 것 |
|---|---|
| 화면 | HTML, CSS, JavaScript(프레임워크 없음), 설치형 웹앱(PWA), 웹 푸시 |
| 서버 | Supabase Edge Functions(TypeScript, Deno), PostgreSQL, 로그인, 예약 작업(pg_cron) |
| AI | Google Gemini `gemini-3.5-flash-lite` |
| 안드로이드 앱 | 웹을 여는 앱(Trusted Web Activity) |
| 호스팅 | Vercel |

## 폴더 구조

| 위치 | 역할 |
|---|---|
| `web/` | 화면. 이 폴더만 웹 호스팅에 올립니다. |
| `web/lib/` | 서버와 함께 쓰는 계산 코드. `scripts/build_web.mjs`가 만들므로 직접 고치지 않습니다. |
| `supabase/functions/chat` | 채팅 질문을 Gemini와 조회 도구로 처리 |
| `supabase/functions/pick` | 눌러서 고르는 화면의 조회와 알림 예약 |
| `supabase/functions/alerts` | 도착을 확인해 푸시 알림 전송 |
| `supabase/functions/_shared` | 시간표, 버스, 길찾기, 알림 등 공통 코드 |
| `supabase/migrations` | DB 표, 권한, 예약 작업 |
| `data/` | 지하철 시간표 원본(CSV) |
| `scripts/` | 설정, 시간표와 화면 파일 만들기, APK 만들기 |
| `android/` | 안드로이드 앱 |
| `tests/` | 자동 테스트 |
| `디자인 의뢰/`, `디자인 결과/` | 화면 디자인 자료 |
| `old_telegram_bot/` | 처음 만든 텔레그램 버전. 지금은 쓰지 않습니다. |

## 직접 설치하기

[Node.js](https://nodejs.org) 22 이상이 필요합니다. 명령은 이 폴더의 PowerShell에서 실행합니다.

### 1. 키 준비하기

`.env.example`을 복사해 `.env`를 만들고 값을 채웁니다. `.env`는 깃허브에 올라가지 않습니다.

```powershell
Copy-Item .env.example .env
```

| `.env` 항목 | 받는 곳 |
|---|---|
| `GEMINI_API_KEY` | [Google AI Studio](https://aistudio.google.com/apikey) |
| `DATA_GO_KR_KEY` | [공공데이터포털](https://www.data.go.kr/data/15139134/openapi.do)에서 "대구광역시_대구버스정보시스템" 활용신청 |
| `KAKAO_REST_API_KEY` | [카카오 개발자](https://developers.kakao.com) 앱의 REST API 키. 앱에서 카카오맵을 활성화합니다. 비워 두면 장소 검색과 길찾기만 안 됩니다. |
| `KAKAO_JAVASCRIPT_KEY` | 같은 앱의 JavaScript 키. 화면에 공개되는 키라서 **JavaScript SDK 도메인**에 등록한 주소에서만 동작합니다. 비워 두면 지도만 안 보입니다. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | [Supabase](https://supabase.com) 프로젝트의 주소와 publishable(또는 anon) 키. secret 키는 넣지 않습니다. |

### 2. Supabase 설정하기

1. Authentication 설정에서 **Allow new users to sign up**을 끕니다. 모르는 사람이 가입해 내 API 한도를 쓰는 것을 막습니다. 다른 앱과 함께 쓰는 프로젝트라면 그 앱의 가입도 막히므로 새 프로젝트를 만드세요.
2. Authentication → Users → **Add user**에서 쓸 사람의 이메일과 비밀번호를 만듭니다. **Auto Confirm User**를 켭니다.

### 3. 서버 올리기

`프로젝트ID`는 프로젝트 주소 `https://프로젝트ID.supabase.co`의 앞부분입니다. `npm run setup`은 알림에 쓰는 키를 만들고, `.env`의 값을 화면용(`web/config.js`)과 서버용(`supabase/functions/.env`)으로 나눠 적습니다.

```powershell
npm run setup
npx supabase@3 login
npx supabase@3 link --project-ref 프로젝트ID
npx supabase@3 db push
npx supabase@3 secrets set --env-file supabase/functions/.env
npx supabase@3 functions deploy --use-api
```

### 4. 화면 올리기

[Vercel Drop](https://vercel.com/drop)에 로그인하고 **`web` 폴더만** 끌어다 놓습니다. 다시 올릴 때는 기존 프로젝트 화면에 놓습니다. 폴더 전체를 올리면 `.env`까지 올라가므로 주의하세요.

올리기 전에 PC에서 보려면 `챗봇 열기.bat`을 실행하거나, 아래 명령 뒤에 `http://localhost:8000`을 엽니다. Python이 필요합니다.

```powershell
python -m http.server 8000 --directory web
```

### 5. 휴대폰에서 쓰기

- **안드로이드:** 주소를 열고 **앱으로 설치하기**를 누르거나 설치 파일(APK)을 받습니다. 로그인한 뒤 **알림 켜기**를 누릅니다.
- **아이폰:** Safari에서 **공유 → 홈 화면에 추가**를 한 뒤, 홈 화면의 앱에서 로그인하고 **알림 켜기**를 누릅니다.

### 테스트

네트워크와 키 없이 실행됩니다. DB 권한은 실제 PostgreSQL 엔진(PGlite)에서 확인합니다.

```powershell
npm install
npm test
```

## 한도와 개인정보

| 항목 | 내용 |
|---|---|
| Gemini 무료 등급 | 모든 사용자를 합쳐 1분에 15번(2026년 12월 확인) |
| 채팅 질문 | 한 사람이 하루 50개(`DAILY_QUESTION_LIMIT`). 바로 화면을 여는 질문은 세지 않음 |
| 버스 API | 기능마다 하루 1,000번 |
| 카카오 경로 조회 | 하루 1,000번까지 무료(2026년 12월 기준) |
| Supabase 무료 프로젝트 | 1주일 동안 쓰지 않으면 일시정지. 대시보드에서 다시 켤 수 있음 |

- **Gemini 무료 등급에서 보낸 대화는 Google 제품 개선에 쓰일 수 있습니다.** 개인정보를 적지 마세요.
- 길찾기의 검색어와 출발·도착 위치는 카카오로 전달됩니다. 알림을 받는 경로의 길 모양은 알림이 끝날 때까지 서버에 두고, 끝나면 지웁니다.
- 가는 곳으로 버스를 찾을 때의 위치는 휴대폰 안에서만 씁니다. 근처에 한 번에 가는 버스가 없으면 갈아타는 길을 찾으려고 카카오로 보냅니다.
- 채팅은 30일, 끝난 알림 기록은 90일 뒤에 자동으로 지웁니다. 알림 기록에는 좌표를 저장하지 않습니다. 모두 화면에서 직접 지울 수도 있습니다.
- 각 사용자는 자기 대화와 알림만 볼 수 있습니다.

## 알려진 한계

- 지하철은 시간표 기준이라 지연이나 임시 열차를 알 수 없습니다.
- 갈아탈 버스는 미리 알 수 없어 그때 다시 조회합니다. 출발 시각을 미리 계산할 때는 버스를 10분 기다린다고 봅니다.
- 탔는지 묻고 7분 동안 대답이 없으면 탄 것으로 봅니다.
- AI가 답하는 질문은 외부 서버 사정에 따라 3초를 넘을 수 있습니다.
- 임시 공휴일은 자동으로 반영되지 않습니다.

## 관리

- **채팅 기록:** 챗봇의 **기록 지우기**로 지웁니다. 오늘 질문한 횟수를 세기 위해, 최근 하루의 질문은 내용을 비운 숨은 줄로 남습니다.
- **위치 표시:** 버스는 `getPos02`의 실시간 위치(마지막으로 도착한 정류소)이고, 지하철은 시간표로 계산한 예상 위치입니다. 버스 위치는 정류소 목록을 보는 동안 30초마다, 한 번에 10회까지만 조회합니다(하루 한도 1,000회).
- **버스 노선이 바뀌면** `node scripts/build_web.mjs --routes`로 `web/routes.json`을 새로 만들고 화면을 다시 올립니다. 2~3분 걸리고 버스 API를 약 340회 씁니다(하루 한도 1,000회). 새로 만들지 않아도, 화면은 노선을 열 때 서버에 물어 달라진 정류소를 바로잡습니다.
- **시간표가 바뀌면** 공공데이터포털의 CSV로 `data/line1_down.csv`(하선), `data/line1_up.csv`(상선) 등을 바꾸고 아래를 실행합니다. 1호선 [하선](https://www.data.go.kr/data/15138731/fileData.do)·[상선](https://www.data.go.kr/data/15065526/fileData.do), 2호선 [하선](https://www.data.go.kr/data/15138732/fileData.do)·[상선](https://www.data.go.kr/data/3033376/fileData.do), 3호선 [하선](https://www.data.go.kr/data/15138734/fileData.do)·[상선](https://www.data.go.kr/data/15065532/fileData.do). 역이 새로 생기면 `web/map.js`의 노선도도 고칩니다. 임시 공휴일은 자동으로 반영되지 않습니다.
  ```powershell
  .venv\Scripts\python scripts\build_timetable.py
  node scripts/build_web.mjs
  npx supabase@3 functions deploy --use-api
  ```
  `.venv`가 없으면 `python -m venv .venv`, `.venv\Scripts\python -m pip install -r scripts\requirements.txt`를 먼저 실행합니다.
- **키나 하루 질문 수를 바꾸면** `.env`를 고치고 `npm run setup`과 `secrets set` 명령을 다시 실행합니다.
- **문제가 생기면** Supabase 대시보드의 Edge Functions → Logs를 확인합니다.
- **공통 계산을 고치면** (`_shared`의 `trip.ts`, `subway.ts`, `routine.ts`, `types.ts`) `node scripts/build_web.mjs`를 실행해 화면에도 옮깁니다.

## 앱 만들기

- **주소에서 설치:** 안드로이드와 PC는 **앱으로 설치하기** 버튼, 아이폰은 Safari의 **공유 → 홈 화면에 추가**를 씁니다.
- **안드로이드 설치 파일:** `web/daegu-arrival.apk`이며 로그인 화면에서 내려받습니다. 웹 주소를 주소창 없이 여는 앱(Trusted Web Activity)이라, `web`을 다시 올리면 앱 화면도 바뀝니다.
- 주소, 이름, 아이콘을 바꿀 때만 `android/app/build.gradle`의 `versionCode`를 올리고 `scripts/build_apk.sh`로 다시 만듭니다. JDK와 Android SDK(플랫폼 35), Gradle 8.10.2가 필요합니다.
- `android/signing/`에는 앱 서명 키가 있습니다. **올리거나 공유하지 말고 따로 백업하세요.** 잃어버리면 이미 설치한 앱을 업데이트할 수 없습니다.
- `web/assetlinks.json`, `web/.well-known/assetlinks.json`은 앱과 사이트의 주인이 같다는 증명입니다. 없으면 앱에 주소창이 나옵니다.
- 다른 주소로 직접 배포할 때는 `android/`의 주소와 앱 이름, 서명 키, 두 `assetlinks.json`을 자기 것으로 바꿔야 합니다.

## 데이터 출처

- 버스: 대구광역시 대구버스정보시스템 ([공공데이터포털](https://www.data.go.kr/data/15139134/openapi.do))
- 지하철 시간표: 대구교통공사 (공공데이터포털, 위 "관리"의 링크)
- 장소, 경로, 지도: 카카오맵
