import WebKit
import CoreMotion

/// Prototype (2.13): streams the phone's raw compass sensor to the page for the
/// magnetism check (dev flag `magnet_check`). The page does all the maths.
/// JS sends:     window.webkit.messageHandlers.magnet.postMessage({ action: 'start' | 'stop' })
/// Native sends: window._magnetNativeCallback({ event: 'started', model, hz })
///               window._magnetNativeCallback({ event: 'sample', x, y, z, rot })   (microtesla; rot in rad/s, -1 = no gyro)
///               window._magnetNativeCallback({ event: 'unavailable' })
///
/// Raw magnetometer on purpose: the calibrated field from device motion keeps
/// re-estimating its bias and would slowly cancel the watch we are trying to see.
/// The gyro rate rides along so the page can tell when the phone itself moved
/// (that turns the Earth's field in the phone's frame and spoils the background).
final class MagnetBridge {

    private static let hz = 20.0
    /// The sensor is switched off by itself after this long, in case the page
    /// never sends 'stop' (reload, crash, screen left open).
    private static let maxSeconds = 300.0

    private let motion = CMMotionManager()
    private let queue: OperationQueue = {
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 1
        return q
    }()
    private weak var webView: WKWebView?
    private var stopTimer: Timer?

    func attach(to webView: WKWebView) {
        self.webView = webView
    }

    /// Called on the main thread by the script-message handler.
    func handleMessage(_ body: [String: Any]) {
        switch body["action"] as? String {
        case "start": start()
        case "stop": stop()
        default: break
        }
    }

    private func start() {
        stop()
        guard motion.isMagnetometerAvailable else {
            send(["event": "unavailable"])
            return
        }
        motion.magnetometerUpdateInterval = 1.0 / Self.hz
        if motion.isGyroAvailable {
            motion.gyroUpdateInterval = 1.0 / Self.hz
            motion.startGyroUpdates()
        }
        send(["event": "started", "model": Self.modelIdentifier(), "hz": Self.hz])
        motion.startMagnetometerUpdates(to: queue) { [weak self] data, _ in
            guard let self = self, let field = data?.magneticField else { return }
            var rot = -1.0
            if let r = self.motion.gyroData?.rotationRate {
                rot = (r.x * r.x + r.y * r.y + r.z * r.z).squareRoot()
            }
            guard field.x.isFinite, field.y.isFinite, field.z.isFinite, rot.isFinite else { return }
            self.send(["event": "sample", "x": field.x, "y": field.y, "z": field.z, "rot": rot])
        }
        stopTimer = Timer.scheduledTimer(withTimeInterval: Self.maxSeconds, repeats: false) { [weak self] _ in
            self?.stop()
            self?.send(["event": "stopped"])
        }
    }

    private func stop() {
        stopTimer?.invalidate()
        stopTimer = nil
        if motion.isMagnetometerActive { motion.stopMagnetometerUpdates() }
        if motion.isGyroActive { motion.stopGyroUpdates() }
    }

    private func send(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(
                "window._magnetNativeCallback && window._magnetNativeCallback(\(json));",
                completionHandler: nil
            )
        }
    }

    /// Hardware identifier ("iPhone17,1"): the sensor sits in a different place on
    /// each model, so the prototype shows it beside the readings.
    private static func modelIdentifier() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafePointer(to: &info.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
        }
    }
}
