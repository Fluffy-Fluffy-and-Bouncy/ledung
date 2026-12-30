// PDFs for issue #913's tests, made here so none comes from outside: each is written object by object (ISO 32000-1), so
// what a test expects follows from the numbers below. The two picture files beside it are one 64 × 64 pattern, black
// where (x >> 3) + (y >> 3) is even, coded as JPEG 2000 (opj_compress) and as CCITT Group 4 (tiffcp -c g4).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const bin = (s: string): Buffer => Buffer.from(s, 'latin1');

/** An object's body: its dictionary or value, and its stream's bytes if it has them. */
type Obj = string | { dict: string; stream: Buffer };

/** RC4, for the standard security handler below; Node's own OpenSSL no longer offers it. */
function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out[n] = data[n]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
}
const md5 = (...parts: Buffer[]): Buffer => crypto.createHash('md5').update(Buffer.concat(parts)).digest();
const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');

/** The file: objects numbered from 1 (the first is the catalog), the cross-reference table and the trailer. */
function file(objects: Obj[], password?: string): Buffer {
  const id = Buffer.alloc(16, 7);
  let trailer = '';
  let encrypt = (_n: number, b: Buffer): Buffer => b;
  const all = [...objects];
  if (password !== undefined) {
    // Revision 2, 40 bits (ISO 32000-1 §7.6.3.3, algorithms 2 to 4): only streams are encrypted here.
    const pad = Buffer.concat([bin(password), PAD]).subarray(0, 32);
    const o = rc4(md5(pad).subarray(0, 5), pad);
    const key = md5(pad, o, Buffer.from([0xfc, 0xff, 0xff, 0xff]), id).subarray(0, 5);
    all.push(`<< /Filter /Standard /V 1 /R 2 /P -4 /O <${o.toString('hex')}> /U <${rc4(key, PAD).toString('hex')}> >>`);
    trailer = ` /Encrypt ${all.length} 0 R`;
    encrypt = (n, b) => rc4(md5(key, Buffer.from([n & 255, n >> 8, 0, 0, 0])).subarray(0, 10), b);
  }
  const parts: Buffer[] = [bin('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
  let at = parts[0]!.length;
  const offsets: number[] = [];
  const put = (b: Buffer) => { parts.push(b); at += b.length; };
  all.forEach((o, i) => {
    offsets.push(at);
    put(bin(`${i + 1} 0 obj\n`));
    if (typeof o === 'string') put(bin(`${o}\n`));
    else {
      const stream = encrypt(i + 1, o.stream);
      put(bin(`<< ${o.dict} /Length ${stream.length} >>\nstream\n`));
      put(stream);
      put(bin('\nendstream\n'));
    }
    put(bin('endobj\n'));
  });
  const xref = at;
  put(bin(`xref\n0 ${all.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`));
  put(bin(`trailer\n<< /Size ${all.length + 1} /Root 1 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>]${trailer} >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const HELVETICA = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

/** What a page shows: its drawing, and its annotations. */
interface Page { draw: string; annots?: string[]; size?: [number, number]; rotate?: number }

/** A document of these pages, with `resources` beside the font /F1 on each and `catalog` in its catalog; 595 × 842 is A4. */
export function pdf(pages: Page[], opts: { resources?: string; catalog?: string; extra?: Obj[]; password?: string } = {}): Buffer {
  // 1 the catalog, 2 the page tree, 3 the font, then each page and its drawing, then the extra objects.
  const first = 4 + pages.length * 2;
  const own = (s: string) => s.replace(/\{(\d+)\}/g, (_, n) => `${first + Number(n)} 0 R`);
  return file([
    `<< /Type /Catalog /Pages 2 0 R ${own(opts.catalog ?? '')} >>`,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    HELVETICA,
    ...pages.flatMap((p, i): Obj[] => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${(p.size ?? [595, 842]).join(' ')}] /Rotate ${p.rotate ?? 0} /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R ${own(opts.resources?.startsWith('/F') ? opts.resources : '')} >> ${own(opts.resources?.startsWith('/F') ? '' : opts.resources ?? '')} >>${p.annots ? ` /Annots [${p.annots.join(' ')}]` : ''} >>`,
      { dict: '', stream: bin(p.draw) },
    ]),
    ...(opts.extra ?? []),
  ], opts.password);
}

export const line = (x: number, y: number, size: number, text: string, font = 'F1'): string => `BT /${font} ${size} Tf ${x} ${y} Td (${text.replace(/[\\()]/g, '\\$&')}) Tj ET\n`;

/**
 * A made-up report of `count` A4 pages with a coloured band: its first page links to a web address (at 72–300, 700–720
 * from the bottom), to its last page (660–680) and, as only a hostile file would, to a javascript: address (620–640); it
 * has a script to run on opening, which must never run.
 */
