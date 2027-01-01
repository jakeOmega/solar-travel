//! The bodies and where they are: heliocentric, ICRF axes, SI units, seconds TDB from J2000.
//!
//! Positions come from two Chebyshev tables, whose format is in prototype/table.py.
use crate::moons::World;
use crate::vector::{vec3, Vec3};
use std::io;
use std::sync::Arc;

pub const AU: f64 = 1.495978707e11;
pub const DAY: f64 = 86400.0;
pub const YEAR: f64 = 365.25 * DAY;
pub const MU_SUN: f64 = 1.32712440041279e20;
pub const C: f64 = 299792458.0;
pub const G0: f64 = 9.80665;
/// Angle between the ecliptic and the equator at J2000, rad
pub const OBLIQUITY: f64 = 84381.448 / 3600.0 * (std::f64::consts::PI / 180.0);

/// What a planet offers a flyby.
#[derive(Clone, Copy)]
pub struct Pull {
    /// GM, m^3/s^2
    pub mu: f64,
    /// Lowest safe flyby radius, m
    pub lowest: f64,
}

#[derive(Clone, Copy)]
pub struct Facts {
    pub name: &'static str,
    pub group: &'static str,
    /// The eight planets and Pluto
    pub major: bool,
    /// Equatorial or mean radius, m
    pub radius: f64,
    /// Semi-major axis, AU
    pub axis: f64,
    pub pull: Pull,
}

const fn planet(name: &'static str, axis: f64, mu: f64, radius: f64, lowest: f64) -> Facts {
    Facts { name, group: "planet", major: true, radius, axis, pull: Pull { mu, lowest } }
}

/// Too light to be worth a flyby.
const fn small(name: &'static str, group: &'static str, axis: f64, radius: f64) -> Facts {
    Facts { name, group, major: false, radius, axis, pull: Pull { mu: 0.0, lowest: 0.0 } }
}

pub const VENUS: usize = 1;
pub const EARTH: usize = 2;
pub const MARS: usize = 3;
pub const JUPITER: usize = 4;
pub const SATURN: usize = 5;
pub const URANUS: usize = 6;
pub const NEPTUNE: usize = 7;
pub const PLUTO: usize = 8;
pub const COUNT: usize = 21;

/// Everywhere else a body is its index here.
pub static BODIES: [Facts; COUNT] = [
    planet("mercury", 0.387, 2.2032e13, 2.4397e6, 2.64e6),
    planet("venus", 0.723, 3.24859e14, 6.0518e6, 6.35e6),
    planet("earth", 1.0, 3.98600435e14, 6.3781e6, 6.68e6),
    planet("mars", 1.524, 4.282837e13, 3.3962e6, 3.60e6),
    planet("jupiter", 5.203, 1.26712764e17, 7.1492e7, 7.5e7),
    planet("saturn", 9.54, 3.7940585e16, 6.0268e7, 1.4e8), // stays outside the main rings
    planet("uranus", 19.2, 5.794556e15, 2.5559e7, 2.7e7),
    planet("neptune", 30.1, 6.836527e15, 2.4764e7, 2.6e7),
    Facts {
        name: "pluto",
        group: "dwarf",
        major: true,
        radius: 1.1883e6,
        axis: 39.5,
        pull: Pull { mu: 9.755e11, lowest: 1.3e6 },
    },
    small("vesta", "asteroid", 2.362, 2.627e5),
    small("ceres", "dwarf", 2.767, 4.697e5),
    small("pallas", "asteroid", 2.769, 2.565e5),
    small("psyche", "asteroid", 2.924, 1.11e5),
    small("hygiea", "asteroid", 3.142, 2.17e5),
    small("orcus", "dwarf", 39.1, 4.55e5),
    small("haumea", "dwarf", 42.9, 7.98e5),
    small("quaoar", "dwarf", 43.5, 5.55e5),
    small("makemake", "dwarf", 45.3, 7.15e5),
    small("gonggong", "dwarf", 67.4, 6.15e5),
    small("eris", "dwarf", 68.1, 1.163e6),
    small("sedna", "dwarf", 521.2, 5.0e5),
];

