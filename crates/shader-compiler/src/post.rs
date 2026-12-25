//! Post files (G5P2, docs/plans/active/post-passes.md section 3, decision 0046): the user's
//! `post()` with declared params, compiled into the fragment of a full-screen pass at a post
//! point (render-graph `standard/user-post.ts`). Wasm: template `fragmentPost` of `compile`, and
//! `parsePost` (declaration only).
//!
//! ```glsl
//! /* rr-post
//! {"doc": "Horizontal scanlines.",
//!  "params": {"density": {"type": "float", "default": 240, "doc": "Lines per screen height."}}}
//! */
//! vec3 post(vec3 color, vec2 uv, float density) {
//!     return color * (0.5 + 0.5 * sin(uv.y * density * 6.2831853));
//! }
//! ```
//!
//! - The declaration is optional (none = no params). Keys: `doc`, `params` (as in
//!   [`crate::material`]) and `reads`: `["prev"]` = the pass reads its previous output through
//!   `rrPrevLod` / `rrPrevFetch` (without it the host binds a 1x1 black texture).
//!   [`POST_RESERVED`] names are settings of every pass (the `.post.json`), not params.
//! - `post()` takes the input colour and the UV (0..1, y down), then every declared param by
//!   value, in declaration order and under its declared name.
//! - Everything else visible to the file, and what it may not call, is as in the `grade` slot
//!   ([`FRAGMENT_PRELUDE`]).
//!
//! **GPU contract**: bind group 0 of [`crate::fragment_template`], nothing added. The params are
//! packed tightly into `paramsPacked` in declaration order (a vecN takes N floats, `int` / `bool`
//! are stored as floats), at most [`POST_PARAM_FLOATS`]; float [`POST_MIX_PARAM`] is the pass's
//! `mix`. `main` writes `mix(input, post(...), mix)`, finite, with the input's alpha.

use crate::fragment_template::{FRAGMENT_PARAMS_LEN, FRAGMENT_PRELUDE, POST_INSTEAD};
use crate::slot_file::{self, param_args, PackedParam, SlotFile};
use crate::template::{Assembler, LocatedDiagnostic, ParticleCompile};
use crate::vfx_module::{ferr, str_array, FileError};

pub use crate::slot_file::diagnostic_line;

/// Tag after `/*` that starts the declaration comment.
pub const POST_HEADER_TAG: &str = "rr-post";
/// Fragment id of a post file when the caller names none (`post.<name>` otherwise).
pub const POST_FRAGMENT_ID: &str = "post";
/// Settings of every post pass: not available as param names.
pub const POST_RESERVED: [&str; 4] = ["mix", "enabled", "priority", "point"];
/// Index of `mix` in the 16 floats of `paramsPacked`.
pub const POST_MIX_PARAM: usize = FRAGMENT_PARAMS_LEN - 1;
/// Floats available to the declared params (the ones before `mix`).
pub const POST_PARAM_FLOATS: usize = POST_MIX_PARAM;
/// Supported values of `reads`.
pub const POST_READS: [&str; 1] = ["prev"];

const FILE: SlotFile = SlotFile {
    tag: POST_HEADER_TAG,
    keys: &["doc", "params", "reads"],
    reserved: &POST_RESERVED,
    reserved_message: "is a setting of every post pass (in its .post.json): choose another name",
    max_floats: POST_PARAM_FLOATS,
    what: "the post file",
    banner: "post",
    ret: "vec3",
    entry: "post",
    fixed: &[("vec3", "color"), ("vec2", "uv")],
    first_inout: false,
    unique_args: true,
    instead: POST_INSTEAD,
};

/// The parsed declaration (empty for a file without one).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PostDeclaration {
    pub doc: Option<String>,
    /// In declaration order.
    pub params: Vec<PackedParam>,
    /// Of [`POST_READS`].
    pub reads: Vec<String>,
}

/// Result of [`compile_post`].
#[derive(Clone, Debug)]
pub struct PostCompile {
    pub compile: ParticleCompile,
    /// `Some` when the declaration parsed (even if the GLSL then failed).
    pub declaration: Option<PostDeclaration>,
}

fn parse(src: &str) -> Result<PostDeclaration, Vec<FileError>> {
    let d = slot_file::parse(&FILE, src, |_, items, errs| {
        let mut reads = Vec::new();
        if let Some((_, _, v)) = items.iter().find(|(key, _, _)| key == "reads") {
            for (name, at) in str_array(v, "reads", errs) {
                if POST_READS.contains(&name.as_str()) {
                    reads.push(name);
                } else {
                    errs.push(ferr(
                        format!(
                            "`reads`: `{name}` is not supported yet (supported: {})",
                            POST_READS.join(", ")
                        ),
                        at,
                    ));
                }
            }
        }
        reads
    })?;
    Ok(
        d.map_or_else(PostDeclaration::default, |d| PostDeclaration {
            doc: d.doc,
            params: d.params,
            reads: d.extra,
        }),
    )
}

/// Parse only the declaration of the post file `src`: cheap (no GLSL front end). Diagnostics are
/// located in fragment `fragment_id`.
pub fn parse_post(fragment_id: &str, src: &str) -> Result<PostDeclaration, Vec<LocatedDiagnostic>> {
    parse(src).map_err(|errs| slot_file::locate_errors(fragment_id, src, errs))
}

/// The result of `post()` is made finite before `mix` too: `NaN * 0` is NaN, and a pass at mix 0
/// must show its input.
fn post_main(decl: &PostDeclaration) -> String {
    let args = param_args(&decl.params, "paramsPacked");
    format!(
        "float rrFinite(float v) {{
    return (v >= 0.0 && v <= 65000.0) ? v : (v > 65000.0 ? 65000.0 : 0.0);
}}
vec3 rrFinite3(vec3 v) {{
    return vec3(rrFinite(v.x), rrFinite(v.y), rrFinite(v.z));
}}

void main() {{
    vec4 src = rrSceneFetch(ivec2(gl_FragCoord.xy));
    vec3 g = rrFinite3(post(src.rgb, vUv{args}));
    outColor = vec4(rrFinite3(mix(src.rgb, g, rrParam({POST_MIX_PARAM}))), src.a);
}}
"
    )
}

/// Compile the post file `src` to a full-screen fragment shader (entry `main`). Every location in
/// the file carries `fragment_id` and byte offsets of the whole file.
pub fn compile_post(fragment_id: &str, src: &str) -> PostCompile {
    let mut head = Assembler::default();
    head.push(FRAGMENT_PRELUDE);
    let (compile, declaration) =
        slot_file::compile(&FILE, fragment_id, src, &head, parse(src), |d| {
            (&d.params, post_main(d))
        });
    PostCompile {
        compile,
        declaration,
    }
}
