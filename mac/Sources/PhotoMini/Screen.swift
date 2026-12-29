// The photo on screen: the picture through the camera, and the lines, handles and frames above it.
import AppKit
import PhotoCore
import QuartzCore

extension Studio {
    /// The part of the frame on show, in screen pixels.
    private var showing: Area { cam.place(mode == .crop ? Area(0, 0, frame.w, frame.h) : cropRect) }
    func render() -> Layer {
        let w = Int(viewSize.w), h = Int(viewSize.h), out = gpu.layer(w, h)
        gpu.fill(out, theme.base)
        guard photo != nil, let r = renderer else { return out }
        let box = showing, x0 = max(0, box.x), y0 = max(0, box.y), seen = Area(x0, y0, min(viewSize.w, box.right) - x0, min(viewSize.h, box.bottom) - y0)
        if seen.w <= 0 || seen.h <= 0 { return out }
        r.live = live
        @MainActor func lay(_ from: Layer, _ a: Area) { gpu.draw(from.texture, on: out, at: a, part: Area(a.x / viewSize.w, a.y / viewSize.h, a.w / viewSize.w, a.h / viewSize.h), blocks: true) }
        let cropping = mode == .crop, shown: Result = result == .overlay || cropping || comparing || r.subject == nil ? .photo : result
        if shown == .cutout { var u = Uniforms(); u.a.x = Float(10 * density); gpu.run("checks", on: out.texture, .replace, u, [], at: seen) }
        if mode == .compress, let encoded { gpu.draw(encoded.texture, on: out, at: box) } else {
            let c = gpu.layer(w, h)
            r.compose(c, cam, shown, live) { [self] c, at in
                guard mode == .mask else { return }
                // Film shows where a mask is, until its own colours do.
                let m = targetMask, line = 1.5 * density
                if !comparing && wipe == nil && before == nil && (!m.ops.isEmpty || live != nil) && (result == .overlay || (shown == .photo && !m.hasLook)) { r.tint(c, r.maskLayer(c.w, c.h, at, m, live), theme.film, 0.55, line: line) }
                if let op = drag?.trail == true ? drag!.op : drag == nil ? hover?.op : nil {
                    let t = gpu.layer(c.w, c.h)
                    r.draw(op.with { $0.mode = .add }, on: t, at)
                    r.tint(c, t, theme.film, 0.45, line: line)
                }
            }
            lay(c, seen)
        }
        if let wipe, !cropping {
            let x = min(seen.right, max(seen.x, box.x + box.w * wipe)), c = gpu.layer(w, h)
            r.comparing = true
            r.compose(c, cam, .photo)
            r.comparing = comparing
            if x > seen.x { lay(c, Area(seen.x, seen.y, x - seen.x, seen.h)) }
        }
        return out
    }

