import Foundation
import Capacitor
import ARKit

@objc(NativeLidarPlugin)
public class NativeLidarPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativeLidarPlugin"
    public let jsName = "NativeLidar"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "scanVolume", returnType: CAPPluginReturnPromise)
    ]

    @objc func scanVolume(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if !ARWorldTrackingConfiguration.isSupported {
                call.resolve([
                    "volumeMl": 350,
                    "foodDescription": "Simulovaný talíř: Kuřecí prsa s rýží a zeleninou (LiDAR nedostupný)",
                    "simulated": true
                ])
                return
            }

            guard let rootVC = Self.topViewController() else {
                call.reject("Nepodařilo se najít aktivní view controller pro LiDAR skener.")
                return
            }

            let scannerVC = LidarScannerViewController { result in
                switch result {
                case .success(let volumeMl, let foodDescription, let imageBase64):
                    call.resolve([
                        "volumeMl": volumeMl,
                        "foodDescription": foodDescription,
                        "imageBase64": imageBase64,
                        "simulated": false
                    ])
                case .failure(let error):
                    call.reject(error.localizedDescription)
                case .cancelled:
                    call.reject("Uživatel zrušil LiDAR skenování.")
                }
            }

            scannerVC.modalPresentationStyle = .fullScreen
            rootVC.present(scannerVC, animated: true, completion: nil)
        }
    }

    private static func topViewController() -> UIViewController? {
        guard let window = UIApplication.shared.windows.first(where: { $0.isKeyWindow }),
              let root = window.rootViewController else {
            return nil
        }
        var top = root
        while let presented = top.presentedViewController {
            top = presented
        }
        return top
    }
}

public enum LidarScanResult {
    case success(volumeMl: Int, foodDescription: String, imageBase64: String)
    case failure(Error)
    case cancelled
}
