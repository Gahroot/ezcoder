//! The persistent Play service (`ezcoder play-service`): the app attaches to a
//! healthy compatible service instead of spawning its own sidecar, and when it
//! has to start one it launches it persistent + detached, so quitting the
//! window never stops Play work. The service writes
//! `~/.ezcoder/play/service.json` (0600) `{schemaVersion, pid, port, token,
//! version, startedAt, persistent, appVersion?}`; the app never kills it.

use crate::*;
use std::io::{Read, Write};
use std::time::{Duration, Instant};

/// Opt out (debugging, CI): the old per-launch, non-persistent sidecar.
pub(crate) const PLAY_SERVICE_DISABLE_ENV: &str = "EZ_PLAY_SERVICE_DISABLE";
/// How long a freshly launched service has to answer its health check.
const LAUNCH_TIMEOUT: Duration = Duration::from_secs(90);
/// How long a graceful stop (SIGTERM → jobs interrupted, lease released) may take.
const STOP_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ServiceInfo {
    pub(crate) pid: i32,
    pub(crate) port: u16,
    pub(crate) token: String,
    pub(crate) version: String,
    /// The desktop app version that launched it (`EZ_PLAY_APP_VERSION`); `None` for a CLI start.
    pub(crate) app_version: Option<String>,
    pub(crate) persistent: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Health {
    pub(crate) version: String,
    pub(crate) lease_holder: bool,
    pub(crate) running_jobs: u64,
    pub(crate) pid: Option<i32>,
}

/// What to do about the service described by `service.json`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Decision {
    /// Healthy and launched by this app version.
    Attach,
    /// Healthy but a different version; attached anyway (jobs running, or it's newer). Logged.
    AttachMismatch(String),
    /// Healthy, older (or CLI-started) and idle: stop it gracefully, then launch ours.
    Replace,
    /// Nothing usable (absent, dead, not persistent, unhealthy): launch ours.
    Launch,
}

pub(crate) fn play_dir() -> PathBuf {
    home_dir().join(".ezcoder").join("play")
}

pub(crate) fn service_file(dir: &Path) -> PathBuf {
    dir.join("service.json")
}

pub(crate) fn parse_service_info(text: &str) -> Option<ServiceInfo> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("schemaVersion")?.as_u64()? != 1 {
        return None;
    }
    Some(ServiceInfo {
        pid: i32::try_from(v.get("pid")?.as_i64()?).ok()?,
        port: u16::try_from(v.get("port")?.as_u64()?).ok()?,
        token: v.get("token")?.as_str()?.to_string(),
        version: v
            .get("version")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string(),
        app_version: v
            .get("appVersion")
            .and_then(|x| x.as_str())
            .map(str::to_string),
        persistent: v
            .get("persistent")
            .and_then(|x| x.as_bool())
            .unwrap_or(false),
    })
}

pub(crate) fn read_service_info(dir: &Path) -> Option<ServiceInfo> {
    parse_service_info(&std::fs::read_to_string(service_file(dir)).ok()?)
}

