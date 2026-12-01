import Foundation
import TechnoMind

// Entraînement et interrogation du petit réseau de neurones.
//
//   technomind train [--corpus chemin] [--out chemin] [--steps N]
//   technomind ask "question"
//   technomind eval
//   technomind selftest

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("erreur : \(message)\n".utf8))
    exit(1)
}

func option(_ name: String, in arguments: [String]) -> String? {
    guard let index = arguments.firstIndex(of: name), arguments.indices.contains(index + 1) else { return nil }
    return arguments[index + 1]
}

let arguments = Array(CommandLine.arguments.dropFirst())
let command = arguments.first ?? "help"

func runTrain(_ arguments: [String]) throws {
    let corpusPath = option("--corpus", in: arguments)
    let text = try corpusPath.map { try String(contentsOfFile: $0, encoding: .utf8) } ?? TrainingData.bundledCorpus()
    let vocabulary = Vocabulary(text: text, minimum: 90)

    var config = CharLM.Config(vocabulary: vocabulary.size)
    config.context = 8
    config.embedding = 24
    config.hidden = 96
    let model = CharLM(config: config, seed: 7)

    var options = Trainer.Options()
    if let steps = option("--steps", in: arguments).flatMap(Int.init) { options.steps = steps }
    if let batch = option("--batch", in: arguments).flatMap(Int.init) { options.batchSize = batch }
    if let rate = option("--rate", in: arguments).flatMap(Float.init) { options.learningRate = rate }
    options.logEvery = 250

    print("Entraînement : \(vocabulary.size) symboles, \(model.parameterCount) paramètres, \(text.count) caractères")
    let report = try Trainer.train(model: model, vocabulary: vocabulary, text: text, options: options) { print("  " + $0) }
    print("Terminé : \(report.summary)")

    // Par défaut, on écrase le modèle **source** que l'app embarque : sans cela,
    // un `technomind train` sans `--out` laissait l'ancien modèle en place.
    // (`Bundle.module` pointe vers une copie dans .build, pas vers le dépôt.)
    let sourceRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
    let sourceModel = sourceRoot.appendingPathComponent("Sources/TechnoMind/Resources/mind.json")
    let defaultOutput = FileManager.default.fileExists(atPath: sourceModel.deletingLastPathComponent().path)
        ? sourceModel.path
        : "mind.json"
    let outputPath = option("--out", in: arguments) ?? defaultOutput
    let mind = Mind(vocabulary: vocabulary, model: model, knowledge: try BM25Index.bundled())
    try mind.save(to: URL(fileURLWithPath: outputPath))
    print("Modèle écrit dans \(outputPath)")
}

func loadMind(_ arguments: [String]) throws -> Mind {
    guard let path = option("--model", in: arguments) else { return try Mind.bundled() }
    return try Mind.load(archiveURL: URL(fileURLWithPath: path), wikiURL: try TrainingData.bundledWikiURL())
}

func runAsk(_ arguments: [String]) throws {
    let question = arguments.dropFirst().filter { !$0.hasPrefix("--") }.joined(separator: " ")
    guard !question.isEmpty else { fail("usage : technomind ask \"question\"") }
    let mind = try loadMind(arguments)
    let answer = mind.reply(to: question)
    print("Question : \(question)")
    print("Source   : \(answer.source.rawValue)")
    if !answer.citations.isEmpty { print("Wiki     : \(answer.citations.joined(separator: ", "))") }
    print("Réponse  : \(answer.text)")
}

func runEval(_ arguments: [String]) throws {
    let mind = try loadMind(arguments)
    let questions = [
        "Comment on fabrique une pioche en pierre ?",
        "À quelle couche trouve-t-on le diamant ?",
        "Comment rejoindre un Realm ?",
        "Combien de blocs un piston pousse-t-il ?",
        "Comment se reproduisent les vaches ?",
        "Quelle est la recette du coffre de l'End ?",
        "Comment vaincre le dragon de l'End ?"
    ]
    var grounded = 0
    for question in questions {
        let answer = mind.reply(to: question)
        if answer.source == .knowledge { grounded += 1 }
        print("[\(answer.source.rawValue)] \(question)")
        print("   → \(answer.text)")
    }
    print("\n\(grounded)/\(questions.count) réponses ancrées dans le wiki")
}

func runSelftest() throws {
    let text = try TrainingData.bundledCorpus()
    let vocabulary = Vocabulary(text: text, minimum: 90)
    var config = CharLM.Config(vocabulary: vocabulary.size)
    config.context = 8
    config.embedding = 16
    config.hidden = 48
    let model = CharLM(config: config, seed: 3)

    var options = Trainer.Options()
    options.steps = 400
    options.batchSize = 32
    options.logEvery = 0
    let report = try Trainer.train(model: model, vocabulary: vocabulary, text: text, options: options)
    guard report.finalLoss < report.initialLoss * 0.85 else {
        fail("la perte ne baisse pas assez (\(report.initialLoss) → \(report.finalLoss))")
    }
    print("auto-test : perte \(String(format: "%.2f", report.initialLoss)) → \(String(format: "%.2f", report.finalLoss)) ✓")

    let index = try BM25Index.bundled()
    let hits = index.search("pioche en diamant obsidienne")
    guard let first = hits.first, first.chunk.title.contains("diamant") else {
        fail("recherche BM25 incorrecte : \(hits.first?.chunk.title ?? "aucun")")
    }
    print("auto-test : BM25 trouve « \(first.chunk.title) » ✓")

    let mind = Mind(vocabulary: vocabulary, model: model, knowledge: index)
    let answer = mind.reply(to: "À quelle couche trouve-t-on le diamant ?")
    guard answer.source == .knowledge, answer.text.lowercased().contains("diamant") else {
        fail("réponse non ancrée : \(answer.text)")
    }
    print("auto-test : réponse ancrée ✓ — \(answer.text.prefix(90))…")
}

do {
    switch command {
    case "train": try runTrain(arguments)
    case "ask": try runAsk(arguments)
    case "eval": try runEval(arguments)
    case "selftest": try runSelftest()
    default:
        print("""
        technomind — réseau de neurones et base de connaissances Minecraft

          technomind train [--corpus f] [--out f] [--steps N] [--batch N] [--rate R]
          technomind ask "question" [--model f]
          technomind eval [--model f]
          technomind selftest
        """)
    }
} catch {
    fail("\(error)")
}