/// How far from the Sun a trip to or from it ends, AU.  See sun.rs.
pub const SUN_ORBIT: f64 = 0.1;
/// The Sun in a request.  The solver flies to one of its spots instead.
pub const SUN: usize = COUNT;
/// Places tried around that orbit
pub const SPOTS: usize = 72;

/// Beyond the Solar System: numbered after the Sun's spots.  They move in a straight line at a steady speed.
pub const FAR: usize = SUN + 1 + COUNT * SPOTS;

/// A star as catalogs give it, at J2000.
pub struct Star {
    /// Right ascension and declination, degrees
    pub at: (f64, f64),
    /// Its motion across the sky, east (times the cosine of declination) and north, milliarcseconds a year
    pub drift: (f64, f64),
    /// Milliarcseconds
    pub parallax: f64,
    /// Away from the Sun, km/s
    pub away: f64,
}

pub struct Distant {
    pub title: &'static str,
    pub facts: Facts,
    /// None for the gravity lens focus, which is opposite the last star
    pub star: Option<Star>,
}

const fn star(name: &'static str, title: &'static str, light_years: f64, suns: f64, star: Star) -> Distant {
    Distant { title, facts: small(name, "star", light_years * 63241.077, suns * 6.957e8), star: Some(star) }
}

/// Distance at which the Sun's gravity brings light that grazes it to a focus, or a little more, AU
pub const FOCUS: f64 = 550.0;

/// Sources: Alpha Centauri, the balance point of A and B, from Akeson et al. 2021 (arXiv:2104.10086), moved back
/// from 2019.5.  The others as Wikipedia quotes them, mostly from Gaia DR3 and Hipparcos.
pub static DISTANT: [Distant; 7] = [
    Distant { title: "Gravity lens focus", facts: small("lens-focus", "beyond", FOCUS, 0.0), star: None },
    star("alpha-centauri", "Alpha Centauri", 4.344, 1.223,
        Star { at: (219.89937, -60.835426), drift: (-3639.95, 700.40), parallax: 750.81, away: -22.38 }),
    star("barnards-star", "Barnard's Star", 5.963, 0.187,
        Star { at: (269.452077, 4.693365), drift: (-801.551, 10362.394), parallax: 546.9759, away: -110.47 }),
    star("sirius", "Sirius", 8.608, 1.714,
        Star { at: (101.287155, -16.716117), drift: (-546.01, -1223.07), parallax: 378.9, away: -5.5 }),
    star("epsilon-eridani", "Epsilon Eridani", 10.475, 0.742,
        Star { at: (53.232687, -9.458259), drift: (-975.17, 19.49), parallax: 311.37, away: 16.376 }),
    star("tau-ceti", "Tau Ceti", 11.912, 0.801,
        Star { at: (26.017014, -15.937479), drift: (-1721.728, 854.963), parallax: 273.8097, away: -16.68 }),
    star("trappist-1", "TRAPPIST-1", 40.662, 0.119,
        Star { at: (346.622367, -5.041400), drift: (930.788, -479.038), parallax: 80.2123, away: -52.97 }),
];

impl Star {
    /// Position (m) and velocity (m/s) at J2000.
    fn state(&self) -> (Vec3, Vec3) {
        let mas = (1.0_f64 / 3.6e6).to_radians();
        let ((sin_a, cos_a), (sin_d, cos_d)) = (self.at.0.to_radians().sin_cos(), self.at.1.to_radians().sin_cos());
        let out = vec3(cos_d * cos_a, cos_d * sin_a, sin_d);
        let (east, north) = (vec3(-sin_a, cos_a, 0.0), vec3(-sin_d * cos_a, -sin_d * sin_a, cos_d));
        let distance = AU / (self.parallax * mas);
        let across = (east * self.drift.0 + north * self.drift.1) * (mas / YEAR * distance);
        (out * distance, across + out * (self.away * 1e3))
    }
}

