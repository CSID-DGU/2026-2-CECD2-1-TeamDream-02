//! Link from the fan planner on the dashboard to the press command of the servo logger: `servo control`.
//! Off unless /etc/cse/control.conf exists, and a dry run unless that file says `dry_run=false`.
//! Every 30 s it reads the wanted fan state, compares it with the fan's indicator lamp (from the logger's records)
//! and, when they differ, asks the logger for one press over its socket, looks at the lamp and reports the result.
//! What it remembers (`control.json`) is on disk, so a restart does not reset the press limits.
use crate::fsutil::write_atomic;
use crate::store::segments;
use crate::{sys, upload};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const STATE_FILE: &str = "control.json";
const POLL: Duration = Duration::from_secs(30);
/// How long after a press the lamp may take to follow.
const LAMP_WAIT: Duration = Duration::from_secs(30);
const MINUTE_MS: i64 = 60_000;
const DAY_MS: i64 = 24 * 60 * MINUTE_MS;
/// Hard limits; no setting can widen them.
const MAX_COMMAND_AGE_MS: i64 = 5 * MINUTE_MS;
const MIN_PRESS_GAP_MS: i64 = 10 * MINUTE_MS;
const MAX_MISSES: u32 = 2;
/// A command may look this much newer than our clock before it counts as wrong.
const CLOCK_SLACK_MS: i64 = MINUTE_MS;
/// The logger writes a record at least every minute; an older one says nothing about the lamp now.
const MAX_RECORD_AGE_MS: i64 = 150_000;

fn err(msg: impl Into<String>) -> io::Error {
    io::Error::other(msg.into())
}

#[derive(Debug, Clone, PartialEq)]
pub struct Conf {
    /// full URL of the command; results go to the same URL + "/ack"
    pub url: String,
    pub token_file: PathBuf,
    pub dry_run: bool,
    /// servo (1 or 2) on the 운전 (run) button, and the one on the 정지 (stop) button
    pub run_servo: usize,
    pub stop_servo: usize,
    /// light cell (1 or 2) on the 운전 (run) lamp
    pub run_lamp: usize,
    /// presses in any 24 hours
    pub max_presses_per_day: usize,
}

impl Conf {
    /// key=value lines like upload.conf. Which servo and which lamp is which has no default: it depends on how the
    /// board was mounted.
    pub fn parse(text: &str) -> io::Result<Self> {
        let mut c = Self {
            url: String::new(),
            token_file: "/etc/cse/control.token".into(),
            dry_run: true,
            run_servo: 0,
            stop_servo: 0,
            run_lamp: 0,
            max_presses_per_day: 0,
        };
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            let (k, v) = line.split_once('=').ok_or_else(|| err(format!("control.conf: bad line {line:?}")))?;
            let (k, v) = (k.trim(), v.trim());
            let one_or_two = || match v {
                "1" => Ok(1),
                "2" => Ok(2),
                _ => Err(err(format!("control.conf: {k} must be 1 or 2"))),
            };
            match k {
                "url" => c.url = v.trim_end_matches('/').into(),
                "token_file" => c.token_file = v.into(),
                "dry_run" => c.dry_run = v.parse().map_err(|_| err("control.conf: dry_run must be true or false"))?,
                "run_servo" => c.run_servo = one_or_two()?,
                "stop_servo" => c.stop_servo = one_or_two()?,
                "run_lamp" => c.run_lamp = one_or_two()?,
                "max_presses_per_day" => {
                    c.max_presses_per_day = v.parse().map_err(|_| err(format!("control.conf: {k} must be a number")))?
                }
                _ => return Err(err(format!("control.conf: unknown key {k}"))),
            }
        }
        if !upload::valid_url(&c.url) {
            return Err(err("control.conf: url must be https://... without spaces or quotes"));
        }
        if c.run_servo == 0 || c.stop_servo == 0 || c.run_lamp == 0 || c.max_presses_per_day == 0 {
            return Err(err("control.conf: run_servo, stop_servo, run_lamp and max_presses_per_day must be set"));
        }
        if c.run_servo == c.stop_servo {
            return Err(err("control.conf: run_servo and stop_servo must be different servos"));
        }
        Ok(c)
    }

    pub fn load(path: &Path) -> io::Result<Self> {
        match fs::read_to_string(path) {
            Ok(text) => Self::parse(&text),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                Err(err(format!("no {}: the command link is off (template: deploy/control.conf.example)", path.display())))
            }
            Err(e) => Err(err(format!("{}: {e}", path.display()))),
        }
    }
}

