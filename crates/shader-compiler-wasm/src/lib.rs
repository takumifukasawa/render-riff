//! wasm-bindgen bindings for `shader-compiler`'s particle template.
//!
//! JS API (built by `scripts/build-wasm.sh`, wasm-bindgen `--target nodejs`):
//!
//! - `compile(fragmentSrc: string, options?: { particleCount?, injectTemplateDefect? })`
//!   returns a plain JS object, see [`CompileResult`].
//! - `templateLayout()` returns the host template's GPU layout, see [`Layout`];
//!   `fieldTemplateLayout()` / `fragmentTemplateLayout()` those of the other kinds.
//! - `compileVfxModule(id: string, src: string)` compiles a custom VFX module file (G0c), see
//!   [`VfxModuleResult`].
//! - `parseMaterial(src: string)` parses only the `rr-material` declaration of a material file
//!   (M2a), see [`MaterialResult`]; `compile(src, { template: "fragmentMaterial" })` compiles it.
//! - `parsePost(src: string)`: the same for the `rr-post` declaration of a post file (G5P2), see
//!   [`PostResult`]; `compile(src, { template: "fragmentPost" })` compiles it.
//!
//! Values cross the boundary via `serde-wasm-bindgen` with the JSON-compatible
//! serializer: plain objects (no `Map`), `None` -> `null`, field names in
//! camelCase. TypeScript types live in `packages/shader-compiler-wasm/src/index.ts`.

use serde::{Deserialize, Serialize};
use shader_compiler::field_template::{self as ft, FieldTemplateOptions};
use shader_compiler::fragment_template::{self as fr, FragmentKind};
use shader_compiler::material as mat;
use shader_compiler::material_textures as tex;
use shader_compiler::post;
use shader_compiler::sdf_material::{compile_sdf_material, SourceFile};
use shader_compiler::slot_file::{diagnostic_line, PackedParam};
use shader_compiler::template::{self as t, TemplateOptions};
use shader_compiler::vfx_module as vmod;
use shader_compiler::{MapKind, Stage};
use std::ops::Range;
use wasm_bindgen::prelude::*;

/// `options` argument of `compile`. Unknown keys are rejected (see `compile`).
#[derive(Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct CompileOptions {
    pub particle_count: Option<u32>,
    /// Test hook: see `TemplateOptions::inject_template_defect`.
    pub inject_template_defect: bool,
    /// Template kind: `"particle"` (default, stage 1), `"fieldUpdate"` (stage-3 3D
    /// grid field, T308) or a fragment template. `particleCount` is ignored for all
    /// but `"particle"`. (The stage-3 lane `"vfxUpdate"` template went away in G2a:
    /// lane code is custom modules, `compileVfxModule`.)
    pub template: Option<String>,
    /// `"fragmentMaterial"` / `"fragmentPost"` only: the fragment id of the file in locations
    /// (`material.<name>` / `post.<name>`; default `"material"` / `"post"`).
    pub fragment_id: Option<String>,
    /// M4A, `"fragmentMaterial"`, `"fragmentSdf"`, `"fragmentSdfMaterial"` only: the variant with the
    /// textures of bind group 3 (a mesh's uv is location 7 then).
    pub textures: bool,
    /// M4A, `"fragmentSdfMaterial"` only: the material file (the source argument is the map file).
    pub material: Option<MaterialSource>,
}

#[derive(Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialSource {
    /// In locations, as `CompileOptions::fragment_id`.
    pub fragment_id: String,
    pub code: String,
}

impl CompileOptions {
    /// JS keys accepted by `compile`'s `options`.
    pub const KEYS: &'static [&'static str] = &[
        "particleCount",
        "injectTemplateDefect",
        "template",
        "fragmentId",
        "textures",
        "material",
    ];
}

/// `options.template` values.
pub const TEMPLATE_PARTICLE: &str = "particle";
pub const TEMPLATE_FIELD_UPDATE: &str = "fieldUpdate";
/// Stage-4 fragment templates (T401): the `grade` slot and a whole fragment pass.
pub const TEMPLATE_FRAGMENT_GRADE: &str = "fragmentGrade";
pub const TEMPLATE_FRAGMENT_FULL: &str = "fragmentFull";
/// T414: the `surface()` slot of the scene meshes' G-buffer pass.
pub const TEMPLATE_FRAGMENT_SURFACE: &str = "fragmentSurface";
/// T416: `map(p)` of an SDF object (object-space raymarch writing the G-buffer).
pub const TEMPLATE_FRAGMENT_SDF: &str = "fragmentSdf";
/// M2a: a material file (`rr-material` declaration + `surface()` with the params as arguments).
pub const TEMPLATE_FRAGMENT_MATERIAL: &str = "fragmentMaterial";
/// M4A: an SDF object's map file and a material file in one shader ([`CompileOptions::material`]).
pub const TEMPLATE_FRAGMENT_SDF_MATERIAL: &str = "fragmentSdfMaterial";
/// G5P2: a post file (`rr-post` declaration + `post()` with the params as arguments).
pub const TEMPLATE_FRAGMENT_POST: &str = "fragmentPost";

