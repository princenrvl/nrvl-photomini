// The window: header, tools on the left, the photo, masks and light on the right, options below.
import PhotoCore
import SwiftUI

struct Main: View {
    @Bindable var studio: Studio
    var body: some View {
        let s = studio, t = s.theme
        VStack(spacing: 0) {
            Header(s: s)
            HStack(spacing: 0) {
                if s.photo != nil && s.mode == .mask { Tools(s: s) }
                Stage(s: s).padding(EdgeInsets(top: 10, leading: s.photo != nil && s.mode == .mask ? 4 : 10, bottom: 10, trailing: 10))
                if s.photo != nil && s.mode == .mask { Edit(s: s) }
            }.frame(maxHeight: .infinity)
            if s.photo != nil { Options(s: s) }
            Footer(s: s)
        }
        .font(face()).foregroundStyle(t.ink).tint(t.accent).background(t.ground)
        .environment(\.theme, t).environment(\.here, s.lesson?.step?.show)
        .environment(\.colorScheme, t.isLight ? .light : .dark).preferredColorScheme(t.isLight ? .light : .dark)
        .sheet(item: $studio.panel) { p in Group { switch p { case .moving: Moving(s: s); case .sheet: Sheet(s: s); case .batch: Many(s: s); case .cull: Culling(s: s) } }.font(face()).foregroundStyle(t.ink).environment(\.theme, t).background(t.panel).preferredColorScheme(t.isLight ? .light : .dark).interactiveDismissDisabled(p == .batch && !s.batch.over || s.progress != nil) }
    }
}
/// A small panel that opens from a button.
private struct Pop<C: View>: ViewModifier {
    let s: Studio, kind: Studio.Popup, edge: Edge, content: () -> C
    func body(content button: Content) -> some View {
        button.popover(isPresented: Binding { s.popup == kind } set: { if !$0 && s.popup == kind { s.popup = nil; s.pointAt(nil) } }, arrowEdge: edge) { content().padding(10).font(face()).foregroundStyle(s.theme.ink).environment(\.theme, s.theme).background(s.theme.panel.scaleEffect(2)).preferredColorScheme(s.theme.isLight ? .light : .dark) }
    }
}
private extension View { func pop<C: View>(_ s: Studio, _ kind: Studio.Popup, _ edge: Edge = .bottom, @ViewBuilder _ content: @escaping () -> C) -> some View { modifier(Pop(s: s, kind: kind, edge: edge, content: content)) } }
/// A line in a list: a name and, below it, what it does.
private struct Item: View {
    let name: String, about: String, on: Bool, width: Double, act: () -> Void
    init(_ name: String, _ about: String = "", on: Bool = false, width: Double = 250, act: @escaping () -> Void) { self.name = name; self.about = about; self.on = on; self.width = width; self.act = act }
    @Environment(\.theme) private var t
    var body: some View {
        Button(action: act) { VStack(alignment: .leading, spacing: 1) { Text(name); if !about.isEmpty { Text(about).font(face(12)).foregroundStyle(on ? t.onAccent : t.muted) } } }.buttonStyle(Flat(on: on, wide: true, left: true)).frame(width: width)
    }
}

struct Header: View {
    let s: Studio
    var body: some View {
        HStack(spacing: 4) {
            Text("PhotoMini").font(face(14, 750, width: 118))
            Text(appVersion).font(face(14)).foregroundStyle(s.theme.muted)
            Spacer(minLength: 4)
            if s.photo != nil { Choice(Mode.allCases.map { ($0, $0.rawValue) }, s.mode) { s.setMode($0) }; Spacer(minLength: 4) }
            if let n = s.news { Button("Update to \(n.version)") { s.popup = .news }.buttonStyle(Flat()).foregroundStyle(s.theme.accent).pop(s, .news) { NewsView(s: s) } }
            Button("Theme") { s.popup = .themes }.buttonStyle(Flat()).pop(s, .themes) {
                VStack(spacing: 2) { ForEach(Theme.allCases, id: \.self) { t in Button { s.popup = nil; s.setTheme(t) } label: { HStack(spacing: 6) { ZStack(alignment: .leading) { dot(t.ground); dot(t.accent).offset(x: 9) }.frame(width: 26, alignment: .leading); Text(t.rawValue.capitalized) } }.buttonStyle(Flat(on: t == s.theme, wide: true, left: true)).frame(width: 150) } }
            }
            if s.photo != nil {
                Button("More") { s.popup = .more }.buttonStyle(Flat()).pop(s, .more) { more }
                Button("Open") { s.pickPhoto() }.buttonStyle(Flat())
                Button(["photo": "Export photo", "cutout": "Export cutout", "mask": "Export mask"][s.exportKind.rawValue] ?? "Export photo") { Task { await s.export() } }.buttonStyle(Flat(on: true)).disabled(s.progress != nil)
            }
        }
        .padding(.leading, 86).padding(.trailing, 12).frame(height: 48).background(s.theme.panel.gesture(WindowDragGesture()))
    }
    private func dot(_ c: Color) -> some View { Circle().fill(c).overlay(Circle().strokeBorder(s.theme.line)).frame(width: 14, height: 14) }
    private var more: some View {
        VStack(spacing: 2) {
            Item("Save project", "Photo, masks and settings in one file") { s.popup = nil; Task { await s.saveProject() } }
            Item("Copy picture", "Paste it into another app") { s.popup = nil; Task { await s.copyPicture() } }
            Item("Moving photo…", "A short video with gentle depth") { s.popup = nil; Task { await s.openMoving() } }
            Item("Teach me", "Short lessons on your own photo") { s.popup = .lessons }
            Item("Edit many photos…", "Same look, size and format for all of them") { s.popup = nil; s.pickMany() }
            Item("Choose the best photos…", "Finds the sharpest shot of each scene") { s.popup = nil; s.pickCull() }
        }
    }
}
struct NewsView: View {
    let s: Studio
    var body: some View {
        if let n = s.news {
            VStack(alignment: .leading, spacing: 8) {
                Text("What’s new in \(n.version)").font(face(18, 750, width: 112))
                ScrollView { VStack(alignment: .leading, spacing: 4) { ForEach(n.notes, id: \.version) { v in Text(v.version).font(face(13, 700)).padding(.top, 6); ForEach(v.lines, id: \.self) { Text(verbatim: "•  \($0)").fixedSize(horizontal: false, vertical: true) } } }.frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled) }.frame(maxHeight: 380)
                HStack { Button(n.progress.map { "Downloading \(Int($0 * 100))%" } ?? "Update and restart") { Task { await s.installUpdate() } }.buttonStyle(Flat(on: true)).disabled(n.progress != nil); Button("Later") { s.popup = nil }.buttonStyle(Flat()) }
            }.frame(width: 350)
        }
    }
}

