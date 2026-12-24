//! Material files (M2a, docs/plans/active/f4-materials.md D1 / D3): the user's `surface()` with
//! declared params, compiled into the G-buffer fragment of the scene meshes. Wasm: template
//! `fragmentMaterial` of `compile`, and `parseMaterial` (declaration only).
//!
//! ```glsl
//! /* rr-material
//! {"doc": "World-space stripes.",
//!  "params": {"width": {"type": "float", "default": 0.1, "unit": "m", "doc": "Stripe width."}}}
//! */
//! Surface surface(Surface s, float width) {
//!     s.albedo *= step(0.5, fract(vWorldPos.y / width));
//!     return s;
//! }
//! ```
//!
//! - The declaration is optional (none = no params). Keys: `doc`, `params`; a param has the
//!   keys of an `rr-module` declaration ([`crate::vfx_module`]) and `ui`: `"color"` on a `vec3` =
//!   an editor shows the value as a colour; it is linear RGB, as the shader receives it.
//!   [`MATERIAL_RESERVED`] names are the built-in values every material has: they arrive in `s`.
//! - `surface()` takes the `Surface`, then every declared param by value, in declaration order and
//!   under its declared name.
//! - Everything else visible to the file is the `surface` slot's prelude
//!   ([`crate::fragment_template::surface_prelude`]).
//!
//! **GPU contract**: groups 0 (Camera) and 1 (`Frame`) as in the `surface` slot; group
//! [`MATERIAL_GROUP`] binding [`MATERIAL_BINDING`] is a read-only storage array of
//! `MeshMaterial` ([`MATERIAL_FIELDS`], [`MATERIAL_SIZE`] B per instance), indexed by the
//! `flat uint` at location [`MATERIAL_INSTANCE_LOCATION`]. The user params are packed tightly into
//! `user[4]` in declaration order (a vecN takes N floats, no alignment padding; `int` / `bool` are
//! stored as floats and converted here).

use crate::fragment_template::{
    surface_prelude, GBUFFER_ENCODE_GLSL, SURFACE_INSTEAD, SURFACE_MAIN_ENCODE,
};
pub use crate::slot_file::diagnostic_line;
use crate::slot_file::{self, param_args, PackedParam, SlotFile};
use crate::template::{Field, LocatedDiagnostic, ParticleCompile};
use crate::vfx_module::FileError;

/// Tag after `/*` that starts the declaration comment.
pub const MATERIAL_HEADER_TAG: &str = "rr-material";
/// Fragment id of a material file when the caller names none (`material.<name>` otherwise).
pub const MATERIAL_FRAGMENT_ID: &str = "material";
/// Built-in values of every material: not available as param names.
pub const MATERIAL_RESERVED: [&str; 5] = [
    "color",
    "roughness",
    "metallic",
    "emissive",
    "emissiveIntensity",
];
/// Bind group / binding of `readonly buffer RrMaterials { MeshMaterial rrMaterials[]; }`.
pub const MATERIAL_GROUP: u32 = 2;
pub const MATERIAL_BINDING: u32 = 0;
/// Location of the `flat uint` instance index from the mesh vertex shader.
pub const MATERIAL_INSTANCE_LOCATION: u32 = 6;
/// Floats available to the declared params (`user[4]`).
pub const MATERIAL_PARAM_FLOATS: usize = 16;
/// Bytes per `MeshMaterial` (std430).
pub const MATERIAL_SIZE: u32 = 112;
pub const MATERIAL_FIELDS: &[Field] = &[
    // linear, w = 1
    Field {
        glsl_name: "color",
        glsl_type: "vec4",
        offset: 0,
        size: 16,
    },
    // linear, w = 0
    Field {
        glsl_name: "emissive",
        glsl_type: "vec4",
        offset: 16,
        size: 16,
    },
    // x = roughness, y = metallic
    Field {
        glsl_name: "rm",
        glsl_type: "vec4",
        offset: 32,
        size: 16,
    },
    Field {
        glsl_name: "user",
        glsl_type: "vec4[4]",
        offset: 48,
        size: 64,
    },
];

const FILE: SlotFile = SlotFile {
    tag: MATERIAL_HEADER_TAG,
    keys: &["doc", "params"],
    reserved: &MATERIAL_RESERVED,
    reserved_message: "is a built-in value of every material: read it from the `Surface` argument, or choose another name",
    max_floats: MATERIAL_PARAM_FLOATS,
    what: "the material",
    banner: "material",
    ret: "Surface",
    entry: "surface",
    fixed: &[("Surface", "s")],
    first_inout: true,
    unique_args: true,
    instead: SURFACE_INSTEAD,
};

/// A declared param and its place in the instance's 16 user floats.
pub type MaterialParam = PackedParam;

/// The parsed declaration (empty for a file without one).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MaterialDeclaration {
    pub doc: Option<String>,
    /// In declaration order.
    pub params: Vec<MaterialParam>,
}

/// Result of [`compile_material`].
#[derive(Clone, Debug)]
pub struct MaterialCompile {
    pub compile: ParticleCompile,
    /// `Some` when the declaration parsed (even if the GLSL then failed).
    pub declaration: Option<MaterialDeclaration>,
}

fn parse(src: &str) -> Result<MaterialDeclaration, Vec<FileError>> {
    let d = slot_file::parse(&FILE, src, |_, _| ())?;
    Ok(
        d.map_or_else(MaterialDeclaration::default, |d| MaterialDeclaration {
            doc: d.doc,
            params: d.params,
        }),
    )
}

/// Parse only the declaration of the material file `src`: cheap (no GLSL front end).
/// Diagnostics are located in fragment `fragment_id`.
pub fn parse_material(
    fragment_id: &str,
    src: &str,
) -> Result<MaterialDeclaration, Vec<LocatedDiagnostic>> {
    parse(src).map_err(|errs| slot_file::locate_errors(fragment_id, src, errs))
}

/// Host-owned declarations: the `surface` slot's, plus the instance's material record.
pub fn material_prelude() -> String {
    format!(
        "{}// M2a: the built-in values and the packed user params of one mesh instance.
layout(location = {MATERIAL_INSTANCE_LOCATION}) flat in uint rrInstance;
struct MeshMaterial {{
    vec4 color;
    vec4 emissive;
    vec4 rm;
    vec4 user[4];
}};
layout(std430, set = {MATERIAL_GROUP}, binding = {MATERIAL_BINDING}) readonly buffer RrMaterials {{
    MeshMaterial rrMaterials[];
}};

",
        surface_prelude()
    )
}

fn material_main(decl: &MaterialDeclaration) -> String {
    let args = param_args(&decl.params, "m.user");
    format!(
        "
void main() {{
    MeshMaterial m = rrMaterials[rrInstance];
    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
    Surface s = Surface(m.color.rgb, m.rm.x, m.rm.y, m.emissive.rgb, n);
    s = surface(s{args});
{SURFACE_MAIN_ENCODE}"
    )
}

/// Compile the material file `src` to a G-buffer fragment shader (entry `main`). Every location
/// in the file carries `fragment_id` and byte offsets of the whole file.
pub fn compile_material(fragment_id: &str, src: &str) -> MaterialCompile {
    let main = |d: &MaterialDeclaration| format!("{GBUFFER_ENCODE_GLSL}{}", material_main(d));
    let (compile, declaration) = slot_file::compile(
        &FILE,
        fragment_id,
        src,
        &material_prelude(),
        parse(src),
        |d| (&d.params, main(d)),
    );
    MaterialCompile {
        compile,
        declaration,
    }
}