/// Answer of GET url. `mode` (auto/manual) is for people: the board treats both alike.
#[derive(Debug, Clone, Deserialize)]
pub struct Wanted {
    pub id: String,
    /// true = fan running, false = stopped, null = do nothing
    pub fan: Option<bool>,
    pub issued_ms: i64,
    pub valid_until_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Pressed,
    Already,
    DryRun,
    Refused,
    Failed,
}

/// Body of POST url/ack.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Ack {
    id: String,
    result: Outcome,
    lamp: [Option<bool>; 2],
    at_ms: i64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct State {
    /// times of the presses in the last 24 h
    presses: Vec<i64>,
    /// presses since the last one that changed the lamp
    misses: u32,
    /// the last result the server has, and one it does not have yet
    reported: Option<(String, Outcome)>,
    unsent: Option<Ack>,
}

impl State {
    /// A file that cannot be read is an error, not a fresh start: it holds the press limits.
    fn load(dir: &Path) -> io::Result<Self> {
        match fs::read(dir.join(STATE_FILE)) {
            Ok(b) => serde_json::from_slice(&b).map_err(|e| err(format!("{STATE_FILE}: {e}; not pressing until it is removed"))),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(err(format!("{STATE_FILE}: {e}"))),
        }
    }

    fn save(&self, dir: &Path) -> io::Result<()> {
        write_atomic(&dir.join(STATE_FILE), &serde_json::to_vec(self).map_err(io::Error::other)?)
    }
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    /// the server wants nothing
    Nothing,
    /// the last press was less than 10 minutes ago
    Wait,
    Already,
    Refuse(&'static str),
    DryRun(usize),
    Press(usize),
}

/// What to do about a command, given the state of the run lamp (None = unknown).
pub fn decide(w: &Wanted, run_lamp: Option<bool>, now_ms: i64, st: &State, c: &Conf) -> Decision {
    let Some(fan) = w.fan else { return Decision::Nothing };
    if now_ms - w.issued_ms > MAX_COMMAND_AGE_MS || now_ms > w.valid_until_ms {
        return Decision::Refuse("the command is too old");
    }
    if w.issued_ms - now_ms > CLOCK_SLACK_MS {
        return Decision::Refuse("the command is from the future, one of the clocks is wrong");
    }
    let Some(running) = run_lamp else { return Decision::Refuse("the state of the run lamp is unknown") };
    if running == fan {
        return Decision::Already;
    }
    if st.misses >= MAX_MISSES {
        return Decision::Refuse("two presses did not change the lamp: check the panel, then `servo control resume`");
    }
    if st.presses.iter().filter(|&&t| now_ms - t < DAY_MS).count() >= c.max_presses_per_day {
        return Decision::Refuse("daily maximum of presses reached");
    }
    // also true for a press "in the future" (the clock was set back): wait then, too
    if st.presses.iter().any(|&t| now_ms - t < MIN_PRESS_GAP_MS) {
        return Decision::Wait;
    }
    let servo = if fan { c.run_servo } else { c.stop_servo };
    if c.dry_run { Decision::DryRun(servo) } else { Decision::Press(servo) }
}

/// Every press is reported; otherwise one report per command and result, not one every 30 s. What a press led to
/// stays visible until the next command.
fn worth_reporting(last: Option<&(String, Outcome)>, id: &str, result: Outcome) -> bool {
    use Outcome::*;
    match last {
        _ if matches!(result, Pressed | Failed) => true,
        Some((last_id, last)) if last_id == id => *last != result && (!matches!(last, Pressed | Failed) || result == DryRun),
        _ => true,
    }
}

#[derive(Deserialize)]
struct Lamps {
    t_unix_ms: i64,
    led_on: [Option<bool>; 2],
}

/// The lamps as the logger last recorded them; unknown when that is too long ago. The logger writes a record for
/// every switch, so a fresh last record is the current state.
fn lamps(dir: &Path, now_ms: i64) -> io::Result<[Option<bool>; 2]> {
    for seg in segments(dir)?.iter().rev() {
        let data = fs::read(seg)?;
        let text = String::from_utf8_lossy(&data);
        let Some(end) = text.rfind('\n') else { continue }; // nothing complete in a new segment yet
        let last = text[..end].lines().next_back().and_then(|l| serde_json::from_str::<Lamps>(l).ok());
        return Ok(match last {
            Some(r) if (-CLOCK_SLACK_MS..=MAX_RECORD_AGE_MS).contains(&(now_ms - r.t_unix_ms)) => r.led_on,
            _ => [None; 2],
        });
    }
    Ok([None; 2])
}

/// Read from stdin by curl, like the uploader's: the token never shows up in the process list.
fn curl_config(url: &str, token: &str, json: Option<&str>) -> String {
    let mut c = format!("url = \"{url}\"\nheader = \"Authorization: Bearer {token}\"\n");
    if let Some(json) = json {
        let quoted = json.replace('\\', "\\\\").replace('"', "\\\"");
        c += &format!("header = \"Content-Type: application/json\"\ndata-raw = \"{quoted}\"\n");
    }
    c
}

struct Link<'a> {
    dir: &'a Path,
    conf: &'a Conf,
    /// asks the logger to press with servo N
    press: &'a dyn Fn(usize) -> io::Result<String>,
}

