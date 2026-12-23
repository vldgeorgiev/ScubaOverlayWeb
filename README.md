# ScubaOverlay Web

Turn a dive-computer log into a video overlay for your dive footage. Choose a Perdix-style instrument panel or a depth profile, preview the dive, and export a PNG or MP4. The browser reads your log and camera clip locally and renders the overlay on your device.

[Examples](#examples) · [Features](#features) · [Run locally](#run-locally) · [Make an overlay](#make-an-overlay) · [FIT and UDDF](#fit-and-uddf-dive-logs) · [Match a camera clip](#match-a-camera-clip) · [Custom templates](#use-a-custom-template) · [Browser help](#browser-and-export-help) · [Contribute](#build-and-contribute) · [Embed](#embed-in-another-site) · [Credits](#credits)

## Examples

| Perdix AI instrument overlay | Full Depth Profile |
| --- | --- |
| ![Perdix AI panel displaying depth, dive time, tank pressures and decompression readings on green](docs/images/sample-test-template.png) | ![Depth profile with a cyan trace, red stop-depth shading and gas-change markers](docs/images/sample-profile-full.png) |

![Underwater cave footage with a keyed Perdix instrument overlay in the lower-right corner](docs/images/sample-overlay-frame.png)

*Example renders and composited footage from the Python ScubaOverlay project.* [Image credits](#credits)

## Features

- **Dive log import.** Drag in a single dive from Subsurface (`.ssrf`), a metric Shearwater XML export, a dive computer FIT file, or UDDF. Try the bundled sample dive without supplying a file.
- **Instrument panels.** Choose **Shearwater Perdix AI · OC**, **Shearwater Perdix AI · CCR**, **Shearwater NERD · CCR**, **Shearwater Perdix 3 Rec**, or **Halcyon Symbios · OC**. Display depth, time, temperature, tank pressure or PPO₂, and decompression readings where the log supplies them.
- **Depth profiles.** Choose Simple or Full. Scrub the dive and see the current position. The Full layout adds a grid, gas-change markers, and logged stop-depth shading.
- **Overlay export.** Save a PNG or export a full dive or selected segment as an H.264 MP4. Choose metric or imperial display units and an export rate from 1 to 30 fps.
- **Camera matching.** Drag in an MP4 or MOV to suggest a dive segment from its recording timestamp, with an editable clock correction.
- **Template editor.** Start from an existing layout, edit YAML with a live preview and download a reusable YAML or ZIP file.

## Run locally

Install Node.js, then run these commands from the project directory.

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173/) in desktop Chrome. For a phone on the same Wi-Fi, use the network address printed by Vite. The local network address supports preview and PNG export. For MP4 export on a phone, use the app on a trusted HTTPS deployment.

## Make an overlay

1. Select **Load sample dive** to try the bundled `sample-dive.ssrf`, or drop your own file in **Dive log**. You can also use the file picker.
2. Choose a **Template** and scrub the timeline to check the readings and layout.
3. For a section of the dive, enter **Start** and **End** in seconds from dive start or set **Start** and **Duration**. The overlay displays elapsed dive time even when the exported clip begins partway through the dive.
4. Open **Export settings** to change the filename or frame rate. The default is **5 fps**, and the range is **1–30 fps**. The browser remembers the template, units, filename, and frame rate on this device, including imported templates and their background images.
5. Select **Export MP4**, then **Save MP4** when it finishes. Use **Save PNG** to capture the preview at the current position.

Import the exported overlay above the camera footage in your video editor. Position and scale it, then use a chroma key effect for templates with a green background. Export a short segment first if you are checking how an editor handles the frame rate or keying.

## FIT and UDDF dive logs

Use the original `.fit` activity file from your dive computer or export a single dive as `.uddf`. FIT imports have been tested with Garmin Descent and Suunto Ocean logs. A CCR setpoint is separate from measured PPO₂, and UDDF stop durations are separate from time to surface. When the oxygen fraction is known and helium is omitted, the overlay displays zero helium. Sparse readings retain previously reported gas values where the log format calls for it.

## Match a camera clip

1. Load a dive, expand **Match a camera clip**, and drop in an MP4 or MOV or use the file picker.
2. Check **Dive start (local time)**. If a Shearwater start date is ambiguous, select its date format or enter a custom pattern.
3. Select **Use matching segment**. If the clip falls outside the dive, the app tries whole-hour clock shifts up to ±10 hours. Check the resulting range and adjust **Camera clock correction**, **Start**, or **End** if needed.

When a clip lacks a recording timestamp, the app uses the file date as an estimate and labels it accordingly. If that date is unreliable, enter the segment manually. Select a depth profile to see the segment highlighted in the preview.

## Use a custom template

Open the **Template editor** to work on a copy of the selected layout. Use **Choose a template…** to load a preset, your custom template or a blank starter immediately. For example, choose Shearwater Perdix AI · OC, find `label: DEPTH` and change it to `label: DEPTH (m)`. The preview uses your dive or the bundled sample. If the layout or background cannot render, an error replaces the preview until you fix it. **Download YAML** always saves the current text, including incomplete edits.

The code editor has line numbers, YAML colours and indentation that follows mapping keys and list items. Problems are underlined in place, marked in the gutter and listed below the editor with their line and column. Select one to jump to it. Errors, such as a malformed colour, an unsupported item type or a missing width, hide the preview and disable **Use in generator**. Warnings, such as an unknown key or a position outside the frame, keep the preview. Keys that start with `x-` or `x_` are treated as your own extensions and are not flagged.

Press Ctrl+Space, or select **Suggest** on a touch screen, for properties, data fields and allowed values at the cursor. **Template reference** lists every supported property and field with a description and a copyable example. Its snippets, such as Temperature, insert a complete item at the cursor, and one undo removes it. Tab moves to the next control. Use Ctrl+] and Ctrl+[ (⌘ on Mac) to change indentation.

The editor remembers one draft in this browser, including incomplete edits. It warns before replacing edited work. **Use in generator** applies the layout to the custom template slot. Download a copy to keep it outside browser storage or move it to another device.

| Background | Default download | How to reopen it |
| --- | --- | --- |
| None or built-in | YAML | Open the YAML alone. The app recognizes bundled names such as `templates/shearwater-perdix.png`. |
| Your own image | ZIP | Open the ZIP directly. It includes the YAML and image. |
| HTTPS link | YAML | Approve the image download when needed. |

For a self-contained copy with a built-in or downloaded background, choose the portable ZIP option. To use an existing file without editing, expand **Import a custom template** and select the ZIP, YAML, or YAML and matching local image together. The imported layout appears alongside the bundled templates.

You can also import the YAML alone when it points to a direct HTTPS image URL.

```yaml
background_image: https://example.com/images/shearwater-perdix.png
```

The app asks before contacting the image host, which can see your IP address. It sends no cookies or referrer. Use a PNG, JPEG or WebP up to 5 MB and 4096 × 4096 pixels. The server must allow cross-origin requests (CORS) for other origins. Redirects are blocked and downloads time out after 10 seconds. If the download fails or you prefer to stay offline, select the YAML and a local image with the same filename together. Local files take priority. The browser saves the image with the template for future visits. Reimport the YAML to refresh it.

The Perdix 3 Rec layout uses `max_depth` for the deepest reading reached so far and `gas_name` for the current gas label. Use `max_width` to fit long readings, `unit_font` to style a unit separately and `stack_unit: true` to arrange its letters vertically.

Set `precision` on a data item to control decimal places, and `fahrenheit_precision` on a temperature item to override precision in Fahrenheit (the Perdix OC template uses zero). Font settings also support `width_scale` for narrower or wider glyphs. The original Python project has detailed guides for the base layout fields. [Instrument templates](https://github.com/vldgeorgiev/ScubaOverlay/blob/0d1919584abae10799c2263133cf1d3de9c6be72/docs/template-guide.md) · [Profile templates](https://github.com/vldgeorgiev/ScubaOverlay/blob/0d1919584abae10799c2263133cf1d3de9c6be72/docs/profile-template-guide.md)

### Draw lines and squares

In **Template reference**, insert **Line** or **Square** into an instrument template. Coordinates are in pixels from the top-left corner. Items draw in list order, so put a filled square before the reading you want on top of it.

```yaml
width: 320
height: 180
items:
  - type: square
    position: { x: 20, y: 20 }
    size: 80
    color: "#00BAEF"
    thickness: 2
    fill_color: "#12232C"
  - type: line
    start: { x: 20, y: 116 }
    end: { x: 300, y: 116 }
    color: "#FFFFFF"
    thickness: 2
```

A line joins any two points. A square’s `size` includes its border. Both shapes default to a white, one-pixel stroke. Omit `fill_color` for an outline or use `color: transparent` for a fill without a border.

### Check a template in another editor

The built-in editor checks your template as you type. If you prefer to work elsewhere, you can associate your template files with the JSON Schema generated by `npm run build`. Look for `dist/template.schema.json` in the project directory. Choose a tool that supports JSON Schema draft 2020-12. Your templates stay in YAML.

The portable schema checks the structure, item types and numeric limits. For example, it requires integer frame dimensions from 2 to 1920 pixels. Open the template in ScubaOverlay Web to check the rendered result, background availability, colors and positions relative to the canvas. The editor also warns about unrecognized properties so you can catch typos.

## Browser and export help

Use a current browser for log import, preview, and PNG export. MP4 export also needs **H.264 encoding through WebCodecs** and writable browser storage.

| Browser | Preview and PNG | MP4 export |
| --- | --- | --- |
| **Chrome on desktop and Android** | Supported | Supported |
| **Edge on desktop** | Supported | Supported with an H.264 encoder |
| **Firefox on desktop** | Supported | Supported with an H.264 encoder provided by the operating system |
| **Safari on Mac, iPhone, and iPad** | Supported | Supported on Safari 26 or newer |
| **Firefox on Android** | Supported | Unavailable. Firefox for Android lacks the WebCodecs video encoder. |

MP4 export needs a trusted HTTPS connection or desktop `localhost`. A phone connected to the dev server over plain HTTP on Wi-Fi can still preview and save PNGs.

| If you see | Check |
| --- | --- |
| A dash in a reading | The selected dive log lacks a usable value for that field. |
| A long export stops or fails | Keep the tab visible and check available storage. Try a short range or a lower frame rate. |

## Build and contribute

Run `npm run build` to generate the static site and portable schema in `dist/`. To generate just the schema, run `node scripts/build-schema.mjs`.

The [YAML schema](src/schema/template.schema.yaml) defines the properties, limits, English descriptions and examples used by validation, autocomplete and the template reference. The editor also reads [Bulgarian help](src/schema/template.bg.yaml) and [insertable snippets](src/schema/template.snippets.yaml). Edit these source files and rebuild to refresh the generated JSON. See [AGENTS.md](AGENTS.md) for maintenance and testing instructions.

## Embed in another site

From the ScubaOverlayWeb checkout, run `npm pack` to create a versioned tarball. Copy it into the host repository and install it there, replacing `VERSION` with the version printed by npm.

```sh
npm install --save-exact ./vendor/scubaoverlayweb-VERSION.tgz
```

Keep the tarball and lockfile in the host repository so its builds can install the same package. Pack each new version from the ScubaOverlayWeb checkout.

For Astro or another Vite-based host, add a container such as `<div id="dive-overlay"></div>` and mount the app once from a browser script processed by the host's bundler.

```ts
import { mount } from 'scubaoverlayweb';

const container = document.getElementById('dive-overlay');
if (container) mount(container, { language: 'bg' });
```

The app defaults to English (`en`). Pass `bg` for the Bulgarian interface. For a local preview of the translated controls, open `http://localhost:5173/?lang=bg`. Vite bundles the templates, images and sample dive. The editor loads its schema from the packaged YAML files on first use. The host needs no separate schema URL or generation step. Browser-side MP4 export requires a secure context, such as a trusted HTTPS deployment or desktop localhost.

Set CSS custom properties on the container to match the host theme.

| Use | Properties |
| --- | --- |
| Typography | `--scuba-font`, `--scuba-text`, `--scuba-muted` |
| Surfaces | `--scuba-panel`, `--scuba-input`, `--scuba-button`, `--scuba-color-scheme` |
| Controls | `--scuba-accent`, `--scuba-accent-ink`, `--scuba-border`, `--scuba-control-border`, `--scuba-drop-border` |
| Layout | `--scuba-radius`, `--scuba-gap` |

## Credits

The four YAML templates, Perdix background image, sample dive, and README example images come from the Python ScubaOverlay project at commit `0d1919584abae10799c2263133cf1d3de9c6be72`. See the accompanying [upstream GPL-3.0 license](LICENSE).

- [Templates and Perdix background](https://github.com/vldgeorgiev/ScubaOverlay/tree/0d1919584abae10799c2263133cf1d3de9c6be72/templates)
- [Sample dive](https://github.com/vldgeorgiev/ScubaOverlay/blob/0d1919584abae10799c2263133cf1d3de9c6be72/sample-logs/dive426.ssrf)
- [README example images](https://github.com/vldgeorgiev/ScubaOverlay/tree/0d1919584abae10799c2263133cf1d3de9c6be72/docs)