impl From<&CompileOptions> for TemplateOptions {
    fn from(o: &CompileOptions) -> Self {
        let d = TemplateOptions::default();
        TemplateOptions {
            particle_count: o.particle_count.unwrap_or(d.particle_count),
            inject_template_defect: o.inject_template_defect,
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

impl From<Range<usize>> for Span {
    fn from(r: Range<usize>) -> Self {
        Span {
            start: r.start,
            end: r.end,
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    /// `null`: template-owned; ranges are relative to `assembledGlsl`.
    pub fragment_id: Option<String>,
    pub bytes: Span,
    pub utf16: Span,
    pub assembled_bytes: Span,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MapEntry {
    pub wgsl_bytes: Span,
    pub wgsl_utf16: Span,
    /// `"expr" | "stmt" | "function" | "global"`
    pub kind: &'static str,
    pub glsl: Location,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    /// `"template" | "parse" | "validate" | "write"`
    pub stage: &'static str,
    pub message: String,
    pub location: Option<Location>,
    /// Material, post and SDF + material files only: 1-based line in the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Fragment {
    pub fragment_id: String,
    pub assembled_bytes: Span,
    pub assembled_utf16: Span,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompileResult {
    pub ok: bool,
    pub wgsl: Option<String>,
    pub map: Vec<MapEntry>,
    pub diagnostics: Vec<Diagnostic>,
    pub assembled_glsl: String,
    pub fragments: Vec<Fragment>,
    /// M2a, `fragmentMaterial` / `fragmentSdfMaterial` only: the declaration, once it parsed (even if the GLSL failed).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material: Option<MaterialDeclaration>,
    /// G5P2, `fragmentPost` only: as `material`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post: Option<PostDeclaration>,
}

fn location(l: t::Location) -> Location {
    Location {
        fragment_id: l.fragment_id,
        bytes: l.bytes.into(),
        utf16: l.utf16.into(),
        assembled_bytes: l.assembled_bytes.into(),
    }
}

fn diagnostic(d: t::LocatedDiagnostic) -> Diagnostic {
    Diagnostic {
        stage: stage_name(d.stage),
        message: d.message,
        location: d.location.map(location),
        line: None,
    }
}

fn kind_name(k: MapKind) -> &'static str {
    match k {
        MapKind::Expr => "expr",
        MapKind::Stmt => "stmt",
        MapKind::Function => "function",
        MapKind::Global => "global",
    }
}

fn stage_name(s: Stage) -> &'static str {
    match s {
        Stage::Template => "template",
        Stage::Parse => "parse",
        Stage::Validate => "validate",
        Stage::Write => "write",
    }
}

fn refused_options(message: String) -> t::ParticleCompile {
    t::ParticleCompile {
        assembled_glsl: String::new(),
        fragments: Vec::new(),
        wgsl: None,
        map: Vec::new(),
        diagnostics: vec![t::LocatedDiagnostic {
            stage: Stage::Template,
            message,
            location: None,
        }],
    }
}

/// Pure (non-JS) core of `compile`, testable natively.
pub fn compile_result(fragment_src: &str, options: &CompileOptions) -> CompileResult {
    let mut material = None;
    let mut post_decl = None;
    let has_lines = matches!(
        options.template.as_deref(),
        Some(TEMPLATE_FRAGMENT_MATERIAL | TEMPLATE_FRAGMENT_POST | TEMPLATE_FRAGMENT_SDF_MATERIAL)
    );
    let template = options.template.as_deref();
    let c = match template {
        Some(name)
            if options.textures
                && !matches!(
                    name,
                    TEMPLATE_FRAGMENT_MATERIAL
                        | TEMPLATE_FRAGMENT_SDF
                        | TEMPLATE_FRAGMENT_SDF_MATERIAL
                ) =>
        {
            refused_options(format!("template `{name}` has no textured variant"))
        }
        None | Some(TEMPLATE_PARTICLE) => t::compile_particle_fragment(fragment_src, &options.into()),
        Some(TEMPLATE_FIELD_UPDATE) => ft::compile_field_update(
            fragment_src,
            &FieldTemplateOptions {
                inject_template_defect: options.inject_template_defect,
            },
        ),
        Some(TEMPLATE_FRAGMENT_GRADE) => fr::compile_fragment(FragmentKind::Grade, fragment_src),
        Some(TEMPLATE_FRAGMENT_FULL) => fr::compile_fragment(FragmentKind::Full, fragment_src),
        Some(TEMPLATE_FRAGMENT_SURFACE) => {
            fr::compile_fragment(FragmentKind::Surface, fragment_src)
        }
        Some(TEMPLATE_FRAGMENT_SDF) if options.textures => fr::compile_sdf_textured(fragment_src),
        Some(TEMPLATE_FRAGMENT_SDF_MATERIAL) => match &options.material {
            Some(m) => {
                let id = options.fragment_id.as_deref();
                let map = SourceFile {
                    fragment_id: id.unwrap_or(fr::SDF_FRAGMENT_ID),
                    src: fragment_src,
                };
                let file = SourceFile {
                    fragment_id: &m.fragment_id,
                    src: &m.code,
                };
                let c = compile_sdf_material(map, file, options.textures);
                material = c.declaration.map(material_declaration);
                c.compile
            }
            None => refused_options(format!(
                "template `{TEMPLATE_FRAGMENT_SDF_MATERIAL}` needs the option `material`"
            )),
        },
        Some(TEMPLATE_FRAGMENT_SDF) => fr::compile_fragment(FragmentKind::Sdf, fragment_src),
        Some(TEMPLATE_FRAGMENT_MATERIAL) => {
            let id = options.fragment_id.as_deref();
            let id = id.unwrap_or(mat::MATERIAL_FRAGMENT_ID);
            let c = if options.textures {
                mat::compile_material_textured(id, fragment_src)
            } else {
                mat::compile_material(id, fragment_src)
            };
            material = c.declaration.map(material_declaration);
            c.compile
        }
        Some(TEMPLATE_FRAGMENT_POST) => {
            let id = options.fragment_id.as_deref();
            let c = post::compile_post(id.unwrap_or(post::POST_FRAGMENT_ID), fragment_src);
            post_decl = c.declaration.map(post_declaration);
            c.compile
        }
        Some(other) => refused_options(format!(
            "unknown template `{other}` (expected `{TEMPLATE_PARTICLE}`, `{TEMPLATE_FIELD_UPDATE}`, `{TEMPLATE_FRAGMENT_GRADE}`, `{TEMPLATE_FRAGMENT_FULL}`, `{TEMPLATE_FRAGMENT_SURFACE}`, `{TEMPLATE_FRAGMENT_SDF}`, `{TEMPLATE_FRAGMENT_MATERIAL}`, `{TEMPLATE_FRAGMENT_SDF_MATERIAL}` or `{TEMPLATE_FRAGMENT_POST}`)"
        )),
    };
    // the file a diagnostic is located in
    let source_of = |d: &t::LocatedDiagnostic| match &options.material {
        Some(m) if d.location.as_ref()?.fragment_id.as_ref() == Some(&m.fragment_id) => {
            Some(m.code.as_str())
        }
        _ => Some(fragment_src),
    };
    let fragments = c
        .fragments
        .iter()
        .map(|f| Fragment {
            fragment_id: f.fragment_id.clone(),
            assembled_bytes: f.assembled_range.clone().into(),
            assembled_utf16: t::utf16_range(&c.assembled_glsl, f.assembled_range.clone()).into(),
        })
        .collect();
    CompileResult {
        ok: c.wgsl.is_some(),
        wgsl: c.wgsl,
        map: c
            .map
            .into_iter()
            .map(|e| MapEntry {
                wgsl_bytes: e.wgsl_bytes.into(),
                wgsl_utf16: e.wgsl_utf16.into(),
                kind: kind_name(e.kind),
                glsl: location(e.glsl),
            })
            .collect(),
        diagnostics: c
            .diagnostics
            .into_iter()
            .map(|d| Diagnostic {
                line: has_lines
                    .then(|| diagnostic_line(source_of(&d)?, &d))
                    .flatten(),
                ..diagnostic(d)
            })
            .collect(),
        assembled_glsl: c.assembled_glsl,
        fragments,
        material,
        post: post_decl,
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutField {
    pub name: &'static str,
    #[serde(rename = "type")]
    pub ty: &'static str,
    pub offset: u32,
    pub size: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StructLayout {
    /// Struct size (uniform) or array stride (particle), bytes.
    pub size: u32,
    pub fields: Vec<LayoutField>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub acceleration_fragment_id: &'static str,
    pub workgroup_size: u32,
    pub bind_group: u32,
    pub particles_binding: u32,
    pub params_binding: u32,
    /// R416: `Reseeds` flag buffer (`uint reseeded`, set when a particle was re-seeded).
    pub reseeds_binding: u32,
    /// R416: seed of the spawn rule the template re-seeds with.
    pub particle_seed: u32,
    /// R416: re-seed when `|position.xyz| >= 2^reseedBoundExp` m on any axis.
    pub reseed_bound_exp: u32,
    pub default_particle_count: u32,
    pub max_particle_count: u32,
    pub audio_length: usize,
    pub midi_length: usize,
    pub particle: StructLayout,
    pub params: StructLayout,
}

fn fields(f: &[t::Field]) -> Vec<LayoutField> {
    f.iter()
        .map(|f| LayoutField {
            name: f.glsl_name,
            ty: f.glsl_type,
            offset: f.offset,
            size: f.size,
        })
        .collect()
}

pub fn layout() -> Layout {
    Layout {
        acceleration_fragment_id: t::ACCELERATION_FRAGMENT_ID,
        workgroup_size: t::WORKGROUP_SIZE,
        bind_group: t::BIND_GROUP,
        particles_binding: t::BINDING_PARTICLES,
        params_binding: t::BINDING_PARAMS,
        reseeds_binding: t::BINDING_RESEEDS,
        particle_seed: t::PARTICLE_SEED,
        reseed_bound_exp: t::RESEED_BOUND_EXP,
        default_particle_count: t::DEFAULT_PARTICLE_COUNT,
        max_particle_count: t::MAX_PARTICLE_COUNT,
        audio_length: t::AUDIO_LEN,
        midi_length: t::MIDI_LEN,
        particle: StructLayout {
            size: t::PARTICLE_STRIDE,
            fields: fields(t::PARTICLE_FIELDS),
        },
        params: StructLayout {
            size: t::PARAMS_SIZE,
            fields: fields(t::PARAMS_FIELDS),
        },
    }
}

/// GPU layout of the 3D grid field `fieldUpdate` template (`fieldTemplateLayout()`, T308).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldLayout {
    pub update_fragment_id: &'static str,
    pub workgroup_size: u32,
    pub bind_group: u32,
    pub src_binding: u32,
    pub dst_binding: u32,
    pub params_binding: u32,
    pub fixed_scale: u32,
    pub max_fixed: u32,
    pub midi_length: usize,
    pub params: StructLayout,
}

pub fn field_layout() -> FieldLayout {
    FieldLayout {
        update_fragment_id: ft::FIELD_UPDATE_FRAGMENT_ID,
        workgroup_size: ft::FIELD_WORKGROUP_SIZE,
        bind_group: ft::FIELD_BIND_GROUP,
        src_binding: ft::FIELD_BINDING_SRC,
        dst_binding: ft::FIELD_BINDING_DST,
        params_binding: ft::FIELD_BINDING_PARAMS,
        fixed_scale: ft::FIELD_FIXED_SCALE,
        max_fixed: ft::FIELD_MAX_FIXED,
        midi_length: t::MIDI_LEN,
        params: StructLayout {
            size: ft::FIELD_PARAMS_SIZE,
            fields: fields(ft::FIELD_PARAMS_FIELDS),
        },
    }
}

/// GPU contract of the fragment templates (`fragmentTemplateLayout()`, T401).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FragmentLayout {
    pub grade_fragment_id: &'static str,
    pub full_fragment_id: &'static str,
    /// T414: the `surface` slot (Frame block in `surface_frame_group`, binding 0).
    pub surface_fragment_id: &'static str,
    pub surface_frame_group: u32,
    pub surface_default_roughness: f32,
    pub surface_default_metallic: f32,
    /// T416: the SDF template (`map` fragment): groups, group-2 bindings, record size, step cap.
    pub sdf_fragment_id: &'static str,
    pub sdf_camera_group: u32,
    pub sdf_frame_group: u32,
    pub sdf_object_group: u32,
    pub sdf_objects_binding: u32,
    pub sdf_depth_binding: u32,
    pub sdf_sampler_binding: u32,
    /// M4A: the `material` record of each object (group `sdf_object_group`).
    pub sdf_materials_binding: u32,
    pub sdf_object_size: u32,
    pub sdf_max_steps: u32,
    /// M2a: the material template: group / binding of the `MeshMaterial` array, the location of
    /// the instance index, the record, the float budget of the params, the names they may not use.
    pub material_group: u32,
    pub material_binding: u32,
    pub material_instance_location: u32,
    pub material: StructLayout,
    pub material_param_floats: usize,
    pub material_reserved: Vec<&'static str>,
    /// M4A, the textured variants: the group of the sampler and the textures; the bindings of the
    /// built-in slots (`material_texture_slots`, bit `1 << i` of the record's `emissive.w`) and of the
    /// declared ones; the location of the mesh's uv; the names a declared texture may not have.
    pub material_texture_group: u32,
    pub material_texture_sampler_binding: u32,
    pub material_builtin_texture_binding: u32,
    pub material_texture_slots: Vec<&'static str>,
    pub material_declared_texture_binding: u32,
    pub material_max_declared_textures: usize,
    pub material_uv_location: u32,
    pub material_texture_reserved: Vec<&'static str>,
    /// G5P2: post files: the float budget of the params (from param 0), the param that is `mix`,
    /// the names they may not use.
    pub post_param_floats: usize,
    pub post_mix_param: usize,
    pub post_reserved: Vec<&'static str>,
    pub bind_group: u32,
    pub frame_binding: u32,
    pub prev_binding: u32,
    pub capture_binding: u32,
    pub depth_binding: u32,
    pub sampler_binding: u32,
    pub scene_binding: u32,
    pub params_length: usize,
    pub midi_length: usize,
    pub audio_length: usize,
    pub frame: StructLayout,
    /// Library full-screen vertex shader (WGSL); outputs `@location(0) vUv`.
    pub vertex_wgsl: &'static str,
    pub vertex_entry: &'static str,
    pub fragment_entry: &'static str,
    /// Identifiers a slot fragment may not use.
    pub slot_forbidden: Vec<&'static str>,
}

pub fn fragment_layout() -> FragmentLayout {
    FragmentLayout {
        grade_fragment_id: fr::GRADE_FRAGMENT_ID,
        full_fragment_id: fr::FULL_FRAGMENT_ID,
        surface_fragment_id: fr::SURFACE_FRAGMENT_ID,
        surface_frame_group: fr::SURFACE_FRAME_GROUP,
        surface_default_roughness: fr::SURFACE_DEFAULT_ROUGHNESS,
        surface_default_metallic: fr::SURFACE_DEFAULT_METALLIC,
        sdf_fragment_id: fr::SDF_FRAGMENT_ID,
        sdf_camera_group: fr::SDF_CAMERA_GROUP,
        sdf_frame_group: fr::SDF_FRAME_GROUP,
        sdf_object_group: fr::SDF_OBJECT_GROUP,
        sdf_objects_binding: fr::SDF_BINDING_OBJECTS,
        sdf_depth_binding: fr::SDF_BINDING_DEPTH,
        sdf_sampler_binding: fr::SDF_BINDING_SAMPLER,
        sdf_materials_binding: fr::SDF_BINDING_MATERIALS,
        sdf_object_size: fr::SDF_OBJECT_SIZE,
        sdf_max_steps: fr::SDF_MAX_STEPS,
        material_group: mat::MATERIAL_GROUP,
        material_binding: mat::MATERIAL_BINDING,
        material_instance_location: mat::MATERIAL_INSTANCE_LOCATION,
        material: StructLayout {
            size: mat::MATERIAL_SIZE,
            fields: fields(mat::MATERIAL_FIELDS),
        },
        material_param_floats: mat::MATERIAL_PARAM_FLOATS,
        material_reserved: mat::MATERIAL_RESERVED.to_vec(),
        material_texture_group: tex::TEXTURE_GROUP,
        material_texture_sampler_binding: tex::TEXTURE_BINDING_SAMPLER,
        material_builtin_texture_binding: tex::TEXTURE_BINDING_BUILTIN,
        material_texture_slots: tex::TEXTURE_BUILTINS.to_vec(),
        material_declared_texture_binding: tex::TEXTURE_BINDING_DECLARED,
        material_max_declared_textures: tex::TEXTURE_MAX_DECLARED,
        material_uv_location: tex::MATERIAL_UV_LOCATION,
        material_texture_reserved: tex::TEXTURE_RESERVED.to_vec(),
        post_param_floats: post::POST_PARAM_FLOATS,
        post_mix_param: post::POST_MIX_PARAM,
        post_reserved: post::POST_RESERVED.to_vec(),
        bind_group: fr::FRAGMENT_BIND_GROUP,
        frame_binding: fr::FRAGMENT_BINDING_FRAME,
        prev_binding: fr::FRAGMENT_BINDING_PREV,
        capture_binding: fr::FRAGMENT_BINDING_CAPTURE,
        depth_binding: fr::FRAGMENT_BINDING_DEPTH,
        sampler_binding: fr::FRAGMENT_BINDING_SAMPLER,
        scene_binding: fr::FRAGMENT_BINDING_SCENE,
        params_length: fr::FRAGMENT_PARAMS_LEN,
        midi_length: fr::FRAGMENT_MIDI_LEN,
        audio_length: fr::FRAGMENT_AUDIO_LEN,
        frame: StructLayout {
            size: fr::FRAGMENT_FRAME_SIZE,
            fields: fields(fr::FRAGMENT_FRAME_FIELDS),
        },
        vertex_wgsl: fr::FULLSCREEN_VERTEX_WGSL,
        vertex_entry: fr::FULLSCREEN_VERTEX_ENTRY,
        fragment_entry: fr::FRAGMENT_ENTRY,
        slot_forbidden: fr::SLOT_FORBIDDEN.to_vec(),
    }
}

fn to_js<T: Serialize>(v: &T) -> Result<JsValue, JsError> {
    v.serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .map_err(|e| JsError::new(&e.to_string()))
}

/// Assemble the template around `fragment_src` and compile it. Never throws
/// for shader errors (they are `diagnostics`); throws only for malformed
/// `options`.
#[wasm_bindgen]
pub fn compile(fragment_src: &str, options: JsValue) -> Result<JsValue, JsError> {
    let options: CompileOptions = if options.is_undefined() || options.is_null() {
        CompileOptions::default()
    } else {
        // serde-wasm-bindgen only reads declared fields, so `deny_unknown_fields`
        // never fires; check the keys here so a typo is not silently ignored.
        if let Some(obj) = options.dyn_ref::<js_sys::Object>() {
            for key in js_sys::Object::keys(obj).iter() {
                let key = key.as_string().unwrap_or_default();
                if !CompileOptions::KEYS.contains(&key.as_str()) {
                    return Err(JsError::new(&format!(
                        "invalid compile options: unknown key `{key}` (expected one of {:?})",
                        CompileOptions::KEYS
                    )));
                }
            }
        }
        serde_wasm_bindgen::from_value(options)
            .map_err(|e| JsError::new(&format!("invalid compile options: {e}")))?
    };
    to_js(&compile_result(fragment_src, &options))
}

/// The host template's GPU-visible layout (bindings, byte offsets).
#[wasm_bindgen(js_name = templateLayout)]
pub fn template_layout() -> Result<JsValue, JsError> {
    to_js(&layout())
}

/// The 3D grid field `fieldUpdate` template's GPU-visible layout (T308).
#[wasm_bindgen(js_name = fieldTemplateLayout)]
pub fn field_template_layout() -> Result<JsValue, JsError> {
    to_js(&field_layout())
}

/// The fragment templates' GPU contract (T401).
#[wasm_bindgen(js_name = fragmentTemplateLayout)]
pub fn fragment_template_layout() -> Result<JsValue, JsError> {
    to_js(&fragment_layout())
}

/// Result of `validateWgsl`: `ok`, and the first problem with its byte range in the source.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WgslCheck {
    pub ok: bool,
    pub message: Option<String>,
    pub bytes: Option<Span>,
}

pub fn validate_wgsl_result(src: &str) -> WgslCheck {
    match shader_compiler::validate_wgsl(src) {
        Ok(()) => WgslCheck {
            ok: true,
            message: None,
            bytes: None,
        },
        Err(p) => WgslCheck {
            ok: false,
            message: Some(p.message),
            bytes: p.bytes.map(Into::into),
        },
    }
}

/// `validateWgsl(src)` -> `{ ok, message, bytes }` (see [`validate_wgsl_result`]).
#[wasm_bindgen(js_name = validateWgsl)]
pub fn validate_wgsl(src: &str) -> Result<JsValue, JsError> {
    to_js(&validate_wgsl_result(src))
}

/// G0c: a declared param of a custom VFX module (see `shader_compiler::vfx_module`).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VfxModuleParam {
    pub name: String,
    /// `"float" | "vec2" | "vec3" | "vec4" | "int" | "bool"`
    #[serde(rename = "type")]
    pub ty: &'static str,
    /// `components` numbers; `bool` is 0 / 1.
    pub default: Vec<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub unit: Option<String>,
    pub doc: String,
}

/// G0c: the module's `rr-module` declaration.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VfxModuleDeclaration {
    pub doc: Option<String>,
    pub reads: Vec<String>,
    pub writes: Vec<String>,
    pub params: Vec<VfxModuleParam>,
    /// `[alias, swizzle of particle.user]` in declaration order.
    pub user: Vec<(String, String)>,
}

/// G0c: an argument of `module` after `(particle, ctx, time, deltaTime)`, in call order.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VfxModuleArg {
    pub name: String,
    /// `"param" | "local"`
    pub kind: &'static str,
    #[serde(rename = "type")]
    pub ty: &'static str,
    /// A written local: the kernel passes `&local_<name>`.
    pub by_pointer: bool,
}

/// G0c: a diagnostic of `compileVfxModule` (`line` is 1-based in the module file).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VfxModuleDiagnostic {
    pub stage: &'static str,
    pub message: String,
    pub location: Option<Location>,
    pub line: Option<usize>,
}

/// G0c: result of `compileVfxModule`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VfxModuleResult {
    pub ok: bool,
    pub wgsl: Option<String>,
    pub entry: String,
    pub declaration: Option<VfxModuleDeclaration>,
    pub args: Vec<VfxModuleArg>,
    pub map: Vec<MapEntry>,
    pub diagnostics: Vec<VfxModuleDiagnostic>,
}

