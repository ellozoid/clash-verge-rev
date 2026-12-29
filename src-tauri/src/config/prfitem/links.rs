//! Local conversion for providers returning share links instead of Clash YAML.
//! Never propagate URL parsing errors or original links to diagnostics.
use anyhow::{Result, bail};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD},
};
use percent_encoding::percent_decode_str;
use serde_yaml_ng::{Mapping, Value};
use std::collections::{HashMap, HashSet};
use tauri::Url;

pub(super) struct Conversion {
    pub yaml: String,
    pub skipped: Vec<String>,
}

fn is_link(input: &str) -> bool {
    input.split_once("://").is_some_and(|(scheme, _)| {
        !scheme.is_empty()
            && scheme
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'+'))
    })
}

fn decode(input: &str) -> Option<String> {
    let compact: Vec<_> = input.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    [STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD]
        .iter()
        .find_map(|engine| engine.decode(&compact).ok())
        .and_then(|bytes| String::from_utf8(bytes).ok())
}

pub(super) fn convert(body: &str) -> Result<Option<Conversion>> {
    let raw = body.trim_start_matches('\u{feff}').trim();
    let decoded;
    let input = if raw.contains(':') {
        raw
    } else if let Some(data) = decode(raw) {
        decoded = data;
        decoded.trim_start_matches('\u{feff}').trim()
    } else {
        return Ok(None);
    };
    let lines = input
        .lines()
        .map(str::trim)
        .enumerate()
        .filter(|(_, l)| !l.is_empty() && !l.starts_with('#'));
    if !lines.clone().next().is_some_and(|(_, line)| is_link(line)) {
        return Ok(None);
    }
    let mut proxies = Vec::new();
    let mut names = HashSet::new();
    let mut skipped = Vec::new();
    let mut next = HashMap::new();
    for (index, line) in lines {
        let n = index + 1;
        if n > 10000 {
            bail!("Too many subscription lines")
        }
        match parse(line) {
            Ok((base, mut proxy)) => {
                let mut name = base.clone();
                let counter = next.entry(base.clone()).or_insert(1);
                while !names.insert(name.clone()) {
                    *counter += 1;
                    name = format!("{base} ({counter})");
                }
                proxy.insert("name".into(), name.into());
                proxies.push(Value::Mapping(proxy));
            }
            Err(reason) => skipped.push(format!("#{n} {reason}")),
        }
    }
    if proxies.is_empty() {
        bail!(
            "No usable subscription servers: {}",
            skipped.iter().take(6).cloned().collect::<Vec<_>>().join(", ")
        )
    }
    let mut root = Mapping::new();
    root.insert("proxies".into(), Value::Sequence(proxies));
    let yaml = serde_yaml_ng::to_string(&root).map_err(|_| anyhow::anyhow!("Cannot serialize subscription"))?;
    Ok(Some(Conversion { yaml, skipped }))
}

