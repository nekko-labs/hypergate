//! Git over HTTPS with the vault's GitHub token, for one `hypergate run` only.
//!
//! `hypergate run` puts a GitHub token in `GH_TOKEN`, which `gh` reads and plain
//! `git` does not. Agents that needed `git fetch` on a private repo used to run
//! `gh auth setup-git`, which writes a credential helper into the user's global
//! git config for good. Instead, when the run carries a GitHub token, the child
//! gets git's per-process config variables (`GIT_CONFIG_COUNT`,
//! `GIT_CONFIG_KEY_n`, `GIT_CONFIG_VALUE_n`, git 2.31+) naming this binary as
//! the helper for github.com. Nothing is written to disk, and the helper can
//! only answer from the environment `hypergate run` gave it: run any other way,
//! it has no token and answers nothing.
//!
//! The helper is not `gh auth git-credential`: credential lockdown refuses that
//! as a token printer, and it would hand over gh's own stored login, not the
//! vault's.

use std::io::{Read, Write};
use std::path::Path;

/// Hosts the GitHub token is offered to: the same pair `gh auth setup-git` configures.
pub const GITHUB_HOSTS: [&str; 2] = ["https://github.com", "https://gist.github.com"];

/// The token variables, in the order gh itself prefers them.
const TOKEN_VARS: [&str; 2] = ["GH_TOKEN", "GITHUB_TOKEN"];

/// The GitHub token in an environment, if any.
pub fn token_from<'a>(get: impl Fn(&str) -> Option<&'a str>) -> Option<&'a str> {
    TOKEN_VARS.iter().find_map(|k| get(k).filter(|v| !v.trim().is_empty()))
}

/// The helper as git's config wants it: a `!` shell command, path single-quoted
/// with forward slashes (git runs helpers through its own `sh`, Windows included).
pub fn helper_command(exe: &Path) -> String {
    let path = exe.to_string_lossy().replace('\\', "/").replace('\'', r"'\''");
    format!("!'{path}' git-credential")
}

/// The variables to add to a child's environment so git asks `exe` for
/// github.com credentials. `existing` is the caller's own `GIT_CONFIG_COUNT`,
/// whose entries are kept: ours are appended after them.
///
/// Each host first gets an empty `helper`, which clears the helpers inherited
/// from global and system config (a desktop credential manager would otherwise
/// be asked first, and might open a sign-in window), then ours.
pub fn config_env(exe: &Path, existing: Option<&str>) -> Vec<(String, String)> {
    let start = existing.and_then(|n| n.trim().parse::<usize>().ok()).unwrap_or(0);
    let helper = helper_command(exe);
    let mut entries = Vec::new();
    for host in GITHUB_HOSTS {
        let key = format!("credential.{host}.helper");
        entries.push((key.clone(), String::new()));
        entries.push((key, helper.clone()));
    }
    let mut out = Vec::with_capacity(entries.len() * 2 + 1);
    for (i, (k, v)) in entries.iter().enumerate() {
        out.push((format!("GIT_CONFIG_KEY_{}", start + i), k.clone()));
        out.push((format!("GIT_CONFIG_VALUE_{}", start + i), v.clone()));
    }
    out.push(("GIT_CONFIG_COUNT".into(), (start + entries.len()).to_string()));
    out
}

/// Answer one git credential request (`get`, `store`, `erase`).
///
/// Only `get` for an https github.com or gist.github.com URL is answered, and
/// only with the token this process was given; everything else gets an empty
/// reply, which tells git to try the next helper or fail as it would anyway.
pub fn answer(op: &str, request: &str, token: Option<&str>) -> String {
    if op != "get" {
        return String::new();
    }
    let Some(token) = token else { return String::new() };
    let field = |name: &str| {
        request
            .lines()
            .find_map(|l| l.strip_prefix(name).and_then(|r| r.strip_prefix('=')))
            .map(str::trim)
    };
    let protocol = field("protocol").unwrap_or("");
    let host = field("host").unwrap_or("").to_ascii_lowercase();
    let ours = protocol == "https"
        && GITHUB_HOSTS
            .iter()
            .any(|h| h.strip_prefix("https://") == Some(host.as_str()));
    if !ours || token.contains(['\n', '\r', '\0']) {
        return String::new();
    }
    // GitHub accepts any username with a token as the password; this is the one its docs use.
    format!("protocol=https\nhost={host}\nusername=x-access-token\npassword={token}\n")
}

