# Hand Synth (web)

Hand-gesture chord synth: right hand = root, left hand = chord type. Runs in Safari on iPhone (landscape) and in a Mac browser.
Port of `~/synth/hand_synth_cam.py` (kept as the frozen backup).

- Must be served over HTTPS (or `localhost`) for camera access. Local test: `python3 -m http.server 8000` in this folder, then open http://localhost:8000
- Everything is local: MediaPipe Tasks Vision 1.3.0 (`vendor/`), hand model (`models/`), no CDN.
- Calibration and settings are saved in the browser (localStorage), per device.
- Files: `engine.js` gesture/chord/voicing logic · `audio.js` Web Audio synth · `app.js` camera, UI, calibration.
- Expression: shake the left (type) hand for vibrato; move the right (root) hand nearer/further for louder/quieter. Both can be switched off in Settings.
- Settings › Calibrate distance: hold the right hand near, then far (1.5 s each) to fit the volume range to your reach; saved per device. Reset distance restores the default.
