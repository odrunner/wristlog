// GENERATED from design-system.css by scripts/design-system/export_native_palette.mjs. Do not edit.
// The colours the shell draws itself, named after the web tokens. tests/native-palette.test.js
// fails when this file is stale.

import SwiftUI

enum Palette {
    /// --bg
    static func bg(dark: Bool) -> Color { dark ? rgb(0x0b0b10) : rgb(0xe9edf1) }
    /// --text
    static func text(dark: Bool) -> Color { dark ? rgb(0xe6e6f0) : rgb(0x141a24) }
    /// --muted
    static func muted(dark: Bool) -> Color { dark ? rgb(0x82829d) : rgb(0x566070) }
    /// --gold
    static func gold(dark: Bool) -> Color { dark ? rgb(0xc9a84c) : rgb(0x87661a) }
    /// --on-gold
    static func onGold(dark: Bool) -> Color { dark ? rgb(0x000000) : rgb(0xffffff) }

    private static func rgb(_ hex: UInt32) -> Color {
        Color(
            red: Double((hex >> 16) & 0xff) / 255,
            green: Double((hex >> 8) & 0xff) / 255,
            blue: Double(hex & 0xff) / 255
        )
    }
}
