// Ready-made sizes. The Indian document rules were read on government websites on 28 December 2026.
// PAN, SSC, UPSC and driving licence are left out on purpose: no government page could be read to confirm them.
import Foundation

public struct ReadySize: Identifiable, Sendable {
    public var id, name: String
    public var w, h: Int
    public var mm: [Double]? = nil, head: Double? = nil, min: Int? = nil, max: Int? = nil, dpi: Int? = nil
    public var rules: String? = nil, source: String? = nil, strict = false
}
public let SIZES: [(group: String, sizes: [ReadySize])] = [
    ("Social", [
        ReadySize(id: "ig-post", name: "Instagram post, 4:5", w: 1080, h: 1350), ReadySize(id: "ig-square", name: "Instagram square", w: 1080, h: 1080), ReadySize(id: "ig-story", name: "Story, Reel or Short", w: 1080, h: 1920),
        ReadySize(id: "yt-thumb", name: "YouTube thumbnail", w: 1280, h: 720), ReadySize(id: "yt-banner", name: "YouTube banner", w: 2560, h: 1440), ReadySize(id: "x-post", name: "X post", w: 1600, h: 900),
        ReadySize(id: "li-post", name: "LinkedIn post", w: 1200, h: 627), ReadySize(id: "wa-dp", name: "WhatsApp picture", w: 640, h: 640),
    ]),
    ("Indian documents", [
        ReadySize(id: "in-passport", name: "Passport, online form", w: 630, h: 810, mm: [35, 45], head: 0.82,
                  rules: "The face must fill 80 to 85% of the photo, on a white background, looking straight ahead with a closed mouth and no glasses.", source: "passportindia.gov.in", strict: true),
        ReadySize(id: "in-oci", name: "OCI card", w: 900, h: 900, mm: [51, 51], head: 0.68, max: 200,
                  rules: "Plain light background, but not white. No border. 200 to 900 px square, up to 200 KB.", source: "ociservices.gov.in", strict: true),
        ReadySize(id: "in-visa", name: "Visa, regular", w: 1000, h: 1000, mm: [51, 51], head: 0.62, min: 10, max: 300,
                  rules: "Plain light background. Head 25 to 35 mm high in a 51 mm photo. 350 to 1000 px square, 10 to 300 KB.", source: "indianvisaonline.gov.in", strict: true),
        ReadySize(id: "in-evisa", name: "e-Visa", w: 1000, h: 1000, mm: [51, 51], head: 0.62, min: 10, max: 1000,
                  rules: "Plain light or white background, no glasses, no border. Square, 10 KB to 1 MB.", source: "indianvisaonline.gov.in", strict: true),
    ]),
    ("Printed photos, 300 dpi", [
        ReadySize(id: "print-35x45", name: "Passport print, 35 × 45 mm", w: 413, h: 531, mm: [35, 45], head: 0.75, dpi: 300, rules: "A common passport print size. Ask your passport office for its exact rules.", strict: true),
        ReadySize(id: "print-2x2", name: "Visa print, 51 × 51 mm", w: 600, h: 600, mm: [51, 51], head: 0.6, dpi: 300, rules: "OCI and visa prints: head 25 to 35 mm high, plain light background.", source: "ociservices.gov.in", strict: true),
    ]),
]
public func readySize(_ id: String?) -> ReadySize? { SIZES.lazy.flatMap(\.sizes).first { $0.id == id } }

private func whole(_ v: Double) -> Double { Double(round(half: v)) }
/// Places a crop so the head, from the top of the hair to the chin, fills `share` of its height.
/// `fits` is false when the photo has too little room around the head.
public func frameHead(_ head: Area, _ share: Double, _ ratio: Double, _ w: Double, _ h: Double) -> (crop: Area, fits: Bool) {
    var ch = head.h / share, cw = ch * ratio
    let k = min(1, w / cw, h / ch)
    cw *= k; ch *= k
    let x = min(w - cw, max(0, head.x + head.w / 2 - cw / 2)), y = min(h - ch, max(0, head.y - (ch - head.h) * 0.42))
    return (Area(whole(x), whole(y), max(1, whole(cw)), max(1, whole(ch))), k > 0.995)
}
/// Largest crop of this shape, as close to `centre` as the photo allows.
public func cropAround(_ centre: Point, _ ratio: Double, _ w: Double, _ h: Double) -> Area {
    let cw = min(w, h * ratio), ch = cw / ratio
    return Area(whole(min(w - cw, max(0, centre.x - cw / 2))), whole(min(h - ch, max(0, centre.y - ch / 2))), whole(cw), whole(ch))
}

public struct Paper: Identifiable, Sendable { public var id, name: String; public var mm: [Double] }
public let PAPERS = [Paper(id: "4x6", name: "4 × 6 in photo paper", mm: [101.6, 152.4]), Paper(id: "5x7", name: "5 × 7 in photo paper", mm: [127, 177.8]), Paper(id: "a4", name: "A4", mm: [210, 297]), Paper(id: "letter", name: "US Letter", mm: [215.9, 279.4])]
/// Places as many photos as fit on a sheet, turning the sheet when that holds more. Everything is in millimetres.
public func sheetLayout(_ photo: [Double], _ sheet: [Double], gap: Double = 2, margin: Double = 3) -> (w: Double, h: Double, spots: [Point]) {
    let tries = [(sheet[0], sheet[1]), (sheet[1], sheet[0])].map { w, h in
        let across = max(0, Int((w - 2 * margin + gap) / (photo[0] + gap))), down = max(0, Int((h - 2 * margin + gap) / (photo[1] + gap)))
        let left = (w - Double(across) * (photo[0] + gap) + gap) / 2, top = (h - Double(down) * (photo[1] + gap) + gap) / 2
        return (w: w, h: h, spots: (0..<across * down).map { Point(left + Double($0 % across) * (photo[0] + gap), top + Double($0 / across) * (photo[1] + gap)) })
    }
    return tries[1].spots.count > tries[0].spots.count ? tries[1] : tries[0]
}
