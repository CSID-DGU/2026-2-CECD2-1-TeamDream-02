# 지하철 배수펌프실 라돈 측정과 환풍기 운전 계획

동국대학교 종합설계2 01분반 드림팀

지하철역 배수펌프실의 공기는 배기 환풍기를 거쳐 밖으로 나가는데 환풍기를 계속 운전하면 모터가 마모되고 소음 민원과 전력 소비가 늘어난다. 이 저장소에는 배수펌프실의 라돈 농도와 환풍기 운전 상태를 기록하는 보드, 기록을 모으는 수집 서버, 이후 농도를 예측하여 출입 일정에 맞는 환풍기 운전 계획을 세우는 웹 화면의 소스가 들어 있다.

**현장 설비 조작 승인 전이므로 실제 환풍기는 움직이지 않는다.** 운전 계획과 수동 지시는 화면에서만 동작한다.

## 현재 상태

2026년 12월 16일 기준으로 서울 지하철역 한 곳의 배수펌프실에 설치한 라돈 보드와 서보 보드가 1분 간격으로 기록하고 있으며 11월 11일부터 모인 라돈 측정값은 50,726건이다. 역사 공용구역에 대조군으로 둔 라돈 보드에서는 9,985건을 받았고 지금은 새 기록이 들어오지 않는다. 웹 화면은 현재 운전 상태를 유지할 때의 농도와 계획대로 운전할 때의 농도를 그래프에 함께 표시한다.

웹 서버의 지시를 서보 보드가 받아 조작반 버튼을 누르는 제어 기능은 구현을 마치고 PC에서 모의 장치로 시험하였다. 현장의 보드에는 설치하지 않았고 서보모터로 현장의 버튼을 누른 적도 없다. 웹 서버는 `COMMAND_LINK=on`을 지정하기 전에는 지시를 보내지 않으며 서보 보드의 제어 프로그램은 설정 파일이 없으면 바로 종료한다. 설정 파일이 있어도 `dry_run=false`를 적기 전에는 버튼을 누르지 않고 비교 결과만 보고한다.

## 구성

| 폴더 | 내용 |
|---|---|
| `boards/firmware/` | 라돈 보드와 서보 보드의 프로그램 (Rust, Raspberry Pi Zero W) |
| `boards/server/` | 보드의 기록을 받아 저장하는 수집 서버 (Rust, SQLite) |
| `boards/yocto/` | 보드용 SD 카드 이미지 설정 (Yocto) |
| `radon-monitoring/` | 측정값, 예측, 운전 계획을 표시하는 웹 화면과 웹 서버 (Node.js, React) |

`boards/`는 [지난 학기 저장소](https://github.com/CSID-DGU/2026-1-CECD1-3-TeamDream-02)를 이력과 함께 가져온 폴더이며 보드에 배포하는 릴리스는 지금도 지난 학기 저장소에서 만든다. 갱신 방법과 제어 기능의 안전 조건은 [boards/INTEGRATION.md](boards/INTEGRATION.md)에 있다.

## 자료 흐름

```mermaid
flowchart LR
  R[라돈 보드] -->|5분마다 전송| S[(수집 서버)]
  V[서보 보드] -->|5분마다 전송| S
  S --> W[웹 서버<br>예측, 운전 계획]
  K[기상청 관측, 예보] --> W
  W --> U[웹 화면]
  W -.->|환풍기 지시: 꺼져 있음| V
```

라돈 보드는 라돈 농도와 온도, 습도, 기압을 1분마다 기록하고 서보 보드는 환풍기 조작반의 램프 두 개를 1초마다 읽어 상태가 바뀐 시각을 남긴다. 기록은 먼저 보드의 SD 카드에 저장한 뒤 5분마다 수집 서버로 보내므로 통신이 끊겨도 연결이 돌아왔을 때 이어서 전송한다.

웹 서버는 수집 서버의 기록과 기상청 자료를 받아 이후 농도를 계산한다. 라돈 센서가 4시간 이동 평균을 내보내기 때문에 먼저 시간별 농도를 복원하고, 여기에 라돈 유입량과 환풍기의 환기량을 적용하여 예측값을 구한 다음 관리자가 입력한 출입 일정에 맞추어 환풍기를 켜고 끌 시각을 정한다.

## 실행 방법

토큰과 키는 저장소에 올리지 않고 환경 변수나 별도 파일로 전달한다.

### 웹 화면

Node.js 22.13 이상과 수집 서버의 읽기용 토큰이 필요하다.

```
cd radon-monitoring
npm ci
npm run build
RADON_TOKEN_FILE=<토큰 파일> npm run local    # http://127.0.0.1:8788
```

관리자 키는 처음 실행할 때 `.local/admin_key`에 생성된다. 서버에 설치할 때는 `npm run package`로 만든 `release/`를 복사하고 환경 변수 `RADON_TOKEN`, `ADMIN_KEY`, `RADON_DB`를 지정하여 `node server.js`를 실행한다. 자세한 설정은 [radon-monitoring/README.md](radon-monitoring/README.md)에 있다.

### 보드 프로그램

```
cd boards/firmware
cargo test --target x86_64-unknown-linux-gnu    # PC에서 시험
rustup target add arm-unknown-linux-musleabihf
cargo build --release --bins                    # 보드용 ARMv6 실행 파일
```

SD 카드 이미지는 [boards/yocto/README.md](boards/yocto/README.md)의 순서로 만든다.

### 수집 서버

```
cd boards/server
cargo test
docker build -t cse-server:0.2.0 .
```

API와 토큰 설정, 실행 방법은 [boards/server/README.md](boards/server/README.md)에 있다.
