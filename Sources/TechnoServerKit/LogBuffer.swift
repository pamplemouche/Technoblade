import Foundation

/// Journal partagé entre le bot et les clients (SSE), avec index de lecture pour
/// ne renvoyer que les nouveautés.
public final class LogBuffer {
    public struct Entry: Codable, Sendable, Equatable {
        public let index: Int
        public let date: Date
        public let level: String
        public let message: String
    }

    private let lock = NSLock()
    private var entries: [Entry] = []
    private let capacity: Int

    public init(capacity: Int = 500) {
        self.capacity = capacity
    }

    public func append(_ message: String, level: String = "info") {
        lock.lock()
        defer { lock.unlock() }
        let index = (entries.last?.index ?? 0) + 1
        entries.append(Entry(index: index, date: Date(), level: level, message: message))
        if entries.count > capacity {
            entries.removeFirst(entries.count - capacity)
        }
    }

    /// Entrées d'indice supérieur à `after`.
    public func since(_ after: Int) -> [Entry] {
        lock.lock()
        defer { lock.unlock() }
        return entries.filter { $0.index > after }
    }

    public var lastIndex: Int {
        lock.lock()
        defer { lock.unlock() }
        return entries.last?.index ?? 0
    }
}
