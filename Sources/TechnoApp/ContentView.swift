import Foundation
import TechnoCore

#if canImport(SwiftUI) || canImport(SwiftUIShim)
#if canImport(SwiftUI)
import SwiftUI
#else
import SwiftUIShim
#endif

enum AppSection: String, CaseIterable, Identifiable {
    case chat = "Discussion"
    case minecraft = "Minecraft"
    case model = "Modèle"

    var id: String { rawValue }

    var symbol: String {
        switch self {
        case .chat: return "bubble.left.and.bubble.right.fill"
        case .minecraft: return "gamecontroller.fill"
        case .model: return "brain.head.profile"
        }
    }
}

struct ContentView: View {
    @EnvironmentObject var model: AppModel
    @State private var selection: AppSection? = .chat

    var body: some View {
        NavigationSplitView {
            List(AppSection.allCases, selection: $selection) { section in
                Label(section.rawValue, systemImage: section.symbol)
                    .tag(section)
            }
            .navigationSplitViewColumnWidth(min: 180, ideal: 200)
            .safeAreaInset(edge: .bottom) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Hommage de fan")
                        .font(.caption.weight(.semibold))
                    Text("Projet parodique, non affilié.")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
            }
        } detail: {
            switch selection ?? .chat {
            case .chat: ChatView()
            case .minecraft: MinecraftView()
            case .model: ModelView()
            }
        }
        .frame(minWidth: 900, minHeight: 620)
    }
}

// MARK: - Discussion

struct ChatView: View {
    @EnvironmentObject var model: AppModel
    @FocusState private var inputFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(model.bubbles) { bubble in
                            BubbleView(bubble: bubble)
                                .id(bubble.id)
                        }
                        if model.isThinking {
                            HStack(spacing: 8) {
                                ProgressView().controlSize(.small)
                                Text("Technoblade réfléchit…")
                                    .font(.callout)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 16)
                        }
                    }
                    .padding(16)
                }
                .onChange(of: model.bubbles.count) { _ in
                    if let last = model.bubbles.last {
                        withAnimation(.easeOut(duration: 0.2)) {
                            proxy.scrollTo(last.id, anchor: .bottom)
                        }
                    }
                }
            }
            Divider()
            composer
        }
        .navigationTitle("Discussion")
    }

    private var header: some View {
        HStack(spacing: 12) {
            Text("👑")
                .font(.system(size: 28))
            VStack(alignment: .leading, spacing: 2) {
                Text("Technoblade — voix française")
                    .font(.headline)
                Text(model.persona.tagline)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if let error = model.lastError {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(.orange)
                    .lineLimit(1)
            }
        }
        .padding(16)
    }

    private var composer: some View {
        HStack(spacing: 10) {
            TextField("Parle au Blade…", text: $model.draft)
                .textFieldStyle(.roundedBorder)
                .focused($inputFocused)
                .onSubmit { model.send() }
            Button {
                model.send()
            } label: {
                Label("Envoyer", systemImage: "paperplane.fill")
            }
            .keyboardShortcut(.return, modifiers: [.command])
            .disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

            Button {
                model.speakInGame()
            } label: {
                Label("Dans le jeu", systemImage: "gamecontroller")
            }
            .disabled(!model.isConnected)
            .help("Envoyer la dernière réplique dans le chat Minecraft")
        }
        .padding(12)
    }
}

struct BubbleView: View {
    let bubble: AppModel.Bubble

    var body: some View {
        HStack {
            if bubble.isUser { Spacer(minLength: 60) }
            VStack(alignment: .leading, spacing: 4) {
                Text(bubble.text)
                    .textSelection(.enabled)
                    .padding(10)
                    .background(background)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                Text(bubble.isUser ? "Vous" : (bubble.source == "model" ? "Technoblade · modèle" : "Technoblade · voix locale"))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            if !bubble.isUser { Spacer(minLength: 60) }
        }
        .padding(.horizontal, 4)
    }

    private var background: Color {
        if bubble.isUser { return Color.accentColor.opacity(0.25) }
        return Color.primary.opacity(0.07)
    }
}

// MARK: - Minecraft

struct MinecraftView: View {
    @EnvironmentObject var model: AppModel

