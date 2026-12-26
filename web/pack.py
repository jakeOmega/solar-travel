"""Pack the position tables into one small file for the web version: python3 pack.py OUT TABLE...

The tables are in the format of prototype/table.py.  Each coefficient is rounded to a whole metre and
written as a variable-length integer (zigzag, 7 bits a byte, lowest first), which takes about a third of the space.
Same header, except that the magic is 'SOLPAK01' and offsets are to the packed numbers.

The bytes are then written as a JSON list of base64 strings, to join after decoding.  An artifact on claude.ai
doesn't give a binary file to people who open it by a public link.
"""
import json
import struct
import sys
from array import array
from base64 import b64encode


def varint(value):
    value = value * 2 if value >= 0 else -value * 2 - 1
    while value > 127:
        yield value & 127 | 128
        value >>= 7
    yield value


entries, blocks = [], []
for path in sys.argv[2:]:
    with open(path, "rb") as f:
        table = f.read()
    assert table[:8] == b"SOLTAB01", path
    for i in range(struct.unpack_from("<i", table, 8)[0]):
        name, terms, granules, start, length, at = struct.unpack_from("<12siiddq", table, 12 + 44 * i)
        numbers = array("d", table[at:at + 24 * terms * granules])
        if sys.byteorder == "big":
            numbers.byteswap()
        entries.append((name, terms, granules, start, length))
        blocks.append(bytes(b for x in numbers for b in varint(round(x))))

at = 12 + 44 * len(entries)
packed = b"SOLPAK01" + struct.pack("<i", len(entries))
for entry, block in zip(entries, blocks):
    packed += struct.pack("<12siiddq", *entry, at)
    at += len(block)
packed += b"".join(blocks)
PIECE = 3 * 16384     # a multiple of 3, so that each piece decodes by itself
with open(sys.argv[1], "w") as f:
    json.dump([b64encode(packed[i:i + PIECE]).decode() for i in range(0, len(packed), PIECE)], f, indent=0)
