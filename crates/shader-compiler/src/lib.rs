//! Shader compiler (placeholder; Naga is added in a later task).

/// Crate name, used as a smoke value until real APIs exist.
pub fn crate_name() -> &'static str {
    "shader-compiler"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_crate_name() {
        assert_eq!(crate_name(), "shader-compiler");
    }
}
