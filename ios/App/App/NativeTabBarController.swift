import UIKit
import SwiftUI
import Capacitor

/// Stav sdílený mezi UIKit bridgem (Capacitor) a SwiftUI spodní lištou ve stylu UnionTabView.
final class NativeTabBarModel: ObservableObject {
    @Published var selectedIndex: Int = 0
    @Published var isVisible: Bool = false

    var onSelectTab: ((Int) -> Void)?
    var onTapPlus: (() -> Void)?

    // Držíme je jako property: nově vytvořený generátor těsně před použitím
    // nestihne Taptic engine připravit, takže by haptika byla pomalá/náhodná.
    let selectionFeedbackGenerator = UISelectionFeedbackGenerator()
    let lightImpactFeedbackGenerator = UIImpactFeedbackGenerator(style: .light)
    let mediumImpactFeedbackGenerator = UIImpactFeedbackGenerator(style: .medium)
}

/// Průhledný overlay nad WKWebView: zachytí dotyk jen uvnitř kapsle tab baru
/// a tlačítka `+`, všechno kolem propustí dolů do webu.
private final class PassthroughView: UIView {
    // Hosting view vyplňuje celý 72pt proužek, takže prosté „hit !== self"
    // by spolykalo i dotyky na průhledných místech (a při isVisible=false
    // celý proužek) a web pod ním by je nikdy nedostal. Proto vracíme
    // hosting view jen uvnitř skutečných rámů kapsle a tlačítka +, které
    // odpovídají layoutu ve FitAIUnionTabBarView (padding 16/6, spacing 10,
    // výška 58) — počítáno z aktuálních bounds, takže sedí i po rotaci.
    weak var hostingView: UIView?
    var isVisibleProvider: (() -> Bool)?

    private let horizontalPadding: CGFloat = 16
    private let bottomPadding: CGFloat = 6
    private let spacing: CGFloat = 10
    private let controlHeight: CGFloat = 58

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let hostingView, isVisibleProvider?() == true else { return nil }
        let controlY = bounds.height - bottomPadding - controlHeight
        let plusFrame = CGRect(
            x: bounds.width - horizontalPadding - controlHeight,
            y: controlY,
            width: controlHeight,
            height: controlHeight
        )
        let capsuleWidth = max(0, bounds.width - 2 * horizontalPadding - spacing - controlHeight)
        let capsuleFrame = CGRect(
            x: horizontalPadding,
            y: controlY,
            width: capsuleWidth,
            height: controlHeight
        )
        guard capsuleFrame.contains(point) || plusFrame.contains(point) else { return nil }
        return hostingView
    }
}

/// Nativní hostující controller místo výchozího CAPBridgeViewControlleru,
/// aby bylo možné připnout nativní SwiftUI iOS 26 Liquid Glass tab bar nad WebView.
@objc(FitAIBridgeViewController)
public class FitAIBridgeViewController: CAPBridgeViewController {
    static weak var shared: FitAIBridgeViewController?

    let tabBarModel = NativeTabBarModel()
    private var tabHostingController: UIHostingController<FitAIUnionTabBarView>?

    public override func viewDidLoad() {
        super.viewDidLoad()
        FitAIBridgeViewController.shared = self

        tabBarModel.onSelectTab = { [weak self] index in
            self?.dispatchTabToWeb(index: index)
        }
        tabBarModel.onTapPlus = { [weak self] in
            self?.dispatchPlusToWeb()
        }

        installNativeTabBar()
    }

    private func installNativeTabBar() {
        let rootView = FitAIUnionTabBarView(model: tabBarModel)
        let hosting = UIHostingController(rootView: rootView)
        hosting.view.backgroundColor = .clear

        let container = PassthroughView()
        container.backgroundColor = .clear
        container.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(container)

        addChild(hosting)
        hosting.view.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(hosting.view)
        hosting.didMove(toParent: self)

        container.hostingView = hosting.view
        container.isVisibleProvider = { [weak self] in
            self?.tabBarModel.isVisible ?? false
        }

        NSLayoutConstraint.activate([
            container.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            container.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            container.heightAnchor.constraint(equalToConstant: 72),

            hosting.view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            hosting.view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            hosting.view.topAnchor.constraint(equalTo: container.topAnchor),
            hosting.view.bottomAnchor.constraint(equalTo: container.bottomAnchor)
        ])

        tabHostingController = hosting
    }