struct Tools: View {
    let s: Studio
    var body: some View {
        GeometryReader { g in
            let pad = clamp((g.size.height - 20) / 14 / 2 - 10, 1, 8)
            ScrollView(showsIndicators: false) {
                VStack(spacing: 2) {
                    ForEach(Tool.allCases, id: \.self) { t in
                        Button { s.setTool(t) } label: { HStack(spacing: 8) { Image(systemName: t.icon).font(.system(size: 13)).frame(width: 18, height: 16); Text(t.title) } }
                            .buttonStyle(ToolStyle(on: s.tool == t, pad: pad)).help("\(t.help) (\(String(t.key).uppercased()))").marked("tool \(t.rawValue)").accessibilityLabel(t.title)
                    }
                }.padding(.horizontal, 6).padding(.vertical, 6)
            }
        }.frame(width: 106)
    }
}
private struct ToolStyle: ButtonStyle {
    let on: Bool, pad: Double
    @Environment(\.theme) private var t
    @State private var over = false
    func makeBody(configuration c: Configuration) -> some View { c.label.padding(.vertical, pad).padding(.leading, 9).frame(maxWidth: .infinity, alignment: .leading).foregroundStyle(on ? t.onAccent : t.ink).background(RoundedRectangle(cornerRadius: 6).fill(on ? t.accent : over ? t.line : .clear)).contentShape(Rectangle()).onHover { over = $0 }.accessibilityAddTraits(on ? .isSelected : []) }
}

private struct Canvas: NSViewRepresentable { let s: Studio; func makeNSView(context: Context) -> PhotoView { PhotoView(s) }; func updateNSView(_ v: PhotoView, context: Context) { _ = s.theme; s.draw() } }
struct Stage: View {
    let s: Studio
    var body: some View {
        ZStack(alignment: .topLeading) {
            Canvas(s: s)
            if let text = s.chipText {
                GeometryReader { g in Text(text).font(face(12, 600)).foregroundStyle(.white).padding(.horizontal, 8).padding(.vertical, 3).background(RoundedRectangle(cornerRadius: 4).fill(Color(hex: "#111111"))).fixedSize().modifier(Follow(s: s, size: g.size)) }.allowsHitTesting(false).accessibilityHidden(true)
            }
            if s.photo == nil { welcome } else { look }
            if let l = s.lesson { lessonCard(l) }
            if let t = s.toast { toast(t) }
        }
        .overlay { if s.dropping { RoundedRectangle(cornerRadius: 2).strokeBorder(s.theme.accent, lineWidth: 3).padding(-4) } }
        .dropDestination(for: URL.self) { urls, _ in guard let u = urls.first(where: \.isFileURL) else { return false }; Task { await s.open(u) }; return true } isTargeted: { s.dropping = $0 }
    }
    /// The word beside the pointer. It follows every frame without the rest of the window being worked out again.
    private struct Follow: ViewModifier { let s: Studio, size: CGSize; func body(content: Content) -> some View { TimelineView(.animation) { _ in content.offset(x: min(s.chipAt.x / s.density + 16, size.width - 150), y: min(s.chipAt.y / s.density + 18, size.height - 26)) } } }
    private var welcome: some View {
        VStack(spacing: 12) {
            if let u = Assets.url("icon", "svg"), let i = NSImage(contentsOf: u) { Image(nsImage: i).resizable().frame(width: 168, height: 168).accessibilityHidden(true) }
            Text("Point at it. It’s masked.").font(face(34, 800, width: 122))
            Text("Drop a photo here, paste one, or open a file. It never leaves this computer.")
            HStack(spacing: 8) { Button("Open a photo") { s.pickPhoto() }.buttonStyle(Flat(on: true, pad: 18)); Button("Choose the best of many") { s.pickCull() }.buttonStyle(Flat(pad: 18)); Button("Teach me") { s.popup = .lessons }.buttonStyle(Flat(pad: 18)).pop(s, .lessons) { lessons } }
            Text("JPEG, PNG, WebP, AVIF, HEIC, TIFF, GIF, BMP, SVG and camera RAW, up to 8K").foregroundStyle(s.theme.muted)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private var lessons: some View { VStack(alignment: .leading, spacing: 2) { Text("Learn by doing, about a minute each").foregroundStyle(s.theme.muted).padding(6); ForEach(COURSES) { c in Item(c.name) { Task { await s.startLesson(c.id) } } } } }
    private var look: some View {
        HStack(spacing: 2) {
            Button("History") { s.popup = .history }.buttonStyle(Flat(pad: 8)).pop(s, .history, .top) { history }.pop(s, .lessons, .top) { lessons }
            Button("Before / after") { s.wipe = s.wipe == nil ? 0.5 : nil; s.hover = nil; s.draw() }.buttonStyle(Flat(on: s.wipe != nil, pad: 8)).help("Drag a line across the photo to compare")
            Button("−") { s.zoom(0.8) }.buttonStyle(Flat(pad: 8)).help("Zoom out (⌘−)").accessibilityLabel("Zoom out")
            Button { s.zoom(1 / s.cam.s) } label: { Text(s.cam.s < 0.0995 ? String(format: "%.1f%%", s.cam.s * 100) : "\(Int((s.cam.s * 100).rounded()))%").monospacedDigit().frame(minWidth: 38) }.buttonStyle(Flat(pad: 6)).help("Show every pixel at 100%")
            Button("+") { s.zoom(1.25) }.buttonStyle(Flat(pad: 8)).help("Zoom in (⌘+)").accessibilityLabel("Zoom in")
            Button("Fit") { s.fit() }.buttonStyle(Flat(pad: 8)).help("Fit the photo in the window (⌘0)")
        }.padding(3).background(RoundedRectangle(cornerRadius: 8).fill(s.theme.panel)).overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(s.theme.line)).padding(8).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
    }
    private var history: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Click a step to go back to it").foregroundStyle(s.theme.muted).padding(.horizontal, 6)
            ScrollViewReader { r in
                ScrollView { VStack(spacing: 2) { let all = s.steps; ForEach(all.indices, id: \.self) { i in Item(i == 0 ? "Opened photo" : describe(all[i - 1], all[i]), on: i == s.past.count, width: 220) { s.jump(i) }.opacity(i > s.past.count ? 0.55 : 1).id(i) } } }.frame(maxHeight: 340).onAppear { r.scrollTo(s.past.count) }
            }
        }
    }
    private func card<C: View>(_ c: C) -> some View { c.padding(12).background(RoundedRectangle(cornerRadius: 10).fill(s.theme.panel).shadow(color: .black.opacity(0.3), radius: 15, y: 8)).overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(s.theme.line)) }
    private func lessonCard(_ l: Lesson) -> some View {
        card(VStack(alignment: .leading, spacing: 6) {
            Text(l.course.name).font(face(15, 750, width: 112))
            Text(l.step == nil ? "Done" : "Step \(l.i + 1) of \(l.course.steps.count)").foregroundStyle(s.theme.muted)
            Text(l.step?.text ?? l.course.end).fixedSize(horizontal: false, vertical: true)
            HStack { if l.step == nil { Button("More lessons") { s.lesson = nil; s.popup = .lessons }.buttonStyle(Flat(on: true)) }; Button(l.step == nil ? "Close" : "Stop") { s.lesson = nil }.buttonStyle(Flat(raised: true)) }
        }.frame(width: 250, alignment: .leading)).padding(12)
    }
    private func toast(_ t: Toast) -> some View {
        card(HStack(spacing: 10) {
            Text(t.text).fixedSize(horizontal: false, vertical: true)
            if let label = t.label { Button(label) { s.toast = nil; t.action() }.buttonStyle(Flat(on: true)) }
            if let stay = t.stay { Button("Dismiss") { s.toast = nil; stay() }.buttonStyle(Flat(raised: true)) }
        }).frame(maxWidth: 560).padding(.top, 12).frame(maxWidth: .infinity, alignment: .top)
    }
}