impl Link<'_> {
    fn request(&self, url: &str, json: Option<&str>) -> io::Result<String> {
        let file = &self.conf.token_file;
        let token = fs::read_to_string(file).map_err(|e| err(format!("token {}: {e}", file.display())))?;
        let token = token.trim();
        if !upload::valid_token(token) {
            return Err(err(format!("token file {}: empty or has unexpected characters", file.display())));
        }
        match upload::curl(url, &curl_config(url, token, json))? {
            Ok((200..=299, body)) => Ok(body),
            Ok((code @ (401 | 403), _)) => Err(err(format!("server answered {code}: token not accepted"))),
            Ok((code, _)) => Err(err(format!("server answered {code}"))),
            Err(why) => Err(err(why)),
        }
    }

    /// Sends the result the server does not have yet, if there is one.
    fn flush(&self, st: &mut State) -> io::Result<()> {
        let Some(ack) = &st.unsent else { return Ok(()) };
        self.request(&format!("{}/ack", self.conf.url), Some(&serde_json::to_string(ack).map_err(io::Error::other)?))?;
        st.reported = Some((ack.id.clone(), ack.result));
        st.unsent = None;
        st.save(self.dir)
    }

    /// Counted on disk as a miss before the servo moves and cleared when the lamp follows: a crash in between
    /// leaves the stricter count.
    fn press_and_look(&self, servo: usize, fan: bool, st: &mut State) -> io::Result<Outcome> {
        let now = sys::unix_ms();
        st.presses.retain(|&t| now - t < DAY_MS);
        st.presses.push(now);
        st.misses += 1;
        st.save(self.dir)?;
        match (self.press)(servo) {
            Ok(reply) => eprintln!("control: pressed with servo {servo}: {reply}"),
            Err(e) => eprintln!("control: press with servo {servo}: {e}"),
        }
        let end = Instant::now() + LAMP_WAIT;
        while lamps(self.dir, sys::unix_ms())?[self.conf.run_lamp - 1] != Some(fan) {
            if Instant::now() >= end {
                return Ok(Outcome::Failed);
            }
            if !sys::sleep_until(Instant::now() + Duration::from_secs(2)) {
                return Err(err("stopped while waiting for the lamp"));
            }
        }
        st.misses = 0;
        Ok(Outcome::Pressed)
    }

    fn round(&self) -> io::Result<()> {
        if !sys::ntp_synced() {
            return Err(err("the clock is not synchronised yet, doing nothing"));
        }
        let mut st = State::load(self.dir)?;
        self.flush(&mut st)?;
        let wanted: Wanted = serde_json::from_str(&self.request(&self.conf.url, None)?)
            .map_err(|e| err(format!("unreadable command: {e}")))?;
        let now = sys::unix_ms();
        let lamp = lamps(self.dir, now)?[self.conf.run_lamp - 1];
        let decision = decide(&wanted, lamp, now, &st, self.conf);
        let result = match decision {
            Decision::Nothing | Decision::Wait => return Ok(()),
            Decision::Already => Outcome::Already,
            Decision::Refuse(_) => Outcome::Refused,
            Decision::DryRun(_) => Outcome::DryRun,
            Decision::Press(servo) => self.press_and_look(servo, wanted.fan == Some(true), &mut st)?,
        };
        if !worth_reporting(st.reported.as_ref(), &wanted.id, result) {
            return Ok(()); // and nothing to save: the SD card is not written every 30 s
        }
        eprintln!("control: command {:?}, fan {:?}, run lamp {lamp:?}: {decision:?} -> {result:?}", wanted.id, wanted.fan);
        let at_ms = sys::unix_ms();
        st.unsent = Some(Ack { id: wanted.id, result, lamp: lamps(self.dir, at_ms)?, at_ms });
        st.save(self.dir)?;
        self.flush(&mut st)
    }
}

