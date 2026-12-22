/// F5 iPhone remote control payloads (kinds 9...12). Mirrors the Remote* types in
/// packages/frame-format/src/control.ts; plan: docs/plans/active/f5-iphone-control.md ("どうつなぐか").
/// `n` is always a normalized value 0...1.

/// One param a control is bound to, as the device shows it.
public struct RemoteParamInfo: Equatable, Sendable {
    public var id: String
    public var label: String
    /// float | int | bool | enum | trigger
    public var type: String
    public var min: Double?
    public var max: Double?
    /// Enum choices, in order.
    public var options: [String]?
    public var n: Double
    /// The timeline holds this param (`TL` mark).
    public var held: Bool
    public init(id: String, label: String, type: String, min: Double? = nil, max: Double? = nil,
                options: [String]? = nil, n: Double, held: Bool) {
        self.id = id; self.label = label; self.type = type; self.min = min; self.max = max
        self.options = options; self.n = n; self.held = held
    }
}

public struct RemoteControl: Equatable, Sendable {
    /// fader | xy | toggle | button
    public var type: String
    /// Bound param ids: one, or `[x, y]` for `xy`.
    public var params: [String]
    /// Why the control is disabled. nil = enabled.
    public var disabled: String?
    public init(type: String, params: [String], disabled: String? = nil) {
        self.type = type; self.params = params; self.disabled = disabled
    }
}

public struct RemotePage: Equatable, Sendable {
    public var name: String
    public var controls: [RemoteControl]
    public init(name: String, controls: [RemoteControl]) { self.name = name; self.controls = controls }
}

/// Mac -> device. Split into `parts` messages (whole pages each) when one would pass 64 KiB.
public struct RemoteSurface: Equatable, Sendable {
    public var rev: Int
    public var part: Int
    public var parts: Int
    public var pages: [RemotePage]
    public var params: [RemoteParamInfo]
    public var presets: [String]
    public init(rev: Int, part: Int, parts: Int, pages: [RemotePage], params: [RemoteParamInfo], presets: [String]) {
        self.rev = rev; self.part = part; self.parts = parts; self.pages = pages; self.params = params; self.presets = presets
    }
}

public struct RemoteValue: Equatable, Sendable {
    public var id: String
    public var n: Double
    public var held: Bool
    public init(id: String, n: Double, held: Bool) { self.id = id; self.n = n; self.held = held }
}

/// Mac -> device. `seq` = last `RemoteInput.seq` the Mac processed (0 = none).
public struct RemoteValues: Equatable, Sendable {
    public var rev: Int
    public var seq: Int
    public var values: [RemoteValue]
    public init(rev: Int, seq: Int, values: [RemoteValue]) { self.rev = rev; self.seq = seq; self.values = values }
}

public struct RemoteWrite: Equatable, Sendable {
    public var id: String
    public var n: Double
    public init(id: String, n: Double) { self.id = id; self.n = n }
}

/// `op`: timeline.play | timeline.pause | timeline.stop | timeline.rewind | preset.recall (`name`).
public struct RemoteAction: Equatable, Sendable {
    public var op: String
    public var name: String?
    public init(op: String, name: String? = nil) { self.op = op; self.name = name }
}

/// Device -> Mac. `t` = touch time, device-unix-ms.
public struct RemoteInput: Equatable, Sendable {
    public var rev: Int
    public var seq: Int
    public var t: Double
    /// Latest value per id (coalescable).
    public var writes: [RemoteWrite]
    /// Trigger param ids, in order; every press counts.
    public var press: [String]
    public var action: RemoteAction?
    public init(rev: Int, seq: Int, t: Double, writes: [RemoteWrite], press: [String], action: RemoteAction? = nil) {
        self.rev = rev; self.seq = seq; self.t = t; self.writes = writes; self.press = press; self.action = action
    }
}

// MARK: - JSON

private func strings(_ xs: [String]) -> JSONValue { .array(xs.map(JSONValue.string)) }

extension RemoteSurface {
    var json: JSONValue {
        .object([
            "rev": num(rev), "part": num(part), "parts": num(parts),
            "pages": .array(pages.map { p in
                .object(["name": .string(p.name), "controls": .array(p.controls.map { c in
                    var o: [String: JSONValue] = ["type": .string(c.type), "params": strings(c.params)]
                    o.setOptional("disabled", c.disabled)
                    return .object(o)
                })])
            }),
            "params": .array(params.map { p in
                var o: [String: JSONValue] = [
                    "id": .string(p.id), "label": .string(p.label), "type": .string(p.type),
                    "n": .number(p.n), "held": .bool(p.held),
                ]
                o.setOptional("min", p.min)
                o.setOptional("max", p.max)
                o.setOptional("options", p.options)
                return .object(o)
            }),
            "presets": strings(presets),
        ])
    }

    init(_ f: Fields) throws {
        self.init(
            rev: try f.uint("rev"), part: try f.uint("part"), parts: try f.uint("parts"),
            pages: try f.objects("pages") { p in
                RemotePage(name: try p.string("name"), controls: try p.objects("controls") { c in
                    RemoteControl(type: try c.string("type"), params: try c.strings("params"),
                                  disabled: try c.optionalString("disabled"))
                })
            },
            params: try f.objects("params") { p in
                RemoteParamInfo(
                    id: try p.string("id"), label: try p.string("label"), type: try p.string("type"),
                    min: try p.optionalNumber("min"), max: try p.optionalNumber("max"),
                    options: p.has("options") ? try p.strings("options") : nil,
                    n: try p.number("n"), held: try p.bool("held"))
            },
            presets: try f.strings("presets"))
    }
}

extension RemoteValues {
    var json: JSONValue {
        .object([
            "rev": num(rev), "seq": num(seq),
            "values": .array(values.map { .object(["id": .string($0.id), "n": .number($0.n), "held": .bool($0.held)]) }),
        ])
    }

    init(_ f: Fields) throws {
        self.init(rev: try f.uint("rev"), seq: try f.uint("seq"), values: try f.objects("values") { v in
            RemoteValue(id: try v.string("id"), n: try v.number("n"), held: try v.bool("held"))
        })
    }
}

extension RemoteInput {
    var json: JSONValue {
        var o: [String: JSONValue] = [
            "rev": num(rev), "seq": num(seq), "t": .number(t),
            "writes": .array(writes.map { .object(["id": .string($0.id), "n": .number($0.n)]) }),
            "press": strings(press),
        ]
        if let action {
            var a: [String: JSONValue] = ["op": .string(action.op)]
            a.setOptional("name", action.name)
            o["action"] = .object(a)
        }
        return .object(o)
    }

    init(_ f: Fields) throws {
        var action: RemoteAction?
        if f.has("action") {
            let a = try f.object("action")
            action = RemoteAction(op: try a.string("op"), name: try a.optionalString("name"))
        }
        self.init(
            rev: try f.uint("rev"), seq: try f.uint("seq"), t: try f.number("t"),
            writes: try f.objects("writes") { w in RemoteWrite(id: try w.string("id"), n: try w.number("n")) },
            press: try f.strings("press"), action: action)
    }
}
