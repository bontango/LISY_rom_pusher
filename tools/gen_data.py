"""Erzeugt docs/data/*.js und docs/base/*.js fuer den LISY ROM Pusher.

    python tools/gen_data.py

Quellen (nur lesend): die SD-Skripte und ROM-Dateien von GottFA1/GottFA80/Gosof80, die
PinMAME-Treiber und die Releases in FPGA_source/bin. Ausgegeben werden NUR Pruefsummen,
Positionen, Patches (geaenderte Bytes), die eigenen Attract-Daten und Basis-JICs ohne ROMs.

Klassische Skripte statt JSON/fetch, damit die Seite auch als lokale Datei laeuft.
"""
import base64, gzip, hashlib, json, os, re, struct, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PROJ = os.path.dirname(ROOT)
SD80 = os.path.join(PROJ, 'FPGA System80', 'SD image (roms)')
SD1 = os.path.join(PROJ, 'FPGA System1', 'SD image (roms)')
BIN80 = os.path.join(PROJ, 'FPGA System80', 'FPGA_source', 'bin')
BIN1 = os.path.join(PROJ, 'FPGA System1', 'FPGA_source', 'bin')
IMG80 = os.path.join(PROJ, 'FPGA System80', 'GottFA80_SD_Image_v501_FP.img')
IMG1 = os.path.join(PROJ, 'FPGA System1', 'GottFA1_SD_Image_v200.img')
GOSOF = os.path.join(PROJ, 'Soundboards', 'FPGA Soundboard GTB')
SDG = os.path.join(GOSOF, 'SD image (roms)')
BING = os.path.join(GOSOF, 'FPGA_Source', 'bin')
IMGG = os.path.join(GOSOF, 'Gosof_Image_v1.21.img')
WPC = os.path.join(PROJ, 'pinmame', 'code', 'src', 'wpc')
SLOT = 16384
MAX_PATCH = 0.10     # ein Patch darf hoechstens 10 % des ROMs ersetzen


def rd(p, n=-1):
    with open(p, 'rb') as f:
        return f.read(n)


def crc(b): return '%08x' % zlib.crc32(b)
def sha1(b): return hashlib.sha1(b).hexdigest()


# --- PinMAME-Treiber: Set -> (Titel, {crc: name}) -------------------------------------
def parse_driver(path):
    txt = open(path, encoding='latin-1').read()
    macros = {}
    sets, pos = {}, 0
    for m in re.finditer(r'CORE_(?:CLONE|GAME)DEFNV?\(\s*(\w+)\s*,(?:\s*\w+\s*,)?\s*"([^"]+)"', txt):
        block = txt[pos:m.start()]
        pos = m.end()
        roms = {c.lower(): (n, s.lower()) for n, c, s in re.findall(
            r'"([^"]+)"\s*,(?:\s*\w+\s*,)*\s*CRC\((\w{8})\)\s*SHA1\((\w{40})\)', block)}
        sets[m[1]] = (m[2], roms)
    allroms = {c.lower(): (n, s.lower()) for n, c, s in re.findall(
        r'"([^"]+)"\s*,(?:\s*\w+\s*,)*\s*CRC\((\w{8})\)\s*SHA1\((\w{40})\)', txt)}
    return sets, allroms


SETS1, ROMS1 = parse_driver(os.path.join(WPC, 'gts1games.c'))
SETS80, ROMS80 = parse_driver(os.path.join(WPC, 'gts80games.c'))
SETS3, ROMS3 = parse_driver(os.path.join(WPC, 'gts3games.c'))
KNOWN = {**ROMS3, **ROMS1, **ROMS80}
NAMES = {}           # gleicher Inhalt kann in PinMAME mehrere Namen haben
for f in ('gts1games.c', 'gts80games.c', 'gts3games.c'):
    for n, c in re.findall(r'"([^"]+)"\s*,(?:\s*\w+\s*,)*\s*CRC\((\w{8})\)', open(os.path.join(WPC, f), encoding='latin-1').read()):
        NAMES.setdefault(c.lower(), set()).add(n)


