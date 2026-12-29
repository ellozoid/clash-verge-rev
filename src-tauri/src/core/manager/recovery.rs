//! Windows sidecar crash recovery for active application routing.
use super::{CoreFailure, CoreManager, RunningMode};
use crate::{core::handle::Handle, process::AsyncHandler};
use clash_verge_logging::{Type, logging};
use std::{
    collections::VecDeque,
    mem::DropGuard,
    time::{Duration, Instant},
};

const RETRY_DELAYS: [u64; 3] = [1, 3, 7];
const WINDOW: Duration = Duration::from_secs(90);

#[derive(Debug, Default)]
pub(super) struct RecoveryState {
    epoch: u64,
    // Keep this across successful starts. A core that passes readiness then
    // immediately dies must not be able to restart forever.
    starts: VecDeque<Instant>,
}

impl RecoveryState {
    pub(super) const fn invalidate(&mut self) -> u64 {
        self.epoch = self.epoch.wrapping_add(1);
        self.epoch
    }

    fn reserve(&mut self, now: Instant) -> bool {
        self.starts
            .retain(|start| now.saturating_duration_since(*start) < WINDOW);
        if self.starts.len() >= RETRY_DELAYS.len() {
            return false;
        }
        self.starts.push_back(now);
        true
    }

    const fn pending(&self, epoch: u64, mode: RunningMode, exiting: bool) -> bool {
        self.epoch == epoch && matches!(mode, RunningMode::NotRunning) && !exiting
    }
}

impl CoreManager {
    pub(super) fn schedule_route_recovery(&self) {
        let epoch = self.recovery.lock().invalidate();
        if Handle::global().is_exiting() || !crate::app_routes::is_active() {
            return;
        }
        logging!(
            warn,
            Type::Core,
            "Routing sidecar exited unexpectedly; scheduling recovery"
        );
        AsyncHandler::spawn(move || async move {
            Self::global().recover_routes(epoch).await;
        });
    }

    fn recovery_pending(&self, epoch: u64) -> bool {
        let mode = *self.get_running_mode();
        let exiting = Handle::global().is_exiting();
        let pending = self.recovery.lock().pending(epoch, mode, exiting);
        pending && crate::app_routes::is_active()
    }

    async fn recover_routes(&self, epoch: u64) {
        for seconds in RETRY_DELAYS {
            tokio::time::sleep(Duration::from_secs(seconds)).await;
            if !self.try_start_config_update() {
                continue;
            }
            let _slot = DropGuard::new((), |()| self.finish_config_update());
            let _life = self.lifecycle_lock.lock().await;
            if !self.recovery_pending(epoch) {
                return;
            }
            if !self.recovery.lock().reserve(Instant::now()) {
                break;
            }
            // Reuse the normal sidecar ownership, readiness and proxy restoration
            // sequence. Never call restart_core here: that could stop a newer core.
            let result = Box::pin(self.start_core_locked()).await;
            if !matches!(*self.get_running_mode(), RunningMode::NotRunning) {
                if result.is_ok() {
                    logging!(info, Type::Core, "Routing sidecar recovered");
                } else {
                    logging!(warn, Type::Core, "Routing sidecar started but proxy restoration failed");
                }
                return;
            }
        }
        let _life = self.lifecycle_lock.lock().await;
        if self.recovery_pending(epoch) {
            let message =
                "Mihomo recovery stopped after repeated failures or a busy configuration. Restart the core manually.";
            logging!(error, Type::Core, "{message}");
            self.record_startup_error(CoreFailure::StartFailed(message.into()));
            crate::core::notification::record_sidecar_failure(message.into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_crashes_share_a_rolling_restart_limit() {
        let mut state = RecoveryState::default();
        let now = Instant::now();
        for offset in [0, 5, 10] {
            state.invalidate();
            assert!(state.reserve(now + Duration::from_secs(offset)));
        }
        state.invalidate();
        assert!(!state.reserve(now + Duration::from_secs(89)));
        assert!(state.reserve(now + WINDOW));
        assert!(!state.reserve(now + WINDOW));
        assert!(state.reserve(now + WINDOW + Duration::from_secs(5)));
    }

    #[test]
    fn queued_retries_yield_to_stops_replacements_and_exit() {
        let mut state = RecoveryState::default();
        let epoch = state.invalidate();
        assert!(state.pending(epoch, RunningMode::NotRunning, false));
        assert!(!state.pending(epoch, RunningMode::NotRunning, true));
        assert!(!state.pending(epoch, RunningMode::Sidecar, false));
        assert!(!state.pending(epoch, RunningMode::Service, false));
        state.invalidate();
        assert!(!state.pending(epoch, RunningMode::NotRunning, false));
    }
}
