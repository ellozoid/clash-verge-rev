use crate::{core::CoreManager, utils::dirs};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_yaml_ng::{Mapping, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::ErrorKind,
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    active: bool,
    mode: String,
    default_server: String,
    interval: u32,
    favorites: Vec<String>,
    apps: Vec<Route>,
    #[serde(default)]
    identities: BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize)]
struct Route {
    id: String,
    name: String,
    paths: Vec<String>,
    enabled: bool,
    server: String,
    country: String,
    policy: String,
    backup: String,
    members: Vec<String>,
}

pub(crate) fn is_active() -> bool {
    read().is_ok_and(|settings| settings.active)
}

fn read() -> Result<Settings> {
    let file = dirs::app_home_dir()?.join("app-routing.json");
    match fs::read(file) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Settings {
            active: false,
            mode: "selected".into(),
            default_server: String::new(),
            interval: 20,
            favorites: vec![],
            apps: vec![],
            identities: BTreeMap::new(),
        }),
        Err(e) => Err(e.into()),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn app_routes() -> Result<String, String> {
    let runtime = crate::config::Config::runtime().await.latest_arc();
    read()
        .and_then(|mut s| {
            if let Some(config) = runtime.config.as_ref() {
                s.resolve(config);
            }
            s.identities.clear();
            Ok(serde_json::to_string(&s)?)
        })
        .map_err(|e| e.to_string())
}

fn persist(settings: &Settings) -> Result<()> {
    let file = dirs::app_home_dir()?.join("app-routing.json");
    let tmp = file.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec(settings)?)?;
    fs::rename(tmp, file)?;
    Ok(())
}

async fn save(json: &str) -> Result<()> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    let mut next: Settings = serde_json::from_str(json)?;
    let old = read()?;
    validate(&next)?;
    next.identities = old.identities.clone();
    if let Some(config) = crate::config::Config::runtime().await.latest_arc().config.as_ref() {
        next.remember(config);
    }
    persist(&next)?;
    if old.active || next.active {
        let result = CoreManager::global().update_config_forced().await;
        if !matches!(&result,Ok(status) if status.is_valid()) {
            persist(&old)?;
            anyhow::bail!(
                "Routing update failed: {}",
                result.map(|s| s.to_string()).unwrap_or_else(|e| e.to_string())
            )
        }
    }
    Ok(())
}
#[tauri::command]
#[specta::specta]
pub async fn save_app_routes(json: String) -> Result<(), String> {
    save(&json).await.map_err(|e| e.to_string())
}

fn validate(s: &Settings) -> Result<()> {
    ensure!(
        matches!(s.mode.as_str(), "selected" | "custom" | "all"),
        "Invalid routing mode"
    );
    ensure!((15..=300).contains(&s.interval), "Invalid probe interval");
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    for a in &s.apps {
        ensure!(
            !a.id.is_empty() && a.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && ids.insert(&a.id),
            "Invalid or duplicate ID"
        );
        ensure!(
            matches!(a.policy.as_str(), "block" | "backup" | "direct" | "country"),
            "Invalid failure policy"
        );
        ensure!(!a.paths.is_empty(), "Missing process path");
        for p in &a.paths {
            ensure!(
                p.to_lowercase().ends_with(".exe")
                    && p.contains('\\')
                    && !p.contains(['\n', '\r', '\0'])
                    && paths.insert(pattern(p).to_lowercase()),
                "Invalid or duplicate executable path"
            );
        }
    }
    Ok(())
}

fn pattern(path: &str) -> String {
    let mut out = String::from("(?i)^");
    for (i, part) in path.split('\\').enumerate() {
        if i > 0 {
            out.push_str(r"\\");
        }
        if part
            .strip_prefix("app-")
            .is_some_and(|v| v.contains('.') && v.chars().all(|c| c.is_ascii_digit() || c == '.'))
        {
            out.push_str(r"app-[0-9.]+");
            continue;
        }
        for ch in part.chars() {
            if matches!(ch, ',' | '(' | ')' | ' ') {
                out.push_str(&format!("\\x{:02x}", ch as u32));
                continue;
            }
            if ".+*?^$|[]{}".contains(ch) {
                out.push('\\')
            }
            out.push(ch);
        }
    }
    out.push('$');
    out
}

// Match a renamed node only when exactly one endpoint still has the same
// transport and address. Never copy credentials into the settings file.
fn endpoints(config: &Mapping) -> BTreeMap<String, String> {
    use sha2::{Digest as _, Sha256};
    config
        .get("proxies")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let name = p.get("name")?.as_str()?;
            let mut h = Sha256::new();
            for field in ["type", "server", "port", "network", "servername", "sni", "tls"] {
                let value = p.get(field).unwrap_or(&Value::Null);
                h.update(serde_json::to_vec(value).ok()?);
                h.update([0]);
            }
            Some((
                name.to_owned(),
                h.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>(),
            ))
        })
        .collect()
}

