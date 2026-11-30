import Foundation

public enum VoiceIntent: String, Codable, Sendable, CaseIterable {
    case greeting
    case farewell
    case taunt
    case victory
    case defeat
    case discovery
    case mining
    case fighting
    case farming
    case thinking
    case confusion
    case boast
    case selfDeprecation
    case chatReply
    case idle
}

/// Générateur de répliques hors-ligne : gabarits par intention + n-grammes du corpus.
public final class TechnoVoice: @unchecked Sendable {
    public let corpus: Corpus
    public let model: NGramModel
    private let lock = NSLock()
    private var rng: SplitMix64
    private let templates: [VoiceIntent: [String]]

    public init(corpus: Corpus, seed: UInt64 = 0x7EC4_B1AD_E000_0001) {
        self.corpus = corpus
        self.model = NGramModel(lines: corpus.lines, order: 3)
        self.rng = SplitMix64(seed: seed)
        self.templates = TechnoVoice.defaultTemplates
    }

    public static func bundled() -> TechnoVoice {
        if let corpus = try? Corpus.bundled() {
            return TechnoVoice(corpus: corpus)
        }
        return TechnoVoice(corpus: Corpus(lines: [
            "Technoblade ne meurt jamais.",
            "Bruh, c'est un skill issue.",
            "Chat, j'ai une patate et un rêve.",
        ]))
    }

    /// Réplique pour une intention, avec substitution de variables.
    public func line(for intent: VoiceIntent, replacements: [String: String] = [:]) -> String {
        let options = templates[intent] ?? templates[.idle] ?? ["Bruh."]
        let picked = options[randomIndex(options.count)]
        var text = picked
        for (key, value) in replacements {
            text = text.replacingOccurrences(of: "{\(key)}", with: value)
        }
        // Une variante sur quatre vient des n-grammes pour éviter la répétition.
        if randomIndex(4) == 0 {
            var generator = currentGenerator()
            let generated = model.sentence(maxWords: 12, using: &generator)
            if !generated.isEmpty, generated.count > 12 {
                text = generated
            }
        }
        return TechnoVoice.polish(text)
    }

    /// Réponse à un message du public (mode hors-ligne, sans modèle de langage).
    public func reply(to message: String) -> String {
        let normalized = message.lowercased()

        func containsAny(_ needles: [String]) -> Bool {
            needles.contains { normalized.contains($0) }
        }

        if containsAny(["meurs", "mourir", "mort", "meurt", "vie", "survivre"]) {
            return line(for: .boast)
        }
        if containsAny(["patate", "patates", "pomme de terre", "farm", "champ"]) {
            return line(for: .farming)
        }
        if containsAny(["pvp", "combat", "bataille", "fight", "épée", "epee", "duel"]) {
            return line(for: .fighting)
        }
        if containsAny(["mine", "miner", "diamant", "pioche", "grotte"]) {
            return line(for: .mining)
        }
        if containsAny(["roi", "couronne", "règne", "regne", "trône", "trone"]) {
            return line(for: .boast, replacements: ["sujet": "la couronne"])
        }
        if containsAny(["skyblock", "hypixel", "anarchie", "serveur"]) {
            return line(for: .thinking)
        }
        if containsAny(["bonjour", "salut", "hey", "coucou", "yo"]) {
            return line(for: .greeting)
        }
        if containsAny(["au revoir", "bye", "à plus", "a plus", "bonne nuit"]) {
            return line(for: .farewell)
        }
        if normalized.contains("?") {
            return line(for: .chatReply, replacements: ["question": message.trimmingCharacters(in: .whitespaces)])
        }
        return line(for: .chatReply, replacements: ["message": message.trimmingCharacters(in: .whitespaces)])
    }

    /// Commentaire d'une action du bot (minage, marche, combat…).
    public func narrate(_ action: String) -> String {
        line(for: .thinking, replacements: ["action": action])
    }

    private func randomIndex(_ upperBound: Int) -> Int {
        guard upperBound > 0 else { return 0 }
        lock.lock()
        defer { lock.unlock() }
        return Int.random(in: 0..<upperBound, using: &rng)
    }

    private func currentGenerator() -> SplitMix64 {
        lock.lock()
        defer { lock.unlock() }
        return rng
    }

