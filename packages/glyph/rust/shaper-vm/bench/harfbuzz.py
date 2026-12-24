"""Compares programs with the HarfBuzz library on this machine.

    harfbuzz.py <ask-program> <libharfbuzz> <seed> <texts> <font>...

Every face of every font is asked at its default position, both ends and in-between places of its
axes, and the borders of conditions on features: first for the metrics of each glyph, then for
seeded texts in every direction. HarfBuzz judges what the vendored reference gets wrong, above all
vertical text and glyph boxes away from the default position.
"""
import ctypes as c
import random
import struct
import subprocess
import sys

program, library, seed, texts, *fonts = sys.argv[1:]
hb = c.CDLL(library)
P, U, I = c.c_void_p, c.c_uint32, c.c_int32


def function(name, returns, *takes):
    f = getattr(hb, name)
    f.restype, f.argtypes = returns, takes
    return f


version = function("hb_version_string", c.c_char_p)
blob_from_file = function("hb_blob_create_from_file", P, c.c_char_p)
face_count = function("hb_face_count", U, P)
face_create = function("hb_face_create", P, P, U)
face_tables = function("hb_face_get_table_tags", U, P, U, P, P)
reference_table = function("hb_face_reference_table", P, P, U)
builder_create = function("hb_face_builder_create", P)
builder_add = function("hb_face_builder_add_table", I, P, U, P)
font_create = function("hb_font_create", P, P)
glyph_count = function("hb_face_get_glyph_count", U, P)
upem = function("hb_face_get_upem", U, P)
set_coords = function("hb_font_set_var_coords_normalized", None, P, P, U)
axis_count = function("hb_ot_var_get_axis_count", U, P)
h_advance = function("hb_font_get_glyph_h_advance", I, P, U)
v_advance = function("hb_font_get_glyph_v_advance", I, P, U)
v_origin = function("hb_font_get_glyph_v_origin", I, P, U, P, P)
extents = function("hb_font_get_glyph_extents", I, P, U, P)
unicodes = function("hb_face_collect_unicodes", None, P, P)
set_create = function("hb_set_create", P)
set_next = function("hb_set_next", I, P, P)
script_of = function("hb_unicode_script", U, P, U)
unicode_funcs = function("hb_unicode_funcs_get_default", P)
buffer_create = function("hb_buffer_create", P)
buffer_clear = function("hb_buffer_clear_contents", None, P)
add_utf16 = function("hb_buffer_add_utf16", None, P, P, I, U, I)
set_direction = function("hb_buffer_set_direction", None, P, I)
set_script = function("hb_buffer_set_script", None, P, U)
set_level = function("hb_buffer_set_cluster_level", None, P, I)
shape_full = function("hb_shape_full", I, P, P, P, U, P)
infos = function("hb_buffer_get_glyph_infos", P, P, P)
positions = function("hb_buffer_get_glyph_positions", P, P, P)
MISSING = -(1 << 31)
TRAK = 0x7472616B


def u16(d, at):
    return struct.unpack_from(">H", d, at)[0]


def i16(d, at):
    return struct.unpack_from(">h", d, at)[0]


def u32(d, at):
    return struct.unpack_from(">I", d, at)[0]


def borders(data, face, axes):
    """Places on both sides of the ends of every condition on features."""
    start = u32(data, 12 + 4 * face) if data[:4] == b"ttcf" else 0
    places = []
    for i in range(u16(data, start + 4)):
        record = start + 12 + 16 * i
        table = u32(data, record + 8)
        if data[record : record + 4] not in (b"GSUB", b"GPOS") or not u16(data, table + 2):
            continue
        cases = u32(data, table + 10) and table + u32(data, table + 10)
        for case in range(u32(data, cases + 4) if cases else 0):
            offset = u32(data, cases + 8 + 8 * case)
            conditions = cases + offset
            for j in range(u16(data, conditions) if offset else 0):
                at = conditions + u32(data, conditions + 2 + 4 * j)
                for end, out in ((i16(data, at + 4), -1), (i16(data, at + 6), 1)):
                    for step in (0, out):
                        place = [0] * axes
                        if u16(data, at + 2) < axes:
                            place[u16(data, at + 2)] = max(-32768, min(32767, end + step))
                        places.append(tuple(place))
    return sorted(set(places))


def without_tracking(face):
    """Tracking by size is left to others, and has no switch."""
    tags, n = (U * 256)(), U(256)
    face_tables(face, 0, c.byref(n), tags)
    if TRAK not in tags[: n.value]:
        return face
    bare = builder_create()
    for tag in tags[: n.value]:
        if tag != TRAK:
            builder_add(bare, tag, reference_table(face, tag))
    return bare


def judge_numbers(font, glyphs):
    numbers = []
    x, y, box = I(), I(), (I * 4)()
    for glyph in range(glyphs):
        v_origin(font, glyph, c.byref(x), c.byref(y))
        found = extents(font, glyph, box)
        numbers.append(
            (h_advance(font, glyph), -v_advance(font, glyph), y.value, *(box if found else [MISSING] * 4))
        )
    return numbers


