// Finds things: what is under the pointer, the main subject, people, sky, light and distance.
import Foundation
import PhotoCore

/// Something the model found, as rough numbers. `op` is how it looks as a mask.
final class Found {
    var logits: [Float], score: Double, box: Bounds, boxed = false, prompt = Prompt(), op: Op?, removing = false, named: String?
    init(logits: [Float], score: Double, box: Bounds) { self.logits = logits; self.score = score; self.box = box }
}
private func seed(_ p: Point) -> Int { min(LOGITS - 1, Int(p.y * Double(LOGITS))) * LOGITS + min(LOGITS - 1, Int(p.x * Double(LOGITS))) }
/// The value of a map `size` wide at pixel i of a mask `n` wide.
private func valueAt(_ map: [Float], _ i: Int, _ n: Int, _ size: Int) -> Float { map[Int((Double(i / n) + 0.5) / Double(n) * Double(size)) * size + Int((Double(i % n) + 0.5) / Double(n) * Double(size))] }
/// Small and sharp, like a bird on an animal's back: no backdrop, even when it is far away.
private func isSmall(_ m: Found) -> Bool { m.score > 0.9 && m.box.area < 0.1 }

extension Studio {
    // ---------- Pictures for the models ----------
    /// A part of a photo at any size. `grey` fills what is see-through, like the model expects.
    func tile(_ p: Photo, _ part: Area, _ w: Int, _ h: Int, grey: Bool = false) -> Tile {
        let l = gpu.layer(w, h)
        if grey { gpu.fill(l, RGB(repeating: 0.502)) }
        gpu.draw(p.image.texture, on: l, part: part)
        return Tile(rgba: gpu.read(l), w: w, h: h)
    }
    func fitted(_ w: Double, _ h: Double, _ longest: Double) -> (w: Int, h: Int, k: Double) { let k = min(1, longest / max(w, h)); return (max(1, round(half: w * k)), max(1, round(half: h * k)), k) }
    func pixels(_ p: Photo, _ longest: Int) -> (rgba: [UInt8], w: Int, h: Int) {
        if longest == PROXY, let have = p.proxy { return have }
        if longest == 1024, let have = p.small { return have }
        let s = fitted(p.w, p.h, Double(longest)), t = tile(p, .whole, s.w, s.h), made = (t.rgba, t.w, t.h)
        if longest == PROXY { p.proxy = made } else if longest == 1024 { p.small = made }
        return made
    }
    func whole(_ image: Picture, _ p: Photo) -> Op { Op(.bitmap) { $0.image = image; $0.box = Area(0, 0, p.w, p.h) } }

