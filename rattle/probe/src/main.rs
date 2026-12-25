//! Feasibility probe for the solar-system backend, in Rattle's Rust dialect.
//! The same file builds with rustc, which gives the reference results.
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::time::Instant;

const MU: f64 = 1.32712440041279419e11; // km^3/s^2

fn math() {
    let xs: [f64; 8] = [1e-9, 0.1, 0.5, 1.0, 2.5, 10.0, 12345.678, 0.999999999];
    for &x in xs.iter() {
        println!(
            "{x} {} {} {} {} {} {} {} {}",
            x.sqrt().to_bits(), x.sin().to_bits(), x.cos().to_bits(), x.tan().to_bits(),
            x.atan2(0.3).to_bits(), x.ln().to_bits(), (x / 100.0).exp().to_bits(), x.cbrt().to_bits()
        );
        println!(
            "  {} {} {} {}",
            x.asinh().to_bits(), (x / 1000.0).tanh().to_bits(), (x / 20000.0).acos().to_bits(), x.powf(1.5).to_bits()
        );
    }
    println!("{} {} {}", 0.1 + 0.2, std::f64::consts::PI, 6.02214076e23);
}

/// Eccentric anomaly by Newton's method.
fn kepler(mean: f64, e: f64) -> f64 {
    let mut ea = if e < 0.8 { mean } else { std::f64::consts::PI };
    for _ in 0..50 {
        let d = (ea - e * ea.sin() - mean) / (1.0 - e * ea.cos());
        ea -= d;
        if d.abs() < 1e-14 {
            break;
        }
    }
    ea
}

type State = [f64; 6];

/// Sun gravity plus a constant thrust acceleration along the velocity.
fn deriv(s: &State, thrust: f64) -> State {
    let r2 = s[0] * s[0] + s[1] * s[1] + s[2] * s[2];
    let g = -MU / (r2 * r2.sqrt());
    let v = (s[3] * s[3] + s[4] * s[4] + s[5] * s[5]).sqrt();
    let t = thrust / v;
    [s[3], s[4], s[5], g * s[0] + t * s[3], g * s[1] + t * s[4], g * s[2] + t * s[5]]
}

fn axpy(s: &State, k: &State, h: f64) -> State {
    let mut out = [0.0; 6];
    for i in 0..6 {
        out[i] = s[i] + h * k[i];
    }
    out
}

fn rk4(s: &State, h: f64, thrust: f64) -> State {
    let k1 = deriv(s, thrust);
    let k2 = deriv(&axpy(s, &k1, h / 2.0), thrust);
    let k3 = deriv(&axpy(s, &k2, h / 2.0), thrust);
    let k4 = deriv(&axpy(s, &k3, h), thrust);
    let mut out = [0.0; 6];
    for i in 0..6 {
        out[i] = s[i] + h / 6.0 * (k1[i] + 2.0 * k2[i] + 2.0 * k3[i] + k4[i]);
    }
    out
}

fn energy(s: &State) -> f64 {
    let r = (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]).sqrt();
    0.5 * (s[3] * s[3] + s[4] * s[4] + s[5] * s[5]) - MU / r
}

fn integrate(steps: u32) {
    let a: f64 = 1.495978707e8;
    let start: State = [a, 0.0, 0.0, 0.0, (MU / a).sqrt(), 0.0];
    let period = 2.0 * std::f64::consts::PI * (a * a * a / MU).sqrt();
    let h = period / 2000.0;
    let clock = Instant::now();
    let mut s = start;
    for _ in 0..steps {
        s = rk4(&s, h, 0.0);
    }
    let coast = clock.elapsed();
    let drift = (energy(&s) - energy(&start)) / energy(&start);
    println!("coast {} {} drift {}", steps, s[0].to_bits(), drift);
    let mut t = start;
    for _ in 0..2000 {
        t = rk4(&t, 60.0, 0.01);
    }
    println!("thrust {} {}", t[0].to_bits(), t[4].to_bits());
    let clock = Instant::now();
    let mut sum = 0.0;
    for i in 0..steps {
        sum += kepler(i as f64 * 0.001, 0.3);
    }
    eprintln!("time rk4 {} ns/step, kepler {} ns/solve", coast.as_secs_f64() * 1e9 / steps as f64,
        clock.elapsed().as_secs_f64() * 1e9 / steps as f64);
    println!("kepler sum {}", sum.to_bits());
}

