# heav3ns-pass — Platform Standards

## Web (Responsive & RTL)
- **Viewports:** Verify at `390×844` (mobile), `768×1024` (tablet), and `1440×900` (desktop).
- **Viewport height:** Use `100dvh` / `100svh` instead of `100vh` to prevent mobile address-bar clipping.
- **Touch targets:** Aim for `44×44px` minimum; WCAG 2.5.8 AA requires at least `24×24px` (or equivalent non-overlapping spacing).
- **Touch gestures:** Any custom drag/slider surface must declare `touch-action` and clean up state on `pointercancel` and `blur`.
- **RTL readiness:** On `dir="rtl"` pages, prefer logical properties (`margin-inline-start`, `padding-inline-end`, `text-align: start`, `inset-inline-start`). Never replace `left: 50%; transform: translateX(-50%)` blindly with `inset-inline-start` because `translateX` is physical.

## Desktop Web Apps (Electron / WebView2 / Tauri)
- Respect OS window chrome, native keyboard shortcuts (`Cmd` on macOS, `Ctrl` on Windows/Linux), and system light/dark appearance.
- For CDP-capable shells (Electron/WebView2), bind debugging ports strictly to `127.0.0.1` in local dev only — never expose them in production.

## Native iOS (SwiftUI / UIKit — Apple HIG)
- **Platform gate:** Skip web-only HTML/CSS linters on pure SwiftUI/UIKit projects; audit source directly.
- **Typography:** Use Dynamic Type semantic styles (`.title`, `.headline`, `.body`, `.footnote`) so Accessibility Text Sizes scale cleanly without truncation.
- **Targets & Safe Areas:** Minimum `44×44pt` hit targets; respect safe area insets and home indicator.
- **Navigation & Materials:** Prefer native `NavigationStack`, `Sheet`, and system materials/vibrancy over custom web-like modals or hard-coded shadows.
- **Accessibility:** Verify VoiceOver `.accessibilityLabel`, `.accessibilityHint`, Reduce Motion (`@Environment(\.accessibilityReduceMotion)`), and Increase Contrast.

## Native Android (Jetpack Compose / Material 3)
- **Tokens:** Use `MaterialTheme.colorScheme`, `MaterialTheme.typography`, and `MaterialTheme.shapes` — never hard-code raw hexes that break Dynamic Color or dark theme.
- **Targets & Insets:** Minimum `48×48dp` touch targets; handle edge-to-edge `WindowInsets` (`statusBarsPadding()`, `navigationBarsPadding()`, `imePadding()`).
- **Accessibility:** Provide `contentDescription` for meaningful icons/images (`null` for decorative), semantic roles, and support font scaling (`sp`) up to 200%.

## Adaptive Cross-Platform (Flutter / React Native)
- Follow each OS's navigation conventions (back gesture, tab bar placement, modal presentation, haptics) rather than forcing iOS chrome onto Android or vice versa.