struct Edit: View {
    let s: Studio
    @State private var light = true
    @State private var curves = ProcessInfo.processInfo.environment["PHOTOMINI_CHECK"] != nil // the release check draws it too
    @State private var mixer = false
    @State private var filter = true
    @State private var second = false
    @State private var styleName = ""
    private let wide = 100.0
    var body: some View {
        let m = s.active, some = s.doc.active > 0
        ScrollViewReader { r in
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Button("Quick styles") { s.popup = .styles }.buttonStyle(Flat(wide: true, raised: true)).pop(s, .styles, .leading) { styles }
                        Text("Compare").padding(.horizontal, 10).padding(.vertical, 6).background(RoundedRectangle(cornerRadius: 6).fill(s.comparing ? s.theme.line : s.theme.ground)).gesture(DragGesture(minimumDistance: 0).onChanged { _ in s.compare(true) }.onEnded { _ in s.compare(false) }).help("Hold to see the original (\\)").accessibilityAddTraits(.isButton)
                    }
                    Button("Make it best") { Task { await s.makeBest() } }.buttonStyle(Flat(on: true, wide: true)).disabled(!s.doing.isEmpty).help("Straightens the photo and mends its light and colours")
                    ForEach(s.fixes) { f in Tick(f.name, f.on) { s.setFix(f.id, $0) } }
                    title("Edit")
                    ForEach(s.doc.masks.indices, id: \.self) { i in Button(s.maskName(i)) { s.select(i) }.buttonStyle(Flat(on: i == s.doc.active, wide: true, raised: true, left: true)).marked(i == 0 ? "whole photo" : nil) }
                    HStack(spacing: 8) {
                        Button("Copy look") { s.copyLook() }.buttonStyle(Flat(wide: true, raised: true)).disabled(!m.hasLook).help("Copies the light, colours and filter of the selected mask")
                        Button("Paste look") { s.pasteLook() }.buttonStyle(Flat(wide: true, raised: true)).disabled(s.copied == nil)
                    }
                    HStack(spacing: 8) { Button("New mask") { s.newMask() }.buttonStyle(Flat(wide: true, raised: true)); Button("Remove") { s.removeMask() }.buttonStyle(Flat(raised: true)).disabled(!some) }
                    HStack(spacing: 8) {
                        Button("Combine") { s.popup = .combine }.buttonStyle(Flat(wide: true, raised: true, pad: 4)).disabled(!some || others.isEmpty).pop(s, .combine, .leading) { Combine(s: s, others: others) }
                        Button("Behind subject") { Task { await s.addFound("subjects", .sub) } }.buttonStyle(Flat(wide: true, raised: true, pad: 4)).disabled(!some).help("Hides this mask where the main subject is").marked("behind")
                    }
                    fold("Light and colour", $light) {
                        Graph(levels: s.levels, theme: s.theme)
                        if let lost { Text(lost).font(face(12)).foregroundStyle(s.theme.muted).fixedSize(horizontal: false, vertical: true) }
                        HStack(spacing: 8) {
                            Button("Auto") { s.autoLight() }.buttonStyle(Flat(wide: true, raised: true)).help("Sets light and colour to a good starting point")
                            Button("Pick white") { s.pickWhite() }.buttonStyle(Flat(on: s.picking, wide: true, raised: true)).help("Click something grey or white to take a colour cast away")
                        }
                        ForEach(SLIDERS, id: \.name) { x in slider(x.name, m.tone[keyPath: x.key], x.low, x.high) { v in { $0.tone[keyPath: x.key] = v } }.id(x.name) }
                        row(HStack(spacing: 6) { label("Colour film"); Ink(name: "Film colour", hex: m.tone.washColour, change: { c in s.slide { $0.tone.washColour = c } }, done: { s.commit() }) }, Track("Colour film strength", m.tone.wash, width: 80, change: { v in s.slide { $0.tone.wash = v } }, done: { s.commit() }))
                        row(HStack(spacing: 6) { label("Solid colour"); Ink(name: "Solid colour", hex: m.tone.solidColour, change: { c in s.slide { $0.tone.solidColour = c } }, done: { s.commit() }) }, Track("Solid colour strength", m.tone.solid, width: 80, change: { v in s.slide { $0.tone.solid = v } }, done: { s.commit() }))
                        Button("Reset light and colour") { s.resetLight() }.buttonStyle(Flat(wide: true, raised: true)).disabled(m.tone.isPlainLight)
                    }
                    fold("Curves", $curves) {
                        Choice([("all", "All"), ("red", "Red"), ("green", "Green"), ("blue", "Blue")], s.channel, spread: true, raised: true) { s.channel = $0 }
                        Curve(s: s)
                        Button("Reset curve") { s.setCurve([Point(0, 0), Point(1, 1)], done: true) }.buttonStyle(Flat(wide: true, raised: true))
                    }
                    fold("Colour mixer", $mixer) {
                        HStack(spacing: 4) { ForEach(HUES, id: \.name) { h in Button { s.mix = h.name } label: { Circle().fill(Color(hue: h.at / 360, saturation: 0.85, brightness: 0.92)).overlay(Circle().strokeBorder(h.name == s.mix ? s.theme.ink : s.theme.line, lineWidth: 2)).frame(width: 22, height: 22) }.buttonStyle(.plain).help(h.name.capitalized).accessibilityLabel(h.name.capitalized).accessibilityAddTraits(h.name == s.mix ? .isSelected : []) } }.padding(.bottom, 2)
                        ForEach(Array(["Hue", "Saturation", "Lightness"].enumerated()), id: \.offset) { i, n in row(label(n), Track("\(s.mix.capitalized) \(n.lowercased())", m.tone.mixer[s.mix]?[i] ?? 0, -100, 100, width: wide, change: { s.setMix(i, $0) }, done: { s.commit() })) }
                    }
                    fold("Filter", $filter) {
                        Picker("Kind of filter", selection: Binding { s.group } set: { s.group = $0 }) { ForEach(GROUPS, id: \.self) { Text($0) } }.labelsHidden()
                        if m.tone.look != nil { slider("Strength", m.tone.lookAmount, 0, 100, usual: 100) { v in { $0.tone.lookAmount = v } } }
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), spacing: 6) { look(nil); ForEach(s.looks.filter { $0.group == s.group || $0 === m.tone.look }) { look($0) } }
                        HStack(spacing: 8) { Button("Match a photo") { s.pickPicture(.match) }.buttonStyle(Flat(wide: true, raised: true, pad: 4)).help("Gives this photo the colours and mood of another one"); Button("Add LUT") { s.pickFile(.cube) }.buttonStyle(Flat(raised: true)).help("Add a .cube LUT file") }
                    }
                    fold("Second photo", $second) {
                        Button("Blend in a photo") { s.pickPicture(.blend) }.buttonStyle(Flat(wide: true, raised: true))
                        if m.picture != nil {
                            row(label("Blend"), Picker("Blend", selection: Binding { m.blend } set: { b in s.showPhoto(); s.commit(s.edit { $0.blend = b }) }) { ForEach(BLEND_TITLES, id: \.0) { Text($0.1).tag($0.0) } }.labelsHidden().frame(width: 110))
                            slider("Strength", m.pictureAmount, 0, 100, usual: 100) { v in { $0.pictureAmount = v } }
                            Button("Remove photo") { s.commit(s.edit { $0.picture = nil }) }.buttonStyle(Flat(wide: true, raised: true))
                        }
                    }
                }.padding(EdgeInsets(top: 10, leading: 12, bottom: 16, trailing: 12))
            }.onChange(of: s.lesson?.i) { if let k = s.lesson?.step?.show { light = light || SLIDERS.contains { $0.name == k }; withAnimation { r.scrollTo(k) } } }
        }.frame(width: 252).background(s.theme.panel)
    }
    private var lost: String? {
        let l = s.levels, parts = [(l?.bright ?? 0) > 0.01 ? "bright" : nil, (l?.dark ?? 0) > 0.01 ? "dark" : nil].compactMap { $0 }
        return parts.isEmpty ? nil : "Some \(parts.joined(separator: " and ")) areas have lost their detail."
    }
    private var others: [Int] { s.doc.masks.indices.dropFirst().filter { $0 != s.doc.active && !s.doc.masks[$0].ops.isEmpty } }
    private func title(_ t: String) -> some View { Text(t).font(face(13, 700, width: 108)).padding(.top, 10).accessibilityAddTraits(.isHeader) }
    private func label(_ t: String) -> some View { Text(t).foregroundStyle(s.theme.muted) }
    private func row<A: View, B: View>(_ a: A, _ b: B) -> some View { HStack(spacing: 4) { a; Spacer(minLength: 0); b } }
    private func slider(_ name: String, _ v: Double, _ low: Double, _ high: Double, usual: Double = 0, _ set: @escaping (Double) -> (Mask) -> Void) -> some View { row(label(name), Track(name, v, low, high, usual: usual, width: wide, change: { s.slide(set($0)) }, done: { s.commit() })).marked(name) }
    @ViewBuilder private func fold<C: View>(_ name: String, _ open: Binding<Bool>, @ViewBuilder _ content: () -> C) -> some View {
        Button { open.wrappedValue.toggle() } label: { HStack(spacing: 5) { Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).rotationEffect(.degrees(open.wrappedValue ? 90 : 0)); Text(name).font(face(13, 700, width: 108)); Spacer() }.contentShape(Rectangle()) }.buttonStyle(.plain).padding(.top, open.wrappedValue ? 10 : 4).accessibilityValue(open.wrappedValue ? "Open" : "Closed")
        if open.wrappedValue { content() }
    }
    private func look(_ l: Look?) -> some View {
        Button { s.showPhoto(); s.commit(s.edit { $0.tone.look = l }) } label: {
            VStack(spacing: 3) { if let i = s.swatch(l) { Image(decorative: i, scale: 2).resizable().aspectRatio(1.5, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 4)) }; Text(l?.name ?? "Original").font(face(11)).lineLimit(2).multilineTextAlignment(.center) }.frame(maxWidth: .infinity).padding(3)
                .foregroundStyle(l === s.active.tone.look ? s.theme.onAccent : s.theme.ink).background(RoundedRectangle(cornerRadius: 6).fill(l === s.active.tone.look ? s.theme.accent : s.theme.ground)).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(l?.name ?? "Original").accessibilityAddTraits(l === s.active.tone.look ? .isSelected : [])
    }
    private var styles: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(QUICK) { q in Item(q.name, q.about, width: 320) { s.popup = nil; s.pickStyle(q.id) } }
                Text("My styles").font(face(13, 700)).padding(EdgeInsets(top: 10, leading: 10, bottom: 4, trailing: 0))
                ForEach(s.styles) { x in HStack(spacing: 2) { Button(x.name) { s.popup = nil; Task { await s.wear(x.style) } }.buttonStyle(Flat(wide: true, left: true)); Button("Share") { s.popup = nil; Task { await s.shareStyle(x) } }.buttonStyle(Flat()); Button("Remove") { s.styles.removeAll { $0.id == x.id }; s.keepStyles() }.buttonStyle(Flat()).accessibilityLabel("Remove \(x.name)") }.frame(width: 320) }
                HStack { TextField("Style name", text: $styleName, prompt: Text("Name this look")).textFieldStyle(.roundedBorder); Button("Save look") { s.saveStyle(styleName); styleName = "" }.buttonStyle(Flat(raised: true)) }.frame(width: 310).padding(.leading, 10)
                Button("Open a style file…") { s.popup = nil; s.pickFile(.style) }.buttonStyle(Flat(wide: true, left: true)).frame(width: 320)
            }
        }.frame(maxHeight: 640)
    }
}
private struct Combine: View {
    let s: Studio, others: [Int]
    @State private var other = 0
    var body: some View {
        let chosen = others.contains(other) ? other : others.first ?? 0
        VStack(alignment: .leading, spacing: 4) {
            Text("Combine this mask with").foregroundStyle(s.theme.muted)
            Picker("Other mask", selection: Binding { chosen } set: { other = $0 }) { ForEach(others, id: \.self) { Text(s.maskName($0)) } }.labelsHidden()
            ForEach([("Add it", "Both areas together", Op.Mode.add), ("Subtract it", "This mask without the other", .sub), ("Overlap only", "Where both masks meet", .and)], id: \.0) { n, a, m in Item(n, a, width: 220) { s.popup = nil; s.combine(chosen, m) } }
        }
    }
}
/// Click to add a point, drag to move it, double-click to remove it.
// The graph and the curve are plain shapes. SwiftUI.Canvas stops the whole app on Macs with an old or virtual graphics chip.
/// How much of the photo is dark, middle and bright.
private struct Graph: View {
    let levels: LevelCount?, theme: Theme
    private struct Hill: Shape {
        let bins: [Int], top: Double
        func path(in r: CGRect) -> Path {
            var p = Path()
            p.move(to: CGPoint(x: 0, y: r.height))
            for (i, v) in bins.enumerated() { p.addLine(to: CGPoint(x: Double(i) / 63 * r.width, y: r.height - min(1, Double(v) / top) * (r.height - 3))) }
            p.addLine(to: CGPoint(x: r.width, y: r.height))
            return p
        }
    }
    var body: some View {
        let bins = levels?.bins ?? [], top = Double(max(1, bins.flatMap { $0[1..<63] }.max() ?? 1)) // the outer steps may tower over the rest
        let colours = [Color(hex: "#e5484d"), Color(hex: "#30a46c"), Color(hex: "#3e7bfa"), theme.ink]
        ZStack { ForEach(bins.indices, id: \.self) { i in Hill(bins: bins[i], top: top).fill(colours[i].opacity(0.5)) } }
        .frame(maxWidth: .infinity).frame(height: 56).background(theme.ground).clipShape(RoundedRectangle(cornerRadius: 6))
        .accessibilityElement().accessibilityLabel("How much of the photo is dark, middle and bright")
    }
}
private struct Curve: View {
    let s: Studio
    @State private var held: Int?
    @State private var list: [Point] = []
    var body: some View {
        let w = 212.0, h = 150.0, t = s.theme, colour = ["red": Color(hex: "#ff5a4d"), "green": Color(hex: "#3fbf6a"), "blue": Color(hex: "#5b9dff")][s.channel] ?? t.ink
        let grid = Path { grid in
            for k in [0.25, 0.5, 0.75] { grid.move(to: CGPoint(x: w * k, y: 0)); grid.addLine(to: CGPoint(x: w * k, y: h)); grid.move(to: CGPoint(x: 0, y: h * k)); grid.addLine(to: CGPoint(x: w, y: h * k)) }
        }
        let line = Path { line in line.addLines(curveTable(s.curve).enumerated().map { CGPoint(x: Double($0.offset) / 255 * w, y: h - $0.element * h) }) }
        let dots = Path { dots in for p in s.curve { dots.addEllipse(in: CGRect(x: p.x * w - 4.5, y: h - p.y * h - 4.5, width: 9, height: 9)) } }
        ZStack { grid.stroke(t.line); line.stroke(colour, lineWidth: 2); dots.fill(colour) }
        .frame(width: w, height: h).background(t.ground).clipShape(RoundedRectangle(cornerRadius: 6)).overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(t.line)).contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 0).onChanged { g in
            let q = Point(clamp(g.location.x / w), clamp(1 - g.location.y / h))
            if held == nil {
                list = s.curve
                held = near(list, Point(clamp(g.startLocation.x / w), clamp(1 - g.startLocation.y / h)), w, h)
                if held == nil { if list.count >= 16 { return }; list.append(q); list.sort { $0.x < $1.x }; held = list.firstIndex(of: q); s.setCurve(list, done: false) }
                return
            }
            let i = held!, low = i > 0 ? list[i - 1].x + 0.01 : 0, high = i < list.count - 1 ? list[i + 1].x - 0.01 : 1
            list[i] = Point(min(high, max(low, q.x)), q.y)
            s.setCurve(list, done: false)
        }.onEnded { _ in if s.before != nil { s.commit() }; held = nil })
        .simultaneousGesture(SpatialTapGesture(count: 2).onEnded { g in var p = s.curve; if let i = near(p, Point(g.location.x / w, 1 - g.location.y / h), w, h), i > 0, i < p.count - 1 { p.remove(at: i); s.setCurve(p, done: true) } })
        .accessibilityElement().accessibilityLabel("Curve. Click to add a point, drag to move it, double-click to remove it.")
    }
    private func near(_ p: [Point], _ q: Point, _ w: Double, _ h: Double) -> Int? { p.firstIndex { hypot(($0.x - q.x) * w, ($0.y - q.y) * h) < 12 } }
}

