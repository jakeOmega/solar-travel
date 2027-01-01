//! Moons, and trips between moons of the same planet.
//!
//! A planet and its moons work like the Sun and its planets, only smaller and quicker.  So for trips that stay with one
//! planet, this builds a sky of its own, scaled up until the planet pulls as hard as the Sun and its inmost moon is 1 AU
//! away, and turned so that the moons go around the ecliptic's pole.  The solvers then work in there as they are, with
//! the moons for planets and an orbit close to the planet in place of the one close to the Sun.  Light speed is scaled
//! too.  The Sun's pull is left out.
//!
//! On trips to or from anywhere else, a ship leaves the planet from the moon's orbit: see `Berth` in moor.rs.
use crate::bodies::*;
use crate::lambert::POLE;
use crate::vector::{vec3, Vec3};
use std::f64::consts::TAU;

pub struct Moon {
    pub name: &'static str,
    pub title: &'static str,
    /// Index in BODIES
    pub planet: usize,
    /// GM, m^3/s^2
    pub mu: f64,
    /// Mean radius, m
    pub radius: f64,
    /// Lowest safe height, m
    pub low: f64,
    /// Heavy enough to be worth a flyby
    flybys: bool,
    /// Semi-major axis, m
    pub axis: f64,
    e: f64,
    /// Inclination to the plane its orbit precesses about, rad
    tilt: f64,
    /// Pole of that plane, J2000 ecliptic axes
    pole: (f64, f64, f64),
    /// Angles at J2000, rad, and their rates, rad/day.  The first is the mean longitude.
    longitude: (f64, f64),
    /// Of the point nearest the planet
    near: (f64, f64),
    node: (f64, f64),
    /// Swings of the longitude: size, phase and rate
    swings: &'static [(f64, f64, f64)],
}

