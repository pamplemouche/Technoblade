import Foundation
import TechnoMind
import TechnoServerKit

// Serveur local de l'app mobile.
//
//   technoserver [--port 8787] [--model chemin/mind.json]

func option(_ name: String, in arguments: [String]) -> String? {
    guard let index = arguments.firstIndex(of: name), arguments.indices.contains(index + 1) else { return nil }
    return arguments[index + 1]
}

let arguments = Array(CommandLine.arguments.dropFirst())
let port = option("--port", in: arguments).flatMap(UInt16.init) ?? 8787

let mind: Mind?
do {
    if let modelPath = option("--model", in: arguments) {
        mind = try Mind.load(archiveURL: URL(fileURLWithPath: modelPath),
                             wikiURL: try TrainingData.bundledWikiURL())
    } else {
        mind = try Mind.bundled()
    }
} catch {
    FileHandle.standardError.write(Data("modèle indisponible : \(error)\n".utf8))
    mind = nil
}

let app = ServerApp(port: port, mind: mind)
let server = app.server
do {
    try server.start()
} catch {
    FileHandle.standardError.write(Data("démarrage impossible : \(error)\n".utf8))
    exit(1)
}

print("technoserver écoute sur http://127.0.0.1:\(port)")
print("  GET  /status          état du bot, du compte et de l'esprit")
print("  POST /instructions    {\"text\": \"...\"}")
print("  POST /auth/device     démarrer la connexion Microsoft")
print("  GET  /auth/device/:id sonder la connexion")
print("  GET  /realms          liste des Realms")
print("  POST /bot/start       {\"realm_id\": \"...\"} ou {\"host\": \"...\", \"port\": 25565}")
print("  GET  /events          flux SSE du journal")

signal(SIGINT) { _ in exit(0) }
RunLoop.current.run()
