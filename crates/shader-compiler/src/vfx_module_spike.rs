//! **G-S1 spike** (decision 0043 #5, "G-S1 result"): a custom GLSL VFX module compiled on its
//! own and spliced as WGSL functions into the lane's WGSL update kernel (option (c), per-function
//! GLSL -> WGSL). Not wired into the app; the wasm export is `compileVfxModuleSpike`.
//!
//! The user writes one fragment that defines
//!
//! ```glsl
//! void module(inout Particle particle, float time, float deltaTime, float <param>...) { ... }
//! ```
//!
//! plus any helper functions / constants / structs. The host prelude declares only `Particle`
//! (the same 4 x vec4 layout as the WGSL kernels, so naga emits the identical struct). After
//! parsing, every user item is renamed with the prefix `vm_<id>_` (no clash with the kernel or
//! another module), the IR is validated and written to WGSL, and the host-owned parts (the
//! `Particle` struct, the empty host `main`, the entry point) are cut off. The kernel then calls
//! `vm_<id>_module(&pt, lane.time, lane.dt, P(k)...)` between two built-in block calls.
//!
//! Limits of the spike (production fixes them in G1): the interface comes from the function's
//! signature, not from the file header 0043 #5 asks for; only `float` params; no `rand` / ctx;
//! the WGSL -> GLSL map is dropped (compile errors are located, runtime WGSL errors are not).

use crate::template::{Assembler, Assembly, LocatedDiagnostic};
use crate::{compile_glsl_edited, Diagnostic, Stage};

/// Fragment id of the module source.
pub const MODULE_FRAGMENT_ID: &str = "module";
/// The GLSL entry function every module defines.
pub const MODULE_ENTRY: &str = "module";
/// Arguments before the params: `particle`, `time`, `deltaTime`.
pub const MODULE_FIXED_ARGS: usize = 3;

/// Result of [`compile_vfx_module`]. `wgsl` is `Some` iff `diagnostics` is empty.
#[derive(Clone, Debug)]
pub struct ModuleCompile {
    /// The module's WGSL items (prefixed constants, structs, functions) to splice into a kernel
    /// that already declares `Particle`.
    pub wgsl: Option<String>,
    /// The WGSL name of the entry (`vm_<id>_module`).
    pub entry: String,
    /// Param names in call order (the entry's arguments after [`MODULE_FIXED_ARGS`]).
    pub params: Vec<String>,
    pub diagnostics: Vec<LocatedDiagnostic>,
}

const PRELUDE: &str = "#version 450
// render-riff VFX custom module wrapper (host-owned, G-S1 spike).
layout(local_size_x = 1) in;
struct Particle {
    vec4 position;
    vec4 velocity;
    vec4 color;
    vec4 attrib;
};
";

const HOST_MAIN: &str = "vm_host_main";

/// Prefix of every user item of module `id` (`id` must be `[A-Za-z0-9_]+`).
pub fn module_prefix(id: &str) -> String {
    format!("vm_{id}_")
}

fn assemble(src: &str) -> Assembly {
    let mut a = Assembler::default();
    a.push(PRELUDE);
    a.push("// ---- fragment: module ----\n");
    a.fragment(MODULE_FRAGMENT_ID, src);
    a.push("\n// ---- end fragment ----\nvoid main() {}\n");
    Assembly {
        glsl: a.glsl,
        fragments: a.fragments,
    }
}

fn template_diag(message: String) -> Diagnostic {
    Diagnostic {
        stage: Stage::Template,
        message,
        glsl_range: None,
    }
}