/// Fitted by prototype/moons.py to published theories from 1950 to 2135: ELP 2000-82B for the Moon, Lainey's for Mars,
/// L1.2 for Jupiter, TASS 1.7 for Saturn and GUST86 for Uranus, and for Triton and Charon to the IAU's rotation
/// formulas, since both always face their planet.  They stay within 1.3 degrees of those, mostly within 0.3.
/// Masses and radii are JPL's.
pub static MOONS: [Moon; 21] = [
    Moon {
        name: "moon", title: "Moon", planet: EARTH, mu: 4.9028e+12, radius: 1.7374e+06, low: 1e+05, flybys: false,
        axis: 3.8438101e+08, e: 0.05481, tilt: 0.089842, pole: (1.3622147e-05, 0.00011756132, 0.99999999),
        longitude: (0.7840941, 0.2299708304596), near: (-1.572736, 0.001943754), node: (-0.8433138, -0.00092488129),
        swings: &[(0.02179, 1.760025, 0.197510133), (0.01005, -2.169473, 0.425537375)],
    },
    Moon {
        name: "phobos", title: "Phobos", planet: MARS, mu: 709000.0, radius: 11100.0, low: 2000.0, flybys: false,
        axis: 9375291.5, e: 0.01516, tilt: 0.018816, pole: (0.44596254, -0.056185138, 0.89328643),
        longitude: (-2.222834, 19.70206302652), near: (-0.2666644, 0.007595581), node: (2.243967, -0.0076048576),
        swings: &[(1.059, -1.856514, 1.79316587e-05)],
    },
    Moon {
        name: "deimos", title: "Deimos", planet: MARS, mu: 96000.0, radius: 6200.0, low: 1000.0, flybys: false,
        axis: 23457663.0, e: 0.0002723, tilt: 0.031267, pole: (0.43224, -0.055090411, 0.90007423),
        longitude: (-2.480365, 4.977013847953), near: (-2.720591, 0.00031341362), node: (0.2220034, -0.00031548467),
        swings: &[(0.004716, -0.1744576, 0.000315445223)],
    },
    Moon {
        name: "io", title: "Io", planet: JUPITER, mu: 5.95992e+12, radius: 1.8216e+06, low: 3e+05, flybys: true,
        axis: 4.2176556e+08, e: 0.004124, tilt: 0.00062839, pole: (-0.014476229, -0.035744411, 0.99925611),
        longitude: (0.7020678, 3.551552285674), near: (1.210033, -0.012906848), node: (-1.43279, -0.002314577),
        swings: &[],
    },
    Moon {
        name: "europa", title: "Europa", planet: JUPITER, mu: 3.20274e+12, radius: 1.5608e+06, low: 1e+05, flybys: true,
        axis: 6.7106367e+08, e: 0.0093, tilt: 0.0080938, pole: (-0.014285623, -0.035498875, 0.99926761),
        longitude: (-2.187626, 1.769322710545), near: (-1.932361, -0.012906905), node: (-2.71172, -0.00056921586),
        swings: &[],
    },
    Moon {
        name: "ganymede", title: "Ganymede", planet: JUPITER, mu: 9.88783e+12, radius: 2.6312e+06, low: 1e+05, flybys: true,
        axis: 1.0704086e+09, e: 0.001488, tilt: 0.0033041, pole: (-0.013890735, -0.034619084, 0.99930404),
        longitude: (-2.061533, 0.8782079220191), near: (-1.146121, 0.0001072596), node: (1.310308, -0.00012027868),
        swings: &[],
    },
    Moon {
        name: "callisto", title: "Callisto", planet: JUPITER, mu: 7.17928e+12, radius: 2.4103e+06, low: 1e+05, flybys: true,
        axis: 1.8827382e+09, e: 0.007367, tilt: 0.0072795, pole: (-0.0061899336, -0.029783748, 0.9995372),
        longitude: (1.587472, 0.3764862407659), near: (0.06824876, 3.1605161e-05), node: (-0.9229037, -1.7146634e-05),
        swings: &[],
    },
    Moon {
        name: "mimas", title: "Mimas", planet: SATURN, mu: 2.503e+09, radius: 198200.0, low: 30000.0, flybys: false,
        axis: 1.8558752e+08, e: 0.01912, tilt: 0.028257, pole: (0.085457014, 0.46242986, 0.88252803),
        longitude: (2.098725, 6.667061735364), near: (1.901919, 0.017470805), node: (2.316883, -0.017445395),
        swings: &[(0.7574, 2.467052, 0.000243805969), (0.01257, 1.114525, 0.000731321121), (0.002251, -1.196305, 0.0279232194)],
    },
    Moon {
        name: "enceladus", title: "Enceladus", planet: SATURN, mu: 7.21e+09, radius: 252100.0, low: 30000.0, flybys: false,
        axis: 2.3806721e+08, e: 0.004811, tilt: 0.00025502, pole: (0.085463474, 0.46241769, 0.88253378),
        longitude: (2.484885, 4.585536750498), near: (2.295397, 0.0058985566), node: (-0.9338473, -0.0072805183),
        swings: &[(0.004503, 1.101639, 0.00154923325), (0.003367, -0.7638506, 0.00442726583)],
    },
    Moon {
        name: "tethys", title: "Tethys", planet: SATURN, mu: 4.121e+10, radius: 531100.0, low: 50000.0, flybys: true,
        axis: 2.9468887e+08, e: 0.0002018, tilt: 0.019014, pole: (0.085469052, 0.46240853, 0.88253804),
        longitude: (2.590537, 3.328306448105), near: (-1.419401, 0.0034487935), node: (-2.429195, -0.0034525433),
        swings: &[(0.03594, -0.6764548, 0.000243954634)],
    },
    Moon {
        name: "dione", title: "Dione", planet: SATURN, mu: 7.312e+10, radius: 561400.0, low: 50000.0, flybys: true,
        axis: 3.7742096e+08, e: 0.002208, tilt: 0.00032987, pole: (0.085482704, 0.46234945, 0.88256767),
        longitude: (2.39048, 2.295717646271), near: (3.055342, 0.0014713646), node: (-2.923563, -0.0014717734),
        swings: &[],
    },
    Moon {
        name: "rhea", title: "Rhea", planet: SATURN, mu: 1.5394e+11, radius: 763800.0, low: 50000.0, flybys: true,
        axis: 5.2707087e+08, e: 0.0009662, tilt: 0.0059411, pole: (0.085646928, 0.4618738, 0.88280077),
        longitude: (0.2138308, 1.390853710956), near: (2.870204, 2.4751578e-05), node: (-0.8766963, -0.00048055992),
        swings: &[],
    },
    Moon {
        name: "titan", title: "Titan", planet: SATURN, mu: 8.97814e+12, radius: 2.5747e+06, low: 1e+06, flybys: true,
        axis: 1.2218621e+09, e: 0.02883, tilt: 0.0055867, pole: (0.08476808, 0.45255823, 0.8876967),
        longitude: (-0.5634115, 0.3940425750008), near: (2.867023, 2.4687567e-05), node: (-0.2661426, -2.4610371e-05),
        swings: &[],
    },
    Moon {
        name: "iapetus", title: "Iapetus", planet: SATURN, mu: 1.2052e+11, radius: 734500.0, low: 50000.0, flybys: true,
        axis: 3.5608321e+09, e: 0.02858, tilt: 0.14935, pole: (0.044777606, 0.21775402, 0.97497598),
        longitude: (0.8708529, 0.07920206859506), near: (-2.776359, 4.5492708e-06), node: (-1.287303, -4.846399e-06),
        swings: &[],
    },
    Moon {
        name: "miranda", title: "Miranda", planet: URANUS, mu: 4.3e+09, radius: 235800.0, low: 30000.0, flybys: false,
        axis: 1.2984908e+08, e: 0.001314, tilt: 0.075762, pole: (0.21193495, 0.96780877, -0.13575623),
        longitude: (-0.6348992, 4.445190550109), near: (-1.897672, 0.00095967062), node: (1.661136, -0.00097045675),
        swings: &[(0.02548, -0.7321472, 0.00137075771), (0.003097, -1.462784, 0.00274131669)],
    },
    Moon {
        name: "ariel", title: "Ariel", planet: URANUS, mu: 8.346e+10, radius: 578900.0, low: 50000.0, flybys: true,
        axis: 1.9093076e+08, e: 0.001284, tilt: 0.00079119, pole: (0.21194667, 0.96781539, -0.13569074),
        longitude: (-2.826299, 2.492952519309), near: (1.312534, 0.00029216123), node: (1.277595, -0.00029688737),
        swings: &[],
    },
    Moon {
        name: "umbriel", title: "Umbriel", planet: URANUS, mu: 8.509e+10, radius: 584700.0, low: 50000.0, flybys: true,
        axis: 2.6597607e+08, e: 0.003782, tilt: 0.0019496, pole: (0.2117506, 0.96784619, -0.13577714),
        longitude: (-1.984955, 1.516148108574), near: (-0.2542904, 0.00013822289), node: (2.893315, -0.00014026735),
        swings: &[],
    },
    Moon {
        name: "titania", title: "Titania", planet: URANUS, mu: 2.269e+11, radius: 788400.0, low: 50000.0, flybys: true,
        axis: 4.3629494e+08, e: 0.001122, tilt: 0.0014252, pole: (0.21138107, 0.9678615, -0.13624299),
        longitude: (-1.45618, 0.7217185094723), near: (-2.204075, 0.00011623227), node: (-1.954177, -9.644388e-05),
        swings: &[],
    },
    Moon {
        name: "oberon", title: "Oberon", planet: URANUS, mu: 2.053e+11, radius: 761400.0, low: 50000.0, flybys: true,
        axis: 5.8347125e+08, e: 0.00155, tilt: 0.0013068, pole: (0.21136899, 0.96784688, -0.13636557),
        longitude: (-0.2174205, 0.4666921205174), near: (-3.038609, 3.282536e-05), node: (1.100446, -8.5621446e-05),
        swings: &[],
    },
    Moon {
        name: "triton", title: "Triton", planet: NEPTUNE, mu: 1.4285e+12, radius: 1.3534e+06, low: 1e+05, flybys: false,
        axis: 3.547587e+08, e: 2.178e-06, tilt: 0.42139, pole: (-0.34416868, 0.29457684, -0.89150008),
        longitude: (1.540367, 1.069140846456), near: (2.466813, -0.0019005449), node: (-2.687961, -2.3998239e-05),
        swings: &[],
    },
    Moon {
        name: "charon", title: "Charon", planet: PLUTO, mu: 1.059e+11, radius: 606000.0, low: 50000.0, flybys: false,
        axis: 19596000.0, e: 0.0, tilt: 0.0, pole: (-0.67796791, 0.62449754, -0.38776583),
        longitude: (-0.7014669, 0.9837115923544), near: (0.0, 0.0), node: (0.0, 0.0),
        swings: &[],
    },
];

