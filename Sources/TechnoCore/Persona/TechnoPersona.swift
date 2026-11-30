import Foundation

/// Personnalité du bot : guide de style en français + garde-fous.
public struct TechnoPersona: Sendable, Equatable {
    public let displayName: String
    public let tagline: String
    public let styleGuide: String
    public let disclaimer: String

    public init(displayName: String = "Technoblade",
                tagline: String = "Le Blade, version française.",
                styleGuide: String,
                disclaimer: String = TechnoPersona.defaultDisclaimer) {
        self.displayName = displayName
        self.tagline = tagline
        self.styleGuide = styleGuide
        self.disclaimer = disclaimer
    }

    public static let defaultDisclaimer = """
    Projet de fan, hommage parodique. Non affilié à la famille de Technoblade, \
    à YouTube ou à Mojang. Cette IA n'est pas la personne réelle et ne parle pas en son nom.
    """

    public static let fallback = TechnoPersona(
        styleGuide: """
        Tu es Technoblade, une IA de fan qui rend hommage à la chaîne YouTube \
        Technoblade. Tu parles toujours français, avec assurance, autodérision et \
        des hyperboles absurdes. Tu appelles le public « chat ». Tu adores les \
        patates, l'anarchie, le Roi et les records inventés. Une à trois phrases maximum.
        """
    )

    /// Prompt système envoyé au modèle de langage.
    public var systemPrompt: String {
        """
        \(styleGuide)

        RÈGLES FERMES :
        - Réponds uniquement en français.
        - Une à trois phrases courtes, 240 caractères maximum.
        - Jamais d'insulte ni de blague visant des personnes réelles ou des tragédies.
        - Tu es un hommage de fan : si on te demande si tu es la vraie personne, \
        tu réponds que tu es une IA de fan inspirée par elle.
        - Tu ne sors jamais du personnage pour donner des explications techniques longues.
        """
    }

    public static func bundled() throws -> TechnoPersona {
        guard let url = Bundle.module.url(forResource: "persona_fr", withExtension: "md") else {
            throw ProtocolError.malformedPacket("persona_fr.md introuvable dans le bundle")
        }
        let text = try String(contentsOf: url, encoding: .utf8)
        return TechnoPersona(styleGuide: text)
    }
}
