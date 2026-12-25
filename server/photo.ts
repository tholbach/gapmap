import exifr from 'exifr';
import { I18nError } from '../core/i18n';
import { pickCamera, sanitizeJpeg, wallClock } from '../core/exif';

/**
 * Clean an uploaded photo AGAIN on the server. The browser already did it, but a browser can be tampered with, so the
 * privacy promise must not depend on it: everything identifying is removed, and only the orientation, the date and
 * time of the shot, a short allow-list of plain camera settings (model, lens, focal length, exposure ...) and, when the
 * photographer chose so, the camera position are written back.
 */
export async function cleanUploadedJpeg(bytes: Uint8Array, location: { lat: number; lon: number } | null): Promise<Uint8Array> {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new I18nError('srv.notJpeg');
  const orientation = await exifr.orientation(bytes).catch(() => undefined);
  const tags: any = await exifr.parse(bytes, { tiff: true, exif: true, gps: false, mergeOutput: true, reviveValues: false }).catch(() => null);
  const takenAt = wallClock(tags?.DateTimeOriginal);                      // the camera's own text, so time zones cannot shift it
  try {
    return sanitizeJpeg(bytes, { orientation: typeof orientation === 'number' ? orientation : null, takenAt, location, camera: pickCamera(tags) });
  } catch { throw new I18nError('srv.notJpeg'); }
}