pub fn find(name: &str) -> Option<&'static Moon> {
    MOONS.iter().find(|m| m.name == name)
}

/// From J2000 ecliptic axes to ICRF: the reverse of `ecliptic` in trips.rs.
fn equatorial(r: Vec3) -> Vec3 {
    let (sin, cos) = OBLIQUITY.sin_cos();
    vec3(r.x, cos * r.y - sin * r.z, sin * r.y + cos * r.z)
}

impl Moon {
    /// Position from its planet (m) and velocity (m/s), ICRF axes, at a number of days after J2000.
    pub fn state(&self, day: f64) -> (Vec3, Vec3) {
        let at = |(start, rate): (f64, f64)| start + rate * day;
        let (mut mean, mut rate) = (at(self.longitude), self.longitude.1);
        for &(size, phase, speed) in self.swings {
            let (sin, cos) = at((phase, speed)).sin_cos();
            mean += size * sin;
            rate += size * speed * cos;
        }
        let (near, node, e) = (at(self.near), at(self.node), self.e);
        let m = (mean - near) % TAU;
        let mut x = m + e * m.sin();
        for _ in 0..6 {
            x -= (x - e * x.sin() - m) / (1.0 - e * x.cos());
        }
        let ((sin, cos), flat) = (x.sin_cos(), (1.0 - e * e).sqrt());
        let turn = (rate - self.near.1) / (1.0 - e * cos);
        // in its plane, from the node: place and velocity
        let turned = |x: f64, y: f64, angle: f64| {
            let (sin, cos) = angle.sin_cos();
            (x * cos - y * sin, x * sin + y * cos)
        };
        let (px, py) = turned(cos - e, flat * sin, near - node);
        let (mut vx, mut vy) = turned(-sin * turn, flat * cos * turn, near - node);
        let swing = self.near.1 - self.node.1;
        (vx, vy) = (vx - swing * py, vy + swing * px);
        let (sin, cos) = self.tilt.sin_cos();
        let (ax, ay) = turned(px, py * cos, node);
        let (mut wx, mut wy) = turned(vx, vy * cos, node);
        (wx, wy) = (wx - self.node.1 * ay, wy + self.node.1 * ax);
        // axes of the plane it precesses about
        let pole = vec3(self.pole.0, self.pole.1, self.pole.2);
        let side = vec3(-pole.y, pole.x, 0.0);
        let side = side / side.norm();
        let up = pole.cross(side);
        let place = |x: f64, y: f64, z: f64| equatorial(side * x + up * y + pole * z) * self.axis;
        (place(ax, ay, py * sin), place(wx, wy, vy * sin) / DAY)
    }

