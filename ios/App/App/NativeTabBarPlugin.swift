import Foundation
import Capacitor

/// Most mezi JS a nativním SwiftUI UnionTabView tab barem.
@objc(NativeTabBarPlugin)
public class NativeTabBarPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativeTabBarPlugin"
    public let jsName = "NativeTabBar"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setVisible", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setActiveTab", returnType: CAPPluginReturnPromise)
    ]

    @objc func setVisible(_ call: CAPPluginCall) {
        let visible = call.getBool("visible") ?? true
        FitAIBridgeViewController.shared?.setTabBarVisible(visible)
        call.resolve()
    }

    @objc func setActiveTab(_ call: CAPPluginCall) {
        if let tab = call.getString("tab") {
            FitAIBridgeViewController.shared?.setActiveTab(tab)
        }
        call.resolve()
    }
}