    // ---------- Under the pointer ----------
    /// Turns the model's three guesses into the one the person most likely means.
    func choose(_ g: Guesses, _ prompt: Prompt) -> Found? {
        let at = prompt.points.first.map(seed) ?? -1
        let found = zip(g.masks, g.scores).compactMap { m, score -> Found? in
            let l = cleanLogits(m, LOGITS, seed: at)
            guard let b = bounds(l, LOGITS), at < 0 || l[at] > 0 else { return nil }
            return Found(logits: l, score: score, box: b)
        }
        if found.isEmpty { return nil }
        if let q = prompt.box {
            // A box says how big the thing is, so trust the guess that fills it best.
            func fills(_ m: Found) -> Double {
                let b = m.box, w = max(0, min(q[2], b.x + b.w) - max(q[0], b.x)), h = max(0, min(q[3], b.y + b.h) - max(q[1], b.y))
                return m.score * w * h / ((q[2] - q[0]) * (q[3] - q[1]) + b.w * b.h - w * h)
            }
            return found.dropFirst().reduce(found[0]) { fills($1) > fills($0) ? $1 : $0 }
        }
        let top = found.map(\.score).max()!
        if reach == .part { return found.filter { $0.score > top - 0.25 }.min { $0.box.area < $1.box.area } }
        return found.first { $0.score == top }
    }
    /// One point often scores a detail (a face) above the thing it belongs to (the person). For whole objects, take the
    /// biggest guess and ask again with its outline as a box, which the model answers far more reliably.
    func findAt(_ point: Point, entire: Bool? = nil) async throws -> Found? {
        let prompt = Prompt(points: [point]), answer = try await brain.predict(prompt)
        if !(entire ?? (reach == .object || reach == .background)) { return choose(answer, prompt) }
        let at = seed(point), guesses = answer.masks.compactMap { m -> Bounds? in let l = cleanLogits(m, LOGITS, seed: at); return l[at] > 0 ? bounds(l, LOGITS).flatMap { $0.area < 0.9 ? $0 : nil } : nil }
        guard let first = guesses.first else { return choose(answer, prompt) }
        let b = guesses.dropFirst().reduce(first) { $1.area > $0.area ? $1 : $0 }, boxed = Prompt(points: [point], box: [b.x, b.y, b.x + b.w, b.y + b.h])
        if let m = choose(try await brain.predict(boxed), boxed) { m.boxed = true; return m }
        return choose(answer, prompt)
    }
    /// Share of a hovered area that is already masked decides between adding and removing.
    func covered(_ l: [Float]) -> Double {
        var inside = 0, masked: Float = 0
        for i in 0..<l.count where (l[i] > 0) != (reach == .background) { inside += 1; masked += coverage[i] }
        return inside > 0 ? Double(masked) / Double(inside) : 0
    }
    func quickOp(_ m: Found, _ p: Photo, outside: Bool = false) -> Op { whole(gpu.mask(toAlpha(resample(m.logits, LOGITS, 512, 512), gain: 0.8), 512, 512), p).with { $0.outside = outside } }
    /// The hover mask shows at once; a close-up pass then replaces it with a sharper one.
    func sharpen(_ op: Op, _ found: Found, _ mine: Photo) async {
        let b = found.box, pad = 0.12
        let x = max(0, ((b.x - b.w * pad) * mine.w).rounded(.down) - 8), y = max(0, ((b.y - b.h * pad) * mine.h).rounded(.down) - 8)
        let w = min(mine.w, ((b.x + b.w * (1 + pad)) * mine.w).rounded(.up) + 8) - x, h = min(mine.h, ((b.y + b.h * (1 + pad)) * mine.h).rounded(.up) + 8) - y
        let region = Area(x / mine.w, y / mine.h, w / mine.w, h / mine.h), s = fitted(w, h, Double(PROXY))
        func into(_ q: Point) -> Point { Point((q.x - region.x) / region.w, (q.y - region.y) / region.h) }
        let from = into(Point(b.x, b.y)), to = into(Point(b.x + b.w, b.y + b.h))
        let prompt = Prompt(points: found.prompt.points.map(into), box: !found.prompt.points.isEmpty && !found.boxed ? nil : [from.x, from.y, to.x, to.y])
        do {
            let alpha = try await brain.refine(tile(mine, region, 1024, 1024, grey: true), tile(mine, region, s.w, s.h), prompt, coarse: resample(found.logits, LOGITS, LOGITS, LOGITS, region))
            op.image = gpu.mask(alpha, s.w, s.h); op.box = Area(x, y, w, h)
            if photo === mine { refresh() }
        } catch { print("Kept the quick mask: \(error.localizedDescription)") }
    }