fn module_param(p: vmod::ModuleParam) -> VfxModuleParam {
    VfxModuleParam {
        name: p.name,
        ty: p.ty.name(),
        default: p.default,
        min: p.min,
        max: p.max,
        unit: p.unit,
        doc: p.doc,
    }
}

/// M2a: a declared param of a material or post file and its place in the packed floats.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialParam {
    #[serde(flatten)]
    pub param: VfxModuleParam,
    /// `"color"`: a `vec3` an editor shows as a colour (linear RGB). Left out without the mark.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ui: Option<&'static str>,
    pub offset: usize,
    pub size: usize,
}

/// M2a: the `rr-material` declaration (empty for a file without one).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialDeclaration {
    pub doc: Option<String>,
    pub params: Vec<MaterialParam>,
    /// M4A: left out when the file declares none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub textures: Vec<MaterialTexture>,
}

/// M4A: a declared texture; its binding is `materialDeclaredTextureBinding + slot`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialTexture {
    pub name: String,
    pub doc: String,
    /// `"srgb" | "linear"`
    pub color_space: &'static str,
    pub slot: usize,
}

fn material_declaration(d: mat::MaterialDeclaration) -> MaterialDeclaration {
    MaterialDeclaration {
        doc: d.doc,
        params: packed_params(d.params),
        textures: d
            .textures
            .into_iter()
            .map(|t| MaterialTexture {
                name: t.name,
                doc: t.doc,
                color_space: t.color_space.name(),
                slot: t.slot,
            })
            .collect(),
    }
}

