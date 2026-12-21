//! A small JSON parser that keeps the byte range of every value and object key (G0c: the
//! custom VFX module's leading-comment declaration). Errors and semantic checks need the range
//! to point at a line of the module file; `serde_json` does not keep ranges.
//!
//! Full JSON (RFC 8259) except that numbers are read as `f64` and object keys keep their order
//! (a duplicate key is an error).

use std::ops::Range;

#[derive(Clone, Debug, PartialEq)]
pub enum JsonKind {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Json>),
    /// `(key, key range (with quotes), value)` in source order.
    Object(Vec<(String, Range<usize>, Json)>),
}

/// A JSON value and its UTF-8 byte range in the parsed text.
#[derive(Clone, Debug, PartialEq)]
pub struct Json {
    pub kind: JsonKind,
    pub span: Range<usize>,
}

impl Json {
    pub fn type_name(&self) -> &'static str {
        match self.kind {
            JsonKind::Null => "null",
            JsonKind::Bool(_) => "a boolean",
            JsonKind::Number(_) => "a number",
            JsonKind::String(_) => "a string",
            JsonKind::Array(_) => "an array",
            JsonKind::Object(_) => "an object",
        }
    }
}

/// A parse error at byte `at` of the text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsonError {
    pub message: String,
    pub at: Range<usize>,
}

/// Parse `text[range]` as exactly one JSON value (surrounding whitespace allowed). Spans are
/// offsets into `text`.
pub fn parse_json(text: &str, range: Range<usize>) -> Result<Json, JsonError> {
    let mut p = Parser {
        s: text.as_bytes(),
        text,
        i: range.start,
        end: range.end,
    };
    p.ws();
    let v = p.value(0)?;
    p.ws();
    if p.i < p.end {
        return Err(p.err("unexpected text after the JSON value"));
    }
    Ok(v)
}

struct Parser<'a> {
    s: &'a [u8],
    text: &'a str,
    i: usize,
    end: usize,
}

const MAX_DEPTH: usize = 64;

