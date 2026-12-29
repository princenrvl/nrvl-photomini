// Colours and controls. Themes are named after darkroom light, light tables, print processes and masking film.
import AppKit
import PhotoCore
import SwiftUI

enum Theme: String, CaseIterable {
    case darkroom, lightbox, cyanotype, amberlith, silver
    private var hex: [String] { switch self { // base, panel, line, text, muted, accent, on accent, film
        case .darkroom: ["#1d1716", "#2a2120", "#46362f", "#f3e6df", "#bda79d", "#e8483a", "#1a0503", "#e01f2d"]
        case .lightbox: ["#e9edf0", "#fbfcfd", "#c9d1d7", "#1b2730", "#54636e", "#0b6a88", "#ffffff", "#e01f2d"]
        case .cyanotype: ["#0d2f52", "#143d68", "#2f5f90", "#eaf3fa", "#a9c6de", "#f2f7fb", "#0d2f52", "#e01f2d"]
        case .amberlith: ["#f3c65a", "#fbdc8b", "#cfa03a", "#352304", "#654809", "#352304", "#fbdc8b", "#d8421a"]
        case .silver: ["#626567", "#515456", "#7d8184", "#ffffff", "#dcdfe0", "#ffffff", "#2b2d2e", "#e01f2d"] } }
    var base: RGB { rgb(of: hex[0]) }
    var film: RGB { rgb(of: hex[7]) }
    var ground: Color { Color(hex: hex[0]) }
    var panel: Color { Color(hex: hex[1]) }
    var line: Color { Color(hex: hex[2]) }
    var ink: Color { Color(hex: hex[3]) }
    var muted: Color { Color(hex: hex[4]) }
    var accent: Color { Color(hex: hex[5]) }
    var onAccent: Color { Color(hex: hex[6]) }
    var isLight: Bool { self == .lightbox || self == .amberlith }
}
extension Color {
    init(hex: String) { let c = rgb(of: hex); self.init(.sRGB, red: c.x, green: c.y, blue: c.z) }
    var hex: String { let c = NSColor(self).usingColorSpace(.sRGB) ?? .black; return String(format: "#%02x%02x%02x", Int((c.redComponent * 255).rounded()), Int((c.greenComponent * 255).rounded()), Int((c.blueComponent * 255).rounded())) }
}
extension EnvironmentValues { @Entry var theme = Theme.darkroom }
func face(_ size: Double = 13, _ weight: Double = 450, width: Double = 100) -> Font { Font(Fonts.make(size, weight: weight, width: width)) }

