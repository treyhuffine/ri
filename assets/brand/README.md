# Ri identity assets

The supplied logo is preserved in `source-logo.png`. `public/brand/ri-mark.svg` is the authoritative vector master, traced from the source alpha silhouette using Potrace 2.1.8 (threshold 128, turd size 12, optimization tolerance 0.2). The viewBox uses the path's actual bounds, approximately 790.5 by 718 units. No raster is embedded in the SVG.

The mark keeps the original proportions and subtle corner shapes. The square canvas and its surrounding whitespace have been removed. The logo itself is fairly close to square, so the tight version has an aspect ratio of about 1.10, not an artificially stretched wordmark.

## Files

| Asset | Use |
| --- | --- |
| `public/brand/ri-mark.svg` | Tight master with `currentColor`, suitable for inline SVG or a CSS mask |
| `public/brand/ri-mark-black.svg`, `ri-mark-white.svg` | Tight marks for `<img>`/Next Image, which do not inherit the page's text color |
| `public/brand/ri-mark-black.png`, `ri-mark-white.png` | Transparent 1582px-wide exports |
| `public/brand/ri-app-icon.svg` and `.png` | 1024px square master, charcoal mark on warm white |
| `public/brand/ri-app-icon-dark.svg` and `.png` | Inverse square master |
| `public/brand/ri-desktop-icon.svg` and `.png` | Rounded tile with transparent outer margin for the Windows and Linux window icon and notifications |
| `assets/brand/Ri.icon` | The Mac icon, an Icon Composer file. The source of `Assets.car` and `icon.icns` |
| `assets/brand/icons/Assets.car` | The compiled Mac icon. macOS 26 and later draw it with Liquid Glass and dark, tinted and clear looks, and older Macs use its flat images |
| `assets/brand/icons/icon.icns` | A last fallback for the Mac icon, up to 256px, compiled from `Ri.icon` |
| `assets/brand/icons/mac-icon.sha256` | A hash of `Ri.icon` as last compiled, so a test notices a stale compile |
| `assets/brand/icons/icon.ico` | Windows icon with 16, 24, 32, 48, 64, 128 and 256px PNG frames |
| `assets/brand/icons/icon-*.png` | 16 through 1024px desktop exports, including Linux sizes |
| `assets/brand/icons/tray-template.svg`, `trayTemplate.png`, `trayTemplate@2x.png` | Monochrome macOS tray template. Set the shell's template-icon option |
| `public/favicon.ico`, `public/icon.svg`, `public/apple-icon.png` | The icons every page names |
| `assets/brand/preview.svg` and `.png` | Review sheet showing marks, icons, and an illustrative onboarding placement |

Colors: charcoal `#181a18`, warm white `#f5f2ea`. Transparent marks also include pure black and white for flexible use.

## Usage

Use the tight mark on onboarding, an About dialog, or a startup screen. Keep ordinary task and chat views focused on content. Use the square or desktop tile for launchers and installers. Avoid displaying a padded app icon where a tight mark belongs.

Give a standalone logo an accessible name. The onboarding image is decorative (`alt=""`) because the adjacent text already names Ri. Do not set both width and height to the same number on a tight mark. Preserve its aspect ratio.

For Tauri, the square SVG can feed `pnpm tauri icon public/brand/ri-app-icon.svg` once Tauri is installed. Review the resulting macOS silhouette and use the provided desktop ICNS if appropriate. For Electron, point the platform packager at `assets/brand/icons/icon.icns` (with `Assets.car` and `CFBundleIconName` for macOS 26) or `icon.ico`. These assets do not choose a shell framework.

## The Mac icon

The Mac icon is made in Apple's Icon Composer and kept as `Ri.icon`: warm white with the charcoal mark, inverted in dark mode. macOS draws the tile, its Liquid Glass, its size in the Dock and the tinted and clear looks itself, so Ri matches every other app.

To change it:

1. Open `assets/brand/Ri.icon` in Icon Composer (`open assets/brand/Ri.icon`). Icon Composer is in Xcode under Open Developer Tool, or a free download from Apple's developer downloads page.
2. Make the change and save.
3. Commit and push the branch. The Mac icon workflow (`.github/workflows/mac-icon.yml`) compiles `Ri.icon` on a macOS 26 runner with Xcode, commits `Assets.car`, `icon.icns` and `mac-icon.sha256` back to the branch, and starts Checks on that commit. Its run keeps PNG previews of every look as an artifact. GitHub's macOS 26 runners are sometimes short, and a run that waited too long ends cancelled. Re-run it from the Actions tab (`gh run rerun <id>`).

With Xcode 26 or later installed, `pnpm icon:mac` compiles it locally instead (`--previews <folder>` also exports the previews). `desktop/mac-icon.test.ts` fails while the compiled icon is older than `Ri.icon`, and checks that the compiled icon sits on Apple's grid (an 824px tile on a 1024px canvas).

The app never sets its Dock icon at runtime. A picture set that way skips macOS's own drawing and comes out bigger than its neighbors.

Windows and Linux keep the larger tile in `ri-desktop-icon`, since their launchers do not use Apple's grid.

## Regeneration

After the repo dependencies are installed:

```sh
pnpm exec node scripts/generate-brand-assets.mjs
```

The exporter uses the existing `sharp` dependency. It regenerates variants from the checked-in SVG, so retracing the raster is unnecessary. It doesn't touch the Mac icon, which `pnpm icon:mac` compiles from `Ri.icon` (see The Mac icon above).

The original raster is kept for provenance. Edit the vector master for future intentional shape changes, then regenerate derivatives. The preview is a design review sheet, not a screenshot of the running app.

## Verification

The traced and original silhouettes overlap by 99.775% (intersection over union at a 50% alpha threshold, measured on the original 1254px canvas). The review sheet was rendered and visually inspected. All exported PNGs, all ICO frames, and the PNG representations inside the ICNS were decoded successfully. The onboarding TSX passed a syntax check, and the onboarding component and asset exporter passed targeted ESLint checks. A full app build, browser integration test, and desktop packaging test were not run.
