# Third-party software

| Component | Used for | Licence | Where |
| --- | --- | --- | --- |
| **BENDR** v38.8 (<https://github.com/clickysteve/bendr>, commit `3719f0b`) | Every picture: the video engine, run unmodified | MIT, Copyright (c) 2026 Steve Blythe | [vendor/bendr/LICENSE](vendor/bendr/LICENSE); provenance in [vendor/bendr/UPSTREAM.json](vendor/bendr/UPSTREAM.json). The built engine page (`dist/engine/bendr-engine.html`) carries BENDR's own notices. |
| **Slop Factory Core** 0.5.0 (<https://github.com/clickysteve/slopfactory-core>, commit `6ab9e87`) | Decoding, storage, bundles, palettes, time map | MIT | [licenses/SLOPFACTORY-CORE-LICENSE](licenses/SLOPFACTORY-CORE-LICENSE) |
| **The Breakery** (<https://github.com/clickysteve/the-breakery>) | GEM widgets, dialogs, tooltips and styles, adapted in `src/ui/` (files carry a header saying so) | MIT, Copyright (c) 2026 The Breakery contributors | [licenses/THE-BREAKERY-LICENSE](licenses/THE-BREAKERY-LICENSE) |
| **mp4-muxer** 5.2.2 | Writing MP4 files | MIT, Copyright (c) 2023 Vanilagy | [licenses/MP4-MUXER-LICENSE](licenses/MP4-MUXER-LICENSE) |
| **webm-muxer** 5.1.4 | Writing WebM files | MIT, Copyright (c) 2022 Vanilagy | [licenses/WEBM-MUXER-LICENSE](licenses/WEBM-MUXER-LICENSE) |
| **Silkscreen** (via @fontsource/silkscreen) | Interface type | SIL Open Font License 1.1 | [licenses/SILKSCREEN-OFL](licenses/SILKSCREEN-OFL) |
| **Tiny5** (via @fontsource/tiny5) | Interface type | SIL Open Font License 1.1 | [licenses/TINY5-OFL](licenses/TINY5-OFL) |

BENDR itself bundles further components (for example its own copy of mp4-muxer); their notices
are inside BENDR's build and are kept intact in the engine page.

Development-only tools (TypeScript, Vite, Vitest, Playwright, Node type definitions) are not
part of the built application; their licences are in `node_modules` after `npm install`.