    /// None for Phobos, which is too light: orbits around it would reach past where Mars takes over.
    pub fn orbits(&self) -> Option<Orbits> {
        let (lowest, usual) = (self.radius + 0.5 * self.low.min(100e3), self.radius + self.low);
        let (lowest, usual) = if self.low > 500e3 { (usual, usual + 200e3) } else { (lowest, usual) }; // Titan's air
        let highest = 0.5 * self.axis * (self.mu / (3.0 * self.pull())).cbrt();
        (highest > usual).then_some(Orbits { mu: self.mu, usual, lowest, highest })
    }

    /// Whether ships fly by it
    pub fn flyable(&self) -> bool {
        self.flybys
    }

    /// The lowest safe flyby, m from its centre
    pub fn lowest(&self) -> f64 {
        self.radius + self.low
    }

    /// Whether its orbit lies about in the plane of another's, so that a ship can use both
    pub fn joins(&self, other: &Moon) -> bool {
        const TILTED: f64 = 0.1; // rad
        let (a, b) = (self.pole, other.pole);
        (a.0 * b.0 + a.1 * b.1 + a.2 * b.2).clamp(-1.0, 1.0).acos() < TILTED
    }

    /// GM of its planet, m^3/s^2
    pub fn pull(&self) -> f64 {
        BODIES[self.planet].pull.mu
    }

