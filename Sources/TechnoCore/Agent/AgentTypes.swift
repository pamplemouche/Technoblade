import Foundation

public struct AgentSnapshot: Sendable, Equatable {
    public var position: BlockPos
    public var health: Float
    public var food: Int
    public var loadedChunks: Int
    public var nearbyEntities: Int
    public var connected: Bool

    public init(position: BlockPos = BlockPos(x: 0, y: 64, z: 0),
                health: Float = 20,
                food: Int = 20,
                loadedChunks: Int = 0,
                nearbyEntities: Int = 0,
                connected: Bool = false) {
        self.position = position
        self.health = health
        self.food = food
        self.loadedChunks = loadedChunks
        self.nearbyEntities = nearbyEntities
        self.connected = connected
    }
}

public enum AgentAction: Sendable, Equatable {
    case gatherWood(count: Int)
    case mineOre(count: Int)
    case harvestCrops(count: Int)
    case explore(blocks: Int)
    case fight(radius: Int)
    case eat
    case goHome
    case wait(seconds: Double)
    case say(String)

    public var label: String {
        switch self {
        case .gatherWood(let count): return "couper \(count) arbres"
        case .mineOre(let count): return "miner \(count) minerais"
        case .harvestCrops(let count): return "récolter \(count) cultures"
        case .explore(let blocks): return "explorer sur \(blocks) blocs"
        case .fight(let radius): return "combattre à moins de \(radius) blocs"
        case .eat: return "manger"
        case .goHome: return "rentrer à la base"
        case .wait(let seconds): return "attendre \(Int(seconds)) secondes"
        case .say: return "parler"
        }
    }

    /// Identifiant stable pour le planificateur (modèle de langage).
    public var kind: String {
        switch self {
        case .gatherWood: return "gatherWood"
        case .mineOre: return "mineOre"
        case .harvestCrops: return "harvestCrops"
        case .explore: return "explore"
        case .fight: return "fight"
        case .eat: return "eat"
        case .goHome: return "goHome"
        case .wait: return "wait"
        case .say: return "say"
        }
    }

    public static func from(kind: String, amount: Int = 1) -> AgentAction? {
        switch kind {
        case "gatherWood": return .gatherWood(count: max(1, amount))
        case "mineOre": return .mineOre(count: max(1, amount))
        case "harvestCrops": return .harvestCrops(count: max(1, amount))
        case "explore": return .explore(blocks: max(8, amount * 16))
        case "fight": return .fight(radius: 8)
        case "eat": return .eat
        case "goHome": return .goHome
        case "wait": return .wait(seconds: 2)
        default: return nil
        }
    }
}

public struct AgentOutcome: Sendable, Equatable {
    public var action: AgentAction
    public var success: Bool
    public var detail: String

    public init(action: AgentAction, success: Bool, detail: String) {
        self.action = action
        self.success = success
        self.detail = detail
    }
}

public enum BackendEvent: Sendable, Equatable {
    case connected
    case disconnected(String)
    case chat(text: String, sender: String?)
    case died
    case narration(String)
}

public protocol MinecraftBackend: AnyObject, Sendable {
    var snapshot: AgentSnapshot { get }
    var events: AsyncStream<BackendEvent> { get }
    func connect() async throws
    func disconnect() async
    func perform(_ action: AgentAction) async -> AgentOutcome
    func say(_ text: String) async
}
