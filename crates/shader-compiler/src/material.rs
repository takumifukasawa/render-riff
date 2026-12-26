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
//! - `textures` (M4A, [`crate::material_textures`]): only the textured variant takes a file that
//!   has some ([`compile_material_textured`], or on an SDF [`crate::sdf_material`]).
//! - Everything else visible to the file is the `surface` slot's prelude
//!   ([`crate::fragment_template::surface_prelude`]).
//!
//! **GPU contract**: groups 0 (Camera) and 1 (`Frame`) as in the `surface` slot; group
//! [`MATERIAL_GROUP`] binding [`MATERIAL_BINDING`] is a read-only storage array of
//! `MeshMaterial` ([`MATERIAL_FIELDS`], [`MATERIAL_SIZE`] B per instance), indexed by the
//! `flat uint` at location [`MATERIAL_INSTANCE_LOCATION`]. The user params are packed tightly into
//! `user[4]` in declaration order (a vecN takes N floats, no alignment padding; `int` / `bool` are
//! stored as floats and converted here).

use crate::fragment_template::{surface_prelude, GBUFFER_ENCODE_GLSL, SURFACE_MAIN_ENCODE};
use crate::material_textures::{
    mesh_builtins, parse_textures, texture_prelude, user_functions, MaterialTexture,
    MATERIAL_UV_LOCATION, MESH_DERIVATIVES, MESH_NORMAL, MESH_SETUP,
};
pub use crate::slot_file::diagnostic_line;
use crate::slot_file::{self, param_args, PackedParam, SlotFile};
use crate::template::{Assembler, Field, LocatedDiagnostic, ParticleCompile};
use crate::vfx_module::{ferr, FileError};
use std::ops::Range;

/// Tag after `/*` that starts the declaration comment.
pub const MATERIAL_HEADER_TAG: &str = "rr-material";
/// Fragment id of a material file when the caller names none (`material.<name>` otherwise).
pub const MATERIAL_FRAGMENT_ID: &str = "material";
/// Built-in values of every material: not available as param names.
pub const MATERIAL_RESERVED: [&str; 6] = [
    "color",
    "roughness",
    "metallic",
    "emissive",
    "emissiveIntensity",
    "uvScale",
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
    // linear, w = bit mask of the assigned built-in textures (`material_textures`)
    Field {
        glsl_name: "emissive",
        glsl_type: "vec4",
        offset: 16,
        size: 16,
    },
    // x = roughness, y = metallic, zw = uvScale (0 = 1)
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
    keys: &["doc", "params", "textures"],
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
    instead: "Declare the texture in `textures` of the rr-material comment and read it with tex_<name>(uv), texLod_<name>(uv, lod) or texTri_<name>(p, n) instead",
};

/// A declared param and its place in the instance's 16 user floats.
pub type MaterialParam = PackedParam;

/// The parsed declaration (empty for a file without one).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MaterialDeclaration {
    pub doc: Option<String>,
    /// In declaration order.
    pub params: Vec<MaterialParam>,
    /// In declaration order (M4A).
    pub textures: Vec<MaterialTexture>,
}

/// Result of [`compile_material`].
#[derive(Clone, Debug)]
pub struct MaterialCompile {
    pub compile: ParticleCompile,
    /// `Some` when the declaration parsed (even if the GLSL then failed).
    pub declaration: Option<MaterialDeclaration>,
}

/// A material file's parsed declaration, or what is wrong with it.
pub(crate) struct MaterialFile {
    parsed: Result<MaterialDeclaration, Vec<FileError>>,
    /// The range of the first declared texture's name.
    first_texture: Option<Range<usize>>,
}

impl MaterialFile {
    pub(crate) fn parse(src: &str) -> Self {
        let mut first_texture = None;
        let parsed = slot_file::parse(&FILE, src, |params, items, errs| {
            let textures = items.iter().find(|(key, _, _)| key == "textures");
            let textures = parse_textures(textures.map(|(_, _, v)| v), params, errs);
            first_texture = textures.first().map(|(_, at)| at.clone());
            textures.into_iter().map(|(t, _)| t).collect()
        })
        .map(|d| {
            d.map_or_else(MaterialDeclaration::default, |d| MaterialDeclaration {
                doc: d.doc,
                params: d.params,
                textures: d.extra,
            })
        });
        MaterialFile {
            parsed,
            first_texture,
        }
    }

    pub(crate) fn declaration(self) -> Option<MaterialDeclaration> {
        self.parsed.ok()
    }

