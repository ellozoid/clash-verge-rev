# Validation record

Windows x64, tag v2.6.0, Rust 1.100.1, Node 24, pnpm 11.25, Mihomo v1.19.36. The tag was checked out with upstream as the source remote. The original web build succeeded. The native baseline build was started before integration, with subscription work overlapping the tail of compilation. Do not treat it as an isolated runtime regression comparison.

## Automated checks

- Frozen pnpm install, prebuild, TypeScript, Vite production frontend, Vitest (36 tests in 10 files), ESLint on changed UI sources.
- cargo test -p clash-verge --lib -- app_routes config::prfitem discovery passed 11 tests. Set ROUTING_TEST_MIHOMO to the absolute stable binary under src-tauri/sidecar for the real parser check.
- Coverage includes three modes, two same-named executables, JSON round-trip, disabled override, absent nodes, invalid duplicate assignment, failure policies, Windows inventory, native YAML, encoded share links, refresh and User-Agent via loopback.
- The standalone Windows inventory observed 474 executables including 105 WindowsApps paths. 329 had icons. Cached discovery took around 0.1 s. The initial cold run took 21 s.
- Three User-Agent requests to the private provider returned equally sized responses. The default client's response passed conversion and Mihomo validation through stdin with 71 TCP VLESS, 5 XHTTP VLESS and 3 Hysteria2 records. No assertion that every endpoint works. The real feed was exercised through the converter separately from UI import.

## VMware guest

Independent full clone of the Windows lab. Original VM remained off. Use e1000 NAT. The first e1000e startup hit VMware 0xc0000005. VMware Tools can take a few minutes to become responsive. Do not change host proxy, adapters or TUN.

The lab harness compiled the same conversion and rule-rendering functions, feeding selected nodes to the bundled core with TUN mixed stack, rule mode and IPv4 HTTPS. Four copies of Windows curl ran concurrently from four paths. Connection metadata showed ProcessPathRegex and AR-0, AR-1, AR-2 for the first three, and Match for the control. Cloudflare trace returned four different IPs. The control matched the guest baseline. This direct path still traverses the host network.

| Stage | First | Second | Third | Control |
|---|---|---|---|---|
| Initial | DE | SE | TR | NL |
| First group switched | SE | SE | TR | NL |
| First group disabled | NL | SE | TR | NL |
| First group rejected | TLS error | SE | TR | NL |

PUT to the local configs endpoint changed group targets without replacing the process. Each stage used fresh HTTPS connections. This does not establish continuity of existing streams. At the final sample the core used about 63 MiB working set and 0.84 cumulative CPU seconds. Separate early probes encountered curl 35 on three other nodes. A matching direct exit IP was also observed with a Netherlands server. Region alone is not proof of routing.

The debug client was launched in the guest independently. The Applications page showed a live DIRECT HTTPS delay, a populated app picker, icons and paths. Adding Edge, saving, enabling routing and applying produced a stored app and matching runtime group and process rule. The TUN-off warning was visible. A guest reboot retained the file.

## Outstanding acceptance

Test production installation alongside the original, rollback and autostart, actual desktop applications and long-lived flows, automatic failover, reconnection after core/internet loss, DNS leaks, IPv6, UDP, QUIC, system network cleanup, full-provider refresh and multi-hour utilization. No system kill switch is claimed.

## Second validation pass

The wider Rust selection passed 105 tests, including core::runstate, config::clash, utils::dirs and the suites above. A stale test expectation for the two changed default ports was corrected. The real Mihomo configuration test includes the authenticated diagnostic listener. The updated frontend passed type checking, Vite build and all 36 tests.

A private guest loopback fixture served the fresh Base64 response from the provider. The real client imported this feed and requested an update (two requests observed). The private provider URL was not copied into the guest. The client retained the Edge app assignment. Selecting Germany and a named XHTTP node through the UI returned an external IP with country DE in the group check. With TUN enabled in the VM, a real Microsoft Edge HTTPS trace showed the same IP and country. The Applications row reported Verified and live traffic. These observations refer to the unbundled debug binary. The earlier concurrent test used the standalone bundled core and a harness, not three browser clients.

