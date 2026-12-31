// What an edited photo is made of. Every edit is a small description, so undo is instant and nothing harms the original.
import Foundation
import PhotoCore

let MOST = 8192, PROXY = 2048, LOGITS = 256

/// One step of a mask: a stroke, a gradient, something the model found.
final class Op {
    enum Kind: String { case invert, bitmap, patch, find, range, lamp, stroke, path, shape, text, linear, radial, ray, group }
    enum Mode: String { case add, sub, and }
    struct Band: Equatable { var of = Range.light, from = 0.0, to = 1.0, soft = 0.07 }
    let kind: Kind
    var mode = Mode.add
    var image: Picture?, hole: Picture? // the close-up pass swaps the image inside an op for a sharper one
    var box = Area(0, 0, 1, 1), outside = false, named: String?, range: Band?
    var a = Point(0, 0), b = Point(0, 0), pts: [Point] = [], r = 10.0, soft = 0.3, strength = 1.0
    var shape = "rect", text = "", stacked = false, near = 0.6
    var ops: [Op] = [], soften = 0.0, grow = 0.0
    init(_ kind: Kind, mode: Mode = .add, _ set: (Op) -> Void = { _ in }) { self.kind = kind; self.mode = mode; set(self) }
    func with(_ set: (Op) -> Void) -> Op {
        let o = Op(kind, mode: mode)
        o.image = image; o.hole = hole; o.box = box; o.outside = outside; o.named = named; o.range = range; o.a = a; o.b = b; o.pts = pts; o.r = r; o.soft = soft; o.strength = strength
        o.shape = shape; o.text = text; o.stacked = stacked; o.near = near; o.ops = ops; o.soften = soften; o.grow = grow
        set(o)
        return o
    }
    /// What the mask cache compares. It holds the picture itself, because that one may be swapped.
    var identity: [AnyObject] { kind == .group ? [self] + ops.flatMap(\.identity) : [image ?? self] }
}

/// An area with its own light, colours and pictures. The first mask of a document is the whole photo.
final class Mask {
    var ops: [Op] = [], tone = Tone(), soften = 0.0, grow = 0.0
    var picture: Picture?, pictureAmount = 100.0, blend = "screen", inBox = false
    var layer: String? // "front" for stickers and text, "effect" for fog, blur and dark corners
    init(_ set: (Mask) -> Void = { _ in }) { set(self) }
    func with(_ set: (Mask) -> Void) -> Mask {
        let m = Mask()
        m.ops = ops; m.tone = tone; m.soften = soften; m.grow = grow; m.picture = picture; m.pictureAmount = pictureAmount; m.blend = blend; m.inBox = inBox; m.layer = layer
        set(m)
        return m
    }
    var hasLook: Bool { tone.changesColour || tone.changesDetail || tone.blur != 0 || tone.bokeh != 0 || tone.solid != 0 || (picture != nil && pictureAmount != 0) }
}
final class Heal { let image: Picture, box: Area, object: Bool; init(_ image: Picture, _ box: Area, object: Bool = false) { self.image = image; self.box = box; self.object = object } }

struct Back: Equatable {
    var colour = "#f4f4f2", colour2 = "#8fa9bd", amount = 35.0, picture: Picture?, shadow = 0.0, clean = true
    static func == (a: Back, b: Back) -> Bool { a.colour == b.colour && a.colour2 == b.colour2 && a.amount == b.amount && a.picture === b.picture && a.shadow == b.shadow && a.clean == b.clean }
}
struct OutSize: Equatable { var id: String?; var w: Int, h: Int }

/// Masks and healed spots live in photo pixels. The crop lives in frame pixels: the photo after straightening and turning.
final class Doc {
    var masks = [Mask(), Mask()], active = 0, crop: Area?, longest: Int?, size: OutSize?, heals: [Heal] = [], level = Level(), back = Back()
    init(_ set: (Doc) -> Void = { _ in }) { set(self) }
    func with(_ set: (Doc) -> Void) -> Doc {
        let d = Doc()
        d.masks = masks; d.active = active; d.crop = crop; d.longest = longest; d.size = size; d.heals = heals; d.level = level; d.back = back
        set(d)
        return d
    }
}
func same(_ a: [some AnyObject], _ b: [some AnyObject]) -> Bool { a.count == b.count && zip(a, b).allSatisfy { ($0 as AnyObject) === ($1 as AnyObject) } }

