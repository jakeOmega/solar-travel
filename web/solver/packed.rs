//! Undoes web/pack.py: turns one body's packed coefficients back into a table that bodies.rs reads.

fn number<const N: usize>(from: &[u8], at: usize) -> Option<[u8; N]> {
    from.get(at..at.checked_add(N)?)?.try_into().ok()
}

fn whole(from: &[u8], at: usize) -> Option<usize> {
    usize::try_from(i32::from_le_bytes(number(from, at)?)).ok()
}

/// A table in the format of prototype/table.py that holds only the body `name`.
pub fn unpack(packed: &[u8], name: &str) -> Option<Vec<u8>> {
    const HEAD: usize = 12 + 44;
    if packed.get(..8)? != b"SOLPAK01" {
        return None;
    }
    for i in 0..whole(packed, 8)? {
        let at = 12 + 44 * i;
        let entry = packed.get(at..at + 44)?;
        let used = entry.iter().take(12).position(|&b| b == 0).unwrap_or(12);
        if &entry[..used] != name.as_bytes() {
            continue;
        }
        let count = whole(entry, 12)?.checked_mul(whole(entry, 16)?)?.checked_mul(3)?;
        let start = usize::try_from(i64::from_le_bytes(number(entry, 36)?)).ok()?;
        let mut table = Vec::with_capacity(HEAD + 8 * count);
        table.extend_from_slice(b"SOLTAB01");
        table.extend_from_slice(&1_i32.to_le_bytes());
        table.extend_from_slice(&entry[..36]);
        table.extend_from_slice(&(HEAD as i64).to_le_bytes());
        let mut bytes = packed.get(start..)?.iter();
        for _ in 0..count {
            let (mut value, mut shift) = (0_u64, 0);
            loop {
                let byte = *bytes.next()?;
                value |= u64::from(byte & 127).checked_shl(shift)?;
                shift += 7;
                if byte < 128 {
                    break;
                }
            }
            // zigzag: even numbers are positive, odd ones negative
            let metres = (value >> 1) as i64 ^ -((value & 1) as i64);
            table.extend_from_slice(&(metres as f64).to_le_bytes());
        }
        return Some(table);
    }
    None
}
