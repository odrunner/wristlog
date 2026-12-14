import { describe, test, expect } from 'vitest';
import { readFileSync } from 'fs';
import {
  WRIST_MIN_GAP_MS, WRIST_EXPIRE_MS, WRIST_ASK_RATE, WRIST_ASK_DRIFT_S, WRIST_READ_S, wristAskStopped,
  wristWatchErrorMs, wristDriftMs, wristRate, wristTestPhase, wristCompareLine, wristSpanParts,
  photoExifTimes, photoShotEpoch, photoShotAcceptable,
} from '../wrotate_test.js';

// Wear test (two photos): the arithmetic and the reader of a photo's own time.

const T = Date.UTC(2026, 11, 13, 19, 14, 0, 0);          // 11:14:00.000 at UTC-8

// A JPEG holding one Exif block. ifd0 / exif: { tag: string } written as ASCII;
// `extra` adds raw 12-byte entries to the Exif IFD (for the non-text case).
function jpegWithExif({ le = true, ifd0 = {}, exif = null, appFirst = false, numeric = false } = {}) {
  const tiff = [];
  const u16 = (v) => le ? [v & 255, v >> 8] : [v >> 8, v & 255];
  const u32 = (v) => le ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255] : [(v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255];
  const ifd0Tags = Object.keys(ifd0).map(Number);
  const exifTags = exif ? Object.keys(exif).map(Number) : [];
  const n0 = ifd0Tags.length + (exif ? 1 : 0);
  const ifd0At = 8, ifd0Len = 2 + n0 * 12 + 4;
  const exifAt = ifd0At + ifd0Len, nE = exifTags.length + (numeric ? 1 : 0), exifLen = exif ? 2 + nE * 12 + 4 : 0;
  let dataAt = exifAt + exifLen;
  const data = [];
  const entry = (tag, str) => {
    const bytes = [...str].map(c => c.charCodeAt(0)).concat(0);
    let val;
    if (bytes.length <= 4) val = bytes.concat([0, 0, 0, 0]).slice(0, 4);
    else { val = u32(dataAt); data.push(...bytes); dataAt += bytes.length; }
    return [...u16(tag), ...u16(2), ...u32(bytes.length), ...val];
  };
  tiff.push(...(le ? [0x49, 0x49] : [0x4D, 0x4D]), ...u16(42), ...u32(8));
  tiff.push(...u16(n0));
  ifd0Tags.forEach(t => tiff.push(...entry(t, ifd0[t])));
  if (exif) tiff.push(...u16(0x8769), ...u16(4), ...u32(1), ...u32(exifAt));
  tiff.push(...u32(0));
  if (exif) {
    tiff.push(...u16(nE));
    if (numeric) tiff.push(...u16(0x9003), ...u16(3), ...u32(1), ...u16(7), 0, 0);   // a "taken" tag that is not text
    exifTags.forEach(t => tiff.push(...entry(t, exif[t])));
    tiff.push(...u32(0));
  }
  tiff.push(...data);
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const seg = (marker, body) => [0xFF, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  const bytes = [0xFF, 0xD8, ...(appFirst ? seg(0xE0, [0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]) : []), ...seg(0xE1, app1), 0xFF, 0xDA, 0, 2];
  return new Uint8Array(bytes).buffer;
}

describe('wear test arithmetic', () => {
  test('constants are the approved values', () => {
    expect(WRIST_MIN_GAP_MS).toBe(12 * 3600 * 1000);
    expect(WRIST_EXPIRE_MS).toBe(14 * 86400 * 1000);
    expect(WRIST_ASK_RATE).toBe(60);
    expect(WRIST_ASK_DRIFT_S).toBe(300);
    expect(WRIST_READ_S).toBe(1.4);
  });
  test('the page declares the same five numbers as the tested copy', () => {
    const lines = (src) => (src.match(/^(?:export )?const WRIST_[A-Z_]+ = [0-9.]+;$/gm) || []).map(l => l.replace('export ', ''));
    const page = lines(readFileSync(new URL('../index.html', import.meta.url), 'utf8'));
    expect(page).toHaveLength(5);
    expect(page).toEqual(lines(readFileSync(new URL('../wrotate_test.js', import.meta.url), 'utf8')));
  });
  test('error on a 12-hour dial', () => {
    expect(wristWatchErrorMs(11, 14, 5, T, 480)).toBe(5000);
    expect(wristWatchErrorMs(23, 14, 5, T, 480)).toBe(5000);      // 24-hour entry
    expect(wristWatchErrorMs(11, 13, 55, T, 480)).toBe(-5000);    // the owner's case
    expect(wristWatchErrorMs(12, 0, 2, Date.UTC(2026, 11, 13, 19, 59, 58), 480)).toBe(4000); // across the hour
    expect(wristWatchErrorMs(5, 14, 0, T, 480)).toBe(21600000);   // exactly +6 h stays positive
    expect(wristWatchErrorMs(11, 14, 0, T + 400, 480)).toBe(-400); // the true time keeps its fraction
  });
  test('drift on one time zone: the plain difference, however large', () => {
    expect(wristDriftMs(5000, 10500, 480, 480)).toBe(5500);
    expect(wristDriftMs(10500, 5000, 480, 480)).toBe(-5500);
    expect(wristDriftMs(0, 450000, 480, 480)).toBe(450000);
    expect(wristDriftMs(0, 560000, 480, 480)).toBe(560000);        // 40 s/day over 14 days: once read as -340 s
    expect(wristDriftMs(0, -3600000, 480, 480)).toBe(-3600000);    // stopped for an hour
    expect(wristDriftMs(21000000, -21000000, 0, 0)).toBe(1200000); // across the dial's 6-hour seam
    expect(wristDriftMs(5000, 10500)).toBe(5500);                  // a row without zones
  });
  test('drift across a zone or daylight-saving change, watch set to the new time or not', () => {
    const H = 3600000;
    expect(wristDriftMs(5000, 10500, 480, 300)).toBe(5500);          // flew east, set the watch
    expect(wristDriftMs(5000, 10500 - 3 * H, 480, 300)).toBe(5500);  // flew east, left the watch alone
    expect(wristDriftMs(5000, 10500 + 3 * H, 300, 480)).toBe(5500);  // and back west
    expect(wristDriftMs(5000, 10500 + H, 420, 480)).toBe(5500);      // clocks went back, watch left alone
    expect(wristDriftMs(5000, 10500 + 1800000, -330, -300)).toBe(5500); // half-hour zone
    expect(wristDriftMs(0, 560000 - 3 * H, 480, 300)).toBe(560000);  // a large drift survives the trip
  });
  test('when to ask whether the watch stopped or was set', () => {
    expect(wristAskStopped({ rate: 60, driftS: 60 })).toBe(false);
    expect(wristAskStopped({ rate: 60.1, driftS: 60.1 })).toBe(true);
    expect(wristAskStopped({ rate: -61, driftS: -61 })).toBe(true);
    expect(wristAskStopped({ rate: 21.4, driftS: 300 })).toBe(false);   // 14 days at 21 s/day
    expect(wristAskStopped({ rate: -43, driftS: -600 })).toBe(true);    // stopped ten minutes in two weeks
    expect(wristAskStopped({ rate: 30, driftS: 420 })).toBe(true);
  });
  test('rate, days and ±', () => {
    expect(wristRate(5000, 10500, T, T + 86400000)).toEqual({ rate: 5.5, driftS: 5.5, days: 1, pm: 1.4 });
    expect(wristRate(0, 0, T, T + 43200000).pm).toBeCloseTo(2.8);
    expect(wristRate(0, -3000, T, T + 3 * 86400000).rate).toBeCloseTo(-1);
    expect(wristRate(0, 0, T, T)).toBeNull();
    expect(wristRate(0, 0, T, T - 1)).toBeNull();
    expect(wristRate(0, 560000, T, T + 14 * 86400000, 480, 480).rate).toBeCloseTo(40);
    expect(wristRate(5000, 10500 - 10800000, T, T + 86400000, 480, 300).rate).toBe(5.5);
  });
  test('phase of a running test', () => {
    expect(wristTestPhase(T, T + 43199999)).toBe('too_early');
    expect(wristTestPhase(T, T + 43200000)).toBe('ready');
    expect(wristTestPhase(T, T + 1209599999)).toBe('ready');
    expect(wristTestPhase(T, T + 1209600000)).toBe('expired');
  });
  test('length of a test in days and hours', () => {
    expect(wristSpanParts(1)).toEqual({ d: 1, h: 0 });
    expect(wristSpanParts(100800 / 86400)).toEqual({ d: 1, h: 4 });
    expect(wristSpanParts(0.5)).toEqual({ d: 0, h: 12 });
    expect(wristSpanParts(1.99)).toEqual({ d: 2, h: 0 });   // 23.76 h rounds up into the next day
  });
  test('comparison with the microphone reading', () => {
    expect(wristCompareLine(5.5, 1.4, 2.4)).toBe('differ');
    expect(wristCompareLine(5.5, 1.4, 4.2)).toBe('match');
    expect(wristCompareLine(5.5, 1.4, null)).toBeNull();
    expect(wristCompareLine(5.5, 1.4, undefined)).toBeNull();
    expect(wristCompareLine(5.5, 1.4, NaN)).toBeNull();
  });
});

describe('the time a photo carries', () => {
  const TAKEN = { 0x9003: '2026:12:13 13:26:05', 0x9291: '437', 0x9011: '-08:00', 0x9004: '2026:12:13 13:26:05', 0x9292: '437' };
  test('taken time with fraction and zone, both byte orders', () => {
    for (const le of [true, false]) {
      const x = photoExifTimes(jpegWithExif({ le, ifd0: { 0x010F: 'Apple', 0x0110: 'iPhone 17 Pro', 0x0132: '2026:12:13 13:26:07' }, exif: TAKEN }));
      expect(x).toMatchObject({ make: 'Apple', model: 'iPhone 17 Pro', original: '2026:12:13 13:26:05', subSecOriginal: '437', offsetOriginal: '-08:00', digitized: '2026:12:13 13:26:05', subSecDigitized: '437' });
      expect(photoShotEpoch(x)).toBe(Date.UTC(2026, 11, 13, 21, 26, 5, 437));
    }
  });
  test('only a saved time (the Pixel case) is used when there is no taken time', () => {
    const x = photoExifTimes(jpegWithExif({ appFirst: true, ifd0: { 0x0132: '2026:12:13 15:39:11' }, exif: { 0x9290: '186', 0x9010: '+05:30' } }));
    expect(x.original).toBeUndefined();
    expect(photoShotEpoch(x)).toBe(Date.UTC(2026, 11, 13, 10, 9, 11, 186));
  });
  test('no zone reads as the phone’s local time; no fraction is zero', () => {
    const x = photoExifTimes(jpegWithExif({ ifd0: { 0x0132: '2026:12:13 13:26:07' } }));
    expect(photoShotEpoch(x)).toBe(new Date(2026, 11, 13, 13, 26, 7).getTime());
    expect(photoShotEpoch({ original: '2026:12:13 13:26:07', subSecOriginal: 'ab', offsetOriginal: 'Z' })).toBe(new Date(2026, 11, 13, 13, 26, 7).getTime());
  });
  test('no time in the photo gives null', () => {
    const x = photoExifTimes(jpegWithExif({ ifd0: { 0x010F: 'Apple' } }));
    expect(x).toEqual({ make: 'Apple' });
    expect(photoShotEpoch(x)).toBeNull();
    expect(photoShotEpoch(null)).toBeNull();
    expect(photoShotEpoch({ original: 'yesterday' })).toBeNull();
    expect(photoShotEpoch(photoExifTimes(jpegWithExif({ exif: {}, numeric: true })))).toBeNull(); // a non-text "taken" tag is skipped
  });
  test('not a photo, or a broken one, gives null without throwing', () => {
    expect(photoExifTimes(new ArrayBuffer(0))).toBeNull();
    expect(photoExifTimes(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]).buffer)).toBeNull();
    expect(photoExifTimes(new Uint8Array([0xFF, 0xD8, 0xFF, 0xDA, 0, 2]).buffer)).toBeNull();           // no Exif block
    expect(photoExifTimes(new Uint8Array([0xFF, 0xD8, 0x00, 0x00, 0, 2]).buffer)).toBeNull();           // not a segment
    const whole = new Uint8Array(jpegWithExif({ ifd0: { 0x0132: '2026:12:13 13:26:07' }, exif: TAKEN }));
    for (const cut of [8, 14, 22, 40, 60, 90, 120]) {
      expect(() => photoExifTimes(whole.slice(0, cut).buffer)).not.toThrow();
    }
    expect(photoShotEpoch(photoExifTimes(whole.slice(0, 40).buffer))).toBeNull();                        // text cut off
  });
  test('a photo is accepted only when it was taken after the button tap', () => {
    const tap = 1000000, now = tap + 9000;
    expect(photoShotAcceptable(null, tap, now)).toBe(false);
    expect(photoShotAcceptable(tap - 3000, tap, now)).toBe(false);   // an older photo
    expect(photoShotAcceptable(tap - 1000, tap, now)).toBe(true);
    expect(photoShotAcceptable(tap + 4000, tap, now)).toBe(true);
    expect(photoShotAcceptable(now + 3000, tap, now)).toBe(false);   // from the future
  });
});
