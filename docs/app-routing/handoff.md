# Handoff

Repository ellozoid/clash-verge-rev. Branch feature/app-routing. Upstream v2.6.0, a5f58a7. The local checkout is shallow. For a future update fetch the desired upstream tag, unshallow first if needed, merge on a test branch and revalidate the renderer, IPC bindings, updater settings and NSIS configuration. Never use the old custom NSIS template for this fork because it manages the original service.

## Rebuild on Windows x64

Use the pinned Rust MSVC toolchain, Node 24, pnpm and Visual Studio C++ tools. Run pnpm install --frozen-lockfile, pnpm run prebuild, pnpm run web:build, cargo build --locked -p clash-verge. Check that the stable and alpha sidecars are present. For the test bundle use pnpm exec tauri build --debug --bundles nsis. This uses the stock Tauri NSIS template. Do not publish a release or install on the host. Prebuild may still download upstream service utilities into ignored resources. They are excluded from the Windows installer.

The fork uses the Windows sidecar and deliberately disables upstream service operations. Run as administrator inside the VM for TUN. Do not start a second TUN when an existing client is active. The service execution guard can still refuse concurrent core ownership. The debug settings directory is %APPDATA%\io.github.ellozoid.app-routing.dev and the release directory omits .dev. Default mixed port is 17897, HTTP 17899, SOCKS 17898, controller 19097. The update comparator is disabled and upstream endpoints removed. The original interface still contains some service and update controls.

## QA continuation

Use the separate AppRouting-Lab VMware clone with e1000 NAT. The clean snapshot predates the e1000 correction. Verify the adapter before boot. No other virtualization product should be used. The existing lab and host VPN are outside the change scope. Do not commit credentials, VM images, live profiles or raw logs. Tests only need a fresh provider response when repeating network checks.

Consult testing.md for passes, negative results and unverified cases. Do not use a successful parser result to infer transport availability. Recheck non-working encrypted TCP nodes separately, exercise subscription changes while several applications are active, then qualify a release build. Node matching prefers the existing name and can recover a unique renamed endpoint. Reselect ambiguous nodes and changed Store paths manually. Imported profiles use the original local storage, not a credential vault. Proxy-provider-only profiles are outside the current inline node resolver.

The next priorities are automated long-running socket checks across reloads, and full DNS/IPv6/UDP/QUIC coverage. No host cutover without explicit confirmation.

Earlier Windows QA used the unsigned test installer built from 26d335a. It completed installation and removal. See testing.md for the hash. The guest was restored to clean and its NIC model set back to e1000. The clone has no test profile after rollback. Its snapshot contains e1000e, so check the NIC after future reverts. The original lab VM stayed off.

## Release build

Run pnpm run web:build before packaging. The Windows build used CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16, CARGO_PROFILE_RELEASE_LTO=false, CARGO_PROFILE_RELEASE_DEBUG=0 and CARGO_PROFILE_RELEASE_OPT_LEVEL=2 with pnpm exec tauri build --bundles nsis and an external JSON config {"build":{"beforeBuildCommand":""}} to reuse the generated dist. No signing key was used. Recheck that bundled Mihomo supports any new transport options before lifting import restrictions.