/// Whether it is a star, which takes its own search: see plan.rs.
pub fn is_star(body: usize) -> bool {
    body > FAR
}

/// Not in BODIES, which lists what has a place in the sky tables.
static SUN_FACTS: Facts = small("sun", "star", SUN_ORBIT, 6.957e8);

pub fn facts(body: usize) -> &'static Facts {
    match body.checked_sub(FAR).and_then(|i| DISTANT.get(i)) {
        Some(distant) => &distant.facts,
        None => BODIES.get(body).unwrap_or(&SUN_FACTS),
    }
}

/// The body number of a place on the Sun orbit in the same plane as `partner`'s own orbit.
/// It stays put: a ship may join a circular orbit anywhere, so there is no date to meet.
/// Places beyond the Solar System have no orbit, so Earth's stands in.
pub fn sun_spot(partner: usize, spot: usize) -> usize {
    let partner = if partner < COUNT { partner } else { EARTH };
    SUN + 1 + partner * SPOTS + spot % SPOTS
}

/// GM of the bodies too light for flybys, m^3/s^2, from the masses Wikipedia quotes.  Sedna's is a guess from its size,
/// at twice the density of water.
const LIGHT: [(&str, f64); 12] = [
    ("vesta", 1.729e10), ("ceres", 6.263e10), ("pallas", 1.363e10), ("psyche", 1.60e9), ("hygiea", 5.50e9), ("orcus", 3.66e10),
    ("haumea", 2.64e11), ("quaoar", 8.0e10), ("makemake", 1.80e11), ("gonggong", 1.17e11), ("eris", 1.093e12), ("sedna", 7.0e10),
];

/// The orbits a trip may start or end in, as distances from the body's centre, m
pub struct Orbits {
    pub mu: f64,
    /// Used unless another is asked for: the lowest safe flyby, or a fifth of the radius up for small bodies
    pub usual: f64,
    pub lowest: f64,
    /// Half the distance at which the Sun takes over, beyond which orbits don't last
    pub highest: f64,
}

/// Lowest altitudes for an orbit, km, from Mercury to Pluto: clear of the air, or of the mountains
const LOWEST: [f64; 9] = [50.0, 200.0, 160.0, 150.0, 1000.0, 1000.0, 1000.0, 1000.0, 50.0];

/// None for the Sun's orbit and places beyond the planets.
pub fn orbits(body: usize) -> Option<Orbits> {
    let Facts { name, radius, axis, pull, .. } = BODIES.get(body)?;
    let light = || LIGHT.iter().find(|l| l.0 == *name).map(|l| Pull { mu: l.1, lowest: 1.2 * radius });
    let Pull { mu, lowest: usual } = if pull.mu > 0.0 { *pull } else { light()? };
    let lowest = LOWEST.get(body).map_or(1.05 * radius, |km| radius + km * 1e3);
    Some(Orbits { mu, usual, lowest, highest: 0.5 * axis * AU * (mu / (3.0 * MU_SUN)).cbrt() })
}

pub fn find(name: &str) -> Option<usize> {
    let distant = || DISTANT.iter().position(|d| d.facts.name == name).map(|i| FAR + i);
    BODIES.iter().position(|b| b.name == name).or_else(distant)
}

pub struct Series {
    terms: usize,
    granules: usize,
    start: f64,
    length: f64,
    data: Vec<f64>,
}

/// Where everything is on any date.
pub struct Sky {
    tables: Arc<Tables>,
    /// If set, this is the sky backward and in a mirror, and that a date is this less the one in the tables.  See `reversed`.
    back: Option<f64>,
    /// Light speed, and the size of the orbit around the Sun, AU.  Both differ around a planet.
    pub c: f64,
    pub near: f64,
}

