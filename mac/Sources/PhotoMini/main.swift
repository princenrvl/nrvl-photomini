// The window, the menus and the keys.
import AppKit
import PhotoCore
import SwiftUI

@MainActor final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuItemValidation {
    let studio = Studio()
    private var window: NSWindow!, ready = false, waiting: URL?
    func applicationDidFinishLaunching(_: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "PhotoMini \(appVersion)"
        window.titleVisibility = .hidden; window.titlebarAppearsTransparent = true
        window.contentMinSize = NSSize(width: 860, height: 580)
        window.isReleasedWhenClosed = false; window.tabbingMode = .disallowed
        let view = NSHostingView(rootView: Main(studio: studio).ignoresSafeArea())
        view.sizingOptions = [] // the window decides its size, not the content
        window.contentView = view
        window.delegate = self
        window.center(); window.setFrameAutosaveName("main")
        window.makeKeyAndOrderFront(nil)
        placeLights()
        NSApp.activate()
        NSApp.mainMenu = menus()
        NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { [weak self] e in MainActor.assumeIsolated { self?.key(e) ?? false } ? nil : e }
        ready = true
        studio.offerKept()
        if let waiting { open(waiting) } else if let file = ProcessInfo.processInfo.environment["PHOTOMINI_OPEN"] { open(URL(filePath: file)) }
        Task {
            await studio.startAI()
            if let out = ProcessInfo.processInfo.environment["PHOTOMINI_CHECK"] { await check(savingTo: out) }
        }
        Task { while true { await studio.checkForUpdate(asked: false); try? await Task.sleep(for: .seconds(6 * 3600)) } }
    }
    /// The release build runs this on the oldest system: masks the middle of the opened photo, saves the cutout and quits.
    private func check(savingTo out: String) async {
        for _ in 0..<2400 where studio.photo == nil || studio.ai == .loading || studio.ai == .reading { try? await Task.sleep(for: .milliseconds(50)) }
        guard let photo = studio.photo, studio.ai == .ready else { print("check: masking is not ready"); exit(1) }
        let p = studio.toScreen(Point(photo.w / 2, photo.h / 2))
        studio.pointerMoved(p); studio.pointerDown(p); studio.pointerUp(p)
        await studio.settled()
        studio.result = .cutout
        guard let file = try? await studio.makeFile(nil, nil, .png), let px = try? decode(file, "check.png"), (try? file.write(to: URL(filePath: out))) != nil else { print("check: could not save"); exit(1) }
        let share = stride(from: 3, to: px.rgba.count, by: 4).reduce(0) { $0 + (px.rgba[$1] > 127 ? 1 : 0) } * 100 / (px.w * px.h)
        guard (try? await studio.depthOf(photo)) != nil else { print("check: could not measure distance"); exit(1) }
        print("check: masked \(share)% on \(studio.running.rawValue)")
        exit((5...80).contains(share) ? 0 : 1)
    }
    private func open(_ url: URL) { Task { await studio.open(url) } }
    func application(_: NSApplication, open urls: [URL]) { if let u = urls.first { if ready { open(u) } else { waiting = u } } }
    func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { true }
    func windowShouldClose(_: NSWindow) -> Bool { leave() }
    func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply { leave() ? .terminateNow : .terminateCancel }
    private func leave() -> Bool {
        guard studio.dirty else { return true }
        if !studio.ask.discard() { return false }
        studio.photo?.exported = studio.doc
        studio.keepTimer?.cancel()
        studio.keeper.forgetNow()
        return true
    }
    /// Puts the three window buttons in the middle of the taller header.
    private func placeLights() { for (i, b) in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].enumerated() { if let v = window.standardWindowButton(b), let bar = v.superview { v.setFrameOrigin(NSPoint(x: 16 + Double(i) * 20, y: bar.bounds.height - 24 - v.frame.height / 2)) } } }
    func windowDidResize(_: Notification) { placeLights() }
    func windowDidExitFullScreen(_: Notification) { placeLights() }
    func windowDidResignKey(_: Notification) { studio.compare(false); studio.spaceDown = false }

    // ---------- Keys ----------
    private var typing: Bool { window.firstResponder is NSText }
    private func key(_ e: NSEvent) -> Bool {
        guard e.window === window, !typing, studio.panel == nil, e.modifierFlags.isDisjoint(with: [.command, .control]), studio.photo != nil, let k = e.charactersIgnoringModifiers?.lowercased().first else { return false }
        if e.type == .keyUp { if k == "\\" { studio.compare(false) }; if k == " " { studio.spaceDown = false; studio.showCursor() }; return false }
        switch k {
        case "\\": studio.compare(true)
        case "[", "]": studio.brushSize = clamp(studio.brushSize + (k == "]" ? 4 : -4), 1, 100); studio.draw()
        case " ": studio.spaceDown = true; studio.showCursor()
        case "\u{1b}" where studio.picking: studio.picking = false; studio.showCursor()
        case "\u{1b}": if studio.drag == nil { return false }; studio.cancelDrag()
        case "\u{F702}", "\u{F703}": guard let w = studio.wipe else { return false }; studio.wipe = clamp(w + (k == "\u{F702}" ? -0.02 : 0.02)); studio.draw()
        default: guard !e.isARepeat, let t = Tool.allCases.first(where: { $0.key == k }) else { return false }; studio.setTool(t)
        }
        return true
    }

    // ---------- Menus ----------
    private func menus() -> NSMenu {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) { let i = NSMenuItem(), m = NSMenu(title: title); m.items = items; i.submenu = m; bar.addItem(i) }
        func item(_ title: String, _ action: Selector, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem { let i = NSMenuItem(title: title, action: action, keyEquivalent: key); i.keyEquivalentModifierMask = mods; return i }
        menu("PhotoMini", [item("About PhotoMini", #selector(about)), item("Check for updates", #selector(updates)), .separator(), item("Hide PhotoMini", #selector(NSApplication.hide), "h"), item("Hide Others", #selector(NSApplication.hideOtherApplications), "h", [.command, .option]), item("Show All", #selector(NSApplication.unhideAllApplications)), .separator(), item("Quit PhotoMini", #selector(NSApplication.terminate), "q")])
        menu("File", [item("Open photo…", #selector(openPhoto), "o"), .separator(), item("Save project", #selector(save), "s"), item("Save project as…", #selector(saveAs), "s", [.command, .shift]), item("Export…", #selector(export), "e"), item("Edit many photos…", #selector(many)), item("Choose the best photos…", #selector(cull)), .separator(), item("Close", #selector(NSWindow.performClose), "w")])
        menu("Edit", [item("Undo", #selector(undo), "z"), item("Redo", #selector(redo), "z", [.command, .shift]), .separator(), item("Cut", #selector(NSText.cut), "x"), item("Copy", #selector(copy(_:)), "c"), item("Paste", #selector(paste), "v"), item("Select All", #selector(NSText.selectAll), "a")])
        menu("View", [item("Zoom in", #selector(zoomIn), "="), item("Zoom out", #selector(zoomOut), "-"), item("Fit photo", #selector(fit), "0"), .separator(), item("Enter Full Screen", #selector(NSWindow.toggleFullScreen), "f", [.command, .control])])
        let m = NSMenu(title: "Window"), i = NSMenuItem()
        m.items = [item("Minimize", #selector(NSWindow.performMiniaturize), "m"), item("Zoom", #selector(NSWindow.performZoom))]
        i.submenu = m; bar.addItem(i); NSApp.windowsMenu = m
        return bar
    }
    func validateMenuItem(_ i: NSMenuItem) -> Bool {
        switch i.action {
        case #selector(undo): !studio.past.isEmpty
        case #selector(redo): !studio.future.isEmpty
        case #selector(save), #selector(saveAs), #selector(export), #selector(many), #selector(copy(_:)), #selector(zoomIn), #selector(zoomOut), #selector(fit): studio.photo != nil
        default: true
        }
    }
    @objc func about() { NSApp.orderFrontStandardAboutPanel(options: [.applicationName: "PhotoMini", .applicationVersion: appVersion, .version: "", .init(rawValue: "Copyright"): "An NRVL Product. Created by NRVL at NRVL Labs."]) }
    @objc func updates() { Task { await studio.checkForUpdate(asked: true) } }
    @objc func openPhoto() { studio.pickPhoto() }
    @objc func save() { Task { await studio.saveProject() } }
    @objc func saveAs() { Task { await studio.saveProject(fresh: true) } }
    @objc func export() { Task { await studio.export() } }
    @objc func many() { studio.pickMany() }
    @objc func cull() { studio.pickCull() }
    @objc func undo() { studio.undo() }
    @objc func redo() { studio.redo() }
    // Text fields handle these first; anything else reaches the photo.
    @objc func copy(_: Any?) { Task { await studio.copyPicture() } }
    @objc func paste(_: Any?) { studio.paste() }
    @objc func zoomIn() { studio.zoom(1.25) }
    @objc func zoomOut() { studio.zoom(0.8) }
    @objc func fit() { studio.fit() }
}
MainActor.assumeIsolated {
    let app = NSApplication.shared, delegate = App()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
}