    private let versions = ["1.21.4", "1.21.1", "1.20.4"]

    var body: some View {
        Form {
            Section("Serveur") {
                TextField("Hôte", text: $model.host)
                TextField("Port", text: $model.port)
                TextField("Pseudo du bot", text: $model.username)
                Picker("Version", selection: $model.version) {
                    ForEach(versions, id: \.self) { Text($0).tag($0) }
                }
                Toggle("Utiliser le pont Mineflayer (Node)", isOn: $model.useMineflayer)
                if model.useMineflayer {
                    TextField("Chemin du script bridge.js", text: $model.mineflayerScript)
                }
            }

            Section("Connexion") {
                HStack {
                    Circle()
                        .fill(model.isConnected ? Color.green : Color.secondary.opacity(0.5))
                        .frame(width: 10, height: 10)
                    Text(model.status)
                        .font(.callout)
                    Spacer()
                    if model.isConnected {
                        Button("Déconnecter", role: .destructive) { model.disconnect() }
                    } else {
                        Button("Connecter") {
                            model.persistConnectionSettings()
                            model.connect()
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
            }

            Section("Autonomie") {
                Toggle("Raconter les actions en français", isOn: $model.narrate)
                Toggle("Répondre au chat du serveur", isOn: $model.respondToChat)
                Toggle("Planificateur par modèle de langage", isOn: $model.usePlanner)
                HStack {
                    Button {
                        model.startAgent()
                    } label: {
                        Label("Démarrer", systemImage: "play.fill")
                    }
                    .disabled(!model.isConnected || model.isAgentRunning)
                    Button {
                        model.stopAgent()
                    } label: {
                        Label("Arrêter", systemImage: "stop.fill")
                    }
                    .disabled(!model.isAgentRunning)
                    Spacer()
                    Text(snapshotSummary)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Section("Journal") {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 4) {
                        ForEach(model.log) { entry in
                            HStack(alignment: .top, spacing: 8) {
                                Text(entry.date, style: .time)
                                    .font(.system(.caption2, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                Text(entry.text)
                                    .font(.system(.caption, design: .monospaced))
                                    .textSelection(.enabled)
                            }
                        }
                        if model.log.isEmpty {
                            Text("Aucune action pour le moment.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(minHeight: 220)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Minecraft")
    }

    private var snapshotSummary: String {
        let position = model.snapshot.position
        return "x \(position.x) · y \(position.y) · z \(position.z) · ❤︎ \(Int(model.snapshot.health)) · 🍗 \(model.snapshot.food)"
    }
}

// MARK: - Modèle

struct ModelView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Form {
            Section("Serveur compatible OpenAI") {
                TextField("URL de base", text: $model.baseURL)
                    .help("Exemple : http://127.0.0.1:11434/v1 pour Ollama, https://api.openai.com/v1 pour OpenAI")
                TextField("Modèle", text: $model.modelName)
                SecureField("Jeton d'API (facultatif)", text: $model.apiKey)
                Toggle("Utiliser le modèle pour parler", isOn: $model.useModel)
            }

            Section {
                HStack {
                    Button("Appliquer") { model.applyModelSettings() }
                        .buttonStyle(.borderedProminent)
                    Button("Tester") { model.testModel() }
                    Spacer()
                    Text(model.modelStatus)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text("Sans modèle, l'application utilise la voix locale construite à partir du corpus français. Aucune donnée ne quitte votre machine si vous utilisez un serveur local.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Corpus") {
                LabeledContent("Lignes", value: "\(model.voice.corpus.lines.count)")
                LabeledContent("Source", value: model.voice.corpus.source)
                Text("Le corpus de base est écrit en français. tools/ingest_youtube.py permet de l'enrichir à partir des sous-titres YouTube (voir le README).")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Hommage") {
                Text(model.persona.disclaimer)
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Modèle")
    }
}

#endif
