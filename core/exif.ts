import { I18nError, type Key } from './i18n';

/**
 * Privacy: remove identifying metadata from a photo before it leaves the device.
 *
 * Approach (JPEG, lossless): copy only the segments needed to display the image, drop every
 * metadata segment (EXIF, XMP, IPTC, comments, maker notes, thumbnails, vendor extensions),
 * discard anything appended after the image data, then write a NEW minimal EXIF block that
 * contains only what we choose to keep:
 *   - orientation (otherwise the photo would appear rotated),
 *   - the capture date and time, as the camera wrote them (wall clock, no time zone),
 *   - plain camera settings from a short allow-list (camera make and model, lens model, focal length, aperture,
 *     exposure time, ISO), each re-checked and re-written by us,
 *   - optionally the camera position (latitude and longitude only, no altitude or direction).
 * Nothing is copied from the old EXIF as a block, so nothing else can leak through by accident. Serial numbers, owner
 * names, software, comments and everything not listed above are never kept.
 */

/** The camera settings we keep. Every value has been checked by pickCamera: short plain text, numbers in a sensible range. */
export interface CameraInfo {
  make?: string; model?: string; lensModel?: string;
  exposureTime?: number; fNumber?: number; iso?: number; focalLength?: number; focalLength35?: number;
}

export interface KeepOpts {
  orientation?: number | null;
  /** When the photo was taken: the camera's own text "YYYY:MM:DD HH:MM:SS" (preferred, no time zone surprises) or a Date. */
  takenAt?: string | Date | null;
  location?: { lat: number; lon: number } | null;
  camera?: CameraInfo | null;
}

/** Plain printable ASCII, at most 40 characters. Anything else (control characters, other scripts, long text) is dropped. */
const plain = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').trim();
  return s && s.length <= 40 && /^[\x20-\x7e]+$/.test(s) ? s : undefined;
};
const inRange = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > min && v <= max ? v : undefined;

/** The allowed camera settings out of whatever the photo's metadata held. Returns null when there is nothing to keep. */
export function pickCamera(tags: Record<string, unknown> | null | undefined): CameraInfo | null {
  if (!tags) return null;
  const iso = inRange(tags.ISO ?? tags.ISOSpeedRatings, 0, 65535);
  const f35 = inRange(tags.FocalLengthIn35mmFormat ?? tags.FocalLengthIn35mmFilm, 0, 65535);
  const c: CameraInfo = {
    make: plain(tags.Make), model: plain(tags.Model), lensModel: plain(tags.LensModel),
    exposureTime: inRange(tags.ExposureTime, 0, 60), fNumber: inRange(tags.FNumber, 0, 64),
    iso: iso && Math.round(iso), focalLength: inRange(tags.FocalLength, 0, 2000), focalLength35: f35 && Math.round(f35),
  };
  const out = Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) as CameraInfo;
  return Object.keys(out).length ? out : null;
}

// ---------- JPEG segment filter ----------

const ascii = (b: Uint8Array, off: number, s: string) => [...s].every((c, k) => b[off + k] === c.charCodeAt(0));

/** Segments we keep: everything that is image data or needed to decode it, except metadata. */
function keepSegment(marker: number, seg: Uint8Array): boolean {
  if (marker === 0xfe) return false;                              // COM (free text comment)
  if (marker < 0xe0 || marker > 0xef) return true;                // DQT, DHT, SOF, DRI, ... (not metadata)
  if (marker === 0xe0) return ascii(seg, 4, 'JFIF\0');           // JFIF header only
  if (marker === 0xe2) return ascii(seg, 4, 'ICC_PROFILE\0');    // colour profile (not identifying)
  if (marker === 0xee) return ascii(seg, 4, 'Adobe');             // colour transform flag needed to decode
  return false;                                                   // EXIF/XMP (E1), MPF (E2), IPTC (ED), maker data, ...
}

export function sanitizeJpeg(src: Uint8Array, keep: KeepOpts): Uint8Array {
  if (src[0] !== 0xff || src[1] !== 0xd8) throw new Error('Not a JPEG file');
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  const exif = buildExif(keep);
  let placed = false;
  const placeExif = () => { if (!placed) { placed = true; if (exif) parts.push(exif); } };

  let i = 2;
  while (i + 3 < src.length) {
    if (src[i] !== 0xff) throw new Error('Corrupt JPEG');
    while (src[i + 1] === 0xff) i++;                              // fill bytes
    const m = src[i + 1];
    if (m === 0xd9) break;                                        // EOI
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // markers without length
    const len = (src[i + 2] << 8) | src[i + 3];
    if (m !== 0xe0) placeExif();                                  // new EXIF goes right after JFIF/SOI

    if (m === 0xda) {
      // Start of scan: copy header and entropy-coded data up to the real EOI marker.
      let j = i + 2 + len;
      while (j + 1 < src.length) {
        if (src[j] !== 0xff) { j++; continue; }
        const n = src[j + 1];
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { j += 2; continue; }   // stuffed byte / restart marker
        if (n === 0xff) { j++; continue; }
        if (n === 0xd9) break;                                    // real end of image
        j += 2 + ((src[j + 2] << 8) | src[j + 3]);                // a table or next scan header: skip its body
      }
      parts.push(src.subarray(i, j));
      i = j;
      continue;
    }
    const seg = src.subarray(i, i + 2 + len);
    if (keepSegment(m, seg)) parts.push(seg);
    i += 2 + len;
  }
  placeExif();
  parts.push(new Uint8Array([0xff, 0xd9]));                       // EOI. Anything after it is discarded.

  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- minimal EXIF writer (big-endian TIFF) ----------

interface Entry { tag: number; type: number; count: number; bytes: number[]; }
const TYPE = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4, RATIONAL: 5 };
const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const str = (s: string) => [...s].map(c => c.charCodeAt(0)).concat(0);