/// The position tables, one series per body in the order of BODIES.
struct Tables {
    series: Vec<Series>,
    /// Position and velocity at each Sun spot, in the order of `sun_spot`
    spots: Vec<(Vec3, Vec3)>,
    /// Position and velocity at J2000 of each place in DISTANT
    distant: Vec<(Vec3, Vec3)>,
    /// Set if this is the sky around a planet.  Then bodies are its moons, and the Sun is the planet.
    world: Option<World>,
}

fn bytes<const N: usize>(from: &[u8], at: usize) -> Option<[u8; N]> {
    let part = from.get(at..at.checked_add(N)?)?;
    let mut out = [0; N];
    out.copy_from_slice(part);
    Some(out)
}

fn whole(from: &[u8], at: usize) -> Option<usize> {
    usize::try_from(i32::from_le_bytes(bytes(from, at)?)).ok()
}

fn number(from: &[u8], at: usize) -> Option<f64> {
    Some(f64::from_le_bytes(bytes(from, at)?))
}

/// Reads the series of one body, if the table has it.
pub fn read_series(table: &[u8], name: &str) -> Option<Series> {
    if table.get(..8)? != b"SOLTAB01" {
        return None;
    }
    for i in 0..whole(table, 8)? {
        let at = 12 + 44 * i;
        let label: [u8; 12] = bytes(table, at)?;
        let used = label.iter().position(|&b| b == 0).unwrap_or(12);
        if &label[..used] != name.as_bytes() {
            continue;
        }
        let (terms, granules) = (whole(table, at + 12)?, whole(table, at + 16)?);
        let offset = usize::try_from(i64::from_le_bytes(bytes(table, at + 36)?)).ok()?;
        if terms < 2 || granules == 0 {
            return None;
        }
        let count = terms.checked_mul(granules)?.checked_mul(3)?;
        let block = table.get(offset..offset.checked_add(count.checked_mul(8)?)?)?;
        let mut data = Vec::with_capacity(count);
        for k in 0..count {
            data.push(number(block, 8 * k)?);
        }
        return Some(Series { terms, granules, start: number(table, at + 20)?, length: number(table, at + 28)?, data });
    }
    None
}

impl Sky {
    pub fn load(paths: &[String]) -> io::Result<Sky> {
        let mut tables = Vec::new();
        for path in paths {
            match std::fs::read(path) {
                Ok(table) => tables.push(table),
                Err(e) => return Err(io::Error::other(format!("can't read {path}: {e}"))),
            }
        }
        Sky::collect(&mut |name| tables.iter().find_map(|t| read_series(t, name))).map_err(io::Error::other)
    }

    /// Takes each body's series from `find`, so that the tables can come from somewhere other than files.
    pub fn collect(find: &mut dyn FnMut(&str) -> Option<Series>) -> Result<Sky, String> {
        let mut series = Vec::new();
        for body in BODIES.iter() {
            match find(body.name) {
                Some(s) => series.push(s),
                None => return Err(format!("the position tables lack {}", body.name)),
            }
        }
        let mut sky = Tables { series, spots: Vec::new(), distant: Vec::new(), world: None };
        for partner in 0..COUNT {
            sky.add_spots(partner, 0.0, SUN_ORBIT * AU);
        }
        for distant in DISTANT.iter() {
            sky.distant.push(match (&distant.star, &DISTANT[DISTANT.len() - 1].star) {
                (Some(star), _) => star.state(),
                // the star it looks at moves by a degree in 4,000 years, so this stays put
                (None, Some(target)) => {
                    let to = target.state().0;
                    (to * (-FOCUS * AU / to.norm()), Vec3::ZERO)
                }
                (None, None) => (Vec3::ZERO, Vec3::ZERO),
            });
        }
        Ok(Sky { tables: Arc::new(sky), back: None, c: C, near: SUN_ORBIT })
    }

