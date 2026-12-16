/* 예측 모델(forecast.mjs, 상수는 model.json) 호출부. 서버는 이 파일만 거쳐 모델을 사용한다. */
import { forecast, plan, setModel } from "./forecast.mjs";
import params from "./model.json";
setModel(params);
export const info = {
  version: String(params.version).split(" (")[0],
  fan: [params.kfan, params.kfan_lo, params.kfan_hi],
  network: !!params.net,
  test: params.test ?? null,
};
const MIN = 60000,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR,
  KST = 9 * HOUR;
export const HOURS = 24; // 예측 길이
export const RELIABLE_HOURS = 3; // 이후 구간은 참고용

/* 주간 반복 일정 -> [now, now+hours] 안의 실제 출입 구간 */
export function windows(entries, now, hours) {
  const midnight = Math.floor((now + KST) / DAY) * DAY - KST;
  const at = (t) => (+t.slice(0, 2) * 60 + +t.slice(3)) * MIN;
  const out = [];
  for (const e of entries) {
    if (!e.enabled) continue;
    for (let d = -1; d <= Math.ceil(hours / 24) + 1; d++) {
      const day = midnight + d * DAY;
      if (!e.days.includes(new Date(day + KST).getUTCDay())) continue;
      const start = day + at(e.start);
      const end = day + at(e.end) + (e.end < e.start ? DAY : 0);
      if (end > now && start < now + hours * HOUR)
        out.push({ id: e.id, start, end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

const clock = (t) => new Date(t + KST).toISOString().slice(11, 16);

/* [{time,on}] 변경점 -> [{start,end,on}] 구간 */
const spans = (marks, end) =>
  marks.map((m, i) => ({
    start: m.time,
    end: marks[i + 1]?.time ?? end,
    on: m.on,
  }));

export function predict({ now, radon, fan, weather, control }) {
  const { settings, commands, entries } = control;
  const end = now + HOURS * HOUR;
  const wins = windows(entries, now, HOURS);
  const on = fan.at(-1)?.on ?? false;
  const input = {
    now,
    radon,
    fan: fan.map((f) => ({ time: f.start, on: f.on })),
    weather,
    hours: HOURS,
  };
  const hold = forecast({ ...input, plan: [{ time: now, on }] });
  if (!hold.length) throw Error("측정 자료 부족");
  const auto = plan({
    ...input,
    entries: wins,
    overrides: commands,
    target: settings.target,
    margin: settings.margin,
    minRunMin: settings.minRun,
    minOffMin: settings.minOff,
  });
  const segments = spans(auto.fan, end);
  const runs = segments
    .filter((r) => r.on)
    .map((r) => {
      const cmd = commands.find(
        (c) => c.on && c.start < r.end && c.end > r.start,
      );
      const i = wins.findIndex(
        (w) => w.end > r.start && w.start < r.end + 12 * HOUR,
      );
      const reached = !(auto.entryPeaks?.[i] > settings.target + 0.5);
      return {
        start: r.start,
        end: r.end,
        reason: cmd
          ? "수동 지시"
          : i >= 0
            ? `출입(${clock(wins[i].start)}~${clock(wins[i].end)}) ${reached ? "중 목표값 이하 유지" : "전 환기"}`
            : "최소 운전 시간",
      };
    });
  return {
    windows: wins.map(({ start, end }, i) => ({
      start,
      end,
      peak: auto.entryPeaks?.[i] ?? null,
    })),
    hold: { on, forecast: hold },
    plan: {
      fan: segments,
      forecast: auto.forecast,
      feasible: auto.feasible,
      hours: auto.fanHours ?? null,
      starts: auto.starts ?? null,
      runs,
    },
  };
}
