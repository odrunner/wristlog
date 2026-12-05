import { describe, it, expect } from 'vitest';
import { isVideoUrl, posterUrlFor } from '../wrotate_test.js';

describe('isVideoUrl', () => {
  it('returns false for null', () => {
    expect(isVideoUrl(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isVideoUrl(undefined)).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isVideoUrl('')).toBe(false);
  });

  it('returns false for .jpg', () => {
    expect(isVideoUrl('https://example.com/photo.jpg')).toBe(false);
  });

  it('returns false for .jpg with query string', () => {
    expect(isVideoUrl('https://example.com/photo.jpg?v=123')).toBe(false);
  });

  it('returns true for .mp4', () => {
    expect(isVideoUrl('https://example.com/video.mp4')).toBe(true);
  });

  it('returns true for .webm', () => {
    expect(isVideoUrl('https://example.com/video.webm')).toBe(true);
  });

  it('returns true for .mov', () => {
    expect(isVideoUrl('https://example.com/video.mov')).toBe(true);
  });

  it('returns true for .mp4 with query string', () => {
    expect(isVideoUrl('https://example.com/video.mp4?v=999')).toBe(true);
  });

  it('returns true for uppercase .MP4', () => {
    expect(isVideoUrl('https://example.com/video.MP4')).toBe(true);
  });
});

describe('posterUrlFor', () => {
  it('returns empty string for null', () => {
    expect(posterUrlFor(null)).toBe('');
  });

  it('returns empty string for undefined', () => {
    expect(posterUrlFor(undefined)).toBe('');
  });

  it('converts .mp4 to _poster.jpg', () => {
    expect(posterUrlFor('https://example.com/logs/u1/log1.mp4')).toBe('https://example.com/logs/u1/log1_poster.jpg');
  });

  it('converts .webm to _poster.jpg', () => {
    expect(posterUrlFor('https://example.com/v.webm')).toBe('https://example.com/v_poster.jpg');
  });

  it('converts .mov to _poster.jpg', () => {
    expect(posterUrlFor('https://example.com/v.mov')).toBe('https://example.com/v_poster.jpg');
  });

  it('preserves query string', () => {
    expect(posterUrlFor('https://example.com/v.mp4?v=42')).toBe('https://example.com/v_poster.jpg?v=42');
  });

  it('handles indexed multi-image suffix .mp4', () => {
    expect(posterUrlFor('https://example.com/logs/u1/log1_2.mp4')).toBe('https://example.com/logs/u1/log1_2_poster.jpg');
  });
});

// ── Feed video rendering: no native controls + custom mute + thumb fallback ──
// Guards the decisions: feed (inline) videos autoplay muted with NO native
// controls and a custom mute toggle; broken poster thumbnails fall back to a
// <video> frame; the fullscreen viewer KEEPS native controls (sound/scrubber).
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

describe('feed video rendering', () => {
  it('inline feed hero videos have no native controls attribute', () => {
    // Both the initial render and the thumb-swap render of #feed-hero-...
    const heroTags = html.match(/<video id="feed-hero-[^>]*>/g) || [];
    expect(heroTags.length).toBeGreaterThanOrEqual(2);
    for (const tag of heroTags) expect(tag).not.toMatch(/\bcontrols\b/);
  });

  it('inline feed videos render a custom mute toggle wired to toggleFeedVideoSound', () => {
    expect(html).toContain('class="btn-scrim feed-vid-mute"');
    expect(html).toMatch(/toggleFeedVideoSound\(event,/);
  });

  it('video thumbnails fall back to a <video> frame when the poster 404s', () => {
    expect(html).toContain('onerror="swapThumbToVideo(this)"');
    expect(html).toContain('function swapThumbToVideo(');
  });

  it('thumb fallback uses a #t= media fragment so the frame actually paints (iOS)', () => {
    expect(html).toMatch(/#t=0\.1/);
  });

  it('edit-post thumbstrip paints a video frame for existing videos (not a black tile)', () => {
    // renderEpThumbstrip must fall back to a <video> for an existing video whose
    // poster 404s, via swapThumbToVideo + data-vsrc — not the dark placeholder.
    expect(html).toContain('const existingVideoSrc = existingIsVideo ? item');
    expect(html).toMatch(/existingVideoSrc[^]*?swapThumbToVideo\(this\)/);
  });

  it('new-post thumbstrip paints a video frame when poster extraction fails', () => {
    // On extraction failure the preview becomes an objectURL of the video; the
    // render emits a <video> #t= frame rather than a black placeholder.
    expect(html).toContain('posterDataUrl || URL.createObjectURL(f)');
    expect(html).toContain('const videoBlobPreview =');
  });

  it('mute toggle uses SVG line icons, not emoji', () => {
    expect(html).toContain('const MUTE_ICON_OFF');
    expect(html).toContain('const MUTE_ICON_ON');
    // The rendered buttons reference the SVG constants, not the 🔇/🔊 emoji.
    expect(html).toMatch(/feed-vid-mute"[^>]*>\$\{MUTE_ICON_OFF\}/);
    expect(html).not.toContain('>🔇</button>');
  });

  it('fullscreen viewer keeps native controls (sound + scrubber belong there)', () => {
    const viewer = html.match(/img-viewer-media-slot[\s\S]{0,400}?<video[^>]*>/);
    expect(viewer).toBeTruthy();
    expect(viewer[0]).toMatch(/\bcontrols\b/);
  });
});
