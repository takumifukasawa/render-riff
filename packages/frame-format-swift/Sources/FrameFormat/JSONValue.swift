/// Minimal JSON model with a parser and the canonical writer shared with TS.
///
/// Canonical JSON (byte-identical to `canonicalJson` in packages/frame-format):
/// - object keys sorted by UTF-16 code units, recursively; absent optionals are omitted;
/// - no whitespace; arrays keep their order;
/// - numbers formatted like ECMAScript `Number.prototype.toString` (shortest round-trip,
///   `-0` -> `0`, exponent form below 1e-6 and from 1e21);
/// - strings escaped like `JSON.stringify` (`\"`, `\\`, `\b \f \n \r \t`, other C0 as `\u00xx`).
public enum JSONValue: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])
}

// MARK: - Canonical writer

extension JSONValue {
    public func canonicalString() throws -> String {
        var out = ""
        try write(into: &out)
        return out
    }

    public func canonicalBytes() throws -> [UInt8] {
        Array(try canonicalString().utf8)
    }

    private func write(into out: inout String) throws {
        switch self {
        case .null: out += "null"
        case .bool(let b): out += b ? "true" : "false"
        case .number(let d): out += try JSONValue.formatNumber(d)
        case .string(let s): JSONValue.writeString(s, into: &out)
        case .array(let xs):
            out += "["
            for (i, x) in xs.enumerated() {
                if i > 0 { out += "," }
                try x.write(into: &out)
            }
            out += "]"
        case .object(let obj):
            out += "{"
            let keys = obj.keys.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
            for (i, k) in keys.enumerated() {
                if i > 0 { out += "," }
                JSONValue.writeString(k, into: &out)
                out += ":"
                try obj[k]!.write(into: &out)
            }
            out += "}"
        }
    }

    static func writeString(_ s: String, into out: inout String) {
        out += "\""
        for u in s.unicodeScalars {
            switch u {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if u.value < 0x20 {
                    let hex = String(u.value, radix: 16)
                    out += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
                } else {
                    out.unicodeScalars.append(u)
                }
            }
        }
        out += "\""
    }

    /// ECMAScript Number::toString(10) for a finite double, built on Swift's shortest
    /// round-trip `description` (same digits as V8; only the layout differs).
    static func formatNumber(_ d: Double) throws -> String {
        guard d.isFinite else { throw FrameFormatError(.badMeta, "non-finite number \(d)") }
        if d == 0 { return "0" }
        var text = Substring(d.magnitude.description)
        var exp = 0
        if let e = text.firstIndex(where: { $0 == "e" || $0 == "E" }) {
            exp = Int(text[text.index(after: e)...])!
            text = text[..<e]
        }
        let intPart: Substring
        let fracPart: Substring
        if let dot = text.firstIndex(of: ".") {
            intPart = text[..<dot]
            fracPart = text[text.index(after: dot)...]
        } else {
            intPart = text
            fracPart = ""
        }
        var digits = Array(intPart + fracPart)
        var n = intPart.count + exp  // value = 0.d1d2... * 10^n
        while digits.first == "0" {
            digits.removeFirst()
            n -= 1
        }
        while digits.last == "0" { digits.removeLast() }
        let k = digits.count
        let ds = String(digits)
        var s: String
        if k <= n && n <= 21 {
            s = ds + String(repeating: "0", count: n - k)
        } else if 0 < n && n <= 21 {
            s = String(digits[0..<n]) + "." + String(digits[n...])
        } else if -6 < n && n <= 0 {
            s = "0." + String(repeating: "0", count: -n) + ds
        } else {
            let e = n - 1
            let sign = e < 0 ? "-" : "+"
            s = k == 1 ? ds : String(digits[0]) + "." + String(digits[1...])
            s += "e" + sign + String(e.magnitude)
        }
        return d < 0 ? "-" + s : s
    }
}

// MARK: - Parser

extension JSONValue {
    public static func parse(_ bytes: some Collection<UInt8>) throws -> JSONValue {
        var p = Parser(bytes: Array(bytes))
        p.skipWS()
        let v = try p.value(depth: 0)
        p.skipWS()
        guard p.i == p.bytes.count else { throw p.err("trailing characters") }
        return v
    }

