# osu! Replay Studio

Turn an `.osr` into an Instagram-ready MP4 (9:16 Reels or 1:1) with an animated intro (player + map info),
a live HUD (pp counter, combo, accuracy, misses, hit counts, hit error bar + UR) and a result card.

## Run

```bash
npm install
npm start          # http://localhost:3000
```

Open it in **Chrome or Edge** (export uses WebCodecs), drop your `.osr`, press *Analyze*, preview, then *Export MP4*.

For player rank / country / avatar, score-mod lookup, and the score's current pp from osu! API v2, copy `.env.example` to `.env`, add your API client ID and secret, then restart the server. Without those credentials the app labels the result as an estimate and shows `pp est.` in the HUD.

```text
OSU_CLIENT_ID=your_client_id
OSU_CLIENT_SECRET=your_client_secret
```

With API credentials, the app looks up the replay's score ID to detect Classic (CL): CL uses stable pp rules, and scores without CL use lazer rules. It uses the API pp as the authoritative final value. The per-object live curve is calculated locally and scaled to match that final value. If the API score is unavailable, the status reports that the displayed pp is estimated. You can still type your osu! user ID in the UI to get the avatar without API credentials.

## How it works

- `lib/osr.js` parses the replay (LZMA frames, mods, counts).
- The server looks the beatmap up by md5 on community mirrors (catboy.best, osu.direct, nerinyan) and downloads the `.osz`.
  If that fails, drop the `.osz` into the optional field in the UI.
- `shared/judge.js` re-simulates the play from cursor + key data to get per-object 300/100/50/miss, combo, slider breaks and hit errors.
- `lib/pp.js` (rosu-pp-js) gives star rating and the per-object pp curve, using stable rules for scores with CL and lazer rules otherwise. The score API supplies the authoritative current final pp when available.
- `public/render.js` draws every frame deterministically from the video time, so preview and export are identical.
- `public/exporter.js` renders frames offline (not real time), mixes the song (rate-adjusted for DT/HT) and muxes H.264 + AAC into MP4.

## Audio and hitsounds

- The export contains the song (speed-adjusted for DT/HT) plus hitsounds, mixed offline and normalised so it never clips.
- Hitsounds follow the map: sample sets (normal/soft/drum), whistle/finish/clap, slider ticks, repeats, slides and custom samples from the `.osz`. Missed notes are silent.
- Sample priority: the beatmap's own samples, then the selected skin's sounds, then built-in synthesized sounds (stand-ins, not the real osu! sounds).
- AAC audio: if your browser cannot encode AAC itself (many cannot), the app exports the video and adds the audio with ffmpeg on the server.
  `npm install` fetches ffmpeg automatically (`ffmpeg-static`), or it uses an `ffmpeg` already on your PATH.

## Intro sound

A short synthesized sequence synced to the intro animation (rising sweep, soft pops as the avatar, name and stat chips appear, a boom as it cuts to the gameplay).
Toggle it with *Intro sound*; it follows the hitsound volume slider.

## Skins

Pick a skin in the *Skin* dropdown. It changes the circles, combo numbers, approach circles, slider ball and follow circle, reverse arrows, cursor and trail, hit result icons, skin.ini combo/slider colours and the skin's hitsounds.
Anything a skin does not provide falls back to the built-in look (the overlay, HUD and intro are not skinned).

Where skins come from:
- **Your osu! Skins folder**: found automatically on Windows (`%LOCALAPPDATA%\osu!\Skins`). Elsewhere set `OSU_SKINS_DIR` to your Skins folder before `npm start`.
  osu!lazer stores skins in a different format: export the skin from lazer as an `.osk` and import it.
- **Add a skin** (in the UI): an `.osk` file, a skin folder, or a direct link to an `.osk` (for example a GitHub release link).
  Google Drive / Mega pages cannot be fetched by a server: download the `.osk` yourself and add the file.
- Imported skins are kept in the `skins/` folder next to the app.

Skins belong to their creators: use them for your own videos and credit the author when asked.

When hosting publicly, start with `PUBLIC_MODE=1`: the host's osu! folder is hidden and downloading from links is disabled.

## Background

The map background is drawn at full video resolution. Use the blur/dim sliders (blur 0 = perfectly sharp).
Quality is limited by the image inside the beatmap: a 1280x720 background stretched to 1080x1920 will always look soft.

## Known limits (v1)

- osu!standard only. No skin: flat default-style circles.
- Hit simulation is stable-like but approximate: spinners count as 300 if a key was held, slider edge cases can differ by a hit.
  The UI shows any difference between the replay's real counts and the simulation.
- DT/NC raises the music pitch (plain playback-rate change).
- Instagram leaderboard overlay is not included yet (needs score data per map from the osu! API).

