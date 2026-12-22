import { readFileSync } from 'node:fs';
import exifr from 'exifr';
import { describe, expect, it } from 'vitest';
import { localDay, pickCamera, sanitizeJpeg, summarizeMetadata, wallClock, wallDate } from '../../core/exif';

const original = new Uint8Array(readFileSync(new URL('../fixtures/with-metadata.jpg', import.meta.url)));
const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

/** The compressed picture itself: everything from the start-of-scan marker to the end. */
function scanData(b: Uint8Array): string {
  for (let i = 2; i < b.length - 1; i++) if (b[i] === 0xff && b[i + 1] === 0xda) return Buffer.from(b.subarray(i)).toString('hex');
  throw new Error('no scan data');
}

describe('sanitizeJpeg (privacy)', () => {
  it('the fixture really contains identifying data (so the test proves something)', () => {
    for (const secret of ['SecretCamCo', 'SecretModel9000', 'SecretSoftware', 'Secret Photographer', 'SECRET-SERIAL-12345', 'SecretComment']) {
      expect(text(original), secret).toContain(secret);
    }
  });

  it('removes every identifying field and keeps nothing by default', () => {
    const clean = sanitizeJpeg(original, {});
    for (const secret of ['SecretCamCo', 'SecretModel9000', 'SecretSoftware', 'Secret Photographer', 'SECRET-SERIAL-12345', 'SecretComment', 'Exif']) {
      expect(text(clean), secret).not.toContain(secret);
    }
    expect(clean[0]).toBe(0xff); expect(clean[1]).toBe(0xd8);                      // still a JPEG: starts with SOI
    expect(clean.at(-2)).toBe(0xff); expect(clean.at(-1)).toBe(0xd9);              // and ends with EOI
  });

  it('does not touch the picture: the compressed data is byte for byte the same', () => {
    expect(scanData(sanitizeJpeg(original, {}))).toBe(scanData(original));
  });

  it('drops anything hidden after the end of the image', () => {
    const withTail = new Uint8Array([...original, ...Buffer.from('TRAILING-SECRET-DATA')]);
    expect(text(withTail)).toContain('TRAILING-SECRET');
    expect(text(sanitizeJpeg(withTail, {}))).not.toContain('TRAILING-SECRET');
  });

  it('drops XMP and other metadata segments', () => {
    const xmp = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>SecretOwner</x:xmpmeta>');
    const seg = Buffer.concat([Buffer.from([0xff, 0xe1, (xmp.length + 2) >> 8, (xmp.length + 2) & 255]), xmp]);
    const spliced = new Uint8Array([...original.subarray(0, 2), ...seg, ...original.subarray(2)]);
    expect(text(spliced)).toContain('SecretOwner');
    expect(text(sanitizeJpeg(spliced, {}))).not.toContain('SecretOwner');
  });

  it('writes a fresh minimal EXIF with only the chosen items: orientation, the date and time of the shot, and optionally the position', async () => {
    const keep = sanitizeJpeg(original, { orientation: 6, takenAt: new Date(2024, 4, 1, 13, 45, 10), location: { lat: 40.9751, lon: -5.6639 } });
    const tags: any = await exifr.parse(keep, { tiff: true, exif: true, gps: true, mergeOutput: true, reviveValues: false });
    expect(tags.Orientation === 6 || tags.Orientation === 'Rotate 90 CW').toBe(true);
    expect(tags.DateTimeOriginal).toBe('2024:05:01 13:45:10');                     // date AND time, as given
    expect(tags.latitude).toBeCloseTo(40.9751, 3);
    expect(tags.longitude).toBeCloseTo(-5.6639, 3);
    for (const absent of ['Make', 'Model', 'Software', 'Artist', 'BodySerialNumber', 'GPSAltitude', 'GPSImgDirection']) expect(tags[absent], absent).toBeUndefined();     // nothing from the original unless asked for
    expect(scanData(keep)).toBe(scanData(original));
  });

  it('keeps the position out of the file unless it is asked for', async () => {
    const noLoc = sanitizeJpeg(original, { orientation: 6, takenAt: new Date(2024, 4, 1) });
    const tags: any = await exifr.parse(noLoc, { tiff: true, exif: true, gps: true, mergeOutput: true });
    expect(tags.latitude).toBeUndefined();
    expect(tags.longitude).toBeUndefined();
  });

  it('keeps plain camera settings when they are passed in, and still nothing else from the original', async () => {
    const camera = pickCamera({ Make: 'ACME', Model: 'Pixel 9 Pro', LensModel: 'Pixel 9 Pro main camera', ExposureTime: 0.004, FNumber: 1.68, ISO: 125, FocalLength: 6.9, FocalLengthIn35mmFormat: 25 });
    const out = sanitizeJpeg(original, { orientation: 6, takenAt: new Date(2024, 4, 1, 9, 30), camera });
    const tags: any = await exifr.parse(out, { tiff: true, exif: true, gps: true, mergeOutput: true, reviveValues: false });
    expect(tags.DateTimeOriginal).toBe('2024:05:01 09:30:00');
    expect(tags.Make).toBe('ACME');
    expect(tags.Model).toBe('Pixel 9 Pro');
    expect(tags.LensModel).toBe('Pixel 9 Pro main camera');
    expect(tags.ExposureTime).toBeCloseTo(0.004, 6);
    expect(tags.FNumber).toBeCloseTo(1.7, 5);
    expect(tags.ISO).toBe(125);
    expect(tags.FocalLength).toBeCloseTo(6.9, 5);
    expect(tags.FocalLengthIn35mmFormat).toBe(25);
    for (const secret of ['SecretCamCo', 'SecretModel9000', 'SecretSoftware', 'Secret Photographer', 'SECRET-SERIAL-12345', 'SecretComment']) expect(text(out), secret).not.toContain(secret);
    for (const absent of ['Software', 'Artist', 'BodySerialNumber', 'LensSerialNumber', 'GPSAltitude']) expect(tags[absent], absent).toBeUndefined();
    expect(scanData(out)).toBe(scanData(original));
  });

  it('refuses things that are not JPEG files', () => {
    expect(() => sanitizeJpeg(new Uint8Array([1, 2, 3, 4]), {})).toThrow(/JPEG/);
  });
});