    pub(crate) fn textures(&self) -> &[MaterialTexture] {
        self.parsed.as_ref().map_or(&[], |d| &d.textures)
    }

    /// Compile the file `src` after `head`; `tail` = the template's GLSL after it. `textures`:
    /// `head` has the texture functions.
    pub(crate) fn compile(
        self,
        fragment_id: &str,
        src: &str,
        head: &Assembler,
        textures: bool,
        tail: impl FnOnce(&MaterialDeclaration) -> String,
    ) -> MaterialCompile {
        if let (false, Some(at), Ok(_)) = (textures, &self.first_texture, &self.parsed) {
            let e = ferr(
                "the file declares textures, but this compile has no texture bindings: compile the textured variant (option `textures`)",
                at.clone(),
            );
            return MaterialCompile {
                compile: slot_file::refused(&FILE, fragment_id, src, head, vec![e]),
                declaration: self.declaration(),
            };
        }
        let (compile, declaration) =
            slot_file::compile(&FILE, fragment_id, src, head, self.parsed, |d| {
                (&d.params, tail(d))
            });
        MaterialCompile {
            compile,
            declaration,
        }
    }
}

/// Parse only the declaration of the material file `src`: cheap (no GLSL front end).
/// Diagnostics are located in fragment `fragment_id`.
pub fn parse_material(
    fragment_id: &str,
    src: &str,
) -> Result<MaterialDeclaration, Vec<LocatedDiagnostic>> {
    MaterialFile::parse(src)
        .parsed
        .map_err(|errs| slot_file::locate_errors(fragment_id, src, errs))
}

/// The `MeshMaterial` record and the storage array of them, at `group` / `binding`: the mesh
/// template's (per instance) and the SDF templates' (per object).
pub(crate) fn material_records(group: u32, binding: u32) -> String {
    format!(
        "struct MeshMaterial {{
    vec4 color;
    vec4 emissive;
    vec4 rm;
    vec4 user[4];
}};
layout(std430, set = {group}, binding = {binding}) readonly buffer RrMaterials {{
    MeshMaterial rrMaterials[];
}};
"
    )
}

/// Host-owned declarations: the `surface` slot's, plus the instance's material record.
pub fn material_prelude() -> String {
    format!(
        "{}// M2a: the built-in values and the packed user params of one mesh instance.
layout(location = {MATERIAL_INSTANCE_LOCATION}) flat in uint rrInstance;
{}
",
        surface_prelude(),
        material_records(MATERIAL_GROUP, MATERIAL_BINDING)
    )
}

fn material_main(decl: &MaterialDeclaration, textures: bool) -> String {
    let args = param_args(&decl.params, "m.user");
    let (derivatives, setup, builtins) = if textures {
        (MESH_DERIVATIVES, MESH_SETUP, mesh_builtins())
    } else {
        ("", "", String::new())
    };
    format!(
        "
void main() {{
{derivatives}    MeshMaterial m = rrMaterials[rrInstance];
{setup}    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
    Surface s = Surface(m.color.rgb, m.rm.x, m.rm.y, m.emissive.rgb, n);
{builtins}    s = surface(s{args});
{SURFACE_MAIN_ENCODE}"
    )
}

/// Compile the material file `src` to a G-buffer fragment shader (entry `main`). Every location
/// in the file carries `fragment_id` and byte offsets of the whole file.
pub fn compile_material(fragment_id: &str, src: &str) -> MaterialCompile {
    compile_mesh(fragment_id, src, false)
}

/// [`compile_material`] with bind group 3 and the uv at location [`MATERIAL_UV_LOCATION`] (M4A):
/// the built-in textures, `vUv` and the functions of the declared ones
/// ([`crate::material_textures`]).
pub fn compile_material_textured(fragment_id: &str, src: &str) -> MaterialCompile {
    compile_mesh(fragment_id, src, true)
}

fn compile_mesh(fragment_id: &str, src: &str, textures: bool) -> MaterialCompile {
    let file = MaterialFile::parse(src);
    let mut head = Assembler::default();
    head.push(&material_prelude());
    if textures {
        let declared = file.textures();
        head.push(&format!(
            "layout(location = {MATERIAL_UV_LOCATION}) in vec2 rrMeshUv;\n"
        ));
        head.push(&texture_prelude(declared));
        head.push(MESH_NORMAL);
        head.push(&user_functions(declared));
    }
    file.compile(fragment_id, src, &head, textures, |d| {
        format!("{GBUFFER_ENCODE_GLSL}{}", material_main(d, textures))
    })
}
