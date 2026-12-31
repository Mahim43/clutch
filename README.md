# Clutch

Screen recorder and instant-replay clipper for Windows. Tauri 2, React, Tailwind, Rust engine, ffmpeg.
Made by Mahim.

**[Download the latest version](https://github.com/Mahim43/clutch/releases/latest)**

![Clutch](docs/screenshot.png)

## How it works
- One ffmpeg process captures the screen and writes one-second MPEG-TS segments to the buffer folder.
  Clips and recordings are both cut from those segments without re-encoding, so only one encoder session runs.
- A segment is complete by itself. A crash loses at most about a second, and an interrupted recording
  is finished on the next start.
- Finished files are read back and decoded in software at both ends before they count as saved.
  If that fails, the raw footage is kept instead.
- Capture and encoder combinations are tried in order until one works (`engine/src/ff.rs`, `plans`).
- Audio comes from WASAPI and is placed on a wall-clock timeline (`engine/src/audio.rs`).
- Picture and sound are written by two separate ffmpeg processes. In one process, ffmpeg pauses the
  screen capture whenever the sound is over 100 ms behind, which loses frames. They are joined on export.
- Updates come from `latest.json` on the newest GitHub release (`src/update.rs`), with the GitHub API as fallback. The installer must match the SHA-256
  checksum in it. This only works while the releases are public.
- The editor (`engine/src/edit.rs`) encodes the kept parts again, so cuts are exact to the frame.
- `overlay.html` is the side menu: a see-through window over the captured screen. It shows in screenshots, screen shares and recordings.
- If capture fails, look at `last-capture.log` in the buffer folder.

## Build
`src-tauri/bin/ffmpeg.exe` is not part of the source. It is the FFmpeg 9.0.2 GPL build from the
`imageio-ffmpeg` 0.8.2 Windows wheel on PyPI. It needs `gfxcapture`, `ddagrab` and `scale_d3d11`.

    npm install
    npm run tauri build                                      # on Windows
    npm run tauri build -- --target x86_64-pc-windows-gnu    # on Linux, with mingw-w64 and nsis

## Test
    cargo test -p clutch-engine          # in src-tauri
    cargo test --bin clutch              # library and updates, on Windows or Wine
    npm run dev                          # the window with made-up data at localhost:1420
                                         # (dev-clip.webm next to index.html plays as every clip)
    engine/examples/scenario.rs          # end-to-end run, works under Wine

## Release
Set the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, rewrite
`RELEASE_NOTES.md`, then push to `main`. `.github/workflows/release.yml` builds the installer and publishes
the release whenever the version has none yet.

## License
MIT, see [LICENSE](LICENSE). The bundled FFmpeg is a separate program under the GPLv3.
