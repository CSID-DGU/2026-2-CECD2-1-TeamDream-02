import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import logo from "./seoulmetro_logo.svg";
import { RadonChart, WeatherChart, color } from "./chart.jsx";
import {
  MIN,
  HOUR,
  DAY,
  KST,
  week,
  hm,
  ymd,
  md,
  mdhm,
  full,
  wday,
  span,
  fix,
} from "./time.js";

const FIRST = "2026-11-11";
const MENU = [
  [
    "상황 관리",
    [
      ["main", "종합 상황"],
      ["weather", "기상 현황"],
    ],
  ],
  [
    "운전 관리",
    [
      ["control", "운전 제어"],
      ["entry", "출입 일정"],
      ["runs", "운전 이력"],
    ],
  ],
  ["자료 관리", [["data", "측정 자료 조회"]]],
  [
    "시스템 관리",
    [
      ["device", "장치 현황"],
      ["model", "예측 산출 기준"],
    ],
  ],
];
const pageOf = () => {
  const id = location.hash.slice(1);
  for (const [group, items] of MENU)
    for (const [k, name] of items) if (k === id) return { id: k, group, name };
  return { id: "main", group: "상황 관리", name: "종합 상황" };
};
const late = (t, now, min = 15) => t == null || now - t > min * MIN;

/* ---- 서버 호출 ---- */
async function call(path, method = "GET", body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw Error("서버에 연결할 수 없음. 잠시 뒤 새로 고침");
  });
  if (!res.ok) {
    const e = Error(
      {
        401:
          path === "/api/login"
            ? "관리자 키가 맞지 않음"
            : "로그인 만료. 다시 로그인 필요",
        409: "다른 관리자가 먼저 변경함. 최신 내용 확인 후 다시 저장",
        422: "입력값 범위 확인 필요",
        429: "관리자 키 오입력 횟수 초과. 15분 뒤 다시 입력",
      }[res.status] || "서버 응답 오류 (" + res.status + ")",
    );
    e.status = res.status;
    throw e;
  }
  return res.json();
}

/* ---- 공통 요소 ---- */
const Section = ({ title, right, children, id }) => (
  <section className="sec" id={id}>
    <div className="sec-head">
      <h2>{title}</h2>
      <div className="right">{right}</div>
    </div>
    {children}
  </section>
);
const State = ({ on }) =>
  on == null ? (
    <span className="st none">자료 없음</span>
  ) : on ? (
    <span className="st on">운전</span>
  ) : (
    <span className="st off">정지</span>
  );
const Legend = ({ items }) => (
  <ul className="legend">
    {items.map(([kind, c, text, edge]) => (
      <li key={text}>
        <svg width="22" height="10" aria-hidden="true">
          {kind === "box" ? (
            <rect
              x="4.5"
              y=".5"
              width="14"
              height="9"
              fill={c}
              stroke={edge || (c === "#FFFFFF" ? "#9AA3AB" : c)}
            />
          ) : kind === "band" ? (
            <rect x="0" y="0" width="22" height="10" fill={c} opacity=".18" />
          ) : (
            <line
              x1="0"
              x2="22"
              y1={kind === "thin" ? 5.5 : 5}
              y2={kind === "thin" ? 5.5 : 5}
              stroke={c}
              strokeWidth={kind === "thin" ? 1 : 2}
              strokeDasharray={kind === "dash" ? "6 3" : undefined}
            />
          )}
        </svg>
        {text}
      </li>
    ))}
  </ul>
);

function Clock() {
  const [t, set] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="clock">
      {ymd(t)} ({wday(t)}) {full(t).slice(11)}
    </span>
  );
}

