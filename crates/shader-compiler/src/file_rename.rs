//! Keep the names of two files spliced into one shader apart (M4A: an SDF's map file and a
//! material file, [`crate::sdf_material`]): every name the first file declares at global scope
//! (functions, constants, globals, structs, `#define`s) gets a prefix, at its declaration and at
//! every use in that file. The other file is spliced as it is, so both may have a `hash`, a `PI` or
//! a `#define`, and neither sees the other's.
//!
//! Why not `#define hash rrMap_hash` around the file: naga's preprocessor gives a macro's tokens
//! the span of the `#define`, so an error at a use would be located there. A renamed token keeps
//! its place, and [`Edit`]s map a position back to the file as the user wrote it.
//!
//! This is a token scan, not a parser. Not found: a name that only a macro call declares
//! (`DECLARE(hash)`). Such a name stays as it is; if the other file has it too, the compile says so.

use crate::fragment_template::mask_comments;
use std::collections::HashMap;
use std::ops::Range;

/// One replaced token: its range in the file and in the renamed text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Edit {
    pub source: Range<usize>,
    pub renamed: Range<usize>,
}

pub(crate) struct Renamed {
    pub text: String,
    pub edits: Vec<Edit>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Name {
    /// A function, constant, global or struct.
    Global,
    /// `#define X`: replaces every token `X`, a swizzle or a struct member too.
    Macro,
    /// `#define X(...)`: only where a `(` follows.
    FunctionMacro,
}

/// The names a file declares at global scope.
pub(crate) struct Names(HashMap<String, Name>);

/// Built-in functions a file may overload (GLSL 4.50, the ones a fragment shader can call). A
/// renamed overload no longer has the built-in's other signatures.
const BUILTIN_FUNCTIONS: &str = " abs acos acosh all any asin asinh atan atanh bitCount \
bitfieldExtract bitfieldInsert bitfieldReverse ceil clamp cos cosh cross degrees determinant \
distance dot equal exp exp2 faceforward findLSB findMSB floatBitsToInt floatBitsToUint floor fma \
fract frexp greaterThan greaterThanEqual intBitsToFloat inverse inversesqrt isinf isnan ldexp \
length lessThan lessThanEqual log log2 matrixCompMult max min mix mod modf normalize not notEqual \
outerProduct pow radians reflect refract round roundEven sign sin sinh smoothstep sqrt step tan \
tanh texelFetch textureGrad textureLod textureSize transpose trunc uintBitsToFloat ";

/// Words before a type: an identifier right after one is not a declared name.
const QUALIFIERS: &str =
    " const highp mediump lowp in out inout uniform buffer shared flat smooth \
noperspective centroid sample patch coherent volatile restrict readonly writeonly invariant \
precise precision return else ";

fn is_in(list: &str, word: &str) -> bool {
    list.split_ascii_whitespace().any(|w| w == word)
}

impl Names {
    /// Without the overloads of built-in functions; `None` when there are none.
    pub(crate) fn without_builtins(&self) -> Option<Names> {
        let rest: HashMap<_, _> = self
            .0
            .iter()
            .filter(|(n, k)| **k != Name::Global || !is_in(BUILTIN_FUNCTIONS, n))
            .map(|(n, k)| (n.clone(), *k))
            .collect();
        (rest.len() < self.0.len()).then_some(Names(rest))
    }

