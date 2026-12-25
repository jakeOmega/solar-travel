//! Dense linear solves, the one thing the Python prototype gets from numpy.
pub struct Matrix {
    pub n: usize,
    pub cells: Vec<f64>,
}

impl Matrix {
    pub fn from_fn(n: usize, f: impl Fn(usize, usize) -> f64) -> Matrix {
        let mut cells = Vec::with_capacity(n * n);
        for i in 0..n {
            for j in 0..n {
                cells.push(f(i, j));
            }
        }
        Matrix { n, cells }
    }

    /// Gaussian elimination with partial pivoting. None if singular.
    pub fn solve(&self, right: &[f64]) -> Option<Vec<f64>> {
        let n = self.n;
        let (mut a, mut b) = (self.cells.clone(), right.to_vec());
        for k in 0..n {
            let pivot = (k..n).max_by(|&i, &j| a[i * n + k].abs().total_cmp(&a[j * n + k].abs()))?;
            if a[pivot * n + k] == 0.0 {
                return None;
            }
            if pivot != k {
                for j in 0..n {
                    a.swap(pivot * n + j, k * n + j);
                }
                b.swap(pivot, k);
            }
            for i in k + 1..n {
                let factor = a[i * n + k] / a[k * n + k];
                for j in k..n {
                    a[i * n + j] -= factor * a[k * n + j];
                }
                b[i] -= factor * b[k];
            }
        }
        for i in (0..n).rev() {
            let known: f64 = (i + 1..n).map(|j| a[i * n + j] * b[j]).sum();
            b[i] = (b[i] - known) / a[i * n + i];
        }
        Some(b)
    }
}
