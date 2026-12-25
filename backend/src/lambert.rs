//! Lambert's problem by Izzo's method (arXiv:1403.2705), prograde by default.
use crate::vector::{vec3, Vec3};

pub const POLE: Vec3 = vec3(0.0, -0.397777, 0.917482);

/// Izzo's non-dimensional time of flight, and y.
fn flight_time(x: f64, lam: f64) -> (f64, f64) {
    let e = 1.0 - x * x;
    let y = (1.0 - lam * lam * e).sqrt();
    if (x - 1.0).abs() < 0.1 {
        // Battin's series close to the parabola
        let eta = y - lam * x;
        let z = 0.5 * (1.0 - lam - x * eta);
        let (mut term, mut total) = (1.0, 1.0);
        for n in 0..40 {
            let n = n as f64;
            term *= (3.0 + n) * (1.0 + n) / (2.5 + n) / (n + 1.0) * z;
            total += term;
            if term.abs() < 1e-17 {
                break;
            }
        }
        return (0.5 * (eta * eta * eta * 4.0 / 3.0 * total + 4.0 * lam * eta), y);
    }
    let root = e.abs().sqrt();
    let psi = if e > 0.0 {
        (x * y + lam * e).clamp(-1.0, 1.0).acos()
    } else {
        ((y - x * lam) * root + x * y + lam * e).abs().ln()
    };
    ((psi / root - x + lam * y) / e, y)
}

/// How often an arc goes all the way round the Sun.  From one full turn on, two arcs take the same time.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub struct Turns {
    pub full: u8,
    /// Which of the two: the one that comes in from farther out, or falls less far
    pub second: bool,
}

/// The arc from r1 to r2 in `tof`: velocities at both ends, or None if there is none.
pub fn lambert(r1: Vec3, r2: Vec3, tof: f64, mu: f64, retro: bool) -> Option<(Vec3, Vec3)> {
    lambert_turns(r1, r2, tof, mu, retro, Turns::default())
}

/// `lambert` for an arc of more than one turn.
pub fn lambert_turns(r1: Vec3, r2: Vec3, tof: f64, mu: f64, retro: bool, turns: Turns) -> Option<(Vec3, Vec3)> {
    let (n1, n2, chord) = (r1.norm(), r2.norm(), (r2 - r1).norm());
    let s = 0.5 * (n1 + n2 + chord);
    let (i1, i2) = (r1 / n1, r2 / n2);
    let h = i1.cross(i2);
    let hn = h.norm();
    if !(tof > 0.0 && hn > 1e-9) {
        return None;
    }
    let h = h / hn;
    let sign = if (h.dot(POLE) < 0.0) != retro { -1.0 } else { 1.0 };
    let lam = (1.0 - chord / s).clamp(0.0, 1.0).sqrt() * sign;
    let (it1, it2) = (h.cross(i1) * sign, h.cross(i2) * sign);
    let time = (2.0 * mu / (s * s * s)).sqrt() * tof;

    let lam2 = lam * lam;
    let (lam3, lam5) = (lam2 * lam, lam2 * lam2 * lam);
    let t00 = lam.clamp(-1.0, 1.0).acos() + lam * (1.0 - lam2).sqrt();
    let t1 = 2.0 / 3.0 * (1.0 - lam3);
    let round = turns.full as f64 * std::f64::consts::PI;
    let mut x = if turns.full > 0 {
        // the quickest arc of this many turns takes at least this long
        if time < round {
            return None;
        }
        let share = if turns.second { 8.0 * time / round } else { (round + std::f64::consts::PI) / (8.0 * time) }.powf(2.0 / 3.0);
        (share - 1.0) / (share + 1.0)
    } else if time >= t00 {
        (t00 / time).powf(2.0 / 3.0) - 1.0
    } else if time <= t1 {
        2.5 * t1 * (t1 - time) / (time * (1.0 - lam5)) + 1.0
    } else {
        (t00 / time).powf(2.0_f64.ln() / (t1 / t00).ln()) - 1.0
    };
    for _ in 0..12 {
        // Householder's method, which converges in 2 to 4 steps
        let (tt, y) = flight_time(x, lam);
        let e = 1.0 - x * x;
        let tt = if turns.full > 0 { tt + round / (e * e.sqrt()) } else { tt };
        let y3 = y * y * y;
        let d1 = (3.0 * tt * x - 2.0 + 2.0 * lam3 * x / y) / e;
        let d2 = (3.0 * tt + 5.0 * x * d1 + 2.0 * (1.0 - lam2) * lam3 / y3) / e;
        let d3 = (7.0 * x * d2 + 8.0 * d1 - 6.0 * (1.0 - lam2) * lam5 * x / (y3 * y * y)) / e;
        let f = tt - time;
        let dx = f * (d1 * d1 - f * d2 / 2.0) / (d1 * (d1 * d1 - f * d2) + d3 * f * f / 6.0);
        if !dx.is_finite() {
            break;
        }
        x = (x - dx).max(-0.999999);
        if turns.full > 0 && x > 0.999 {
            return None; // these arcs are ellipses
        }
        if dx.abs() < 1e-14 * x.abs().max(1.0) {
            break;
        }
    }
    let (tt, y) = flight_time(x, lam);
    let tt = if turns.full > 0 { tt + round / (1.0 - x * x).powf(1.5) } else { tt };
    if !((tt - time).abs() < 1e-8 * time) {
        return None;
    }
    let gam = (mu * s / 2.0).sqrt();
    let rho = (n1 - n2) / chord;
    let sig = (1.0 - rho * rho).max(0.0).sqrt();
    let (minus, plus) = (lam * y - x, lam * y + x);
    let out1 = gam * (minus - rho * plus) / n1;
    let out2 = -gam * (minus + rho * plus) / n2;
    let across = gam * sig * (y + lam * x);
    let v1 = i1 * out1 + it1 * (across / n1);
    let v2 = i2 * out2 + it2 * (across / n2);
    if v1.is_finite() && v2.is_finite() { Some((v1, v2)) } else { None }
}

/// Closest approach to the Sun on the arc from (r1, v1) to (r2, v2), under one revolution.
pub fn min_sun_distance(r1: Vec3, v1: Vec3, r2: Vec3, v2: Vec3, mu: f64) -> f64 {
    closest(r1, v1, r2, v2, mu, false)
}

/// `min_sun_distance`, also for arcs that go all the way round and so pass perihelion anyway.
pub fn closest(r1: Vec3, v1: Vec3, r2: Vec3, v2: Vec3, mu: f64, round: bool) -> f64 {
    let (n1, n2) = (r1.norm(), r2.norm());
    let h = r1.cross(v1);
    let h2 = h.dot(h);
    let energy = v1.dot(v1) / 2.0 - mu / n1;
    let ecc = (1.0 + 2.0 * energy * h2 / (mu * mu)).max(0.0).sqrt();
    let (d1, d2) = (r1.dot(v1), r2.dot(v2));
    let through = d1 < 0.0 && d2 > 0.0;
    // inbound at both ends, or outbound at both ends, but still through perihelion
    let swing = (d1 < 0.0) == (d2 < 0.0) && if d1 > 0.0 { n2 < n1 } else { n2 > n1 };
    if round || through || swing { h2 / mu / (1.0 + ecc) } else { n1.min(n2) }
}