fn packed_params(params: Vec<PackedParam>) -> Vec<MaterialParam> {
    params
        .into_iter()
        .map(|p| MaterialParam {
            ui: p.param.ui.map(|u| u.name()),
            param: module_param(p.param),
            offset: p.offset,
            size: p.size,
        })
        .collect()
}

/// M2a: result of `parseMaterial`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialResult {
    /// `null` iff there are diagnostics.
    pub declaration: Option<MaterialDeclaration>,
    pub diagnostics: Vec<Diagnostic>,
}

pub fn material_result(src: &str) -> MaterialResult {
    match mat::parse_material(mat::MATERIAL_FRAGMENT_ID, src) {
        Ok(d) => MaterialResult {
            declaration: Some(material_declaration(d)),
            diagnostics: Vec::new(),
        },
        Err(e) => MaterialResult {
            declaration: None,
            diagnostics: file_diagnostics(src, e),
        },
    }
}

fn file_diagnostics(src: &str, errs: Vec<t::LocatedDiagnostic>) -> Vec<Diagnostic> {
    errs.into_iter()
        .map(|d| Diagnostic {
            line: diagnostic_line(src, &d),
            ..diagnostic(d)
        })
        .collect()
}

/// M2a: parse the declaration of a material file without compiling its GLSL.
#[wasm_bindgen(js_name = parseMaterial)]
pub fn parse_material(src: &str) -> Result<JsValue, JsError> {
    to_js(&material_result(src))
}

