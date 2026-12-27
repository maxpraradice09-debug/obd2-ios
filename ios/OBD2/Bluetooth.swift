import CoreBluetooth
import Foundation

/// Bluetooth LE: for adapters that are not made for iPhone (MFi), or are switched to BLE.
final class Radio: NSObject, CBCentralManagerDelegate {
    static let shared = Radio()

    private var central: CBCentralManager?
    private var waiting: [(String) -> Void] = []
    private var found: ((UUID, String) -> Void)?
    private var seen: [UUID: CBPeripheral] = [:]
    private var links: [UUID: BleLink] = [:]

    /// Answers "OK", "OFF", "PERMISSION" or "NONE". The first call is when iOS asks for Bluetooth permission.
    func whenReady(_ done: @escaping (String) -> Void) {
        let manager = central ?? CBCentralManager(delegate: self, queue: .main)
        central = manager
        if let state = Radio.word(manager.state) { done(state) } else { waiting.append(done) }
    }

    private static func word(_ state: CBManagerState) -> String? {
        switch state {
        case .poweredOn: return "OK"
        case .poweredOff: return "OFF"
        case .unauthorized: return "PERMISSION"
        case .unsupported: return "NONE"
        default: return nil   // not known yet
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard let state = Radio.word(central.state) else { return }
        let ready = waiting
        waiting = []
        ready.forEach { $0(state) }
        if state != "OK" { Array(links.values).forEach { $0.lost("Bluetooth " + state) } }
    }

    func scan(_ found: @escaping (UUID, String) -> Void) {
        self.found = found
        central?.scanForPeripherals(withServices: nil, options: nil)
    }

    func stopScan() {
        found = nil
        if central?.state == .poweredOn { central?.stopScan() }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard let name = peripheral.name ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String),
              !name.isEmpty else { return }
        seen[peripheral.identifier] = peripheral
        found?(peripheral.identifier, name)
    }

    func device(_ id: UUID) -> CBPeripheral? {
        seen[id] ?? central?.retrievePeripherals(withIdentifiers: [id]).first
    }

    func connect(_ device: CBPeripheral, for link: BleLink) {
        links[device.identifier] = link
        central?.connect(device, options: nil)
    }

    func disconnect(_ device: CBPeripheral) {
        links[device.identifier] = nil
        if central?.state == .poweredOn { central?.cancelPeripheralConnection(device) }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        links[peripheral.identifier]?.connected()
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        links[peripheral.identifier]?.lost(error?.localizedDescription)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        links[peripheral.identifier]?.lost(error?.localizedDescription)
    }
}

/// One BLE adapter. Which pair of channels carries the text differs between makes,
/// so each likely pair is asked "ATI" until one answers.
final class BleLink: NSObject, AdapterLink, CBPeripheralDelegate {
    // the same services, in the same order, as BLE_SERVICES in src/core.js
    private static let likely: [CBUUID] = [
        "18F0", "E7810A71-73AE-499D-8C15-FAA9AEF0C3F2", "FFF0", "FFE0",
        "49535343-FE7D-4AE5-8FA9-9FAFD205E455", "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"
    ].map { CBUUID(string: $0) }

    private let id: UUID
    private let events: LinkEvents
    private var device: CBPeripheral?
    private var pairs: [(rx: CBCharacteristic, tx: CBCharacteristic)] = []
    private var rx: CBCharacteristic?
    private var tx: CBCharacteristic?
    private var unread = 0        // services whose channels are still being listed
    private var reply = ""
    private var attempt = 0
    private var opened = false
    private var done = false

    init(id: UUID, events: LinkEvents) {
        self.id = id
        self.events = events
        super.init()
    }

    func start() {
        Radio.shared.whenReady { [weak self] state in
            guard let self = self, !self.done else { return }
            guard state == "OK" else {
                self.lost("Bluetooth " + state)
                return
            }
            guard let device = Radio.shared.device(self.id) else {
                self.lost("NOT_CONNECTED")
                return
            }
            self.device = device
            device.delegate = self
            Radio.shared.connect(device, for: self)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self = self, !self.opened else { return }
            self.lost("timeout")
        }
    }

    func connected() {
        device?.discoverServices(nil)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let services = peripheral.services ?? []
        if services.isEmpty {
            lost("NO_CHANNEL")
            return
        }
        unread = services.count
        services.forEach { peripheral.discoverCharacteristics(nil, for: $0) }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        unread -= 1
        if unread > 0 { return }
        pairs = channels(peripheral.services ?? [])
        tryNext()
    }

    private func channels(_ services: [CBService]) -> [(rx: CBCharacteristic, tx: CBCharacteristic)] {
        func rank(_ service: CBService) -> Int { BleLink.likely.firstIndex(of: service.uuid) ?? BleLink.likely.count }
        var out: [(rx: CBCharacteristic, tx: CBCharacteristic)] = []
        for service in services.sorted(by: { rank($0) < rank($1) }) where rank(service) < BleLink.likely.count {
            let all = service.characteristics ?? []
            for r in all where r.properties.contains(.notify) || r.properties.contains(.indicate) {
                for t in all where t.properties.contains(.write) || t.properties.contains(.writeWithoutResponse) {
                    out.append((rx: r, tx: t))
                }
            }
        }
        return out
    }

    private func tryNext() {
        if done || opened { return }
        if pairs.isEmpty {
            lost("NO_CHANNEL")
            return
        }
        let pair = pairs.removeFirst()
        if let old = rx, old != pair.rx { device?.setNotifyValue(false, for: old) }
        rx = pair.rx
        tx = pair.tx
        reply = ""
        attempt += 1
        let mine = attempt
        if pair.rx.isNotifying { ask() } else { device?.setNotifyValue(true, for: pair.rx) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self = self, mine == self.attempt else { return }
            self.tryNext()
        }
    }

    private func ask() {
        send(Data("ATI\r".utf8))
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        if !opened && characteristic == rx && characteristic.isNotifying { ask() }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !done, characteristic == rx, let data = characteristic.value else { return }
        if opened {
            events.data(data)
            return
        }
        reply += String(decoding: data, as: UTF8.self)
        if reply.contains(">") {
            opened = true
            events.opened()
        }
    }

    func send(_ data: Data) {
        guard let device = device, let tx = tx else { return }
        let type: CBCharacteristicWriteType = tx.properties.contains(.writeWithoutResponse) ? .withoutResponse : .withResponse
        let size = max(20, device.maximumWriteValueLength(for: type))
        var start = 0
        while start < data.count {
            let end = min(start + size, data.count)
            device.writeValue(data.subdata(in: start..<end), for: tx, type: type)
            start = end
        }
    }

    func stop() {
        done = true
        if let device = device { Radio.shared.disconnect(device) }
        device = nil
    }

    func lost(_ why: String? = nil) {
        if done { return }
        stop()
        events.ended(why)
    }
}
