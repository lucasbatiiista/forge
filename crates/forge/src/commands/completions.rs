//! `forge completions <shell>`: what the shell offers after Tab, made from the definitions.

use crate::{
    catalogue::{Action, Catalogue, Kind},
    commands::OWN,
    engine,
    failure::{Fail, Result},
    lang::{t, tv},
    out,
};

pub async fn run(args: Vec<String>) -> Result<()> {
    let shell = args.first().map(String::as_str);
    let make = match shell {
        Some("bash") => bash,
        Some("zsh") => zsh,
        Some("fish") => fish,
        Some("powershell") => powershell,
        _ => {
            let said = shell.unwrap_or("—");
            return Err(Fail::usage(
                tv("err.shell", &[("name", &said)]),
                Some(t("hint.shell").into()),
            ));
        }
    };
    let client = engine::connect().await?;
    out::line(&make(&Tree::of(&engine::catalogue(&client).await?)));
    Ok(())
}

/// The words after each words: `` → areas, `task` → verbs, `task create` → flags, `task create --priority` → choices.
struct Tree(Vec<(String, Vec<String>)>);

impl Tree {
    fn of(all: &Catalogue) -> Self {
        let own = OWN.iter().map(|c| c.name.to_string());
        let mut first: Vec<String> = own.chain(all.areas().into_iter().map(str::to_string)).collect();
        first.push("help".into());
        first.sort();
        first.dedup();
        let mut out = vec![(String::new(), first)];
        for area in all.areas() {
            let verbs = all.verbs(area).map(|a| a.parts().1.to_string());
            let own = OWN.iter().filter(|c| c.name == area).flat_map(|c| c.flags);
            out.push((area.into(), verbs.chain(own.map(ToString::to_string)).collect()));
        }
        for c in OWN
            .iter()
            .filter(|c| !c.flags.is_empty() && !all.areas().contains(&c.name))
        {
            out.push((c.name.into(), c.flags.iter().map(ToString::to_string).collect()));
        }
        for a in all.commands() {
            let (area, verb) = a.parts();
            out.push((format!("{area} {verb}"), flags(a)));
            for f in &a.input {
                if let Kind::Choice(all) = &f.kind {
                    out.push((format!("{area} {verb} --{}", f.flag), all.clone()));
                }
            }
        }
        Self(out)
    }
}

fn flags(a: &Action) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for f in &a.input {
        out.push(format!("--{}", f.flag));
        if matches!(f.kind, Kind::Flag) {
            out.push(format!("--no-{}", f.flag));
        }
    }
    if a.takes_file() {
        out.push("--file".into());
    }
    if a.file {
        out.push("--out".into());
    }
    out.extend(["--json".into(), "--help".into()]);
    out
}

/// A case of a shell's `case … in` for each place, by the words before it.
fn cases(tree: &Tree) -> String {
    let one = |(at, words): &(String, Vec<String>)| format!("    \"{at}\") words=\"{}\" ;;\n", words.join(" "));
    tree.0.iter().map(one).collect()
}

fn bash(tree: &Tree) -> String {
    format!(
        r#"# forge: eval "$(forge completions bash)"
_forge() {{
  local cur="${{COMP_WORDS[COMP_CWORD]}}" prev="${{COMP_WORDS[COMP_CWORD-1]}}" at="" words=""
  if (( COMP_CWORD >= 2 )); then at="${{COMP_WORDS[1]}}"; fi
  if (( COMP_CWORD >= 3 )); then
    at="$at ${{COMP_WORDS[2]}}"
    if (( COMP_CWORD >= 4 )) && [[ $prev == --* && $cur != --* ]]; then at="$at $prev"; fi
  fi
  case "$at" in
{}  esac
  if [[ -z $words ]]; then COMPREPLY=($(compgen -f -- "$cur")); return; fi
  COMPREPLY=($(compgen -W "$words" -- "$cur"))
}}
complete -o filenames -F _forge forge"#,
        cases(tree)
    )
}

fn zsh(tree: &Tree) -> String {
    format!(
        r#"#compdef forge
# forge: eval "$(forge completions zsh)", after compinit
_forge() {{
  local at="" cur="${{words[CURRENT]}}" prev="${{words[CURRENT-1]}}" sub="${{words[2]}}" verb="${{words[3]}}" n=$CURRENT
  if (( n >= 3 )); then at="$sub"; fi
  if (( n >= 4 )); then
    at="$at $verb"
    if (( n >= 5 )) && [[ $prev == --* && $cur != --* ]]; then at="$at $prev"; fi
  fi
  local words=""
  case "$at" in
{}  esac
  if [[ -z $words ]]; then _files; return; fi
  compadd -- ${{=words}}
}}
if [[ $funcstack[1] == _forge ]]; then _forge "$@"; else compdef _forge forge; fi"#,
        cases(tree)
    )
}

fn fish(tree: &Tree) -> String {
    let mut out = vec![
        "# forge: forge completions fish | source".to_string(),
        "function __forge_at".into(),
        "  set -l words (commandline -opc)[2..-1]".into(),
        "  set -l last $words[-1]".into(),
        "  if test (count $words) -ge 3; and string match -q -- '--*' $last; echo \"$words[1..2] $last\"; else; echo \"$words[1..2]\"; end".into(),
        "end".into(),
        "complete -c forge -f -n 'test (count (commandline -opc)) -le 2'".into(),
    ];
    for (at, words) in &tree.0 {
        out.push(format!(
            "complete -c forge -n 'test \"$(__forge_at)\" = \"{at}\"' -a '{}'",
            words.join(" ")
        ));
    }
    out.join("\n")
}

fn powershell(tree: &Tree) -> String {
    let one = |(at, words): &(String, Vec<String>)| {
        let words: Vec<String> = words.iter().map(|w| format!("'{w}'")).collect();
        format!("    '{at}' = @({})\n", words.join(", "))
    };
    format!(
        r#"# forge: forge completions powershell | Out-String | Invoke-Expression
Register-ArgumentCompleter -Native -CommandName forge -ScriptBlock {{
  param($word, $ast, $cursor)
  $all = @{{
{}  }}
  $typed = @($ast.CommandElements | Select-Object -Skip 1 | ForEach-Object {{ "$_" }})
  if ($word -ne '' -and $typed.Count -gt 0) {{ $typed = @($typed | Select-Object -SkipLast 1) }}
  $at = (@($typed | Select-Object -First 2)) -join ' '
  if ($typed.Count -ge 3 -and $typed[-1].StartsWith('--') -and -not $word.StartsWith('--')) {{ $at = "$at $($typed[-1])" }}
  @($all[$at]) | Where-Object {{ $_ -and $_.StartsWith($word) }} | ForEach-Object {{
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }}
}}"#,
        tree.0.iter().map(one).collect::<String>()
    )
}
