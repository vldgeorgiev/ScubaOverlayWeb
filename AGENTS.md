# Working on ScubaOverlay Web

## Project boundaries

- Keep the app a static Vite and TypeScript site. Dive logs, camera files, template assets, and rendered output are processed locally in the browser.
- Keep the template menu and sample dive ready to use on first launch. Preserve file pickers alongside drag and drop. Use progressive disclosure for secondary settings.
- Verify work through the normal UI paths. Keep layout and text readable at phone widths, including when a template or file name is long.
- Keep PNG preview usable when MP4 capabilities are unavailable. Detect capabilities in the browser and give a specific status message when a feature is unavailable.
- Use the existing Canvas renderer for preview, PNG, and MP4. Keep output timestamps relative to the selected segment and displayed dive time relative to the dive start. Preserve the exact duration of a partial final frame.
- Preserve missing readings as missing and keep oxygen partial pressure independent of tank-pressure unit conversion. Treat camera timestamps and file dates as editable matching inputs.
- Keep templates declarative. Resolve custom background images from the local files the user selected. Never evaluate template fields as code.
- Keep media artifacts and personal logs out of Git. The bundled sample and bundled template assets have upstream provenance in [README credits](README.md#credits).

## Code map

| Area | Files |
| --- | --- |
| UI, rendering orchestration, and export | `index.html`, `src/main.ts`, `src/style.css` |
| Log parsing and time lookup | `src/log.ts`, `src/fit-log.ts`, `src/uddf-log.ts` |
| Template parsing and canvas drawing | `src/template.ts`, `src/builtins.ts`, `src/templates/` |
| Camera metadata and segment math | `src/clip-metadata.ts`, `src/camera.ts` |
| Browser regression tests | `scripts/smoke.mjs` |

## Verification

Run the relevant checks from the repository root.

```sh
npm ci
npm run typecheck
npm run build
npm test
```

The smoke test starts a local Vite server and uses installed desktop Chrome through Playwright. It checks log input, sample readings, template rendering, custom import, and export. Use `SCUBA_MEDIA_TEST=1 npm test` with FFmpeg and ffprobe for camera matching, fractional durations, and exported frame rates. Set `SCUBA_LONG_LOG` to a log at least 90 minutes long for the long export check. The upstream `sample-logs/cc-shearwater.xml` is suitable.

For visual parity work, the browser suite writes renders under `.local/parity/web/`. Generate corresponding Python frames using the upstream checkout and a Python environment with Pillow, NumPy, OpenCV, and PyYAML.

```sh
python scripts/reference-frames.py /path/to/ScubaOverlay .local/parity/python
```

Use the same fixture and timestamps for comparisons. Record physical-device and editor observations only when those checks were performed. A mobile viewport test is evidence for layout, while physical encoding and saving require a phone.


Set `SCUBA_IMPORT_FIXTURES` to a directory with `garmin_2023-08-17-08-51-59.fit`, `garmin_2023-10-21-12-13-38.fit`, `suunto_ocean_nitrox.fit`, `test-uddf-ccr-3.2.uddf`, `test42.uddf`, and `ss-thistlegorm.uddf` to run the optional source fixture checks. The first five are in the Subsurface fixture folder and the last is in DiveAtlas. [Sample sources](README.md#fit-and-uddf-dive-logs)
