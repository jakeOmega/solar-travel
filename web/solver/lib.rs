//! The solver in backend/src as WebAssembly, for a page with no server.  web/shell/worker.js calls it.
//!
//! Text and tables pass through memory from `room`.  Replies are the ones app/API.md describes.
#[path = "../../backend/src/around.rs"]
mod around;
#[path = "../../backend/src/assist.rs"]
mod assist;
#[path = "../../backend/src/bodies.rs"]
#[allow(dead_code)] // reading files
mod bodies;
#[path = "../../backend/src/dated.rs"]
mod dated;
#[path = "../../backend/src/far.rs"]
mod far;
#[path = "../../backend/src/flybys.rs"]
mod flybys;
#[path = "../../backend/src/hops.rs"]
mod hops;
#[path = "../../backend/src/json.rs"]
mod json;
#[path = "../../backend/src/lambert.rs"]
mod lambert;
#[path = "../../backend/src/least.rs"]
mod least;
#[path = "../../backend/src/meet.rs"]
mod meet;
#[path = "../../backend/src/moons.rs"]
mod moons;
#[path = "../../backend/src/moor.rs"]
mod moor;
mod packed;
#[path = "../../backend/src/plan.rs"]
mod plan;
#[path = "../../backend/src/polish.rs"]
mod polish;
#[path = "../../backend/src/spiral.rs"]
mod spiral;
mod stop;
#[path = "../../backend/src/sun.rs"]
mod sun;
#[path = "../../backend/src/thrust.rs"]
mod thrust;
#[path = "../../backend/src/trips.rs"]
#[allow(dead_code)] // the server's cache key
mod trips;
#[path = "../../backend/src/vector.rs"]
mod vector;
#[path = "../../backend/src/wind.rs"]
mod wind;

use bodies::Sky;
use std::sync::OnceLock;
use stop::{Stop, SOLVE_LIMIT};
use trips::Query;

#[link(wasm_import_module = "page")]
unsafe extern "C" {
    /// Milliseconds, from any start
    safe fn now() -> f64;
    /// Takes a piece of the reply.
    fn emit(text: *const u8, length: usize);
}

static SKY: OnceLock<Sky> = OnceLock::new();

fn clock() -> f64 {
    now()
}

fn say(text: &str) {
    unsafe { emit(text.as_ptr(), text.len()) }
}

/// Memory for the page to write to.  `load` or `answer` frees it.
#[unsafe(no_mangle)]
extern "C" fn room(length: usize) -> *mut u8 {
    Box::into_raw(vec![0_u8; length].into_boxed_slice()).cast()
}

/// Takes back what `room` gave out.
unsafe fn taken(at: *mut u8, length: usize) -> Box<[u8]> {
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, length)) }
}

/// Reads the packed position tables.  Returns 1 if they are complete.
#[unsafe(no_mangle)]
unsafe extern "C" fn load(at: *mut u8, length: usize) -> u32 {
    let tables = unsafe { taken(at, length) };
    let sky = Sky::collect(&mut |name| bodies::read_series(&packed::unpack(&tables, name)?, name));
    sky.is_ok_and(|sky| SKY.set(sky).is_ok()) as u32
}

/// Answers a request: a method and an address, then for POST a line break and the body.  Returns the HTTP status.
#[unsafe(no_mangle)]
unsafe extern "C" fn answer(at: *mut u8, length: usize) -> u32 {
    let request = unsafe { taken(at, length) };
    let reply = match (std::str::from_utf8(&request), SKY.get()) {
        (Ok(text), Some(sky)) => reply(sky, text),
        _ => Err("the solver isn't loaded".into()),
    };
    match reply {
        Ok(()) => 200,
        Err(problem) => {
            say(&error(&problem));
            400
        }
    }
}

fn error(problem: &str) -> String {
    let mut w = json::Writer::new();
    w.raw("{\"error\":").text(problem).raw("}\n");
    w.out
}

fn reply(sky: &Sky, request: &str) -> Result<(), String> {
    let (first, body) = request.split_once('\n').unwrap_or((request, ""));
    let (path, query) = first.split_once('?').unwrap_or((first, ""));
    let value = |name: &str| query.split('&').filter_map(|part| part.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v);
    match path {
        "GET /api/catalog" => say(&trips::catalog(option_env!("SOLVER_BUILD").unwrap_or(""))),
        "GET /api/orbits" => say(&trips::ellipses(sky, value("date"), value("center"))?),
        "GET /api/ephemeris" => say(&trips::ephemeris(sky, value("date"), value("days"), value("from"), value("center"))?),
        "POST /api/trips" => {
            let query = Query::read(&json::parse(body).ok_or("the request body is not valid JSON")?)?;
            let stop = Stop::new();
            let result = trips::trips(sky, &query, &stop, &mut |line| say(&line));
            // trips already sent still stand, so what follows is a last line and not a refusal
            say(&match result {
                _ if stop.late() => error(&format!("stopped after {} seconds without finishing", SOLVE_LIMIT.as_secs())),
                Ok(()) => format!("{{\"done\":true,\"seconds\":{:.2}}}\n", stop.seconds()),
                Err(problem) => error(&problem),
            });
        }
        _ => return Err("no such endpoint".into()),
    }
    Ok(())
}
