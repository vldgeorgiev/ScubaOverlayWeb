# Working on ScubaOverlay Web

## Project boundaries

- Keep the app a static Vite and TypeScript site. Dive logs, camera files, template assets, and rendered output are processed locally in the browser.
- Keep the template menu and sample dive ready to use on first launch. Preserve file pickers alongside drag and drop. Use progressive disclosure for secondary settings.
- Verify work through the normal UI paths. Keep layout and text readable at phone widths, including when a template or file name is long.
- Keep PNG preview usable when MP4 capabilities are unavailable. Detect capabilities in the browser and give a specific status message when a feature is unavailable.
- Use the existing Canvas renderer for preview, PNG, and MP4. Keep output timestamps relative to the selected segment and displayed dive time relative to the dive start. Preserve the exact duration of a partial final frame.
- Preserve missing readings as missing. Default omitted helium to zero when oxygen is known, and carry forward previously reported helium across sparse Shearwater samples. Keep oxygen partial pressure independent of tank-pressure unit conversion. Treat camera timestamps and file dates as editable matching inputs.
- Keep templates declarative. Prefer matching local images. Only download HTTPS backgrounds after explicit approval during import. Restore saved templates from IndexedDB without network requests. Keep remote image validation in `src/background.ts`. Never evaluate template fields as code. Keep the editor draft independent of the active generator template. Preserve raw YAML, including invalid edits, and confirm before replacing changed work. Never fetch an image while typing, parsing a ZIP or restoring a draft.
- Load CodeMirror, its language support and the template schema only with the editor chunk. Route every draft change through the code editor adapter, and restart undo history when a draft is replaced. Keep Tab for focus navigation. Keep schema checks synchronous, client-side and within the template size limit. Schema errors block preview and Apply, while warnings keep the preview. Keep the generator's import rules in `src/template.ts`.
- Keep media artifacts and personal logs out of Git. The sample and bundled template assets have upstream provenance in [README credits](README.md#credits).

## Code map

| Area | Files |
| --- | --- |
| Standalone page and entry point | `index.html`, `src/standalone.ts`, `src/standalone.css` |
| Embeddable UI, rendering orchestration, and export | `src/studio.html`, `src/main.ts`, `src/style.css` |
| UI translations | `src/language.ts` |
| Template editor and portable archives | `src/editor.ts`, `src/code-editor.ts`, `src/template-package.ts` |
| Template properties, help and snippets | `src/schema/template.schema.yaml`, `src/schema/template.bg.yaml`, `src/schema/template.snippets.yaml` |
| Editor schema loading, diagnostics, completions and reference | `src/template-schema.ts` |
| Portable JSON Schema generation and validation | `scripts/build-schema.mjs`, `scripts/schema-validator.mjs` |
| Saved settings, editor draft and custom templates | `src/preferences.ts` |
| Log parsing and time lookup | `src/log.ts`, `src/fit-log.ts`, `src/uddf-log.ts` |
| Template parsing and canvas drawing | `src/render.ts`, `src/template.ts`, `src/builtins.ts`, `src/templates/` |
| Camera metadata and segment math | `src/clip-metadata.ts`, `src/camera.ts` |
| Regression tests | `scripts/schema-smoke.mjs`, `scripts/smoke.mjs`, `scripts/editor-smoke.mjs`, `scripts/vite-test.config.mjs` |

## Embedding and language

- Preserve the public `mount(container, { language })` entry point, exported at the package root. The standalone page uses the same component. Scope DOM queries and styles to the supplied container and preserve the documented CSS custom properties.
- Maintain English and Bulgarian UI text together, including labels, accessibility text, validation errors, and status messages. Check Bulgarian at narrow widths. Overlay fields and styling live in templates.
- Keep package versioning and installation instructions in this repository. Host integrations, including Phony Divers, are maintained separately. Update the [embedding instructions](README.md#embed-in-another-site) when the API, build requirements, or theme variables change.

## Maintaining the template schema

- Edit [template.schema.yaml](src/schema/template.schema.yaml) directly. Use JSON Schema draft 2020-12 keywords for portable constraints and local `$ref` pointers into `$defs` for reuse. Keep the document JSON-compatible and alias-free. The header defines the editor-specific `x-` annotations. The first example is shown as written in the reference, so check quoting and indentation.
- Add Bulgarian descriptions to [template.bg.yaml](src/schema/template.bg.yaml) using the schema path without `properties`, such as `$defs.itemFont.size`. Keep snippet IDs in [template.snippets.yaml](src/schema/template.snippets.yaml) aligned with the Bulgarian entries. Update `$defs.knownField` and the renderer together when adding a data field.
- The editor interprets a subset of JSON Schema to retain YAML source positions. When introducing a new keyword, verify its behavior in both `src/template-schema.ts` and the independent Ajv tests. Keep contextual checks such as coordinates, color syntax and image URL handling in the browser. Preserve extension keys and the distinction between warnings and blocking errors.
- Keep the generator and editor compatible. Changes to rendering or import limits also need review in `src/template.ts` and `src/render.ts`. Adding a schema property alone does not implement its rendering.
- Run `node scripts/schema-smoke.mjs` and `node scripts/schema-validator.mjs` for focused checks. Both run under `npm test`. Ajv is a development dependency. Keep the browser editor self-contained and lazy-loaded. Generate `dist/template.schema.json` with `npm run build` or `node scripts/build-schema.mjs`. Never hand-edit the generated file.

## Verification

Run the relevant checks from the repository root.

```sh
npm ci
npm run typecheck
npm run build
npm test
```

The smoke test starts a local Vite server and uses installed desktop Chrome through Playwright. It checks log input and drop targets, sample readings, date parsing, template rendering, custom import, segment export, and saved preferences. `npm test` first runs the schema checks without a browser. Editor tests use real CodeMirror keyboard, click and tap input. They cover lazy loading, highlighting, automatic indentation, Tab focus, undo, diagnostics and their positions, warning-only previews, clean built-ins, completions, snippets, the reference, draft recovery, overwrite warnings, live rendering, YAML and ZIP round trips, image approval and phone layouts. The test server ignores `.local/` so scratch copies cannot reload pages under test. Use `SCUBA_MEDIA_TEST=1 npm test` with FFmpeg and ffprobe for camera matching, fractional durations, and exported frame rates. Set `SCUBA_LONG_LOG` to a log at least 90 minutes long for the long export check. The upstream `sample-logs/cc-shearwater.xml` is suitable.

For visual parity work, the browser suite writes renders under `.local/parity/web/`. Generate corresponding Python frames using the upstream checkout and a Python environment with Pillow, NumPy, OpenCV, and PyYAML.

```sh
python scripts/reference-frames.py /path/to/ScubaOverlay .local/parity/python
```

Use the same fixture and timestamps for comparisons. Record physical-device and editor observations only when those checks were performed. A mobile viewport test is evidence for layout, while physical encoding and saving require a phone.

Set `SCUBA_IMPORT_FIXTURES` to a directory with `garmin_2023-08-17-08-51-59.fit`, `garmin_2023-10-21-12-13-38.fit`, `suunto_ocean_nitrox.fit`, `test-uddf-ccr-3.2.uddf`, `test42.uddf`, and `ss-thistlegorm.uddf` to run the optional source fixture checks. The first five are in the [Subsurface fixture folder](https://github.com/Subsurface-divelog/subsurface/tree/e1a516d096bd6ac8dae2342cddefb7b4417be3f9/dives) and the last is in [DiveAtlas](https://github.com/miquelmartin/DiveAtlas/tree/d1f4f9a83bd1b3bc3b504c5dd0eefef9070b83c0/samples).
