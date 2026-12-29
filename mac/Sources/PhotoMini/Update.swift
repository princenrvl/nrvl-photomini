// Updates. Nothing downloads until the person has seen the notes and asked for it.
import AppKit
import CryptoKit
import PhotoCore

struct News { var version: String, notes: [(version: String, lines: [String])], zip: URL?, sum: URL?; var progress: Double? }
private let RELEASES = URL(string: "https://github.com/princenrvl/nrvl-photomini/releases/latest")!, LIST = URL(string: "https://api.github.com/repos/princenrvl/nrvl-photomini/releases?per_page=20")!

var appVersion: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0" }
/// Test builds have their own name, so they never offer to replace themselves with the public app.
var isPublic: Bool { Bundle.main.bundleIdentifier == "com.nrvllabs.photomini" }
func isNewer(_ a: String, than b: String) -> Bool { a.compare(b, options: .numeric) == .orderedDescending }
/// Reads the list of releases. Notes come from the internet, so only their plain words are kept.
func readNews(_ data: Data, now: String) -> News? {
    struct Release: Decodable { struct Asset: Decodable { var name: String, browser_download_url: URL }; var tag_name: String, body: String?, draft, prerelease: Bool, assets: [Asset] }
    func version(_ r: Release) -> String { String(r.tag_name.drop { $0 == "v" }) }
    let all = ((try? JSONDecoder().decode([Release].self, from: data)) ?? []).filter { !$0.draft && !$0.prerelease && isNewer(version($0), than: now) }.sorted { isNewer(version($0), than: version($1)) }
    guard let first = all.first else { return nil }
    #if arch(arm64)
    let chip = "arm64"
    #else
    let chip = "x64"
    #endif
    let notes = all.map { r -> (String, [String]) in
        let lines = (r.body ?? "").split(whereSeparator: \.isNewline).map(String.init).filter { !$0.hasPrefix("#") }.map { $0.replacing(#/^[-*]\s+/#, with: "").replacing(#/[*_`]/#, with: "").trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return (version(r), lines.isEmpty ? ["Fixes and improvements."] : lines)
    }
    return News(version: version(first), notes: notes, zip: first.assets.first { $0.name.hasSuffix("mac-\(chip).zip") }?.browser_download_url, sum: first.assets.first { $0.name == "latest-mac.yml" }?.browser_download_url)
}
/// The SHA-512 that the release lists for a file.
func checksum(_ yml: String, _ name: String) -> String? {
    let lines = yml.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
    guard let i = lines.firstIndex(of: "- url: \(name)") else { return nil }
    return lines[(i + 1)...].prefix { !$0.hasPrefix("- url:") }.first { $0.hasPrefix("sha512:") }.map { String($0.dropFirst(7)).trimmingCharacters(in: .whitespaces) }
}
extension Studio {
    /// A dropped connection is tried again after a moment.
    private func online<T>(_ work: () async throws -> T) async throws -> T {
        for wait in [1, 3] { do { return try await work() } catch is URLError { try await Task.sleep(for: .seconds(wait)) } }
        return try await work()
    }
    private func fetch(_ url: URL) async throws -> Data {
        let (data, answer) = try await URLSession.shared.data(for: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
        guard (answer as? HTTPURLResponse)?.statusCode == 200 else { throw Trouble("GitHub did not answer as expected. Try again later.") }
        return data
    }
    func checkForUpdate(asked: Bool) async {
        func tell(_ title: String, _ text: String) { if asked { let a = NSAlert(); a.messageText = title; a.informativeText = text; a.runModal() } }
        guard isPublic else { return tell("Could not check for updates", "Updates only work in the public version.") }
        do {
            let data = try await online { try await self.fetch(LIST) }
            guard let n = readNews(data, now: appVersion) else { return tell("PhotoMini is up to date", "Version \(appVersion)") }
            news = n
            say("PhotoMini \(n.version) is available.", "See what’s new") { [self] in popup = .news }
        } catch { tell("Could not check for updates", error is URLError ? "PhotoMini could not reach GitHub. Check your internet connection, then try again." : error.localizedDescription) }
    }
    func installUpdate() async {
        guard let n = news, n.progress == nil else { return }
        news?.progress = 0
        do {
            guard let zip = n.zip, let sum = n.sum else { throw Trouble("this release has no Mac download") }
            let bundle = Bundle.main.bundleURL, files = FileManager.default
            guard files.isWritableFile(atPath: bundle.deletingLastPathComponent().path), !bundle.path.contains("/AppTranslocation/"), !bundle.path.hasPrefix("/Volumes/") else { throw Trouble("Move PhotoMini to Applications first") }
            let wanted = checksum(String(decoding: try await online { try await self.fetch(sum) }, as: UTF8.self), zip.lastPathComponent)
            let (file, _) = try await online { try await URLSession.shared.download(from: zip, delegate: Watcher { p in Task { @MainActor in self.news?.progress = p } }) }
            let dir = files.temporaryDirectory.appending(path: "photomini-\(UUID().uuidString)"), fresh = dir.appending(path: "PhotoMini.app")
            try files.createDirectory(at: dir, withIntermediateDirectories: true)
            try await away {
                guard let wanted, Data(SHA512.hash(data: try Data(contentsOf: file, options: .mappedIfSafe))).base64EncodedString() == wanted else { throw Trouble("the download does not match the release") }
                try launch("/usr/bin/ditto", ["-x", "-k", file.path, dir.path])
                try launch("/usr/bin/codesign", ["--verify", "--deep", fresh.path])
            }
            if dirty && !ask.discard() { news?.progress = nil; return } // asked after the download, because editing goes on during it
            // The app swaps its own bundle once it has quit.
            let p = Process()
            p.executableURL = URL(filePath: "/bin/sh")
            p.arguments = ["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; mv \"$2\" \"$4/old.app\" && { mv \"$3\" \"$2\" || mv \"$4/old.app\" \"$2\"; }; open \"$2\"", "sh", String(ProcessInfo.processInfo.processIdentifier), bundle.path, fresh.path, dir.path]
            try p.run()
            photo?.exported = doc
            NSApp.terminate(nil)
        } catch {
            news?.progress = nil
            NSWorkspace.shared.open(RELEASES)
            say("The update could not install itself, so the download page is open in your browser.")
        }
    }
}
private func launch(_ tool: String, _ words: [String]) throws { let p = Process(); p.executableURL = URL(filePath: tool); p.arguments = words; try p.run(); p.waitUntilExit(); guard p.terminationStatus == 0 else { throw Trouble("the download could not be opened") } }
private final class Watcher: NSObject, URLSessionDownloadDelegate {
    let told: @Sendable (Double) -> Void
    init(_ told: @escaping @Sendable (Double) -> Void) { self.told = told }
    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didWriteData: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) { if totalBytesExpectedToWrite > 0 { told(Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)) } }
    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo: URL) {}
}