    // ---------- Light, distance and named parts ----------
    /// Keeps one answer for each photo. Jobs for the same thing wait for the first one.
    private func once<T>(_ p: Photo, _ key: String, _ have: () -> T?, _ make: @escaping () async throws -> T) async throws -> T {
        if let v = have() { return v }
        let id = "\(key) \(ObjectIdentifier(p))"
        if let running = finding[id] { try await running.value; if let v = have() { return v } }
        let job = Task { @MainActor in _ = try await make() }
        finding[id] = job
        defer { finding[id] = nil }
        try await job.value
        guard let v = have() else { throw Trouble("this part of masking could not finish") }
        return v
    }
    func depthOf(_ p: Photo) async throws -> Levels {
        try await once(p, "depth", { p.depth }) { [self] in
            let n = Brain.depthSize, map = try await brain.depth(tile(p, .whole, n, n)), s = pixels(p, PROXY)
            p.depth = try await away { Levels(values: snapped(s.rgba, s.w, s.h, map, n).map { UInt8(clamp($0) * 255) }, w: s.w, h: s.h, map: map, size: n) }
            return p.depth!
        }
    }
    func partsOf(_ p: Photo) async throws -> Parts {
        try await once(p, "parts", { p.parts }) { [self] in
            let n = Brain.partsSize
            var maps = try await brain.parts(tile(p, .whole, n, n)), region = Area.whole
            let b = bounds(maps[0].map { 0.5 - $0 }, n)
            if let b, b.w * b.h < 0.6 {
                // The model sees 256 px, so a person who fills little of the photo gets a second, closer look.
                let pad = 0.15 * max(b.w, b.h), x0 = max(0, b.x - pad), y0 = max(0, b.y - pad)
                region = Area(x0, y0, min(1, b.x + b.w + pad) - x0, min(1, b.y + b.h + pad) - y0)
                maps = try await brain.parts(tile(p, region, n, n))
            }
            p.parts = Parts(maps: maps, size: n, region: region, found: (b?.area ?? 0) > 0.002)
            return p.parts!
        }
    }
    func lightOf(_ p: Photo) -> Levels {
        if let l = p.light { return l }
        let s = pixels(p, PROXY), l = Levels(values: s.rgba.withUnsafeBufferPointer { px in (0..<s.w * s.h).map { UInt8(Double(px[$0 * 4]) * 0.2126 + Double(px[$0 * 4 + 1]) * 0.7152 + Double(px[$0 * 4 + 2]) * 0.0722) } }, w: s.w, h: s.h)
        p.light = l
        return l
    }
    /// Everything between two brightnesses, or two distances where 0 is the farthest point.
    func rangeOp(_ of: Range, _ from: Double, _ to: Double, _ soft: Double = 0.07, _ p: Photo, coarse: Bool = false) -> Op {
        let l = of == .depth ? p.depth! : lightOf(p), step = coarse ? max(1, (max(l.w, l.h) + 511) / 512) : 1, cw = (l.w + step - 1) / step, ch = (l.h + step - 1) / step
        func ease(_ t: Double) -> Double { let t = clamp(t); return t * t * (3 - 2 * t) }
        let table = (0..<256).map { i in UInt8((from <= 0 ? 1 : ease((Double(i) / 255 - from + soft) / (2 * soft))) * (to >= 1 ? 1 : ease((to + soft - Double(i) / 255) / (2 * soft))) * 255) }
        let bytes = l.values.withUnsafeBufferPointer { v in (0..<cw * ch).map { table[Int(v[min(l.h - 1, $0 / cw * step) * l.w + min(l.w - 1, $0 % cw * step)])] } }
        return whole(gpu.mask(bytes, cw, ch), p).with { $0.range = Op.Band(of: of, from: from, to: to, soft: soft) }
    }
    func rangeAt(_ q: Point, _ p: Photo, coarse: Bool) -> Op {
        let l = range == .depth ? p.depth! : lightOf(p), v = Double(l.values[min(l.h - 1, max(0, Int(q.y / p.h * Double(l.h)))) * l.w + min(l.w - 1, max(0, Int(q.x / p.w * Double(l.w))))]) / 255, half = tolerance / 240
        return rangeOp(range, max(0, v - half), min(1, v + half), 0.07, p, coarse: coarse)
    }
    func colourOp(_ q: Point, _ p: Photo, fine: Bool) -> Op {
        let s = pixels(p, fine ? PROXY : 1024), x = min(s.w - 1, max(0, Int(q.x / p.w * Double(s.w)))), y = min(s.h - 1, max(0, Int(q.y / p.h * Double(s.h))))
        return whole(gpu.mask(pickColour(s.rgba, s.w, s.h, x, y, tolerance, everywhere).map { $0 ? UInt8(255) : 0 }, s.w, s.h), p)
    }
    /// Everything farther than this is out of focus: just behind the person, or where the scene divides.
    func focus(_ p: Photo) async throws -> Double {
        let near = try await depthOf(p), who = try await partsOf(p)
        var far: [Double] = []
        if who.found {
            for i in 0..<who.maps[0].count where who.maps[0][i] <= 0.2 {
                let n = Double(who.size), x = who.region.x + (Double(i % who.size) + 0.5) / n * who.region.w, y = who.region.y + (Double(i / who.size) + 0.5) / n * who.region.h
                far.append(Double(near.values[Int(y * Double(near.h)) * near.w + Int(x * Double(near.w))]) / 255)
            }
        }
        if !far.isEmpty { return max(0.03, far.sorted()[Int(Double(far.count) * 0.06)] - 0.06) }
        // The distance that best splits near things from far ones.
        var count = [Double](repeating: 0, count: 256), low = 0.0, sum = 0.0, best = 0.0, at = 90
        for v in near.values { count[Int(v)] += 1 }
        let total = count.enumerated().reduce(0) { $0 + $1.element * Double($1.offset) }, all = Double(near.values.count)
        for i in 0..<255 {
            low += count[i]; sum += count[i] * Double(i)
            let high = all - low, gap = low > 0 && high > 0 ? sum / low - (total - sum) / high : 0, score = low * high * gap * gap
            if score > best { best = score; at = i }
        }
        return Double(at) / 255
    }
    /// Sky is the farthest area that reaches the top of the photo.
    // shortcut: an indoor wall far behind the subject counts too; needs a sky model to tell them apart.
    func skyOf(_ p: Photo) async throws -> Sky {
        if let s = p.sky { return s }
        let d = try await depthOf(p), n = d.size
        var sky = [Float](repeating: 0, count: n * n), todo: [Int] = []
        func visit(_ j: Int) { if sky[j] == 0 && d.map[j] < 0.06 { sky[j] = 1; todo.append(j) } }
        for x in 0..<n { visit(x) }
        while let i = todo.popLast() { let x = i % n; if i >= n { visit(i - n) }; if i + n < n * n { visit(i + n) }; if x > 0 { visit(i - 1) }; if x < n - 1 { visit(i + 1) } }
        let s = Sky(map: sky, size: n, share: Double(sky.reduce(0, +)) / Double(n * n))
        p.sky = s
        return s
    }
    /// Finds a part by name and returns it as a mask, or nil when the photo has none.
    func findNamed(_ name: String, _ p: Photo) async throws -> Op? {
        if name == "background" { return try await findNamed("subject", p)?.with { $0.outside = true } }
        return try await once(p, name, { p.found[name] }) { [self] in
            let made: Op? = name == "subject" ? try await findSubject(p) : name == "subjects" ? try await findSubjects(p) : try await findPart(name, p)
            p.found[name] = .some(made)
            return made
        }
    }
    private func findPart(_ name: String, _ p: Photo) async throws -> Op? {
        let map: [Float], size: Int, region: Area
        if name == "sky" { let s = try await skyOf(p); map = s.map; size = s.size; region = .whole } else {
            let who = try await partsOf(p), keys = ["hair": [1], "skin": [2, 3], "face": [3], "clothes": [4, 5], "person": [1, 2, 3, 4, 5]][name]!
            map = who.maps[0].indices.map { i in keys.reduce(0) { $0 + who.maps[$1][i] } }; size = who.size; region = who.region
        }
        if Double(map.count { $0 > 0.5 }) / Double(map.count) * region.w * region.h < (name == "sky" ? 0.015 : 0.0004) { return nil }
        let place = Area((region.x * p.w).rounded(), (region.y * p.h).rounded(), max(1, (region.w * p.w).rounded()), max(1, (region.h * p.h).rounded())), s = fitted(place.w, place.h, Double(PROXY))
        let t = tile(p, Area(place.x / p.w, place.y / p.h, place.w / p.w, place.h / p.h), s.w, s.h)
        // Turns likelihoods into a mask.
        let alpha = try await away { snapped(t.rgba, t.w, t.h, map, size).map { v -> Float in let t = clamp((v - 0.3) / 0.4); return t * t * (3 - 2 * t) } }
        return Op(.bitmap) { $0.named = name; $0.image = self.gpu.mask(alpha, s.w, s.h); $0.box = place }
    }
    func namedAt(_ q: Point, _ mine: Photo) async throws -> Found? {
        let who = try await busy("Looking for people, sky and clothes…") { try await self.partsOf(mine) }, x = (q.x - who.region.x) / who.region.w, y = (q.y - who.region.y) / who.region.h
        var name: String?
        if who.found && x >= 0 && y >= 0 && x < 1 && y < 1 {
            let i = Int(y * Double(who.size)) * who.size + Int(x * Double(who.size)), k = (0..<6).reduce(0) { who.maps[$1][i] > who.maps[$0][i] ? $1 : $0 }
            name = [nil, "hair", "skin", "face", "clothes", "clothes"][k]
        }
        if name == nil { let s = try await busy("Looking for people, sky and clothes…") { try await self.skyOf(mine) }; if s.share > 0.015 && s.map[min(s.size - 1, Int(q.y * Double(s.size))) * s.size + min(s.size - 1, Int(q.x * Double(s.size)))] > 0 { name = "sky" } }
        guard let name, let op = try await findNamed(name, mine) else { return nil }
        let f = Found(logits: [], score: 1, box: Bounds(x: 0, y: 0, w: 1, h: 1, area: 1))
        f.named = name; f.op = op; f.removing = coverage[seed(q)] > 0.5
        return f
    }