    // ---------- Lines and handles ----------
    private func ring(_ p: Point, _ rx: Double, _ ry: Double) -> [Point] { (0..<48).map { let a = Double($0) * .pi / 24; return Point(p.x + rx * cos(a), p.y + ry * sin(a)) } }
    /// Draws in screen pixels with the origin at the top left.
    func furniture(_ g: CGContext) {
        guard photo != nil else { return }
        let d = density, white = CGColor(gray: 1, alpha: 1), dark = CGColor(gray: 0, alpha: 0.4)
        g.setLineJoin(.round)
        /// A light line with a dark rim.
        func stroke(_ path: CGPath, _ width: Double = 1.25, dash: [CGFloat] = []) {
            g.setLineDash(phase: 0, lengths: dash)
            for (w, c) in [(width + 1.75, dark), (width, white)] { g.addPath(path); g.setLineWidth(w * d); g.setStrokeColor(c); g.strokePath() }
            g.setLineDash(phase: 0, lengths: [])
        }
        func trace(_ points: [Point], _ closed: Bool, dash: [CGFloat] = []) {
            if points.count < 2 { return }
            let p = CGMutablePath()
            p.addLines(between: points.map { toScreen($0).cg })
            if closed { p.closeSubpath() }
            stroke(p, dash: dash)
        }
        if let wipe, mode != .crop {
            let box = showing, x = box.x + box.w * wipe, y = viewSize.h / 2, line = CGMutablePath()
            line.move(to: CGPoint(x: x, y: box.y)); line.addLine(to: CGPoint(x: x, y: box.bottom))
            stroke(line, 2)
            g.setFillColor(white); g.fillEllipse(in: CGRect(x: x - 15 * d, y: y - 15 * d, width: 30 * d, height: 30 * d))
            g.setStrokeColor(CGColor(gray: 0.13, alpha: 1)); g.setLineWidth(2 * d)
            for k in [-1.0, 1] { g.addLines(between: [CGPoint(x: x + k * 4 * d, y: y - 5 * d), CGPoint(x: x + k * 9 * d, y: y), CGPoint(x: x + k * 4 * d, y: y + 5 * d)]); g.strokePath() }
            for (text, left) in [("Before", true), ("After", false)] {
                let words = NSAttributedString(string: text, attributes: [.font: Fonts.make(12 * d, weight: 600), .foregroundColor: NSColor.white]), tw = words.size().width + 14 * d, tx = left ? x - tw - 10 * d : x + 10 * d, ty = max(0, box.y) + 10 * d
                g.setFillColor(CGColor(gray: 0.07, alpha: 0.8)); g.fill(CGRect(x: tx, y: ty, width: tw, height: 22 * d))
                g.saveGState(); g.textMatrix = CGAffineTransform(scaleX: 1, y: -1); g.textPosition = CGPoint(x: tx + 7 * d, y: ty + 15.5 * d); CTLineDraw(CTLineCreateWithAttributedString(words), g); g.restoreGState()
            }
        }
        if mode == .crop { return cropFrame(g, cropDraft ?? cropRect, stroke) }
        guard mode == .mask, !comparing else { return }
        func outline(_ o: Op) {
            let r = hypot(o.b.x - o.a.x, o.b.y - o.a.y)
            switch o.kind {
            case .linear: for p in [o.a, o.b] { trace(across(p, Point(o.a.y - o.b.y, o.b.x - o.a.x)), false) }
            case .radial: trace(ring(o.a, abs(o.b.x - o.a.x), abs(o.b.y - o.a.y)), true)
            case .lamp: trace(ring(o.a, r, r), true)
            case .ray: trace([o.a, o.b], false)
            default: trace([o.a, Point(o.b.x, o.a.y), o.b, Point(o.a.x, o.b.y)], true)
            }
        }
        if let live, tool.kind != nil { outline(live) }
        if drag == nil || drag?.grab != nil {
            for h in handles() {
                if h.part == .move { outline(h.op) }
                let p = toScreen(h.p), size = (h.part == .move ? 6 : 5) * d, r = CGRect(x: p.x - size, y: p.y - size, width: size * 2, height: size * 2)
                g.setFillColor(white); g.setStrokeColor(CGColor(gray: 0, alpha: 0.67)); g.setLineWidth(1.5 * d)
                if h.part == .move { g.fillEllipse(in: r); g.strokeEllipse(in: r) } else { g.fill(r); g.stroke(r) }
            }
        }
        if let b = drag?.box { trace([Point(b.x, b.y), Point(b.right, b.y), Point(b.right, b.bottom), Point(b.x, b.bottom)], true, dash: [8, 6]) }
        if tool.isBrush, let pointer { trace(ring(pointer, brushRadius, brushRadius), true) }
    }
    /// The line through `p` along `d`, from one border of the photo to the other.
    private func across(_ p: Point, _ d: Point) -> [Point] {
        var low = -Double.infinity, high = Double.infinity
        for (at, step, end) in [(p.x, d.x, photo!.w), (p.y, d.y, photo!.h)] where abs(step) > 1e-9 { let a = -at / step, b = (end - at) / step; low = max(low, min(a, b)); high = min(high, max(a, b)) }
        return low < high && (high - low).isFinite ? [low, high].map { Point(p.x + d.x * $0, p.y + d.y * $0) } : []
    }
    private func cropFrame(_ g: CGContext, _ crop: Area, _ stroke: (CGPath, Double, [CGFloat]) -> Void) {
        let c = cam.place(crop), all = showing, d = density
        g.setFillColor(CGColor(gray: 0, alpha: 0.67)); g.addRect(all.cg); g.addRect(c.cg); g.fillPath(using: .evenOdd)
        g.setStrokeColor(CGColor(gray: 1, alpha: 1)); g.setLineWidth(d); g.stroke(c.cg)
        g.setStrokeColor(CGColor(gray: 1, alpha: 0.45))
        for t in [1.0 / 3, 2.0 / 3] { g.move(to: CGPoint(x: c.x + c.w * t, y: c.y)); g.addLine(to: CGPoint(x: c.x + c.w * t, y: c.bottom)); g.move(to: CGPoint(x: c.x, y: c.y + c.h * t)); g.addLine(to: CGPoint(x: c.right, y: c.y + c.h * t)) }
        g.strokePath()
        if let head = readySize(doc.size?.id)?.head {
            // Where the rules want the head, from the top of the hair to the chin.
            let tall = c.h * head
            stroke(CGPath(ellipseIn: CGRect(x: c.x + c.w / 2 - tall * 0.37, y: c.y + (c.h - tall) * 0.42, width: tall * 0.74, height: tall), transform: nil), 1.5, [])
        }
        g.setFillColor(CGColor(gray: 1, alpha: 1))
        for tx in [0, 0.5, 1] { for ty in [0, 0.5, 1] where tx != 0.5 || ty != 0.5 { g.fill(CGRect(x: c.x + c.w * tx - 5 * d, y: c.y + c.h * ty - 5 * d, width: 10 * d, height: 10 * d)) } }
    }
}

