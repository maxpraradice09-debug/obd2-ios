import Foundation
import Network

/// Finding and opening ELM327 WiFi adapters. The same guesses as android/.../Wifi.java.
enum Wifi {
    /// "host:port" places worth trying, best guesses first.
    static func candidates(gateway: String?) -> [String] {
        var places: [String] = []
        if let gateway = gateway { places.append(gateway + ":35000") }
        for place in ["192.168.0.10:35000", "192.168.4.1:35000", "192.168.0.10:23"] where !places.contains(place) {
            places.append(place)
        }
        return places
    }

    /// A guess at the adapter's end of the WiFi network the phone is on: its first address. nil without WiFi.
    static func gatewayGuess() -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return nil }
        defer { freeifaddrs(list) }
        for item in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let entry = item.pointee
            guard String(cString: entry.ifa_name) == "en0",
                  let address = entry.ifa_addr, address.pointee.sa_family == UInt8(AF_INET),
                  let mask = entry.ifa_netmask else { continue }
            let ip = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            let net = mask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            let gateway = (ip & net) + 1
            return [24, 16, 8, 0].map { String((gateway >> UInt32($0)) & 255) }.joined(separator: ".")
        }
        return nil
    }

    static func connection(to place: String) -> NWConnection? {
        guard let colon = place.lastIndex(of: ":"),
              let port = NWEndpoint.Port(String(place[place.index(after: colon)...])) else { return nil }
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        let parameters = NWParameters(tls: nil, tcp: tcp)
        #if !targetEnvironment(simulator)
        parameters.requiredInterfaceType = .wifi   // the adapter's WiFi has no internet: do not wander off to mobile data
        #endif
        return NWConnection(host: NWEndpoint.Host(String(place[..<colon])), port: port, using: parameters)
    }

    /// Asks whatever listens there to identify itself, then hangs up (many adapters take one caller only).
    /// Answers on the main queue with what it said, such as "ELM327 v1.5", or nil if nothing there talks like an adapter.
    static func probe(_ place: String, done: @escaping (String?) -> Void) {
        guard let connection = connection(to: place) else {
            done(nil)
            return
        }
        // off the main queue: a busy screen (a first launch) must not make a quick adapter look silent
        let queue = DispatchQueue(label: "wifi.probe")
        var reply = ""
        var over = false
        func finish() {
            if over { return }
            over = true
            connection.stateUpdateHandler = nil
            connection.cancel()
            let said = name(in: reply)
            NSLog("probe %@: %@", place, said ?? "no adapter")
            DispatchQueue.main.async { done(said) }
        }
        func read() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 256) { data, _, complete, error in
                if let data = data {
                    reply += String(decoding: data, as: UTF8.self)
                    NSLog("probe %@: got %ld bytes", place, data.count)
                }
                if reply.contains(">") || reply.count > 512 || complete || error != nil {
                    finish()
                } else if !over {
                    read()
                }
            }
        }
        connection.stateUpdateHandler = { state in
            if case .ready = state {
                NSLog("probe %@: connected", place)
                connection.send(content: Data("ATI\r".utf8), completion: .contentProcessed({ _ in }))
                read()
            }
            if case .failed = state { finish() }
        }
        connection.start(queue: queue)
        // One deadline for connecting and answering: long enough for iOS's "local network" question, which the
        // very first search brings up, and for an answer that is slow while the phone is busy.
        queue.asyncAfter(deadline: .now() + 8) { finish() }
    }

    /// "ATI\r\rELM327 v1.5\r\r>" gives "ELM327 v1.5".
    static func name(in reply: String) -> String? {
        // split by code point: Swift counts "\r\n" as a single character
        for line in reply.unicodeScalars.split(whereSeparator: { $0 == "\r" || $0 == "\n" || $0 == ">" }) {
            let text = String(line).trimmingCharacters(in: .whitespaces)
            let upper = text.uppercased()
            if upper.contains("ELM") || upper.contains("OBD") || upper.hasPrefix("STN") { return text }
        }
        return nil
    }
}
