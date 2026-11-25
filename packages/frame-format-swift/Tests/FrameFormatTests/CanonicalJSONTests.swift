import XCTest
@testable import FrameFormat

final class CanonicalJSONTests: XCTestCase {
    func testNumbersFormatLikeECMAScript() throws {
        let cases: [(Double, String)] = [
            (0, "0"), (-0.0, "0"), (5, "5"), (0.1, "0.1"), (1e-7, "1e-7"), (0.000001, "0.000001"),
            (1e21, "1e+21"), (1e20, "100000000000000000000"), (1764000000123.25, "1764000000123.25"),
            (-0.7071067811865476, "-0.7071067811865476"), (9_007_199_254_740_991, "9007199254740991"),
            (2.5e-10, "2.5e-10"), (123456789.125, "123456789.125"), (1.5e300, "1.5e+300"),
            (5e-324, "5e-324"), (1.7976931348623157e308, "1.7976931348623157e+308"), (0.7, "0.7"),
        ]
        for (d, s) in cases { XCTAssertEqual(try JSONValue.formatNumber(d), s, "\(d)") }
        XCTAssertThrowsError(try JSONValue.formatNumber(.nan))
        XCTAssertThrowsError(try JSONValue.formatNumber(.infinity))
    }

    func testSortsKeysAndOmitsWhitespace() throws {
        let v: JSONValue = .object(["b": .number(1), "a": .object(["d": .array([.number(3), .number(1)]), "c": .string("x")])])
        XCTAssertEqual(try v.canonicalString(), #"{"a":{"c":"x","d":[3,1]},"b":1}"#)
    }

    func testEscapesStringsLikeJSONStringify() throws {
        XCTAssertEqual(try JSONValue.string("a\"b\\c\n\u{01}é").canonicalString(), #""a\"b\\c\n\u0001é""#)
    }

    func testParserRoundTrip() throws {
        let text = #"{"a":[1,-2.5e-3,true,false,null],"s":"é😀\n","o":{}}"#
        let v = try JSONValue.parse(text)
        XCTAssertEqual(v["s"]?.stringValue, "é😀\n")
        XCTAssertEqual(try JSONValue.parse(v.canonicalString()), v)
        XCTAssertThrowsError(try JSONValue.parse("{"))
        XCTAssertThrowsError(try JSONValue.parse("[1] x"))
        XCTAssertThrowsError(try JSONValue.parse([0x22, 0xFF, 0x22]))
    }
}