impl Settings {
    fn remember(&mut self, config: &Mapping) {
        let nodes = endpoints(config);
        let mut ids = BTreeMap::new();
        let routes = self
            .apps
            .iter()
            .flat_map(|a| [&a.server, &a.backup].into_iter().chain(&a.members));
        for name in routes.chain(&self.favorites).chain([&self.default_server]) {
            if let Some(id) = nodes.get(name).or_else(|| self.identities.get(name)) {
                ids.insert(name.clone(), id.clone());
            }
        }
        self.identities = ids;
    }
    fn resolve(&mut self, config: &Mapping) {
        if self.identities.is_empty() {
            return;
        }
        let nodes = endpoints(config);
        let fix = |name: &mut String| {
            if name.is_empty() || nodes.contains_key(name) {
                return;
            }
            let Some(id) = self.identities.get(name) else { return };
            let mut candidates = nodes.iter().filter(|(_, key)| *key == id);
            if let Some((replacement, _)) = candidates.next()
                && candidates.next().is_none()
            {
                name.clone_from(replacement);
            }
        };
        fix(&mut self.default_server);
        self.favorites.iter_mut().for_each(fix);
        for app in &mut self.apps {
            fix(&mut app.server);
            fix(&mut app.backup);
            app.members.iter_mut().for_each(fix);
        }
    }
}

pub fn apply(config: &mut Mapping) -> Result<()> {
    let mut settings = read()?;
    settings.resolve(config);
    render(config, &settings)?;
    add_probe(config, &settings)
}

const PROBE: &str = "AR-ExitProbe";

// Only the app's local HTTP probe enters these rules. Unmatched probe users cannot
// fall through to the profile's MATCH rule.
fn add_probe(config: &mut Mapping, settings: &Settings) -> Result<()> {
    if !settings.active || settings.apps.is_empty() {
        return Ok(());
    }
    let listeners = config
        .entry("listeners".into())
        .or_insert_with(|| Value::Sequence(vec![]))
        .as_sequence_mut()
        .ok_or_else(|| anyhow::anyhow!("Invalid listeners"))?;
    ensure!(
        !listeners.iter().any(|entry| entry["name"] == PROBE),
        "Probe listener collision"
    );
    let local = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    let port = local.local_addr()?.port();
    let mut users = Vec::new();
    let mut rules = Vec::new();
    for app in &settings.apps {
        let group = format!("AR-{}", app.id);
        let mut bytes = [0u8; 24];
        getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("Cannot initialize local probe"))?;
        use base64::Engine as _;
        let password = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
        users.push(serde_json::json!({"username":group,"password":password}));
        rules.push(Value::String(format!(
            "AND,((IN-NAME,{PROBE}),(IN-USER,{group})),{group}"
        )));
    }
    rules.push(Value::String(format!("IN-NAME,{PROBE},REJECT")));
    listeners.push(serde_yaml_ng::to_value(serde_json::json!({
        "name":PROBE,"type":"http","listen":"127.0.0.1","port":port,"users":users
    }))?);
    rules.append(
        config["rules"]
            .as_sequence_mut()
            .ok_or_else(|| anyhow::anyhow!("Invalid rules"))?,
    );
    config.insert("rules".into(), Value::Sequence(rules));
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn route_exit_ip(id: String) -> Result<String, String> {
    let group = format!("AR-{id}");
    let runtime = crate::config::Config::runtime().await.latest_arc();
    let listener = runtime
        .config
        .as_ref()
        .and_then(|cfg| cfg.get("listeners"))
        .and_then(Value::as_sequence)
        .and_then(|ls| ls.iter().find(|l| l["name"] == PROBE && l["listen"] == "127.0.0.1"))
        .ok_or("Probe unavailable")?;
    let user = listener["users"]
        .as_sequence()
        .and_then(|users| users.iter().find(|u| u["username"] == group.as_str()))
        .ok_or("Unknown route")?;
    let port = listener["port"].as_u64().ok_or("Missing port")?;
    let proxy = reqwest::Proxy::https(format!("http://127.0.0.1:{port}"))
        .map_err(|_| "Invalid probe")?
        .basic_auth(&group, user["password"].as_str().ok_or("Probe unavailable")?);
    let client = reqwest::Client::builder()
        .no_proxy()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|_| "Probe unavailable")?;
    let response = client
        .get("https://www.cloudflare.com/cdn-cgi/trace")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "HTTPS failed")?;
    let text = response.text().await.map_err(|_| "No response")?;
    let ip = text
        .lines()
        .find_map(|s| s.strip_prefix("ip="))
        .and_then(|s| s.parse::<std::net::IpAddr>().ok())
        .ok_or("No IP")?;
    let loc = text
        .lines()
        .find_map(|s| s.strip_prefix("loc="))
        .filter(|s| s.len() == 2 && s.bytes().all(|b| b.is_ascii_uppercase()))
        .unwrap_or("??");
    Ok(format!("{ip} · {loc}"))
}