def judge_shape(font, buffer, direction, script, units):
    text = (c.c_uint16 * len(units))(*units)
    buffer_clear(buffer)
    set_direction(buffer, 4 + direction)
    set_script(buffer, script)
    set_level(buffer, 1)
    add_utf16(buffer, text, len(units), 0, len(units))
    shapers = (c.c_char_p * 2)(b"ot", None)
    shape_full(font, buffer, None, 0, shapers)
    n = U()
    info = c.cast(infos(buffer, c.byref(n)), c.POINTER(U))
    position = c.cast(positions(buffer, None), c.POINTER(I))
    return [(info[i * 5], info[i * 5 + 2], *position[i * 5 : i * 5 + 4]) for i in range(n.value)]


def check(path, index, rng, tally):
    blob = blob_from_file(path.encode())
    data = open(path, "rb").read()
    face = without_tracking(face_create(blob, index))
    axes, glyphs = axis_count(face), glyph_count(face)
    places = [(0,) * axes]
    if axes:
        places += [(-16384,) * axes, (16384,) * axes]
        places += [tuple(rng.randint(-16384, 16384) for _ in range(axes)) for _ in range(5)]
        places += borders(data, index, axes)[:60]
    have = set_create()
    unicodes(face, have)
    by_script, at = {}, U(0xFFFFFFFF)
    while set_next(have, c.byref(at)):
        by_script.setdefault(script_of(unicode_funcs(), at.value), []).append(at.value)
    if not by_script:
        return
    scripts = sorted(s for s in by_script if s not in (0x5A797979, 0x5A696E68)) or sorted(by_script)
    shared = [c for s in (0x5A797979, 0x5A696E68) for c in by_script.get(s, [])]
    asks, requests = [], []
    for place in places:
        asks += ["move " + " ".join(map(str, place)), "numbers"]
        for _ in range(int(texts)):
            script = rng.choice(scripts)
            pick = lambda: rng.choice(shared if shared and rng.random() < 0.3 else by_script[script])
            text = "".join(chr(pick()) for _ in range(rng.randint(1, 12)))
            units = struct.unpack("<%dH" % (len(text.encode("utf-16-le", "surrogatepass")) // 2), text.encode("utf-16-le", "surrogatepass"))
            direction = rng.randrange(4)
            requests.append((direction, script, units))
            name = struct.pack(">I", script).decode()
            asks.append(f"shape {['ltr', 'rtl', 'ttb', 'btt'][direction]} {name} " + " ".join("%x" % u for u in units))
    done = subprocess.run([program, path, str(index)], input="\n".join(asks).encode(), capture_output=True)
    if done.returncode:
        print(f"{path} {index}: REFUSED {done.stderr.decode().strip()[-200:]}")
        return
    answer = memoryview(done.stdout).cast("i")
    at, request = 0, iter(requests)
    buffer = buffer_create()
    names = ["advance", "height", "origin", "left", "top", "width", "depth"]
    found, first = {}, {}

    def differs(what, *evidence):
        found[what] = found.get(what, 0) + 1
        first.setdefault(what, evidence)

    for place in places:
        font = font_create(face)
        set_coords(font, (I * max(axes, 1))(*place), axes)
        state = "moved" if any(place) else "at rest"
        for glyph, expected in enumerate(judge_numbers(font, glyphs)):
            actual = answer[at : at + 7].tolist()
            at += 7
            # Fonts that only need heights say nothing across.
            knows = [i < 3 or actual[i] != MISSING for i in range(7)]
            if actual[3] == actual[5] == 0:
                knows[3] = knows[5] = False
            for i, name in enumerate(names):
                if actual[i] != expected[i] and knows[i]:
                    differs(f"{name} {state}", place, glyph, actual, expected)
        tally["glyphs"] += glyphs
        for _ in range(int(texts)):
            direction, script, units = next(request)
            n = answer[at]
            at += 1
            if n < 0:
                tally["no plan"] += 1
                continue
            actual = [tuple(answer[at + i * 6 : at + i * 6 + 6]) for i in range(n)]
            at += n * 6
            expected = judge_shape(font, buffer, direction, script, units)
            tally["texts"] += 1
            if actual != expected:
                what = "down" if direction > 1 else "across"
                what += " glyphs" if [a[:2] for a in actual] != [a[:2] for a in expected] else " positions"
                differs(f"{what} {state}", place, direction, struct.pack(">I", script).decode(), "".join(map("\\u%04x".__mod__, units)), actual, expected)
    print(f"{path.split('/')[-1]} {index}: {len(places)} places, {glyphs} glyphs, {found}")
    tally["faces"] += 1
    tally["faces that differ"] += bool(found)
    for what, evidence in first.items():
        print(f"    {what}: {evidence}"[:900])


tally = dict.fromkeys(["faces", "faces that differ", "glyphs", "texts", "no plan"], 0)
print("HarfBuzz", version().decode())
for path in fonts:
    for index in range(face_count(blob_from_file(path.encode()))):
        check(path, index, random.Random(f"{seed} {path} {index}"), tally)
print(tally)