struct Options: View {
    @Bindable var s: Studio
    var body: some View {
        VStack(alignment: .leading, spacing: 0) { switch s.mode { case .mask: mask; case .crop: crop; case .resize: resize; case .compress: compress } }
            .foregroundStyle(s.theme.muted).padding(.horizontal, 12).padding(.vertical, 8).background(s.theme.panel)
    }
    private func own(_ name: String, _ v: ReferenceWritableKeyPath<Studio, Double>, _ low: Double = 0, _ high: Double = 100, usual: Double, _ done: @escaping () -> Void = {}) -> some View { HStack(spacing: 8) { Text(name); Track(name, s[keyPath: v], low, high, usual: usual, change: { s[keyPath: v] = $0; s.draw() }, done: done) } }
    @ViewBuilder private var mask: some View {
        Wrap {
            HStack(spacing: 14) {
                switch s.tool {
                case .smart:
                    HStack(spacing: 8) { Text("Pick"); Choice(Reach.allCases.map { ($0, $0.rawValue) }, s.reach) { s.setReach($0) }; Button("Mask ideas") { s.popup = .find; Task { await s.showIdeas() } }.buttonStyle(Flat(raised: true)).pop(s, .find, .top) { ideas } }
                case .erase: Button("Erase the masked area") { s.eraseMask() }.buttonStyle(Flat(raised: true)).disabled(s.active.ops.isEmpty).help("Erases everything inside the selected mask")
                case .shape: HStack(spacing: 8) { Text("Shape"); Choice([("rect", "Rectangle"), ("ellipse", "Ellipse")], s.shape) { s.shape = $0 } }
                case .brush: own("Size", \.brushSize, 1, usual: 22); own("Softness", \.softness, usual: 30); own("Strength", \.strength, 5, usual: 100)
                case .edges, .heal: own("Size", \.brushSize, 1, usual: 22)
                case .radial: HStack(spacing: 8) { Text("Feather"); Track("Feather", s.feather, usual: 70, change: { s.feather = $0; s.restyle(done: false) }, done: { s.restyle(done: true) }) }
                case .text:
                    HStack(spacing: 8) { Text("Text"); TextField("Text", text: Binding { s.text } set: { s.text = String($0.prefix(60)); s.restyle(done: false) }).textFieldStyle(.roundedBorder).frame(width: 130).foregroundStyle(s.theme.ink).onSubmit { s.restyle(done: true) } }
                    Tick("Stack letters", s.stacked) { s.stacked = $0; s.restyle(done: true) }
                case .colour:
                    Choice(Range.allCases.map { ($0, $0.title) }, s.range, key: { "range \($0.rawValue)" }) { s.range = $0; s.hover = nil; s.refresh() }
                    own("Range", \.tolerance, 2, 120, usual: 28)
                    if s.range == .colour { Tick("Whole photo", s.everywhere) { s.everywhere = $0 } }
                default: EmptyView()
                }
            }.fixedSize()
            HStack(spacing: 8) {
                if s.tool == .colour && s.range != .colour {
                    ForEach(Array((s.range == .depth ? ["Far", "Middle", "Near"] : ["Shadows", "Midtones", "Highlights"]).enumerated()), id: \.offset) { i, n in Button(n) { Task { await s.addBand([0, 0.33, 0.67][i], [0.33, 0.67, 1][i]) } }.buttonStyle(Flat(raised: true)).marked("band \(i)") }
                    Text("From"); Track("From", s.from, usual: 0, change: { s.from = $0; s.slideBand(done: false) }, done: { s.slideBand(done: true) })
                    Text("to"); Track("To", s.to, usual: 100, change: { s.to = $0; s.slideBand(done: false) }, done: { s.slideBand(done: true) })
                }
            }.fixedSize()
            Group { if [.brush, .lasso, .shape, .colour, .linear, .radial, .ray, .text].contains(s.tool) { Choice([(Op.Mode.add, "Add"), (.sub, "Remove"), (.and, "Overlap")], s.action) { s.action = $0; s.showChip() } } }.fixedSize()
            HStack(spacing: 2) {
                Button("Undo") { s.undo() }.disabled(s.past.isEmpty); Button("Redo") { s.redo() }.disabled(s.future.isEmpty)
                Button("Invert") { s.addOps(Op(.invert)) }.marked("invert"); Button("Clear") { s.clearMask() }.disabled(s.targetMask.ops.isEmpty)
            }.buttonStyle(Flat()).fixedSize()
        }
        Wrap {
            HStack(spacing: 8) { Text("Result"); Choice(Result.allCases.map { ($0, $0.title) }, s.result) { s.setResult($0) } }.fixedSize()
            HStack(spacing: 12) {
                let r = s.result, b = s.doc.back
                if r == .colour || r == .gradient { Ink(name: "Background colour", hex: b.colour, change: { c in s.preview { $0.back.colour = c } }, done: { s.commit() }) }
                if r == .gradient { Ink(name: "Second background colour", hex: b.colour2, change: { c in s.preview { $0.back.colour2 = c } }, done: { s.commit() }) }
                if r == .picture { Button("Choose…") { s.pickPicture(.back) }.buttonStyle(Flat(raised: true)) }
                if r == .blur { Track("Blur amount", b.amount, usual: 35, change: { v in s.preview { $0.back.amount = v } }, done: { s.commit() }) }
                if [.cutout, .colour, .gradient, .picture].contains(r) { HStack(spacing: 8) { Text("Shadow"); Track("Shadow", b.shadow, change: { v in s.preview { $0.back.shadow = v } }, done: { s.commit() }) } }
                if [.cutout, .colour, .gradient, .picture, .blur].contains(r) { Tick("Clean edges", b.clean) { v in s.commit { $0.back.clean = v } }.help("Removes the old background's colour from hair and soft edges") }
            }.fixedSize()
            HStack(spacing: 14) {
                HStack(spacing: 8) { Text("Soften edge"); Track("Soften edge", s.active.soften, change: { v in s.slide({ $0.soften = v }, film: true) }, done: { s.commit() }) }
                HStack(spacing: 8) { Text("Grow edge"); Track("Grow edge", s.active.grow, -50, 50, change: { v in s.slide({ $0.grow = v }, film: true) }, done: { s.commit() }) }
            }.disabled(s.doc.active == 0).opacity(s.doc.active == 0 ? 0.4 : 1).fixedSize()
        }
    }
    private var ideas: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Point at one to see it on your photo. Click to mask it.").foregroundStyle(s.theme.muted)
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(108), spacing: 6), count: 5), spacing: 6) {
                ForEach(s.ideas) { i in
                    Button { Task { await s.takeIdea(i) } } label: { VStack(spacing: 3) { if let p = i.picture { Image(decorative: p, scale: 2).resizable().frame(width: 104, height: 70).clipShape(RoundedRectangle(cornerRadius: 4)).opacity(i.waiting ? 0.45 : 1) }; Text(i.name) } }.buttonStyle(Flat(pad: 2)).onHover { s.pointAt($0 ? i : nil) }
                }
            }
        }.frame(width: 564, height: 334, alignment: .topLeading) // fixed, because a panel that grows after it opens covers its own button
    }
    private func level(_ name: String, _ key: WritableKeyPath<Level, Double>, _ most: Double, step: Double = 1) -> some View { HStack(spacing: 8) { Text(name); Track(name, s.doc.level[keyPath: key], -most, most, step: step, change: { v in s.preview { $0.level[keyPath: key] = v } }, done: { s.commit() }) } }
    @ViewBuilder private var crop: some View {
        let c = s.cropDraft ?? s.cropRect, size = readySize(s.doc.size?.id)
        Wrap {
            HStack(spacing: 8) { Text("Shape"); Choice(["free", "original", "1:1", "4:5", "3:2", "16:9", "9:16"].map { ($0, $0.capitalized) }, s.ratio) { s.setRatio($0) } }.fixedSize()
            HStack(spacing: 8) { Text("\(Int(c.w)) × \(Int(c.h)) px").monospacedDigit(); if size?.mm != nil { Button("Print sheet…") { Task { await s.openSheet() } }.buttonStyle(Flat(raised: true)) }; Button("Reset crop") { s.ratio = "free"; s.commit { $0.crop = nil; $0.size = nil; $0.level = Level() } }.buttonStyle(Flat()) }.fixedSize()
        }
        Wrap {
            HStack(spacing: 8) { Text("Ready size"); Picker("Ready size", selection: Binding { s.doc.size?.id ?? "" } set: { id in Task { await s.pickSize(id) } }) { Text("Any size").tag(""); ForEach(SIZES, id: \.group) { g in Section(g.group) { ForEach(g.sizes) { Text("\($0.name), \(String($0.w)) × \(String($0.h))").tag($0.id) } } } }.labelsHidden().frame(width: 230) }.fixedSize()
            HStack(spacing: 14) { level("Straighten", \.angle, 45, step: 0.1); level("Tilt up", \.vertical, 100); level("Tilt side", \.horizontal, 100) }.fixedSize()
            HStack(spacing: 2) { Button("Turn left") { s.turn(3) }; Button("Turn right") { s.turn(1) }; Button("Flip") { s.flip() } }.buttonStyle(Flat()).fixedSize()
        }
        if let rules = size?.rules { Text(rules + (size!.strict ? " Official rules do not allow retouched photos, so change only the crop and size." : "") + (size!.source.map { " Source: \($0), read in December 2026. Check it before you apply." } ?? "")).fixedSize(horizontal: false, vertical: true).padding(.vertical, 4) }
    }
    private var resize: some View {
        Wrap {
            HStack(spacing: 8) { Text("Width"); Entry("Width", String(s.outSize.w)) { if let v = Int($0) { s.setSide(v, wide: true) } }; Text("Height"); Entry("Height", String(s.outSize.h)) { if let v = Int($0) { s.setSide(v, wide: false) } }; Text("px") }.fixedSize()
            HStack(spacing: 8) { Text("Longest side"); Choice([(7680, "8K"), (3840, "4K"), (1920, "1920"), (1080, "1080")], s.doc.longest) { v in s.commit { $0.longest = v; $0.size = nil } } }.fixedSize()
            Button("Original size") { s.commit { $0.longest = nil; $0.size = nil } }.buttonStyle(Flat())
        }
    }
    private var compress: some View {
        Wrap {
            HStack(spacing: 8) { Text("Format"); Choice(Format.allCases.map { ($0, $0.title) }, s.fileFormat) { s.format = $0; s.refresh() } }.fixedSize()
            HStack(spacing: 8) { if s.fileFormat != .png { Text("Quality"); Track("Quality", s.quality, 5, 100, usual: 82, change: { s.quality = $0 }, done: { s.weighSoon() }); Text("\(Int(s.quality))").monospacedDigit() } }.fixedSize()
            HStack(spacing: 8) { Text("Keep under"); Entry("Largest size in KB", s.limit.map(String.init) ?? "", prompt: "any") { s.setLimit(Int($0)) }; Text("KB") }.fixedSize()
            Text(s.weight).monospacedDigit().fixedSize()
        }
    }
}

