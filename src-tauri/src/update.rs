//! Updates come from the GitHub releases of this project. The installer is
//! checked against the checksum published with the release before it is started.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A small file on the newest release, in the same form as GitHub's own answer.
const LATEST: &str = "https://github.com/Mahim43/clutch/releases/latest/download/latest.json";
/// Only a fallback: it allows 60 questions an hour for everyone behind one address.
const API: &str = "https://api.github.com/repos/Mahim43/clutch/releases/latest";
const FILES: &str = "https://github.com/Mahim43/clutch/releases/download/";
const MAX_SIZE: u64 = 500 << 20;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Update {
    pub version: String,
    pub notes: String,
    pub size: u64,
    #[serde(skip)]
    url: String,
    #[serde(skip)]
    sha256: String,
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_recv_response(Some(Duration::from_secs(20)))
        .user_agent("Clutch")
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
        .build()
        .into()
}

/// The newer version, if there is one.
pub fn check(current: &str) -> Result<Option<Update>, String> {
    // Only test builds can be pointed somewhere else.
    #[cfg(debug_assertions)]
    let (sources, files) = match std::env::var("CLUTCH_UPDATE_BASE") {
        Ok(b) => ([format!("{b}/latest.json"), format!("{b}/api")], format!("{b}/")),
        Err(_) => ([LATEST.to_string(), API.to_string()], FILES.to_string()),
    };
    #[cfg(not(debug_assertions))]
    let (sources, files) = ([LATEST, API], FILES);
    let read = |url: &str| parse(&fetch(url)?, current, &files);
    read(&sources[0]).or_else(|_| read(&sources[1]))
}

fn fetch(url: &str) -> Result<String, String> {
    agent()
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .call()
        .and_then(|mut r| r.body_mut().read_to_string())
        .map_err(|e| match e {
            ureq::Error::StatusCode(404) => "No public release was found on GitHub".to_string(),
            ureq::Error::StatusCode(403 | 429) => "GitHub is not answering right now. Try again in an hour".to_string(),
            ureq::Error::StatusCode(c) => format!("GitHub answered with error {c}"),
            _ => "GitHub could not be reached".to_string(),
        })
}

fn numbers(v: &str) -> Option<[u32; 3]> {
    let mut p = v.trim_start_matches('v').split('.').map(|n| n.parse().ok());
    let out = [p.next()??, p.next()??, p.next()??];
    p.next().is_none().then_some(out)
}

fn parse(text: &str, current: &str, files: &str) -> Result<Option<Update>, String> {
    let bad = || "The release on GitHub is incomplete".to_string();
    let v: serde_json::Value = serde_json::from_str(text).map_err(|_| bad())?;
    let tag = v["tag_name"].as_str().ok_or_else(bad)?;
    let (new, old) = (numbers(tag).ok_or_else(bad)?, numbers(current).ok_or_else(bad)?);
    if new <= old {
        return Ok(None);
    }
    let a = v["assets"].as_array().and_then(|a| a.iter().find(|a| a["name"].as_str().is_some_and(|n| n.ends_with("-setup.exe")))).ok_or_else(bad)?;
    let url = a["browser_download_url"].as_str().filter(|u| u.starts_with(files)).ok_or_else(bad)?;
    let sha256 = a["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).filter(|d| d.len() == 64).ok_or_else(bad)?;
    let size = a["size"].as_u64().filter(|s| (1..MAX_SIZE).contains(s)).ok_or_else(bad)?;
    // The install steps on the release page make no sense inside the app.
    let notes = v["body"].as_str().unwrap_or("").split("**Install**").next().unwrap_or("").trim().to_string();
    Ok(Some(Update { version: tag.trim_start_matches('v').into(), notes, size, url: url.into(), sha256: sha256.to_lowercase() }))
}

pub fn download(u: &Update, dir: &Path, mut progress: impl FnMut(u32)) -> Result<PathBuf, String> {
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).map_err(|e| format!("The update could not be saved: {e}"))?;
    let lost = |_| "The download was interrupted. Try again".to_string();
    let mut body = agent().get(&u.url).call().map_err(lost)?.into_body().into_with_config().limit(MAX_SIZE).reader();
    let path = dir.join(format!("Clutch_{}-setup.exe", u.version));
    let mut file = std::fs::File::create(&path).map_err(|e| format!("The update could not be saved: {e}"))?;
    let (mut hash, mut buf, mut got, mut shown) = (Sha256::new(), vec![0u8; 1 << 16], 0u64, 101);
    loop {
        let n = body.read(&mut buf).map_err(|_| "The download was interrupted. Try again".to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(|e| format!("The update could not be saved: {e}"))?;
        got += n as u64;
        let pct = (got * 100 / u.size).min(100) as u32;
        if pct != shown {
            shown = pct;
            progress(pct);
        }
    }
    drop(file);
    let sum: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got != u.size || sum != u.sha256 {
        let _ = std::fs::remove_file(&path);
        return Err("The downloaded file was damaged, so it was not installed. Try again".into());
    }
    Ok(path)
}

/// Start the installer with only a progress bar. It opens Clutch again when done.
pub fn install(setup: &Path) -> Result<(), String> {
    std::process::Command::new(setup).args(["/P", "/R", "/UPDATE"]).spawn().map(|_| ()).map_err(|e| format!("The installer could not start: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, url: &str, digest: &str) -> String {
        serde_json::json!({"tag_name": tag, "body": "**New**\n- Thing\n\n**Install**\n1. x",
            "assets": [{"name": "notes.txt"}, {"name": "Clutch_x64-setup.exe", "size": 5, "browser_download_url": url, "digest": digest}]}).to_string()
    }

    #[test]
    fn only_newer_versions_count() {
        let (u, d) = (format!("{FILES}v0.1.10/a-setup.exe"), format!("sha256:{}", "a".repeat(64)));
        let got = parse(&release("v0.1.10", &u, &d), "0.1.9", FILES).unwrap().unwrap();
        assert_eq!((got.version.as_str(), got.notes.as_str()), ("0.1.10", "**New**\n- Thing"));
        assert_eq!(parse(&release("v0.1.10", &u, &d), "0.1.10", FILES), Ok(None));
        assert_eq!(parse(&release("v0.1.10", &u, &d), "0.2.0", FILES), Ok(None));
    }

    /// Needs CLUTCH_UPDATE_BASE set to a test server that offers a newer version.
    #[test]
    #[ignore]
    fn end_to_end() {
        let u = check("0.0.1").unwrap().unwrap();
        let mut last = 0;
        let f = download(&u, &std::env::temp_dir().join("clutch-e2e"), |p| last = p).unwrap();
        assert_eq!(last, 100);
        install(&f).unwrap();
        let broken = Update { sha256: "0".repeat(64), ..u };
        assert!(download(&broken, &std::env::temp_dir().join("clutch-e2e2"), |_| {}).unwrap_err().contains("damaged"));
    }

    #[test]
    fn refuses_other_sources_and_missing_checksums() {
        let d = format!("sha256:{}", "a".repeat(64));
        assert!(parse(&release("v9.0.0", "https://evil.example/a-setup.exe", &d), "0.1.0", FILES).is_err());
        assert!(parse(&release("v9.0.0", &format!("{FILES}a-setup.exe"), ""), "0.1.0", FILES).is_err());
        assert!(parse("{}", "0.1.0", FILES).is_err());
    }
}