fn parse(line: &str) -> Result<(String, Mapping), &'static str> {
    let url = Url::parse(line).map_err(|_| "invalid link")?;
    let host = url.host_str().ok_or("missing host")?.trim_matches(['[', ']']);
    let user = percent_decode_str(url.username())
        .decode_utf8()
        .map_err(|_| "invalid user")?;
    if user.is_empty() || host.is_empty() {
        return Err("missing credentials or host");
    }
    let name = percent_decode_str(url.fragment().unwrap_or("")).decode_utf8_lossy();
    let name = if name.trim().is_empty() {
        format!("{} {host}", url.scheme())
    } else {
        name.trim().to_owned()
    };
    let q: HashMap<_, _> = url.query_pairs().collect();
    let get = |key: &str| q.get(key).map(|v| v.as_ref()).unwrap_or("");
    let mut p = Mapping::new();
    p.insert("server".into(), host.into());
    let port = match (url.port(), url.scheme()) {
        (Some(0), _) => return Err("invalid port"),
        (Some(port), _) => port,
        (None, "hy2" | "hysteria2") => 443,
        _ => return Err("missing port"),
    };
    p.insert("port".into(), port.into());
    p.insert("udp".into(), true.into());
    if !get("alpn").is_empty() {
        p.insert(
            "alpn".into(),
            Value::Sequence(get("alpn").split(',').map(Value::from).collect()),
        );
    }
    let mut copy = |key: &str, field: &str| {
        if !get(key).is_empty() {
            p.insert(field.into(), get(key).into());
        }
    };
    match url.scheme() {
        "vless" => {
            copy("sni", "servername");
            copy("fp", "client-fingerprint");
            copy("flow", "flow");
            if url.password().is_some() || !matches!(get("headerType"), "" | "none") {
                return Err("unsupported VLESS options");
            }
            let id = user.replace('-', "");
            if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("invalid VLESS identifier");
            }
            if !matches!(get("encryption"), "" | "none") {
                p.insert("encryption".into(), get("encryption").into());
            }
            p.insert("type".into(), "vless".into());
            p.insert("uuid".into(), user.into_owned().into());
            match get("security") {
                "" | "none" => {}
                "tls" | "reality" => {
                    p.insert("tls".into(), true.into());
                    if get("security") == "reality" {
                        if get("pbk").is_empty() {
                            return Err("missing REALITY key");
                        }
                        let mut reality = Mapping::new();
                        reality.insert("public-key".into(), get("pbk").into());
                        reality.insert("short-id".into(), get("sid").into());
                        p.insert("reality-opts".into(), Value::Mapping(reality));
                    }
                }
                _ => return Err("unsupported VLESS security"),
            }
            match get("type") {
                "" | "tcp" | "raw" => {
                    p.insert("network".into(), "tcp".into());
                }
                "xhttp" | "splithttp" => {
                    let mut opts = Mapping::new();
                    if !get("extra").is_empty() {
                        xhttp_extra(get("extra"), &mut opts)?;
                    }
                    for key in ["path", "host", "mode"] {
                        if !get(key).is_empty() {
                            opts.insert(key.into(), get(key).into());
                        }
                    }
                    p.insert("network".into(), "xhttp".into());
                    p.insert("xhttp-opts".into(), Value::Mapping(opts));
                }
                _ => return Err("unsupported VLESS transport"),
            }
        }
        "hy2" | "hysteria2" => {
            if !get("pinSHA256").is_empty() || !get("mport").is_empty() {
                return Err("unsupported Hysteria2 options");
            }
            copy("sni", "sni");
            copy("obfs", "obfs");
            copy("obfs-password", "obfs-password");
            let password = if let Some(pass) = url.password() {
                format!(
                    "{user}:{}",
                    percent_decode_str(pass).decode_utf8().map_err(|_| "invalid auth")?
                )
            } else {
                user.into_owned()
            };
            p.insert("type".into(), "hysteria2".into());
            p.insert("password".into(), password.into());
        }
        _ => return Err("unsupported protocol"),
    }
    // A feed must not silently disable certificate validation.
    if ["insecure", "allowInsecure"]
        .iter()
        .any(|k| matches!(get(k), "1" | "true"))
    {
        return Err("insecure TLS requested");
    }
    Ok((name, p))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_yaml_is_untouched() -> Result<()> {
        assert!(convert("# profile\nproxies: []\n")?.is_none());
        Ok(())
    }
    #[test]
    fn raw_and_encoded_links() -> Result<()> {
        let id = format!("{:032x}", std::process::id());
        let raw = format!(
            "vless://{id}@a.invalid:443?security=tls&type=tcp#Demo%20A\nhy2://{id}@[::1]:443#Demo%20A\nvless://{id}@b.invalid:443?type=xhttp&path=%2Fa&security=tls#B\nvless://{id}@b.invalid:443?type=unknown"
        );
        for input in [STANDARD.encode(&raw), URL_SAFE_NO_PAD.encode(&raw), raw] {
            let result = convert(&input)?.ok_or_else(|| anyhow::anyhow!("not recognized"))?;
            let yaml: Value = serde_yaml_ng::from_str(&result.yaml)?;
            let proxies = &yaml["proxies"];
            assert_eq!(proxies[0]["name"], "Demo A");
            assert_eq!(proxies[0]["tls"], true);
            assert_eq!(proxies[1]["name"], "Demo A (2)");
            assert_eq!(proxies[1]["server"], "::1");
            assert_eq!(proxies[2]["xhttp-opts"]["path"], "/a");
            assert_eq!(result.skipped, ["#4 unsupported VLESS transport"]);
        }
        Ok(())
    }
    #[test]
    fn rejects_empty_conversion_without_echoing_input() {
        let result = convert("vless://bad@host.invalid:1?security=tls");
        assert!(result.is_err_and(|e| !e.to_string().contains("host.invalid")));
    }
}