describe('the capture time', () => {
  it('is taken over as the camera wrote it, so a different time zone cannot shift it', () => {
    expect(wallClock('2024:05:01 00:30:05')).toBe('2024:05:01 00:30:05');
    expect(wallDate('2024:05:01 00:30:05')).toBe('2024-05-01');                     // the local day, not the day in UTC
    expect(wallClock(new Date(2024, 4, 1, 0, 30, 5))).toBe('2024:05:01 00:30:05');
    expect(localDay(new Date(2024, 4, 1, 0, 30, 5))).toBe('2024-05-01');
  });
  it('refuses anything that is not a real time', () => {
    for (const bad of [null, undefined, '', 'yesterday', '2024:13:01 10:00:00', '2024:05:01 25:00:00', '2024:05:01 10:61:00', '1800:01:01 10:00:00', '2024-05-01 10:00:00', 20240501, {}, new Date('x')]) {
      expect(wallClock(bad), String(bad)).toBeNull();
    }
  });
  it('is not written when it is invalid', async () => {
    const out = sanitizeJpeg(original, { takenAt: '2024:99:99 00:00:00' });
    const tags: any = await exifr.parse(out, { tiff: true, exif: true, mergeOutput: true, reviveValues: false }).catch(() => null);
    expect(tags?.DateTimeOriginal).toBeUndefined();
  });
});

describe('pickCamera (the allow-list)', () => {
  it('takes only the listed plain settings', () => {
    expect(pickCamera({ Make: 'ACME', Model: 'X1', BodySerialNumber: '123', Artist: 'Somebody', Software: 'v1', ISO: 200, FocalLength: 4.5 })).toEqual({ make: 'ACME', model: 'X1', iso: 200, focalLength: 4.5 });
  });
  it('drops text that is long, not plain ASCII or has control characters, and numbers outside a sensible range', () => {
    const c = pickCamera({ Make: 'x'.repeat(41), Model: 'Caf\u00e9 Cam', LensModel: 'ok\u0000bad', ExposureTime: -1, FNumber: 1e9, ISO: 0, FocalLength: NaN, FocalLengthIn35mmFormat: 70000 });
    expect(c).toBeNull();
  });
  it('rejects values of the wrong type, and photos without metadata', () => {
    expect(pickCamera({ Make: { a: 1 }, Model: 5, ISO: '100' })).toBeNull();
    expect(pickCamera(null)).toBeNull();
    expect(pickCamera(undefined)).toBeNull();
  });
});

describe('summarizeMetadata (the privacy note)', () => {
  it('lists readable categories of what is removed, once each', () => {
    const r = summarizeMetadata({ Make: 'x', Model: 'y', BodySerialNumber: '1', SerialNumber: '2', GPSAltitude: 3, Flash: 0, ISO: 100 });
    expect(r.removed).toEqual(expect.arrayContaining(['meta.serial', 'meta.altitude']));
    expect(r.removed).not.toContain('meta.make');                                 // camera make and model are kept now, so they are not "removed"
    expect(r.removed).not.toContain('meta.model');
    expect(r.removed.filter(k => k === 'meta.serial')).toHaveLength(1);
    expect(r.otherFields).toBe(4);                                                // Make, Model, Flash, ISO are counted as other fields
  });

  it('copes with a photo that had no metadata at all', () => {
    expect(summarizeMetadata(null)).toEqual({ removed: [], otherFields: 0 });
  });
});
