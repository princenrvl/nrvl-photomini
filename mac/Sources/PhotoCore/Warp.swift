// Straighten, perspective, turns and flips. Matrices are 3 x 3, row by row, and map photo pixels to framed pixels.
import Foundation

public struct Matrix: Equatable, Sendable {
    public var m: [Double]
    public init(_ m: [Double]) { self.m = m }
    public static let identity = Matrix([1, 0, 0, 0, 1, 0, 0, 0, 1])
    public static func shift(_ x: Double, _ y: Double) -> Matrix { Matrix([1, 0, x, 0, 1, y, 0, 0, 1]) }
    public static func scale(_ x: Double, _ y: Double) -> Matrix { Matrix([x, 0, 0, 0, y, 0, 0, 0, 1]) }
    public static func * (a: Matrix, b: Matrix) -> Matrix {
        Matrix([0, 3, 6].flatMap { r in (0..<3).map { c in a.m[r] * b.m[c] + a.m[r + 1] * b.m[c + 3] + a.m[r + 2] * b.m[c + 6] } })
    }
    public func depth(_ p: Point) -> Double { m[6] * p.x + m[7] * p.y + m[8] }
    public func apply(_ p: Point) -> Point { let d = depth(p); return Point((m[0] * p.x + m[1] * p.y + m[2]) / d, (m[3] * p.x + m[4] * p.y + m[5]) / d) }
    public var inverse: Matrix {
        let (a, b, c, d, e, f, g, h, i) = (m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8])
        let A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, k = 1 / (a * A + b * B + c * C)
        return Matrix([A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map { $0 * k })
    }
}

public struct Level: Equatable, Codable, Sendable {
    public var angle = 0.0, vertical = 0.0, horizontal = 0.0, turn = 0, flip = false
    public init(angle: Double = 0, vertical: Double = 0, horizontal: Double = 0, turn: Int = 0, flip: Bool = false) { self.angle = angle; self.vertical = vertical; self.horizontal = horizontal; self.turn = turn; self.flip = flip }
    public var isFlat: Bool { angle == 0 && vertical == 0 && horizontal == 0 && turn % 4 == 0 && !flip }
    public func frame(_ w: Double, _ h: Double) -> (w: Double, h: Double) { turn % 2 == 1 ? (h, w) : (w, h) }

    /// Photo to frame, enlarged just enough that no empty corner shows.
    public func matrix(_ w: Double, _ h: Double) -> Matrix {
        if isFlat { return .identity }
        let F = frame(w, h), a = (angle + 90 * Double(turn)) * .pi / 180, long = max(w, h)
        let lean = Matrix([1, 0, 0, 0, 1, 0, horizontal / 100 * 0.8 / long, vertical / 100 * 0.8 / long, 1])
        let turned = Matrix([cos(a), -sin(a), 0, sin(a), cos(a), 0, 0, 0, 1]) * (.scale(flip ? -1 : 1, 1) * (lean * .shift(-w / 2, -h / 2)))
        func zoomed(_ k: Double) -> Matrix { .shift(F.w / 2, F.h / 2) * (.scale(k, k) * turned) }
        func covers(_ k: Double) -> Bool {
            let back = zoomed(k).inverse
            return [Point(0, 0), Point(F.w, 0), Point(0, F.h), Point(F.w, F.h)].allSatisfy { c in
                let p = back.apply(c)
                return back.depth(c) > 0 && p.x > -0.01 && p.y > -0.01 && p.x < w + 0.01 && p.y < h + 0.01
            }
        }
        if covers(1) { return zoomed(1) }
        var low = 1.0, high = 8.0
        for _ in 0..<30 { let mid = (low + high) / 2; if covers(mid) { high = mid } else { low = mid } }
        return zoomed(high)
    }
}