fn render(config: &mut Mapping, s: &Settings) -> Result<()> {
    if !s.active {
        return Ok(());
    }
    validate(s)?;
    let names = |key: &str| {
        config
            .get(key)
            .and_then(Value::as_sequence)
            .into_iter()
            .flatten()
            .filter_map(|v| v.get("name")?.as_str().map(str::to_owned))
            .collect::<HashSet<_>>()
    };
    let servers = names("proxies");
    let mut taken = names("proxy-groups");
    taken.extend(servers.iter().cloned());
    let valid = |n: &str| servers.contains(n) && !matches!(n, "DIRECT" | "REJECT" | "PASS" | "GLOBAL");
    let mut groups = config.remove("proxy-groups").unwrap_or(Value::Sequence(vec![]));
    let list = groups
        .as_sequence_mut()
        .ok_or_else(|| anyhow::anyhow!("Invalid proxy groups"))?;
    let mut rules = vec![];
    for a in &s.apps {
        let id = format!("AR-{}", a.id);
        ensure!(taken.insert(id.clone()), "Group name collision");
        let mut nodes = Vec::<String>::new();
        if !a.enabled {
            nodes.push("DIRECT".into())
        } else {
            if valid(&a.server) {
                nodes.push(a.server.clone())
            }
            if a.server.is_empty() || a.policy == "country" {
                for n in &a.members {
                    if valid(n) && !nodes.contains(n) {
                        nodes.push(n.clone())
                    }
                }
            }
            if a.policy == "backup" && valid(&a.backup) && !nodes.contains(&a.backup) {
                nodes.push(a.backup.clone())
            }
            if a.policy == "direct" {
                nodes.push("DIRECT".into())
            }
            if nodes.is_empty() {
                nodes.push("REJECT".into())
            }
        }
        let kind = if nodes.len() == 1 {
            "select"
        } else if a.server.is_empty() && !matches!(a.policy.as_str(), "direct" | "backup") {
            "url-test"
        } else {
            "fallback"
        };
        let mut group = serde_json::json!({"name":id,"type":kind,"proxies":nodes});
        if kind != "select" {
            group["url"] = "https://www.gstatic.com/generate_204".into();
            group["interval"] = s.interval.into();
            group["lazy"] = false.into();
        }
        list.push(serde_yaml_ng::to_value(group)?);
        for p in &a.paths {
            rules.push(Value::String(format!("PROCESS-PATH-REGEX,{},{id}", pattern(p))))
        }
    }
    match s.mode.as_str() {
        "custom" => {
            if let Some(mut old) = config.remove("rules") {
                rules.append(old.as_sequence_mut().ok_or_else(|| anyhow::anyhow!("Invalid rules"))?)
            }
        }
        "all" => {
            ensure!(taken.insert("AR_DEFAULT".into()), "Default group collision");
            let node = if valid(&s.default_server) {
                &s.default_server
            } else {
                "REJECT"
            };
            list.push(serde_yaml_ng::to_value(
                serde_json::json!({"type":"select","name":"AR_DEFAULT","proxies":[node]}),
            )?);
            rules.push("MATCH,AR_DEFAULT".into());
        }
        _ => rules.push("MATCH,DIRECT".into()),
    }
    config.insert("mode".into(), "rule".into());
    config.insert("find-process-mode".into(), "always".into());
    config.insert("proxy-groups".into(), groups);
    config.insert("rules".into(), Value::Sequence(rules));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Result<(Mapping, Settings)> {
        let base = serde_yaml_ng::from_str(
            "proxies:\n  - {name: NL, type: socks5, server: 127.0.0.1, port: 39001}\n  - {name: DE, type: socks5, server: 127.0.0.1, port: 39002}\nrules: ['MATCH,REJECT']",
        )?;
        let route = |id: &str, server: &str| Route {
            id: id.into(),
            server: server.into(),
            enabled: true,
            name: id.into(),
            paths: vec![format!(r"C:\{id}\app-1.0\client.exe")],
            policy: "block".into(),
            country: String::new(),
            members: vec![],
            backup: String::new(),
        };
        Ok((
            base,
            Settings {
                identities: BTreeMap::new(),
                active: true,
                mode: "selected".into(),
                apps: vec![route("one", "NL"), route("two", "DE")],
                favorites: vec![],
                interval: 20,
                default_server: "DE".into(),
            },
        ))
    }
    #[test]
    fn rename_requires_unique_endpoint() -> Result<()> {
        let (mut c, mut s) = fixture()?;
        s.remember(&c);
        c["proxies"][0]["name"] = "Amsterdam".into();
        let mut ambiguous = c.clone();
        let mut twin = c["proxies"][0].clone();
        twin["name"] = "Duplicate".into();
        ambiguous["proxies"]
            .as_sequence_mut()
            .ok_or_else(|| anyhow::anyhow!("missing proxies"))?
            .push(twin);
        s.resolve(&ambiguous);
        assert_eq!(s.apps[0].server, "NL");
        s.resolve(&c);
        assert_eq!(s.apps[0].server, "Amsterdam");
        Ok(())
    }
    #[test]
    fn independent_routes() -> Result<()> {
        let (mut c, s) = fixture()?;
        render(&mut c, &serde_json::from_slice(&serde_json::to_vec(&s)?)?)?;
        assert_eq!(c["proxy-groups"][0]["proxies"][0], "NL");
        assert_eq!(c["proxy-groups"][1]["proxies"][0], "DE");
        assert_eq!(c["rules"][2], "MATCH,DIRECT");
        assert_eq!(
            c["rules"][0],
            r"PROCESS-PATH-REGEX,(?i)^C:\\one\\app-[0-9.]+\\client\.exe$,AR-one"
        );
        Ok(())
    }
    #[test]
    fn missing_node_and_explicit_failover() -> Result<()> {
        for (policy, expected) in [
            ("block", "REJECT"),
            ("backup", "DE"),
            ("country", "NL"),
            ("direct", "DIRECT"),
        ] {
            let (mut c, mut s) = fixture()?;
            let a = &mut s.apps[0];
            a.policy = policy.into();
            a.server = "removed".into();
            a.backup = "DE".into();
            a.members = vec!["NL".into()];
            render(&mut c, &s)?;
            assert_eq!(c["proxy-groups"][0]["proxies"][0], expected);
        }
        Ok(())
    }
    #[test]
    fn modes_and_duplicate_paths() -> Result<()> {
        let (c, mut s) = fixture()?;
        for (mode, expected) in [("custom", "MATCH,REJECT"), ("all", "MATCH,AR_DEFAULT")] {
            let mut cfg = c.clone();
            s.mode = mode.into();
            s.apps[1].enabled = false;
            render(&mut cfg, &s)?;
            assert_eq!(cfg["rules"][2], expected);
            assert_eq!(cfg["proxy-groups"][1]["proxies"][0], "DIRECT");
        }
        s.apps[1].paths = s.apps[0].paths.clone();
        assert!(validate(&s).is_err());
        s.active = false;
        let mut cfg = c.clone();
        render(&mut cfg, &s)?;
        assert_eq!(cfg, c);
        Ok(())
    }
    #[test]
    fn mihomo_validation() -> Result<()> {
        let Some(binary) = std::env::var_os("ROUTING_TEST_MIHOMO") else {
            return Ok(());
        };
        let (mut c, mut s) = fixture()?;
        s.apps[0].policy = "direct".into();
        s.apps[1].server.clear();
        s.apps[1].members = vec!["DE".into(), "NL".into()];
        render(&mut c, &s)?;
        add_probe(&mut c, &s)?;
        let dir = std::env::temp_dir().join(format!("ar-test-{}", std::process::id()));
        fs::create_dir_all(&dir)?;
        let path = dir.join("config.yaml");
        fs::write(&path, serde_yaml_ng::to_string(&c)?)?;
        let status = std::process::Command::new(binary)
            .arg("-t")
            .arg("-d")
            .arg(&dir)
            .arg("-f")
            .arg(&path)
            .status()?;
        fs::remove_file(path)?;
        ensure!(status.success(), "Mihomo rejected generated configuration");
        Ok(())
    }
}

static HEALTH: parking_lot::Mutex<String> = parking_lot::Mutex::new(String::new());
pub fn tooltip(line: &str) -> String {
    let status = HEALTH.lock();
    if status.is_empty() {
        line.into()
    } else {
        format!("{status}\n{line}")
    }
}
#[tauri::command]
#[specta::specta]
pub async fn set_route_health(status: String) -> Result<(), String> {
    *HEALTH.lock() = status.chars().filter(|c| !c.is_control()).take(52).collect();
    crate::core::tray::Tray::global()
        .update_tooltip()
        .await
        .map_err(|e| e.to_string())
}
