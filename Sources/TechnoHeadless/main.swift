import Foundation
import TechnoCore

/// Exécutable en ligne de commande : discussion, démonstration et jeu autonome sans interface.
struct Headless {
    static func main() {
        let arguments = Array(CommandLine.arguments.dropFirst())

        if arguments.contains("--help") || arguments.contains("-h") {
            print(usage)
            return
        }
        if arguments.contains("--demo") {
            demo()
            return
        }
        if let target = value("--connect", in: arguments) {
            play(target: target, arguments: arguments)
            return
        }
        if let message = value("--chat", in: arguments) {
            let voice = TechnoVoice.bundled()
            print(voice.reply(to: message))
            return
        }
        print("Technoblade — hommage de fan (voix locale, \(TechnoVoice.bundled().corpus.lines.count) lignes).")
        print(usage)
    }

    static let usage = """
    Utilisation : technoblade [option]

      --demo                        Affiche un échantillon de répliques
      --chat "texte"                Répond à un message avec la voix locale
      --connect hôte:port           Rejoint un serveur Minecraft et joue en autonomie
          --username Nom            Pseudo du bot (défaut : Technoblade)
          --mc-version 1.21.1       Version du protocole (1.21.4, 1.21.1, 1.20.4)
          --seconds 30              Durée de la session autonome
          --say "texte"             Message envoyé dans le chat du serveur au démarrage
      --help                        Affiche cette aide
    """

    static func value(_ flag: String, in arguments: [String]) -> String? {
        guard let index = arguments.firstIndex(of: flag), index + 1 < arguments.count else { return nil }
        return arguments[index + 1]
    }

    static func demo() {
        let voice = TechnoVoice.bundled()
        let persona = (try? TechnoPersona.bundled()) ?? .fallback
        print("Persona : \(persona.displayName) — \(persona.tagline)")
        print("Corpus : \(voice.corpus.lines.count) lignes (\(voice.corpus.source))")
        print("")
        let questions = [
            "Salut Technoblade !",
            "Tu vas mourir un jour ?",
            "On farme des patates ?",
            "C'est quoi ton plan ?",
            "Tu m'aides à miner du diamant ?",
        ]
        for question in questions {
            print("Vous      : \(question)")
            print("Technoblade : \(voice.reply(to: question))")
        }
    }

    static func play(target: String, arguments: [String]) {
        let parts = target.split(separator: ":")
        let host = parts.first.map(String.init) ?? "127.0.0.1"
        let port = parts.count > 1 ? (UInt16(parts[1]) ?? 25565) : 25565
        let username = value("--username", in: arguments) ?? "Technoblade"
        let version = value("--mc-version", in: arguments) ?? "1.21.1"
        let seconds = Double(value("--seconds", in: arguments) ?? "30") ?? 30
        let greeting = value("--say", in: arguments)
        let profile = ProtocolProfile.profile(forMinecraft: version) ?? .v1_21_1

        let semaphore = DispatchSemaphore(value: 0)
        Task {
            defer { semaphore.signal() }
            let client = MinecraftClient(host: host, port: port, username: username, profile: profile)
            let backend = NativeBackend(client: client)
            let voice = TechnoVoice.bundled()
            let persona = (try? TechnoPersona.bundled()) ?? .fallback
            let chat = ChatEngine(persona: persona, voice: voice)

            do {
                try await backend.connect()
            } catch {
                print("Connexion impossible : \(error)")
                return
            }
            print("Connecté à \(host):\(port) en \(profile.minecraftVersion).")

            var configuration = AgentRuntime.Configuration()
            configuration.tickInterval = 2
            let runtime = AgentRuntime(backend: backend,
                                       brain: AgentBrain(),
                                       voice: voice,
                                       chat: chat,
                                       configuration: configuration)
            await runtime.start()
            if let greeting { await backend.say(greeting) }

            try? await Task.sleep(nanoseconds: UInt64(max(1, seconds) * 1_000_000_000))
            await runtime.stop()

            let entries = await runtime.entries()
            print("")
            print("— Journal —")
            for entry in entries.suffix(60) {
                print("[\(entry.kind.rawValue)] \(entry.text)")
            }
            await backend.disconnect()
        }
        semaphore.wait()
    }
}

Headless.main()