# --- copy-/b-Zeilen -> [(datei, laenge, offset)] ---------------------------------------
def bat_lines(path):
    out = []
    for l in open(path, encoding='latin-1'):
        if not l.startswith('copy /b'):
            continue
        parts = [p.strip() for p in l[7:].split('&')[0].split('+')]
        last = parts[-1].split()
        parts[-1] = last[0]
        out.append((last[1], [p.replace('.\\', '').replace('\\', '/') for p in parts]))
    return out


SB = dict(bat_lines(os.path.join(SD80, 'SB', 'make_sb-roms.bat')))
is_fill = lambda p: re.fullmatch(r'\dK', p.split('/')[-1]) is not None


def expand(base, parts):
    """zerlegt bis auf einzelne Chips; Fueller werden zu None"""
    out, off = [], 0
    for p in parts:
        if p.startswith('SB/') and p[3:] in SB:
            for q in SB[p[3:]]:
                b = rd(os.path.join(base, 'SB', q))
                out.append((None if is_fill(q) else q, off, b)); off += len(b)
            continue
        b = rd(os.path.join(base, p))
        if is_fill(p):
            out.append((None, off, b))
        elif 'u2u3' in p.lower():
            out.append((p + '#u2', off, b[:4096])); out.append((p + '#u3', off + 4096, b[4096:]))
        else:
            out.append((p, off, b))
        off += len(b)
    assert off == SLOT, (parts, off)
    return out


def role80(off): return 'snd' if 0x1000 <= off < 0x2000 else ('sys' if off >= 0x2000 else 'game')
def role1(off): return 'snd' if off in (0x1400, 0x1800) else ('attract' if off >= 0x3000 else ('sys' if off < 0x1000 else 'game'))


def find_set(sets, need):
    return next((s for s, (t, r) in sets.items() if need and need <= set(r)), None)


def part(off, b, name, role):
    n, s = KNOWN[crc(b)]
    assert s == sha1(b), name
    base = name.split('/')[-1]
    if base in NAMES[crc(b)]: n = base
    return dict(off=off, len=len(b), crc=crc(b), sha1=s, name=n, role=role)


# --- GottFA80 ---------------------------------------------------------------------------
# Freeplay-Sets, die PinMAME selbst kennt: gleichwertiger Ersatz (andere Bytes als in der
# _roms-Version), wenn der Patch fehlt oder nicht sinnvoll ist.
ALT_FP = {104: 'bounthfp', 105: 'triplyfp', 106: 'tagtem2f', 107: 'rockfp', 108: 'ravenfp', 109: 'rock_efp',
          110: 'hlywdhfp', 111: 'genesifp', 112: 'goldwgfp', 113: 'mntecrfp', 114: 'sprbrkfp', 115: 'arena_fp',
          116: 'victryfp', 117: 'diamonfp', 118: 'txsectfp', 119: 'robowrfp', 120: 'excalbfp', 121: 'badgrlfp',
          122: 'bighosfp', 123: 'hotshtfp', 124: 'bonebsfp', 125: 'nmovesfp'}
SIZES = {}
# Gosof80: Black Hole und Eclipse (Sound Only) haben denselben Inhalt, find_set nimmt den ersten
SETS_GS = {27: 'eclipse'}
TITLES_GS = {2: 'Black Hole', 7: 'Caveman', 8: 'Haunted House', 21: 'James Bond', 24: 'Pink Panther', 27: 'Eclipse (Sound Only)'}
TITLES80 = {5: 'James Bond (Timed Play)', 6: 'James Bond (3/5-Ball)', 9: 'Pink Panther', 39: 'Caveman (Flipprojets)', 11: 'Mars God of War (Sound Only)', 45: 'Rock Encore',
            126: 'Amazon Hunt III', 127: 'Night Moves'}


def rom_sizes():
    """Groessen der FP-Chips aus den Makros: erster von zweien 2K/4K, sonst 8K"""
    txt = open(os.path.join(WPC, 'gts80games.c'), encoding='latin-1').read()
    for k, a in re.findall(r'GTS80B_([248])K_ROMSTART\s*\(\s*\w+\s*,((?:[^()]|\([^()]*\))*)\)', txt):
        cs = [c.lower() for c in re.findall(r'CRC\((\w{8})\)', a)]
        if len(cs) == 2: SIZES[cs[0]] = int(k) * 1024
        SIZES[cs[-1]] = 8192


