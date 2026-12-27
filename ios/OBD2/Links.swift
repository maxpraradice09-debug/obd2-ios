import ExternalAccessory
import Foundation
import Network

/// What a connection to the adapter reports back. Everything is called on the main queue.
struct LinkEvents {
    let opened: () -> Void
    let data: (Data) -> Void
    let ended: (String?) -> Void   // failed to open, or dropped afterwards
}

protocol AdapterLink: AnyObject {
    func start()
    func send(_ data: Data)
    func stop()                    // closes without reporting anything
}

/// An ELM327 adapter on WiFi: a plain TCP connection.
final class WifiLink: AdapterLink {
    private let connection: NWConnection
    private let events: LinkEvents
    private var opened = false
    private var done = false

    init?(place: String, events: LinkEvents) {
        guard let connection = Wifi.connection(to: place) else { return nil }
        self.connection = connection
        self.events = events
    }

    func start() {
        connection.stateUpdateHandler = { [weak self] state in
            guard let self = self, !self.done else { return }
            if case .ready = state {
                self.opened = true
                self.events.opened()
                self.receive()
            }
            if case .failed(let error) = state { self.end(error.localizedDescription) }
        }
        connection.start(queue: .main)
        // long enough to answer iOS's "local network" question the first time
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
            guard let self = self, !self.opened else { return }
            self.end("timeout")
        }
    }

    private func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, complete, error in
            guard let self = self, !self.done else { return }
            if let data = data, !data.isEmpty { self.events.data(data) }
            if complete || error != nil { self.end(error?.localizedDescription) } else { self.receive() }
        }
    }

    func send(_ data: Data) {
        connection.send(content: data, completion: .contentProcessed({ [weak self] error in
            if let error = error { self?.end(error.localizedDescription) }
        }))
    }

    func stop() {
        done = true
        connection.stateUpdateHandler = nil
        connection.cancel()
    }

    private func end(_ why: String?) {
        if done { return }
        stop()
        events.ended(why)
    }
}

/// A Bluetooth adapter made for iPhone (MFi), such as the vLinker FS: paired in Settings, then
/// talked to as an "external accessory".
final class AccessoryLink: NSObject, AdapterLink, StreamDelegate {
    static let protocolName = "com.vgatemall"   // Vgate's name for its vLinker MFi adapters

    static func connected() -> [EAAccessory] {
        EAAccessoryManager.shared().connectedAccessories.filter { $0.protocolStrings.contains(protocolName) }
    }

    static func address(of accessory: EAAccessory) -> String {
        "mfi:" + (accessory.serialNumber.isEmpty ? accessory.name : accessory.serialNumber)
    }

    let accessory: EAAccessory
    private let events: LinkEvents
    private var session: EASession?
    private var pending = Data()
    private var done = false

    init(accessory: EAAccessory, events: LinkEvents) {
        self.accessory = accessory
        self.events = events
        super.init()
    }

    func start() {
        session = EASession(accessory: accessory, forProtocol: AccessoryLink.protocolName)
        guard let input = session?.inputStream, let output = session?.outputStream else {
            lost("NO_SESSION")
            return
        }
        for stream in [input, output] as [Stream] {
            stream.delegate = self
            stream.schedule(in: .main, forMode: .common)
            stream.open()
        }
        events.opened()   // text written before the streams are ready waits in `pending`
    }

    func stream(_ aStream: Stream, handle eventCode: Stream.Event) {
        if done { return }
        switch eventCode {
        case .hasBytesAvailable: read()
        case .hasSpaceAvailable: flush()
        case .errorOccurred, .endEncountered: lost(aStream.streamError?.localizedDescription)
        default: break
        }
    }

    private func read() {
        guard let input = session?.inputStream else { return }
        var buffer = [UInt8](repeating: 0, count: 1024)
        while !done && input.hasBytesAvailable {
            let count = input.read(&buffer, maxLength: 1024)
            if count <= 0 { break }
            events.data(Data(buffer[0..<count]))
        }
    }

    private func flush() {
        guard let output = session?.outputStream else { return }
        while !pending.isEmpty && output.hasSpaceAvailable {
            let bytes = [UInt8](pending)
            let count = output.write(bytes, maxLength: bytes.count)
            if count <= 0 { break }
            pending.removeFirst(count)
        }
    }

    func send(_ data: Data) {
        pending.append(data)
        flush()
    }

    func stop() {
        done = true
        for stream in [session?.inputStream, session?.outputStream] as [Stream?] {
            stream?.close()
            stream?.remove(from: .main, forMode: .common)
            stream?.delegate = nil
        }
        session = nil
    }

    func lost(_ why: String? = nil) {
        if done { return }
        stop()
        events.ended(why)
    }
}
