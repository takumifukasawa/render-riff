//! An SDF object drawn with a material file (M4A, docs/plans/active/f4-m4-materials.md S4): the
//! march of [`crate::fragment_template`] around the map file's `map(p)`, shaded by the material
//! file's `surface()` with its declared params. Wasm: template `fragmentSdfMaterial`.
//!
//! - The map file comes first with its names changed ([`crate::file_rename`]), so the two files
//!   share no name; its own `surface()` is compiled and never called. Diagnostics come back
//!   in the file they belong to, with the names as the user wrote them.
//! - The material file sees what it sees on a mesh: `vWorldPos`, `vObjectPos`, `vNormal` (world) and
//!   `vColor` (the record's colour) are globals with the hit point's values, and with `textures`
//!   `vUv` and the texture functions ([`crate::material_textures`]).
//! - Bind groups as the SDF template's, plus group 3 with `textures`.

use crate::file_rename::{declared_names, rename, Names};
use crate::fragment_template::{
    lint_slot, sdf_main, sdf_prelude, SdfMain, GBUFFER_ENCODE_GLSL, SDF_FRAGMENT_ID, SDF_INSTEAD,
};
use crate::material::{MaterialCompile, MaterialFile};
use crate::material_textures::{builtin_tri_functions, texture_prelude, user_functions};
use crate::slot_file::{self, param_args};
use crate::template::{Assembler, ParticleCompile};

/// Prefix of the map file's names in the assembled GLSL.
const MAP_PREFIX: &str = "rrMap_";

/// The names a material file has on a mesh and the SDF prelude does not declare.
const HIT_GLOBALS: &str =
    "// The hit point for the material: unit world normal, the record's colour.
vec3 vNormal;
vec3 vColor;

";

/// One of the two files: the fragment id its locations carry, and its text.
#[derive(Clone, Copy, Debug)]
pub struct SourceFile<'a> {
    pub fragment_id: &'a str,
    pub src: &'a str,
}

/// Compile the pair to the SDF G-buffer fragment (entry `main`). `declaration` is the material's.
pub fn compile_sdf_material(
    map: SourceFile<'_>,
    material: SourceFile<'_>,
    textures: bool,
) -> MaterialCompile {
    let names = declared_names(map.src);
    let first = compile_with(map, material, textures, &names);
    if first.compile.wgsl.is_some() {
        return first;
    }
    // A map file that overloads a built-in function (`float mod(vec2 v)`) and also calls the
    // built-in lost it by the renaming: keep those names.
    names
        .without_builtins()
        .map(|names| compile_with(map, material, textures, &names))
        .filter(|c| c.compile.wgsl.is_some())
        .unwrap_or(first)
}

fn compile_with(
    map: SourceFile<'_>,
    material: SourceFile<'_>,
    textures: bool,
    names: &Names,
) -> MaterialCompile {
    let file = MaterialFile::parse(material.src);
    let mut head = Assembler::default();
    head.push(&sdf_prelude());
    head.push(&format!("// ---- fragment: {SDF_FRAGMENT_ID} ----\n"));
    head.fragment_renamed(map.fragment_id, map.src, rename(map.src, names, MAP_PREFIX));
    head.push("\n// ---- end fragment ----\n\n");
    let assembly = head.clone().finish();
    let lint = lint_slot(&assembly, 0, SDF_FRAGMENT_ID, map.src, SDF_INSTEAD);
    if !lint.is_empty() {
        return MaterialCompile {
            compile: slot_file::failed(assembly, lint),
            declaration: file.declaration(),
        };
    }
    head.push(HIT_GLOBALS);
    if textures {
        let declared = file.textures();
        head.push(&texture_prelude(declared));
        head.push(&builtin_tri_functions());
        head.push(&user_functions(declared));
    }
    let mut c = file.compile(material.fragment_id, material.src, &head, textures, |d| {
        let args = param_args(&d.params, "m.user");
        let map = if names.has("map") {
            format!("{MAP_PREFIX}map")
        } else {
            "map".to_string()
        };
        // the names of the template's `main` are its own, whatever the material file defines
        let undef: String = declared_names(material.src)
            .macros()
            .iter()
            .map(|m| format!("#undef {m}\n"))
            .collect();
        let main = sdf_main(&SdfMain {
            map: &map,
            textures,
            material_args: Some(&args),
        });
        format!("{undef}{GBUFFER_ENCODE_GLSL}{main}")
    });
    unprefix(&mut c.compile);
    c
}

/// The names in the messages as the user wrote them.
fn unprefix(c: &mut ParticleCompile) {
    for d in &mut c.diagnostics {
        d.message = d.message.replace(MAP_PREFIX, "");
    }
}
