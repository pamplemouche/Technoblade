import XCTest
@testable import TechnoMind

final class CharLMTests: XCTestCase {
    private func tinyModel() -> CharLM {
        var config = CharLM.Config(vocabulary: 12, context: 4, embedding: 4, hidden: 6)
        config.vocabulary = 12
        return CharLM(config: config, seed: 42)
    }

    private func tinyBatch() -> [(context: [Int], target: Int)] {
        [
            ([1, 2, 3, 4], 5),
            ([2, 3, 4, 5], 6),
            ([3, 4, 5, 6], 7)
        ]
    }

    func testSoftmaxSumsToOne() {
        var probabilities = [Float](repeating: 0, count: 5)
        FloatMath.softmax([1, 2, 3, 4, 5], into: &probabilities)
        XCTAssertEqual(probabilities.reduce(0, +), 1, accuracy: 1e-5)
        XCTAssertGreaterThan(probabilities[4], probabilities[0])
    }

    func testGradientMatchesFiniteDifference() {
        let model = tinyModel()
        let batch = tinyBatch()
        let analytic = model.gradients(batch: batch)
        let epsilon: Float = 1e-2

        // Quelques coordonnées de chaque matrice suffisent à détecter une erreur
        // de rétropropagation ; un contrôle exhaustif serait inutilement lent.
        for index in stride(from: 0, to: model.weightsOut.count, by: 11) {
            let original = model.weightsOut[index]
            model.weightsOut[index] = original + epsilon
            let up = model.loss(batch: batch)
            model.weightsOut[index] = original - epsilon
            let down = model.loss(batch: batch)
            model.weightsOut[index] = original
            let numeric = (up - down) / (2 * epsilon)
            let expected = analytic.weightsOut[index]
            XCTAssertEqual(numeric, expected, accuracy: max(2e-3, abs(expected) * 0.15),
                           "gradient weightsOut[\(index)]")
        }

        for index in stride(from: 0, to: model.embeddings.count, by: 5) {
            let original = model.embeddings[index]
            model.embeddings[index] = original + epsilon
            let up = model.loss(batch: batch)
            model.embeddings[index] = original - epsilon
            let down = model.loss(batch: batch)
            model.embeddings[index] = original
            let numeric = (up - down) / (2 * epsilon)
            let expected = analytic.embeddings[index]
            XCTAssertEqual(numeric, expected, accuracy: max(2e-3, abs(expected) * 0.15),
                           "gradient embeddings[\(index)]")
        }
    }

    func testTrainingReducesLoss() throws {
        let text = String(repeating: "le chat mange la patate et le blé. ", count: 40)
        let vocabulary = Vocabulary(text: text, minimum: 30)
        var config = CharLM.Config(vocabulary: vocabulary.size, context: 6, embedding: 8, hidden: 24)
        config.vocabulary = vocabulary.size
        let model = CharLM(config: config, seed: 5)

        var options = Trainer.Options()
        options.steps = 200
        options.batchSize = 16
        options.logEvery = 0
        let report = try Trainer.train(model: model, vocabulary: vocabulary, text: text, options: options)

        XCTAssertLessThan(report.finalLoss, report.initialLoss, "la perte doit baisser")
        XCTAssertLessThan(report.finalLoss, report.initialLoss * 0.6, "baisse attendue d'au moins 40 %")
    }

    func testCheckpointRoundTrip() {
        let model = tinyModel()
        let checkpoint = model.checkpoint()
        let restored = CharLM(checkpoint: checkpoint)
        let context = [1, 2, 3, 4]
        XCTAssertEqual(model.probabilities(context: context), restored.probabilities(context: context))
        XCTAssertEqual(restored.config, model.config)
    }

    func testSamplingIsDeterministic() {
        let first = tinyModel().sample(context: [1, 2, 3, 4], count: 10, temperature: 0.8, topK: 4)
        let second = tinyModel().sample(context: [1, 2, 3, 4], count: 10, temperature: 0.8, topK: 4)
        XCTAssertEqual(first, second)
        XCTAssertEqual(first.count, 10)
    }

    func testVocabularyRoundTripWithAccents() {
        let vocabulary = Vocabulary(symbols: Array("éàçùœ héroïne été"))
        let encoded = vocabulary.encode("héroïne été")
        XCTAssertEqual(vocabulary.decode(encoded), "héroïne été")
        XCTAssertEqual(Vocabulary(text: "abc", minimum: 3).index(of: "z"), Vocabulary(text: "abc", minimum: 3).unknown)
    }
}

