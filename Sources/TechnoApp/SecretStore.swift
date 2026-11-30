import Foundation
#if canImport(Security)
import Security
#endif

/// Stockage du jeton d'API dans le trousseau macOS (repli sur UserDefaults hors macOS).
public enum SecretStore {
    private static let service = "com.technoblade.ai"
    private static let fallbackKey = "technoblade.llm.apiKey"

    public static func save(_ value: String, account: String = "llm") {
        #if canImport(Security)
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        guard !value.isEmpty else { return }
        var attributes = query
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(attributes as CFDictionary, nil)
        #else
        UserDefaults.standard.set(value, forKey: fallbackKey)
        #endif
    }

    public static func load(account: String = "llm") -> String {
        #if canImport(Security)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let text = String(data: data, encoding: .utf8) else {
            return ""
        }
        return text
        #else
        return UserDefaults.standard.string(forKey: fallbackKey) ?? ""
        #endif
    }

    public static func delete(account: String = "llm") {
        save("", account: account)
    }
}