def encode(o, b, i, j, least=8):
    """Aenderung b[i:j]: [ziel, hex] fuer neue Bytes, [ziel, quelle, laenge] fuer Code, der im
    Original des Users an anderer Stelle steht. So enthaelt der Patch keine ROM-Bytefolgen."""
    out, new = [], i
    while i < j:
        n = 0
        while i + max(n + 1, least) <= j and b[i:i + max(n + 1, least)] in o: n = max(n + 1, least)
        if n:
            if new < i: out.append([new, b[new:i].hex()])
            out.append([i, o.index(b[i:i + n]), n]); i += n; new = i
        else: i += 1
    if new < j: out.append([new, b[new:j].hex()])
    return out


def gen80():
    rom_sizes()
    img = rd(IMG80, 660 * 512 + 128 * SLOT)[660 * 512:]
    originals = {}
    for p in os.listdir(SD80):
        f = os.path.join(SD80, p)
        if os.path.isfile(f) and os.path.getsize(f) in (2048, 4096, 8192):
            b = rd(f)
            if crc(b) in KNOWN: originals[crc(b)] = b
            if p in ('u2u3_80.bin', 'u2u3_80a.bin'):
                for h in (b[:4096], b[4096:]): originals[crc(h)] = h
    slots, patches = [], {}
    for n, (_, files) in enumerate(bat_lines(os.path.join(SD80, 'make_sd - 501 - freeplay.bat'))):
        ch = expand(SD80, files)
        assert b''.join(b for _, _, b in ch) == img[n * SLOT:(n + 1) * SLOT], n
        parts, bad = [], []
        for name, off, b in ch:
            if name is None: continue
            if crc(b) in KNOWN:
                parts.append(part(off, b, name, role80(off))); continue
            # nicht in PinMAME: Patch gegen das aehnlichste Original
            best = min((sum(x != y for x, y in zip(o, b)), c) for c, o in originals.items() if len(o) == len(b))
            if best[0] > MAX_PATCH * len(b):
                bad.append('%s (%d Byte anders)' % (name, best[0])); continue
            o, runs, i = originals[best[1]], [], 0
            while i < len(b):
                if o[i] != b[i]:
                    j = i
                    while j < len(b) and o[j] != b[j]: j += 1
                    runs += encode(o, b, i, j); i = j
                else: i += 1
            patches[crc(b)] = dict(base=best[1], sha1=sha1(b), runs=runs)
            bn, bs = KNOWN[best[1]]
            parts.append(dict(off=off, len=len(b), crc=best[1], sha1=bs, name=bn, role=role80(off), patch=crc(b)))
        empty = not bad and not any(p['role'] == 'game' for p in parts) and all(p['off'] >= 0x2000 and p['len'] == 4096 for p in parts if p['role'] == 'sys')
        s = dict(n=n, parts=parts)
        own = {p['crc'] for p in parts if p['role'] != 'sys' or p['len'] == 8192}
        st = find_set(SETS80, own)
        if n >= 64 and n < 126:
            s['set'], s['title'] = slots[n - 64]['set'], slots[n - 64]['title']
        else:
            s['set'], s['title'] = st, (SETS80[st][0] if st else '?')
        if n == 45: s['set'] = 'rock_enc'
        if n == 11: s['set'] = None
        s['title'] = TITLES80.get(n % 64 if n < 126 else n, s['title'])
        if n in ALT_FP:
            r = SETS80[ALT_FP[n]][1]
            alt = [dict(off=0x2000 if SIZES[c] == 8192 else 0, len=SIZES[c], crc=c, sha1=v[1], name=v[0],
                        role='sys' if SIZES[c] == 8192 else 'game') for c, v in r.items() if c in SIZES]
            assert any(a['len'] == 8192 for a in alt), n
            snd = [p for p in slots[n - 64]['parts'] if p['role'] == 'snd']
            s['alt'] = dict(set=ALT_FP[n], parts=alt + snd)
        if empty or bad:
            s['parts'] = []
            if empty: s['reserved'] = True
            print('  slot %3d %-28s %s' % (n, s['title'], 'nur Fueller, bleibt leer' if empty else 'nur PinMAME-Set %s: %s' % (s.get('alt', {}).get('set'), bad)))
        # Pink Panther: Referenz nutzt das Flipprojets-Sound-ROM, das normale Set 664.snd
        for p in s['parts']:
            if p['name'] == '664_flipprojets.snd':
                p['or'] = [dict(crc='18f4abfd', sha1=ROMS80['18f4abfd'][1], name='664.snd')]
        slots.append(s)
    assert len(slots) == 128
    return slots, patches


