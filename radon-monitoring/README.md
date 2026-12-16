# 배수펌프실 라돈 예측·환기 관리 시스템

배수펌프실 라돈 측정값, 환풍기 운전 기록, 기상청 자료를 한 화면에 표시하고 이후 24시간의 라돈 농도와 환풍기 운전 계획을 계산한다.
현장 설비 조작 승인 전이므로 운전 제어는 화면에서만 동작한다.

## 구성

| 파일 | 내용 |
|---|---|
| `worker.mjs` | 자료 수신과 `/api/*` 처리 (Cloudflare Worker, Node 공용) |
| `backend.mjs` | 로그인, 출입 일정, 운전 설정, 보드 지시 (D1 또는 SQLite) |
| `weather.mjs` | 기상청 관측(서울 108)과 단기예보 |
| `predict.mjs`, `forecast.mjs`, `model.json` | 예측과 운전 계획 |
| `common_times.json` | 공용 구역 보드의 기동 시각 복원값 |
| `server.js` | 자체 서버 실행 파일 (Node, 외부 패키지 없음) |
| `src/`, `public/` | 화면, 글꼴 (Pretendard GOV, SIL OFL 1.1) |
| `drizzle/` | 표 생성 SQL |

## 실행

로컬 시험: `npm install`, `npm run build`, `RADON_TOKEN_FILE=<토큰 파일> npm run local` 후 http://127.0.0.1:8788 접속. 관리자 키는 `.local/admin_key` 파일에 생성된다.

자체 서버: `npm run package` 실행 후 `release/` 폴더를 복사하고 그 안에서 `node server.js`를 실행한다. Node 22.13 이상이 필요하다.

Cloudflare: `npm run build`, `npx wrangler d1 migrations apply DB --remote`, `npx wrangler deploy`. `wrangler.jsonc`의 `database_id`는 실제 값으로 바꾸고, 비밀 값은 `npx wrangler secret put <이름>`으로 등록한다.

| 환경 변수 | 내용 |
|---|---|
| `RADON_TOKEN` | 라돈 자료 API 토큰 (필수) |
| `ADMIN_KEY` | 관리자 키, 12자 이상 (필수) |
| `RADON_DB` | SQLite 파일 경로 (자체 서버에서 필수) |
| `HOST`, `PORT` | 기본 127.0.0.1, 8091 |
| `BOARD_TOKEN` | 현장 보드용 토큰. 없으면 지시 조회를 거부 |
| `COMMAND_LINK` | `on`일 때만 보드에 지시 전달. 기본 `off` |

## 현장 보드 연동

`Authorization: Bearer <BOARD_TOKEN>`

`GET /api/command` 응답:

```json
{"mode":"auto","fan":true,"issued_ms":0,"valid_until_ms":0,"id":"c12"}
```

`fan`은 `true` 운전, `false` 정지, `null` 지시 없음이다. `id`는 지시 내용이 바뀔 때만 바뀐다. `COMMAND_LINK`가 `off`이거나, 관리자가 운전 방식을 저장한 적이 없거나, 측정값이 10분 넘게 들어오지 않으면 `null`이다 (수동 지시는 측정값과 무관하게 전달).

`POST /api/command/ack` 본문:

```json
{"id":"c12","result":"pressed","lamp":[true,false],"at_ms":0}
```

`result`는 `pressed`, `already`, `dry_run`, `refused`, `failed` 중 하나이다.
