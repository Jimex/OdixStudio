//! Long jobs: cancelling them and telling the interface how far they are.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use odix_tools::job::{Job, Phase, Progress};
use serde::Serialize;
use ts_rs::TS;

use crate::locked;

/// The least time between two reports of the same phase.
const PAUSE: Duration = Duration::from_millis(100);

/// Stops the job it was given to. Copies stop the same job.
#[derive(Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

#[derive(Serialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
pub struct JobProgress {
    /// `read`, `keys`, `fullText`, `train`, `compress`, `write`, `resources` or `verify`.
    pub phase: &'static str,
    #[ts(type = "number")]
    pub done: u64,
    /// Missing when it isn't known.
    #[ts(type = "number | null")]
    pub total: Option<u64>,
}

/// A job whose progress goes to `send`, at most about ten times a second.
pub struct Reporter<F> {
    cancel: Cancel,
    send: F,
    last: Mutex<Option<(Phase, Instant)>>,
}

impl<F: Fn(JobProgress) + Sync> Reporter<F> {
    pub fn new(cancel: Cancel, send: F) -> Reporter<F> {
        Reporter { cancel, send, last: Mutex::new(None) }
    }
}

impl<F: Fn(JobProgress) + Sync> Job for Reporter<F> {
    fn is_cancelled(&self) -> bool {
        self.cancel.0.load(Ordering::Relaxed)
    }

    fn progress(&self, p: Progress) {
        let mut last = locked(&self.last);
        if last.is_some_and(|(phase, at)| phase == p.phase && at.elapsed() < PAUSE && p.total != Some(p.done)) {
            return;
        }
        *last = Some((p.phase, Instant::now()));
        drop(last);
        let phase = match p.phase {
            Phase::Read => "read",
            Phase::Keys => "keys",
            Phase::FullText => "fullText",
            Phase::Train => "train",
            Phase::Compress => "compress",
            Phase::Write => "write",
            Phase::Resources => "resources",
            Phase::Verify => "verify",
            _ => "other",
        };
        (self.send)(JobProgress { phase, done: p.done, total: p.total });
    }
}