/// G5P2: the `rr-post` declaration (empty for a file without one).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PostDeclaration {
    pub doc: Option<String>,
    pub params: Vec<MaterialParam>,
    pub reads: Vec<String>,
}

fn post_declaration(d: post::PostDeclaration) -> PostDeclaration {
    PostDeclaration {
        doc: d.doc,
        params: packed_params(d.params),
        reads: d.reads,
    }
}

/// G5P2: result of `parsePost`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PostResult {
    /// `null` iff there are diagnostics.
    pub declaration: Option<PostDeclaration>,
    pub diagnostics: Vec<Diagnostic>,
}

pub fn post_result(src: &str) -> PostResult {
    match post::parse_post(post::POST_FRAGMENT_ID, src) {
        Ok(d) => PostResult {
            declaration: Some(post_declaration(d)),
            diagnostics: Vec::new(),
        },
        Err(e) => PostResult {
            declaration: None,
            diagnostics: file_diagnostics(src, e),
        },
    }
}

/// G5P2: parse the declaration of a post file without compiling its GLSL.
#[wasm_bindgen(js_name = parsePost)]
pub fn parse_post(src: &str) -> Result<JsValue, JsError> {
    to_js(&post_result(src))
}

pub fn vfx_module_result(id: &str, src: &str) -> VfxModuleResult {
    let c = vmod::compile_vfx_module(id, src);
    VfxModuleResult {
        ok: c.wgsl.is_some(),
        wgsl: c.wgsl,
        entry: c.entry,
        declaration: c.declaration.map(|d| VfxModuleDeclaration {
            doc: d.doc,
            reads: d.reads,
            writes: d.writes,
            params: d.params.into_iter().map(module_param).collect(),
            user: d.user,
        }),
        args: c
            .args
            .into_iter()
            .map(|a| VfxModuleArg {
                name: a.name,
                kind: match a.kind {
                    vmod::ArgKind::Param => "param",
                    vmod::ArgKind::Local => "local",
                },
                ty: a.ty.name(),
                by_pointer: a.by_pointer,
            })
            .collect(),
        map: c
            .map
            .into_iter()
            .map(|e| MapEntry {
                wgsl_bytes: e.wgsl_bytes.into(),
                wgsl_utf16: e.wgsl_utf16.into(),
                kind: kind_name(e.kind),
                glsl: location(e.glsl),
            })
            .collect(),
        diagnostics: c
            .diagnostics
            .into_iter()
            .map(|d| VfxModuleDiagnostic {
                stage: stage_name(d.stage),
                message: d.message,
                location: d.location.map(location),
                line: d.line,
            })
            .collect(),
    }
}

