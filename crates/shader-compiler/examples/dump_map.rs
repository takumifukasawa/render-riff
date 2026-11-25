//! Debug helper: print the WGSL and every map entry for a GLSL compute file.
//! `cargo run -p shader-compiler --example dump_map -- <file.comp>`

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("usage: dump_map <file.comp>");
    let src = std::fs::read_to_string(path).expect("read");
    match shader_compiler::compile_glsl_compute(&src) {
        Ok(out) => {
            println!("{}", out.wgsl);
            for e in &out.map {
                println!(
                    "{:?} {:?} {:?}  <=  {:?}",
                    e.kind,
                    e.wgsl_range,
                    &out.wgsl[e.wgsl_range.clone()],
                    &src[e.glsl_range.clone()]
                );
            }
        }
        Err(d) => println!("{d:#?}"),
    }
}