struct Footer: View {
    let s: Studio
    var body: some View {
        HStack(spacing: 8) {
            Button(s.chipInfo) { s.popup = .devices }.buttonStyle(Flat(pad: 6)).pop(s, .devices, .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Mask on").foregroundStyle(s.theme.muted).padding(.horizontal, 10)
                    ForEach([("Auto", Brain.prefersNPU ? "NPU, with the GPU as a backup" : "GPU, with the CPU as a backup", Brain.Chip.auto)] + (Brain.hasNPU ? [("NPU", "Takes a minute or two to get ready the first time", .npu)] : []) + [("GPU", s.gpu.name, .gpu), ("CPU", "Works everywhere, slowest", .cpu)], id: \.0) { n, a, c in Item(n, a, on: s.chip == c) { s.popup = nil; s.setChip(c) } }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            Text(s.hint).foregroundStyle(s.theme.ink).lineLimit(1).layoutPriority(1)
            ViewThatFits(in: .horizontal) { Text("An NRVL Product. Created by NRVL at NRVL Labs"); Text("An NRVL Product") }.lineLimit(1).frame(maxWidth: .infinity, alignment: .trailing)
        }.font(face(12)).foregroundStyle(s.theme.muted).padding(.horizontal, 6).padding(.trailing, 6).padding(.vertical, 3)
    }
}

// ---------- Panels over the window ----------
private struct Film: NSViewRepresentable {
    let s: Studio
    final class View: NSView {
        let s: Studio, metal = CAMetalLayer(), start = CACurrentMediaTime()
        private var link: CADisplayLink?
        init(_ s: Studio) { self.s = s; super.init(frame: .zero); metal.device = GPU.shared.device; metal.pixelFormat = .bgra8Unorm; metal.colorspace = SRGB; if let c = s.scene { metal.drawableSize = CGSize(width: c.w, height: c.h) }; wantsLayer = true }
        required init?(coder: NSCoder) { nil }
        override func makeBackingLayer() -> CALayer { metal }
        override func viewDidMoveToWindow() { link?.invalidate(); link = window == nil ? nil : displayLink(target: self, selector: #selector(tick)); link?.add(to: .main, forMode: .common) }
        @objc func tick() {
            guard let scene = s.scene, s.progress == nil else { return }
            let c = GPU.shared.layer(scene.w, scene.h)
            scene.draw(((CACurrentMediaTime() - start) / s.moveSeconds).truncatingRemainder(dividingBy: 1), s.moveKind, s.moveStrength, on: c.texture)
            GPU.shared.present(c, on: metal)
        }
    }
    func makeNSView(context: Context) -> View { View(s) }
    func updateNSView(_: View, context: Context) {}
}
private struct Moving: View {
    let s: Studio
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Moving photo").font(face(18, 750, width: 112))
            if let c = s.scene { let k = min(620 / Double(c.w), 420 / Double(c.h)); Film(s: s).frame(width: Double(c.w) * k, height: Double(c.h) * k).clipShape(RoundedRectangle(cornerRadius: 6)).frame(maxWidth: .infinity) }
            HStack(spacing: 14) {
                Choice([("sway", "Sway"), ("circle", "Circle"), ("push", "Push in")], s.moveKind) { s.moveKind = $0 }
                Choice([(4.0, "4 s"), (6, "6 s"), (10, "10 s")], s.moveSeconds) { s.moveSeconds = $0 }
                Text("Strength").foregroundStyle(s.theme.muted); Track("Strength", s.moveStrength, 10, 100, usual: 45, change: { s.moveStrength = $0 })
            }.disabled(s.progress != nil)
            if let p = s.progress { ProgressView(value: p) }
            HStack { Button("Save video") { Task { await s.saveMoving() } }.buttonStyle(Flat(on: true)).disabled(s.progress != nil); Button(s.progress != nil ? "Stop" : "Close") { if s.progress != nil { s.stopFilming = true } else { s.closeMoving() } }.buttonStyle(Flat(raised: true)).keyboardShortcut(.cancelAction) }
        }.padding(18).frame(width: 660)
    }
}
private struct Sheet: View {
    let s: Studio
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Print sheet").font(face(18, 750, width: 112))
            if let i = s.sheet { Image(decorative: i, scale: 1).resizable().aspectRatio(contentMode: .fit).frame(maxWidth: .infinity, maxHeight: 420).accessibilityLabel("Preview of the print sheet") }
            Text(s.sheetNote).foregroundStyle(s.theme.muted).fixedSize(horizontal: false, vertical: true)
            HStack { Picker("Paper", selection: Binding { s.paper } set: { s.paper = $0; s.drawSheet() }) { ForEach(PAPERS) { Text($0.name).tag($0.id) } }.frame(width: 230); Spacer(); Button("Save sheet") { Task { await s.saveSheet() } }.buttonStyle(Flat(on: true)); Button("Close") { s.panel = nil }.buttonStyle(Flat(raised: true)).keyboardShortcut(.cancelAction) }
        }.padding(18).frame(width: 520)
    }
}
private struct Many: View {
    let s: Studio
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(s.batch.title).font(face(18, 750, width: 112))
            ProgressView(value: Double(s.batch.done), total: Double(max(1, s.batch.total)))
            Text(s.batch.note).foregroundStyle(s.theme.muted).fixedSize(horizontal: false, vertical: true)
            Button(s.batch.over ? "Close" : s.stopBatch ? "Stopping…" : "Stop") { if s.batch.over { s.panel = nil } else { s.stopBatch = true } }.buttonStyle(Flat(raised: true)).keyboardShortcut(.cancelAction)
        }.padding(18).frame(width: 400)
    }
}
struct Culling: View {
    let s: Studio
    var body: some View {
        let c = s.cull, all = c.all, many = c.groups.filter { $0.count > 1 }, alone = c.groups.filter { $0.count == 1 }.flatMap { $0 }
        VStack(alignment: .leading, spacing: 10) {
            if all.isEmpty && c.total > c.unread.count {
                Text("Looking at \(c.total) photos").font(face(18, 750, width: 112))
                ProgressView(value: Double(c.done), total: Double(max(1, c.total)))
                Button(s.stopBatch ? "Stopping…" : "Stop") { s.stopBatch = true }.buttonStyle(Flat(raised: true)).keyboardShortcut(.cancelAction)
            } else {
                Text("Choose the best photos").font(face(18, 750, width: 112))
                Text("Click a photo to keep it or leave it out. Your photos stay where they are; the kept ones are copied.").foregroundStyle(s.theme.muted)
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        ForEach(many, id: \.first!.id) { g in row("\(g.count) shots of one scene", g) }
                        if !alone.isEmpty { row(many.isEmpty ? "No photos of the same scene" : "On their own", alone) }
                    }.padding(.trailing, 8)
                }.frame(height: 430)
                if !c.unread.isEmpty { Text("Could not read: \(c.unread.prefix(6).joined(separator: ", "))\(c.unread.count > 6 ? " and \(c.unread.count - 6) more" : "").").foregroundStyle(s.theme.muted) }
                HStack {
                    Text("Keeping \(all.filter(\.keep).count) of \(all.count)").monospacedDigit()
                    Spacer()
                    Button(s.doing.isEmpty ? "Copy kept photos…" : s.doing) { Task { await s.copyKept() } }.buttonStyle(Flat(on: true)).disabled(!all.contains(where: \.keep) || !s.doing.isEmpty)
                    Button("Close") { s.panel = nil }.buttonStyle(Flat(raised: true)).keyboardShortcut(.cancelAction)
                }
            }
        }.padding(18).frame(width: 800)
    }
    private func row(_ title: String, _ list: [Candidate]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(face(13, 700))
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .top), count: 4), alignment: .leading, spacing: 10) {
                ForEach(list) { p in
                    Button { s.setKept(p.id, !p.keep) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Image(decorative: p.thumb, scale: 1).resizable().aspectRatio(contentMode: .fit).frame(maxWidth: .infinity).frame(height: 120).background(s.theme.ground).opacity(p.keep ? 1 : 0.7)
                                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(p.keep ? s.theme.accent : .clear, lineWidth: 3)).clipShape(RoundedRectangle(cornerRadius: 4))
                            HStack(spacing: 4) { Image(systemName: p.keep ? "checkmark.circle.fill" : "circle").foregroundStyle(p.keep ? s.theme.accent : s.theme.muted); Text(p.keep ? "Keep" : "Leave out"); Spacer(minLength: 2); Text(p.note).foregroundStyle(s.theme.muted) }.font(face(12))
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain).help(p.url.lastPathComponent).accessibilityLabel("\(p.url.lastPathComponent) \(p.note)").accessibilityAddTraits(p.keep ? .isSelected : [])
                }
            }
        }
    }
}