/// Shows the photo and hands every movement of the pointer to the studio.
final class PhotoView: NSView {
    private let studio: Studio, metal = CAMetalLayer(), lines: Lines
    private var link: CADisplayLink?, cursor = NSCursor.arrow
    private final class Lines: NSView {
        let studio: Studio
        init(_ studio: Studio) { self.studio = studio; super.init(frame: .zero); wantsLayer = true }
        required init?(coder: NSCoder) { nil }
        override var isFlipped: Bool { true }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func draw(_ rect: NSRect) { if let g = NSGraphicsContext.current?.cgContext { g.scaleBy(x: 1 / studio.density, y: 1 / studio.density); studio.furniture(g) } }
    }
    init(_ studio: Studio) {
        self.studio = studio
        lines = Lines(studio)
        super.init(frame: .zero)
        metal.device = GPU.shared.device; metal.pixelFormat = .bgra8Unorm; metal.colorspace = SRGB; metal.framebufferOnly = true; metal.isOpaque = true
        wantsLayer = true
        layerContentsRedrawPolicy = .never
        addSubview(lines)
        setAccessibilityElement(true); setAccessibilityRole(.image); setAccessibilityLabel("Your photo")
        studio.redraw = { [weak self] in self?.link?.isPaused = false }
        studio.moveCursor = { [weak self] c in guard let self, c != cursor else { return }; cursor = c; c.set(); window?.invalidateCursorRects(for: self) }
    }
    required init?(coder: NSCoder) { nil }
    override func makeBackingLayer() -> CALayer { metal }
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: cursor) }
    override func viewDidMoveToWindow() {
        link?.invalidate()
        link = window == nil ? nil : displayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
        window?.makeFirstResponder(self)
    }
    @objc private func tick() { link?.isPaused = true; paint() }
    private func paint() { if metal.drawableSize.width > 1 { GPU.shared.present(studio.render(), on: metal); lines.needsDisplay = true } }
    override func layout() {
        super.layout()
        lines.frame = bounds
        let d = window?.backingScaleFactor ?? 2, size = CGSize(width: max(1, (bounds.width * d).rounded()), height: max(1, (bounds.height * d).rounded()))
        metal.contentsScale = d
        if metal.drawableSize == size && studio.density == d { return }
        metal.drawableSize = size
        studio.resized(size.width, size.height, d)
        // While the window is being resized the picture must change together with its frame.
        metal.presentsWithTransaction = true; paint(); metal.presentsWithTransaction = false
    }
    override func viewDidChangeBackingProperties() { super.viewDidChangeBackingProperties(); needsLayout = true }
    override func updateTrackingAreas() { super.updateTrackingAreas(); trackingAreas.forEach(removeTrackingArea); addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)) }
    private func place(_ e: NSEvent) -> Point { let p = convert(e.locationInWindow, from: nil), d = studio.density; return Point(p.x * d, p.y * d) }
    private func press(_ e: NSEvent) -> Press { Press(shift: e.modifierFlags.contains(.shift), option: e.modifierFlags.contains(.option), middle: e.type == .otherMouseDown) }
    override func mouseDown(with e: NSEvent) {
        window?.makeFirstResponder(self)
        if e.modifierFlags.contains(.control) { return studio.cycleReach() }
        NSEvent.isMouseCoalescingEnabled = false // strokes keep every point
        studio.pointerDown(place(e), press(e))
    }
    override func mouseUp(with e: NSEvent) { NSEvent.isMouseCoalescingEnabled = true; studio.pointerUp(place(e), press(e)) }
    override func mouseMoved(with e: NSEvent) { studio.pointerMoved(place(e), press(e)) }
    override func mouseDragged(with e: NSEvent) { studio.pointerMoved(place(e), press(e)) }
    override func mouseExited(with e: NSEvent) { studio.pointerLeft() }
    override func otherMouseDown(with e: NSEvent) { studio.pointerDown(place(e), press(e)) }
    override func otherMouseDragged(with e: NSEvent) { mouseDragged(with: e) }
    override func otherMouseUp(with e: NSEvent) { mouseUp(with: e) }
    override func rightMouseDown(with e: NSEvent) { studio.cycleReach() }
    override func magnify(with e: NSEvent) { studio.zoom(Foundation.exp(Double(e.magnification)), at: place(e)) }
    override func smartMagnify(with e: NSEvent) { if studio.fitted { studio.zoom(max(studio.density, studio.cam.s * 2) / studio.cam.s, at: place(e)) } else { studio.fit() } }
    /// Trackpads pan with two fingers; a mouse wheel zooms.
    override func scrollWheel(with e: NSEvent) {
        let d = studio.density
        if e.hasPreciseScrollingDeltas && !e.modifierFlags.contains(.command) { studio.pan(e.scrollingDeltaX * d, e.scrollingDeltaY * d) } else { let turn = Double(e.scrollingDeltaY) * (e.hasPreciseScrollingDeltas ? 0.01 : 0.1); studio.zoom(Foundation.exp(clamp(turn, -1, 1)), at: place(e)) }
    }
}