    public static func parse(_ text: String) throws -> JSONValue { try parse(Array(text.utf8)) }

    private struct Parser {
        let bytes: [UInt8]
        var i = 0

        func err(_ m: String) -> FrameFormatError { FrameFormatError(.badMeta, "JSON: \(m) at \(i)") }

        mutating func skipWS() {
            while i < bytes.count, [0x20, 0x09, 0x0A, 0x0D].contains(bytes[i]) { i += 1 }
        }

        mutating func expect(_ lit: String) throws {
            for b in lit.utf8 {
                guard i < bytes.count, bytes[i] == b else { throw err("expected \(lit)") }
                i += 1
            }
        }

        mutating func value(depth: Int) throws -> JSONValue {
            guard depth < 64 else { throw err("too deep") }
            guard i < bytes.count else { throw err("unexpected end") }
            switch bytes[i] {
            case UInt8(ascii: "{"):
                i += 1
                var obj: [String: JSONValue] = [:]
                skipWS()
                if i < bytes.count, bytes[i] == UInt8(ascii: "}") { i += 1; return .object(obj) }
                while true {
                    skipWS()
                    let k = try string()
                    skipWS()
                    try expect(":")
                    skipWS()
                    obj[k] = try value(depth: depth + 1)
                    skipWS()
                    guard i < bytes.count else { throw err("unexpected end") }
                    if bytes[i] == UInt8(ascii: ",") { i += 1; continue }
                    if bytes[i] == UInt8(ascii: "}") { i += 1; return .object(obj) }
                    throw err("expected , or }")
                }
            case UInt8(ascii: "["):
                i += 1
                var xs: [JSONValue] = []
                skipWS()
                if i < bytes.count, bytes[i] == UInt8(ascii: "]") { i += 1; return .array(xs) }
                while true {
                    skipWS()
                    xs.append(try value(depth: depth + 1))
                    skipWS()
                    guard i < bytes.count else { throw err("unexpected end") }
                    if bytes[i] == UInt8(ascii: ",") { i += 1; continue }
                    if bytes[i] == UInt8(ascii: "]") { i += 1; return .array(xs) }
                    throw err("expected , or ]")
                }
            case UInt8(ascii: "\""): return .string(try string())
            case UInt8(ascii: "t"): try expect("true"); return .bool(true)
            case UInt8(ascii: "f"): try expect("false"); return .bool(false)
            case UInt8(ascii: "n"): try expect("null"); return .null
            default: return .number(try number())
            }
        }

        mutating func number() throws -> Double {
            let start = i
            while i < bytes.count, "+-0123456789.eE".utf8.contains(bytes[i]) { i += 1 }
            let s = String(decoding: bytes[start..<i], as: UTF8.self)
            guard !s.isEmpty, let d = Double(s), d.isFinite
            else { throw err("bad number") }
            return d
        }

        mutating func hex4() throws -> UInt32 {
            guard i + 4 <= bytes.count,
                  let v = UInt32(String(decoding: bytes[i..<i + 4], as: UTF8.self), radix: 16)
            else { throw err("bad \\u escape") }
            i += 4
            return v
        }

        mutating func string() throws -> String {
            guard i < bytes.count, bytes[i] == UInt8(ascii: "\"") else { throw err("expected string") }
            i += 1
            var raw: [UInt8] = []
            while true {
                guard i < bytes.count else { throw err("unterminated string") }
                let b = bytes[i]
                i += 1
                if b == UInt8(ascii: "\"") { break }
                if b < 0x20 { throw err("control character in string") }
                if b != UInt8(ascii: "\\") { raw.append(b); continue }
                guard i < bytes.count else { throw err("bad escape") }
                let e = bytes[i]
                i += 1
                var scalar: UInt32
                switch e {
                case UInt8(ascii: "\""): scalar = 0x22
                case UInt8(ascii: "\\"): scalar = 0x5C
                case UInt8(ascii: "/"): scalar = 0x2F
                case UInt8(ascii: "b"): scalar = 0x08
                case UInt8(ascii: "f"): scalar = 0x0C
                case UInt8(ascii: "n"): scalar = 0x0A
                case UInt8(ascii: "r"): scalar = 0x0D
                case UInt8(ascii: "t"): scalar = 0x09
                case UInt8(ascii: "u"):
                    scalar = try hex4()
                    if (0xD800..<0xDC00).contains(scalar) {
                        try expect("\\u")
                        let lo = try hex4()
                        guard (0xDC00..<0xE000).contains(lo) else { throw err("bad surrogate pair") }
                        scalar = 0x10000 + ((scalar - 0xD800) << 10) + (lo - 0xDC00)
                    } else if (0xDC00..<0xE000).contains(scalar) {
                        throw err("lone surrogate")
                    }
                default: throw err("bad escape")
                }
                raw.append(contentsOf: Array(String(Unicode.Scalar(scalar)!).utf8))
            }
            guard let s = decodeUTF8(raw) else { throw err("invalid UTF-8") }
            return s
        }
    }
}