The initial NSIS language prompt was minimized by VMware. The final package omits the prompt. Interactive setup completed under Program Files and installed both sidecars and five resource files without original service utilities. Silent mode via vmrun is unverified.

## Installed build

SHA-256 of the tested Windows test installer matches the host and guest copies (AB56A8885FB274E8B983FFFB7C2169306AB06C6311A308E72FBABC69863CBE0B). Windows restarted in VMware. The installed binary started from Program Files, retained the Edge route to Germany and its XHTTP server, and restored TUN. IPv4 HTTPS for an unlisted curl process returned the baseline country NL. A-record resolution succeeded. Forced IPv6 curl failed with code 6 both with the core running and after stopping it. Guest curl has no HTTP/3 support. This does not establish DNS isolation or IPv6 safety.

A forced stop of only the installed Mihomo process changed the core and app status to unavailable. No automatic recovery was observed during the first 30 seconds. Relaunching the client restored its core and HTTPS checks. No independent traffic block remained in effect after the core died. The stopped application was correctly shown as not running after successful probes.

Disabling only the cloned guest Ethernet NIC for 36 seconds produced failed direct and routed HTTPS checks while the TUN flag remained enabled. After Ethernet returned, manual checks succeeded. TUN was turned off through the UI before testing removal. The interactive NSIS uninstaller closed the running app and completed. Neither app nor core remained, the install directory and uninstall registration were absent, no active TUN was observed, and direct IPv4 HTTPS and DNS succeeded. This is a smoke check, not an exhaustive route-table diff. The test clone was powered off and reverted to its clean snapshot to discard the private test profile.
## Unsigned Windows x64 release candidate 4f39dd9

VergeAppRouting-2.6.0-x64-setup.exe, 63,607,409 bytes. SHA-256 19EB02AD836647E457D859174D877294E24060BC9D3FC88069AE93B815599E0D matched in the Windows 11 VMware clone. Silent installation with /S returned 0 and the installed client and sidecar started. The release compiler emitted an unused updater helper warning. The only post-build source edit was to the port test.

The complete clash-verge library test executable ran inside the clone with ROUTING_TEST_MIHOMO set to a local copy of the bundled core. First run 322/323, one outdated assertion for the original ports. After updating the test to 17898, 17899 and 19097, all 323 passed with no filters or ignored tests. Vitest passed 39 tests across 10 files on the development machine.

The local conversion test accepted 25 of 79 entries (17 VLESS TCP, 5 VLESS XHTTP, 3 Hysteria2). 54 required unsupported Finalmask settings and were excluded. Acceptance does not imply a successful connection. A batch network run was blocked by the execution environment. The guest had no global IPv6 address or default IPv6 route. A separate direct HTTP/3 attempt timed out and is inconclusive.

After a guest reboot, the installed release imported the provider response over guest loopback and displayed one aggregated warning for 54 unsupported entries. The application picker selected the stable Edge executable. The Germany XHTTP assignment remained after refresh. In Rule mode with TUN enabled, stopping only the installed sidecar resulted in a new PID by the 12-second check. Edge then reported DE over HTTP/2 from Cloudflare trace. The Applications screen showed Verified, live totals and TUN ON. This does not guarantee blocking during the restart gap.

The installed release also routed a second executable selected via Browse. With Edge assigned to Germany, this second client returned NL on both HTTP/2 and HTTP/3-only before assignment, SE on both after enabling a Swedish XHTTP node, then NL on both after toggling its VPN off. The DNS A result was in the fake-IP range. These checks used a CA bundle and did not disable certificate validation. DNS upstream isolation, native external IPv6, long-running socket migration, all individual nodes and full upstream feature parity remain unverified. A short-lived process can finish between UI polls and show Check route even after a successful transfer.

The disposable clone was shut down and restored to clean, then set back to e1000. VMware reported no running VMs.