    /// The sky around a planet.  `date`: when the orbit around it lines up with those of its moons, real seconds after J2000
    pub fn around(world: World, date: f64) -> Sky {
        let near = world.facts[world.moons.len()].axis;
        let (count, c, date) = (world.moons.len(), C * world.speed(), date * world.time);
        let mut sky = Tables { series: Vec::new(), spots: Vec::new(), distant: Vec::new(), world: Some(world) };
        for partner in 0..count {
            sky.add_spots(partner, date, near * AU);
        }
        Sky { tables: Arc::new(sky), back: None, c, near }
    }

    /// The same sky with another orbit close to the planet, for a date in there
    pub fn with_near(&self, near: f64, t: f64) -> Sky {
        let old = &self.tables;
        let mut sky = Tables { series: Vec::new(), spots: Vec::new(), distant: Vec::new(), world: old.world.clone() };
        if let Some(world) = sky.world.as_mut() {
            let moons = world.moons.len();
            world.facts[moons].axis = near;
            for partner in 0..moons {
                sky.add_spots(partner, t, near * AU);
            }
        }
        Sky { tables: Arc::new(sky), back: None, c: self.c, near }
    }

    pub fn world(&self) -> Option<&World> {
        self.tables.world.as_ref()
    }


    pub fn facts(&self, body: usize) -> &Facts {
        match self.world() {
            Some(world) => &world.facts[body.min(world.moons.len())],
            None => facts(body),
        }
    }

    /// See `orbits`.  In the sky around a planet, sizes are scaled like the rest.
    pub fn orbits(&self, body: usize) -> Option<Orbits> {
        let Some(world) = self.world() else { return orbits(body) };
        let Orbits { mu, usual, lowest, highest } = world.moons.get(body)?.orbits()?;
        let size = world.length;
        Some(Orbits { mu: mu * size * world.speed() * world.speed(), usual: usual * size, lowest: lowest * size, highest: highest * size })
    }

    /// The bodies that flybys may use
    pub fn flyers(&self) -> Vec<usize> {
        match self.world() {
            Some(world) => (0..world.moons.len()).filter(|&b| world.facts[b].pull.mu > 0.0).collect(),
            None => vec![VENUS, EARTH, MARS, JUPITER, SATURN, URANUS, NEPTUNE],
        }
    }

    /// How near the Sun flybys can take a ship, AU
    pub fn inmost(&self) -> f64 {
        self.world().map_or(facts(VENUS).axis, |w| w.facts[0].axis)
    }

    /// The same bodies seen in a film played backward and in a mirror, with date t at sum - t.
    ///
    /// Backward alone, everything would circle the wrong way.  The mirror, which keeps the ecliptic's pole in
    /// place, puts that right.  A trip in here is one from its destination to its origin out there, at the same cost.
    pub fn reversed(&self, sum: f64) -> Sky {
        Sky { tables: self.tables.clone(), back: Some(sum), c: self.c, near: self.near }
    }

    /// Position (m) and velocity (m/s), as in `Tables::state`.
    pub fn state(&self, body: usize, t: f64) -> (Vec3, Vec3) {
        match self.back {
            None => self.tables.state(body, t),
            Some(sum) => {
                let (r, v) = self.tables.state(body, sum - t);
                (mirrored(r), mirrored(v) * -1.0)
            }
        }
    }

    pub fn place(&self, body: usize, t: f64) -> Vec3 {
        self.state(body, t).0
    }
}

/// The other side of the plane that holds the y axis and the ecliptic's pole
pub fn mirrored(r: Vec3) -> Vec3 {
    vec3(-r.x, r.y, r.z)
}

impl Tables {
    /// Adds the spots on the orbit of this radius (m) in the plane of a body's orbit at time t.
    fn add_spots(&mut self, partner: usize, t: f64, radius: f64) {
        let (r, v) = self.state(partner, t);
        let (out, up) = (r / r.norm(), r.cross(v));
        let ahead = (up / up.norm()).cross(out);
        for spot in 0..SPOTS {
            let (sin, cos) = (std::f64::consts::TAU * spot as f64 / SPOTS as f64).sin_cos();
            self.spots.push(((out * cos + ahead * sin) * radius, (ahead * cos - out * sin) * (MU_SUN / radius).sqrt()));
        }
    }

