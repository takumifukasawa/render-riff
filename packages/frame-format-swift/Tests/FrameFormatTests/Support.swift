import Foundation
@testable import FrameFormat

enum Fixtures {
    static let dir = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("frame-format/fixtures")

    static func url(_ file: String) -> URL { dir.appendingPathComponent(file) }
    static func bytes(_ file: String) throws -> [UInt8] { Array(try Data(contentsOf: url(file))) }
    static func text(_ file: String) throws -> String { try String(contentsOf: url(file), encoding: .utf8) }
    static func exists(_ file: String) -> Bool { FileManager.default.fileExists(atPath: url(file).path) }
    static var update: Bool { ProcessInfo.processInfo.environment["UPDATE_FIXTURES"] == "1" }

    static func cases(_ file: String) throws -> [JSONValue] {
        try text(file).split(separator: "\n").filter { !$0.isEmpty }.map { try JSONValue.parse(String($0)) }
    }
}

func toHex(_ b: some Sequence<UInt8>) -> String {
    b.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
}

func fromHex(_ s: String) -> [UInt8] {
    let cs = Array(s.utf8)
    return stride(from: 0, to: cs.count, by: 2).map { UInt8(String(decoding: cs[$0..<$0 + 2], as: UTF8.self), radix: 16)! }
}

extension JSONValue {
    subscript(_ key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }
    var stringValue: String? { if case .string(let s) = self { return s }; return nil }
    var doubleValue: Double? { if case .number(let d) = self { return d }; return nil }
    var arrayValue: [JSONValue]? { if case .array(let a) = self { return a }; return nil }
}

/// Case JSON (same schema as packages/frame-format/src/fixture-cases.ts) <-> Swift values.
enum CaseCodec {
    static func sectionInputs(_ j: JSONValue) -> [SectionInput] {
        (j.arrayValue ?? []).map { s in
            SectionInput(
                name: s["name"]!.stringValue!, format: s["format"]!.stringValue!,
                width: Int(s["width"]!.doubleValue!), height: Int(s["height"]!.doubleValue!),
                data: fromHex(s["hex"]!.stringValue!), rowStride: s["rowStride"]?.doubleValue.map { Int($0) })
        }
    }

    static func sectionInputJSON(_ s: SectionInput) -> JSONValue {
        var o: [String: JSONValue] = [
            "name": .string(s.name), "format": .string(s.format), "width": num(s.width),
            "height": num(s.height), "hex": .string(toHex(s.data)),
        ]
        if let r = s.rowStride { o["rowStride"] = num(r) }
        return .object(o)
    }

    /// Encodes a case's input to one complete message.
    static func encode(_ c: JSONValue) throws -> [UInt8] {
        switch c["kind"]!.stringValue! {
        case "frame":
            let input = c["input"]!
            return try encodeFrameMessage(meta: FrameMetaInput(json: input["meta"]!), sections: sectionInputs(input["sections"]!))
        case "unknown":
            return try encodeMessage(kind: UInt8(c["rawKind"]!.doubleValue!), payload: fromHex(c["payloadHex"]!.stringValue!))
        default:
            return try encodeControlMessage(control(c["message"]!))
        }
    }

    /// TS ControlMessage shape -> Swift.
    static func control(_ m: JSONValue) throws -> ControlMessage {
        let kind = MessageKind.allCases.first { String(describing: $0) == m["kind"]!.stringValue! }!
        switch kind {
        case .config: return try ControlMessage(kind: kind, body: m["config"]!)
        case .status: return try ControlMessage(kind: kind, body: m["status"]!)
        default: return try ControlMessage(kind: kind, body: m)
        }
    }

    static func controlJSON(_ m: ControlMessage) -> JSONValue {
        let kind = JSONValue.string(String(describing: m.kind))
        switch m {
        case .config: return .object(["kind": kind, "config": m.body])
        case .status: return .object(["kind": kind, "status": m.body])
        default:
            guard case .object(var o) = m.body else { fatalError() }
            o["kind"] = kind
            return .object(o)
        }
    }

    /// Decodes one message into the shape stored in a case (`expected` / `message`).
    static func decodedShape(_ bytes: [UInt8]) throws -> JSONValue {
        switch try decodeMessage(decodeMessageBytes(bytes)) {
        case .frame(let f):
            return .object([
                "meta": f.meta.json,
                "sections": .array(f.sections.map { s in
                    guard case .object(var o) = s.info.json else { fatalError() }
                    o["hex"] = .string(toHex(s.data))
                    return .object(o)
                }),
            ])
        case .control(let m): return controlJSON(m)
        case .unknown(let k, let p): return .object(["rawKind": num(Int(k)), "payloadHex": .string(toHex(p))])
        }
    }

    static func expectedShape(_ c: JSONValue) -> JSONValue {
        switch c["kind"]!.stringValue! {
        case "frame": return c["expected"]!
        case "unknown": return .object(["rawKind": c["rawKind"]!, "payloadHex": c["payloadHex"]!])
        default: return c["message"]!
        }
    }
}