# --- GottFA1 ----------------------------------------------------------------------------
def gen1():
    img = rd(IMG1, 660 * 512 + 16 * SLOT)[660 * 512:]
    slots, attract = [], {}
    for n, (_, files) in enumerate(bat_lines(os.path.join(SD1, 'make_sd_v200.bat'))):
        parts, off = [], 0
        for p in files:
            b = rd(os.path.join(SD1, p))
            if not is_fill(p):
                r = role1(off)
                if r == 'attract':
                    attract[crc(b)] = base64.b64encode(b).decode()
                    parts.append(dict(off=off, len=len(b), crc=crc(b), sha1=sha1(b), name='attract', role=r))
                else:
                    parts.append(part(off, b, p, r))
            assert b == img[n * SLOT + off:n * SLOT + off + len(b)], (n, p)
            off += len(b)
        assert off == SLOT
        for p in parts:
            if p['name'] == 'u5_cf.bin':     # neuere PinMAME-Versionen, 1 Byte anders (0x9A)
                p['or'] = [dict(crc='614a3bd9', sha1='febca18fb6f96037ca82e515dd161dfcb0e4c776', name='A1752CF.bin')]
        st = find_set(SETS1, {p['crc'] for p in parts if p['role'] in ('game', 'snd')})
        slots.append(dict(n=n, set=st, title=SETS1[st][0], parts=parts))
    assert len(slots) == 16
    return slots, attract


# --- Gosof80 (4 KByte je Spiel, make_sd.bat) -----------------------------------------
def gen_gs80():
    img = rd(IMGG, 660 * 512 + 64 * 4096)[660 * 512:]
    slots, n = [], -1
    for l in open(os.path.join(SDG, 'make_sd.bat'), encoding='latin-1'):
        if l.startswith('copy 4K'): n += 1          # Luecke
        if not l.startswith('copy /b'): continue
        n += 1
        parts, off = [], 0
        for p in [x.split()[0] for x in l[7:].split('&')[0].split('+')]:
            b = rd(os.path.join(SDG, p))
            assert b == img[n * 4096 + off:n * 4096 + off + len(b)], (n, p)
            # Buck Rogers: das Image nutzt NSND.BIN, das PinMAME nicht kennt -> 437.snd.
            # NSND.BIN und 6530sys1.bin liegen dort doppelt, das FPGA liest nur das erste KByte.
            if p == 'NSND.BIN': p = '437.snd'; b = rd(os.path.join(SDG, p))
            if not is_fill(p) and not any(q['crc'] == crc(b) for q in parts):
                q = part(off, b, p, 'sys' if p.startswith('6530') else 'game')
                if q['name'] == '664_flipprojets.snd':
                    q['or'] = [dict(crc='18f4abfd', sha1=ROMS80['18f4abfd'][1], name='664.snd')]
                parts.append(q)
            off += len(b)
        assert off == 4096, n
        own = {p['crc'] for p in parts if p['role'] == 'game'}
        sets = SETS1 if n >= 48 else SETS80
        st = SETS_GS.get(n) or find_set(sets, own)
        assert own <= set(sets[st][1]), (n, st)
        s = dict(n=n, set=st, title=TITLES_GS.get(n, sets[st][0]), parts=parts)
        if n == 51: s['note'] = 'n_buck'
        slots.append(s)
    assert len(slots) == 47 and n == 54
    return slots


# --- Gosof80B (make_flash_hex_80b.ps1, make_flash_hex_886.ps1) --------------------------------
GS80B = dict(
    gs766=('rock', 'raven', 'rock_enc', 'hlywoodh', 'genesis', 'goldwing', 'mntecrlo', 'sprbreak', 'arena'),
    gs886g2=('victory', 'diamond', 'txsector', 'robowars', 'excalibr'),
    gs886g3=('badgirls', 'bighouse', 'hotshots', 'nmoves'),
    gssys3=('lca', 'bellring', 'silvslug', 'vegas', 'deadweap', 'tfight', 'carhop', 'hoops'))


