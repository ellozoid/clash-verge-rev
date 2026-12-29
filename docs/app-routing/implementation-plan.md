# Implementation plan

1. Use v2.6.0 with the upstream toolchain, preserve origin and upstream separately. Keep the routing feature inactive until explicitly applied.
2. Run native discovery in a worker. Index by normalized path, combine helpers only with user direction. Expose bounded state through typed Tauri IPC.
3. Convert recognized feeds at the shared downloader boundary. Append generated proxy groups and prepend executable rules at the end of profile rendering. Retain the source profile.
4. Sample core health and effective chains through the existing API. Never conclude VPN success from TUN alone.
5. Exercise the generated rules in an isolated Windows VM. Validate a Windows sidecar package without upstream service management.
6. Before production, verify transport-specific recovery, test long-lived flows and the complete named-app and upgrade matrix. Only then qualify a signed release. A separate approval is needed before switching the host connection.
