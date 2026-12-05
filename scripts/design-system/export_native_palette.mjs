#!/usr/bin/env node
// Copies the colours the native shells draw themselves (loading, offline and under-13
// screens, the window behind the page) out of design-system.css into one palette file
// per platform:
//
//   ios/Wrotate/Wrotate/Palette.swift
//   android/app/src/main/res/values/palette.xml         (light)
//   android/app/src/main/res/values-night/palette.xml   (dark)
//
// Native code cannot read a CSS variable, so each shell carries a copy. Run this after
// changing one of the tokens below; tests/native-palette.test.js fails while a copy is
// stale or a shell types a colour by hand. The change then needs a store release.
//
//   node scripts/design-system/export_native_palette.mjs          write the files
//   node scripts/design-system/export_native_palette.mjs --print  print them instead
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { stylesheetTokens } from './export_page_tokens.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const COLOURS = ['--bg', '--text', '--muted', '--gold', '--on-gold'];
export const FILES = {
  swift: 'ios/Wrotate/Wrotate/Palette.swift',
  androidLight: 'android/app/src/main/res/values/palette.xml',
  androidDark: 'android/app/src/main/res/values-night/palette.xml',
};

// '#fff' -> 'ffffff'; a token that points at another is followed first.
function hex(name, from) {
  let v = from[name];
  for (let i = 0, m; i < 5 && v && (m = /^var\((--[a-z0-9-]+)\)$/.exec(v)); i++) v = from[m[1]];
  if (!v) throw new Error(`design-system.css has no ${name}`);
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v);
  if (!m) throw new Error(`design-system.css: ${name} is "${v}", not a plain hex colour`);
  const h = m[1].toLowerCase();
  return h.length === 3 ? [...h].map((c) => c + c).join('') : h;
}
const swiftName = (n) => n.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());   // --on-gold -> onGold
const androidName = (n) => 'wr_' + n.slice(2).replace(/-/g, '_');                       // --on-gold -> wr_on_gold

export function render(css) {
  const { light, dark } = stylesheetTokens(css);
  const swift = `// GENERATED from design-system.css by scripts/design-system/export_native_palette.mjs. Do not edit.
// The colours the shell draws itself, named after the web tokens. tests/native-palette.test.js
// fails when this file is stale.

import SwiftUI

enum Palette {
${COLOURS.map((n) => `    /// ${n}
    static func ${swiftName(n)}(dark: Bool) -> Color { dark ? rgb(0x${hex(n, dark)}) : rgb(0x${hex(n, light)}) }`).join('\n')}

    private static func rgb(_ hex: UInt32) -> Color {
        Color(
            red: Double((hex >> 16) & 0xff) / 255,
            green: Double((hex >> 8) & 0xff) / 255,
            blue: Double(hex & 0xff) / 255
        )
    }
}
`;
  const xml = (from, theme, extra = '') => `<?xml version="1.0" encoding="utf-8"?>
<!-- GENERATED from design-system.css by scripts/design-system/export_native_palette.mjs. Do not edit.
     The ${theme} colours the shell draws itself, named after the web tokens.
     tests/native-palette.test.js fails when this file is stale. -->
<resources>
${COLOURS.map((n) => `    <color name="${androidName(n)}">#${hex(n, from)}</color>`).join('\n')}
${extra}</resources>
`;
  return {
    swift,
    androidLight: xml(light, 'light', `    <!-- The window before any code runs. Light in both system modes on purpose: the page's own
         default is light, and the shell repaints in the member's theme as soon as it starts. -->
    <color name="wr_window_bg">#${hex('--bg', light)}</color>
`),
    androidDark: xml(dark, 'dark'),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = render(readFileSync(join(root, 'design-system.css'), 'utf8'));
  for (const [key, file] of Object.entries(FILES)) {
    if (process.argv.includes('--print')) process.stdout.write(`--- ${file}\n${out[key]}`);
    else { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), out[key]); }
  }
}
