# PhotoMini for Mac, native

The same app as in the folder above, written in Swift with SwiftUI, Metal and Core ML. It needs macOS 15 or newer, and Xcode 27 to build. Its download is built here; the Windows one is built from the folder above.

```
tools/models.sh        # once: converts the models (needs Python 3)
swift test             # checks
tools/bundle.sh        # builds dist/PhotoMini Native.app, which can live next to PhotoMini
tools/bundle.sh public # builds PhotoMini.app and its downloads for Apple silicon and Intel
```

`tools/parity.mjs` and `ParityTests` compare its pictures and project files with the first version.

Masking starts on the GPU and moves to the NPU when macOS has prepared the models, which takes a minute or two after an install or update. `PHOTOMINI_CHIP=npu swift test` runs every check on the NPU.