const pad2 = (n: number) => String(n).padStart(2, '0');
/** EXIF date and time text of a Date, in the time zone of the machine ("YYYY:MM:DD HH:MM:SS"). */
export const exifDate = (d: Date) => `${d.getFullYear()}:${pad2(d.getMonth() + 1)}:${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

const WALL = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
/**
 * The capture time as "YYYY:MM:DD HH:MM:SS", or null when it is missing or not a real time. Text is taken over as it is
 * (so server and phone in different time zones cannot shift it); a Date is written out in the machine's own zone.
 */
export function wallClock(v: unknown): string | null {
  const text = typeof v === 'string' ? v.trim() : v instanceof Date && !Number.isNaN(v.getTime()) ? exifDate(v) : null;
  const m = text && WALL.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h < 24 && mi < 60 && s < 60 ? text : null;
}
/** "2024:05:01 13:45:10" to "2024-05-01". */
export const wallDate = (text: string) => text.slice(0, 10).replace(/:/g, '-');
/** Today's date on this machine as "YYYY-MM-DD" (the local day, not the UTC day). */
export const localDay = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function dms(value: number): number[] {
  const v = Math.abs(value);
  const deg = Math.floor(v);
  const min = Math.floor((v - deg) * 60);
  const sec = ((v - deg) * 60 - min) * 60;
  return [...u32(deg), ...u32(1), ...u32(min), ...u32(1), ...u32(Math.round(sec * 1e6)), ...u32(1e6)];
}

function buildExif(keep: KeepOpts): Uint8Array | null {
  const ifd0: Entry[] = [], exifIfd: Entry[] = [], gps: Entry[] = [];
  if (keep.orientation && keep.orientation > 1 && keep.orientation <= 8) {
    ifd0.push({ tag: 0x0112, type: TYPE.SHORT, count: 1, bytes: u16(keep.orientation) });
  }
  const when = wallClock(keep.takenAt);
  if (when) {
    const s = str(when);
    exifIfd.push({ tag: 0x9003, type: TYPE.ASCII, count: s.length, bytes: s });
  }
  const cam = keep.camera;
  if (cam) {
    const text = (e: Entry[], tag: number, v: string | undefined) => { if (v) { const s = str(v); e.push({ tag, type: TYPE.ASCII, count: s.length, bytes: s }); } };
    const rational = (tag: number, num: number, den: number) => exifIfd.push({ tag, type: TYPE.RATIONAL, count: 1, bytes: [...u32(num), ...u32(den)] });
    const short = (tag: number, v: number | undefined) => { if (v) exifIfd.push({ tag, type: TYPE.SHORT, count: 1, bytes: u16(v) }); };
    text(ifd0, 0x010f, cam.make);
    text(ifd0, 0x0110, cam.model);
    if (cam.exposureTime) cam.exposureTime < 1 ? rational(0x829a, 1, Math.round(1 / cam.exposureTime)) : rational(0x829a, Math.round(cam.exposureTime * 1000), 1000);
    if (cam.fNumber) rational(0x829d, Math.round(cam.fNumber * 10), 10);
    short(0x8827, cam.iso);
    if (cam.focalLength) rational(0x920a, Math.round(cam.focalLength * 10), 10);
    short(0xa405, cam.focalLength35);
    text(exifIfd, 0xa434, cam.lensModel);
  }
  if (keep.location) {
    const { lat, lon } = keep.location;
    gps.push({ tag: 0x0000, type: TYPE.BYTE, count: 4, bytes: [2, 3, 0, 0] });
    gps.push({ tag: 0x0001, type: TYPE.ASCII, count: 2, bytes: str(lat >= 0 ? 'N' : 'S') });
    gps.push({ tag: 0x0002, type: TYPE.RATIONAL, count: 3, bytes: dms(lat) });
    gps.push({ tag: 0x0003, type: TYPE.ASCII, count: 2, bytes: str(lon >= 0 ? 'E' : 'W') });
    gps.push({ tag: 0x0004, type: TYPE.RATIONAL, count: 3, bytes: dms(lon) });
  }
  if (!ifd0.length && !exifIfd.length && !gps.length) return null;

  const exifPtr: Entry = { tag: 0x8769, type: TYPE.LONG, count: 1, bytes: u32(0) };
  const gpsPtr: Entry = { tag: 0x8825, type: TYPE.LONG, count: 1, bytes: u32(0) };
  if (exifIfd.length) ifd0.push(exifPtr);
  if (gps.length) ifd0.push(gpsPtr);
  for (const l of [ifd0, exifIfd, gps]) l.sort((a, b) => a.tag - b.tag);

  const ifdSize = (l: Entry[]) => (l.length ? 2 + 12 * l.length + 4 : 0);
  const exifOff = 8 + ifdSize(ifd0);
  const gpsOff = exifOff + ifdSize(exifIfd);
  let dataOff = gpsOff + ifdSize(gps);
  exifPtr.bytes = u32(exifOff);
  gpsPtr.bytes = u32(gpsOff);

  const tiff: number[] = [0x4d, 0x4d, 0x00, 0x2a, ...u32(8)];     // "MM", 42, offset of IFD0
  const data: number[] = [];
  const writeIfd = (l: Entry[], nextIfd: number) => {
    if (!l.length) return;
    tiff.push(...u16(l.length));
    for (const e of l) {
      tiff.push(...u16(e.tag), ...u16(e.type), ...u32(e.count));
      if (e.bytes.length <= 4) {
        tiff.push(...e.bytes, ...new Array(4 - e.bytes.length).fill(0));
      } else {
        tiff.push(...u32(dataOff + data.length));
        data.push(...e.bytes);
        if (e.bytes.length % 2) data.push(0);
      }
    }
    tiff.push(...u32(nextIfd));
  };
  writeIfd(ifd0, 0); writeIfd(exifIfd, 0); writeIfd(gps, 0);
  tiff.push(...data);

  const body = [...str('Exif').slice(0, 4), 0, 0, ...tiff];      // "Exif\0\0" + TIFF
  const len = body.length + 2;
  return new Uint8Array([0xff, 0xe1, ...u16(len), ...body]);
}

// ---------- browser-facing helpers ----------

/** Fields we regard as identifying, with readable names, for the "what we remove" summary. */
const SENSITIVE: Record<string, Key> = {
  LensMake: 'meta.lensMake',
  SerialNumber: 'meta.serial', BodySerialNumber: 'meta.serial', LensSerialNumber: 'meta.lensSerial',
  CameraOwnerName: 'meta.owner', OwnerName: 'meta.owner', Artist: 'meta.artist', Copyright: 'meta.copyright',
  Software: 'meta.software', HostComputer: 'meta.device', ImageUniqueID: 'meta.uniqueId',
  UserComment: 'meta.comment', ImageDescription: 'meta.descText', XPAuthor: 'meta.artist', XPComment: 'meta.comment',
  GPSAltitude: 'meta.altitude', GPSImgDirection: 'meta.direction', GPSSpeed: 'meta.speed', GPSDateStamp: 'meta.gpsStamp',
  OffsetTimeOriginal: 'meta.timezone',
};

/** `removed` holds translation keys (see core/i18n.ts), so the UI can show them in the user's language. */
export interface MetadataReport { removed: Key[]; otherFields: number; }

/** What the original photo contained that we are about to remove (readable, de-duplicated). */
export function summarizeMetadata(tags: Record<string, unknown> | null | undefined): MetadataReport {
  if (!tags) return { removed: [], otherFields: 0 };
  const removed = new Set<Key>();
  let other = 0;
  for (const k of Object.keys(tags)) {
    if (SENSITIVE[k]) removed.add(SENSITIVE[k]); else other++;
  }
  return { removed: [...removed], otherFields: other };
}

/** About 100 megapixels. A decoded image of that size already needs 400 MB. */
const MAX_PIXELS = 100_000_000;

const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;

/**
 * Returns a cleaned image blob. JPEGs are rewritten losslessly. Other formats (PNG, WebP, HEIC the browser can decode)
 * are re-drawn onto a canvas and saved as JPEG, which drops all metadata, then the same minimal EXIF is added.
 */
export async function sanitizePhoto(file: Blob, keep: KeepOpts): Promise<Blob> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isJpeg(bytes)) return new Blob([sanitizeJpeg(bytes, keep) as BlobPart], { type: 'image/jpeg' });

  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });   // applies rotation to the pixels
  if (bmp.width * bmp.height > MAX_PIXELS) { bmp.close(); throw new I18nError('photo.tooManyPixels'); }   // would need gigabytes of memory
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width; canvas.height = bmp.height;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0);
  const jpg = await new Promise<Blob>((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('Could not convert image'))), 'image/jpeg', 0.92));
  const out = sanitizeJpeg(new Uint8Array(await jpg.arrayBuffer()), { ...keep, orientation: null });
  return new Blob([out as BlobPart], { type: 'image/jpeg' });
}