/// Flat until the pointer is over it, filled with the accent while chosen.
struct Flat: ButtonStyle {
    var on = false, wide = false, raised = false, left = false, pad = 10.0
    @Environment(\.theme) private var t
    @Environment(\.isEnabled) private var enabled
    @State private var over = false
    func makeBody(configuration c: Configuration) -> some View {
        c.label.lineLimit(1).fixedSize(horizontal: !wide, vertical: true)
            .padding(.horizontal, pad).padding(.vertical, 6)
            .frame(maxWidth: wide ? .infinity : nil, alignment: left ? .leading : .center)
            .foregroundStyle(on ? t.onAccent : t.ink)
            .background(RoundedRectangle(cornerRadius: 6).fill(on ? t.accent : over || c.isPressed ? t.line : raised ? t.ground : .clear))
            .contentShape(RoundedRectangle(cornerRadius: 6))
            .opacity(enabled ? 1 : 0.4).onHover { over = $0 }
            .accessibilityAddTraits(on ? .isSelected : [])
    }
}
/// A row of choices of which one is taken.
struct Choice<T: Hashable>: View {
    let items: [(T, String)], chosen: T?, spread: Bool, raised: Bool, key: ((T) -> String)?, act: (T) -> Void
    init(_ items: [(T, String)], _ chosen: T?, spread: Bool = false, raised: Bool = false, key: ((T) -> String)? = nil, act: @escaping (T) -> Void) { self.items = items; self.chosen = chosen; self.spread = spread; self.raised = raised; self.key = key; self.act = act }
    var body: some View { HStack(spacing: 2) { ForEach(items, id: \.0) { v, name in Button(name) { act(v) }.buttonStyle(Flat(on: v == chosen, wide: spread, raised: raised, pad: spread ? 2 : 10)).marked(key?(v)) } } }
}
/// A slider that goes back to its usual value on a double click.
struct Track: View {
    let name: String, value: Double, low: Double, high: Double, usual: Double, step: Double, width: Double, change: (Double) -> Void, done: () -> Void
    @Environment(\.theme) private var t
    @State private var held = false
    init(_ name: String, _ value: Double, _ low: Double = 0, _ high: Double = 100, usual: Double = 0, step: Double = 1, width: Double = 104, change: @escaping (Double) -> Void, done: @escaping () -> Void = {}) { self.name = name; self.value = value; self.low = low; self.high = high; self.usual = usual; self.step = step; self.width = width; self.change = change; self.done = done }
    private func snapped(_ v: Double) -> Double { clamp((v / step).rounded() * step, low, high) }
    var body: some View {
        let knob = 14.0, at = clamp((value - low) / (high - low)) * (width - knob), zero = clamp((0 - low) / (high - low)) * (width - knob) + knob / 2
        ZStack(alignment: .leading) {
            Capsule().fill(t.line).frame(height: 4)
            Capsule().fill(t.accent).frame(width: max(0, abs(at + knob / 2 - zero)), height: 4).offset(x: min(zero, at + knob / 2))
            Circle().fill(t.accent).overlay(Circle().strokeBorder(t.panel, lineWidth: held ? 0 : 2)).frame(width: knob, height: knob).offset(x: at)
        }
        .frame(width: width, height: 18).contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 0).onChanged { g in
            // A press on the knob holds it where it is; only a movement changes the value.
            if !held && abs(g.startLocation.x - at - knob / 2) < knob / 2 && abs(g.translation.width) < 1 { return }
            held = true
            let v = snapped(low + (g.location.x - knob / 2) / (width - knob) * (high - low))
            if v != value { change(v) }
        }.onEnded { _ in if held { held = false; done() } })
        .simultaneousGesture(TapGesture(count: 2).onEnded { change(usual); done() })
        .help("\(value.formatted(.number.precision(.fractionLength(step < 1 ? 1 : 0))))")
        .accessibilityElement().accessibilityLabel(name).accessibilityValue(value.formatted(.number.precision(.fractionLength(0...1))))
        .accessibilityAdjustableAction { change(snapped(value + ($0 == .increment ? 1 : -1) * (high - low) / 20)); done() }
    }
}
struct Tick: View {
    let name: String, on: Bool, act: (Bool) -> Void
    init(_ name: String, _ on: Bool, act: @escaping (Bool) -> Void) { self.name = name; self.on = on; self.act = act }
    @Environment(\.theme) private var t
    var body: some View {
        Button { act(!on) } label: {
            HStack(spacing: 5) {
                Image(systemName: "checkmark").font(.system(size: 8, weight: .black)).foregroundStyle(on ? t.onAccent : .clear).frame(width: 14, height: 14).background(RoundedRectangle(cornerRadius: 3).fill(on ? t.accent : t.ground)).overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(on ? t.accent : t.muted))
                Text(name).foregroundStyle(t.muted)
            }.contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(on ? [.isToggle, .isSelected] : .isToggle)
    }
}
/// Shows a colour and opens the system's colour panel.
struct Ink: View {
    let name: String, hex: String, change: (String) -> Void, done: () -> Void
    @State private var wait: Task<Void, Never>?
    var body: some View {
        ColorPicker(name, selection: Binding { Color(hex: hex) } set: { c in
            let h = c.hex
            if h == hex { return }
            change(h)
            wait?.cancel()
            wait = Task { try? await Task.sleep(for: .milliseconds(500)); if !Task.isCancelled { done() } }
        }, supportsOpacity: false).labelsHidden().controlSize(.small).accessibilityLabel(name)
    }
}
struct Entry: View {
    let name: String, value: String, width: Double, prompt: String, change: (String) -> Void
    init(_ name: String, _ value: String, width: Double = 70, prompt: String = "", change: @escaping (String) -> Void) { self.name = name; self.value = value; self.width = width; self.prompt = prompt; self.change = change }
    @State private var text = ""
    @FocusState private var on: Bool
    @Environment(\.theme) private var t
    var body: some View {
        TextField(name, text: $text, prompt: Text(prompt).foregroundStyle(t.muted)).textFieldStyle(.plain).focused($on)
            .padding(.horizontal, 7).padding(.vertical, 5).frame(width: width)
            .background(RoundedRectangle(cornerRadius: 6).fill(t.ground)).overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(on ? t.accent : t.line))
            .onAppear { text = value }.onChange(of: value) { if !on { text = value } }
            .onChange(of: on) { if !on { finish() } }.onSubmit { on = false }
            .accessibilityLabel(name)
    }
    private func finish() { if text != value { change(text) }; text = value }
}
/// Places things in a row and starts a new line when they do not fit. The last one goes to the right.
struct Wrap: Layout {
    var gap = 20.0, line = 36.0
    private func rows(_ width: Double, _ views: Subviews) -> [[(Int, CGSize)]] {
        var all: [[(Int, CGSize)]] = [[]], x = 0.0
        for (i, v) in views.enumerated() {
            let s = v.sizeThatFits(.unspecified)
            if s.width == 0 { continue }
            if x > 0 && x + s.width > width { all.append([]); x = 0 }
            all[all.count - 1].append((i, s)); x += s.width + gap
        }
        return all
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { let w = proposal.width ?? 1200; return CGSize(width: w, height: Double(rows(w, subviews).count) * line) }
    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (k, row) in rows(b.width, subviews).enumerated() {
            var x = b.minX
            for (i, s) in row { if i == subviews.count - 1 { x = b.maxX - s.width }; subviews[i].place(at: CGPoint(x: x, y: b.minY + (Double(k) + 0.5) * line), anchor: .leading, proposal: ProposedViewSize(s)); x += s.width + gap }
        }
    }
}
/// Outlines the control that the open lesson is about.
extension EnvironmentValues { @Entry var here: String? = nil }
private struct Marked: ViewModifier {
    let key: String?
    @Environment(\.here) private var here
    @Environment(\.theme) private var t
    func body(content: Content) -> some View { content.overlay { if let key, key == here { RoundedRectangle(cornerRadius: 7).strokeBorder(t.accent, lineWidth: 2).padding(-3).allowsHitTesting(false) } } }
}
extension View { func marked(_ key: String?) -> some View { modifier(Marked(key: key)) } }