/// `hypergate git-credential <op>`: read git's request on stdin, answer on stdout.
pub fn run(op: &str) -> Result<(), String> {
    let mut request = String::new();
    std::io::stdin()
        .read_to_string(&mut request)
        .map_err(|e| e.to_string())?;
    let env: Vec<(String, String)> = TOKEN_VARS
        .iter()
        .filter_map(|k| Some((k.to_string(), std::env::var(k).ok()?)))
        .collect();
    let token = token_from(|k| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str()));
    let reply = answer(op, &request, token);
    std::io::stdout().write_all(reply.as_bytes()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn config_env_appends_after_the_callers_own_entries() {
        let exe = PathBuf::from(r"C:\Program Files\Hypergate\hypergate.exe");
        let env = config_env(&exe, Some("2"));
        let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        assert_eq!(get("GIT_CONFIG_COUNT"), Some("6"));
        assert_eq!(get("GIT_CONFIG_KEY_2"), Some("credential.https://github.com.helper"));
        assert_eq!(get("GIT_CONFIG_VALUE_2"), Some(""), "clears inherited helpers first");
        assert_eq!(
            get("GIT_CONFIG_VALUE_3"),
            Some("!'C:/Program Files/Hypergate/hypergate.exe' git-credential")
        );
        assert_eq!(
            get("GIT_CONFIG_KEY_5"),
            Some("credential.https://gist.github.com.helper")
        );
        assert!(
            get("GIT_CONFIG_KEY_0").is_none() && get("GIT_CONFIG_KEY_1").is_none(),
            "the caller's entries are left alone"
        );
        assert_eq!(
            config_env(&exe, None)
                .iter()
                .find(|(n, _)| n == "GIT_CONFIG_COUNT")
                .unwrap()
                .1,
            "4"
        );
        assert_eq!(
            config_env(&exe, Some("junk"))
                .iter()
                .find(|(n, _)| n == "GIT_CONFIG_COUNT")
                .unwrap()
                .1,
            "4"
        );
    }

    #[test]
    fn helper_path_quotes_survive_a_single_quote() {
        assert_eq!(
            helper_command(Path::new("/opt/it's/hypergate")),
            r"!'/opt/it'\''s/hypergate' git-credential"
        );
    }

    #[test]
    fn answers_only_get_for_github_over_https_with_a_token() {
        let req = "protocol=https\nhost=github.com\npath=nekko-labs/brain.git\n";
        assert_eq!(
            answer("get", req, Some("ghp_x")),
            "protocol=https\nhost=github.com\nusername=x-access-token\npassword=ghp_x\n"
        );
        assert_eq!(
            answer("get", "protocol=https\nhost=GIST.github.com\n", Some("t"))
                .lines()
                .nth(1),
            Some("host=gist.github.com")
        );
        assert_eq!(answer("get", req, None), "", "no token outside hypergate run");
        assert_eq!(answer("store", req, Some("t")), "");
        assert_eq!(answer("erase", req, Some("t")), "");
        assert_eq!(
            answer("get", "protocol=http\nhost=github.com\n", Some("t")),
            "",
            "never over plain http"
        );
        assert_eq!(answer("get", req, Some("bad\rvalue")), "");
        assert_eq!(answer("get", "protocol=https\nhost=gitlab.com\n", Some("t")), "");
        assert_eq!(
            answer("get", "protocol=https\nhost=github.com.evil.test\n", Some("t")),
            ""
        );
        assert_eq!(
            answer("get", req, Some("a\nhost=evil")),
            "",
            "a token can't inject fields"
        );
    }

    #[test]
    fn token_prefers_gh_token_and_skips_blank_values() {
        let env = [("GH_TOKEN", " "), ("GITHUB_TOKEN", "b")];
        assert_eq!(
            token_from(|k| env.iter().find(|(n, _)| *n == k).map(|(_, v)| *v)),
            Some("b")
        );
        let env = [("GH_TOKEN", "a"), ("GITHUB_TOKEN", "b")];
        assert_eq!(
            token_from(|k| env.iter().find(|(n, _)| *n == k).map(|(_, v)| *v)),
            Some("a")
        );
    }
}
