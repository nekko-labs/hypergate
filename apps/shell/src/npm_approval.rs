//! npm only offers web OTP when both stdin and stdout are terminals. Never
//! forward its challenge, browser URL or user input through the agent pipes.
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, IsTerminal, Write};
use std::process::Command;

pub fn validate(program: &str, with: &[String], args: &[String]) -> Result<(), String> {
    let name = std::path::Path::new(program)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if with.len() != 1 || !matches!(name.to_ascii_lowercase().as_str(), "npm" | "npm.cmd" | "npm.exe") {
        return Err("use --npm-approval with npm and exactly one --with <session-id>".into());
    }
    let word = |s: &str| {
        !s.is_empty() && !s.starts_with('-') && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"@/._-".contains(&b))
    };
    let valid = match args {
        [cmd, file, access, public, tag, label, ignore] if cmd == "publish" => {
            word(file)
                && file.ends_with(".tgz")
                && !file.contains('/')
                && access == "--access"
                && public == "public"
                && tag == "--tag"
                && word(label)
                && ignore == "--ignore-scripts"
        }
        [cmd, list, package] => cmd == "trust" && list == "list" && word(package),
        [cmd, github, package, repo, owner, file, workflow, allow] => {
            cmd == "trust"
                && github == "github"
                && word(package)
                && repo == "--repo"
                && word(owner)
                && file == "--file"
                && word(workflow)
                && allow == "--allow-publish"
        }
        _ => false,
    };
    valid.then_some(()).ok_or_else(|| "expected npm publish FILE.tgz --access public --tag TAG --ignore-scripts, npm trust list PACKAGE, or npm trust github PACKAGE --repo OWNER/REPO --file WORKFLOW --allow-publish".into())
}

fn confirm(input: impl BufRead, mut output: impl Write, args: &[String]) -> io::Result<bool> {
    writeln!(
        output,
        "Hypergate: npm approval\nFolder: {:?}\nCommand: npm {}",
        std::env::current_dir()?,
        args.join(" ")
    )?;
    writeln!(
        output,
        "This may take effect immediately. If npm asks for verification, open its npmjs.com link locally. Never share the link or code."
    )?;
    write!(output, "Type approve to continue, or press Enter to cancel: ")?;
    output.flush()?;
    Ok(input.lines().next().transpose()?.as_deref() == Some("approve"))
}

fn terminal() -> io::Result<(File, File)> {
    #[cfg(windows)]
    let (input, output) = {
        use windows::Win32::System::Console::{AllocConsole, FreeConsole};
        // Detach this short-lived CLI process only. An agent may have piped
        // all three standard handles, so reopen the new console explicitly.
        unsafe {
            let _ = FreeConsole();
            AllocConsole().map_err(io::Error::other)?;
        }
        ("CONIN$", "CONOUT$")
    };
    #[cfg(unix)]
    let (input, output) = ("/dev/tty", "/dev/tty");
    open_terminal(input, output)
}

fn open_terminal(input: &str, output: &str) -> io::Result<(File, File)> {
    let open = |name: &str| OpenOptions::new().read(true).write(true).open(name);
    let (i, o) = (open(input)?, open(output)?);
    if !i.is_terminal() || !o.is_terminal() {
        return Err(io::Error::other("not a terminal"));
    }
    Ok((i, o))
}

pub fn attach(child: &mut Command, args: &[String]) -> Result<(), String> {
    let (input, output) = terminal().map_err(|_| "no approval terminal available; run from a local terminal")?;
    if !confirm(io::BufReader::new(&input), &output, args).map_err(|_| "approval terminal disconnected")? {
        return Err("npm operation cancelled".into());
    }
    connect(child, input, output)
}

fn connect(child: &mut Command, input: File, output: File) -> Result<(), String> {
    // npm prints a clickable URL and polls itself. Do not spawn a browser
    // from the credential-bearing process or allow a custom browser command.
    child
        .args([
            "--no-browser",
            "--registry=https://registry.npmjs.org/",
            "--ignore-scripts",
        ])
        .stdin(input)
        .stderr(output.try_clone().map_err(|_| "cannot attach npm stderr")?)
        .stdout(output);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }
    #[test]
    #[cfg(windows)]
    #[ignore = "run inside a disposable hidden Windows console with Node on PATH"]
    fn npm_terminal_handles() {
        let (input, output) = open_terminal("CONIN$", "CONOUT$").unwrap();
        let mut node = Command::new("node");
        node.args([
            "-e",
            "process.exit([process.stdin,process.stdout,process.stderr].every(s=>s.isTTY) ? 0 : 1)",
            "--",
        ]);
        connect(&mut node, input, output).unwrap();
        assert!(node.status().unwrap().success());
    }
    #[test]
    fn only_explicit_release_commands() {
        let session = args("npm-sign-in");
        let publish = args("publish package.tgz --access public --tag bootstrap --ignore-scripts");
        assert!(validate("npm.cmd", &session, &publish).is_ok());
        assert!(
            validate(
                "npm",
                &session,
                &args("trust github @scope/name --repo team/project --file release.yml --allow-publish")
            )
            .is_ok()
        );
        assert!(validate("npm", &session, &args("trust list package")).is_ok());
        assert!(validate("node", &session, &publish).is_err());
        assert!(validate("npm", &[], &publish).is_err());
        assert!(validate("npm", &args("npm other"), &publish).is_err());
        for command in [
            "trust list --otp=123",
            "publish .",
            "publish x.tgz --access public --tag --force --ignore-scripts",
            "trust list foo\x1b",
            "trust list x --browser=custom",
        ] {
            assert!(validate("npm", &session, &args(command)).is_err());
        }
    }
    #[test]
    fn only_explicit_local_approval_proceeds() {
        for answer in ["", "\n", "no\n", "yes\n", "approve\r\n"] {
            let mut prompt = Vec::new();
            assert_eq!(
                confirm(answer.as_bytes(), &mut prompt, &args("trust list demo")).unwrap(),
                answer == "approve\r\n"
            );
            assert!(String::from_utf8(prompt).unwrap().contains("npm trust list demo"));
        }
    }
}