    /// Position (m) and velocity (m/s).  NaN before the table's dates, which every solver step rejects.
    /// After them, a body goes on along the ellipse it was last on, so its place on it slowly becomes a guess.
    pub fn state(&self, body: usize, t: f64) -> (Vec3, Vec3) {
        if body >= FAR {
            let (r, v) = self.distant[body - FAR];
            return (r + v * t, v);
        }
        if body > SUN {
            return self.spots[body - SUN - 1];
        }
        if let Some(world) = &self.world {
            return world.state(body, t);
        }
        let s = &self.series[body];
        let q = (t - s.start) / s.length;
        if q >= s.granules as f64 && t < f64::INFINITY {
            let end = s.start + s.length * (s.granules as f64 - 1e-6);
            let (r, v) = self.state(body, end);
            return along(r, v, t - end);
        }
        if !(q >= 0.0 && q < s.granules as f64) {
            let nan = vec3(f64::NAN, f64::NAN, f64::NAN);
            return (nan, nan);
        }
        let granule = q as usize;
        let x = 2.0 * (q - granule as f64) - 1.0;
        let at = 3 * s.terms * granule;
        let axis = |k: usize| {
            let c = &s.data[at + k * s.terms..at + (k + 1) * s.terms];
            let (mut t0, mut t1) = (1.0, x);
            let (mut d0, mut d1) = (0.0, 1.0);
            let (mut place, mut rate) = (c[0] + c[1] * x, c[1]);
            for &term in &c[2..] {
                let (t2, d2) = (2.0 * x * t1 - t0, 2.0 * t1 + 2.0 * x * d1 - d0);
                place += term * t2;
                rate += term * d2;
                (t0, t1, d0, d1) = (t1, t2, d1, d2);
            }
            (place, rate * 2.0 / s.length)
        };
        let (x, y, z) = (axis(0), axis(1), axis(2));
        (vec3(x.0, y.0, z.0), vec3(x.1, y.1, z.1))
    }
}

/// Where an ellipse around the Sun leads from (r, v) in time t.
fn along(r: Vec3, v: Vec3, t: f64) -> (Vec3, Vec3) {
    let n = r.norm();
    let a = 1.0 / (2.0 / n - v.dot(v) / MU_SUN);
    let mean = (MU_SUN / (a * a * a)).sqrt();
    // e cos E and e sin E at the start
    let (c, s) = (1.0 - n / a, r.dot(v) / (MU_SUN * a).sqrt());
    // the change in E, by Newton's method, less whole turns
    let turn = std::f64::consts::TAU;
    let m = (mean * t) % turn;
    let mut x = m;
    for _ in 0..30 {
        let (sin, cos) = x.sin_cos();
        let step = (x - c * sin + s * (1.0 - cos) - m) / (1.0 - c * cos + s * sin);
        x -= step.clamp(-1.0, 1.0);
        if step.abs() < 1e-14 {
            break;
        }
    }
    let (sin, cos) = x.sin_cos();
    let now = a * (1.0 - c * cos + s * sin);
    let f = 1.0 - a / n * (1.0 - cos);
    let g = (sin - c * sin + s * (1.0 - cos)) / mean;
    let speed = (MU_SUN * a).sqrt() / now;
    (r * f + v * g, r * (-speed / n * sin) + v * (1.0 - a / now * (1.0 - cos)))
}

/// Seconds from J2000 at 00:00 on a Gregorian date.
pub fn seconds(year: i64, month: i64, day: i64) -> f64 {
    let a = (14 - month) / 12;
    let (y, m) = (year + 4800 - a, month + 12 * a - 3);
    let number = day + (153 * m + 2) / 5 + 365 * y + y / 4 - y / 100 + y / 400 - 32045;
    ((number - 2451545) as f64 - 0.5) * DAY
}
