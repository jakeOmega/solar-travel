//! Stands in for backend/src/stop.rs, because WebAssembly has no clock or threads of its own.
//! A solve that nobody waits for any more ends with its worker, so nothing has to ask it to stop.
use crate::clock;
use std::time::Duration;

pub const SOLVE_LIMIT: Duration = Duration::from_secs(300);

#[derive(Clone)]
pub struct Stop {
    start: f64,
}

impl Stop {
    pub fn new() -> Stop {
        Stop { start: clock() }
    }

    pub fn late(&self) -> bool {
        self.seconds() > SOLVE_LIMIT.as_secs_f64()
    }

    pub fn asked(&self) -> bool {
        self.late()
    }

    pub fn seconds(&self) -> f64 {
        (clock() - self.start) / 1e3
    }
}
