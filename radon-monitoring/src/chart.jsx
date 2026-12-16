import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { MIN, HOUR, KST, hm, mdhm, md, fix } from "./time.js";

export const color = {
  radon: "#293896",
  common: "#6D7882",
  hold: "#C2410C",
  plan: "#0E8F9E",
  target: "#DE3412",
  on: "#293896",
};
export function useWidth() {
  const ref = useRef(null);
  const [w, set] = useState(0);
  useLayoutEffect(() => {
    const read = () => set(Math.floor(ref.current.clientWidth));
    read();
    const o = new ResizeObserver(read);
    o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w];
}
/* 손가락으로 누른 값은 그래프 밖을 누를 때까지 유지한다 */
function useHover(ref) {
  const [hover, set] = useState(null);
  useEffect(() => {
    if (hover == null) return;
    const out = (e) => !ref.current?.contains(e.target) && set(null);
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [hover == null]);
  return [hover, set, (e) => e.pointerType !== "touch" && set(null)];
}
/* 값이 없는 구간과 25분 넘는 공백에서 선을 끊는다 */
function line(rows, x, y, key = "value", gap = 25 * MIN) {
  let d = "",
    prev = null;
  for (const r of rows) {
    if (r[key] == null) {
      prev = null;
      continue;
    }
    d +=
      (prev == null || r.time - prev > gap ? "M" : "L") +
      x(r.time).toFixed(1) +
      " " +
      y(r[key]).toFixed(1);
    prev = r.time;
  }
  return d;
}
function band(rows, x, y) {
  if (rows.length < 2) return "";
  const p = (k) => (r) => x(r.time).toFixed(1) + " " + y(r[k]).toFixed(1);
  return (
    "M" +
    rows.map(p("hi")).join("L") +
    "L" +
    rows.slice().reverse().map(p("lo")).join("L") +
    "Z"
  );
}
const nice = (max) => {
  const step =
    [5, 10, 20, 25, 50, 100, 200, 500].find((s) => max / s <= 6) || 1000;
  return { step, top: Math.ceil(max / step) * step };
};
export function ticks(t0, t1, width) {
  const hours =
    [1, 2, 3, 6, 12, 24].find((h) => (width * h * HOUR) / (t1 - t0) >= 44) ||
    24;
  const out = [];
  const step = hours * HOUR;
  for (let t = Math.ceil((t0 + KST) / step) * step - KST; t <= t1; t += step)
    out.push(t);
  return out;
}
export function TimeAxis({ list, x, y, left, right }) {
  return (
    <g className="axis">
      {list.map((t) => {
        const midnight = (t + KST) % (24 * HOUR) === 0;
        const px = x(t),
          a = px - left,
          z = right - px;
        if ((z > 3 && z < 17) || (a > 3 && a < 17 && left < 60)) return null;
        return (
          <text
            key={t}
            x={px}
            y={y}
            textAnchor={z <= 3 ? "end" : "middle"}
            className={midnight ? "day" : ""}
          >
            {midnight ? md(t) : hm(t)}
          </text>
        );
      })}
    </g>
  );
}
const nearest = (rows, t, tol) => {
  let best = null;
  for (const r of rows || [])
    if (
      r.value != null &&
      Math.abs(r.time - t) <= tol &&
      (!best || Math.abs(r.time - t) < Math.abs(best.time - t))
    )
      best = r;
  return best;
};
const at = (segs, t) => segs?.find((s) => s.start <= t && t < s.end);

/* 과거·예측 통합 그래프. now 가 없으면 과거 자료만 표시한다. */
export function RadonChart({
  t0,
  t1,
  now,
  radon,
  common,
  target,
  hold,
  plan,
  fan,
  holdFan,
  planFan,
  entries,
  reliable = 3,
  planLabel = "자동 운전 계획",
}) {
  const [ref, w] = useWidth();
  const [hover, setHover, leave] = useHover(ref);
  const small = w < 640;
  const L = small ? 34 : 104,
    R = w - (small ? 8 : 14),
    top = 22,
    H = small ? 220 : 280;
  const x = (t) => L + ((t - t0) / (t1 - t0)) * (R - L);
  const cut = (rows) =>
    (rows || []).filter((r) => r.time >= t0 && r.time <= t1);
  const r1 = cut(radon),
    r2 = cut(common),
    f1 = cut(hold),
    f2 = cut(plan);
  const limit = now ? now + reliable * HOUR : t1;
  // 세로축은 측정값, 목표값, 앞 3시간 예측값에 맞춘다. 이후 참고용 구간은 틀 밖으로 나갈 수 있다.
  const { step, top: max } = nice(
    1.25 *
      Math.max(
        target,
        40,
        ...[...r1, ...r2].map((r) => r.value ?? 0),
        ...[...f1, ...f2].filter((r) => r.time <= limit).map((r) => r.value),
      ),
  );
  const y = (v) => top + H - (v / max) * H;
  const outside = [...f1, ...f2].some((r) => r.value > max);
  const clip = useId();
  const rows = [
    { name: "운전 실적", segs: fan },
    ...(now
      ? [
          { name: "현재 상태 유지", segs: holdFan },
          { name: planLabel.replace(" (미적용)", ""), segs: planFan },
          { name: "출입 일정", segs: entries, entry: true },
        ]
      : []),
  ];
  const rh = small ? 31 : 22,
    bh = 12,
    y0 = top + H + (small ? 14 : 12);
  const axisY = y0 + rows.length * rh + 12;
  const height = axisY + 6;
  const tk = w ? ticks(t0, t1, R - L) : [];
  const lines = (list, c) => {
    const a = list.filter((r) => r.time <= limit + 1),
      b = list.filter((r) => r.time >= limit - 1);
    return (
      <>
        <path
          d={line(a, x, y)}
          fill="none"
          stroke={c}
          strokeWidth="2"
          strokeDasharray={c === color.hold ? "6 3" : undefined}
        />
        <path
          d={line(b, x, y)}
          fill="none"
          stroke={c}
          strokeWidth="1.5"
          strokeDasharray={c === color.hold ? "6 3" : undefined}
          opacity=".5"
        />
      </>
    );
  };
  function move(e) {
    const box = ref.current.getBoundingClientRect();
    const px = e.clientX - box.left;
    if (px < L || px > R) return setHover(null);
    setHover(t0 + ((px - L) / (R - L)) * (t1 - t0));
  }
  let tip = null;
  if (hover != null && w) {
    const future = now && hover > now;
    const a = !future && nearest(r1, hover, 15 * MIN),
      b = !future && nearest(r2, hover, 15 * MIN),
      c = future && nearest(f1, hover, 10 * MIN),
      d = future && nearest(f2, hover, 10 * MIN);
    const t = (a || b || c || d)?.time ?? hover;
    const on = at(future ? planFan : fan, t);
    const ent = at(entries, t);
    tip = (
      <div
        className="tip"
        style={x(t) > w / 2 ? { right: w - x(t) + 10 } : { left: x(t) + 10 }}
      >
        <b>{mdhm(t)}</b>
        {a && (
          <Tip c={color.radon} k="배수펌프실" v={fix(a.value) + " Bq/㎥"} />
        )}
        {b && (
          <Tip c={color.common} k="공용 구역" v={fix(b.value) + " Bq/㎥"} />
        )}
        {c && (
          <Tip
            c={color.hold}
            k="현재 상태 유지"
            v={`${fix(c.value)} (${fix(c.lo)}~${fix(c.hi)})`}
          />
        )}
        {d && (
          <Tip
            c={color.plan}
            k={planLabel}
            v={`${fix(d.value)} (${fix(d.lo)}~${fix(d.hi)})`}
          />
        )}
        <Tip
          k={future ? "환풍기 (②)" : "환풍기"}
          v={on ? (on.on ? "운전" : "정지") : "자료 없음"}
        />
        {ent && <Tip k="출입 일정" v={hm(ent.start) + "~" + hm(ent.end)} />}
        {future && t > limit && <i>3시간 이후 구간, 참고용</i>}
      </div>
    );
  }
  const end = (list) => list.filter((r) => r.time <= limit).at(-1);
  return (
    <div
      className="plot"
      ref={ref}
      onPointerMove={move}
      onPointerDown={move}
      onPointerLeave={leave}
    >
      {w > 0 && (
        <svg
          width={w}
          height={height}
          role="img"
          aria-label="라돈 농도 측정값과 예측값, 환풍기 운전 구간 그래프"
        >
          {now && f1.length > 0 && limit < t1 && (
            <rect
              x={x(limit)}
              y={top}
              width={R - x(limit)}
              height={axisY - 12 - top}
              fill="#ECEEF0"
            />
          )}
          <g className="grid">
            {Array.from({ length: max / step + 1 }, (_, i) => (
              <g key={i}>
                <line x1={L} x2={R} y1={y(i * step)} y2={y(i * step)} />
                {Math.abs(y(i * step) - y(target)) > 13 && (
                  <text x={L - 6} y={y(i * step) + 4} textAnchor="end">
                    {i * step}
                  </text>
                )}
              </g>
            ))}
            {tk.map((t) => (
              <line
                key={t}
                x1={x(t)}
                x2={x(t)}
                y1={top}
                y2={top + H}
                className={(t + KST) % (24 * HOUR) === 0 ? "mid" : ""}
              />
            ))}
          </g>
          <text className="unit" x={L} y={12}>
            {small ? "Bq/㎥" : "Bq/㎥, 4시간 평균"}
          </text>
          <clipPath id={clip}>
            <rect x={L} y={top} width={R - L} height={H} />
          </clipPath>
          <g clipPath={`url(#${clip})`}>
            <path d={band(f1, x, y)} fill={color.hold} opacity=".10" />
            <path d={band(f2, x, y)} fill={color.plan} opacity=".14" />
            <line
              x1={L}
              x2={R}
              y1={y(target)}
              y2={y(target)}
              stroke={color.target}
              strokeWidth="1"
            />
            <path
              d={line(r2, x, y)}
              fill="none"
              stroke={color.common}
              strokeWidth="1.5"
            />
            <path
              d={line(r1, x, y)}
              fill="none"
              stroke={color.radon}
              strokeWidth="2"
            />
            {lines(f1, color.hold)}
            {lines(f2, color.plan)}
          </g>
          <text className="target" x={L - 6} y={y(target) + 4} textAnchor="end">
            {small ? target : "목표값 " + target}
          </text>
          {[
            [f1, "①", color.hold, 1],
            [f2, "②", color.plan, 2],
          ].map(([l, s, c, n]) => {
            const e = end(l),
              other = end(n === 1 ? f2 : f1);
            if (!e) return null;
            const up =
              other &&
              (e.value > other.value || (e.value === other.value && n === 1));
            return (
              <text
                key={s}
                className={"mark " + (c === color.plan ? "plan" : "hold")}
                x={x(e.time)}
                y={y(e.value) + (up ? -7 : 17)}
                textAnchor="middle"
              >
                {s}
              </text>
            );
          })}
          {rows.map((r, i) => {
            const yy = y0 + i * rh + (small ? 12 : 0);
            return (
              <g key={r.name}>
                <text
                  className="row"
                  x={small ? L : L - 8}
                  y={small ? yy - 3 : yy + 10}
                  textAnchor={small ? "start" : "end"}
                >
                  {r.name}
                </text>
                <line
                  x1={L}
                  x2={R}
                  y1={yy + bh + 0.5}
                  y2={yy + bh + 0.5}
                  stroke="#CDD1D5"
                />
                {(r.segs || [])
                  .filter((s) => s.end > t0 && s.start < t1)
                  .map((s) => {
                    const a = Math.max(L, x(s.start)),
                      b = Math.min(R, x(s.end));
                    const fill = r.entry
                      ? "#6D7882"
                      : s.on
                        ? color.on
                        : "#FFFFFF";
                    return (
                      <rect
                        key={s.start}
                        x={a + 0.5}
                        y={yy + 0.5}
                        width={Math.max(1, b - a - 1)}
                        height={bh - 1}
                        fill={fill}
                        stroke={
                          r.entry ? "#6D7882" : s.on ? color.on : "#9AA3AB"
                        }
                      />
                    );
                  })}
              </g>
            );
          })}
          <TimeAxis list={tk} x={x} y={axisY} left={L} right={R} />
          <rect
            x={L}
            y={top}
            width={R - L}
            height={H}
            fill="none"
            stroke="#9AA3AB"
          />
          {now && f1.length > 0 && limit < t1 && (
            <text className="note" x={R - 5} y={top + 14} textAnchor="end">
              {small ? "참고용" : "참고용 (3시간 이후)"}
            </text>
          )}
          {outside && (
            <text className="note" x={R - 5} y={top + 30} textAnchor="end">
              {small ? "범위 초과" : "표시 범위 초과, 값은 커서로 확인"}
            </text>
          )}
          {now && (
            <>
              <line
                x1={x(now)}
                x2={x(now)}
                y1={top - 4}
                y2={axisY - 12}
                stroke="#1E2124"
                strokeWidth="1.5"
              />
              <text
                className="now"
                x={Math.max(Math.min(x(now), R - 30), small ? L + 72 : 0)}
                y={12}
                textAnchor="middle"
              >
                현재 {hm(now)}
              </text>
            </>
          )}
          {hover != null && (
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={top}
              y2={axisY - 12}
              stroke="#464C53"
              strokeDasharray="2 2"
            />
          )}
        </svg>
      )}
      {tip}
    </div>
  );
}
const Tip = ({ c, k, v }) => (
  <div>
    <span>
      {c && <em style={{ background: c }} />}
      {k}
    </span>
    <span>{v}</span>
  </div>
);

/* 외기 기온과 1시간 강수량. 축이 다르므로 그래프 두 개로 나눈다. */
export function WeatherChart({ t0, t1, now, obs, fc }) {
  const [ref, w] = useWidth();
  const [hover, setHover, leave] = useHover(ref);
  const small = w < 640;
  const L = small ? 34 : 104,
    R = w - (small ? 8 : 14);
  const x = (t) => L + ((t - t0) / (t1 - t0)) * (R - L);
  const inside = (r) => r.time >= t0 && r.time <= t1;
  const past = obs.filter(inside),
    last = past.at(-1);
  const next = [
    ...(last ? [last] : []),
    ...fc.filter((r) => inside(r) && (!last || r.time > last.time)),
  ];
  const all = [...past, ...next];
  const temps = all.map((r) => r.temp).filter((v) => v != null);
  const lo = Math.floor((Math.min(...temps, 0) - 1) / 5) * 5,
    hi = Math.ceil((Math.max(...temps, 5) + 1) / 5) * 5;
  const HT = 96,
    top = 18,
    y = (v) => top + HT - ((v - lo) / (hi - lo)) * HT;
  const rt = top + HT + 24,
    HR = 40,
    rmax = Math.max(2, Math.ceil(Math.max(0, ...all.map((r) => r.rain ?? 0))));
  const axisY = rt + HR + 15;
  const tk = w ? ticks(t0, t1, R - L) : [];
  const bw = Math.max(1, (HOUR / (t1 - t0)) * (R - L) - 2);
  const grid = [];
  for (let v = lo; v <= hi; v += hi - lo > 20 ? 10 : 5) grid.push(v);
  function move(e) {
    const px = e.clientX - ref.current.getBoundingClientRect().left;
    if (px < L || px > R || !all.length) return setHover(null);
    const t = t0 + ((px - L) / (R - L)) * (t1 - t0);
    setHover(
      all.reduce((a, b) =>
        Math.abs(b.time - t) < Math.abs(a.time - t) ? b : a,
      ),
    );
  }
  return (
    <div
      className="plot"
      ref={ref}
      onPointerMove={move}
      onPointerDown={move}
      onPointerLeave={leave}
    >
      {w > 0 && temps.length > 0 && (
        <svg
          width={w}
          height={axisY + 6}
          role="img"
          aria-label="외기 기온과 강수량 그래프"
        >
          <g className="grid">
            {grid.map((v) => (
              <g key={v}>
                <line x1={L} x2={R} y1={y(v)} y2={y(v)} />
                <text x={L - 6} y={y(v) + 4} textAnchor="end">
                  {v}
                </text>
              </g>
            ))}
            {tk.map((t) => (
              <line key={t} x1={x(t)} x2={x(t)} y1={top} y2={rt + HR} />
            ))}
            <text x={L - 6} y={rt + 8} textAnchor="end">
              {rmax}
            </text>
            <text x={L - 6} y={rt + HR} textAnchor="end">
              0
            </text>
          </g>
          <text className="unit" x={L} y={11}>
            기온 ℃
          </text>
          <text className="unit" x={L} y={rt - 5}>
            강수량 ㎜/시간
          </text>
          <path
            d={line(past, x, y, "temp", 2.5 * HOUR)}
            fill="none"
            stroke={color.radon}
            strokeWidth="2"
          />
          <path
            d={line(next, x, y, "temp", 2.5 * HOUR)}
            fill="none"
            stroke={color.radon}
            strokeWidth="2"
            strokeDasharray="5 3"
          />
          {all.map((r, i) => {
            if (!(r.rain > 0) || (i && all[i - 1].time === r.time)) return null;
            const h = Math.max(1.5, (r.rain / rmax) * HR),
              a = Math.max(L, x(r.time - HOUR) + 1);
            const f = !last || r.time > last.time;
            return (
              <rect
                key={r.time + "r"}
                x={a}
                y={rt + HR - h}
                width={Math.min(bw, R - a)}
                height={h}
                fill={f ? "#FFFFFF" : "#0B78CB"}
                stroke="#0B78CB"
              />
            );
          })}
          <rect
            x={L}
            y={top}
            width={R - L}
            height={HT}
            fill="none"
            stroke="#9AA3AB"
          />
          <rect
            x={L}
            y={rt}
            width={R - L}
            height={HR}
            fill="none"
            stroke="#9AA3AB"
          />
          <TimeAxis list={tk} x={x} y={axisY} left={L} right={R} />
          {now && (
            <line
              x1={x(now)}
              x2={x(now)}
              y1={top - 4}
              y2={rt + HR}
              stroke="#1E2124"
              strokeWidth="1.5"
            />
          )}
          {hover && (
            <line
              x1={x(hover.time)}
              x2={x(hover.time)}
              y1={top}
              y2={rt + HR}
              stroke="#464C53"
              strokeDasharray="2 2"
            />
          )}
        </svg>
      )}
      {hover && (
        <div
          className="tip"
          style={
            x(hover.time) > w / 2
              ? { right: w - x(hover.time) + 10 }
              : { left: x(hover.time) + 10 }
          }
        >
          <b>
            {mdhm(hover.time)}{" "}
            {last && hover.time <= last.time ? "관측" : "예보"}
          </b>
          <Tip k="기온" v={fix(hover.temp, 1) + " ℃"} />
          <Tip k="습도" v={fix(hover.humidity) + " %"} />
          <Tip k="풍속" v={fix(hover.wind, 1) + " ㎧"} />
          <Tip k="강수량" v={fix(hover.rain, 1) + " ㎜"} />
        </div>
      )}
    </div>
  );
}