/// Compile module `id` from its GLSL fragment `src`.
pub fn compile_vfx_module(id: &str, src: &str) -> ModuleCompile {
    let prefix = module_prefix(id);
    let entry = format!("{prefix}{MODULE_ENTRY}");
    let mut params = Vec::new();
    let mut fail = |diagnostics| ModuleCompile {
        wgsl: None,
        entry: entry.clone(),
        params: Vec::new(),
        diagnostics,
    };
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return fail(vec![LocatedDiagnostic {
            stage: Stage::Template,
            message: format!("module id `{id}` must match [A-Za-z0-9_]+"),
            location: None,
        }]);
    }
    let assembly = assemble(src);
    let out = compile_glsl_edited(&assembly.glsl, naga::ShaderStage::Compute, |m| {
        rename(m, &prefix, &mut params)
    });
    let out = match out {
        Ok(o) => o,
        Err(diags) => {
            return fail(
                diags
                    .into_iter()
                    .map(|d| LocatedDiagnostic {
                        stage: d.stage,
                        message: d.message,
                        location: d.glsl_range.map(|r| assembly.locate(r)),
                    })
                    .collect(),
            )
        }
    };
    ModuleCompile {
        wgsl: Some(extract(&out.wgsl)),
        entry,
        params,
        diagnostics: Vec::new(),
    }
}

/// Rename the user items (the IR keeps the GLSL names; naga's namer only escapes keywords).
fn rename(m: &mut naga::Module, prefix: &str, params: &mut Vec<String>) -> Vec<Diagnostic> {
    let mut errors = Vec::new();
    let mut found_entry = false;
    for (_, f) in m.functions.iter_mut() {
        let name = f.name.clone().unwrap_or_default();
        if name == "main" {
            f.name = Some(HOST_MAIN.to_string());
            continue;
        }
        if name == MODULE_ENTRY {
            found_entry = true;
            let args: Vec<_> = f.arguments.iter().collect();
            let fixed_ok = args.len() >= MODULE_FIXED_ARGS
                && matches!(m.types[args[0].ty].inner, naga::TypeInner::Pointer { .. });
            if !fixed_ok {
                errors.push(template_diag(format!(
                    "`{MODULE_ENTRY}` must be `void {MODULE_ENTRY}(inout Particle particle, float time, float deltaTime, float <param>...)`"
                )));
            }
            params.extend(
                args.iter()
                    .skip(MODULE_FIXED_ARGS)
                    .map(|a| a.name.clone().unwrap_or_default()),
            );
        }
        f.name = Some(format!("{prefix}{name}"));
    }
    if !found_entry {
        errors.push(template_diag(format!(
            "the module defines no `{MODULE_ENTRY}` function"
        )));
    }
    for (_, c) in m.constants.iter_mut() {
        if let Some(n) = &c.name {
            c.name = Some(format!("{prefix}{n}"));
        }
    }
    for (_, g) in m.global_variables.iter_mut() {
        if g.space != naga::AddressSpace::Private {
            errors.push(template_diag(format!(
                "a module may not declare buffers / uniforms (`{}`)",
                g.name.clone().unwrap_or_default()
            )));
        }
        if let Some(n) = &g.name {
            g.name = Some(format!("{prefix}{n}"));
        }
    }
    // Types: every named struct except the host's Particle (UniqueArena: rebuild names in place).
    let renamed: Vec<_> = m
        .types
        .iter()
        .map(|(h, t)| match &t.name {
            Some(n) if n != "Particle" && matches!(t.inner, naga::TypeInner::Struct { .. }) => {
                (h, Some(format!("{prefix}{n}")))
            }
            _ => (h, None),
        })
        .collect();
    if renamed.iter().any(|(_, n)| n.is_some()) {
        let mut types = naga::UniqueArena::new();
        for (h, n) in renamed {
            let mut t = m.types[h].clone();
            if let Some(n) = n {
                t.name = Some(n);
            }
            let span = m.types.get_span(h);
            types.insert(t, span);
        }
        m.types = types;
    }
    errors
}

/// Cut the host-owned parts off the written WGSL: the `Particle` struct, the host main and the
/// entry point (written last).
fn extract(wgsl: &str) -> String {
    let mut s = wgsl.to_string();
    if let Some(cut) = s.find(&format!("fn {HOST_MAIN}(")) {
        s.truncate(cut);
    }
    if let Some(start) = s.find("struct Particle {") {
        let end = s[start..]
            .find("\n}\n")
            .map(|e| start + e + 3)
            .unwrap_or(start);
        s.replace_range(start..end, "");
    }
    s.trim().to_string() + "\n"
}