impl Parser<'_> {
    fn err(&self, message: &str) -> JsonError {
        let end = (self.i + 1).min(self.end).max(self.i);
        JsonError {
            message: message.to_string(),
            at: self.i..end,
        }
    }
    fn peek(&self) -> Option<u8> {
        (self.i < self.end).then(|| self.s[self.i])
    }
    fn ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }
    fn lit(&mut self, word: &str, kind: JsonKind) -> Result<Json, JsonError> {
        let start = self.i;
        if self.end - self.i >= word.len()
            && &self.s[self.i..self.i + word.len()] == word.as_bytes()
        {
            self.i += word.len();
            Ok(Json {
                kind,
                span: start..self.i,
            })
        } else {
            Err(self.err("invalid JSON value"))
        }
    }
    fn value(&mut self, depth: usize) -> Result<Json, JsonError> {
        if depth > MAX_DEPTH {
            return Err(self.err("JSON nested too deeply"));
        }
        match self.peek() {
            None => Err(self.err("unexpected end of the declaration")),
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => {
                let start = self.i;
                let s = self.string()?;
                Ok(Json {
                    kind: JsonKind::String(s),
                    span: start..self.i,
                })
            }
            Some(b't') => self.lit("true", JsonKind::Bool(true)),
            Some(b'f') => self.lit("false", JsonKind::Bool(false)),
            Some(b'n') => self.lit("null", JsonKind::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(_) => Err(self.err("invalid JSON value")),
        }
    }
    fn object(&mut self, depth: usize) -> Result<Json, JsonError> {
        let start = self.i;
        self.i += 1;
        let mut items: Vec<(String, Range<usize>, Json)> = Vec::new();
        self.ws();
        if self.peek() == Some(b'}') {
            self.i += 1;
            return Ok(Json {
                kind: JsonKind::Object(items),
                span: start..self.i,
            });
        }
        loop {
            self.ws();
            if self.peek() != Some(b'"') {
                return Err(self.err("expected a string key"));
            }
            let ks = self.i;
            let key = self.string()?;
            let kr = ks..self.i;
            if items.iter().any(|(k, _, _)| *k == key) {
                return Err(JsonError {
                    message: format!("duplicate key `{key}`"),
                    at: kr,
                });
            }
            self.ws();
            if self.peek() != Some(b':') {
                return Err(self.err("expected `:`"));
            }
            self.i += 1;
            self.ws();
            let v = self.value(depth + 1)?;
            items.push((key, kr, v));
            self.ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b'}') => {
                    self.i += 1;
                    return Ok(Json {
                        kind: JsonKind::Object(items),
                        span: start..self.i,
                    });
                }
                _ => return Err(self.err("expected `,` or `}`")),
            }
        }
    }
    fn array(&mut self, depth: usize) -> Result<Json, JsonError> {
        let start = self.i;
        self.i += 1;
        let mut items = Vec::new();
        self.ws();
        if self.peek() == Some(b']') {
            self.i += 1;
            return Ok(Json {
                kind: JsonKind::Array(items),
                span: start..self.i,
            });
        }
        loop {
            self.ws();
            items.push(self.value(depth + 1)?);
            self.ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b']') => {
                    self.i += 1;
                    return Ok(Json {
                        kind: JsonKind::Array(items),
                        span: start..self.i,
                    });
                }
                _ => return Err(self.err("expected `,` or `]`")),
            }
        }
    }
    fn hex4(&mut self) -> Result<u32, JsonError> {
        if self.end - self.i < 4 {
            return Err(self.err("invalid \\u escape"));
        }
        let h = &self.text[self.i..self.i + 4];
        let v = u32::from_str_radix(h, 16).map_err(|_| self.err("invalid \\u escape"))?;
        self.i += 4;
        Ok(v)
    }
    fn string(&mut self) -> Result<String, JsonError> {
        self.i += 1; // opening quote
        let mut out = String::new();
        loop {
            let Some(c) = self.peek() else {
                return Err(self.err("unterminated string"));
            };
            match c {
                b'"' => {
                    self.i += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.i += 1;
                    let Some(e) = self.peek() else {
                        return Err(self.err("unterminated string"));
                    };
                    self.i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let mut cp = self.hex4()?;
                            if (0xD800..0xDC00).contains(&cp)
                                && self.text[self.i..self.end].starts_with("\\u")
                            {
                                self.i += 2;
                                let lo = self.hex4()?;
                                cp = 0x10000
                                    + ((cp - 0xD800) << 10)
                                    + (lo.wrapping_sub(0xDC00) & 0x3FF);
                            }
                            out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                        }
                        _ => {
                            self.i -= 1;
                            return Err(self.err("invalid escape"));
                        }
                    }
                }
                c if c < 0x20 => return Err(self.err("control character in a string")),
                _ => {
                    // Copy one UTF-8 character.
                    let ch = self.text[self.i..].chars().next().unwrap_or('\u{FFFD}');
                    out.push(ch);
                    self.i += ch.len_utf8();
                }
            }
        }
    }
    fn number(&mut self) -> Result<Json, JsonError> {
        let start = self.i;
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        let digits = |p: &mut Self| {
            let s = p.i;
            while matches!(p.peek(), Some(b'0'..=b'9')) {
                p.i += 1;
            }
            p.i > s
        };
        if !digits(self) {
            return Err(self.err("invalid number"));
        }
        if self.peek() == Some(b'.') {
            self.i += 1;
            if !digits(self) {
                return Err(self.err("invalid number"));
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.i += 1;
            }
            if !digits(self) {
                return Err(self.err("invalid number"));
            }
        }
        let v: f64 = self.text[start..self.i]
            .parse()
            .map_err(|_| self.err("invalid number"))?;
        Ok(Json {
            kind: JsonKind::Number(v),
            span: start..self.i,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(s: &str) -> Result<Json, JsonError> {
        parse_json(s, 0..s.len())
    }

    #[test]
    fn parses_values_with_spans() {
        let s = r#" {"a": [1, -2.5e1, true, null], "b": "xé\n"} "#;
        let v = p(s).unwrap();
        let JsonKind::Object(items) = &v.kind else {
            panic!()
        };
        assert_eq!(items[0].0, "a");
        assert_eq!(&s[items[0].1.clone()], "\"a\"");
        let JsonKind::Array(a) = &items[0].2.kind else {
            panic!()
        };
        assert_eq!(a[1].kind, JsonKind::Number(-25.0));
        assert_eq!(&s[a[1].span.clone()], "-2.5e1");
        assert_eq!(items[1].2.kind, JsonKind::String("x\u{e9}\n".into()));
    }

    #[test]
    fn errors_point_at_the_problem() {
        let s = "{\"a\": 1,\n \"a\": 2}";
        let e = p(s).unwrap_err();
        assert!(e.message.contains("duplicate"), "{e:?}");
        assert_eq!(&s[e.at.clone()], "\"a\"");
        let s = "{\"a\": tru}";
        assert_eq!(p(s).unwrap_err().at.start, 6);
        assert!(p("{} x").is_err());
        assert!(p("[1,]").is_err());
        assert!(p("\"abc").is_err());
    }
}