/// Strict UTF-8 decode (nil on invalid input); stdlib only.
func decodeUTF8(_ bytes: [UInt8]) -> String? {
    var s = ""
    var it = bytes.makeIterator()
    var dec = UTF8()
    while true {
        switch dec.decode(&it) {
        case .scalarValue(let u): s.unicodeScalars.append(u)
        case .emptyInput: return s
        case .error: return nil
        }
    }
}

// MARK: - Typed field access (unknown keys are ignored)

struct Fields {
    let obj: [String: JSONValue]
    let path: String
    let code: FrameFormatError.Code

    init(_ value: JSONValue?, _ path: String, _ code: FrameFormatError.Code) throws {
        guard case .object(let o) = value else { throw FrameFormatError(code, "\(path) must be an object") }
        obj = o
        self.path = path
        self.code = code
    }

    func fail(_ key: String, _ what: String) -> FrameFormatError {
        FrameFormatError(code, "\(path).\(key) \(what)")
    }

    func has(_ key: String) -> Bool { obj[key] != nil }

    func number(_ key: String) throws -> Double {
        guard case .number(let d) = obj[key] else { throw fail(key, "must be a finite number") }
        return d
    }

    func uint(_ key: String) throws -> Int {
        let d = try number(key)
        guard d >= 0, d <= 9_007_199_254_740_991, d.rounded() == d else {
            throw fail(key, "must be a non-negative safe integer")
        }
        return Int(d)
    }

    func string(_ key: String) throws -> String {
        guard case .string(let s) = obj[key] else { throw fail(key, "must be a string") }
        return s
    }

    func bool(_ key: String) throws -> Bool {
        guard case .bool(let b) = obj[key] else { throw fail(key, "must be a boolean") }
        return b
    }

    func object(_ key: String) throws -> Fields { try Fields(obj[key], "\(path).\(key)", code) }

    func array(_ key: String) throws -> [JSONValue] {
        guard case .array(let xs) = obj[key] else { throw fail(key, "must be an array") }
        return xs
    }

    func optionalString(_ key: String) throws -> String? { has(key) ? try string(key) : nil }

    func optionalNumber(_ key: String) throws -> Double? { has(key) ? try number(key) : nil }

    /// `key` as an array of objects, each read through `read` (paths like `pages[2]`).
    func objects<T>(_ key: String, _ read: (Fields) throws -> T) throws -> [T] {
        try array(key).enumerated().map { i, x in try read(Fields(x, "\(path).\(key)[\(i)]", code)) }
    }

    func strings(_ key: String) throws -> [String] {
        try array(key).map { x in
            guard case .string(let s) = x else { throw fail(key, "must be an array of strings") }
            return s
        }
    }
}

extension Dictionary where Key == String, Value == JSONValue {
    /// Sets `key` only when `value` is non-nil (absent optionals are omitted on the wire).
    mutating func setOptional(_ key: String, _ value: String?) {
        if let value { self[key] = .string(value) }
    }

    mutating func setOptional(_ key: String, _ value: Double?) {
        if let value { self[key] = .number(value) }
    }

    mutating func setOptional(_ key: String, _ value: [String]?) {
        if let value { self[key] = .array(value.map(JSONValue.string)) }
    }
}

func num(_ i: Int) -> JSONValue { .number(Double(i)) }
