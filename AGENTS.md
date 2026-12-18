# Working on ScubaOverlay Web

## Project boundaries

- Keep the app a static Vite and TypeScript site. Dive logs, camera files, template assets, and rendered output are processed locally in the browser.
- Keep the template menu and sample dive ready to use on first launch. Preserve file pickers alongside drag and drop. Use progressive disclosure for secondary settings.
- Verify work through the normal UI paths. Keep layout and text readable at phone widths, including when a template or file name is long.
- Keep PNG preview usable when MP4 capabilities are unavailable. Detect capabilities in the browser and give a specific status message when a feature is unavailable.
- Use the existing Canvas renderer for preview, PNG, and MP4. Keep output timestamps relative to the selected segment and displayed dive time relative to the dive start. Preserve the exact duration of a partial final frame.
- Preserve missing readings as missing. Default omitted helium to zero when oxygen is known, and carry forward previously reported helium across sparse Shearwater samples. Keep oxygen partial pressure independent of tank-pressure unit conversion. Treat camera timestamps and file dates as editable matching inputs.
- Keep templates declarative. Prefer matching local images. Only download HTTPS backgrounds after explicit approval during import. Restore saved templates from IndexedDB without network requests. Keep remote image validation in `src/background.ts`. Never evaluate template fields as code.
- Keep media artifacts and personal logs out of Git. The sample and bundled template assets have upstream provenance in [README credits](README.md#credits).

## Code map

| Area | Files |
| --- | --- |
| Standalone page and entry point | `index.html`, `src/standalone.ts`, `src/standalone.css` |
| Embeddable UI, rendering orchestration, and export | `src/studio.html`, `src/main.ts`, `src/style.css` |
| UI translations | `src/language.ts` |
| Saved settings and custom templates | `src/preferences.ts` |
| Log parsing and time lookup | `src/log.ts`, `src/fit-log.ts`, `src/uddf-log.ts` |
| Template parsing and canvas drawing | `src/template.ts`, `src/builtins.ts`, `src/templates/` |
| Camera metadata and segment math | `src/clip-metadata.ts`, `src/camera.ts` |
| Browser regression tests | `scripts/smoke.mjs` |

## Embedding and language

- Preserve the public `mount(container, { language })` entry point, exported at the package root. The standalone page uses the same component. Scope DOM queries and styles to the supplied container and preserve the documented CSS custom properties.
- Maintain English and Bulgarian UI text together, including labels, accessibility text, validation errors, and status messages. Check Bulgarian at narrow widths. Overlay fields and styling live in templates.
- Keep package versioning and installation instructions in this repository. Host integrations, including Phony Divers, are maintained separately. Update the [embedding instructions](README.md#embed-in-another-site) when the API, build requirements, or theme variables change.

## Verification

Run the relevant checks from the repository root.

```sh
npm ci
npm run typecheck
npm run build
npm test
```

The smoke test starts a local Vite server and uses installed desktop Chrome through Playwright. It checks log input and drop targets, sample readings, date parsing, template rendering, custom import, segment export, and saved preferences. Use `SCUBA_MEDIA_TEST=1 npm test` with FFmpeg and ffprobe for camera matching, fractional durations, and exported frame rates. Set `SCUBA_LONG_LOG` to a log at least 90 minutes long for the long export check. The upstream `sample-logs/cc-shearwater.xml` is suitable.

For visual parity work, the browser suite writes renders under `.local/parity/web/`. Generate corresponding Python frames using the upstream checkout and a Python environment with Pillow, NumPy, OpenCV, and PyYAML.

```sh
python scripts/reference-frames.py /path/to/ScubaOverlay .local/parity/python
```

Use the same fixture and timestamps for comparisons. Record physical-device and editor observations only when those checks were performed. A mobile viewport test is evidence for layout, while physical encoding and saving require a phone.

Set `SCUBA_IMPORT_FIXTURES` to a directory with `garmin_2023-08-17-08-51-59.fit`, `garmin_2023-10-21-12-13-38.fit`, `suunto_ocean_nitrox.fit`, `test-uddf-ccr-3.2.uddf`, `test42.uddf`, and `ss-thistlegorm.uddf` to run the optional source fixture checks. The first five are in the [Subsurface fixture folder](https://github.com/Subsurface-divelog/subsurface/tree/e1a516d096bd6ac8dae2342cddefb7b4417be3f9/dives) and the last is in [DiveAtlas](https://github.com/miquelmartin/DiveAtlas/tree/d1f4f9a83bd1b3bc3b504c5dd0eefef9070b83c0/samples).