    // ---------- Subjects ----------
    private func findSubject(_ p: Photo) async throws -> Op? {
        if ai != .ready && p === photo { throw Trouble("Smart masking is still getting ready. Try again in a moment.") }
        let ticket = reading
        var seen: [Found] = []
        func look(_ point: Point, _ entire: Bool) async throws {
            let m = try await findAt(point, entire: entire), last = LOGITS - 2
            if ticket != reading { throw Trouble("The photo changed") }
            guard let m, m.box.area < 0.85, [(1, 1), (last, 1), (1, last), (last, last)].count(where: { m.logits[$0.1 * LOGITS + $0.0] > 0 }) < 3 else { return }
            m.prompt = Prompt(points: [point])
            seen.append(m)
        }
        // Photos keep their subject near the middle, so look there and take the largest thing that is not the backdrop.
        for (x, y) in [(0.5, 0.5), (0.5, 0.35), (0.5, 0.68), (0.36, 0.5), (0.64, 0.5)] { try await look(Point(x, y), true) }
        // Grass, a wall or a clear sky is often the largest thing, so a backdrop only counts when nothing else was found.
        let sky = try await skyOf(p), near = try await depthOf(p).map, size = sky.size
        func ranked() -> [(m: Found, back: Bool)] {
            seen.map { m in (m, (!isSmall(m) && isBackdrop(m.logits, LOGITS, near: near, sky: sky.map, size)) || (m.box.y > 0.4 && isGround(m.logits, LOGITS) { valueAt(near, $0, LOGITS, size) })) }
                .enumerated().sorted { a, b in a.element.1 != b.element.1 ? !a.element.1 : a.element.0.box.area != b.element.0.box.area ? a.element.0.box.area > b.element.0.box.area : a.offset < b.offset }.map { ($0.element.0, $0.element.1) }
        }
        // Only backdrop in the middle: the subject is off to a side, so look at what is nearer than its surroundings.
        if ranked().first?.back ?? true { for s in standouts(near, size, most: 6) { try await look(s, false) } }
        guard let found = ranked().first?.m else { return nil }
        let smart = quickOp(found, p).with { $0.named = "subject" }
        await sharpen(smart, found, p)
        return smart
    }
    /// Everything that stands out, not only the main thing: looks all over the photo and keeps what is no backdrop, is about
    /// as near as the main subject, and is not already part of something found.
    private func findSubjects(_ p: Photo) async throws -> Op? {
        guard let main = try await findNamed("subject", p) else { return nil }
        let ticket = reading, n = LOGITS, sky = try await skyOf(p), near = try await depthOf(p).map, size = sky.size
        let c = gpu.layer(n, n)
        gpu.draw(main.image!.texture, on: c, at: Camera(sx: Double(n) / p.w, sy: Double(n) / p.h).place(main.box))
        var taken = gpu.alpha(c).map { $0 > 0.5 }, passed = [Bool](repeating: false, count: n * n) // surroundings already looked at
        func depthIn(_ on: (Int) -> Bool) -> Double { var sum = 0.0, k = 0.0; for i in 0..<n * n where on(i) { sum += Double(valueAt(near, i, n, size)); k += 1 }; return k > 0 ? sum / k : 0 }
        let level = depthIn { taken[$0] }
        var all = [main.with { $0.named = "subject" }]
        let known = (0..<size * size).map { taken[Int((Double($0 / size) + 0.5) / Double(size) * Double(n)) * n + Int((Double($0 % size) + 0.5) / Double(size) * Double(n))] }
        let places = standouts(near, size, known: known).map { ($0, true) } + (0..<63).map { (Point((Double($0 % 9) + 0.5) / 9, (Double($0 / 9) + 0.5) / 7), false) }
        for (point, by) in places {
            let i = Int(point.y * Double(n)) * n + Int(point.x * Double(n))
            if taken[i] || valueAt(sky.map, i, n, size) > 0 || (!by && passed[i]) || (!by && Double(valueAt(near, i, n, size)) < level - 0.5) { continue } // a small thing that stands out may be farther away
            func share(_ m: Found) -> Double { var own = 0, shared = 0; for k in 0..<n * n where m.logits[k] > 0 { own += 1; if taken[k] { shared += 1 } }; return own > 0 ? Double(shared) / Double(own) : 1 }
            var m = try await findAt(point, entire: true)
            if let first = m, share(first) > 0.3 { m = try await findAt(point, entire: false) } // two things alike can come back as one, so ask for the one alone
            if ticket != reading { throw Trouble("The photo changed") }
            guard let m, m.score >= 0.8, m.box.area >= 0.002, share(m) <= 0.3 else { continue }
            if m.box.area > 0.6 || (!(by && isSmall(m)) && isBackdrop(m.logits, n, near: near, sky: sky.map, size)) || isGround(m.logits, n, { valueAt(near, $0, n, size) }) { for k in 0..<n * n where m.logits[k] > 0 { passed[k] = true }; continue }
            if !by && depthIn({ m.logits[$0] > 0 }) < level - 0.45 { continue }
            for k in 0..<n * n where m.logits[k] > 0 { taken[k] = true }
            let op = quickOp(m, p)
            m.prompt = Prompt(points: [point])
            await sharpen(op, m, p)
            all.append(op)
        }
        return all.count > 1 ? Op(.group) { $0.named = "subjects"; $0.ops = all } : main.with { $0.named = "subjects" }
    }
}
/// Enlarges a small map until its edges sit on the edges in the photo.
private func snapped(_ rgba: [UInt8], _ w: Int, _ h: Int, _ map: [Float], _ size: Int) -> [Float] {
    snapToEdges(resample(map, size, w, h), grey(rgba), w, h, max(2, round(half: Double(max(w, h)) / Double(size) * 1.5)))
}
