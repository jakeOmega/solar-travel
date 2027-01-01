//! Trip planner server.  Serves the pages in app/static and the JSON interface in app/API.md.
//!
//! A panic ends the whole program in Rattle, so nothing here or in the solver may panic on bad input.
mod around;
mod assist;
mod bodies;
mod dated;
mod far;
mod flybys;
mod hops;
mod json;
mod lambert;
mod least;
mod meet;
mod moons;
mod moor;
mod plan;
mod polish;
mod spiral;
mod stop;
mod sun;
mod thrust;
mod trips;
mod vector;
mod wind;

use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use bodies::Sky;
use stop::{Stop, SOLVE_LIMIT};
use trips::Query;

const CACHE_SIZE: usize = 1400; // three travel-time maps of every body, about 40 MB
const LONGEST_HEAD: usize = 16384;
const LONGEST_BODY: usize = 9999;
const PATIENCE: Duration = Duration::from_secs(20);

const HELP: &str = "Trip planner server. Options:
  --host ADDRESS  0.0.0.0 to reach it from other devices (default 127.0.0.1)
  --port NUMBER   default 8000
  --root FOLDER   the solar-travel folder, if this program was moved out of it";

/// Recent replies, oldest first in `order`.
#[derive(Default)]
struct Cache {
    replies: HashMap<String, Arc<String>>,
    order: VecDeque<String>,
}

struct App {
    sky: Sky,
    pages: PathBuf,
    /// Stands for this program, so that pages can tell when it changes
    build: String,
    cache: Mutex<Cache>,
}

struct Request {
    method: String,
    path: String,
    query: String,
    body: Vec<u8>,
}

impl Request {
    /// The last value given for a name in the address.
    fn value(&self, name: &str) -> Option<&str> {
        self.query.split('&').rev().filter_map(|part| part.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v)
    }
}

/// Unlike println!, survives a closed terminal.
fn say(text: &str) {
    let _ = writeln!(io::stdout(), "{text}");
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(problem) => {
            let _ = writeln!(io::stderr(), "{problem}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let (mut host, mut port, mut root) = ("127.0.0.1".to_string(), 8000_u16, None);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let (name, given) = match arg.split_once('=') {
            Some((name, value)) => (name.to_string(), Some(value.to_string())),
            None => (arg, None),
        };
        if name == "--help" || name == "-h" {
            say(HELP);
            return Ok(());
        }
        if !["--host", "--port", "--root"].contains(&name.as_str()) {
            return Err(format!("unknown option {name}\n\n{HELP}"));
        }
        let value = given.or_else(|| args.next()).ok_or_else(|| format!("{name} needs a value"))?;
        match name.as_str() {
            "--host" => host = value,
            "--port" => port = value.parse().map_err(|_| "--port must be a number from 0 to 65535")?,
            _ => root = Some(PathBuf::from(value)),
        }
    }
    let root = root.or_else(find_root).ok_or("Can't find app/static. Add --root with the path of the solar-travel folder.")?;
    let tables = ["backend/data/planets.bin", "prototype/small-bodies.bin"].map(|t| root.join(t).display().to_string());
    let sky = Sky::load(&tables).map_err(|e| e.to_string())?;
    let app = Arc::new(App { sky, pages: root.join("app/static"), build: fingerprint(), cache: Mutex::new(Cache::default()) });

    let listener = TcpListener::bind((host.as_str(), port)).map_err(|e| match e.kind() {
        io::ErrorKind::AddrInUse => format!(
            "Port {port} is already in use, perhaps by another copy of this server. Stop that one, or add --port {}",
            port.checked_add(1).unwrap_or(8000)
        ),
        _ => format!("can't listen on {host}:{port}: {e}"),
    })?;
    let port = listener.local_addr().map_or(port, |a| a.port());
    announce(&host, port);
    for stream in listener.incoming() {
        let Ok(stream) = stream else {
            thread::sleep(Duration::from_millis(50)); // such as too many open connections
            continue;
        };
        let app = app.clone();
        // if no thread can start, the connection closes
        let _ = thread::Builder::new().spawn(move || {
            let _ = answer(&app, stream);
        });
    }
    Ok(())
}

/// The nearest folder above this program, or above the current folder, that has the pages.
fn find_root() -> Option<PathBuf> {
    [std::env::current_exe(), std::env::current_dir()].into_iter().flatten().find_map(|start| {
        start.ancestors().find(|p| p.join("app/static/index.html").is_file()).map(Path::to_path_buf)
    })
}

