# PhotoMini for Mac, native

The same app as in the folder above, written in Swift with SwiftUI, Metal and Core ML. It needs macOS 15 or newer. It is not released yet; the version to download is still the one in the main README.

```
tools/models.sh        # once: converts the models (needs Python 3)
swift test             # checks
tools/bundle.sh        # builds dist/PhotoMini Native.app, which can live next to PhotoMini
```

`tools/parity.mjs` and `ParityTests` compare its pictures and project files with the first version.

Masking starts on the GPU and moves to the NPU when macOS has prepared the models, which takes a minute or two after an install or update. `PHOTOMINI_CHIP=npu swift test` runs every check on the NPU.

Before the first release: `latest-mac.yml` must carry `minimumSystemVersion: 24.0.0` (the system core of macOS 15). Without it the current app would offer this one to Macs that cannot run it.
