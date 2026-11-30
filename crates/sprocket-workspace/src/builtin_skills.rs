pub struct BuiltinSkill {
    pub name: &'static str,
    pub contents: &'static str,
    pub integration: Option<&'static str>,
}

include!(concat!(env!("OUT_DIR"), "/builtin_skills_generated.rs"));

#[cfg(test)]
mod tests;