final class BM25Tests: XCTestCase {
    func testTokenizerFoldsAccentsAndPlurals() {
        let tokens = BM25Index.tokenize("Les PISTONS poussent douze blocs")
        XCTAssertTrue(tokens.contains("piston"))
        XCTAssertTrue(tokens.contains("bloc"))
        XCTAssertFalse(tokens.contains("les"))
    }

    func testSearchPrefersTitleMatch() {
        let index = BM25Index(chunks: [
            BM25Index.Chunk(title: "Piston", text: "Les pistons poussent au maximum douze blocs."),
            BM25Index.Chunk(title: "Fermes automatiques", text: "Une ferme combine un observateur et un piston.")
        ])
        let hits = index.search("combien de blocs pousse un piston")
        XCTAssertEqual(hits.first?.chunk.title, "Piston")
        XCTAssertGreaterThan(hits.first?.score ?? 0, hits.last?.score ?? 0)
    }

    /// « une ferme à fer » parle d'une ferme, pas du minerai de fer : le titre
    /// d'un seul mot ne doit pas rafler la question.
    func testShortTitleDoesNotStealAMultiWordQuestion() {
        let index = BM25Index(chunks: [
            BM25Index.Chunk(title: "Fer", text: "Le fer se trouve sous terre et sert aux outils."),
            BM25Index.Chunk(title: "Fermes automatiques", text: "Une ferme à fer utilise des villageois et des lits.")
        ])
        let hits = index.search("comment faire une ferme à fer")
        XCTAssertEqual(hits.first?.chunk.title, "Fermes automatiques")
    }

    /// L'expression exacte bat deux mots éparpillés dans deux fiches.
    func testPhraseBonusPrefersTheDocumentThatSaysIt() {
        let index = BM25Index(chunks: [
            BM25Index.Chunk(title: "Villageois", text: "Un villageois échange des émeraudes."),
            BM25Index.Chunk(title: "Commerce", text: "Le commerce à l'ancienne se fait avec un villageois bloqué.")
        ])
        XCTAssertEqual(index.search("commerce à l'ancienne").first?.chunk.title, "Commerce")
    }

    func testSearchReturnsNothingForUnknownTopic() {
        let index = BM25Index(chunks: [BM25Index.Chunk(title: "Piston", text: "douze blocs")])
        XCTAssertTrue(index.search("recette du gâteau au chocolat spatial").isEmpty)
    }

    func testBundledWikiLoads() throws {
        let index = try BM25Index.bundled()
        XCTAssertGreaterThanOrEqual(index.chunks.count, 40)
        XCTAssertTrue(index.chunks.contains { $0.title == "Diamant" })
    }
}

final class MindTests: XCTestCase {
    func testGroundedAnswerComesFromWiki() throws {
        let mind = try Mind.bundled()
        let answer = mind.reply(to: "À quelle couche trouve-t-on le diamant ?")
        XCTAssertEqual(answer.source, .knowledge)
        XCTAssertTrue(answer.text.contains("diamant"))
        XCTAssertTrue(answer.citations.contains("Diamant"))
    }

    func testGreetingIsHandledWithoutWiki() throws {
        let mind = try Mind.bundled()
        let answer = mind.reply(to: "Salut, ça va ?")
        XCTAssertEqual(answer.source, .model)
        XCTAssertTrue(answer.text.lowercased().contains("chat") || answer.text.lowercased().contains("salut"))
    }

    func testUnknownQuestionNeverInventsAFact() throws {
        let mind = try Mind.bundled()
        // « Lune » existe dans le wiki Bedrock : le sujet inventé doit être
        // vraiment absent pour vérifier l'absence d'invention.
        let answer = mind.reply(to: "Quelle est la capitale du Zorblax ?")
        XCTAssertNotEqual(answer.source, .knowledge)
        XCTAssertFalse(answer.text.isEmpty)
    }

    func testEmptyQuestionUsesFallback() throws {
        let mind = try Mind.bundled()
        XCTAssertEqual(mind.reply(to: "   ").source, .fallback)
    }

    func testBundledModelIsTrained() throws {
        let mind = try Mind.bundled()
        XCTAssertGreaterThan(mind.parameterCount, 20_000)
        XCTAssertGreaterThan(mind.chunkCount, 40)
    }

    func testTidyCollapsesCharacterRuns() {
        XCTAssertEqual(Mind.tidy("booooonjour"), "boonjour")
        XCTAssertEqual(Mind.tidy("abc"), "abc")
    }
}
