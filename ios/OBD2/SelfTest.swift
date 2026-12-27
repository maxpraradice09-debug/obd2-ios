// Only in the simulator build, only when started with OBD_TEST set: plays through the app against a
// pretend adapter (ios/test/fake_car.js) and writes screenshots and a report into Documents.
#if targetEnvironment(simulator)
import UIKit
import WebKit

extension WebViewController {
    var testing: Bool { ProcessInfo.processInfo.environment["OBD_TEST"] != nil }

    func runSelfTest() {
        guard testing, let file = Bundle.main.url(forResource: "selftest", withExtension: "js"),
              let script = try? String(contentsOf: file, encoding: .utf8) else { return }
        web.evaluateJavaScript(script, completionHandler: nil)
    }

    func testMessage(_ name: String, _ value: String) {
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        if name == "testShot" {
            web.takeSnapshot(with: nil) { image, _ in
                try? image?.pngData()?.write(to: folder.appendingPathComponent(value + ".png"))
            }
        } else if name == "testReport" {
            try? Data(value.utf8).write(to: folder.appendingPathComponent("report.json"), options: .atomic)
        }
    }
}
#endif