    /// Its speed on a circular orbit, m/s
    pub fn speed(&self) -> f64 {
        (self.pull() / self.axis).sqrt()
    }

    /// The largest orbit around its planet for trips to or from it, m
    pub fn inside(&self) -> f64 {
        0.7 * self.axis * (1.0 - self.e)
    }

    /// Days it takes to go around
    pub fn month(&self) -> f64 {
        TAU / self.longitude.1
    }
}

/// A planet and its moons, scaled up
#[derive(Clone)]
pub struct World {
    pub planet: usize,
    pub moons: Vec<&'static Moon>,
    /// One for each moon, then the orbit close to the planet.  In scaled units, like all the solver sees.
    pub facts: Vec<Facts>,
    /// How many times longer distances and times are
    pub length: f64,
    pub time: f64,
    /// Axes in there, and the real ones they stand for
    axes: [(Vec3, Vec3); 3],
}

impl World {
    /// `near`: size of the orbit around the planet, m.  `date`: seconds after J2000.  The axes suit the orbits of `ends` then.
    pub fn new(planet: usize, near: f64, date: f64, ends: &[&'static Moon]) -> World {
        let moons: Vec<&'static Moon> = MOONS.iter().filter(|m| m.planet == planet).collect();
        let length = AU / moons.iter().map(|m| m.axis).fold(f64::INFINITY, f64::min);
        let time = (length * length * length * BODIES[planet].pull.mu / MU_SUN).sqrt();
        let scaled = |mu: f64| mu * length * length * length / (time * time);
        let mut facts: Vec<Facts> = moons.iter().map(|m| Facts {
            name: m.name,
            group: "moon",
            major: true,
            radius: m.radius * length,
            axis: m.axis * length / AU,
            pull: Pull { mu: if m.flybys { scaled(m.mu) } else { 0.0 }, lowest: (m.radius + m.low) * length },
        }).collect();
        let body = &BODIES[planet];
        facts.push(Facts { name: body.name, group: body.group, major: true, radius: body.radius * length, axis: near * length / AU, pull: Pull { mu: 0.0, lowest: 0.0 } });
        let mut pole = Vec3::ZERO;
        for moon in ends {
            let (r, v) = moon.state(date / DAY);
            let up = r.cross(v);
            pole = pole + up / up.norm();
        }
        let pole = pole / pole.norm();
        // any direction across will do for the other axes, as long as both sets are right-handed
        let across = |pole: Vec3| {
            let side = pole.cross(if pole.x.abs() < 0.9 { vec3(1.0, 0.0, 0.0) } else { vec3(0.0, 1.0, 0.0) });
            side / side.norm()
        };
        let top = POLE / POLE.norm();
        let (a, b) = (across(top), across(pole));
        World { planet, moons, facts, length, time, axes: [(a, b), (top.cross(a), pole.cross(b)), (top, pole)] }
    }

    /// Position and velocity in there at a time in there
    pub fn state(&self, moon: usize, t: f64) -> (Vec3, Vec3) {
        let (r, v) = self.moons[moon].state(t / self.time / DAY);
        (self.inside(r) * self.length, self.inside(v) * self.speed())
    }

    /// A direction in there
    pub fn inside(&self, x: Vec3) -> Vec3 {
        self.axes.iter().fold(Vec3::ZERO, |sum, (a, b)| sum + *a * x.dot(*b))
    }

    /// The real position and velocity
    pub fn real(&self, r: Vec3, v: Vec3) -> (Vec3, Vec3) {
        let outside = |x: Vec3| self.axes.iter().fold(Vec3::ZERO, |sum, (a, b)| sum + *b * x.dot(*a));
        (outside(r) / self.length, outside(v) * (self.time / self.length))
    }

    /// How many times faster speeds are in there
    pub fn speed(&self) -> f64 {
        self.length / self.time
    }
}
