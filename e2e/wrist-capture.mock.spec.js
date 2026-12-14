import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// The wear test's capture screen: a live camera on our own screen first (the shot time
// is the shutter tap), the phone's own camera as the fallback (the shot time is read
// from the photo). No shot is taken without a successful server time check.

test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }, permissions: ['camera'] });

const AHEAD = 5000;   // the server is five seconds ahead of the device
async function boot(page, { timeFails = false } = {}) {
  await mockSupabase(page);
  await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/functions/v1/server-time', route => timeFails
    ? route.fulfill({ status: 500, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' })
    : route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ t: Date.now() + AHEAD }) }));
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
}
// Start a capture and keep its promise's outcome on window.
const start = (page) => page.evaluate(() => { window.__cap = 'pending'; wristCapture().then(r => { window.__cap = r ? { route: r.route, shotMs: r.shotMs, tzMin: r.tzMin, type: r.blob.type, size: r.blob.size } : null; }); });
const noLiveCamera = (page) => page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')); });

// A small JPEG whose Exif block carries a "saved" time `agoMs` before now, in UTC.
async function photoBuffer(page, agoMs, { withTime = true } = {}) {
  const b64 = await page.evaluate(async ({ agoMs, withTime }) => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const g = c.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, 320, 240);
    const jpeg = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8))).arrayBuffer());
    const d = new Date(Date.now() - agoMs), p2 = n => String(n).padStart(2, '0');
    const stamp = `${d.getUTCFullYear()}:${p2(d.getUTCMonth() + 1)}:${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
    const txt = s => [...s].map(ch => ch.charCodeAt(0)).concat(0);
    const u16 = v => [v & 255, v >> 8], u32 = v => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    const sub = String(d.getUTCMilliseconds()).padStart(3, '0');
    // IFD0: DateTime + Exif pointer; Exif IFD: SubSecTime + OffsetTime.
    const ifd0At = 8, exifAt = ifd0At + 2 + 2 * 12 + 4, dataAt = exifAt + 2 + 2 * 12 + 4;
    const zone = txt('+00:00'), dt = txt(stamp);
    const tiff = [0x49, 0x49, ...u16(42), ...u32(8),
      ...u16(2), ...u16(0x0132), ...u16(2), ...u32(dt.length), ...u32(dataAt), ...u16(0x8769), ...u16(4), ...u32(1), ...u32(exifAt), ...u32(0),
      ...u16(2), ...u16(0x9290), ...u16(2), ...u32(4), ...txt(sub), ...u16(0x9010), ...u16(2), ...u32(zone.length), ...u32(dataAt + dt.length), ...u32(0),
      ...dt, ...zone];
    const body = withTime ? [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff] : [0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, ...u16(42), ...u32(8), ...u16(0), ...u32(0)];
    const app1 = [0xFF, 0xE1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
    const out = new Uint8Array(2 + app1.length + jpeg.length - 2);
    out.set(jpeg.slice(0, 2), 0); out.set(app1, 2); out.set(jpeg.slice(2), 2 + app1.length);
    let s = ''; out.forEach(b => { s += String.fromCharCode(b); });
    return btoa(s);
  }, { agoMs, withTime });
  return Buffer.from(b64, 'base64');
}

test.describe('Wear test capture screen (mocked)', () => {
  test('live camera: the shot time is the shutter tap on the server-checked clock', async ({ page }) => {
    await boot(page);
    await start(page);
    await expect(page.locator('#wrist-cam')).toBeVisible();
    await expect(page.locator('#wrist-cam-shutter')).toBeVisible();
    await page.waitForFunction(() => document.getElementById('wrist-cam-video').videoWidth > 0);
    const before = Date.now();
    await page.locator('#wrist-cam-shutter').dispatchEvent('pointerdown');
    await page.waitForFunction(() => window.__cap !== 'pending');
    const cap = await page.evaluate(() => window.__cap);
    expect(cap.route).toBe('live');
    expect(cap.type).toBe('image/jpeg');
    expect(cap.size).toBeGreaterThan(500);
    expect(Math.abs(cap.shotMs - (before + AHEAD))).toBeLessThan(1500);
    await expect(page.locator('#wrist-cam')).toBeHidden();
  });

  test('closing the screen stops the camera and resolves with nothing', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => { const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = async (c) => { window.__stream = await real(c); return window.__stream; }; });
    await start(page);
    await page.waitForFunction(() => document.getElementById('wrist-cam-video').videoWidth > 0);
    await page.click('#wrist-cam-cancel');
    await page.waitForFunction(() => window.__cap === null);
    expect(await page.evaluate(() => window.__stream.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
    await expect(page.locator('#wrist-cam')).toBeHidden();
  });

  test('no live camera: a fresh photo from the phone camera is accepted with its own time', async ({ page }) => {
    await boot(page);
    await noLiveCamera(page);
    await start(page);
    await expect(page.locator('#wrist-cam-open')).toBeVisible();
    await expect(page.locator('#wrist-cam-file')).toHaveAttribute('capture', 'environment');
    await page.evaluate(() => { document.getElementById('wrist-cam-file').click = () => {}; });   // no real picker in the test
    await page.click('#wrist-cam-open');
    const shotAt = Date.now() + 300;
    await page.setInputFiles('#wrist-cam-file', { name: 'capture.jpg', mimeType: 'image/jpeg', buffer: await photoBuffer(page, -300) });
    await page.waitForFunction(() => window.__cap !== 'pending');
    const cap = await page.evaluate(() => window.__cap);
    expect(cap.route).toBe('photo');
    expect(cap.type).toBe('image/jpeg');
    expect(Math.abs(cap.shotMs - (shotAt + AHEAD))).toBeLessThan(1500);
  });

  test('a photo older than the button tap is refused and the screen stays open', async ({ page }) => {
    await boot(page);
    await noLiveCamera(page);
    await start(page);
    await page.evaluate(() => { document.getElementById('wrist-cam-file').click = () => {}; });
    await page.click('#wrist-cam-open');
    await page.setInputFiles('#wrist-cam-file', { name: 'old.jpg', mimeType: 'image/jpeg', buffer: await photoBuffer(page, 10 * 60 * 1000) });
    await expect(page.locator('#wrist-cam-msg')).toContainText('Take a new photo with the camera.');
    await expect(page.locator('#wrist-cam')).toBeVisible();
    expect(await page.evaluate(() => window.__cap)).toBe('pending');
  });

  test('a photo with no time in it, in the iOS app: says how to allow the camera', async ({ page }) => {
    await page.addInitScript(() => { window._iosAppVersion = '2.12'; });
    await boot(page);
    await noLiveCamera(page);
    await start(page);
    await page.evaluate(() => { document.getElementById('wrist-cam-file').click = () => {}; });
    await page.click('#wrist-cam-open');
    await page.setInputFiles('#wrist-cam-file', { name: 'image.jpg', mimeType: 'image/jpeg', buffer: await photoBuffer(page, 0, { withTime: false }) });
    await expect(page.locator('#wrist-cam-msg')).toContainText('Take a new photo with the camera.');
    await expect(page.locator('#wrist-cam-msg')).toContainText('Allow camera access for WRotate in Settings.');
    expect(await page.evaluate(() => window.__cap)).toBe('pending');
  });

  test('a failed time check: no camera, a connection message and a retry', async ({ page }) => {
    await boot(page, { timeFails: true });
    await start(page);
    await expect(page.locator('#wrist-cam-msg')).toContainText('A connection is needed to check the time.');
    await expect(page.locator('#wrist-cam-shutter')).toBeHidden();
    await expect(page.locator('#wrist-cam-open')).toBeHidden();
    await expect(page.locator('#wrist-cam-retry')).toBeVisible();
    expect(await page.evaluate(() => window.__cap)).toBe('pending');
  });
});
