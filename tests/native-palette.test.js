import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { render, FILES, COLOURS } from '../scripts/design-system/export_native_palette.mjs';
import { stylesheetTokens } from '../scripts/design-system/export_page_tokens.mjs';

// The native shells draw a few screens themselves (loading, offline, under-13, the window
// behind the page). They cannot read design-system.css, so each platform carries one
// generated palette file. This test keeps both halves true: the palette equals the
// stylesheet, and no shell source types a colour of its own.

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
const css = read('design-system.css');
const out = render(css);

describe('native shells carry the design system palette', () => {
  for (const [key, file] of Object.entries(FILES)) {
    it(`${file} is what the export script generates from design-system.css`, () => {
      // Stale? Run: node scripts/design-system/export_native_palette.mjs  (then it rides the next store release)
      expect(read(file)).toBe(out[key]);
    });
  }
  it('carries the values of the web tokens, light and dark', () => {
    const { light, dark } = stylesheetTokens(css);
    expect(out.androidLight).toContain(`<color name="wr_bg">${light['--bg']}</color>`);
    expect(out.androidDark).toContain(`<color name="wr_bg">${dark['--bg']}</color>`);
    expect(out.androidLight).toContain(`<color name="wr_gold">${light['--gold']}</color>`);
    expect(out.swift).toContain(`dark ? rgb(0x${dark['--text'].slice(1)}) : rgb(0x${light['--text'].slice(1)})`);
    for (const k of ['swift', 'androidLight', 'androidDark']) expect((out[k].match(/wr_|static func/g) || []).length).toBeGreaterThanOrEqual(COLOURS.length);
  });

  // Comments are prose and may name a colour.
  const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<![:"'\w])\/\/[^\n]*/g, '');
  const sources = (dir, ext) => readdirSync(join(root, dir)).filter((f) => f.endsWith(ext)).map((f) => `${dir}/${f}`);

  const swift = sources('ios/Wrotate/Wrotate', '.swift').filter((f) => f !== FILES.swift);
  it('no Swift file in the app types a colour', () => {
    expect(swift.length).toBeGreaterThan(5);
    for (const f of swift) {
      const typed = code(read(f)).match(/(?:UI)?Color\(\s*(?:red|white|hue|\.sRGB|displayP3)[^)]*\)|#[0-9a-fA-F]{6}\b|\.foregroundColor\(\.(?:black|white|gray)\)/g) || [];
      expect(`${f}: ${typed.join(' | ')}`).toBe(`${f}: `);
    }
  });
  it('the three native screens on iOS read the palette', () => {
    expect(read('ios/Wrotate/Wrotate/ContentView.swift').match(/Palette\.\w+\(dark: dark\)/g).length).toBeGreaterThanOrEqual(10);
    expect(read('ios/Wrotate/Wrotate/AgeGate.swift').match(/Palette\.\w+\(dark: dark\)/g).length).toBe(4);
  });

  const kotlin = sources('android/app/src/main/kotlin/com/wrotate/app', '.kt');
  it('no Kotlin file in the app types a colour', () => {
    expect(kotlin.length).toBeGreaterThan(10);
    for (const f of kotlin) {
      const typed = code(read(f)).match(/0x[0-9A-Fa-f]{8}\.toInt\(\)|Color\.(?:parseColor|rgb|argb|[A-Z]{3,})\b|#[0-9a-fA-F]{6}\b/g) || [];
      expect(`${f}: ${typed.join(' | ')}`).toBe(`${f}: `);
    }
  });
  it('the Android screens and the window read the palette', () => {
    const shell = read('android/app/src/main/kotlin/com/wrotate/app/ShellActivity.kt');
    expect(shell.match(/palette\.getColor\(R\.color\.wr_\w+\)/g).length).toBeGreaterThanOrEqual(10);
    expect(read('android/app/src/main/AndroidManifest.xml')).toContain('android:theme="@style/ShellTheme"');
    expect(read('android/app/src/main/res/values/themes.xml')).toContain('@color/wr_window_bg');
  });
});