    pub(crate) fn has(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    /// The `#define`d names, sorted.
    pub(crate) fn macros(&self) -> Vec<&str> {
        let mut out: Vec<_> = self
            .0
            .iter()
            .filter(|(_, k)| **k != Name::Global)
            .map(|(n, _)| n.as_str())
            .collect();
        out.sort_unstable();
        out
    }
}

/// A token of the comment-free text: a word (identifier or keyword), a number or one punctuation
/// character. `directive`: its place in a `#...` line (0 = the `#`).
struct Token<'a> {
    text: &'a str,
    at: Range<usize>,
    word: bool,
    directive: Option<usize>,
}

fn tokens(masked: &str) -> Vec<Token<'_>> {
    let b = masked.as_bytes();
    let word_char = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut out = Vec::new();
    let mut directive: Option<usize> = None;
    let mut line_start = true;
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c == b'\n' {
            let continued = masked[..i].trim_end_matches('\r').ends_with('\\');
            if !continued {
                directive = None;
                line_start = true;
            }
            i += 1;
            continue;
        }
        if c.is_ascii_whitespace() || c == b'\\' {
            i += 1;
            continue;
        }
        if c == b'#' && line_start {
            directive = Some(0);
        }
        line_start = false;
        let start = i;
        let number =
            c.is_ascii_digit() || (c == b'.' && b.get(i + 1).is_some_and(u8::is_ascii_digit));
        if number {
            while i < b.len() && (word_char(b[i]) || b[i] == b'.') {
                i += 1;
            }
        } else if word_char(c) {
            while i < b.len() && word_char(b[i]) {
                i += 1;
            }
        } else {
            i += masked[i..].chars().next().map_or(1, char::len_utf8);
        }
        out.push(Token {
            text: &masked[start..i],
            at: start..i,
            word: !number && word_char(c),
            directive,
        });
        directive = directive.map(|n| n + 1);
    }
    out
}

/// The names `src` declares at global scope.
pub(crate) fn declared_names(src: &str) -> Names {
    let masked = mask_comments(src);
    let all = tokens(&masked);
    let mut names = HashMap::new();
    for (i, t) in all.iter().enumerate() {
        if t.directive == Some(1) && t.text == "define" {
            if let Some(name) = all.get(i + 1).filter(|n| n.word) {
                // `#define X (1)` is no function macro: the parenthesis must touch the name
                let call = masked.as_bytes().get(name.at.end) == Some(&b'(');
                let kind = if call {
                    Name::FunctionMacro
                } else {
                    Name::Macro
                };
                names.insert(name.text.to_string(), kind);
            }
        }
    }
    let code: Vec<_> = all.iter().filter(|t| t.directive.is_none()).collect();
    // Depth in braces, and in parentheses / brackets.
    let (mut braces, mut parens) = (0usize, 0usize);
    let mut in_struct = false;
    for (i, t) in code.iter().enumerate() {
        match t.text {
            "{" => {
                if braces == 0 {
                    let word = |back: usize| i.checked_sub(back).map(|k| code[k].text);
                    in_struct = word(2) == Some("struct") || word(1) == Some("struct");
                }
                braces += 1;
            }
            "}" => braces = braces.saturating_sub(1),
            "(" | "[" => parens += 1,
            ")" | "]" => parens = parens.saturating_sub(1),
            _ => {}
        }
        let next = code.get(i + 1).map_or("", |n| n.text);
        if !t.word || braces > 0 || parens > 0 || !matches!(next, "(" | "=" | ";" | "," | "[" | "{")
        {
            continue;
        }
        let Some(prev) = i.checked_sub(1).map(|k| code[k]) else {
            continue;
        };
        let after_type = match prev.text {
            "]" | "," => true,
            "}" => in_struct,
            _ => prev.word && !is_in(QUALIFIERS, prev.text),
        };
        if after_type && !t.text.starts_with("gl_") {
            names.entry(t.text.to_string()).or_insert(Name::Global);
        }
    }
    Names(names)
}

/// `src` with `prefix` before every use of `names`.
pub(crate) fn rename(src: &str, names: &Names, prefix: &str) -> Renamed {
    let masked = mask_comments(src);
    let all = tokens(&masked);
    let members = struct_members(&all);
    let mut text = String::with_capacity(src.len());
    let mut edits = Vec::new();
    let mut copied = 0;
    for (i, t) in all.iter().enumerate() {
        let Some(kind) = names.0.get(t.text).filter(|_| t.word) else {
            continue;
        };
        let defined = i > 0 && t.directive == Some(2) && all[i - 1].text == "define";
        // `p.x` and the `x` of `struct { float x; }` are other names than a global `x`
        let member = members[i] || (i > 0 && all[i - 1].text == ".");
        let ours = match kind {
            Name::Global => !member,
            Name::Macro => true,
            Name::FunctionMacro => {
                defined || !member || all.get(i + 1).is_some_and(|n| n.text == "(")
            }
        };
        // the word after `#` is the directive
        if !ours || t.directive == Some(1) {
            continue;
        }
        text.push_str(&src[copied..t.at.start]);
        let start = text.len();
        text.push_str(prefix);
        text.push_str(t.text);
        edits.push(Edit {
            source: t.at.clone(),
            renamed: start..text.len(),
        });
        copied = t.at.end;
    }
    text.push_str(&src[copied..]);
    Renamed { text, edits }
}

