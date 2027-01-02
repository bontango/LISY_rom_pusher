# LISY ROM Pusher

Web page that puts your own PinMAME ROMs into the programming files of the Gottlieb MPU boards
**GottFA1** (System 1) and **GottFA80** (System 80/80A/80B) and of the sound boards **Gosof80**
and **Gosof80B** (System 80B, System 3 group 1). The boards then read their games from the FPGA flash.

Everything runs in the browser: no upload, no installation. No game ROMs are included.
The file created contains copyrighted ROMs and is for personal use only.

**Open the page:** <https://bontango.github.io/LISY_rom_pusher/>

It also works offline: download this repository and open `docs/index.html`.

## User manuals

- [User manual (English)](https://bontango.github.io/LISY_rom_pusher/LISY_ROM_Pusher_user_manual.html)
- [Bedienungsanleitung (Deutsch)](https://bontango.github.io/LISY_rom_pusher/LISY_ROM_Pusher_Bedienungsanleitung.html)
- [Manuel d'utilisation (Français)](https://bontango.github.io/LISY_rom_pusher/LISY_ROM_Pusher_manuel_utilisateur.html)

## Related projects

[GottFA1](https://github.com/bontango/GottFA1) · [GottFA80](https://github.com/bontango/GottFA80) ·
[Gosof80](https://github.com/bontango/Gosof80) · [FA_Control](https://github.com/bontango/FA_Control) ·
[lisy.dev](https://lisy.dev/)

## Development

| Path | Content |
|---|---|
| `docs/js/core.js` | core without user interface: JIC, ZIP, slots, checks |
| `docs/js/app.js`, `i18n.js` | user interface and texts en/de/fr |
| `docs/index.html`, `css/`, `img/`, `fonts/` | page in the style of lisy.dev; font Kaushan Script (licence: `fonts/OFL.txt`) |
| `docs/LISY_ROM_Pusher_*.html` | user manuals en/de/fr, one file each; keep all three in step |
| `docs/data/`, `docs/base/` | generated, do not edit |
| `tools/gen_data.py` | creates `data/` and `base/` from the GottFA/Gosof projects and the PinMAME drivers |
| `test/test.mjs` | core against all existing `_roms` files, ZIPs, negative tests |
| `test/browser.mjs` | complete run in headless Chrome/Edge |

```
python tools/gen_data.py
node test/test.mjs        (refs | zips | neg = one part only, the parts can run in parallel)
node test/browser.mjs     (output folder, start of the scenario name)
```

Generator and tests need the neighbouring projects and ROM files of my development PC, so they do not
run from this repository alone. The browser test writes its output (with ROMs) to the temp folder.

### Adding a new release

```
python tools/release.py --dry        only shows which new .jic files exist
python tools/release.py              takes them over, generates, tests, builds upload/rompusher
```

For each entry in `tools/boards.json` the script looks in the same `bin` folder for the same file name with
the same board id (first digit, or the number before the dot) and a higher version. If anything fails,
`docs/`, `boards.json` and the last upload folder stay as they were. New boards are entered in
`boards.json` by hand (`"nosd": true` for boards without SD card); the script reports new files without an
entry. GottFA80S S 52x, 53x and 63x are reported too: they cannot load games from the flash and get no entry. It does not commit or push anything.

To publish, commit and push the changes: GitHub Pages serves `docs/` from `main`. `upload/rompusher` is a
copy for another web server and is not needed for this.

### File format

`.jic`: 12 byte header, then records (tag u16, length u32, little endian). Record 28 = flash content after
a 12 byte preamble, record 8 = CRC-16/X-25 over everything before it. ROM area from flash 0x080000 (EPCS16)
or 0x040000 (EPCS4: GottFA1 with Cyclone II, Gosof80 HW 5.x), each byte bit-reversed. The `.bin` for
FA_Control holds the same area without bit reversal. Slot layout: see `make_flash_hex.ps1` and
`Flash_ROM.vhd` in the GottFA projects.

| System | Space per game | Content |
|---|---|---|
| `fa1` | 16 KByte, 16 games | as on the SD card |
| `fa80` | 16 KByte, 128 games | via directory, identical 2 KByte blocks stored once |
| `fa80s2`, `fa80s3` | as `fa80` up to flash 0x16FFFF | GottFA80S HW 2.0 with EP4CE10: from 0x170000 also the 80B sound ROMs (games 43–56 or 57, 58, 59, 61); slot numbers 128 + game in `games.js` |
| `gs80` | 4 KByte, 64 slots | as `make_sd.bat` of Gosof |
| `gs766` | 24 KByte | yrom1, yrom2, drom |
| `gs886g2`, `gs886g3`, `gssys3` | 64 KByte | yrom, drom |

Gosof80 HW 2.x to 4.x load games from the flash since x.104, if no SD card is inserted; older `.jic` files
are rejected with a message. HW 2.x with Cyclone II reads games from SD card only and is shown disabled in
the selection.

### Differences from the internal `_roms` files

- Unused areas are FF. The internal files contain remains of other ROMs there.
- Slots 11 and 75 (Mars Sound Only) stay empty, internally they only held fill data up to x.x5/x.06.
- Slots 106 (Tag-Team), 109 (Rock Encore), 119 (Robo-War), free play: the internal ROMs differ too much from
  the original to be delivered as a patch. The PinMAME sets `tagtem2f`, `rock_efp`, `robowrfp` are used.
- Other 80B free play slots: patch on the original; if that is missing, the PinMAME free play set.
- Gosof80, Buck Rogers (slot 51): internally `NSND.BIN`, unknown to PinMAME. `437.snd` from PinMAME is used
  (as on GottFA1), with a note.
- Pink Panther: internally `664_flipprojets.snd`; if only `664.snd` is there, it is used with a note.
- Slots 126/127 as internally: Amazon Hunt III free play on no. 62, Night Moves on no. 63.

### Free play patches

All patches come from the free play ROMs by **McZonk** (Pinside). The 80B ROMs are taken over unchanged; for
System 80/80A the credit display (`cc` instead of `99`) and a few bytes at the end of the ROM were adapted.

`freeplay_patches.js` only contains new bytes; code that was moved within the original is copied from the
user's ROM. Without this file the page still works, but without the patched slots.

## License

[GPL-3.0](LICENSE). Not covered by it:

- the free play patches in `docs/data/freeplay_patches.js`, which are the work of McZonk
- the font Kaushan Script, which is under the SIL Open Font License (`docs/fonts/OFL.txt`)