#[cfg(unix)]
pub(crate) fn pid_alive(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    // SAFETY: signal 0 only checks that the pid exists.
    let rc = unsafe { libc::kill(pid, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
pub(crate) fn pid_alive(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    hide_console(&mut Command::new("tasklist"))
        .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
        .stderr(Stdio::null())
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).contains(&format!("\"{pid}\"")))
        .unwrap_or(false)
}

/// The JSON body of a raw HTTP/1.1 response, when its status is 200.
pub(crate) fn parse_health_response(raw: &str) -> Option<Health> {
    let status_ok = raw
        .lines()
        .next()
        .is_some_and(|l| l.split_whitespace().nth(1) == Some("200"));
    if !status_ok {
        return None;
    }
    let body = raw.split_once("\r\n\r\n")?.1;
    let start = body.find('{')?;
    let end = body.rfind('}')?;
    let v: serde_json::Value = serde_json::from_str(body.get(start..=end)?).ok()?;
    Some(Health {
        version: v.get("version")?.as_str()?.to_string(),
        lease_holder: v.get("leaseHolder")?.as_bool()?,
        running_jobs: v.get("runningJobs").and_then(|x| x.as_u64()).unwrap_or(0),
        pid: v
            .get("pid")
            .and_then(|x| x.as_i64())
            .and_then(|p| i32::try_from(p).ok()),
    })
}

/// `GET /play/v1/health` over plain loopback TCP (usable before Tauri's runtime exists).
pub(crate) fn probe_health(port: u16, token: &str, timeout: Duration) -> Option<Health> {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = std::net::TcpStream::connect_timeout(&addr, timeout).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    let request = format!(
        "GET /play/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-ez-token: {token}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut raw = Vec::new();
    let _ = stream.take(64 * 1024).read_to_end(&mut raw);
    parse_health_response(&String::from_utf8_lossy(&raw))
}

/// Numeric dotted-version compare (`0.142.0` vs `0.141.3`); non-numeric parts count as 0.
pub(crate) fn version_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |v: &str| -> Vec<u64> {
        v.split(['.', '-', '+'])
            .take(3)
            .map(|p| p.parse::<u64>().unwrap_or(0))
            .collect()
    };
    parts(a).cmp(&parts(b))
}

/// The compatibility rule. Compatible = a live, healthy, persistent lease
/// holder launched by this same app version. Otherwise: attach anyway while
/// jobs run (never interrupt work) or when it's newer (never downgrade);
/// replace an idle older or CLI-started one; launch when nothing usable runs.
pub(crate) fn decide(
    info: Option<&ServiceInfo>,
    alive: bool,
    health: Option<&Health>,
    app_version: &str,
) -> Decision {
    let (Some(info), Some(health)) = (info, health) else {
        return Decision::Launch;
    };
    if !alive
        || !info.persistent
        || !health.lease_holder
        || health.pid.is_some_and(|p| p != info.pid)
    {
        return Decision::Launch;
    }
    match info.app_version.as_deref() {
        Some(v) if v == app_version => Decision::Attach,
        other => {
            let theirs =
                other.map_or_else(|| format!("cli {}", info.version), |v| format!("app {v}"));
            if health.running_jobs > 0 {
                Decision::AttachMismatch(format!(
                    "Play service is {theirs} (this app {app_version}) with {} job(s) running",
                    health.running_jobs
                ))
            } else if other.is_some_and(|v| version_cmp(v, app_version).is_gt()) {
                Decision::AttachMismatch(format!(
                    "Play service is newer ({theirs}, this app {app_version})"
                ))
            } else {
                Decision::Replace
            }
        }
    }
}

/// Look at `service.json` and decide.
pub(crate) fn inspect(dir: &Path, app_version: &str) -> (Option<ServiceInfo>, Decision) {
    let info = read_service_info(dir);
    let alive = info.as_ref().is_some_and(|i| pid_alive(i.pid));
    let health = match &info {
        Some(i) if alive => probe_health(i.port, &i.token, Duration::from_secs(2)),
        _ => None,
    };
    let decision = decide(info.as_ref(), alive, health.as_ref(), app_version);
    (info, decision)
}

/// The persistent service's pid when `service.json` names a live persistent
/// process — the orphan sweep never touches it (or its children).
pub(crate) fn protected_service_pid() -> Option<i32> {
    let info = read_service_info(&play_dir())?;
    (info.persistent && pid_alive(info.pid)).then_some(info.pid)
}

/// `POST /play/v1/shutdown` over loopback; true when the service accepted (202).
pub(crate) fn request_shutdown(port: u16, token: &str, timeout: Duration) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&addr, timeout) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let body = "{}";
    let request = format!(
        "POST /play/v1/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-ez-token: {token}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut raw = Vec::new();
    let _ = stream.take(16 * 1024).read_to_end(&mut raw);
    String::from_utf8_lossy(&raw)
        .lines()
        .next()
        .is_some_and(|l| l.split_whitespace().nth(1) == Some("202"))
}

