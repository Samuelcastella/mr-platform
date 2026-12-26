# P1 — Mobile inquiry chrome remains in document flow

## Evidence and scope
The owner retested on physical iPhone 2026-12-26 and confirmed the new minus/plus quantity controls are visible but the header/navigation still covers the screen while entering a quantity. The issue is therefore not the old cached quantity controls. Desktop and simulated WebKit focus tests alone do not establish physical iOS correctness.

## Acceptance
- At mobile width <=760px the entire Contact/quantity inquiry route has a non-sticky header and in-flow navigation and status; no fixed chrome or overlay over the form, regardless of keyboard, blur, resize, scale, or event order.
- The navigation remains reachable in normal document flow below the form. On exit to catalog the normal navigation is restored.
- Do not disable native zoom, do not hijack scrolling or scrollIntoView in the inquiry route. All text/select field font sizes remain at least 16px.
- At 320 and 390px in Chromium and WebKit, check geometry and sustained 180px travel, focus/blur/resize without chrome reappearing, checkbox interaction, destination preference fields, no commerce write. Preserve all existing P1 and inquiry flows. Real iPhone verification still required.
- No changes to backend, data, pricing, shipping, orders or activation flags. Separate candidate; no deployment pending owner approval.

The previous test-only #188 strengthened synchronization to wait for stable frames and sustained 180px travel. This candidate retains that test strength and changes expectations to permanently in-flow navigation on the inquiry screen, since the user reported the keyboard-dependent layout still failed on device.