## Tests

```bash
npm test                       # parser, judging, pp, hitsounds, skins, .osr round trip (synthetic data)
node test/e2e.js out.json      # spawns the server and runs a synthetic .osr + .osz through /api/analyze
```

## Frame rate and motion blur

- FPS: 30 / 60 / 90 / 120. Above 60 fps the bitrate is raised to at least 20 Mbps and an H.264 level 5.2 profile is tried first.
- Motion blur (Off / Light 3x / Medium 5x / Strong 8x) renders several sub-frames per output frame and averages them. Export time is roughly fps x blur samples.
- Instagram plays and re-encodes at about 30-60 fps, so 120 fps is mainly useful for other platforms; 60 fps + Light/Medium blur is the practical choice for Reels.
- The map title is now shown large on its own line, with artist, difficulty and mods underneath.

## Failed plays

If the replay ends well before the map does, the play is treated as a fail: everything after that moment is dropped (no more hit objects, hitsounds or misses), the video stops about a second later and the end screen shows an F rank with the stats up to the fail.

## Clip: choose where the video starts and ends

Type a start and/or end (m:ss, e.g. `1:05`, or seconds) in the "Clip" box, or scrub the preview and press "Start = here" / "End = here". Empty means the whole play. The music, hitsounds and the preview follow the clip. The HUD counters (pp, combo, misses, accuracy) keep their real values from the full play, so a clip starting mid-map begins with the combo and pp you had at that moment. The result card shows the totals up to the clip end.

## Colour palette

The whole design uses one palette: blue `#0274BD`, cream `#E9E6DD`, tan `#C4AD9D`, black `#000000` and coral `#F57251` (default accent). Judgements are 300 blue, 100 cream, 50 tan, miss coral; circles use the palette unless you untick "Palette colours on circles" (then the map or skin colours are used). The accent colour picker can still override coral.

## Look

Square corners throughout, a thin in-game style hit error bar (stacked hit windows, thin ticks, centre marker), the combo sits in the bottom-left of the playfield like in the game, and the 300 / 100 / 50 / miss counts are a results-style strip under the error bar.

## Music fades

- "Music slowly rises during the intro": the song plays under the intro, fading in slowly and reaching full volume exactly when gameplay starts. It continues seamlessly into the play, so with a clip that starts mid-song you hear the song leading up to it. If the map starts right at the beginning of the song (no lead-in), the song starts partway through the intro instead.
- "Music fades out slowly at the end": the volume dims over the last few seconds, ending in silence at the end of the video.
Both are on by default and apply to the preview and the export.

## Skin accuracy

Gameplay sprites are drawn like the game: each image at its own 1x size times the circle scale (so skins with bigger or smaller hitcircle images look bigger or smaller, as in game), combo numbers use the same scale, `HitCircleOverlayAboveNumber` is respected, and animated names such as `hit100-0.png` are found. With a skin selected the skin's own combo colours are used; "Palette colours on circles" only applies to the default look.

## Full screen preview

The "Full screen" button under the preview (or press `F`, or double-click the video) shows the preview as large as your screen allows, at up to the real video resolution, with the play/scrub controls underneath. `Space` plays/pauses, `Esc` exits.

Slider heads use `sliderstartcircle` / `sliderstartcircleoverlay` and slider ends use `sliderendcircle` when a skin ships them, like the game. Under the skin dropdown, "Skin report" lists which images were found for the selected skin (sizes, missing, hidden), useful when a skin doesn't look right.

## Key overlay

"Key overlay" (on by default, untick to hide) shows one line per key (K1 / K2) in the bottom-right of the playfield with press counts. The line drops and turns to the accent colour while the key is held, then springs back. M1 / M2 appear too if the replay uses the mouse buttons.

## Where skins live

Skins you add (an `.osk` file or a skin folder) are unzipped and stored **in your own browser** (IndexedDB), under "My skins". They are never uploaded to the server, so on a public site nobody can see anyone else's skins and the server stores nothing. Use "Remove this skin from my browser" to delete one. Running locally, your osu! Skins folder is still read directly by the server. With `PUBLIC_MODE=1` the server lists and serves no skins and refuses skin uploads. Third-party: `fflate` (MIT) is vendored in `public/vendor/` for unzipping.

## First-visit notice

A popup (with the page blurred behind it) states that the tool is unofficial, that the author takes no responsibility for what people do with it,. A "Don't show this again" checkbox stores the choice in the visitor's browser; a "Terms" link in the sidebar reopens it. Edit the wording in `public/index.html` (`#notice`).

The bottom of the video only has the hit error bar (no judgement counts), so little is lost when Shorts / Reels draw their own UI over the bottom edge.
