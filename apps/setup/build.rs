fn main() {
    println!("cargo:rerun-if-changed=windows/hypergate-setup.rc");
    println!("cargo:rerun-if-changed=windows/hypergate-setup.manifest");
    println!("cargo:rerun-if-changed=../shell/assets/hypergate.ico");
    #[cfg(windows)]
    {
        let version = std::env::var("CARGO_PKG_VERSION").unwrap_or_default();
        let mut parts: Vec<u32> = version
            .split(['.', '-', '+'])
            .filter_map(|p| p.parse().ok())
            .take(3)
            .collect();
        parts.resize(4, 0);
        let numeric = format!(
            "SETUP_VERSION={}",
            parts.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
        );
        let text = format!("SETUP_VERSION_STR=\"{version}\"");
        embed_resource::compile("windows/hypergate-setup.rc", [numeric.as_str(), text.as_str()])
            .manifest_required()
            .expect("embedding the setup icon, version and manifest");
    }
}