/// G0c: compile a custom VFX module file (`rr-module` declaration + GLSL) to WGSL functions for
/// a lane kernel (decision 0043 "Custom module file").
#[wasm_bindgen(js_name = compileVfxModule)]
pub fn compile_vfx_module(id: &str, src: &str) -> Result<JsValue, JsError> {
    to_js(&vfx_module_result(id, src))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vfx_module_result_carries_declaration_args_and_lines() {
        let src = "/* rr-module\n{\"reads\": [], \"writes\": [\"local.n\"],\n \"params\": {\"k\": {\"type\": \"int\", \"default\": 2, \"doc\": \"K.\"}}}\n*/\nvoid module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, int k, inout float n) { n = float(k); }\n";
        let r = vfx_module_result("m", src);
        assert!(r.ok, "{:?}", r.diagnostics);
        assert_eq!(r.entry, "vm_m_module");
        let p = &r.declaration.as_ref().unwrap().params[0];
        assert_eq!((p.ty, p.default.as_slice()), ("int", &[2.0][..]));
        assert_eq!(
            r.args
                .iter()
                .map(|a| (a.kind, a.ty, a.by_pointer))
                .collect::<Vec<_>>(),
            [("param", "int", false), ("local", "float", true)]
        );
        assert!(!r.map.is_empty());
        let bad = vfx_module_result("m", &src.replace("\"local.n\"", "\"local.n\", \"oops\""));
        assert!(!bad.ok);
        assert_eq!(bad.diagnostics[0].line, Some(2));
        assert_eq!(bad.diagnostics[0].stage, "template");
    }

    #[test]
    fn validate_wgsl_accepts_good_and_locates_bad_sources() {
        let ok = validate_wgsl_result(
            "@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }\n",
        );
        assert!(ok.ok, "{:?}", ok.message);
        // `target` is a WGSL reserved word (the T415 failure)
        let src = "fn f() -> f32 { let target = 1.0; return target; }\n";
        let bad = validate_wgsl_result(src);
        assert!(!bad.ok);
        let b = bad.bytes.expect("located");
        assert_eq!(&src[b.start..b.end], "target");
        let ty = validate_wgsl_result("fn f() -> f32 { return vec2f(1.0); }\n");
        assert!(!ty.ok);
    }

    #[test]
    fn default_options_compile() {
        let r = compile_result(
            "vec3 acceleration(vec3 position, vec3 velocity, float time) { return -position; }\n",
            &CompileOptions::default(),
        );
        assert!(r.ok, "{:?}", r.diagnostics);
        assert!(!r.map.is_empty());
        assert_eq!(r.fragments.len(), 1);
    }

    #[test]
    fn options_map_onto_template_options() {
        let o = CompileOptions {
            particle_count: Some(10),
            inject_template_defect: true,
            ..CompileOptions::default()
        };
        let t: TemplateOptions = (&o).into();
        assert_eq!(t.particle_count, 10);
        assert!(t.inject_template_defect);
        let d: TemplateOptions = (&CompileOptions::default()).into();
        assert_eq!(d, TemplateOptions::default());
    }

    #[test]
    fn layout_fields_are_contiguous_within_size() {
        let l = layout();
        for s in [&l.particle, &l.params] {
            let last = s.fields.last().unwrap();
            assert!(last.offset + last.size <= s.size);
        }
    }

    #[test]
    fn unknown_template_is_a_diagnostic() {
        // G2a: the stage-3 lane `vfxUpdate` template is gone (custom modules instead)
        for name in ["nope", "vfxUpdate"] {
            let bad = CompileOptions {
                template: Some(name.into()),
                ..CompileOptions::default()
            };
            let r = compile_result("", &bad);
            assert!(!r.ok);
            assert_eq!(r.diagnostics[0].stage, "template");
        }
    }

    #[test]
    fn an_sdf_and_a_material_file_give_lines_in_their_file() {
        let material = |code: &str| CompileOptions {
            template: Some(TEMPLATE_FRAGMENT_SDF_MATERIAL.into()),
            textures: true,
            material: Some(MaterialSource {
                fragment_id: "material.wood".into(),
                code: code.into(),
            }),
            ..CompileOptions::default()
        };
        let map = "float map(vec3 p) { return length(p) - 0.5; }\n";
        let wood = "/* rr-material {\"textures\": {\"grain\": {\"doc\": \"G.\"}}} */\nSurface surface(Surface s) {\n    s.albedo *= tex_grain(vUv).rgb;\n    return s;\n}\n";
        let r = compile_result(map, &material(wood));
        assert!(r.ok, "{:?}", r.diagnostics);
        assert_eq!(r.material.unwrap().textures[0].name, "grain");
        let r = compile_result(map, &material(&wood.replace("return s", "return t")));
        assert_eq!(r.diagnostics[0].line, Some(4));
        let r = compile_result(&format!("\n{}", map.replace("0.5", "q")), &material(wood));
        assert_eq!(r.diagnostics[0].line, Some(2));
        let mut none = material(wood);
        none.material = None;
        assert!(compile_result(map, &none).diagnostics[0]
            .message
            .contains("needs the option `material`"));
        let grade = CompileOptions {
            template: Some(TEMPLATE_FRAGMENT_GRADE.into()),
            textures: true,
            ..CompileOptions::default()
        };
        assert!(compile_result("", &grade).diagnostics[0]
            .message
            .contains("no textured variant"));
    }

    #[test]
    fn field_update_template_compiles() {
        let o = CompileOptions {
            template: Some(TEMPLATE_FIELD_UPDATE.into()),
            ..CompileOptions::default()
        };
        let r = compile_result(
            "float fieldUpdate(float density, float neighborMean, vec3 position, float time) { return density * exp(-decay * deltaTime); }\n",
            &o,
        );
        assert!(r.ok, "{:?}", r.diagnostics);
        assert_eq!(r.fragments[0].fragment_id, "fieldUpdate");
        let l = field_layout();
        assert_eq!(l.fixed_scale, 256);
        assert_eq!(l.params.size, 128);
    }

    #[test]
    fn fragment_templates_compile_and_layout_is_consistent() {
        let g = CompileOptions {
            template: Some(TEMPLATE_FRAGMENT_GRADE.into()),
            ..CompileOptions::default()
        };
        let r = compile_result("vec3 grade(vec3 color, vec2 uv) { return color; }\n", &g);
        assert!(r.ok, "{:?}", r.diagnostics);
        assert_eq!(r.fragments[0].fragment_id, "grade");
        let f = CompileOptions {
            template: Some(TEMPLATE_FRAGMENT_FULL.into()),
            ..CompileOptions::default()
        };
        let r = compile_result("void main() { outColor = vec4(vUv, 0.0, 1.0); }\n", &f);
        assert!(r.ok, "{:?}", r.diagnostics);
        let sf = CompileOptions {
            template: Some(TEMPLATE_FRAGMENT_SURFACE.into()),
            ..CompileOptions::default()
        };
        let r = compile_result("Surface surface(Surface s) { return s; }\n", &sf);
        assert!(r.ok, "{:?}", r.diagnostics);
        assert_eq!(r.fragments[0].fragment_id, "surface");
        let sd = CompileOptions {
            template: Some(TEMPLATE_FRAGMENT_SDF.into()),
            ..CompileOptions::default()
        };
        let r = compile_result("float map(vec3 p) { return length(p) - 0.5; }\n", &sd);
        assert!(r.ok, "{:?}", r.diagnostics);
        assert_eq!(r.fragments[0].fragment_id, "map");
        let l = fragment_layout();
        assert_eq!(l.sdf_object_size, 176);
        assert_eq!(l.frame.size, 192);
        assert_eq!(l.scene_binding, 5);
    }
}
