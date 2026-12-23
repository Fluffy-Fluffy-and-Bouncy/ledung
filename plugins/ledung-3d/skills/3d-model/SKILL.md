---
name: 3d-model
description: Make or change a 3D model or 3D-printable part to exact sizes (box, bracket, holder, adapter), as a file that opens beside the chat. Use when asked for a part in words, or to change one made this way.
---

# A 3D model by asking

You write the part as **OpenSCAD** code with its sizes as named values, export **one 3MF file with all its pieces put together**, measure that file, and link it: a click opens it in Ledung's 3D viewer beside the chat. A change is a changed value and a new export.

## 1. Find OpenSCAD, or ask before installing it

Look, in this order, and use the first that prints a version (the text counts, not the exit code: a working one may exit with 7; Git Bash or any Unix shell; `~` is the home folder on Windows too):

1. `node ~/.openscad-cli/openscad.cjs --version` (what this skill installs)
2. `openscad --version` (the person's own), or their app, which is often not on the PATH: `/Applications/OpenSCAD*.app/Contents/MacOS/OpenSCAD` on macOS, `"/c/Program Files/OpenSCAD/openscad.com"` on Windows

Neither works: **stop and ask before you install anything**, even if you could do it unasked. Ask with `ask_user` if you have it, else in your reply, and end your turn. You may write the code file meanwhile. Say:

- what is missing: OpenSCAD, the free program that turns the code into a 3D file;
- what you would download: OpenSCAD's own command-line build, version 2026.12.21, from files.openscad.org, **about 5 MB, 15 MB unpacked**;
- where it goes: one file in the folder `.openscad-cli` in their home folder, nothing else on the computer changed; deleting the folder removes it. It runs on Node, which this Ledung already uses.

Only after a yes, run this as one command, as it stands: it stops by itself when the download is not the file named here, before anything is unpacked or run.

```bash
zip=OpenSCAD-2026.12.21-WebAssembly-node.zip
sum=1d192e446d8c4fadb7a3cb2f215c9016e5440ceb0c179ea3206462b8ab01680a
mkdir -p ~/.openscad-cli && cd ~/.openscad-cli &&
  curl -fLO "https://files.openscad.org/snapshots/$zip" &&
  echo "$sum  $zip" | shasum -a 256 -c - &&
  unzip -o "$zip" && mv openscad.js openscad.cjs && rm "$zip" &&
  node openscad.cjs --version
```

- Another folder if they say so: use its path here and below, and tell them that later sessions look only in `~/.openscad-cli`, so they will have to name it again.
- No `shasum`: `sha256sum -c -` in its place. Never leave the check out.
- The name must end in `.cjs`: as `.js` it fails in a folder whose `package.json` says `"type": "module"`.
- `FAILED` at the checksum: delete the zip and tell the person; don't unpack or run it, and don't change `sum` to fit.
- Not found (404): old builds are taken down after about a year. Take the newest `OpenSCAD-<date>-WebAssembly-node.zip` at https://files.openscad.org/snapshots/, run the same command with `zip` its name and `sum` the value in the `.sha256` file beside it, and say which version it is.
- No `node`: the part can't be exported and measured here. Write the code file, say so, and stop there.
- `node` works but this file won't run: say so, and offer OpenSCAD's desktop build for their system from https://files.openscad.org/snapshots/ instead (about 70 MB; not the 2021.01 release, which is too old for this). Ask again first.
- A no: write the code file, say it is not exported, and stop there.

## 2. Write the part as code

One `.scad` file in the session's folder (`models/<part>.scad` unless the project has a place for them). Every size the person gave, and every one you chose, is a named value at the top, in millimetres, with a comment. Nothing below the values repeats a number.

```openscad
// Box with a lid. All sizes in mm.
length = 60;   // outside, x
width  = 40;   // outside, y
height = 20;   // outside with the lid on, z
wall   = 2;    // sides and bottom
lid    = 2;    // thickness of the lid's plate
lip    = 3;    // how far the lid reaches into the box
gap    = 0.2;  // play between lip and wall, each side
print  = false; // true: the parts side by side, flat on the bed

e = 0.01;      // overlap, so cuts and joins never share a face

module box() difference() {
  cube([length, width, height - lid]);
  translate([wall, wall, wall]) cube([length - 2 * wall, width - 2 * wall, height]);
}

module cover() {  // upside down, as it prints: the plate, and a rim that reaches into the box
  inset = wall + gap;
  cube([length, width, lid]);
  difference() {
    translate([inset, inset, lid - e]) cube([length - 2 * inset, width - 2 * inset, lip + e]);
    translate([inset + wall, inset + wall, lid]) cube([length - 2 * (inset + wall), width - 2 * (inset + wall), lip + 1]);
  }
}

color("steelblue") box();
color("orange")
  if (print) translate([0, width + 10, 0]) cover();
  else translate([0, width, height]) rotate([180, 0, 0]) cover();
```

- **Sizes are outside sizes** unless the person says inside. Say which you took, and what you chose yourself (the lid's thickness, the play).
- A part of several pieces is shown **put together**, so the viewer's size line is the size asked for; the `print` value lays the pieces out for printing.
- Each piece is one top-level statement with its own `color()`: it is then a part of its own in the file.
- A cut goes past the face it opens; two joined shapes overlap by `e`. A shared face leaves a skin or an unclosed solid.
- Round: `$fn = 96;` for smooth circles. Rounded upright corners: `linear_extrude(h) offset(r = r) offset(delta = -r) square([x, y]);`. Every edge rounded: `hull()` of a `sphere(r)` in each corner, not `minkowski()`, which is slow; it comes out about 0.01 mm short, which is fine. A round hole prints a little tight: add 0.2 to 0.4 mm and say so.
- Text needs a font file: copy one the person may use beside the code, `use <Font.ttf>`, then `text("…", font = "Font Name")`.
- For printing, walls under 1.2 mm are weak and overhangs past 45° need support: say so when it applies, but build what was asked.

## 3. Export

From the session's folder (the one you started in), with relative paths and `/`:

```bash
node ~/.openscad-cli/openscad.cjs --enable=lazy-union -o models/box-v1.3mf models/box.scad
```

- **3MF, one file, always**, also when the part is for printing: it carries the unit, the colours and each piece as its own part, slicers read it, and the viewer shows the whole at the size asked for. **STL** only when the person says STL, and then beside the 3MF: it has no unit or colours, so export each piece to its own file.
- `--enable=lazy-union` keeps the pieces apart. **Never leave it out**: the box and its lid would become one sealed solid. An OpenSCAD of the person's own that doesn't know it is too old for this: ask to install the build in step 1 beside it.
- **A new file name for every export** (`box-v1`, `box-v2`, …): a viewer already open on a file does not load it again, and the last version stays to compare with. The `.scad` keeps its name.
- A non-zero exit is a fault in the code: fix it. So, nearly always, is an `ERROR` or `WARNING`: read it, and go on only when it says OpenSCAD fell back to another way and the measuring below comes out right. The line about localization is harmless.
- For printing, add `-D print=true` and a name of its own (`models/box-v1-print.3mf`).

## 4. Measure the file before you link it

```bash
node "${CLAUDE_SKILL_DIR}/check-model.mjs" models/box-v1.3mf --along x y=20 z=10
```

It reads the exported file, not the code: the whole size, each part's size, whether each part is closed (printable), and with `--along` the material on a line through it, which is how you measure a wall, here from side to side at y = 20, z = 10. Give `--along` once per line; pick places that miss holes and the lid's lip.

Link the file only when the size is what was asked, the number of parts is the number of pieces, every part says `closed`, and each wall or hole the person named measures right. Otherwise fix the code and export again.

## 5. Link it

A Markdown link with the path **from the folder you started in**: `[box-v1.3mf](models/box-v1.3mf)`. Not from the top of a git repository around it, and not a full path (on Windows it doesn't open). If you moved into a worktree inside that folder, the path begins with the worktree's: `.claude/worktrees/<name>/models/box-v1.3mf`. In a few lines: the link, the measured outer size and the named sizes, what you chose yourself, and the code file. Offer the printing file; don't list every value.

## When they ask for a change

1. Read the `.scad`: the person or another session may have changed it.
2. Change the **named value**, not the geometry: "make the wall 3 mm" is `wall = 3;`. A size with no name yet gets one.
3. What was not mentioned stays: outer sizes stay as they were, and the inside gives way. If something can't stay (a lip that no longer fits), say so.
4. Export under the next name, measure again (the changed size and the outer sizes), and link the new file.
5. Say which value changed, from what to what, and what it did to the rest: "`wall` 2 → 3 mm; outside still 60 × 40 × 20 mm, inside now 54 × 34 mm."