fn announce(host: &str, port: u16) {
    let everywhere = host == "0.0.0.0";
    let local = everywhere || host == "127.0.0.1";
    say(&format!("Trip planner running. Open http://{}:{port}", if local { "localhost" } else { host }));
    if everywhere {
        say(&format!("If that doesn't load, try http://{}:{port}", own_address().unwrap_or("127.0.0.1".into())));
    } else if local && std::fs::read_to_string("/proc/sys/kernel/osrelease").is_ok_and(|r| r.to_lowercase().contains("microsoft")) {
        say("If your Windows browser can't reach it, stop this with Ctrl+C and add --host 0.0.0.0");
    }
}

/// A hash of this program's own file (FNV-1a), or nothing if it can't be read.
fn fingerprint() -> String {
    let Ok(program) = std::env::current_exe().and_then(std::fs::read) else { return String::new() };
    let hash = program.iter().fold(0xcbf29ce484222325_u64, |hash, &byte| (hash ^ byte as u64).wrapping_mul(0x100000001b3));
    format!("{hash:016x}")
}

/// This machine's address on its network.  Connecting a UDP socket sends nothing.
fn own_address() -> Option<String> {
    let socket = UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    socket.connect(("192.0.2.1", 9)).ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}

// ---- one connection ----

/// Reads a request.  Ok(None) if the browser sent nothing; the inner Err is the reply to a bad one.
fn read_request(stream: &mut TcpStream) -> io::Result<Option<Result<Request, String>>> {
    // a deadline for the whole request, so a slow sender can't hold a thread for long
    let deadline = Instant::now() + PATIENCE;
    let mut data = Vec::new();
    let mut buffer = [0; 4096];
    let mut more = |data: &mut Vec<u8>| -> io::Result<usize> {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        stream.set_read_timeout(Some(left))?;
        let n = stream.read(&mut buffer)?;
        data.extend_from_slice(&buffer[..n]);
        Ok(n)
    };
    let head = loop {
        if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        if data.len() > LONGEST_HEAD {
            return Ok(Some(Err("the request is too long".into())));
        }
        if more(&mut data)? == 0 {
            return Ok(None);
        }
    };
    let text = String::from_utf8_lossy(&data[..head]).into_owned();
    let mut lines = text.split("\r\n");
    let mut first = lines.next().unwrap_or("").split(' ');
    let (Some(method), Some(target), Some(_)) = (first.next(), first.next(), first.next()) else {
        return Ok(Some(Err("the request isn't HTTP".into())));
    };
    let mut size = 0;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                size = value.trim().parse().unwrap_or(usize::MAX);
            }
        }
    }
    let mut body = data.split_off(head + 4);
    if method == "POST" {
        if size == 0 || size > LONGEST_BODY {
            return Ok(Some(Err("the request body is missing or too long".into())));
        }
        while body.len() < size {
            if more(&mut body)? == 0 {
                return Ok(None);
            }
        }
        body.truncate(size);
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    Ok(Some(Ok(Request { method: method.into(), path: path.into(), query: query.into(), body })))
}

fn answer(app: &App, mut stream: TcpStream) -> io::Result<()> {
    stream.set_write_timeout(Some(PATIENCE))?;
    let request = match read_request(&mut stream)? {
        None => return Ok(()),
        Some(Ok(request)) => request,
        Some(Err(problem)) => return refuse(stream, 400, &problem, "a bad request"),
    };
    let asked = format!("{} {}", request.method, request.path);
    let reply = match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/api/catalog") => Ok(trips::catalog(&app.build)),
        ("GET", "/api/orbits") => trips::ellipses(&app.sky, request.value("date"), request.value("center")),
        ("GET", "/api/ephemeris") => trips::ephemeris(&app.sky, request.value("date"), request.value("days"), request.value("from"), request.value("center")),
        ("POST", "/api/trips") => match read_query(&request.body) {
            Ok(query) => return solve(app, stream, &query),
            Err(problem) => Err(problem),
        },
        ("GET", path) if !path.starts_with("/api/") => {
            return match page(&app.pages, path) {
                Some((kind, content)) => send(stream, 200, kind, &content),
                None => refuse(stream, 404, "not found", &asked),
            };
        }
        ("GET" | "POST", _) => return refuse(stream, 404, "no such endpoint", &asked),
        _ => return refuse(stream, 501, "only GET and POST work here", &asked),
    };
    match reply {
        Ok(text) => send(stream, 200, "application/json", text.as_bytes()),
        Err(problem) => refuse(stream, 400, &problem, &asked),
    }
}