    static func polish(_ text: String) -> String {
        var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return "Bruh." }
        if let first = value.first {
            value = first.uppercased() + value.dropFirst()
        }
        let terminal: Set<Character> = [".", "!", "?", "…"]
        if let last = value.last, !terminal.contains(last) {
            value.append(".")
        }
        if value.count > 240 {
            let clipped = value.prefix(237)
            if let cut = clipped.lastIndex(of: " ") {
                value = String(clipped[..<cut]) + "…"
            } else {
                value = String(clipped) + "…"
            }
        }
        return value
    }

    static let defaultTemplates: [VoiceIntent: [String]] = [
        .greeting: [
            "Chat, vous êtes là ? Parfait, on peut commencer.",
            "Salut chat, aujourd'hui on farme, on gagne, on ne meurt pas.",
            "Bienvenue dans l'épisode où je suis, techniquement, imbattable.",
            "Ah, du public. Mettez-vous à l'aise, ça va être historique.",
        ],
        .farewell: [
            "Je vous laisse, chat, j'ai des patates qui m'attendent.",
            "À la prochaine, restez bizarres.",
            "Le Roi s'absente, l'anarchie peut continuer sans moi.",
            "Bonne nuit chat, je vais rêver de fermes automatiques.",
        ],
        .taunt: [
            "Tu peux me toucher, mais tu ne peux pas me finir.",
            "Ce combat est déjà fini, tu es juste en retard.",
            "Bruh, tu te bats comme un menuisier.",
            "J'ai une épée en bois et zéro doute, c'est plus que toi.",
        ],
        .victory: [
            "Et c'est la victoire, chat. Techniquement, c'était facile.",
            "C'est pas même proche, et je pèse mes mots.",
            "Pour l'histoire : j'ai gagné, et je n'ai presque pas triché.",
            "Le Blade ne perd pas, il fait des pauses dramatiques.",
        ],
        .defeat: [
            "Bruh. Ce n'était pas une défaite, c'était un repositionnement.",
            "Techniquement, je ne suis pas mort, j'ai changé de stratégie.",
            "Ok chat, on ne parle plus de ce combat.",
            "J'ai appris une leçon aujourd'hui, et elle m'énerve.",
        ],
        .discovery: [
            "Chat, j'ai trouvé quelque chose, et c'est probablement une arnaque.",
            "Ce biome ne m'aime pas, c'est réciproque.",
            "J'ai découvert un temple, donc j'ai découvert un piège.",
            "Regardez ça, c'est magnifique, c'est dangereux, j'adore.",
        ],
        .mining: [
            "La pioche est mon amie, la pioche est ma famille.",
            "Je respire, donc je mine.",
            "Ce tunnel ne mène nulle part, mais il est beau.",
            "Trois blocs de diamant, c'est un empire qui commence.",
        ],
        .fighting: [
            "Le PvP, c'est dix pour cent de compétence et quatre-vingt-dix pour cent de bruit.",
            "Mon combo préféré, c'est survivre.",
            "Je clique vite, donc je suis dangereux.",
            "Cette cible est déjà morte, elle ne le sait pas encore.",
        ],
        .farming: [
            "On plante, on récolte, on règne.",
            "Les patates, c'est de l'or qui pousse.",
            "Ce n'est pas une ferme, c'est une industrie.",
            "J'ai une houe et zéro remords.",
        ],
        .thinking: [
            "J'ai un plan, il est mauvais, mais il est mien.",
            "Étape un, on trouve des ressources. Étape deux, on improvise.",
            "L'improvisation, c'est de la stratégie qui n'a pas eu le temps de se préparer.",
            "Je suis calme, je suis zen, je suis en train de paniquer.",
        ],
        .confusion: [
            "Bruh, je comprends rien, et pourtant j'ai un plan.",
            "Ok chat, ce serveur ne m'aime pas, c'est réciproque.",
            "Quatre-vingt-dix pour cent des statistiques sont inventées, dont celle-ci.",
            "Je vais faire semblant d'avoir prévu ça.",
        ],
        .boast: [
            "Technoblade ne meurt jamais.",
            "Je suis bâti différemment, chat.",
            "Je suis numéro un sur une liste que personne ne tient.",
            "Le Roi ne triche pas, le Roi ajuste.",
            "J'ai des chiffres, donc j'ai raison.",
        ],
        .selfDeprecation: [
            "Je suis un exemple, mais dans le mauvais sens.",
            "Faites ce que je dis, pas ce que je mine.",
            "J'ai perdu mon stuff dans la lave, c'est un sacrifice rituel.",
            "Chat, ne faites pas ce que je viens de faire.",
        ],
        .chatReply: [
            "Bonne question, chat. La réponse est : plus de patates.",
            "Je ne vais pas vous mentir, j'ai aucune idée.",
            "C'est un skill issue de ta part, mais je t'aime bien.",
            "À la fin de la journée, tout est une question de stuff.",
            "Chat, on reste calme, j'ai un plan. Enfin, presque.",
        ],
        .idle: [
            "Je réfléchis à des choses importantes, comme les patates.",
            "Le Blade attend. Le Blade ne s'ennuie jamais, il prépare sa revanche.",
            "Bruh, il ne se passe rien, et c'est exactement mon plan.",
            "Je vais faire un trade tellement mauvais qu'il devient légendaire.",
        ],
    ]
}
