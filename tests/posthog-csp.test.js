// PostHog's script (always the latest) fetches its settings from the ASSETS host with
// fetch(), so that host must be in connect-src, not only script-src. From posthog-js
// 1.451.0 (2026-11-18) a blocked fetch means session replay, web vitals and surveys
// never start, with nothing but a console error. Input masking is pinned on purpose.
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pages = ['index.html', 'w/index.html', 'w/rolex-submariner/index.html', 'b/rolex/index.html'];

describe('PostHog can load its settings and masks inputs', () => {
  for (const page of pages) {
    const src = readFileSync(join(root, page), 'utf8');
    test(`${page}: connect-src allows both PostHog hosts`, () => {
      const csp = src.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)[1];
      const connect = csp.split(';').map(s => s.trim()).find(d => d.startsWith('connect-src'));
      expect(connect).toContain('https://us.i.posthog.com');
      expect(connect).toContain('https://us-assets.i.posthog.com');
    });
    test(`${page}: replay masks every input`, () => {
      expect(src).toMatch(/posthog\.init\([^)]*session_recording: \{ maskAllInputs: true \}/s);
    });
  }
});
