import ExternalAccessory
import UIKit
import WebKit

/// What the page asks of the phone. The other side of this is bridge.js and src/native.js.
extension WebViewController: WKScriptMessageHandler {

    /// Runs before the page: the bridge, already knowing which adapters are connected.
    func startScript() -> String {
        let file = Bundle.main.url(forResource: "bridge", withExtension: "js")
        let bridge = file.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
        return "window.__iosDevicesNow = \(json(devicesJSON()));\n" + bridge
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let name = body["m"] as? String else { return }
        let args = body["a"] as? [Any] ?? []
        func text(_ i: Int) -> String { i < args.count ? args[i] as? String ?? "" : "" }
        func number(_ i: Int) -> Int { i < args.count ? (args[i] as? NSNumber)?.intValue ?? 0 : 0 }

        switch name {
        case "connect":
            connect(id: number(0), address: text(1))
        case "write":
            if let live = current, live.id == number(0) { live.link.send(Data(text(1).utf8)) }
        case "close":
            if current?.id == number(0) { closeCurrent() }
        case "search":
            startSearch()
        case "stopSearch":
            stopSearch()
        case "pair":
            pairAccessory()
        case "settings":
            openSettings()
        case "copy":
            UIPasteboard.general.string = text(0)
        case "share":
            share(text(1))
        case "save":
            save(name: text(0), text: text(1))
        case "openUrl":
            if let url = URL(string: text(0)), url.scheme == "https" || url.scheme == "http" { UIApplication.shared.open(url) }
        case "bars":
            setBars(dark: number(0) != 0)
        case "immersive":
            setImmersive(number(0) != 0)
        default:
            #if targetEnvironment(simulator)
            testMessage(name, text(0))
            #endif
            break
        }
    }

    func js(_ script: String) {
        DispatchQueue.main.async { [weak self] in self?.web.evaluateJavaScript(script, completionHandler: nil) }
    }

    func json(_ value: Any) -> String {
        let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "null"
    }

    // MARK: - MFi adapters connected to the phone

    func devicesJSON() -> String {
        let list = AccessoryLink.connected().map { ["name": $0.name, "address": AccessoryLink.address(of: $0)] }
        return json(["list": list])
    }

    func watchAccessories() {
        EAAccessoryManager.shared().registerForLocalNotifications()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(accessoryAppeared(_:)), name: .EAAccessoryDidConnect, object: nil)
        center.addObserver(self, selector: #selector(accessoryLeft(_:)), name: .EAAccessoryDidDisconnect, object: nil)
    }

    private func tellDevices() {
        js("window.__iosDevices && __iosDevices(\(json(devicesJSON())))")
    }

    @objc func accessoryAppeared(_ note: Notification) {
        tellDevices()
    }

    @objc func accessoryLeft(_ note: Notification) {
        if let gone = note.userInfo?[EAAccessoryKey] as? EAAccessory,
           let link = current?.link as? AccessoryLink, link.accessory.connectionID == gone.connectionID {
            link.lost()
        }
        tellDevices()
    }

    /// iOS's own list of nearby accessories, to pair one without leaving the app.
    func pairAccessory() {
        EAAccessoryManager.shared().showBluetoothAccessoryPicker(withNameFilter: nil) { _ in }
    }

    // MARK: - search: Bluetooth LE nearby and adapters on the WiFi

    // Everything found is passed on as it turns up; __native.searched() says when both searches are over.
    func startSearch() {
        stopSearch()
        let run = searchRun
        var left = 1                               // searches still running, plus one for this function
        var summary: [String: Any] = ["wifi": false, "bluetooth": "NONE"]
        func finished() {
            guard run == searchRun else { return }
            left -= 1
            if left == 0 { js("__native.searched(\(json(summary)))") }
        }

        left += 1
        Radio.shared.whenReady { [weak self] state in
            guard let self = self, run == self.searchRun else { return }
            summary["bluetooth"] = state
            guard state == "OK" else { finished(); return }
            Radio.shared.scan { id, name in self.found(run, name: name, address: "ble:" + id.uuidString, kind: "ble") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
                guard run == self.searchRun else { return }
                Radio.shared.stopScan()
                finished()
            }
        }

        var places: [String] = []
        if let gateway = Wifi.gatewayGuess() {
            places = Wifi.candidates(gateway: gateway)
            summary["wifi"] = true
        }
        #if targetEnvironment(simulator)
        if testing {
            places.insert("127.0.0.1:35000", at: 0)
            summary["wifi"] = true
        }
        #endif
        for place in places {
            left += 1
            Wifi.probe(place, timeout: 2.5) { [weak self] said in
                if let said = said { self?.found(run, name: "กล่อง WiFi (\(said))", address: "wifi:" + place, kind: "wifi") }
                finished()
            }
        }
        finished()
    }

    private func found(_ run: Int, name: String, address: String, kind: String) {
        guard run == searchRun else { return }
        js("__native.found(\(json(["name": name, "address": address, "kind": kind])))")
    }

    func stopSearch() {
        searchRun += 1
        Radio.shared.stopScan()
    }

    // MARK: - the adapter

    /// `address` is "wifi:host:port", "ble:<id>" or "mfi:<serial number>".
    func connect(id: Int, address: String) {
        stopSearch()
        closeCurrent()
        var opened = false
        let events = LinkEvents(
            opened: { [weak self] in
                opened = true
                self?.js("__native.open(\(id))")
            },
            data: { [weak self] data in
                self?.js("__native.data(\(id),'\(data.base64EncodedString())')")
            },
            ended: { [weak self] why in
                guard let self = self else { return }
                if opened {
                    self.js("__native.closed(\(id))")
                } else {
                    self.js("__native.fail(\(id),\(self.json(why ?? "closed")))")
                }
            })

        var link: AdapterLink?
        if address.hasPrefix("wifi:") {
            link = WifiLink(place: String(address.dropFirst(5)), events: events)
        } else if address.hasPrefix("ble:") {
            if let uuid = UUID(uuidString: String(address.dropFirst(4))) { link = BleLink(id: uuid, events: events) }
        } else if let accessory = AccessoryLink.connected().first(where: { AccessoryLink.address(of: $0) == address }) {
            link = AccessoryLink(accessory: accessory, events: events)
        }
        guard let adapter = link else {
            events.ended("NOT_CONNECTED")
            return
        }
        current = (id: id, link: adapter)
        adapter.start()
    }

    func closeCurrent() {
        current?.link.stop()
        current = nil
    }

    // MARK: - settings, sharing, files

    func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    func share(_ text: String) {
        let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        present(sheet, animated: true)
    }

    /// Writes into the app's folder, which the Files app shows.
    func save(name: String, text: String) {
        let safe = name.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        try? Data(text.utf8).write(to: folder.appendingPathComponent(safe), options: .atomic)
    }
}
