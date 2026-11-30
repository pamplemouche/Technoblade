import Foundation

/// Réimplémentation minimale de SwiftUI pour **vérifier la compilation des vues
/// sur Linux**. Les signatures reprennent celles de SwiftUI (macOS 13+) pour que
/// le même source compile des deux côtés ; la référence reste le vrai framework,
/// utilisé dès que `canImport(SwiftUI)` est vrai.
///
/// Aucun rendu : l'application ne s'exécute pas sur Linux (`App.main()` sort avec
/// un message). Ce module ne sert qu'à faire échouer la CI quand les vues ne
/// compilent pas.
@MainActor
public protocol View {
    associatedtype Body: View
    @ViewBuilder var body: Body { get }
}

extension Never: View, Scene {
    public var body: Never { fatalError("jamais évalué") }
}

extension Optional: View where Wrapped: View {
    public var body: Never { fatalError("jamais évalué") }
}

// MARK: - Résultat de construction

@MainActor
@resultBuilder
public struct ViewBuilder {
    public static func buildBlock() -> EmptyView { EmptyView() }
    public static func buildBlock<Content: View>(_ content: Content) -> Content { content }
    public static func buildBlock<C0: View, C1: View>(_ c0: C0, _ c1: C1) -> TupleView<(C0, C1)> {
        TupleView((c0, c1))
    }
    public static func buildBlock<C0: View, C1: View, C2: View>(_ c0: C0, _ c1: C1, _ c2: C2) -> TupleView<(C0, C1, C2)> {
        TupleView((c0, c1, c2))
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3
    ) -> TupleView<(C0, C1, C2, C3)> {
        TupleView((c0, c1, c2, c3))
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4
    ) -> TupleView<(C0, C1, C2, C3, C4)> {
        TupleView((c0, c1, c2, c3, c4))
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5
    ) -> TupleView<(C0, C1, C2, C3, C4, C5)> {
        TupleView((c0, c1, c2, c3, c4, c5))
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6))
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6, C7)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6, c7))
    }
    public static func buildIf<Content: View>(_ content: Content?) -> Content? { content }
    public static func buildEither<TrueContent: View, FalseContent: View>(
        first: TrueContent
    ) -> _ConditionalContent<TrueContent, FalseContent> {
        _ConditionalContent(storage: .trueContent(first))
    }
    public static func buildEither<TrueContent: View, FalseContent: View>(
        second: FalseContent
    ) -> _ConditionalContent<TrueContent, FalseContent> {
        _ConditionalContent(storage: .falseContent(second))
    }
}