fn read_query(body: &[u8]) -> Result<Query, String> {
    let value = std::str::from_utf8(body).ok().and_then(json::parse).ok_or("the request body is not valid JSON")?;
    Query::read(&value)
}

/// A file of the site and its type.  Only plain names of known types are served.
fn page(pages: &Path, path: &str) -> Option<(&'static str, Vec<u8>)> {
    let name = path.trim_start_matches('/');
    let name = if name.is_empty() { "index.html" } else { name };
    if !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) {
        return None;
    }
    let kind = match name.rsplit_once('.')?.1 {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        _ => return None,
    };
    Some((kind, std::fs::read(pages.join(name)).ok()?))
}

fn refuse(stream: TcpStream, status: u16, problem: &str, asked: &str) -> io::Result<()> {
    // the path came from outside, so keep control characters away from the terminal
    let _ = writeln!(io::stderr(), "{status} for {}: {problem}", asked.escape_debug());
    let mut w = json::Writer::new();
    w.raw("{\"error\":").text(problem).raw("}");
    send(stream, status, "application/json", w.out.as_bytes())
}

fn send(mut stream: TcpStream, status: u16, kind: &str, body: &[u8]) -> io::Result<()> {
    let name = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Not Implemented",
    };
    let head = format!(
        "HTTP/1.1 {status} {name}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    // closing with input unread would cut the reply off, so take what is left of it, up to a point
    stream.shutdown(Shutdown::Write)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    let mut buffer = [0; 4096];
    for _ in 0..256 {
        if stream.read(&mut buffer)? == 0 {
            break;
        }
    }
    Ok(())
}

// ---- solving ----

fn solve(app: &App, mut stream: TcpStream, query: &Query) -> io::Result<()> {
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")?;
    let key = query.key();
    let kept = app.cache.lock().ok().and_then(|cache| cache.replies.get(&key).cloned());
    if let Some(reply) = kept {
        return stream.write_all(reply.as_bytes());
    }
    let stop = Stop::new();
    let over = Arc::new(AtomicBool::new(false));
    let watched = watch(stream.try_clone()?, stop.clone(), over.clone());

    let mut reply = String::new();
    let result = trips::trips(&app.sky, query, &stop, &mut |line| {
        if stream.write_all(line.as_bytes()).is_err() {
            stop.ask();
        }
        reply.push_str(&line);
    });
    let last = match result {
        _ if stop.late() => Err(format!("stopped after {} seconds without finishing", SOLVE_LIMIT.as_secs())),
        Ok(()) => Ok(format!("{{\"done\":true,\"seconds\":{:.2}}}\n", stop.seconds())),
        Err(problem) => Err(problem),
    };
    over.store(true, Ordering::Relaxed);
    if stop.asked() && !stop.late() {
        return Ok(()); // the browser hung up, and the reply may be incomplete
    }
    match last {
        Ok(line) => {
            stream.write_all(line.as_bytes())?;
            reply.push_str(&line);
            if let Ok(mut cache) = app.cache.lock() {
                if cache.replies.insert(key.clone(), Arc::new(reply)).is_none() {
                    cache.order.push_back(key);
                }
                while cache.order.len() > CACHE_SIZE {
                    if let Some(oldest) = cache.order.pop_front() {
                        cache.replies.remove(&oldest);
                    }
                }
            }
        }
        Err(problem) => {
            let mut w = json::Writer::new();
            w.raw("{\"error\":").text(&problem).raw("}\n");
            stream.write_all(w.out.as_bytes())?;
        }
    }
    stream.shutdown(Shutdown::Both)?;
    watched.map_or(Ok(()), |w| w.join().map_err(|_| io::ErrorKind::Other.into()))
}

/// Asks the solver to stop when the browser hangs up.
fn watch(mut stream: TcpStream, stop: Stop, over: Arc<AtomicBool>) -> io::Result<thread::JoinHandle<()>> {
    stream.set_read_timeout(Some(Duration::from_millis(200)))?;
    thread::Builder::new().spawn(move || {
        let mut buffer = [0; 1024];
        while !over.load(Ordering::Relaxed) {
            match stream.read(&mut buffer) {
                Ok(0) => return stop.ask(),
                Ok(_) => {}
                Err(e) => match e.kind() {
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted => {}
                    _ => return stop.ask(),
                },
            }
        }
    })
}
