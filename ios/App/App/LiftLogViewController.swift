import Capacitor

/// The web view, plus the plugins that live in this app instead of in an npm package.
class LiftLogViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(HealthPlugin())
        bridge?.registerPluginInstance(LiveActivityPlugin())
        bridge?.registerPluginInstance(WatchWorkoutPlugin())
    }
}