def gen_gs80b(fam):
    slots, size = [], 0x2000 if fam == 'gs766' else 0x8000
    # Bereich im Slot: yrom1 | yrom2 (fehlt bei Rock/Raven) | drom   bzw.   yrom | drom
    areas = [('y', r'yrom1'), ('y2', r'yrom2'), ('d', r'drom1?')] if fam == 'gs766' else [('y', r'(br_|nmov)?yrom1?'), ('d', r'(br_|nmov)?drom1?')]
    for n, st in enumerate(GS80B[fam]):
        title, roms = (SETS3 if fam == 'gssys3' else SETS80)[st]
        parts = []
        for i, (key, pat) in enumerate(areas):
            hit = [(c, v) for c, v in roms.items() if re.fullmatch(pat + r'a?\.\w+', v[0])]
            assert len(hit) == 1 or key == 'y2' and not hit, (st, key, hit)
            for c, (name, s) in hit:
                parts.append(dict(off=i * size, len=size, crc=c, sha1=s, name=name, role='game'))
        slots.append(dict(n=n, set=st, title=title.replace(' (French)', ''), parts=parts))
    return slots


# --- GottFA80S HW 2.0 mit EP4CE10: Spiele wie fa80, dazu die Sound-ROMs der 80B-Boards ab Flash
# 0x170000 (make_flash_hex.ps1 -Sound80B, snd_loader.vhd). at = Position im ROM-Bereich (ab 0x80000).
SND80S = dict(fa80s2=[('gs766', range(43, 52)), ('gs886g2', range(52, 57))], fa80s3=[('gs886g3', (57, 58, 59, 61))])


def gen_snd80s(fam, gs):
    out, at = [], 0x170000 - 0x80000
    for src, games in SND80S[fam]:
        size = 0x6000 if src == 'gs766' else 0x10000
        assert len(gs[src]) == len(games)
        for s, game in zip(gs[src], games):
            out.append(dict(s, n=128 + game, at=at, size=size)); at += size
    assert at <= 0x180000
    return out


# --- Boards und Basis-JICs ----------------------------------------------------------------
def jic_flash(b):
    """(Beginn des Flashinhalts, Beginn des ROM-Bereichs, Flashgroesse)"""
    o = 12
    while o < len(b):
        t, l = struct.unpack_from('<HI', b, o); o += 6
        if t == 28: return o + 12, 0x40000 if l - 12 == 0x80000 else 0x80000, l - 12
        o += l
    raise ValueError('kein Flash-Record')


# boards.json (gepflegt von release.py): 'angeboten' = in der Auswahl, 'frueher' = aeltere Releases
# mit Flash-Lader, die nur erkannt werden. 'frueher' zuerst: bei gleichem Bitstream gewinnt das neue.
with open(os.path.join(HERE, 'boards.json'), encoding='utf-8') as f: BOARDFILE = json.load(f)
BOARDS = [(b['id'], b['fam'], b['file'], b['board'], b['variant'], k == 'angeboten', b.get('nosd', False)) for k in ('frueher', 'angeboten') for b in BOARDFILE[k]]
BINDIR = dict(fa1=BIN1, fa80=BIN80, fa80s2=BIN80, fa80s3=BIN80)        # alle uebrigen Familien: Gosof
BIN_BOARDS = [
    dict(id='fa1_bin', fam='fa1', kind='bin', board='GottFA1 PLuS', variant='HW 2.0x · Cyclone IV board v7 (ESP32)', file='GottFA1_PLuS_v4xx'),
    dict(id='fa80_bin', fam='fa80', kind='bin', board='GottFA80 PLuS', variant='HW 2.1x · Cyclone IV board v7.1 (ESP32)', file='GottFA80_PLuS_v8xx'),
    dict(id='fa80_smdbin', fam='fa80', kind='bin', board='GottFA80', variant='SMD HW 1.1 · Cyclone IV board v7.1 (ESP32)', file='GottFA80_v110_v8xx'),
    # nur Hinweis in der Auswahl: diese Platine liest die Spiele ausschliesslich von SD-Karte
    dict(id='gs80_sd', fam='gs80', kind='sd', board='Gosof80', variant='HW 2.x · Cyclone II board', file=''),
]


