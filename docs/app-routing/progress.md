# Progress

- v2.6.0 upstream, account fork and feature branch initialized. Windows dependencies and binaries prepared.
- Added local share-link conversion, native application inventory, process path overlay, persisted settings, bilingual UI and background webview diagnostics.
- Tested the module suite, inventory, subscription conversion, UI and simultaneous real TUN traffic in the lab. Read testing.md for evidence and scope.
- Changed the Windows packaging path to use the Tauri NSIS template and a distinct product name. Windows builds run the original sidecar with no service installation. TUN needs elevation.
- Not production qualified. Host network and current VPN were left alone. No release or merge.
- Added an on-demand Cloudflare IP check over a dedicated authenticated loopback listener. Confirmed the real Edge exit matched the group and the live chain was verified.
- Built and tested the unsigned x64 debug NSIS installer. Verified installed startup after Windows reboot, state retention, core crash reporting, app restart, guest network loss and recovery, and interactive uninstall. The guest clone is off and restored.
