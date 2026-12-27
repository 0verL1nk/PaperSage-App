import Foundation
import CryptoKit

actor DraftStore: DraftSaving {
    private let directory: URL?

    init(directory: URL? = nil) {
        self.directory = directory
    }

    private func path() throws -> String {
        let fm = FileManager.default
        var folder: URL
        if let directory {
            folder = directory
        } else {
            folder = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                appropriateFor: nil, create: true)
                .appendingPathComponent("Manuscripts", isDirectory: true)
        }
        if !fm.fileExists(atPath: folder.path) {
            try fm.createDirectory(at: folder, withIntermediateDirectories: true,
                                   attributes: [.protectionKey: FileProtectionType.complete])
        }
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try folder.setResourceValues(attributes)
        let url = folder.appendingPathComponent("notebook.sqlite")
        if fm.fileExists(atPath: url.path) {
            try fm.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        }
        return url.path
    }

    private func seal(id: UUID, name: String, version: Int64, stamp: Int64,
                      range: NSRange, data: Data) -> String {
        let parts = [id.uuidString, name, String(version), String(stamp),
                     String(range.location), String(range.length), ""]
        var hash = SHA256()
        hash.update(data: Data(parts.joined(separator: "\0").utf8))
        hash.update(data: data)
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }

    func recent() throws -> [Recent] {
        guard let cursor = ps_recent(try path()) else { throw DraftError.damaged }
        defer { ps_close(cursor) }
        var items: [Recent] = []
        var row = PSRow()
        while true {
            let result = ps_next(cursor, &row)
            if result == 0 { return items }
            guard result == 1, let key = String(validatingUTF8: row.identifier),
                  let id = UUID(uuidString: key), id.uuidString == key,
                  let name = String(validatingUTF8: row.name) else { throw DraftError.damaged }
            items.append(Recent(id: id, name: name, number: row.number, revision: row.revision,
                                date: Date(timeIntervalSince1970: Double(row.stamp) / 1000)))
        }
    }

    func load(_ item: Recent, previous: Bool = false) throws -> Draft {
        guard let cursor = ps_open(try path(), item.id.uuidString, previous ? 1 : 0)
        else { throw DraftError.damaged }
        defer { ps_close(cursor) }
        var row = PSRow()
        guard ps_next(cursor, &row) == 1, row.number == item.number,
              row.revision == item.revision - (previous ? 1 : 0),
              String(cString: row.identifier) == item.id.uuidString,
              String(cString: row.name).utf8.elementsEqual(item.name.utf8),
              row.count >= 0, row.count <= TextFile.limit, row.location >= 0, row.span >= 0
        else { throw DraftError.damaged }
        let bytes = row.count == 0 ? Data() : Data(bytes: row.bytes, count: Int(row.count))
        let range = NSRange(location: Int(row.location), length: Int(row.span))
        let expected = seal(id: item.id, name: item.name, version: row.revision, stamp: row.stamp,
                            range: range, data: bytes)
        guard expected == String(cString: row.seal) else { throw DraftError.damaged }
        let file = try TextFile(bytes: bytes)
        let draft = Draft(id: item.id, name: item.name, file: file, selection: file.checked(range),
                          base: Revision(value: row.revision, seal: expected), number: row.number)
        return previous ? draft.copy() : draft
    }

    func save(_ change: Change) async throws -> Receipt {
        let draft = change.draft
        guard draft.base.value < Int64.max, !draft.name.utf8.contains(0) else { throw DraftError.damaged }
        let version = draft.base.value + 1
        let data = try draft.file.encoded()
        let range = draft.selection ?? NSRange(location: 0, length: 0)
        let digest = seal(id: draft.id, name: draft.name, version: version, stamp: change.stamp,
                          range: range, data: data)
        let db = try path()
        let result = data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            ps_save(db, draft.id.uuidString, draft.name, draft.base.value, draft.base.seal,
                    change.stamp, Int64(range.location), Int64(range.length), digest,
                    bytes.baseAddress, Int32(data.count))
        }
        switch result {
        case Int32(PS_OK):
            // Resolve the stable shelf number once, when this UUID is first inserted.
            let number: Int64
            if let existing = draft.number {
                number = existing
            } else {
                guard let cursor = ps_open(db, draft.id.uuidString, 0) else { throw DraftError.uncertain }
                defer { ps_close(cursor) }
                var row = PSRow()
                guard ps_next(cursor, &row) == 1, row.revision == version,
                      String(cString: row.seal) == digest else { throw DraftError.uncertain }
                number = row.number
            }
            return Receipt(id: draft.id, sequence: change.sequence,
                           revision: Revision(value: version, seal: digest), number: number)
        case Int32(PS_CONFLICT): throw DraftError.conflict
        case Int32(PS_UNVERIFIED): throw DraftError.uncertain
        default: throw DraftError.write
        }
    }
}
