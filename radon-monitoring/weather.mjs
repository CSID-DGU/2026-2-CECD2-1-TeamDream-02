/* 기상청 자료 (공개 주소, 인증키 없음)
   관측: 서울(108) 매분관측자료의 정시 값, weather.go.kr
   예보: 1시간 단위 동네예보 RSS, 격자 X=60 Y=127                                  */
const OBS = "https://www.weather.go.kr/cgi-bin/aws/nph-aws_txt_min_cal_test?";
const FCT =
  "https://www.weather.go.kr/w/rss/dfs/hr1-forecast.do?zone=1114055000";
const HOUR = 3600000,
  KST = 9 * HOUR;
const agent = {
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) radon-monitoring",
};
const limit = () => ({ headers: agent, signal: AbortSignal.timeout(12000) });
const kst = (s) =>
  Date.UTC(+s.slice(0, 4), s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10)) -
  KST;
const num = (v, lo, hi) => {
  const n = v === "" || v == null ? NaN : Number(v);
  return n >= lo && n <= hi ? n : null;
};

export async function observed(now) {
  const t = new Date(now + KST).toISOString().replace(/\D/g, "").slice(0, 12);
  const res = await fetch(OBS + t + "&0&MINDB_60M&108&a", limit());
  if (!res.ok) throw Error("weather " + res.status);
  // EUC-KR 문서이나 필요한 값은 ASCII 이므로 바이트 그대로 읽는다.
  const bytes = new Uint8Array(await res.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const rows = [];
  for (const m of text.matchAll(
    /stn_tm_select\(\d+,(\d{12})\);.>\d\d:\d\d<\/a><\/td>(.*?)<\/tr>/gs,
  )) {
    const c = [...m[2].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((x) =>
      x[1].replace(/<[^>]+>|&nbsp;/g, "").trim(),
    );
    if (c.length !== 15) continue;
    rows.push({
      time: kst(m[1]),
      temp: num(c[6], -40, 45),
      humidity: num(c[13], 1, 100),
      pressure: num(c[14], 940, 1060),
      wind: num(c[12], 0, 80),
      windDir: num(c[10], 0, 360),
      rain: num(c[1], 0, 200),
    });
  }
  if (!rows.length) throw Error("weather empty");
  return rows.sort((a, b) => a.time - b.time);
}

export async function forecasted() {
  const res = await fetch(FCT, limit());
  if (!res.ok) throw Error("forecast " + res.status);
  const text = await res.text();
  const tag = (s, k) => s.match(new RegExp(`<${k}>([^<]*)</${k}>`))?.[1];
  const tm = tag(text, "tm");
  if (!/^\d{12}$/.test(tm || "")) throw Error("forecast format");
  const base = kst(tm.slice(0, 8) + "00");
  const rows = [...text.matchAll(/<data seq="\d+">(.*?)<\/data>/gs)].map(
    ([, d]) => ({
      time: base + tag(d, "day") * 24 * HOUR + tag(d, "hour") * HOUR,
      temp: num(tag(d, "temp"), -40, 45),
      humidity: num(tag(d, "reh"), 1, 100),
      wind: num(tag(d, "ws"), 0, 80),
      rain: num(tag(d, "pcp"), 0, 300),
      pop: num(tag(d, "pop"), 0, 100),
      sky: tag(d, "wfKor") || null,
    }),
  );
  if (!rows.length) throw Error("forecast empty");
  return { issued: kst(tm), rows };
}
