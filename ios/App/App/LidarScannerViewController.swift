import UIKit
import ARKit
import SceneKit

public class LidarScannerViewController: UIViewController, ARSCNViewDelegate, ARSessionDelegate {
    
    private var sceneView: ARSCNView!
    private var volumeLabel: UILabel!
    private var statusLabel: UILabel!
    private var finishButton: UIButton!
    private var cancelButton: UIButton!
    
    private var completion: (LidarScanResult) -> Void
    private var detectedTableHeight: Float? = nil
    private var currentEstimatedVolumeMl: Int = 320
    private var detectedFoodDesc: String = "Jídlo na talíři"
    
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
        statusLabel.text = "🎯 Namiřte LiDAR na talíř s jídlem..."
        statusLabel.textColor = .white
        statusLabel.font = UIFont.systemFont(ofSize: 15, weight: .medium)
        statusLabel.numberOfLines = 0
        topCard.addSubview(statusLabel)
        
        volumeLabel = UILabel()
        volumeLabel.translatesAutoresizingMaskIntoConstraints = false
        volumeLabel.text = "Odhad objemu: -- ml"
        volumeLabel.textColor = UIColor(red: 0.1, green: 0.9, blue: 0.5, alpha: 1.0)
        volumeLabel.font = UIFont.systemFont(ofSize: 22, weight: .bold)
        topCard.addSubview(volumeLabel)
        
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
            volumeLabel.bottomAnchor.constraint(equalTo: topCard.bottomAnchor, constant: -14),
            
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
                self.statusLabel.text = "✅ Stůl detekován. Skenuji objem talíře..."
            }
        }
    }
    
    public func renderer(_ renderer: SCNSceneRenderer, didUpdate node: SCNNode, for anchor: ARAnchor) {
        if let meshAnchor = anchor as? ARMeshAnchor {
            computeVolume(from: meshAnchor)
        }
    }
    
    private func computeVolume(from meshAnchor: ARMeshAnchor) {
        let geometry = meshAnchor.geometry
        let vertices = geometry.vertices
        let vertexCount = vertices.count
        let pointer = vertices.buffer.contents()
        let stride = vertices.stride
        
        var pointsAboveTable: Int = 0
        var totalHeightAboveTable: Float = 0.0
        let tableY = detectedTableHeight ?? 0.0
        let offset = geometry.vertices.offset
        
        for i in 0..<vertexCount {
            // VRCHOLY ARKitu jsou těsně za sebou (3 floaty = 12 B), SIMD3<Float> má ale
            // kvůli zarovnání 16 B, takže čtení po SIMD3 by se rozmazávalo přes sebe.
            let vertexPointer = pointer.advanced(by: offset + i * stride)
            let floats = vertexPointer.assumingMemoryBound(to: Float.self)
            let vertex = SIMD3<Float>(floats[0], floats[1], floats[2])
            let worldPos = meshAnchor.transform * simd_float4(vertex, 1.0)
            let y = worldPos.y
            
            if y > tableY + 0.01 && y < tableY + 0.15 {
                pointsAboveTable += 1
                totalHeightAboveTable += (y - tableY)
            }
        }
        
        if pointsAboveTable > 50 {
            let avgHeight = totalHeightAboveTable / Float(pointsAboveTable)
            // Původní koeficient 12000 dal už při 50 bodech přes 6 litrů, takže se
            // výsledek vždycky zastavil na stropu 1500 ml. 100 drží ~100 bodům (3 cm) ~300 ml.
            let estimatedVolumeCc = Double(pointsAboveTable) * Double(avgHeight) * 100.0
            let calculatedMl = max(50, min(1500, Int(estimatedVolumeCc)))
            
            currentEstimatedVolumeMl = calculatedMl
            detectedFoodDesc = "Talíř s jídlem (LiDAR 3D mesh: \(pointsAboveTable) bodů)"
            
            DispatchQueue.main.async {
                self.volumeLabel.text = "Odhad objemu: ~\(calculatedMl) ml"
            }
        }
    }
    
    @objc private func didTapCancel() {
        dismiss(animated: true) {
            self.completion(.cancelled)
        }
    }
    
    @objc private func didTapFinish() {
        dismiss(animated: true) {
            self.completion(.success(volumeMl: self.currentEstimatedVolumeMl, foodDescription: self.detectedFoodDesc))
        }
    }
}
