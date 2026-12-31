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
    private var detectedTableHeight: Float? = nil
    private var currentEstimatedVolumeMl: Int = 320
    private var detectedFoodDesc: String = "Skenovaný předmět na stole"
    private var userEditedVolume = false
    private var dotNodes: [UUID: SCNNode] = [:]
    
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
        hintLabel.text = "Zelené tečky ukazují, co LiDAR snímá. Objem můžeš přepsat (ml)."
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
        if let planeAnchor = anchor as? ARPlaneAnchor, planeAnchor.alignment == .horizontal {
            let tableY = planeAnchor.transform.columns.3.y
            detectedTableHeight = tableY
            DispatchQueue.main.async {
                self.statusLabel.text = "✅ Stůl detekován. Skenuji předmět – zelené tečky ukazují, co LiDAR snímá."
            }
        }
        if let meshAnchor = anchor as? ARMeshAnchor {
            handleMeshUpdate(meshAnchor)
        }
    }
    
    public func renderer(_ renderer: SCNSceneRenderer, didUpdate node: SCNNode, for anchor: ARAnchor) {
        if let meshAnchor = anchor as? ARMeshAnchor {
            handleMeshUpdate(meshAnchor)
        }
    }
    
    public func renderer(_ renderer: SCNSceneRenderer, didRemove node: SCNNode, for anchor: ARAnchor) {
        if let meshAnchor = anchor as? ARMeshAnchor {
            dotNodes[meshAnchor.identifier]?.removeFromParentNode()
            dotNodes.removeValue(forKey: meshAnchor.identifier)
        }
    }
    
    private func handleMeshUpdate(_ meshAnchor: ARMeshAnchor) {
        let camera = currentCameraPosition()
        let points = objectPoints(from: meshAnchor, camera: camera)
        updateScanDots(for: meshAnchor, points: points)
        computeVolume(from: points)
    }
    
    private func currentCameraPosition() -> SIMD3<Float>? {
        guard let t = sceneView.session.currentFrame?.camera.transform else { return nil }
        return SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
    }
    
    // Vrátí světové pozice bodů, které skener považuje za skenovaný předmět: nad stolem
    // (1–45 cm) a do 1,2 m od kamery, aby do objemu nespadly vzdálené stěny ve stejné výšce.
    private func objectPoints(from meshAnchor: ARMeshAnchor, camera: SIMD3<Float>?) -> [SIMD3<Float>] {
        guard let tableY = detectedTableHeight else { return [] }
        let geometry = meshAnchor.geometry
        let vertices = geometry.vertices
        let vertexCount = vertices.count
        let pointer = vertices.buffer.contents()
        let stride = vertices.stride
        let offset = vertices.offset
        var result: [SIMD3<Float>] = []
        result.reserveCapacity(64)
        
        for i in 0..<vertexCount {
            // Vrcholy ARKitu jsou těsně za sebou (3 floaty = 12 B), SIMD3<Float> má ale
            // kvůli zarovnání 16 B, takže čtení po SIMD3 by se rozmazávalo přes sebe.
            let vertexPointer = pointer.advanced(by: offset + i * stride)
            let floats = vertexPointer.assumingMemoryBound(to: Float.self)
            let vertex = SIMD3<Float>(floats[0], floats[1], floats[2])
            let worldPos = meshAnchor.transform * simd_float4(vertex, 1.0)
            let world = SIMD3<Float>(worldPos.x, worldPos.y, worldPos.z)
            let height = world.y - tableY
            
            // Původní strop 15 cm odřezával vysoké předměty (lahev, sklenici); 45 cm
            // pokryje i půllitrové a větší láhve, aniž by do objemu spadl strop místnosti.
            if height > 0.01 && height < 0.45 {
                if let cam = camera, simd_distance(world, cam) > 1.2 { continue }
                result.append(world)
            }
        }
        return result
    }
    
    private func updateScanDots(for meshAnchor: ARMeshAnchor, points: [SIMD3<Float>]) {
        let key = meshAnchor.identifier
        guard !points.isEmpty else {
            dotNodes[key]?.removeFromParentNode()
            dotNodes.removeValue(forKey: key)
            return
        }
        let vectors = points.map { SCNVector3(x: $0.x, y: $0.y, z: $0.z) }
        let source = SCNGeometrySource(vertices: vectors)
        let element = SCNGeometryElement(data: nil, primitiveType: .point, primitiveCount: vectors.count, bytesPerIndex: 0)
        let geometry = SCNGeometry(sources: [source], elements: [element])
        let material = SCNMaterial()
        material.diffuse.contents = UIColor(red: 0.1, green: 0.9, blue: 0.5, alpha: 1.0)
        material.lightingModel = .constant
        material.pointSize = 6
        material.readsFromDepthBuffer = true
        material.writesToDepthBuffer = false
        geometry.materials = [material]
        
        let node: SCNNode
        if let existing = dotNodes[key] {
            node = existing
        } else {
            node = SCNNode()
            sceneView.scene.rootNode.addChildNode(node)
            dotNodes[key] = node
        }
        node.geometry = geometry
    }
    
    private func computeVolume(from points: [SIMD3<Float>]) {
        guard let tableY = detectedTableHeight, points.count > 50 else { return }
        let pointsAboveTable = points.count
        let totalHeightAboveTable = points.reduce(Float(0)) { $0 + ($1.y - tableY) }
        let avgHeight = totalHeightAboveTable / Float(pointsAboveTable)
        // Původní koeficient 12000 dal už při 50 bodech přes 6 litrů, takže se
        // výsledek vždycky zastavil na stropu 1500 ml. 100 drží ~100 bodům (3 cm) ~300 ml.
        let estimatedVolumeCc = Double(pointsAboveTable) * Double(avgHeight) * 100.0
        let calculatedMl = max(50, min(1500, Int(estimatedVolumeCc)))
        
        currentEstimatedVolumeMl = calculatedMl
        detectedFoodDesc = "Skenovaný předmět (LiDAR 3D mesh: \(pointsAboveTable) bodů)"
        
        DispatchQueue.main.async {
            self.volumeLabel.text = "Odhad objemu z LiDARu: ~\(calculatedMl) ml"
            if !self.userEditedVolume && !self.volumeField.isFirstResponder {
                self.volumeField.text = "\(calculatedMl)"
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
