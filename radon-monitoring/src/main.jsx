import React, { useState, useEffect, useMemo, useRef } from "react";
import { createRoot } from "react-dom/client";
const clock = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const date = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const days = ["일", "월", "화", "수", "목", "금", "토"];
const dayMs = 86400000;
const minuteMs = 60000;
const kstOffset = 9 * 60 * minuteMs;
const leadTime = 30 * minuteMs;
function scheduleWindow(now, entries, preVentilate = true) {
  const midnight = Math.floor((now + kstOffset) / dayMs) * dayMs - kstOffset;
  const weekday = new Date(midnight + kstOffset).getUTCDay();
  let active = false;
  let next = Infinity;
  for (const entry of entries) {
    if (!entry.enabled) continue;
    const minutes = (time) =>
      Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const start = minutes(entry.start) * minuteMs;
    const end =
      minutes(entry.end) * minuteMs + (entry.end < entry.start ? dayMs : 0);
    for (let offset = -1; offset <= 8; offset++) {
      if (!entry.days.includes((weekday + offset + 7) % 7)) continue;
      const day = midnight + offset * dayMs;
      const begins =
        day + start - (preVentilate && entry.lead !== false ? leadTime : 0);
      if (begins <= now && now < day + end) active = true;
      if (begins > now) next = Math.min(next, begins);
    }
  }
  return { active, next };
}