final class Photo {
    let image: Picture, w: Double, h: Double, file: String, name: String, isPNG: Bool, source: Data
    var exported: Doc?, kept = false, recovered = false
    // Worked out on first use and then kept.
    var small: (rgba: [UInt8], w: Int, h: Int)?, proxy: (rgba: [UInt8], w: Int, h: Int)?, light: Levels?, depth: Levels?, sky: Sky?, parts: Parts?, found: [String: Op?] = [:], haze: (map: Picture, air: SIMD4<Float>)?
    init(image: Picture, file: String, source: Data) {
        self.image = image; w = Double(image.w); h = Double(image.h); self.file = file; self.source = source
        let url = URL(filePath: file)
        name = url.deletingPathExtension().lastPathComponent.isEmpty ? "photo" : url.deletingPathExtension().lastPathComponent
        let kind = url.pathExtension.lowercased()
        isPNG = ["png", "gif", "bmp", "svg", "tif", "tiff", "avif"].contains(kind)
    }
}
/// Brightness or nearness of every part of a photo. `map` is the small square map the depth model made.
struct Levels { var values: [UInt8], w: Int, h: Int, map: [Float] = [], size = 0 }
struct Sky { var map: [Float], size: Int, share: Double }
struct Parts { var maps: [[Float]], size: Int, region: Area, found: Bool }

enum Mode: String, CaseIterable { case mask = "Mask", crop = "Crop", resize = "Resize", compress = "Compress" }
enum Result: String, CaseIterable { case overlay, photo, cutout, colour, gradient, picture, blur, mask; var title: String { rawValue.capitalized } }
enum Reach: String, CaseIterable { case auto = "Auto", part = "Part", object = "Object", background = "Background", named = "By name" }
enum Range: String, CaseIterable { case colour, light, depth; var title: String { ["Colour", "Light", "Distance"][Range.allCases.firstIndex(of: self)!] } }
enum Format: String, CaseIterable { case jpeg, heic, png; var title: String { rawValue.uppercased() }; var type: String { ["public.jpeg", "public.heic", "public.png"][Format.allCases.firstIndex(of: self)!] }; var ext: String { self == .jpeg ? "jpg" : rawValue } }
enum Tool: String, CaseIterable {
    case move, smart, brush, lasso, shape, colour, linear, radial, ray, lamp, text, edges, heal, erase
    var title: String { switch self { case .lamp: "Light"; case .edges: "Hair"; default: rawValue.capitalized } }
    var key: Character { switch self { case .move: "m"; case .smart: "v"; case .brush: "b"; case .lasso: "l"; case .shape: "r"; case .colour: "c"; case .linear: "g"; case .radial: "o"; case .ray: "y"; case .lamp: "i"; case .text: "t"; case .edges: "h"; case .heal: "j"; case .erase: "x" } }
    var icon: String { switch self {
        case .move: "arrow.up.and.down.and.arrow.left.and.right"; case .smart: "cursorarrow.rays"; case .brush: "paintbrush.pointed"; case .lasso: "lasso"; case .shape: "square.on.circle"; case .colour: "drop"; case .linear: "square.tophalf.filled"
        case .radial: "circle.dashed"; case .ray: "rays"; case .lamp: "lightbulb"; case .text: "textformat"; case .edges: "scribble.variable"; case .heal: "bandage"; case .erase: "eraser" } }
    var help: String { switch self { case .move: "Move around the photo"; case .lamp: "Movable light"; case .edges: "Hair and soft edges"; case .heal: "Heal spots"; case .erase: "Erase an object"; default: title } }
    var hint: String { switch self {
        case .move: "Drag to move around. Scroll or pinch to zoom. Nothing gets masked."
        case .smart: "Hover to preview, click to mask, drag a box around tricky things. Right-click changes what gets picked."
        case .brush: "Paint to mask. Hold Option to remove. [ and ] change the size."
        case .lasso: "Draw around an area to mask it. Hold Option to remove."
        case .shape: "Drag a shape, then move its handles. Shift keeps it even, Option removes."
        case .colour: "Hover to preview what matches in colour, light or distance, then click to mask it."
        case .linear: "Drag from full effect to none. Move the handles afterwards."
        case .radial: "Drag outwards from the centre. Move the handles afterwards."
        case .ray: "Drag from the light source along the beam. Add as many as you like."
        case .text: "Drag a box for the text, then type it below."
        case .lamp: "Press anywhere to switch on a light, then drag it around. Its brightness and warmth are on the right."
        case .edges: "Brush over hair, fur or soft edges of a mask to find every strand."
        case .heal: "Brush over a spot, wire or scratch to remove it."
        case .erase: "Click a thing to make it disappear, or draw around it. Include its shadow. Plain backgrounds work best." } }
    var isBrush: Bool { [.brush, .edges, .heal].contains(self) }
    var finds: Bool { self == .smart || self == .erase } // shows what is under the pointer
    var kind: Op.Kind? { [.shape, .text, .linear, .radial, .ray, .lamp].contains(self) ? Op.Kind(rawValue: rawValue) : nil } // drawn from a to b, and movable afterwards
}
let NAMES = ["subject", "subjects", "background", "person", "face", "hair", "skin", "clothes", "sky"]
