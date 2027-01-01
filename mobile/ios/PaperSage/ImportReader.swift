import Foundation

actor ImportReader {
    func read(_ url: URL) throws -> Draft {
        try Self.withAccess(to: url) {
            let name = url.lastPathComponent
            guard ["tex", "txt"].contains(url.pathExtension.lowercased()) else {
                throw DraftError.unsupported
            }
            var coordinationError: NSError?
            var result: Result<TextFile, Error>?
            NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges,
                                            error: &coordinationError) { local in
                result = Result { try Self.readFile(local) }
            }
            guard coordinationError == nil, let result else { throw DraftError.unavailable }
            // The original name is display metadata. Only value types leave this scope.
            return Draft(name: name, file: try result.get())
        }
    }

    static func withAccess<T>(to url: URL,
                              start: (URL) -> Bool = { $0.startAccessingSecurityScopedResource() },
                              stop: (URL) -> Void = { $0.stopAccessingSecurityScopedResource() },
                              read: () throws -> T) throws -> T {
        guard start(url) else { throw DraftError.unavailable }
        defer { stop(url) }
        return try read()
    }

    static func readFile(_ url: URL) throws -> TextFile {
        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard info.isRegularFile == true else { throw DraftError.unsupported }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        return try bounded(size: info.fileSize) { try handle.read(upToCount: $0) }
    }

    static func bounded(size: Int?, next: (Int) throws -> Data?) throws -> TextFile {
        if let size, size > TextFile.limit { throw DraftError.tooLarge }
        var bytes = Data()
        while bytes.count <= TextFile.limit {
            let capacity = min(64 * 1024, TextFile.limit + 1 - bytes.count)
            guard let piece = try next(capacity), !piece.isEmpty else { break }
            guard piece.count <= capacity else { throw DraftError.tooLarge }
            bytes.append(piece)
        }
        guard bytes.count <= TextFile.limit else { throw DraftError.tooLarge }
        if let size, size != bytes.count { throw DraftError.unavailable }
        return try TextFile(bytes: bytes)
    }
}
