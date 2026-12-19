//! Build driver for Rewhats View.
//!
//! `cargo xtask build` does the whole pipeline with one command:
//!
//! 1. `cargo build -p rewhatsview-wasm --target wasm32-unknown-unknown --release`
//! 2. `wasm-bindgen --target no-modules` (classic script glue, no ES modules —
//!    an inline module script does not run from `file://` in every browser)
//! 3. `wasm-opt -Oz` to shrink the module
//! 4. inline the optimised wasm (base64), the glue, the CSS and the app JS
//!    into `dist/rewhats-view.html`
//!
//! Options:
//!   --debug        build the wasm without optimisations (faster, bigger)
//!   --no-wasm      reuse the existing wasm output, only re-inline the UI
//!   --no-opt       skip wasm-opt
//!
//! Tool lookup: `wasm-bindgen` and `wasm-opt` are searched on PATH, then in
//! `~/.local/bin` and `~/.cargo/bin`.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

const CSS_FILES: &[&str] = &[
    "ui/css/base.css",
    "ui/css/landing.css",
    "ui/css/chat.css",
    "ui/css/media.css",
    "ui/css/print.css",
    "ui/css/responsive.css",
];

const JS_FILES: &[&str] = &[
    "ui/js/zip.js",
    "ui/js/core.js",
    "ui/js/identity.js",
    "ui/js/view.js",
    "ui/js/features.js",
    "ui/js/print.js",
    "ui/js/boot.js",
];

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("build");
    let flags: Vec<&str> = args.iter().skip(1).map(String::as_str).collect();
    let result = match cmd {
        "build" => build(&flags),
        "fixtures" => fixtures(&flags),
        "help" | "-h" | "--help" => {
            println!("usage: cargo xtask <build|fixtures> [options]");
            Ok(())
        }
        other => Err(format!("unknown xtask command: {other}")),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("xtask: {e}");
            ExitCode::FAILURE
        }
    }
}

fn root() -> PathBuf {
    // crates/xtask -> workspace root
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .expect("workspace root")
        .to_path_buf()
}

