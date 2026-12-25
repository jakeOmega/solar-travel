//! The kinds of code a solver port needs: modules, traits, closures, threads, channels, streamed HTTP.
mod linear;

use linear::Matrix;
use std::collections::HashMap;
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

#[derive(Debug, Clone, PartialEq)]
enum Kind {
    Direct,
    Flyby { via: Vec<String> },
}

#[derive(Debug, Clone)]
struct Trip {
    kind: Kind,
    arrive: f64,
}

impl fmt::Display for Trip {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        let via = match &self.kind {
            Kind::Direct => String::new(),
            Kind::Flyby { via } => via.iter().map(|v| format!("\"{v}\"")).collect::<Vec<_>>().join(","),
        };
        write!(f, "{{\"trip\":{{\"via\":[{via}],\"arrive_day\":{:.4}}}}}", self.arrive)
    }
}

trait Cost {
    fn cost(&self, x: f64) -> f64;
}

struct Bowl(f64);

impl Cost for Bowl {
    fn cost(&self, x: f64) -> f64 {
        (x - self.0).powi(2) + 0.1 * (5.0 * x).sin()
    }
}

/// Golden-section search over any cost.
fn minimise(cost: &dyn Cost, mut low: f64, mut high: f64) -> f64 {
    let ratio = (5.0_f64.sqrt() - 1.0) / 2.0;
    while high - low > 1e-9 {
        let (a, b) = (high - ratio * (high - low), low + ratio * (high - low));
        if cost.cost(a) < cost.cost(b) { high = b } else { low = a }
    }
    (low + high) / 2.0
}

fn search(out: &mpsc::Sender<Trip>) {
    let jobs = Arc::new(Mutex::new((0..8).collect::<Vec<u32>>()));
    let workers: Vec<_> = (0..4)
        .map(|_| {
            let (jobs, out) = (Arc::clone(&jobs), out.clone());
            thread::spawn(move || loop {
                let job = jobs.lock().unwrap().pop();
                let Some(job) = job else { break };
                let x = minimise(&Bowl(job as f64), job as f64 - 0.3, job as f64 + 0.3);
                let kind = if job % 2 == 0 { Kind::Direct } else { Kind::Flyby { via: vec!["venus".to_string(), format!("b{job}")] } };
                out.send(Trip { kind, arrive: 100.0 - x }).unwrap();
            })
        })
        .collect();
    for w in workers {
        w.join().unwrap();
    }
}

fn reply(stream: TcpStream) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let (mut line, mut length) = (String::new(), 0);
    reader.read_line(&mut line)?;
    let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
    loop {
        line.clear();
        if reader.read_line(&mut line)? <= 2 {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().unwrap_or(0);
            }
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;
    let mut stream = stream;
    if path != "/api/trips" {
        return stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    }
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nConnection: close\r\n\r\n")?;
    writeln!(stream, "{{\"echo_bytes\":{}}}", body.len())?;
    let (send, receive) = mpsc::channel();
    let worker = thread::spawn(move || search(&send));
    for trip in receive {
        writeln!(stream, "{trip}")?;
        stream.flush()?;
    }
    worker.join().unwrap();
    writeln!(stream, "{{\"done\":true}}")
}

fn main() {
    let m = Matrix::from_fn(12, |i, j| 1.0 / (1.0 + i as f64 + 2.0 * j as f64) + if i == j { 1.0 } else { 0.0 });
    let x = m.solve(&(0..12).map(|i| i as f64).collect::<Vec<_>>()).expect("singular");
    println!("solve {}", x.iter().map(|v| format!("{v:.12}")).collect::<Vec<_>>().join(" "));

    let (send, receive) = mpsc::channel();
    search(&send);
    drop(send);
    let mut trips: Vec<Trip> = receive.iter().collect();
    trips.sort_by(|a, b| a.arrive.partial_cmp(&b.arrive).unwrap());
    for t in &trips {
        println!("{t}");
    }
    let mut counts: HashMap<&str, u32> = HashMap::new();
    for t in &trips {
        *counts.entry(if t.kind == Kind::Direct { "direct" } else { "flyby" }).or_insert(0) += 1;
    }
    println!("{} {} {:?}", counts["direct"], counts["flyby"], trips[0].kind);

    if std::env::args().nth(1).as_deref() == Some("serve") {
        let listener = TcpListener::bind("127.0.0.1:8766").expect("bind");
        for stream in listener.incoming().take(2) {
            match stream {
                Ok(s) => { thread::spawn(move || if let Err(e) = reply(s) { eprintln!("{e}") }).join().unwrap() }
                Err(e) => eprintln!("{e}"),
            }
        }
    }
}
