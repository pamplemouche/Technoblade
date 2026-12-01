import Foundation
import TechnoCore
#if canImport(SwiftUI) || canImport(SwiftUIShim)
#if canImport(SwiftUI)
import SwiftUI
#else
import SwiftUIShim
#endif

@main
@MainActor
struct TechnoBladeApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup("Technoblade") {
            ContentView()
                .environmentObject(model)
        }
        .windowToolbarStyle(.unified)
        .commands {
            CommandGroup(replacing: .newItem) {}
            CommandMenu("Agent") {
                Button("Démarrer l'autonomie") { model.startAgent() }
                    .keyboardShortcut("r", modifiers: [.command])
                Button("Arrêter l'autonomie") { model.stopAgent() }
                    .keyboardShortcut(".", modifiers: [.command])
            }
        }

        Settings {
            ModelView()
                .environmentObject(model)
                .frame(width: 560, height: 420)
        }
    }
}
#else
@main
struct TechnoBladeCLI {
    static func main() {
        let voice = TechnoVoice.bundled()
        print("Technoblade (voix locale, \(voice.corpus.lines.count) lignes) :")
        print(voice.line(for: .greeting))
        print(voice.reply(to: "Technoblade, tu vas mourir ?"))
        print("L'interface graphique nécessite macOS (SwiftUI).")
    }
}
#endif