fn find_tool(name: &str) -> Option<PathBuf> {
    if let Some(p) = which(name) {
        return Some(p);
    }
    let home = env::var_os("HOME").map(PathBuf::from)?;
    for dir in [home.join(".local/bin"), home.join(".cargo/bin")] {
        let cand = dir.join(name);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

fn which(name: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    env::split_paths(&paths)
        .map(|p| p.join(name))
        .find(|p| p.is_file())
}

fn run(cmd: &Path, args: &[&str]) -> Result<(), String> {
    let out = Command::new(cmd)
        .args(args)
        .output()
        .map_err(|e| format!("failed to run {}: {e}", cmd.display()))?;
    if !out.status.success() {
        return Err(format!(
            "{} {} failed:\n{}{}",
            cmd.display(),
            args.join(" "),
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
}

fn build(flags: &[&str]) -> Result<(), String> {
    let root = root();
    env::set_current_dir(&root).map_err(|e| e.to_string())?;
    let debug = flags.contains(&"--debug");
    let no_wasm = flags.contains(&"--no-wasm");
    let no_opt = flags.contains(&"--no-opt") || debug;

    let wasm_out_dir = root.join("target/wasm-out");
    let wasm_js = wasm_out_dir.join("rewhatsview_wasm.js");
    let wasm_bg = wasm_out_dir.join("rewhatsview_wasm_bg.wasm");

    if !no_wasm {
        let cargo = env::var_os("CARGO")
            .map(PathBuf::from)
            .unwrap_or_else(|| "cargo".into());
        let mut args: Vec<&str> = vec![
            "build",
            "-p",
            "rewhatsview-wasm",
            "--target",
            "wasm32-unknown-unknown",
            "--lib",
        ];
        if !debug {
            args.push("--release");
        }
        println!("[1/4] cargo {}", args.join(" "));
        run(&cargo, &args)?;

        let built = if debug {
            root.join("target/wasm32-unknown-unknown/debug/rewhatsview_wasm.wasm")
        } else {
            root.join("target/wasm32-unknown-unknown/release/rewhatsview_wasm.wasm")
        };

        println!("[2/4] wasm-bindgen --target no-modules");
        let bindgen = find_tool("wasm-bindgen").ok_or(
            "wasm-bindgen not found (install wasm-bindgen-cli 0.2.x, or add ~/.local/bin to PATH)",
        )?;
        fs::create_dir_all(&wasm_out_dir).map_err(|e| e.to_string())?;
        run(
            &bindgen,
            &[
                "--target",
                "no-modules",
                "--no-typescript",
                "--out-dir",
                wasm_out_dir.to_str().unwrap(),
                "--out-name",
                "rewhatsview_wasm",
                built.to_str().unwrap(),
            ],
        )?;

        if !no_opt {
            println!("[3/4] wasm-opt -Oz");
            let opt = find_tool("wasm-opt")
                .ok_or("wasm-opt not found (install binaryen, or add ~/.local/bin to PATH)")?;
            let optimized = wasm_out_dir.join("rewhatsview_wasm_bg.opt.wasm");
            run(
                &opt,
                &[
                    "-Oz",
                    "--enable-bulk-memory",
                    "--enable-nontrapping-float-to-int",
                    "--enable-sign-ext",
                    "--enable-mutable-globals",
                    "--enable-reference-types",
                    "--strip-debug",
                    "--strip-producers",
                    "--vacuum",
                    wasm_bg.to_str().unwrap(),
                    "-o",
                    optimized.to_str().unwrap(),
                ],
            )?;
            fs::copy(&optimized, &wasm_bg).map_err(|e| e.to_string())?;
        } else {
            println!("[3/4] wasm-opt skipped");
        }
    } else {
        println!("[1-3/4] reusing existing wasm output");
    }

    println!("[4/4] inlining into dist/rewhats-view.html");
    let html = assemble(&root, &wasm_js, &wasm_bg)?;
    let dist = root.join("dist");
    fs::create_dir_all(&dist).map_err(|e| e.to_string())?;
    let out = dist.join("rewhats-view.html");
    fs::write(&out, &html).map_err(|e| e.to_string())?;

    let wasm_len = fs::metadata(&wasm_bg).map(|m| m.len()).unwrap_or(0);
    println!(
        "dist/rewhats-view.html  {} bytes ({:.1} KB)   wasm {} bytes ({:.1} KB raw)",
        html.len(),
        html.len() as f64 / 1024.0,
        wasm_len,
        wasm_len as f64 / 1024.0
    );
    Ok(())
}

fn assemble(root: &Path, wasm_js: &Path, wasm_bg: &Path) -> Result<String, String> {
    let mut css = String::new();
    for f in CSS_FILES {
        let p = root.join(f);
        css.push_str(&format!("/* ===== {f} ===== */\n"));
        css.push_str(&read(&p)?);
        css.push('\n');
    }

    let mut app_js = String::new();
    for f in JS_FILES {
        let p = root.join(f);
        app_js.push_str(&format!("\n/* ===== {f} ===== */\n"));
        app_js.push_str(&read(&p)?);
        app_js.push('\n');
    }

    let glue = read(wasm_js)?;
    let wasm_bytes = fs::read(wasm_bg).map_err(|e| e.to_string())?;
    let b64 = base64(&wasm_bytes);

    let mut wasm_js = String::with_capacity(glue.len() + b64.len() + 512);
    wasm_js.push_str(
        "/* Rewhats View wasm module (base64) — instantiated from memory, never fetched */\n",
    );
    wasm_js.push_str("const REWHATSVIEW_WASM_B64 = \"");
    wasm_js.push_str(&b64);
    wasm_js.push_str("\";\n");
    wasm_js.push_str("function rewhatsviewWasmBytes() {\n");
    wasm_js.push_str("  const bin = atob(REWHATSVIEW_WASM_B64);\n");
    wasm_js.push_str("  const bytes = new Uint8Array(bin.length);\n");
    wasm_js.push_str("  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);\n");
    wasm_js.push_str("  return bytes;\n}\n");
    wasm_js.push_str("function noop() {}\n");
    wasm_js.push_str(&glue);
    wasm_js.push_str("\n// Instantiate synchronously from the inlined bytes: no fetch, no\n");
    wasm_js.push_str("// streaming compilation, nothing for CSP default-src 'none' to block.\n");
    wasm_js.push_str("let Core = null;\n");
    wasm_js.push_str("let REWHATSVIEW_CORE_ERROR = '';\n");
    wasm_js.push_str("try {\n");
    wasm_js.push_str("  wasm_bindgen.initSync({ module: rewhatsviewWasmBytes() });\n");
    wasm_js.push_str("  Core = wasm_bindgen;\n");
    wasm_js.push_str("} catch (err) {\n");
    wasm_js.push_str("  const runtime = err && (err.name === 'RuntimeError' ||\n");
    wasm_js.push_str(
        "    (typeof WebAssembly !== 'undefined' && err instanceof WebAssembly.RuntimeError));\n",
    );
    wasm_js.push_str("  REWHATSVIEW_CORE_ERROR = (runtime ? 'WebAssembly runtime error: ' :\n");
    wasm_js.push_str(
        "    'WebAssembly failed to start: ') + ((err && err.message) || String(err));\n",
    );
    wasm_js.push_str("}\n");

    let tpl = read(&root.join("ui/index.html"))?;
    // Guard: none of the inlined payloads may contain a closing tag that
    // would terminate its <script>/<style> element early.
    for (name, payload) in [
        ("css", css.as_str()),
        ("wasm js", wasm_js.as_str()),
        ("app js", app_js.as_str()),
    ] {
        if payload.contains("</script") || payload.contains("</style") {
            return Err(format!(
                "{name} contains a closing </script> or </style> sequence; cannot inline safely"
            ));
        }
    }

    let html = tpl
        .replace("/*__REWHATSVIEW_CSS__*/", &css)
        .replace("/*__REWHATSVIEW_WASM__*/", &wasm_js)
        .replace("/*__REWHATSVIEW_APP__*/", &app_js);
    let header = "<!-- Rewhats View — offline chat viewer. Original developer: Mo Zidan (https://github.com/Mo-zidan3). MIT License. -->\n";
    Ok(format!("{header}{html}"))
}

fn read(p: &Path) -> Result<String, String> {
    fs::read_to_string(p).map_err(|e| format!("read {}: {e}", p.display()))
}

fn fixtures(flags: &[&str]) -> Result<(), String> {
    let root = root();
    let cargo = env::var_os("CARGO")
        .map(PathBuf::from)
        .unwrap_or_else(|| "cargo".into());
    // Build the generator with optimisations: creating 200k-message fixtures
    // is dominated by pixel/zip work, and a release genchat is dramatically
    // faster than the debug profile.
    let mut args: Vec<&str> = vec!["run", "--release", "--quiet", "-p", "genchat", "--"];
    args.extend_from_slice(flags);
    env::set_current_dir(&root).map_err(|e| e.to_string())?;
    println!("cargo {}", args.join(" "));
    run(&cargo, &args)
}

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | data[i + 2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(T[(n >> 6) as usize & 63] as char);
        out.push(T[n as usize & 63] as char);
        i += 3;
    }
    let rem = data.len() - i;
    if rem == 1 {
        let n = (data[i] as u32) << 16;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8);
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(T[(n >> 6) as usize & 63] as char);
        out.push('=');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::base64;

    #[test]
    fn base64_matches_rfc4648() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xff, 0xfe, 0xfd]), "//79");
    }
}