fn xhttp_extra(input: &str, opts: &mut Mapping) -> Result<(), &'static str> {
    use serde_json::Value as J;
    fn fields(source: &J, target: &mut Mapping, keys: &[(&str, &str)]) {
        for &(from, to) in keys {
            if let Some(value) = source.get(from).filter(|v| !v.is_null())
                && let Ok(v) = serde_yaml_ng::to_value(value)
            {
                target.insert(to.into(), v);
            }
        }
    }
    fn reuse(extra: &J, out: &mut Mapping) {
        if let Some(mux) = extra.get("xmux") {
            let mut settings = Mapping::new();
            fields(
                mux,
                &mut settings,
                &[
                    ("maxConcurrency", "max-concurrency"),
                    ("maxConnections", "max-connections"),
                    ("cMaxReuseTimes", "c-max-reuse-times"),
                    ("hKeepAlivePeriod", "h-keep-alive-period"),
                    ("hMaxRequestTimes", "h-max-request-times"),
                    ("hMaxReusableSecs", "h-max-reusable-secs"),
                ],
            );
            out.insert("reuse-settings".into(), settings.into());
        }
    }
    let extra: J = serde_json::from_str(input).map_err(|_| "invalid XHTTP extra")?;
    if !extra.is_object() {
        return Err("invalid XHTTP extra");
    }
    fields(
        &extra,
        opts,
        &[
            ("noGRPCHeader", "no-grpc-header"),
            ("scMaxEachPostBytes", "sc-max-each-post-bytes"),
            ("scMinPostsIntervalMs", "sc-min-posts-interval-ms"),
            ("xPaddingBytes", "x-padding-bytes"),
            ("headers", "headers"),
        ],
    );
    reuse(&extra, opts);
    if let Some(d) = extra.get("downloadSettings").filter(|v| !v.is_null()) {
        if d["network"] != "xhttp"
            || d["security"] != "reality"
            || d["realitySettings"]["publicKey"].as_str().is_none_or(str::is_empty)
        {
            return Err("unsupported XHTTP download settings");
        }
        let mut down = Mapping::new();
        fields(d, &mut down, &[("address", "server"), ("port", "port")]);
        let x = &d["xhttpSettings"];
        fields(
            x,
            &mut down,
            &[("path", "path"), ("host", "host"), ("headers", "headers")],
        );
        reuse(&x["extra"], &mut down);
        let r = &d["realitySettings"];
        fields(
            r,
            &mut down,
            &[("fingerprint", "client-fingerprint"), ("serverName", "servername")],
        );
        let mut reality = Mapping::new();
        fields(r, &mut reality, &[("publicKey", "public-key"), ("shortId", "short-id")]);
        down.insert("tls".into(), true.into());
        down.insert("reality-opts".into(), reality.into());
        opts.insert("download-settings".into(), down.into());
    }
    Ok(())
}

#[test]
fn xhttp_preserves_nested_settings_without_accepting_unknown_security() -> Result<()> {
    let mut opts = Mapping::new();
    xhttp_extra(r#"{"noGRPCHeader":true,"xmux":{"maxConcurrency":"2-4"}}"#, &mut opts)
        .map_err(anyhow::Error::msg)?;
    assert_eq!(opts["no-grpc-header"], true);
    assert_eq!(opts["reuse-settings"]["max-concurrency"], "2-4");
    assert!(xhttp_extra(r#"{"downloadSettings":{"security":"unknown"}}"#, &mut opts).is_err());
    Ok(())
}