/// `control [DIR] [once | resume]`: config from $CSE_CONTROL_CONF (/etc/cse/control.conf), DIR as for the logger.
pub fn main_from_args(args: &[String], press: &dyn Fn(usize) -> io::Result<String>) -> io::Result<()> {
    let word = |w: &str| args.iter().skip(2).any(|a| a == w);
    let dir = crate::logger::state_dir(args.get(2).filter(|a| !["once", "resume"].contains(&a.as_str())));
    let dir = Path::new(&dir);
    let path = std::env::var("CSE_CONTROL_CONF").unwrap_or_else(|_| "/etc/cse/control.conf".into());
    let conf = Conf::load(Path::new(&path))?;
    if word("resume") {
        let mut st = State::load(dir)?;
        st.misses = 0;
        return st.save(dir);
    }
    let link = Link { dir, conf: &conf, press };
    if word("once") {
        return link.round();
    }

    sys::install_stop_handler();
    let argv0 = args.first().map_or("", String::as_str);
    eprintln!(
        "control {}: {} every {}s, {}, 운전 = servo {}, 정지 = servo {}, run lamp {}, at most {} presses a day",
        crate::version::VERSION,
        conf.url,
        POLL.as_secs(),
        if conf.dry_run { "DRY RUN (never presses)" } else { "PRESSES THE BUTTONS" },
        conf.run_servo,
        conf.stop_servo,
        conf.run_lamp,
        conf.max_presses_per_day
    );
    let mut last_error = String::new();
    loop {
        if upload::binary_replaced(argv0) {
            eprintln!("control: binary replaced by an update, restarting");
            return Ok(());
        }
        // the same problem every 30 s is logged once
        let error = link.round().err().map_or(String::new(), |e| e.to_string());
        if error != last_error {
            eprintln!("control: {}", if error.is_empty() { "working again" } else { &error });
            last_error = error;
        }
        if !sys::sleep_until(Instant::now() + POLL) {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    const NOW: i64 = 1_800_000_000_000;
    const SITE: &str = "url=https://h/api/command\nrun_servo=2\nstop_servo=1\nrun_lamp=1\nmax_presses_per_day=4\n";

    fn conf(dry_run: bool) -> Conf {
        Conf { dry_run, ..Conf::parse(SITE).unwrap() }
    }

    fn wanted(fan: Option<bool>) -> Wanted {
        Wanted { id: "a".into(), fan, issued_ms: NOW - 1000, valid_until_ms: NOW + MINUTE_MS }
    }

    fn refused(d: Decision) -> bool {
        matches!(d, Decision::Refuse(_))
    }

    #[test]
    fn dry_run_unless_switched_off_and_nothing_is_guessed() {
        let c = Conf::parse(SITE).unwrap();
        assert!(c.dry_run);
        assert_eq!((c.run_servo, c.stop_servo, c.run_lamp, c.max_presses_per_day), (2, 1, 1, 4));
        assert!(!Conf::parse(&format!("{SITE}dry_run=false\n")).unwrap().dry_run);
        assert!(Conf::parse(&format!("{SITE}dry_run=no\n")).is_err());
        for key in ["url", "run_servo", "stop_servo", "run_lamp", "max_presses_per_day"] {
            let without: String = SITE.lines().filter(|l| !l.starts_with(key)).flat_map(|l| [l, "\n"]).collect();
            assert!(Conf::parse(&without).is_err(), "{key} must be required");
        }
        assert!(Conf::parse(&SITE.replace("run_servo=2", "run_servo=1")).is_err());
        assert!(Conf::parse(&SITE.replace("run_servo=2", "run_servo=3")).is_err());
        assert!(Conf::parse(&SITE.replace("https://", "http://")).is_err());
        assert!(Conf::parse(&format!("{SITE}bogus=1\n")).is_err());
        assert!(Conf::load(Path::new("/nonexistent/control.conf")).unwrap_err().to_string().contains("command link is off"));
    }

    #[test]
    fn presses_the_configured_button_only_when_lamp_and_command_differ() {
        let (c, st) = (conf(false), State::default());
        assert_eq!(decide(&wanted(Some(true)), Some(false), NOW, &st, &c), Decision::Press(2));
        assert_eq!(decide(&wanted(Some(false)), Some(true), NOW, &st, &c), Decision::Press(1));
        assert_eq!(decide(&wanted(Some(true)), Some(true), NOW, &st, &c), Decision::Already);
        assert_eq!(decide(&wanted(Some(false)), Some(false), NOW, &st, &c), Decision::Already);
        assert_eq!(decide(&wanted(None), Some(false), NOW, &st, &c), Decision::Nothing);
        assert_eq!(decide(&wanted(Some(true)), Some(false), NOW, &st, &conf(true)), Decision::DryRun(2));
    }

    #[test]
    fn unknown_lamp_and_bad_times_never_press() {
        let (c, st) = (conf(false), State::default());
        assert!(refused(decide(&wanted(Some(true)), None, NOW, &st, &c)));
        let at = |issued_ms, valid_until_ms| {
            decide(&Wanted { issued_ms, valid_until_ms, ..wanted(Some(true)) }, Some(false), NOW, &st, &c)
        };
        assert_eq!(at(NOW - MAX_COMMAND_AGE_MS, NOW), Decision::Press(2));
        assert!(refused(at(NOW - MAX_COMMAND_AGE_MS - 1, NOW + DAY_MS)));
        assert!(refused(at(NOW - 1000, NOW - 1)));
        assert!(refused(at(NOW + CLOCK_SLACK_MS + 1, NOW + DAY_MS)));
    }

    #[test]
    fn press_limits() {
        let c = conf(false);
        let go = |presses: &[i64], misses| {
            let st = State { presses: presses.iter().map(|m| NOW - m * MINUTE_MS).collect(), misses, ..State::default() };
            decide(&wanted(Some(true)), Some(false), NOW, &st, &c)
        };
        assert_eq!(go(&[9], 0), Decision::Wait);
        assert_eq!(go(&[10], 0), Decision::Press(2));
        assert_eq!(go(&[-30], 0), Decision::Wait); // clock set back since
        assert_eq!(go(&[1439, 60, 40], 0), Decision::Press(2));
        assert!(refused(go(&[1439, 60, 40, 20], 0)));
        assert_eq!(go(&[1440, 60, 40, 20], 0), Decision::Press(2));
        assert_eq!(go(&[20], 1), Decision::Press(2));
        assert!(refused(go(&[20], 2)));
        assert!(refused(go(&[], 2))); // also the next day: only `resume` ends it
    }

    #[test]
    fn reports_each_result_once_and_keeps_what_a_press_led_to() {
        use Outcome::*;
        let after = |last, id, now| worth_reporting(Some(&("a".to_string(), last)), id, now);
        assert!(worth_reporting(None, "a", Already));
        assert!(!after(DryRun, "a", DryRun) && after(DryRun, "b", DryRun));
        assert!(after(Refused, "a", Already) && after(Already, "a", Pressed) && after(Failed, "a", Pressed));
        assert!(!after(Pressed, "a", Already) && !after(Failed, "a", Refused));
        assert!(after(Failed, "a", Failed) && after(Failed, "b", Refused));
    }

    #[test]
    fn lamps_come_from_the_last_complete_fresh_record() {
        let d = std::env::temp_dir().join(format!("control-test-lamps-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        let mut s = Store::open(&d).unwrap();
        assert_eq!(lamps(&d, NOW).unwrap(), [None, None]);
        s.append(&format!("{{\"t_unix_ms\":{NOW},\"led_on\":[false,null]}}")).unwrap();
        s.append(&format!("{{\"t_unix_ms\":{NOW},\"led_on\":[true,false]}}")).unwrap();
        assert_eq!(lamps(&d, NOW + 60_000).unwrap(), [Some(true), Some(false)]);
        assert_eq!(lamps(&d, NOW + MAX_RECORD_AGE_MS + 1).unwrap(), [None, None]);
        assert_eq!(lamps(&d, NOW - CLOCK_SLACK_MS - 1).unwrap(), [None, None]);
        // a segment the logger has only just opened: the state is in the one before
        fs::write(d.join("data-000000001440.ndjson"), b"{\"t_unix").unwrap();
        assert_eq!(lamps(&d, NOW).unwrap(), [Some(true), Some(false)]);
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn state_survives_a_restart_and_garbage_is_not_a_fresh_start() {
        let d = std::env::temp_dir().join(format!("control-test-state-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        State { presses: vec![NOW], misses: 2, reported: Some(("a".into(), Outcome::DryRun)), unsent: None }.save(&d).unwrap();
        let st = State::load(&d).unwrap();
        assert_eq!((st.presses, st.misses, st.reported), (vec![NOW], 2, Some(("a".into(), Outcome::DryRun))));
        fs::write(d.join(STATE_FILE), b"garbage").unwrap();
        assert!(State::load(&d).is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn json_body_is_quoted_for_curl() {
        let c = curl_config("https://h/api/command/ack", "abc123", Some(r#"{"id":"a\"b"}"#));
        assert!(c.contains("Authorization: Bearer abc123"));
        assert!(c.contains(r#"data-raw = "{\"id\":\"a\\\"b\"}""#));
        assert!(!curl_config("https://h", "abc123", None).contains("data-raw"));
    }
}