public struct EmptyView: View {
    public init() {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct TupleView<T>: View {
    public let value: T
    public init(_ value: T) { self.value = value }
    public var body: Never { fatalError("jamais évalué") }
}

public struct _ConditionalContent<TrueContent: View, FalseContent: View>: View {
    enum Storage {
        case trueContent(TrueContent)
        case falseContent(FalseContent)
    }
    let storage: Storage
    public var body: Never { fatalError("jamais évalué") }
}

public struct AnyView: View {
    public init<V: View>(_ view: V) {}
    public init<V: View>(erasing view: V) {}
    public var body: Never { fatalError("jamais évalué") }
}

// MARK: - Géométrie

public enum HorizontalAlignment {
    case leading, center, trailing
}

public enum VerticalAlignment {
    case top, center, bottom, firstTextBaseline, lastTextBaseline
}

public enum Edge {
    case top, leading, bottom, trailing
}

extension Edge {
    public struct Set: OptionSet {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let top = Set(rawValue: 1 << 0)
        public static let leading = Set(rawValue: 1 << 1)
        public static let bottom = Set(rawValue: 1 << 2)
        public static let trailing = Set(rawValue: 1 << 3)
        public static let horizontal: Set = [.leading, .trailing]
        public static let vertical: Set = [.top, .bottom]
        public static let all: Set = [.top, .leading, .bottom, .trailing]
    }
}

public enum VerticalEdge {
    case top, bottom
}

public enum UnitPoint {
    case top, center, bottom, leading, trailing
}

public struct RoundedCornerStyle: Equatable {
    public static let circular = RoundedCornerStyle()
    public static let continuous = RoundedCornerStyle()
}

public struct Alignment: Equatable {
    public static let center = Alignment()
    public static let leading = Alignment()
    public static let trailing = Alignment()
    public static let topLeading = Alignment()
}

public struct Axis: OptionSet {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let horizontal = Axis(rawValue: 1)
    public static let vertical = Axis(rawValue: 2)
}

extension Axis {
    public struct Set: OptionSet {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let horizontal = Set(rawValue: 1)
        public static let vertical = Set(rawValue: 2)
    }
}

// MARK: - Style

public protocol ShapeStyle {}

public struct Color: View, ShapeStyle, Equatable {
    public init(red: Double, green: Double, blue: Double, opacity: Double = 1) {}
    public init(white: Double, opacity: Double = 1) {}
    public init(_ name: String) {}

    public static let accentColor = Color(white: 0.3)
    public static let primary = Color(white: 0)
    public static let secondary = Color(white: 0.5)
    public static let green = Color(white: 0.3)
    public static let orange = Color(white: 0.7)
    public static let red = Color(white: 0.6)
    public static let gray = Color(white: 0.5)
    public static let clear = Color(white: 1, opacity: 0)
    public static let white = Color(white: 1)
    public static let black = Color(white: 0)

    public func opacity(_ value: Double) -> Color { self }
    public var body: Never { fatalError("jamais évalué") }
}

public struct Font: Equatable {
    public struct Weight: Equatable {
        public static let ultraLight = Weight()
        public static let regular = Weight()
        public static let medium = Weight()
        public static let semibold = Weight()
        public static let bold = Weight()
    }

    public enum TextStyle: Equatable {
        case largeTitle, title, title2, title3, headline, subheadline
        case body, callout, footnote, caption, caption2
    }

    public enum Design: Equatable {
        case `default`, monospaced, rounded, serif
    }

    public static func system(size: CGFloat, weight: Weight = .regular, design: Design = .default) -> Font { Font() }
    public static func system(_ style: TextStyle, design: Design = .default, weight: Weight = .regular) -> Font { Font() }
    public func weight(_ weight: Weight) -> Font { self }

    public static let largeTitle = Font()
    public static let title = Font()
    public static let title2 = Font()
    public static let title3 = Font()
    public static let headline = Font()
    public static let subheadline = Font()
    public static let body = Font()
    public static let callout = Font()
    public static let footnote = Font()
    public static let caption = Font()
    public static let caption2 = Font()
}

public struct TextSelection: Equatable {
    public static let enabled = TextSelection()
    public static let disabled = TextSelection()
}

public struct TextFieldStyle: Equatable {
    public static let roundedBorder = TextFieldStyle()
    public static let plain = TextFieldStyle()
}

public struct ButtonStyle: Equatable {
    public static let borderedProminent = ButtonStyle()
    public static let bordered = ButtonStyle()
    public static let borderless = ButtonStyle()
    public static let plain = ButtonStyle()
}

public struct FormStyle: Equatable {
    public static let grouped = FormStyle()
    public static let columns = FormStyle()
}

public struct ControlSize: Equatable {
    public static let mini = ControlSize()
    public static let small = ControlSize()
    public static let regular = ControlSize()
    public static let large = ControlSize()
}

public struct WindowToolbarStyle: Equatable {
    public static let automatic = WindowToolbarStyle()
    public static let expanded = WindowToolbarStyle()
    public static let unified = WindowToolbarStyle()
    public static let unifiedCompact = WindowToolbarStyle()
}

public struct Animation: Equatable {
    public static func easeOut(duration: Double) -> Animation { Animation() }
    public static func easeIn(duration: Double) -> Animation { Animation() }
    public static let `default` = Animation()
}

public func withAnimation<Result>(_ animation: Animation? = nil, _ body: () throws -> Result) rethrows -> Result {
    try body()
}

// MARK: - État

@dynamicMemberLookup
public struct Binding<Value> {
    private let getter: () -> Value
    private let setter: (Value) -> Void

    public init(get: @escaping () -> Value, set: @escaping (Value) -> Void) {
        self.getter = get
        self.setter = set
    }

    public init(wrappedValue: Value) {
        var storage = wrappedValue
        self.getter = { storage }
        self.setter = { storage = $0 }
    }

    public var wrappedValue: Value {
        get { getter() }
        nonmutating set { setter(newValue) }
    }

    public var projectedValue: Binding<Value> { self }

    public subscript<Subject>(dynamicMember keyPath: WritableKeyPath<Value, Subject>) -> Binding<Subject> {
        Binding<Subject>(
            get: { self.wrappedValue[keyPath: keyPath] },
            set: { self.wrappedValue[keyPath: keyPath] = $0 }
        )
    }
}

final class Box<Value> {
    var value: Value
    init(_ value: Value) { self.value = value }
}

@propertyWrapper
public struct State<Value> {
    private let box: Box<Value>
    public init(wrappedValue: Value) { self.box = Box(wrappedValue) }
    public var wrappedValue: Value {
        get { box.value }
        nonmutating set { box.value = newValue }
    }
    public var projectedValue: Binding<Value> {
        Binding(get: { self.box.value }, set: { self.box.value = $0 })
    }
}

public protocol ObservableObject: AnyObject {}

@propertyWrapper
public struct Published<Value> {
    private let box: Box<Value>
    public init(wrappedValue: Value) { self.box = Box(wrappedValue) }
    public var wrappedValue: Value {
        get { box.value }
        nonmutating set { box.value = newValue }
    }
    public var projectedValue: Binding<Value> {
        Binding(get: { self.box.value }, set: { self.box.value = $0 })
    }
}

public struct ObservedObject<ObjectType: ObservableObject> {
    private let object: ObjectType
    public init(wrappedValue: ObjectType) { self.object = wrappedValue }

    @dynamicMemberLookup
    public struct Wrapper {
        let object: ObjectType
        public subscript<Subject>(dynamicMember keyPath: ReferenceWritableKeyPath<ObjectType, Subject>) -> Binding<Subject> {
            Binding(
                get: { self.object[keyPath: keyPath] },
                set: { self.object[keyPath: keyPath] = $0 }
            )
        }
    }

    public var wrappedValue: ObjectType { object }
    public var projectedValue: Wrapper { Wrapper(object: object) }
}

@propertyWrapper
public struct StateObject<ObjectType: ObservableObject> {
    private let object: ObjectType
    public init(wrappedValue: @autoclosure @escaping () -> ObjectType) { self.object = wrappedValue() }
    public var wrappedValue: ObjectType { object }
    public var projectedValue: ObservedObject<ObjectType>.Wrapper { ObservedObject<ObjectType>.Wrapper(object: object) }
}

@propertyWrapper
public struct EnvironmentObject<ObjectType: ObservableObject> {
    private var storage: ObjectType?
    public init() {}
    public var wrappedValue: ObjectType { storage! }
    public var projectedValue: ObservedObject<ObjectType>.Wrapper {
        ObservedObject<ObjectType>.Wrapper(object: storage!)
    }
}

@propertyWrapper
public struct FocusState<Value> {
    public struct Binding {
        public var wrappedValue: Value
    }
    private let box: Box<Value>
    public init() where Value == Bool { self.box = Box(false) }
    public init(wrappedValue: Value) { self.box = Box(wrappedValue) }
    public var wrappedValue: Value {
        get { box.value }
        nonmutating set { box.value = newValue }
    }
    public var projectedValue: FocusState<Value>.Binding { Binding(wrappedValue: box.value) }
}

public struct KeyEquivalent: ExpressibleByStringLiteral, Equatable {
    public let character: Character
    public init(_ character: Character) { self.character = character }
    public init(stringLiteral value: String) { self.character = value.first ?? " " }
    public static let `return` = KeyEquivalent("\r")
    public static let escape = KeyEquivalent("\u{1B}")
    public static let space = KeyEquivalent(" ")
}

public struct EventModifiers: OptionSet {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let command = EventModifiers(rawValue: 1 << 0)
    public static let shift = EventModifiers(rawValue: 1 << 1)
    public static let option = EventModifiers(rawValue: 1 << 2)
    public static let control = EventModifiers(rawValue: 1 << 3)
}

public struct SubmitTriggers: OptionSet {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let text = SubmitTriggers(rawValue: 1)
    public static let search = SubmitTriggers(rawValue: 2)
}

public struct ButtonRole: Equatable {
    public static let destructive = ButtonRole()
    public static let cancel = ButtonRole()
}

public struct LocalizedStringKey: ExpressibleByStringInterpolation, ExpressibleByStringLiteral, Equatable {
    public let value: String
    public init(_ value: String) { self.value = value }
    public init(stringLiteral value: String) { self.value = value }

    public init(stringInterpolation: StringInterpolation) {
        self.value = stringInterpolation.value
    }

    public struct StringInterpolation: StringInterpolationProtocol {
        var value: String = ""
        public init(literalCapacity: Int, interpolationCount: Int) {}
        public mutating func appendLiteral(_ literal: String) { value += literal }
        public mutating func appendInterpolation<T>(_ value: T) { self.value += String(describing: value) }
        public mutating func appendInterpolation(_ value: LocalizedStringKey) { self.value += value.value }
    }
}

// MARK: - Modificateurs

extension View {
    public func font(_ font: Font?) -> Self { self }
    public func foregroundStyle(_ color: Color) -> Self { self }
    public func padding(_ edges: Edge.Set = .all, _ length: CGFloat? = nil) -> Self { self }
    public func padding(_ length: CGFloat) -> Self { self }
    public func frame(minWidth: CGFloat? = nil,
                      idealWidth: CGFloat? = nil,
                      maxWidth: CGFloat? = nil,
                      minHeight: CGFloat? = nil,
                      idealHeight: CGFloat? = nil,
                      maxHeight: CGFloat? = nil,
                      alignment: Alignment = .center) -> Self { self }
    public func frame(width: CGFloat? = nil, height: CGFloat? = nil, alignment: Alignment = .center) -> Self { self }
    public func background<Background: View>(_ background: Background, alignment: Alignment = .center) -> Self { self }
    public func clipShape<S: Shape>(_ shape: S, style: RoundedCornerStyle = .continuous) -> Self { self }
    public func disabled(_ disabled: Bool) -> Self { self }
    public func help(_ text: String) -> Self { self }
    public func help(_ text: LocalizedStringKey) -> Self { self }
    public func tag<V: Hashable>(_ tag: V) -> Self { self }
    public func id<ID: Hashable>(_ id: ID) -> Self { self }
    public func lineLimit(_ limit: Int?) -> Self { self }
    public func textSelection(_ selectability: TextSelection) -> Self { self }
    public func keyboardShortcut(_ key: KeyEquivalent, modifiers: EventModifiers = .command) -> Self { self }
    public func onChange<V: Equatable>(of value: V, perform action: @escaping (V) -> Void) -> Self { self }
    public func onSubmit(of triggers: SubmitTriggers = .text, _ action: @escaping () -> Void) -> Self { self }
    public func focused(_ binding: FocusState<Bool>.Binding) -> Self { self }
    public func textFieldStyle(_ style: TextFieldStyle) -> Self { self }
    public func buttonStyle(_ style: ButtonStyle) -> Self { self }
    public func formStyle(_ style: FormStyle) -> Self { self }
    public func controlSize(_ size: ControlSize) -> Self { self }
    public func navigationTitle(_ title: String) -> Self { self }
    public func navigationTitle(_ title: LocalizedStringKey) -> Self { self }
    public func safeAreaInset<V: View>(edge: VerticalEdge,
                                       alignment: HorizontalAlignment = .center,
                                       spacing: CGFloat? = nil,
                                       @ViewBuilder content: () -> V) -> Self { self }
    public func navigationSplitViewColumnWidth(min: CGFloat? = nil, ideal: CGFloat? = nil, max: CGFloat? = nil) -> Self { self }
    public func environmentObject<T: ObservableObject>(_ object: T) -> Self { self }
    public func animation(_ animation: Animation?) -> Self { self }
}

// MARK: - Primitives

public struct Text: View {
    public enum DateStyle: Equatable {
        case time, date, relative, offset
    }

    public init(_ key: LocalizedStringKey) {}
    public init(_ key: LocalizedStringKey, style: DateStyle) {}
    public init<S: StringProtocol>(_ content: S) {}
    public init(_ date: Date, style: DateStyle) {}
    public init(verbatim content: String) {}

    public var body: Never { fatalError("jamais évalué") }
}

public struct Label: View {
    public init(_ titleKey: LocalizedStringKey, systemImage: String) {}
    public init<S: StringProtocol>(_ title: S, systemImage: String) {}
    public init(_ titleKey: LocalizedStringKey, image: String) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct Image: View {
    public init(systemName: String) {}
    public init(_ name: String) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct LabeledContent<Label: View, Content: View>: View {
    public init(@ViewBuilder content: () -> Content, @ViewBuilder label: () -> Label) {}
    public var body: Never { fatalError("jamais évalué") }
}

extension LabeledContent where Label == Text, Content == Text {
    public init(_ titleKey: LocalizedStringKey, value: String) {}
    public init<S: StringProtocol>(_ title: S, value: String) {}
}

public struct ProgressView: View {
    public init() {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct Divider: View {
    public init() {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct Spacer: View {
    public init(minLength: CGFloat? = nil) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct Button<Label: View>: View {
    public init(action: @escaping () -> Void, @ViewBuilder label: () -> Label) {}
    public var body: Never { fatalError("jamais évalué") }
}

extension Button where Label == Text {
    public init(_ titleKey: LocalizedStringKey, action: @escaping () -> Void) {}
    public init<S: StringProtocol>(_ title: S, action: @escaping () -> Void) {}
    public init(_ titleKey: LocalizedStringKey, role: ButtonRole?, action: @escaping () -> Void) {}
    public init<S: StringProtocol>(_ title: S, role: ButtonRole?, action: @escaping () -> Void) {}
}

public struct TextField: View {
    public init(_ titleKey: LocalizedStringKey, text: Binding<String>) {}
    public init<S: StringProtocol>(_ title: S, text: Binding<String>) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct SecureField: View {
    public init(_ titleKey: LocalizedStringKey, text: Binding<String>) {}
    public init<S: StringProtocol>(_ title: S, text: Binding<String>) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct Toggle<Label: View>: View {
    public init(isOn: Binding<Bool>, @ViewBuilder label: () -> Label) {}
    public var body: Never { fatalError("jamais évalué") }
}

extension Toggle where Label == Text {
    public init(_ titleKey: LocalizedStringKey, isOn: Binding<Bool>) {}
    public init<S: StringProtocol>(_ title: S, isOn: Binding<Bool>) {}
}

public struct Picker<Label: View, SelectionValue: Hashable, Content: View>: View {
    public init(selection: Binding<SelectionValue>, @ViewBuilder content: () -> Content, @ViewBuilder label: () -> Label) {}
    public var body: Never { fatalError("jamais évalué") }
}

extension Picker where Label == Text {
    public init(_ titleKey: LocalizedStringKey,
                selection: Binding<SelectionValue>,
                @ViewBuilder content: () -> Content) {}
    public init<S: StringProtocol>(_ title: S,
                                   selection: Binding<SelectionValue>,
                                   @ViewBuilder content: () -> Content) {}
}

public struct Section<Parent: View, Content: View, Footer: View>: View {
    public init(@ViewBuilder content: () -> Content,
                @ViewBuilder header: () -> Parent,
                @ViewBuilder footer: () -> Footer) {}
    public var body: Never { fatalError("jamais évalué") }
}

extension Section where Parent == Text, Footer == EmptyView {
    public init(_ titleKey: LocalizedStringKey, @ViewBuilder content: () -> Content) {}
    public init<S: StringProtocol>(_ title: S, @ViewBuilder content: () -> Content) {}
}

extension Section where Parent == EmptyView, Footer == EmptyView {
    public init(@ViewBuilder content: () -> Content) {}
}

public struct Form<Content: View>: View {
    public init(@ViewBuilder content: () -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct VStack<Content: View>: View {
    public init(alignment: HorizontalAlignment = .center, spacing: CGFloat? = nil, @ViewBuilder content: () -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct HStack<Content: View>: View {
    public init(alignment: VerticalAlignment = .center, spacing: CGFloat? = nil, @ViewBuilder content: () -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct LazyVStack<Content: View>: View {
    public init(alignment: HorizontalAlignment = .center, spacing: CGFloat? = nil, @ViewBuilder content: () -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct ScrollView<Content: View>: View {
    public init(_ axes: Axis.Set = .vertical, showsIndicators: Bool = true, @ViewBuilder content: () -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct ScrollViewProxy {
    public func scrollTo<ID: Hashable>(_ id: ID, anchor: UnitPoint? = nil) {}
}

public struct ScrollViewReader<Content: View>: View {
    public init(@ViewBuilder content: @escaping (ScrollViewProxy) -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct ForEach<Data: RandomAccessCollection, ID: Hashable, Content: View>: View {
    public init(_ data: Data, @ViewBuilder content: @escaping (Data.Element) -> Content)
    where Data.Element: Identifiable, ID == Data.Element.ID {
        preconditionFailure("init réservé à la vérification de compilation")
    }

    public init(_ data: Data, id: KeyPath<Data.Element, ID>, @ViewBuilder content: @escaping (Data.Element) -> Content) {
        preconditionFailure("init réservé à la vérification de compilation")
    }

    public var body: Never { fatalError("jamais évalué") }
}

extension ForEach where Data == Range<Int>, ID == Int {
    public init(_ data: Range<Int>, @ViewBuilder content: @escaping (Int) -> Content) {
        preconditionFailure("init réservé à la vérification de compilation")
    }
}

public struct List<Data: RandomAccessCollection, SelectionValue: Hashable, RowContent: View>: View
where Data.Element == SelectionValue {
    public init(_ data: Data,
                selection: Binding<SelectionValue?>? = nil,
                @ViewBuilder rowContent: @escaping (Data.Element) -> RowContent) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct NavigationSplitView<Sidebar: View, Detail: View>: View {
    public init(@ViewBuilder sidebar: () -> Sidebar, @ViewBuilder detail: () -> Detail) {}
    public var body: Never { fatalError("jamais évalué") }
}

public protocol Shape: View {}

public struct Circle: Shape {
    public init() {}
    public func fill<S: ShapeStyle>(_ content: S) -> Self { self }
    public var body: Never { fatalError("jamais évalué") }
}

public struct RoundedRectangle: Shape {
    public init(cornerRadius: CGFloat, style: RoundedCornerStyle = .circular) {}
    public func fill<S: ShapeStyle>(_ content: S) -> Self { self }
    public var body: Never { fatalError("jamais évalué") }
}

// MARK: - Application et scènes

@MainActor
public protocol Scene {
    associatedtype Body
    var body: Body { get }
}

@MainActor
@resultBuilder
public struct SceneBuilder {
    public static func buildBlock<Content: Scene>(_ content: Content) -> Content { content }
    public static func buildBlock<C0: Scene, C1: Scene>(_ c0: C0, _ c1: C1) -> TupleScene<(C0, C1)> {
        TupleScene((c0, c1))
    }
}

public struct TupleScene<T>: Scene {
    public let value: T
    public init(_ value: T) { self.value = value }
    public var body: Never { fatalError("jamais évalué") }
}

public protocol Commands {}

public struct CommandGroup<Content: View>: Commands {
    public init(replacing placement: CommandGroupPlacement, @ViewBuilder content: () -> Content) {}
}

extension CommandGroup where Content == EmptyView {
    public init(replacing placement: CommandGroupPlacement) {}
}

public struct CommandMenu<Content: View>: Commands {
    public init(_ name: LocalizedStringKey, @ViewBuilder content: () -> Content) {}
    public init<S: StringProtocol>(_ name: S, @ViewBuilder content: () -> Content) {}
}

public struct TupleCommands<T>: Commands {
    public let value: T
    public init(_ value: T) { self.value = value }
}

@MainActor
@resultBuilder
public struct CommandsBuilder {
    public static func buildBlock<C: Commands>(_ content: C) -> C { content }
    public static func buildBlock<C0: Commands, C1: Commands>(_ c0: C0, _ c1: C1) -> TupleCommands<(C0, C1)> {
        TupleCommands((c0, c1))
    }
    public static func buildBlock<C0: Commands, C1: Commands, C2: Commands>(
        _ c0: C0, _ c1: C1, _ c2: C2
    ) -> TupleCommands<(C0, C1, C2)> {
        TupleCommands((c0, c1, c2))
    }
}

public struct CommandGroupPlacement: Equatable {
    public static let newItem = CommandGroupPlacement()
    public static let appInfo = CommandGroupPlacement()
    public static let appSettings = CommandGroupPlacement()
    public static let sidebar = CommandGroupPlacement()
    public static let toolbar = CommandGroupPlacement()
    public static let help = CommandGroupPlacement()
}

extension Scene {
    public func commands<C: Commands>(@CommandsBuilder _ content: () -> C) -> Self { self }
    public func windowToolbarStyle(_ style: WindowToolbarStyle) -> Self { self }
    public func defaultSize(width: CGFloat, height: CGFloat) -> Self { self }
}

public struct WindowGroup<Content: View>: Scene {
    public init(_ titleKey: LocalizedStringKey, @ViewBuilder content: () -> Content) {}
    public init<S: StringProtocol>(_ title: S, @ViewBuilder content: () -> Content) {}
    public init(@ViewBuilder content: () -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

public struct Settings<Content: View>: Scene {
    public init(@ViewBuilder content: () -> Content) {}
    public var body: Never { fatalError("jamais évalué") }
}

@MainActor
public protocol App {
    associatedtype Body: Scene
    @SceneBuilder var body: Body { get }
    init()
}

extension App {
    public static func main() {
        print("L'interface graphique de Technoblade nécessite macOS (SwiftUI).")
        print("Sur cette plateforme, utilisez l'exécutable « technoblade » :")
        print("  technoblade --demo | --chat \"…\" | --connect hôte:port")
    }
}
