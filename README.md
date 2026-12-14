# ScubaOverlay Web

Turn a dive-computer log into a video overlay for your dive footage. Choose a Perdix-style instrument panel or a depth profile, preview the dive, and export a PNG or MP4. The browser reads your log and camera clip locally and renders the overlay on your device.

[Examples](#examples) · [Features](#features) · [Run locally](#run-locally) · [Make an overlay](#make-an-overlay) · [Match a camera clip](#match-a-camera-clip) · [Custom templates](#use-a-custom-template) · [Browser help](#browser-and-export-help) · [Contribute](#build-and-contribute) · [Credits](#credits)

## Examples

| Perdix AI instrument overlay | Full Depth Profile |
| --- | --- |
| ![Perdix AI panel displaying depth, dive time, tank pressures and decompression readings on green](docs/images/sample-test-template.png) | ![Depth profile with a cyan trace, red stop-depth shading and gas-change markers](docs/images/sample-profile-full.png) |

![Underwater cave footage with a keyed Perdix instrument overlay in the lower-right corner](docs/images/sample-overlay-frame.png)

*Example renders and composited footage from the Python ScubaOverlay project.* [Image credits](#credits)

## Features

- **Dive log import.** Drag in a single Subsurface dive (`.ssrf`) or a metric Shearwater XML export. Try the bundled sample dive without supplying a file.
- **Instrument panels.** Choose **Shearwater Perdix AI · OC**, **Shearwater Perdix AI · CCR**, **Shearwater NERD · CCR**, or **Halcyon Symbios · OC**. Display depth, time, temperature, tank pressure or PPO₂, and decompression readings where the log supplies them.
- **Depth profiles.** Choose Simple or Full. Scrub the dive and see the current position. The Full layout adds a grid, gas-change markers, and logged stop-depth shading.
- **Overlay export.** Save a PNG or export a full dive or selected segment as an H.264 MP4. Choose metric or imperial display units and an export rate from 1 to 30 fps.
- **Camera matching.** Drag in an MP4 or MOV to suggest a dive segment from its recording timestamp, with an editable clock correction.
- **Custom layouts.** Import your own YAML and optional background image alongside the built-in templates.

The Symbios OC layout uses the handset background and highlights depth, dive time, tank pressure, and NDL, with gas mix below. [Halcyon handset photos](https://www.halcyon.net/products/symbios-computer) · [Halcyon handset manual](https://symbios.halcyon.net/files/Halcyon_Symbios_Handset_Manual-RevOct25.pdf)

The NERD CCR overlay uses a circular eyepiece with depth, dive time, three logged PPO₂ sensors, gas mix, and decompression readings. [Shearwater NERD 2 manual and support](https://shearwater.com/pages/nerd-2-support)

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
4. Open **Export settings** to change the filename or frame rate. The default is **5 fps**, and the range is **1–30 fps**. The browser remembers the template, filename, and frame rate on this device.
5. Select **Export MP4**, then **Save MP4** when it finishes. Use **Save PNG** to capture the preview at the current position.

Import the exported overlay above the camera footage in your video editor. Position and scale it, then use a chroma key effect for templates with a green background. Export a short segment first if you are checking how an editor handles the frame rate or keying.

## Match a camera clip

1. Load a dive, expand **Match a camera clip**, and drop in an MP4 or MOV or use the file picker.
2. Check **Dive start (local time)**. If a Shearwater start date is ambiguous, select its date format or enter a custom pattern.
3. Select **Use matching segment**. If the clip falls outside the dive, the app tries whole-hour clock shifts up to ±10 hours. Check the resulting range and adjust **Camera clock correction**, **Start**, or **End** if needed.

When a clip lacks a recording timestamp, the app uses the file date as an estimate and labels it accordingly. If that date is unreliable, enter the segment manually. Select a depth profile to see the segment highlighted in the preview.

## Use a custom template

Expand **Import a custom template**. Select the YAML and any image it references together. Use the existing filename in `background_image`, such as `perdix.png`. The imported layout appears in the template menu alongside the bundled ones. The original Python project has detailed guides for the layout fields. [Instrument templates](https://github.com/vldgeorgiev/ScubaOverlay/blob/0d1919584abae10799c2263133cf1d3de9c6be72/docs/template-guide.md) · [Profile templates](https://github.com/vldgeorgiev/ScubaOverlay/blob/0d1919584abae10799c2263133cf1d3de9c6be72/docs/profile-template-guide.md)

## Browser and export help

Use a current browser for log import, preview, and PNG export. MP4 export also needs **H.264 encoding through WebCodecs** and writable browser storage.

| Browser | Preview and PNG | MP4 export |
| --- | --- | --- |
| **Chrome on desktop and Android** | Supported | Supported |
| **Edge on desktop** | Supported | Supported with an H.264 encoder |
| **Firefox on desktop** | Supported | Supported with an H.264 encoder provided by the operating system |
| **Safari on Mac, iPhone, and iPad** | Supported | Supported on Safari 26 or newer |
| **Firefox on Android** | Supported | Unavailable. Firefox for Android lacks the WebCodecs video encoder. |

MP4 export needs a trusted HTTPS connection or desktop `localhost`. A phone connected to the dev server over plain HTTP on Wi-Fi can still preview and save PNGs. [WebCodecs browser support](https://developer.mozilla.org/en-US/docs/Web/API/VideoEncoder#browser_compatibility) · [Writable-file browser support](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable#browser_compatibility)

| If you see | Check |
| --- | --- |
| A dash in a reading | The selected dive log lacks a usable value for that field. |
| A long export stops or fails | Keep the tab visible and check available storage. Try a short range or a lower frame rate. |

## Build and contribute

Run `npm run build` to generate the static site in `dist/`. For repository instructions and tests, see [AGENTS.md](AGENTS.md).

## Embed in another site

The package exports `mount` for Vite-based hosts such as Astro. Call it in a browser script with a dedicated container.

```ts
import { mount } from 'scubaoverlayweb';

const container = document.getElementById('dive-overlay');
if (container) mount(container, { language: 'bg' });
```

The app defaults to English. Set `language` to `bg` for Bulgarian. Set theme variables on the container to match the host, including `--scuba-font`, `--scuba-panel`, `--scuba-text`, `--scuba-accent`, `--scuba-radius`, and `--scuba-gap`. The app imports its templates, images, and sample through Vite. Its styles are scoped to the container.

Build a versioned package with `npm pack`. The host can install that tarball and pin it in its own lockfile.

## Credits

The four YAML templates, Perdix background image, sample dive, and README example images come from the Python ScubaOverlay project at commit `0d1919584abae10799c2263133cf1d3de9c6be72`. See the accompanying [upstream GPL-3.0 license](LICENSE).

- [Templates and Perdix background](https://github.com/vldgeorgiev/ScubaOverlay/tree/0d1919584abae10799c2263133cf1d3de9c6be72/templates)
- [Sample dive](https://github.com/vldgeorgiev/ScubaOverlay/blob/0d1919584abae10799c2263133cf1d3de9c6be72/sample-logs/dive426.ssrf)
- [README example images](https://github.com/vldgeorgiev/ScubaOverlay/tree/0d1919584abae10799c2263133cf1d3de9c6be72/docs)
