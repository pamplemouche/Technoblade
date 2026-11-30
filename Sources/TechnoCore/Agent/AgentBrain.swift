import Foundation

/// Choix d'action par règles : simple, déterministe, sans modèle de langage.
public struct AgentBrain: Sendable {
    public struct Heuristics: Sendable, Equatable {
        public var eatBelowFood: Int = 7
        public var fleeBelowHealth: Float = 5
        public var fightWithin: Int = 8
        public var woodSearch: Int = 24
        public var oreSearch: Int = 16
        public var cropSearch: Int = 16
        public var exploreBlocks: Int = 32

        public init() {}
    }

    public var heuristics: Heuristics

    public init(heuristics: Heuristics = Heuristics()) {
        self.heuristics = heuristics
    }

    public func decide(snapshot: AgentSnapshot, world: WorldStore?) -> AgentAction {
        guard snapshot.connected else { return .wait(seconds: 1) }
        if snapshot.food < heuristics.eatBelowFood { return .eat }
        if snapshot.health < heuristics.fleeBelowHealth { return .goHome }
        if snapshot.nearbyEntities > 0, snapshot.health >= 8 {
            return .fight(radius: heuristics.fightWithin)
        }

        let origin = snapshot.position
        if let world {
            if world.findNearestLog(from: origin, maxDistance: heuristics.woodSearch) != nil {
                return .gatherWood(count: 2)
            }
            if world.findNearestCrop(from: origin, maxDistance: heuristics.cropSearch) != nil {
                return .harvestCrops(count: 3)
            }
            if world.findNearestOre(from: origin, maxDistance: heuristics.oreSearch) != nil {
                return .mineOre(count: 2)
            }
        }
        return .explore(blocks: heuristics.exploreBlocks)
    }
}

/// Planificateur optionnel : demande au modèle de langage de choisir une action.
public struct AgentPlanner: Sendable {
    private let client: ChatCompletionClient
    private let config: LLMConfig
    private let persona: TechnoPersona

    public init(client: ChatCompletionClient, config: LLMConfig, persona: TechnoPersona) {
        self.client = client
        self.config = config
        self.persona = persona
    }

    public func plan(snapshot: AgentSnapshot, recent: [String]) async -> AgentAction? {
        let menu = """
        gatherWood, mineOre, harvestCrops, explore, fight, eat, goHome, wait
        """
        let prompt = """
        Tu pilotes un personnage Minecraft. Choisis LA prochaine action.
        Actions possibles : \(menu).
        Réponds uniquement par un objet JSON : {"action":"gatherWood","amount":2}.
        État : position \(snapshot.position.x),\(snapshot.position.y),\(snapshot.position.z), \
        vie \(Int(snapshot.health))/20, nourriture \(snapshot.food)/20, \
        entités proches \(snapshot.nearbyEntities), chunks chargés \(snapshot.loadedChunks).
        Actions récentes : \(recent.suffix(5).joined(separator: " | "))
        """

        let messages = [
            LLMMessage(role: .system, content: "Tu es un planificateur de bot Minecraft. Réponds en JSON strict."),
            LLMMessage(role: .user, content: prompt),
        ]
        guard let raw = try? await client.complete(messages: messages, config: config),
              let start = raw.firstIndex(of: "{"),
              let end = raw.lastIndex(of: "}"),
              start < end else {
            return nil
        }
        let jsonText = String(raw[start...end])
        guard let data = jsonText.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let kind = object["action"] as? String else {
            return nil
        }
        let amount = (object["amount"] as? NSNumber)?.intValue ?? 1
        return AgentAction.from(kind: kind, amount: amount)
    }
}