function Schedule() {
  const [schedules, set] = useState([]),
    [key, login] = useState(""),
    [editing, edit] = useState(null),
    [busy, pending] = useState(false),
    [open, show] = useState(false),
    [message, notify] = useState(""),
    [now, tick] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 10000);
    return () => clearInterval(id);
  }, []);
  const access = scheduleWindow(now, schedules, false);
  const accessText = access.active
    ? "일정상 출입 가능 · 등록된 출입 시간"
    : Number.isFinite(access.next)
      ? "출입 대기 · 다음 출입 " + date.format(access.next) + " KST"
      : "활성화된 출입 스케줄 없음";

  async function unlock(e) {
    e.preventDefault();
    const token = e.currentTarget.elements.token.value.trim();
    pending(true);
    try {
      const res = await fetch("/api/schedules", {
        headers: { Authorization: "Bearer " + token },
      });
      if (!res.ok) throw Error();
      const plan = await res.json();
      set(plan.schedules);
      edit(null);
      login(token);
      notify("");
    } catch {
      notify("관리자 키 또는 서버 연결을 확인하세요.");
    } finally {
      pending(false);
    }
  }
  if (!key)
    return (
      <article className="card">
        <h2>작업자 출입 스케줄</h2>
        <p className="muted small">
          공유 일정을 보거나 수정하려면 관리자 키를 입력하세요.
        </p>
        <form className="fan-schedule" onSubmit={unlock}>
          <label>
            관리자 키
            <input
              name="token"
              type="password"
              required
              autoComplete="current-password"
            />
          </label>
          <button disabled={busy}>일정 열기</button>
        </form>
        <p role="status">{message}</p>
      </article>
    );

  async function save(method, item, body) {
    if (busy) return false;
    pending(true);
    const path = item
      ? "/" +
        item.id +
        (method === "PATCH" ? "/toggle" : "") +
        "?revision=" +
        item.revision
      : "";
    try {
      const res = await fetch("/api/schedules" + path, {
        method,
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if ([404, 409].includes(res.status)) {
        notify(
          "다른 관리자가 변경한 일정입니다. 일정을 잠갔다가 다시 열어 주세요.",
        );
        return false;
      }
      if (!res.ok) throw Error();
      set((await res.json()).schedules);
      notify(
        method === "DELETE" ? "일정을 삭제했습니다." : "서버에 저장했습니다.",
      );
      return true;
    } catch {
      notify("저장 실패 · 다시 시도하세요.");
      return false;
    } finally {
      pending(false);
    }
  }
  async function add(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget),
      name = form.get("name").trim(),
      start = form.get("start"),
      end = form.get("end"),
      days = form.getAll("day").map(Number);
    if (!name || !days.length || start === end)
      return notify(
        "작업자명과 반복 요일을 입력하고 시작과 종료 시각을 다르게 설정하세요.",
      );
    if (
      await save(editing ? "PUT" : "POST", editing, {
        name,
        start,
        end,
        days,
        enabled: editing?.enabled ?? true,
      })
    )
      show(false);
  }
  return (
    <article className="card">
      <div className="card-head">
        <h2>작업자 출입 스케줄</h2>
        <button
          type="button"
          id="schedule-add"
          disabled={busy}
          aria-controls="fan-schedule"
          aria-expanded={open}
          onClick={() => {
            edit(null);
            show(!open);
            notify("");
          }}
        >
          {open ? "닫기" : "+ 추가"}
        </button>
      </div>
      <p className="muted small">
        한국시간 · 서버에 저장되며 팬과 연동되지 않습니다.
      </p>
      <button
        disabled={busy}
        onClick={() => {
          login("");
          set([]);
          show(false);
          notify("");
        }}
      >
        일정 잠금
      </button>
      <p id="access-status" className="muted small fan-next" role="status">
        {accessText}
      </p>

      <ul className="schedules" id="schedule-list">
        {schedules.length ? (
          schedules.map((e, i) => (
            <li key={e.id} className="schedule-row">
              <div>
                <strong>
                  {e.start} – {e.end}
                </strong>
                <small>
                  {e.name} · {e.days.map((d) => days[d]).join(" ")}
                </small>
              </div>
              <div className="schedule-actions">
                <label className="switch">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={e.name + " 스케줄 활성화"}
                    checked={e.enabled}
                    disabled={busy || open}
                    onChange={() => save("PATCH", e)}
                  />
                </label>
                <button
                  disabled={busy || open}
                  onClick={() => {
                    edit(e);
                    show(true);
                    notify("");
                  }}
                >
                  수정
                </button>
                <button
                  disabled={busy || open}
                  onClick={() => {
                    if (confirm(e.name + " 일정을 삭제할까요?"))
                      save("DELETE", e);
                  }}
                >
                  삭제
                </button>
              </div>
            </li>
          ))
        ) : (
          <li className="muted small">등록된 출입 스케줄이 없습니다.</li>
        )}
      </ul>
      {open && (
        <form className="fan-schedule" id="fan-schedule" onSubmit={add}>
          <label>
            작업자명{" "}
            <input
              id="schedule-name"
              defaultValue={editing?.name}
              required
              autoFocus
              name="name"
              maxLength="60"
            />
          </label>
          <div className="schedule-fields">
            <label>
              출입 시작{" "}
              <input
                name="start"
                id="fan-start"
                defaultValue={editing?.start}
                type="time"
                required
              />
            </label>
            <label>
              출입 종료{" "}
              <input
                name="end"
                id="fan-end"
                defaultValue={editing?.end}
                type="time"
                required
              />
            </label>
          </div>
          <fieldset className="schedule-days" id="schedule-days">
            <legend>반복 요일</legend>
            {days.map((day, i) => (
              <label key={i}>
                <input
                  name="day"
                  type="checkbox"
                  defaultChecked={editing ? editing.days.includes(i) : true}
                  value={i}
                />
                {day}
              </label>
            ))}
          </fieldset>
          <button disabled={busy} type="submit">
            {editing ? "수정 저장" : "저장"}
          </button>
          <button
            type="button"
            id="schedule-cancel"
            disabled={busy}
            onClick={() => show(false)}
          >
            취소
          </button>
        </form>
      )}
      <p id="schedule-status" className="muted small" role="status">
        {message}
      </p>
    </article>
  );
}
function draw(plot, visible, active, start, hoursShown) {
  const ctx = plot.getContext("2d");
  const { width, height } = plot.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  plot.width = Math.round(width * ratio);
  plot.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (!visible.length) return;
  const left = 40,
    right = width - 22,
    top = 12,
    bottom = height - 34;
  const x = (i) =>
    left +
    ((right - left) * (visible[i].time - start)) / (hoursShown * 3600000);
  const peak = Math.max(80, ...visible.flatMap((s) => [s.value, s.day]));
  const step = Math.ceil(peak / 100) * 20,
    limit = Math.ceil(peak / step) * step;
  const y = (value) => bottom - ((bottom - top) * value) / limit;
  ctx.font = "13px " + getComputedStyle(plot).fontFamily;
  ctx.fillStyle = "#464c53";
  for (let tick = 0; tick <= limit; tick += step) {
    ctx.textAlign = "right";
    ctx.fillText(tick, left - 8, y(tick) + 4);
    ctx.beginPath();
    ctx.strokeStyle = "#cdd1d5";
    ctx.lineWidth = 1;
    ctx.moveTo(left, y(tick));
    ctx.lineTo(right, y(tick));
    ctx.stroke();
  }
  const labels = width < 430 ? 4 : 7;
  ctx.textAlign = "center";
  for (let label = 0; label < labels; label++) {
    const f = label / (labels - 1);
    ctx.fillText(
      clock.format(start + hoursShown * 3600000 * f),
      left + (right - left) * f,
      height - 7,
    );
  }
  for (const [key, color] of [
    ["day", "#228738"],
    ["value", "#256ef4"],
  ]) {
    ctx.beginPath();
    visible.forEach((p, i) => {
      if (p[key] == null) return;
      if (
        !i ||
        visible[i - 1][key] == null ||
        p.time - visible[i - 1].time > 120000
      )
        ctx.moveTo(x(i), y(p[key]));
      else ctx.lineTo(x(i), y(p[key]));
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    if (visible[active][key] != null) {
      ctx.beginPath();
      ctx.arc(x(active), y(visible[active][key]), 5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
  ctx.beginPath();
  ctx.strokeStyle = "#58616a";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.moveTo(x(active), top);
  ctx.lineTo(x(active), bottom);
  ctx.stroke();
  ctx.setLineDash([]);
}

const Rows = React.memo(({ items }) => (
  <tbody id="rows">
    {[...items].reverse().map((s, i) => (
      <tr key={i}>
        <td>{date.format(s.time)}</td>
        <td>{s.value ?? "—"}</td>
        <td>{s.day ?? "—"}</td>
      </tr>
    ))}
  </tbody>
));
function Chart({ data }) {
  const [hours, setHours] = useState(6),
    [index, select] = useState(null),
    canvas = useRef();
  const end = data?.now || 0,
    start = end - hours * 3600000;
  const visible = useMemo(
    () => data?.list?.filter((p) => p.time >= start && p.time <= end) || [],
    [data, start, end],
  );
  const active = Math.min(index ?? Infinity, visible.length - 1),
    sample = visible[active];
  useEffect(() => {
    const render = () => draw(canvas.current, visible, active, start, hours);
    render();
    const observer = new ResizeObserver(render);
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [visible, active, start, hours]);
  function pointer(event) {
    const plot = canvas.current;
    const rect = plot.getBoundingClientRect();
    const t =
      start +
      ((event.clientX - rect.left - 40) / (rect.width - 62)) * (end - start);
    if (visible.length)
      select(
        visible.reduce(
          (j, p, i) =>
            Math.abs(p.time - t) < Math.abs(visible[j].time - t) ? i : j,
          0,
        ),
      );
  }

  function key(e) {
    if (["ArrowLeft", "ArrowRight"].includes(e.key) && sample) {
      e.preventDefault();
      select(
        Math.max(
          0,
          Math.min(
            visible.length - 1,
            active + (e.key === "ArrowLeft" ? -1 : 1),
          ),
        ),
      );
    }
  }
  return (
    <section className="chart" aria-labelledby="history">
      <div className="chart-head">
        <div>
          <h2 id="history">라돈 농도 추이</h2>
          <p className="muted small">측정 시각 기준 · 한국시간</p>
        </div>
        <div className="segment" role="group" aria-label="조회 범위">
          {[6, 12, 24].map((h) => (
            <button
              key={h}
              data-hours={h}
              aria-pressed={hours === h}
              onClick={() => {
                setHours(h);
                select(null);
              }}
            >
              {h}시간
            </button>
          ))}
        </div>
      </div>
      <div className="chart-meta">
        <span className="muted">농도 (Bq/m³)</span>
        <output id="selected" className="selected" aria-live="polite">
          {sample
            ? date.format(sample.time) +
              " · 4시간 " +
              (sample.value ?? "—") +
              " · 24시간 " +
              (sample.day ?? "—") +
              " Bq/m³"
            : !data
              ? "조회 중"
              : data.list
                ? "기록 없음"
                : "기록 조회 실패"}
        </output>
      </div>
      <div className="fan-history">
        <p className="muted small">
          <b style={{ color: "#256ef4" }}>● 4시간 평균</b>　
          <b style={{ color: "#228738" }}>● 24시간 평균</b>
        </p>
      </div>
      <div className="plot-wrap">
        <canvas
          id="plot"
          ref={canvas}
          onPointerDown={pointer}
          onPointerMove={(e) => e.pointerType === "mouse" && pointer(e)}
          onKeyDown={key}
          tabIndex="0"
          aria-label="라돈 4시간 및 24시간 평균 그래프. 좌우 방향키로 시점을 선택할 수 있습니다."
        >
          측정 기록은 아래 표에서 확인할 수 있습니다.
        </canvas>
      </div>
      <details>
        <summary>시간별 측정값 보기</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">측정 시각 (KST)</th>
              <th scope="col">4시간 평균</th>
              <th scope="col">24시간 평균</th>
            </tr>
          </thead>
          <Rows items={visible} />
        </table>
      </details>
    </section>
  );
}
function Ventilation({ v, failed }) {
  const labels = {
    waiting: "예측 대기",
    expired: "예측 갱신 지연",
    no_threshold: "비교 가능한 기준값 없음",
    below: "기준 미만",
    simulation: "기준 도달 · 모의 운전",
    pending: "작동 확인 중",
    cooldown: "재요청 대기",
    already_on: "이미 가동 중으로 확인",
    confirmed: "ON 요청 후 가동 확인",
    unconfirmed: "ON 요청 후 가동 미확인",
    unknown: "상태 불명 · 요청 보류",
    error: "제어 통신 오류 · 현장 확인 필요",
  };
  return (
    <div className="forecast">
      <strong>AI 라돈 예측 · 60분 후 4시간 평균</strong>
      <p>
        {v?.predicted != null
          ? (v.status === "waiting" || v.status === "expired"
              ? "이전 예측 · "
              : "") +
            date.format(v.target) +
            " 예상 " +
            v.predicted.toFixed(1) +
            " Bq/m³"
          : "예측 대기 · 최근 4시간 이상의 유효 기록 필요"}
      </p>
      <p className="small">
        {failed ? "조회 실패" : labels[v?.status] || "예측 대기"} ·{" "}
        {v?.auto ? "자동 ON 활성" : "자동 제어 꺼짐"}
      </p>
      <p className="muted small">radon2 학습 모델 · 현재 보드에서 오차가 커 참고용으로만 표시합니다. 이 모델은 팬을 제어하지 않습니다.</p>
      <p className="muted small">
        {v?.threshold
          ? "현재 4시간 평균의 30% · " + v.threshold + " Bq/m³ 이상"
          : "현재 농도의 30% 기준 · 유효한 측정값 대기"}
      </p>
    </div>
  );
}
function App() {
  const [data, setData] = useState(null),
    [failed, fail] = useState(false);
  useEffect(() => {
    let busy = false;
    async function refresh() {
      if (busy) return;
      busy = true;
      try {
        const res = await fetch("/api/data", {
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) throw Error();
        const result = await res.json();
        setData(result);
        fail(result.stale);
      } catch {
        fail(true);
      } finally {
        busy = false;
      }
    }
    refresh();
    const id = setInterval(refresh, 60000);
    return () => clearInterval(id);
  }, []);
  const { current: c = {}, now, lights = [], servoTime } = data || {};
  return (
    <>
      <header>
        <div>
          <strong className="logo">종로3가</strong>
          <strong>라돈 모니터링</strong>
          <span className="admin">측정 대시보드</span>
        </div>
      </header>
      <main>
        <section className="intro">
          <div>
            <h1>측정 현황</h1>
            <p className="muted intent">
              {failed
                ? "조회 실패 · 이전 값이 있으면 마지막 조회 결과입니다. 1분 후 재시도합니다."
                : "1분마다 확인합니다. 보드 전송으로 최대 5분 늦게 표시될 수 있습니다."}
            </p>
          </div>
        </section>
        <section className="stats" aria-label="최근 측정값">
          <article className="card primary">
            <div className="card-head">
              <span className="label">라돈 농도 · 4시간 평균</span>
              <span className="state">
                {failed
                  ? "조회 실패"
                  : !data
                    ? "조회 중"
                    : c.heat
                      ? "예열 중"
                      : !c.time
                        ? "시각 미확인"
                        : now - c.time > 600000
                          ? "수신 지연"
                          : c.value == null
                            ? "측정 불가"
                            : c.partial
                              ? "집계 중"
                              : "측정 중"}
              </span>
            </div>
            <p className="number">
              <span id="radon">{c.value ?? "—"}</span>
              <span className="unit">Bq/m³</span>
            </p>
            <p className="muted small" id="stamp">
              {(c.time ? date.format(c.time) + " KST" : "측정 시각 미상") +
                " · 24시간 " +
                (c.day ?? "—") +
                " Bq/m³" +
                (c.partialDay ? " (집계 중)" : "")}
            </p>
          </article>
          <article className="card">
            <div className="card-head">
              <span className="label">현재 온도</span>
            </div>
            <p className="number">
              <span id="temp">{c.temp?.toFixed(1) ?? "—"}</span>
              <span className="unit">°C</span>
            </p>
            <p className="muted small">실내 온도</p>
          </article>
          <article className="card">
            <div className="card-head">
              <span className="label">현재 습도</span>
            </div>
            <p className="number">
              <span id="humidity">{c.humidity?.toFixed(1) ?? "—"}</span>
              <span className="unit">%</span>
            </p>
            <p className="muted small">실내 상대습도</p>
          </article>
        </section>
        <section className="operations" aria-label="환기팬 및 작업자 출입">
          <article className="card">
            <div className="card-head">
              <h2>환기팬</h2>
              <span id="fan-selection" role="status" className="small">
                {failed
                  ? "조회 실패"
                  : servoTime
                    ? (now - servoTime > 600000 ? "수신 지연 · " : "") +
                      date.format(servoTime)
                    : "시각 미확인"}
              </span>
            </div>
            <div
              id="lights"
              style={{
                whiteSpace: "pre-line",
                fontSize: 20,
                lineHeight: 2,
                margin: "16px 0",
              }}
            >
              {lights
                .map(
                  (l, i) =>
                    "표시등 " +
                    (i + 1) +
                    "　" +
                    (l.on == null ? "미확인" : l.on ? "켜짐" : "꺼짐") +
                    (l.check ? " · 센서 연결 확인 필요" : ""),
                )
                .join("\n")}
            </div>
            <p className="muted small">
              표시등은 광센서 측정값이며 실제 가동 여부는 별도로 확인합니다.
            </p>
            <Ventilation v={data?.ventilation} failed={failed} />{" "}
          </article>
          <Schedule />
        </section>
        <Chart data={data} />
        <footer>
          라돈 농도 단위는 Bq/m³입니다. 예열 중이거나 측정값이 없는 구간은 비워
          둡니다.
        </footer>
      </main>
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