    func setTabBarVisible(_ visible: Bool) {
        DispatchQueue.main.async {
            withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                self.tabBarModel.isVisible = visible
            }
        }
    }

    func setActiveTab(_ name: String) {
        let idx: Int
        switch name {
        case "dashboard": idx = 0
        case "plan": idx = 1
        case "coach": idx = 2
        case "settings": idx = 3
        default: return
        }
        DispatchQueue.main.async {
            if self.tabBarModel.selectedIndex != idx {
                withAnimation(.spring(response: 0.28, dampingFraction: 0.82)) {
                    self.tabBarModel.selectedIndex = idx
                }
            }
        }
    }

    private func dispatchTabToWeb(index: Int) {
        let js: String
        switch index {
        case 0: js = "window.switchAppScreen && window.switchAppScreen('screen-dashboard');"
        case 1: js = "window.switchAppScreen && window.switchAppScreen('screen-plan');"
        case 2: js = "window.switchAppScreen && window.switchAppScreen('screen-coach');"
        case 3: js = "window.switchAppScreen && window.switchAppScreen('screen-settings');"
        default: return
        }
        DispatchQueue.main.async {
            self.bridge?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func dispatchPlusToWeb() {
        let js = "if (window.openFoodLogSheet) { window.openFoodLogSheet(); } else if (window.switchAppScreen) { window.switchAppScreen('screen-add'); }"
        DispatchQueue.main.async {
            self.bridge?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}

private struct FitAITabItem: Identifiable {
    let id: Int
    let title: String
    let icon: String
}

/// Plovoucí spodní lišta ve stylu unionst/union-tab-view:
/// na iOS 26+ pravé `.glassEffect(.regular.interactive())`, na starším iOS čisté `.ultraThinMaterial`.
struct FitAIUnionTabBarView: View {
    @ObservedObject var model: NativeTabBarModel
    @State private var dragIndex: Int? = nil

    private let items: [FitAITabItem] = [
        FitAITabItem(id: 0, title: "Přehled", icon: "house"),
        FitAITabItem(id: 1, title: "Plán", icon: "checklist"),
        FitAITabItem(id: 2, title: "Kouč", icon: "bubble.left"),
        FitAITabItem(id: 3, title: "Více", icon: "gearshape")
    ]

    private var activeIndex: Int {
        dragIndex ?? model.selectedIndex
    }

    var body: some View {
        if model.isVisible {
            HStack(spacing: 10) {
                capsuleBar
                plusButton
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 6)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    private var capsuleBar: some View {
        GeometryReader { geo in
            let slotWidth = (geo.size.width - 8) / CGFloat(items.count)
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.white.opacity(0.14))
                    .overlay(
                        Capsule()
                            .stroke(Color.white.opacity(0.16), lineWidth: 0.5)
                    )
                    .frame(width: max(slotWidth, 0), height: geo.size.height - 8)
                    .offset(x: 4 + CGFloat(activeIndex) * slotWidth)
                    .animation(.spring(response: 0.28, dampingFraction: 0.80), value: activeIndex)

                HStack(spacing: 0) {
                    ForEach(items) { item in
                        let isSelected = activeIndex == item.id
                        VStack(spacing: 2) {
                            Image(systemName: item.icon)
                                .font(.system(size: 17, weight: isSelected ? .semibold : .regular))
                            Text(item.title)
                                .font(.system(size: 10, weight: isSelected ? .semibold : .medium))
                        }
                        .foregroundColor(isSelected ? .white : Color.white.opacity(0.55))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            selectTab(item.id)
                        }
                    }
                }
                .padding(.horizontal, 4)
            }
            .contentShape(Capsule())
            .gesture(
                DragGesture(minimumDistance: 6)
                    .onChanged { value in
                        let raw = Int(floor((value.location.x - 4) / max(slotWidth, 1)))
                        let clamped = max(0, min(items.count - 1, raw))
                        if dragIndex != clamped {
                            dragIndex = clamped
                            model.selectionFeedbackGenerator.prepare()
                            model.selectionFeedbackGenerator.selectionChanged()
                        }
                    }
                    .onEnded { value in
                        let raw = Int(floor((value.location.x - 4) / max(slotWidth, 1)))
                        let clamped = max(0, min(items.count - 1, raw))
                        dragIndex = nil
                        selectTab(clamped)
                    }
            )
        }
        .frame(height: 58)
        .modifier(UnionGlassCapsuleModifier())
    }

    private var plusButton: some View {
        Button {
            model.mediumImpactFeedbackGenerator.prepare()
            model.mediumImpactFeedbackGenerator.impactOccurred()
            model.onTapPlus?()
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 21, weight: .semibold))
                .foregroundColor(.white)
                .frame(width: 58, height: 58)
        }
        .buttonStyle(.plain)
        .modifier(UnionGlassCircleModifier())
    }

    private func selectTab(_ index: Int) {
        model.lightImpactFeedbackGenerator.prepare()
        model.lightImpactFeedbackGenerator.impactOccurred()
        withAnimation(.spring(response: 0.28, dampingFraction: 0.80)) {
            model.selectedIndex = index
        }
        model.onSelectTab?(index)
    }
}

private struct UnionGlassCapsuleModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            content
                .glassEffect(.regular.interactive(), in: .capsule)
        } else {
            fallback(content)
        }
        #else
        fallback(content)
        #endif
    }

    @ViewBuilder
    private func fallback(_ content: Content) -> some View {
        content
            .background(
                Capsule()
                    .fill(.ultraThinMaterial)
                    .overlay(Capsule().fill(Color(red: 0.08, green: 0.08, blue: 0.10).opacity(0.55)))
            )
            .overlay(
                Capsule()
                    .stroke(Color.white.opacity(0.15), lineWidth: 0.8)
            )
            .shadow(color: Color.black.opacity(0.45), radius: 16, x: 0, y: 8)
    }
}

private struct UnionGlassCircleModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            content
                .glassEffect(.regular.interactive(), in: .circle)
        } else {
            fallback(content)
        }
        #else
        fallback(content)
        #endif
    }

    @ViewBuilder
    private func fallback(_ content: Content) -> some View {
        content
            .background(
                Circle()
                    .fill(.ultraThinMaterial)
                    .overlay(Circle().fill(Color(red: 0.08, green: 0.08, blue: 0.10).opacity(0.55)))
            )
            .overlay(
                Circle()
                    .stroke(Color.white.opacity(0.16), lineWidth: 0.8)
            )
            .shadow(color: Color.black.opacity(0.45), radius: 16, x: 0, y: 8)
    }
}
