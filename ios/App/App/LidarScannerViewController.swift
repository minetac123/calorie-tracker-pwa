import UIKit
import ARKit
import SceneKit

public class LidarScannerViewController: UIViewController, ARSCNViewDelegate, ARSessionDelegate {
    
    private var sceneView: ARSCNView!
    private var volumeLabel: UILabel!
    private var volumeField: UITextField!
    private var statusLabel: UILabel!
    private var finishButton: UIButton!
    private var cancelButton: UIButton!
    
    private var completion: (LidarScanResult) -> Void
    private var currentEstimatedVolumeMl: Int = 320
    private var detectedFoodDesc: String = "Skenovaný předmět na stole"
    private var userEditedVolume = false
    private var meshNodes: [UUID: SCNNode] = [:]
    private var scanStatusShown = false
    
    public init(completion: @escaping (LidarScanResult) -> Void) {
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
    }
    
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
    
    public override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
        setupARKit()
    }
    
    public override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        startARSession()
    }
    
    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        sceneView.session.pause()
    }
    
    private func setupUI() {
        view.backgroundColor = .black
        
        sceneView = ARSCNView(frame: view.bounds)
        sceneView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        sceneView.delegate = self
        sceneView.session.delegate = self
        sceneView.automaticallyUpdatesLighting = true
        view.addSubview(sceneView)
        
        let topCard = UIView()
        topCard.translatesAutoresizingMaskIntoConstraints = false
        topCard.backgroundColor = UIColor.black.withAlphaComponent(0.6)
        topCard.layer.cornerRadius = 16
        topCard.layer.borderWidth = 1
        topCard.layer.borderColor = UIColor.white.withAlphaComponent(0.15).cgColor
        topCard.clipsToBounds = true
        view.addSubview(topCard)
        
        statusLabel = UILabel()
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.text = "🎯 Namiřte LiDAR na jídlo nebo předmět..."
        statusLabel.textColor = .white
        statusLabel.font = UIFont.systemFont(ofSize: 15, weight: .medium)
        statusLabel.numberOfLines = 0
        topCard.addSubview(statusLabel)
        
        volumeLabel = UILabel()
        volumeLabel.translatesAutoresizingMaskIntoConstraints = false
        volumeLabel.text = "Odhad objemu z LiDARu: -- ml"
        volumeLabel.textColor = UIColor(red: 0.1, green: 0.9, blue: 0.5, alpha: 1.0)
        volumeLabel.font = UIFont.systemFont(ofSize: 22, weight: .bold)
        topCard.addSubview(volumeLabel)
        
        // LiDAR měří jen orientačně (u vysokých lahví apod. podstřeluje), takže hodnotu
        // necháme uživatele před odesláním na Depříka přepsat na skutečný objem.
        volumeField = UITextField()
        volumeField.translatesAutoresizingMaskIntoConstraints = false
        volumeField.keyboardType = .numberPad
        volumeField.textAlignment = .center
        volumeField.textColor = .white
        volumeField.font = UIFont.systemFont(ofSize: 22, weight: .bold)
        volumeField.backgroundColor = UIColor.white.withAlphaComponent(0.12)
        volumeField.layer.cornerRadius = 10
        volumeField.text = "\(currentEstimatedVolumeMl)"
        volumeField.addTarget(self, action: #selector(volumeEdited), for: .editingChanged)
        topCard.addSubview(volumeField)
        
        let hintLabel = UILabel()
        hintLabel.translatesAutoresizingMaskIntoConstraints = false
        hintLabel.text = "Zelená mřížka ukazuje, co LiDAR snímá (hloubku). Objem můžeš přepsat (ml)."
        hintLabel.textColor = UIColor.white.withAlphaComponent(0.55)
        hintLabel.font = UIFont.systemFont(ofSize: 12, weight: .regular)
        hintLabel.numberOfLines = 0
        topCard.addSubview(hintLabel)
        
        let toolbar = UIToolbar()
        toolbar.sizeToFit()
        toolbar.items = [
            UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
            UIBarButtonItem(title: "Hotovo", style: .done, target: self, action: #selector(dismissKeyboard))
        ]
        volumeField.inputAccessoryView = toolbar
        
        let buttonStack = UIStackView()
        buttonStack.translatesAutoresizingMaskIntoConstraints = false
        buttonStack.axis = .horizontal
        buttonStack.spacing = 16
        buttonStack.distribution = .fillEqually
        view.addSubview(buttonStack)
        
        cancelButton = UIButton(type: .system)
        cancelButton.translatesAutoresizingMaskIntoConstraints = false
        cancelButton.setTitle("Zrušit", for: .normal)
        cancelButton.setTitleColor(.white, for: .normal)
        cancelButton.backgroundColor = UIColor.white.withAlphaComponent(0.2)
        cancelButton.layer.cornerRadius = 14
        cancelButton.titleLabel?.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
        cancelButton.addTarget(self, action: #selector(didTapCancel), for: .touchUpInside)
        buttonStack.addArrangedSubview(cancelButton)
        
        finishButton = UIButton(type: .system)
        finishButton.translatesAutoresizingMaskIntoConstraints = false
        finishButton.setTitle("Hotovo / Skenovat", for: .normal)
        finishButton.setTitleColor(.black, for: .normal)
        finishButton.backgroundColor = UIColor(red: 0.1, green: 0.9, blue: 0.5, alpha: 1.0)
        finishButton.layer.cornerRadius = 14
        finishButton.titleLabel?.font = UIFont.systemFont(ofSize: 16, weight: .bold)
        finishButton.addTarget(self, action: #selector(didTapFinish), for: .touchUpInside)
        buttonStack.addArrangedSubview(finishButton)
        
        NSLayoutConstraint.activate([
            topCard.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            topCard.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            topCard.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            
            statusLabel.topAnchor.constraint(equalTo: topCard.topAnchor, constant: 14),
            statusLabel.leadingAnchor.constraint(equalTo: topCard.leadingAnchor, constant: 16),
            statusLabel.trailingAnchor.constraint(equalTo: topCard.trailingAnchor, constant: -16),
            
            volumeLabel.topAnchor.constraint(equalTo: statusLabel.bottomAnchor, constant: 8),
            volumeLabel.leadingAnchor.constraint(equalTo: topCard.leadingAnchor, constant: 16),
            volumeLabel.trailingAnchor.constraint(equalTo: topCard.trailingAnchor, constant: -16),
            
            volumeField.topAnchor.constraint(equalTo: volumeLabel.bottomAnchor, constant: 8),
            volumeField.leadingAnchor.constraint(equalTo: topCard.leadingAnchor, constant: 16),
            volumeField.trailingAnchor.constraint(equalTo: topCard.trailingAnchor, constant: -16),
            volumeField.heightAnchor.constraint(equalToConstant: 44),
            
            hintLabel.topAnchor.constraint(equalTo: volumeField.bottomAnchor, constant: 6),
            hintLabel.leadingAnchor.constraint(equalTo: topCard.leadingAnchor, constant: 16),
            hintLabel.trailingAnchor.constraint(equalTo: topCard.trailingAnchor, constant: -16),
            hintLabel.bottomAnchor.constraint(equalTo: topCard.bottomAnchor, constant: -14),
            
            buttonStack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16),
            buttonStack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            buttonStack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            buttonStack.heightAnchor.constraint(equalToConstant: 52)
        ])
    }
    
    private func setupARKit() {
        guard ARWorldTrackingConfiguration.isSupported else { return }
        let configuration = ARWorldTrackingConfiguration()
        configuration.planeDetection = [.horizontal]
        if ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) {
            configuration.sceneReconstruction = .mesh
        }
        sceneView.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
    }
    
    private func startARSession() {
        guard ARWorldTrackingConfiguration.isSupported else { return }
        let configuration = ARWorldTrackingConfiguration()
        configuration.planeDetection = [.horizontal]
        if ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) {
            configuration.sceneReconstruction = .mesh
        }
        sceneView.session.run(configuration)
    }
    
    public func renderer(_ renderer: SCNSceneRenderer, didAdd node: SCNNode, for anchor: ARAnchor) {
        guard let meshAnchor = anchor as? ARMeshAnchor else { return }
        updateMeshOverlay(for: meshAnchor)
        recomputeVolumeFromCurrentFrame()
    }
    
    public func renderer(_ renderer: SCNSceneRenderer, didUpdate node: SCNNode, for anchor: ARAnchor) {
        guard let meshAnchor = anchor as? ARMeshAnchor else { return }
        updateMeshOverlay(for: meshAnchor)
        recomputeVolumeFromCurrentFrame()
    }
    
    public func renderer(_ renderer: SCNSceneRenderer, didRemove node: SCNNode, for anchor: ARAnchor) {
        guard let meshAnchor = anchor as? ARMeshAnchor else { return }
        meshNodes[meshAnchor.identifier]?.removeFromParentNode()
        meshNodes.removeValue(forKey: meshAnchor.identifier)
    }
    
    // ARSCNView na rozdíl od RealityKitu nemá .showSceneUnderstanding, takže si mesh
    // (to, co LiDAR změří) kreslíme sami jako zelený drátěný model. Bodové primitivum
    // se v ARSCNView vůbec nevykreslilo, proto jsou to trojúhelníky v režimu .lines.
    private func updateMeshOverlay(for meshAnchor: ARMeshAnchor) {
        let key = meshAnchor.identifier
        let geometry = SCNGeometry(meshGeometry: meshAnchor.geometry)
        let material = SCNMaterial()
        material.diffuse.contents = UIColor(red: 0.1, green: 0.9, blue: 0.5, alpha: 1.0)
        material.lightingModel = .constant
        material.fillMode = .lines
        material.transparency = 0.9
        material.readsFromDepthBuffer = false
        material.writesToDepthBuffer = false
        geometry.materials = [material]
        
        let node: SCNNode
        if let existing = meshNodes[key] {
            node = existing
        } else {
            node = SCNNode()
            sceneView.scene.rootNode.addChildNode(node)
            meshNodes[key] = node
        }
        node.simdTransform = meshAnchor.transform
        node.geometry = geometry
    }
    
    private func currentCameraPosition() -> SIMD3<Float>? {
        guard let t = sceneView.session.currentFrame?.camera.transform else { return nil }
        return SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
    }
    
    private func worldPoints(from meshAnchor: ARMeshAnchor) -> [SIMD3<Float>] {
        let geometry = meshAnchor.geometry
        let vertices = geometry.vertices
        let vertexCount = vertices.count
        let pointer = vertices.buffer.contents()
        let stride = vertices.stride
        let offset = vertices.offset
        var result: [SIMD3<Float>] = []
        result.reserveCapacity(vertexCount)
        for i in 0..<vertexCount {
            // Vrcholy ARKitu jsou těsně za sebou (3 floaty = 12 B), SIMD3<Float> má ale
            // kvůli zarovnání 16 B, takže čtení po SIMD3 by se rozmazávalo přes sebe.
            let vertexPointer = pointer.advanced(by: offset + i * stride)
            let floats = vertexPointer.assumingMemoryBound(to: Float.self)
            let local = SIMD3<Float>(floats[0], floats[1], floats[2])
            let worldPos = meshAnchor.transform * simd_float4(local, 1.0)
            result.append(SIMD3<Float>(worldPos.x, worldPos.y, worldPos.z))
        }
        return result
    }
    
    private func recomputeVolumeFromCurrentFrame() {
        guard let frame = sceneView.session.currentFrame, let camera = currentCameraPosition() else { return }
        var nearby: [SIMD3<Float>] = []
        for case let anchor as ARMeshAnchor in frame.anchors {
            for p in worldPoints(from: anchor) where simd_distance(p, camera) <= 2.0 {
                nearby.append(p)
            }
        }
        guard nearby.count > 80 else { return }
        
        // Výška stolu se odhaduje z mesh samotného (nejhustší vrstva bodů v okolí = stůl),
        // ne z ARPlaneAnchor: ten může chytit podlahu nebo se nestihnout vůbec detectnout.
        var bins: [Int: (sum: Float, count: Int)] = [:]
        for p in nearby {
            let key = Int((p.y * 50).rounded()) // 2cm pásy výšky
            var entry = bins[key] ?? (0, 0)
            entry.sum += p.y
            entry.count += 1
            bins[key] = entry
        }
        guard let tableBin = bins.max(by: { $0.value.count < $1.value.count }) else { return }
        let tableY = tableBin.value.sum / Float(tableBin.value.count)
        
        let objectPoints = nearby.filter { p in
            let h = p.y - tableY
            // Původní strop 15 cm odřezával vysoké předměty (lahev, sklenici); 45 cm
            // pokryje i půllitrové a větší láhve, aniž by do objemu spadl strop místnosti.
            return h > 0.01 && h < 0.45
        }
        guard objectPoints.count > 50 else { return }
        let avgHeight = objectPoints.reduce(Float(0)) { $0 + ($1.y - tableY) } / Float(objectPoints.count)
        // Původní koeficient 12000 dal už při 50 bodech přes 6 litrů, takže se
        // výsledek vždycky zastavil na stropu 1500 ml. 100 drží ~100 bodům (3 cm) ~300 ml.
        let estimatedVolumeCc = Double(objectPoints.count) * Double(avgHeight) * 100.0
        let calculatedMl = max(50, min(1500, Int(estimatedVolumeCc)))
        
        currentEstimatedVolumeMl = calculatedMl
        detectedFoodDesc = "Skenovaný předmět (LiDAR 3D mesh: \(objectPoints.count) bodů)"
        
        DispatchQueue.main.async {
            self.volumeLabel.text = "Odhad objemu z LiDARu: ~\(calculatedMl) ml"
            if !self.userEditedVolume && !self.volumeField.isFirstResponder {
                self.volumeField.text = "\(calculatedMl)"
            }
            if !self.scanStatusShown {
                self.scanStatusShown = true
                self.statusLabel.text = "✅ Skenuji předmět – zelená mřížka ukazuje, co LiDAR zachytil."
            }
        }
    }
    
    @objc private func volumeEdited() {
        userEditedVolume = true
    }
    
    @objc private func dismissKeyboard() {
        view.endEditing(true)
    }
    
    @objc private func didTapCancel() {
        dismiss(animated: true) {
            self.completion(.cancelled)
        }
    }
    
    @objc private func didTapFinish() {
        view.endEditing(true)
        let typed = Int((volumeField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)) ?? currentEstimatedVolumeMl
        let finalMl = max(50, min(3000, typed))
        currentEstimatedVolumeMl = finalMl
        // Snímek AR scény (bez UI) posíláme spolu s objemem, aby Depřík poznal, CO je
        // na talíři — z pouhého čísla uhodí i 900 kcal na sklenici vody.
        let snapshot = sceneView.snapshot()
        let photoBase64 = snapshot.jpegData(compressionQuality: 0.6)?.base64EncodedString() ?? ""
        dismiss(animated: true) {
            self.completion(.success(volumeMl: finalMl, foodDescription: self.detectedFoodDesc, imageBase64: photoBase64))
        }
    }
}

private extension SCNGeometry {
    convenience init(meshGeometry: ARMeshGeometry) {
        let vertices = meshGeometry.vertices
        let faces = meshGeometry.faces
        let vertexSource = SCNGeometrySource(
            buffer: vertices.buffer,
            vertexFormat: vertices.format,
            semantic: .vertex,
            vertexCount: vertices.count,
            dataOffset: vertices.offset,
            dataStride: vertices.stride
        )
        let faceData = Data(bytes: faces.buffer.contents(), count: faces.buffer.length)
        let element = SCNGeometryElement(
            data: faceData,
            primitiveType: .triangles,
            primitiveCount: faces.count,
            bytesPerIndex: faces.bytesPerIndex
        )
        self.init(sources: [vertexSource], elements: [element])
    }
}
