import Foundation

/// Stockage local du compte (jeton XSTS + jeton de rafraîchissement).
///
/// Fichier en 0600 dans `~/.technoblade/` : ces jetons donnent accès au compte
/// du joueur, ils ne doivent jamais partir dans un dépôt ni dans les logs.
public final class TokenStore {
    public let url: URL

    public init(url: URL? = nil) {
        if let url {
            self.url = url
        } else {
            let base = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".technoblade")
            self.url = base.appendingPathComponent("account.json")
        }
    }

    public func save(_ account: MicrosoftAuth.Account) throws {
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(account)
        try data.write(to: url, options: [.atomic])
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    public func load() -> MicrosoftAuth.Account? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(MicrosoftAuth.Account.self, from: data)
    }

    public func clear() {
        try? FileManager.default.removeItem(at: url)
    }

    public var isStored: Bool {
        FileManager.default.fileExists(atPath: url.path)
    }
}