function Login({ close, done }) {
  const ref = useRef(null);
  const [msg, set] = useState("");
  useEffect(() => ref.current.showModal(), []);
  async function submit(e) {
    e.preventDefault();
    const key = e.currentTarget.elements.key.value.trim();
    try {
      done(await call("/api/login", "POST", { key }));
    } catch (err) {
      set(err.message);
    }
  }
  return (
    <dialog ref={ref} onClose={close}>
      <form onSubmit={submit}>
        <h2>관리자 로그인</h2>
        <div className="dlg">
          <table className="form">
            <tbody>
              <tr>
                <th>
                  <label htmlFor="key">관리자 키</label>
                </th>
                <td>
                  <input
                    id="key"
                    name="key"
                    type="password"
                    required
                    autoFocus
                    autoComplete="current-password"
                  />
                </td>
              </tr>
            </tbody>
          </table>
          <p className="msg err" role="alert">
            {msg}
          </p>
          <ul className="notes">
            <li>운전 방식, 지시, 목표값, 출입 일정 변경 시 로그인 필요</li>
            <li>로그인 8시간 뒤 자동 로그아웃</li>
          </ul>
          <div className="btns">
            <button className="pri">로그인</button>
            <button type="button" onClick={() => ref.current.close()}>
              취소
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

/* ---- 현황 요약 ---- */
const planName = (d) =>
  d.control.mode === "auto"
    ? "자동 운전 계획"
    : d.control.commands.length
      ? "수동 지시 반영"
      : "자동 운전 계획 (미적용)";
const ahead = (rows, h, now) =>
  rows?.find((r) => r.time >= now + h * HOUR - 5 * MIN);
const range = (r) => (r ? `예측 범위 ${fix(r.lo)}~${fix(r.hi)}` : "예측 불가");
function Summary({ d }) {
  const now = d.now,
    c = d.current,
    seg = d.fan.at(-1),
    o = d.weather.obs.at(-1);
  const old = late(c.time, now),
    fanOld = late(d.servoTime, now),
    comOld = late(d.common.time, now);
  const over = c.value > d.control.target;
  const h1 = ahead(d.model.hold?.forecast, 1, now),
    p1 = ahead(d.model.plan?.forecast, 1, now);
  const cells = [
    [
      "배수펌프실 라돈",
      <>
        <strong className={old ? "old" : over ? "over" : ""}>
          {fix(c.value)}
        </strong>{" "}
        Bq/㎥
      </>,
      old
        ? "수신 지연, 최종 " + mdhm(c.time)
        : over
          ? "목표값 초과, 4시간 평균"
          : "목표값 이하, 4시간 평균",
      old,
    ],
    [
      "환풍기",
      <strong className={fanOld ? "old" : ""}>
        {!seg || fanOld ? "확인 불가" : seg.on ? "운전" : "정지"}
      </strong>,
      !seg
        ? "자료 없음"
        : fanOld
          ? `수신 지연, 최종 ${mdhm(d.servoTime)} ${seg.on ? "운전" : "정지"}`
          : `램프 1 ${seg.on ? "점등" : "소등"}, ${mdhm(seg.start)}부터`,
      fanOld,
    ],
    [
      "1시간 뒤 ① 현재 상태 유지",
      <>
        <strong>{fix(h1?.value)}</strong> Bq/㎥
      </>,
      range(h1),
    ],
    [
      `1시간 뒤 ② ${planName(d)}`,
      <>
        <strong>{fix(p1?.value)}</strong> Bq/㎥
      </>,
      range(p1),
    ],
    [
      "공용 구역 라돈",
      <>
        <strong>{comOld ? "-" : fix(d.common.value)}</strong> Bq/㎥
      </>,
      comOld ? "미수신, 최종 " + mdhm(d.common.time) : "4시간 평균",
    ],
    [
      "배수펌프실 온·습도",
      <>
        <strong className={old ? "old" : ""}>{fix(c.temp, 1)}</strong> ℃{" "}
        <strong className={old ? "old" : ""}>{fix(c.humidity)}</strong> %
      </>,
      `기압 ${fix(c.pressure, 1)} hPa`,
    ],
    [
      "외기 (서울 관측소)",
      <>
        <strong>{fix(o?.temp, 1)}</strong> ℃ <strong>{fix(o?.humidity)}</strong>{" "}
        %
      </>,
      o ? `${hm(o.time)} 관측, 강수 ${fix(o.rain, 1)} ㎜` : "관측 자료 없음",
    ],
  ];
  return (
    <dl className="summary">
      {cells.map(([k, v, s, bad]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            {v}
            <small className={bad ? "err" : ""}>{s}</small>
          </dd>
        </div>
      ))}
    </dl>
  );
}
function Ahead({ d }) {
  const rows = [
    ["① 현재 상태 유지", d.model.hold?.forecast],
    ["② " + planName(d), d.model.plan?.forecast],
  ];
  if (d.model.error) return null;
  return (
    <div className="scroll">
      <table className="grid center ahead">
        <thead>
          <tr>
            <th>예측 (Bq/㎥)</th>
            {rows.map(([k]) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[1, 2, 3].map((h) => (
            <tr key={h}>
              <th>
                {h}시간 뒤 ({hm(d.now + h * HOUR)})
              </th>
              {rows.map(([k, list]) => {
                const r = ahead(list, h, d.now);
                return (
                  <td key={k}>
                    <b className={r?.value > d.control.target ? "over" : ""}>
                      {fix(r?.value)}
                    </b>{" "}
                    {r && `(${fix(r.lo)}~${fix(r.hi)})`}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---- 조회 조건 + 그래프 ---- */
function Graph({ d, view, setView, fail }) {
  const [form, set] = useState({
    kind: "now",
    date: ymd(Date.now() - DAY),
    past: 24,
    next: 12,
    days: 1,
  });
  const [busy, wait] = useState(false);
  const now = d.now;
  async function submit(e) {
    e.preventDefault();
    if (form.kind === "now")
      return setView({ kind: "now", past: form.past, next: form.next });
    wait(true);
    try {
      const h = await call(
        `/api/history?date=${form.date}&days=${form.days}&step=600`,
      );
      setView({ kind: "past", ...h, date: form.date, days: form.days });
      fail("");
    } catch (err) {
      fail(err.message);
    } finally {
      wait(false);
    }
  }
  const pick = (k) => (e) =>
    set({
      ...form,
      [k]:
        k === "date" || k === "kind" ? e.target.value : Number(e.target.value),
    });
  const past = view.kind === "past";
  const m = d.model,
    label = planName(d);
  return (
    <>
      <form className="cond" onSubmit={submit}>
        <fieldset>
          <legend>조회 구분</legend>
          <label>
            <input
              type="radio"
              name="kind"
              value="now"
              checked={form.kind === "now"}
              onChange={pick("kind")}
            />{" "}
            현재·예측
          </label>
          <label>
            <input
              type="radio"
              name="kind"
              value="past"
              checked={form.kind === "past"}
              onChange={pick("kind")}
            />{" "}
            과거 일자
          </label>
        </fieldset>
        {form.kind === "now" ? (
          <>
            <label>
              <span>과거 구간</span>
              <select value={form.past} onChange={pick("past")}>
                {[6, 12, 24, 48].map((h) => (
                  <option key={h} value={h}>
                    {h}시간
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>예측 구간</span>
              <select value={form.next} onChange={pick("next")}>
                {[3, 6, 12, 24].map((h) => (
                  <option key={h} value={h}>
                    {h}시간
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              <span>시작 일자</span>
              <input
                type="date"
                required
                min={FIRST}
                max={ymd(Date.now())}
                value={form.date}
                onChange={pick("date")}
              />
            </label>
            <label>
              <span>조회 일수</span>
              <select value={form.days} onChange={pick("days")}>
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    {n}일
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <button className="pri" disabled={busy}>
          조회
        </button>
      </form>
      <Legend
        items={[
          ["line", color.radon, "배수펌프실 측정"],
          ["line", color.common, "공용 구역 측정"],
          ...(past
            ? []
            : [
                ["dash", color.hold, "① 현재 상태 유지 예측"],
                [
                  "line",
                  color.plan,
                  `② ${label.replace(" (미적용)", "")} 예측`,
                ],
                ["band", "#464C53", "예측 범위"],
              ]),
          ["box", color.on, "운전"],
          ["box", "#FFFFFF", "정지"],
        ]}
      />
      {busy ? (
        <p className="empty loading">조회 중</p>
      ) : past ? (
        <RadonChart
          t0={view.start}
          t1={view.end}
          radon={view.rows}
          common={view.rows.map((r) => ({ time: r.time, value: r.common }))}
          target={d.control.target}
          fan={view.fan}
        />
      ) : (
        <RadonChart
          t0={now - view.past * HOUR}
          t1={now + view.next * HOUR}
          now={now}
          radon={d.list}
          common={d.commonList}
          target={d.control.target}
          hold={m.hold?.forecast}
          plan={m.plan?.forecast}
          fan={d.fan}
          holdFan={m.hold && [{ start: now, end: now + DAY, on: m.hold.on }]}
          planFan={m.plan?.fan}
          entries={m.windows}
          reliable={d.reliableHours}
          planLabel={label}
        />
      )}
      {!past && <Ahead d={d} />}
      <ul className="notes">
        {m.error && !past && <li className="err">예측 중단: {m.error}</li>}
        {!past && (
          <li>
            예측 범위: 과거 예측 오차와 환기량 추정 범위를 합한 값. 3시간 이후는
            정확도가 낮아 참고용
          </li>
        )}
        {!past && (
          <li>
            기록된 정지 시간은 최장 약 1시간. 더 긴 정지 구간의 예측은 실측으로
            확인되지 않음
          </li>
        )}
        {!past && late(d.common.time, now, DAY / MIN) && (
          <li>
            공용 구역 라돈: {mdhm(d.common.time)} 이후 미수신. 이전 자료는 과거
            일자로 조회
          </li>
        )}
        {past && !view.rows.some((r) => r.common != null) && (
          <li>공용 구역 라돈: 해당 기간 자료 없음</li>
        )}
        {past &&
          view.rows.some((r) => r.common != null) &&
          view.start < Date.UTC(2026, 11, 4) && (
            <li>
              공용 구역 라돈: 장치 시계 미동기 구간은 복원한 시각 (오차 주간
              5분, 야간 최대 48분)
            </li>
          )}
        <li>
          148 Bq/㎥: 다중이용시설 실내 라돈 권고기준. 관리 목표값의 기본값으로
          사용
        </li>
      </ul>
    </>
  );
}

/* ---- 기상 ---- */
function Weather({ d, past = 24, next = 12, table = true }) {
  const now = d.now,
    w = d.weather;
  const next12 = w.fc.filter((f) => f.time > now).slice(0, 12);
  return (
    <>
      <Legend
        items={[
          ["line", color.radon, "기온 (관측)"],
          ...(w.fc.length ? [["dash", color.radon, "기온 (예보)"]] : []),
          ["box", "#0B78CB", "강수량 (관측)"],
          ...(w.fc.length
            ? [["box", "#FFFFFF", "강수량 (예보)", "#0B78CB"]]
            : []),
        ]}
      />
      <WeatherChart
        t0={now - past * HOUR}
        t1={now + next * HOUR}
        now={now}
        obs={w.obs}
        fc={w.fc}
      />
      {table &&
        (next12.length ? (
          <div className="scroll">
            <table className="grid center">
              <thead>
                <tr>
                  <th>예보 시각</th>
                  {next12.map((f) => (
                    <th key={f.time}>{hm(f.time)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[
                  ["날씨", (f) => f.sky],
                  ["기온 ℃", (f) => fix(f.temp)],
                  ["습도 %", (f) => fix(f.humidity)],
                  ["풍속 ㎧", (f) => fix(f.wind, 1)],
                  ["강수량 ㎜", (f) => fix(f.rain, 1)],
                  ["강수확률 %", (f) => fix(f.pop)],
                ].map(([k, v]) => (
                  <tr key={k}>
                    <th>{k}</th>
                    {next12.map((f) => (
                      <td key={f.time}>{v(f)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">예보 미연동</p>
        ))}
      <ul className="notes">
        <li>
          관측: 기상청 서울(108){" "}
          {w.obs.length ? mdhm(w.obs.at(-1).time) : "자료 없음"}
          {next12.length > 0 &&
            ` / 예보: 기상청 단기예보 ${mdhm(w.issued)} 발표, 서울 중구 격자 (60, 127)`}
        </li>
        <li>기상 자료는 참고용이며 라돈 예측에는 사용하지 않음</li>
      </ul>
    </>
  );
}
function ObsTable({ d }) {
  return (
    <div className="scroll tall">
      <table className="grid num">
        <thead>
          <tr>
            {[
              "관측 시각",
              "기온 ℃",
              "습도 %",
              "해면기압 hPa",
              "풍속 ㎧",
              "강수량 ㎜",
            ].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {d.weather.obs
            .slice()
            .reverse()
            .map((o) => (
              <tr key={o.time}>
                <td className="c">{mdhm(o.time)}</td>
                <td>{fix(o.temp, 1)}</td>
                <td>{fix(o.humidity)}</td>
                <td>{fix(o.pressure, 1)}</td>
                <td>{fix(o.wind, 1)}</td>
                <td>{fix(o.rain, 1)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---- 운전 제어 ---- */
const RESULT = {
  pressed: "단추 누름",
  already: "이미 해당 상태",
  dry_run: "시험 동작 (누르지 않음)",
  refused: "거부",
  failed: "실패",
};
function Board({ board, now }) {
  const a = board?.ack;
  if (!board?.link)
    return <span className="st wait">조작 승인 전, 미연동</span>;
  if (!a) return <span className="st wait">현장 서보 연동 전</span>;
  const live = board.polled && now - board.polled < 5 * MIN;
  return (
    <>
      <span className={"st " + (live ? "good" : "bad")}>
        {live ? "연결" : "응답 없음"}
      </span>
      <span className="sub">
        {RESULT[a.result]}, {mdhm(a.at_ms)}
      </span>
    </>
  );
}
function Control({ d, admin }) {
  const c = d.control,
    now = d.now,
    plan = d.model.plan;
  const [mode, setMode] = useState(c.mode),
    [state, setState] = useState("on"),
    [minutes, setMinutes] = useState(60),
    [set, change] = useState(null),
    [msg, say] = useState(null),
    [busy, wait] = useState(false);
  useEffect(() => setMode(c.mode), [c.mode, c.revision]);
  const values = set || {
    target: c.target,
    margin: c.margin,
    minRun: c.minRun,
    minOff: c.minOff,
  };
  const active =
    c.commands.find((x) => x.start <= now && now < x.end) || c.commands[0];
  const seg = d.fan.at(-1);
  const fanOld = late(d.servoTime, now);
  const act = (at, job) =>
    admin.need(async () => {
      wait(true);
      try {
        await job();
        await admin.reload();
        if (at === "base") change(null);
        say({ at, ok: true, text: "저장 완료 " + hm(Date.now()) });
      } catch (e) {
        if (e.status === 401) admin.expired();
        if (e.status === 409) admin.reload();
        say({ at, text: "저장 실패: " + e.message });
      } finally {
        wait(false);
      }
    });
  const base = {
    target: c.target,
    margin: c.margin,
    minRun: c.minRun,
    minOff: c.minOff,
  };
  const put = (at, over) =>
    act(at, () =>
      call("/api/control", "PUT", {
        mode: c.mode,
        ...base,
        revision: c.revision,
        ...over,
      }),
    );
  const order = () => {
    const text = `${state === "on" ? "운전" : "정지"} ${span(minutes * MIN)} (${hm(Date.now() + minutes * MIN)}까지)`;
    const over = state === "off" && d.current.value > c.target;
    if (
      over &&
      !confirm(
        `${text}\n현재 라돈 ${fix(d.current.value)} Bq/㎥, 목표값 초과. 저장하시겠습니까?`,
      )
    )
      return;
    act("order", () =>
      call("/api/control/commands", "POST", { state, minutes }),
    );
  };
  const Note = ({ at }) =>
    msg?.at === at ? (
      <span className={"msg " + (msg.ok ? "ok" : "err")} role="status">
        {msg.text}
      </span>
    ) : null;
  const field = (k, label, unit, props) => (
    <tr>
      <th>
        <label htmlFor={k}>{label}</label>
      </th>
      <td>
        <input
          id={k}
          type="number"
          required
          onFocus={(e) => e.target.select()}
          value={values[k]}
          onChange={(e) =>
            change({
              ...values,
              [k]: e.target.value === "" ? "" : Number(e.target.value),
            })
          }
          {...props}
        />{" "}
        {unit}
      </td>
    </tr>
  );
  return (
    <div className="ctl">
      {!d.board?.link && (
        <p className="notice">
          현장 설비 조작 승인 전: 화면에서만 동작하며 실제 환풍기는 움직이지
          않음
        </p>
      )}
      <table className="form">
        <tbody>
          <tr>
            <th>환풍기 상태</th>
            <td>
              {fanOld ? (
                <>
                  <span className="st none">확인 불가</span>
                  <span className="sub err">
                    수신 지연, 최종 {mdhm(d.servoTime)}
                  </span>
                </>
              ) : (
                <>
                  <State on={seg?.on} />{" "}
                  {seg && <span className="sub">{mdhm(seg.start)}부터</span>}
                </>
              )}
            </td>
          </tr>
          <tr>
            <th>현장 서보</th>
            <td>
              <Board board={d.board} now={now} />
            </td>
          </tr>
          <tr>
            <th>운전 방식</th>
            <td>
              <div className="seg" role="radiogroup" aria-label="운전 방식">
                {[
                  ["manual", "수동"],
                  ["auto", "자동"],
                ].map(([k, t]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={mode === k}
                    disabled={busy}
                    onClick={() => setMode(k)}
                  >
                    {t}
                  </button>
                ))}
              </div>
              {mode !== c.mode && (
                <button
                  className="pri"
                  disabled={busy}
                  onClick={() => put("mode", { mode })}
                >
                  저장
                </button>
              )}
              <div className="sub">
                적용 중: {c.mode === "auto" ? "자동" : "수동"}
                {!c.revision && " (기본값)"} <Note at="mode" />
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      {mode === "manual" ? (
        <>
          <h3>수동 지시</h3>
          <table className="form">
            <tbody>
              <tr>
                <th>지시</th>
                <td>
                  <div className="seg" role="radiogroup" aria-label="수동 지시">
                    {[
                      ["on", "운전"],
                      ["off", "정지"],
                    ].map(([k, t]) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={state === k}
                        onClick={() => setState(k)}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
              <tr>
                <th>
                  <label htmlFor="minutes">지속 시간</label>
                </th>
                <td>
                  <select
                    id="minutes"
                    value={minutes}
                    onChange={(e) => setMinutes(Number(e.target.value))}
                  >
                    {[30, 60, 120, 180, 240, 360, 720].map((m) => (
                      <option key={m} value={m}>
                        {span(m * MIN)}
                      </option>
                    ))}
                  </select>{" "}
                  <button
                    className="pri"
                    disabled={busy}
                    onClick={() => admin.need(order)}
                  >
                    저장
                  </button>{" "}
                  <Note at="order" />
                </td>
              </tr>
              <tr>
                <th>현재 지시</th>
                <td>
                  {active ? (
                    <>
                      {active.on ? "운전" : "정지"}, {mdhm(active.end)}까지{" "}
                      <button
                        disabled={busy}
                        onClick={() =>
                          act("order", () =>
                            call(
                              "/api/control/commands/" + active.id,
                              "DELETE",
                            ),
                          )
                        }
                      >
                        해제
                      </button>
                    </>
                  ) : (
                    "없음"
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        </>
      ) : (
        <>
          <h3>자동 운전 계획 (24시간)</h3>
          {plan ? (
            <>
              <table className="grid">
                <thead>
                  <tr>
                    <th>운전 구간</th>
                    <th>사유</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.runs.map((r) => (
                    <tr key={r.start}>
                      <td className="c nowrap">
                        {mdhm(r.start)}
                        <br />~{" "}
                        {md(r.end) === md(r.start) ? hm(r.end) : mdhm(r.end)}
                      </td>
                      <td>{r.reason}</td>
                    </tr>
                  ))}
                  {!plan.runs.length && (
                    <tr>
                      <td colSpan="2" className="empty">
                        {d.model.windows.length
                          ? "운전 없음"
                          : "출입 일정이 없어 24시간 정지"}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              <ul className="notes">
                {plan.runs.length > 0 && (
                  <li>
                    운전 {span((plan.hours ?? 0) * HOUR)}, 기동{" "}
                    {plan.starts ?? 0}회, 출입 {d.model.windows.length}건
                  </li>
                )}
                {!plan.feasible &&
                  d.model.windows
                    .filter((w) => w.peak > c.target + 0.5)
                    .map((w) => (
                      <li className="err" key={w.start}>
                        {mdhm(w.start)} 출입: 목표값 초과 예상 (최고{" "}
                        {fix(w.peak)} Bq/㎥)
                      </li>
                    ))}
              </ul>
            </>
          ) : (
            <p className="empty">예측 중단: {d.model.error}</p>
          )}
        </>
      )}

      <h3>운전 기준</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          put("base", values);
        }}
      >
        <table className="form">
          <tbody>
            {field("target", "관리 목표값", "Bq/㎥", {
              min: 20,
              max: 1000,
              step: 1,
            })}
            {field("margin", "목표 여유", "Bq/㎥", {
              min: 0,
              max: Math.floor((values.target || 40) / 2),
              step: 1,
            })}
            {field("minRun", "최소 운전", "분", {
              min: 10,
              max: 720,
              step: 10,
            })}
            {field("minOff", "최소 정지", "분", {
              min: 10,
              max: 720,
              step: 10,
            })}
          </tbody>
        </table>
        <div className="btns">
          <button className="pri" disabled={busy || (!set && c.revision > 0)}>
            저장
          </button>
          <button type="button" disabled={!set} onClick={() => change(null)}>
            취소
          </button>
        </div>
      </form>
      <p className="center">
        <Note at="base" />
      </p>
      <ul className="notes">
        <li>
          계획 기준: 관리 목표값에서 목표 여유를 뺀 {c.target - c.margin} Bq/㎥
          이하
        </li>
        <li>최종 변경: {full(c.updatedAt)}</li>
        {!admin.on && <li>변경 시 관리자 로그인 필요</li>}
      </ul>
    </div>
  );
}

/* ---- 출입 일정 ---- */
/* 시연용: 8시간 뒤 1시간 출입을 입력란에 채운다. 저장을 눌러야 등록된다. */
const example = () => {
  const t = Math.ceil((Date.now() + 8 * HOUR) / HOUR) * HOUR;
  return {
    name: "점검 1조 (예시)",
    start: hm(t),
    end: hm(t + HOUR),
    days: [new Date(t + KST).getUTCDay()],
  };
};
function Entries({ d, admin }) {
  const [names, setNames] = useState(null),
    [edit, setEdit] = useState(null),
    [msg, say] = useState(null),
    [busy, wait] = useState(false);
  useEffect(() => {
    if (!admin.on) return setNames(null);
    call("/api/schedules")
      .then((r) => setNames(r.schedules))
      .catch((e) => say({ text: e.message }));
  }, [admin.on, d.now]);
  const list = names || d.control.entries;
  const act = (method, item, body) =>
    admin.need(async () => {
      wait(true);
      try {
        let row = item;
        if (item && item.revision == null)
          row =
            (await call("/api/schedules")).schedules.find(
              (s) => s.id === item.id,
            ) || item;
        const path = row
          ? `/${row.id}${method === "PATCH" ? "/toggle" : ""}?revision=${row.revision}`
          : "";
        const r = await call("/api/schedules" + path, method, body);
        setNames(r.schedules);
        setEdit(null);
        await admin.reload();
        say({ ok: true, text: "저장 완료 " + hm(Date.now()) });
      } catch (e) {
        if (e.status === 401) admin.expired();
        if (e.status === 409) {
          setEdit(null);
          admin.reload();
        }
        say({ text: "저장 실패: " + e.message });
      } finally {
        wait(false);
      }
    });
  function submit(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      name: f.get("name").trim(),
      start: f.get("start"),
      end: f.get("end"),
      days: f.getAll("day").map(Number),
      enabled: edit.enabled ?? true,
    };
    if (!body.name || !body.days.length || body.start === body.end)
      return say({ text: "작업자, 요일, 서로 다른 시작·종료 시각 입력 필요" });
    if (
      body.end < body.start &&
      !confirm(
        `종료 시각이 시작 시각보다 빠름.\n${body.start} ~ 다음 날 ${body.end} 일정으로 저장하시겠습니까?`,
      )
    )
      return;
    act(edit.id ? "PUT" : "POST", edit.id ? edit : null, body);
  }
  const open = (row) =>
    admin.need(async () => {
      let r = row;
      if (row.id && row.name == null)
        r =
          (await call("/api/schedules")).schedules.find(
            (s) => s.id === row.id,
          ) || row;
      setEdit(r);
      say(null);
    });
  return (
    <Section
      title="출입 일정"
      id="sec-entry"
      right={
        <>
          {admin.on && (
            <button disabled={busy} onClick={() => setEdit(example())}>
              예시 입력
            </button>
          )}
          <button disabled={busy} onClick={() => open({})}>
            등록
          </button>
        </>
      }
    >
      {edit && (
        <form
          className="edit"
          onSubmit={submit}
          key={(edit.id || "new") + (edit.start || "")}
        >
          <table className="form">
            <tbody>
              <tr>
                <th>
                  <label htmlFor="e-name">작업자</label>
                </th>
                <td>
                  <input
                    id="e-name"
                    name="name"
                    maxLength="60"
                    required
                    defaultValue={edit.name}
                    autoFocus
                  />
                </td>
              </tr>
              <tr>
                <th>출입 시각</th>
                <td>
                  <input
                    aria-label="시작 시각"
                    name="start"
                    type="time"
                    required
                    defaultValue={edit.start || "09:00"}
                  />{" "}
                  ~{" "}
                  <input
                    aria-label="종료 시각"
                    name="end"
                    type="time"
                    required
                    defaultValue={edit.end || "10:00"}
                  />
                </td>
              </tr>
              <tr>
                <th>요일</th>
                <td className="days">
                  {week.map((w, i) => (
                    <label key={w}>
                      <input
                        type="checkbox"
                        name="day"
                        value={i}
                        defaultChecked={
                          edit.days ? edit.days.includes(i) : i > 0 && i < 6
                        }
                      />{" "}
                      {w}
                    </label>
                  ))}
                </td>
              </tr>
            </tbody>
          </table>
          <div className="btns">
            <button className="pri" disabled={busy}>
              저장
            </button>
            <button type="button" onClick={() => setEdit(null)}>
              취소
            </button>
          </div>
        </form>
      )}
      <div className="scroll">
        <table className="grid center">
          <thead>
            <tr>
              <th>번호</th>
              <th>작업자</th>
              <th>출입 시각</th>
              <th>요일</th>
              <th>사용</th>
              <th>관리</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s, i) => (
              <tr key={s.id} className={s.enabled ? "" : "dim"}>
                <td>{i + 1}</td>
                <td className="name">{s.name ?? "비공개"}</td>
                <td className="nowrap">
                  {s.start} ~ {s.end < s.start && "다음 날 "}
                  {s.end}
                </td>
                <td className="nowrap">
                  {s.days.length === 7
                    ? "매일"
                    : s.days.map((x) => week[x]).join(" ")}
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={i + 1 + "번 일정 사용"}
                    checked={s.enabled}
                    disabled={busy}
                    onChange={() => act("PATCH", s)}
                  />
                </td>
                <td className="nowrap">
                  <button disabled={busy} onClick={() => open(s)}>
                    수정
                  </button>{" "}
                  <button
                    disabled={busy}
                    onClick={() =>
                      admin.need(
                        () =>
                          confirm(`${s.start}~${s.end} 일정 삭제`) &&
                          act("DELETE", s),
                      )
                    }
                  >
                    삭제
                  </button>
                </td>
              </tr>
            ))}
            {!list.length && (
              <tr>
                <td colSpan="6" className="empty">
                  등록된 일정 없음
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className={"msg " + (msg?.ok ? "ok" : "err")} role="status">
        {msg?.text}
      </p>
      <ul className="notes">
        <li>
          자동 운전 계획은 사용 중인 일정의 출입 시각에 목표값 이하가 되도록
          산출. 작업자명은 관리자만 조회
        </li>
      </ul>
    </Section>
  );
}

/* ---- 운전 이력 ---- */
function Runs({ d, limit }) {
  const runs = [];
  d.fan.forEach((s, i) => {
    if (s.on)
      runs.push({
        ...s,
        live: i === d.fan.length - 1,
        off:
          d.fan[i + 1] && i + 1 < d.fan.length - 1
            ? d.fan[i + 1].end - d.fan[i + 1].start
            : null,
      });
  });
  runs.reverse();
  return (
    <Section
      title="운전 이력"
      right={
        limit ? (
          <a className="more" href="#runs">
            더 보기
          </a>
        ) : (
          <span className="sub">
            최근 8일. 근거: 집수정 배기 송풍기 조작반의 배기팬 운전 램프 (램프
            1)
          </span>
        )
      }
    >
      <div className={"scroll" + (limit ? "" : " tall")}>
        <table className="grid center">
          <thead>
            <tr>
              {!limit && <th>번호</th>}
              <th>기동</th>
              <th>정지</th>
              <th>운전 시간</th>
              {!limit && <th>이후 정지 시간</th>}
            </tr>
          </thead>
          <tbody>
            {(limit ? runs.slice(0, 8) : runs).map((r, i) => (
              <tr key={r.start}>
                {!limit && <td>{runs.length - i}</td>}
                <td>{mdhm(r.start)}</td>
                <td>
                  {!r.live ? (
                    mdhm(r.end)
                  ) : late(d.servoTime, d.now) ? (
                    <span className="st none">확인 불가</span>
                  ) : (
                    <span className="st on">운전 중</span>
                  )}
                </td>
                <td>{span(r.end - r.start)}</td>
                {!limit && <td>{r.off ? span(r.off) : "-"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
function DayRuns({ d }) {
  const rows = [];
  const today = Math.floor((d.now + KST) / DAY) * DAY - KST;
  for (let i = 0; i < 7; i++) {
    const a = today - i * DAY,
      b = Math.min(a + DAY, d.servoTime ?? d.now);
    let on = 0,
      n = 0;
    for (const s of d.fan)
      if (s.on && s.end > a && s.start < b) {
        on += Math.min(b, s.end) - Math.max(a, s.start);
        if (s.start >= a) n++;
      }
    rows.push({ a, on, n, rate: (on / (b - a)) * 100 });
  }
  return (
    <Section title="일자별 운전 현황">
      <div className="scroll">
        <table className="grid center">
          <thead>
            <tr>
              {["일자", "운전 시간", "기동 횟수", "운전 비율"].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.a}>
                <td>
                  {ymd(r.a)} ({wday(r.a)})
                </td>
                <td>{span(r.on)}</td>
                <td>{r.n}회</td>
                <td>{fix(r.rate, 1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
function Changes({ d, admin }) {
  const [rows, set] = useState(null);
  useEffect(() => {
    if (!admin.on) return set(null);
    call("/api/control/log")
      .then((r) => set(r.log))
      .catch(() => set([]));
  }, [admin.on, d.control.revision, d.now]);
  return (
    <Section title="변경 이력">
      {rows ? (
        <div className="scroll mid">
          <table className="grid">
            <thead>
              <tr>
                <th>변경 시각</th>
                <th>구분</th>
                <th>내용</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="c nowrap">{full(r.time)}</td>
                  <td className="c nowrap">{r.action}</td>
                  <td>{r.detail}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan="3" className="empty">
                    변경 이력 없음
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">관리자 로그인 후 조회</p>
      )}
    </Section>
  );
}

/* ---- 측정 자료 ---- */
function DataTable({ d }) {
  const [form, set] = useState({ date: ymd(d.now), days: 1, step: 600 });
  const [res, put] = useState(null),
    [msg, say] = useState(""),
    [busy, wait] = useState(false);
  const load = useCallback(async (f) => {
    wait(true);
    try {
      put({
        ...(await call(
          `/api/history?date=${f.date}&days=${f.days}&step=${f.step}`,
        )),
        form: f,
      });
      say("");
    } catch (e) {
      say("조회 실패: " + e.message);
    } finally {
      wait(false);
    }
  }, []);
  useEffect(() => {
    load(form);
  }, []);
  const rows = useMemo(() => (res ? res.rows.slice().reverse() : []), [res]);
  const fan = (v) => (v == null ? "" : v ? "운전" : "정지");
  function csv() {
    const cell = (v, n) => (v == null ? "" : v.toFixed(n));
    const text =
      "﻿시각(KST),배수펌프실 라돈 4시간 평균(Bq/㎥),공용 구역 라돈 4시간 평균(Bq/㎥),온도(℃),습도(%),기압(hPa),환풍기(램프 1)\r\n" +
      res.rows
        .map((r) =>
          [
            full(r.time),
            cell(r.value, 1),
            cell(r.common, 1),
            cell(r.temp, 2),
            cell(r.humidity, 2),
            cell(r.pressure, 2),
            fan(r.fan),
          ].join(","),
        )
        .join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([text], { type: "text/csv;charset=utf-8" }),
    );
    a.download = `라돈_측정자료_${res.form.date}_${res.form.days}일.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return (
    <Section
      title="측정 자료"
      right={
        <>
          <span className="sub">
            {res ? `총 ${rows.length.toLocaleString()}건` : ""}
          </span>
          <button disabled={!res || busy} onClick={csv}>
            CSV 저장
          </button>
        </>
      }
    >
      <form
        className="cond"
        onSubmit={(e) => {
          e.preventDefault();
          load(form);
        }}
      >
        <label>
          <span>시작 일자</span>
          <input
            type="date"
            required
            min={FIRST}
            max={ymd(Date.now())}
            value={form.date}
            onChange={(e) => set({ ...form, date: e.target.value })}
          />
        </label>
        <label>
          <span>조회 일수</span>
          <select
            value={form.days}
            onChange={(e) => set({ ...form, days: Number(e.target.value) })}
          >
            {[1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n}일
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>자료 간격</span>
          <select
            value={form.step}
            onChange={(e) => set({ ...form, step: Number(e.target.value) })}
          >
            <option value="60">1분</option>
            <option value="600">10분</option>
            <option value="3600">1시간</option>
          </select>
        </label>
        <button className="pri" disabled={busy}>
          조회
        </button>
        <span className="msg err" role="status">
          {msg}
        </span>
      </form>
      <div className="scroll tall">
        <table className="grid num">
          <thead>
            <tr>
              <th>측정 시각</th>
              <th>배수펌프실 라돈 Bq/㎥</th>
              <th>공용 구역 라돈 Bq/㎥</th>
              <th>온도 ℃</th>
              <th>습도 %</th>
              <th>기압 hPa</th>
              <th>환풍기</th>
            </tr>
          </thead>
          <tbody>
            {busy && (
              <tr>
                <td colSpan="7" className="empty">
                  조회 중
                </td>
              </tr>
            )}
            {(busy ? [] : rows.slice(0, 1500)).map((r) => (
              <tr key={r.time}>
                <td className="c nowrap">{full(r.time).slice(0, 16)}</td>
                <td className={r.value > d.control.target ? "over" : ""}>
                  {fix(r.value)}
                </td>
                <td>{fix(r.common)}</td>
                <td>{fix(r.temp, 1)}</td>
                <td>{fix(r.humidity, 1)}</td>
                <td>{fix(r.pressure, 1)}</td>
                <td className="c">{fan(r.fan) || "-"}</td>
              </tr>
            ))}
            {res && !busy && !rows.length && (
              <tr>
                <td colSpan="7" className="empty">
                  자료 없음
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <ul className="notes">
        <li>라돈 값은 센서의 4시간 이동평균. 붉은 값은 관리 목표값 초과</li>
        {rows.length > 1500 && (
          <li>화면에는 최근 1,500건만 표시. 전체 자료는 CSV 저장 이용</li>
        )}
      </ul>
    </Section>
  );
}

/* ---- 시스템 ---- */
function Devices({ d }) {
  const info = {
    radon: ["라돈 측정 1호기", "배수펌프실"],
    servo: ["환풍기 감시 장치", "배수펌프실 조작반"],
    radon2: ["라돈 측정 2호기", "역사 공용 구역"],
  };
  return (
    <Section title="장치 현황">
      <div className="scroll">
        <table className="grid center">
          <thead>
            <tr>
              {[
                "장치",
                "설치 위치",
                "상태",
                "최종 수신",
                "누적 자료",
                "펌웨어",
                "전원 V",
                "기판 온도 ℃",
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.boards
              .filter((b) => info[b.board])
              .map((b) => (
                <tr key={b.board}>
                  <td>
                    {info[b.board][0]} ({b.board})
                  </td>
                  <td>{info[b.board][1]}</td>
                  <td>
                    {late(b.received, d.now) ? (
                      <span className="st bad">미수신</span>
                    ) : (
                      <span className="st good">수신</span>
                    )}
                  </td>
                  <td className="nowrap">{full(b.received)}</td>
                  <td>{b.records.toLocaleString()}건</td>
                  <td>{b.fw}</td>
                  <td>{fix(b.rail, 2)}</td>
                  <td>{fix(b.temp, 1)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
function Model({ d }) {
  const info = d.modelInfo,
    t = info.test;
  const r2 = (v) => (v == null ? "-" : v < 0 ? "0 미만" : v.toFixed(2));
  const rows = [
    [
      "방식",
      "물질수지식 기반 예측. 4시간 평균 측정값에서 시간별 농도를 복원한 뒤 라돈 유입량과 환풍기 환기량으로 이후 농도를 계산" +
        (info.network
          ? ". 유입량은 외기 조건과 시각을 입력으로 하는 소형 신경망으로 보정"
          : ""),
    ],
    ["입력", "배수펌프실 라돈, 환풍기 운전 기록, 이후 운전 계획"],
    [
      "기상 자료",
      "참고용 표시. 기온, 기압, 습도를 입력에 더한 시험에서 정확도가 나아지지 않아 예측에는 사용하지 않음",
    ],
    [
      "환풍기 환기량",
      `시간당 약 ${fix(info.fan[0], 2)}회 추가 환기 (추정 범위 ${info.fan[1]}~${info.fan[2]})`,
    ],
    [
      "운전 계획",
      "출입 중 측정값과 실내 농도의 예측이 목표값에서 목표 여유를 뺀 값 이하가 되도록 하면서 운전 시간이 짧은 구간을 탐색",
    ],
    ["예측 길이", `24시간. ${d.reliableHours}시간 이후는 참고용`],
    ["모델 버전", info.version],
  ];
  return (
    <>
      <Section title="예측 산출 기준">
        <table className="form wide">
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <th>{k}</th>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="예측 정확도">
        {t ? (
          <>
            <div className="scroll">
              <table className="grid center">
                <thead>
                  <tr>
                    <th>구분</th>
                    {[1, 2, 3, 4].map((h) => (
                      <th key={h}>{h}시간 뒤</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[
                    ["예측 모델, 결정계수 R²", (h) => r2(t.r2?.[h])],
                    [
                      "현재 값 유지 (비교 기준), 결정계수 R²",
                      (h) => r2(t.r2_same_as_now?.[h]),
                    ],
                    ["예측 모델, 평균 오차 Bq/㎥", (h) => fix(t.mae?.[h], 1)],
                    [
                      "현재 값 유지 (비교 기준), 평균 오차 Bq/㎥",
                      (h) => fix(t.mae_same_as_now?.[h], 1),
                    ],
                  ].map(([k, v]) => (
                    <tr key={k}>
                      <th>{k}</th>
                      {[1, 2, 3, 4].map((h) => (
                        <td key={h}>{v(h)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="notes">
              <li>
                평가 기간: {t.period}. 매일 그 이전 자료로만 상수를 맞춘 뒤 이후
                값을 예측하여 비교
              </li>
              <li>현재 사용하는 상수는 같은 방법으로 전체 자료에 맞춘 값</li>
              <li>
                결정계수 R²: 1에 가까울수록 정확, 0은 평균값으로 예측한 수준
              </li>
            </ul>
          </>
        ) : (
          <p className="empty">평가 자료 없음</p>
        )}
      </Section>
    </>
  );
}

/* ---- 전체 화면 ---- */
function App() {
  const [page, go] = useState(pageOf),
    [d, setData] = useState(null),
    [error, setError] = useState(""),
    [on, setOn] = useState(false),
    [login, setLogin] = useState(null),
    [view, setView] = useState({ kind: "now", past: 24, next: 12 }),
    [menu, openMenu] = useState(false);
  const onRef = useRef(false);
  onRef.current = on;
  const reload = useCallback(async () => {
    try {
      setData(await call("/api/data"));
      setError("");
    } catch (e) {
      setError("자료 수신 실패: " + e.message);
    }
  }, []);
  useEffect(() => {
    const check = () =>
      call("/api/session")
        .then((s) => setOn(s.admin))
        .catch(() => {});
    reload();
    check();
    const id = setInterval(() => {
      reload();
      check();
    }, 60000);
    const move = () => {
      go(pageOf());
      openMenu(false);
      window.scrollTo(0, 0);
    };
    addEventListener("hashchange", move);
    return () => {
      clearInterval(id);
      removeEventListener("hashchange", move);
    };
  }, []);
  const admin = {
    on,
    reload,
    expired: () => setOn(false),
    need: (job) => (onRef.current ? job() : setLogin({ job })),
  };
  const id = page.id;
  const delay = d && (d.stale || Date.now() - d.fetched > 4 * MIN);
  return (
    <>
      <a
        className="skip"
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          document.querySelector("main").focus();
        }}
      >
        본문 바로가기
      </a>
      <header>
        <a className="brand" href="#main">
          <img src={logo} alt="서울교통공사" width="126" height="30" />
          <span>배수펌프실 라돈 예측·환기 관리 시스템</span>
        </a>
        <div className="user">
          <Clock />
          {on ? (
            <>
              <b>관리자 로그인 중</b>
              <button
                onClick={() =>
                  call("/api/logout", "POST")
                    .then(() => setOn(false))
                    .catch((e) => setError("로그아웃 실패: " + e.message))
                }
              >
                로그아웃
              </button>
            </>
          ) : (
            <>
              <span>조회 사용자</span>
              <button onClick={() => setLogin({})}>로그인</button>
            </>
          )}
        </div>
      </header>
      <nav className="bar" aria-label="주 메뉴">
        <button
          className="burger"
          aria-expanded={menu}
          onClick={() => openMenu(!menu)}
        >
          전체 메뉴
        </button>
        {MENU.map(([g, items]) => (
          <a
            key={g}
            href={"#" + items[0][0]}
            aria-current={g === page.group ? "true" : undefined}
          >
            {g}
          </a>
        ))}
      </nav>
      <div className="body">
        <nav className={"side" + (menu ? " open" : "")} aria-label="세부 메뉴">
          {MENU.map(([g, items]) => (
            <div key={g}>
              <h2>{g}</h2>
              <ul>
                {items.map(([k, n]) => (
                  <li key={k}>
                    <a
                      href={"#" + k}
                      aria-current={k === id ? "page" : undefined}
                    >
                      {n}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <main tabIndex="-1">
          <div className="crumb">
            홈 &gt; {page.group} &gt; <b>{page.name}</b>
          </div>
          <div className="title">
            <h1>{page.name}</h1>
            <div className="right">
              {d && (
                <span className={"sub" + (delay ? " err" : "")}>
                  {delay ? "수신 지연, " : ""}조회 시각 {full(d.fetched)}
                </span>
              )}
              <button onClick={reload}>새로 고침</button>
            </div>
          </div>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          {!d ? (
            !error && <p className="empty loading first">조회 중</p>
          ) : (
            <>
              {id === "main" && (
                <>
                  <Summary d={d} />
                  <div className="split">
                    <div>
                      <Section title="라돈 농도와 환풍기 운전">
                        <Graph
                          d={d}
                          view={view}
                          setView={setView}
                          fail={setError}
                        />
                      </Section>
                      <Section
                        title={view.kind === "past" ? "기상 (현재)" : "기상"}
                      >
                        <Weather
                          d={d}
                          past={view.past ?? 24}
                          next={view.next ?? 12}
                        />
                      </Section>
                    </div>
                    <div>
                      <Section title="운전 제어">
                        <Control d={d} admin={admin} />
                      </Section>
                      <Runs d={d} limit />
                    </div>
                  </div>
                  <Entries d={d} admin={admin} />
                  <DataTable d={d} />
                </>
              )}
              {id === "weather" && (
                <>
                  <Section title="외기 기온과 강수량">
                    <Weather d={d} past={48} next={24} />
                  </Section>
                  <Section title="관측 자료 (서울 108, 1시간)">
                    <ObsTable d={d} />
                  </Section>
                </>
              )}
              {id === "control" && (
                <>
                  <div className="split">
                    <Section title="라돈 농도와 환풍기 운전">
                      <Graph
                        d={d}
                        view={view}
                        setView={setView}
                        fail={setError}
                      />
                    </Section>
                    <Section title="운전 제어">
                      <Control d={d} admin={admin} />
                    </Section>
                  </div>
                  <Changes d={d} admin={admin} />
                </>
              )}
              {id === "entry" && <Entries d={d} admin={admin} />}
              {id === "runs" && (
                <>
                  <DayRuns d={d} />
                  <Runs d={d} />
                  <Changes d={d} admin={admin} />
                </>
              )}
              {id === "data" && <DataTable d={d} />}
              {id === "device" && <Devices d={d} />}
              {id === "model" && <Model d={d} />}
            </>
          )}
        </main>
      </div>
      <footer>
        <b>서울교통공사</b> 배수펌프실 라돈 예측·환기 관리 시스템
        <span>기상 자료 출처: 기상청 날씨누리</span>
        <span>개발: 동국대학교 종합설계2 드림팀</span>
      </footer>
      {login && (
        <Login
          close={() => setLogin(null)}
          done={() => {
            setOn(true);
            setLogin(null);
            login.job?.();
          }}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