struct Series {
    start: f64,
    days: f64,
    terms: usize,
    data: Vec<f64>,
}

fn number(bytes: &[u8], at: usize) -> f64 {
    let mut word = [0u8; 8];
    word.copy_from_slice(&bytes[at * 8..at * 8 + 8]);
    f64::from_le_bytes(word)
}

/// Little-endian doubles: start JD, days per record, terms, then records x 3 axes x terms.
fn load(path: &str) -> std::io::Result<Series> {
    let bytes = std::fs::read(path)?;
    let mut data = Vec::new();
    for i in 3..bytes.len() / 8 {
        data.push(number(&bytes, i));
    }
    Ok(Series { start: number(&bytes, 0), days: number(&bytes, 1), terms: number(&bytes, 2) as usize, data })
}

/// Clenshaw evaluation of the Chebyshev series, in km.
fn position(s: &Series, jd: f64) -> [f64; 3] {
    let since = (jd - s.start) / s.days;
    let record = since.floor();
    let x = 2.0 * (since - record) - 1.0;
    let mut out = [0.0; 3];
    for axis in 0..3 {
        let base = (record as usize * 3 + axis) * s.terms;
        let (mut b1, mut b2) = (0.0, 0.0);
        for k in (1..s.terms).rev() {
            let b0 = 2.0 * x * b1 - b2 + s.data[base + k];
            b2 = b1;
            b1 = b0;
        }
        out[axis] = x * b1 - b2 + s.data[base];
    }
    out
}

/// One Julian date per line on standard input gives one JSON line on standard output.
fn pipe(series: &Series) -> std::io::Result<()> {
    let stdin = std::io::stdin();
    let mut line = String::new();
    while stdin.read_line(&mut line)? > 0 {
        let jd: f64 = line.trim().parse().unwrap_or(2451545.0);
        let p = position(series, jd);
        println!("{{\"jd\":{},\"km\":[{},{},{}]}}", jd, p[0], p[1], p[2]);
        line.clear();
    }
    Ok(())
}

fn answer(stream: &mut TcpStream, series: &Series) -> std::io::Result<()> {
    let mut buffer = [0u8; 2048];
    let n = stream.read(&mut buffer)?;
    let text = String::from_utf8_lossy(&buffer[..n]).to_string();
    let path = text.split_whitespace().nth(1).unwrap_or("/");
    let jd: f64 = path.split("jd=").nth(1).and_then(|t| t.parse().ok()).unwrap_or(2451545.0);
    let p = position(series, jd);
    let body = format!("{{\"jd\":{},\"km\":[{},{},{}]}}", jd, p[0], p[1], p[2]);
    let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())
}

fn run() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let mode = if args.len() > 1 { args[1].as_str() } else { "math" };
    match mode {
        "math" => math(),
        "integrate" => integrate(args[2].parse().unwrap()),
        "ephemeris" => {
            let s = load(&args[2])?;
            let p = position(&s, args[3].parse().unwrap());
            println!("{} {} {}", p[0], p[1], p[2]);
        }
        "pipe" => pipe(&load(&args[2])?)?,
        _ => {
            let s = load(&args[2])?;
            let listener = TcpListener::bind(SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, 1), 8765)))?;
            println!("listening");
            for _ in 0..3 {
                let (mut stream, _) = listener.accept()?;
                answer(&mut stream, &s)?;
            }
        }
    }
    Ok(())
}

fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            std::process::ExitCode::from(1)
        }
    }
}