export function report(count: number, password?: string): Buffer {
  const link = (y: number, action: string) => `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [72 ${y} 300 ${y + 20}] ${action} >>`;
  return pdf(Array.from({ length: count }, (_, i): Page => ({
    draw: `0.13 0.45 0.75 rg 0 772 595 70 re f\n1 1 1 rg\n${line(72, 798, 26, `Garden report, page ${i + 1}`)}0 0 0 rg\n`
      + (i === 0 ? line(72, 705, 14, 'Read more at example.com') + line(72, 665, 14, 'Go to the last page') + line(72, 625, 14, 'A link that runs a script') : '')
      + Array.from({ length: 24 }, (_, n) => line(72, 580 - n * 20, 12, `Bed ${i + 1}.${n + 1}: tomatoes, beans and squash, watered every second day.`)).join('')
      + '0.85 0.33 0.2 rg 420 610 100 100 re f\n0.2 0.6 0.35 rg 450 640 100 100 re f\n',
    ...(i === 0 ? { annots: [
      link(700, '/A << /S /URI /URI (https://example.com/garden) >>'),
      link(660, `/Dest [${4 + (count - 1) * 2} 0 R /Fit]`),
      link(620, '/A << /S /URI /URI (javascript:window.pdfRan=1) >>'),
    ] } : {}),
  })), { catalog: '/OpenAction << /S /JavaScript /JS (window.pdfRan = 1; app.alert\\("ran"\\)) >>', password });
}

/** A JBIG2 page holding one MMR-coded generic region, which is Group 4 data in an envelope (ITU-T T.88 §7.2, §7.4.6, §7.4.8). */
function jbig2(g4: Buffer): Buffer {
  const u32 = (...n: number[]) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }));
  const segment = (n: number, type: number, data: Buffer) => Buffer.concat([u32(n), Buffer.from([type, 0, 1]), u32(data.length), data]);
  return Buffer.concat([
    segment(0, 48, Buffer.concat([u32(64, 64, 0, 0), Buffer.from([0, 0, 0])])),
    segment(1, 38, Buffer.concat([u32(64, 64, 0, 0), Buffer.from([0, 1]), g4])),
  ]);
}

/** Where each picture of `pictures` is drawn, 100 points square, by its left edge; all stand on y = 600. */
export const PICTURES = { jpeg2000: 60, fax: 190, jbig2: 320, icc: 450 };

/** One page with the pattern in each kind of picture that pdf.js would decode with WebAssembly, and a fill in an ICC colour. */
export function pictures(icc: Buffer): Buffer {
  const g4 = fs.readFileSync(path.join(here, 'pattern.g4'));
  const image = (filter: string, more = '') => `/Type /XObject /Subtype /Image /Width 64 /Height 64 /Filter /${filter} ${more}`;
  const bits = '/ColorSpace /DeviceGray /BitsPerComponent 1';
  return pdf([{
    draw: Object.entries(PICTURES).filter(([k]) => k !== 'icc').map(([, x], i) => `q 100 0 0 100 ${x} 600 cm /P${i} Do Q\n`).join('')
      + `/C0 cs 0.9 0.2 0.1 sc ${PICTURES.icc} 600 100 100 re f\n0 0 0 rg\n${line(60, 720, 18, 'JPEG 2000, fax, JBIG2 and an ICC colour')}`,
  }], {
    resources: '/XObject << /P0 {0} /P1 {1} /P2 {2} >> /ColorSpace << /C0 [/ICCBased {3}] >>',
    extra: [
      { dict: image('JPXDecode'), stream: fs.readFileSync(path.join(here, 'pattern.jp2')) },
      { dict: image('CCITTFaxDecode', `${bits} /DecodeParms << /K -1 /Columns 64 /Rows 64 >>`), stream: g4 },
      { dict: image('JBIG2Decode', bits), stream: jbig2(g4) },
      { dict: '/N 3 /Alternate /DeviceRGB', stream: icc },
    ],
  });
}

/** One page with an embedded TrueType font, a standard font that isn't embedded, and Japanese by a predefined CMap. */
export function fonts(ttf: Buffer): Buffer {
  return pdf([{
    draw: line(60, 700, 24, 'Embedded font', 'F2') + line(60, 650, 24, 'Times, not embedded', 'F3')
      + 'BT /F4 24 Tf 60 600 Td <93fa967b8cea> Tj ET\n', // 日本語 in Shift JIS
  }], {
    resources: '/F2 {0} /F3 {3} /F4 {4}',
    extra: [
      `<< /Type /Font /Subtype /TrueType /BaseFont /AAAAAA+Test /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 126 /Widths [${Array(95).fill(560).join(' ')}] /FontDescriptor 7 0 R >>`,
      '<< /Type /FontDescriptor /FontName /AAAAAA+Test /Flags 32 /FontBBox [-200 -300 1200 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 8 0 R >>',
      { dict: `/Length1 ${ttf.length}`, stream: ttf },
      '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /Type0 /BaseFont /Ryumin-Light /Encoding /90ms-RKSJ-H /DescendantFonts [11 0 R] >>',
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Ryumin-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 /FontDescriptor 12 0 R >>',
      '<< /Type /FontDescriptor /FontName /Ryumin-Light /Flags 6 /FontBBox [-200 -300 1200 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>',
    ],
  });
}