def gen_boards():
    out, ident = [], {}
    base = os.path.join(ROOT, 'docs', 'base')
    os.makedirs(base, exist_ok=True)
    good = set()
    for bid, fam, rel, board, variant, offer, nosd in BOARDS:
        title = board + ' ' + variant
        f = os.path.join(BINDIR.get(fam, BING), rel)
        b = rd(f); o, rom, size = jic_flash(b)
        assert set(b[o + rom:o + size]) == {0xFF}, 'ROMs in Basis-JIC: ' + f
        h = hashlib.sha256(b[o:o + rom]).hexdigest()
        good.add(h)
        flag = dict(nosd=True) if nosd else {}        # HW 2.0: keine SD-Karte, anderer Hinweistext
        ident[h] = dict(ok=True, fam=fam, file=os.path.basename(rel), title=title, **flag)
        if offer:
            out.append(dict(id=bid, fam=fam, kind='jic', board=board, variant=variant, title=title, file=os.path.basename(rel), v=hashlib.sha256(b).hexdigest()[:8], **flag))
            z = base64.b64encode(gzip.compress(b, 9, mtime=0)).decode()
            with open(os.path.join(base, bid + '.js'), 'w', newline='\n') as g:
                g.write('LRP.base[%s]=%s;\n' % (json.dumps(bid), json.dumps(z)))
    # alle uebrigen Releases: bekannt, aber ohne Flash-Lader
    for root, rf in ((BIN1, 'fa1'), (BIN80, 'fa80'), (BING, 'gs80')):
        for d, _, fs in os.walk(root):
            for x in fs:
                if not x.endswith('.jic') or x.endswith('_roms.jic'): continue
                b = rd(os.path.join(d, x))
                try: o, rom, _ = jic_flash(b)
                except (ValueError, struct.error): continue
                h = hashlib.sha256(b[o:o + rom]).hexdigest()
                if h in good: continue
                # Gosof80 HW 5.x und Gosof80B lesen seit dem ersten Release aus dem Flash, HW 2.x bis 4.x erst ab x.104
                new = [q for q in BOARDS if root == BING and os.path.dirname(q[2]) == os.path.basename(d) and q[2].startswith(('HW5x_', '80B_'))]
                ident[h] = dict(ok=True, fam=new[0][1], file=x, title=new[0][3] + ' ' + new[0][4]) if new else dict(ok=False, fam=rf, file=x)
    for b in BIN_BOARDS: b['title'] = b['board'] + ' ' + b['variant']
    return out + BIN_BOARDS, ident


def write(name, js):
    p = os.path.join(ROOT, 'docs', 'data', name)
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        f.write('// generiert von tools/gen_data.py - nicht von Hand aendern\n' + js)
    print('%-22s %7d Byte' % (name, os.path.getsize(p)))


if __name__ == '__main__':
    J = lambda x: json.dumps(x, ensure_ascii=False, separators=(',', ':'))
    s80, pat = gen80()
    s1, att = gen1()
    gs = dict(gs80=gen_gs80(), **{f: gen_gs80b(f) for f in GS80B})
    boards, ident = gen_boards()
    write('games.js', 'LRP.games={fa1:%s,\nfa80:%s,\n%s};\n' % (J(s1), J(s80), ',\n'.join(f + ':' + J(s) for f, s in gs.items()))
          + ''.join('LRP.games.%s=LRP.games.fa80.concat(%s);\n' % (f, J(gen_snd80s(f, gs))) for f in SND80S))
    write('attract.js', 'LRP.attract=%s;\n' % J(att))
    write('boards.js', 'LRP.boards=%s;\nLRP.ident=%s;\n' % (J(boards), J(ident)))
    write('freeplay_patches.js', 'LRP.patches=%s;\n' % J(pat))
    print(len(pat), 'Patches,', sum(len(r[1]) // 2 for p in pat.values() for r in p['runs'] if len(r) == 2), 'neue Byte;',
          sum(i['ok'] for i in ident.values()), 'Basis-JICs mit Lader,', sum(not i['ok'] for i in ident.values()), 'ohne')
    for f in gs:
        print(f, ', '.join('%d %s (%s)' % (s['n'], s['title'], s['set']) for s in gs[f]))
    for s in s1 + s80:
        if not s['set'] or s['title'] == '?': print('  ohne Set:', s['n'], s['title'])
