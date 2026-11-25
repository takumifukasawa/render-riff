//! Host-side particle compute template (stub; see tests/template.rs).

use crate::{MapKind, Stage};
use std::ops::Range;

pub const ACCELERATION_FRAGMENT_ID: &str = "acceleration";
pub const PARTICLE_STRIDE: u32 = 0;
pub const PARAMS_SIZE: u32 = 0;
pub struct Field {
    pub glsl_name: &'static str,
    pub offset: u32,
}
pub const PARTICLE_FIELDS: &[Field] = &[];
pub const PARAMS_FIELDS: &[Field] = &[];

#[derive(Clone, Debug)]
pub struct TemplateOptions {
    pub particle_count: u32,
    pub inject_template_defect: bool,
}
impl Default for TemplateOptions {
    fn default() -> Self {
        todo!()
    }
}
#[derive(Clone, Debug)]
pub struct FragmentInsertion {
    pub fragment_id: String,
    pub assembled_range: Range<usize>,
}
#[derive(Clone, Debug)]
pub struct Assembly {
    pub glsl: String,
    pub fragments: Vec<FragmentInsertion>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Location {
    pub fragment_id: Option<String>,
    pub bytes: Range<usize>,
    pub utf16: Range<usize>,
    pub assembled_bytes: Range<usize>,
}
#[derive(Clone, Debug)]
pub struct LocatedDiagnostic {
    pub stage: Stage,
    pub message: String,
    pub location: Option<Location>,
}
#[derive(Clone, Debug)]
pub struct LocatedMapEntry {
    pub wgsl_bytes: Range<usize>,
    pub wgsl_utf16: Range<usize>,
    pub kind: MapKind,
    pub glsl: Location,
}
#[derive(Clone, Debug)]
pub struct ParticleCompile {
    pub assembled_glsl: String,
    pub fragments: Vec<FragmentInsertion>,
    pub wgsl: Option<String>,
    pub map: Vec<LocatedMapEntry>,
    pub diagnostics: Vec<LocatedDiagnostic>,
}
pub fn assemble_particle_compute(
    _fragment: &str,
    _options: &TemplateOptions,
) -> Result<Assembly, LocatedDiagnostic> {
    todo!()
}
pub fn compile_particle_fragment(_fragment: &str, _options: &TemplateOptions) -> ParticleCompile {
    todo!()
}
