# Architecture

The v2.6.0 upstream profile downloader in src-tauri/src/config/prfitem.rs runs links::convert before the shared subscription decoder. Native YAML passes through. Share links are converted locally. The standard profile store remains sensitive, including downloaded node credentials. Keep that directory out of version control and diagnostic exports.

src/pages/applications.tsx consumes the Tauri commands in src-tauri/src/ipc.rs. discovery.rs enumerates Windows programs on a blocking worker, maintains a memory cache and groups records by executable path. User-selected helper paths share the parent route. A process name alone cannot disambiguate installations. Discord version directories use a numeric app-* path segment. Browsers and Telegram normally keep stable executable paths. Steam helpers require additional paths. Store package versions and helper changes need rechecking.

app_routes.rs persists app-routing.json under the fork data directory. Saving serializes changes, renames a temporary file, requests a forced configuration update and restores the previous settings if rejected. enhance/mod.rs applies routes after profile scripts and merges. Inactive routing leaves the generated map untouched. Active routing requests rule mode and process lookup. PROCESS-PATH-REGEX rules precede the original rules in custom mode. Other modes terminate with MATCH. Single-node select, fallback and url-test groups reference inline proxies by name. Missing selections fail closed inside the running core unless another policy was selected. Reused proxy names are not cryptographic node identities.

The layout monitor samples Mihomo through its existing plugin. HTTPS latency, TUN flag and connection chains have different meanings. The monitor needs a live webview. Counters cover observed active connections. Region labels are inferred from names. Tray tooltip reflects monitor output.

REJECT cannot prevent traffic bypass after a process crash. An independent fail-closed design would need persistent Windows filtering outside Mihomo, explicit exemptions for bootstrap and recovery, and a separately tested cleanup path. No persistent filters are installed here.

## Manual IP check

An active app list adds a single authenticated HTTP listener bound to an ephemeral IPv4 loopback port. Each app group has a fresh random credential per render. IN-NAME plus IN-USER routes its check to the group, with unmatched requests on that listener rejected. The command only contacts the fixed Cloudflare trace HTTPS endpoint after a user click, refuses redirects, validates the response IP and returns IP and country. Treat the runtime YAML as sensitive. The check confirms the group exit, while actual process traffic is evaluated independently from connection chains. Disabling app routing removes this listener at the next successful configuration application.