/// Per token: whether it is the name of a member in a `struct` body.
fn struct_members(all: &[Token<'_>]) -> Vec<bool> {
    let mut out = vec![false; all.len()];
    let mut body = false;
    let mut opening = false;
    let mut typed = false;
    let mut brackets = 0usize;
    for (i, t) in all
        .iter()
        .enumerate()
        .filter(|(_, t)| t.directive.is_none())
    {
        match t.text {
            "struct" => opening = true,
            "{" if opening => (body, opening, typed) = (true, false, false),
            "}" => body = false,
            ";" => (opening, typed) = (false, false),
            "[" => brackets += 1,
            "]" => brackets = brackets.saturating_sub(1),
            w if body && t.word && brackets == 0 && !is_in(QUALIFIERS, w) => {
                out[i] = typed;
                typed = true;
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn renamed(src: &str) -> String {
        let r = rename(src, &declared_names(src), "Q_");
        for e in &r.edits {
            assert_eq!(
                r.text[e.renamed.clone()],
                format!("Q_{}", &src[e.source.clone()])
            );
        }
        r.text
    }

    fn names(src: &str) -> Vec<String> {
        let mut n: Vec<_> = declared_names(src).0.into_keys().collect();
        n.sort();
        n
    }

    #[test]
    fn finds_every_kind_of_global_name_and_no_type() {
        let src = "// float no(vec2 p);
#define PI 3.14
#define ROT(a) mat2(cos(a), \\
    sin(a), -sin(a), cos(a))
precision highp float;
struct Hit { float d; vec3 at; } gHit;
const float A = 1.0, B = max(A, 2.0);
const float W[3] = float[3](1.0, 2.0, 3.0);
const vec2[2] V = vec2[2](vec2(0.0), vec2(A));
float state;
float hash(vec2 p) { float local = p.x; return local; }
vec3[2] two() { return vec3[2](vec3(0.0), vec3(1.0)); }
float map(vec3 p) { return hash(p.xy); }
";
        assert_eq!(
            names(src),
            ["A", "B", "Hit", "PI", "ROT", "V", "W", "gHit", "hash", "map", "state", "two"]
        );
    }

    #[test]
    fn swizzles_members_comments_and_numbers_stay() {
        let src = "float x; /* x */ struct S { float x, y[2]; S2 e; };
const float e5 = 1e5; // x
float f(S s, vec3 p) { x = p.x + s.x + 1.e5; return x * e5; }";
        assert_eq!(
            renamed(src),
            "float Q_x; /* x */ struct Q_S { float x, y[2]; S2 e; };
const float Q_e5 = 1e5; // x
float Q_f(Q_S s, vec3 p) { Q_x = p.x + s.x + 1.e5; return Q_x * Q_e5; }"
        );
    }

    #[test]
    fn a_macro_is_renamed_wherever_the_preprocessor_would_replace_it() {
        let src = "#define SW xz\n#define r(a) (a)\n#ifdef SW\nfloat f(vec3 p) { return r(p.SW.x) + p.r; }\n#endif\n#undef SW\n";
        assert_eq!(
            renamed(src),
            "#define Q_SW xz\n#define Q_r(a) (a)\n#ifdef Q_SW\nfloat Q_f(vec3 p) { return Q_r(p.Q_SW.x) + p.r; }\n#endif\n#undef Q_SW\n"
        );
    }

    #[test]
    fn builtin_overloads_can_be_left_out() {
        let n = declared_names("float mod(vec2 a) { return a.x; }\nfloat g() { return 1.0; }\n");
        assert_eq!(n.0.len(), 2);
        assert_eq!(n.without_builtins().unwrap().0.len(), 1);
        assert!(declared_names("float g() { return 1.0; }")
            .without_builtins()
            .is_none());
    }
}
