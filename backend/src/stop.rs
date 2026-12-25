//! Asks a running solve to give up.  Rattle can't kill a thread, so the long loops look at this.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const SOLVE_LIMIT: Duration = Duration::from_secs(300);

#[derive(Clone)]
pub struct Stop {
    flag: Arc<AtomicBool>,
    start: Instant,
}

impl Stop {
    pub fn new() -> Stop {
        Stop { flag: Arc::new(AtomicBool::new(false)), start: Instant::now() }
    }

    pub fn ask(&self) {
        self.flag.store(true, Ordering::Relaxed);
    }

    pub fn late(&self) -> bool {
        self.start.elapsed() > SOLVE_LIMIT
    }

    /// Once this is true, whatever the solver returns has to be thrown away.
    pub fn asked(&self) -> bool {
        self.flag.load(Ordering::Relaxed) || self.late()
    }

    pub fn seconds(&self) -> f64 {
        self.start.elapsed().as_secs_f64()
    }
}