/// Stop an idle service gracefully (running jobs → interrupted, lease
/// released): ask it over HTTP (every OS), else SIGTERM / `taskkill /F`.
pub(crate) fn stop_gracefully(info: &ServiceInfo) -> bool {
    let pid = info.pid;
    if !request_shutdown(info.port, &info.token, Duration::from_secs(3)) {
        #[cfg(unix)]
        // SAFETY: plain signal to a pid read from service.json and checked alive.
        unsafe {
            libc::kill(pid, libc::SIGTERM);
        }
        // No SIGTERM on Windows; only reached for an idle service that didn't answer.
        #[cfg(windows)]
        let _ = hide_console(&mut Command::new("taskkill"))
            .args(["/PID", &pid.to_string(), "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let deadline = Instant::now() + STOP_TIMEOUT;
    while pid_alive(pid) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    !pid_alive(pid)
}

fn log_tail(file: &Path) -> String {
    let text = std::fs::read_to_string(file).unwrap_or_default();
    let start = text.len().saturating_sub(1500);
    text.get(start..).unwrap_or("").trim().to_string()
}

/// Launch `node <sidecar>` as the persistent service, detached from the app
/// (own process group / no console, stdio to `service.log`, never in the
/// sidecar ledger), and wait until it's healthy. Returns its service.json.
pub(crate) fn launch_detached(
    node: &Path,
    script: &Path,
    token: &str,
    app_version: &str,
    dir: &Path,
) -> Result<ServiceInfo, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    let log_path = dir.join("service.log");
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("can't open {}: {e}", log_path.display()))?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(node);
    hide_console(&mut cmd);
    cmd.arg(script)
        .current_dir(home_dir())
        .env("GG_APP_PORT", "0")
        .env("GG_APP_TOKEN", token)
        .env("EZ_PLAY_SERVICE", "1")
        .env("EZ_PLAY_APP_VERSION", app_version)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    {
        // CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW: no console, not in our Ctrl-C group.
        cmd.creation_flags(0x0000_0200 | 0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("couldn't start the Play service: {e}"))?;
    let pid = child.id() as i32;
    let deadline = Instant::now() + LAUNCH_TIMEOUT;
    let outcome = loop {
        if let Ok(Some(status)) = child.try_wait() {
            // Exit 3: another service took the lease meanwhile.
            break Err(format!(
                "the Play service exited ({status}): {}",
                log_tail(&log_path)
            ));
        }
        if let Some(info) = read_service_info(dir).filter(|i| i.pid == pid) {
            if probe_health(info.port, &info.token, Duration::from_secs(2))
                .is_some_and(|h| h.lease_holder)
            {
                break Ok(info);
            }
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            break Err(format!(
                "the Play service didn't become healthy: {}",
                log_tail(&log_path)
            ));
        }
        std::thread::sleep(Duration::from_millis(150));
    };
    // Reap it whenever it exits (while the app runs); after quit init does.
    std::thread::Builder::new()
        .name("play-service-reaper".into())
        .spawn(move || {
            let _ = child.wait();
        })
        .map_err(|e| e.to_string())?;
    outcome
}

/// Make sure a persistent service with `token` is running and return it:
/// attach when compatible, otherwise (replace and) launch. Err → the caller
/// falls back to the old non-persistent sidecar.
pub(crate) fn ensure(
    node: &Path,
    script: &Path,
    token: &str,
    app_version: &str,
) -> Result<ServiceInfo, String> {
    let dir = play_dir();
    let (info, decision) = inspect(&dir, app_version);
    match (decision, info) {
        (Decision::Attach, Some(info)) | (Decision::AttachMismatch(_), Some(info))
            if info.token == token =>
        {
            Ok(info)
        }
        (Decision::Attach, Some(_)) | (Decision::AttachMismatch(_), Some(_)) => {
            Err("a Play service with another token is running".to_string())
        }
        (Decision::Replace, Some(info)) => {
            log::info!(
                "Play service {} is older and idle — replacing it",
                info.version
            );
            if !stop_gracefully(&info) {
                return Err(format!(
                    "the old Play service (pid {}) didn't stop",
                    info.pid
                ));
            }
            launch_detached(node, script, token, app_version, &dir)
        }
        _ => launch_detached(node, script, token, app_version, &dir),
    }
}

/// At startup, before the HTTP clients exist: the service to attach to (its
/// token becomes the app's daemon token), or `None` to launch with a fresh one.
pub(crate) fn attach_candidate(app_version: &str) -> Option<ServiceInfo> {
    if std::env::var_os(PLAY_SERVICE_DISABLE_ENV).is_some_and(|v| v == "1") {
        return None;
    }
    match inspect(&play_dir(), app_version) {
        (Some(info), Decision::Attach) => Some(info),
        (Some(info), Decision::AttachMismatch(why)) => {
            log::warn!("{why}; attaching anyway");
            Some(info)
        }
        _ => None,
    }
}

/// Every pid in `killset` except `protected` and its descendants.
pub(crate) fn spare_service(
    killset: Vec<i32>,
    snapshot: &[ProcInfo],
    protected: Option<i32>,
) -> Vec<i32> {
    let Some(root) = protected else {
        return killset;
    };
    let mut spared: HashSet<i32> = HashSet::from([root]);
    loop {
        let before = spared.len();
        for p in snapshot {
            if spared.contains(&p.ppid) {
                spared.insert(p.pid);
            }
        }
        if spared.len() == before {
            break;
        }
    }
    killset
        .into_iter()
        .filter(|pid| !spared.contains(pid))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(app_version: Option<&str>) -> ServiceInfo {
        ServiceInfo {
            pid: 42,
            port: 9,
            token: "t".into(),
            version: "6.1.0".into(),
            app_version: app_version.map(str::to_string),
            persistent: true,
        }
    }

    fn health(running_jobs: u64) -> Health {
        Health {
            version: "6.1.0".into(),
            lease_holder: true,
            running_jobs,
            pid: Some(42),
        }
    }

    #[test]
    fn parses_service_json() {
        let text = r#"{"schemaVersion":1,"pid":42,"port":5123,"token":"abc","version":"6.1.0","startedAt":"x","persistent":true,"appVersion":"0.142.0"}"#;
        assert_eq!(
            parse_service_info(text),
            Some(ServiceInfo {
                pid: 42,
                port: 5123,
                token: "abc".into(),
                version: "6.1.0".into(),
                app_version: Some("0.142.0".into()),
                persistent: true
            })
        );
        assert_eq!(
            parse_service_info(r#"{"schemaVersion":2,"pid":1,"port":1,"token":"a"}"#),
            None
        );
        assert_eq!(parse_service_info("not json"), None);
    }

    #[test]
    fn parses_health_responses() {
        let ok = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"version\":\"6.1.0\",\"schemaVersion\":1,\"leaseHolder\":true,\"runningJobs\":2,\"persistent\":true,\"pid\":42}";
        assert_eq!(parse_health_response(ok), Some(health(2)));
        let chunked = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n4e\r\n{\"version\":\"6.1.0\",\"leaseHolder\":true,\"runningJobs\":2,\"pid\":42}\r\n0\r\n\r\n";
        assert_eq!(parse_health_response(chunked), Some(health(2)));
        assert_eq!(
            parse_health_response("HTTP/1.1 401 Unauthorized\r\n\r\n{}"),
            None
        );
    }

    #[test]
    fn decides_attach_replace_or_launch() {
        let v = "0.142.0";
        let same = info(Some(v));
        assert_eq!(
            decide(Some(&same), true, Some(&health(0)), v),
            Decision::Attach
        );
        assert_eq!(
            decide(Some(&same), false, Some(&health(0)), v),
            Decision::Launch
        );
        assert_eq!(decide(None, false, None, v), Decision::Launch);
        assert_eq!(decide(Some(&same), true, None, v), Decision::Launch);
        let not_persistent = ServiceInfo {
            persistent: false,
            ..same.clone()
        };
        assert_eq!(
            decide(Some(&not_persistent), true, Some(&health(0)), v),
            Decision::Launch
        );
        let other_pid = Health {
            pid: Some(7),
            ..health(0)
        };
        assert_eq!(
            decide(Some(&same), true, Some(&other_pid), v),
            Decision::Launch
        );
        // Older or CLI-started: replace when idle, attach while jobs run.
        let older = info(Some("0.141.9"));
        assert_eq!(
            decide(Some(&older), true, Some(&health(0)), v),
            Decision::Replace
        );
        assert!(matches!(
            decide(Some(&older), true, Some(&health(1)), v),
            Decision::AttachMismatch(_)
        ));
        assert_eq!(
            decide(Some(&info(None)), true, Some(&health(0)), v),
            Decision::Replace
        );
        // Newer: never downgrade.
        assert!(matches!(
            decide(Some(&info(Some("0.150.0"))), true, Some(&health(0)), v),
            Decision::AttachMismatch(_)
        ));
    }

    #[test]
    fn compares_versions_numerically() {
        assert!(version_cmp("0.142.0", "0.99.9").is_gt());
        assert!(version_cmp("0.142.0", "0.142.0").is_eq());
        assert!(version_cmp("1.0.0-beta", "1.0.1").is_lt());
    }

    #[test]
    fn the_sweep_spares_the_service_and_its_children() {
        let snap = vec![
            ProcInfo {
                pid: 42,
                ppid: 1,
                pgid: 42,
                command: "node app-sidecar.mjs".into(),
            },
            ProcInfo {
                pid: 43,
                ppid: 42,
                pgid: 42,
                command: "mcp-server".into(),
            },
            ProcInfo {
                pid: 44,
                ppid: 43,
                pgid: 42,
                command: "child".into(),
            },
            ProcInfo {
                pid: 50,
                ppid: 1,
                pgid: 50,
                command: "node app-sidecar.mjs".into(),
            },
        ];
        assert_eq!(
            spare_service(vec![42, 43, 44, 50], &snap, Some(42)),
            vec![50]
        );
        assert_eq!(spare_service(vec![42, 50], &snap, None), vec![42, 50]);
    }

    /// The real launch path against the workspace sidecar (needs `pnpm build`).
    /// Run alone: `cargo test play_service_real_launch -- --ignored` (it sets HOME).
    #[test]
    #[ignore]
    fn play_service_real_launch() {
        let home = std::env::temp_dir().join(format!("ez-play-tauri-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        std::env::set_var("USERPROFILE", &home);
        let dir = play_dir();
        assert!(dir.starts_with(&home));
        let script = crate::workspace_sidecar();
        let info = ensure(Path::new("node"), &script, "tok-123", "0.142.0").expect("launch");
        assert_eq!(info.token, "tok-123");
        assert_eq!(info.app_version.as_deref(), Some("0.142.0"));
        assert!(info.persistent);
        assert_eq!(inspect(&dir, "0.142.0").1, Decision::Attach);
        assert_eq!(protected_service_pid(), Some(info.pid));
        // A newer app replaces the idle older service.
        assert_eq!(inspect(&dir, "0.143.0").1, Decision::Replace);
        let next = ensure(Path::new("node"), &script, "tok-456", "0.143.0").expect("replace");
        assert_ne!(next.pid, info.pid);
        assert!(!pid_alive(info.pid));
        assert!(stop_gracefully(&next));
        assert_eq!(read_service_info(&dir), None);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn probes_a_real_loopback_server() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let n = sock.read(&mut buf).unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = r#"{"version":"6.1.0","schemaVersion":1,"leaseHolder":true,"runningJobs":0,"pid":42}"#;
            let _ = write!(
                sock,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            req
        });
        let got = probe_health(port, "secret", Duration::from_secs(2));
        let req = server.join().unwrap();
        assert!(req.starts_with("GET /play/v1/health HTTP/1.1"));
        assert!(req.contains("x-ez-token: secret"));
        assert_eq!(got, Some(health(0)));
    }
}
